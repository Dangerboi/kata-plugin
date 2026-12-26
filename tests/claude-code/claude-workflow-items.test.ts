import { expect, test } from "bun:test";
import { LIMITS } from "../../plugins/claude-code/core/limits";
import { KEYS, PROJECT, pausedClock, savedSessions } from "./claude-fixture";
import { eventually, holdKata, notifyHas } from "../support/kata-fixture";
import { workflowKata, launch, ran, tagged, view, labelled, toldOver } from "./claude-workflow-host";

// Workflow agents tracked by default, against a real Kata: an agent whose prompt names nothing gets an item from its label, which the plugin settles.
const store = workflowKata();
const { host, show, sh, text, commentsOf, closesOf, sessionParents, issue, binary, started, itemsOf, itemOfLabel } = store;

const REFUSED = { exitCode: 7, stdout: "", stderr: '{"error":{"kind":"daemon_unavailable","code":"daemon_unavailable","message":"selected daemon is unavailable while connecting","exit_code":7}}\n', isStdoutTruncated: false, isStderrTruncated: false };
const spawnOfRun = (run: string, index: number, description: string, prompt = "Look around.") => ({ tool_use_id: `toolu_${run}`, workflow: { runId: run, agentIndex: index }, prompt, description });
// A test that makes and settles nine items or more runs their Kata commands one after another, which on a loaded machine outlasts the runner's limit.
const MANY_ITEMS_MS = 60_000, MANY_SETTLE_MS = 30_000;

test("an agent's long label cut inside an emoji drops the whole emoji from its item's title", async () => {
	const h = await started(), name = "n".repeat(119);
	await launch(h, `export const meta = { name: "cut" };\nagent({ prompt: "Look around" });`, "toolu_wf_cut");
	await labelled(h, "wf_cut", 1, `${name}🚀`, "wf-cut", "Look around and report.", "toolu_wf_cut");
	await eventually(async () => (await itemsOf(h)).some(c => c.title === name), true);
});

test("nine agents of one run that name nothing each get an item from their label, closed as done with their report; the agent is told no issue", async () => {
	const h = await started();
	await launch(h, `export const meta = { name: "research" };\nagent({ prompt: "Look around" });`, "toolu_wf_nine");
	const ids = Array.from({ length: 9 }, (_, i) => `wf-n${i + 1}`);
	const first = await labelled(h, "wf_nine", 1, "read:1", ids[0], "Look around and report.", "toolu_wf_nine");
	expect(tagged(first.prompt)).not.toContain("Your Kata issue is");
	for (const [i, id] of ids.entries()) {
		if (i > 0) await labelled(h, "wf_nine", i + 1, `read:${i + 1}`, id, "Look around and report.", "toolu_wf_nine");
		await ran(h, id);
	}
	await eventually(async () => ((await itemsOf(h)).filter(c => c.metadata["todo.phase"] === "Workflow: research").map(c => c.status)), Array(9).fill("closed"), MANY_SETTLE_MS);
	const made = (await itemsOf(h)).filter(c => c.metadata["todo.phase"] === "Workflow: research");
	expect(made.map(c => c.title).sort()).toEqual(ids.map((_, i) => `read:${i + 1}`).sort());
	for (const c of made) {
		expect(c.closed_reason).toBe("done");
		const shown = await show(c.qualified_id ?? c.short_id);
		expect(shown.issue.metadata[KEYS.run]).toBe("wf_nine");
		expect(shown.issue.metadata[KEYS.workflowName]).toBe("research");
		expect(shown.issue.metadata[KEYS.subagent]).toBeUndefined();
		expect((shown.comments ?? []).some((comment: any) => comment.body.includes("Done reading."))).toBe(true);
	}
	expect(new Set(made.map(c => (c.metadata ?? {})[KEYS.runAgent])).size).toBe(9);
	// Who each agent is goes with the create of its item: no write of its own follows.
	const sent = h.calls.map(c => c.argv.join(" "));
	expect(sent.filter(line => /\bcreate\b/.test(line) && line.includes(`${KEYS.workflowName}=research`))).toHaveLength(9);
	expect(sent.filter(line => line.includes("meta set") && [KEYS.run, KEYS.runAgent, KEYS.workflowName, KEYS.name].some(key => line.includes(key)))).toEqual([]);
	// Nor does any other mark of the assignment: making an item is the one write.
	expect(sent.filter(line => line.includes("meta set") && [KEYS.subagent, "teammate"].some(key => line.includes(key)))).toEqual([]);
	const refs = made.map(c => String(c.qualified_id ?? c.short_id));
	expect(sent.filter(line => / claim /.test(line) && refs.some(ref => line.includes(` claim ${ref} `)))).toEqual([]);
	// The plan's own items are not touched, and the lead is told once.
	expect((await itemsOf(h)).filter(c => c.metadata["todo.phase"] !== "Workflow: research").map(c => c.status)).toEqual(["open", "open"]);
	const told = (await view(h)).split("\n").filter(line => line.includes("Workflow run wf_nine added"));
	expect(told).toHaveLength(1);
	expect(told[0]).toContain("9 plan items");
	expect((await view(h)).includes("Workflow run wf_nine")).toBe(false);
}, MANY_ITEMS_MS);

