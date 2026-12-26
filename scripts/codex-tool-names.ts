/// <reference types="bun" />
// The Kata tool names in Codex's plugin: the Kata part of the two tool matchers in `hooks/hooks.json` and the writes `src/run.sh` refuses a subagent without
// Bun, both from `core/mcp.ts`. Only those parts are replaced. `bun run build:plugins` writes them, `bun run check:plugins` fails when one is stale.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MCP_TOOL_PATTERN, MCP_WRITES } from "../core/mcp";

const root = path.resolve(import.meta.dirname, "..");
const check = process.argv.includes("--check");

function replaceOnce(text: string, find: RegExp, replace: (found: string) => string, what: string): string {
	const count = text.match(find)?.length ?? 0;
	if (count !== 1) throw new Error(`Expected ${what} exactly once, found ${count}.`);
	return text.replace(find, replace);
}

const KATA_PART = /\(\?:\^\|\[\^a-z0-9\]\)kata_\(\?:[^)"]*\)\$/g;
const files: Record<string, (text: string) => string> = {
	"plugins/codex/hooks/hooks.json": text => ["PreToolUse", "PostToolUse"].reduce((out, event) => replaceOnce(out, new RegExp(`^ *"${event}": .*`, "gm"),
		line => replaceOnce(line, KATA_PART, () => MCP_TOOL_PATTERN, `the Kata part of the ${event} matcher`), `the ${event} line of hooks.json`), text),
	"plugins/codex/src/run.sh": text => replaceOnce(text, /^ *\*kata_[^|)\s]+(?:\|\*kata_[^|)\s]+)*\)/gm,
		found => `${found.slice(0, found.indexOf("*"))}${MCP_WRITES.map(verb => `*kata_${verb}`).join("|")})`, "the case of Kata writes in run.sh"),
};

// Both are generated before either is written, so one that cannot be leaves neither changed.
const stale = Object.entries(files).flatMap(([file, generate]) => {
	const current = readFileSync(path.join(root, file), "utf8"), text = generate(current);
	return current === text ? [] : [{ file, text }];
});
if (check && stale.length) throw new Error(`${stale.map(({ file }) => file).join(", ")} ${stale.length === 1 ? "is" : "are"} stale; run bun run build:plugins.`);
for (const { file, text } of stale) writeFileSync(path.join(root, file), text);
console.log(check ? "Codex's Kata tool names match core/mcp.ts." : "Wrote Codex's Kata tool names from core/mcp.ts.");
