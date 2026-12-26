import { expect, test } from "bun:test";
import { KEYS, SESSION_KEYS } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, fakeAgentsview, holdNext, MESSAGE } from "../support/kata-fixture";
import { quote } from "../../core/shell-lex";
import { delegatesKata, tagged } from "./claude-delegates-host";

// Idle teammates and held subagents on the Claude mod, against a real Kata: reports, hand backs and the automatic parent.
const { host, show, commentsOf, sh, sessionParents, issueOf, labelsOf, started, planReports, reportsOn } = delegatesKata();

test("a teammate woken while its idle settle waits on Kata is not handed back", async () => {
	let gateRef = "";
	const gate = holdNext(argv => argv.includes("show") && argv.includes(gateRef));
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-race");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-race", "Read");
	gateRef = ref;
	gate.arm();
	const idling = h.agentTurn("agent-race", "Waiting for the lead's answer.");
	await gate.entered;
	const waking = h.turnStart("agent-race");
	gate.release();
	await Promise.all([idling, waking]);
	const view = await show(ref);
	expect(view.issue.metadata.teammate).toBe(teammate);
	expect(view.issue.metadata[KEYS.subagent]).toBeDefined();
	expect(await labelsOf(ref)).not.toContain("needs-review");
	const comments = (await commentsOf(ref)).join("\n");
	expect(comments).not.toContain("without closing");
	expect(comments).not.toContain("undefined");
	expect(comments).toContain("Waiting for the lead's answer.");
}, 30_000);

test("an idle teammate is ended with the session: its issue is handed back for review", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-idle-end");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-idle-end", "Read");
	await h.agentTurn("agent-idle-end", "Waiting for the lead's answer.");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	await h.end();
	// The end waits only so long for Kata (the engine's 1.5 s chain); what it leaves unfinished completes after it returns.
	await eventually(async () => { const issue = (await show(ref)).issue; return !issue.metadata[KEYS.subagent] && (await labelsOf(ref)).includes("needs-review"); }, true);
	const after = await show(ref);
	expect(after.issue.status).toBe("open");
	expect(after.issue.metadata.teammate).not.toBe(teammate);
	expect(after.issue.metadata[KEYS.subagent]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
});

test("a session that only delegates, and has no request text, gets an automatic parent titled by its first delegate, then by what two delegates share, with a body line each", async () => {
	const h = host();
	await h.start();
	await h.spawn({ prompt: "Check the docs", description: "Audit docs links", name: "docs-a" }, "agent-title-a");
	const [parent] = await sessionParents("claude", h.state.session, true);
	let issue = (await show(parent.qualified_id)).issue;
	expect(issue.title).toBe("Audit docs links");
	expect(issue.body).toContain("Todo plan from claude session");
	expect(issue.body).toContain("- docs-a: Audit docs links");
	await h.spawn({ prompt: "Check the guides", description: "Audit docs guides", name: "docs-b" }, "agent-title-b");
	issue = (await show(parent.qualified_id)).issue;
	expect(issue.title).toBe("Audit docs");
	expect(issue.body).toContain("Todo plan from claude session");
	expect(issue.body).toContain("- docs-a: Audit docs links");
	expect(issue.body).toContain("- docs-b: Audit docs guides");
	await h.spawn({ prompt: "Check the tests", description: "Audit tests", name: "docs-c" }, "agent-title-c");
	issue = (await show(parent.qualified_id)).issue;
	expect(issue.title).toBe("Audit docs");
	expect(issue.body).toContain("- docs-c: Audit tests");
	await h.agentTurn("agent-title-a", "Links fine.");
	issue = (await show(parent.qualified_id)).issue;
	expect(issue.body.split("\n").filter((line: string) => line.startsWith("- "))).toHaveLength(3);
});

test("two delegates with nothing in common retitle the parent with the first one's description and a count", async () => {
	const h = host();
	await h.start();
	await h.spawn({ prompt: "Survey one", description: "Survey build scripts" }, "agent-count-a");
	await h.spawn({ prompt: "Survey two", description: "Read changelog" }, "agent-count-b");
	const [parent] = await sessionParents("claude", h.state.session, true);
	expect((await show(parent.qualified_id)).issue.title).toBe("Survey build scripts (2 delegates)");
});

test("a parent the lead's plan has tasks under keeps its title when a later delegate is listed", async () => {
	const h = host();
	await h.start();
	await h.spawn({ prompt: "Survey one", description: "Survey build scripts", name: "s-one" }, "agent-keep-a");
	await h.todo({ op: "init", items: ["Implement parser module"] });
	await h.spawn({ prompt: "Read it", description: "Read changelog", name: "s-two" }, "agent-keep-b");
	const [parent] = await sessionParents("claude", h.state.session, true);
	const issue = (await show(parent.qualified_id)).issue;
	expect(issue.title).toBe("Survey build scripts");
	expect(issue.body).toContain("- s-two: Read changelog");
});

