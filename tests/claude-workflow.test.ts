import { expect, test } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";

// The Workflow tool on the Claude mod, against a real Kata: a hand-made `$` stands in for the engine.
const { host } = claudeKata("claude-workflow");

async function started(items = ["Implement parser module", "Document the parser output"]) {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items });
	return h;
}
const launch = (h: ClaudeHost, script: string, call = `toolu_wf_${crypto.randomUUID()}`) =>
	h.fire("tool.call", { tool: "Workflow", tool_use_id: call, script }, () => ({ result: { status: "async_launched", taskId: "task_1", runId: "wf_1", workflowName: "research" }, text: "launched" }));
const spawnOf = (h: ClaudeHost, run: string, index: number, prompt: string, id: string) =>
	h.spawn({ tool_use_id: `toolu_${run}`, workflow: { runId: run, agentIndex: index }, prompt, description: "" }, id);
const ran = async (h: ClaudeHost, id: string) => {
	await h.agentCall(id, "Read");
	await h.agentTurn(id, "Done reading.");
};
const view = async (h: ClaudeHost) => (await h.todo({ op: "view" })).result as string;

test("a Workflow script whose prompts name no open item gets the untracked-run line; one that quotes an item, or no plan, does not", async () => {
	const h = await started();
	const none = await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Scan the repo" });`);
	expect(none.context?.join("\n")).toContain("run untracked");
	const named = await launch(h, `export const meta = { name: "research" };\nagent({ prompt: 'Work on "Implement parser module"' });`);
	expect(named.context).toBeUndefined();
	const bare = host();
	await bare.start();
	expect((await launch(bare, `agent({ prompt: "Scan the repo" });`)).context).toBeUndefined();
});

test("the untracked agents of one Workflow run are told as one line", async () => {
	const h = await started();
	for (const [i, id] of ["wf-u1", "wf-u2", "wf-u3"].entries()) {
		await spawnOf(h, "wf_u", i + 1, "Please look around the repository.", id);
		await ran(h, id);
	}
	const lines = (await view(h)).split("\n").filter(line => line.includes("Workflow run wf_u"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("3 agents of Workflow run wf_u");
	expect((await view(h)).includes("Workflow run wf_u")).toBe(false);
});

test("a Workflow agent Kata refuses is denied, and the refusals of a run are told as one line", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_r", 1, "Implement parser module", "wf-r1");
	expect(first.deny).toBeUndefined();
	const second = await spawnOf(h, "wf_r", 2, "Implement parser module", "wf-r2");
	expect(second.deny).toStartWith("Kata refused this Workflow agent");
	expect((await view(h)).split("\n").filter(line => line.includes("1 agent of Workflow run wf_r was refused"))).toHaveLength(1);
	const third = await spawnOf(h, "wf_r", 3, "Implement parser module", "wf-r3");
	const fourth = await spawnOf(h, "wf_r", 4, "Implement parser module", "wf-r4");
	expect(third.deny).toBeDefined();
	expect(fourth.deny).toBeDefined();
	const lines = (await view(h)).split("\n").filter(line => line.includes("Workflow run wf_r"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("2 agents of Workflow run wf_r were refused");
});

test("an Agent call's refusal adds no Workflow line", async () => {
	const h = await started();
	await h.spawn({ prompt: "Implement parser module", description: "" }, "agent-r1");
	const second = await h.spawn({ prompt: "Implement parser module", description: "" }, "agent-r2");
	expect(second.deny).toBeDefined();
	expect(second.deny).not.toStartWith("Kata refused this Workflow agent");
	expect(await view(h)).not.toContain("refused and did not run");
});

test("a named workflow whose prompts come from its args is not told to relaunch, and a remote or failed launch records no wait", async () => {
	const h = await started();
	const viaArgs = await h.fire("tool.call", { tool: "Workflow", tool_use_id: "toolu_args", script: "agent({ prompt: args.prompt });", args: { prompt: 'Work on "Implement parser module"' } }, () => ({ result: { status: "async_launched", taskId: "t" } }));
	expect(viaArgs.context).toBeUndefined();
	for (const [id, result, marked] of [["toolu_remote", { status: "remote_launched", taskId: "r" }, false], ["toolu_failed", { status: "async_launched", error: "no such script" }, false], ["toolu_ok", { status: "async_launched", taskId: "k" }, true]] as const) {
		const other = await started();
		await other.todo({ op: "start", task: "Implement parser module" });
		await other.fire("tool.call", { tool: "Workflow", tool_use_id: id, script: "x" }, () => ({ result }));
		expect((await view(other)).includes("waiting on Workflow"), id).toBe(marked);
	}
});

test("a quoted title inside a workflow's args is read as written", async () => {
	const h = await started();
	const done = await h.fire("tool.call", { tool: "Workflow", tool_use_id: "toolu_nested", script: "x", args: { stages: [{ prompt: 'Work on "Implement parser module"' }] } }, () => ({ result: { status: "async_launched", taskId: "n" } }));
	expect(done.context).toBeUndefined();
	// A short title is named only as a whole prompt, so each argument string is read on its own.
	const short = await started(["Fix lexer", "Tidy docs"]);
	const whole = await short.fire("tool.call", { tool: "Workflow", tool_use_id: "toolu_short", script: "agent({ prompt: args.prompt });", args: { prompt: "Fix lexer" } }, () => ({ result: { status: "async_launched", taskId: "s" } }));
	expect(whole.context).toBeUndefined();
});
