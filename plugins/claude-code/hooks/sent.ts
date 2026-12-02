import type { EngineInterface } from "claude-code";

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

export async function sentOf($: EngineInterface): Promise<Record<string, string>> {
	return (await $.state.get(sent)).value ?? {};
}

export async function remember($: EngineInterface, texts: Record<string, string>): Promise<void> {
	await $.state.set(sent, { ...(await sentOf($)), ...Object.fromEntries(Object.entries(texts).map(([name, text]) => [name, digest(text)])) });
}

export async function forget($: EngineInterface): Promise<void> {
	await $.state.set(sent, {});
}
