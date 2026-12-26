import { expect, test } from "bun:test";
import { KEYS, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, holdNext, MESSAGE } from "../support/kata-fixture";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { delegatesKata, tagged } from "./claude-delegates-host";
import { daemonUnavailable } from "../support/kata-errors";

// When a subagent's turn end is its exit on the Claude mod, against a real Kata: the settle window and the reports of the turns around it.
const fixture = delegatesKata();
const { host, show, commentsOf, issueOf, labelsOf, started, reportsOn } = fixture;

test("a subagent whose next turn starts inside the settle window never ended: nothing is posted or handed back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-quick-wake");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-quick-wake", "Read");
	await h.agentTurn("agent-quick-wake", "Started the build.", { hold: true });
	await h.turnStart("agent-quick-wake");
	await h.settled();
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	expect(await reportsOn(ref)).toHaveLength(0);
});

test("a turn end that another plugin's hook holds past the next turn's start hands nothing back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-slow-hook");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-slow-hook", "Read");
	const hook = Promise.withResolvers<void>();
	const ending = h.fire("turn.complete", { answer: "Started the build.", durationMs: 1, isAborted: false, turnId: "turn-held", reason: "answer", agentId: "agent-slow-hook" }, async () => {
		await hook.promise;
		return { text: "" };
	});
	await h.turnStart("agent-slow-hook");
	hook.resolve();
	await ending;
	await h.settled();
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	expect(await reportsOn(ref)).toHaveLength(0);
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-slow-hook", "Build passed.");
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports.indexOf("Started the build.")).toBeGreaterThanOrEqual(0);
	expect(reports.indexOf("Build passed.")).toBeGreaterThan(reports.indexOf("Started the build."));
});

// A turn's end held by another plugin's hook: `release` lets it through.
function heldEnd(h: ClaudeHost, agentId: string, end: { answer: string; isAborted: boolean; reason: string }) {
	const hook = Promise.withResolvers<void>();
	const ending = h.fire("turn.complete", { durationMs: 1, turnId: `held-${agentId}`, agentId, ...end }, async () => {
		await hook.promise;
		return { text: "" };
	});
	return () => { hook.resolve(); return ending; };
}

test("a turn end held back leaves the next turn's failure text to that turn's end", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-failure");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-failure", "Read");
	const release = heldEnd(h, "agent-held-failure", { answer: "Started the build.", isAborted: false, reason: "answer" });
	await h.turnStart("agent-held-failure");
	await h.fire("classic.StopFailure", { agent_id: "agent-held-failure", error: "server_error", last_assistant_message: "API Error: the server is overloaded" });
	await release();
	await h.agentTurn("agent-held-failure", "", { reason: "error" });
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports).toContain("Started the build.");
	expect(reports.indexOf("Failed: API Error: the server is overloaded")).toBeGreaterThan(reports.indexOf("Started the build."));
});

test("a turn end held past the whole next turn hands nothing back, and its answer goes with a later report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-past");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-past", "Read");
	const release = heldEnd(h, "agent-held-past", { answer: "Started the build.", isAborted: true, reason: "aborted" });
	await h.turnStart("agent-held-past");
	h.agents[0]!.status = "waiting";
	await h.agentTurn("agent-held-past", "Waiting on the suite.");
	await release();
	await h.idle();
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports).toContain("Waiting on the suite.");
	expect(reports).not.toContain("Started the build.");
	await h.turnStart("agent-held-past");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-held-past", "Build passed.");
	expect((await reportsOn(ref)).join("\n")).toContain("Started the build.");
});

test("an answer held past the turn that finished the subagent is posted as an earlier turn's", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-done");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-done", "Read");
	const release = heldEnd(h, "agent-held-done", { answer: "The parser handles nested input.", isAborted: false, reason: "answer" });
	await h.turnStart("agent-held-done");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-held-done", "Done.");
	await release();
	await h.idle();
	expect((await reportsOn(ref)).join("\n")).toContain("The parser handles nested input.");
});

