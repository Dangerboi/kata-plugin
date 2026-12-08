import { expect, test } from "bun:test";
import { resolveSettings } from "../plugins/dsh/settings";
import { DOMAIN } from "../plugins/dsh/host";

test("the storage domain accepts current core entries and rejects newer versions", () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [
		{ type: "custom" as const, customType: "io.kata.dsh.state", data: { version: 1, sessionId: "current" } },
		{ type: "custom" as const, customType: "io.kata.dsh.parent", data: { version: 1, sessionId: "current" } },
		{ type: "custom" as const, customType: "io.kata.dsh.finished.child", data: { version: 1, sessionId: "current", id: "child" } },
	] };
	expect(DOMAIN.tables.leads.valueSchema.parse(saved)).toEqual(saved);
	for (const index of [0, 2]) {
		const future = structuredClone(saved);
		future.entries[index].data.version = 2;
		expect(() => DOMAIN.tables.leads.valueSchema.parse(future)).toThrow("not a saved Kata lead");
	}
});

test("live inbox resolves the option before the environment, defaulting on", () => {
	expect(resolveSettings({}, {}).liveInbox).toBe(true);
	expect(resolveSettings({}, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(false);
	expect(resolveSettings({ liveInbox: true }, { KATA_DSH_LIVE_INBOX: "off" }).liveInbox).toBe(true);
});
