import { expect, spyOn } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { LIMITS } from "../../plugins/opencode/core/limits";
import { nodePlatform } from "../../plugins/opencode/core/node-host";
import { attachmentIdOf, EVIDENCE as evidence, eventually, finishes, later, MESSAGE as message, shortened, until, withBound } from "../support/kata-fixture";
import { attentionOnly, openCodeKata, PROJECT, statusOf, todos, withHome, write, test } from "./opencode-fixture";
import { expectRules } from "../support/rules";
import { PR_BLOCK } from "../support/open-pr";
import { type OpenCodeInstance } from "./opencode-host";
import { USAGE } from "../../core/session-status";
import { parseRefusal } from "../../scripts/smoke-checks";

const {
	kata, show, qref, cwd, startHost, startLead, newSession, restart, parentOf, ticketRef, childrenOf, closeEvents, resumes,
	kataCalls, landedCalls, forgetCalls, throttleCloses, holdCalls, releaseCalls, kataDown,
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

// Lets a throttled close come due and restarts the plugin on the same storage, which finishes what it saved: the children of `ref` end up as `expected`. Returns the restarted instance, which may still be forgetting the finished session.
const drained = (host: OpenCodeInstance, ref: string, expected: string[]) =>
	later(async () => {
		const restarted = await restart(host);
		await eventually(async () => (await childrenOf(ref)).map(statusOf), expected);
		return restarted;
	});

// Waits until `count` held calls have finished and the host is idle: a call the lead started after that would show in `kataCalls()`.
async function landed(host: OpenCodeInstance, count: number) {
	expect(await until(() => landedCalls().length >= count)).toBe(true);
	await host.idle();
}

/** Writes `items` while Kata refuses every close, and checks the result says the close was deferred. */
async function deferClose(host: OpenCodeInstance, id: string, ...items: Parameters<typeof todos>) {
	throttleCloses();
	const deferred = await write(host, id, todos(...items));
	expect(deferred.status, deferred.text).toBe("completed");
	expect(deferred.text).toContain("deferred");
	return deferred;
}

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

test("a list that resends an old blocker over a person's changed message leaves that message", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Wait for the vendor", "in_progress"]));
	const ref = qref(await parentOf(id));
	const blocked = todos({ content: "Wait for the vendor", status: "in_progress", blocker: "The vendor is down" });
	await write(host, id, blocked);
	const item = qref((await childrenOf(ref))[0]);
	await kata(["meta", "set", item, "work.attention_msg", "Ask legal first", "--json"]);
	await write(host, id, blocked);
	expect((await show(item)).issue.metadata).toMatchObject({ "work.attention": "stuck", "work.attention_msg": "Ask legal first" });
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
	expect(parseRefusal(refused.text)).toEqual([{ content: "Alpha item", status: "completed" }, { content: "Beta item", status: "pending" }, { content: "Gamma item", status: "pending" }]);
	expect(await snapshot()).toBe(before);
	const malformed = await write(host, id, { todos: [{ content: "Only content" }] });
	expect(malformed.status).toBe("error");
	expect(malformed.text).toContain("todos[0].status is required");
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
	expect(parseRefusal(result.text)).toEqual([{ content: "Held item", status: "pending" }, { content: "Appended item", status: "pending" }]);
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
		await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence });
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
	test(`${type} closes the automatic parent from its children's evidence, and only an archived session stays saved`, async () => {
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
		// Neither a forgotten session nor one kept only for a resume is asked about at setup.
		expect(await resumes(host, id)).toBe(false);
	});
}

test("an archived session with open tasks keeps its plan for the next setup, and a deleted one is forgotten", async () => {
	for (const type of ["session.archived", "session.deleted"]) {
		const { host, id, session } = await startLead();
		await write(host, id, todos(["Open item", "pending"]));
		if (type === "session.archived") session.archived = Date.now();
		else host.sessions.delete(id);
		await host.emit(type, { sessionID: id });
		expect(await resumes(host, id)).toBe(type === "session.archived");
		if (type === "session.archived") expect((await (await restart(host)).context(id)).system[0]).toContain("Open item");
	}
});

test("session.deleted while a close is refused keeps the saved state, and the next setup finishes it and then forgets the session", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence });
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
	expect((await show(ref)).issue.status).toBe("open");
	throttleCloses(false);
	const finishing = await drained(host, ref, ["closed:done"]);
	await eventually(async () => (await show(ref)).issue.status, "closed");
	// Kata shows the close before the finishing instance clears the saved session; a server restart shuts the old instance down first, which waits for that.
	await finishing.shutdown();
	expect(await resumes(host, id)).toBe(false);
});

