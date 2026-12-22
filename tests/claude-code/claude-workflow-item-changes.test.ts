import { expect, test } from "bun:test";
import { KEYS, PROJECT } from "./claude-fixture";
import { eventually } from "../support/kata-fixture";
import { workflowKata, launch, spawnOf, ran, tagged, view, refOfPrompt, labelled } from "./claude-workflow-host";

// The items the plugin made for a Workflow run's agents, against a real Kata: what later happens to them (closes, resumes, claims, the plan parent).
const { host, show, text, sh, commentsOf, sessionParents, issue, binary, started, itemsOf, closeDone, labelsOf, landed, itemOfLabel } = workflowKata();

test("an auto item's close held for a shared child lands once the child closes", async () => {
	const h = await started();
	await labelled(h, "wf_held", 1, "read:shared", "wf-hd1");
	const second = await h.spawn({ tool_use_id: "toolu_wf_held", workflow: { runId: "wf_held", agentIndex: 2 }, prompt: "Help.\nKata task: read:shared", description: "" }, "wf-hd2");
	const child = refOfPrompt(second.prompt);
	await ran(h, "wf-hd1");
	const item = (await itemOfLabel(h, "read:shared"))!;
	const itemRef = item.qualified_id ?? item.short_id;
	let told = "";
	await eventually(async () => { told += await view(h); return told.includes("still open, so the plugin holds its close"); }, true);
	expect((await show(itemRef)).issue.status).toBe("open");
	await ran(h, "wf-hd2");
	await closeDone(child);
	await landed(h, itemRef);
	expect((await show(itemRef)).issue.closed_reason).toBe("done");
});

test("an auto item agent that ended its turn waiting on a background command and then finished is closed done by the plugin, with no hand back", async () => {
	const h = await started();
	await labelled(h, "wf_bg", 1, "read:bg", "wf-bg1");
	const item = (await itemOfLabel(h, "read:bg"))!;
	const itemRef = item.qualified_id ?? item.short_id;
	await h.agentCall("wf-bg1", "Bash", { command: "sleep 15", run_in_background: true }, (e: any) => ({ ref: 1, result: { stdout: "", stderr: "", backgroundTaskId: "bg1" }, text: "Command running in background with ID: bg1." }));
	await h.agentTurn("wf-bg1", "Started it, waiting.");
	await h.turnStart("wf-bg1");
	h.agents.length = 0;
	await h.agentCall("wf-bg1", "TaskStop", { task_id: "bg1" });
	await h.agentTurn("wf-bg1", "All done now.");
	await h.idle();
	expect((await show(itemRef)).issue.status).toBe("closed");
	const shown = await show(itemRef);
	expect(shown.issue.closed_reason).toBe("done");
	expect(await labelsOf(itemRef)).not.toContain("needs-review");
	expect((shown.comments ?? []).filter((c: any) => c.body.includes("without closing")).length).toBe(0);
});

test("an agent resumed after its item was dropped goes on untracked and its report is kept", async () => {
	const h = await started();
	await labelled(h, "wf_rs", 1, "read:rs", "wf-rs1");
	await h.agentTurn("wf-rs1", "");
	await eventually(async () => (await itemOfLabel(h, "read:rs"))?.status, "closed");
	const resumed = await h.spawn({ prompt: "Try again.", resume: { agentId: "wf-rs1" } }, "wf-rs1");
	expect(resumed.deny).toBeUndefined();
	expect(tagged(resumed.prompt)).not.toContain("Your Kata issue is");
	await h.agentCall("wf-rs1", "Read");
	await h.agentTurn("wf-rs1", "Report after the resume.");
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => (await commentsOf(parent.short_id)).some(body => body.includes("Report after the resume.")), true);
	expect((await itemOfLabel(h, "read:rs")).closed_reason).toBe("wontfix");
});

test("a stopped agent that ran no tool has its item closed as wontfix, not blocked on the host's wording of the stop", async () => {
	const h = await started();
	await labelled(h, "wf_st", 1, "read:st", "wf-st1");
	await h.agentTurn("wf-st1", "", { isAborted: true });
	await eventually(async () => (await itemOfLabel(h, "read:st"))?.status, "closed");
	expect((await itemOfLabel(h, "read:st")).closed_reason).toBe("wontfix");
});

test("a claim of another issue moves the run's items off an explicit parent too, and leaves that parent open", async () => {
	const h = host();
	await h.start();
	const first = await issue("Explicit plan");
	const claim = (ref: string) => { const command = `kata claim ${ref}`; return h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 })); };
	await claim(first);
	await h.todo({ op: "view" });
	for (let i = 1; i <= 3; i++) await labelled(h, "wf_ex", i, `read:${i}`, `wf-ex${i}`);
	expect(((await show(first)).children as any[]).map(c => c.title).sort()).toEqual(["read:1", "read:2", "read:3"]);
	const second = await issue("Second plan");
	await claim(second);
	await h.todo({ op: "view" });
	await eventually(async () => ((await show(second)).children as any[] ?? []).length, 3);
	expect(((await show(first)).children as any[] ?? [])).toHaveLength(0);
	expect((await show(first)).issue.status).toBe("open");
});

