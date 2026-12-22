import { expect } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";

// What the tests/claude-code/claude-delegate*.test.ts files share; the engine and Kata fixture itself is claude-fixture.ts.

export const tagged = (prompt: string) => /<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(prompt)?.[1] ?? "";

// The engine raises `agent.spawn` inside the lead's `Agent` tool call: the call's own result is what the lead reads.
export const agentCall = (h: ClaudeHost, input: Record<string, unknown>, agentId: string) => {
	const tool_use_id = `toolu_agent_${agentId}`;
	return h.fire("tool.call", { tool: "Agent", tool_use_id, ...input }, async () => {
		await h.spawn({ tool_use_id, ...input }, agentId);
		return { text: "Async agent launched successfully." };
	});
};

/** The real Kata and the helpers of one test file: call it once at the top of the file, which gets its own store and daemon. */
export function delegatesKata() {
	const fixture = claudeKata("claude-delegates");
	const { host, show, commentsOf, sessionParents } = fixture;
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
	// The subagent reports on the plan parent of `session` (the host's current one by default).
	async function planReports(h: ClaudeHost, session = h.state.session): Promise<string[]> {
		const [parent] = await sessionParents("claude", session, true);
		return ((await show(parent.qualified_id)).comments ?? []).map((c: any) => c.body as string).filter((body: string) => body.startsWith("Report from subagent"));
	}
	const reportsOn = async (ref: string) => (await commentsOf(ref)).filter(body => body.startsWith("Report from subagent"));
	return { ...fixture, itemsOf, issueOf, labelsOf, started, planReports, reportsOn };
}