test("a turn end held back past a session switch keeps its answer", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-switch");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-switch", "Read");
	const release = heldEnd(h, "agent-held-switch", { answer: "Started the build.", isAborted: false, reason: "answer" });
	await h.end("resume");
	h.state.session = crypto.randomUUID();
	await h.prompt("after the switch");
	await h.turnStart("agent-held-switch");
	await release();
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-held-switch", "Build passed.");
	await eventually(async () => (await reportsOn(ref)).join("\n").includes("Build passed."), true);
	expect((await reportsOn(ref)).join("\n")).toContain("Started the build.");
});

test("an answer held back is posted for a subagent that finished in a session the lead has left", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-left");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-left", "Read");
	const release = heldEnd(h, "agent-held-left", { answer: "The parser handles nested input.", isAborted: false, reason: "answer" });
	await h.end("resume");
	h.state.session = crypto.randomUUID();
	await h.prompt("after the switch");
	await h.turnStart("agent-held-left");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-held-left", "Done.");
	await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true);
	await release();
	await h.idle();
	expect((await reportsOn(ref)).join("\n")).toContain("The parser handles nested input.");
});

test("an answer held back whose post met an outage is posted at the lead's next settle", async () => {
	let down = false;
	const h = host({ before: argv => down && argv.includes("comment") ? Promise.resolve(daemonUnavailable()) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-outage");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-outage", "Read");
	const release = heldEnd(h, "agent-held-outage", { answer: "The parser handles nested input.", isAborted: false, reason: "answer" });
	await h.turnStart("agent-held-outage");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-held-outage", "Done.");
	down = true;
	await release();
	await h.idle();
	expect((await reportsOn(ref)).join("\n")).not.toContain("The parser handles nested input.");
	down = false;
	await h.turnComplete();
	await h.idle();
	expect((await reportsOn(ref)).join("\n")).toContain("The parser handles nested input.");
});

test("an answer that arrives while the final settle is posting is posted behind it", async () => {
	let gateRef = "";
	const gate = holdNext(argv => argv.includes("comment") && argv.includes(gateRef));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-held-posting");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-posting", "Read");
	const release = heldEnd(h, "agent-held-posting", { answer: "The parser handles nested input.", isAborted: false, reason: "answer" });
	await h.turnStart("agent-held-posting");
	h.agents[0]!.status = "completed";
	gateRef = ref;
	gate.arm();
	const ending = h.agentTurn("agent-held-posting", "Done.");
	await gate.entered;
	const released = release();
	// The late end reaches its choice while the settle waits on the held comment.
	for (let tick = 0; tick < 2; tick++) await new Promise(resolve => setImmediate(resolve));
	gate.release();
	await Promise.all([ending, released]);
	await h.idle();
	expect((await reportsOn(ref)).join("\n")).toContain("The parser handles nested input.");
});

test("an exit that arrives while an idle settle is posting is queued behind it and settles with its own report", async () => {
	let gateRef = "";
	const gate = holdNext(argv => argv.includes("show") && argv.includes(gateRef));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-queue");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-queue", "Read");
	await h.agentTurn("agent-queue", "First turn: build started.", { hold: true });
	h.agents[0]!.status = "waiting";
	gateRef = ref;
	gate.arm();
	const idling = h.settled();
	await gate.entered;
	const woke = h.turnStart("agent-queue");
	await h.agentTurn("agent-queue", "Second turn: build passed.", { hold: true });
	h.agents[0]!.status = "completed";
	const ending = h.settled();
	// The exit is decided synchronously and queues behind the idle settle, which waits on the held read.
	for (let tick = 0; tick < 2; tick++) await new Promise(resolve => setImmediate(resolve));
	gate.release();
	await Promise.all([idling, ending, woke]);
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
	// The idle settle read the newest report when it posted (a report is the latest turn's answer), and the queued exit settled without posting it again.
	const reports = await reportsOn(ref);
	expect(reports).toHaveLength(1);
	expect(reports[0]).toContain("Second turn: build passed.");
}, 30_000);

