// The checks a `wording` variant passes before its eval runs: it changes only text, every required rule still holds, and
// the text costs fewer tokens than the best round's (its code committed at HEAD, its tokens in its results.jsonl).
//   bun evals/wording/pregate.ts
//
// Text only: each changed file, with comments dropped and every string and template literal reduced to `""` (a template's
// `${…}` interpolations are part of its text: a change may drop or add one), must equal HEAD's copy treated the same way.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const git = (...args: string[]) => spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout;

// Code with comments removed and literal text blanked; what stays is what the change may not touch.
function skeleton(source: string): string {
	let out = "", i = 0;
	const literal = (quote: string) => {
		const start = out.length;
		i++;
		while (i < source.length && source[i] !== quote) {
			if (source[i] === "\\") i += 2;
			else if (quote === "`" && source[i] === "$" && source[i + 1] === "{") { i += 2; code("}"); i++; }
			else i++;
		}
		i++;
		out = `${out.slice(0, start)}""`;
	};
	function code(until?: string) {
		let depth = 0;
		while (i < source.length) {
			const ch = source[i];
			if (until && ch === until && depth === 0) return;
			if (ch === "{") depth++;
			if (ch === "}") depth--;
			if (ch === "/" && source[i + 1] === "/") { while (i < source.length && source[i] !== "\n") i++; continue; }
			if (ch === "/" && source[i + 1] === "*") { i = source.indexOf("*/", i + 2) + 2; continue; }
			if (ch === "\"" || ch === "'" || ch === "`") { literal(ch); continue; }
			out += ch; i++;
		}
	}
	code();
	return out.replace(/\s+/g, " ");
}

const failures: string[] = [];
// Every changed TypeScript file but the copies vendor-core generates (they follow core/, which is checked). A deleted or new file is no text change.
const GENERATED = "// Generated from core/";
const changed = git("diff", "--name-only", "HEAD").split("\n").filter(f => f.endsWith(".ts") && !(existsSync(path.join(root, f)) && readFileSync(path.join(root, f), "utf8").startsWith(GENERATED)));
for (const file of changed) {
	if (!existsSync(path.join(root, file))) { failures.push(`${file} is deleted`); continue; }
	const before = skeleton(git("show", `HEAD:${file}`)), after = skeleton(readFileSync(path.join(root, file), "utf8"));
	if (before !== after) failures.push(`${file} changes code, not only text`);
}
for (const file of git("ls-files", "--others", "--exclude-standard").split("\n").filter(f => f.endsWith(".ts"))) failures.push(`${file} is a new file`);
// The rules check and the measure read the plugin copies, so they are rebuilt from core/ first.
spawnSync("bun", ["scripts/vendor-core.ts"], { cwd: root });
const rules = spawnSync("bun", ["scripts/check-rules.ts"], { cwd: root, encoding: "utf8" });
if (rules.status !== 0) failures.push(`check:rules failed:\n${rules.stderr}`);
const now = Number(/METRIC session_tokens=(\d+)/.exec(spawnSync("bun", ["scripts/measure-wording.ts"], { cwd: root, encoding: "utf8" }).stdout)?.[1]);
const flow = path.join(root, ".omp/ratchet/wording");
const bestVariant: string = JSON.parse(readFileSync(path.join(flow, "_state.json"), "utf8")).best.variant;
const best = Number(JSON.parse(readFileSync(path.join(flow, bestVariant, "results.jsonl"), "utf8").split("\n")[0]).wording_tokens);
if (!(now < best)) failures.push(`wording_tokens ${now} is not below the best round's (${bestVariant}) ${best}`);
console.log(`files: ${changed.join(", ") || "none"}; wording_tokens ${best} -> ${now} (${(100 * (now - best) / best).toFixed(2)}%)`);
for (const f of failures) console.error(`FAIL ${f}`);
process.exit(failures.length ? 1 : 0);
