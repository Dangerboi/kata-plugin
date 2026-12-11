import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import path from "node:path";
import { createSidecar, type Init } from "../plugins/hermes/sidecar/sidecar";
import { fixture } from "./hermes-fixtures";
import { poll, realKata, unique } from "./kata-fixture";

// The Hermes sidecar against a real Kata, fed the kwargs Hermes 1.0.2 passed its hooks (tests/fixtures/hermes), with fresh ids.
const PROJECT = "hermestest";
const { kata, cwd, scratch, issue } = realKata({ prefix: "hermes", author: "hermes-builder", project: PROJECT, adopt: true });
const CONTRACT = "Use kata for requested changes";
const extra = { cwd, surface: "local" as const };

function sidecar(init: Partial<Init> = {}, dataDir = mkdtempSync(path.join(scratch, "data-"))) {
	const s = createSidecar({ pid: process.pid, dataDir, options: {}, kataHooks: { contract: false, attention: false }, ...init });
	return { ...s, dataDir, send: (type: string, data: Record<string, unknown>) => s.handle(type, data, extra) };
}
type Sidecar = ReturnType<typeof sidecar>;

// A lead session's ids and the payloads of its hooks.
function lead(s: Sidecar, id = `local-${unique()}-${crypto.randomUUID()}`) {
	const ids = { session_id: id, task_id: id };
	return {
		id,
		prompt: async () => ((await s.send("pre_llm_call", fixture("todo", "pre_llm_call", 0, ids))) as { context?: string } | null)?.context ?? "",
		tool: (overrides: Record<string, unknown>) => s.send("transform_tool_result", fixture("terminal", "transform_tool_result", 0, { ...ids, ...overrides })) as Promise<string | null>,
		end: () => s.send("on_session_end", fixture("todo", "on_session_end", 0, ids)),
		child: async (index: number) => {
			const child = `child-${unique()}`, sub = `sa-${index}-${crypto.randomUUID().slice(0, 8)}`;
			await s.send("subagent_start", fixture("delegate-joined", "subagent_start", 0, { parent_session_id: id, child_session_id: child, child_subagent_id: sub }));
			return {
				prompt: async () => ((await s.send("pre_llm_call", fixture("delegate-joined", "pre_llm_call", 1, { session_id: child, task_id: sub, parent_session_id: id }))) as { context?: string } | null)?.context ?? "",
			};
		},
	};
}
const count = (text: string, part: string) => text.split(part).length - 1;

test("the lead's first prompt carries the contract once, and none when Kata's hook supplies it", async () => {
	const own = lead(sidecar());
	const first = await own.prompt();
	expect(count(first, CONTRACT)).toBe(1);
	expect(count(await own.prompt(), CONTRACT)).toBe(0);
	expect(count(await lead(sidecar({ kataHooks: { contract: true, attention: false } })).prompt(), CONTRACT)).toBe(0);
});

test("a child's prompt carries its assignment, neither the contract nor the lead's plan", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes parent")}`;
	const s = sidecar(), l = lead(s);
	expect(await l.prompt()).toContain("Current plan");
	const child = await l.child(0);
	const text = await child.prompt();
	expect(text).not.toContain(CONTRACT);
	expect(text).not.toContain("Current plan");
	expect(text).toContain("Kata");
});

test("an unchanged plan goes to the lead once over ten turns", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes plan")}`;
	const l = lead(sidecar());
	let plans = 0;
	for (let turn = 0; turn < 10; turn++) plans += count(await l.prompt(), "Current plan");
	expect(plans).toBe(1);
});

test("an inbox request reaches the lead once: on a tool result mid-turn, not again at the next prompt", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = address;
	process.env.KATA_INBOX_POLL_SECONDS = "1";
	const l = lead(sidecar());
	await l.prompt();
	const ref = `${PROJECT}#${await issue("Hermes inbox")}`;
	await kata(["notify", ref, "--to", address, "--message", "hermes-ping-5521", "--json"]);
	const carried = (await poll(() => l.tool({}), result => !!result?.includes("hermes-ping-5521"), 10_000)) ?? "";
	expect(carried).toContain("hermes-ping-5521");
	expect(carried.startsWith(`{"output": "hi"`)).toBe(true);
	expect(await l.prompt()).not.toContain("hermes-ping-5521");
});

test("a compaction makes the next prompt carry the contract again, even when Kata's hook supplies it, on the same root", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes compaction")}`;
	const s = sidecar({ kataHooks: { contract: true, attention: false } }), l = lead(s);
	expect(await l.prompt()).toContain("Current plan");
	const renamed = `local-${unique()}-renamed`;
	await s.send("post_compaction", { session_id: renamed, old_session_id: l.id });
	const next = lead(s, renamed);
	const text = await next.prompt();
	expect(count(text, CONTRACT)).toBe(1);
	expect(text).toContain("Current plan");
	expect(count(await next.prompt(), CONTRACT)).toBe(0);
});

test("a sidecar started again on the same data takes the session back without repeating what it told", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes restart")}`;
	const first = sidecar();
	const l = lead(first);
	const told = await l.prompt();
	expect(count(told, CONTRACT)).toBe(1);
	expect(told).toContain("Current plan");
	await first.drain();
	const again = lead(sidecar({}, first.dataDir), l.id);
	const text = await again.prompt();
	expect(text).not.toContain(CONTRACT);
	expect(text).not.toContain("Current plan");
});

test("a session ends once, and one that never ran here is not started just to be ended", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	const files = () => readdirSync(s.dataDir).filter(name => name !== "routes.json").sort();
	await s.send("on_session_finalize", { session_id: l.id, platform: "cli", reason: "new" });
	const after = files();
	expect(after).toHaveLength(1);
	await s.send("on_session_reset", { session_id: l.id });
	await s.send("on_session_finalize", { session_id: `local-${unique()}-never` });
	expect(files()).toEqual(after);
	expect(existsSync(path.join(s.dataDir, after[0]))).toBe(true);
});