test("a non-Workflow agent the engine's list does not show (an agent type that is remote itself) is untracked: its task is rolled back and it does not keep the session busy", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Remote parser" }, "agent-wf-remote", e => ({ model: "haiku", agentId: "agent-wf-remote", prompt: e.prompt }));
	expect(spawned.prompt).toContain("Implement parser module");
	await eventually(async () => (await issueOf(h, "Implement parser module")).metadata[KEYS.subagent], undefined);
	expect((await h.todo({ op: "view" })).result).not.toMatch(/Implement parser module \(.*\) — delegated/);
	expect(h.agents.some(row => row.id === "agent-wf-remote")).toBe(false);
});

test("a stale hand-back mark is not shown once the lead started the task or a new delegate holds it, and it names who handed back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "First parser" }, "agent-stale");
	assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-stale", "Read");
	await h.agentTurn("agent-stale", "Stopped without closing.");
	expect((await h.todo({ op: "view" })).result).toMatch(/Implement parser module \(.*\) — handed back by First parser: review its report/);
	const again = await h.spawn({ prompt: "Implement parser module", description: "Second parser" }, "agent-stale-2");
	assignmentOf(tagged(again.prompt));
	const delegated = (await h.todo({ op: "view" })).result as string;
	expect(delegated).toMatch(/Implement parser module \(.*\) — delegated/);
	expect(delegated).not.toContain("handed back");
	await h.agentCall("agent-stale-2", "Read");
	await h.agentTurn("agent-stale-2", "Stopped too.", { });
	expect((await h.todo({ op: "view" })).result).toMatch(/handed back by Second parser/);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect((await h.todo({ op: "view" })).result).not.toContain("handed back");
});

test("a delegate's folder given as ~/dir is read from the home folder", async () => {
	const dir = `claude-tilde-${crypto.randomUUID()}`;
	const other = path.join(fixture.home, dir);
	mkdirSync(other, { recursive: true });
	writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const h = await started();
		await h.spawn({ prompt: "Document the parser output", description: "Docs", cwd: `~/${dir}` }, "agent-tilde");
		const away = await h.agentCall("agent-tilde", "Bash", { command: "kata list --agent" });
		expect(away.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a Workflow agent the engine's list never shows stays tracked", async () => {
	const h = await started();
	const spawned = await h.spawn({ tool_use_id: "toolu_wf_tracked", workflow: { runId: "wf_9", agentIndex: 1 }, prompt: "Implement parser module", description: "" }, "wf-tracked");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	expect(h.agents).toHaveLength(0);
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	await h.agentCall("wf-tracked", "Read");
	expect((await show(ref)).issue.metadata[KEYS.subagent]).toBeDefined();
});

test("a turn that starts while the settle's list read is pending means the turn end was no exit", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-read-race");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-read-race", "Read");
	await h.agentTurn("agent-read-race", "Started the build.", { hold: true });
	const release = h.holdList();
	const deciding = h.settled();
	await h.turnStart("agent-read-race");
	release();
	await deciding;
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
});

test("a resume spawn while the settle's list read is pending also cancels it", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-resume-race");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-resume-race", "Read");
	await h.agentTurn("agent-resume-race", "Started the build.", { hold: true });
	const release = h.holdList();
	const deciding = h.settled();
	const resumed = h.spawn({ prompt: "Go on", description: "Parser", resume: { agentId: "agent-resume-race" } }, "agent-resume-race");
	release();
	await Promise.all([deciding, resumed]);
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	// A resume may only ask a question: what the turn end marked goes at the run's first tool use.
	await h.agentCall("agent-resume-race", "Read");
	expect(await labelsOf(ref)).not.toContain("needs-review");
});

test("a subagent turn end decided by the clock's timer, with nobody calling for it, is settled when the window ends", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-timer");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-timer", "Read");
	await h.agentTurn("agent-timer", "Done without closing.", { hold: true });
	h.agents[0]!.status = "completed";
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true, 10_000);
});

test("a session end inside the window decides the pending turn end first", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-end-window");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-end-window", "Read");
	await h.agentTurn("agent-end-window", "Waiting on a build.", { hold: true });
	h.agents[0]!.status = "waiting";
	await h.end();
	await h.idle();
	expect((await labelsOf(ref)).includes("needs-review")).toBe(true);
	expect((await show(ref)).issue.metadata[KEYS.subagent]).toBeUndefined();
	expect((await commentsOf(ref)).join("\n")).toContain("Waiting on a build.");
});

