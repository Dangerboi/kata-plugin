import { afterAll, expect, spyOn, test } from "bun:test";
import { savedSnapshot } from "../../core/saved-state";
import { describe as describeDelegate, type DelegateRecord } from "../../core/delegate-record";
import { claudeKata, entering, pausedClock, PROJECT, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, fakeAgentsview, holdKata, holdNext, MESSAGE, notifyHas } from "../support/kata-fixture";
import { expectRules } from "../support/rules";
import { backgroundOf } from "../../plugins/claude-code/src/host";
import { runtime } from "../../plugins/claude-code/src/lead";
import { quote } from "../../core/shell-lex";
import { kataMcp } from "../support/mcp-fixture";
import { slotAddress } from "../../core/inbox";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// Subagents and Workflow agents on the Claude mod, against a real Kata: a hand-made `$` stands in for the engine.
const fixture = claudeKata("claude-delegates");
const { host, kata, show, text, commentsOf, closesOf, sh, sessionParents, binary, issue } = fixture;
const mcp = kataMcp(fixture);
afterAll(() => mcp.stop());

const itemsOf = async (h: ClaudeHost) => {
	const [parent] = await sessionParents("claude", h.state.session, true);
	return (await show(parent.short_id)).children as any[];
};
const issueOf = async (h: ClaudeHost, title: string) => {
	const found = (await itemsOf(h)).find(child => child.title === title);
	expect(found, title).toBeDefined();
	return (await show(found.short_id)).issue;
};
const labelsOf = async (ref: string) => ((await show(ref)).labels ?? []).map((label: any) => label.label);
async function started(extra: Parameters<typeof host>[0] = {}) {
	const h = host(extra);
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
	return h;
}
const tagged = (prompt: string) => /<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(prompt)?.[1] ?? "";
const meta = async (h: ClaudeHost, title: string) => (await issueOf(h, title)).metadata;
// The subagent reports on the plan parent of `session` (the host's current one by default).
async function planReports(h: ClaudeHost, session = h.state.session): Promise<string[]> {
	const [parent] = await sessionParents("claude", session, true);
	return ((await show(parent.qualified_id)).comments ?? []).map((c: any) => c.body as string).filter((body: string) => body.startsWith("Report from subagent"));
}
const lastCommentOf = async (ref: string) => ((await show(ref)).comments as any[]).at(-1);

test("a spawn that names a plan item gets that item's issue in its prompt, and its answer is posted when it left no comment", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-parser");
	const binding = tagged(spawned.prompt);
	const { ref, teammate } = assignmentOf(binding);
	expect(binding).toContain("You are subagent Parser work.");
	expect(spawned.prompt.startsWith("Please implement parser module, then verify it.")).toBe(true);
	const issue = (await show(ref)).issue;
	expect(issue.title).toBe("Implement parser module");
	expect(issue.metadata["claude.session_id"]).toBe(h.state.session);
	expect(issue.metadata.teammate).toBe(teammate);
	expect(issue.metadata["todo.status"]).toBe("in_progress");
	expect((await meta(h, "Document the parser output"))["claude.subagent_id"]).toBeUndefined();

	await h.agentCall("agent-parser", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-parser", "The parser module is implemented and verified.");
	const after = await show(ref);
	expect(after.issue.status).toBe("open");
	expect(after.issue.metadata["claude.subagent_id"]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
	expect((await commentsOf(ref)).join("\n")).toContain("The parser module is implemented and verified.");
});

test("a delegate's long report is posted whole, with its body on stdin and none in the argument list", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-long-report");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-long-report", "Read", { file_path: "src/parser.ts" });
	const text = "r".repeat(50_000);
	await h.agentTurn("agent-long-report", text);
	const reports = (await commentsOf(ref)).filter(body => body.startsWith("Report from subagent"));
	expect(reports).toHaveLength(1);
	expect(reports[0]).toContain(text);
	expect(reports[0]).not.toContain("(cut at");
	const posted = h.calls.filter(c => c.argv[1] === "comment" && c.argv.includes(ref) && c.argv.includes("--teammate"));
	expect(posted.length).toBeGreaterThan(0);
	for (const call of posted.filter(c => c.init.stdin?.startsWith("Report from subagent"))) expect(call.argv).not.toContain("--body");
	expect(posted.some(c => c.argv.includes("--body-stdin") && c.init.stdin?.includes(text))).toBe(true);
});

test("a delegate's report of characters that JSON escapes to six bytes each is cut to the limit and still accepted by Kata", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-worst-report");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-worst-report", "Read", { file_path: "src/parser.ts" });
	// Kata's Go encoder writes "<" as \u003c: the request body of the cut report is as large as a report can make it.
	await h.agentTurn("agent-worst-report", "<".repeat(170_000));
	const reports = (await commentsOf(ref)).filter(body => body.startsWith("Report from subagent"));
	expect(reports).toHaveLength(1);
	expect(reports[0]).toContain("<".repeat(160_000));
	expect(reports[0].endsWith("(cut at 160000 characters)")).toBe(true);
});

test("the lead's next todo result names the finding of a subagent that settled; the subagent's own todo result never does", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-finding");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-finding", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-finding", "The parser module is implemented and verified.");
	const report = (await show(ref)).comments.find((c: any) => c.body.startsWith("Report from subagent"));
	const line = `Parser work finished ${ref}; its finding is ${ref}:${report.handle.replace("c:", "")}`;
	const next = await h.todo({ op: "start", task: "Document the parser output" });
	expect(next.result.split("\n")).toContain(`Kata: ${line}`);
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("its finding is");
});

test("a todo view after a subagent settled shows its finding once, and the next result does not repeat it", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "agent-view-finding");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-view-finding", "Read", { file_path: "src/parser.ts" });
	await h.agentTurn("agent-view-finding", "The parser module is implemented and verified.");
	const report = (await show(ref)).comments.find((c: any) => c.body.startsWith("Report from subagent"));
	const line = `Kata: Parser work finished ${ref}; its finding is ${ref}:${report.handle.replace("c:", "")}`;
	expect((await h.todo({ op: "view" })).result.split("\n")).toContain(line);
	expect((await h.todo({ op: "view" })).result).not.toContain("its finding is");
	expect((await h.todo({ op: "start", task: "Document the parser output" })).result).not.toContain("its finding is");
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
	expect((await show(ref)).issue.metadata["claude.subagent_id"]).toBeUndefined();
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
	expect(next).toContain(`Kata: Parser work failed ${ref}`);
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

// The engine raises `agent.spawn` inside the lead's `Agent` tool call: the call's own result is what the lead reads.
const agentCall = (h: ClaudeHost, input: Record<string, unknown>, agentId: string) => {
	const tool_use_id = `toolu_agent_${agentId}`;
	return h.fire("tool.call", { tool: "Agent", tool_use_id, ...input }, async () => {
		await h.spawn({ tool_use_id, ...input }, agentId);
		return { text: "Async agent launched successfully." };
	});
};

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

test("a plan parent only cited, or an item marked next to it, changes nothing about the untracked wording", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const cited = await agentCall(h, { prompt: `Research the build system for ${parent.qualified_id} and report back.`, description: "Build survey" }, "agent-cited");
	expect(cited.context).toBeUndefined();
	const spawned = await h.spawn({ prompt: `Survey the build scripts for ${parent.qualified_id}.`, description: "Survey" }, "agent-cited-bound");
	expect(tagged(spawned.prompt)).toContain("you have no Kata issue");
	const item = await h.spawn({ prompt: `task: ${parent.qualified_id}, but really "Implement parser module" please.`, description: "Parser work" }, "agent-item-marked");
	expect(tagged(item.prompt)).toContain("Your Kata issue is");
	expect(tagged(item.prompt)).not.toContain("plan parent");
});

