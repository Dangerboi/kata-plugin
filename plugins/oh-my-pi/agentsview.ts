// Generated from core/agentsview.ts; edit there.
import { LIMITS } from "./limits";
import type { Exec } from "./platform";

// AgentsView session labels: `agentsview session label <archive id> kata=<project>#<short_id>` links a session to the issues it works.
// It runs from the process's own folder, never a plan's: a folder that is gone must not read as `agentsview` missing.
// Best-effort and never awaited: a label never delays a tool result, a prompt or a settle, and its outcome is only debug-logged.
export const LABEL_KEY = "kata";
// AgentsView refuses a label over this many bytes, so one is never run.
const LABEL_MAX_BYTES = 200;

export interface Labels {
	// Asks that the AgentsView session `archiveId` be labelled with `ref` (a qualified `<project>#<short_id>`). A session and label asked
	// for before, whatever came of it, are not run again in this process; nothing is run for a bare ref, an off switch or after
	// `agentsview` turned out to be missing.
	request(archiveId: string | undefined, ref: string | undefined): void;
}

export function createLabels(deps: { run: Exec; enabled(): boolean; debug(error: unknown): void; cwd(): string }): Labels {
	const asked = new Set<string>();
	let missing = false;
	return {
		request(archiveId, ref) {
			if (missing || !archiveId?.trim() || !ref || !/^[^#\s]+#\S+$/.test(ref) || !deps.enabled()) return;
			const label = `${LABEL_KEY}=${ref}`;
			if (new TextEncoder().encode(label).length > LABEL_MAX_BYTES) return;
			const key = `${archiveId}\0${label}`;
			if (asked.has(key)) return;
			asked.add(key);
			void (async () => deps.run("agentsview", ["session", "label", archiveId, label], { cwd: deps.cwd(), timeout: LIMITS.agentsviewLabelMs }))().then(
				result => { if (result.code !== 0 || result.killed) deps.debug(`agentsview session label ${archiveId} ${label}: ${result.killed ? "timed out" : `exit ${result.code}`} ${result.stderr?.trim() ?? ""}`); },
				error => {
					if ((error as { code?: unknown })?.code === "ENOENT") missing = true;
					deps.debug(`agentsview session label ${archiveId} ${label}: ${String((error as Error)?.message ?? error)}`);
				},
			);
		},
	};
}
