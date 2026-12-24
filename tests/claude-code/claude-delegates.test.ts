import { expect, test } from "bun:test";
import { KEYS, pausedClock, PROJECT, SESSION_KEYS, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, MESSAGE } from "../support/kata-fixture";
import { expectRules } from "../support/rules";
import { quote } from "../../core/shell-lex";
import { delegatesKata, tagged, agentCall } from "./claude-delegates-host";

// Subagents and Workflow agents on the Claude mod, against a real Kata: assignment, reports, failed runs, the plan parent, resumes.
const { host, kata, show, commentsOf, closesOf, sh, sessionParents, issue, itemsOf, issueOf, labelsOf, started, planReports } = delegatesKata();

const meta = async (h: ClaudeHost, title: string) => (await issueOf(h, title)).metadata;

test("a spawn that names a plan item gets that item's issue in its prompt, and its answer is posted when it left no comment", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-parser");
	const binding = tagged(spawned.prompt);
	const { ref, teammate } = assignmentOf(binding);
	expect(binding).toContain("You are subagent Parser work.");
	expect(spawned.prompt.startsWith("Please implement parser module, then verify it.")).toBe(true);
	const issue = (await show(ref)).issue;
	expect(issue.title).toBe("Implement parser module");
	expect(issue.metadata[SESSION_KEYS.session]).toBe(h.state.session);
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["todo.status"]).toBe("in_progress");
	expect((await meta(h, "Document the parser output"))[KEYS.subagent]).toBeUndefined();

	await h.agentCall("agent-parser", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-parser", "The parser module is implemented and verified.");
	const after = await show(ref);
	expect(after.issue.status).toBe("open");
	expect(after.issue.metadata[KEYS.subagent]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).toContain("The parser module is implemented and verified.");
});

const FAILURE = "There's an issue with the selected model (x/y). It may not exist or you may not have access to it.";

const failTurn = (h: ClaudeHost, agentId: string, reason = "error") => h.agentTurn(agentId, "", { reason });

test("a subagent that fails before it runs a tool leaves no comment, its issue is rolled back, and the lead is told why, once, with no finding", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-fail-start");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.fire("classic.StopFailure", { agent_id: "agent-fail-start", error: "invalid_request", last_assistant_message: FAILURE });
	await failTurn(h, "agent-fail-start");
	expect(await commentsOf(ref)).toEqual([]);
	expect((await show(ref)).issue.metadata[KEYS.subagent]).toBeUndefined();
	const next = (await h.todo({ op: "start", task: "Document the parser output" })).result;
	const told = next.split("\n").filter((line: string) => line.includes("Parser work failed"));
	expect(told).toHaveLength(1);
	expect(told[0]).toStartWith("Kata: Parser work failed");
	expect(told[0]).toContain("before it ran a tool");
	expect(told[0]).toContain(FAILURE);
	expect(next).not.toContain("its finding is");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("Parser work failed");
});

test("a subagent that fails before it runs a tool with no failure text from the engine is told to the lead with the turn's code", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-fail-code");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await failTurn(h, "agent-fail-code");
	expect(await commentsOf(ref)).toEqual([]);
	const next = (await h.todo({ op: "start", task: "Document the parser output" })).result;
	expect(next).toMatch(/^Kata: Parser work failed .*\berror$/m);
});

test("an untracked subagent that fails before it runs a tool posts no report on the plan parent, and the lead is told why", async () => {
	const h = await started();
	await h.spawn({ prompt: "Please implement the parsing module carefully.", description: "Parser scan" }, "agent-fail-untracked");
	await h.fire("classic.StopFailure", { agent_id: "agent-fail-untracked", error: "invalid_request", last_assistant_message: FAILURE });
	await failTurn(h, "agent-fail-untracked");
	expect(await planReports(h)).toEqual([]);
	const scanTold = (await h.todo({ op: "start", task: "Document the parser output" })).result.split("\n").filter((l: string) => l.startsWith("Kata: Parser scan failed"));
	expect(scanTold).toHaveLength(1);
	expect(scanTold[0]).toContain(FAILURE);
});