test("two delegates with the same description are both listed", async () => {
	const h = host();
	await h.start();
	await h.spawn({ prompt: "One", description: "Check links", name: "same" }, "agent-same-a");
	await h.spawn({ prompt: "Two", description: "Check links", name: "same" }, "agent-same-b");
	const [parent] = await sessionParents("claude", h.state.session, true);
	expect((await show(parent.qualified_id)).issue.body.split("\n").filter((l: string) => l === "- same: Check links")).toHaveLength(2);
});

test("an idle untracked teammate does not keep the automatic parent open at session end, and its later idle reports land on that parent", async () => {
	const h = host();
	await h.start();
	await h.spawn({ prompt: "Survey the unrelated build system", description: "Scout", isTeammate: true }, "agent-scout-idle");
	await h.agentTurn("agent-scout-idle", "First idle: plain make.");
	const [parent] = await sessionParents("claude", h.state.session, true);
	await h.turnStart("agent-scout-idle");
	await h.agentTurn("agent-scout-idle", "Second idle: no generated files.");
	expect(await planReports(h)).toEqual([
		"Report from subagent Scout:\n\nFirst idle: plain make.",
		"Report from subagent Scout (after a follow-up):\n\nSecond idle: no generated files.",
	]);
	await h.end();
	expect((await show(parent.qualified_id)).issue).toMatchObject({ status: "closed", closed_reason: "wontfix" });
});

test("a delegate that takes its issue back after a hand back clears the review label, the flag and its notice", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-clear");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-clear", "Read");
	await h.agentTurn("agent-clear", "First stop.");
	let issue = (await show(ref)).issue;
	expect(issue.metadata["work.attention"]).toBe("needs-human");
	expect(await labelsOf(ref)).toContain("needs-review");
	await h.turnStart("agent-clear");
	expect(await labelsOf(ref)).toContain("needs-review");
	await h.agentCall("agent-clear", "Read");
	const back = await show(ref);
	expect(back.issue.metadata.teammate).toBe(teammate);
	expect(back.issue.metadata["work.attention"]).toBe("ok");
	expect(back.issue.metadata["work.attention_msg"]).toBeUndefined();
	expect(await labelsOf(ref)).not.toContain("needs-review");
	expect(Object.keys(back.issue.metadata).filter(key => key.startsWith("notify"))).toEqual([]);
});

test("an ended teammate whose issue is closed is not taken back, and its later turn ends post nothing on the closed issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-closed");
	const { ref, close, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-closed", "Bash", { command: "ls" });
	const closed = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.agentTurn("agent-closed", "Closed it.");
	await h.turnStart("agent-closed");
	await h.agentCall("agent-closed", "Read");
	await h.agentTurn("agent-closed", "Later words after the close.");
	expect((await show(ref)).issue).toMatchObject({ status: "closed" });
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect((await commentsOf(ref)).join("\n")).not.toContain("Later words after the close.");
});

