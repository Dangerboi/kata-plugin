import { expect, test } from "bun:test";
import { settingsOver } from "../support/core-settings";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { descriptorOf, type DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import { DOMAIN, openLeadStore } from "../../plugins/dsh/src/host";

// A storage facility over a map, parsing every record the way dsh does when it opens a domain. The `per-record` JSON backend hands
// `parse` only the records it can read as documents of an accepted version: a file that is not valid JSON, or carries another version
// stamp, reads as absent and never appears here (the test after this one runs the real backend).
const facility = (records: Map<string, unknown>) => ({
	async open(spec: any) {
		for (const raw of records.values()) spec.tables.leads.valueSchema.parse(raw);
		return { table: () => ({ get: (id: string) => records.get(id), keys: () => records.keys(), put: async (id: string, value: unknown) => { records.set(id, value); }, delete: async (id: string) => records.delete(id) }), close: async () => {} };
	},
}) as any;

test("the lead store reads current core entries and skips, without throwing, records of a newer version", async () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [
		{ type: "custom" as const, customType: "io.kata.dsh.state", data: { version: 1, sessionId: "current" } },
		{ type: "custom" as const, customType: "io.kata.dsh.parent", data: { version: 1, sessionId: "current" } },
		{ type: "custom" as const, customType: "io.kata.dsh.finished.child", data: { version: 1, sessionId: "current", id: "child" } },
	] };
	const records = new Map<string, unknown>([["current", saved]]);
	for (const index of [0, 2]) {
		const future = structuredClone(saved);
		future.entries[index].data.version = 2;
		records.set(`future-${index}`, future);
	}
	records.set("garbage", { directory: 42 });
	// Opening parses every record, and no record fails the open.
	const store = await openLeadStore(facility(records));
	expect(store.leads()).toEqual(["current"]);
	expect(store.get("current")).toEqual(saved);
	expect(store.get("future-0")).toBeUndefined();
	expect(store.unreadableCount()).toBe(3);
	// An unreadable record is left as it was. What its session saves goes beside it under a key of its own, and reads back under the
	// session's id; deleting the session deletes only that.
	expect(store.unreadable("garbage")).toBe(true);
	await store.put("garbage", saved);
	expect(records.get("garbage")).toEqual({ directory: 42 });
	expect(records.get("garbage-fresh")).toEqual(saved);
	expect(store.get("garbage")).toEqual(saved);
	expect(store.leads().sort()).toEqual(["current", "garbage"]);
	await store.delete("garbage");
	expect(records.has("garbage-fresh")).toBe(false);
	expect(records.get("garbage")).toEqual({ directory: 42 });
	expect(store.unreadableCount()).toBe(3);
	// A readable one is saved and deleted as usual.
	await store.put("new", saved);
	expect(store.get("new")).toEqual(saved);
	await store.delete("new");
	expect(records.has("new")).toBe(false);
});

test("a record beside an unreadable one stays the session's own once a later version reads the original", async () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [] };
	const records = new Map<string, unknown>([["session", { directory: 42 }]]);
	const store = await openLeadStore(facility(records));
	await store.put("session", saved);
	expect(records.has("session-fresh")).toBe(true);
	// A later version reads the original now.
	records.set("session", { directory: "/old", accepted: {}, entries: [] });
	const reopened = await openLeadStore(facility(records));
	expect(reopened.get("session")).toEqual(saved);
	expect(reopened.leads()).toEqual(["session"]);
	// Ending the session removes both: the stale original does not come back as a session.
	await reopened.delete("session");
	expect([...records.keys()]).toEqual([]);
});

test("a record beside a readable one that this version cannot read is left as it is", async () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [] };
	const newer = { directory: 42 };
	const records = new Map<string, unknown>([["session", saved], ["session-fresh", newer]]);
	const store = await openLeadStore(facility(records));
	expect(store.unreadableCount()).toBe(1);
	await store.put("session", { ...saved, directory: "/changed" });
	await store.delete("session");
	expect(records.get("session-fresh")).toEqual(newer);
	expect(records.get("session")).toEqual(saved);
	expect(store.leads()).toEqual([]);
	// A session whose original and fresh records both cannot be read is one session, not two.
	records.set("session", { directory: 7 });
	const both = await openLeadStore(facility(records));
	expect(both.unreadableCount()).toBe(1);
	// An unreadable original beside a readable fresh record is a session that resumes: nothing to count.
	records.set("session-fresh", saved);
	expect((await openLeadStore(facility(records))).unreadableCount()).toBe(0);
});

test("two dsh processes that share a home keep each other's saved sessions", async () => {
	const root = mkdtempSync(path.join(process.env.KATA_TEST_ROOT ?? "/tmp", "dsh-storage-"));
	const opened: { close(): Promise<void> }[] = [];
	try {
		// dsh's own JSON backend, the one a profile uses: one backend per process, one root between them.
		const unit = async () => { const backend = new JsonStorageBackend(root); const kv = await backend.kv!.open(descriptorOf(DOMAIN as unknown as DomainSpec)); opened.push(kv, backend); return kv; };
		const [first, second] = [await unit(), await unit()];
		const saved = { directory: "/workspace", accepted: {}, entries: [] };
		await first.putRecord("leads", "session-first", saved);
		await second.putRecord("leads", "session-second", saved);
		const reader = await unit();
		expect(Object.keys((await reader.loadAll()).tables.leads ?? {}).sort()).toEqual(["session-first", "session-second"]);
		// A record file that is not valid JSON reads as absent: the plugin never sees it, so it cannot count or keep it.
		writeFileSync(path.join(root, "kata_dsh", "leads", "session-corrupt.json"), "{ not json");
		expect(Object.keys((await (await unit()).loadAll()).tables.leads ?? {}).sort()).toEqual(["session-first", "session-second"]);
	} finally {
		for (const handle of opened.reverse()) await handle.close().catch(() => undefined);
		rmSync(root, { recursive: true, force: true });
	}
});

test("live inbox resolves the option before the environment, defaulting on", () => {
	expect(settingsOver("dsh", {}, {}).on("liveInbox")).toBe(true);
	expect(settingsOver("dsh", {}, { KATA_DSH_LIVE_INBOX: "off" }).on("liveInbox")).toBe(false);
	expect(settingsOver("dsh", { liveInbox: true }, { KATA_DSH_LIVE_INBOX: "off" }).on("liveInbox")).toBe(true);
});
