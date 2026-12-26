import { expect, spyOn, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createSidecar, type Extra, type Init } from "../../plugins/hermes/src/sidecar";
import { fixture, hermesTodo, type TodoItem } from "./hermes-fixtures";
import { EVIDENCE, MESSAGE, poll, realKata, unique } from "../support/kata-fixture";
import { daemonUnavailable, internalFailure } from "../support/kata-errors";
import { kataWrapper } from "../support/kata-wrapper";
import { LIMITS } from "../../plugins/hermes/core/limits";
import { nodePlatform } from "../../plugins/hermes/core/node-host";
import { testKataMeets } from "../support/kata-version";

// The Hermes sidecar against a real Kata, fed the kwargs Hermes 1.0.2 passed its hooks (tests/hermes/fixtures), with fresh ids.
const PROJECT = "hermestest";
const { kata, show, cwd, scratch, issue, sessionParents, events } = realKata({ prefix: "hermes", author: "hermes-builder", project: PROJECT, adopt: true });
// A phrase the contract holds once in every supported Kata.
const CONTRACT = "distinctive words";
const LOCAL: Extra = { cwd, surface: "local" };

function sidecar(init: Partial<Init> = {}, dataDir = mkdtempSync(path.join(scratch, "data-")), extra: Extra = LOCAL) {
	const s = createSidecar({ pid: process.pid, start: "hermes-start", dataDir, options: {}, kataHooks: { contract: false, attention: false }, ...init });
	// The roots it saved, by file.
	const files = () => readdirSync(dataDir).filter(name => name.endsWith(".json") && name !== "routes.json").sort();
	// `surface`: the surface the next events report (a child's own context is no kanban worker's, nor a cron run's).
	// `wait`: the seconds the shim waits for the answers the next events ask for.
	return { ...s, dataDir, files, send: (type: string, data: Record<string, unknown>) => s.handle(type, data, extra), surface: (surface: Extra["surface"]) => { extra = { ...extra, surface }; }, wait: (waitMs: number | undefined) => { extra = { ...extra, waitMs }; } };
}
type Sidecar = ReturnType<typeof sidecar>;

// A lead session's ids and the payloads of its hooks.
function lead(s: Sidecar, id = `local-${unique()}-${crypto.randomUUID()}`) {
	const ids = { session_id: id, task_id: id };
	return {
		id,
		// `first`: Hermes's own `is_first_turn`, false for a session it resumes.
		prompt: async (first = true) => ((await s.send("pre_llm_call", fixture("todo", "pre_llm_call", 0, { ...ids, is_first_turn: first }))) as { context?: string } | null)?.context ?? "",
		tool: (overrides: Record<string, unknown> = {}) => s.send("transform_tool_result", fixture("terminal", "transform_tool_result", 0, { ...ids, ...overrides })) as Promise<string | null>,
		// What the shim sends for a tool whose result the sidecar does not read: who ran it, nothing else.
		read: () => s.send("transform_tool_result", { ...ids, tool_name: "read_file" }) as Promise<string | null>,
		finalize: () => s.send("on_session_finalize", fixture("write", "on_session_finalize", 0, { session_id: id })),
		end: (reply?: string) => s.send("on_session_end", fixture("todo", "on_session_end", 0, { ...ids, ...(reply && { assistant_response: reply }) })),
		command: (args: string) => s.send("command", { session_id: id, args }) as Promise<string>,
		child: async (index: number) => {
			const child = `child-${unique()}`, sub = `sa-${index}-${crypto.randomUUID().slice(0, 8)}`;
			const childIds = { session_id: child, task_id: sub };
			await s.send("subagent_start", fixture("delegate-joined", "subagent_start", 0, { parent_session_id: id, child_session_id: child, child_subagent_id: sub }));
			return {
				sub,
				session: child,
				prompt: async () => ((await s.send("pre_llm_call", fixture("delegate-joined", "pre_llm_call", 1, { ...childIds, parent_session_id: id }))) as { context?: string } | null)?.context ?? "",
				todo: todoOf(s, childIds),
				shell: shellOf(s, childIds),
				pre: (tool_name: string, args: Record<string, unknown>) => s.send("pre_tool_call", fixture("delegate-joined", "pre_tool_call", 0, { ...childIds, tool_name, args })) as Promise<Answer>,
				stop: (status = "completed", summary = "Done.") => s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: id, child_session_id: child, child_status: status, child_summary: summary })),
			};
		},
		todo: todoOf(s, ids),
		shell: shellOf(s, ids),
		// A delegate_task call: its check, then (unless blocked) its result, with the children `between` starts in between.
		delegate: async (args: Record<string, unknown>, between: () => Promise<unknown> = async () => {}) => {
			const call = `call_${unique()}`;
			const pre = await s.send("pre_tool_call", fixture("delegate-joined", "pre_tool_call", 0, { ...ids, tool_call_id: call, args })) as Answer;
			if (pre) return pre;
			await between();
			await s.send("transform_tool_result", fixture("delegate-joined", "transform_tool_result", 0, { ...ids, tool_call_id: call, args }, kw => kw.tool_name === "delegate_task"));
			return null;
		},
	};
}
type Answer = { action: string; message?: string; args?: Record<string, unknown> } | null;

// A todo_list call of one session as Hermes runs it: the check, then (unless blocked) the list Hermes keeps, as its result.
function todoOf(s: Sidecar, ids: { session_id: string; task_id: string }) {
	let items: TodoItem[] = [], revision = 0;
	return async (args: Record<string, unknown>): Promise<{ blocked?: string; result?: string | null }> => {
		const pre = await s.send("pre_tool_call", fixture("todo", "pre_tool_call", 0, { ...ids, args })) as Answer;
		if (pre?.action === "block") return { blocked: pre.message };
		const next = hermesTodo(items, args);
		if (JSON.stringify(next) !== JSON.stringify(items)) revision++;
		items = next;
		const result = JSON.stringify({ todos: items, revision, summary: {} });
		return { result: await s.send("transform_tool_result", fixture("todo", "transform_tool_result", 0, { ...ids, args, result })) as string | null };
	};
}

// A terminal call as Hermes runs it: the check, the command as the check left it, run here, then its result.
function shellOf(s: Sidecar, ids: { session_id: string; task_id: string }) {
	return async (command: string): Promise<{ blocked?: string; routed: string; code: number | null; notice?: string | null }> => {
		const pre = await s.send("pre_tool_call", fixture("terminal", "pre_tool_call", 0, { ...ids, args: { command } })) as Answer;
		if (pre?.action === "block") return { blocked: pre.message, routed: command, code: null };
		const routed = pre?.action === "modify" ? String(pre.args!.command) : command;
		const run = spawnSync("sh", ["-c", routed], { cwd, encoding: "utf8", env: process.env });
		const result = JSON.stringify({ output: `${run.stdout}${run.stderr}`, exit_code: run.status, error: null });
		const notice = await s.send("transform_tool_result", fixture("terminal", "transform_tool_result", 0, { ...ids, args: { command }, result })) as string | null;
		return { routed, code: run.status, notice };
	};
}
const closeWith = (ref: string) => `kata close ${ref} --done --message '${MESSAGE}' --test '${EVIDENCE[0].slice("test:".length)}'`;
async function planOf(lead: string): Promise<any[]> {
	const [parent] = await sessionParents("hermes", lead);
	return parent ? (await show(parent.short_id)).children : [];
}
const refOf = (issue: any) => `${PROJECT}#${issue.short_id}`;
const count = (text: string, part: string) => text.split(part).length - 1;
// Whether a session's Kata work has ended, as `/kata status` says it.
const hasEnded = async (s: Sidecar, id: string) => ((await s.send("command", { session_id: id, args: "status" })) as string).includes("has ended");
// A sidecar of its own over the data an earlier one left: what a restarted Hermes sees of a session.
const restarted = (s: Sidecar) => sidecar({}, s.dataDir);

test("the lead's first prompt carries the contract once, and none when Kata's hook supplies it", async () => {
	const own = lead(sidecar());
	const first = await own.prompt();
	expect(count(first, CONTRACT)).toBe(1);
	expect(count(await own.prompt(), CONTRACT)).toBe(0);
	expect(count(await lead(sidecar({ kataHooks: { contract: true, attention: false }, hookCwd: cwd })).prompt(), CONTRACT)).toBe(0);
	// Kata's hook runs in Hermes's folder and gives the contract only inside a Kata workspace, any one.
	expect(count(await lead(sidecar({ kataHooks: { contract: true, attention: false }, hookCwd: scratch })).prompt(), CONTRACT)).toBe(1);
	const other = mkdtempSync(path.join(scratch, "other-"));
	writeFileSync(path.join(other, ".kata.toml"), 'project = "other"\n');
	expect(count(await lead(sidecar({ kataHooks: { contract: true, attention: false }, hookCwd: other })).prompt(), CONTRACT)).toBe(0);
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
	process.env.KATA_INBOX_POLL_SECONDS = "0";
	const s = sidecar(), l = lead(s);
	await l.prompt();
	const ref = `${PROJECT}#${await issue("Hermes inbox")}`;
	await kata(["notify", ref, "--to", address, "--message", "hermes-ping-5521", "--json"]);
	// The first result starts the read; once it has finished, the next result carries the line, alone: the shim adds it after the tool's own result, which a read_file never sends.
	await l.read();
	await s.drain();
	const added = (await l.read()) ?? "";
	expect(added.startsWith("<kata_inbox>")).toBe(true);
	expect(await l.tool()).toBeNull();
	expect(await l.prompt()).not.toContain("hermes-ping-5521");
});

test("a compaction that renames the session keeps its root: the next prompt carries the contract again, and the end under the new id ends it", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes compaction")}`;
	const s = sidecar({ kataHooks: { contract: true, attention: false }, hookCwd: cwd }), l = lead(s);
	expect(await l.prompt()).toContain("Current plan");
	const renamed = `local-${unique()}-renamed`;
	await s.send("post_compaction", { session_id: renamed, old_session_id: l.id });
	const next = lead(s, renamed);
	const text = await next.prompt();
	expect(count(text, CONTRACT)).toBe(1);
	expect(text).toContain("Current plan");
	expect(count(await next.prompt(), CONTRACT)).toBe(0);
	expect(await s.send("command", { session_id: renamed, args: "status" })).toContain(process.env.KATA_REF);
	await next.finalize();
	expect(await hasEnded(s, renamed)).toBe(true);
	expect(await hasEnded(s, l.id)).toBe(true);
});

