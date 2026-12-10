import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LIMITS } from "../plugins/opencode/limits";
import { attachmentIdOf, EVIDENCE as evidence, eventually, finishes, later, MESSAGE as message, shortened, until, withBound } from "./kata-fixture";
import { currentList, openCodeKata, PROJECT, qref, SAVED, statusOf, todos, write } from "./opencode-fixture";
import { expectRules } from "./rules";
import { PR_BLOCK } from "./open-pr";
import { type OpenCodeInstance } from "./opencode-host";
import opencode from "../plugins/opencode/kata";

const {
	kata, show, home: kataHome, startHost, startLead, newSession, restart, parentOf, ticketRef, childrenOf, closeEvents, savedOf, forgotten,
	kataCalls, forgetCalls, throttleCloses, holdCalls, releaseCalls, kataDown,
} = openCodeKata("opencode");

test("setup registers todowrite with the list schema and registers no other tool", async () => {
	const host = await startHost();
	expect(host.registrationErrors).toEqual([]);
	const tool = host.tool("todowrite");
	expect(tool.options).toEqual({ codemode: false });
	expect(tool.input.properties.todos.items.required).toEqual(["content", "status"]);
	expect(tool.description).toContain("WHOLE list");
	expect([...host.tools().keys()]).toEqual(["todowrite"]);
});

// Lets a throttled close come due, restarts the plugin on the same storage and waits until the session is forgotten.
const drained = (host: OpenCodeInstance, id: string) =>
	later(async () => {
		const restarted = await restart(host);
		expect(await until(() => forgotten(restarted, id))).toBe(true);
	});

