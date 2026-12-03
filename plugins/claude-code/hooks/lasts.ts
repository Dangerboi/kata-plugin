import type { EngineInterface } from "claude-code";

// `$.state.set(…, { lasts: "transcript" })` needs Claude Code 2.1.333 (2.1.332 refuses the option). Whatever the mod keeps with the transcript
// (the session origin, the record of the prompt sections the model holds) is written through this gate.
const GATE = [2, 1, 333] as const;

// The numeric major.minor.patch the version starts with (`2.1.334-dev` counts as 2.1.334); anything else is below the gate.
export function supportsLasts(version: unknown): boolean {
	const found = typeof version === "string" ? /^(\d+)\.(\d+)\.(\d+)/.exec(version) : null;
	if (!found) return false;
	for (let i = 0; i < GATE.length; i++) {
		const part = Number(found[i + 1]);
		if (part !== GATE[i]) return part > GATE[i]!;
	}
	return true;
}

// A version that cannot be read counts as below the gate. The version is fixed for the process, so it is read once; a reload
// starts a fresh module, and `forgetLastsGate` is the test seam. (The engine refuses `$` itself as an argument or a key, so no per-`$` map.)
let gate: Promise<boolean> | undefined;
export function forgetLastsGate() {
	gate = undefined;
}
export function lastsAllowed($: EngineInterface): Promise<boolean> {
	return (gate ??= $.session.version().then(read => supportsLasts(read.version), () => false));
}