test("a resumed untracked subagent that fails before it runs a tool in its new run posts nothing, though an earlier run used one", async () => {
	const h = await started();
	await h.spawn({ prompt: "Please implement the parsing module carefully.", description: "Parser scan" }, "agent-fail-resumed");
	await h.agentCall("agent-fail-resumed", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-fail-resumed", "The parsing module reads fine.");
	expect(await planReports(h)).toHaveLength(1);
	await h.spawn({ prompt: "Check it once more.", resume: { agentId: "agent-fail-resumed" } }, "agent-fail-resumed");
	await h.fire("classic.StopFailure", { agent_id: "agent-fail-resumed", error: "invalid_request", last_assistant_message: FAILURE });
	await failTurn(h, "agent-fail-resumed");
	expect(await planReports(h)).toHaveLength(1);
	const scanTold = (await h.todo({ op: "start", task: "Document the parser output" })).result.split("\n").filter((l: string) => l.startsWith("Kata: Parser scan failed"));
	expect(scanTold).toHaveLength(1);
	expect(scanTold[0]).toContain(FAILURE);
});

test("a subagent that fails after it ran a tool, with no answer, posts the engine's failure text as its report", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-fail-late");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-fail-late", "Read", { file_path: "src/parser.ts" });
	await h.fire("classic.StopFailure", { agent_id: "agent-fail-late", error: "server_error", last_assistant_message: FAILURE });
	await failTurn(h, "agent-fail-late");
	const report = (await show(ref)).comments.find((c: any) => c.body.startsWith("Report from subagent"));
	expect(report.body).toContain(`Failed: ${FAILURE}`);
	const next = (await h.todo({ op: "start", task: "Document the parser output" })).result;
	expect(next).toContain(`Kata: Parser work failed and reported on ${ref}`);
	expect(next).toContain(`${ref}:${report.handle.replace("c:", "")}`);
	expect(next).not.toContain("failed before it ran a tool");
});

test("a refute of a subagent's finding reaches the lead's next todo result from Kata's events, once, though the verifier closed its issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-verdict");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-verdict", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-verdict", "The parser module is implemented and verified.");
	const report = (await show(ref)).comments.find((c: any) => c.body.startsWith("Report from subagent"));
	const verifier = `${ref.split("#")[0]}#${(await kata(["create", "Verify the parser", "--force-new", "--json"])).issue.short_id}`;
	await kata(["comment", verifier, "--refute", `${ref.split("#")[1]}:${report.handle.replace("c:", "")}`, "-m", "The parser fails on empty input and on a lone byte order mark.", "--teammate", "verifier-1", "--json"]);
	await kata(["close", verifier, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
	const next = (await h.todo({ op: "start", task: "Document the parser output" })).result;
	expect(next).toContain(`refuted Parser work's comment c:${report.handle.replace("c:", "")} on ${ref}`);
	expect(next).toContain("The parser fails on empty input and on a lone byte order mark.");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("refuted Parser work's comment");
});

test("an Agent call binds by a description that is exactly an item's title, and by its task: marker over titles it only mentions", async () => {
	const h = await started();
	const byPart = await h.spawn({ prompt: "Look through the sources.", description: "Implement parser module" }, "agent-part");
	const parser = (await issueOf(h, "Implement parser module")).short_id;
	expect(assignmentOf(tagged(byPart.prompt)).ref).toEndWith(`#${parser}`);
	const docs = `${assignmentOf(tagged(byPart.prompt)).ref.split("#")[0]}#${(await issueOf(h, "Document the parser output")).short_id}`;
	const marked = await h.spawn({ prompt: `task: ${docs}\nLeave "Implement parser module" alone.`, description: "Docs" }, "agent-marked");
	expect(assignmentOf(tagged(marked.prompt)).ref).toBe(docs);
});