test("an item whose agent answered nothing is closed without claiming a report on it", async () => {
	const h = await started();
	await labelled(h, "wf_mute", 1, "read:mute", "wf-mute");
	await h.agentCall("wf-mute", "Read");
	await h.agentTurn("wf-mute", "");
	await eventually(async () => (await itemOfLabel(h, "read:mute"))?.status, "closed");
	const item = await itemOfLabel(h, "read:mute");
	const closes = JSON.stringify(await closesOf(item.qualified_id ?? item.short_id));
	expect(closes).toContain("no report or comment of its was found on this issue");
	expect(closes).not.toContain("its report is on this issue");
});

test("an agent with no label goes by its item's title, and the plugin's close of the item is under its teammate", async () => {
	const h = await started();
	await labelled(h, "wf_anon", 3, "", "wf-anon");
	await ran(h, "wf-anon");
	await eventually(async () => (await itemOfLabel(h, "Workflow agent 3"))?.status, "closed");
	const item = await itemOfLabel(h, "Workflow agent 3");
	const ref = item.qualified_id ?? item.short_id;
	const report = (await show(ref)).comments[0];
	expect(report.body).toContain("Workflow agent 3");
	expect(report.body).not.toContain("toolu_");
	const [close] = await closesOf(ref);
	expect(report.teammate).not.toContain("toolu_");
	// Kata 0.24.0 takes a close's teammate but does not name it in the event.
	if (await notifyHas(store, "--if-from")) expect(close.attributed_teammate).toBe(report.teammate);
	const said = JSON.stringify(close);
	expect(said).toContain("Workflow agent 3 of the Workflow run wf_anon, finished");
	expect(said).toContain("Workflow agent 3, run wf_anon");
	// The close's idempotency key still holds the agent's own id.
	expect(close.payload.message).not.toContain("toolu_");
});

test("two agents with the same label, and an agent relaunched under the same label, each get their own item", async () => {
	const h = await started();
	await labelled(h, "wf_same", 1, "scan", "wf-same1");
	await labelled(h, "wf_same", 2, "scan", "wf-same2");
	await ran(h, "wf-same1");
	await ran(h, "wf-same2");
	await eventually(async () => (await itemsOf(h)).filter(c => c.title === "scan").map(c => c.status), ["closed", "closed"]);
	// A later run with the same label finds the closed items and makes new ones.
	await labelled(h, "wf_same_again", 1, "scan", "wf-same3", "Look around and report.", "toolu_again");
	expect((await itemsOf(h)).filter(c => c.title === "scan")).toHaveLength(3);
	expect((await itemsOf(h)).filter(c => c.title === "scan" && c.status === "open")).toHaveLength(1);
});

test("with no plan, the items of a run go under the automatic parent, whose body lists no agent", async () => {
	const h = host();
	await h.start();
	await labelled(h, "wf_auto", 1, "read:a", "wf-a1");
	await labelled(h, "wf_auto", 2, "read:b", "wf-a2");
	const [parent] = await sessionParents("claude", h.state.session, true);
	const shown = await show(parent.short_id);
	expect((shown.children as any[]).map(c => c.title).sort()).toEqual(["read:a", "read:b"]);
	expect(shown.issue.body ?? "").not.toMatch(/^- /m);
	await ran(h, "wf-a1");
	await ran(h, "wf-a2");
	await eventually(async () => ((await show(parent.short_id)).children as any[]).map(c => c.status), ["closed", "closed"]);
});

test("an agent that creates the item under a parent the audit already closed still has its item", async () => {
	const h = host();
	await h.start();
	await labelled(h, "wf_cl", 1, "read:a", "wf-cl1");
	await ran(h, "wf-cl1");
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => ((await show(parent.short_id)).children as any[]).map(c => c.status), ["closed"]);
	await h.todo({ op: "view" });
	await labelled(h, "wf_cl", 2, "read:b", "wf-cl2");
	expect(((await show(parent.short_id)).children as any[]).map(c => c.title).sort()).toEqual(["read:a", "read:b"]);
});