test("an idle settle that Kata refused is finished by the session end, which hands the teammate's issue back", async () => {
	let failFor = "";
	const h = host({ before: async (argv: string[]) => failFor && argv.includes("show") && argv.includes(failFor) ? { exitCode: 1, stdout: "", stderr: "kata is busy", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-pending-end");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-pending-end", "Read");
	failFor = ref;
	await h.agentTurn("agent-pending-end", "Idle while Kata is busy.");
	failFor = "";
	await h.end();
	await eventually(async () => { const issue = (await show(ref)).issue; return !issue.metadata[KEYS.subagent] && (await labelsOf(ref)).includes("needs-review") && (await commentsOf(ref)).join("\n").includes("Idle while Kata is busy."); }, true);
	const after = await show(ref);
	expect(after.issue.metadata.teammate).not.toBe(teammate);
	expect(after.issue.metadata[KEYS.subagent]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).toContain("Idle while Kata is busy.");
}, 30_000);

test("a teammate's report whose idle settle kept failing is posted with the report of the turn that follows", async () => {
	let failFor = "";
	const h = host({ before: async (argv: string[]) => failFor && argv.includes("show") && argv.includes(failFor) ? { exitCode: 1, stdout: "", stderr: "kata is busy", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-held");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held", "Read");
	failFor = ref;
	await h.agentTurn("agent-held", "First turn words.");
	await h.turnStart("agent-held");
	failFor = "";
	await h.agentTurn("agent-held", "Second turn words.");
	const comments = (await commentsOf(ref)).join("\n");
	expect(comments).toContain("First turn words.");
	expect(comments).toContain("Second turn words.");
}, 30_000);

test("a report held back by a failed idle settle is posted when the session ends before another turn", async () => {
	let failFor = "";
	const h = host({ before: async (argv: string[]) => failFor && argv.includes("show") && argv.includes(failFor) ? { exitCode: 1, stdout: "", stderr: "kata is busy", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-held-end");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-end", "Read");
	failFor = ref;
	await h.agentTurn("agent-held-end", "Held words before the end.");
	await h.turnStart("agent-held-end");
	failFor = "";
	await h.end();
	expect((await commentsOf(ref)).join("\n")).toContain("Held words before the end.");
}, 30_000);

test("a drop of a phase that holds a delegated task changes none of the phase's tasks", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Document the parser output", description: "Writer" }, "agent-phase");
	const delegated = assignmentOf(tagged(spawned.prompt)).ref;
	const dropped = await h.todo({ op: "drop", phase: "Tasks", message: "Dropping the whole phase for now." });
	expect(JSON.stringify(dropped)).toContain("delegate");
	expect((await issueOf(h, "Implement parser module")).status).toBe("open");
	expect((await show(delegated)).issue.status).toBe("open");
}, 30_000);

test("a held report and the next turn's report are two comments, each whole", async () => {
	let failFor = "";
	const h = host({ before: async (argv: string[]) => failFor && argv.includes("show") && argv.includes(failFor) ? { exitCode: 1, stdout: "", stderr: "kata is busy", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-held-cut");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-held-cut", "Read");
	failFor = ref;
	await h.agentTurn("agent-held-cut", `FIRST ${"a".repeat(100_000)}`);
	await h.turnStart("agent-held-cut");
	failFor = "";
	const second = `SECOND ${"b".repeat(90_000)}`;
	await h.agentTurn("agent-held-cut", second);
	const comments = (await commentsOf(ref)).join("\n");
	expect(comments).not.toContain("(cut at 160000 characters)");
	expect(comments).toContain(second);
	expect(comments.indexOf(second)).toBeGreaterThan(comments.indexOf(`FIRST ${"a".repeat(100_000)}`));
}, 30_000);

test("a subagent's issue gets its archive id once the spawn returns; a teammate's gets none; a resumed run keeps the id it had", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "ab12cd");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await eventually(async () => (await show(ref)).issue.metadata[KEYS.archive], "agent-ab12cd");
	expect((await show(ref)).issue.metadata[SESSION_KEYS.session]).toBe(h.state.session);
	await h.spawn({ prompt: "Also handle empty input.", resume: { agentId: "ab12cd" } }, "ab12cd");
	expect((await show(ref)).issue.metadata[KEYS.archive]).toBe("agent-ab12cd");
	const team = await h.spawn({ prompt: "Document the parser output", description: "Docs", isTeammate: true }, "team01");
	const teamRef = assignmentOf(tagged(team.prompt)).ref;
	await h.agentCall("team01", "Read", { file_path: "README.md" });
	expect((await show(teamRef)).issue.metadata[KEYS.subagent]).toBeDefined();
	expect((await show(teamRef)).issue.metadata[KEYS.archive]).toBeUndefined();
});

test("AgentsView labels: the lead's bare session id carries its plan parent, a subagent's agent-<id> its issue at its first tool use, and the run is not tied to the event's own run", async () => {
	const av = fakeAgentsview();
	process.env.KATA_AGENTSVIEW_LABELS = "on";
	const h = await started({ before: argv => argv[0] === "agentsview" ? av.run(argv.slice(1), { cwd: "", timeout: 0 }).then(r => ({ exitCode: r.code, stdout: r.stdout, stderr: r.stderr ?? "" })) : undefined });
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => av.labels, [`${h.state.session} kata=${parent.qualified_id}`]);
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "ab12cd");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("ab12cd", "Read", { file_path: "src/parser.ts" });
	await eventually(async () => av.labels.slice(1), [`agent-ab12cd kata=${ref}`]);
	expect(h.background.map(argv => argv[0])).toEqual(["agentsview", "agentsview"]);
	expect(h.calls.filter(c => c.argv[0] === "agentsview")).toEqual([]);
});

test("a teammate's report is not posted after its own comment of the turn or after its issue closed, and the next turn that left none is", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-quiet");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	const base = close!.replace(/ close .*$/, "");
	const reports = async () => (await commentsOf(ref)).filter(body => body.startsWith("Report from subagent"));
	await h.agentCall("agent-quiet", "Read");
	await h.agentTurn("agent-quiet", "First idle words.");
	expect(await reports()).toHaveLength(1);
	const own = await sh(`${base} comment ${quote(ref)} --body ${quote("My own note of the turn.")}`);
	expect(own.code, own.stderr).toBe(0);
	await h.turnStart("agent-quiet");
	await h.agentTurn("agent-quiet", "Same words as my note.");
	expect(await reports()).toHaveLength(1);
	await h.turnStart("agent-quiet");
	await h.agentTurn("agent-quiet", "A turn with no note of its own.");
	expect(await reports()).toHaveLength(2);
	const closed = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.turnStart("agent-quiet");
	await h.agentTurn("agent-quiet", "Chatter after the close.");
	expect(await reports()).toHaveLength(2);
	expect((await commentsOf(ref)).join("\n")).not.toContain("Chatter after the close.");
});

test("a subagent whose turn ends while the engine holds it for background work is idle: its report is posted and it keeps its issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-waits");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-waits", "Read");
	// The engine shows `running` when it raises turn.complete and `waiting` once the task is finalized: the decision reads it after the window.
	await h.agentTurn("agent-waits", "Build started, waiting on it.", { hold: true });
	h.agents[0]!.status = "waiting";
	await h.settled();
	let issue = (await show(ref)).issue;
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["todo.status"]).toBe("in_progress");
	expect(issue.metadata[KEYS.subagent]).toBeDefined();
	expect(await labelsOf(ref)).not.toContain("needs-review");
	const idle = (await commentsOf(ref)).join("\n");
	expect(idle).toContain("Build started, waiting on it.");
	expect(idle).not.toContain("without closing");
	expect((await h.todo({ op: "view" })).result).toMatch(/Implement parser module \(.*\) — delegated/);
	h.agents[0]!.status = "completed";
	await h.turnStart("agent-waits");
	await h.agentTurn("agent-waits", "Build passed, stopping.");
	issue = (await show(ref)).issue;
	expect(issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).toContain("Build passed, stopping.");
});

