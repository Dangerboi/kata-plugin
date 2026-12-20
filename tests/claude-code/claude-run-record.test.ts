import { expect, test } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";
import { MESSAGE, unique } from "../support/kata-fixture";

// The lead's note for a close that cites a test it never ran is owed only when Claude Code starts the session empty: a `session.start` with rows is a resume or a continue, and a `session.load` says which it is.
const { host } = claudeKata("claude-run-record");

const bash = (h: ClaudeHost, command: string) => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${unique()}`, command }, async () => ({ isError: false }));
const citing = async (h: ClaudeHost) => {
	await h.todo({ op: "init", items: [`Cited test ${unique()}`] });
	await bash(h, "ls");
	await bash(h, `kata close demo#9 --done --message '${MESSAGE}' --test 'bun test'`);
	await h.idle();
	return (await h.todo({ op: "view" })).result as string;
};

test("a session that starts with no rows owes the note, a resumed one that starts with rows does not", async () => {
	const fresh = host();
	await fresh.start();
	expect(await citing(fresh)).toContain("cites test:bun test");
	const resumed = host();
	resumed.thread.push({ uuid: unique(), toolUses: [] });
	await resumed.start();
	expect(await citing(resumed)).not.toContain("cites test:");
});

test("a /clear starts a session empty and a /resume does not", async () => {
	const swap = async (input: Record<string, unknown>) => {
		const h = host();
		await h.start();
		const next = crypto.randomUUID();
		await h.fire("session.load", input, async () => { await h.end("other"); h.state.session = next; return { id: next }; });
		return citing(h);
	};
	expect(await swap({ messages: [] })).toContain("cites test:bun test");
	expect(await swap({ id: crypto.randomUUID() })).not.toContain("cites test:");
});

test("a hook that binds the session before its start hook leaves it unknown, and the start with no rows then completes it", async () => {
	const lazy = async (rows: boolean) => {
		const h = host();
		if (rows) h.thread.push({ uuid: unique(), toolUses: [] });
		await h.todo({ op: "view" });
		await h.start();
		return citing(h);
	};
	expect(await lazy(false)).toContain("cites test:bun test");
	expect(await lazy(true)).not.toContain("cites test:");
});