for (const reason of ["clear", "resume"]) {
	test(`a /${reason} inside the window decides the pending turn end for the session it leaves, before the session switches`, async () => {
		const h = await started();
		const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, `agent-${reason}-window`);
		const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
		await h.agentCall(`agent-${reason}-window`, "Read");
		await h.agentTurn(`agent-${reason}-window`, "Finished without closing.", { hold: true });
		h.agents[0]!.status = "completed";
		await h.end(reason);
		// The session switches long before the 1 s timer would have fired: only the early decision can find the record.
		h.state.session = crypto.randomUUID();
		await h.prompt("after the switch");
		await eventually(async () => (await show(ref)).issue.metadata.teammate !== teammate, true);
		expect(await labelsOf(ref)).toContain("needs-review");
	});
}

test("the report of a turn end that was cancelled stays ahead of the next turn's report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-interim");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-interim", "Read");
	await h.agentTurn("agent-interim", "Interim words.", { hold: true });
	await h.turnStart("agent-interim");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-interim", "Final words.");
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports).toContain("Interim words.");
	expect(reports.indexOf("Final words.")).toBeGreaterThan(reports.indexOf("Interim words."));
});

test("a failed turn's reason is posted behind the answer of the turn before it, whose end was cancelled", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-cancelled-failure");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-cancelled-failure", "Read");
	await h.agentTurn("agent-cancelled-failure", "Started the build.", { hold: true });
	await h.turnStart("agent-cancelled-failure");
	h.agents[0]!.status = "completed";
	await h.fire("classic.StopFailure", { agent_id: "agent-cancelled-failure", error: "server_error", last_assistant_message: "API Error: the server is overloaded" });
	await h.agentTurn("agent-cancelled-failure", "", { reason: "error" });
	await h.idle();
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports).toContain("Started the build.");
	expect(reports.indexOf("Failed: API Error: the server is overloaded")).toBeGreaterThan(reports.indexOf("Started the build."));
});

test("a delegate's done, drop or block of its own issue by its full id or title is refused", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-full-id");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const full = (await show(ref)).issue.uid;
	const refused = await h.todo({ op: "done", task: full, message: MESSAGE, evidence: EVIDENCE }, "agent-full-id");
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("your assigned issue");
	for (const op of ["done", "drop", "block"]) expect((await h.todo({ op, task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE, reason: "x" }, "agent-full-id")).isError, op).toBe(true);
});

const longReport = "x".repeat(4000);

test("a cancelled turn's report of any length stays ahead of the next turn's whole report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-long-interim");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-long-interim", "Read");
	await h.agentTurn("agent-long-interim", longReport, { hold: true });
	await h.turnStart("agent-long-interim");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-long-interim", "Final words.");
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports).toContain("xxxxxxxx");
	expect(reports.indexOf("Final words.")).toBeGreaterThan(reports.indexOf("xxxxxxxx"));
});

test("an aborted turn after a cancelled one keeps the cancelled turn's report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-abort-interim");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-abort-interim", "Read");
	await h.agentTurn("agent-abort-interim", "Interim words.", { hold: true });
	await h.turnStart("agent-abort-interim");
	await h.agentTurn("agent-abort-interim", "", { isAborted: true });
	expect((await reportsOn(ref)).join("\n")).toContain("Interim words.");
});

test("a turn that starts and ends before the settle of the turn before runs is reported in order", async () => {
	let gateRef = "";
	const gate = holdNext(argv => argv.includes("show") && argv.includes(gateRef));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-order");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-order", "Read");
	h.agents[0]!.status = "completed";
	gateRef = ref;
	gate.arm();
	const first = h.agentTurn("agent-order", "Turn one words.");
	await gate.entered;
	await h.agentTurn("agent-order", "Turn two words.", { hold: true });
	gate.release();
	await first;
	await h.settled();
	await h.idle();
	expect((await labelsOf(ref)).includes("needs-review")).toBe(true);
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports.indexOf("Turn one words.")).toBeGreaterThanOrEqual(0);
	expect(reports.indexOf("Turn two words.")).toBeGreaterThan(reports.indexOf("Turn one words."));
}, 30_000);