test("an agent that fails or is stopped after working leaves its item blocked and flagged stuck with the reason, and the lead hears nothing per agent", async () => {
	const h = await started();
	await labelled(h, "wf_f", 1, "read:fail", "wf-f1");
	await labelled(h, "wf_f", 2, "read:stop", "wf-f2");
	await h.agentCall("wf-f1", "Read");
	await h.agentTurn("wf-f1", "", { reason: "error" });
	await h.agentCall("wf-f2", "Read");
	await h.agentTurn("wf-f2", "Halfway there.", { isAborted: true });
	await eventually(async () => (await itemOfLabel(h, "read:fail"))?.metadata[KEYS.subagent], undefined);
	await eventually(async () => (await itemOfLabel(h, "read:stop"))?.metadata[KEYS.subagent], undefined);
	for (const [label, said] of [["read:fail", "read:fail failed"], ["read:stop", "read:stop was stopped"]] as const) {
		const item = await itemOfLabel(h, label);
		expect(item.status).toBe("open");
		const shown = await show(item.qualified_id ?? item.short_id);
		expect(shown.issue.metadata["todo.status"]).toBe("blocked");
		expect(shown.issue.metadata["work.attention"]).toBe("stuck");
		expect(shown.issue.metadata["work.attention_msg"]).toContain(said);
		expect((shown.comments ?? []).some((c: any) => c.body.startsWith("Report from subagent"))).toBe(true);
	}
	expect(await view(h)).not.toContain("finding");
	// The plugin's own block is no wait: the agent that goes on takes its item up again and finishes it.
	await h.spawn({ prompt: "Go on", resume: { agentId: "wf-f1" } }, "wf-f1");
	await h.agentCall("wf-f1", "Read");
	await h.agentTurn("wf-f1", "Done after the retry.");
	await eventually(async () => (await itemOfLabel(h, "read:fail")).status, "closed");
});

test("an agent that ran no tool and said nothing, or whose spawn another hook denied, has its item closed as wontfix", async () => {
	const h = await started();
	await labelled(h, "wf_nil", 1, "read:idle", "wf-nil1");
	await h.agentTurn("wf-nil1", "");
	await eventually(async () => (await itemOfLabel(h, "read:idle"))?.status, "closed");
	expect((await itemOfLabel(h, "read:idle")).closed_reason).toBe("wontfix");
	const denied = await h.spawn({ tool_use_id: "toolu_wf_nil", workflow: { runId: "wf_nil", agentIndex: 2 }, prompt: "Look around.", description: "read:denied" }, "wf-nil2", () => ({ deny: "refused by another hook" }));
	expect(denied.deny).toBe("refused by another hook");
	await h.idle();
	expect(await itemOfLabel(h, "read:denied")).toBeUndefined();
});

test("agents started together start before any item is made; one that ends first still has its report on its own closed item, and a denied spawn has none", async () => {
	let holding = false;
	const gate = holdKata(args => holding && args.includes("create"));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	// No wait of a hook ever runs out: a spawn or tool call that waited for an item would not return.
	pausedClock(h.$);
	holding = true;
	const answered = Promise.withResolvers<void>();
	const denied = h.spawn({ tool_use_id: "toolu_wf_par", workflow: { runId: "wf_par", agentIndex: 13 }, prompt: "Look around.", description: "read:denied" }, "wf-p13", () => {
		answered.resolve();
		return { deny: "refused by another hook" };
	});
	const ids = Array.from({ length: 12 }, (_, i) => `wf-p${i + 1}`);
	await Promise.all(ids.map((id, i) => h.spawn({ tool_use_id: "toolu_wf_par", workflow: { runId: "wf_par", agentIndex: i + 1 }, prompt: "Look around.", description: `read:${i + 1}` }, id)));
	await answered.promise;
	await h.agentCall("wf-p12", "Read");
	const last = h.agentTurn("wf-p12", "Done first.");
	expect((await itemsOf(h)).map(c => c.title)).toEqual(["Implement parser module"]);
	gate.release();
	await last;
	expect((await denied).deny).toBe("refused by another hook");
	for (const id of ids.slice(0, 11)) await ran(h, id);
	const made = async () => (await itemsOf(h)).filter(c => c.title.startsWith("read:"));
	await eventually(async () => (await made()).map(c => c.status), Array(12).fill("closed"), MANY_SETTLE_MS);
	expect((await made()).map(c => c.title).sort()).toEqual(ids.map((_, i) => `read:${i + 1}`).sort());
	const first = (await made()).find(c => c.title === "read:12")!;
	expect(first.closed_reason).toBe("done");
	const shown = await show(first.qualified_id ?? first.short_id);
	expect((shown.comments ?? []).some((c: any) => c.body.includes("Done first."))).toBe(true);
}, MANY_ITEMS_MS);

