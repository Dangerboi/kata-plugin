import { expect, test } from "bun:test";
import { DOMAIN } from "../plugins/dsh/host";

test("the storage domain rejects a newer core snapshot without changing it", () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [{ type: "custom" as const, customType: "io.kata.dsh.state", data: { version: 2, sessionId: "future" } }] };
	const before = structuredClone(saved);
	expect(() => DOMAIN.tables.leads.valueSchema.parse(saved)).toThrow("not a saved Kata lead");
	expect(saved).toEqual(before);
});

test("the storage domain accepts the current snapshot and other core entries", () => {
	const saved = { directory: "/workspace", accepted: {}, entries: [
		{ type: "custom" as const, customType: "io.kata.dsh.state", data: { version: 1, sessionId: "current" } },
		{ type: "custom" as const, customType: "io.kata.dsh.parent", data: { parent: "p#1234" } },
	] };
	expect(DOMAIN.tables.leads.valueSchema.parse(saved)).toEqual(saved);
});