test("a prompt answered after the shim stopped waiting marks nothing as told: the next prompt carries it", async () => {
	const s = sidecar(), l = lead(s);
	s.wait(0);
	expect(await l.prompt()).toBe("");
	s.wait(undefined);
	expect(count(await l.prompt(), CONTRACT)).toBe(1);
});

test("a lead's shell `kata claim` that succeeds makes the issue the plan's parent", async () => {
	const ref = `${PROJECT}#${await issue("Hermes claimed")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await kata(["claim", ref, "--json"]);
	await l.tool({ args: { command: `kata claim ${ref}` }, result: JSON.stringify({ output: "claimed", exit_code: 0, error: null }) });
	await s.drain();
	expect(await l.prompt()).toContain(`Kata parent ${ref}`);
});

test("a cron run's turn end and a finite run's exit each end their session", async () => {
	const cron = sidecar({}, undefined, { ...LOCAL, surface: "cron" }), c = lead(cron, `cron_job${unique()}_20261211`);
	await c.prompt();
	await c.end();
	expect(await hasEnded(cron, c.id)).toBe(true);
	const oneshot = sidecar({}, undefined, { ...LOCAL, oneshot: true }), o = lead(oneshot);
	await o.prompt();
	await o.end();
	expect(await hasEnded(oneshot, o.id)).toBe(false);
	await oneshot.drain();
	expect(await hasEnded(restarted(oneshot), o.id)).toBe(true);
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
	expect(await child.prompt()).toBe("");
	expect(await s.send("command", { session_id: l.id, args: "status" })).toBe("This session's Kata work has ended; its next prompt resumes it.");
	// The lead's prompt after its end (the ended root has left memory by then) resumes it.
	const later = sidecar(), n = lead(later);
	await n.prompt();
	await n.finalize();
	await n.prompt();
	expect(await hasEnded(later, n.id)).toBe(false);
	// A tool event queued behind an end does not take the session up again.
	const busy = sidecar(), b = lead(busy);
	await b.prompt();
	await Promise.all([b.finalize(), b.tool()]);
	expect(await hasEnded(busy, b.id)).toBe(true);
	// The lead's prompt queued behind its own end resumes it.
	const ending = sidecar(), m = lead(ending);
	await m.prompt();
	const ended = m.finalize(), resumed = m.prompt(), asked = ending.send("command", { session_id: m.id, args: "status" });
	await ended;
	await resumed;
	// An event queued behind the resuming prompt runs on the resumed session.
	expect(await asked).toContain("Kata");
	expect(await asked).not.toContain("has ended");
	expect(await hasEnded(restarted(ending), m.id)).toBe(false);
});

test("a withdrawn request is announced once, at the prompt, and the same request sent again reaches the lead", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = address;
	const s = sidecar(), l = lead(s);
	const ref = `${PROJECT}#${await issue("Hermes withdrawal")}`;
	const notify = () => kata(["notify", ref, "--to", address, "--message", "hermes-hold-3318", "--json"]);
	await notify();
	expect(await l.prompt()).toContain("hermes-hold-3318");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
	expect(count(await l.prompt(false), "empty now")).toBe(1);
	expect((await l.tool()) ?? "").not.toContain("empty now");
	expect(await l.prompt(false)).not.toContain("empty now");
	await notify();
	expect(await l.prompt(false)).toContain("hermes-hold-3318");
});

test("a session resumed with another inbox address, or none, is not told its request was withdrawn or replaced", async () => {
	for (const other of ["hermes-builder", `hermes-builder/other-${unique()}`]) {
		const address = `hermes-builder/lead-${unique()}`;
		process.env.KATA_INBOX_USER = address;
		const first = sidecar(), l = lead(first);
		const ref = `${PROJECT}#${await issue("Hermes moved inbox")}`;
		await kata(["notify", ref, "--to", address, "--message", "hermes-hold-9902", "--json"]);
		expect(await l.prompt()).toContain("hermes-hold-9902");
		if (other.includes("/")) await kata(["notify", ref, "--to", other, "--message", "hermes-there-9903", "--json"]);
		process.env.KATA_INBOX_USER = other;
		const context = await lead(restarted(first), l.id).prompt(false);
		expect(context, other).not.toContain("empty now");
		expect(context, other).not.toContain("Replaces the earlier");
	}
});

test("a request told on a tool result after the address changed is not told again at the next prompt", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = `${address}-before`;
	process.env.KATA_INBOX_POLL_SECONDS = "0";
	const first = sidecar(), l = lead(first);
	await l.prompt();
	process.env.KATA_INBOX_USER = address;
	const resumed = restarted(first), again = lead(resumed, l.id);
	await again.prompt(false);
	await kata(["notify", `${PROJECT}#${await issue("Hermes told on a result")}`, "--to", address, "--message", "hermes-ping-6621", "--json"]);
	await again.read();
	await resumed.drain();
	expect(await again.read()).toContain("hermes-ping-6621");
	expect(await again.prompt(false)).not.toContain("hermes-ping-6621");
});

test("a tool result the shim cannot extend takes no inbox line; the next one that it can extend carries it", async () => {
	const address = `hermes-builder/lead-${unique()}`;
	process.env.KATA_INBOX_USER = address;
	process.env.KATA_INBOX_POLL_SECONDS = "0";
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await kata(["notify", `${PROJECT}#${await issue("Hermes appends")}`, "--to", address, "--message", "hermes-ping-7713", "--json"]);
	const blocked = () => s.send("transform_tool_result", { session_id: l.id, task_id: l.id, tool_name: "read_file", appends: false });
	// A poll is due on every result: a call that started a read would have it finished by the drain.
	expect(await blocked()).toBeNull();
	await s.drain();
	expect(await blocked()).toBeNull();
	await s.drain();
	await l.read();
	await s.drain();
	expect(await l.read()).toContain("hermes-ping-7713");
});

test("the sidecar process ends a one-shot run's session when Hermes closes its stdin", async () => {
	const dataDir = mkdtempSync(path.join(scratch, "data-")), id = `local-${unique()}-z`;
	const node = spawn("node", [path.join(import.meta.dir, "../../plugins/hermes/sidecar.mjs")], { stdio: ["pipe", "pipe", "inherit"] });
	const lines = [
		{ id: 0, type: "hello", data: { pid: process.pid, start: "hermes-start", dataDir, options: {}, kataHooks: { contract: false, attention: false } }, cwd, surface: "local" },
		{ id: 1, type: "pre_llm_call", data: fixture("todo", "pre_llm_call", 0, { session_id: id, task_id: id }), cwd, surface: "local", oneshot: true },
	];
	try {
		node.stdin.end(lines.map(line => JSON.stringify(line)).join("\n") + "\n");
		await new Promise(resolve => node.on("close", resolve));
	} finally { node.kill(); }
	expect(await hasEnded(sidecar({}, dataDir), id)).toBe(true);
}, 30_000);

// A read-only folder stops writes only for a user other than root, and not on Windows.
test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("an end its root's file missed is written by the next event that reaches the root (a reset), or at the latest by the drain", async () => {
	for (const next of ["event", "drain"] as const) {
		const s = sidecar(), l = lead(s);
		await l.prompt();
		chmodSync(s.dataDir, 0o500);
		try { await l.finalize(); }
		finally { chmodSync(s.dataDir, 0o700); }
		expect(await hasEnded(restarted(s), l.id)).toBe(false);
		if (next === "event") await s.send("on_session_reset", { session_id: l.id });
		else await s.drain();
		expect(await hasEnded(restarted(s), l.id)).toBe(true);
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

// ---- todo_list mirror, delegates and attribution ----

const plan = (...items: [string, string, string?][]) => ({ todos: items.map(([id, content, status = "pending"]) => ({ id, content, status })) });

test("a todo_list becomes the plan; completing an item whose issue is open is refused with the close to run", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"], ["2", "Write beta"]));
	const tasks = await planOf(l.id);
	expect(tasks.map(t => t.title).sort()).toEqual(["Write alpha", "Write beta"]);
	const alpha = refOf(tasks.find(t => t.title === "Write alpha"));
	const refused = await l.todo({ todos: [{ id: "1", status: "completed" }], merge: true });
	expect(refused.blocked).toContain(`kata close ${alpha}`);
	await l.shell(closeWith(alpha));
	expect((await l.todo({ todos: [{ id: "1", status: "completed" }], merge: true })).blocked).toBeUndefined();
	expect((await show(alpha)).issue.status).toBe("closed");
});

test("the same list again writes nothing; a status merge changes one issue; cancelled closes as wontfix; leaving an open item out is refused", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Alpha step"], ["2", "Beta step"], ["3", "Gamma step"]));
	const count = (await events()).length;
	await l.todo(plan(["1", "Alpha step"], ["2", "Beta step"], ["3", "Gamma step"]));
	expect((await events()).length).toBe(count);
	await l.todo({ todos: [{ id: "1", status: "in_progress" }], merge: true });
	const changed = (await events()).slice(count);
	expect(new Set(changed.map(e => e.issue_short_id)).size).toBe(1);
	const tasks = await planOf(l.id), ref = (title: string) => refOf(tasks.find(t => t.title === title));
	await l.todo({ todos: [{ id: "2", status: "cancelled" }], merge: true });
	const beta = await show(ref("Beta step"));
	expect(beta.issue.status).toBe("closed");
	expect(beta.issue.closed_reason ?? JSON.stringify(beta)).toContain("wontfix");
	expect((await l.todo(plan(["1", "Alpha step", "in_progress"], ["2", "Beta step", "cancelled"]))).blocked).toContain("Gamma step");
});

test("a todo_list that cancels an item a delegate_task is starting on is blocked", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Reserved step"], ["2", "Other step"]));
	let blocked: string | undefined;
	await l.delegate({ goal: 'Work "Reserved step"' }, async () => { blocked = (await l.todo({ todos: [{ id: "1", status: "cancelled" }], merge: true })).blocked; });
	expect(blocked).toContain('A subagent is being started on "Reserved step"');
	expect((await planOf(l.id)).find(t => t.title === "Reserved step").status).toBe("open");
});