test("the first todowrite creates the automatic parent and one pending task per item, and starts nothing", async () => {
	const { host, id } = await startLead();
	const result = await write(host, id, todos(["Write the parser", "pending"], ["Test the parser", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((result.metadata as any).todos).toEqual([{ content: "Write the parser", status: "pending" }, { content: "Test the parser", status: "pending" }]);
	const parent = await parentOf(id);
	expect(parent.metadata["opencode.auto_parent"]).toBe(true);
	expect(parent.metadata["opencode.session_id"]).toBe(id);
	expect(parent.owner).toBe("opencode-builder");
	const children = await childrenOf(qref(parent));
	expect(children.map(c => [c.title, statusOf(c)])).toEqual([["Write the parser", "pending"], ["Test the parser", "pending"]]);
});

test("the context hook shows the plan only while the history holds no todowrite result", async () => {
	const { host, id } = await startLead();
	expect((await host.context(id)).system).toEqual([]);
	await write(host, id, todos(["Show the plan", "pending"]));
	const call = { type: "tool", id: "call_1", name: "todowrite", state: { status: "completed", input: {}, content: [{ type: "text", text: "plan" }] } };
	const compaction = { type: "compaction", status: "completed", reason: "auto", summary: "earlier work" };
	// A resumed session whose history holds no result yet gets the section.
	host.addMessage(id, { type: "user", text: "go" });
	const { system } = await host.context(id);
	expect(system).toHaveLength(1);
	expect(system[0]).toContain("The todowrite tool is backed by Kata");
	expect(system[0]).toContain("Show the plan");
	expect(system[0]).toContain(qref(await parentOf(id)));
	// With the result in the history the plan is not repeated, so the system prompt does not change with the plan.
	host.addMessage(id, { type: "assistant", agent: "build", content: [call], time: { created: 0 } });
	expect((await host.context(id)).system).toEqual([]);
	await write(host, id, todos(["Show the plan", "in_progress"]));
	expect((await host.context(id)).system).toEqual([]);
	// A compaction drops the result it summarized, and an error result does not count.
	host.addMessage(id, compaction);
	expect((await host.context(id)).system).toHaveLength(1);
	host.addMessage(id, { type: "assistant", agent: "build", content: [{ ...call, state: { status: "error", input: {}, error: { message: "x" } } }], time: { created: 0 } });
	expect((await host.context(id)).system).toHaveLength(1);
	host.addMessage(id, { type: "assistant", agent: "build", content: [call], time: { created: 0 } });
	expect((await host.context(id)).system).toEqual([]);
	// A resume keeps the history and its result, so the plan is not sent again until a compaction summarizes it.
	const resumed = await restart(host);
	expect((await resumed.context(id)).system).toEqual([]);
	resumed.addMessage(id, compaction);
	expect((await resumed.context(id)).system).toHaveLength(1);
});

test("the context hook reads Kata for the plan section only when it sends one, and shows a task its subagent closed as done", () => withBound(LIMITS, 10_000, readsForPlanSection));
async function readsForPlanSection() {
	const { host, id } = await startLead();
	await write(host, id, todos(["Closed by a subagent", "pending"], ["Still to do", "pending"]));
	const parent = await parentOf(id);
	const child = (await childrenOf(qref(parent))).find(c => c.title === "Closed by a subagent")!;
	await kata(["meta", "set", child.short_id, "opencode.subagent_id", `sub-${child.short_id}`, "--json"]);
	await kata(["meta", "set", child.short_id, "teammate", `opencode-worker-${child.short_id}`, "--json"]);
	await write(host, id, todos(["Closed by a subagent", "pending"], ["Still to do", "pending"]));
	host.addMessage(id, { type: "user", text: "go" });
	expect((await host.context(id)).system[0]).toMatch(/Closed by a subagent .*delegated/);
	await kata(["close", child.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", `opencode-worker-${child.short_id}`, "--json"]);
	expect((await host.context(id)).system[0]).toMatch(/\[x\] Closed by a subagent/);
	expect((await host.context(id)).system[0]).not.toContain("delegated");
	// With a todowrite result in the window no section is sent, and Kata is not read for one.
	const call = { type: "tool", id: "call_1", name: "todowrite", state: { status: "completed", input: {}, content: [{ type: "text", text: "plan" }] } };
	host.addMessage(id, { type: "assistant", agent: "build", content: [call], time: { created: 0 } });
	forgetCalls();
	expect((await host.context(id)).system).toEqual([]);
	expect(kataCalls().filter(line => /^show\b/.test(line))).toEqual([]);
}

test("a later list starts, completes and cancels items; the closes carry the evidence and the opencode transcript pair", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
	const { host, id } = await startLead();
	await write(host, id, todos(["Build it", "pending"], ["Check it", "pending"], ["Skip it", "pending"]));
	const ref = qref(await parentOf(id));
	let result = await write(host, id, todos(["Build it", "in_progress"], ["Check it", "pending"], ["Skip it", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress", "pending", "pending"]);
	result = await write(host, id, todos(["Build it", "in_progress"], ["Check it", "in_progress"], ["Skip it", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress", "in_progress", "pending"]);
	result = await write(host, id, todos(
		{ content: "Build it", status: "completed", message, evidence },
		["Check it", "in_progress"],
		{ content: "Skip it", status: "cancelled", reason: "The parser already covers it, so this item is no longer needed." }));
	expect(result.status, result.text).toBe("completed");
	const [built, checked, skipped] = await childrenOf(ref);
	expect([built, checked, skipped].map(statusOf)).toEqual(["closed:done", "in_progress", "closed:wontfix"]);
	const closes = await closeEvents();
	const builtClose = closes.find(e => e.issue_uid === built.uid), skippedClose = closes.find(e => e.issue_uid === skipped.uid);
	expect(builtClose.payload.evidence).toEqual([{ type: "test", command: "bun test fixture" }]);
	expect(builtClose.payload.transcript).toMatchObject({ agent: "opencode", session_id: id });
	expect(skippedClose.payload.reason).toBe("wontfix");
	result = await write(host, id, todos(["Build it", "completed"], ["Check it", "in_progress"], ["Skip it", "cancelled"]));
	expect(result.status, result.text).toBe("completed");
	expect(process.env.KATA_TRANSCRIPT_SESSION_ID).toBeUndefined();
});

test("a blocker pauses an item and its removal resumes it; the list shows the blocked item as in_progress with its blocker", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Wait for the review", "in_progress"]));
	const ref = qref(await parentOf(id));
	let result = await write(host, id, todos({ content: "Wait for the review", status: "in_progress", blocker: "Waiting for the reviewer's answer" }));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["blocked"]);
	expect((result.metadata as any).todos).toEqual([{ content: "Wait for the review", status: "in_progress", blocker: "Waiting for the reviewer's answer" }]);
	result = await write(host, id, todos(["Wait for the review", "in_progress"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
	expect((result.metadata as any).todos).toEqual([{ content: "Wait for the review", status: "in_progress" }]);
});

test("a refused list leaves Kata unchanged and ends with the current list", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Alpha item", "in_progress"], ["Beta item", "pending"], ["Gamma item", "pending"]));
	const parent = await parentOf(id), ref = qref(parent);
	await write(host, id, todos({ content: "Alpha item", status: "completed", message, evidence }, ["Beta item", "pending"], ["Gamma item", "pending"]));
	const snapshot = async () => JSON.stringify([(await show(ref)).issue.revision, (await childrenOf(ref)).map(c => [c.title, c.revision, statusOf(c)])]);
	const before = await snapshot();
	const refused = await write(host, id, todos(["Alpha item", "completed"], ["Beta item", "pending"]));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("Refused:");
	expect(refused.text).toContain("Nothing was changed");
	expect(refused.text).toContain('"Gamma item" is missing from the list');
	expect(currentList(refused.text)).toEqual([{ content: "Alpha item", status: "completed" }, { content: "Beta item", status: "pending" }, { content: "Gamma item", status: "pending" }]);
	expect(await snapshot()).toBe(before);
	const malformed = await write(host, id, { todos: [{ content: "Only content" }] });
	expect(malformed.status).toBe("error");
	expect(malformed.text).toContain("status must be one of");
});

test("an item added to the plan outside the session must be sent back unchanged", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Own item", "pending"]));
	const ref = qref(await parentOf(id));
	const created = await kata(["create", "--parent", ref, "--project", PROJECT, "--meta", "todo.phase=Tasks", "--meta", "todo.status=pending", "--force-new", "--json", "--", "Added by a teammate"]);
	expect(created.issue.short_id).toBeString();
	const refused = await write(host, id, todos(["Own item", "pending"]));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain('"Added by a teammate" was added to the Kata plan outside this session');
	expect(refused.text).toContain("unchanged");
	const accepted = await write(host, id, { todos: currentList(refused.text) });
	expect(accepted.status, accepted.text).toBe("completed");
});

test("an op that fails after another succeeded ends with the current Kata list, and the item it appended is still the session's own", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Held item", "pending"]));
	const ref = qref(await parentOf(id));
	const [held] = await childrenOf(ref);
	// Another teammate holds the task: starting it is refused by the core, after the new item was appended.
	await kata(["meta", "set", qref(held), "teammate", "someone-else", "--json"]);
	const result = await write(host, id, todos(["Held item", "in_progress"], ["Appended item", "pending"]));
	expect(result.status).toBe("error");
	expect(result.text).toContain("belongs to teammate someone-else");
	expect(currentList(result.text)).toEqual([{ content: "Held item", status: "pending" }, { content: "Appended item", status: "pending" }]);
	expect((await childrenOf(ref)).map(c => c.title)).toEqual(["Held item", "Appended item"]);
	const refused = await write(host, id, todos(["Held item", "pending"]));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain('"Appended item" is missing from the list');
	expect(refused.text).toContain("cancelled");
	expect(refused.text).not.toContain("outside this session");
});

for (const type of ["session.execution.succeeded", "session.execution.failed", "session.execution.interrupted"]) {
	test(`${type} settles the lead's pending closes and leaves the automatic parent open`, async () => {
		const { host, id } = await startLead();
		await write(host, id, todos(["Throttled item", "in_progress"]));
		const ref = qref(await parentOf(id));
		throttleCloses();
		const deferred = await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }));
		expect(deferred.status, deferred.text).toBe("completed");
		expect(deferred.text).toContain("deferred");
		expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
		throttleCloses(false);
		await host.emit(type, { sessionID: id });
		expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
		// The retry may finish after the emit returned: keep the clock advanced while waiting for it.
		await later(async () => {
			await host.emit(type, { sessionID: id });
			await eventually(async () => (await childrenOf(ref)).map(statusOf), ["closed:done"]);
		});
		expect((await show(ref)).issue.status).toBe("open");
	});
}

for (const type of ["session.deleted", "session.archived"]) {
	test(`${type} closes the automatic parent from its children's evidence and forgets the session`, async () => {
		process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
		const { host, id } = await startLead();
		await write(host, id, todos(["Only item", "in_progress"]));
		const ref = qref(await parentOf(id));
		await write(host, id, todos({ content: "Only item", status: "completed", message, evidence }));
		await host.emit("session.execution.succeeded", { sessionID: id });
		expect((await show(ref)).issue.status).toBe("open");
		await host.emit(type, { sessionID: id });
		const parent = (await show(ref)).issue;
		expect(parent.status).toBe("closed");
		expect(parent.closed_reason).toBe("done");
		const close = (await closeEvents()).find(e => e.issue_uid === parent.uid);
		expect(close.payload.transcript).toMatchObject({ agent: "opencode", session_id: id });
		expect(forgotten(host, id)).toBe(true);
	});
}

test("an archived session with open tasks keeps its plan, and a deleted one keeps only what it owes", async () => {
	for (const type of ["session.archived", "session.deleted"]) {
		const { host, id, session } = await startLead();
		await write(host, id, todos(["Open item", "pending"]));
		if (type === "session.archived") session.archived = Date.now();
		else host.sessions.delete(id);
		await host.emit(type, { sessionID: id });
		if (type === "session.archived") expect(savedOf(host, id)).toMatchObject({ entries: true, ended: true });
		else expect(forgotten(host, id)).toBe(true);
	}
});

test("session.deleted while a close is refused keeps the saved state, and the next setup finishes it and then forgets the session", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }));
	expect(deferred.text).toContain("deferred");
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
	expect((await show(ref)).issue.status).toBe("open");
	expect(savedOf(host, id).entries).toBe(true);
	throttleCloses(false);
	await drained(host, id);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
	expect((await show(ref)).issue.status).toBe("closed");
});

test("session.deleted while a close is refused ends in one pass: that item keeps its hold for the retry, the session's other started item is released", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"], ["Running item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }, ["Running item", "in_progress"]));
	expect(deferred.text).toContain("deferred");
	const revision = (await childrenOf(ref))[0].revision;
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	const [refused, running] = await childrenOf(ref);
	// A release would change the refused item's revision, which voids its pending close.
	expect([refused.metadata["todo.session"], refused.revision, statusOf(refused)]).toEqual([id, revision, "in_progress"]);
	expect([running.metadata["todo.session"], statusOf(running)]).toEqual([undefined, "in_progress"]);
	expect(savedOf(host, id).ended).toBe(true);
	throttleCloses(false);
	await drained(host, id);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "in_progress"]);
	expect((await show(ref)).issue.status).toBe("open");
});

