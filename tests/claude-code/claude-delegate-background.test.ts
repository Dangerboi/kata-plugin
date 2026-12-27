import { expect, test } from "bun:test";
import { assignmentOf, EVIDENCE, MESSAGE } from "../support/kata-fixture";
import { backgroundOf } from "../../plugins/claude-code/src/host";
import { endsWithFinalResponse } from "../../plugins/claude-code/src/delegates";
import { quote } from "../../core/shell-lex";
import { delegatesKata, tagged } from "./claude-delegates-host";

// Background commands on the Claude mod, against a real Kata: the exec the mod runs itself, and a subagent that ends its turn with one running.
const { host, show, commentsOf, sh, labelsOf, started, reportsOn } = delegatesKata();

// The fixture's `$.process.spawn` starts a real child: the background exec reads it the way it reads the engine's stream.
test("the background exec runs on a spawn instead of $.process.run: output joined, a non-zero exit a result, the cwd passed", async () => {
	const h = host();
	const out = await backgroundOf(h.$)("sh", ["-c", "printf one; printf two; exit 3"], { cwd: h.state.cwd, timeout: 5000 });
	expect(out).toMatchObject({ code: 3, stdout: "onetwo", killed: false });
	expect(h.calls).toEqual([]);
	expect(h.spawned.map(request => [request.argv[0], request.cwd])).toEqual([["sh", h.state.cwd]]);
});

test("the background exec kills a child past its timeout and reports it killed; a child that cannot start is ENOENT", async () => {
	const h = host();
	expect(await backgroundOf(h.$)("sleep", ["30"], { cwd: h.state.cwd, timeout: 50 })).toMatchObject({ code: 1, killed: true });
	await expect(backgroundOf(h.$)("/nonexistent/background-exec", [], { cwd: h.state.cwd, timeout: 5000 })).rejects.toMatchObject({ code: "ENOENT" });
});

// What the engine answers a background Bash call with (Claude Code 2.1.334): the structured result and its text.
const backgroundStarted = (id: string) => (e: any) => ({
	ref: 1,
	result: { stdout: "", stderr: "", interrupted: false, isImage: false, noOutputExpected: false, backgroundTaskId: id, backgroundOutputPath: `/tmp/tasks/${id}.output` },
	text: `Command running in background with ID: ${id}. Output is being written to: /tmp/tasks/${id}.output. You will be notified when it completes.`
});

test("a subagent that ends its turn with a background Bash command running is waiting although the engine's list has no row for it, and its final turn posts nothing after its close", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-real");
	const { ref, teammate, close } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-real", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("bg1"));
	// What Claude Code 2.1.334 does: the row of an agent whose turn ended is gone, the whole wait.
	h.agents.length = 0;
	await h.agentTurn("agent-bg-real", "Started sleep 15 in the background.");
	let issue = (await show(ref)).issue;
	expect(issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).not.toContain("without closing");
	expect(await reportsOn(ref)).toHaveLength(1);
	await h.turnStart("agent-bg-real");
	const closed = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.agentTurn("agent-bg-real", "The sleep ended, I closed the issue.");
	expect(await reportsOn(ref)).toHaveLength(1);
	expect((await commentsOf(ref)).join("\n")).not.toContain("I closed the issue.");
	issue = (await show(ref)).issue;
	expect(issue.status).toBe("closed");
});

const endsWithTurn = (id: string) => (e: any) => {
	const out = backgroundStarted(id)(e);
	return { ...out, result: { ...out.result, backgroundEndsWithFinalResponse: true } };
};

test("a background command ends with the final response by the flag or by the text, and holds when neither says", () => {
	const ends = "It is terminated when you give your final response.";
	const other = ["You will be notified when it completes.", "Command running in background with ID: b."];
	for (const flag of [true, undefined]) {
		for (const text of [ends, ...other]) {
			const result = { result: flag === undefined ? { backgroundTaskId: "b" } : { backgroundTaskId: "b", backgroundEndsWithFinalResponse: flag }, text };
			expect(endsWithFinalResponse(result, true), `${flag} ${text}`).toBe(flag === true || text === ends);
		}
	}
});

test("an unflagged call's output that prints the phrase does not end with the final response", () => {
	const ends = "It is terminated when you give your final response.";
	expect(endsWithFinalResponse({ result: { backgroundTaskId: "b", stdout: ends }, text: ends }, false)).toBe(false);
	expect(endsWithFinalResponse({ result: { backgroundTaskId: "b", stdout: ends } }, true)).toBe(false);
	expect(endsWithFinalResponse({ result: { backgroundTaskId: "b", backgroundEndsWithFinalResponse: true } }, false)).toBe(true);
});

test("a synchronous subagent whose background command ends with its final response exits at its turn end: its issue goes back with the report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-ends");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-ends", "Bash", { command: "sleep 15", run_in_background: true }, endsWithTurn("bg1"));
	h.agents.length = 0;
	await h.agentTurn("agent-ends", "Started sleep 15 in the background.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).toContain("without closing");
});

// A foreground call can be moved to the background (timeout, Ctrl+B, a queued message): the result's own `backgroundTaskId` is what says the command runs, whatever the input looked like.
test("a background command the engine started for a call with no flag holds the subagent: its turn end hands nothing back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-loose");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-loose", "Bash", { command: "sleep 15" }, backgroundStarted("bg1"));
	h.agents.length = 0;
	await h.agentTurn("agent-bg-loose", "Started sleep 15.");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).not.toContain("without closing");
}, 30_000);

test("a foreground Bash whose output quotes the background line is no background command: the turn end hands the issue back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-quoted");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-quoted", "Bash", { command: "grep -r running docs" }, () => ({ ref: 1, result: { stdout: "Command running in background with ID: fake1. Output is being written to: x" }, text: "Command running in background with ID: fake1. Output is being written to: x" }));
	h.agents.length = 0;
	await h.agentTurn("agent-bg-quoted", "Read the docs, nothing closed.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
}, 30_000);

test("a background Bash call the engine or the hook refused marks nothing: the turn end hands the issue back", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-refused");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-refused", "Bash", { command: "sleep 15 && echo x > x.txt", run_in_background: true }, () => ({ deny: "Output redirection needs approval" }));
	await h.agentCall("agent-bg-refused", "Bash", { command: "sleep 15", run_in_background: true }, () => ({ isError: true, result: "failed to start" }));
	h.agents.length = 0;
	await h.agentTurn("agent-bg-refused", "Could not start it, nothing closed.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
});

test("a subagent with two background commands stays waiting until both are stopped, a TaskStop of an id that is no command changes nothing, and KillShell stops one too", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-two");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("one"));
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 16", run_in_background: true }, backgroundStarted("two"));
	await h.agentCall("agent-bg-two", "TaskStop", { task_id: "one" });
	await h.agentCall("agent-bg-two", "TaskStop", { task_id: "some-subagent-task" });
	h.agents.length = 0;
	await h.agentTurn("agent-bg-two", "One stopped, one still running.");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	await h.turnStart("agent-bg-two");
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("three"));
	await h.agentCall("agent-bg-two", "KillShell", { shell_id: "three" });
	await h.agentTurn("agent-bg-two", "Everything stopped, nothing closed.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
});
