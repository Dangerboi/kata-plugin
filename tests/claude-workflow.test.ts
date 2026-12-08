import { afterAll, expect, test } from "bun:test";
import { claudeKata, PROJECT, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, eventually, EVIDENCE, holdKata, MESSAGE } from "./kata-fixture";
import { kataMcp } from "./mcp-fixture";

// The Workflow tool on the Claude mod, against a real Kata: a hand-made `$` stands in for the engine.
const fixture = claudeKata("claude-workflow");
const { host, show, text, sh, commentsOf, sessionParents, issue } = fixture;
const mcp = kataMcp(fixture);
afterAll(() => mcp.stop());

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

test("a ticket item's second agent of the run gets a child under the ticket, though another open item names the ticket", async () => {
	const ticket = `claudetest#${await issue("Lexer ticket")}`;
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: [`${ticket}: Fix the lexer`] });
	const first = await spawnOf(h, "wf_t", 1, `Work on "Fix the lexer"`, "wf-t1");
	expect(first.deny).toBeUndefined();
	// The sibling rule would refuse a first agent; the second agent of the run works a child of the ticket and closes only that.
	expect((await h.todo({ op: "append", items: [`${ticket}: Cover the lexer`] })).isError).toBeUndefined();
	const second = await spawnOf(h, "wf_t", 2, `Work on "Fix the lexer"`, "wf-t2");
	expect(second.deny).toBeUndefined();
	const child = refOfPrompt(second.prompt);
	expect(child).not.toBe(ticket);
	expect((await show(child)).issue.status).toBe("open");
	expect((await show(child)).parent?.short_id ?? (await show(child)).issue.parent_short_id).toBe(ticket.split("#")[1]);
});

test("the lead's done on the last item of a ticket whose children are agents' child issues is held and closes the ticket once they close", async () => {
	const ticket = `claudetest#${await issue("Parser ticket")}`;
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: [`${ticket}: Fix the parser`] });
	await spawnOf(h, "wf_k", 1, `Work on "Fix the parser"`, "wf-k1");
	const second = await spawnOf(h, "wf_k", 2, `Work on "Fix the parser"`, "wf-k2");
	const child = refOfPrompt(second.prompt);
	await ran(h, "wf-k2");
	await ran(h, "wf-k1");
	await eventually(async () => (await show(ticket)).issue.metadata["claude.subagent_id"], undefined);
	expect((await h.todo({ op: "done", task: "Fix the parser", message: MESSAGE, evidence: EVIDENCE })).isError).toBeUndefined();
	expect((await show(ticket)).issue.status).toBe("open");
	await closeDone(child);
	await h.todo({ op: "view" });
	await eventually(async () => (await show(ticket)).issue.status, "closed");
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

// The agent's own shell: the call runs the command the hook let through, against the test's Kata.
const shell = (h: ClaudeHost, id: string, command: string) => h.agentCall(id, "Bash", { command }, async e => {
	if (e.deny !== undefined) return e;
	const out = await sh(e.command);
	return { ...e, result: { stdout: out.stdout + out.stderr, exitCode: out.code }, isError: out.code !== 0 };
});
const agentClose = (h: ClaudeHost, id: string, ref: string, comment: string) =>
	shell(h, id, `kata close ${ref} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}" --comment "${comment}"`);
const labelsOf = async (ref: string) => ((await show(ref)).labels ?? []).map((label: any) => label.label);
const handedBack = (item: string) => eventually(async () => (await show(item)).issue.metadata["claude.subagent_id"], undefined);