test("a lead that dropped every item leaves its automatic parent open on purpose, and its end forgets the session", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Only item", "in_progress"]));
	const ref = qref(await parentOf(id));
	const reason = "The parser already covers it, so this item is no longer needed.";
	const dropped = await write(host, id, todos({ content: "Only item", status: "cancelled", reason }));
	expect(dropped.status, dropped.text).toBe("completed");
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	// Every child is wontfix: the core flags the parent for a person instead of closing it, which is not work left.
	const parent = (await show(ref)).issue;
	expect(parent.status).toBe("open");
	expect(parent.labels).toContain("needs-review");
	expect(forgotten(host, id)).toBe(true);
});

test("setup returns before a saved ended session's Kata work is done, and the work finishes in the background", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }));
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	expect((await show(ref)).issue.status).toBe("open");
	throttleCloses(false);
	// The old instance's own cleanup is not what is measured.
	await host.shutdown();
	holdCalls();
	await later(async () => {
		// With every Kata call held, a setup that waited on Kata would never return.
		const restarting = restart(host);
		expect(await finishes(restarting)).toBe(true);
		const restarted = await restarting;
		releaseCalls();
		expect(await until(() => forgotten(restarted, id))).toBe(true);
	});
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
	expect((await show(ref)).issue.status).toBe("closed");
});

// An archive whose close Kata refused leaves an ended session; the user then keeps working in it. The first two ways of
// coming back clear the saved ended flag at once; the third is only seen by the next setup, which asks OpenCode.
for (const [how, resumed, clearedAtOnce] of [
	["`session.unarchived`", async (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = undefined; await host.emit("session.unarchived", { sessionID: id }); }, true],
	["a context hook", async (host: OpenCodeInstance, id: string) => { await host.context(id); }, true],
	["nothing the plugin saw, but OpenCode no longer reports it archived", async (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = undefined; }, false],
] as const) {
	test(`an archived session that is back (${how}) is not finished by the next setup`, async () => {
		const { host, id, session } = await startLead();
		await write(host, id, todos(["Throttled item", "in_progress"], ["Running item", "pending"]));
		const ref = qref(await parentOf(id));
		throttleCloses();
		await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }, ["Running item", "in_progress"]));
		session.archived = Date.now();
		await host.emit("session.archived", { sessionID: id });
		expect(savedOf(host, id).ended).toBe(true);
		await resumed(host, id);
		if (clearedAtOnce) expect(savedOf(host, id).ended).toBe(false);
		throttleCloses(false);
		let restarted!: OpenCodeInstance;
		await later(async () => {
			restarted = await restart(host);
			expect(await until(() => !savedOf(restarted, id).ended)).toBe(true);
			// The resumed lead finishes its refused close: the work a wrong ending would have raced with is then done.
			await eventually(async () => statusOf((await childrenOf(ref))[0]), "closed:done");
		});
		const [first, second] = await childrenOf(ref);
		expect([first, second].map(statusOf)).toEqual(["closed:done", "in_progress"]);
		// The archive ended the session: it released the item it had started and kept only the hold of the refused close.
		expect(second.metadata["todo.session"]).toBeUndefined();
		expect(savedOf(restarted, id).entries).toBe(true);
		expect((await restarted.context(id)).system[0]).toContain("Running item");
	});
}

// A delegate's tool call says nothing of its lead: it must not clear the ended session a lead was saved as.
for (const [type, end] of [
	["session.archived", (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = Date.now(); }],
	["session.deleted", (host: OpenCodeInstance, id: string) => { host.sessions.delete(id); }],
] as const) {
	test(`${type} while a delegate still runs stays an ended session through the delegate's tool calls, and the next setup finishes the session`, async () => {
		const { host, id } = await startLead();
		await write(host, id, todos(["Throttled item", "in_progress"]));
		const ref = qref(await parentOf(id));
		const child = host.createSession({ parentID: id });
		throttleCloses();
		await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }));
		end(host, id);
		await host.emit(type, { sessionID: id });
		expect(savedOf(host, id).ended).toBe(true);
		await host.callTool(child.id, "shell", { command: "ls" }, { execute: () => "ok" });
		expect(savedOf(host, id).ended).toBe(true);
		throttleCloses(false);
		await drained(host, id);
		expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
		expect((await show(ref)).issue.status).toBe("closed");
	});
}

test("cleanup drains a close that is due but never closes the parent, though every item is closed", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["First item", "in_progress"], ["Second item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos(["First item", "in_progress"], { content: "Second item", status: "completed", message, evidence }));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "First item", status: "completed", message, evidence }, ["Second item", "completed"]));
	expect(deferred.text).toContain("deferred");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress", "closed:done"]);
	throttleCloses(false);
	await later(() => host.shutdown());
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "closed:done"]);
	expect((await show(ref)).issue.status).toBe("open");
});

test("cleanup keeps the lead's started item held and a close it could not make saved", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Finished item", "in_progress"], ["Running item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Finished item", status: "completed", message, evidence }, ["Running item", "in_progress"]));
	expect(deferred.text).toContain("deferred");
	let [finished, running] = await childrenOf(ref);
	expect([finished.metadata["todo.session"], running.metadata["todo.session"]]).toEqual([id, id]);
	await host.shutdown();
	[finished, running] = await childrenOf(ref);
	expect([finished, running].map(statusOf)).toEqual(["in_progress", "in_progress"]);
	expect([finished.metadata["todo.session"], running.metadata["todo.session"]]).toEqual([id, id]);
	expect(savedOf(host, id).entries).toBe(true);
	expect((await show(ref)).issue.status).toBe("open");
});

test("cleanup returns within its deadline while Kata answers nothing, and a restart finishes the pending close once", shortened(LIMITS, "cleanupMs", 1500, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Deferred item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Deferred item", status: "completed", message, evidence }));
	expect(deferred.text).toContain("deferred");
	throttleCloses(false);
	holdCalls();
	// The turn's end tries the due close, which the held Kata never answers; the host's emit gives up on it by itself.
	void host.emit("session.execution.succeeded", { sessionID: id }).catch(() => {});
	await Bun.sleep(300);
	const started = performance.now();
	await host.shutdown();
	const took = performance.now() - started;
	// One deadline, not two in a row: it waited for the held Kata and no longer.
	expect(took).toBeGreaterThanOrEqual(LIMITS.cleanupMs - 100);
	expect(took).toBeLessThan(LIMITS.cleanupMs + 700);
	// The new instance starts while the old one's held calls are still out: neither may close the saved item twice.
	const restarted = await restart(host);
	releaseCalls();
	await later(() => restarted.emit("session.execution.succeeded", { sessionID: id }));
	await restarted.shutdown();
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
	const [item] = await childrenOf(ref);
	expect((await closeEvents()).filter(event => event.issue_uid === item.uid)).toHaveLength(1);
}));

test("a lead's save still waiting behind a held Kata call starts no call once the cleanup deadline has passed", shortened(LIMITS, "retryMs", 700, shortened(LIMITS, "cleanupMs", 1000, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Finished item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Finished item", status: "completed", message, evidence }));
	expect(deferred.text).toContain("deferred");
	throttleCloses(false);
	holdCalls();
	forgetCalls();
	// Every call is held, so the lead's save blocks on its first Kata call; the deadline passes during it, after the close came due.
	await host.shutdown();
	const atDeadline = kataCalls();
	expect(atDeadline.length).toBeGreaterThan(0);
	releaseCalls();
	await Bun.sleep(700);
	// The call that was running landed; the sweep that would have made the due close never started.
	expect(kataCalls()).toEqual(atDeadline);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
})));