test("nine agents of one run under a plan parent with no items each get a closed item carrying the run id and their index", async () => {
	const h = host();
	await h.start();
	const parent = await issue("Empty plan parent");
	const command = `kata claim ${parent}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	await h.todo({ op: "view" });
	await launch(h, `export const meta = { name: "phases" };\nagent({ prompt: "x" });`, "toolu_wf_nine2");
	for (let i = 1; i <= 9; i++) { await labelled(h, "wf_nine2", i, `p${Math.ceil(i / 3)}:agent${i}`, `wf-n2-${i}`, "Look around and report.", "toolu_wf_nine2"); await ran(h, `wf-n2-${i}`); }
	await eventually(async () => ((await show(parent)).children as any[]).map(c => c.status), Array(9).fill("closed"));
	const kids = (await show(parent)).children as any[];
	expect(new Set(kids.map(c => c.metadata[KEYS.runAgent])).size).toBe(9);
	expect(kids.every(c => c.metadata[KEYS.run] === "wf_nine2" && c.metadata["todo.phase"] === "Workflow: phases")).toBe(true);
});

test("when Kata is down at a spawn the item is made on the agent's next use", async () => {
	let down = false;
	const h = host({ before: async (argv: string[]) => down && argv.includes("create") ? { exitCode: 7, stdout: "", stderr: '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"selected daemon is unavailable while connecting","exit_code":7}}\n', isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	down = true;
	const spawned = await labelled(h, "wf_dn2", 1, "read:down", "wf-dn2-1");
	expect(spawned.deny).toBeUndefined();
	expect(await itemOfLabel(h, "read:down")).toBeUndefined();
	down = false;
	await h.agentCall("wf-dn2-1", "Read");
	await eventually(async () => (await itemOfLabel(h, "read:down"))?.title, "read:down");
});

test("two runs with one label each get their own item, and a prompt citing an unmarked ticket is bound to it with no item made", async () => {
	const h = await started();
	await labelled(h, "wf_t1", 1, "scan", "wf-t1a");
	await labelled(h, "wf_t2", 1, "scan", "wf-t2a");
	expect((await itemsOf(h)).filter(c => c.title === "scan")).toHaveLength(2);
	const ticket = `claudetest#${await issue("A ticket")}`;
	const spawned = await labelled(h, "wf_t1", 2, "ticket work", "wf-t1b", `Work on ${ticket}.`);
	expect(tagged(spawned.prompt)).toContain(ticket);
	expect(await itemOfLabel(h, "ticket work")).toBeUndefined();
});