test("the plan parent is recognised in every form a plan item is marked with, and an explicit parent is told it never closes itself", async () => {
	const ref = `${PROJECT}#${await issue("Explicit parent of the spawns")}`;
	const short = ref.split("#")[1];
	const h = host();
	await h.start();
	expect((await h.todo({ op: "init", items: ["Implement parser module"], ref })).isError).toBeUndefined();
	const forms = [`task: ${short}\nSurvey.`, `task: #${short}\nSurvey.`, `${ref}: survey the build scripts`, `Task = ${ref}\nSurvey.`];
	for (const [i, prompt] of forms.entries()) {
		const launched = await agentCall(h, { prompt, description: `Form ${i}` }, `agent-form-${i}`);
		const lines = (launched.context as string[] | undefined ?? []).filter(line => line.includes("plan parent"));
		expect(lines, prompt).toHaveLength(1);
		expect(lines[0]).toContain("it never closes by itself, so close it yourself");
		expect(lines[0]).not.toContain("closes when its children close");
	}
});

test("a blocked item marked beside the plan parent keeps the blocked item's own handling, not the parent line", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	await h.todo({ op: "block", task: "Implement parser module", reason: "waiting" });
	const launched = await agentCall(h, { prompt: `task: ${parent.qualified_id} is the plan; the work is "Implement parser module".`, description: "Blocked work" }, "agent-blocked-beside");
	expect((launched.context as string[] | undefined ?? []).filter(line => line.includes("plan parent"))).toEqual([]);
});

test("an untracked marker of the plan parent is told as nothing once the plan moved to another parent", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: `task: ${(await sessionParents("claude", h.state.session, true))[0].qualified_id}\nSurvey.`, description: "Stale mark" }, "agent-stale-mark");
	expect(tagged(spawned.prompt)).toContain("plan parent");
	const adopted = `${PROJECT}#${await issue("Adopted plan")}`;
	expect((await h.todo({ op: "init", items: ["Under the adopted parent"], ref: adopted })).isError).toBeUndefined();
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

test("a spawn that marks the plan parent by its ref from before a kata move is recognised", async () => {
	const h = await started();
	const [parent] = await sessionParents("claude", h.state.session, true);
	const target = `claudemoved${crypto.randomUUID().slice(0, 6).replace(/-/g, "")}`;
	await kata(["projects", "create", target, "--json"]);
	await kata(["move", parent.qualified_id, target, "--json"]);
	expect((await h.todo({ op: "append", items: ["After the move"] })).isError).toBeUndefined();
	const launched = await agentCall(h, { prompt: `task: ${parent.qualified_id}\nSurvey.`, description: "Old ref" }, "agent-old-ref");
	const lines = (launched.context as string[] | undefined ?? []).filter(line => line.includes("plan parent"));
	expect(lines).toHaveLength(1);
	expect(lines[0]).toContain(`${target}#${parent.short_id} is this session's plan parent`);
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
	expect((await meta(h, "Implement parser module"))["claude.subagent_id"]).toBeUndefined();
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

test("a spawn that marks one plan item and cites another ref binds the item, and its prompt says the ref is context only", async () => {
	const h = await started();
	const item = await issueOf(h, "Implement parser module");
	const background = `${PROJECT}#${await fixture.issue("Background for the parser")}`;
	const spawned = await h.spawn({ prompt: `plan item: ${PROJECT}#${item.short_id}. Background: see ${background} for the history.`, description: "Parser work" }, "agent-context");
	const binding = tagged(spawned.prompt);
	expect(assignmentOf(binding).ref).toBe(`${PROJECT}#${item.short_id}`);
	expect(binding).toContain(`Context only: ${background}. Read them; do not claim, edit or close them.`);
	expect((await meta(h, "Implement parser module"))["claude.subagent_id"]).toBeDefined();
	expect((await show(background)).issue.metadata["claude.subagent_id"]).toBeUndefined();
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

test("a spawn whose prompt names a comment handle is told to answer it with a typed reply; a resumed run's prompt is left as written", async () => {
	const h = await started();
	const plain = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-plain");
	expect(tagged(plain.prompt)).not.toContain("--confirm");
	const named = await h.spawn({ prompt: "Document the parser output and refute kata-plugin#xvfk:52q392 if it is wrong.", description: "Docs" }, "agent-handle");
	expect(tagged(named.prompt)).toContain("--confirm|--refute <handle> --body-stdin");
	await h.agentCall("agent-handle", "Read");
	await h.agentTurn("agent-handle", "Checked.");
	const resumed = await h.spawn({ prompt: "Check again.", resume: { agentId: "agent-handle" } }, "agent-handle");
	expect(resumed.prompt).toBe("Check again.");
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
	expect(issue.metadata["claude.subagent_id"]).toBeDefined();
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
	expect(firstTold[0]).toStartWith(`Kata: Parser finished ${ref}`);
	expect(firstTold[0]).toContain(`${ref}:${first.handle.replace("c:", "")}`);
	expect(lines(await h.todo({ op: "view" }))).toEqual([]);
	await h.agentCall("agent-team-lines", "Read");
	await h.agentTurn("agent-team-lines", "Parser finished after the answer.");
	const [, second] = await reports();
	expect(second.handle).not.toBe(first.handle);
	const secondTold = lines(await h.todo({ op: "view" }));
	expect(secondTold).toHaveLength(1);
	expect(secondTold[0]).toStartWith(`Kata: Parser finished ${ref}`);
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

test("a subagent's kata commands run under its teammate; --as is refused; a command that carries it is left as written", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-shell");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const rewritten = await h.agentCall("agent-shell", "Bash", { command: `kata comment ${ref} --body 'progress' && ls` });
	expect(rewritten.command.endsWith("&& ls")).toBe(true);
	const again = await h.agentCall("agent-shell", "Bash", { command: rewritten.command });
	expect(again.command).toBe(rewritten.command);
	const ran = await sh(rewritten.command.replace("&& ls", ""));
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).body).toBe("progress");
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const other = await h.agentCall("agent-shell", "Bash", { command: `kata --teammate somebody-else comment ${ref} --body 'second'` });
	expect(other.command).not.toContain("somebody-else");
	const reran = await sh(other.command);
	expect(reran.code, reran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const asked = await h.agentCall("agent-shell", "Bash", { command: `kata close ${ref} --as someone --done` });
	expect(asked.deny).toContain("--as is not permitted");
	const identity = await h.agentCall("agent-shell", "Bash", { command: `KATA_AUTHOR=boss kata close ${ref} --done` });
	expect(identity.deny).toContain("KATA_AUTHOR");
	expect((await h.agentCall("agent-shell", "Bash", { command: "ls -la" })).command).toBe("ls -la");
	expect((await h.fire("tool.call", { tool: "Bash", tool_use_id: "t", command: `kata show ${ref}` })).command).toBe(`kata show ${ref}`);
});

// Claude Code's allow rule `Bash(kata *)` does not match `K="kata ..."; $K comment ...`, so the engine denied it with a bare "permission denied" and the subagent gave up.
test("a subagent's kata call through a variable is refused with the way to write it, and a plain call is untouched", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-var");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	for (const command of [
		`K="kata --workspace /w --project p --teammate ${teammate}"; $K comment ${ref} --body-stdin <<'EOF'\nx\nEOF`,
		`cd /w && K='kata --teammate ${teammate}'\n$K close ${ref} --done`,
		`export K="kata --teammate ${teammate}"; $K comment ${ref} --body x`,
		`K="kata --teammate ${teammate}"; "$K" comment ${ref} --body x`,
		`K=kata; \${K} comment ${ref} --body x`,
		`declare -x K="/usr/bin/kata --teammate ${teammate}"; $K comment ${ref} --body x`,
		`local K='kata --teammate ${teammate}'; $K comment ${ref} --body x`,
		`echo start\nreadonly K="kata --teammate ${teammate}"\nls\n$K comment ${ref} --body x`,
		`K=$(command -v kata); $K comment ${ref} --body x`,
		`K="$(which kata)"; "$K" comment ${ref} --body x`,
		"K=`which kata`; $K comment " + ref + " --body x",
		`K=(kata --teammate ${teammate}); "\${K[@]}" comment ${ref} --body x`,
		`echo a\nK=(kata --teammate ${teammate})\n\${K[@]} comment ${ref} --body x`,
		`K=($(command -v kata) --teammate ${teammate}); "\${K[@]}" comment ${ref} --body x`,
		`\${K:-kata} comment ${ref} --body x`,
		`"\${K-kata}" comment ${ref} --body x`,
		`\${K:-/usr/bin/kata} comment ${ref} --body x`,
		`K=\${KATA:-kata}; $K comment ${ref} --body x`,
		`\${K:=kata} comment ${ref} --body x`,
		`"\${K=kata}" comment ${ref} --body x`,
		`K=$(which kata 2>/dev/null); $K comment ${ref} --body x`,
		`K=$(type -P kata); $K comment ${ref} --body x`,
		`\${K:-$(which kata)} comment ${ref} --body x`,
		`K="\${KATA:-kata} --teammate ${teammate}"; $K comment ${ref} --body x`,
		`K="$(which kata) --teammate ${teammate}"; $K comment ${ref} --body x`,
		`\${K:-\${J:-kata}} comment ${ref} --body x`,
		`K=$(command -v kata || echo kata); $K comment ${ref} --body x`,
		`K=$(which kata | head -1); $K comment ${ref} --body x`,
		`K=$(realpath $(which kata)); $K comment ${ref} --body x`,
		`K=$(echo kata comment); $K comment ${ref} --body x`,
		`K=$(command -v -- kata); $K comment ${ref} --body x`,
		`K=$(/usr/bin/which kata); $K comment ${ref} --body x`,
		`K=$(type -ap kata); $K comment ${ref} --body x`,
		`K=$(type -Pa kata | tail -1); $K comment ${ref} --body x`,
		`A=$(date) K=$(which kata); $K comment ${ref} --body x`
	]) {
		const refused = await h.agentCall("agent-var", "Bash", { command });
		expect(refused.deny).toMatch(/kata call.*in full/i);
	}
	for (const command of [`K=value; echo $K`, `K=value; $K`, `export K=ls; $K -l`, `K="kata a"; K=ls; $K`, `K="kata a" env | head`, `echo $K; K="kata a"`,
		`K=$(command -v ls); $K -l`, `K=(ls -l); "\${K[@]}"`, `K=(ls kata); "\${K[@]}"`, `\${K:-ls} -l`, `K=\${KATA:-ls}; $K -l`, `\${K:=ls} -l`, `K=$(which ls 2>/dev/null); $K`, `\${K:-$(which ls)} -l`, `K=(kata a); K=(ls); "\${K[@]}"`, `eval "$K comment x"`, `sudo $K comment x`,
		`K=$(which kata2>/dev/null); $K -l`, `K=$(which kata >/dev/null && echo ls); $K -l`,
		`K="\${KATA:-ls} --teammate t"; $K -l`, `K="$(which git) --teammate t"; $K -l`, `\${K:-\${J:-ls}} -l`, `K=$(command -v ls || echo kata); $K -l`, `K=$(which git | head -1); $K -l`, `K=$(realpath $(which git)); $K -l`,
		`K=$(echo "kata)"); $K x`, `J=\${K:-"kata}"}; $J x`, `K=$(echo git kata); $K status`, `K=$(which kata | sed s/a/b/); $K x`, `K=$(which kata || echo ls); $K x`,
		`K=$(which kata)-wrapper; $K x`, `K=\${KATA:-kata}x; $K x`, `K="$(which kata)x --teammate t"; $K x`]) {
		expect((await h.agentCall("agent-var", "Bash", { command })).deny).toBeUndefined();
	}
	expect((await h.agentCall("agent-var", "Bash", { command: `kata comment ${ref} --body 'x'` })).deny).toBeUndefined();
});

test("under auto mode the assignment's own command runs as written, and one that sets USER is pinned to the lead's actor", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-pin");
	const prompt = tagged(spawned.prompt);
	const { ref } = assignmentOf(prompt);
	const prefix = /Run Kata as: (.+?) <command>/.exec(prompt)![1];
	const asWritten = `${prefix} comment ${ref} --body 'as written'`;
	const plain = await h.agentCall("agent-pin", "Bash", { command: asWritten });
	expect(plain.deny).toBeUndefined();
	expect(plain.command).toBe(asWritten);
	const refused = await h.agentCall("agent-pin", "Bash", { command: `USER=intruder ${prefix} comment ${ref} --body 'moved'` }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect(exact).toContain("KATA_AUTHOR='claude-builder'");
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).author).toBe("claude-builder");
});