test("an Agent call whose prompt names nothing says so in its own result, naming the item it resembles, and the exit does not say it again", async () => {
	const h = await started();
	const launched = await agentCall(h, { prompt: "Please implement the parsing module carefully.", description: "Parser scan" }, "agent-spawn-told");
	const told = (launched.context as string[]).filter((line: string) => line.includes("untracked"));
	expect(told).toEqual([expect.stringMatching(/^Kata: subagent Parser scan runs untracked\b.*"Implement parser module" \(\S+#\w+\).*name a plan item/)]);
	expect(launched.text).toBe("Async agent launched successfully.");
	await h.agentCall("agent-spawn-told", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-spawn-told", "The parsing module reads fine.");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("untracked");
});

test("an Agent call that names a plan item, or the plan parent, carries no untracked line", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const named = await agentCall(h, { prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-spawn-named");
	expect(named.context).toBeUndefined();
	const onParent = await agentCall(h, { prompt: `Research the build system for ${parent.qualified_id} and report back.`, description: "Build survey" }, "agent-spawn-parent");
	expect(onParent.context).toBeUndefined();
	await h.agentCall("agent-spawn-parent", "Read", { file_path: "Makefile" });
	await h.agentTurn("agent-spawn-parent", "The build is plain make.");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("untracked");
});

test("a spawn that marks the plan parent as its task tells the lead once and binds the delegate to the parent as read-only, untracked", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const launched = await agentCall(h, { prompt: `task: ${parent.qualified_id}\nSurvey the build scripts.`, description: "Parent survey" }, "agent-spawn-parent-task");
	const lines = (launched.context as string[]).filter((line: string) => line.includes("plan parent"));
	expect(lines).toEqual([`Kata: ${parent.qualified_id} is this session's plan parent and can't be delegated (subagent Parent survey named it); it closes when its children close (or close it yourself). Plan the work as an item and delegate that.`]);
	await h.agentCall("agent-spawn-parent-task", "Read", { file_path: "Makefile" });
	await h.agentTurn("agent-spawn-parent-task", "The build is plain make.");
	expect((await show(parent.qualified_id)).issue.status).toBe("open");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("plan parent");
	expect(await closesOf(parent.qualified_id)).toEqual([]);
});

test("a delegate whose spawn marks the plan parent is told the parent is read-only, not that it has no issue", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const spawned = await h.spawn({ prompt: `task: ${parent.qualified_id}\nSurvey the build scripts.`, description: "Parent survey" }, "agent-parent-bound");
	const binding = tagged(spawned.prompt);
	expect(binding).toContain(`${parent.qualified_id} is the lead's plan parent: read it, don't close it; the lead closes it.`);
	expect(binding).not.toContain("you have no Kata issue");
	expect(binding).toContain("Do not create, claim, close, comment on or edit Kata issues");
});

test("an untracked marker of the plan parent is told as nothing once the plan moved to another parent", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: `task: ${(await sessionParents("claude", h.state.session, true))[0].qualified_id}\nSurvey.`, description: "Stale mark" }, "agent-stale-mark");
	expect(tagged(spawned.prompt)).toContain("plan parent");
	const adopted = `${PROJECT}#${await issue("Adopted plan")}`;
	expect((await h.todo({ op: "init", items: ["Under the adopted parent"], ref: adopted, replace: true })).isError).toBeUndefined();
	await h.agentCall("agent-stale-mark", "Read", { file_path: "Makefile" });
	await h.agentTurn("agent-stale-mark", "Done reading.");
	expect(((await h.todo({ op: "view" })).result as string)).not.toContain("plan parent");
});

test("an automatic parent with no items: a spawn marking it tells the lead and binds the delegate to it as read-only", async () => {
	const h = host();
	await h.start();
	await agentCall(h, { prompt: "Survey the build scripts.", description: "First survey" }, "agent-first");
	await h.agentCall("agent-first", "Read", { file_path: "Makefile" });
	await h.agentTurn("agent-first", "Slow ones: build-all.sh.");
	const [parent] = await sessionParents("claude", h.state.session, true);
	const launched = await agentCall(h, { prompt: `task: ${parent.qualified_id}\nSurvey the lint scripts.`, description: "Second survey" }, "agent-second");
	const lines = (launched.context as string[] | undefined ?? []).filter(line => line.includes("plan parent"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain("it closes when its children close");
	const bound = await h.spawn({ prompt: `task: ${parent.qualified_id}\nSurvey the test scripts.`, description: "Third survey" }, "agent-third");
	expect(tagged(bound.prompt)).toContain(`${parent.qualified_id} is the lead's plan parent: read it, don't close it; the lead closes it.`);
	expect(tagged(bound.prompt)).not.toContain("you have no Kata issue");
});

test("a Workflow agent that says Kata: untracked gets its run's untracked line, and an Agent call that errored its own, after the exit", async () => {
	const h = await started();
	await h.spawn({ tool_use_id: "toolu_workflow_u", workflow: { runId: "wf_u", agentIndex: 1 }, prompt: "Please implement the parsing module carefully.\nKata: untracked", description: "Workflow scan" }, "wf-untracked");
	await h.agentCall("wf-untracked", "Read");
	await h.agentTurn("wf-untracked", "The parsing module reads fine.");
	const failedId = "toolu_agent_failed";
	const input = { prompt: "Please document the parsing output carefully.", description: "Docs scan" };
	const failed = await h.fire("tool.call", { tool: "Agent", tool_use_id: failedId, ...input }, async () => {
		await h.spawn({ tool_use_id: failedId, ...input }, "agent-errored");
		return { isError: true, text: "Agent failed." };
	});
	expect(failed.text).toBe("Agent failed.");
	await h.agentCall("agent-errored", "Read");
	await h.agentTurn("agent-errored", "The docs read fine.");
	const lines = (await h.todo({ op: "start", task: "Document the parser output" })).result.split("\n").filter((line: string) => line.includes("ran untracked"));
	expect(lines.map((line: string) => /subagent (.+?) ran untracked/.exec(line)?.[1]).filter(Boolean)).toEqual(["Docs scan"]);
	expect(lines.filter((line: string) => line.includes("1 agent of Workflow run wf_u ran untracked (Workflow scan)"))).toHaveLength(1);
});

test("an Agent call answered before its spawn hook is done still carries the untracked line", async () => {
	const h = await started();
	const tool_use_id = "toolu_agent_early";
	const input = { tool_use_id, prompt: "Please implement the parsing module carefully.", description: "Early scan" };
	const held = Promise.withResolvers<void>();
	let spawning: Promise<unknown> | undefined;
	const launched = await h.fire("tool.call", { tool: "Agent", ...input }, async () => {
		spawning = h.spawn(input, "agent-early", async e => {
			await held.promise;
			// The engine lists the agent it started; a spawn it does not list is taken for a remote one.
			h.agents.push({ id: "agent-early", status: "running", cwd: h.state.cwd });
			return { model: "haiku", agentId: "agent-early", prompt: e.prompt };
		});
		// The spawn goes on only once the call's result is on its way back.
		setImmediate(held.resolve);
		return { text: "Async agent launched successfully." };
	});
	await spawning;
	expect((launched.context as string[] | undefined ?? []).filter(line => line.includes("untracked"))).toHaveLength(1);
});

test("an Agent call waits for a spawn hook that is still at work seconds after the call was answered", async () => {
	const h = await started();
	const clock = pausedClock(h.$);
	const tool_use_id = "toolu_agent_slow";
	const input = { tool_use_id, prompt: "Please implement the parsing module carefully.", description: "Slow scan" };
	const reached = Promise.withResolvers<void>(), held = Promise.withResolvers<void>();
	let spawning: Promise<unknown> | undefined, armed = 0;
	const calling = h.fire("tool.call", { tool: "Agent", ...input }, async () => {
		spawning = h.spawn(input, "agent-slow-scan", async e => {
			reached.resolve();
			await held.promise;
			h.agents.push({ id: "agent-slow-scan", status: "running", cwd: h.state.cwd });
			return { model: "haiku", agentId: "agent-slow-scan", prompt: e.prompt };
		});
		await reached.promise;
		armed = clock.pending;
		return { text: "Async agent launched successfully." };
	});
	await reached.promise;
	await eventually(async () => clock.pending > armed, true);
	// The spawn takes 4 s more; a wait that gives up earlier answers the call without the line.
	let released = false;
	h.$.clock.after(4000, () => { released = true; held.resolve(); });
	while (!released && clock.fireNext());
	const launched = await calling;
	await spawning;
	expect((launched.context as string[] | undefined ?? []).filter(line => line.includes("untracked"))).toHaveLength(1);
});

test("a subagent with no plan item that calls todo anyway is told the lead updates the plan", async () => {
	const h = await started();
	await h.spawn({ prompt: "side question", tool_use_id: "", fork: true }, "agent-todo-fork");
	expect(await h.offer("todo", "agent-todo-fork")).toBe(false);
	const call = await h.fire("tool.offer", { tool: "todo", provider: { plugin: "kata-cc", tier: "plugin" }, for: "call", agentId: "agent-todo-fork" }, () => ({ isOffered: true }));
	expect(call.isOffered).toBe(true);
	const answer = await h.todo({ op: "view" }, "agent-todo-fork");
	expect(answer.isError).toBe(true);
	expect(answer.result).toContain("the lead updates the plan");
});

test("an assigned delegate's prompt tells it to leave its issue open and record an open PR in work.pr_url, not close on it", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-pr");
	const binding = tagged(spawned.prompt);
	const { ref } = assignmentOf(binding);
	expectRules(binding, "open-pr", "pr-url");
	expect(binding).toContain(`meta set '${ref}' work.pr_url <url>`);
});

test("a spawn that closes its own issue keeps its close, and its answer adds no second comment", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-closer");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-closer", "Bash", { command: "ls" });
	const comment = await sh(`${close!.replace(/ close .*$/, "")} comment ${quote(ref)} --body ${quote("Own comment: implemented and tested.")}`);
	expect(comment.code, comment.stderr).toBe(0);
	const closed = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
	expect(closed.code, closed.stderr).toBe(0);
	await h.agentTurn("agent-closer", "All done.");
	expect((await show(ref)).issue.status).toBe("closed");
	expect((await commentsOf(ref)).join("\n")).not.toContain("Report from subagent");
});