test("session.deleted while a close is refused ends in one pass: that item keeps its hold for the retry, the session's other started item is released", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"], ["Running item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence }, ["Running item", "in_progress"]);
	const revision = (await childrenOf(ref))[0].revision;
	host.sessions.delete(id);
	await host.emit("session.deleted", { sessionID: id });
	const [refused, running] = await childrenOf(ref);
	// A release would change the refused item's revision, which voids its pending close.
	expect([refused.metadata["todo.session"], refused.revision, statusOf(refused)]).toEqual([id, revision, "in_progress"]);
	expect([running.metadata["todo.session"], statusOf(running)]).toEqual([undefined, "in_progress"]);
	throttleCloses(false);
	await drained(host, ref, ["closed:done", "in_progress"]);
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
	expect(await resumes(host, id)).toBe(false);
});

test("setup returns before a saved ended session's Kata work is done, and the work finishes in the background", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence });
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
		await restarting;
		releaseCalls();
		await eventually(async () => (await show(ref)).issue.status, "closed");
	});
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
});

// An archive whose close Kata refused leaves an ended session; the user then keeps working in it. The first two ways of
// coming back are seen by the plugin; the third is only seen by the next setup, which asks OpenCode.
for (const [how, resumed] of [
	["`session.unarchived`", async (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = undefined; await host.emit("session.unarchived", { sessionID: id }); }],
	["a context hook", async (host: OpenCodeInstance, id: string) => { await host.context(id); }],
	["nothing the plugin saw, but OpenCode no longer reports it archived", async (host: OpenCodeInstance, id: string) => { host.sessions.get(id)!.archived = undefined; }],
] as const) {
	test(`an archived session that is back (${how}) is not finished by the next setup`, async () => {
		const { host, id, session } = await startLead();
		await write(host, id, todos(["Throttled item", "in_progress"], ["Running item", "pending"]));
		const ref = qref(await parentOf(id));
		throttleCloses();
		await write(host, id, todos({ content: "Throttled item", status: "completed", message, evidence }, ["Running item", "in_progress"]));
		session.archived = Date.now();
		await host.emit("session.archived", { sessionID: id });
		await resumed(host, id);
		throttleCloses(false);
		let restarted!: OpenCodeInstance;
		await later(async () => {
			restarted = await restart(host);
			// The resumed lead finishes its refused close: the work a wrong ending would have raced with is then done.
			await eventually(async () => statusOf((await childrenOf(ref))[0]), "closed:done");
		});
		const [first, second] = await childrenOf(ref);
		expect([first, second].map(statusOf)).toEqual(["closed:done", "in_progress"]);
		// The archive ended the session: it released the item it had started and kept only the hold of the refused close.
		expect(second.metadata["todo.session"]).toBeUndefined();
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
		await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence });
		end(host, id);
		await host.emit(type, { sessionID: id });
		await host.callTool(child.id, "shell", { command: "ls" }, { execute: () => "ok" });
		throttleCloses(false);
		await drained(host, ref, ["closed:done"]);
		await eventually(async () => (await show(ref)).issue.status, "closed");
	});
}

test("cleanup drains a close that is due but never closes the parent, though every item is closed", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["First item", "in_progress"], ["Second item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos(["First item", "in_progress"], { content: "Second item", status: "completed", message, evidence }));
	await deferClose(host, id, { content: "First item", status: "completed", message, evidence }, ["Second item", "completed"]);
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
	await deferClose(host, id, { content: "Finished item", status: "completed", message, evidence }, ["Running item", "in_progress"]);
	let [finished, running] = await childrenOf(ref);
	expect([finished.metadata["todo.session"], running.metadata["todo.session"]]).toEqual([id, id]);
	await host.shutdown();
	[finished, running] = await childrenOf(ref);
	expect([finished, running].map(statusOf)).toEqual(["in_progress", "in_progress"]);
	expect([finished.metadata["todo.session"], running.metadata["todo.session"]]).toEqual([id, id]);
	expect((await show(ref)).issue.status).toBe("open");
	expect(await resumes(host, id)).toBe(true);
});