test("an agent with no description gets a title from its place in the run", async () => {
	const h = await started();
	await labelled(h, "wf_nd", 4, "", "wf-nd4");
	expect(await itemOfLabel(h, "Workflow agent 4")).toBeDefined();
});

test("an agent whose prompt says to leave its issue open keeps the quiet hand back and its item open", async () => {
	const h = await started();
	await labelled(h, "wf_lo", 1, "read:keep", "wf-lo1", "Look around and report. Leave the Kata issue open.");
	await ran(h, "wf-lo1");
	await eventually(async () => (await itemOfLabel(h, "read:keep"))?.metadata[KEYS.subagent], undefined);
	expect((await itemOfLabel(h, "read:keep")).status).toBe("open");
});

test("a prompt that quotes an item, names a ticket or has its own Kata task line gets no second item", async () => {
	const h = await started();
	const quoted = await labelled(h, "wf_q", 1, "read:quoted", "wf-q1", 'Work on "Implement parser module"');
	expect(tagged(quoted.prompt)).toContain("Your Kata issue is");
	await labelled(h, "wf_q", 2, "read:own", "wf-q2", "Port it.\nKata task: Port module alpha");
	const items = await itemsOf(h);
	expect(items.map(c => c.title).sort()).toEqual(["Document the parser output", "Implement parser module", "Port module alpha"]);
	expect(items.find(c => c.title === "read:quoted")).toBeUndefined();
});

test("a prompt that cites only the plan parent is tracked", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	await labelled(h, "wf_pp", 1, "read:parent", "wf-pp1", `Work for ${PROJECT}#${parent.short_id}: look around.`);
	expect(await itemOfLabel(h, "read:parent")).toBeDefined();
});

test("a Kata: untracked line, or workflowItems off, leaves an agent untracked with its report on the plan parent and one line for the run", async () => {
	// One host at a time: the mod's runtime is the last one registered.
	for (const [options, prompt, id] of [[{ kataExecutable: binary, workflowItems: false }, "Look around and report.", "wf-off1"], [undefined, "Look around and report.\nKata: untracked", "wf-mk1"]] as const) {
		const h = options ? host({ options }) : host();
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module"] });
		const spawned = await labelled(h, "wf_off", 1, "read:off", id, prompt);
		expect(tagged(spawned.prompt)).not.toContain("Your Kata issue is");
		await ran(h, id);
		const [parent] = await sessionParents("claude", h.state.session, true);
		let seen = "";
		await eventually(async () => { seen += await view(h); return (await commentsOf(parent.short_id)).some(body => body.includes("Done reading.")); }, true);
		expect((await itemsOf(h)).map(c => c.title)).toEqual(["Implement parser module"]);
		expect(seen.split("\n").filter(line => line.includes("1 agent of Workflow run wf_off ran untracked"))).toHaveLength(1);
	}
});

test("a Kata task line is honoured with workflowItems off", async () => {
	const off = host({ options: { kataExecutable: binary, workflowItems: false } });
	await off.start();
	await off.todo({ op: "init", items: ["Implement parser module"] });
	await labelled(off, "wf_offk", 1, "read:k", "wf-offk1", "Port it.\nKata task: Port module alpha");
	expect((await itemsOf(off)).map(c => c.title)).toContain("Port module alpha");
});

test("a todo init that leaves out items of a run's agents is not refused", async () => {
	const h = await started();
	await labelled(h, "wf_init", 1, "read:a", "wf-i1");
	const out = await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output", "A third task"] });
	expect(out.isError, String(out.result)).toBeUndefined();
});

