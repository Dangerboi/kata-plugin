import { expect, test } from "bun:test";
import { runtime } from "../../plugins/claude-code/src/lead";
import { entering, KEYS, pausedClock, PROJECT, savedSessions } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, holdKata, holdNext, MESSAGE, MISSING_ID } from "../support/kata-fixture";
import { daemonUnavailable } from "../support/kata-errors";
import { slotAddress } from "../../core/inbox";
import { delegatesKata, tagged, agentCall } from "./claude-delegates-host";

// A delegate and the plan on the Claude mod, against a real Kata: its own todo, what it is offered, the lead's view of its task, sessions.
const fixture = delegatesKata();
const { host, kata, show, text, sessionParents, binary, labelsOf, started, planReports } = fixture;

test("a subagent works its own issue through todo, and one without an issue is told it has none", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-todo");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const init = await h.todo({ op: "init", items: ["Write the parser", "Test the parser"] }, "agent-todo");
	expect(init.isError, init.result).toBeUndefined();
	expect(((await show(ref)).children as any[]).map(child => child.title).sort()).toEqual(["Test the parser", "Write the parser"]);
	const done = await h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE }, "agent-todo");
	expect(done.isError, done.result).toBeUndefined();
	expect(done.result).toContain("[x] Write the parser");
	expect((await show(ref)).issue.status).toBe("open");
	expect((await h.todo({ op: "view" })).result).toContain("Document the parser output");

	const loose = await h.spawn({ prompt: "Survey the build scripts" }, "agent-loose");
	expect(tagged(loose.prompt)).toContain("you have no Kata issue");
	const refused = await h.todo({ op: "view" }, "agent-loose");
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("the lead updates the plan");
	expect((await h.todo({ op: "view" }, "agent-never-spawned")).isError).toBe(true);
});

// A subagent that plans under its own issue and finishes the plan has not closed that issue, and the todo tool never does: it must be told.
test("a subagent whose own plan is done is told its issue stays open and that it closes it itself, once", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-own");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.todo({ op: "init", ref, items: ["Write the parser"] }, "agent-own");
	const done = await h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE }, "agent-own");
	expect(done.isError, done.result).toBeUndefined();
	expect(done.result).toContain(ref);
	expect(done.result).toContain("stays open");
	expect(done.result).toContain("close it yourself");
	expect((await show(ref)).issue.status).toBe("open");
	expect((await h.todo({ op: "view" }, "agent-own")).result).not.toContain("stays open");
});

test("a subagent whose lead said to leave the issue open is not told to close it when its plan is done", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module. Leave the Kata issue open; the lead closes it.", description: "Parser" }, "agent-leave-open");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.todo({ op: "init", ref, items: ["Write the parser"] }, "agent-leave-open");
	const done = await h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE }, "agent-leave-open");
	expect(done.isError, done.result).toBeUndefined();
	expect(done.result).not.toContain("stays open");
	expect(done.result).not.toContain("close it yourself");
});

test("a subagent's own plan under its issue is labelled and phase-linked like the lead's and raises no look-alike line, for it or the lead", async () => {
	await text(["create", "Tune the claude subagent cache", "--force-new", "--json"]);
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-own-plan");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const init = await h.todo({ op: "init", list: [{ phase: "First", items: ["Claude own first"] }, { phase: "Second", items: ["Tune the claude subagent cache"] }] }, "agent-own-plan");
	expect(init.isError, init.result).toBeUndefined();
	const kids = (await show(ref)).children as any[];
	const first = kids.find(c => c.title === "Claude own first"), second = kids.find(c => c.title === "Tune the claude subagent cache");
	for (const kid of [first, second]) expect(await labelsOf(kid.qualified_id)).toContain("kata-plan");
	expect(second.blocked_by.map((b: any) => b.qualified_id)).toEqual([first.qualified_id]);
	expect(init.result + (await h.todo({ op: "view" })).result).not.toContain("looks like open issue");
});