test("cleanup returns while Kata answers nothing, and a restart finishes the pending close once", shortened(LIMITS, "cleanupMs", 500, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Deferred item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Deferred item", status: "completed", message, evidence });
	throttleCloses(false);
	holdCalls();
	forgetCalls();
	// The turn's end calls Kata, which the held Kata never answers; the host's emit gives up on it by itself.
	void host.emit("session.execution.succeeded", { sessionID: id }).catch(() => {});
	expect(await until(() => kataCalls().length > 0)).toBe(true);
	// A cleanup that waited for the held call without a deadline would never return.
	await host.shutdown();
	// The new instance starts while the old one's held calls are still out: neither may close the saved item twice.
	const restarted = await restart(host);
	releaseCalls();
	await later(() => restarted.emit("session.execution.succeeded", { sessionID: id }));
	await restarted.shutdown();
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done"]);
	const [item] = await childrenOf(ref);
	expect((await closeEvents()).filter(event => event.issue_uid === item.uid)).toHaveLength(1);
}));

test("a lead's save still waiting behind a held Kata call starts no call once the cleanup deadline has passed", shortened(LIMITS, "retryMs", 250, shortened(LIMITS, "cleanupMs", 400, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Finished item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Finished item", status: "completed", message, evidence });
	throttleCloses(false);
	holdCalls();
	forgetCalls();
	// Every call is held, so the lead's save blocks on its first Kata call; the deadline passes during it, after the close came due.
	await host.shutdown();
	const atDeadline = kataCalls();
	expect(atDeadline.length).toBeGreaterThan(0);
	releaseCalls();
	await landed(host, atDeadline.length);
	// The call that was running landed; the sweep that would have made the due close never started.
	expect(kataCalls()).toEqual(atDeadline);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
})));

test("once the cleanup deadline has passed during one close of a drain, no later call of the drain or of the sweep starts and the rest stays saved", shortened(LIMITS, "retryMs", 250, shortened(LIMITS, "cleanupMs", 400, async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["First item", "in_progress"], ["Second item", "in_progress"]));
	const ref = qref(await parentOf(id));
	const done = (content: string) => ({ content, status: "completed" as const, message, evidence });
	await deferClose(host, id, done("First item"), done("Second item"));
	throttleCloses(false);
	holdCalls("close");
	forgetCalls();
	// The settlement timer's drain starts the first due close, which is held; the cleanup's sweep queues behind it and the deadline passes meanwhile.
	expect(await until(() => kataCalls().some(call => call.startsWith("close")))).toBe(true);
	await host.shutdown();
	const atDeadline = kataCalls();
	releaseCalls();
	await landed(host, 1);
	// The close that was running may land; nothing else started (no second close, no audit, no end attempt).
	expect(kataCalls()).toEqual(atDeadline);
	expect((await childrenOf(ref)).map(statusOf).filter(status => status === "in_progress").length).toBeGreaterThanOrEqual(1);
	// The next instance still owes the other close.
	const restarted = await restart(host);
	await later(() => restarted.emit("session.execution.succeeded", { sessionID: id }));
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["closed:done", "closed:done"]);
})));

test("the settlement timer of an evicted instance starts nothing when it fires", shortened(LIMITS, "retryMs", 300, async () => {
	const armed: (() => void)[] = [], setTimer = nodePlatform.setTimer.bind(nodePlatform);
	const timers = spyOn(nodePlatform, "setTimer").mockImplementation((fire, ms) => { if (ms > 150 && ms <= LIMITS.retryMs + 100) armed.push(fire); return setTimer(fire, ms); });
	try { await evictedTimer(armed); } finally { timers.mockRestore(); }
}));

