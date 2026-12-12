import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";

const { lead } = delegatesFixture();

test("a delegate core's tool result is not the lead's progress, and the lead's own is", async () => {
	const a = lead();
	await a.plan(["Build the omega widget"]);
	await a.core.session.stop(a.ctx, []);
	expect(a.core.session.ledger.progressed).toBe(false);
	const own = a.core.delegate("omega");
	await own.tools.result({ cwd: a.ctx.cwd, agent: { kind: "sub", id: "omega" }, sessionManager: { getSessionId: () => "omega" } } as any, { toolName: "read", content: [{ type: "text", text: "x" }], details: {} } as any);
	expect(a.core.session.ledger.progressed).toBe(false);
	await a.core.tools.result(a.ctx, { toolName: "read", content: [{ type: "text", text: "x" }], details: {} } as any);
	expect(a.core.session.ledger.progressed).toBe(true);
});
