// Generated from core/cited-tests.ts; edit there.
// The test commands a done close cites as evidence, read from the call that makes it: a shell `kata close` (`--test`, `--evidence test:`) or Kata's MCP close tool.
import { ranTexts } from "./actor-record";
import { mcpVerb } from "./mcp";
import { shellOptions, type KataShell } from "./shell";
import { isRecord } from "./status";

export type CitedTests = { ref: string; tests: string[]; before: string[] };
type Call = { shell: { command: string } } | { mcp: { tool: string; input: unknown } };

const DONE_REASONS = new Set(["done"]);
// A value the shell expands (a variable, a substitution) says nothing of the command it will be.
const written = (value: string) => !!value && !/[$`]/.test(value);

// Each done close in the call with the test commands it cites. `before`: the commands the shell ran before the close in the same command line, which count as run.
export function citedTests(shell: Pick<KataShell, "commands">, call: Call, cwd?: string): CitedTests[] {
	if ("mcp" in call) {
		const { tool, input } = call.mcp;
		if (mcpVerb(tool) !== "close" || !isRecord(input) || typeof input.ref !== "string" || input.dry_run === true || !DONE_REASONS.has(String(input.reason))) return [];
		const tests = (Array.isArray(input.evidence) ? input.evidence : []).flatMap(item => isRecord(item) && item.type === "test" && typeof item.command === "string" && written(item.command) ? [item.command] : []);
		return tests.length ? [{ ref: input.ref, tests, before: [] }] : [];
	}
	const { command } = call.shell;
	return shell.commands(command, cwd).flatMap(invocation => {
		const parsed = shellOptions(invocation.words), [kind, ref] = parsed.args;
		const on = (flag: string) => parsed.options.has(flag) && parsed.value(flag) !== "false";
		if (kind !== "close" || !ref || on("--dry") || !(on("--done") || DONE_REASONS.has(parsed.value("--reason") ?? ""))) return [];
		const valueOf = (flag: string) => (parsed.occurrences.get(flag) ?? []).map(pair => pair[1]?.value ?? pair[0].value.slice(flag.length + 1));
		const tests = [...valueOf("--test"), ...valueOf("--evidence").filter(value => value.startsWith("test:")).map(value => value.slice("test:".length))].filter(written);
		return tests.length ? [{ ref, tests, before: ranTexts(command, invocation.executable.start) }] : [];
	});
}