test("under auto mode the engine refuses a changed call: the subagent is told the exact command to run, and the repeat passes", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-auto");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const refused = await h.agentCall("agent-auto", "Bash", { command: `kata comment ${ref} --body 'auto'` }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect(exact).toBeTruthy();
	expect((await h.agentCall("agent-auto", "Bash", { command: exact })).command).toBe(exact);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	// A session whose mode the module could not see: the engine's own denial of the rewrite becomes the same instruction.
	const open = await h.spawn({ prompt: "Document the parser output", description: "Docs" }, "agent-unknown");
	const docs = assignmentOf(tagged(open.prompt));
	const denied = await h.agentCall("agent-unknown", "Bash", { command: `kata comment ${docs.ref} --body 'docs'` }, () => ({
		deny: "a hook changed this call's input after auto mode reviewed it"
	}));
	const docsExact = denied.deny.split("exactly like this: ")[1];
	expect(docsExact).toBeTruthy();
	const docsRan = await sh(docsExact);
	expect(docsRan.code, docsRan.stderr).toBe(0);
	expect((await lastCommentOf(docs.ref)).teammate).toBe(docs.teammate);
	expect(teammate).not.toBe(docs.teammate);
});

test("a subagent's Bash kata close records the lead's session, also through the auto-mode refusal; the switch still turns it off", async () => {
	const closeCommand = (ref: string) => `kata close ${ref} --done --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`;
	const h = await started({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "true" } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-closes");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const refused = await h.agentCall("agent-closes", "Bash", { command: closeCommand(ref) }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect((await h.agentCall("agent-closes", "Bash", { command: exact })).command).toBe(exact);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await closesOf(ref))[0].payload.transcript).toMatchObject({ agent: "claude", session_id: h.state.session });

	const off = await started({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "false" } });
	const quiet = assignmentOf(tagged((await off.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-quiet")).prompt));
	const routed = await off.agentCall("agent-quiet", "Bash", { command: closeCommand(quiet.ref) });
	const ranQuiet = await sh(routed.command);
	expect(ranQuiet.code, ranQuiet.stderr).toBe(0);
	expect((await closesOf(quiet.ref))[0].payload.transcript).toBeUndefined();
});

test("a rewritten Bash call is allowed where the model's own command is; a hook's ask and the rules' other verdicts stand", async () => {
	// Allow rule `Bash(kata *)`, which matches nothing past an `env NAME=…` prefix, and a PreToolUse guard that asks about any
	// call naming zz99 (a `$.tool.check` query runs no PreToolUse hook and carries no call id).
	const rules = (e: any) =>
		e.tool_use_id && /zz99/.test(e.input.command) ? { decision: "ask" as const, hook: "PreToolUse" } : { decision: /^kata /.test(e.input.command) ? ("allow" as const) : ("ask" as const) };
	const h = await started({ rules });
	const lead = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-lead", command: "kata close ab12 --done" });
	expect(lead.command).toStartWith("env KATA_TRANSCRIPT_AGENT=");
	expect((await h.check(lead.command)).decision).toBe("allow");
	const { ref } = assignmentOf(tagged((await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-rules")).prompt));
	const sub = await h.agentCall("agent-rules", "Bash", { command: `kata close ${ref} --done` });
	expect((await h.check(sub.command, "agent-rules")).decision).toBe("allow");
	const guarded = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-guarded", command: "kata close zz99 --done" });
	expect(await h.check(guarded.command)).toMatchObject({ decision: "ask", hook: "PreToolUse" });

	const chained = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-chained", command: "rm -rf build && kata close ab12 --done" });
	expect((await h.check(chained.command)).decision).toBe("ask");
	expect((await h.check("env KATA_TRANSCRIPT_AGENT=claude kata close ab12 --done")).decision).toBe("ask");
});

test("an agent the lead does not track still gets a teammate of its own on its kata commands", async () => {
	const h = await started();
	const out = await h.agentCall("engine-fork-1", "Bash", { command: "kata list" });
	const other = await h.agentCall("engine-fork-2", "Bash", { command: "kata list" });
	const teammateOf = (command: string) => /--teammate '([^']+)'/.exec(command)?.[1];
	expect(teammateOf(out.command)).toBeTruthy();
	expect(teammateOf(out.command)).not.toBe(teammateOf(other.command));
});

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
	expect(refused.result).toContain("no Kata issue");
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
	await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true);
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
	const entriesOf = (id: string) => ((store.get(`session/${id}`) as any)?.entries ?? []) as any[];
	const snapshotOf = (id: string) => savedSnapshot(entriesOf(id), "claude") as any;
	// A session X with a saved plan of its own, ended so that a resume can pick it up.
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: ["Plan of the resumed session"] });
	const x = first.state.session;
	await first.end("clear");
	expect(JSON.stringify(entriesOf(x))).toContain("Plan of the resumed session");

	// The delegate's exit unsets the first Kata metadata after `arm`: it is then a job running in the core's queue.
	const gate = holdNext(argv => argv.includes("unset"));
	const h = host({ store, before: gate.before });
	await h.start();
	const a = h.state.session;
	await h.todo({ op: "init", items: ["Implement parser module"] });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-switch");
	expect(assignmentOf(tagged(spawned.prompt)).ref).not.toBe("");
	const before = JSON.stringify(snapshotOf(a));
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
	expect(snapshotOf(x).sessionId).toBe(x);
	expect(JSON.stringify(entriesOf(x))).not.toContain("agent-switch");
	expect(snapshotOf(x).plan.tasks.map((t: any) => t.content)).toEqual(["Plan of the resumed session"]);
	await eventually(async () => snapshotOf(a)?.sessionId === a && JSON.stringify(snapshotOf(a)) !== before, true);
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
});

