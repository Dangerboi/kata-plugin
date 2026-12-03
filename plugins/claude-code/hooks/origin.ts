import type { EngineInterface } from "claude-code";

// The id of the session that last bound a plan, kept in the transcript (`lasts: "transcript"`): a resume or a fork of the
// session brings it back, so a `claude --resume <id> --fork-session` process, which Claude Code gives no source id, can tell
// which session it forks. Both `lasts` and the reference are written out in each `$.state` call, as in plan.ts: the engine's
// module check reads them from the source and refuses a module that spells them any other way.

// `lasts` needs Claude Code 2.1.333 (2.1.332 refuses the option).
const GATE = [2, 1, 333] as const;

// The numeric major.minor.patch the version starts with (`2.1.334-dev` counts as 2.1.334); anything else is below the gate.
export function forkable(version: unknown): boolean {
	const found = typeof version === "string" ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null;
	if (!found) return false;
	for (let i = 0; i < GATE.length; i++) {
		const part = Number(found[i + 1]);
		if (part !== GATE[i]) return part > GATE[i]!;
	}
	return true;
}

// A version that cannot be read counts as below the gate. The version is fixed for the process, so it is read once; a reload
// starts a fresh module, and `forgetGate` is the test seam. (The engine refuses `$` itself as an argument or a key, so no per-`$` map.)
let gate: Promise<boolean> | undefined;
export function forgetGate() {
	gate = undefined;
}
export function gated($: EngineInterface): Promise<boolean> {
	return (gate ??= $.session.version().then(read => forkable(read.version), () => false));
}

// The session this process's transcript says it was forked from, or the session's own id; undefined below the gate or when none was kept.
export async function originOf($: EngineInterface): Promise<string | undefined> {
	if (!(await gated($))) return undefined;
	const { value } = await $.state.get({ plugin: "kata-cc", key: "origin" });
	return typeof value === "string" && value ? value : undefined;
}

// Written after each bind. A later write without `lasts` would stop the value coming back, so this is the only one.
export async function rememberOrigin($: EngineInterface, id: string): Promise<void> {
	if (await gated($)) await $.state.set({ plugin: "kata-cc", key: "origin" }, id, { lasts: "transcript" });
}
