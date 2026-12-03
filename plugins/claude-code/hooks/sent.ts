import type { EngineInterface } from "claude-code";
import { lastsAllowed } from "./lasts";

// What the model already holds of each prompt section (its tag name), as a hash of the section's text, in the session's `$.state`
// so a plugin reload keeps it. The plugin's name is spelled out as in plan.ts.
const sent = { plugin: "kata-cc", key: "sent" } as const;

// cyrb53: enough to tell one section text from another.
export function digest(text: string): string {
	let a = 0xdeadbeef, b = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);
		a = Math.imul(a ^ code, 2654435761);
		b = Math.imul(b ^ code, 1597334677);
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
	return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

export type Held = { value: Record<string, string>; version: number };

export async function sentOf($: EngineInterface): Promise<Held> {
	const { value, version } = await $.state.get(sent);
	return { value: value ?? {}, version };
}

// Written only while the record still stands at the version `held` was read at: a compaction that cleared it meanwhile makes
// the write miss, so the sections it carried are sent again.
export async function remember($: EngineInterface, held: Held, texts: Record<string, string>): Promise<void> {
	const digests = Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, digest(text)]));
	await write($, { ...held.value, ...digests }, held.version);
}

export async function forget($: EngineInterface): Promise<void> {
	await write($, {});
}

// The record lasts with the transcript where the engine allows it (`lasts` needs 2.1.333; see lasts.ts), so a rewind puts back the record
// that matched that point of the conversation: what the model holds is what the transcript holds. A later write without `lasts` would stop
// that, so every write of this value goes through here. Below the gate the record is the process's, as it always was.
// Both `lasts` and the reference are written out in each `$.state` call, as in origin.ts.
async function write($: EngineInterface, value: Record<string, string>, ifVersion?: number): Promise<void> {
	if (await lastsAllowed($)) await $.state.set({ plugin: "kata-cc", key: "sent" }, value, { ...(ifVersion === undefined ? {} : { ifVersion }), lasts: "transcript" });
	else await $.state.set(sent, value, ifVersion === undefined ? undefined : { ifVersion });
}