test("once the cleanup deadline has passed during one close of a drain, no later call of the drain or of the sweep starts and the rest stays saved", shortened(LIMITS, "retryMs", 700, shortened(LIMITS, "cleanupMs", 1000, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["First item", "in_progress"], ["Second item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const done = (content: string) => ({ content, status: "completed" as const, message, evidence });
	const deferred = await write(host, id, todos(done("First item"), done("Second item")));
	expect(deferred.text).toContain("deferred");
	throttleCloses(false);
	holdCalls("close");
	forgetCalls();
	// The settlement timer's drain starts the first due close, which is held; the cleanup's sweep queues behind it and the deadline passes meanwhile.
	await Bun.sleep(900);
	await host.shutdown();
	const atDeadline = kataCalls();
	expect(atDeadline.some(call => call.startsWith("close"))).toBe(true);
	releaseCalls();
	await Bun.sleep(700);
	// The close that was running may land; nothing else started (no second close, no audit, no end attempt).
	expect(kataCalls()).toEqual(atDeadline);
	expect((await childrenOf(ref)).map(statusOf).filter(status => status === "in_progress").length).toBeGreaterThanOrEqual(1);
	// The next instance still owes the other close.
	const restarted = await restart(host);
	await later(() => restarted.emit("session.execution.succeeded", { sessionID: id }));
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "closed:done"]);
})));

test("the settlement timer of an evicted instance never fires", shortened(LIMITS, "retryMs", 300, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Finished item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Finished item", status: "completed", message, evidence }));
	expect(deferred.text).toContain("deferred");
	throttleCloses(false);
	await host.shutdown();
	forgetCalls();
	// The timer was armed for the throttled close, due 300 ms (plus margin) after it; the instance is gone by then.
	await Bun.sleep(900);
	expect(kataCalls()).toEqual([]);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
}));

test("cleanup does not wait for a host event stream that ignores the abort", async () => {
	const { host, id } = await startLead({ ignoreAbort: true });
	await write(host, id, todos(["Streamed item", "in_progress"]));
	const started = performance.now();
	await host.shutdown();
	expect(performance.now() - started).toBeLessThan(1000);
});

test("a restart resumes the session's plan and its saved pending closes", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Resumed item", "in_progress"], ["Later item", "pending"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	await write(host, id, todos({ content: "Resumed item", status: "completed", message, evidence }, ["Later item", "pending"]));
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress", "pending"]);
	const restarted = await restart(host);
	throttleCloses(false);
	// The saved close is due and the lead's turn ends: the new instance finishes it.
	await later(() => restarted.emit("session.execution.succeeded", { sessionID: id }));
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "pending"]);
	// The accepted contents survived, so a missing item is the model's omission.
	const refused = await write(restarted, id, todos(["Resumed item", "completed"]));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain('"Later item" is missing from the list');
	expect(refused.text).toContain("cancelled");
	const accepted = await write(restarted, id, todos(["Resumed item", "completed"], ["Later item", "in_progress"]));
	expect(accepted.status, accepted.text).toBe("completed");
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "in_progress"]);
	expect((await restarted.context(id)).system[0]).toContain("Later item");
});

test("sessions of one location keep separate plans, and a delegate's child session is left alone", async () => {
	const { host, id } = await startLead();
	const other = newSession(host);
	await write(host, id, todos(["First lead item", "pending"]));
	await write(host, other.id, todos(["Second lead item", "pending"]));
	expect(qref(await parentOf(id))).not.toBe(qref(await parentOf(other.id)));
	expect((await childrenOf(qref(await parentOf(id)))).map(c => c.title)).toEqual(["First lead item"]);

	const child = host.createSession({ parentID: id });
	expect((await host.context(child.id)).system).toEqual([]);
	const refused = await write(host, child.id, todos(["Child item", "pending"]));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("todowrite is for the lead session");
	await host.emit("session.execution.succeeded", { sessionID: child.id });
	await host.emit("session.deleted", { sessionID: child.id });
	expect((await kata(["list", "--status", "all", "--meta", `opencode.session_id=${child.id}`, "--limit", "5", "--json"])).issues).toEqual([]);
	// The lead is untouched by its child's end.
	expect((await show(qref(await parentOf(id)))).issue.status).toBe("open");
});

test("settings come from plugin options first, then the server's environment", async () => {
	const ticket = (title: string) => ticketRef(title, "A ticket a session plans under.");
	const optionRef = await ticket("Ticket named by an option");
	const withOption = await startLead({ ref: optionRef });
	let result = await write(withOption.host, withOption.id, todos(["Planned under the option ref", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(optionRef)).map(c => c.title)).toEqual(["Planned under the option ref"]);
	const envRef = await ticket("Ticket named by the environment");
	process.env.KATA_REF = envRef;
	const withEnv = await startLead();
	result = await write(withEnv.host, withEnv.id, todos(["Planned under the env ref", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(envRef)).map(c => c.title)).toEqual(["Planned under the env ref"]);
	const winnerRef = await ticket("Ticket named by an option next to an environment ref");
	const winner = await startLead({ ref: winnerRef });
	result = await write(winner.host, winner.id, todos(["Planned under the option ref, not the env one", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(winnerRef)).map(c => c.title)).toEqual(["Planned under the option ref, not the env one"]);
	expect((await childrenOf(envRef)).map(c => c.title)).toEqual(["Planned under the env ref"]);
	delete process.env.KATA_REF;
	const listRef = await ticket("Ticket named by the first list");
	const named = await startLead();
	result = await write(named.host, named.id, { ...todos(["Planned under the list ref", "pending"]), ref: listRef });
	expect(result.status, result.text).toBe("completed");
	expect((await childrenOf(listRef)).map(c => c.title)).toEqual(["Planned under the list ref"]);
});

test("a rejected storage read never fails a child session's tool calls", async () => {
	const host = await startHost();
	const child = host.createSession({ parentID: newSession(host).id });
	let reads = 0;
	host.ctx.storage.get = async () => { reads++; throw new Error("storage unavailable"); };
	const result = await host.callTool(child.id, "shell", { command: "ls" }, { execute: () => "ok" });
	expect(reads).toBeGreaterThan(0);
	expect(result.status, result.text).toBe("completed");
});

test("todowrite in a session OpenCode cannot read says so, and does not call the session a delegate", async () => {
	const { host, id } = await startLead();
	host.ctx.session.get = async () => { throw new Error("session read failed"); };
	const result = await write(host, id, todos(["Any item", "pending"]));
	expect(result.status).toBe("error");
	expect(result.text).toContain("could not read this session");
	expect(result.text).not.toContain("delegate");
});

test("a first list under a ticket that leaves out the ticket's open items is refused in todowrite's words, and the list with them is accepted", async () => {
	const ticket = await ticketRef("Ticket with an open item", "An earlier session planned under it.");
	const earlier = await startLead({ ref: ticket });
	await write(earlier.host, earlier.id, todos(["Left by an earlier session", "pending"]));
	const { host, id } = await startLead();
	const refused = await write(host, id, { ...todos(["A different plan", "pending"]), ref: ticket });
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("- [ ] Left by an earlier session");
	expect(refused.text).toContain("Send the list again");
	expect(refused.text).not.toMatch(/replace: true|call init/);
	const accepted = await write(host, id, { ...todos(["Left by an earlier session", "pending"], ["A different plan", "pending"]), ref: ticket });
	expect(accepted.status, accepted.text).toBe("completed");
	expect((await childrenOf(ticket)).map(c => c.title)).toEqual(["Left by an earlier session", "A different plan"]);
});

test("a saved session that was deleted while no instance ran is ended by the next setup", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Only item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos({ content: "Only item", status: "completed", message, evidence }));
	await host.shutdown();
	expect(savedOf(host, id).entries).toBe(true);
	// No event reaches a location that has no instance: the next setup learns it from OpenCode.
	host.sessions.delete(id);
	const restarted = await restart(host);
	expect(await until(() => forgotten(restarted, id))).toBe(true);
	expect((await show(ref)).issue).toMatchObject({ status: "closed", closed_reason: "done" });
});

test("a saved session whose resume is still reading storage when the instance stops is not bound after the stop", async () => {
	let gate: Promise<void> | undefined;
	const reading = Promise.withResolvers<void>();
	// Holds the resume at its read of the session's `ended` part.
	const gated: typeof opencode = { id: opencode.id, async setup(ctx: any) {
		const get = ctx.storage.get;
		ctx.storage.get = async (key: string) => { if (gate && key.endsWith(SAVED.ended)) { reading.resolve(); await gate; } return get(key); };
		return opencode.setup(ctx);
	} };
	const host = await startHost({ plugin: gated });
	const id = newSession(host).id;
	// A deferred close is saved work: the next setup resumes the session for it.
	await write(host, id, todos(["Throttled item", "in_progress"]));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }));
	expect(deferred.text).toContain("deferred");
	await host.shutdown();
	forgetCalls();
	const release = Promise.withResolvers<void>();
	gate = release.promise;
	const restarted = await restart(host);
	await reading.promise;
	const stopping = restarted.shutdown();
	release.resolve();
	// The cleanup waits for the resume, so whatever the resume did after the stop has been done when it returns.
	await stopping;
	expect(kataCalls()).toEqual([]);
});

