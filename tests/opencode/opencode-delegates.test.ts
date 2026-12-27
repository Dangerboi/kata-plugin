import { expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { assignmentOf, EVIDENCE as evidence, eventually, finishes, MESSAGE as message, shortened, until } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/opencode/core/limits";
import { subagentMessage, userMessage, type FakeSession, type OpenCodeInstance } from "./opencode-host";
import { kataMcp } from "../support/mcp-fixture";
import { openCodeKata, statusOf, todos, write, test } from "./opencode-fixture";
import opencode from "../../plugins/opencode/src/kata";

// What a real `kata mcp serve` answers a create or a comment with, as an MCP tool of OpenCode returns it (`output` the structured content): one call each time.
let commentTarget: Promise<string> | undefined;
async function kataAnswer(tool: string) {
	const comment = /comment$/.test(tool), unique = `${Date.now()}-${Math.random()}`;
	const result = comment
		? await mcp.call("comment", { ref: await (commentTarget ??= fixture.issue("Commented through MCP")), body: "answered", idempotency_key: `answer-${unique}` })
		: await mcp.call("create", { title: `Created for the answer ${unique}`, idempotency_key: `answer-${unique}` });
	if (result.isError) throw new Error(`kata mcp ${tool}: ${JSON.stringify(result)}`);
	return { output: result.structuredContent, content: result.content };
}
/** A tool call of `sessionID` that returns what `answer` gives (default: a real Kata server's answer to that verb); resolves to the input the tool was run with. */
async function mcpCall(host: OpenCodeInstance, sessionID: string, tool: string, input: object, answer?: () => unknown) {
	let seen: any;
	await host.callTool(sessionID, tool, input, { execute: async got => { seen = got; return (answer ? answer() : await kataAnswer(tool)) as any; } });
	return seen;
}

const fixture = openCodeKata("opencode-delegates");
const mcp = kataMcp(fixture);
const {
	show, qref, startLead, restart, parentOf, ticketRef, itemsOf, labelsOf, commentsOf, closeAs,
	kata, kataCalls, holdCalls, releaseCalls, kataDown,
} = fixture;

async function item(id: string, title: string): Promise<any> {
	const found = (await itemsOf(id)).find(child => child.title === title);
	expect(found, title).toBeDefined();
	return (await show(qref(found))).issue;
}

type Work = (child: FakeSession, system: string) => Promise<string>;
// `detached`: the call runs in the background as on OpenCode 2.4.2, which has no `background` input: it returns at once all the same.
// `untitled`: the child session gets no title, so nothing on it says which call made it.
// `answer`: a detached or background call's result waits for it once the child exists (`made`).
interface SpawnInput { prompt: string; description?: string; background?: boolean; detached?: boolean; sessionID?: string; failWith?: string; untitled?: boolean; answer?: Promise<void> }
// What `work` throws fails the test: the host would turn it into an error result a caller may not look at.
function spawn(host: OpenCodeInstance, leadID: string, { detached, failWith, untitled, answer, ...input }: SpawnInput, work?: Work, hold?: Promise<void>) {
	let child: FakeSession | undefined;
	const entered = Promise.withResolvers<void>();
	const made = Promise.withResolvers<FakeSession>();
	const failures: unknown[] = [];
	const done = (async () => {
		const result = await host.callTool(leadID, "subagent", { agent: "general", description: "Work item", ...input }, {
			execute: async given => {
				entered.resolve();
				await hold;
				if (given.sessionID) {
					child = host.sessions.get(given.sessionID)!;
					host.addMessage(child.id, userMessage(given.prompt));
				} else child = host.createSession({ parentID: leadID, ...(untitled ? {} : { title: given.description }), messages: [subagentMessage(given.prompt)] });
				made.resolve(child);
				await answer;
				if (given.background || detached) return { output: { sessionID: child.id, status: "running", output: "The subagent is working in the background." }, content: "The subagent is working in the background.", metadata: { sessionID: child.id, status: "running" } };
				if (failWith) { await host.context(child.id); throw new Error(failWith); }
				let report: string;
				try { report = await work!(child, (await host.context(child.id)).system.join("\n")); }
				catch (error) { failures.push(error); throw error; }
				host.addAssistantText(child.id, report);
				return { output: { sessionID: child.id, status: "completed", output: report }, content: `<subagent sessionID="${child.id}" state="completed">\n${report}\n</subagent>`, metadata: { sessionID: child.id, status: "completed" } };
			},
		});
		if (failures.length) throw failures[0];
		return { result, child: child! };
	})();
	return Object.assign(done, { entered: entered.promise, made: made.promise });
}
// A background child's run: its first context hook, its work, its last assistant text, then the end event.
async function finish(host: OpenCodeInstance, child: FakeSession, work: Work, event = "session.execution.succeeded") {
	const report = await work(child, (await host.context(child.id)).system.join("\n"));
	host.addAssistantText(child.id, report);
	await host.emit(event, { sessionID: child.id });
}
// Any tool call of the child: after one, an exit without a close is handed back to the lead instead of rolled back.
const useTool = (host: OpenCodeInstance, child: FakeSession) => host.callTool(child.id, "shell", { command: "ls" }, { execute: () => "ok" });
const turnEnd = (host: OpenCodeInstance, leadID: string) => host.emit("session.execution.succeeded", { sessionID: leadID });
const notifiesAbout = (ref: string) => kataCalls().filter(call => call.startsWith("notify") && call.includes(ref.split("#")[1]));
// Another plugin's `execute.before`, registered after Kata's: it refuses a `subagent` call once the plan check has reserved its
// item, so OpenCode runs neither the tool nor `execute.after`. `refuse.on = false` lets the next call through.
function refusing() {
	const refuse = { on: true };
	const plugin: typeof opencode = { id: opencode.id, async setup(ctx: any) {
		const cleanup = await opencode.setup(ctx);
		await ctx.tool.hook("execute.before", (event: any) => { if (event.tool === "subagent" && refuse.on) throw new Error("Refused by another plugin."); });
		return cleanup;
	} };
	return { refuse, plugin };
}

test("a foreground spawn is bound to its plan item before the child's first model call, and its own close shows in the lead's next list", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "in_progress"], ["Document the parser output", "pending"]));
	const seen: any = {};
	const { result, child } = await spawn(host, id, { prompt: "Please implement parser module, then verify it.", description: "Parser work" }, async (_child, system) => {
		const { ref, teammate } = assignmentOf(system);
		const issue = (await show(ref)).issue;
		seen.system = system;
		seen.meta = issue.metadata;
		expect(issue.title).toBe("Implement parser module");
		expect(teammate).toMatch(/^[a-z0-9._-]+$/);
		await closeAs(system);
		return "The parser module is implemented and verified.";
	});
	expect(result.status, result.text).toBe("completed");
	expect(seen.system).toContain("You are subagent Parser work.");
	expect(seen.meta["opencode.subagent_id"]).toBe(child.id);
	expect(seen.meta["opencode.session_id"]).toBe(id);
	expect(seen.meta["opencode.delegate_session_id"]).toBe(`opencode:${child.id}`);
	expect(seen.meta.teammate).toBe(assignmentOf(seen.system).teammate);
	expect(seen.meta["todo.status"]).toBe("in_progress");
	const closed = await item(id, "Implement parser module");
	expect(statusOf(closed)).toBe("closed:done");
	expect(closed.metadata["opencode.subagent_id"]).toBeUndefined();
	const list = await write(host, id, todos(["Implement parser module", "completed"], ["Document the parser output", "pending"]));
	expect(list.status, list.text).toBe("completed");
	expect((await item(id, "Document the parser output")).metadata["todo.status"]).toBe("pending");
});

test("a background spawn binds at the child's first context hook, and its last assistant text is its report when it exits without closing", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const { result, child } = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	expect(result.status, result.text).toBe("completed");
	// The call has returned, the child has not run: nothing is assigned yet.
	expect((await item(id, "Implement parser module")).metadata["opencode.subagent_id"]).toBeUndefined();
	let system = "";
	await finish(host, child, async (_child, text) => {
		system = text;
		await useTool(host, child);
		expect((await show(assignmentOf(text).ref)).issue.metadata["opencode.subagent_id"]).toBe(child.id);
		return "Half done: the parser module compiles, the tests are not written.";
	});
	// The exit settles at once: the open issue goes back to the lead, and the lead's turn end finds nothing left to do.
	await turnEnd(host, id);
	const handed = await item(id, "Implement parser module");
	expect(handed.status).toBe("open");
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(handed.metadata.teammate).toBeUndefined();
	expect(handed.metadata["todo.status"]).toBe("pending");
	expect(await labelsOf(qref(handed))).toContain("needs-review");
	const comments = (await commentsOf(assignmentOf(system).ref)).join("\n");
	expect(comments).toContain("Half done: the parser module compiles");
	expect(comments).toContain("completed without closing its Kata issue");
});

