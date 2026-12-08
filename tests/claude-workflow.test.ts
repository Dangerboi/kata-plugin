import { expect, test } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, eventually, EVIDENCE, MESSAGE } from "./kata-fixture";

// The Workflow tool on the Claude mod, against a real Kata: a hand-made `$` stands in for the engine.
const { host, show, text, sessionParents, issue } = claudeKata("claude-workflow");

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
	// A plain Agent call holds the item: a Workflow agent is no agent of the holder's run.
	const first = await h.spawn({ prompt: "Implement parser module", description: "" }, "wf-r1");
	expect(first.deny).toBeUndefined();
	const second = await spawnOf(h, "wf_r", 2, "Implement parser module", "wf-r2");
	expect(second.deny).toStartWith("Kata refused this Workflow agent");
	expect(second.deny).toContain("Kata task:");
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

test("a second concurrent spawn of a marker title in one run gets its own child issue under the item", async () => {
	const h = await started();
	const prompt = "Kata task: Port module alpha";
	const first = await h.spawn({ tool_use_id: "toolu_par", workflow: { runId: "wf_p", agentIndex: 1 }, prompt, description: "" }, "wf-p1");
	const second = await h.spawn({ tool_use_id: "toolu_par", workflow: { runId: "wf_p", agentIndex: 2 }, prompt, description: "" }, "wf-p2");
	expect(second.deny).toBeUndefined();
	const made = (await itemsOf(h)).filter(c => c.title === "Port module alpha");
	expect(made).toHaveLength(1);
	const ref = made[0].qualified_id ?? made[0].short_id;
	expect(tagged(first.prompt)).toContain(ref);
	const child = assignmentOf(tagged(second.prompt)).ref;
	expect(child).not.toBe(ref);
	expect((await show(child)).issue.parent_short_id ?? (await show(child)).parent?.short_id).toBeDefined();
	expect(tagged(second.prompt)).toContain(`Context only: ${ref}`);
	await ran(h, "wf-p2");
	expect(await view(h)).not.toContain("ran untracked: its task text named no plan item");
});

test("a marker spawn of another run, or an Agent call, naming a held item still runs untracked with it as context", async () => {
	const h = await started();
	const prompt = "Kata task: Port module delta";
	await h.spawn({ tool_use_id: "toolu_o", workflow: { runId: "wf_o", agentIndex: 1 }, prompt, description: "" }, "wf-o1");
	const other = await h.spawn({ tool_use_id: "toolu_o2", workflow: { runId: "wf_o2", agentIndex: 1 }, prompt, description: "" }, "wf-o2");
	const plain = await h.spawn({ prompt, description: "" }, "agent-o3");
	for (const spawned of [other, plain]) {
		expect(spawned.deny).toBeUndefined();
		expect(tagged(spawned.prompt)).not.toContain("Your Kata issue is");
	}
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

// The agents of one Workflow run that name one item: the first holds it, each further one works a child issue of its own.
const refOfPrompt = (prompt: string) => assignmentOf(tagged(prompt)).ref;
const closeDone = (ref: string) => text(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0]]);

test("each further agent of the run that names a held item gets its own child issue under it, bound like a ticket, and the lead is told once", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_c", 1, "Implement parser module", "wf-c1");
	const second = await spawnOf(h, "wf_c", 2, "Implement parser module", "wf-c2");
	const third = await spawnOf(h, "wf_c", 3, "Review the Implement parser module work", "wf-c3");
	expect(second.deny).toBeUndefined();
	const item = refOfPrompt(first.prompt);
	const [one, two] = [refOfPrompt(second.prompt), refOfPrompt(third.prompt)];
	expect(new Set([item, one, two]).size).toBe(3);
	for (const child of [one, two]) {
		const shown = await show(child);
		expect(shown.issue.status).toBe("open");
		expect(shown.parent?.short_id ?? shown.issue.parent_short_id).toBe(item.split("#")[1]);
		expect(shown.issue.metadata["claude.workflow_run"]).toBe("wf_c");
		expect(shown.issue.metadata["claude.subagent_id"]).toBeDefined();
	}
	expect(tagged(second.prompt)).toContain(`Context only: ${item}`);
	// The first agent still holds the item.
	expect((await show(item)).issue.metadata["claude.workflow_run"]).toBe("wf_c");
	expect((await itemsOf(h)).filter(c => c.title.includes("Implement parser module"))).toHaveLength(1);
	await ran(h, "wf-c1");
	const told = (await view(h)).split("\n").filter(line => line.includes("through child issues"));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("2 agents of Workflow run wf_c");
	expect(told[0]).toContain(item);
	expect((await view(h)).includes("through child issues")).toBe(false);
});

test("a ticket item's second agent of the run gets a child under the ticket, and the other open items naming the ticket do not refuse it", async () => {
	const ticket = `claudetest#${await issue("Lexer ticket")}`;
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: [`${ticket}: Fix the lexer`, "Document the lexer"] });
	const first = await spawnOf(h, "wf_t", 1, `Work on "Fix the lexer"`, "wf-t1");
	const second = await spawnOf(h, "wf_t", 2, `Work on "Fix the lexer"`, "wf-t2");
	expect(first.deny).toBeUndefined();
	expect(second.deny).toBeUndefined();
	const child = refOfPrompt(second.prompt);
	expect(child).not.toBe(ticket);
	expect((await show(child)).issue.status).toBe("open");
});

test("a held item is refused to an agent of another run and to a plain Agent call, with what to do instead", async () => {
	const h = await started();
	await spawnOf(h, "wf_h", 1, "Implement parser module", "wf-h1");
	const other = await spawnOf(h, "wf_h2", 1, "Implement parser module", "wf-h2");
	expect(other.deny).toStartWith("Kata refused this Workflow agent");
	expect(other.deny).toContain("already delegated");
	expect(other.deny).toMatch(/wait/i);
	const plain = await h.spawn({ prompt: "Implement parser module", description: "" }, "agent-h3");
	expect(plain.deny).toContain("already delegated");
	expect(plain.deny).toMatch(/wait/i);
	expect(plain.deny).toContain("Kata task:");
});

test("a child whose agent exits before running a tool is closed as wontfix, so it does not block the item", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_w", 1, "Implement parser module", "wf-w1");
	const second = await spawnOf(h, "wf_w", 2, "Implement parser module", "wf-w2");
	const child = refOfPrompt(second.prompt);
	await h.agentTurn("wf-w2", "Nothing to do.");
	await eventually(async () => (await show(child)).issue.status, "closed");
	expect((await show(child)).issue.closed_reason).toBe("wontfix");
	expect((await show(refOfPrompt(first.prompt))).issue.status).toBe("open");
});

test("the lead's done on an item whose children are open is held and retried once they close", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_d", 1, "Implement parser module", "wf-d1");
	const second = await spawnOf(h, "wf_d", 2, "Implement parser module", "wf-d2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-d2");
	await ran(h, "wf-d1");
	await eventually(async () => (await show(item)).issue.metadata["claude.subagent_id"], undefined);
	const done = await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE });
	expect(String(done.result)).toContain(child);
	expect((await show(item)).issue.status).toBe("open");
	await closeDone(child);
	await h.todo({ op: "view" });
	await eventually(async () => (await show(item)).issue.status, "closed");
});
