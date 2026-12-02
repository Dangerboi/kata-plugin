import { expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

const { host, show, closesOf, evidence } = piFixture();

test("suggests a fresh successful test and commit when done has no evidence", async () => {
	const app = await host();
	await app.event("session_start", { reason: "startup" });
	const parent = await app.init(["Implement the parser"]);
	await app.event("tool_result", { toolName: "bash", input: { command: "sed -i 's/old/new/' parser.ts" }, isError: false, content: [] });
	await app.event("tool_result", { toolName: "bash", input: { command: "bun test tests/parser.test.ts" }, isError: false, content: [] });
	await app.event("tool_result", { toolName: "bash", input: { command: "git commit -am 'parser'" }, isError: false, content: [{ type: "text", text: "[main abc1234] parser" }] });
	const refused = await app.call({ op: "done", task: "Implement the parser", message: "", evidence: [] });
	const text = refused.content[0].text;
	expect(refused.isError).toBe(true);
	expect(text).toContain("Kata: no evidence given; seen this task: test:bun test tests/parser.test.ts, commit:abc1234");
	expect((await show(parent)).children[0].status).toBe("open");
});

test("a later edit makes an earlier test signal stale", async () => {
	const app = await host();
	await app.event("session_start", { reason: "startup" });
	await app.init(["Refresh the fixture"]);
	await app.event("tool_result", { toolName: "bash", input: { command: "bun test fixture" }, isError: false, content: [] });
	await app.event("tool_result", { toolName: "bash", input: { command: "touch fixture.ts" }, isError: false, content: [] });
	const refused = await app.call({ op: "done", task: "Refresh the fixture", message: "", evidence: [] });
	expect(refused.isError).toBe(true);
	expect(refused.content[0].text).not.toContain("seen this task");
});

test("block records an open PR and waits on review", async () => {
	const app = await host();
	await app.event("session_start", { reason: "startup" });
	const parent = await app.init(["Wait for review"]);
	await app.call({ op: "block", task: "Wait for review", pr: "https://github.com/Dangerboi/kata-plugin/pull/999" });
	const child = (await show(parent)).children[0];
	expect(child.metadata).toMatchObject({ "work.pr_url": "https://github.com/Dangerboi/kata-plugin/pull/999", "work.attention": "needs-human", "work.attention_msg": "waiting on review" });
});

test("a short or missing message defaults from the task title and evidence", async () => {
	const app = await host();
	await app.event("session_start", { reason: "startup" });
	const parent = await app.init(["Document the parser"]);
	const done = await app.call({ op: "done", task: "Document the parser", message: "short", evidence });
	expect(done.isError).toBeUndefined();
	const child = (await show(parent)).children[0];
	expect(child.status).toBe("closed");
	expect((await closesOf(child.qualified_id)).at(-1)?.payload.message).toContain("Document the parser — verified by test:bun test fixture");
});
