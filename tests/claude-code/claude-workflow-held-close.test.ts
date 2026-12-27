import { expect, test } from "bun:test";
import { KEYS, PROJECT, type ClaudeHost } from "./claude-fixture";
import { eventually, EVIDENCE, holdKata, MESSAGE } from "../support/kata-fixture";
import { testKataMeets } from "../support/kata-version";
import { workflowKata, launch, spawnOf, ran, view, refOfPrompt, sharedItem, toldOver } from "./claude-workflow-host";

// An agent's own close of a Workflow item whose child issues are open, against a real Kata: what is held, and how the plugin makes it.
const { host, show, text, issue, commentsOf, started, itemsOf, closeDone, shell, agentClose, labelsOf, handedBack, landed, finishAndHandBack } = workflowKata();

test("the first agent's own done on an item whose children are open is held, raises no flag, and is made with its words once the children close", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_o", 1, "Implement parser module", "wf-o1");
	const second = await spawnOf(h, "wf_o", 2, "Implement parser module", "wf-o2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	const agent = (await show(item)).issue.metadata.teammate;
	await ran(h, "wf-o2");
	await h.agentCall("wf-o1", "Read");
	const closed = await agentClose(h, "wf-o1", item, "Parser written by the first agent.");
	expect(closed.deny).toContain(`Your close of ${item} is held: 1 child issue of this run is still open as far as the plugin knows (${child})`);
	expect(closed.deny).toContain("The plugin will run your close as written once it closes; do not close");
	expect((await show(item)).issue.status).toBe("open");
	await h.agentTurn("wf-o1", "Finished the parser.");
	await handedBack(item);
	const handed = await show(item);
	expect(handed.issue.status).toBe("open");
	expect(handed.issue.metadata["work.attention"]).not.toBe("needs-human");
	expect(await labelsOf(item)).not.toContain("needs-review");
	const told = (await view(h)).split("\n").filter(line => line.includes(`tried to close ${item}, but`));
	expect(told).toHaveLength(1);
	expect(await view(h)).not.toContain(`tried to close ${item}, but`);
	await closeDone(child);
	await h.todo({ op: "view" });
	await h.idle();
	expect((await show(item)).issue.status).toBe("closed");
	expect((await show(item)).issue.closed_reason).toBe("done");
	// The close, made later by the lead's process, is still the agent's.
	expect((await show(item)).comments.find((c: { body: string; teammate?: string }) => c.body.includes("Parser written by the first agent."))?.teammate).toBe(agent);
});

test("an agent's command with more in it than the close, and a dry run, hold nothing", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_nh");
	const chained = await shell(h, holder, `false && kata close ${item} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}"`);
	const dry = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}" --dry`);
	for (const result of [chained, dry]) { expect(result.deny).toBeUndefined(); expect(result.isError).toBe(true); }
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	expect((await show(item)).issue.status).toBe("open");
});

test("an agent's close of an item whose children its agents have closed runs untouched", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_cl", 1, "Implement parser module", "wf_cl-1");
	const second = await spawnOf(h, "wf_cl", 2, "Implement parser module", "wf_cl-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await h.agentCall("wf_cl-2", "Read");
	expect((await agentClose(h, "wf_cl-2", child, "Child done.")).deny).toBeUndefined();
	await h.agentTurn("wf_cl-2", "Finished the child.");
	await h.agentCall("wf_cl-1", "Read");
	const closed = await agentClose(h, "wf_cl-1", item, "Parser written by the first agent.");
	expect(closed.deny).toBeUndefined();
	expect(closed.isError).toBeFalsy();
	expect((await show(item)).issue.status).toBe("closed");
});