test("a rename by id renames the issue; two items with one content are two issues", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Draft notes"], ["2", "Draft notes"]));
	let tasks = await planOf(l.id);
	expect(tasks.map(t => t.title).sort()).toEqual(["Draft notes", "Draft notes (2)"]);
	const first = refOf(tasks.find(t => t.title === "Draft notes"));
	await l.todo({ todos: [{ id: "1", content: "Draft release notes" }], merge: true });
	tasks = await planOf(l.id);
	expect(tasks).toHaveLength(2);
	expect((await show(first)).issue.title).toBe("Draft release notes");
});

test("a replacement that reuses ids for other work is refused naming the open items; their issues keep their titles", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Draft the release notes"], ["2", "Tag the build"]));
	const before = await planOf(l.id);
	const { blocked } = await l.todo(plan(["1", "Investigate flaky login"], ["2", "Review dependency upgrades"]));
	expect(blocked).toContain("Draft the release notes");
	expect(blocked).toContain("Tag the build");
	expect(blocked).toContain("merge: true");
	expect((await planOf(l.id)).map(t => t.title).sort()).toEqual(before.map(t => t.title).sort());
});

test("such a replacement made while Kata cannot be read closes nothing and renames nothing", async () => {
	const flaky = kataWrapper(mkdtempSync(path.join(scratch, "unread-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: flaky.path } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Draft the release notes"]));
	const old = refOf((await planOf(l.id))[0]);
	flaky.refuse("*");
	expect((await l.todo(plan(["1", "Investigate flaky login"]))).blocked).toBeUndefined();
	flaky.refuse(undefined);
	expect((await l.todo({ todos: [{ id: "1", status: "in_progress" }], merge: true })).blocked).toContain("Draft the release notes");
	const { issue: kept } = await show(old);
	expect([kept.title, kept.status]).toEqual(["Draft the release notes", "open"]);
});

test("a ticket item reworded under its id writes no comment and adds no issue", async () => {
	const ref = `${PROJECT}#${await issue("Hermes reworded ticket")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Fix the login`]));
	const comments = (await show(ref)).comments.length, tasks = await planOf(l.id);
	await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Repair authentication`]));
	expect((await show(ref)).comments.length).toBe(comments);
	expect(await planOf(l.id)).toHaveLength(tasks.length);
});

test("an older list restored after a rewording keeps one issue, under the older title", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Fix login"]));
	const ref = refOf((await planOf(l.id))[0]);
	await l.todo({ todos: [{ id: "1", content: "Repair authentication" }], merge: true });
	expect((await l.todo(plan(["1", "Fix login"]))).blocked).toBeUndefined();
	expect((await planOf(l.id)).map(refOf)).toEqual([ref]);
	expect((await show(ref)).issue.title).toBe("Fix login");
});

test("a ticket item reworded while a subagent holds the ticket stays one item", async () => {
	const ref = `${PROJECT}#${await issue("Hermes held ticket")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Fix the login`]));
	await l.delegate({ goal: `Work ${ref}.` }, async () => {
		await l.child(0);
		const { result } = await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Repair authentication`]));
		expect(result).toContain("Repair authentication");
		expect(result).not.toContain("Fix the login");
	});
});

test("a plan the person renamed in Kata takes the new title, with no second issue", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"]));
	const ref = refOf((await planOf(l.id))[0]);
	await kata(["edit", ref, "--title", "Write the alpha parser", "--json"]);
	expect((await l.todo({ todos: [{ id: "1", content: "Write the alpha parser" }], merge: true })).blocked).toBeUndefined();
	expect((await planOf(l.id)).map(refOf)).toEqual([ref]);
});

test("a heading that lost its last child gets no issue of its own, at this write or a later one", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo({ todos: [{ id: "h", content: "Docs" }, { id: "d1", content: "Write the guide", parent: "h" }] });
	await kata(["close", refOf((await planOf(l.id))[0]), "--wontfix", "--message", "Closed by the test so that the heading can lose its only child.", "--json"]);
	await l.todo(plan(["h", "Docs"]));
	await l.todo(plan(["h", "Docs"], ["2", "Ship it"]));
	expect((await planOf(l.id)).map(t => t.title)).not.toContain("Docs");
});

test("a one-time line goes with a prompt the contract would fill, and the contract with a later one", async () => {
	const source = path.join(mkdtempSync(path.join(scratch, "long-")), "contract.md");
	writeFileSync(source, `${CONTRACT}\n${"Filler line of a long contract.\n".repeat(280)}`);
	process.env.KATA_CONTRACT_SOURCE = source;
	try {
		const s = sidecar(), l = lead(s);
		await l.prompt();
		await l.todo(plan(["1", "Solo step"]));
		await l.delegate({ goal: "Count the files." }, async () => { await (await l.child(0)).stop(); });
		await s.send("post_compaction", { session_id: l.id, old_session_id: l.id });
		const full = await l.prompt();
		expect(full).toContain("untracked");
		expect(full.length).toBeLessThanOrEqual(9_000);
		expect(full).not.toContain(CONTRACT);
		expect(await l.prompt()).toContain(CONTRACT);
	} finally { delete process.env.KATA_CONTRACT_SOURCE; }
});

test("a plan of 95 items is cut to fit the prompt, with the open items kept, and is sent once", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	const items: [string, string, string?][] = Array.from({ length: 95 }, (_, i) => [`${i}`, `Step ${i} of the long migration plan, checked against the old behaviour and written down in the migration notes`]);
	await l.todo(plan(...items));
	const planned = await planOf(l.id);
	expect(planned).toHaveLength(95);
	await s.send("post_compaction", { session_id: l.id, old_session_id: l.id });
	const contexts: string[] = [];
	for (let turn = 0; turn < 3; turn++) contexts.push((await l.prompt()) ?? "");
	for (const context of contexts) expect(context.length).toBeLessThan(10_000);
	const cut = contexts.filter(context => context.includes("Current plan"));
	expect(cut).toHaveLength(1);
	expect(cut[0]).toContain("Step 0 of");
	expect(cut[0]).toMatch(/\d+ more plan items are not shown/);
}, 120_000);

test("a reminder is dropped once a prompt finds nothing open: a turn with no tool brings none after a reopen", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Reopened later"]));
	await l.end();
	const ref = refOf((await planOf(l.id))[0]);
	await kata(["close", ref, "--wontfix", "--message", "Closed by the test between two turns of the session, outside Hermes.", "--json"]);
	expect(await l.prompt()).not.toContain("Continue working");
	await kata(["reopen", ref, "--json"]);
	await l.end();
	expect(await l.prompt()).not.toContain("Continue working");
});

test("a prompt whose wait for the reminder ran out reads the plan no second time, and the reminder stays due", async () => {
	const held = kataWrapper(mkdtempSync(path.join(scratch, "slow-stop-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: held.path } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Still open"]));
	await l.end();
	held.holdCalls("show");
	// The first wait of the next prompt, the one for the reminder, runs out at once; Kata answers from then on.
	const real = nodePlatform.setTimer;
	let waits = 0;
	const timers = spyOn(nodePlatform, "setTimer").mockImplementation((run, ms) => {
		if (ms !== LIMITS.sessionReadyMs || waits++) return real(run, ms);
		return real(() => { run(); held.releaseCalls(); }, 0);
	});
	try { await l.prompt(); } finally { timers.mockRestore(); held.releaseCalls(); }
	expect(waits).toBe(1);
	expect(await l.prompt()).toContain("Continue working");
});

test("a ticket of a project with a space in its name stays one item when reworded", async () => {
	const dir = mkdtempSync(path.join(scratch, "spaced-"));
	await kata(["init", "--project", "Late App", "--json"], dir);
	const created = await kata(["create", "Spaced ticket", "--json"], dir);
	const ref = `Late App#${created.issue.short_id}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Fix the login`]));
	const comments = (await show(ref)).comments.length;
	const { blocked } = await l.todo(plan(["1", "Plain step"], ["2", `${ref}: Repair authentication`]));
	expect(blocked).toBeUndefined();
	expect((await show(ref)).comments.length).toBe(comments);
	expect((await planOf(l.id)).map(t => t.title)).toEqual(["Plain step"]);
});

test("a prompt's wait for the reminder leaves time to answer the shim", async () => {
	const held = kataWrapper(mkdtempSync(path.join(scratch, "reserve-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: held.path } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Still open"]));
	await l.end();
	await s.send("post_compaction", { session_id: l.id, old_session_id: l.id });
	held.holdCalls("show");
	// The shim waits 3 s: a wait that used all of it would answer too late to be given.
	s.wait(3_000);
	try { expect(await l.prompt()).toContain(CONTRACT); } finally { held.releaseCalls(); }
});