test("a second lead on the same ticket is refused an item the first started, and takeover: true takes it over", async () => {
	const ticket = await ticketRef("Ticket two leads plan under", "Shared by two sessions.");
	const a = await startLead({ ref: ticket });
	await write(a.host, a.id, todos(["Shared item", "in_progress"]));
	const b = await startLead({ ref: ticket });
	const done = todos({ content: "Shared item", status: "completed", message, evidence });
	const refused = await write(b.host, b.id, done);
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("takeover: true");
	// The text speaks todowrite's interface, not the omp todo tool's.
	expect(refused.text).not.toMatch(/todo op=|todo start|repeat the call/);
	expect(refused.text).toContain("send the list again with takeover: true");
	expect(currentList(refused.text)).toEqual([{ content: "Shared item", status: "in_progress" }]);
	const [before] = await childrenOf(ticket);
	expect(statusOf(before)).toBe("in_progress");

	const taken = await write(b.host, b.id, { ...done, takeover: true });
	expect(taken.status, taken.text).toBe("completed");
	const [after] = await childrenOf(ticket);
	expect(after.status).toBe("closed");
	const comments = (await show(qref(after))).comments ?? [];
	expect(comments.some((c: any) => /Taken over by session .* from session .*, which started it/.test(c.body))).toBe(true);

	// A flag that is not a boolean is an error, not a silent no-takeover.
	const bad = await write(b.host, b.id, { ...done, takeover: "yes" });
	expect(bad.status).toBe("error");
	expect(bad.text).toContain("takeover must be a boolean");
});

test("contents with surrounding spaces, an inner newline and 600 characters resend as the same list with no ops", async () => {
	const { host, id } = await startLead();
	const contents = ["  padded on both sides  ", "first line\nsecond line", `long ${"x".repeat(600)}`, "tab\tand  double  spaces"];
	const first = await write(host, id, { todos: contents.map(content => ({ content, status: "pending" })) });
	expect(first.status, first.text).toBe("completed");
	const ref = qref(await parentOf(id));
	expect((await childrenOf(ref)).map(c => c.title)).toEqual(contents);
	forgetCalls();
	const again = await write(host, id, { todos: contents.map(content => ({ content, status: "pending" })) });
	expect(again.status, again.text).toBe("completed");
	expect(kataCalls().filter(line => /^(create|claim|meta|close|comment)\b/.test(line))).toEqual([]);
	// The list a refusal carries is the same text and is accepted too.
	const refused = await write(host, id, { todos: contents.slice(1).map(content => ({ content, status: "pending" })) });
	expect(refused.status).toBe("error");
	expect(currentList(refused.text).map((item: any) => item.content)).toEqual(contents);
	const accepted = await write(host, id, { todos: currentList(refused.text) });
	expect(accepted.status, accepted.text).toBe("completed");
});

test("a plan made elsewhere with one title in two phases shows it once, and a change applies to both copies", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Plan opener", "pending"]));
	const ref = qref(await parentOf(id));
	for (const phase of ["Design", "Build"]) {
		await kata(["create", "--parent", ref, "--project", PROJECT, "--meta", `todo.phase=${phase}`, "--meta", "todo.status=pending", "--force-new", "--json", "--", "Review the API"]);
	}
	const refused = await write(host, id, todos(["Plan opener", "pending"]));
	expect(refused.status).toBe("error");
	expect(currentList(refused.text)).toEqual([{ content: "Plan opener", status: "pending" }, { content: "Review the API", status: "pending" }]);
	const sent = await write(host, id, { todos: currentList(refused.text) });
	expect(sent.status, sent.text).toBe("completed");
	const started = await write(host, id, todos(["Plan opener", "pending"], ["Review the API", "in_progress"]));
	expect(started.status, started.text).toBe("completed");
	expect((await childrenOf(ref)).map(c => [c.title, statusOf(c)])).toEqual([["Plan opener", "pending"], ["Review the API", "in_progress"], ["Review the API", "in_progress"]]);
	const finished = await write(host, id, todos(["Plan opener", "pending"], { content: "Review the API", status: "completed", message, evidence }));
	expect(finished.status, finished.text).toBe("completed");
	expect((await childrenOf(ref)).map(c => [c.title, statusOf(c)])).toEqual([["Plan opener", "pending"], ["Review the API", "closed:done"], ["Review the API", "closed:done"]]);
});

test("an empty KATA_CLOSE_TRANSCRIPT_ENABLED reaches the plugin's own close as '', so Kata's config decides and none is recorded", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "";
	const { host, id } = await startLead();
	await write(host, id, todos(["Close with the switch empty", "pending"]));
	const ref = qref(await parentOf(id));
	const result = await write(host, id, todos({ content: "Close with the switch empty", status: "completed", message, evidence }));
	expect(result.status, result.text).toBe("completed");
	const [closed] = await childrenOf(ref);
	expect(statusOf(closed)).toBe("closed:done");
	const close = (await closeEvents()).find(e => e.issue_uid === closed.uid);
	expect(close.payload.transcript).toBeUndefined();
});

test("OpenCode's todowrite description carries the merged-only rule and holds an open PR; its evidence field says to cite the PR in the blocker's evidence", async () => {
	const host = await startHost();
	const tool = host.tool("todowrite");
	expectRules(`${tool.description}\n${JSON.stringify(tool.input)}`, "open-pr");
	expect(tool.description).toContain("(a merged PR only)");
	expect(tool.description).toMatch(/open PR[^.]*keep the item in_progress and set `blocker`/);
	expect(tool.input.properties.todos.items.properties.evidence.description).toContain(PR_BLOCK);
});

test("OpenCode's todowrite description stays short, leaves manual create/claim/close to the tool and the rest of Kata to the contract", async () => {
	const host = await startHost();
	const text = host.tool("todowrite").description;
	expect(text.trim().split(/\s+/).length).toBeLessThan(345);
	expectRules(text, "never-create-claim", "never-close");
	expect(text).toContain("follows the contract");
	expect(text).toContain('unless the `subagent` prompt says "leave the Kata issue open"');
});