test("the first agent's own done on an item whose children are open is held, raises no flag, and is made with its words once the children close", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_o", 1, "Implement parser module", "wf-o1");
	const second = await spawnOf(h, "wf_o", 2, "Implement parser module", "wf-o2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-o2");
	await h.agentCall("wf-o1", "Read");
	const closed = await agentClose(h, "wf-o1", item, "Parser written by the first agent.");
	expect(closed.deny).toContain(`Your close of ${item} is held: 1 child issue of this run is still open as far as the plugin knows (${child})`);
	expect(closed.deny).toContain("The plugin will run your close as written once it closes; do not close");
	expect((await show(item)).issue.status).toBe("open");
	await h.agentTurn("wf-o1", "Finished the parser.");
	await handedBack(item);
	const handed = await show(item);
	expect(handed.issue.status).toBe("open");
	expect(handed.issue.metadata["work.attention"]).not.toBe("needs-human");
	expect(await labelsOf(item)).not.toContain("needs-review");
	const told = (await view(h)).split("\n").filter(line => line.includes(`tried to close ${item}, but`));
	expect(told).toHaveLength(1);
	expect(await view(h)).not.toContain(`tried to close ${item}, but`);
	await closeDone(child);
	await h.todo({ op: "view" });
	await eventually(async () => (await show(item)).issue.status, "closed");
	expect((await show(item)).issue.closed_reason).toBe("done");
	expect((await commentsOf(item)).some(body => body.includes("Parser written by the first agent."))).toBe(true);
});