test("a claim made after some agents spawned adopts the issue: their items move to it and the automatic parent is retired", async () => {
	const h = host();
	await h.start();
	for (let i = 1; i <= 5; i++) await labelled(h, "wf_ad", i, `read:${i}`, `wf-ad${i}`);
	const [old] = await sessionParents("claude", h.state.session, true);
	const adopted = await issue("Adopted plan");
	const command = `kata claim ${adopted}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	await h.todo({ op: "view" });
	await eventually(async () => ((await show(adopted)).children as any[] ?? []).length, 5);
	for (let i = 6; i <= 9; i++) await labelled(h, "wf_ad", i, `read:${i}`, `wf-ad${i}`);
	expect(((await show(adopted)).children as any[]).map(c => c.title).sort()).toEqual(Array.from({ length: 9 }, (_, i) => `read:${i + 1}`).sort());
	const retired = (await show(old.short_id)).issue;
	expect(retired.status).toBe("closed");
	expect(retired.closed_reason).toBe("superseded");
});

// Titles of their own: Kata 0.24 answers a title it already has with a refusal, and the plugin then sends the create again.
test("an agent spawned while the items of others are being made waits for no more than the create under way", async () => {
	const held: (() => void)[] = [], reached = Promise.withResolvers<void>();
	let holding = false;
	const h = host({ before: async (argv: string[]) => {
		if (holding && argv.includes("create")) await new Promise<void>(go => { held.push(go); reached.resolve(); });
		return undefined;
	} });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	pausedClock(h.$);
	holding = true;
	await Promise.all(Array.from({ length: 12 }, (_, i) => h.spawn(spawnOfRun("wf_late", i + 1, `late:${i + 1}`), `wf-l${i + 1}`)));
	await reached.promise;
	const late = h.spawn(spawnOfRun("wf_late", 13, "late:13"), "wf-l13");
	// One create answers; the eleven after it stay held.
	held.shift()!();
	await late;
	holding = false;
	for (const go of held.splice(0)) go();
	await h.idle();
	expect((await itemsOf(h)).filter(c => c.title.startsWith("late:"))).toHaveLength(13);
});

test("an ended agent whose item was made does not wait for, or make, the items of the others that ended", async () => {
	const held: (() => void)[] = [];
	let holding = false;
	const h = host({ before: async (argv: string[]) => {
		if (holding && argv.includes("create")) await new Promise<void>(go => held.push(go));
		return undefined;
	} });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	pausedClock(h.$);
	holding = true;
	await Promise.all(Array.from({ length: 12 }, (_, i) => h.spawn(spawnOfRun("wf_end", i + 1, `ended:${i + 1}`), `wf-e${i + 1}`)));
	await eventually(async () => held.length, 1);
	// Agent 1's item lands; the next create is under way.
	held.shift()!();
	await eventually(async () => held.length, 1);
	const ends: Promise<unknown>[] = [];
	// Not awaited: the end of an agent whose item is still to be made waits for it.
	for (const i of [4, 5, 6, 1]) {
		await h.agentCall(`wf-e${i}`, "Read");
		ends.push(h.agentTurn(`wf-e${i}`, `Done by ${i}.`));
	}
	const exits = () => (savedSessions(h.store).snapshot(h.state.session)?.delegates ?? []).filter((r: any) => r.exited).length;
	await eventually(async () => exits(), 4);
	const late = h.spawn(spawnOfRun("wf_end", 13, "ended:13"), "wf-e13");
	// One create answers; every later one stays held.
	held.shift()!();
	await late;
	holding = false;
	for (const go of held.splice(0)) go();
	await Promise.all(ends);
	await h.idle();
	for (const i of [1, 4, 5, 6]) await eventually(async () => (await itemOfLabel(h, `ended:${i}`))?.status, "closed");
});

test("an automatic parent stays open while the items of ended agents are still to be made", async () => {
	const held: (() => void)[] = [];
	let holding = false;
	const h = host({ before: async (argv: string[]) => {
		if (holding && argv.includes("create") && argv.some(arg => arg.startsWith("auto:"))) {
			const { promise, resolve } = Promise.withResolvers<void>();
			held.push(resolve);
			await promise;
		}
		return undefined;
	} });
	await h.start();
	pausedClock(h.$);
	holding = true;
	await Promise.all(Array.from({ length: 12 }, (_, i) => h.spawn(spawnOfRun("wf_auto", i + 1, `auto:${i + 1}`), `wf-a${i + 1}`)));
	await eventually(async () => held.length, 1);
	// Agent 1's item lands; the next create is under way.
	held.shift()!();
	await eventually(async () => held.length, 1);
	const [parent] = await sessionParents("claude", h.state.session, true);
	const ends: Promise<unknown>[] = [];
	for (const i of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
		await h.agentCall(`wf-a${i}`, "Read");
		ends.push(h.agentTurn(`wf-a${i}`, `Done by ${i}.`));
	}
	await h.agentCall("wf-a1", "Read");
	ends.push(h.agentTurn("wf-a1", "Done by 1."));
	const exits = () => (savedSessions(h.store).snapshot(h.state.session)?.delegates ?? []).filter((r: { exited?: unknown }) => r.exited).length;
	await eventually(async () => exits(), 12);
	// Creates land one by one until agent 1's settle has had its turn between two of them; the next create under way says it is over.
	const children = async () => ((await show(parent.short_id)).children ?? []) as { title: string; status: string }[];
	while (!(await children()).some(c => c.title === "auto:1" && c.status === "closed")) {
		held.shift()!();
		await eventually(async () => held.length, 1);
	}
	expect((await show(parent.short_id)).issue.status).toBe("open");
	holding = false;
	for (const go of held.splice(0)) go();
	await Promise.all(ends);
	await h.idle();
	await eventually(async () => (await children()).filter(c => c.status === "closed").length, 12, MANY_SETTLE_MS);
	await h.idle();
	await eventually(async () => (await show(parent.short_id)).issue.status, "closed");
}, MANY_ITEMS_MS);

test("a /clear while items are still to be made makes them under the plan of the session it leaves", async () => {
	let holding = false;
	const gate = holdKata(args => holding && args.includes("create"));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const session = h.state.session;
	const [old] = await sessionParents("claude", session, true);
	pausedClock(h.$);
	holding = true;
	await Promise.all([1, 2, 3].map(i => h.spawn(spawnOfRun("wf_clear", i, `cleared:${i}`), `wf-c${i}`)));
	await gate.entered;
	const next = crypto.randomUUID();
	const cleared = h.fire("session.load", { messages: [] }, async () => { await h.end("clear"); h.state.session = next; return { id: next }; });
	gate.release();
	await cleared;
	await h.idle();
	const made = ((await show(old.short_id)).children as any[]).filter(c => c.title.startsWith("cleared:"));
	expect(made.map(c => c.title).sort()).toEqual(["cleared:1", "cleared:2", "cleared:3"]);
	expect(made.map(c => c.status)).toEqual(["open", "open", "open"]);
});

test("a spawn another hook denies after its item's create was sent leaves that item closed as wontfix", async () => {
	let holding = false;
	const gate = holdKata(args => holding && args.includes("create"));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	pausedClock(h.$);
	holding = true;
	const denied = h.spawn(spawnOfRun("wf_sent", 1, "read:sent"), "wf-sent1", async () => {
		await gate.entered;
		return { deny: "refused by another hook" };
	});
	await gate.entered;
	gate.release();
	await denied;
	await eventually(async () => (await itemOfLabel(h, "read:sent"))?.closed_reason, "wontfix");
});

for (const worked of [true, false]) {
	test(`a process killed while an item is still to be made ${worked ? "makes it at the resume, with the report of the agent" : "leaves none open for an agent that did nothing"}`, async () => {
		let holding = false;
		const gate = holdKata(args => holding && args.includes("create"));
		const h = host({ before: gate.before });
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module"] });
		pausedClock(h.$);
		holding = true;
		await h.spawn(spawnOfRun("wf_kill", 1, "read:kill"), "wf-kill1");
		await gate.entered;
		if (worked) {
			await h.agentCall("wf-kill1", "Read");
			// The turn's end waits for the item, which the killed process never gets.
			void h.agentTurn("wf-kill1", "Done before the kill.");
		}
		const saved = () => JSON.stringify(savedSessions(h.store).snapshot(h.state.session)?.delegates ?? []);
		await eventually(async () => saved().includes(worked ? "Done before the kill." : "itemDue"), true);
		h.cancelTimers();
		const resumed = host({ store: h.store, held: h.kept(), session: h.state.session });
		await resumed.start();
		await resumed.idle();
		// Whether the create that was cut off landed is not known, so its item is looked up under its key and closed.
		if (!worked) return void await eventually(async () => (await itemOfLabel(resumed, "read:kill"))?.status, "closed");
		await eventually(async () => {
			const item = await itemOfLabel(resumed, "read:kill");
			return !!item && (await commentsOf(item.qualified_id ?? item.short_id)).some(body => body.includes("Done before the kill."));
		}, true);
	});
}

test("a create Kata refuses when the agent ends leaves its record owed, and the next drain makes the item", async () => {
	let down = false;
	const h = host({ before: async (argv: string[]) => down && argv.includes("create") ? REFUSED : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	down = true;
	await labelled(h, "wf_owe", 1, "read:owed", "wf-owe1");
	await h.agentCall("wf-owe1", "Read");
	await h.agentTurn("wf-owe1", "");
	await h.idle();
	expect(await itemOfLabel(h, "read:owed")).toBeUndefined();
	down = false;
	await h.stop();
	await eventually(async () => (await itemOfLabel(h, "read:owed"))?.closed_reason, "done");
});

const INTERNAL = { ...REFUSED, exitCode: 1, stderr: '{"error":{"kind":"internal","code":"internal","message":"something went wrong","exit_code":1}}\n' };
const INVALID = { ...REFUSED, exitCode: 3, stderr: '{"error":{"kind":"validation","message":"create.default_priority must be an integer between 0 and 4","exit_code":3}}\n' };
const UNAVAILABLE = { ...REFUSED, exitCode: 1, stderr: '{"error":{"kind":"internal","code":"access_unavailable","message":"federation access decision unavailable","exit_code":1}}\n' };
// A `kata` that dies answers with no error envelope, after it may have made the item.
const DIED = { ...REFUSED, exitCode: 2, stderr: "panic: runtime error\n" };
for (const [name, failure] of [["a passing error", INTERNAL], ["a code the plugin does not know", UNAVAILABLE], ["no answer from Kata", DIED]] as const) {
	test(`a create that fails once with ${name} leaves the record owed, and the item is made`, async () => {
		let creates = 0;
		const h = host({ before: async (argv: string[]) => argv.includes("create") && argv.includes("read:once") && creates++ === 0 ? failure : undefined });
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module"] });
		await labelled(h, "wf_once", 1, "read:once", "wf-once1");
		await h.agentTurn("wf-once1", "The parser reads one line at a time.");
		await eventually(async () => (await itemOfLabel(h, "read:once"))?.closed_reason, "done");
		const item = await itemOfLabel(h, "read:once");
		expect((await commentsOf(item.qualified_id ?? item.short_id)).some(body => body.includes("one line at a time"))).toBe(true);
	});
}

for (const landed of [true, false]) test(`a refusal after a create that got no answer ${landed ? "takes the item the create made" : "gives the item up when none was made"}`, async () => {
	const label = landed ? "read:landed" : "read:lost";
	let creates = 0;
	const h = host({ before: async (argv: string[]) => {
		if (!argv.includes("create") || !argv.includes(label)) return undefined;
		if (creates++) return INVALID;
		// The first create reaches Kata or not; its answer is lost either way.
		if (landed) await text(argv.slice(1));
		return DIED;
	} });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	await labelled(h, "wf_twice", 1, label, "wf-twice1");
	await h.agentCall("wf-twice1", "Read");
	await h.agentTurn("wf-twice1", "The parser reads one line at a time.");
	await h.idle();
	await h.stop();
	const [parent] = await sessionParents("claude", h.state.session, true);
	if (landed) await eventually(async () => (await itemOfLabel(h, label))?.closed_reason, "done");
	else expect(await itemOfLabel(h, label)).toBeUndefined();
	const place = landed ? await itemOfLabel(h, label) : parent;
	await eventually(async () => (await commentsOf(place.qualified_id ?? place.short_id)).some(body => body.includes("one line at a time")), true);
});

test("an item Kata answers it cannot make is given up for good: no later tool call creates it or offers todo, and the report goes to the plan parent", async () => {
	let creates = 0;
	const h = host({ before: async (argv: string[]) => argv.includes("create") && argv.includes("read:never") ? (creates++, INVALID) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	await labelled(h, "wf_never", 1, "read:never", "wf-never1");
	await h.agentCall("wf-never1", "Read");
	await h.idle();
	expect(await h.offer("todo", "wf-never1")).toBe(false);
	await h.agentTurn("wf-never1", "The parser reads one line at a time.");
	await h.idle();
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => (await commentsOf(parent.short_id)).some(body => body.includes("one line at a time")), true);
	await h.stop();
	await h.idle();
	expect(creates).toBe(1);
	expect(await toldOver(h)).toContain("of Workflow run wf_never ran untracked");
});

test("an issue the agent made under the plan parent is not taken for its item when Kata refuses the item", async () => {
	let refusing = false;
	const h = host({ before: async (argv: string[]) => argv.includes("create") && argv.includes("read:own") ? refusing ? INVALID : DIED : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const [parent] = await sessionParents("claude", h.state.session, true);
	const agent = await labelled(h, "wf_own", 1, "read:own", "wf-own1");
	expect(tagged(agent.prompt)).not.toContain("Your Kata issue is");
	const command = `kata create "Bug the agent found" --parent ${parent.qualified_id ?? parent.short_id} --priority 1`;
	await h.agentCall("wf-own1", "Bash", { command }, async (e: { command: string }) => ({ ...e, isError: (await sh(e.command)).code !== 0 }));
	expect((await itemOfLabel(h, "Bug the agent found")).metadata.teammate).toBeTruthy();
	refusing = true;
	await h.agentTurn("wf-own1", "Found a bug.");
	await h.idle();
	await h.stop();
	await eventually(async () => (await commentsOf(parent.qualified_id ?? parent.short_id)).some(body => body.includes("Found a bug.")), true);
	expect((await itemOfLabel(h, "Bug the agent found")).status).toBe("open");
	expect(await itemOfLabel(h, "read:own")).toBeUndefined();
});

test("a tool call does not wait for the item of an agent whose first create failed", async () => {
	let failing = false, holding = false;
	const gate = holdKata(args => holding && args.includes("create"));
	const h = host({ before: async (argv: string[], init: any) => failing && argv.includes("create") ? REFUSED : gate.before(argv, init) });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	failing = true;
	await labelled(h, "wf_nw", 1, "read:nowait", "wf-nw1");
	failing = false;
	holding = true;
	pausedClock(h.$);
	await h.agentCall("wf-nw1", "Read");
	gate.release();
	await eventually(async () => (await itemOfLabel(h, "read:nowait"))?.title, "read:nowait");
});

test("under a closed explicit plan parent no item is made or taken, and the lead is told why", async () => {
	const h = host();
	await h.start();
	const parent = await issue("Closed plan");
	const command = `kata claim ${parent}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	await h.todo({ op: "view" });
	expect((await sh(`kata close ${parent} --wontfix --message "The test abandoned this plan before any agent of the Workflow run was started."`)).code).toBe(0);
	await labelled(h, "wf_shut", 1, "read:shut", "wf-shut1");
	await ran(h, "wf-shut1");
	await h.idle();
	expect((await sh("kata list --status all --all --json")).stdout).not.toContain("read:shut");
	expect((await show(parent)).issue.metadata?.[KEYS.subagent]).toBeUndefined();
	const told = (await view(h)).split("\n").find(line => line.includes(`${parent} is closed`));
	expect(told).toContain("read:shut");
});