test("a spawn that names nothing is untracked: it is told so, and its answer becomes a comment on the plan parent with no new issue", async () => {
	const h = await started();
	const before = (await itemsOf(h)).length;
	const spawned = await h.spawn({ prompt: "Survey the build scripts and list the slow ones.", description: "Survey" }, "agent-survey");
	expect(tagged(spawned.prompt)).toContain("you have no Kata issue");
	await h.agentTurn("agent-survey", "Slow ones: build-all.sh and lint.sh (found by the survey).");
	expect(await planReports(h)).toEqual([expect.stringContaining("found by the survey")]);
	expect(await itemsOf(h)).toHaveLength(before);
	expect((await meta(h, "Implement parser module"))[KEYS.subagent]).toBeUndefined();
});

test("an untracked subagent's report claims no completion: no issue is made or closed, whether it wrote a file or only read", async () => {
	const h = await started();
	await h.spawn({ prompt: "Fix the slow lint script.", description: "Fixer" }, "agent-fixer");
	await h.spawn({ prompt: "Survey the docs folder and list its pages.", description: "Reader" }, "agent-reader");
	await h.agentCall("agent-fixer", "Write", { file_path: "lint.sh", content: "#!/bin/sh\n" });
	await h.agentCall("agent-reader", "Read", { file_path: "README.md" });
	await h.agentTurn("agent-fixer", "Rewrote lint.sh (the fixer's report).");
	await h.agentTurn("agent-reader", "Pages: a and b (the reader's report).");
	const reports = (await planReports(h)).join("\n");
	expect(reports).toContain("the fixer's report");
	expect(reports).toContain("the reader's report");
	const [parent] = await sessionParents("claude", h.state.session, true);
	expect((await show(parent.qualified_id)).issue.status).toBe("open");
	expect((await itemsOf(h)).map(item => item.status)).toEqual(["open", "open"]);
	expect(await closesOf(parent.qualified_id)).toEqual([]);
});