test("a first list under a named parent nobody owns says so without telling OpenCode's agent to claim it, and the list that completes the last item says the parent is the agent's to close", async () => {
	const parent = await ticketRef("Named parent nobody owns", "A ticket a session plans under.");
	const { host, id } = await startLead();
	// Two ops in one call (the append and the start): the line of the first one still reaches the result.
	const started = await write(host, id, { ...todos(["Only step", "in_progress"]), ref: parent });
	expect(started.text).toContain(`Kata: parent ${parent} has no owner`);
	expect(started.text).not.toContain("kata claim");
	const done = await write(host, id, todos({ content: "Only step", status: "completed", message, evidence }));
	expect(done.status, done.text).toBe("completed");
	expect(done.text).toContain(`Kata: the plan has no open task left. Parent ${parent} is not the plugin's`);
	expect(done.text).toContain("stays open");
	expect(done.text).not.toContain("has no owner");
});

test("a list whose later op is refused still shows the parent line an earlier op of it said", async () => {
	const parent = await ticketRef("Named parent nobody owns, then a refused start", "A ticket two sessions plan under.");
	const { host, id } = await startLead();
	await write(host, id, { ...todos(["Held item", "pending"]), ref: parent });
	const [held] = await childrenOf(parent);
	// Another teammate holds the item: the second session's start is refused by the core, after its first op said the parent's line.
	await kata(["meta", "set", qref(held), "teammate", "someone-else", "--json"]);
	const result = await write(host, newSession(host).id, { ...todos(["Held item", "in_progress"]), ref: parent });
	expect(result.status, result.text).toBe("error");
	expect(result.text).toContain("belongs to teammate someone-else");
	expect(result.text).toContain(`Kata: parent ${parent} has no owner`);
});

// Kata reads its hook configuration from HOME: a throwaway one, with Kata's OpenCode hook installed in it when asked (its attention hooks only for "attention").
async function withHome<T>(hook: boolean | "attention", body: () => Promise<T>): Promise<T> {
	const home = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "opencode-home-"));
	// Kata finds user-scope files through HOME and the XDG directories, which a CI run points elsewhere: all are the throwaway's.
	const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data") };
	const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
	Object.assign(process.env, env);
	try {
		if (hook) expect(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", "install", "opencode", "--api", "v2", hook === "attention" ? "--contract=false" : "--contract-only"], { env: { ...process.env } }).exitCode).toBe(0);
		return await body();
	} finally {
		for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
}

for (const [hook, shown] of [[true, "kata hook (user)"], [false, "none — run kata agent-hook install opencode"]] as const) {
	test(`/kata status in OpenCode says whether Kata's hook is installed (${hook ? "installed" : "missing"}), shows the versions and points to kata doctor`, async () => {
		await withHome(hook, async () => {
			const { host, id } = await startLead();
			const [text] = await host.command("kata", id);
			expect(text).toContain(`contract   ${shown}`);
			expect(text).toMatch(/\nversions   plugin \d+\.\d+\.\d+ · kata \d+\.\d+\.\d+(?:-\S+)? · opencode 2\.2\.7\n/);
			expect(text.split("\n").at(-1)).toBe(hook ? "More: kata doctor" : "Next: Run kata agent-hook install opencode.");
			expect(await host.command("kata", id, "nope")).toEqual(["Usage: /kata [status|inbox]"]);
		});
	});
}

for (const [version, below] of [["2.1.0", true], ["2.2.7", false], ["2.4.5", false], [null, false]] as const) {
	test(`/kata status marks an OpenCode below 2.2.7 and logs it once at setup (host ${version ?? "unreported"})`, async () => {
		const debugFile = path.join(mkdtempSync(path.join(tmpdir(), "oc-version-")), "debug.log");
		const { host, id } = await startLead({ version, debugFile });
		const [text] = await host.command("kata", id);
		const row = text.split("\n").find((l: string) => l.startsWith("versions"))!;
		expect(row.includes("(below 2.2.7)")).toBe(below);
		if (version === null) expect(row).not.toContain("opencode");
		else expect(row).toContain(`opencode ${version}${below ? " (below 2.2.7)" : ""}`);
		const logged = (existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "").split("\n").filter(l => /needs OpenCode 2\.2\.7/.test(l));
		expect(logged).toHaveLength(below ? 1 : 0);
	});
}

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips this.
const attentionOnly = new TextDecoder().decode(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", "install", "--help"]).stdout).includes("attention only");

test.skipIf(!attentionOnly)("/kata in OpenCode names the install that adds the contract where Kata's hook writes attention only", async () => {
	const saved = process.env.KATA_INBOX_USER;
	process.env.KATA_INBOX_USER = "oc-builder/attention-only";
	try {
		await withHome("attention", async () => {
			const { host, id } = await startLead();
			const [status] = await host.command("kata", id);
			expect(status).toContain("contract   attention only (user) — run kata agent-hook install opencode");
			const [inbox] = await host.command("kata", id, "inbox");
			expect(inbox).toContain("Kata is not supplying it here (run kata agent-hook install opencode)");
		});
	} finally {
		if (saved === undefined) delete process.env.KATA_INBOX_USER; else process.env.KATA_INBOX_USER = saved;
	}
});

test("/kata in OpenCode answers for the lead session only", async () => {
	const { host, id } = await startLead();
	const child = host.createSession({ id: `oc-${id}-child`, parentID: id });
	expect(await host.command("kata", child.id)).toEqual(["/kata answers in the main session only."]);
});

test("a call that cancels several items says the wontfix pointer once", async () => {
	const host = await startHost();
	const id = host.createSession().id;
	const reason = "The parser already covers it, so this item is no longer needed.";
	await write(host, id, todos(["Keep it", "pending"], ["Skip one", "pending"], ["Skip two", "pending"]));
	const result = await write(host, id, todos(["Keep it", "in_progress"], { content: "Skip one", status: "cancelled", reason }, { content: "Skip two", status: "cancelled", reason }));
	expect(result.status, result.text).toBe("completed");
	expect(result.text.split("superseded-by:<ref> or duplicate-of:<ref>").length - 1).toBe(1);
});

test("plan tasks carry the plan label and the automatic parent does not", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Write the parser", "pending"], ["Test the parser", "pending"]));
	const parent = await parentOf(id);
	const labelsOf = async (issue: any): Promise<string[]> => ((await show(qref(issue))).labels ?? []).map((label: any) => label.label);
	for (const child of await childrenOf(qref(parent))) expect(await labelsOf(child)).toContain("kata-plan");
	expect(await labelsOf(parent)).not.toContain("kata-plan");
});

test("a completed item with a short message and evidence closes with the message, the evidence and the title; a blank message is refused", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Update README link", "in_progress"], ["Later item", "pending"]));
	const blank = await write(host, id, todos({ content: "Update README link", status: "completed", message: "  ", evidence }, ["Later item", "pending"]));
	expect(blank.status).toBe("error");
	expect(blank.text).toContain("without a message");
	const done = await write(host, id, todos({ content: "Update README link", status: "completed", message: "Fixed link", evidence: ["test:bun test"] }, ["Later item", "pending"]));
	expect(done.status, done.text).toBe("completed");
	const [child] = await childrenOf(qref(await parentOf(id)));
	const close = (await closeEvents()).find(e => e.issue_uid === child.uid);
	expect(close?.payload.message).toBe(`Fixed link; verified by test:bun test (task: Update README link; ${qref(child)})`);
});