test("an agent past the run's cap of items is briefed as untracked before it starts", async () => {
	const limits = LIMITS as { workflowItemsPerRun: number }, cap = limits.workflowItemsPerRun;
	limits.workflowItemsPerRun = 1;
	try {
		const h = await started();
		await labelled(h, "wf_cap", 1, "read:in", "wf-cap1");
		const past = await labelled(h, "wf_cap", 2, "read:past", "wf-cap2");
		expect(tagged(past.prompt)).toContain("no Kata issue");
	} finally {
		limits.workflowItemsPerRun = cap;
	}
});

test("at the cap, an agent that waits to read the plan parent comes after those whose items are still to be made", async () => {
	const limits = LIMITS as { workflowItemsPerRun: number }, cap = limits.workflowItemsPerRun;
	limits.workflowItemsPerRun = 2;
	try {
		// The first two items stay to be made: Kata does not answer their creates.
		const h = host({ before: async (argv: string[]) => argv.includes("create") && (argv.includes("read:1") || argv.includes("read:2")) ? REFUSED : undefined });
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module"] });
		const [parent] = await sessionParents("claude", h.state.session, true);
		for (let i = 1; i <= 2; i++) await labelled(h, "wf_due", i, `read:${i}`, `wf-d${i}`);
		const third = await labelled(h, "wf_due", 3, "read:3", "wf-d3", `task: ${PROJECT}#${parent.short_id}\nLook around.`);
		expect(tagged(third.prompt)).toContain("no Kata issue");
		expect(await itemOfLabel(h, "read:3")).toBeUndefined();
	} finally {
		limits.workflowItemsPerRun = cap;
	}
});

test("when the spawn check did not answer, a prompt naming a ticket outside the plan still waits for that assignment", async () => {
	let failing = false, short = "";
	const h = host({ before: async (argv: string[]) => {
		if (!failing || !argv.includes("show") || !argv.some(arg => arg.endsWith(short))) return undefined;
		failing = false;
		return REFUSED;
	} });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	short = await issue("A ticket outside the plan");
	failing = true;
	const spawned = await labelled(h, "wf_un", 1, "ticket work", "wf-un1", `Work on ${PROJECT}#${short}.`);
	expect(failing).toBe(false);
	expect(tagged(spawned.prompt)).toContain(short);
});