test("Workflow agents of one run each bind to their own item and report on it", async () => {
	const h = await started();
	const call = "toolu_workflow_1";
	const first = await h.spawn(
		{ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 1 }, prompt: "Implement parser module", description: "" },
		"wf-agent-1"
	);
	const second = await h.spawn(
		{ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 2 }, prompt: "Document the parser output", description: "" },
		"wf-agent-2"
	);
	const one = assignmentOf(tagged(first.prompt)),
		two = assignmentOf(tagged(second.prompt));
	expect(one.ref).not.toBe(two.ref);
	expect((await show(one.ref)).issue.title).toBe("Implement parser module");
	expect((await show(two.ref)).issue.title).toBe("Document the parser output");
	expect(one.teammate).not.toBe(two.teammate);
	await h.agentCall("wf-agent-1", "Read");
	await h.agentCall("wf-agent-2", "Read");
	await h.agentTurn("wf-agent-2", "Docs written for the output.");
	await h.agentTurn("wf-agent-1", "Parser written and verified.");
	expect((await commentsOf(one.ref)).join("\n")).toContain("Parser written and verified.");
	expect((await commentsOf(one.ref)).join("\n")).not.toContain("Docs written");
	expect((await commentsOf(two.ref)).join("\n")).toContain("Docs written for the output.");
});

test("a spawn that names an item another agent holds is refused, and the item frees when that agent is over", async () => {
	const h = await started();
	await h.spawn({ prompt: "Implement parser module" }, "agent-first");
	const refused = await h.spawn({ prompt: "Implement parser module again" }, "agent-second");
	expect(refused.deny).toContain("already delegated");
	expect(refused.deny).toMatch(/wait for the agent that holds it/i);
	expect(refused.deny).toContain("Kata task:");
	await h.agentTurn("agent-first", "Done.");
	const retry = await h.spawn({ prompt: "Implement parser module again" }, "agent-third");
	expect(retry.deny).toBeUndefined();
});

