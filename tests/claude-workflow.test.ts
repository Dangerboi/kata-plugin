import { expect, test } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";

// The Workflow tool on the Claude mod, against a real Kata: a hand-made `$` stands in for the engine.
const { host, show, sessionParents } = claudeKata("claude-workflow");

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
const itemsOf = async (h: ClaudeHost) => {
	const [parent] = await sessionParents("claude", h.state.session, true);
	return (await show(parent.short_id)).children as any[];
};
const tagged = (prompt: string) => /<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(prompt)?.[1] ?? "";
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

test("a Workflow agent's Kata task line makes a plan item in the run's phase and binds it; a second spawn of the title makes none", async () => {
	const h = await started();
	await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Kata task: Port module alpha" });`, "toolu_wfk");
	const prompt = "Port it over.\nKata task: Port module alpha";
	const first = await h.spawn({ tool_use_id: "toolu_wfk", workflow: { runId: "wf_k", agentIndex: 1 }, prompt, description: "" }, "wf-k1");
	const made = (await itemsOf(h)).filter(c => c.title === "Port module alpha");
	expect(made).toHaveLength(1);
	expect(made[0].metadata["todo.phase"]).toBe("Workflow: research");
	expect(tagged(first.prompt)).toContain(made[0].qualified_id ?? made[0].short_id);
	await ran(h, "wf-k1");
	await h.spawn({ tool_use_id: "toolu_wfk", workflow: { runId: "wf_k", agentIndex: 2 }, prompt, description: "" }, "wf-k2");
	expect((await itemsOf(h)).filter(c => c.title === "Port module alpha")).toHaveLength(1);
	expect(await view(h)).toContain("Workflow run wf_k added 1 plan item");
});

test("a Workflow script with a Kata task line gets no untracked-run line", async () => {
	const h = await started();
	const out = await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Kata task: Port module alpha" });`);
	expect(out.context).toBeUndefined();
});

test("an Agent call with a Kata task line makes its item in the plan's last phase", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Kata task: Review the lexer", description: "Lexer" }, "agent-lex");
	const items = await itemsOf(h);
	const made = items.find(c => c.title === "Review the lexer");
	expect(made).toBeDefined();
	expect(made.metadata["todo.phase"]).toBe(items.find(c => c.title === "Document the parser output").metadata["todo.phase"]);
	expect(tagged(spawned.prompt)).toContain(made.qualified_id ?? made.short_id);
});

test("a second concurrent spawn of a marker title (three words) is not denied: it runs untracked with the item as context", async () => {
	const h = await started();
	const prompt = "Kata task: Port module alpha";
	const first = await h.spawn({ tool_use_id: "toolu_par", workflow: { runId: "wf_p", agentIndex: 1 }, prompt, description: "" }, "wf-p1");
	const second = await h.spawn({ tool_use_id: "toolu_par", workflow: { runId: "wf_p", agentIndex: 2 }, prompt, description: "" }, "wf-p2");
	expect(second.deny).toBeUndefined();
	const made = (await itemsOf(h)).filter(c => c.title === "Port module alpha");
	expect(made).toHaveLength(1);
	const ref = made[0].qualified_id ?? made[0].short_id;
	expect(tagged(first.prompt)).toContain(ref);
	expect(tagged(second.prompt)).not.toContain("Your Kata issue is");
	const told = await view(h);
	expect(told).toContain(`names ${ref}, which another agent already works or holds`);
	await ran(h, "wf-p2");
	expect(await view(h)).not.toContain("ran untracked: its task text named no plan item");
});

test("a marker item the lead removed is not brought back by a later spawn with the same line", async () => {
	const h = await started();
	const prompt = "Kata task: Port module beta";
	await h.spawn({ tool_use_id: "toolu_rm", workflow: { runId: "wf_x", agentIndex: 1 }, prompt, description: "" }, "wf-x1");
	await ran(h, "wf-x1");
	expect((await h.todo({ op: "rm", task: "Port module beta" })).isError).toBeUndefined();
	const again = await h.spawn({ tool_use_id: "toolu_rm", workflow: { runId: "wf_x", agentIndex: 2 }, prompt, description: "" }, "wf-x2");
	expect(again.deny).toBeUndefined();
	expect(tagged(again.prompt)).not.toContain("Your Kata issue is");
	const kids = (await itemsOf(h)).filter(c => c.title === "Port module beta");
	expect(kids.every(c => c.metadata["todo.removed"] === true)).toBe(true);
	expect(await view(h)).toContain("which was removed from the plan");
});

test("a lead's append with no phase skips the phase a Workflow's items went under", async () => {
	const h = await started();
	await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Kata task: Port module gamma" });`, "toolu_ph");
	await h.spawn({ tool_use_id: "toolu_ph", workflow: { runId: "wf_ph", agentIndex: 1 }, prompt: "Kata task: Port module gamma", description: "" }, "wf-ph1");
	await h.todo({ op: "append", items: ["Lead follow up"] });
	const items = await itemsOf(h);
	const lead = items.find(c => c.title === "Lead follow up");
	expect(lead.metadata["todo.phase"]).not.toStartWith("Workflow: ");
});