test("the lead's next todowrite result names the finding of a subagent that settled: its ref and the handle of the comment holding its report", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const { child } = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	let system = "";
	await finish(host, child, async (_child, text) => {
		system = text;
		await useTool(host, child);
		return "Half done: the parser module compiles.";
	});
	const ref = assignmentOf(system).ref;
	const report = ((await show(ref)).comments as any[]).find(c => c.body.startsWith("Report from subagent"));
	const next = await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "in_progress"]));
	const lines = next.text.split("\n").filter((line: string) => line.includes("its finding is"));
	expect(lines).toEqual([expect.stringMatching(new RegExp(`^Kata: .+ reported on ${ref}; its finding is ${ref}:${report.handle.replace("c:", "")}$`))]);
	const again = await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	expect(again.text).not.toContain("its finding is");
});

test("a finding owed when the server restarted is shown by the lead's next todowrite, not used up by the restart's own read", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const { child } = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	let system = "";
	await finish(host, child, async (_child, text) => {
		system = text;
		await useTool(host, child);
		return "Half done: the parser module compiles.";
	});
	const ref = assignmentOf(system).ref;
	const restarted = await restart(host);
	const same = todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]);
	const lines = (await write(restarted, id, same)).text.split("\n").filter((line: string) => line.includes("its finding is"));
	expect(lines).toEqual([expect.stringMatching(new RegExp(`^Kata: .+ reported on ${ref}; its finding is ${ref}:`))]);
});

test("two parallel spawns work distinct items", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const { promise: hold, resolve: release } = Promise.withResolvers<void>();
	const systems: string[] = [];
	const work: Work = async (_child, system) => { systems.push(system); await closeAs(system); return "Done and verified."; };
	const first = spawn(host, id, { prompt: "Implement parser module and verify it.", description: "Parser" }, work, hold);
	const second = spawn(host, id, { prompt: "Write the changelog entry for the release.", description: "Changelog" }, work, hold);
	// Both calls are past the plan check and neither child exists yet: the two reservations overlap.
	await Promise.all([first.entered, second.entered]);
	release();
	for (const { result } of await Promise.all([first, second])) expect(result.status, result.text).toBe("completed");
	expect(new Set(systems.map(system => assignmentOf(system).ref)).size).toBe(2);
	expect(new Set(systems.map(system => assignmentOf(system).teammate)).size).toBe(2);
	expect(statusOf(await item(id, "Implement parser module"))).toBe("closed:done");
	expect(statusOf(await item(id, "Write the changelog entry"))).toBe("closed:done");
});

// Two calls with one prompt, whose descriptions name the items; the second call's child starts first.
async function tiedSpawns(untitled: boolean) {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const systems: string[] = [];
	const work: Work = async (_child, system) => { systems.push(system); return "Done."; };
	const holds = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
	const prompt = "Look at this and report.";
	const first = spawn(host, id, { prompt, description: "Implement parser module", untitled }, work, holds[0].promise);
	const second = spawn(host, id, { prompt, description: "Write the changelog entry", untitled }, work, holds[1].promise);
	await Promise.all([first.entered, second.entered]);
	holds[1].resolve();
	await second;
	holds[0].resolve();
	await first;
	const refOf = async (title: string) => qref(await item(id, title));
	return { host, id, systems, parser: await refOf("Implement parser module"), changelog: await refOf("Write the changelog entry") };
}

test("two spawns with one prompt each get their own call's item by the child's title, whichever child starts first", async () => {
	const { systems, parser, changelog } = await tiedSpawns(false);
	expect(systems.map(system => assignmentOf(system).ref)).toEqual([changelog, parser]);
});

test("a child that nothing tells apart between two calls is bound to neither item, and the lead is told which calls", async () => {
	const { host, id, systems, parser } = await tiedSpawns(true);
	expect(systems[0]).not.toContain("Your Kata issue");
	// Once that child's call has returned, one call is left for the other child.
	expect(assignmentOf(systems[1]!).ref).toBe(parser);
	const told = await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	expect(told.text).toContain("could not tell apart");
	expect(told.text).toContain('"Implement parser module" and "Write the changelog entry"');
});

test("two background spawns with one prompt are told apart by the child session their results name", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const prompt = "Look at this and report.";
	const first = await spawn(host, id, { prompt, description: "Implement parser module", detached: true, untitled: true });
	const second = await spawn(host, id, { prompt, description: "Write the changelog entry", detached: true, untitled: true });
	const changelog = (await host.context(second.child.id)).system.join("\n");
	const parser = (await host.context(first.child.id)).system.join("\n");
	expect(assignmentOf(changelog).ref).toBe(qref(await item(id, "Write the changelog entry")));
	expect(assignmentOf(parser).ref).toBe(qref(await item(id, "Implement parser module")));
});

// The second child takes the first call, the two being equal; the second call's result then names a child that runs already.
test("of two background calls with the same words, the call a sibling's child did not take stays for the other child", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const answers = [Promise.withResolvers<void>(), Promise.withResolvers<void>()] as const;
	const call = (answer: Promise<void>) => spawn(host, id, { prompt: "Look at this and report.", detached: true, untitled: true, answer });
	const first = call(answers[0].promise), second = call(answers[1].promise);
	const [firstChild, secondChild] = await Promise.all([first.made, second.made]);
	expect((await host.context(secondChild.id)).system.join("\n")).toContain("you have no Kata issue");
	answers[0].resolve();
	await first;
	answers[1].resolve();
	await second;
	expect((await host.context(firstChild.id)).system.join("\n")).toContain("you have no Kata issue");
});

test("a second spawn naming an item that another spawn holds is refused, before and after the first child started", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const { promise: hold, resolve: release } = Promise.withResolvers<void>();
	const first = spawn(host, id, { prompt: "Implement parser module please." }, async (_child, system) => { await closeAs(system); return "Done."; }, hold);
	// The first call has reserved its item and has no child yet.
	await first.entered;
	const pending = await spawn(host, id, { prompt: "Also implement parser module, quickly." }, async () => "never");
	expect(pending.result.status).toBe("error");
	expect(pending.result.executed).toBe(false);
	expect(pending.result.text).toContain("already delegated");
	expect(pending.child).toBeUndefined();
	release();
	expect((await first).result.status).toBe("completed");

	await write(host, id, todos(["Implement parser module", "completed"], ["Write the changelog entry", "pending"]));
	const background = await spawn(host, id, { prompt: "Write the changelog entry for the release.", background: true });
	await host.context(background.child.id);
	const again = await spawn(host, id, { prompt: "Write the changelog entry once more." }, async () => "never");
	expect(again.result.status).toBe("error");
	expect(again.result.text).toContain("already delegated");
	expect(again.result.text).toContain('"Kata task: <title>"');
	await finish(host, background.child, async () => "Nothing done.", "session.execution.interrupted");
	await turnEnd(host, id);
});

test("a list that closes an item a spawn has only reserved is refused, and one that starts it writes nothing to it", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const { promise: hold, resolve: release } = Promise.withResolvers<void>();
	const first = spawn(host, id, { prompt: "Implement parser module please." }, async (_child, system) => { await closeAs(system); return "Done."; }, hold);
	// The call has reserved its item and has no child yet.
	await first.entered;
	const before = await item(id, "Implement parser module");
	const closed = await write(host, id, todos({ content: "Implement parser module", status: "completed", message, evidence }));
	expect(closed.text).toContain("A subagent is being started on \"Implement parser module\"");
	const started = await write(host, id, todos(["Implement parser module", "in_progress"]));
	expect(started.status, started.text).not.toBe("error");
	expect((await item(id, "Implement parser module")).revision).toBe(before.revision);
	release();
	expect((await first).result.status).toBe("completed");
});

test("a spawn the rules refuse never runs and leaves Kata unchanged", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const before = JSON.stringify((await itemsOf(id)).map(child => [child.title, child.revision]));
	const { result, child } = await spawn(host, id, { prompt: "Implement parser module and Write the changelog entry together." }, async () => "never");
	expect(result.status).toBe("error");
	expect(result.executed).toBe(false);
	expect(result.text).toContain("names more than one ticket or plan item");
	expect(child).toBeUndefined();
	expect(JSON.stringify((await itemsOf(id)).map(c => [c.title, c.revision]))).toBe(before);
});

test("a spawn that names a ticket while Kata is unusable is not refused", async () => {
	const ticket = await ticketRef("Ticket named while Kata is down", { body: "Named by a spawn." });
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	kataDown();
	const { result, child } = await spawn(host, id, { prompt: `Work on ${ticket}.` }, async () => "Done.");
	expect(result.executed).not.toBe(false);
	expect(child).toBeDefined();
});