test("an agent still running when the session ends is picked up by the resumed session, which finds it by its agent id", async () => {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await first.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-survivor");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await first.agentCall("agent-survivor", "Read");
	await first.end();
	const second = host({ store, session: first.state.session });
	await second.start();
	// The unfinished delegate is settled in the background: its issue goes back to the lead for review.
	await second.idle();
	expect((await labelsOf(ref)).includes("needs-review")).toBe(true);
	const bash = await second.agentCall("agent-survivor", "Bash", { command: `kata show ${ref}` });
	expect(bash.command).toContain("--teammate");
});

test("todo is offered to the lead and to an assigned delegate, not to a subagent the lead does not track or one it never saw", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-offered");
	expect(tagged(spawned.prompt)).toContain("Kata issue");
	await h.spawn({ prompt: "Survey the build scripts" }, "agent-loose");
	await h.spawn({ prompt: "Implement parser module again", parentAgentId: "agent-offered" }, "agent-nested");
	expect(await h.offer("todo")).toBe(true);
	expect(await h.offer("todo", "agent-offered")).toBe(true);
	expect(await h.offer("todo", "agent-loose")).toBe(false);
	expect(await h.offer("todo", "agent-nested")).toBe(false);
	expect(await h.offer("todo", "agent-never-spawned")).toBe(false);
	expect(await h.offer("Bash", "agent-loose")).toBe(true);
});

test("todo stays offered to an agent whose spawn is still running, and the hooks beneath the offer decide for the rest", async () => {
	const h = await started();
	const clock = pausedClock(h.$);
	let reach!: () => void;
	const reached = new Promise<void>(resolve => (reach = resolve));
	let release!: () => void;
	const gate = new Promise<void>(resolve => (release = resolve));
	const spawning = h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-slow", async e => {
		reach();
		await gate;
		return { model: "haiku", agentId: "agent-slow", prompt: e.prompt };
	});
	await reached;
	let offered: boolean | undefined;
	const asking = h.offer("todo", "agent-slow").then(answer => (offered = answer));
	await eventually(async () => {
		clock.fireNext();
		return offered !== undefined;
	}, true);
	await asking;
	expect(offered).toBe(true);
	release();
	await spawning;
	expect(await h.offer("todo", "agent-slow")).toBe(true);
	expect(await h.offer("todo", "agent-slow", false)).toBe(false);
	expect(await h.offer("todo", undefined, false)).toBe(false);
});

