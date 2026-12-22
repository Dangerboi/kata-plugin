import { expect } from "bun:test";
import { claudeKata, type ClaudeHost } from "./claude-fixture";
import { MESSAGE } from "../support/kata-fixture";

// The fixture and helpers the tests/claude-code/claude-todo*.test.ts files share.
export const bash = (h: ClaudeHost, command: string, engine: (e: any) => any = e => e) => h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command }, engine);

// `claude --resume <source> --fork-session`: a new process under a new id, over the values the source's transcript kept. It raises
// no `session.load`; its first hook binds it.
export const originWrites = (h: ClaudeHost) => h.writes.filter(w => w.key === "origin");

export const viewOf = async (h: ClaudeHost) => (await h.todo({ op: "view" })).result as string;

// A refused done lists what the lead's shell ran that it could have cited.
export const ran = (h: ClaudeHost, command: string, output = "ok", extra: Record<string, unknown> = {}, engine?: (e: any) => any) =>
	h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${crypto.randomUUID()}`, command, ...extra }, engine ?? (() => ({ result: output })));

export const bareDone = (h: ClaudeHost, task: string) => h.todo({ op: "done", task, message: MESSAGE, evidence: [] });

export const SEEN = "Kata: seen since this task started: ";

// A block that cites a PR parks the task on it; a later session start closes it once gh says the PR merged.
export const PR = "https://github.com/o/r/pull/9";

const ghAnswer = (stdout: string) => ({ exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false });

// A gh that answers `gh pr view <url> --json state` from `states` (a url's state, open by default); every other call goes to Kata.
export function fakeGh(states: Record<string, string>) {
	const asked: string[] = [];
	return {
		asked,
		before: async (argv: string[]) => {
			if (argv[0] !== "gh") return undefined;
			expect(argv.slice(1, 3)).toEqual(["pr", "view"]);
			expect(argv.slice(4)).toEqual(["--json", "state"]);
			asked.push(argv[3]);
			return ghAnswer(JSON.stringify({ state: states[argv[3]] ?? "OPEN" }));
		}
	};
}

export const running = (type: string) => ({ id: "bg1", type, status: "running", description: "work" });

export function claudeTodo() {
	const fixture = claudeKata("claude-todo");
	const { show, sessionParents, sh } = fixture;

	const parentOf = async (id: string) => (await sessionParents("claude", id, true))[0];

	const childrenOf = async (parent: any) => (await show(parent.short_id)).children as any[];

	// What the engine's Bash does with a command once the hook has seen it: the shell runs it and the result goes back.
	const runs = (command: string) => async () => ({ isError: (await sh(command)).code !== 0 });

	const childNamed = async (h: ClaudeHost, title: string) => (await childrenOf(await parentOf(h.state.session))).find(c => c.title === title);

	return { ...fixture, parentOf, childrenOf, runs, childNamed };
}