test("a spawn naming an item another lead session holds is refused in todowrite's words", async () => {
	const ticket = await ticketRef("Ticket two leads delegate under", { body: "Shared by two sessions." });
	const a = await startLead({ ref: ticket });
	await write(a.host, a.id, todos(["Shared parser item", "in_progress"]));
	const b = await startLead({ ref: ticket });
	const { result, child } = await spawn(b.host, b.id, { prompt: "Work on Shared parser item." }, async () => "never");
	expect(result.status).toBe("error");
	expect(result.executed).toBe(false);
	expect(child).toBeUndefined();
	expect(result.text).toContain("take it over first (send the list with takeover: true)");
});

test("a follow-up to a delegate whose issue is open resumes tracking on the same issue", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Implement parser module first part.", description: "Parser" }, async child => {
		await useTool(host, child);
		return "Only the first part is done.";
	});
	expect(first.result.status, first.result.text).toBe("completed");
	// Exited without closing: handed back to the lead at once (a foreground call settles with its result).
	let issue = await item(id, "Implement parser module");
	expect(issue.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(qref(issue))).toContain("needs-review");
	const ref = qref(issue);
	const before = (await itemsOf(id)).length;

	let teammate = "";
	const second = await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id }, async (_child, system) => {
		teammate = assignmentOf(system).teammate;
		expect(assignmentOf(system).ref).toBe(ref);
		const resumed = (await show(ref)).issue;
		expect(resumed.metadata["opencode.subagent_id"]).toBe(first.child.id);
		expect(resumed.metadata.teammate).toBe(teammate);
		await closeAs(system);
		return "The rest is done and verified.";
	});
	expect(second.result.status, second.result.text).toBe("completed");
	expect(second.child.id).toBe(first.child.id);
	issue = await item(id, "Implement parser module");
	expect(statusOf(issue)).toBe("closed:done");
	expect(issue.metadata["opencode.subagent_id"]).toBeUndefined();
	expect((await itemsOf(id)).length).toBe(before);
	expect(teammate).not.toBe("");
});

test("a follow-up to a delegate whose issue is closed posts nothing on it and never reopens it, also after a restart", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Implement parser module fully." }, async (_child, system) => { await closeAs(system); return "Done and closed."; });
	expect(first.result.status, first.result.text).toBe("completed");
	const ref = qref(await item(id, "Implement parser module"));
	const before = (await itemsOf(id)).length;

	const second = await spawn(host, id, { prompt: "Add one more note.", sessionID: first.child.id }, async (_child, system) => {
		// The issue is closed: the delegate is not told to work it, and a close of it would fail.
		expect(assignmentOf(system).ref).toBe(ref);
		return "The extra note: the parser also handles empty input.";
	});
	expect(second.result.status, second.result.text).toBe("completed");
	let issue = (await show(ref)).issue;
	expect(statusOf(issue)).toBe("closed:done");
	expect((await commentsOf(ref)).join("\n")).not.toContain("The extra note: the parser also handles empty input.");
	expect((await itemsOf(id)).length).toBe(before);

	// The record of a settled delegate survives a restart.
	const restarted = await restart(host);
	const third = await spawn(restarted, id, { prompt: "One last remark.", sessionID: first.child.id }, async () => "Last remark: nothing else to add.");
	expect(third.result.status, third.result.text).toBe("completed");
	issue = (await show(ref)).issue;
	expect(statusOf(issue)).toBe("closed:done");
	expect((await commentsOf(ref)).join("\n")).not.toContain("Last remark: nothing else to add.");
	expect((await itemsOf(id)).length).toBe(before);
});

test("a restart hands back an unfinished delegate that ran tools and rolls back one that did nothing", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const worked = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	const idle = await spawn(host, id, { prompt: "Write the changelog entry in the background.", background: true });
	const systems = new Map<string, string>();
	for (const { child } of [worked, idle]) systems.set(child.id, (await host.context(child.id)).system.join("\n"));
	// One delegate ran a tool, the other none; the server restarts before either ended.
	expect((await useTool(host, worked.child)).status).toBe("completed");
	const workedRef = assignmentOf(systems.get(worked.child.id)!).ref, idleRef = assignmentOf(systems.get(idle.child.id)!).ref;
	expect((await show(workedRef)).issue.metadata["opencode.subagent_id"]).toBe(worked.child.id);
	expect((await show(idleRef)).issue.metadata["opencode.subagent_id"]).toBe(idle.child.id);

	const restarted = await restart(host);
	// The restored delegates settle in the background; the lead's turn end waits for them.
	await turnEnd(restarted, id);
	const handed = (await show(workedRef)).issue, rolled = (await show(idleRef)).issue;
	expect(handed.status).toBe("open");
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(qref(handed))).toContain("needs-review");
	expect(handed.metadata["todo.status"]).toBe("pending");
	expect(rolled.status).toBe("open");
	expect(rolled.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(rolled.metadata.teammate).toBeUndefined();
	expect(rolled.metadata["todo.status"]).toBe("pending");
	expect(await labelsOf(qref(rolled))).not.toContain("needs-review");
	// The lead resumed and can still plan.
	const list = await write(restarted, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	expect(list.status, list.text).toBe("completed");
});

test("a bound delegate plans under its own issue through its own core; an untracked delegate's todowrite is refused", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	let planText = "";
	const bound = await spawn(host, id, { prompt: "Implement parser module step by step." }, async (child, system) => {
		const steps = todos(["Parse the header", "pending"], ["Parse the body", "pending"]);
		const written = await write(host, child.id, steps);
		expect(written.status, written.text).toBe("completed");
		planText = written.text;
		const subtasks = ((await show(assignmentOf(system).ref)).children ?? []).map((c: any) => c.title).sort();
		expect(subtasks).toEqual(["Parse the body", "Parse the header"]);
		// Kata refuses to close an issue that has open children: the delegate completes its steps first.
		const done = await write(host, child.id, todos({ content: "Parse the header", status: "completed", message, evidence }, { content: "Parse the body", status: "completed", message, evidence }));
		expect(done.status, done.text).toBe("completed");
		await closeAs(system);
		return "Both steps done.";
	});
	expect(bound.result.status, bound.result.text).toBe("completed");
	expect(planText).toContain("Parse the header");
	// The lead's plan is its own: the delegate's steps are not its items, and it is still the one lead.
	expect((await itemsOf(id)).map(c => c.title)).toEqual(["Implement parser module"]);
	const list = await write(host, id, todos(["Implement parser module", "completed"]));
	expect(list.status, list.text).toBe("completed");

	const untracked = await spawn(host, id, { prompt: "Summarize the weather forecast for tomorrow." }, async (child, system) => {
		expect(system).toContain("you have no Kata issue");
		const refused = await write(host, child.id, todos(["Anything", "pending"]));
		expect(refused.status).toBe("error");
		expect(refused.text).toContain("no Kata issue");
		return "Sunny.";
	});
	expect(untracked.result.status, untracked.result.text).toBe("completed");
	expect((await itemsOf(id)).map(c => c.title)).toEqual(["Implement parser module"]);
});

test("an untracked subagent's run is recorded as a report comment on the plan parent, and a follow-up after a restart reports there too, also when a later subagent finished after it", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Summarize the weather forecast for tomorrow.", description: "Weather" }, async () => "Sunny, with a light breeze.");
	expect(first.result.status, first.result.text).toBe("completed");
	const parent = qref(await parentOf(id));
	const reports = async () => ((await show(parent)).comments ?? []).map((c: any) => c.body as string).filter((body: string) => body.startsWith("Report from subagent"));
	expect(await reports()).toEqual(["Report from subagent Weather:\n\nSunny, with a light breeze."]);
	expect((await itemsOf(id)).map(child => child.title)).toEqual(["Implement parser module"]);
	// A second finished subagent: the saved state keeps each finished one, not only the latest.
	const second = await spawn(host, id, { prompt: "Summarize the traffic report for tomorrow.", description: "Traffic" }, async () => "Light traffic.");
	expect(second.result.status, second.result.text).toBe("completed");

	const restarted = await restart(host);
	const later = await spawn(restarted, id, { prompt: "And the day after?", sessionID: first.child.id }, async () => "Rain all day.");
	expect(later.result.status, later.result.text).toBe("completed");
	expect(await reports()).toEqual(["Report from subagent Weather:\n\nSunny, with a light breeze.", "Report from subagent Traffic:\n\nLight traffic.", "Report from subagent Weather (after a follow-up):\n\nRain all day."]);
	expect((await itemsOf(id)).map(child => child.title)).toEqual(["Implement parser module"]);
});