test("a ticket ref added to a plain item is refused with the way to do it", async () => {
	const ref = `${PROJECT}#${await issue("Hermes late ticket")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Plain step"]));
	const { blocked } = await l.todo({ todos: [{ id: "1", content: `${ref}: Plain step` }], merge: true });
	expect(blocked).toContain("mark it cancelled");
	expect(blocked).toContain("under a new id");
	expect((await planOf(l.id)).map(t => t.title)).toEqual(["Plain step"]);
});

test("two tasks of one delegate_task call for one item are refused as that", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"]));
	const refused = await l.delegate({ tasks: [{ goal: 'Do "Write alpha".' }, { goal: 'Check "Write alpha".' }] });
	expect(refused?.message).toContain("Two tasks of this call");
	expect(refused?.message).not.toContain("already delegated");
});

test("a reminder shows nothing closed between turns, and a turn with no tool brings none", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Closed between turns"]));
	await l.end();
	await kata(["close", refOf((await planOf(l.id))[0]), "--wontfix", "--message", "Closed by the test between two turns of the session, outside Hermes.", "--json"]);
	expect(await l.prompt()).not.toContain("Continue working");
	await l.todo(plan(["1", "Closed between turns", "completed"], ["2", "Still open"]));
	await l.end();
	expect(await l.prompt()).toContain("Continue working");
	await l.end();
	expect(await l.prompt()).not.toContain("Continue working");
});

test("after a compaction the contract stays due while only the stub for a failed read has gone", async () => {
	const flaky = kataWrapper(mkdtempSync(path.join(scratch, "contract-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: flaky.path }, kataHooks: { contract: true, attention: false }, hookCwd: cwd }), l = lead(s);
	await l.prompt();
	await s.send("post_compaction", { session_id: l.id, old_session_id: l.id });
	flaky.refuse("agent-contract-hook*", internalFailure("contract failed"));
	expect(await l.prompt()).toContain("Kata contract is unavailable");
	flaky.refuse(undefined);
	expect(count(await l.prompt(), CONTRACT)).toBe(1);
	expect(count(await l.prompt(), CONTRACT)).toBe(0);
});

test("a one-time line a late answer could not carry goes with the next prompt", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	await l.delegate({ goal: "Count the files." }, async () => { await (await l.child(0)).stop(); });
	s.wait(0);
	expect(await l.prompt()).toBe("");
	s.wait(undefined);
	expect(await l.prompt()).toContain("untracked");
});

test("a lead's kata close carries the session for its transcript", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Close me"]));
	const ref = refOf((await planOf(l.id))[0]);
	const { routed } = await l.shell(closeWith(ref));
	expect(routed).toContain("KATA_TRANSCRIPT_AGENT='hermes'");
	expect(routed).toContain(l.id);
});

test("a todo_list step on an item another session holds is blocked with the command that frees it", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Held elsewhere"]));
	const ref = refOf((await planOf(l.id))[0]);
	await kata(["meta", "set", ref, "todo.session", "dead-session", "--json"]);
	const { blocked } = await l.todo(plan(["1", "Held elsewhere", "in_progress"]));
	expect(blocked).toContain(`kata meta unset ${ref} todo.session`);
});

test("delegate_task binds each task's child to the item it names; each closes its own issue as its own teammate", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"], ["2", "Write beta"]));
	const tasks = await planOf(l.id), alpha = refOf(tasks.find(t => t.title === "Write alpha")), beta = refOf(tasks.find(t => t.title === "Write beta"));
	let a!: Awaited<ReturnType<typeof l.child>>, b!: Awaited<ReturnType<typeof l.child>>;
	const closes: string[] = [];
	expect(await l.delegate({ tasks: [{ goal: 'Do "Write alpha".' }, { goal: 'Do "Write beta".', context: "Use the shell." }] }, async () => {
		a = await l.child(0); b = await l.child(1);
		for (const [child, ref] of [[a, alpha], [b, beta]] as const) {
			expect(await child.prompt()).toContain(ref);
			const { routed, code } = await child.shell(closeWith(ref));
			closes.push(routed);
			expect(code).toBe(0);
			await child.stop();
		}
	})).toBeNull();
	for (const ref of [alpha, beta]) expect((await show(ref)).issue.status).toBe("closed");
	const teammates = closes.map(command => /--teammate '([^']+)'/.exec(command)?.[1]);
	expect(teammates.every(Boolean)).toBe(true);
	expect(new Set(teammates).size).toBe(2);
});

test("delegate_task binds a child to the item its goal names, not to one its context only quotes", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"], ["2", "Write beta"]));
	const tasks = await planOf(l.id), alpha = refOf(tasks.find(t => t.title === "Write alpha")), beta = refOf(tasks.find(t => t.title === "Write beta"));
	expect(await l.delegate({ goal: "Write alpha", context: 'Leave "Write beta" alone.' }, async () => {
		const prompt = await (await l.child(0)).prompt();
		expect(prompt).toContain(alpha);
		expect(prompt).not.toContain(beta);
	})).toBeNull();
});

test("a lead whose first prompt is Hermes's first turn owes the note for a close that cites a test it never ran; a resumed session's lead does not", async () => {
	const noticeAfter = async (first: boolean) => {
		const s = sidecar(), l = lead(s);
		await l.prompt(first);
		await l.todo(plan(["1", "Write alpha"]));
		const alpha = refOf((await planOf(l.id)).find(t => t.title === "Write alpha"));
		await l.shell("ls");
		const close = await l.shell(closeWith(alpha));
		return [close.notice ?? "", await l.prompt(false), (await l.todo(plan(["1", "Write alpha"]))).result ?? ""].join("\n");
	};
	expect(await noticeAfter(true)).toContain("cites test:");
	expect(await noticeAfter(false)).not.toContain("cites test:");
});

test("a /kata command before the first prompt leaves the session unknown, and a first-turn prompt then completes it", async () => {
	const noticeAfter = async (first: boolean) => {
		const s = sidecar(), l = lead(s);
		await l.command("");
		await l.prompt(first);
		await l.todo(plan(["1", "Write alpha"]));
		const alpha = refOf((await planOf(l.id)).find(t => t.title === "Write alpha"));
		await l.shell("ls");
		const close = await l.shell(closeWith(alpha));
		return [close.notice ?? "", await l.prompt(false)].join("\n");
	};
	expect(await noticeAfter(true)).toContain("cites test:");
	expect(await noticeAfter(false)).not.toContain("cites test:");
});

test("a test run with no workdir is recorded in no folder, so a cite naming one is not doubted", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"]));
	const alpha = refOf((await planOf(l.id)).find(t => t.title === "Write alpha"));
	await l.tool({ args: { command: "bun test" }, result: JSON.stringify({ output: "", exit_code: 0 }) });
	const close = await l.shell(`kata close ${alpha} --done --message '${MESSAGE}' --test 'cd server && bun test'`);
	expect([close.notice ?? "", await l.prompt(false)].join("\n")).not.toContain("cites test:");
});

test("a result queued behind an end and a resume is learned by the core the resume built", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"]));
	const alpha = refOf((await planOf(l.id)).find(t => t.title === "Write alpha"));
	const swapped = [l.finalize(), l.prompt(), l.tool({ args: { command: "ls" }, result: JSON.stringify({ output: "", exit_code: 0 }) })];
	await Promise.all(swapped);
	const close = await l.shell(closeWith(alpha));
	expect([close.notice ?? "", await l.prompt(false)].join("\n")).toContain("cites test:");
});

test("a child's close that cites a test it never ran is told so on that close's own result", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Write alpha"]));
	const alpha = refOf((await planOf(l.id)).find(t => t.title === "Write alpha"));
	let notice: string | null | undefined;
	await l.delegate({ goal: 'Do "Write alpha".' }, async () => {
		const child = await l.child(0);
		await child.prompt();
		await child.shell("ls");
		notice = (await child.shell(closeWith(alpha))).notice;
		await child.stop();
	});
	expect(notice).toContain(`cites test:${EVIDENCE[0].slice("test:".length)}`);
});

test("a single goal binds one child; action list reserves nothing; a stop with no start does nothing; an interrupted child leaves its issue open with its partial answer posted once", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const ref = refOf((await planOf(l.id))[0]);
	// A list call names an item and reserves nothing: a child Hermes starts meanwhile is untracked.
	let unnamed = "";
	await l.delegate({ action: "list", goal: 'Work on "Solo step".' }, async () => { unnamed = await (await l.child(0)).prompt(); });
	expect(unnamed).not.toContain(ref);
	expect(unnamed).toContain("you have no Kata issue");
	let child!: Awaited<ReturnType<typeof l.child>>;
	await l.delegate({ goal: 'Work on "Solo step".' }, async () => {
		child = await l.child(0);
		expect(await child.prompt()).toContain(ref);
		await child.stop("interrupted", "Partial answer so far.");
	});
	await s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: `never-${unique()}` }));
	// Interrupted, the child's issue stays open; its own partial text is its report, posted once.
	const shown = await show(ref);
	expect(shown.issue.status).toBe("open");
	expect((shown.comments as any[]).filter(c => c.body.includes("Partial answer so far."))).toHaveLength(1);
});

test("a failed child with no tool leaves Hermes's error text off its issue", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Fragile step"]));
	const ref = refOf((await planOf(l.id))[0]);
	await l.delegate({ goal: 'Work on "Fragile step".' }, async () => {
		const child = await l.child(0);
		expect(await child.prompt()).toContain(ref);
		await child.stop("failed", "Error code: 404 - model not found");
	});
	await s.drain();
	const shown = await show(ref);
	expect(shown.issue.status).toBe("open");
	expect(shown.comments).toEqual([]);
});

test("a child's `USER=x kata …` still runs as the lead's actor, and its Kata MCP writes go under its teammate", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Guarded step"]));
	const ref = refOf((await planOf(l.id))[0]);
	await l.delegate({ goal: 'Do "Guarded step".' }, async () => {
		const child = await l.child(0);
		await child.prompt();
		const { routed, code } = await child.shell(`USER=mallory kata comment ${ref} --body pinned`);
		expect(routed).toContain("KATA_AUTHOR='hermes-builder'");
		expect(code).toBe(0);
		expect((await show(ref)).comments.find((c: any) => c.body === "pinned").author).toBe("hermes-builder");
		const mcp = await child.pre("mcp__kata__kata_comment", { ref, body: "progress", idempotency_key: `k-${unique()}` });
		expect(mcp?.action).toBe("modify");
		expect(mcp?.args?.teammate).toBeTruthy();
		// Kata 0.27 and later take a teammate on every issue write; before it the call is left as written.
		const claim = await child.pre("mcp__kata__kata_claim", { ref });
		if (testKataMeets("0.27.0")) expect(claim?.args?.teammate).toBe(mcp?.args?.teammate);
		else expect(claim).toBeNull();
		expect(await child.pre("mcp__kata__kata_show", { ref })).toBeNull();
	});
});

test("a child's own todo_list may not leave out its assigned item", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Assigned step"]));
	await l.delegate({ goal: 'Do "Assigned step".' }, async () => {
		const child = await l.child(0);
		await child.prompt();
		const first = await child.todo(plan(["a", "Sub one"], ["b", "Sub two"]));
		expect(first.blocked).toBeUndefined();
		expect((await child.todo(plan(["a", "Sub one"]))).blocked).toContain("Sub two");
	});
});

test("/new ends the plan once: the automatic parent closes, and the reset after it does nothing", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Only step"]));
	const ref = refOf((await planOf(l.id))[0]);
	await l.shell(closeWith(ref));
	await l.todo({ todos: [{ id: "1", status: "completed" }], merge: true });
	const [parent] = await sessionParents("hermes", l.id, true);
	await l.finalize();
	// The CLI's reset names the new session; the gateway's names the old one too.
	await s.send("on_session_reset", { session_id: `local-${unique()}-new` });
	await s.send("on_session_reset", { session_id: `local-${unique()}-new`, old_session_id: l.id });
	const closes = (await events()).filter(e => e.type === "issue.closed" && e.issue_short_id === parent.short_id);
	expect(closes).toHaveLength(1);
});

test("a turn's reminder of open items reaches the next prompt, once per turn that did work since the last one", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Open step"]));
	let reminders = 0;
	for (let turn = 0; turn < LIMITS.maxReminders + 2; turn++) {
		// A reminder waits for work done since the last one.
		await l.read();
		await l.end();
		if ((await l.prompt()).includes("Open step")) reminders++;
	}
	// Each prompt is the person's: it starts the reminder count again, so the cap never ends the reminders of a session whose turns each did work.
	expect(reminders).toBe(LIMITS.maxReminders + 2);
});

test("a turn that ends asking the user something leaves no reminder", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Open step"]));
	await l.read();
	await l.end("Which one?");
	expect(await l.prompt()).not.toContain("reminder 1/");
});

test("a sidecar started again rehydrates the plan with no second parent", async () => {
	const first = sidecar(), l = lead(first);
	await l.prompt();
	await l.todo(plan(["1", "Kept step"]));
	await first.drain();
	const again = sidecar({}, first.dataDir), m = lead(again, l.id);
	await m.prompt();
	await m.todo(plan(["1", "Kept step"], ["2", "Added step"]));
	expect(await sessionParents("hermes", l.id, true)).toHaveLength(1);
	expect((await planOf(l.id)).map(t => t.title).sort()).toEqual(["Added step", "Kept step"]);
});

test("a background delegate_task returns before its children start their work: each still binds to its item", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Bg alpha"], ["2", "Bg beta"]));
	const tasks = await planOf(l.id);
	const call = `call_${unique()}`, args = { tasks: [{ goal: 'Do "Bg alpha".' }, { goal: 'Do "Bg beta".' }] };
	expect(await s.send("pre_tool_call", fixture("delegate-joined", "pre_tool_call", 0, { session_id: l.id, task_id: l.id, tool_call_id: call, args }))).toBeNull();
	// Hermes starts both children, then answers the call at once; none of these waits for the one before.
	const starts = [l.child(0), l.child(1)];
	const result = s.send("transform_tool_result", fixture("delegate-joined", "transform_tool_result", 0, { session_id: l.id, task_id: l.id, tool_call_id: call, args }, kw => kw.tool_name === "delegate_task"));
	const [a, b] = await Promise.all(starts);
	await result;
	expect(await a.prompt()).toContain(refOf(tasks.find(t => t.title === "Bg alpha")));
	expect(await b.prompt()).toContain(refOf(tasks.find(t => t.title === "Bg beta")));
});

test("a write, a replacement patch or a V4A patch that puts a Kata ref into the repository is refused", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Guard refs"]));
	const ref = refOf((await planOf(l.id))[0]);
	const pre = (tool_name: string, args: Record<string, unknown>) => s.send("pre_tool_call", fixture("write", "pre_tool_call", 0, { session_id: l.id, task_id: l.id, tool_name, args })) as Promise<Answer>;
	expect((await pre("write_file", { path: path.join(cwd, "notes.txt"), content: `see ${ref}` }))?.action).toBe("block");
	expect((await pre("patch", { path: path.join(cwd, "notes.txt"), old_string: "a", new_string: `fixes ${ref}` }))?.action).toBe("block");
	expect((await pre("patch", { mode: "patch", patch: `*** Begin Patch\n*** Add File: ${path.join(cwd, "n.txt")}\n+fixes ${ref}\n*** End Patch` }))?.action).toBe("block");
	expect(await pre("write_file", { path: path.join(cwd, "notes.txt"), content: "no ref here" })).toBeNull();
});

test("a merge that gives an open item a subtask is refused: the item would become a heading and its issue would close", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Parent step"]));
	expect((await l.todo({ todos: [{ id: "1a", content: "Child step", parent: "1" }], merge: true })).blocked).toContain("Parent step");
	// Headings from the start are fine: only items are issues.
	const m = lead(s);
	await m.prompt();
	await m.todo({ todos: [{ id: "h", content: "Docs" }, { id: "d1", content: "Write the guide", parent: "h" }] });
	expect((await planOf(m.id)).map(t => t.title)).toEqual(["Write the guide"]);
});

test("a new item with a title a rename left behind gets an issue of its own", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Draft notes"]));
	await l.todo({ todos: [{ id: "1", content: "Draft release notes" }], merge: true });
	await l.todo({ todos: [{ id: "2", content: "Draft notes" }], merge: true });
	const tasks = await planOf(l.id);
	expect(tasks).toHaveLength(2);
	expect(new Set(tasks.map(t => t.short_id)).size).toBe(2);
});

test("a rename Kata could not be reached for is made by the next pass, the refusal check's own included", async () => {
	// A kata whose title edits find it out of reach while `refuse` is on, and that is itself otherwise.
	const flaky = kataWrapper(mkdtempSync(path.join(scratch, "flaky-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: flaky.path } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Old title"], ["2", "Other step"]));
	const old = refOf((await planOf(l.id)).find(t => t.title === "Old title"));
	flaky.refuse("*--title*");
	await l.todo({ todos: [{ id: "1", content: "New title" }], merge: true });
	expect((await show(old)).issue.title).toBe("Old title");
	flaky.refuse(undefined);
	// A start: its refusal check first mirrors the list it has not seen.
	await l.todo({ todos: [{ id: "2", status: "in_progress" }], merge: true });
	const shown = await show(old);
	expect([shown.issue.title, shown.issue.status]).toEqual(["New title", "open"]);
	expect(await planOf(l.id)).toHaveLength(2);
});

// ---- attention and surfaces ----

// A kata that logs each call's arguments, one line each (`kataCalls()`), and is the real one otherwise.
function loggingKata() {
	return kataWrapper(mkdtempSync(path.join(scratch, "logged-")), { target: process.env.KATA_TEST_EXECUTABLE! });
}
const attentionCalls = (calls: string[], mode: string) => calls.filter(call => call.startsWith(`agent-hook attention-native hermes ${mode}`));

test("a lead starts attention on its KATA_REF once and ends it once at its end; a child starts and ends none", async () => {
	// Attention is written for an issue the session's actor holds.
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes attention")}`;
	await kata(["claim", process.env.KATA_REF, "--json"]);
	const kataLog = loggingKata();
	const s = sidecar({ options: { executable: kataLog.path } }), l = lead(s);
	await l.prompt();
	await l.prompt();
	const child = await l.child(0);
	await child.prompt();
	await child.stop();
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(1);
	expect(attentionCalls(kataLog.kataCalls(), "end")).toHaveLength(0);
	await l.finalize();
	expect(await poll(async () => attentionCalls(kataLog.kataCalls(), "end").length, n => n === 1, 5_000)).toBe(1);
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(1);
});