test("a close held for the children does not land once the lead blocked the item", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_b", 1, "Implement parser module", "wf-b1");
	const second = await spawnOf(h, "wf_b", 2, "Implement parser module", "wf-b2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-b2");
	await h.agentCall("wf-b1", "Read");
	await agentClose(h, "wf-b1", item, "Parser written by the first agent.");
	await h.agentTurn("wf-b1", "Finished the parser.");
	await handedBack(item);
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBeUndefined();
	await closeDone(child);
	await view(h);
	await view(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("a done the lead had held for the children does not land once another agent took the item up", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_r", 1, "Implement parser module", "wf-r1");
	const second = await spawnOf(h, "wf_r", 2, "Implement parser module", "wf-r2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-r2");
	await ran(h, "wf-r1");
	await handedBack(item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	const third = await spawnOf(h, "wf_r3", 1, "Implement parser module", "wf-r3");
	expect(refOfPrompt(third.prompt)).toBe(item);
	await closeDone(child);
	await ran(h, "wf-r3");
	await handedBack(item);
	await view(h);
	await view(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("the lead's held done does not land once the lead blocked the item", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_lb", 1, "Implement parser module", "wf-lb1");
	const second = await spawnOf(h, "wf_lb", 2, "Implement parser module", "wf-lb2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-lb2");
	await ran(h, "wf-lb1");
	await handedBack(item);
	await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE });
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBeUndefined();
	await closeDone(child);
	await view(h);
	await view(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("the lead's held done keeps its comment", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_l", 1, "Implement parser module", "wf-l1");
	const second = await spawnOf(h, "wf_l", 2, "Implement parser module", "wf-l2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-l2");
	await ran(h, "wf-l1");
	await handedBack(item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	await closeDone(child);
	await h.todo({ op: "view" });
	await eventually(async () => (await show(item)).issue.status, "closed");
	expect((await commentsOf(item)).some(body => body.startsWith("Done: "))).toBe(true);
});
test("agents of one run that name the item with task: <ref> share it too", async () => {
	const h = await started();
	const ref = ((await itemsOf(h)).find(c => c.title === "Implement parser module")).qualified_id as string;
	const first = await spawnOf(h, "wf_ref", 1, `Do task: ${ref} first`, "wf-ref1");
	const second = await spawnOf(h, "wf_ref", 2, `Do task: ${ref} second`, "wf-ref2");
	expect(second.deny).toBeUndefined();
	expect(refOfPrompt(first.prompt)).toBe(ref);
	expect(refOfPrompt(second.prompt)).not.toBe(ref);
	expect((await show(refOfPrompt(second.prompt))).issue.status).toBe("open");
});

test("agents of one run that all start at the same moment give the item one holder and the rest child issues", async () => {
	const h = await started();
	const spawned = await Promise.all([1, 2, 3, 4].map(n => spawnOf(h, "wf_par", n, "Implement parser module", `wf-par${n}`)));
	expect(spawned.every(s => s.deny === undefined)).toBe(true);
	const refs = spawned.map(s => refOfPrompt(s.prompt));
	expect(new Set(refs).size).toBe(4);
	const [parent] = await sessionParents("claude", h.state.session, true);
	const item = ((await show(parent.short_id)).children as any[]).find(c => c.title === "Implement parser module");
	const kids = [];
	for (const ref of refs) { const shown = await show(ref); if (shown.issue.title !== "Implement parser module") kids.push(shown); }
	expect(kids).toHaveLength(3);
	for (const kid of kids) expect(kid.parent?.short_id ?? kid.issue.parent_short_id).toBe(item.short_id);
});

test("a child's agent that is resumed goes on with its child issue", async () => {
	const h = await started();
	await spawnOf(h, "wf_rs", 1, "Implement parser module", "wf-rs1");
	const second = await spawnOf(h, "wf_rs", 2, "Implement parser module", "wf-rs2");
	const child = refOfPrompt(second.prompt);
	await ran(h, "wf-rs2");
	await handedBack(child);
	const resumed = await h.spawn({ prompt: "Go on with it.", resume: { agentId: "wf-rs2" } }, "wf-rs2");
	expect(resumed.deny).toBeUndefined();
	await h.agentCall("wf-rs2", "Read");
	await h.agentTurn("wf-rs2", "Second pass on the child done.");
	await eventually(async () => (await commentsOf(child)).some(body => body.includes("Second pass on the child done.")), true);
	expect((await show(child)).issue.status).toBe("open");
});

test("an agent resumed after its child issue was dropped goes on untracked and its report is kept", async () => {
	const h = await started();
	await spawnOf(h, "wf_dr", 1, "Implement parser module", "wf-dr1");
	const second = await spawnOf(h, "wf_dr", 2, "Implement parser module", "wf-dr2");
	const child = refOfPrompt(second.prompt);
	await h.agentTurn("wf-dr2", "Nothing to do.");
	await eventually(async () => (await show(child)).issue.status, "closed");
	const resumed = await h.spawn({ prompt: "Try again.", resume: { agentId: "wf-dr2" } }, "wf-dr2");
	expect(resumed.deny).toBeUndefined();
	await h.agentCall("wf-dr2", "Read");
	await h.agentTurn("wf-dr2", "Report after the resume.");
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => (await commentsOf(parent.short_id)).some(body => body.includes("Report after the resume.")), true);
	expect((await commentsOf(child)).some(body => body.includes("Report after the resume."))).toBe(false);
	expect((await show(child)).issue.closed_reason).toBe("wontfix");
});

test("a spawn another hook denies after its child was made closes the child as wontfix", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_dn", 1, "Implement parser module", "wf-dn1");
	const item = refOfPrompt(first.prompt);
	const denied = await h.spawn({ tool_use_id: "toolu_wf_dn", workflow: { runId: "wf_dn", agentIndex: 2 }, prompt: "Implement parser module", description: "" }, "wf-dn2", () => ({ deny: "refused by another hook" }));
	expect(denied.deny).toBe("refused by another hook");
	await eventually(async () => ((await show(item)).children as any[]).map(c => c.status), ["closed"]);
	expect(((await show(item)).children as any[])[0].closed_reason).toBe("wontfix");
	expect((await show(item)).issue.status).toBe("open");
});

test("when Kata is down at a spawn the child is made on the agent's next use, and the spawn is not refused", async () => {
	let down = false;
	const h = host({ before: async (argv: string[]) => down && argv.includes("create") && argv.includes("--parent") ? { exitCode: 7, stdout: "", stderr: '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"selected daemon is unavailable while connecting","exit_code":7}}\n', isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const first = await spawnOf(h, "wf_dw", 1, "Implement parser module", "wf-dw1");
	const item = refOfPrompt(first.prompt);
	down = true;
	const second = await spawnOf(h, "wf_dw", 2, "Implement parser module", "wf-dw2");
	expect(second.deny).toBeUndefined();
	expect((await show(item)).children ?? []).toHaveLength(0);
	down = false;
	await h.agentCall("wf-dw2", "Read");
	await eventually(async () => ((await show(item)).children as any[] ?? []).length, 1);
});

test("a held done survives a restart: the children are still the agents' and the item closes after them", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const holder = await spawnOf(first, "wf_rt", 1, "Implement parser module", "wf-rt1");
	const second = await spawnOf(first, "wf_rt", 2, "Implement parser module", "wf-rt2");
	const item = refOfPrompt(holder.prompt), child = refOfPrompt(second.prompt);
	await ran(first, "wf-rt2");
	await ran(first, "wf-rt1");
	await handedBack(item);
	await first.end();
	const again = host({ store, session: first.state.session });
	await again.start();
	await again.todo({ op: "view" });
	expect(String((await again.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	await closeDone(child);
	await again.todo({ op: "view" });
	await eventually(async () => (await show(item)).issue.status, "closed");
});

test("the lead is told of the children made since its last result, one line per run and item, and for one agent in the singular", async () => {
	const h = await started();
	await spawnOf(h, "wf_n", 1, "Implement parser module", "wf-n1");
	await spawnOf(h, "wf_n", 2, "Implement parser module", "wf-n2");
	const lines = (await view(h)).split("\n").filter(line => line.includes("through"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("1 agent of Workflow run wf_n works");
	expect(lines[0]).toContain("through a child issue of its own");
	await spawnOf(h, "wf_n", 3, "Implement parser module", "wf-n3");
	const later = (await view(h)).split("\n").filter(line => line.includes("through"));
	expect(later).toHaveLength(1);
	expect(later[0]).toContain("1 agent of Workflow run wf_n works");
});

test("a parked item whose PR merged while its children are open is held, and the lead is told it waits on them", async () => {
	const PR = "https://github.com/o/r/pull/9";
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const holder = await spawnOf(first, "wf_pk", 1, "Implement parser module", "wf-pk1");
	const second = await spawnOf(first, "wf_pk", 2, "Implement parser module", "wf-pk2");
	const item = refOfPrompt(holder.prompt), child = refOfPrompt(second.prompt);
	await ran(first, "wf-pk2");
	await ran(first, "wf-pk1");
	await handedBack(item);
	expect((await first.todo({ op: "block", task: "Implement parser module", reason: "review", evidence: [`pr:${PR}`] })).isError).toBeUndefined();
	await first.end("clear");
	const gh = { exitCode: 0, stdout: JSON.stringify({ state: "MERGED" }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false };
	const again = host({ store, session: first.state.session, before: async (argv: string[]) => argv[0] === "gh" ? gh : undefined });
	await again.start();
	// The line is told once: keep what each result says until it comes.
	let told = "";
	await eventually(async () => { told += await view(again); return told.includes("closing"); }, true);
	expect(told).toContain("is held until its child issues of Workflow agents close");
	expect(told).not.toContain("delayed by Kata's close limit");
	expect((await show(item)).issue.status).toBe("open");
	await closeDone(child);
	await again.todo({ op: "view" });
	await eventually(async () => (await show(item)).issue.status, "closed");
});

// An item held by its first agent and shared with a second: the agent's own close is refused for the second's open child.
async function sharedItem(h: ClaudeHost, run: string) {
	const first = await spawnOf(h, run, 1, "Implement parser module", `${run}-1`);
	const second = await spawnOf(h, run, 2, "Implement parser module", `${run}-2`);
	await ran(h, `${run}-2`);
	await h.agentCall(`${run}-1`, "Read");
	return { holder: `${run}-1`, item: refOfPrompt(first.prompt), child: refOfPrompt(second.prompt) };
}
// Everything the lead is told over its next three todo results.
const toldOver = async (h: ClaudeHost) => (await view(h)) + (await view(h)) + (await view(h));
const landed = async (h: ClaudeHost, item: string) => { await h.todo({ op: "view" }); await eventually(async () => (await show(item)).issue.status, "closed"); };
const finishAndHandBack = async (h: ClaudeHost, holder: string, item: string) => { await h.agentTurn(holder, "Finished the parser."); await handedBack(item); };

test("a held done survives the lead's start of another item", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_s", 1, "Implement parser module", "wf-s1");
	const second = await spawnOf(h, "wf_s", 2, "Implement parser module", "wf-s2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf-s2");
	await ran(h, "wf-s1");
	await handedBack(item);
	expect((await h.todo({ op: "start", task: "Implement parser module" })).isError).toBeUndefined();
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	expect((await h.todo({ op: "start", task: "Document the parser output" })).isError).toBeUndefined();
	await closeDone(child);
	await landed(h, item);
});

test("a close the agent held survives the plugin's own auto-start of the item after the agent's hand back", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_as");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	expect((await h.todo({ op: "done", task: "Document the parser output", message: MESSAGE, evidence: EVIDENCE })).isError).toBeUndefined();
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("an agent's command with more in it than the close, and a dry run, hold nothing", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_nh");
	const chained = await shell(h, holder, `false && kata close ${item} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}"`);
	const dry = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}" --dry`);
	for (const result of [chained, dry]) { expect(result.deny).toBeUndefined(); expect(result.isError).toBe(true); }
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(item)).issue.status).toBe("open");
});

test("an agent's close of an item whose children its agents have closed runs untouched", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_cl", 1, "Implement parser module", "wf_cl-1");
	const second = await spawnOf(h, "wf_cl", 2, "Implement parser module", "wf_cl-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await h.agentCall("wf_cl-2", "Read");
	expect((await agentClose(h, "wf_cl-2", child, "Child done.")).deny).toBeUndefined();
	await h.agentTurn("wf_cl-2", "Finished the child.");
	await h.agentCall("wf_cl-1", "Read");
	const closed = await agentClose(h, "wf_cl-1", item, "Parser written by the first agent.");
	expect(closed.deny).toBeUndefined();
	expect(closed.isError).toBeFalsy();
	expect((await show(item)).issue.status).toBe("closed");
});

test("an agent's Kata MCP close with the children open is denied before it runs, held, and made once they close", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_mc");
	const input = { ref: item, reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "bun test fixture" }] };
	const closed = await h.agentCall(holder, "mcp__kata__kata_close", input);
	expect(closed.deny).toContain(`Your close of ${item} is held`);
	expect(closed.deny).toContain(child);
	expect((await show(item)).issue.status).toBe("open");
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a resume of the agent whose close is held keeps the hold, and its second exit raises no flag", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_rs");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	await h.turnStart(holder);
	await h.agentCall(holder, "Read");
	await h.agentTurn(holder, "Looked again, nothing more to do.");
	await eventually(async () => (await show(item)).issue.metadata["claude.subagent_id"], undefined);
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
});

test("a held close is dropped, and the lead told once, when another agent took the item up", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_tk");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	const third = await spawnOf(h, "wf_tk3", 1, "Implement parser module", "wf_tk3-1");
	expect(refOfPrompt(third.prompt)).toBe(item);
	await h.agentCall("wf_tk3-1", "Read");
	await h.agentTurn("wf_tk3-1", "Took it over.");
	await eventually(async () => (await labelsOf(item)).includes("needs-review"), true);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("another agent took the item up");
	expect((await show(item)).issue.status).toBe("open");
});

test("a held close of a ticket item's agent is dropped when the lead blocks the item", async () => {
	const ticket = await issue("Parser ticket");
	const ref = `${PROJECT}#${ticket}`;
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: [`${ref}: build the parser`] });
	const first = await spawnOf(h, "wf_tb", 1, `${ref}: build the parser`, "wf-tb-1");
	const second = await spawnOf(h, "wf_tb", 2, `${ref}: build the parser`, "wf-tb-2");
	const child = refOfPrompt(second.prompt);
	await ran(h, "wf-tb-2");
	await h.agentCall("wf-tb-1", "Read");
	await agentClose(h, "wf-tb-1", refOfPrompt(first.prompt), "Parser written by the first agent.");
	await finishAndHandBack(h, "wf-tb-1", ticket);
	const blocked = await h.todo({ op: "block", task: `${ref}: build the parser`, reason: "waiting on the review" });
	expect(blocked.isError).toBeUndefined();
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(ticket)).issue.status).toBe("open");
});