async function running(host: OpenCodeInstance, leadID: string, prompt: string) {
	const { child } = await spawn(host, leadID, { prompt, background: true });
	const system = (await host.context(child.id)).system.join("\n");
	await useTool(host, child);
	host.addAssistantText(child.id, "Stopped before closing.");
	return { child, system, ref: assignmentOf(system).ref };
}

test("a delegate's context drops the contract and lead inbox a hook from a Kata before 0.27 added, keeps its assignment; the lead keeps both", async () => {
	const { host, id } = await startLead({ nativeContext: true });
	await write(host, id, todos(["Implement parser module", "pending"]));
	const { child } = await spawn(host, id, { prompt: "Implement parser module", description: "Parser", background: true });
	const system = (await host.context(child.id)).system.join("\n");
	expect(system).not.toContain("KATA CONTRACT");
	expect(system).not.toContain("LEAD INBOX");
	expect(system).toContain("Your Kata issue");
	const lead = (await host.context(id)).system.join("\n");
	expect(lead).toContain("KATA CONTRACT");
	expect(lead).toContain("LEAD INBOX");
});

test("a delegate's todowrite while another delegate exits hands the other's issue back once, under the lead's teammate", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	const a = await running(host, id, "Implement parser module in the background.");
	const b = await running(host, id, "Write the changelog entry in the background.");
	// A's exit settle is held in its notify until B has planned through its own core: B's plan must not wait for A's settle.
	holdCalls("notify");
	const exit = host.emit("session.execution.succeeded", { sessionID: a.child.id });
	expect(await until(() => notifiesAbout(a.ref).length > 0)).toBe(true);
	const planned = await write(host, b.child.id, todos(["Write the header", "pending"]));
	releaseCalls();
	await exit;
	await turnEnd(host, id);
	expect(planned.status, planned.text).toBe("completed");
	// The exit note replies to the delegate's report, and the slot Kata fills for the delegate is cleared; only the hand-back's notify counts.
	// One hand back tries `--no-replace` once; a Kata without the flag (0.24.0) refuses it and gets the plain notify after it.
	const sends = notifiesAbout(a.ref).filter(call => !call.includes("--clear"));
	expect(sends.filter(call => call.includes("--no-replace"))).toHaveLength(1);
	expect(sends.filter(call => !call.includes("--no-replace")).length).toBeLessThanOrEqual(1);
	const bTeammate = assignmentOf(b.system).teammate;
	expect(kataCalls().filter(call => call.includes(bTeammate) && call.includes(a.ref.split("#")[1]))).toEqual([]);
	const handed = (await show(a.ref)).issue;
	expect(handed.status).toBe("open");
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(handed.metadata.teammate).toBeUndefined();
	expect(await labelsOf(qref(handed))).toContain("needs-review");
	expect((await commentsOf(a.ref)).filter(body => body.includes("completed without closing"))).toHaveLength(1);
	// B is untouched by A's settle.
	const other = (await show(b.ref)).issue;
	expect(other.metadata["opencode.subagent_id"]).toBe(b.child.id);
	expect(other.metadata.teammate).toBe(bTeammate);
});

test("a follow-up woken while the first exit settles stays tracked on its issue, and its exit settles", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await running(host, id, "Implement parser module in the background.");
	holdCalls("notify");
	const exit = host.emit("session.execution.succeeded", { sessionID: first.child.id });
	// The follow-up wakes the delegate while the settle of its first exit is held in its notify.
	expect(await until(() => notifiesAbout(first.ref).length > 0)).toBe(true);
	const { child } = await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id, background: true });
	const context = host.context(child.id);
	releaseCalls();
	await exit;
	const system = (await context).system.join("\n");
	expect(assignmentOf(system).ref).toBe(first.ref);
	const resumed = (await show(first.ref)).issue;
	expect(resumed.metadata["opencode.subagent_id"]).toBe(first.child.id);
	expect(resumed.metadata.teammate).toBe(assignmentOf(system).teammate);
	// The first exit's settle never posted "undefined without closing" for the woken delegate.
	expect((await commentsOf(first.ref)).join("\n")).not.toContain("undefined");
	await useTool(host, child);
	await closeAs(system);
	host.addAssistantText(child.id, "The rest is done.");
	await host.emit("session.execution.succeeded", { sessionID: child.id });
	await turnEnd(host, id);
	const closed = (await show(first.ref)).issue;
	expect(statusOf(closed)).toBe("closed:done");
	expect(closed.metadata["opencode.subagent_id"]).toBeUndefined();
});

test("a follow-up to a delegate the lead holds no record of reserves nothing, so a later spawn naming the item is not refused", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const prompt = "Implement parser module again.";
	const stranger = host.createSession({ parentID: id, messages: [subagentMessage(prompt)] });
	const followUp = await spawn(host, id, { prompt, sessionID: stranger.id, background: true });
	expect(followUp.result.status, followUp.result.text).toBe("completed");
	// Untracked: the child binds to nothing and its prompt carries no assignment.
	expect((await host.context(stranger.id)).system.join("\n")).not.toContain("Your Kata issue");
	expect((await item(id, "Implement parser module")).metadata["opencode.subagent_id"]).toBeUndefined();
	const next = await spawn(host, id, { prompt }, async (_child, system) => { await closeAs(system); return "Done."; });
	expect(next.result.status, next.result.text).toBe("completed");
	expect(statusOf(await item(id, "Implement parser module"))).toBe("closed:done");
});

test("a follow-up that runs no tool is rolled back, and its report stays on the open issue", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Implement parser module first part.", description: "Parser" }, async child => {
		await useTool(host, child);
		return "Only the first part is done.";
	});
	expect(first.result.status, first.result.text).toBe("completed");
	const ref = qref(await item(id, "Implement parser module"));
	const before = (await show(ref)).issue;

	const second = await spawn(host, id, { prompt: "Which part is left?", sessionID: first.child.id }, async () => "Only the error handling is left.");
	expect(second.result.status, second.result.text).toBe("completed");
	const after = (await show(ref)).issue;
	expect(after.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(after.metadata.teammate).toBe(before.metadata.teammate);
	expect(after.status).toBe(before.status);
	expect((await commentsOf(ref)).some(body => body.includes("after a follow-up") && body.includes("Only the error handling is left."))).toBe(true);
});

test("a call another plugin's hook refuses after the plan check frees its item at the lead's turn end", async () => {
	const { refuse, plugin: withRefusal } = refusing();
	const { host, id } = await startLead({ plugin: withRefusal });
	await write(host, id, todos(["Implement parser module", "pending"]));
	const refused = await spawn(host, id, { prompt: "Implement parser module please." }, async () => "never");
	expect(refused.result.executed).toBe(false);
	expect(refused.result.text).toContain("Refused by another plugin.");
	await turnEnd(host, id);
	refuse.on = false;
	const next = await spawn(host, id, { prompt: "Implement parser module please." }, async (_child, system) => { await closeAs(system); return "Done."; });
	expect(next.result.status, next.result.text).toBe("completed");
	expect(statusOf(await item(id, "Implement parser module"))).toBe("closed:done");
});

test("a background call whose child never reaches a context hook frees its item at the lead's turn end", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const lost = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	expect(lost.result.status, lost.result.text).toBe("completed");
	// The child fails before its first model call, so no context hook ever binds it; then the lead's turn ends.
	await host.emit("session.execution.failed", { sessionID: lost.child.id });
	await turnEnd(host, id);
	const next = await spawn(host, id, { prompt: "Implement parser module in the background." }, async (_child, system) => { await closeAs(system); return "Done."; });
	expect(next.result.status, next.result.text).toBe("completed");
	expect(statusOf(await item(id, "Implement parser module"))).toBe("closed:done");
});

// A lead archived while two delegates run: it stays an ended session that owes work, and ends again when its core saves a change.
// `fates` counts its reads of the lead's session (`sessionOf` caches every other read of it).
async function owingLead() {
	const { host, id } = await startLead();
	const session = host.sessions.get(id)!;
	await write(host, id, todos(["Implement parser module", "pending"]));
	const { child: tracked } = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	await host.context(tracked.id);
	const { child: untracked } = await spawn(host, id, { prompt: "Survey the repository layout in the background.", background: true });
	await host.context(untracked.id);
	session.archived = Date.now();
	await host.emit("session.archived", { sessionID: id });
	return { host, session, tracked, untracked, fates: () => host.gets.filter(sessionID => sessionID === id).length };
}
const interrupted = (host: OpenCodeInstance, child: FakeSession) => finish(host, child, async () => "Nothing done.", "session.execution.interrupted");

