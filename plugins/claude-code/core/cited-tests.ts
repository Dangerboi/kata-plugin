// Generated from core/cited-tests.ts; edit there.
// The test commands a done close cites as evidence, read from the call that makes it: a shell `kata close` (`--test`, `--evidence test:`), Kata's MCP close tool or a `todo done`'s `evidence`.
import { mcpVerb } from "./mcp";
import { isDryRun, shellOptions, type KataShell } from "./shell";
import { isRecord } from "./status";

export type CitedTests = { ref: string; tests: string[] };
type Call = { shell: { command: string } } | { mcp: { tool: string; input: unknown } };

// A value the shell expands (a variable, a substitution) says nothing of the command it will be.
const written = (value: string) => !!value && !/[$`]/.test(value);

const TEST = "test:";

// The tests a `todo done`'s evidence cites for the issue it closed. The shell expands none of these values.
export function citedEvidence(ref: string, evidence: readonly string[] = []): CitedTests[] {
	const tests = evidence.map(value => value.trim()).flatMap(value => value.startsWith(TEST) && value.slice(TEST.length).trim() ? [value.slice(TEST.length).trim()] : []);
	return tests.length ? [{ ref, tests }] : [];
}

// Each done close in the call with the test commands it cites. A shell close counts only when the command's own exit proves it ran (last in its chain, or only `&&` after it).
export function citedTests(shell: Pick<KataShell, "commands">, call: Call, cwd?: string): CitedTests[] {
	if ("mcp" in call) {
		const { tool, input } = call.mcp;
		if (mcpVerb(tool) !== "close" || !isRecord(input) || typeof input.ref !== "string" || input.dry_run === true || input.reason !== "done") return [];
		const tests = (Array.isArray(input.evidence) ? input.evidence : []).flatMap(item => isRecord(item) && item.type === "test" && typeof item.command === "string" && written(item.command) ? [item.command] : []);
		return tests.length ? [{ ref: input.ref, tests }] : [];
	}
	return shell.commands(call.shell.command, cwd).flatMap(invocation => {
		if (!invocation.proven) return [];
		const parsed = shellOptions(invocation.words), [kind, ref] = parsed.args;
		const on = (flag: string) => parsed.options.has(flag) && parsed.value(flag) !== "false";
		if (kind !== "close" || !ref || isDryRun(parsed) || !(on("--done") || parsed.value("--reason") === "done")) return [];
		const valueOf = (flag: string) => (parsed.occurrences.get(flag) ?? []).map(pair => pair[1]?.value ?? pair[0].value.slice(flag.length + 1));
		const tests = [...valueOf("--test"), ...valueOf("--evidence").filter(value => value.startsWith(TEST)).map(value => value.slice(TEST.length))].filter(written);
		return tests.length ? [{ ref, tests }] : [];
	});
}