test("a resumed run goes on with its record: its answer is posted on the issue it already had", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-resumed");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-resumed", "Read");
	await h.agentTurn("agent-resumed", "First run finished.");
	const resumed = await h.spawn({ prompt: "Also handle empty input.", resume: { agentId: "agent-resumed" } }, "agent-resumed");
	// The engine takes no rewrite of a resumed run: nothing is added to its prompt.
	expect(resumed.prompt).toBe("Also handle empty input.");
	await h.agentTurn("agent-resumed", "Empty input handled in the second run.");
	const comments = (await commentsOf(ref)).join("\n");
	expect(comments).toContain("First run finished.");
	expect(comments).toContain("Empty input handled in the second run.");
});

test("a teammate's turn end leaves it idle: its report is posted, nothing is raised, and its later tool call and todo keep the issue", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-team");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-team", "Read");
	await h.agentTurn("agent-team", "Waiting for the lead's answer.");
	let issue = (await show(ref)).issue;
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["todo.status"]).toBe("in_progress");
	expect(issue.metadata[KEYS.subagent]).toBeDefined();
	expect(await labelsOf(ref)).not.toContain("needs-review");
	const idle = (await commentsOf(ref)).join("\n");
	expect(idle).toContain("Waiting for the lead's answer.");
	expect(idle).not.toContain("without closing");
	await h.agentCall("agent-team", "Read");
	const view = await h.todo({ op: "view" }, "agent-team");
	expect(view.isError, view.result).toBeUndefined();
	issue = (await show(ref)).issue;
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["todo.status"]).toBe("in_progress");
	await h.agentTurn("agent-team", "Parser finished after the answer.");
	expect((await commentsOf(ref)).join("\n")).toContain("Parser finished after the answer.");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
});

test("an idle teammate's every turn posts its report, and the lead is told one line per new report handle", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-team-lines");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const lines = (result: any) => String(result.result).split("\n").filter((l: string) => l.includes("its finding is"));
	const reports = async () => (await show(ref)).comments.filter((c: any) => c.body.startsWith("Report from subagent"));
	await h.agentCall("agent-team-lines", "Read");
	await h.agentTurn("agent-team-lines", "Waiting for the lead's answer.");
	const [first] = await reports();
	const firstTold = lines(await h.todo({ op: "start", task: "Document the parser output" }));
	expect(firstTold).toHaveLength(1);
	expect(firstTold[0]).toStartWith(`Kata: Parser reported on ${ref}`);
	expect(firstTold[0]).toContain(`${ref}:${first.handle.replace("c:", "")}`);
	expect(lines(await h.todo({ op: "view" }))).toEqual([]);
	await h.agentCall("agent-team-lines", "Read");
	await h.agentTurn("agent-team-lines", "Parser finished after the answer.");
	const [, second] = await reports();
	expect(second.handle).not.toBe(first.handle);
	const secondTold = lines(await h.todo({ op: "view" }));
	expect(secondTold).toHaveLength(1);
	expect(secondTold[0]).toStartWith(`Kata: Parser reported on ${ref}`);
	expect(secondTold[0]).toContain(`${ref}:${second.handle.replace("c:", "")}`);
	expect(lines(await h.todo({ op: "view" }))).toEqual([]);
	expect(lines(await h.todo({ op: "start", task: "Document the parser output" }))).toEqual([]);
});

test("a delegate that acts after its issue was handed back is taken up again, and its next turn end is reported", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-woken");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-woken", "Read");
	await h.agentTurn("agent-woken", "First stop.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
	await h.turnStart("agent-woken");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect((await h.todo({ op: "view" }, "agent-woken")).isError).toBeUndefined();
	await h.agentTurn("agent-woken", "Second stop, final.");
	expect((await commentsOf(ref)).join("\n")).toContain("Second stop, final.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
});

test("a fork no tool call starts runs as it is: no assignment, no report, no comment on the plan", async () => {
	const h = await started();
	const fork = await h.spawn({ prompt: "side question", tool_use_id: "", fork: true }, "agent-fork");
	expect(fork.prompt).toBe("side question");
	await h.agentTurn("agent-fork", "answer of the fork");
	expect(await planReports(h)).toEqual([]);
	for (const item of await itemsOf(h)) expect((await commentsOf(item.short_id)).join("\n")).not.toContain("answer of the fork");
});