test("an archived lead that still owes work asks OpenCode for its fate once when a delegate's run ends, not once per change it saves", async () => {
	const { host, untracked, fates } = await owingLead();
	const before = fates();
	// The untracked run's report and exit are several changes, saved in one settle; the end they lead to saves its own.
	await interrupted(host, untracked);
	await host.shutdown();
	expect(fates() - before).toBe(1);
});

test("a change saved while an archived lead's fate read is out gets a read of its own when the answer is unknown, and so does a later change", async () => {
	const { host, session, tracked, untracked, fates } = await owingLead();
	const { promise: held, resolve: answer } = Promise.withResolvers<void>();
	let first = true;
	session.getHold = () => first ? (first = false, held) : undefined;
	session.getFails = true;
	const before = fates();
	// Every change of the settle is saved while the first read waits; that read then fails, so no end looked at them.
	await interrupted(host, untracked);
	expect(fates() - before).toBe(1);
	answer();
	expect(await until(() => fates() - before === 2)).toBe(true);
	// That attempt is over, unknown again: the next settle asks once more.
	session.getFails = false;
	await interrupted(host, tracked);
	await host.shutdown();
	expect(fates() - before).toBe(3);
});

test("an instance going away waits for an end attempt whose fate read is still out", async () => {
	const { host, session, untracked } = await owingLead();
	const { promise: held, resolve: answer } = Promise.withResolvers<void>();
	let first = true, asked = 0, answered = 0;
	session.getHold = () => { asked++; return first ? (first = false, held.then(() => { answered++; })) : void answered++; };
	await interrupted(host, untracked);
	expect(asked).toBeGreaterThan(0);
	const shutdown = host.shutdown();
	// A shutdown that did not wait for the read would finish while it is held.
	expect(await finishes(shutdown, 300)).toBe(false);
	answer();
	await shutdown;
	expect(answered).toBe(asked);
});

test("a lead archived with a call still pending and work owed gets its reservations back when it is unarchived", async () => {
	const { host, id } = await startLead();
	const session = host.sessions.get(id)!;
	await write(host, id, todos(["Implement parser module", "pending"], ["Write the changelog entry", "pending"]));
	// A running delegate is work owed, so the archived lead stays in memory as an ended session.
	const running = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	await host.context(running.child.id);
	const { promise: hold, resolve: release } = Promise.withResolvers<void>();
	const pending = spawn(host, id, { prompt: "Write the changelog entry for the release." }, async (_child, system) => { await closeAs(system); return "Done."; }, hold);
	await pending.entered;
	const refused = await spawn(host, id, { prompt: "Also write the changelog entry, quickly." }, async () => "never");
	expect(refused.result.text).toContain("already delegated");
	session.archived = Date.now();
	await host.emit("session.archived", { sessionID: id });
	session.archived = undefined;
	await host.emit("session.unarchived", { sessionID: id });
	// The call that was pending when the lead was archived is gone: its item can be delegated again.
	const again = await spawn(host, id, { prompt: "Write the changelog entry once more." }, async (_child, system) => { await closeAs(system); return "Done."; });
	expect(again.result.text).not.toContain("already delegated");
	expect(again.result.status, again.result.text).toBe("completed");
	release();
	await pending.catch(() => {});
	await finish(host, running.child, async () => "Nothing done.", "session.execution.interrupted");
});

test("a todowrite that sends an item in progress while its ticket's delegate holds it leaves the item pending; after the hand-back a resent in_progress starts nothing and keeps needs-human, and pending then in_progress starts it", async () => {
	const ticket = await ticketRef("Ticket held when listed", { body: "Held by a delegate before its item is listed." });
	const { host, id } = await startLead();
	const running = await spawn(host, id, { prompt: `Work on ${ticket}.`, background: true });
	await host.context(running.child.id);
	const held = await show(ticket);
	expect(held.issue.metadata["opencode.subagent_id"]).toBe(running.child.id);
	const list = todos([`${ticket}: make the change`, "in_progress"]);
	const listed = await write(host, id, list);
	expect(listed.status, listed.text).not.toBe("error");
	expect(listed.text).not.toContain("is delegated");
	expect(listed.text).toContain("— delegated to Work item");
	expect(listed.text).toContain(`"${ticket}: make the change" stays pending`);
	expect(listed.text).toContain(`its ticket ${ticket} is held by your delegate`);
	expect(statusOf((await show(ticket)).issue)).toBe(held.issue.metadata["todo.status"]);
	await useTool(host, running.child);
	await finish(host, running.child, async () => "Left it open.");
	await eventually(async () => (await show(ticket)).issue.metadata["opencode.subagent_id"], undefined);
	expect(statusOf((await show(ticket)).issue)).toBe("pending");
	const again = await write(host, id, list);
	expect(again.status, again.text).not.toBe("error");
	expect(again.text).toContain("the hand-back is for you to review");
	expect(again.text).not.toContain("is held by your delegate");
	// The resent list ran no core op, so it is a view: the hand-back's finding is told now.
	expect(again.text.split("\n").filter((line: string) => line.includes("its finding is"))).toEqual([expect.stringMatching(new RegExp(`^Kata: .+ reported on ${ticket}; its finding is ${ticket}:`))]);
	expect(statusOf((await show(ticket)).issue)).toBe("pending");
	expect((await show(ticket)).issue.metadata["work.attention"]).toBe("needs-human");
	expect((await write(host, id, todos([`${ticket}: make the change`, "pending"]))).status).not.toBe("error");
	const started = await write(host, id, list);
	expect(started.status, started.text).not.toBe("error");
	expect(statusOf((await show(ticket)).issue)).toBe("in_progress");
});

test("a plain item a subagent handed back stays unstarted after a resent in_progress, also across a restart, until the list sends it pending first", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const running = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	await host.context(running.child.id);
	await useTool(host, running.child);
	await finish(host, running.child, async () => "Left it open.");
	await eventually(async () => (await item(id, "Implement parser module")).metadata["opencode.subagent_id"], undefined);
	const working = todos(["Implement parser module", "in_progress"]);
	const held = await write(host, id, working);
	expect(held.text).toContain("the hand-back is for you to review");
	expect((await item(id, "Implement parser module")).metadata["work.attention"]).toBe("needs-human");
	const restarted = await restart(host);
	expect((await write(restarted, id, working)).text).toContain("the hand-back is for you to review");
	await write(restarted, id, todos(["Implement parser module", "pending"]));
	const again = await restart(restarted);
	expect((await write(again, id, working)).status).not.toBe("error");
	expect(statusOf(await item(id, "Implement parser module"))).toBe("in_progress");
});

test("a block on a handed-back item leaves the subagent's question standing and writes its reason once it is gone", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const running = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	await host.context(running.child.id);
	await useTool(host, running.child);
	const ref = qref(await item(id, "Implement parser module"));
	await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
	await kata(["meta", "set", ref, "work.attention_msg", "Which grammar do you mean?", "--json"]);
	await finish(host, running.child, async () => "Asked.");
	await eventually(async () => (await item(id, "Implement parser module")).metadata["opencode.subagent_id"], undefined);
	await write(host, id, todos({ content: "Implement parser module", status: "in_progress", blocker: "waiting on the spec" }));
	expect((await item(id, "Implement parser module")).metadata["work.attention_msg"]).toBe("Which grammar do you mean?");
	expect((await commentsOf(ref)).join("\n")).toContain("waiting on the spec");
	await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
	await kata(["meta", "unset", ref, "work.attention_msg", "--json"]);
	await write(host, id, todos({ content: "Implement parser module", status: "in_progress", blocker: "waiting on the spec" }));
	expect((await item(id, "Implement parser module")).metadata["work.attention_msg"]).toBe("waiting on the spec");
});

test("completing a handed-back item removes its review label once", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const running = await spawn(host, id, { prompt: "Implement parser module in the background.", background: true });
	await host.context(running.child.id);
	await useTool(host, running.child);
	await finish(host, running.child, async () => "Left it open.");
	await eventually(async () => (await item(id, "Implement parser module")).metadata["opencode.subagent_id"], undefined);
	const ref = qref(await item(id, "Implement parser module"));
	const removals = () => kataCalls().filter(call => call.startsWith("label rm") && call.includes(ref.split("#")[1]!)).length;
	const before = removals();
	await write(host, id, todos({ content: "Implement parser module", status: "completed", message: "Implemented the parser and verified it with the unit tests.", evidence: ["test:bun test"] }));
	expect((await show(ref)).issue.status).toBe("closed");
	expect(removals() - before).toBe(1);
});