test("a throttled close of a short message is retried with the same extended text, once", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	throttleCloses();
	const deferred = await write(host, id, todos({ content: "Throttled item", status: "completed", message: "Fixed it", evidence: ["test:bun test"] }));
	expect(deferred.text).toContain("deferred");
	throttleCloses(false);
	await later(async () => {
		await host.emit("session.execution.succeeded", { sessionID: id });
		await eventually(async () => (await childrenOf(ref)).map(statusOf), ["closed:done"]);
	});
	const [child] = await childrenOf(ref);
	const closes = (await closeEvents()).filter(e => e.issue_uid === child.uid);
	expect(closes).toHaveLength(1);
	expect(closes[0].payload.message).toBe(`Fixed it; verified by test:bun test (task: Throttled item; ${qref(child)})`);
});

test("a flat todowrite list is one phase, so no create is blocked by another", async () => {
	const { host, id } = await startLead();
	forgetCalls();
	await write(host, id, todos(["Flat link one", "pending"], ["Flat link two", "pending"]));
	const creates = kataCalls().filter(line => /^create\b/.test(line));
	expect(creates.length).toBeGreaterThan(0);
	expect(creates.some(line => line.includes("--blocked-by"))).toBe(false);
	expect((await childrenOf(qref(await parentOf(id)))).every(c => !c.blocked_by?.length)).toBe(true);
});

test("a completed item without evidence is refused with what the lead's shell ran since the item started", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Alpha item", "in_progress"]));
	const shell = (command: string, exitCode: number | null, text = "ok") => host.callTool(id, "shell", { command }, { execute: () => ({ output: { exitCode }, content: [{ type: "text", text }] }) });
	await shell("go test ./...", 0);
	await shell("bun test", 1);
	await shell("npm test", null);
	await shell("git commit -m x", 0, "[main abc1234] x");
	const refused = await write(host, id, todos({ content: "Alpha item", status: "completed", message, evidence: [] }));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain('"Alpha item" cannot be completed without evidence\n  Kata: seen since this task started: test:go test ./... (exit 0), commit:abc1234.');
	const given = await write(host, id, todos({ content: "Alpha item", status: "completed", message, evidence }));
	expect(given.status, given.text).toBe("completed");
	expect(given.text).not.toContain("seen since");
});

test("a completed item with nothing seen is refused with today's text", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Alpha item", "in_progress"]));
	const refused = await write(host, id, todos({ content: "Alpha item", status: "completed", message, evidence: [] }));
	expect(refused.text).toContain('"Alpha item" cannot be completed without evidence');
	expect(refused.text).not.toContain("seen since");
});