test("with Kata's own attention hooks approved, the plugin writes no attention for KATA_REF", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes hook attention")}`;
	await kata(["claim", process.env.KATA_REF, "--json"]);
	const kataLog = loggingKata();
	const s = sidecar({ options: { executable: kataLog.path }, kataHooks: { contract: false, attention: true } }), l = lead(s);
	await l.prompt();
	await l.finalize();
	await s.drain();
	expect(kataLog.kataCalls().filter(call => call.startsWith("agent-hook attention-native"))).toEqual([]);
});

test("a Kata status read that fails is read again by the next session; a Kata without the capability is named in /kata status", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes attention retry")}`;
	await kata(["claim", process.env.KATA_REF, "--json"]);
	const kataLog = loggingKata();
	kataLog.refuse("agent-hook status*", internalFailure("status read failed"));
	const s = sidecar({ options: { executable: kataLog.path } });
	await lead(s).prompt();
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(0);
	kataLog.refuse(undefined);
	await lead(s).prompt();
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(1);
	const lacking = loggingKata(), l = lead(sidecar({ options: { executable: lacking.path } }));
	lacking.answer("agent-hook status*", '{"harnesses":[]}\n');
	await l.prompt();
	expect(await l.command("status")).toContain("writes no session attention");
});

test("with Kata's own attention hooks running outside any workspace, a bare KATA_REF's attention is the plugin's: Kata's hook cannot resolve it", async () => {
	const id = await issue("Hermes bare attention");
	await kata(["claim", `${PROJECT}#${id}`, "--json"]);
	process.env.KATA_REF = id;
	const kataLog = loggingKata();
	const l = lead(sidecar({ options: { executable: kataLog.path }, kataHooks: { contract: false, attention: true }, hookCwd: scratch }));
	await l.prompt();
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(1);
});

test("a cron run with Kata's own attention hooks: the plugin starts and ends KATA_REF's attention, as Kata's end needs a finalize cron never fires", async () => {
	process.env.KATA_REF = `${PROJECT}#${await issue("Hermes cron attention")}`;
	await kata(["claim", process.env.KATA_REF, "--json"]);
	const kataLog = loggingKata();
	const s = sidecar({ options: { executable: kataLog.path }, kataHooks: { contract: false, attention: true } }, undefined, { ...LOCAL, surface: "cron" });
	const c = lead(s, `cron_job${unique()}_20261211`);
	await c.prompt();
	await c.end();
	expect(await poll(async () => attentionCalls(kataLog.kataCalls(), "end").length, n => n === 1, 5_000)).toBe(1);
	expect(attentionCalls(kataLog.kataCalls(), "start")).toHaveLength(1);
});