test("a spawn that would delegate a ticket other open items name is told the way out in todowrite's words", async () => {
	const ticket = await ticketRef("Ticket two items work", { body: "Worked by two plan items." });
	const { host, id } = await startLead();
	await write(host, id, todos([`${ticket}: write the parser`, "pending"], [`${ticket}: test the parser`, "pending"]));
	const { result, child } = await spawn(host, id, { prompt: `Work on ${ticket}.` }, async () => "never");
	expect(result.status).toBe("error");
	expect(child).toBeUndefined();
	expect(result.text).toContain(`first todowrite passes ref ${ticket}`);
	expect(result.text).not.toContain("todo init");
});

test("a child is bound to the call whose prompt is its whole first message, not to an earlier call whose prompt that message ends with", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	// Two background calls wait for their children, and the first one's prompt is the end of the second's.
	const short = await spawn(host, id, { prompt: "Finish it.", background: true });
	const long = await spawn(host, id, { prompt: 'Work on "Implement parser module". Finish it.', background: true });
	// The second call's child reaches its first prompt first.
	const system = (await host.context(long.child.id)).system.join("\n");
	expect(assignmentOf(system).ref).toBe(qref(await item(id, "Implement parser module")));
	expect((await item(id, "Implement parser module")).metadata["opencode.subagent_id"]).toBe(long.child.id);
	// The first call is still its own child's: that one named nothing, so it is untracked.
	expect((await host.context(short.child.id)).system.join("\n")).toContain("you have no Kata issue");
	for (const { child } of [long, short]) await host.emit("session.execution.interrupted", { sessionID: child.id });
	await turnEnd(host, id);
});

test("the late end event of a run that its call's result already ended does not end the follow-up run that began since", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Implement parser module first part." }, async child => {
		await useTool(host, child);
		return "Only the first part is done.";
	});
	// OpenCode made the first run's end event by now; the plugin gets to it only later.
	// The follow-up starts after the first run's end event was made: the real Kata calls of the first run and the follow-up lie between.
	const firstEnded = Date.now() - 1;
	const ref = qref(await item(id, "Implement parser module"));
	const { child } = await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id, background: true });
	const system = (await host.context(child.id)).system.join("\n");
	expect(assignmentOf(system).ref).toBe(ref);
	await useTool(host, child);
	await host.emit("session.execution.succeeded", { sessionID: child.id }, firstEnded);
	// The follow-up still runs and still holds its issue.
	const held = (await show(ref)).issue;
	expect(held.metadata["opencode.subagent_id"]).toBe(child.id);
	expect(held.metadata.teammate).toBe(assignmentOf(system).teammate);
	expect((await host.context(child.id)).system.join("\n")).toContain(`Your Kata issue is ${ref};`);
	// Its own end event ends it.
	await closeAs(system);
	host.addAssistantText(child.id, "The rest is done.");
	await host.emit("session.execution.succeeded", { sessionID: child.id });
	await turnEnd(host, id);
	const closed = (await show(ref)).issue;
	expect(statusOf(closed)).toBe("closed:done");
	expect(closed.metadata["opencode.subagent_id"]).toBeUndefined();
});

test("a follow-up that joins a child still running is one run on the same issue: its end hands the issue back once with the report", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Implement parser module first part.", description: "Parser", detached: true });
	const ref = qref(await item(id, "Implement parser module"));
	const system = (await host.context(first.child.id)).system.join("\n");
	expect(assignmentOf(system).ref).toBe(ref);
	await useTool(host, first.child);
	// The child has not ended: the follow-up joins its run, and the child's next model call is the follow-up's first context hook.
	const second = await spawn(host, id, { prompt: "Also cover the edge cases.", sessionID: first.child.id, detached: true });
	expect(second.child.id).toBe(first.child.id);
	expect((await host.context(first.child.id)).system.join("\n")).toContain(`Your Kata issue is ${ref};`);
	expect((await show(ref)).issue.metadata["opencode.subagent_id"]).toBe(first.child.id);
	host.addAssistantText(first.child.id, "Both parts are done except the edge cases.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	const handed = (await show(ref)).issue;
	expect(handed.status).toBe("open");
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(qref(handed))).toContain("needs-review");
	const reports = (await commentsOf(ref)).filter(body => body.includes("Both parts are done except the edge cases."));
	expect(reports.length).toBe(1);
});

test("a child whose first context hook comes after the lead's turn ended still works its plan item, and a second spawn naming it is refused", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const call = await spawn(host, id, { prompt: "Implement parser module in the background.", description: "Parser", detached: true });
	expect(call.result.status, call.result.text).toBe("completed");
	await turnEnd(host, id);
	const ref = qref(await item(id, "Implement parser module"));
	const system = (await host.context(call.child.id)).system.join("\n");
	expect(assignmentOf(system).ref).toBe(ref);
	expect((await show(ref)).issue.metadata["opencode.subagent_id"]).toBe(call.child.id);
	const second = await spawn(host, id, { prompt: "Implement parser module again.", detached: true });
	expect(second.result.status).toBe("error");
	expect(second.result.text).toContain("already");
	await useTool(host, call.child);
	host.addAssistantText(call.child.id, "Parser module half done.");
	await host.emit("session.execution.succeeded", { sessionID: call.child.id });
	await turnEnd(host, id);
	const handed = (await show(ref)).issue;
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(qref(handed))).toContain("needs-review");
});

test("a late child whose prompt ends with a newer call's prompt binds to its own call, not the newer one", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const longer = await spawn(host, id, { prompt: "Implement parser module. Then report.", detached: true });
	await turnEnd(host, id);
	const shorter = await spawn(host, id, { prompt: "Then report.", detached: true });
	const system = (await host.context(longer.child.id)).system.join("\n");
	expect(assignmentOf(system).ref).toBe(qref(await item(id, "Implement parser module")));
	expect((await host.context(shorter.child.id)).system.join("\n")).toContain("you have no Kata issue");
});

test("a late child's follow-up that arrives before its first context hook does not keep the child from binding to its call", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const call = await spawn(host, id, { prompt: "Implement parser module in the background.", detached: true });
	await turnEnd(host, id);
	await spawn(host, id, { prompt: "Also cover the edge cases.", sessionID: call.child.id, detached: true });
	const ref = qref(await item(id, "Implement parser module"));
	expect(assignmentOf((await host.context(call.child.id)).system.join("\n")).ref).toBe(ref);
	expect((await show(ref)).issue.metadata["opencode.subagent_id"]).toBe(call.child.id);
});

for (const [flag, label] of [["detached", "a detached call"], ["background", "a background call"]] as const) {
	test(`${label} another plugin's hook refused is dropped at the turn end and does not bind a later child with the same prompt`, async () => {
		const { refuse, plugin } = refusing();
		const { host, id } = await startLead({ plugin });
		await write(host, id, todos(["Implement parser module", "pending"]));
		const refused = await spawn(host, id, { prompt: "Implement parser module in the background.", description: "Old call", [flag]: true });
		expect(refused.result.executed).toBe(false);
		await turnEnd(host, id);
		refuse.on = false;
		const next = await spawn(host, id, { prompt: "Implement parser module in the background.", description: "New call", detached: true });
		await turnEnd(host, id);
		// Both calls are past the lead's turn: the refused one never ran, so only the new one can bind the child.
		const system = (await host.context(next.child.id)).system.join("\n");
		expect(system).toContain("You are subagent New call.");
		expect(assignmentOf(system).ref).toBe(qref(await item(id, "Implement parser module")));
	});
}

test("a background delegate whose session is gone when its end event is handled still exits, and its issue goes back to the lead", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const gone = await running(host, id, "Implement parser module in the background.");
	host.sessions.delete(gone.child.id);
	await host.emit("session.execution.failed", { sessionID: gone.child.id });
	await turnEnd(host, id);
	const handed = (await show(gone.ref)).issue;
	expect(handed.status).toBe("open");
	expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(qref(handed))).toContain("needs-review");
	expect((await commentsOf(gone.ref)).join("\n")).toContain("failed without closing its Kata issue");
	// Nothing holds the item: it can be delegated again.
	const next = await spawn(host, id, { prompt: "Implement parser module again." }, async (_child, system) => { await closeAs(system); return "Done."; });
	expect(next.result.status, next.result.text).toBe("completed");
});