async function evictedTimer(armed: (() => void)[]) {
	const { host, id } = await startLead();
	await write(host, id, todos(["Finished item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Finished item", status: "completed", message, evidence });
	throttleCloses(false);
	await host.shutdown();
	forgetCalls();
	// The timer was armed for the throttled close, due 300 ms (plus the settlement's margin) after it; fired now, as it would be by then, it starts nothing.
	expect(armed.length).toBeGreaterThan(0);
	for (const fire of armed) fire();
	await host.idle();
	expect(kataCalls()).toEqual([]);
	expect((await childrenOf(ref)).map(statusOf)).toEqual(["in_progress"]);
}

test("cleanup does not wait for a host event stream that ignores the abort", async () => {
	const { host, id } = await startLead({ ignoreAbort: true });
	await write(host, id, todos(["Streamed item", "in_progress"]));
	// A cleanup that waited for the stream would never return.
	expect(await finishes(host.shutdown())).toBe(true);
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
	const ticket = (title: string) => ticketRef(title, { body: "A ticket a session plans under." });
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
	const ticket = await ticketRef("Ticket with an open item", { body: "An earlier session planned under it." });
	const earlier = await startLead({ ref: ticket });
	await write(earlier.host, earlier.id, todos(["Left by an earlier session", "pending"]));
	const { host, id } = await startLead();
	const refused = await write(host, id, { ...todos(["A different plan", "pending"]), ref: ticket });
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("- [ ] Left by an earlier session");
	// That session never ended, so it still holds its item.
	expect(refused.text).toContain("Keep them in the list");
	expect(refused.text).toContain("send the list with takeover: true");
	// An ended session releases what it held: the item is then a plain open one.
	await kata(["meta", "unset", qref((await childrenOf(ticket))[0]!), "todo.session", "--json"]);
	const released = await write(host, id, { ...todos(["A different plan", "pending"]), ref: ticket });
	expect(released.status).toBe("error");
	expect(released.text).toContain("Send the list again");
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
	// No event reaches a location that has no instance: the next setup learns it from OpenCode.
	host.sessions.delete(id);
	await restart(host);
	await eventually(async () => (await show(ref)).issue.status, "closed");
	expect((await show(ref)).issue).toMatchObject({ status: "closed", closed_reason: "done" });
});

test("a saved session whose resume is still reading storage when the instance stops is not bound after the stop", async () => {
	const reading = Promise.withResolvers<void>();
	const { host, id, session } = await startLead();
	// A deferred close is saved work: the next setup resumes the session for it.
	await write(host, id, todos(["Throttled item", "in_progress"]));
	await deferClose(host, id, { content: "Throttled item", status: "completed", message, evidence });
	await host.shutdown();
	forgetCalls();
	const release = Promise.withResolvers<void>();
	// Holds the resume at its read of the session.
	session.getHold = () => { reading.resolve(); return release.promise; };
	const restarted = await restart(host);
	await reading.promise;
	const stopping = restarted.shutdown();
	release.resolve();
	// The cleanup waits for the resume, so whatever the resume did after the stop has been done when it returns.
	await stopping;
	expect(kataCalls()).toEqual([]);
});

test("a second lead on the same ticket is refused an item the first started, and takeover: true takes it over", async () => {
	const ticket = await ticketRef("Ticket two leads plan under", { body: "Shared by two sessions." });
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
	expect(parseRefusal(refused.text)).toEqual([{ content: "Shared item", status: "in_progress" }]);

	const taken = await write(b.host, b.id, { ...done, takeover: true });
	expect(taken.status, taken.text).toBe("completed");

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
	expect(parseRefusal(refused.text).map((item: any) => item.content)).toEqual(contents);
	const accepted = await write(host, id, { todos: parseRefusal(refused.text) });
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
	expect(parseRefusal(refused.text)).toEqual([{ content: "Plan opener", status: "pending" }, { content: "Review the API", status: "pending" }]);
	const sent = await write(host, id, { todos: parseRefusal(refused.text) });
	expect(sent.status, sent.text).toBe("completed");
	const started = await write(host, id, todos(["Plan opener", "pending"], ["Review the API", "in_progress"]));
	expect(started.status, started.text).toBe("completed");
	expect((await childrenOf(ref)).map(c => [c.title, statusOf(c)])).toEqual([["Plan opener", "pending"], ["Review the API", "in_progress"], ["Review the API", "in_progress"]]);
	const finished = await write(host, id, todos(["Plan opener", "pending"], { content: "Review the API", status: "completed", message, evidence }));
	expect(finished.status, finished.text).toBe("completed");
	expect((await childrenOf(ref)).map(c => [c.title, statusOf(c)])).toEqual([["Plan opener", "pending"], ["Review the API", "closed:done"], ["Review the API", "closed:done"]]);
});

test("OpenCode's todowrite description carries the merged-only rule and holds an open PR; its evidence field says to cite the PR in the blocker's evidence", async () => {
	const host = await startHost();
	const tool = host.tool("todowrite");
	expectRules(`${tool.description}\n${JSON.stringify(tool.input)}`, "open-pr");
	expect(tool.description).toContain("(a merged PR only)");
	expect(tool.description).toMatch(/open PR[^.]*keep the item in_progress and set `blocker`/);
	expect(tool.input.properties.todos.items.properties.evidence.description).toContain(PR_BLOCK);
});

test("OpenCode's todowrite description leaves manual create/claim/close to the tool and the rest of Kata to the contract", async () => {
	const host = await startHost();
	const text = host.tool("todowrite").description;
	expectRules(text, "never-create-claim", "never-close");
	expect(text).toContain("follows the contract");
	expect(text).toContain('unless the `subagent` prompt says "leave the Kata issue open"');
});

test("a first list under a named parent nobody owns says so without telling OpenCode's agent to claim it, and the list that completes the last item says the parent is the agent's to close", async () => {
	const parent = await ticketRef("Named parent nobody owns", { body: "A ticket a session plans under." });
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

for (const [hook, shown] of [[true, "kata hook (user)"], [false, "none — run kata agent-hook install opencode"]] as const) {
	test(`/kata status in OpenCode says whether Kata's hook is installed (${hook ? "installed" : "missing"}) and shows the versions`, async () => {
		await withHome(hook, async () => {
			const { host, id } = await startLead();
			const [text] = await host.command("kata", id);
			expect(text).toContain(`contract   ${shown}`);
			expect(text).toMatch(/\nversions .*opencode 2\.2\.7/);
			if (!hook) expect(text).toContain("Next: Run kata agent-hook install opencode.");
			expect(await host.command("kata", id, "nope")).toEqual([USAGE]);
		});
	});
}

// Kata's OpenCode adapter as it registers itself when OpenCode loads it, whatever its file: what it supplies for the folder (user scope, or project scope for `workspace`), until `done` unregisters it.
function loadedAdapter(enabled: { contract: boolean; attention: boolean } | "broken", workspace?: string) {
	const key = Symbol.for("kata.opencode.native.plugins.v1"), global = globalThis as Record<symbol, unknown>;
	const before = global[key];
	const options = workspace ? { scope: "project", workspace } : { scope: "user", workspace: "" };
	global[key] = enabled === "broken" ? { adapters: {} } : { adapters: new Map([[`${options.scope}:${options.workspace}:`, { options, key: `${options.scope}:${options.workspace}:`, route: "", enabled }]]) };
	return { done: () => { if (before === undefined) delete global[key]; else global[key] = before; } };
}
const attentionCalls = (id: string, mode = "start") => kataCalls().filter(line => line.startsWith(`agent-hook attention-native opencode ${mode}`) && line.includes(`--session ${id}`));
const hasContract = (system: string[]) => system.some(part => part.startsWith("<kata_contract>"));
const hasInbox = (system: string[]) => system.some(part => part.startsWith("<kata_inbox>"));
// The server's environment for one test: KATA_REF (which Kata's launcher ends) and the rest, put back after.
async function withEnv(values: Record<string, string>, body: () => Promise<void>) {
	const saved = Object.fromEntries(Object.keys(values).map(name => [name, process.env[name]]));
	Object.assign(process.env, values);
	try { await body(); } finally { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; }
}
const newRef = async (title: string) => qref((await kata(["create", "--project", PROJECT, "--json", "--", title])).issue);

test("with the contract option on and no Kata adapter loaded, the lead gets the contract and its inbox, a delegate neither, and KATA_REF's attention starts once per session and never ends", async () => {
	await withHome(false, async () => {
		const ref = await newRef("Plugin-attended OpenCode lead");
		await withEnv({ KATA_REF: ref, KATA_INBOX_USER: "opencode-builder/lead" }, async () => {
			await kata(["notify", ref, "--to", "opencode-builder/lead", "--message", "Lead inbox request", "--json"]);
			const { host, id } = await startLead({ contract: true });
			host.addMessage(id, { type: "user", text: "go" });
			const lead = (await host.context(id)).system;
			expect(hasContract(lead)).toBe(true);
			expect(lead.find(part => part.startsWith("<kata_inbox>"))).toContain("Lead inbox request");
			expect(hasContract((await host.context(id)).system)).toBe(true);
			const child = host.createSession({ parentID: id });
			const childSystem = (await host.context(child.id)).system;
			expect(hasContract(childSystem)).toBe(false);
			expect(hasInbox(childSystem)).toBe(false);
			// A second lead in the same server starts its own, once.
			const other = newSession(host);
			host.addMessage(other.id, { type: "user", text: "go" });
			await host.context(other.id);
			await host.context(other.id);
			await host.idle();
			expect(attentionCalls(id)).toHaveLength(1);
			expect(attentionCalls(id)[0]).toContain(`--host-pid ${process.pid} --ref ${ref}`);
			expect(attentionCalls(other.id)).toHaveLength(1);
			expect(attentionCalls(child.id)).toEqual([]);
			const [text] = await host.command("kata", id);
			expect(text).toMatch(/\nattention +plugin; the Kata launcher ends it\n/);
			expect(text).toMatch(/\ncontract +\d+ bytes/);
			// A server exit or plugin reload ends nothing; the restarted plugin starts it again at the next prompt.
			const restarted = await restart(host);
			expect(kataCalls().some(line => line.startsWith("agent-hook attention-native opencode end"))).toBe(false);
			await restarted.context(id);
			await restarted.idle();
			expect(attentionCalls(id)).toHaveLength(2);
		});
	});
});

test("with KATA_OPENCODE_CONTRACT=on, a start Kata could not take is tried again at the person's next message, not at every request, on KATA_REF and not the ref option", async () => {
	await withHome(false, async () => {
		const ref = await newRef("Retried OpenCode attention");
		await withEnv({ KATA_REF: ref, KATA_OPENCODE_CONTRACT: "on" }, async () => {
			const { host, id } = await startLead({ ref: await newRef("The ref option's own plan parent") });
			host.addMessage(id, { type: "user", text: "go" });
			kataDown();
			await host.context(id);
			await host.idle();
			const whileDown = attentionCalls(id).length;
			kataDown(false);
			// A request within the turn (the model's own step) tries nothing, though Kata is back.
			host.addAssistantText(id, "working");
			await host.context(id);
			await host.idle();
			expect(attentionCalls(id)).toHaveLength(whileDown);
			host.addMessage(id, { type: "user", text: "again" });
			expect(hasContract((await host.context(id)).system)).toBe(true);
			await host.idle();
			const starts = attentionCalls(id);
			expect(starts).toHaveLength(whileDown + 1);
			expect(starts.every(line => line.includes(`--ref ${ref}`))).toBe(true);
		});
	});
});

test("with the contract option on, what a loaded Kata adapter supplies stays the adapter's, its attention-only registration leaves the contract to the plugin, and a project adapter counts only in its workspace", async () => {
	await withHome(false, async () => {
		await withEnv({ KATA_REF: await newRef("Adapter-attended OpenCode lead") }, async () => {
			for (const [enabled, workspace, contract, attention] of [
				[{ contract: true, attention: true }, undefined, false, false],
				[{ contract: false, attention: true }, undefined, true, false],
				[{ contract: true, attention: true }, path.dirname(cwd), false, false],
				[{ contract: true, attention: true }, path.join(cwd, "elsewhere"), true, true],
			] as const) {
				const adapter = loadedAdapter(enabled, workspace);
				try {
					const { host, id } = await startLead({ contract: true });
					host.addMessage(id, { type: "user", text: "go" });
					expect(hasContract((await host.context(id)).system), JSON.stringify([enabled, workspace])).toBe(contract);
					await host.idle();
					expect(attentionCalls(id).length > 0, JSON.stringify([enabled, workspace])).toBe(attention);
				} finally { adapter.done(); }
			}
		});
	});
});

test("with the contract option on, /kata status names an adapter registry it cannot read instead of Kata's offline status", async () => {
	await withHome(false, async () => {
		const adapter = loadedAdapter("broken");
		try {
			const { host, id } = await startLead({ contract: true });
			const [text] = await host.command("kata", id);
			expect(text).toContain("contract   unknown — Kata's OpenCode adapter registry is unreadable");
			expect(text).not.toContain("turn on the plugin's contract option");
		} finally { adapter.done(); }
	});
});

test("a Kata adapter loaded from a file the offline status cannot see shows in /kata status as loaded, with the option off", async () => {
	await withHome(false, async () => {
		const adapter = loadedAdapter({ contract: true, attention: true });
		try {
			const { host, id } = await startLead();
			const [text] = await host.command("kata", id);
			expect(text).toContain("contract   kata adapter (loaded)");
			expect(text).not.toContain("Next: Run kata agent-hook install opencode.");
		} finally { adapter.done(); }
	});
});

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

test("/kata status reports a Kata below 0.27.0 against OpenCode's own minimum, and the plan tools refuse it", async () => {
	const executable = path.join(mkdtempSync(path.join(tmpdir(), "oc-old-kata-")), "kata");
	writeFileSync(executable, `#!/bin/sh\nprintf '%s\\n' '{"kata_api_version":1,"version":"0.26.0"}'\n`);
	chmodSync(executable, 0o755);
	const { host, id } = await startLead({ executable });
	const [text] = await host.command("kata", id);
	expect(text).toContain("kata 0.26.0 (below 0.27.0)");
	expect(text).toContain("Next: Upgrade Kata and retry.");
});

test.skipIf(!attentionOnly)("/kata in OpenCode names the contract option and the install that adds the contract where Kata's hook writes attention only", async () => {
	const saved = process.env.KATA_INBOX_USER;
	process.env.KATA_INBOX_USER = "oc-builder/attention-only";
	try {
		await withHome("attention", async () => {
			const { host, id } = await startLead();
			const [status] = await host.command("kata", id);
			expect(status).toContain("contract   attention only (user) — turn on the plugin's contract option, or run kata agent-hook install opencode");
			const [inbox] = await host.command("kata", id, "inbox");
			expect(inbox).toContain("Kata is not supplying it here (turn on the plugin's contract option, or run kata agent-hook install opencode)");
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

test("a completed item with a short message and evidence closes with the message, the evidence and the title; a blank message is refused", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Update README link", "in_progress"], ["Later item", "pending"]));
	const blank = await write(host, id, todos({ content: "Update README link", status: "completed", message: "  ", evidence }, ["Later item", "pending"]));
	expect(blank.status).toBe("error");
	expect(blank.text).toContain("without a message");
	const done = await write(host, id, todos({ content: "Update README link", status: "completed", message: "Fixed link", evidence: ["test:bun test"] }, ["Later item", "pending"]));
	expect(done.status, done.text).toBe("completed");
	const [child] = await childrenOf(qref(await parentOf(id)));
	const sent = (await closeEvents()).find(e => e.issue_uid === child.uid)?.payload.message as string;
	expect(sent.length).toBeGreaterThanOrEqual(40);
	for (const part of ["Fixed link", "test:bun test", "Update README link"]) expect(sent).toContain(part);
});

test("a throttled close of a short message is retried once", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Throttled item", "in_progress"]));
	const ref = qref(await parentOf(id));
	await deferClose(host, id, { content: "Throttled item", status: "completed", message: "Fixed it", evidence: ["test:bun test"] });
	throttleCloses(false);
	await later(async () => {
		await host.emit("session.execution.succeeded", { sessionID: id });
		await eventually(async () => (await childrenOf(ref)).map(statusOf), ["closed:done"]);
	});
	const [child] = await childrenOf(ref);
	const closes = (await closeEvents()).filter(e => e.issue_uid === child.uid);
	expect(closes).toHaveLength(1);
	expect(closes[0].payload.message).toContain("Fixed it");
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
	expect(refused.text).toContain('"Alpha item" cannot be completed without evidence');
	expect(refused.text).toContain("seen since this task started: test:go test ./... (exit 0), commit:abc1234");
	const given = await write(host, id, todos({ content: "Alpha item", status: "completed", message, evidence }));
	expect(given.status, given.text).toBe("completed");
	expect(given.text).not.toContain("seen since");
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

test("a restarted OpenCode closes the item parked on a merged PR with pr:<url>, and tells the lead; an open PR stays parked", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Review pending", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos({ content: "Review pending", status: "in_progress", blocker: "review", evidence: [`pr:${PR}`] }));
	const parked = (await childrenOf(ref))[0].metadata;
	expect(parked).toMatchObject({ "work.pr_url": PR, "work.attention": "needs-human", "todo.status": "blocked" });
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
	expect(refused.text).toContain("seen since this task started: test:go test ./... (exit 0)");
});


test("/kata refresh in OpenCode reads a bound session's plan parent from Kata and says it refreshed", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Refresh me", "in_progress"]));
	const parent = qref(await parentOf(id));
	const mark = kataCalls().length;
	expect(await host.command("kata", id, "refresh")).toEqual(["Kata plan refreshed."]);
	expect(kataCalls().slice(mark).filter(line => /^show\b/.test(line)).map(line => line.split(" ")[1])).toEqual([parent]);
});

test("/kata refresh in OpenCode before the session's first list binds the session and says it refreshed, with no plan to read", async () => {
	const { host, id } = await startLead();
	const mark = kataCalls().length;
	expect(await host.command("kata", id, "refresh")).toEqual(["Kata plan refreshed."]);
	expect(kataCalls().slice(mark).filter(line => /^show\b/.test(line))).toEqual([]);
});

test("a claim moves a finished plan: the whole list resent keeps its finished item without a new issue or a new close", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Old step", "pending"]));
	const parent = qref(await parentOf(id));
	const [old] = await childrenOf(parent);
	await kata(["close", qref(old!), "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed.", "--json"]);
	const next = await ticketRef("OpenCode next parent");
	await kata(["claim", next, "--json"]);
	await host.callTool(id, "shell", { command: `kata claim ${next}` }, { execute: () => ({ output: { exitCode: 0 }, content: [{ type: "text", text: "claimed" }] }) });
	const moved = await write(host, id, todos(["Old step", "completed"], ["New step", "pending"]));
	expect(moved.status, moved.text).toBe("completed");
	expect((await childrenOf(next)).map(c => c.title)).toEqual(["New step"]);
	const again = await write(host, id, todos(["New step", "pending"]));
	expect(again.status, again.text).toBe("completed");
	expect((await childrenOf(parent)).map(c => c.title)).toEqual(["Old step"]);
});

test("a ref or workspace on a later todowrite is said to be ignored, naming the parent the plan keeps", async () => {
	const { host, id } = await startLead();
	await write(host, id, todos(["Build it", "pending"]));
	const parent = qref(await parentOf(id));
	const ref = await ticketRef("Asked for late");
	const later = await write(host, id, { ...todos(["Build it", "pending"]), ref, workspace: cwd });
	expect(later.status, later.text).toBe("completed");
	expect(later.text).toContain("ref and workspace ignored");
	expect(later.text).toContain(`The plan stays under ${parent}`);
	expect((await write(host, id, { ...todos(["Build it", "pending"]), ref: parent })).text).not.toContain("ignored");
});

test("an unarchived session whose items were all done, and a fork of a fork of it, keep its parent and finished items", async () => {
	const { host, id, session } = await startLead();
	await write(host, id, todos(["Done before the archive", "in_progress"]));
	const ref = qref(await parentOf(id));
	await write(host, id, todos({ content: "Done before the archive", status: "completed", message, evidence }));
	session.archived = Date.now();
	await host.emit("session.archived", { sessionID: id });
	expect((await show(ref)).issue.status).toBe("closed");
	const again = await restart(host);
	session.archived = undefined;
	const first = again.createSession({ id: `${id}-fork`, fork: { sessionID: id } }).id;
	const second = again.createSession({ id: `${id}-fork-fork`, fork: { sessionID: first } }).id;
	const forked = await write(again, second, todos(["Done before the archive", "completed"], ["Added by the second fork", "pending"]));
	expect(forked.status, forked.text).toBe("completed");
	const resumed = await write(again, id, todos(["Done before the archive", "completed"], ["Added by the second fork", "pending"], ["Added after the resume", "pending"]));
	expect(resumed.status, resumed.text).toBe("completed");
	expect((await show(ref)).issue.status).toBe("open");
	expect((await childrenOf(ref)).map((c: any) => c.title)).toContain("Added after the resume");
});

test("a setup removes a finished archived session past its keep time, and keeps a recent one", async () => {
	const { host, id, session } = await startLead();
	const other = newSession(host);
	const now = Date.now;
	for (const [at, held, title] of [[now() - 40 * 86_400_000, session, "Finished long ago"], [now(), other, "Finished just now"]] as const) {
		await write(host, held.id, todos([title, "in_progress"]));
		await write(host, held.id, todos({ content: title, status: "completed", message, evidence }));
		held.archived = now();
		Date.now = () => at;
		try { await host.emit("session.archived", { sessionID: held.id }); }
		finally { Date.now = now; }
	}
	const again = await restart(host);
	await again.shutdown();
	const third = await restart(again);
	session.archived = other.archived = undefined;
	expect((await third.context(id)).system.join()).not.toContain("Finished long ago");
	expect((await third.context(other.id)).system.join()).toContain("Finished just now");
});

test("a resumed session whose items were all done keeps the issue it was told to plan under", async () => {
	const { host, id, session } = await startLead();
	const ref = await ticketRef("Epic for a resume");
	await write(host, id, { ...todos(["Done under the epic", "in_progress"]), ref });
	await write(host, id, todos({ content: "Done under the epic", status: "completed", message, evidence }));
	session.archived = Date.now();
	await host.emit("session.archived", { sessionID: id });
	const again = await restart(host);
	session.archived = undefined;
	const more = await write(again, id, todos(["Done under the epic", "completed"], ["Follow-up under the epic", "pending"]));
	expect(more.status, more.text).toBe("completed");
	expect((await childrenOf(ref)).map((c: any) => c.title)).toContain("Follow-up under the epic");
});