test("a cron run with cron off stays off after a compaction gives it an id without the cron_ prefix", async () => {
	process.env.KATA_HERMES_CRON = "0";
	const s = sidecar({}, undefined, { ...LOCAL, surface: "cron" }), c = lead(s, `cron_job${unique()}_20261211`);
	expect(await c.prompt()).toBe("");
	const renamed = lead(s, `local-${unique()}`);
	await s.send("post_compaction", { session_id: renamed.id, old_session_id: c.id });
	s.surface("local");
	expect(await renamed.prompt()).toBe("");
	await renamed.todo(plan(["1", "Nightly step"]));
	expect(await sessionParents("hermes", renamed.id)).toEqual([]);
	// A gateway chat with gateway off: its `/compress` runs outside a turn and reports `local`; its later turns report the gateway.
	const gateway = sidecar({ options: { gateway: false } }, undefined, { ...LOCAL, surface: "gateway" }), g = lead(gateway), compressed = lead(gateway);
	await g.prompt();
	gateway.surface("local");
	await gateway.send("post_compaction", { session_id: compressed.id, old_session_id: g.id });
	gateway.surface("gateway");
	expect(await compressed.prompt()).toBe("");
	expect(await sessionParents("hermes", compressed.id)).toEqual([]);
});

test("a kanban worker with kanban off stays off when its child's own events report another surface", async () => {
	const s = sidecar({ options: { kanban: false } }, undefined, { ...LOCAL, surface: "kanban" }), l = lead(s);
	expect(await l.prompt()).toBe("");
	await l.delegate({ goal: "Do the card." }, async () => {
		const child = await l.child(0);
		s.surface("local");
		await child.prompt();
		await child.pre("terminal", { command: "ls" });
		// The child's own child: its start reports the child's context.
		const grandchild = `child-${unique()}`;
		await s.send("subagent_start", fixture("delegate-joined", "subagent_start", 0, { parent_session_id: child.session, parent_subagent_id: child.sub, child_session_id: grandchild, child_subagent_id: `sa-0-${unique()}` }));
		await s.send("pre_llm_call", fixture("delegate-joined", "pre_llm_call", 1, { session_id: grandchild, parent_session_id: child.session }));
		await child.stop();
		s.surface("kanban");
	});
	await l.todo(plan(["1", "Card step"]));
	expect(await sessionParents("hermes", l.id)).toEqual([]);
});

test("a kanban worker without KATA_REF plans nothing: no plan parent for its todo_list, its children untracked", async () => {
	const s = sidecar({}, undefined, { ...LOCAL, surface: "kanban" }), l = lead(s);
	const told = await l.prompt();
	expect(told).toContain(CONTRACT);
	expect(told).not.toContain("todo_list is mirrored");
	expect(await l.command("status")).toContain("kanban worker's attention is its board's");
	const written = await l.todo(plan(["1", "Card step"]));
	expect(written.blocked).toBeUndefined();
	let child = "";
	await l.delegate({ goal: 'Do "Card step".' }, async () => { child = await (await l.child(0)).prompt(); });
	expect(await sessionParents("hermes", l.id)).toEqual([]);
	expect(child).toContain("you have no Kata issue");
});

test("a cron run ends at its turn's end; with KATA_HERMES_CRON=0, and a gateway session with gateway off, nothing happens", async () => {
	const cron = sidecar({}, undefined, { ...LOCAL, surface: "cron" }), c = lead(cron, `cron_job${unique()}_20261211`);
	await c.prompt();
	await c.todo(plan(["1", "Nightly step"]));
	await c.shell(closeWith(refOf((await planOf(c.id))[0])));
	await c.todo({ todos: [{ id: "1", status: "completed" }], merge: true });
	await c.end();
	const [parent] = await sessionParents("hermes", c.id);
	expect((await show(parent.short_id)).issue.status).toBe("closed");
	process.env.KATA_HERMES_CRON = "0";
	const count = (await events()).length;
	const quiet = sidecar({}, undefined, { ...LOCAL, surface: "cron" }), q = lead(quiet, `cron_job${unique()}_20261211`);
	expect(await q.prompt()).toBe("");
	expect((await q.todo(plan(["1", "Quiet step"]))).blocked).toBeUndefined();
	await q.end();
	const gateway = sidecar({ options: { gateway: false } }, undefined, { ...LOCAL, surface: "gateway" }), g = lead(gateway);
	expect(await g.prompt()).toBe("");
	await g.todo(plan(["1", "Chat step"]));
	expect((await events()).length).toBe(count);
	expect(await gateway.send("command", { session_id: g.id, args: "status" })).toContain("off");
});

test("two profiles' sidecars, each with its own data and executable, keep separate plans", async () => {
	const kataLog = loggingKata();
	const a = sidecar(), b = sidecar({ options: { executable: kataLog.path } });
	const la = lead(a), lb = lead(b);
	await la.prompt(); await lb.prompt();
	await la.todo(plan(["1", "Profile A step"]));
	await lb.todo(plan(["1", "Profile B step"]));
	expect((await planOf(la.id)).map(t => t.title)).toEqual(["Profile A step"]);
	expect((await planOf(lb.id)).map(t => t.title)).toEqual(["Profile B step"]);
	expect(kataLog.kataCalls().some(call => call.includes("Profile B step"))).toBe(true);
	expect(kataLog.kataCalls().some(call => call.includes("Profile A step"))).toBe(false);
});

// ---- what the data folder keeps ----

test("an ended session untouched for a week, or any session for a month, leaves the data folder with its routes; newer ones and young routes stay", async () => {
	const dataDir = mkdtempSync(path.join(scratch, "data-")), now = Date.now(), day = 24 * 3_600_000;
	const write = (id: string, ended: boolean, at: number) => {
		const file = path.join(dataDir, `${id}.json`);
		writeFileSync(file, JSON.stringify({ entries: [], delegates: [], surface: "local", compacted: false, ended, lists: {} }));
		utimesSync(file, at / 1000, at / 1000);
	};
	write("old-ended", true, now - 8 * day);
	write("new-ended", true, now);
	write("old-live", false, now - 8 * day);
	write("ancient-live", false, now - 31 * day);
	writeFileSync(path.join(dataDir, "routes.json"), JSON.stringify({
		"child-of-old": { root: "old-ended", child: "sa-0-a" },
		"child-of-live": { root: "old-live", child: "sa-0-c" },
		"child-of-ancient": { root: "ancient-live", child: "sa-0-g" },
		"old-off-child": { root: "off-lead", child: "sa-0-d", at: now - 8 * day },
		"young-off-child": { root: "off-lead-2", child: "sa-0-e", at: now },
		"unstamped-off-child": { root: "off-lead-3", child: "sa-0-f" },
	}));
	// Changes appended since the last sweep, one cut short by a crash before the next.
	writeFileSync(path.join(dataDir, "routes.jsonl"), `\n${JSON.stringify({ "sa-0-a": { root: "old-ended", child: "sa-0-a" } })}\n{"cut\n${JSON.stringify({ "child-of-new": { root: "new-ended", child: "sa-0-b" } })}`);
	// The log a sweep moved aside and died before folding (no process has that id).
	writeFileSync(path.join(dataDir, "routes.jsonl.99999999.fold"), `\n${JSON.stringify({ "child-from-fold": { root: "new-ended", child: "sa-0-h" } })}`);
	const s = sidecar({}, dataDir);
	expect(await poll(async () => s.files(), files => files.length === 2, 5_000)).toEqual(["new-ended.json", "old-live.json"]);
	expect(await poll(async () => readdirSync(dataDir).some(name => name.endsWith(".fold")), left => !left, 5_000)).toBe(false);
	expect(await poll(async () => readdirSync(dataDir).includes("routes.jsonl"), gone => !gone, 5_000)).toBe(false);
	const routes = JSON.parse(readFileSync(path.join(dataDir, "routes.json"), "utf8"));
	expect(Object.keys(routes).sort()).toEqual(["child-from-fold", "child-of-live", "child-of-new", "unstamped-off-child", "young-off-child"]);
	// A route saved without a time now carries one, and ages from it.
	expect(typeof routes["unstamped-off-child"].at).toBe("number");
	await s.drain();
});

test("a child's route survives a sidecar that dies right after the child started: the next sidecar routes it to its lead", async () => {
	const dataDir = mkdtempSync(path.join(scratch, "data-")), s = sidecar({}, dataDir), l = lead(s);
	await l.prompt();
	const child = await l.child(0);
	// No drain: the process was killed.
	const next = sidecar({}, dataDir);
	const told = ((await next.send("pre_llm_call", fixture("delegate-joined", "pre_llm_call", 1, { session_id: child.session, task_id: child.sub, parent_session_id: l.id }))) as { context?: string } | null)?.context ?? "";
	expect(told).not.toContain(CONTRACT);
	await next.drain();
	await s.drain();
});

test("an untracked child's report lands on the plan parent when a restarted sidecar takes its stop", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	await l.delegate({ action: "list", goal: "Count the files." }, async () => {
		const child = await l.child(0);
		const after = restarted(s);
		await after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: child.session, child_status: "completed", child_summary: "alpha printed" }));
	});
	expect((await show(parent.short_id)).comments.map((c: any) => c.body).join("\n")).toContain("alpha printed");
});

// What the sidecar saved of a lead: its entries and delegate records, as the next sidecar finds them.
const savedOf = (s: Sidecar, id: string): { entries: { customType: string }[]; delegates: { id: string; exited?: string }[] } => JSON.parse(readFileSync(path.join(s.dataDir, `${id}.json`), "utf8"));

test("a restarted sidecar records an untracked child's exit and returns when Kata is too slow for the lead's bind; the report follows when Kata answers", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	let childId = "", session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { const child = await l.child(0); childId = child.sub; session = child.session; });
	await s.drain();
	// Every `kata show` hangs: the bind's read of the plan parent never answers.
	const hold = kataWrapper(mkdtempSync(path.join(scratch, "held-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	hold.holdCalls("show");
	const after = sidecar({ options: { executable: hold.path } }, s.dataDir);
	try {
		const stopped = after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
		expect(await Promise.race([stopped.then(() => "returned"), new Promise(resolve => setTimeout(() => resolve("hung"), 8_000))])).toBe("returned");
		const saved = savedOf(after, l.id);
		expect(saved.delegates.find(record => record.id === childId)?.exited).toBe("completed");
	} finally { hold.releaseCalls(); }
	expect(await poll(async () => (await show(parent.short_id)).comments.map((c: any) => c.body).join("\n"), text => text.includes("alpha printed"), 10_000)).toContain("alpha printed");
	await after.drain();
	await s.drain();
}, 40_000);

test("a tracked child's stop on a restarted sidecar does not bind the lead's session", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	let session = "";
	await l.delegate({ goal: 'Work on "Solo step".' }, async () => { session = (await l.child(0)).session; });
	await s.drain();
	const watch = loggingKata();
	const after = sidecar({ options: { executable: watch.path } }, s.dataDir);
	await after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "done" }));
	expect(watch.kataCalls().length).toBeGreaterThan(0);
	expect(watch.kataCalls().filter(call => call.includes(parent.short_id) && call.startsWith("show"))).toEqual([]);
	await after.drain();
});