for (const [type, end] of [
	["session.deleted", (host: OpenCodeInstance, id: string) => { host.sessions.delete(id); }],
	["session.archived", (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = Date.now(); }],
] as const) {
	test(`a running delegate whose own session ends (${type}) exits as aborted, and its issue goes back to the lead`, async () => {
		const { host, id } = await startLead();
		await write(host, id, todos(["Implement parser module", "pending"]));
		const ended = await running(host, id, "Implement parser module in the background.");
		end(host, ended.child.id);
		await host.emit(type, { sessionID: ended.child.id });
		await turnEnd(host, id);
		const handed = (await show(ended.ref)).issue;
		expect(handed.status).toBe("open");
		expect(handed.metadata["opencode.subagent_id"]).toBeUndefined();
		expect(await labelsOf(qref(handed))).toContain("needs-review");
		expect((await commentsOf(ended.ref)).join("\n")).toContain("aborted without closing its Kata issue");
	});

	test(`a lead that ended (${type}) while its delegate still ran is finished once the delegate ends, without a restart`, async () => {
		const { host, id } = await startLead();
		await write(host, id, todos(["Implement parser module", "pending"]));
		const parent = qref(await parentOf(id));
		const delegate = await running(host, id, "Implement parser module in the background.");
		end(host, id);
		await host.emit(type, { sessionID: id });
		// The delegate closes its issue and ends: nothing is owed any more, so the ended lead closes its parent and is forgotten.
		await closeAs(delegate.system);
		await host.emit("session.execution.succeeded", { sessionID: delegate.child.id });
		await eventually(async () => (await show(parent)).issue.status, "closed");
		expect((await show(parent)).issue).toMatchObject({ status: "closed", closed_reason: "done" });
	});
}

test("one session's events do not wait for another session whose handler is still in Kata", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const slowed = await running(host, id, "Implement parser module in the background.");
	const other = host.createSession({ id: `${id}-other` }).id;
	await write(host, other, todos(["Unrelated item", "in_progress"]));
	const parent = qref(await parentOf(other));
	await write(host, other, todos({ content: "Unrelated item", status: "completed", message, evidence }));
	// The delegate's exit is held in its hand back while the other lead's session is deleted.
	holdCalls("notify");
	const exit = host.emit("session.execution.succeeded", { sessionID: slowed.child.id });
	expect(await until(() => notifiesAbout(slowed.ref).length > 0)).toBe(true);
	host.sessions.delete(other);
	const deleted = host.emit("session.deleted", { sessionID: other });
	await eventually(async () => (await show(parent)).issue.status, "closed");
	releaseCalls();
	await Promise.all([exit, deleted]);
});

test("AgentsView labels: an OpenCode lead carries its plan parent and a child its plan item as opencode:<id>, the child's from its first tool use", async () => {
	// A real `agentsview` stand-in on PATH: the adapter spawns it as OpenCode's exec would.
	const bin = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "agentsview-"));
	const log = path.join(bin, "calls.log");
	writeFileSync(path.join(bin, "agentsview"), `#!/bin/bash\necho "$@" >> "${log}"\n`);
	chmodSync(path.join(bin, "agentsview"), 0o755);
	const saved = process.env.PATH;
	process.env.PATH = `${bin}${path.delimiter}${saved}`;
	process.env.KATA_AGENTSVIEW_LABELS = "on";
	try {
		const { host, id } = await startLead();
		await write(host, id, todos(["Implement parser module", "in_progress"], ["Document the parser output", "pending"]));
		const read = () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []);
		const parent = qref(await parentOf(id));
		await eventually(async () => read(), [`session label opencode:${id} kata=${parent}`]);
		const seen: { ref?: string } = {};
		const { child } = await spawn(host, id, { prompt: "Please implement parser module, then verify it.", description: "Parser work" }, async (_child, system) => {
			seen.ref = assignmentOf(system).ref;
			await useTool(host, _child);
			return "Done.";
		});
		await eventually(async () => read().slice(1), [`session label opencode:${child.id} kata=${seen.ref}`]);
	} finally { process.env.PATH = saved; }
});

test("a look-alike answer a subagent saw stops the lead's teammate setting on it too, and a failed answer teaches nothing", async () => {
	const { host, id } = await startLead({ teammate: "lead-mate" });
	await write(host, id, todos(["Implement parser module", "in_progress"]));
	const create = { title: "Found a bug", idempotency_key: "k1" };
	const foreign = () => ({ output: { ok: true }, content: [] });
	const comment = { ref: "ab12", body: "b", idempotency_key: "k2" };
	expect(await mcpCall(host, id, "lookalike_kata_create", create, () => { throw new Error("boom"); })).toEqual({ ...create, teammate: "lead-mate" });
	await spawn(host, id, { prompt: "Please implement parser module.", description: "Parser work" }, async (child, system) => {
		await mcpCall(host, child.id, "lookalike_kata_create", create, foreign);
		await closeAs(system);
		return "done";
	});
	expect(await mcpCall(host, id, "lookalike_kata_create", create, foreign)).toEqual(create);
	expect(await mcpCall(host, id, "lookalike_kata_comment", comment, foreign)).toEqual(comment);
	expect(await mcpCall(host, id, "second_kata_create", create)).toEqual({ ...create, teammate: "lead-mate" });
	expect(await mcpCall(host, id, "second_kata_comment", comment)).toEqual({ ...comment, teammate: "lead-mate" });
});

test("the lead's Kata MCP create and comment, and on Kata 0.27 or later its claim and other issue writes, carry the teammate setting when the call names none; other tools and a named teammate run as written", async () => {
	const { host, id } = await startLead({ teammate: "lead-mate" });
	const ran = (tool: string, input: object, answer?: () => unknown) => mcpCall(host, id, tool, input, answer);
	const create = { title: "Found a bug", idempotency_key: "k1" };
	const comment = { ref: "ab12", body: "reply", idempotency_key: "k2", reply_to: "c:1" };
	expect(await ran("kata_kata_create", create)).toEqual({ ...create, teammate: "lead-mate" });
	expect(await ran("tracker_kata_comment", comment)).toEqual({ ...comment, teammate: "lead-mate" });
	expect(await ran("kata_kata_create", { ...create, teammate: "other" })).toEqual({ ...create, teammate: "other" });
	const notify = { ref: "ab12", to: "boss", message: "m" };
	expect(await ran("tracker_kata_notify", notify)).toEqual({ ...notify, teammate: "lead-mate" });
	expect(await ran("kata_kata_notify", { ref: "ab12", to: "boss", clear: true })).toEqual({ ref: "ab12", to: "boss", clear: true });
	expect(await ran("kata_kata_claim", { ref: "ab12", idempotency_key: "k3" })).toEqual({ ref: "ab12", idempotency_key: "k3", teammate: "lead-mate" });
	expect(await ran("kata_kata_set_label", { ref: "ab12", label: "bug", present: true })).toEqual({ ref: "ab12", label: "bug", present: true, teammate: "lead-mate" });
	expect(await ran("kata_kata_claim", { ref: "ab12", teammate: "other" })).toEqual({ ref: "ab12", teammate: "other" });
	expect(await ran("kata_kata_show", { ref: "ab12" })).toEqual({ ref: "ab12" });
	expect(await ran("x_kata_create", { name: "widget" })).toEqual({ name: "widget" });
});


test("a subagent call that ends in an error with no tool used leaves the host's failure text off its issue", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const { result } = await spawn(host, id, { prompt: "Implement parser module.", description: "Parser", failWith: "boom: the model gave up" });
	expect(result.status).toBe("error");
	const issue = await item(id, "Implement parser module");
	expect(issue.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(((await show(qref(issue))).comments ?? []).map((c: any) => c.body).join("\n")).not.toContain("boom");
});

test("a follow-up that says nothing does not post the previous run's answer as its report", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id, detached: true });
	await host.context(first.child.id);
	await useTool(host, first.child);
	await host.emit("session.execution.interrupted", { sessionID: first.child.id });
	await turnEnd(host, id);
	expect((await commentsOf(ref)).join("\n").match(/The first answer\./g)).toHaveLength(1);
});

test("a follow-up that begins while the earlier run's answer is read keeps each run's answer once", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	const read = host.ctx.session.context.bind(host.ctx.session), gate = Promise.withResolvers<void>(), reading = Promise.withResolvers<void>();
	let held = false;
	host.ctx.session.context = (async (input: any) => { if (!held) { held = true; reading.resolve(); await gate.promise; } return read(input); }) as typeof host.ctx.session.context;
	const ending = host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await reading.promise;
	await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id, detached: true });
	await host.context(first.child.id);
	gate.resolve();
	await ending;
	host.addAssistantText(first.child.id, "The second answer.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	const posted = (await commentsOf(ref)).join("\n");
	expect(posted.match(/The first answer\./g)).toHaveLength(1);
	expect(posted.match(/The second answer\./g)).toHaveLength(1);
});

test("a save that failed earlier is made good when the instance goes away", async () => {
	const { host, id } = await startLead();
	const storage = host.ctx.storage, set = storage.set.bind(storage);
	let failing = true;
	storage.set = (async (key: string, value: any) => { if (failing && key.endsWith("/entries")) throw new Error("storage is down"); return set(key, value); }) as typeof storage.set;
	await write(host, id, todos(["Saved after a storage error", "pending"]));
	failing = false;
	await host.shutdown();
	expect(JSON.stringify(await storage.get(`session/${id}/entries`))).toContain("Saved after a storage error");
});

