import { expect, test } from "bun:test";
import { resolveSettings } from "../plugins/dsh/settings";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { JsonStorageBackend } from "@deepseek-ai/dsh-storage-json";
import { descriptorOf, type DomainSpec } from "@deepseek-ai/dsh-storage-domain";
import { DOMAIN, openLeadStore } from "../plugins/dsh/host";

// A storage facility over a map, parsing every record the way dsh does when it opens a domain.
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
	records.set("garbage", 42);
	// Opening parses every record, and no record fails the open.
	const store = await openLeadStore(facility(records));
	expect(store.leads()).toEqual(["current"]);
	expect(store.get("current")).toEqual(saved);
	expect(store.get("future-0")).toBeUndefined();
	expect(store.unreadableCount()).toBe(3);
	// An unreadable record is left as it was: not overwritten by a save of the session that owns it, and not deleted by its end.
	expect(store.unreadable("garbage")).toBe(true);
	await store.put("garbage", saved);
	await store.delete("garbage");
	expect(records.get("garbage")).toBe(42);
	await store.put("future-0", saved);
	expect(records.get("future-0")).not.toEqual(saved);
	// A readable one is saved and deleted as usual.
	await store.put("new", saved);
	expect(store.get("new")).toEqual(saved);
	await store.delete("new");
	expect(records.has("new")).toBe(false);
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
	} finally {
		for (const handle of opened.reverse()) await handle.close().catch(() => undefined);
		rmSync(root, { recursive: true, force: true });
	}
});

test("live inbox resolves the option before the environment, defaulting on", () => {
	expect(resolveSettings({}, {}).liveInbox).toBe(true);
	expect(resolveSettings({}, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(false);
	expect(resolveSettings({ liveInbox: true }, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(true);
});
