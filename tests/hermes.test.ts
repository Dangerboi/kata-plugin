import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { createSidecar, SIDECAR_LIMITS, type Extra, type Init } from "../plugins/hermes/sidecar/sidecar";
import { fixture } from "./hermes-fixtures";
import { poll, realKata, unique } from "./kata-fixture";

// The Hermes sidecar against a real Kata, fed the kwargs Hermes 1.0.2 passed its hooks (tests/fixtures/hermes), with fresh ids.
const PROJECT = "hermestest";
const { kata, cwd, scratch, issue } = realKata({ prefix: "hermes", author: "hermes-builder", project: PROJECT, adopt: true });
const CONTRACT = "Use kata for requested changes";
const LOCAL: Extra = { cwd, surface: "local" };

function sidecar(init: Partial<Init> = {}, dataDir = mkdtempSync(path.join(scratch, "data-")), extra: Extra = LOCAL) {
	const s = createSidecar({ pid: process.pid, dataDir, options: {}, kataHooks: { contract: false, attention: false }, ...init });
	// The roots it saved, by file, and one root's saved state.
	const files = () => readdirSync(dataDir).filter(name => name.endsWith(".json") && name !== "routes.json").sort();
	const saved = (file: string) => JSON.parse(readFileSync(path.join(dataDir, file), "utf8"));
	return { ...s, dataDir, files, saved, send: (type: string, data: Record<string, unknown>) => s.handle(type, data, extra) };
}
type Sidecar = ReturnType<typeof sidecar>;

