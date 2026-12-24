import { expect, test } from "bun:test";
import { KEYS, PROJECT } from "./claude-fixture";
import { assignmentOf, eventually } from "../support/kata-fixture";
import { workflowKata, launch, spawnOf, ran, tagged, view, refOfPrompt } from "./claude-workflow-host";

// The Workflow tool on the Claude mod, against a real Kata: how a run's agents are tracked and bound, and the child issues of a shared item.
const { host, show, commentsOf, sessionParents, issue, binary, started, itemsOf, handedBack } = workflowKata();

test("the launch line says the run is tracked, under the plan parent or an automatic one, and says why not when workflowItems is off", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const tracked = await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Scan the repo" });`);
	expect(tracked.context?.join("\n")).toContain(`agents are tracked under ${PROJECT}#${parent.short_id}`);
	expect(tracked.context?.join("\n")).toContain("Kata: untracked");
	const bare = host();
	await bare.start();
	expect((await launch(bare, `agent({ prompt: "Scan the repo" });`)).context?.join("\n")).toContain("an automatic parent is made at the first agent");
	const off = host({ options: { kataExecutable: binary, workflowItems: false } });
	await off.start();
	expect((await launch(off, `agent({ prompt: "Scan the repo" });`)).context?.join("\n")).toContain("workflowItems option is off");
});

test("a Workflow agent labelled after an item its prompt never names does not take that item", async () => {
	const h = await started();
	const before = (await itemsOf(h)).find(item => item.title === "Implement parser module")!.short_id;
	const spawned = await h.spawn({ tool_use_id: "toolu_wf_label", workflow: { runId: "wf_label", agentIndex: 1 }, prompt: "Look around and report.", description: "Implement parser module" }, "wf-label");
	expect(spawned.prompt).toBe("Look around and report.");
	await h.idle();
	expect((await show(before)).issue.metadata[KEYS.subagent]).toBeUndefined();
	expect((await itemsOf(h)).filter(item => item.title === "Implement parser module")).toHaveLength(2);
});

test("the agents of a Workflow run left out of tracking are told as one line", async () => {
	const h = await started();
	for (const [i, id] of ["wf-u1", "wf-u2", "wf-u3"].entries()) {
		await spawnOf(h, "wf_u", i + 1, "Please look around the repository.\nKata: untracked", id);
		await ran(h, id);
	}
	const lines = (await view(h)).split("\n").filter(line => line.includes("Workflow run wf_u"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("3 agents of Workflow run wf_u ran untracked");
	expect((await view(h)).includes("Workflow run wf_u")).toBe(false);
	expect(await itemsOf(h)).toHaveLength(2);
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

test("a remote or failed Workflow launch records no wait", async () => {
	for (const [id, result, marked] of [["toolu_remote", { status: "remote_launched", taskId: "r" }, false], ["toolu_failed", { status: "async_launched", error: "no such script" }, false], ["toolu_ok", { status: "async_launched", taskId: "k" }, true]] as const) {
		const other = await started();
		await other.todo({ op: "start", task: "Implement parser module" });
		await other.fire("tool.call", { tool: "Workflow", tool_use_id: id, script: "x" }, () => ({ result }));
		expect((await view(other)).includes("waiting on Workflow"), id).toBe(marked);
	}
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
		expect(shown.issue.metadata[KEYS.run]).toBe("wf_c");
		expect(shown.issue.metadata[KEYS.subagent]).toBeDefined();
	}
	expect(tagged(second.prompt)).toContain(`Context only: ${item}`);
	// The first agent still holds the item.
	expect((await show(item)).issue.metadata[KEYS.run]).toBe("wf_c");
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
	await h.idle();
	expect((await show(child)).issue.status).toBe("closed");
	expect((await show(child)).issue.closed_reason).toBe("wontfix");
	expect((await show(refOfPrompt(first.prompt))).issue.status).toBe("open");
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
	await h.idle();
	expect((await show(child)).issue.status).toBe("closed");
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