test("an agent's Kata MCP close with the children open is denied before it runs, held, and made once they close", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_mc");
	const input = { ref: item, reason: "done", message: MESSAGE, evidence: [{ type: "test", command: "bun test fixture" }] };
	const closed = await h.agentCall(holder, "mcp__kata__kata_close", input);
	expect(closed.deny).toContain(`Your close of ${item} is held`);
	expect(closed.deny).toContain(child);
	expect((await show(item)).issue.status).toBe("open");
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

for (const [cited, run, evidence, held] of [["a file is", "wf_mf", { type: "file", file: { source: "docs", path: "restore.md" } }, true], ["a confirmed claim is", "wf_mq", { type: "confirmed", comment: "c:the parser works" }, true], ["a refuted claim is not", "wf_mr", { type: "refuted", comment: "c:the parser works" }, false]] as const) {
	test(`an agent's Kata MCP close citing ${cited} held with the children open`, async () => {
		const h = await started();
		const { holder, item } = await sharedItem(h, run);
		const closed = await h.agentCall(holder, "mcp__kata__kata_close", { ref: item, reason: "done", message: MESSAGE, evidence: [evidence] });
		if (held) expect(closed.deny).toContain(`Your close of ${item} is held`);
		else expect(closed.deny ?? "").not.toContain("is held");
	});
}

test("a held MCP close citing a file runs with that file in its evidence once the children close", async () => {
	const closes: string[][] = [];
	const h = host({ before: async argv => argv.includes("close") && argv.includes("file:docs:restore.md") ? (closes.push([...argv]), { exitCode: 0, stdout: "", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
	const { holder, item, child } = await sharedItem(h, "wf_mfl");
	const closed = await h.agentCall(holder, "mcp__kata__kata_close", { ref: item, reason: "done", message: MESSAGE, evidence: [{ type: "file", file: { source: "docs", path: "restore.md" } }] });
	expect(closed.deny).toContain(`Your close of ${item} is held`);
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	await h.todo({ op: "view" });
	await eventually(async () => closes.length, 1);
	expect(closes[0]).toEqual(expect.arrayContaining(["close", item, "--evidence", "file:docs:restore.md"]));
});

test("a resume of the agent whose close is held keeps the hold, and its second exit raises no flag", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_rs");
	await agentClose(h, holder, item, "Parser written by the first agent.");
	await finishAndHandBack(h, holder, item);
	await h.turnStart(holder);
	await h.agentCall(holder, "Read");
	await h.agentTurn(holder, "Looked again, nothing more to do.");
	await h.idle();
	expect((await show(item)).issue.metadata[KEYS.subagent]).toBeUndefined();
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
});

// The real close the plugin makes once the children close: the host's own Kata calls are watched, and the close that carries `--docbank` is answered as a success without running it (the isolated store has no Docbank).
for (const docbank of [["--docbank", "/reports/parser.pdf"], ["--docbank=/reports/parser.pdf"]]) {
	test(`an agent's close with ${docbank[0]!.includes("=") ? "--docbank=<path>" : "--docbank <path>"} is held and made as written, without the revision guard and the key Kata refuses beside it`, async () => {
		const closes: string[][] = [];
		const h = host({ before: async argv => argv.includes("close") && argv.some(arg => arg.startsWith("--docbank")) ? (closes.push([...argv]), { exitCode: 0, stdout: "", stderr: "", isStdoutTruncated: false, isStderrTruncated: false }) : undefined });
		await h.start();
		await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
		const { holder, item, child } = await sharedItem(h, "wf_db");
		const held = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" ${docbank.join(" ")}`);
		expect(held.deny).toContain(`Your close of ${item} is held`);
		await finishAndHandBack(h, holder, item);
		await closeDone(child);
		await h.todo({ op: "view" });
		await eventually(async () => closes.length, 1);
		expect(closes[0]).toEqual(expect.arrayContaining(["close", item, "--done", "--message", MESSAGE, ...docbank]));
		expect(closes[0]).not.toContain("--if-match");
		expect(closes[0]).not.toContain("--idempotency-key");
	});
}

// `--file` evidence exists from Kata 0.27.0.
test.skipIf(!testKataMeets("0.27.0"))("a held close Kata then refuses for another reason (a file Kata cannot read) is surfaced once with Kata's message, and the item stays open", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_be");
	const held = await shell(h, holder, `kata close ${item} --done --message "${MESSAGE}" --file "nosuch:a.md"`);
	expect(held.deny).toContain(`Your close of ${item} is held`);
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	for (let i = 0; i < 4; i++) await view(h);
	const bodies = (await commentsOf(item)).filter(body => body.includes(`gave up closing ${item}`));
	expect(bodies).toHaveLength(1);
	expect(bodies[0]).toMatch(/evidence/i);
	expect((await show(item)).issue.status).toBe("open");
	expect(await labelsOf(item)).toContain("needs-review");
});

test("an agent's close is denied at once while the core's queue is busy, and the hold is recorded when the queue frees", async () => {
	const gate = holdKata();
	let armed = false;
	const h = host({ before: (argv, init) => armed ? gate.before(argv, init) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module", "Document the parser output"] });
	const { holder, item, child } = await sharedItem(h, "wf_bq");
	armed = true;
	const busy = h.todo({ op: "view" });
	await gate.entered;
	armed = false;
	// The close is answered while the queue still holds the view: the gate is released only after.
	const closed = await agentClose(h, holder, item, "Parser written by the first agent.");
	expect(closed.deny).toContain("is held");
	expect((await show(item)).issue.status).toBe("open");
	gate.release();
	await busy;
	await finishAndHandBack(h, holder, item);
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
}, 20_000);

test("an agent whose first tool is the denied close keeps the hold: its exit is no idle one", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_fu", 1, "Implement parser module", "wf_fu-1");
	const second = await spawnOf(h, "wf_fu", 2, "Implement parser module", "wf_fu-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await ran(h, "wf_fu-2");
	expect((await agentClose(h, "wf_fu-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_fu-1", item);
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	expect(await toldOver(h)).not.toContain("was dropped");
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("an agent cut off after its close was held keeps the hold: the close lands once the children close and nothing is flagged", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_ab");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await h.agentTurn(holder, "", { isAborted: true });
	await handedBack(item);
	expect(await labelsOf(item)).not.toContain("needs-review");
	await closeDone(child);
	await landed(h, item);
	expect((await show(item)).issue.closed_reason).toBe("done");
});

test("a phase done goes past an item whose close is held for its children, closes the rest and says so", async () => {
	const h = await started(["First step", "Implement parser module", "Third step", "Fourth step"]);
	const { holder, item } = await sharedItem(h, "wf_ph");
	await finishAndHandBack(h, holder, item);
	const result = JSON.stringify(await h.todo({ op: "done", phase: "Tasks", message: MESSAGE, evidence: EVIDENCE }));
	expect(result).toContain("is held");
	expect(result).toContain("Fourth step");
	expect((await show(item)).issue.status).toBe("open");
	const siblings = (await show((await show(item)).parent.qualified_id)).children.filter((c: any) => c.title !== "Implement parser module");
	expect(siblings.map((c: any) => c.status)).toEqual(["closed", "closed", "closed"]);
});

// The plan's line for the item with `title`.
const planLine = async (h: ClaudeHost, title: string) => (await view(h)).split("\n").find(line => line.startsWith("  [") && line.includes(title)) ?? "";
const stopLine = async (h: ClaudeHost, title: string) => String((await h.stop())?.block ?? "").split("\n").find(line => line.includes(title)) ?? "";

test("a held close whose child's agent ended without closing it is named on the item's plan line and in the Stop reminder, once no agent of the run works", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_st", 1, "Implement parser module", "wf_st-1");
	const second = await spawnOf(h, "wf_st", 2, "Implement parser module", "wf_st-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await h.agentCall("wf_st-2", "Read");
	await h.agentCall("wf_st-1", "Read");
	expect((await agentClose(h, "wf_st-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_st-1", item);
	// The child's agent still works: nothing is said yet.
	expect(await planLine(h, "Implement parser module")).not.toContain("close held");
	await h.agentTurn("wf_st-2", "I could not finish: the API key is missing.");
	await h.idle();
	for (const line of [await planLine(h, "Implement parser module"), await stopLine(h, "Implement parser module")]) {
		expect(line).toContain(`close held for ${child}`);
		expect(line).toContain("block this item");
	}
	await closeDone(child);
	await landed(h, item);
	expect(await planLine(h, "Implement parser module")).not.toContain("close held");
});

test("a stalled held close stays in the Stop reminder although its pending item waits on an open task", async () => {
	const h = await started(["First step", "Implement parser module"]);
	const { holder, item, child } = await sharedItem(h, "wf_bk");
	expect((await agentClose(h, holder, item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, holder, item);
	const first = (await itemsOf(h)).find(c => c.title === "First step")!.qualified_id;
	await text(["edit", item, "--blocked-by", first]);
	expect((await show(item)).issue.metadata["todo.status"]).not.toBe("in_progress");
	expect(await stopLine(h, "Implement parser module")).toContain(`close held for ${child}`);
});

test("the run's end names the stalled child, after a cut-off child agent, instead of asking to mark the item", async () => {
	const h = await started();
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_end");
	const first = await spawnOf(h, "wf_1", 1, "Implement parser module", "wf_end-1");
	const second = await spawnOf(h, "wf_1", 2, "Implement parser module", "wf_end-2");
	const item = refOfPrompt(first.prompt), child = refOfPrompt(second.prompt);
	await h.agentCall("wf_end-2", "Read");
	await h.agentTurn("wf_end-2", "", { isAborted: true });
	await h.agentCall("wf_end-1", "Read");
	expect((await agentClose(h, "wf_end-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_end-1", item);
	// The run is still in flight to the host: an agent may follow.
	expect(await planLine(h, "Implement parser module")).not.toContain("close held");
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	expect(told).toContain(`close of ${item} is still held for ${child}`);
	expect(told).not.toContain("mark each done");
});

// A Workflow agent that ran a tool and ended without closing its issue.
const gaveUp = async (h: ClaudeHost, id: string) => {
	await h.agentCall(id, "Read");
	await h.agentTurn(id, "I could not finish: the API key is missing.");
};

test("with two stalled children, the one the lead closes is no longer named", async () => {
	const h = await started();
	const first = await spawnOf(h, "wf_two", 1, "Implement parser module", "wf_two-1");
	const second = await spawnOf(h, "wf_two", 2, "Implement parser module", "wf_two-2");
	const third = await spawnOf(h, "wf_two", 3, "Implement parser module", "wf_two-3");
	const item = refOfPrompt(first.prompt), closed = refOfPrompt(second.prompt), open = refOfPrompt(third.prompt);
	await h.agentCall("wf_two-1", "Read");
	expect((await agentClose(h, "wf_two-1", item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_two-1", item);
	await gaveUp(h, "wf_two-2");
	await gaveUp(h, "wf_two-3");
	await h.idle();
	await closeDone(closed);
	for (const line of [await planLine(h, "Implement parser module"), await stopLine(h, "Implement parser module")]) {
		expect(line).toContain(`close held for ${open}`);
		expect(line).not.toContain(closed);
	}
});

test("a ticket item's stalled hold gets the held line at the run's end, and no mark asked for", async () => {
	const ref = `${PROJECT}#${await issue("Parser ticket")}`, row = `${ref}: build the parser`;
	const h = await started([row]);
	expect((await h.todo({ op: "start", task: row })).isError).toBeUndefined();
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_tk");
	const first = await spawnOf(h, "wf_1", 1, row, "wf_tk-1");
	const second = await spawnOf(h, "wf_1", 2, row, "wf_tk-2");
	const child = refOfPrompt(second.prompt);
	await gaveUp(h, "wf_tk-2");
	await h.agentCall("wf_tk-1", "Read");
	expect((await agentClose(h, "wf_tk-1", refOfPrompt(first.prompt), "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, "wf_tk-1", ref);
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	expect(told).toContain(`is still held for ${child}`);
	expect(told).not.toContain("mark each done");
});

test("a second Workflow that waits on the item neither hides its stalled hold nor ends asking for a mark", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_old");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(JSON.stringify(await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }))).toContain("is held");
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_second");
	expect(await planLine(h, "Implement parser module")).toContain(`close held for ${child}`);
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	expect(told).toContain(`close of ${item} is still held for ${child}`);
	expect(told).not.toContain("mark each done");
	expect(await stopLine(h, "Implement parser module")).toContain(`close held for ${child}`);
});

test("while the todo tool is gone, the stalled hold's mark asks for no todo operation", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_gone");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(JSON.stringify(await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }))).toContain("is held");
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_gone");
	await view(h);
	h.thread.push({ role: "user", text: "", toolUses: [], uuid: "row-gone", toolResults: [{ tool_use_id: "toolu_gone", isError: true, text: "<tool_use_error>Error: No such tool available: todo. todo is still listed for this conversation, but nothing in this session provides it right now.</tool_use_error>" }] });
	const line = await stopLine(h, "Implement parser module");
	expect(line).toContain(`close held for ${child}`);
	expect(line).not.toContain("block this item");
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	expect(told).toContain(`is still held for ${child}`);
	expect(told).not.toContain("to take it up");
});

test("the lead's held done on an item whose child's agent gave up names the child", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_ld");
	await finishAndHandBack(h, holder, item);
	expect(JSON.stringify(await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }))).toContain("is held");
	expect(await planLine(h, "Implement parser module")).toContain(`close held for ${child}`);
	expect(await stopLine(h, "Implement parser module")).toContain(`close held for ${child}`);
});

test("a stalled hold names every child still open, the one no agent made too", async () => {
	const h = await started();
	const { holder, item, child } = await sharedItem(h, "wf_all");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(JSON.stringify(await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }))).toContain("is held");
	await text(["create", "Follow-up sub-issue", "--parent", item]);
	const extra = (await show(item)).children.find((c: { title: string }) => c.title === "Follow-up sub-issue").qualified_id;
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_all");
	const line = await planLine(h, "Implement parser module");
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	for (const said of [told, line]) {
		expect(said).toContain(child);
		expect(said).toContain(extra);
	}
});

for (const status of ["completed", "failed"]) test(`a ${status} run's end asks for no mark while a held item's last agent has not settled`, async () => {
	const h = await started();
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_late");
	const first = await spawnOf(h, "wf_1", 1, "Implement parser module", `wf_late-${status}-1`);
	await spawnOf(h, "wf_1", 2, "Implement parser module", `wf_late-${status}-2`);
	const item = refOfPrompt(first.prompt);
	await h.agentCall(`wf_late-${status}-2`, "Read");
	await h.agentCall(`wf_late-${status}-1`, "Read");
	expect((await agentClose(h, `wf_late-${status}-1`, item, "Parser written by the first agent.")).deny).toContain("is held");
	await finishAndHandBack(h, `wf_late-${status}-1`, item);
	const told = JSON.stringify(await h.prompt(`<task-notification><task-id>task_1</task-id><status>${status}</status></task-notification>`, "task-notification"));
	expect(told).not.toContain("mark each done");
	expect(told.includes("review the failure")).toBe(status === "failed");
});

test("a hold is not stalled while an agent still works one of its open children", async () => {
	const h = await started();
	const { holder, item } = await sharedItem(h, "wf_busy");
	await finishAndHandBack(h, holder, item);
	await h.todo({ op: "start", task: "Implement parser module" });
	expect(JSON.stringify(await h.todo({ op: "done", task: "Implement parser module", message: MESSAGE, evidence: EVIDENCE }))).toContain("is held");
	await text(["create", "Sub-issue an agent works", "--parent", item]);
	const extra = (await show(item)).children.find((c: { title: string }) => c.title === "Sub-issue an agent works").qualified_id;
	await h.spawn({ prompt: `task: ${extra}`, description: "" }, "agent-extra");
	await h.agentCall("agent-extra", "Read");
	expect((await show(extra)).issue.metadata[KEYS.subagent]).toBeDefined();
	await launch(h, 'export const meta = { name: "research" }', "toolu_st_busy");
	const line = await planLine(h, "Implement parser module");
	const told = JSON.stringify(await h.prompt("<task-notification><task-id>task_1</task-id><status>completed</status></task-notification>", "task-notification"));
	expect(line).not.toContain("close held for");
	expect(told).not.toContain("is still held for");
});