test("a subagent the engine lists as idle, not waiting, exits: an ended agent that can be resumed holds no issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-resumable");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-resumable", "Read");
	await h.agentTurn("agent-resumable", "Done, nothing closed.", { hold: true });
	h.agents[0]!.status = "idle";
	await h.settled();
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
});

test("a subagent held on background work posts no second report after its own comment, and none once it closed its issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	const base = close!.replace(/ close .*$/, "");
	const wait = async (words: string) => {
		await h.turnStart("agent-bg");
		h.agents[0]!.status = "running";
		await h.agentTurn("agent-bg", words, { hold: true });
		h.agents[0]!.status = "waiting";
		await h.settled();
	};
	await h.agentCall("agent-bg", "Read");
	await wait("First: build started.");
	expect(await reportsOn(ref)).toHaveLength(1);
	await wait("Second: still building.");
	expect(await reportsOn(ref)).toHaveLength(2);
	const own = await sh(`${base} comment ${quote(ref)} --body ${quote("My own note of the turn.")}`);
	expect(own.code, own.stderr).toBe(0);
	await h.turnStart("agent-bg");
	h.agents[0]!.status = "completed";
	await h.agentTurn("agent-bg", "Build passed, I wrote my note.");
	expect(await reportsOn(ref)).toHaveLength(2);
	expect((await commentsOf(ref)).join("\n")).not.toContain("Build passed, I wrote my note.");

	const next = await h.spawn({ prompt: "Document the parser output", description: "Docs" }, "agent-bg-closed");
	const second = assignmentOf(tagged(next.prompt));
	await h.agentCall("agent-bg-closed", "Read");
	h.agents[1]!.status = "running";
	await h.agentTurn("agent-bg-closed", "Docs under way.", { hold: true });
	h.agents[1]!.status = "waiting";
	await h.settled();
	const closed = await sh(`${second.close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.turnStart("agent-bg-closed");
	h.agents[1]!.status = "completed";
	await h.agentTurn("agent-bg-closed", "Chatter after the close.");
	expect(await reportsOn(second.ref)).toHaveLength(1);
	expect((await commentsOf(second.ref)).join("\n")).not.toContain("Chatter after the close.");
});

test("a teammate's first turn that closes its issue posts no report on it", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-first-close");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-first-close", "Read");
	const closed = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.agentTurn("agent-first-close", "Closed it, here is what I did.");
	expect(await reportsOn(ref)).toHaveLength(0);
});

test("a follow-up turn of a teammate that commented on its own in an earlier turn posts its report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-unknown-finding");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	const base = close!.replace(/ close .*$/, "");
	await h.agentCall("agent-unknown-finding", "Read");
	const own = await sh(`${base} comment ${quote(ref)} --body ${quote("An early note.")}`);
	expect(own.code, own.stderr).toBe(0);
	await h.agentTurn("agent-unknown-finding", "Idle after the note.");
	await h.turnStart("agent-unknown-finding");
	await h.agentTurn("agent-unknown-finding", "A later turn with no note of its own.");
	expect((await reportsOn(ref)).join("\n")).toContain("A later turn with no note of its own.");
});