test("the end of an earlier run that is handled after a follow-up began keeps its answer", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	// OpenCode makes the end event now; the plugin gets to it after the follow-up began.
	const ended = Date.now();
	await until(() => Date.now() > ended);
	await spawn(host, id, { prompt: "Now finish the rest.", sessionID: first.child.id, detached: true });
	await host.context(first.child.id);
	await host.emit("session.execution.succeeded", { sessionID: first.child.id }, ended);
	host.addAssistantText(first.child.id, "The second answer.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	const posted = (await commentsOf(ref)).join("\n");
	expect(posted.match(/The first answer\./g)).toHaveLength(1);
	expect(posted.match(/The second answer\./g)).toHaveLength(1);
});

test("an earlier run's answer whose post met an outage is posted at a later turn's end", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	const ended = Date.now();
	await until(() => Date.now() > ended);
	await spawn(host, id, { prompt: "Now the next part.", sessionID: first.child.id }, async () => "The last answer.");
	kataDown();
	await host.emit("session.execution.succeeded", { sessionID: first.child.id }, ended);
	kataDown(false);
	expect((await commentsOf(ref)).join("\n")).not.toContain("The first answer.");
	await turnEnd(host, id);
	await eventually(async () => (await commentsOf(ref)).join("\n").includes("The first answer."), true);
});

test("a failed call a follow-up overtook does not post the host's wording as the subagent's answer", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const gate = Promise.withResolvers<void>(), begun = Promise.withResolvers<void>();
	let child: FakeSession | undefined;
	const first = host.callTool(id, "subagent", { agent: "general", description: "Work item", prompt: 'Work on "Implement parser module".' }, {
		execute: async given => {
			child = host.createSession({ parentID: id, messages: [subagentMessage(given.prompt)] });
			await host.context(child.id);
			begun.resolve();
			await gate.promise;
			throw new Error("the model went away");
		},
	});
	await begun.promise;
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, child!);
	await spawn(host, id, { prompt: "Now finish the rest.", sessionID: child!.id, detached: true });
	await host.context(child!.id);
	gate.resolve();
	await first;
	host.addAssistantText(child!.id, "The second answer.");
	await host.emit("session.execution.succeeded", { sessionID: child!.id });
	await turnEnd(host, id);
	const posted = (await commentsOf(ref)).join("\n");
	expect(posted).toContain("The second answer.");
	expect(posted).not.toContain("the model went away");
});

test("a lead whose clear fails at an archive is forgotten all the same, and saves again", async () => {
	const { host, id } = await startLead();
	const storage = host.ctx.storage, remove = storage.remove.bind(storage);
	let failing = true;
	storage.remove = (async (key: string) => { if (failing) throw new Error("storage is down"); return remove(key); }) as typeof storage.remove;
	host.sessions.get(id)!.archived = Date.now();
	await host.emit("session.archived", { sessionID: id });
	failing = false;
	host.sessions.get(id)!.archived = undefined;
	await write(host, id, todos(["Written after the failed clear", "pending"]));
	expect(JSON.stringify(await storage.get(`session/${id}/entries`))).toContain("Written after the failed clear");
});

test("the end of a run that two follow-ups replaced still keeps its answer", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	const ended = Date.now();
	await until(() => Date.now() > ended);
	for (const prompt of ["Now the next part.", "And the last part."]) {
		await spawn(host, id, { prompt, sessionID: first.child.id, detached: true });
		await host.context(first.child.id);
	}
	await host.emit("session.execution.succeeded", { sessionID: first.child.id }, ended);
	host.addAssistantText(first.child.id, "The last answer.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	expect((await commentsOf(ref)).join("\n").match(/The first answer\./g)).toHaveLength(1);
});

test("an earlier run whose end is handled after its foreground follow-up returned keeps its answer", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: 'Work on "Implement parser module".', detached: true });
	await host.context(first.child.id);
	const ref = qref(await item(id, "Implement parser module"));
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The first answer.");
	const ended = Date.now();
	await until(() => Date.now() > ended);
	await spawn(host, id, { prompt: "Now the next part.", sessionID: first.child.id }, async () => "The last answer.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id }, ended);
	await turnEnd(host, id);
	expect((await commentsOf(ref)).join("\n").match(/The first answer\./g)).toHaveLength(1);
});

// OpenCode wakes a child for the result of its own background command: a turn that no `subagent` call of the lead started.
function wakeUp(host: OpenCodeInstance, child: FakeSession) {
	host.addMessage(child.id, userMessage("The background command finished."));
	return host.context(child.id);
}
const commented = async (ref: string) => (await commentsOf(ref)).join("\n");
const times = (text: string, part: string) => text.split(part).length - 1;

async function handedBack(ref: string, childID: string) {
	const { issue } = await show(ref);
	expect(issue.metadata["opencode.subagent_id"]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
	expect(await commented(ref)).not.toContain("undefined");
	expect(times(await commented(ref), "The build passed."), childID).toBe(1);
}

for (const event of ["session.execution.succeeded", "session.execution.interrupted"]) test(`a child's own turn after its hand-back, ended by ${event}, takes the item up and hands it back with its report`, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await running(host, id, "Implement parser module in the background.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	const before = await commented(first.ref);
	// A compaction or a title request is an execution with no context hook: it is no turn of the child.
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	expect(await commented(first.ref)).toBe(before);

	expect(assignmentOf((await wakeUp(host, first.child)).system.join("\n")).ref).toBe(first.ref);
	expect((await show(first.ref)).issue.metadata["opencode.subagent_id"]).toBe(first.child.id);
	// Each further model request of the turn belongs to the same run.
	await host.context(first.child.id);
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The build passed.");
	await host.emit(event, { sessionID: first.child.id });
	await turnEnd(host, id);
	await handedBack(first.ref, first.child.id);
});

test("a child's own turn that starts while its last turn is being handed back ends in a hand-back of its own", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await running(host, id, "Implement parser module in the background.");
	holdCalls("notify");
	const ending = host.emit("session.execution.succeeded", { sessionID: first.child.id });
	expect(await until(() => notifiesAbout(first.ref).length > 0)).toBe(true);
	// The context hook waits only this long for the use it queues, so it returns with that use queued behind the held hand-back.
	await shortened(LIMITS, "delegateBindMs", 50, async () => { await wakeUp(host, first.child); })();
	releaseCalls();
	await ending;
	expect((await show(first.ref)).issue.metadata["opencode.subagent_id"]).toBe(first.child.id);
	await useTool(host, first.child);
	host.addAssistantText(first.child.id, "The build passed.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	await handedBack(first.ref, first.child.id);
});

test("a child's own turn that starts before the plugin handled the last one's end keeps the item until it ends itself", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await running(host, id, "Implement parser module in the background.");
	// When OpenCode made that end: before the next model request, though the plugin handles it after.
	const ended = Date.now() - 1;
	await wakeUp(host, first.child);
	await host.emit("session.execution.succeeded", { sessionID: first.child.id }, ended);
	expect((await show(first.ref)).issue.metadata["opencode.subagent_id"]).toBe(first.child.id);
	expect(await labelsOf(first.ref)).not.toContain("needs-review");
	host.addAssistantText(first.child.id, "The build passed.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	await handedBack(first.ref, first.child.id);
	expect(times(await commented(first.ref), "Stopped before closing.")).toBe(1);
});

test("a child's own turn after a restart of OpenCode takes the item up again and hands it back with its report", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await running(host, id, "Implement parser module in the background.");
	const restarted = await restart(host);
	await turnEnd(restarted, id);
	const child = restarted.sessions.get(first.child.id)!;
	await wakeUp(restarted, child);
	expect((await show(first.ref)).issue.metadata["opencode.subagent_id"]).toBe(child.id);
	await useTool(restarted, child);
	restarted.addAssistantText(child.id, "The build passed.");
	await restarted.emit("session.execution.succeeded", { sessionID: child.id });
	await turnEnd(restarted, id);
	await handedBack(first.ref, child.id);
});

test("an untracked child's own turn posts its report on the plan parent", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Implement parser module", "pending"]));
	const first = await spawn(host, id, { prompt: "Summarize the weather forecast for tomorrow.", description: "Weather" }, async () => "Sunny, with a light breeze.");
	const parent = qref(await parentOf(id));
	await wakeUp(host, first.child);
	host.addAssistantText(first.child.id, "The build passed.");
	await host.emit("session.execution.succeeded", { sessionID: first.child.id });
	await turnEnd(host, id);
	expect(times(await commented(parent), "Report from subagent Weather (after a follow-up):\n\nThe build passed.")).toBe(1);
});