test("a delegate's note names no inbox when the lead has none", async () => {
	const h = await started({ options: { kataExecutable: binary, contract: true } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-noter");
	expect(spawned.prompt).toContain("Your Kata issue is");
	expect(spawned.prompt).not.toContain("Your Kata inbox");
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

test("with the lead's live inbox running, a delegate reads its inbox when the stream names its address, and otherwise every two minutes", async () => {
	let clock = 1000;
	const clockSpy = spyOn(performance, "now").mockImplementation(() => clock);
	try {
		const lead = `${fixture.author}/lead`;
		const h = await started({ env: { KATA_INBOX_USER: lead }, options: { kataExecutable: binary } });
		const wall = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
		// `until` and `eventually` time out on performance.now, which this test pins.
		for (const end = Date.now() + 5000; h.spawned.length === 0 && Date.now() < end;) await wall(10);
		expect(h.spawned.length).toBe(1);
		const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-followed");
		const own = `${fixture.author}/${assignmentOf(tagged(spawned.prompt)).teammate}`;
		const reads = () => h.calls.filter(c => c.argv[1] === "inbox" && c.argv.includes(own)).length;
		const result = async () => JSON.stringify(((await h.agentCall("agent-followed", "Read", { file_path: "src/parser.ts" })) as any).context ?? []);
		await result();
		await wall(300);
		const first = reads();
		expect(first).toBeGreaterThan(0);
		await result();
		await wall(300);
		expect(reads()).toBe(first);
		const ref = await fixture.issue("Followed target");
		await kata(["notify", ref, "--to", own, "--message", "followed-note-7731", "--json"]);
		let seen = "";
		for (const end = Date.now() + 5000; !seen.includes("followed-note-7731") && Date.now() < end;) { seen += await result(); await wall(50); }
		expect(seen).toContain("followed-note-7731");
		const named = reads();
		expect(named).toBeGreaterThan(first);
		clock += 120_000;
		await result();
		await wall(300);
		expect(reads()).toBeGreaterThan(named);
		await kata(["notify", ref, "--to", own, "--clear", "--json"]);
	} finally { clockSpy.mockRestore(); }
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
	expect(view.issue.metadata["claude.subagent_id"]).toBeDefined();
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
	await eventually(async () => { const issue = (await show(ref)).issue; return !issue.metadata["claude.subagent_id"] && (await labelsOf(ref)).includes("needs-review"); }, true);
	const after = await show(ref);
	expect(after.issue.status).toBe("open");
	expect(after.issue.metadata.teammate).not.toBe(teammate);
	expect(after.issue.metadata["claude.subagent_id"]).toBeUndefined();
	expect(await labelsOf(ref)).toContain("needs-review");
});

test("a session that only delegates gets an automatic parent titled by its first delegate, then by what two delegates share, with a body line each", async () => {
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
	await eventually(async () => { const issue = (await show(ref)).issue; return !issue.metadata["claude.subagent_id"] && (await labelsOf(ref)).includes("needs-review") && (await commentsOf(ref)).join("\n").includes("Idle while Kata is busy."); }, true);
	const after = await show(ref);
	expect(after.issue.metadata.teammate).not.toBe(teammate);
	expect(after.issue.metadata["claude.subagent_id"]).toBeUndefined();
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

test("a held report trimmed to make room for the next turn's report carries the cut marker, and the newer report stays whole", async () => {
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
	expect(comments).toContain("(cut at 160000 characters)");
	expect(comments).toContain(second);
	expect(comments).toContain("FIRST");
}, 30_000);

test("a subagent's issue gets its archive id once the spawn returns; a teammate's gets none; a resumed run keeps the id it had", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "ab12cd");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await eventually(async () => (await show(ref)).issue.metadata["claude.delegate_session_id"], "agent-ab12cd");
	expect((await show(ref)).issue.metadata["claude.session_id"]).toBe(h.state.session);
	await h.spawn({ prompt: "Also handle empty input.", resume: { agentId: "ab12cd" } }, "ab12cd");
	expect((await show(ref)).issue.metadata["claude.delegate_session_id"]).toBe("agent-ab12cd");
	const team = await h.spawn({ prompt: "Document the parser output", description: "Docs", isTeammate: true }, "team01");
	const teamRef = assignmentOf(tagged(team.prompt)).ref;
	await h.agentCall("team01", "Read", { file_path: "README.md" });
	expect((await show(teamRef)).issue.metadata["claude.subagent_id"]).toBeDefined();
	expect((await show(teamRef)).issue.metadata["claude.delegate_session_id"]).toBeUndefined();
});

test("AgentsView labels: the lead's bare session id carries its plan parent, a subagent's agent-<id> its issue at its first tool use, and the run is not tied to the event's own run", async () => {
	const av = fakeAgentsview();
	process.env.KATA_AGENTSVIEW_LABELS = "on";
	const h = await started({ before: argv => argv[0] === "agentsview" ? av.run(argv.slice(1), { cwd: "", timeout: 0 }).then(r => ({ exitCode: r.code, stdout: r.stdout, stderr: r.stderr ?? "" })) : undefined });
	const [parent] = await sessionParents("claude", h.state.session, true);
	await eventually(async () => av.labels, [`${h.state.session} kata=${parent.qualified_id}`]);
	const spawned = await h.spawn({ prompt: "Please implement parser module, then verify it.", description: "Parser work" }, "ab12cd");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	await new Promise(resolve => setTimeout(resolve, 150));
	expect(av.labels).toHaveLength(1);
	await h.agentCall("ab12cd", "Read", { file_path: "src/parser.ts" });
	await eventually(async () => av.labels.slice(1), [`agent-ab12cd kata=${ref}`]);
	expect(h.background.map(argv => argv[0])).toEqual(["agentsview", "agentsview"]);
	expect(h.calls.filter(c => c.argv[0] === "agentsview")).toEqual([]);
});

// `$` is one object for the whole load, but a `$.process.run` in flight ends with the hook that made it; only `$.process.spawn`
// outlives a hook's return. The engine below ends every `run` as the hook ends and lets a spawn go on.
function endingEngine(spawnOf: (request: any) => any) {
	const runs: string[] = [];
	const engine = {
		process: { run: async () => { runs.push("run"); throw new Error("the hook ended"); }, spawn: spawnOf },
		clock: { now: async () => Date.now(), after: (ms: number, fire: () => void) => { const t = setTimeout(fire, ms); return { cancel: () => clearTimeout(t) }; } }
	} as any;
	return { engine, runs };
}
function pieces(chunks: { stream: "stdout" | "stderr"; text: string }[], result: { code: number | null; signal: string | null }, hold?: Promise<void>) {
	let i = 0, killed = false;
	const it: any = {
		async next() {
			if (hold) await Promise.race([hold, new Promise(resolve => { it.kill = resolve; })]);
			if (killed) return { done: true, value: { code: null, signal: "SIGKILL" } };
			return i < chunks.length ? { done: false, value: chunks[i++] } : { done: true, value: result };
		},
		async return() { killed = true; it.kill?.(); return { done: true, value: { code: null, signal: "SIGKILL" } }; },
		[Symbol.asyncIterator]() { return it; }
	};
	return it;
}

test("the background exec runs on a spawn, which a hook's end does not cancel: output joined, a non-zero exit a result, the env pair and cwd passed", async () => {
	const seen: any[] = [];
	const { engine, runs } = endingEngine(request => { seen.push(request); return pieces([{ stream: "stdout", text: "{\"state\":" }, { stream: "stderr", text: "warn" }, { stream: "stdout", text: "\"MERGED\"}" }], { code: 3, signal: null }); });
	const out = await backgroundOf(engine)("gh", ["pr", "view", "u"], { cwd: "/work", timeout: 5000 });
	expect(out).toEqual({ code: 3, stdout: "{\"state\":\"MERGED\"}", stderr: "warn", killed: false });
	expect(runs).toEqual([]);
	expect(seen).toEqual([{ argv: ["gh", "pr", "view", "u"], cwd: "/work" }]);
});

test("the background exec kills a child past its timeout and reports it killed; a child that cannot start is ENOENT", async () => {
	const never = new Promise<void>(() => undefined);
	const { engine } = endingEngine(() => pieces([], { code: 0, signal: null }, never));
	const out = await backgroundOf(engine)("gh", [], { cwd: "/", timeout: 30 });
	expect(out).toMatchObject({ code: 1, killed: true });
	const broken = endingEngine(() => ({ next: async () => { throw new Error("spawn gh ENOENT"); }, return: async () => ({ done: true }) })).engine;
	await expect(backgroundOf(broken)("gh", [], { cwd: "/", timeout: 5000 })).rejects.toMatchObject({ code: "ENOENT" });
});

test("a subagent's Kata MCP create and comment carry its teammate, overwriting another; only teammate is added, and claim, close and the lead's calls are untouched", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Found while parsing", idempotency_key: `mcp-create-${Date.now()}` };
	const made = await h.agentCall("agent-mcp", "mcp__kata__kata_create", { ...create, teammate: "somebody-else", project: "omptest" });
	expect(made).toEqual({ ...made, ...create, teammate, project: "omptest" });
	expect(Object.keys(made).sort()).toEqual(["agentId", "idempotency_key", "project", "result", "teammate", "title", "tool", "tool_use_id"]);
	const plain = await h.agentCall("agent-mcp", "mcp__kata__kata_create", create);
	expect(plain.teammate).toBe(teammate);
	const ran = await mcp.call("create", { ...create, idempotency_key: `${create.idempotency_key}-ran`, teammate: plain.teammate });
	expect(ran.isError, JSON.stringify(ran)).toBeFalsy();
	expect(JSON.stringify((await show(ran.structuredContent.issue.ref)))).toContain(teammate);

	const comment = { ref, body: "from mcp", idempotency_key: `mcp-comment-${Date.now()}`, kind: "note" };
	const commented = await h.agentCall("agent-mcp", "mcp__kata__kata_comment", comment);
	expect(commented.teammate).toBe(teammate);
	expect(commented.kind).toBe("note");
	const said = await mcp.call("comment", { ref, body: "from mcp", idempotency_key: comment.idempotency_key, teammate: commented.teammate });
	expect(said.isError, JSON.stringify(said)).toBeFalsy();
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const notify = { ref, to: "boss", message: "from mcp", re: "c:1" };
	const notified = await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ...notify, teammate: "somebody-else" });
	expect(notified).toEqual({ ...notified, ...notify, teammate });
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, broadcast: true, message: "all" })).teammate).toBe(teammate);
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, to: "boss", clear: true })).teammate).toBeUndefined();
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, message: "nobody" })).teammate).toBeUndefined();
	// Kata 0.24.0 has no notify tool; the hook above still tags the call, and the round trip runs where Kata has the tool.
	// The CLI's `--if-from` marks the releases after 0.24.0, so a 0.25 Kata whose notify tool failed to load fails here.
	expect(await mcp.has("notify")).toBe(await notifyHas(fixture, "--if-from"));
	if (await mcp.has("notify")) {
		const sent = await mcp.call("notify", { ref, to: "boss", message: "from mcp", teammate: notified.teammate });
		expect(sent.isError, JSON.stringify(sent)).toBeFalsy();
	} else {
		await expect(mcp.call("notify", { ref, to: "boss", message: "from mcp" })).rejects.toThrow("unknown tool");
	}

	const again = await h.agentCall("agent-mcp", "mcp__kata__kata_comment", { ...comment, teammate });
	expect(again.teammate).toBe(teammate);
	for (const tool of ["mcp__kata__kata_claim", "mcp__kata__kata_close"]) {
		const out = await h.agentCall("agent-mcp", tool, { ref, ...create });
		expect(out.teammate, tool).toBeUndefined();
	}
	expect((await h.agentCall("agent-mcp", "mcp__other__x_kata_create", { name: "widget" })).teammate).toBeUndefined();
	expect((await h.fire("tool.call", { tool: "mcp__kata__kata_create", tool_use_id: "t", ...create })).teammate).toBeUndefined();
});