// A lead session's ids and the payloads of its hooks.
function lead(s: Sidecar, id = `local-${unique()}-${crypto.randomUUID()}`) {
	const ids = { session_id: id, task_id: id };
	return {
		id,
		prompt: async () => ((await s.send("pre_llm_call", fixture("todo", "pre_llm_call", 0, ids))) as { context?: string } | null)?.context ?? "",
		tool: (overrides: Record<string, unknown> = {}) => s.send("transform_tool_result", fixture("terminal", "transform_tool_result", 0, { ...ids, ...overrides })) as Promise<string | null>,
		// What the shim sends for a tool whose result the sidecar does not read: who ran it, nothing else.
		read: () => s.send("transform_tool_result", { ...ids, tool_name: "read_file" }) as Promise<string | null>,
		finalize: () => s.send("on_session_finalize", fixture("write", "on_session_finalize", 0, { session_id: id })),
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

test("an inbox request reaches the lead once: as the line added to a tool's result mid-turn, not again at the next prompt", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = address;
	process.env.KATA_INBOX_POLL_SECONDS = "1";
	const l = lead(sidecar());
	await l.prompt();
	const ref = `${PROJECT}#${await issue("Hermes inbox")}`;
	await kata(["notify", ref, "--to", address, "--message", "hermes-ping-5521", "--json"]);
	// The line comes back alone: the shim adds it after the tool's own result, which a read_file never sends.
	const added = (await poll(() => l.read(), result => !!result?.includes("hermes-ping-5521"), 10_000)) ?? "";
	expect(added.startsWith("<kata_inbox>")).toBe(true);
	expect(await l.tool()).toBeNull();
	expect(await l.prompt()).not.toContain("hermes-ping-5521");
});

test("a compaction that renames the session keeps its root: the next prompt carries the contract again, and the end under the new id ends it", async () => {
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
	expect(await s.send("command", { session_id: renamed, args: "status" })).toContain(process.env.KATA_REF);
	expect(s.files()).toHaveLength(1);
	await next.finalize();
	expect(s.files()).toHaveLength(1);
	expect(s.saved(s.files()[0]).ended).toBe(true);
});

test("a prompt answered after the shim stopped waiting marks nothing as told: the next prompt carries it", async () => {
	const l = lead(sidecar());
	const wait = SIDECAR_LIMITS.promptWaitMs;
	SIDECAR_LIMITS.promptWaitMs = -1;
	try { expect(await l.prompt()).toBe(""); }
	finally { SIDECAR_LIMITS.promptWaitMs = wait; }
	expect(count(await l.prompt(), CONTRACT)).toBe(1);
});

test("a lead's shell `kata claim` that succeeds makes the issue the plan's parent", async () => {
	const ref = `${PROJECT}#${await issue("Hermes claimed")}`;
	const l = lead(sidecar());
	await l.prompt();
	await kata(["claim", ref, "--json"]);
	await l.tool({ args: { command: `kata claim ${ref}` }, result: JSON.stringify({ output: "claimed", exit_code: 0, error: null }) });
	expect(await poll(() => l.prompt(), text => text.includes(`Kata parent ${ref}`), 8_000)).toContain(`Kata parent ${ref}`);
});

test("a cron run's turn end and a finite run's exit each end their session", async () => {
	const cron = sidecar(), c = lead(cron, `cron_job${unique()}_20261211`);
	await c.prompt();
	await c.end();
	expect(cron.saved(cron.files()[0]).ended).toBe(true);
	const oneshot = sidecar({}, undefined, { ...LOCAL, oneshot: true }), o = lead(oneshot);
	await o.prompt();
	await o.end();
	expect(oneshot.saved(oneshot.files()[0]).ended).toBe(false);
	await oneshot.drain();
	expect(oneshot.saved(oneshot.files()[0]).ended).toBe(true);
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

test("a child still running after its lead's session ended is left alone, and the lead's next prompt resumes the session", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	const child = await l.child(0), late = await l.child(1);
	// One event waits behind the end, one comes after it: neither runs on the ended session.
	const end = l.finalize(), waiting = late.prompt();
	await end;
	expect(await waiting).toBe("");
	const after = s.files();
	expect(await child.prompt()).toBe("");
	expect(await s.send("command", { session_id: l.id, args: "status" })).toBe("This session's Kata work has ended; its next prompt resumes it.");
	expect(s.files()).toEqual(after);
	expect(s.saved(after[0]).ended).toBe(true);
	// The lead's prompt after its end (the ended root has left memory by then) resumes it.
	const later = sidecar(), n = lead(later);
	await n.prompt();
	await n.finalize();
	await n.prompt();
	expect(await later.send("command", { session_id: n.id, args: "status" })).not.toContain("has ended");
	expect(later.saved(later.files()[0]).ended).toBe(false);
	// An end with an event queued behind it still leaves memory: with its file gone, the session loads as new, not as ended.
	const busy = sidecar(), b = lead(busy);
	await b.prompt();
	await Promise.all([b.finalize(), b.tool()]);
	rmSync(path.join(busy.dataDir, busy.files()[0]));
	expect(await busy.send("command", { session_id: b.id, args: "status" })).not.toContain("has ended");
	// The lead's prompt queued behind its own end resumes it.
	const ending = sidecar(), m = lead(ending);
	await m.prompt();
	const ended = m.finalize(), resumed = m.prompt(), asked = ending.send("command", { session_id: m.id, args: "status" });
	await ended;
	await resumed;
	// An event queued behind the resuming prompt runs on the resumed session.
	expect(await asked).toContain("Kata");
	expect(await asked).not.toContain("has ended");
	expect(ending.saved(ending.files()[0]).ended).toBe(false);
});

test("a tool result the shim cannot extend takes no inbox line; the next one that it can extend carries it", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = address;
	process.env.KATA_INBOX_POLL_SECONDS = "1";
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await kata(["notify", `${PROJECT}#${await issue("Hermes appends")}`, "--to", address, "--message", "hermes-ping-7713", "--json"]);
	const blocked = () => s.send("transform_tool_result", { session_id: l.id, task_id: l.id, tool_name: "read_file", appends: false });
	// Long enough for an inbox read to land, had these calls started one.
	for (let i = 0; i < 15; i++) { expect(await blocked()).toBeNull(); await new Promise(resolve => setTimeout(resolve, 200)); }
	expect(await poll(() => l.read(), result => !!result?.includes("hermes-ping-7713"), 10_000)).toContain("hermes-ping-7713");
});

test("the sidecar process ends a one-shot run's session when Hermes closes its stdin", async () => {
	const dataDir = mkdtempSync(path.join(scratch, "data-")), id = `local-${unique()}-z`;
	const node = spawn("node", [path.join(import.meta.dir, "../plugins/hermes/sidecar.mjs")], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = [
		{ id: 0, type: "hello", data: { pid: process.pid, dataDir, options: {}, kataHooks: { contract: false, attention: false } }, cwd, surface: "local" },
		{ id: 1, type: "pre_llm_call", data: fixture("todo", "pre_llm_call", 0, { session_id: id, task_id: id }), cwd, surface: "local", oneshot: true },
	];
	try {
		node.stdin.end(lines.map(line => JSON.stringify(line)).join("\n") + "\n");
		await new Promise(resolve => node.on("close", resolve));
	} finally { node.kill(); }
	expect(JSON.parse(readFileSync(path.join(dataDir, `${id}.json`), "utf8")).ended).toBe(true);
}, 30_000);

// A read-only folder stops writes only for a user other than root, and not on Windows.
test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an end its root's file missed is written by the next event that reaches the root (a reset), or at the latest by the drain", async () => {
	for (const next of ["event", "drain"] as const) {
		const s = sidecar(), l = lead(s);
		await l.prompt();
		const [file] = s.files();
		chmodSync(s.dataDir, 0o500);
		try { await l.finalize(); }
		finally { chmodSync(s.dataDir, 0o700); }
		expect(s.saved(file).ended).toBe(false);
		if (next === "event") await s.send("on_session_reset", { session_id: l.id });
		else await s.drain();
		expect(s.saved(file).ended).toBe(true);
	}
});

test("a session that never ran here is not started just to be ended", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.finalize();
	const after = s.files();
	expect(after).toHaveLength(1);
	// The CLI's /new resets with the new session's id, which never ran.
	await s.send("on_session_reset", { session_id: `local-${unique()}-new` });
	await lead(s, `local-${unique()}-never`).finalize();
	expect(s.files()).toEqual(after);
});