test("a spawn whose Kata hangs still returns inside the hook's budget, with the agent started and no assignment", async () => {
	let hanging = false;
	const hang = holdKata(() => hanging);
	const h = host({ before: hang.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const clock = pausedClock(h.$);
	hanging = true;
	let outcome: any;
	// A budget of 5 s: what is waited before the engine's spawn and after it must fit inside, not add up past it.
	const spawning = h
		.fire(
			"agent.spawn",
			{
				tool_use_id: "toolu_hang",
				prompt: "Implement parser module",
				description: "Parser",
				subagentType: "general-purpose",
				provider: { plugin: "engine", tier: "core" },
				parentModel: "sonnet",
				background: true,
				fork: false
			},
			(e: any) => ({ model: "haiku", agentId: "agent-hang", prompt: e.prompt }),
			{ budget: { remainingMs: 5000 } }
		)
		.then(result => (outcome = result));
	await eventually(async () => {
		clock.fireNext();
		return outcome !== undefined;
	}, true);
	await spawning;
	expect(await h.offer("todo", "agent-hang")).toBe(true);
	hang.release();
	expect(outcome.agentId).toBe("agent-hang");
	expect(outcome.prompt).toBe("Implement parser module");
	expect(clock.elapsed()).toBeLessThan(5000);
}, 20_000);

test("a delegate's exit still running at a session switch saves to its own session, and the resumed session keeps its snapshot", async () => {
	const store = new Map<string, unknown>();
	const saved = savedSessions(store);
	// A session X with a saved plan of its own, ended so that a resume can pick it up.
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of the resumed session"] });
	const x = first.state.session;
	await first.end("clear");
	expect(saved.hasText(x, "Plan of the resumed session")).toBe(true);

	// The delegate's exit unsets the first Kata metadata after `arm`: it is then a job running in the core's queue.
	const gate = holdNext(argv => argv.includes("unset"));
	const h = host({ store, before: gate.before });
	await h.start();
	const a = h.state.session;
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-switch");
	expect(assignmentOf(tagged(spawned.prompt)).ref).not.toBe("");
	gate.arm();
	const exiting = h.agentTurn("agent-switch", "The parser module is implemented and verified.");
	await gate.entered;
	// The session switches to X while the exit still runs; the switch queues behind it.
	h.state.session = x;
	const { result: viewing } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await exiting;
	const view = await viewing;
	await h.end("clear");
	expect(view.result).toContain("Plan of the resumed session");
	expect(saved.hasText(x, "agent-switch")).toBe(false);
	await h.idle();
	const back = async (session: string) => {
		const resumed = host({ store, session });
		await resumed.start();
		return (await resumed.todo({ op: "view" })).result as string;
	};
	const [ofX, ofA] = [await back(x), await back(a)];
	expect(ofX).toContain("Plan of the resumed session");
	expect(ofX).not.toContain("Implement parser module");
	expect(ofA).toContain("Implement parser module");
	expect((await show(assignmentOf(tagged(spawned.prompt)).ref)).issue.metadata[KEYS.subagent]).toBeUndefined();
}, 30_000);

test("a delegate is recorded for the session its spawn began in when the session switches while the spawn waits on the core", async () => {
	const gate = holdNext();
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	gate.arm();
	const spawning = h.spawn({ prompt: "Survey the build scripts and list the slow ones.", description: "Survey" }, "agent-switching");
	await gate.entered;
	// A new session replaces A while the spawn still waits on the core's queue.
	h.state.session = crypto.randomUUID();
	const { result: viewing } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await spawning;
	await viewing;
	await h.agentCall("agent-switching", "Read");
	await h.agentTurn("agent-switching", "Slow ones: build-all.sh (found by the switching survey).");
	// The report goes on the parent of the session that is live when the delegate exits.
	await eventually(async () => (await planReports(h)).length, 1);
	expect((await planReports(h))[0]).toContain("found by the switching survey");
}, 30_000);

test("a delegate's spawn prompt carries its binding and no contract, even with the contract option on", async () => {
	const h = await started({ options: { kataExecutable: binary, contract: true } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-noter");
	expect(spawned.prompt).toContain("<kata_binding>");
	expect(spawned.prompt).not.toContain("<kata_contract>");
});

test("a delegate's note names its own inbox under the lead's session inbox", async () => {
	const h = await started({ env: { KATA_INBOX_USER: `${fixture.author}/lead` }, options: { kataExecutable: binary, contract: true } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-noter");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	expect(spawned.prompt).toContain("Your Kata issue is");
	expect(spawned.prompt).toContain(`Your Kata inbox is ${fixture.author}/${teammate};`);
	expect(spawned.prompt).toContain(`notify <issue> --to ${fixture.author}/${teammate} --clear`);
});

test("a delegate's tool results carry what was sent to its own address, never the lead's", async () => {
	const lead = `${fixture.author}/lead`;
	const h = await started({ env: { KATA_INBOX_USER: lead, KATA_INBOX_POLL_SECONDS: "0" }, options: { kataExecutable: binary, liveInbox: false } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-inbox");
	const own = `${fixture.author}/${assignmentOf(tagged(spawned.prompt)).teammate}`;
	const ref = await fixture.issue("Inbox target");
	const send = (to: string, message: string) => kata(["notify", ref, "--to", to, "--message", message, "--json"]);
	await send(own, "for-the-delegate-5521");
	await send(lead, "for-the-lead-5522");
	let seen = "";
	await eventually(async () => { seen += JSON.stringify(((await h.agentCall("agent-inbox", "Read", { file_path: "src/parser.ts" })) as any).context ?? []); return seen.includes("for-the-delegate-5521"); }, true);
	expect(seen).toContain("<kata_inbox>");
	expect(seen).not.toContain("for-the-lead-5522");
	await kata(["notify", ref, "--to", own, "--clear", "--json"]);
	await kata(["notify", ref, "--to", lead, "--clear", "--json"]);
}, 30_000);

test("the plan marks a delegated task, and the stop reminder lists only the tasks the lead can act on", async () => {
	const h = await started();
	await h.prompt("go");
	const progress = () => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command: "true" }, () => ({ result: "ok", text: "ok" }));
	await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-marked");
	const view = (await h.todo({ op: "view" })).result;
	expect(view).toMatch(/Implement parser module \(.*\) — delegated/);
	expect(view).not.toMatch(/Document the parser output \(.*\) — delegated/);
	const mixed = (await h.stop()).block!;
	expect(mixed).toContain("Document the parser output");
	expect(mixed).not.toContain("Implement parser module");
	expect(mixed).not.toContain("system-reminder");
	await progress();
	await h.todo({ op: "drop", task: "Document the parser output", message: "not needed" });
	expect((await h.stop()).block).toBeUndefined();
});

test("a delegate's todo done on its own assigned issue names the command that closes it, by ref or by title", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-own-done");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	for (const task of [ref, "Implement parser module"]) {
		const refused = await h.todo({ op: "done", task, message: MESSAGE, evidence: EVIDENCE }, "agent-own-done");
		expect(refused.isError).toBe(true);
		expect(refused.result).toContain(ref);
		expect(refused.result).toContain(`--teammate '${teammate}' close '${ref}' --done`);
		expect(refused.result).not.toContain("Tasks: none");
	}
	const other = await h.todo({ op: "done", task: "No such task", message: MESSAGE, evidence: EVIDENCE }, "agent-own-done");
	expect(other.result).toContain('No task "No such task"');
	expect((await show(ref)).issue.status).toBe("open");
});

test("a delegate's done, drop or block of its own issue is refused before a sub-task whose title contains it is matched; other ops are left as they were", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-own-fuzzy");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const added = await h.todo({ op: "init", ref, items: ["Implement parser module tests", "Implement parser module docs"] }, "agent-own-fuzzy");
	expect(added.isError, added.result).toBeUndefined();
	for (const op of ["done", "drop", "block"]) {
		const refused = await h.todo({ op, task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE, reason: "stuck" }, "agent-own-fuzzy");
		expect(refused.isError, op).toBe(true);
		expect(refused.result, op).toContain("your assigned issue");
	}
	const children = ((await show(ref)).children as any[]).map(child => child.status);
	expect(children).toEqual(["open", "open"]);
	const start = await h.todo({ op: "start", task: "Implement parser module tests" }, "agent-own-fuzzy");
	expect(start.isError, start.result).toBeUndefined();
	const sub = await h.todo({ op: "start", task: "Implement parser module" }, "agent-own-fuzzy");
	expect(sub.result).not.toContain("is your assigned issue");
});

test("the plan marks a task a delegate handed back, and the hand-back notice goes to the lead's session inbox", async () => {
	const h = await started({ env: { KATA_INBOX_USER: "claude-builder/lead" } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-back");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-back", "Read");
	await h.agentTurn("agent-back", "Stopped without closing.");
	const view = (await h.todo({ op: "view" })).result as string;
	expect(view).toMatch(/\[ \] Implement parser module \(.*\) — handed back by Parser: review its report/);
	expect(view).not.toMatch(/Document the parser output \(.*\) — handed back/);
	expect(((await h.stop()).block ?? "")).toMatch(/Implement parser module \(.*\) — pending — handed back by Parser/);
	const slots = Object.keys((await show(ref)).issue.metadata).flatMap(key => slotAddress(key) ?? []);
	expect(slots).toEqual(["claude-builder/lead"]);
});

test("a cited ref with no Kata issue is context: the spawn runs untracked, the lead is told once, and a Workflow spawn is not refused", async () => {
	const h = await started();
	const missing = `${PROJECT}#${MISSING_ID}`;
	const spawned = await agentCall(h, { prompt: `Summarise {"pr":"${missing}"} for the changelog.`, description: "Summarise PR" }, "agent-missing");
	expect(spawned.deny).toBeUndefined();
	expect(String(spawned.context ?? "")).toContain("Summarise PR runs untracked");
	const first = (await h.todo({ op: "start", task: "Implement parser module" })).result.split("\n").filter((line: string) => line.includes("no Kata issue"));
	expect(first).toHaveLength(1);
	expect(first[0]).toContain(missing);
	expect((await h.todo({ op: "view" })).result).not.toContain("no Kata issue");
	const workflow = await h.spawn({ tool_use_id: "toolu_wf_missing", workflow: { runId: "wf_m", agentIndex: 1 }, prompt: `Review {"pr":"${missing}"}`, description: "" }, "wf-missing");
	expect(workflow.deny).toBeUndefined();
});

test("a name that starts with a dash is written as a value, not read as a flag", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "-x scan" }, "agent-dash");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	expect((await show(ref)).issue.metadata[KEYS.name]).toBe("-x scan");
});

test("a Workflow agent's issue shows its name and run, and two agents with one label get different teammates", async () => {
	const h = await started();
	const call = "toolu_wf_ident";
	const first = await h.spawn({ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 1 }, prompt: "Implement parser module", description: "Parser Scan" }, "wf-ident-1");
	const second = await h.spawn({ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 2 }, prompt: "Document the parser output", description: "Parser Scan" }, "wf-ident-2");
	const one = assignmentOf(tagged(first.prompt)), two = assignmentOf(tagged(second.prompt));
	expect(one.teammate).toMatch(/^parser-scan-[0-9a-f]{6}$/);
	expect(one.teammate).not.toBe(two.teammate);
	expect((await show(one.ref)).issue.metadata).toMatchObject({ [KEYS.name]: "Parser Scan", [KEYS.run]: "wf_1", [KEYS.runAgent]: "1" });
	expect((await show(two.ref)).issue.metadata[KEYS.runAgent]).toBe("2");
});

