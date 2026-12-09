import { expect, test } from "bun:test";
import { resolveSettings } from "../plugins/dsh/settings";
import { openLeadStore } from "../plugins/dsh/host";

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
	expect(store.unreadable()).toBe(3);
	// An unreadable record is left as it was.
	expect(records.get("garbage")).toBe(42);
});

test("live inbox resolves the option before the environment, defaulting on", () => {
	expect(resolveSettings({}, {}).liveInbox).toBe(true);
	expect(resolveSettings({}, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(false);
	expect(resolveSettings({ liveInbox: true }, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(true);
});
