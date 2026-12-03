import type { EngineInterface } from "claude-code";
import { lastsAllowed } from "./lasts";

// The id of the session that last bound a plan, kept in the transcript (`lasts: "transcript"`): a resume or a fork of the
// session brings it back, so a `claude --resume <id> --fork-session` process, which Claude Code gives no source id, can tell
// which session it forks. Both `lasts` and the reference are written out in each `$.state` call, as in plan.ts: the engine's
// module check reads them from the source and refuses a module that spells them any other way.

// The session this process's transcript says it was forked from, or the session's own id; undefined below the gate or when none was kept.
export async function originOf($: EngineInterface): Promise<string | undefined> {
	if (!(await lastsAllowed($))) return undefined;
	const { value } = await $.state.get({ plugin: "kata-cc", key: "origin" });
	return typeof value === "string" && value ? value : undefined;
}

// Written after each bind. A later write without `lasts` would stop the value coming back, so this is the only one.
export async function rememberOrigin($: EngineInterface, id: string): Promise<void> {
	if (await lastsAllowed($)) await $.state.set({ plugin: "kata-cc", key: "origin" }, id, { lasts: "transcript" });
}
