import type { EngineInterface } from "claude-code";
import type { Ledger, Told } from "../core/session-ledger";

// What the model already holds of each prompt section is the core's ledger (`core/session-ledger.ts`). This keeps its sections in the session's `$.state`
// so a plugin reload keeps them. The plugin's name is spelled out as in plan.ts.
const sent = { plugin: "kata-cc", key: "sent" } as const;

export type Held = { value: Told | undefined; version: number };

export async function sentOf($: EngineInterface): Promise<Held> {
	const { value, version } = await $.state.get(sent);
	return { value, version };
}

// Written only while the record still stands at the version `held` was read at: a compaction that cleared it meanwhile makes the write miss,
// so the sections it carried are sent again.
export async function remember($: EngineInterface, held: Held, ledger: Ledger): Promise<void> {
	await write($, ledger.exportTold(), held.version);
}

export async function forget($: EngineInterface): Promise<void> {
	await write($, {});
}

// The record lasts with the transcript, so a rewind puts back the record that matched that point of the conversation: what the
// model holds is what the transcript holds. A later write without `lasts` would stop that, so every write of this value goes
// through here. Both `lasts` and the reference are written out in each `$.state` call, as in origin.ts.
async function write($: EngineInterface, value: Told, ifVersion?: number): Promise<void> {
	await $.state.set({ plugin: "kata-cc", key: "sent" }, value, { ...(ifVersion === undefined ? {} : { ifVersion }), lasts: "transcript" });
}