test("the lead's own kata_notify call, send, broadcast or clear, is left untouched while a subagent's send carries its teammate", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp-lead-notify");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const notify = { ref, to: "boss", message: "from the lead" };
	expect((await h.agentCall("agent-mcp-lead-notify", "mcp__kata__kata_notify", notify)).teammate).toBe(teammate);
	for (const input of [notify, { ref, broadcast: true, message: "all" }, { ref, to: "boss", clear: true }]) {
		const out = await h.fire("tool.call", { tool: "mcp__kata__kata_notify", tool_use_id: "t", ...input });
		expect(out.teammate, JSON.stringify(input)).toBeUndefined();
		expect(out).toEqual({ ...out, ...input });
	}
});

test("a look-alike MCP server's create or comment gets a subagent's teammate until it answers with a result that is not Kata's; Kata's servers, empty answers and failures do not change it", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp-learn");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Found while parsing", idempotency_key: `mcp-learn-${Date.now()}` };
	const comment = { ref, body: "b", idempotency_key: `mcp-learn-c-${Date.now()}` };
	const created = await mcp.call("create", { title: "Created for the answer", idempotency_key: `mcp-learn-a-${Date.now()}` });
	const commented = await mcp.call("comment", { ref, body: "answered", idempotency_key: `mcp-learn-ac-${Date.now()}` });
	const emptyList = await mcp.call("list", { labels: ["no-issue-has-this"] });
	const refused = await mcp.call("create", { idempotency_key: "mcp-learn-bad" });
	expect([created.isError, commented.isError, emptyList.structuredContent?.issues, refused.isError]).toEqual([undefined, undefined, [], true]);
	// `kata mcp serve` answers a `kata_next` with nothing ready as `{}`.
	const emptyNext = { content: [], structuredContent: {} };
	const answered = (result: unknown) => (e: any) => ({ ...e, result });
	const call = (tool: string, input: Record<string, unknown>, result: unknown) => h.agentCall("agent-mcp-learn", tool, input, answered(result));
	const carries = async (tool: string, result: unknown, input: Record<string, unknown> = tool.endsWith("comment") ? comment : create) => (await call(tool, input, result)).teammate === teammate;
	const foreign = { ok: true };
	// Kata's own server answers an empty `kata_next` and `kata_list`: they say nothing of its shape.
	await call("mcp__kata__kata_next", {}, emptyNext);
	await call("mcp__kata__kata_list", {}, emptyList);
	expect(await carries("mcp__kata__kata_create", created)).toBe(true);
	expect(await carries("mcp__kata__kata_comment", commented)).toBe(true);
	// A failed answer, Kata's error result included, teaches nothing.
	expect(await carries("mcp__lookalike__kata_create", { isError: true, content: [{ type: "text", text: "boom" }] })).toBe(true);
	expect(await carries("mcp__lookalike__kata_create", refused)).toBe(true);
	// The first successful answer of another shape, a subagent's own, marks the server.
	expect(await carries("mcp__lookalike__kata_create", foreign)).toBe(true);
	expect(await carries("mcp__lookalike__kata_create", foreign)).toBe(false);
	expect(await carries("mcp__lookalike__kata_comment", foreign)).toBe(false);
	const notify = { ref, to: "boss", message: "m" };
	expect(await carries("mcp__lookalike__kata_notify", foreign, notify)).toBe(false);
	expect(await carries("mcp__kata__kata_notify", foreign, notify)).toBe(true);
	// A second Kata server keeps the teammate after the look-alike was seen.
	expect(await carries("mcp__second__kata_create", created)).toBe(true);
	expect(await carries("mcp__second__kata_comment", commented)).toBe(true);
	expect(await carries("mcp__kata__kata_comment", commented)).toBe(true);
});