test("a todowrite item that repeats an open backlog issue is created and the result names the issue", async () => {
	const backlog = (await kata(["create", "Tune the opencode cache", "--force-new", "--json"])).issue.short_id as string;
	const { host, id } = await startLead();
	const result = await write(host, id, todos(["Tune the opencode cache", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect(result.text).toContain(`looks like open issue ${PROJECT}#${backlog} ("Tune the opencode cache")`);
	const again = await write(host, id, todos(["Tune the opencode cache", "pending"], ["Next opencode step", "pending"]));
	expect(again.text).not.toContain("looks like open issue");
});

test("a completed item citing docbank:<path> links the file to its issue and closes with the attachment; an item without it makes no link", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Deliver the report", "in_progress"], ["Plain item", "in_progress"]));
	const ref = qref(await parentOf(id));
	const result = await write(host, id, todos({ content: "Deliver the report", status: "completed", message, evidence: ["test:bun test fixture", "docbank:/reports/r.pdf"] }, { content: "Plain item", status: "completed", message, evidence }));
	expect(result.status, result.text).toBe("completed");
	const [report, plain] = await childrenOf(ref);
	const linkCalls = kataCalls().filter(call => call.startsWith("docbank attachments link"));
	expect(linkCalls).toHaveLength(1);
	expect(linkCalls[0]).toContain(`${report.short_id} /reports/r.pdf --reuse-existing`);
	const closes = await closeEvents();
	const attachment = attachmentIdOf("/reports/r.pdf");
	expect(closes.find(e => e.issue_uid === report.uid).payload.evidence.map((e: any) => e.type).sort()).toEqual(["attachment", "test"]);
	expect(closes.find(e => e.issue_uid === report.uid).payload.evidence.some((e: any) => e.attachment_id === attachment)).toBe(true);
	expect(closes.find(e => e.issue_uid === plain.uid).payload.evidence).toEqual([{ type: "test", command: "bun test fixture" }]);
});

// A blocker with pr: evidence parks the item on the PR; a restarted OpenCode closes it once gh says the PR merged. A fake gh stands first on PATH: it logs its arguments and prints the state named by KATA_FAKE_GH_STATE.
const PR = "https://github.com/o/r/pull/9";
function fakeGh(state: string) {
	const dir = mkdtempSync(path.join(tmpdir(), "fake-gh-")), log = path.join(dir, "calls.log");
	writeFileSync(path.join(dir, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\nprintf '{"state":"%s"}\\n' "${state}"\n`);
	chmodSync(path.join(dir, "gh"), 0o755);
	const before = process.env.PATH;
	process.env.PATH = `${dir}${path.delimiter}${before}`;
	return { calls: () => (existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : []), restore: () => { process.env.PATH = before; } };
}

test("a blocker with evidence pr:<url> parks the item on the PR; a blocker alone is the stuck block it was; evidence without a blocker is ignored", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Parked item", "in_progress"], ["Plain item", "in_progress"], ["Evidence only", "in_progress"]));
	const ref = qref(await parentOf(id));
	const result = await write(host, id, todos({ content: "Parked item", status: "in_progress", blocker: "review", evidence: [`pr:${PR}`] }, { content: "Plain item", status: "in_progress", blocker: "waiting" }, { content: "Evidence only", status: "in_progress", evidence: [`pr:${PR}`] }));
	expect(result.status, result.text).toBe("completed");
	const [parked, plain, only] = await childrenOf(ref);
	expect(parked.metadata).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "work.attention_msg": `Waiting on review of ${PR}: review`, "todo.status": "blocked" });
	expect(plain.metadata).toMatchObject({ "work.attention": "stuck", "todo.status": "blocked" });
	expect(plain.metadata["work.pr_url"]).toBeUndefined();
	expect(statusOf(only)).toBe("in_progress");
	const resent = await write(host, id, todos({ content: "Parked item", status: "in_progress", blocker: `Waiting on review of ${PR}: review`, evidence: [`pr:${PR}`] }, { content: "Plain item", status: "in_progress", blocker: "waiting" }, ["Evidence only", "in_progress"]));
	expect(resent.status, resent.text).toBe("completed");
	expect((await childrenOf(ref))[0].revision).toBe(parked.revision);
});

test("OpenCode never auto-starts: parking an item on its PR leaves the pending item pending", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Ship it", "in_progress"], ["Follow-up", "pending"]));
	const result = await write(host, id, todos({ content: "Ship it", status: "in_progress", blocker: "review", evidence: [`pr:${PR}`] }, ["Follow-up", "pending"]));
	expect(result.status, result.text).toBe("completed");
	const children = await childrenOf(qref(await parentOf(id)));
	expect(statusOf(children.find(c => c.title === "Follow-up"))).toBe("pending");
});

test("an item already blocked on something else is parked on a PR when it is sent again with pr: evidence, and the same blocker alone changes nothing", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Blocked first", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos({ content: "Blocked first", status: "in_progress", blocker: "waiting on a reviewer" }));
	const [plain] = await childrenOf(ref);
	expect(plain.metadata).toMatchObject({ "work.attention": "stuck", "todo.status": "blocked" });
	expect(plain.metadata["work.pr_url"]).toBeUndefined();
	await write(host, id, todos({ content: "Blocked first", status: "in_progress", blocker: "waiting on a reviewer" }));
	expect((await childrenOf(ref))[0].revision).toBe(plain.revision);
	const parked = await write(host, id, todos({ content: "Blocked first", status: "in_progress", blocker: "review", evidence: [`pr:${PR}`] }));
	expect(parked.status, parked.text).toBe("completed");
	expect((await childrenOf(ref))[0].metadata).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "todo.status": "blocked" });
});

test("a plan task and an automatic parent take the configured default priority", async () => {
	const config = path.join(kataHome, "config.toml");
	writeFileSync(config, "[create]\ndefault_priority = 2\n");
	try {
		const { host, id } = await startLead();
		await write(host, id, todos(["Prioritised item", "pending"]));
		const parent = await parentOf(id);
		expect((await show(qref(parent))).issue.priority).toBe(2);
		expect((await childrenOf(qref(parent)))[0].priority).toBe(2);
	} finally { writeFileSync(config, ""); }
});

test("a look-alike line queued by one op of a multi-op todowrite reaches the final result once, with the Kata prefix", async () => {
	const backlog = (await kata(["create", "Tune the opencode ranking", "--force-new", "--json"])).issue.short_id as string;
	const { host, id } = await startLead();
	await write(host, id, todos(["Alpha ops item", "pending"], ["Beta ops item", "pending"]));
	const result = await write(host, id, todos(["Alpha ops item", "in_progress"], ["Beta ops item", "pending"], ["Tune the opencode ranking", "pending"]));
	expect(result.status, result.text).toBe("completed");
	const found = result.text.split("\n").filter(line => line.includes("looks like open issue"));
	expect(found).toHaveLength(1);
	expect(found[0]).toStartWith("Kata: ");
	expect(found[0]).toContain(`${PROJECT}#${backlog}`);
	expect((await write(host, id, todos(["Alpha ops item", "in_progress"], ["Beta ops item", "pending"], ["Tune the opencode ranking", "pending"]))).text).not.toContain("looks like open issue");
});

test("an issue that carries a plan phase but no plan label, and an automatic parent, raise no look-alike line", async () => {
	await kata(["create", "Reindex the opencode archive", "--force-new", "--meta", "todo.phase=Old", "--json"]);
	await kata(["create", "Compact the opencode shelf", "--force-new", "--meta", "pi.auto_parent=true", "--json"]);
	const { host, id } = await startLead();
	const result = await write(host, id, todos(["Reindex the opencode archive", "pending"], ["Compact the opencode shelf", "pending"]));
	expect(result.status, result.text).toBe("completed");
	expect(result.text).not.toContain("looks like open issue");
});

test("a [create] section Kata rejects fails the first list with Kata's message and no local plan", async () => {
	const config = path.join(kataHome, "config.toml");
	for (const [text, message] of [["[create]\ndefault_priority = 9\n", /default_priority must be an integer between 0 and 4/], ["[create]\ndefault_priorty = 2\n", /unknown create key/]] as const) {
		writeFileSync(config, text);
		try {
			const { host, id } = await startLead();
			const result = await write(host, id, todos(["Rejected config item", "pending"]));
			expect(result.status).toBe("error");
			expect(result.text).toMatch(message);
			expect(result.text).not.toContain("Session-local plan");
		} finally { writeFileSync(config, ""); }
	}
});

test("a restarted OpenCode closes the item parked on a merged PR with pr:<url>, and tells the lead; an open PR stays parked", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Review pending", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos({ content: "Review pending", status: "in_progress", blocker: "review", evidence: [`pr:${PR}`] }));
	const gh = fakeGh("OPEN");
	try {
		const restarted = await restart(host);
		await write(restarted, id, todos({ content: "Review pending", status: "in_progress", blocker: `Waiting on review of ${PR}: review` }));
		await eventually(async () => gh.calls().length, 1);
		expect(gh.calls()[0]).toBe(`pr view ${PR} --json state`);
		expect(statusOf((await childrenOf(ref))[0])).toBe("blocked");
	} finally { gh.restore(); }
	const merged = fakeGh("MERGED");
	try {
		const again = await restart(host);
		await write(again, id, todos({ content: "Review pending", status: "in_progress", blocker: `Waiting on review of ${PR}: review` }));
		await eventually(async () => statusOf((await childrenOf(ref))[0]), "closed:done");
		const [closed] = await childrenOf(ref);
		const close = (await closeEvents()).find(e => e.issue_uid === closed.uid);
		expect(close.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
		expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
		const next = await write(again, id, todos(["Review pending", "completed"], ["Another item", "pending"]));
		expect(next.text).toContain(`Kata: PR ${PR} is merged; the plugin closed`);
	} finally { merged.restore(); }
});

test("what the shell ran is kept through a Kata outage: a completed item refused after it still lists the run", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Offline item", "in_progress"]));
	await host.callTool(id, "shell", { command: "go test ./..." }, { execute: () => ({ output: { exitCode: 0 }, content: [{ type: "text", text: "ok" }] }) });
	kataDown();
	const during = await write(host, id, todos({ content: "Offline item", status: "completed", message, evidence: [] }));
	expect(during.status).toBe("error");
	expect(during.text).toContain("Kata state unavailable");
	kataDown(false);
	const refused = await write(host, id, todos({ content: "Offline item", status: "completed", message, evidence: [] }));
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("Kata: seen since this task started: test:go test ./... (exit 0).");
});

test("two items sent completed with the same short message and evidence close with different messages: the wrapper names each task", async () => {
  const { host, id } = await startLead();
  await write(host, id, todos(["Rename the flag", "in_progress"], ["Rename the option", "in_progress"]));
  const done = await write(host, id, todos(
    { content: "Rename the flag", status: "completed", message: "Fixed it", evidence: ["test:bun test"] },
    { content: "Rename the option", status: "completed", message: "Fixed it", evidence: ["test:bun test"] }));
  expect(done.status, done.text).toBe("completed");
  const children = await childrenOf(qref(await parentOf(id)));
  const closes = await closeEvents();
  const sent = children.map(child => closes.find(e => e.issue_uid === child.uid)?.payload.message as string);
  expect(sent[0]).toBe(`Fixed it; verified by test:bun test (task: Rename the flag; ${qref(children[0])})`);
  expect(sent[1]).toBe(`Fixed it; verified by test:bun test (task: Rename the option; ${qref(children[1])})`);
  expect(new Set(sent).size).toBe(2);
});

test("several items completed with one docbank file link it once per item's issue, each close citing its own attachment", async () => {
  const { host, id } = await startLead();
  await write(host, id, todos(["Report one", "in_progress"], ["Report two", "in_progress"]));
  forgetCalls();
  const done = await write(host, id, todos(
    { content: "Report one", status: "completed", message, evidence: ["docbank:/reports/shared.pdf"] },
    { content: "Report two", status: "completed", message, evidence: ["docbank:/reports/shared.pdf"] }));
  expect(done.status, done.text).toBe("completed");
  const children = await childrenOf(qref(await parentOf(id)));
  const links = kataCalls().filter(call => call.startsWith("docbank attachments link"));
  expect(links).toHaveLength(2);
  for (const child of children) expect(links.filter(call => call.split(" ")[3].endsWith(child.short_id))).toHaveLength(1);
  const attachment = attachmentIdOf("/reports/shared.pdf");
  const closes = await closeEvents();
  for (const child of children) expect(closes.find(e => e.issue_uid === child.uid).payload.evidence.some((e: any) => e.type === "attachment" && e.attachment_id === attachment)).toBe(true);
});