test("a drop of an item whose children are open is refused naming them, and the held done it carries stays until the lead blocks the item", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_dr");
	await h.agentTurn(holder, "Finished the parser.");
	await handedBack(item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	const dropped = await h.todo({ op: "drop", task: "Implement parser module" });
	expect(dropped.isError).toBe(true);
	expect(String(dropped.result)).toContain(child);
	expect(String(dropped.result)).toContain("block the item");
	expect((await show(item)).issue.status).toBe("open");
	const blocked = await h.todo({ op: "block", task: "Implement parser module", reason: "waiting" });
	expect(blocked.isError).toBeUndefined();
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(item)).issue.status).toBe("open");
});

test("the lead's block, unblock and start of an item that carries a held done, before any drain, leaves the done dropped", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_bs");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBeUndefined();
	expect((await h.todo({ op: "unblock", task: "Implement parser module" })).isError).toBeUndefined();
	expect((await h.todo({ op: "start", task: "Implement parser module" })).isError).toBeUndefined();
	await closeDone(child);
	await view(h);
	await view(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("another agent's exit on an item the lead's held done stands on is an exit like any other: flagged for review, and the hold was dropped when it took the item", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_lx");
	await finishAndHandBack(h, holder, item);
	expect(String((await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE })).result)).toContain(child);
	const third = await spawnOf(h, "wf_lx3", 1, "Implement parser module", "wf_lx3-1");
	expect(refOfPrompt(third.prompt)).toBe(item);
	await h.agentCall("wf_lx3-1", "Read");
	await h.agentTurn("wf_lx3-1", "Took it over.");
	await eventually(async () => (await labelsOf(item)).includes("needs-review"), true);
	await closeDone(child);
	expect((await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`))).toHaveLength(1);
	expect((await show(item)).issue.status).toBe("open");
});

// The real close the plugin makes once the children close: the host's own Kata calls are watched, and the close that carries `--docbank` is answered as a success without running it (the isolated store has no Docbank).
for (const docbank of [["--docbank", "/reports/parser.pdf"], ["--docbank=/reports/parser.pdf"]]) {
	test(`an agent's close with ${docbank[0]!.includes("=") ? "--docbank=<path>" : "--docbank <path>"} is held and made as written, without the revision guard and the key Kata refuses beside it`, async () => {
		const closes: string[][] = [];
		const h = host({ before: async argv => argv.includes("close") && argv.some(arg => arg.startsWith("--docbank")) ? (closes.push([...argv]), { exitCode: 0, stdout: "", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }) : undefined });
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
		const { holder, item, child } = await sharedItem(h, "wf_db");
		const held = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" ${docbank.join(" ")}`);
		expect(held.deny).toContain(`Your close of ${item} is held`);
		await finishAndHandBack(h, holder, item);
		await closeDone(child);
		await h.todo({ op: "view" });
		await eventually(async () => closes.length, 1);
		expect(closes[0]).toEqual(expect.arrayContaining(["close", item, "--done", "--message", MESSAGE, ...docbank]));
		expect(closes[0]).not.toContain("--if-match");
		expect(closes[0]).not.toContain("--idempotency-key");
	});
}

