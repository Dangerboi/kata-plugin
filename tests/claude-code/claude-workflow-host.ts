import { claudeKata, KEYS, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, eventually, EVIDENCE, MESSAGE } from "../support/kata-fixture";

// What the tests/claude-code/claude-workflow*.test.ts files share; the engine and Kata fixture itself is claude-fixture.ts.

export const launch = (h: ClaudeHost, script: string, call = `toolu_wf_${crypto.randomUUID()}`) =>
	h.fire("tool.call", { tool: "Workflow", tool_use_id: call, script }, () => ({ result: { status: "async_launched", taskId: "task_1", runId: "wf_1", workflowName: "research" }, text: "launched" }));

export const spawnOf = (h: ClaudeHost, run: string, index: number, prompt: string, id: string) =>
	h.spawn({ tool_use_id: `toolu_${run}`, workflow: { runId: run, agentIndex: index }, prompt, description: "" }, id);

export const ran = async (h: ClaudeHost, id: string) => {
	await h.agentCall(id, "Read");
	await h.agentTurn(id, "Done reading.");
};

export const tagged = (prompt: string) => /<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(prompt)?.[1] ?? "";

export const view = async (h: ClaudeHost) => (await h.todo({ op: "view" })).result as string;

// The agents of one Workflow run that name one item: the first holds it, each further one works a child issue of its own.
export const refOfPrompt = (prompt: string) => assignmentOf(tagged(prompt)).ref;

// An item held by its first agent and shared with a second: the agent's own close is refused for the second's open child.
export async function sharedItem(h: ClaudeHost, run: string) {
	const first = await spawnOf(h, run, 1, "Implement parser module", `${run}-1`);
	const second = await spawnOf(h, run, 2, "Implement parser module", `${run}-2`);
	await ran(h, `${run}-2`);
	await h.agentCall(`${run}-1`, "Read");
	return { holder: `${run}-1`, item: refOfPrompt(first.prompt), child: refOfPrompt(second.prompt) };
}

// Everything the lead is told over its next three todo results.
export const toldOver = async (h: ClaudeHost) => (await view(h)) + (await view(h)) + (await view(h));

// Workflow agents tracked by default: an agent whose prompt names nothing gets an item from its label, which the plugin settles.
// The agent starts before its item is made: the queued work is waited for, so a test finds the item. A test that holds Kata spawns with `h.spawn`.
export const labelled = async (h: ClaudeHost, run: string, index: number, description: string, id: string, prompt = "Look around and report.", call = `toolu_${run}`) => {
	const spawned = await h.spawn({ tool_use_id: call, workflow: { runId: run, agentIndex: index }, prompt, description }, id);
	await h.idle();
	return spawned;
};

/** The real Kata and the helpers of one test file: call it once at the top of the file, which gets its own store and daemon. */
export function workflowKata() {
	const fixture = claudeKata("claude-workflow");
	const { host, show, text, sh, sessionParents } = fixture;
	async function started(items = ["Implement parser module", "Document the parser output"]) {
		const h = host();
		await h.start();
		await h.todo({ op: "init", items });
		return h;
	}
	const itemsOf = async (h: ClaudeHost) => {
		const [parent] = await sessionParents("claude", h.state.session, true);
		return (await show(parent.short_id)).children as any[];
	};
	const closeDone = (ref: string) => text(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0]]);
	// The agent's own shell: the call runs the command the hook let through, against the test's Kata.
	const shell = (h: ClaudeHost, id: string, command: string) => h.agentCall(id, "Bash", { command }, async e => {
		if (e.deny !== undefined) return e;
		const out = await sh(e.command);
		return { ...e, result: { stdout: out.stdout + out.stderr, exitCode: out.code }, isError: out.code !== 0 };
	});
	const agentClose = (h: ClaudeHost, id: string, ref: string, comment: string) =>
		shell(h, id, `kata close ${ref} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}" --comment "${comment}"`);
	const labelsOf = async (ref: string) => ((await show(ref)).labels ?? []).map((label: any) => label.label);
	const handedBack = (item: string) => eventually(async () => (await show(item)).issue.metadata[KEYS.subagent], undefined);
	const landed = async (h: ClaudeHost, item: string) => { await h.todo({ op: "view" }); await eventually(async () => (await show(item)).issue.status, "closed"); };
	const finishAndHandBack = async (h: ClaudeHost, holder: string, item: string) => { await h.agentTurn(holder, "Finished the parser."); await handedBack(item); };
	const itemOfLabel = async (h: ClaudeHost, title: string) => (await itemsOf(h)).find(c => c.title === title);
	return { ...fixture, started, itemsOf, closeDone, shell, agentClose, labelsOf, handedBack, landed, finishAndHandBack, itemOfLabel };
}
