// The weighted session total of `bun run measure:wording` for the text as it is now. A subprocess: it must read the plugin copies after vendor-core rewrote them.
import { spawnSync } from "node:child_process";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");

/** The `METRIC session_tokens=` line of measure-wording; NaN when the measure failed (its stderr is `error`). */
export function sessionTokens(): { tokens: number; error: string } {
	const run = spawnSync("bun", ["scripts/measure-wording.ts"], { cwd: root, encoding: "utf8" });
	return { tokens: Number(/METRIC session_tokens=(\d+)/.exec(run.stdout)?.[1]), error: run.stderr };
}