test("a held close Kata then refuses for another reason (a bad evidence form) is surfaced once with Kata's message, and the item stays open", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_be");
	const held = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" --evidence "not-typed"`);
	expect(held.deny).toContain(`Your close of ${item} is held`);
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	for (let i = 0; i < 4; i++) await view(h);
	const bodies = (await commentsOf(item)).filter(body => body.includes(`gave up closing ${item}`));
	expect(bodies).toHaveLength(1);
	expect(bodies[0]).toMatch(/evidence/i);
	expect((await show(item)).issue.status).toBe("open");
	expect(await labelsOf(item)).toContain("needs-review");
});

test("a lead's block Kata refuses while the holder runs keeps the holder's held close: its exit stays quiet and the close lands", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_rb");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	expect((await h.todo({ op: "block", task: "Implement parser module", reason: "waiting on the review" })).isError).toBe(true);
	await finishAndHandBack(h, holder, item);
	expect((await show(item)).issue.metadata["work.attention"]).not.toBe("needs-human");
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a hand back that wrote nothing (the teammate was no longer the agent's) leaves the hold on the item as it was held: the drain drops it for the teammate, not for a status the hand back never wrote", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_nw");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	// The hook denies at once and queues the hold's record (with its read of the item): let it land before the test moves the teammate.
	await view(h);
	await text(["meta", "set", item, "teammate", "someone-else"]);
	await h.agentTurn(holder, "Finished the parser.");
	await handedBack(item);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("its teammate changed in Kata");
	expect((await show(item)).issue.status).toBe("open");
});