test("a failed untracked child with no summary on a restarted sidecar still gets its failure posted on the plan parent", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => {
		const child = await l.child(0);
		session = child.session;
		await child.shell("echo counted");
	});
	await s.drain();
	const after = restarted(s);
	await after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "error", child_summary: "" }));
	await after.drain();
	expect((await show(parent.short_id)).comments.map((c: any) => c.body).join("\n")).toContain("Failed:");
});

test("a restarted sidecar whose lead bind failed records the child's exit, posts no report and makes no second plan parent", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	await s.drain();
	const flaky = loggingKata();
	const after = sidecar({ options: { executable: flaky.path } }, s.dataDir);
	flaky.refuse("show *", internalFailure("show failed"));
	await after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	await after.drain();
	expect((await show(parent.short_id)).comments.map((c: any) => c.body).join("\n")).not.toContain("alpha printed");
	expect(flaky.kataCalls().filter(call => call.startsWith("create"))).toEqual([]);
	expect(savedOf(after, l.id).delegates.find(record => record.exited)?.exited).toBe("completed");
	expect(await sessionParents("hermes", l.id)).toHaveLength(1);
}, 40_000);

test("a stop whose lead bind failed leaves the lead's own start to its next event, which binds and posts the waiting reports once", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	const sessions: string[] = [];
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { sessions.push((await l.child(0)).session); });
	await l.delegate({ action: "list", goal: "Count them again." }, async () => { sessions.push((await l.child(0)).session); });
	await s.drain();
	const flaky = loggingKata();
	const after = sidecar({ options: { executable: flaky.path } }, s.dataDir);
	const stop = (session: string, summary: string) => after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: summary }));
	flaky.refuse("show *", internalFailure("show failed"));
	await stop(sessions[0], "alpha printed");
	flaky.refuse(undefined);
	const bound = flaky.kataCalls().length;
	await after.send("pre_llm_call", fixture("todo", "pre_llm_call", 0, { session_id: l.id, task_id: l.id }));
	await after.drain();
	// The lead's own event still made its start: it read the plan parent.
	expect(flaky.kataCalls().slice(bound).filter(call => call.startsWith(`show ${PROJECT}#${parent.short_id}`)).length).toBeGreaterThan(0);
	await stop(sessions[1], "beta printed");
	await after.drain();
	expect(flaky.kataCalls().filter(call => call.startsWith("create"))).toEqual([]);
	expect(await sessionParents("hermes", l.id)).toHaveLength(1);
	const text = (await show(parent.short_id)).comments.map((c: any) => c.body).join("\n");
	expect(text.split("alpha printed").length - 1).toBe(1);
	expect(text.split("beta printed").length - 1).toBe(1);
}, 40_000);

test("a stop whose lead bind found Kata down does not use up the once-per-core bind: the next stop binds again and posts both reports", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	const sessions: string[] = [];
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { sessions.push((await l.child(0)).session); });
	await l.delegate({ action: "list", goal: "Count them again." }, async () => { sessions.push((await l.child(0)).session); });
	await s.drain();
	let binds = 0;
	const flaky = loggingKata();
	const after = sidecar({ options: { executable: flaky.path }, onStopBind: () => { binds++; } }, s.dataDir);
	const stop = (session: string, summary: string) => after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: summary }));
	flaky.refuse("show *", daemonUnavailable());
	await stop(sessions[0], "alpha printed");
	flaky.refuse(undefined);
	await stop(sessions[1], "beta printed");
	await after.drain();
	expect(binds).toBe(2);
	const text = (await show(parent.short_id)).comments.map((c: any) => c.body).join("\n");
	expect(text.split("alpha printed").length - 1).toBe(1);
	expect(text.split("beta printed").length - 1).toBe(1);
}, 40_000);

test("a second untracked child's stop after a failed bind on an explicit plan parent waits: no second parent, and both reports post on it once the lead binds", async () => {
	const parentRef = `${PROJECT}#${await issue("Hermes explicit parent")}`;
	process.env.KATA_REF = parentRef;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const sessions: string[] = [];
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { sessions.push((await l.child(0)).session); });
	await l.delegate({ action: "list", goal: "Count them again." }, async () => { sessions.push((await l.child(0)).session); });
	await s.drain();
	// The parent was the lead's own choice, not the restarted sidecar's configuration: it is the saved one.
	delete process.env.KATA_REF;
	const flaky = loggingKata();
	const after = sidecar({ options: { executable: flaky.path } }, s.dataDir);
	const stop = (session: string, summary: string) => after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: summary }));
	flaky.refuse("show *", daemonUnavailable());
	await stop(sessions[0], "alpha printed");
	await stop(sessions[1], "beta printed");
	await after.drain();
	expect(flaky.kataCalls().filter(call => call.startsWith("create"))).toEqual([]);
	expect(await sessionParents("hermes", l.id)).toHaveLength(0);
	expect((await show(parentRef)).comments.map((c: any) => c.body).join("\n")).not.toContain("alpha printed");
	flaky.refuse(undefined);
	await after.send("pre_llm_call", fixture("todo", "pre_llm_call", 0, { session_id: l.id, task_id: l.id }));
	await after.drain();
	expect(flaky.kataCalls().filter(call => call.startsWith("create"))).toEqual([]);
	expect(await sessionParents("hermes", l.id)).toHaveLength(0);
	const text = (await show(parentRef)).comments.map((c: any) => c.body).join("\n");
	expect(text.split("alpha printed").length - 1).toBe(1);
	expect(text.split("beta printed").length - 1).toBe(1);
}, 40_000);

test("an untracked child's stop on a sidecar that did not restart runs no bind of the lead's session", async () => {
	let binds = 0;
	const s = sidecar({ onStopBind: () => { binds++; } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	await s.drain();
	await s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	await s.drain();
	expect(binds).toBe(0);
	expect((await show(parent.short_id)).comments.map((c: any) => c.body).join("\n")).toContain("alpha printed");
});

test("untracked children stopping at once on a restarted sidecar bind the lead's session once; each report lands", async () => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	const [parent] = await sessionParents("hermes", l.id);
	const sessions: string[] = [];
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { for (const index of [0, 1, 2]) sessions.push((await l.child(index)).session); });
	await s.drain();
	let binds = 0;
	const after = sidecar({ onStopBind: () => { binds++; } }, s.dataDir);
	await Promise.all(sessions.map((session, i) => after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: `report ${i} printed` }))));
	await after.drain();
	expect(binds).toBe(1);
	const text = (await show(parent.short_id)).comments.map((c: any) => c.body).join("\n");
	for (const i of [0, 1, 2]) expect(text).toContain(`report ${i} printed`);
	await s.drain();
});

test("a lead's session end binds the lead and posts the report an untracked child left waiting", async () => {
	const short = await issue("Hermes end parent");
	// The lead's parent is its KATA_REF; the sidecar that sees its end has no such variable.
	process.env.KATA_REF = `${PROJECT}#${short}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	delete process.env.KATA_REF;
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	await s.drain();
	const flaky = loggingKata();
	const after = sidecar({ options: { executable: flaky.path } }, s.dataDir);
	flaky.refuse("show *", internalFailure("show failed"));
	await after.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	flaky.refuse(undefined);
	expect((await show(short)).comments.map((c: any) => c.body).join("\n")).not.toContain("alpha printed");
	await after.send("on_session_finalize", fixture("write", "on_session_finalize", 0, { session_id: l.id }));
	await after.drain();
	const text = (await show(short)).comments.map((c: any) => c.body).join("\n");
	expect(text.split("alpha printed").length - 1).toBe(1);
}, 40_000);

test("a child that stops after its lead's session ended has its exit recorded and its report posted; the root stays ended", async () => {
	const short = await issue("Hermes late parent");
	process.env.KATA_REF = `${PROJECT}#${short}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	delete process.env.KATA_REF;
	const parent = { short_id: short };
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	await l.finalize();
	await s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	await s.drain();
	expect((await show(parent.short_id)).comments.map((c: any) => c.body).join("\n")).toContain("alpha printed");
	const saved = JSON.parse(readFileSync(path.join(s.dataDir, `${l.id}.json`), "utf8"));
	expect(saved.ended).toBe(true);
}, 40_000);

/** A lead on a plan parent from its KATA_REF, with one untracked child, on a sidecar that restarted since: its stop names the child. */
async function untrackedChild() {
	const short = await issue("Hermes queued parent");
	process.env.KATA_REF = `${PROJECT}#${short}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	delete process.env.KATA_REF;
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	const stop = () => s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	return { short, s, l, stop };
}
const endedOf = (s: Sidecar, l: { id: string }): boolean => JSON.parse(readFileSync(path.join(s.dataDir, `${l.id}.json`), "utf8")).ended;

test("a child's stop that arrives while the lead's end is queued still has its exit recorded and its report posted", async () => {
	const { short, s, l, stop } = await untrackedChild();
	const ending = l.finalize();
	const stopping = stop();
	await Promise.all([ending, stopping]);
	await s.drain();
	expect((await show(short)).comments.map((c: any) => c.body).join("\n")).toContain("alpha printed");
	expect(endedOf(s, l)).toBe(true);
}, 40_000);

test("a child's stop queued behind the prompt that resumes its ended lead runs on the live session and does not end it", async () => {
	const short = await issue("Hermes resumed parent");
	process.env.KATA_REF = `${PROJECT}#${short}`;
	const kataLog = loggingKata();
	const s = sidecar({ options: { executable: kataLog.path } }), l = lead(s);
	await l.prompt();
	delete process.env.KATA_REF;
	let session = "";
	await l.delegate({ action: "list", goal: "Count the files." }, async () => { session = (await l.child(0)).session; });
	await l.finalize();
	const resuming = l.prompt();
	const stopping = s.send("subagent_stop", fixture("delegate-joined", "subagent_stop", 0, { parent_session_id: l.id, child_session_id: session, child_status: "completed", child_summary: "alpha printed" }));
	await Promise.all([resuming, stopping]);
	await s.drain();
	// After the report, the one read of the plan parent is the post's own; an end of the session would audit it with another.
	const calls = kataLog.kataCalls();
	expect(calls.slice(calls.findIndex(call => call.startsWith("comment")) + 1).filter(call => call.startsWith("show"))).toHaveLength(1);
	expect((await show(short)).comments.map((c: any) => c.body).join("\n")).toContain("alpha printed");
	expect(endedOf(s, l)).toBe(false);
}, 40_000);