test("a Claude Code result teaches through the text the model reads, its top-level isError and a lead's own call; a failure teaches only that `teammate` is unexpected", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp-text");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Found while parsing", idempotency_key: `mcp-text-${Date.now()}` };
	const created = await mcp.call("create", { title: "Created for the text", idempotency_key: `mcp-text-a-${Date.now()}` });
	expect(created.isError).toBeUndefined();
	const carries = async (tool: string, answer: object) => (await h.agentCall("agent-mcp-text", tool, create, e => ({ ...e, ...answer }))).teammate === teammate;
	const json = (value: unknown) => JSON.stringify(value);
	// The model's text decides when the record carries nothing: another shape in it is another server's, Kata's shape is Kata's.
	expect(await carries("mcp__texty__kata_create", { text: json({ ok: true }) })).toBe(true);
	expect(await carries("mcp__texty__kata_create", { text: json(created.structuredContent) })).toBe(false);
	expect(await carries("mcp__ktexty__kata_create", { text: json(created.structuredContent) })).toBe(true);
	expect(await carries("mcp__ktexty__kata_create", { text: json({ ok: true }) })).toBe(true);
	// A result that delivers nothing, and a failure flagged beside the result, teach nothing.
	expect(await carries("mcp__quiet__kata_create", {})).toBe(true);
	expect(await carries("mcp__quiet__kata_create", {})).toBe(true);
	expect(await carries("mcp__flagged__kata_create", { isError: true, text: json({ ok: true }) })).toBe(true);
	expect(await carries("mcp__flagged__kata_create", { result: { content: [], structuredContent: { ok: true }, isError: true } })).toBe(true);
	expect(await carries("mcp__flagged__kata_create", {})).toBe(true);
	// A successful `{data, error: null}` is not Kata's shape.
	expect(await carries("mcp__enveloped__kata_create", { result: { data: { id: 1 }, error: null } })).toBe(true);
	expect(await carries("mcp__enveloped__kata_create", {})).toBe(false);
	// A failed create that says `teammate` is an unexpected property is another server's.
	const strict = 'validating "arguments": validating root: unexpected additional properties ["teammate"]';
	expect(await carries("mcp__strict__kata_create", { isError: true, result: { content: [{ type: "text", text: strict }], isError: true }, text: strict })).toBe(true);
	expect(await carries("mcp__strict__kata_create", {})).toBe(false);
	// The lead's own look-alike result teaches the session too.
	await h.fire("tool.call", { tool: "mcp__leadlook__kata_create", tool_use_id: "t-lead-look", ...create }, () => ({ result: { ok: true } }));
	expect(await carries("mcp__leadlook__kata_create", {})).toBe(false);
});

test("under auto mode a subagent's Kata MCP create is refused with the exact call carrying its teammate, and the repeat passes", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-mcp-auto");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Auto found", idempotency_key: `mcp-auto-${Date.now()}` };
	const refused = await h.agentCall("agent-mcp-auto", "mcp__kata__kata_create", create, () => { throw new Error("the engine ran a changed call"); });
	expect(refused.deny).toContain("create, comment and notify");
	expect(refused.deny).not.toContain("close");
	const exact = JSON.parse(refused.deny.split("exactly like this: ")[1]);
	expect(exact).toEqual({ ...create, teammate });
	const repeat = await h.agentCall("agent-mcp-auto", "mcp__kata__kata_create", exact);
	expect(repeat.deny).toBeUndefined();
	expect(repeat.teammate).toBe(teammate);

	// A session whose mode the module could not see: the engine's own denial of the rewrite becomes the same instruction.
	const open = await h.spawn({ prompt: "Document the parser output", description: "Docs" }, "agent-mcp-unknown");
	const denied = await h.agentCall("agent-mcp-unknown", "mcp__kata__kata_create", create, () => ({ deny: "a hook changed this call's input after auto mode reviewed it" }));
	expect(JSON.parse(denied.deny.split("exactly like this: ")[1]).teammate).toBe(assignmentOf(tagged(open.prompt)).teammate);
});

