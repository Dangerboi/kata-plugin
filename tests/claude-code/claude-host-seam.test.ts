import { expect, test } from "bun:test";
import { CORE_ENV } from "../../core/platform";
import { readEnv } from "../../plugins/claude-code/src/settings";

test("the Claude Code adapter asks its host for every variable the core reads", async () => {
	const asked: string[] = [];
	await readEnv({ env: { get: async (name: string) => { asked.push(name); return undefined; } } } as any);
	expect(CORE_ENV.length).toBeGreaterThan(0);
	for (const name of CORE_ENV) expect(asked).toContain(name);
});