test("a second claim the plan keeps its parent against is told with the claim's result, once, and a repeat or failed claim is not", async () => {
	const first = `${PROJECT}#${await issue("Hermes plan parent")}`, second = `${PROJECT}#${await issue("Hermes second claim")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
	const claim = async (ref: string, exit_code = 0) => { const told = await l.tool({ args: { command: `kata claim ${ref}` }, result: JSON.stringify({ output: exit_code ? "ERR claim already_claimed" : "claimed", exit_code, error: null }) }); await s.drain(); return told ?? ""; };
	await claim(first);
	await l.todo(plan(["1", "Step one"]));
	await claim(first);
	const told = await claim(second);
	expect(told).toContain(`claimed ${second}`);
	expect(told).toContain(`under ${first}`);
	expect((await l.todo(plan(["1", "Step one"], ["2", "Step two"]))).result ?? "").not.toContain("is not the plan parent");
	expect(await claim(second)).not.toContain("still adds");
	expect((await l.todo(plan(["1", "Step one"], ["2", "Step two"], ["3", "Step three"]))).result ?? "").not.toContain("is not the plan parent");
});

test("Hermes moves a finished plan to the claimed issue: the same list again recreates nothing, a new step goes under it", async () => {
	const first = `${PROJECT}#${await issue("Hermes finished parent")}`, second = `${PROJECT}#${await issue("Hermes next parent")}`;
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
	const claim = async (ref: string) => { const told = await l.tool({ args: { command: `kata claim ${ref}` }, result: JSON.stringify({ output: "claimed", exit_code: 0, error: null }) }); await s.drain(); return told ?? ""; };
	await claim(first);
	await l.todo(plan(["1", "Old step"]));
	await kata(["close", refOf((await show(first)).children[0]), "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed.", "--json"]);
	await l.todo(plan(["1", "Old step", "completed"]));
	expect(await claim(second)).toContain(`go under ${second}`);
	await l.todo(plan(["1", "Old step", "completed"]));
	await l.todo(plan(["1", "Old step", "completed"], ["2", "New step"]));
	expect((await show(second)).children.map((c: any) => c.title)).toEqual(["New step"]);
});

test("Hermes tells the model of a step Kata refused to create, on the call's result", async () => {
	const wrapper = kataWrapper(mkdtempSync(path.join(scratch, "refused-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const s = sidecar({ options: { executable: wrapper.path } }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Step one"]));
	wrapper.refuse("create*", { code: 1, stderr: "create refused by the test" });
	const told = await l.todo(plan(["1", "Step one"], ["2", "Refused step"]));
	expect(told.result).toContain("create refused by the test");
});

test("a restarted Hermes frees the item of a subagent that went with the old process", async () => {
	const gone = spawnSync(process.execPath, ["-e", ""]).pid;
	const s = sidecar({ pid: gone }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	await l.delegate({ goal: 'Work on "Solo step".' }, async () => { await l.child(0); });
	await s.drain();
	const after = sidecar({ start: "hermes-again" }, s.dataDir), back = lead(after, l.id);
	await back.prompt(false);
	expect(await back.delegate({ goal: 'Work on "Solo step".' })).toBeNull();
	await after.drain();
});

test("items completed while Kata is away are each named once, also on a plan that has its parent", async () => {
	const flaky = kataWrapper(mkdtempSync(path.join(scratch, "away-")), { target: process.env.KATA_TEST_EXECUTABLE! });
	const l = lead(sidecar({ options: { executable: flaky.path } }));
	await l.prompt();
	const list = (status: string) => ({ todos: [{ id: "1", content: "Read the parser", status }, { id: "2", content: "Write the parser", status }] });
	await l.todo(list("pending"));
	flaky.kataDown();
	await l.todo(list("completed"));
	flaky.kataDown(false);
	// An unchanged list is not mirrored again, so the next write is a changed one.
	const next = list("completed");
	next.todos.push({ id: "3", content: "Report on the parser", status: "pending" });
	const back = (await l.todo(next)).result ?? "";
	for (const content of ["Read the parser", "Write the parser"]) expect(count(back, `"${content}" was completed while Kata was unreachable`)).toBe(1);
});

test.each([
	["a container gives the new Hermes the old pid", (s: Sidecar, id: string) => {}],
	["the release before saved no process for the subagent", (s: Sidecar, id: string) => {
		const file = path.join(s.dataDir, `${id}.json`), { runs: _runs, ...saved } = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify(saved));
		const earlier = new Date(Date.now() - 60 * 60_000);
		utimesSync(file, earlier, earlier);
	}],
])("a restarted Hermes frees a subagent's item when %s", async (_name, before) => {
	const s = sidecar(), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	await l.delegate({ goal: 'Work on "Solo step".' }, async () => { await l.child(0); });
	await s.drain();
	before(s, l.id);
	const after = sidecar({ start: "hermes-again" }, s.dataDir), back = lead(after, l.id);
	await back.prompt(false);
	expect(await back.delegate({ goal: 'Work on "Solo step".' })).toBeNull();
	await after.drain();
});

// A lead whose subagent works "Solo step" under the sidecar of the Hermes process `start`, which is still running.
async function running(start: string) {
	const s = sidecar({ start }), l = lead(s);
	await l.prompt();
	await l.todo(plan(["1", "Solo step"]));
	await l.delegate({ goal: 'Work on "Solo step".' }, async () => { await l.child(0); });
	return { s, id: l.id, beat: path.join(s.dataDir, `runner-${start}.beat`) };
}

test("another Hermes process's subagent keeps its item until that process's file stays old through a refresh of this one's own", async () => {
	const { s, id, beat } = await running("hermes-other");
	let refresh = () => {};
	const after = sidecar({ onBeat: beat => { refresh = beat; } }, s.dataDir), back = lead(after, id);
	const solo = () => back.delegate({ goal: 'Work on "Solo step".' });
	await back.prompt(false);
	expect((await solo())?.action).toBe("block");
	const earlier = new Date(Date.now() - 60 * 60_000);
	utimesSync(beat, earlier, earlier);
	await back.prompt(false);
	expect((await solo())?.action).toBe("block");
	refresh();
	await back.prompt(false);
	expect(await solo()).toBeNull();
	await after.drain();
});

test("a process that cannot write its own beat file frees nothing", async () => {
	const { s, id, beat } = await running("hermes-unwritable-peer");
	rmSync(beat);
	mkdirSync(path.join(s.dataDir, "runner-hermes-start.beat"));
	const after = sidecar({}, s.dataDir), back = lead(after, id);
	await back.prompt(false);
	expect((await back.delegate({ goal: 'Work on "Solo step".' }))?.action).toBe("block");
	await after.drain();
});

test("a beat file that cannot be removed does not stop the drain", async () => {
	const s = sidecar({ start: "hermes-stuck" }, undefined, { ...LOCAL, oneshot: true }), o = lead(s);
	await o.prompt();
	const beat = path.join(s.dataDir, "runner-hermes-stuck.beat");
	rmSync(beat);
	mkdirSync(beat);
	await s.drain();
	expect(await hasEnded(restarted(s), o.id)).toBe(true);
});

test("the sweep removes a beat file older than a day, once it stays old through a refresh of this process's own", async () => {
	const dataDir = mkdtempSync(path.join(scratch, "data-")), file = path.join(dataDir, "runner-killed.beat");
	writeFileSync(file, "0");
	const earlier = new Date(Date.now() - 48 * 60 * 60_000);
	utimesSync(file, earlier, earlier);
	// Swept after the beat files are listed, so its removal says they were.
	const ended = path.join(dataDir, "long-ended.json");
	writeFileSync(ended, JSON.stringify({ entries: [], delegates: [], surface: "local", compacted: false, ended: true, lists: {} }));
	utimesSync(ended, new Date(0), new Date(0));
	let refresh = () => {};
	sidecar({ onBeat: beat => { refresh = beat; } }, dataDir);
	await poll(async () => existsSync(ended), there => !there, 5_000);
	await Bun.sleep(50);
	expect(existsSync(file)).toBe(true);
	refresh();
	refresh();
	expect(existsSync(file)).toBe(false);
});

test("a write by a release before counts though this process has saved the session since", async () => {
	const { s, id } = await running("hermes-before-writing");
	const file = path.join(s.dataDir, `${id}.json`), { runs: _runs, ...saved } = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify(saved));
	const after = sidecar({}, s.dataDir), back = lead(after, id), now = Date.now();
	await back.prompt(false);
	const later = new Date(now + 10 * 60_000);
	utimesSync(file, later, later);
	await back.todo(plan(["1", "Solo step"]));
	const clock = spyOn(Date, "now").mockReturnValue(now + 12 * 60_000);
	try {
		await back.prompt(false);
		expect((await back.delegate({ goal: 'Work on "Solo step".' }))?.action).toBe("block");
	} finally { clock.mockRestore(); }
	await after.drain();
});

test("a subagent saved by a release before keeps its item while the session file was just written", async () => {
	const { s, id } = await running("hermes-before");
	const file = path.join(s.dataDir, `${id}.json`), { runs: _runs, ...saved } = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify(saved));
	const after = sidecar({}, s.dataDir), back = lead(after, id);
	await back.prompt(false);
	expect((await back.delegate({ goal: 'Work on "Solo step".' }))?.action).toBe("block");
	await after.drain();
});

test("a shim that names no process frees nothing", async () => {
	const { s, id, beat } = await running("hermes-old-shim");
	rmSync(beat);
	const after = sidecar({ start: undefined }, s.dataDir), back = lead(after, id);
	await back.prompt(false);
	expect((await back.delegate({ goal: 'Work on "Solo step".' }))?.action).toBe("block");
	await after.drain();
});