test("a subagent the lead does not track gets the teammate derived for it on its Kata MCP create", async () => {
	const h = await started();
	const out = await h.agentCall("agent-stranger", "mcp__kata__kata_create", { title: "Untracked find", idempotency_key: `mcp-untracked-${Date.now()}` });
	expect(out.teammate).toMatch(/^[a-z0-9._-]+$/);
});

test("a delegate's todo done on its own assigned issue names the command that closes it, by ref or by title", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-own-done");
	const { ref, close, teammate } = assignmentOf(tagged(spawned.prompt));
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

test("an Agent call with isolation remote gets no plan task: its agent is untracked and its item stays the lead's", async () => {
	const h = await started();
	const call = `toolu_${crypto.randomUUID()}`;
	const spawned = await h.fire(
		"tool.call",
		{ tool: "Agent", tool_use_id: call, isolation: "remote", prompt: "Implement parser module" },
		() => h.spawn({ tool_use_id: call, prompt: "Implement parser module", description: "Remote parser" }, "agent-remote")
	);
	expect(tagged(spawned.prompt)).toContain("you have no Kata issue");
	const issue = await issueOf(h, "Implement parser module");
	expect(issue.metadata["claude.subagent_id"]).toBeUndefined();
	expect(issue.metadata.teammate).toBeUndefined();
	expect((await h.todo({ op: "view" })).result).not.toMatch(/Implement parser module \(.*\) — delegated/);
	expect([...runtime()!.bound!.records.values()].every(record => describeDelegate(record).ended)).toBe(true);
	const local = await h.spawn({ prompt: "Implement parser module", description: "Local parser" }, "agent-local");
	expect(tagged(local.prompt)).toContain("You are subagent Local parser.");
});

test("a delegate that runs in another folder has its kata commands read there, not in the lead's folder", async () => {
	const other = mkdtempSync(path.join(tmpdir(), "claude-delegate-other-"));
	writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-home");
		const home = await h.agentCall("agent-home", "Bash", { command: "kata list --agent" });
		expect(home.command).toContain("--project");
		await h.spawn({ prompt: "Document the parser output", description: "Docs", cwd: other }, "agent-docs");
		const away = await h.agentCall("agent-docs", "Bash", { command: "kata list --agent" });
		expect(away.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree agent's own folder, as the engine lists it, is where its kata commands are read", async () => {
	const other = mkdtempSync(path.join(tmpdir(), "claude-delegate-tree-"));
	writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const h = await started();
		h.agents.push({ id: "agent-tree", status: "running", cwd: other });
		await h.spawn({ prompt: "Implement parser module", description: "Tree" }, "agent-tree");
		const away = await h.agentCall("agent-tree", "Bash", { command: "kata list --agent" });
		expect(away.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

// A folder that holds its own `.kata.toml`, naming `project`.
const repoOf = (project?: string) => {
	const folder = mkdtempSync(path.join(tmpdir(), "claude-delegate-repo-"));
	if (project) writeFileSync(path.join(folder, ".kata.toml"), `version = 1\n[project]\nname = "${project}"\n`);
	return folder;
};
const folderLines = (result: string) => result.split("\n").filter(line => line.includes("kata create --project"));

test("a tracked delegate whose folder is in another project tells the lead once how to get an issue there", async () => {
	const other = repoOf("elsewhere");
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser", cwd: other }, "agent-away-1");
		await h.spawn({ prompt: "Document the parser output", description: "Docs", cwd: other }, "agent-away-2");
		const [parent] = await sessionParents("claude", h.state.session, true);
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`Kata: Parser works in ${other}, in project elsewhere, and its issue `);
		expect(lines[0]).toContain(`kata create --project elsewhere --parent ${parent.qualified_id}`);
		expect(lines[0]).toContain("409 federated_read_only");
		expect(lines[0]).toContain("elsewhere#<id>: <action>");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree folder that arrives with the second started event tells the lead too", async () => {
	const tree = repoOf("elsewhere");
	try {
		const h = await started();
		h.agents.push({ id: "agent-tree-away", status: "running", cwd: tree });
		await h.spawn({ prompt: "Implement parser module", description: "Tree" }, "agent-tree-away");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(1);
	} finally { rmSync(tree, { recursive: true, force: true }); }
});

test("a delegate's relative folder is read from the lead's folder, not from the process's", async () => {
	const other = repoOf("elsewhere");
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser", cwd: path.relative(h.state.cwd, other) }, "agent-relative-away");
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`works in ${other},`);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a delegate's folder in the issue's own project, or in none, tells the lead nothing", async () => {
	const none = repoOf();
	try {
		const h = await started();
		const [parent] = await sessionParents("claude", h.state.session, true);
		const same = repoOf(parent.qualified_id.split("#")[0]);
		try {
			await h.spawn({ prompt: "Implement parser module", description: "Same", cwd: same }, "agent-same");
			await h.spawn({ prompt: "Document the parser output", description: "None", cwd: none }, "agent-none");
			expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
		} finally { rmSync(same, { recursive: true, force: true }); }
	} finally { rmSync(none, { recursive: true, force: true }); }
});

test("a delegate bound to a ticket in the folder's project tells the lead nothing", async () => {
	const other = repoOf(), project = `tk${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: other }, "agent-ticket");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a delegate of a ticket from another project that runs in the lead's own folder tells the lead nothing", async () => {
	const other = repoOf(), project = `tl${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket" }, "agent-lead-folder");
		expect(h.agents.find(row => row.id === "agent-lead-folder")?.cwd).toBe(h.state.cwd);
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree of the lead's repo delegated a ticket from another project tells the lead nothing", async () => {
	const other = repoOf(), project = `tm${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		const [parent] = await sessionParents("claude", h.state.session, true);
		const tree = repoOf(parent.qualified_id.split("#")[0]);
		try {
			await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
			await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: tree }, "agent-lead-tree");
			expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
		} finally { rmSync(tree, { recursive: true, force: true }); }
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a ticket from one project worked in a folder of a third project still tells the lead once", async () => {
	const home = repoOf(), third = repoOf("thirdproj"), project = `tn${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], home);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: third }, "agent-third");
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("kata create --project thirdproj");
	} finally { rmSync(home, { recursive: true, force: true }); rmSync(third, { recursive: true, force: true }); }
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
	expect(issue.metadata["claude.subagent_id"]).toBeDefined();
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

const reportsOn = async (ref: string) => (await commentsOf(ref)).filter(body => body.startsWith("Report from subagent"));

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

test("a follow-up turn of a teammate whose earlier report is unknown posts its report although an older comment of its own exists", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", isTeammate: true }, "agent-unknown-finding");
	const { ref, close } = assignmentOf(tagged(spawned.prompt));
	const base = close!.replace(/ close .*$/, "");
	await h.agentCall("agent-unknown-finding", "Read");
	const own = await sh(`${base} comment ${quote(ref)} --body ${quote("An early note.")}`);
	expect(own.code, own.stderr).toBe(0);
	await h.agentTurn("agent-unknown-finding", "Idle after the note.");
	for (const record of runtime()!.bound!.records.values()) (record as DelegateRecord).finding = undefined;
	await h.turnStart("agent-unknown-finding");
	await h.agentTurn("agent-unknown-finding", "A later turn with no note of its own.");
	expect((await reportsOn(ref)).join("\n")).toContain("A later turn with no note of its own.");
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
	await eventually(async () => ([...runtime()!.bound!.records.values()][0] as DelegateRecord | undefined)?.queuedExit?.outcome, "completed");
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
	await eventually(async () => (await issueOf(h, "Implement parser module")).metadata["claude.subagent_id"], undefined);
	expect((await h.todo({ op: "view" })).result).not.toMatch(/Implement parser module \(.*\) — delegated/);
	expect(h.agents.some(row => row.id === "agent-wf-remote")).toBe(false);
	expect([...runtime()!.bound!.records.values()].every(record => describeDelegate(record).ended)).toBe(true);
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
	expect((await show(ref)).issue.metadata["claude.subagent_id"]).toBeDefined();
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
	await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true);
	expect((await show(ref)).issue.metadata["claude.subagent_id"]).toBeUndefined();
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
	expect(reports).toContain("Final words.");
});