test("a spawn with no name has the id-based teammate and no identity keys, and a rollback unsets the keys", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser Scan" }, "agent-named");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	expect((await show(ref)).issue.metadata[KEYS.name]).toBe("Parser Scan");
	expect((await show(ref)).issue.metadata[KEYS.run]).toBeUndefined();
	await h.agentTurn("agent-named", "Nothing ran.");
	await eventually(async () => (await show(ref)).issue.metadata[KEYS.name], undefined);
	const bare = await h.spawn({ prompt: "Document the parser output" }, "agent-bare");
	const { ref: bareRef, teammate } = assignmentOf(tagged(bare.prompt));
	expect(teammate).toMatch(/^[a-z0-9][a-z0-9._-]*-[0-9a-f]{6}$/);
	expect((await show(bareRef)).issue.metadata[KEYS.name]).toBeUndefined();
});

test("a session that ends with an untracked subagent's report still unposted keeps its saved record, and the resumed session posts the report once", async () => {
	const store = new Map<string, unknown>();
	const saved = savedSessions(store);
	let down = false;
	const h = host({ store, before: async (argv: string[]) => down && argv.includes("create") ? { exitCode: 1, stdout: "", stderr: "kata is busy", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	await h.start();
	const session = h.state.session;
	down = true;
	await h.spawn({ prompt: "Survey the unrelated build system", description: "Scout" }, "agent-unposted");
	await h.agentTurn("agent-unposted", "Plain make, no generated files.");
	expect(await sessionParents("claude", session, true)).toEqual([]);
	await h.end();
	expect(saved.has(session)).toBe(true);
	expect(saved.snapshot(session).delegates).toMatchObject([{ sessionId: "agent-unposted", state: "untracked", report: "Plain make, no generated files." }]);
	down = false;
	const resumed = host({ store, session });
	await resumed.start();
	await resumed.todo({ op: "view" });
	await eventually(() => planReports(resumed, session), ["Report from subagent Scout:\n\nPlain make, no generated files."]);
	await resumed.todo({ op: "view" });
	expect(await planReports(resumed, session)).toHaveLength(1);
}, 30_000);

test("once the session has a request, its parent is titled by that request and delegate names no longer retitle it", async () => {
	const h = host();
	await h.start();
	await h.prompt("Audit the docs folder\nand report");
	await h.spawn({ prompt: "Check the docs", description: "Audit docs links", name: "docs-a" }, "agent-title-req");
	const [parent] = await sessionParents("claude", h.state.session, true);
	const issue = (await show(parent.qualified_id)).issue;
	expect(issue.title).toBe("Audit the docs folder");
	expect(issue.body).toContain("- docs-a: Audit docs links");
});

// /clear: a new session takes the process over while the old one's agents run.
async function clear(h: ReturnType<typeof host>) {
	await h.end("clear");
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "view" });
}
async function resume(h: ReturnType<typeof host>, session: string) {
	await h.end("resume");
	h.state.session = session;
	await h.todo({ op: "view" });
}
const spawnTwo = async (h: ReturnType<typeof host>) => {
	const refs: string[] = [];
	for (const [agent, prompt] of [["agent-first", "Implement parser module"], ["agent-second", "Document the parser output"]] as const) {
		refs.push(assignmentOf(tagged((await h.spawn({ prompt, description: agent }, agent)).prompt)).ref);
		await h.agentCall(agent, "Read");
	}
	return refs as [string, string];
};

test("background agents that end after /clear settle their items in the old session's plan, once, and leave the new one alone", async () => {
	const store = new Map<string, unknown>();
	const saved = savedSessions(store);
	const h = await started({ store });
	const old = h.state.session;
	const [first, second] = await spawnTwo(h);
	await h.spawn({ prompt: "Survey the build scripts", description: "Survey" }, "agent-loose");
	await clear(h);
	const fresh = h.state.session;
	await h.agentTurn("agent-first", "Parser written, report-first.");
	await h.agentTurn("agent-second", "Output documented, report-second.");
	await h.agentTurn("agent-loose", "Surveyed, report-loose.");
	for (const [ref, report] of [[first, "report-first"], [second, "report-second"]] as const) {
		await eventually(async () => (await show(ref)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
		expect((await fixture.reportsOn(ref)).join("\n")).toContain(report);
		expect((await show(ref)).issue.metadata["todo.status"]).toBe("pending");
		expect(await labelsOf(ref)).toContain("needs-review");
	}
	await eventually(async () => (await planReports(h, old)).join("\n").includes("report-loose"), true);
	for (const report of ["report-first", "report-second", "report-loose"]) expect(saved.hasText(fresh, report)).toBe(false);
	expect(saved.hasText(fresh, "agent-first")).toBe(false);
	expect((await sessionParents("claude", fresh, true))).toHaveLength(0);
	// A second end of the same agent reports nothing more.
	const comments = (await fixture.commentsOf(first)).length;
	await h.agentTurn("agent-first", "Parser written, report-first.");
	await h.idle();
	expect(await fixture.commentsOf(first)).toHaveLength(comments);
	// The old session, resumed, finds them settled.
	const before = [await show(first), await show(second)].map(view => view.issue.revision);
	await resume(h, old);
	await h.idle();
	expect([await show(first), await show(second)].map(view => view.issue.revision)).toEqual(before);
	expect(await fixture.commentsOf(first)).toHaveLength(comments);
}, 30_000);

test("a report that arrives after /clear while Kata is unreachable is kept and settled when the old session is resumed", async () => {
	const store = new Map<string, unknown>();
	let down = false;
	const h = await started({ store, before: async argv => down && ["show", "comment", "meta", "label", "notify"].includes(argv[1]!) ? daemonUnavailable() : undefined });
	const old = h.state.session;
	const [first] = await spawnTwo(h);
	await clear(h);
	down = true;
	await h.agentTurn("agent-first", "Parser written during the outage.");
	await h.end();
	down = false;
	expect(await fixture.reportsOn(first)).toHaveLength(0);
	const again = host({ store, session: old });
	await again.start();
	await again.idle();
	await eventually(async () => (await show(first)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
	expect((await fixture.reportsOn(first)).join("\n")).toContain("Parser written during the outage.");
}, 30_000);

test("an agent still running when its session is resumed in the same process is not taken for aborted, and settles when it ends", async () => {
	const h = await started();
	const old = h.state.session;
	const [first] = await spawnTwo(h);
	await clear(h);
	await resume(h, old);
	await h.idle();
	expect((await show(first)).issue.metadata[KEYS.subagent]).toBeDefined();
	await h.agentTurn("agent-first", "Parser written after the return.");
	await eventually(async () => (await show(first)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
	// It ended without closing: handed back as an agent that completed, not one the switch aborted.
	const { issue } = await show(first);
	expect(issue.metadata["todo.status"]).toBe("pending");
	expect(issue.metadata["work.attention_msg"]).toContain("completed without closing");
	expect((await fixture.reportsOn(first)).join("\n")).toContain("Parser written after the return.");
}, 30_000);

test("an agent of a session that was left that goes on after it settled writes nothing on its item and adds its answer as a comment", async () => {
	const h = await started();
	const [first] = await spawnTwo(h);
	await clear(h);
	await h.agentTurn("agent-first", "Partial, first-pass.", { reason: "error" });
	await eventually(async () => (await show(first)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
	await fixture.kata(["meta", "set", first, "todo.status", "blocked", "--json"]);
	await fixture.kata(["label", "rm", first, "needs-review", "--json"]);
	const look = async () => { const { issue } = await show(first); return { metadata: issue.metadata, labels: await labelsOf(first) }; };
	const before = await look();
	await h.turnStart("agent-first");
	await h.agentCall("agent-first", "Read");
	await h.agentTurn("agent-first", "The answer, second-pass.");
	await eventually(async () => (await fixture.reportsOn(first)).join("\n").includes("second-pass"), true);
	expect(await look()).toEqual(before);
}, 30_000);

test("an agent of the old session ending after /clear leaves a live plan in the new one as it is, also when it has no item", async () => {
	const h = await started();
	const old = h.state.session;
	await h.spawn({ prompt: "Survey the build scripts", description: "Survey" }, "agent-loose");
	await clear(h);
	const fresh = h.state.session;
	await h.todo({ op: "init", items: ["Plan of the new session"] });
	const [parent] = await sessionParents("claude", fresh, true);
	const look = async () => { const view = await show(parent.qualified_id); return [view.issue.revision, (view.comments ?? []).length, (view.children as any[]).map(c => c.revision)]; };
	const before = await look();
	await h.agentTurn("agent-loose", "Surveyed, report-loose.");
	await eventually(async () => (await planReports(h, old)).join("\n").includes("report-loose"), true);
	expect(await look()).toEqual(before);
}, 30_000);

test("an agent that ends after a /resume to another session settles in the session it was started in", async () => {
	const store = new Map<string, unknown>();
	const other = host({ store });
	await other.start();
	await other.todo({ op: "init", items: ["Plan of the other session"] });
	const x = other.state.session;
	await other.end("clear");
	const h = await started({ store });
	const [first] = await spawnTwo(h);
	await resume(h, x);
	await h.agentTurn("agent-first", "Parser written after the resume elsewhere.");
	await eventually(async () => (await show(first)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
	expect((await fixture.reportsOn(first)).join("\n")).toContain("resume elsewhere");
	expect(savedSessions(store).hasText(x, "resume elsewhere")).toBe(false);
}, 30_000);

test("coming back to a /branch whose agent still runs is a return, not a second fork of its source", async () => {
	const h = await started();
	const source = h.state.session, fork = crypto.randomUUID();
	await h.fire("session.load", { messages: [{ role: "user", handle: "m1" }] }, async () => {
		await h.end("resume");
		h.state.session = fork;
		return { id: fork };
	});
	expect(runtime()!.latest!.held.header).toEqual({ parentSession: source });
	expect((await h.todo({ op: "view" })).result).toContain("Document the parser output");
	await spawnTwo(h);
	await resume(h, source);
	await resume(h, fork);
	await h.idle();
	expect(runtime()!.left.has(fork)).toBe(false);
	expect(runtime()!.latest!.held.records.size).toBe(2);
	expect(runtime()!.latest!.sessionManager!.getHeader!()).toBeFalsy();
}, 30_000);

test("reports that arrived during an outage, of an agent with an item and of one without, are settled when the same process resumes their session", async () => {
	let down = false;
	const h = await started({ before: async argv => down && ["show", "comment", "meta", "label", "notify"].includes(argv[1]!) ? daemonUnavailable() : undefined });
	const old = h.state.session;
	const [first] = await spawnTwo(h);
	await h.spawn({ prompt: "Survey the build scripts", description: "Survey" }, "agent-loose");
	await clear(h);
	down = true;
	await h.agentTurn("agent-first", "Parser written during the outage.");
	await h.agentTurn("agent-loose", "Surveyed during the outage, report-loose.");
	down = false;
	await resume(h, old);
	await h.idle();
	await eventually(async () => (await fixture.reportsOn(first)).join("\n").includes("during the outage"), true);
	await eventually(async () => (await planReports(h, old)).join("\n").includes("report-loose"), true);
}, 30_000);

test("a spawn that named an item when a switch overtook it has its report kept on the live session's parent", async () => {
	const gate = holdNext();
	const h = host({ before: gate.before });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module"] });
	gate.arm();
	const spawning = h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-overtaken");
	await gate.entered;
	h.state.session = crypto.randomUUID();
	const { result: viewing } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await spawning;
	await viewing;
	// The auto-mode mark is on the session that holds the agent's record, the one its tool calls read.
	const { bound } = runtime()!;
	expect([...bound!.autoMode].map(id => bound!.records.has(id))).toEqual([true]);
	await h.agentCall("agent-overtaken", "Read");
	await h.agentTurn("agent-overtaken", "Parser written, overtaken-report.");
	await eventually(async () => (await planReports(h)).join("\n").includes("overtaken-report"), true);
}, 30_000);

test("switching away and back while Kata is slow leaves the session's saved record live, and settled left sessions are dropped", async () => {
	const store = new Map<string, unknown>();
	const gate = holdNext();
	const h = await started({ store, before: gate.before });
	const a = h.state.session;
	const [first] = await spawnTwo(h);
	gate.arm();
	h.state.session = crypto.randomUUID();
	const { result: away } = await entering(() => h.todo({ op: "view" }));
	await gate.entered;
	h.state.session = a;
	const { result: back } = await entering(() => h.todo({ op: "view" }));
	gate.release();
	await Promise.all([away, back]);
	await h.idle();
	await eventually(async () => savedSessions(store).isEnded(a), false);
	await clear(h);
	expect(runtime()!.left.size).toBe(1);
	for (const agent of ["agent-first", "agent-second"]) await h.agentTurn(agent, "Done.");
	await eventually(async () => (await show(first)).issue.metadata[KEYS.subagent] ?? "settled", "settled");
	await h.idle();
	await clear(h);
	expect(runtime()!.left.size).toBe(0);
}, 30_000);