test("an agent left untracked keeps its named teammate, and its issue-less comment carries it; a tracked one's item carries the workflow name", async () => {
	const h = await started();
	await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "x" });`, "toolu_wf_tm");
	await labelled(h, "wf_tm", 1, "scan tm", "wf-tm1", "Look.\nKata: untracked", "toolu_wf_tm");
	const comment = await h.agentCall("wf-tm1", "Bash", { command: "kata comment nowhere --body hi" });
	expect(JSON.stringify(comment)).toContain("scan-tm");
	await labelled(h, "wf_tm", 2, "scan tm two", "wf-tm2", "Look again.", "toolu_wf_tm");
	expect((await itemOfLabel(h, "scan tm two"))?.metadata[KEYS.workflowName]).toBe("research");
});

test("a claim moves only the items of runs this session started, leaving an earlier run's closed item under the automatic parent", async () => {
	const h = host();
	await h.start();
	await labelled(h, "wf_mine", 1, "read:mine", "wf-mine1");
	const [old] = await sessionParents("claude", h.state.session, true);
	const stray = await text(["create", "--parent", `${PROJECT}#${old.short_id}`, "--body", "x", "--meta", "todo.phase=Workflow: earlier", "--meta", `${KEYS.run}=wf_earlier`, "--json", "--", "earlier item"]);
	expect(stray).toContain("earlier item");
	const adopted = await issue("Adopted for runs");
	const command = `kata claim ${adopted}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	await h.todo({ op: "view" });
	await eventually(async () => ((await show(adopted)).children as any[] ?? []).map(c => c.title), ["read:mine"]);
	expect(((await show(old.short_id)).children as any[]).map(c => c.title)).toEqual(["earlier item"]);
	expect((await show(old.short_id)).issue.status).toBe("open");
});

test("a held drop of an item lands as wontfix, and the item is not left recorded as completed", async () => {
	const h = await started();
	await labelled(h, "wf_w9", 1, "read:w9", "wf-w9a");
	const second = await h.spawn({ tool_use_id: "toolu_wf_w9", workflow: { runId: "wf_w9", agentIndex: 2 }, prompt: "Help.\nKata task: read:w9", description: "" }, "wf-w9b");
	const child = refOfPrompt(second.prompt);
	const item = (await itemOfLabel(h, "read:w9"))!;
	const itemRef = item.qualified_id ?? item.short_id;
	await h.agentTurn("wf-w9a", "");
	await ran(h, "wf-w9b");
	await closeDone(child);
	await landed(h, itemRef);
	const shown = await show(itemRef);
	expect(shown.issue.closed_reason).toBe("wontfix");
	expect(shown.issue.metadata["todo.status"]).toBe("abandoned");
});

test("the stop reminder leaves out an item whose close the plugin holds", async () => {
	const h = await started();
	await labelled(h, "wf_rm", 1, "read:held", "wf-rm1");
	await h.spawn({ tool_use_id: "toolu_wf_rm", workflow: { runId: "wf_rm", agentIndex: 2 }, prompt: "Help.\nKata task: read:held", description: "" }, "wf-rm2");
	await ran(h, "wf-rm1");
	let told = "";
	await eventually(async () => { told += await view(h); return told.includes("holds its close"); }, true);
	const stopped = JSON.stringify(await h.stop());
	expect(stopped).toContain("Document the parser output");
	expect(stopped).not.toContain("read:held");
});

test("a claim still moves an item whose agent was rolled back, though the rollback took its run key", async () => {
	const h = host();
	await h.start();
	const spawned = await h.spawn({ tool_use_id: "toolu_wf_rb", workflow: { runId: "wf_rb", agentIndex: 1 }, prompt: "Port it.\nKata task: Port rolled back", description: "" }, "wf-rb1");
	expect(spawned.deny).toBeUndefined();
	await h.agentTurn("wf-rb1", "");
	const [old] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => (await show(old.short_id)).children?.[0]?.metadata?.[KEYS.run], undefined);
	const adopted = await issue("Adopted after rollback");
	const command = `kata claim ${adopted}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	await h.todo({ op: "view" });
	await eventually(async () => ((await show(adopted)).children as any[] ?? []).map(c => c.title), ["Port rolled back"]);
	expect((await show(old.short_id)).issue.status).toBe("closed");
});

test("a Workflow agent whose prompt marks the plan parent: tracked, it works an item of its own and the lead is told; untracked, it is bound to the parent as read-only", async () => {
	const on = await started();
	const [parent] = await sessionParents("claude", on.state.session, true);
	const prompt = `task: ${PROJECT}#${parent.short_id}\nLook around and report.`;
	const tracked = await spawnOf(on, "wf_pt", 1, prompt, "wf-pt1");
	expect(tagged(tracked.prompt)).toContain(`${PROJECT}#${parent.short_id} is the lead's plan parent: read it, don't close it`);
	expect(await itemsOf(on)).toContainEqual(expect.objectContaining({ title: expect.stringContaining("Workflow agent") }));
	expect((await view(on)).split("\n").filter(line => line.includes("is this session's plan parent"))).toHaveLength(1);
	const off = host({ options: { kataExecutable: binary, workflowItems: false } });
	await off.start();
	await off.todo({ op: "init", items: ["Implement parser module"] });
	const [offParent] = await sessionParents("claude", off.state.session, true);
	const bound = await spawnOf(off, "wf_pt2", 1, `task: ${PROJECT}#${offParent.short_id}\nLook around and report.`, "wf-pt2");
	expect(tagged(bound.prompt)).toContain(`${PROJECT}#${offParent.short_id} is the lead's plan parent: read it, don't close it; the lead closes it.`);
	expect(tagged(bound.prompt)).not.toContain("you have no Kata issue");
	await ran(off, "wf-pt2");
	expect((await view(off)).split("\n").filter(line => line.includes("is this session's plan parent"))).toHaveLength(1);
});

test("a Workflow run that marks the plan parent is told once across separate exits, tracked and untracked agents alike", async () => {
	const h = host({ options: { kataExecutable: binary, workflowItems: false } });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const [parent] = await sessionParents("claude", h.state.session, true);
	const prompt = `task: ${PROJECT}#${parent.short_id}\nLook around.`;
	let told = 0;
	for (const i of [1, 2, 3]) {
		await spawnOf(h, "wf_sep", i, prompt, `wf-sep-${i}`);
		await ran(h, `wf-sep-${i}`);
		told += (await view(h)).split("\n").filter(line => line.includes("plan parent")).length;
	}
	expect(told).toBe(1);
});