test("a held close whose item also has an open child no agent of the run closes is dropped at the drain: the item is flagged for review with a note naming both, and the lead is told once", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_oc");
	const own = await issue("The ticket's own sub-issue", { parent: item });
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain(own);
	await eventually(async () => (await labelsOf(item)).includes("needs-review"), true);
	const notes = (await commentsOf(item)).filter(body => body.includes(`close held for ${item} was dropped`));
	expect(notes).toHaveLength(1);
	expect(notes[0]).toContain(own);
	await closeDone(own);
	await toldOver(h);
	expect((await show(item)).issue.status).toBe("open");
});

test("an agent's close is held while a child issue for a sharing agent is still being made", async () => {
	let armed = false;
	const gate = holdKata(args => armed && args.includes("create") && args.includes("--parent"));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const first = await spawnOf(h, "wf_mk", 1, "Implement parser module", "wf_mk-1");
	const item = refOfPrompt(first.prompt);
	await h.agentCall("wf_mk-1", "Read");
	armed = true;
	const second = spawnOf(h, "wf_mk", 2, "Implement parser module", "wf_mk-2");
	await gate.entered;
	expect((await agentClose(h, "wf_mk-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	armed = false;
	gate.release();
	const child = refOfPrompt((await second).prompt);
	await ran(h, "wf_mk-2");
	await finishAndHandBack(h, "wf_mk-1", item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a hold survives a restart while its run's child agent is still unfinished: the drain before the records come back does not drop it", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const holder = await spawnOf(first, "wf_rr", 1, "Implement parser module", "wf_rr-1");
	const second = await spawnOf(first, "wf_rr", 2, "Implement parser module", "wf_rr-2");
	const item = refOfPrompt(holder.prompt), child = refOfPrompt(second.prompt);
	await first.agentCall("wf_rr-2", "Read");
	await first.agentCall("wf_rr-1", "Read");
	expect((await agentClose(first, "wf_rr-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(first, "wf_rr-1", item);
	await first.end();
	const again = host({ store, session: first.state.session });
	await again.start();
	await again.todo({ op: "view" });
	expect(await toldOver(again)).not.toContain("was dropped");
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(again, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a second drop of a stuck hold on one item is told again", async () => {
	const h = await started();
	for (const [run, own] of [["wf_s1", "first own"], ["wf_s2", "second own"]] as const) {
		const { holder, item, child } = await sharedItem(h, run);
		const sub = await issue(`The ${own} sub-issue`, { parent: item });
		expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
		await finishAndHandBack(h, holder, item);
		await closeDone(child);
		const told = (await toldOver(h)).split("\n").filter(line => line.includes(`close held for ${item} was dropped`));
		expect(told).toHaveLength(1);
		expect(told[0]).toContain(sub);
		await closeDone(sub);
		await h.todo({ op: "view" });
	}
});

test("an agent's close is denied at once while the core's queue is busy, and the hold is recorded when the queue frees", async () => {
	const gate = holdKata();
	let armed = false;
	const h = host({ before: (argv, init) => armed ? gate.before(argv, init) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
	const { holder, item, child } = await sharedItem(h, "wf_bq");
	armed = true;
	const busy = h.todo({ op: "view" });
	await gate.entered;
	armed = false;
	const began = performance.now();
	const closed = await agentClose(h, holder, item, "Parser written by the first agent.");
	expect(performance.now() - began).toBeLessThan(4000);
	expect(closed.deny).toContain("is held");
	expect((await show(item)).issue.status).toBe("open");
	gate.release();
	await busy;
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
}, 20_000);

test("an agent whose first tool is the denied close keeps the hold: its exit is no idle one", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_fu", 1, "Implement parser module", "wf_fu-1");
	const second = await spawnOf(h, "wf_fu", 2, "Implement parser module", "wf_fu-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf_fu-2");
	expect((await agentClose(h, "wf_fu-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_fu-1", item);
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("an agent cut off after its close was held keeps the hold: the close lands once the children close and nothing is flagged", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_ab");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await h.agentTurn(holder, "", { isAborted: true });
	await handedBack(item);
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});