test("a delegate's done on the full id of its own issue is refused, and the title is read once", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-full-id");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const full = (await show(ref)).issue.uid;
	const refused = await h.todo({ op: "done", task: full, message: MESSAGE, evidence: EVIDENCE }, "agent-full-id");
	expect(refused.isError).toBe(true);
	expect(refused.result).toContain("your assigned issue");
	const shows = () => h.calls.filter(call => call.argv.includes("show") && call.argv.includes(ref)).length;
	const byTitle = () => h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }, "agent-full-id");
	expect((await byTitle()).isError).toBe(true);
	// The three refusals read the issue as often as three calls that name no task do: the title is read once, not per call.
	let before = shows();
	for (const op of ["done", "drop", "block"]) expect((await h.todo({ op, task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE, reason: "x" }, "agent-full-id")).isError).toBe(true);
	const refusals = shows() - before;
	before = shows();
	for (let n = 0; n < 3; n++) await h.todo({ op: "view" }, "agent-full-id");
	expect(refusals).toBe(shows() - before);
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
	expect(reports).toContain("Final words.");
	expect(reports).toContain("xxxxxxxx");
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
	await eventually(async () => (await labelsOf(ref)).includes("needs-review"), true);
	const reports = (await reportsOn(ref)).join("\n");
	expect(reports.indexOf("Turn one words.")).toBeGreaterThanOrEqual(0);
	expect(reports.indexOf("Turn two words.")).toBeGreaterThan(reports.indexOf("Turn one words."));
}, 30_000);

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

// The engine reads `run_in_background` loosely (a model may send "true"), and a foreground call can be moved to the background (timeout, Ctrl+B, a queued message): the
// result's own `backgroundTaskId` is what says the command runs, whatever the input looked like.
for (const [name, input] of [
	["a string flag", { command: "sleep 15", run_in_background: "true" }],
	["no flag at all (the engine moved a foreground call to the background)", { command: "sleep 15" }]
] as const) {
	test(`a background command the engine started for ${name} still holds the subagent: its turn end hands nothing back`, async () => {
		const h = await started();
		const id = `agent-bg-loose-${name.length}`;
		const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, id);
		const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
		await h.agentCall(id, "Bash", { ...input }, backgroundStarted("bg1"));
		h.agents.length = 0;
		await h.agentTurn(id, "Started sleep 15.");
		expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
		expect(await labelsOf(ref)).not.toContain("needs-review");
		expect((await commentsOf(ref)).join("\n")).not.toContain("without closing");
	}, 30_000);
}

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

test("a subagent that stopped its background command before its turn ended is not waiting", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-killed");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-killed", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("bg1"));
	await h.agentCall("agent-bg-killed", "KillShell", { shell_id: "bg1" });
	h.agents.length = 0;
	await h.agentTurn("agent-bg-killed", "Stopped it, nothing closed.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
});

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

test("a subagent with two background commands stays waiting until both are stopped, and a TaskStop of an id that is no command changes nothing", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-bg-two");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("one"));
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 16", run_in_background: true }, backgroundStarted("two"));
	await h.agentCall("agent-bg-two", "TaskStop", { task_id: "one" });
	expect([...runtime()!.backgrounded.get("agent-bg-two")!]).toEqual(["two"]);
	await h.agentCall("agent-bg-two", "TaskStop", { task_id: "some-subagent-task" });
	h.agents.length = 0;
	await h.agentTurn("agent-bg-two", "One stopped, one still running.");
	expect((await show(ref)).issue.metadata.teammate).toBe(teammate);
	expect(await labelsOf(ref)).not.toContain("needs-review");
	await h.turnStart("agent-bg-two");
	await h.agentCall("agent-bg-two", "Bash", { command: "sleep 15", run_in_background: true }, backgroundStarted("three"));
	await h.agentCall("agent-bg-two", "TaskStop", { task_id: "three" });
	await h.agentTurn("agent-bg-two", "Everything stopped, nothing closed.");
	expect((await show(ref)).issue.metadata.teammate).not.toBe(teammate);
	expect(await labelsOf(ref)).toContain("needs-review");
});

test("a cited ref with no Kata issue is context: the spawn runs untracked, the lead is told once, and a Workflow spawn is not refused", async () => {
	const h = await started();
	const missing = `${PROJECT}#zzz9`;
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
	expect((await show(ref)).issue.metadata["claude.subagent_name"]).toBe("-x scan");
});

test("a Workflow agent's issue shows its name and run, and two agents with one label get different teammates", async () => {
	const h = await started();
	const call = "toolu_wf_ident";
	const first = await h.spawn({ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 1 }, prompt: "Implement parser module", description: "Parser Scan" }, "wf-ident-1");
	const second = await h.spawn({ tool_use_id: call, workflow: { runId: "wf_1", agentIndex: 2 }, prompt: "Document the parser output", description: "Parser Scan" }, "wf-ident-2");
	const one = assignmentOf(tagged(first.prompt)), two = assignmentOf(tagged(second.prompt));
	expect(one.teammate).toMatch(/^parser-scan-[0-9a-f]{6}$/);
	expect(one.teammate).not.toBe(two.teammate);
	expect((await show(one.ref)).issue.metadata).toMatchObject({ "claude.subagent_name": "Parser Scan", "claude.workflow_run": "wf_1", "claude.workflow_agent": "1" });
	expect((await show(two.ref)).issue.metadata["claude.workflow_agent"]).toBe("2");
});

test("a spawn with no name has the id-based teammate and no identity keys, and a rollback unsets the keys", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser Scan" }, "agent-named");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	expect((await show(ref)).issue.metadata["claude.subagent_name"]).toBe("Parser Scan");
	expect((await show(ref)).issue.metadata["claude.workflow_run"]).toBeUndefined();
	await h.agentTurn("agent-named", "Nothing ran.");
	await eventually(async () => (await show(ref)).issue.metadata["claude.subagent_name"], undefined);
	const bare = await h.spawn({ prompt: "Document the parser output" }, "agent-bare");
	const { ref: bareRef, teammate } = assignmentOf(tagged(bare.prompt));
	expect(teammate).toMatch(/^[a-z0-9][a-z0-9._-]*-[0-9a-f]{6}$/);
	expect((await show(bareRef)).issue.metadata["claude.subagent_name"]).toBeUndefined();
});
