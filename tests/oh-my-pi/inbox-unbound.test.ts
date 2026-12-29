import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import path from "node:path";
import { shortened, until } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { v2Fixture } from "./v2-fixture";
import { clearTranscriptEnv, ompHost } from "./omp-host";
import { daemonUnavailable } from "../support/kata-errors";

// The session inbox in a folder with no `.kata.toml`: Kata has no project to resolve there, so the plugin names one (the plan's) or reads every project.
const { outside, cwd, kata, issue, run, scratch } = v2Fixture();
const promptText = (result: any) => [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n");
const row = (text: string, label: string) => text.split("\n").find(line => line.startsWith(label))!.slice(11);
const inboxCalls = (app: { calls: string[][] }) => app.calls.filter(a => a[0] === "inbox");

const apps: { event(name: string): Promise<unknown> }[] = [];
let sessions = 0;
const open = async (address: string, options: { live?: boolean; folder?: string; before?: (args: string[], opts: any) => unknown } = {}) => {
	process.env.KATA_INBOX_USER = address;
	if (options.live === false) process.env.KATA_OMP_LIVE_INBOX = "0";
	const sent: unknown[][] = [];
	const sid = `plain-${++sessions}-${Date.now()}`;
	const app = ompHost({ run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), cwd: options.folder ?? outside, sid, before: options.before, sessionFile: `${scratch}/${sid}.jsonl`,
		sendUserMessage: (...args: unknown[]) => { sent.push(args); app.ctx.sessionManager.getBranch().push({ type: "message", message: { role: "user", content: [{ type: "text", text: String(args[0]) }] } }); }, afterEvent: clearTranscriptEnv });
	apps.push(app);
	Object.assign(app.ctx, { hasUI: true });
	await app.event("session_start");
	const status = async () => { await app.commands.get("kata").handler("status", app.ctx); return String(app.notices.filter((n: unknown[]) => n[1] === "info").at(-1)?.[0]); };
	return Object.assign(app, { sent, status });
};
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

test("before a plan exists the live inbox reads and follows every project, and /kata status shows no failed read", async () => {
	const address = "v2-builder/plain-live", app = await open(address);
	expect(await until(() => inboxCalls(app).length > 0)).toBe(true);
	const [first] = inboxCalls(app);
	expect(first).toContain("--all");
	expect(first).not.toContain("--workspace");
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "plain-live-ping-3317", "--json"]);
	// The stream is the only way this reaches the session: nothing reads on a turn while the follower runs.
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(String(app.sent[0][0])).toContain("plain-live-ping-3317");
	expect(String(app.sent[0][0])).toContain(`kata notify v2test#${ref} --to ${address} --clear`);
	const status = await app.status();
	expect(status).not.toContain("read failed");
	expect(row(status, "requests")).toContain("1 trusted");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("/kata status names Kata's error code when the inbox read fails", async () => {
	const refused = { code: 4, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", code: "project_not_initialized", message: "no project here", exit_code: 4 } }) };
	const app = await open("v2-builder/plain-refused", { live: false, before: args => args[0] === "inbox" ? refused : undefined });
	const status = await app.status();
	expect(row(status, "requests")).toContain("project_not_initialized");
});

test("the live inbox follows the plan's project once a plan exists, and a request in it is delivered", async () => {
	const address = "v2-builder/plain-rescope", app = await open(address);
	expect(await until(() => inboxCalls(app).some(call => call.includes("--all")))).toBe(true);
	const parent = await app.init(["Plain folder task"]);
	const project = parent.split("#")[0];
	expect(await until(() => inboxCalls(app).some(call => call[call.indexOf("--project") + 1] === project))).toBe(true);
	await kata(["notify", parent, "--to", address, "--message", "plain-rescope-ping-4471", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(String(app.sent[0][0])).toContain("plain-rescope-ping-4471");
	await kata(["notify", parent, "--to", address, "--clear", "--json"]);
});

test("a request delivered before the plan exists is not repeated once the stream follows the plan's project", async () => {
	// The plan goes to the project the request lives in, so the new scope still lists it.
	process.env.KATA_DEFAULT_PROJECT = "v2test";
	const address = "v2-builder/plain-told", app = await open(address);
	expect(await until(() => inboxCalls(app).some(call => call.includes("--all")))).toBe(true);
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "plain-told-5501", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	const parent = await app.init(["Plain folder task"]);
	const project = parent.split("#")[0];
	expect(await until(() => inboxCalls(app).some(call => call[call.indexOf("--project") + 1] === project))).toBe(true);
	// The follower and what the model was told survived the new scope: the request is still listed by `/kata inbox`, and no prompt carries it.
	const turn = await app.event("before_agent_start", { systemPrompt: ["base"] });
	expect(promptText(turn)).not.toContain("plain-told-5501");
	await app.commands.get("kata").handler("inbox", app.ctx);
	expect(String(app.notices.filter((n: unknown[]) => n[1] === "info").at(-1)?.[0])).toContain("plain-told-5501");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

// Token identity mode: the daemon ignores the client's KATA_AUTHOR, so `kata whoami` is what names the actor before a plan exists.
const whoamiAs = (reply: unknown) => (args: string[]) => args[0] === "whoami" ? { code: 0, stdout: JSON.stringify(reply), stderr: "" } : undefined;
const tokenWhoami = { kata_api_version: 1, actor: "token-actor", source: "daemon", client_actor: "local", client_source: "USER" };

test("with no plan, a request from the daemon's token actor is delivered and /kata status shows that actor confirmed", async () => {
	const address = "token-actor/plain-token", app = await open(address, { live: false, before: whoamiAs(tokenWhoami) });
	const ref = await issue();
	expect((await run(["notify", ref, "--to", address, "--message", "token-ping-7731", "--json"], cwd, 5000, { KATA_AUTHOR: "token-actor" })).code).toBe(0);
	const turn = await app.event("before_agent_start", { systemPrompt: ["base"] });
	expect(promptText(turn)).toContain("token-ping-7731");
	expect(row(await app.status(), "actor")).toBe("token-actor");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("with no plan, a whoami that does not name a daemon actor leaves the request from another actor out and the local actor unconfirmed", async () => {
	const address = "v2-builder/plain-nodaemon", app = await open(address, { live: false, before: whoamiAs({ actor: "token-actor", source: "env" }) });
	const ref = await issue();
	expect((await run(["notify", ref, "--to", address, "--message", "token-ping-7732", "--json"], cwd, 5000, { KATA_AUTHOR: "token-actor" })).code).toBe(0);
	const turn = await app.event("before_agent_start", { systemPrompt: ["base"] });
	expect(promptText(turn)).not.toContain("token-ping-7732");
	expect(await app.status()).toContain("(not confirmed by Kata yet)");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("with no plan, a failing, malformed or blank whoami falls back to the local actor, and is asked again until a daemon actor is named", async () => {
	let reply: any = { code: 1, stdout: "", stderr: "boom" };
	const address = "v2-builder/plain-late", app = await open(address, { live: false, before: args => args[0] === "whoami" ? reply : undefined });
	const asked = () => app.calls.filter(a => a[0] === "whoami").length;
	expect(await app.status()).toContain("(not confirmed by Kata yet)");
	for (const bad of [{ code: 0, stdout: "not json", stderr: "" }, { code: 0, stdout: JSON.stringify({ actor: " ", source: "daemon" }), stderr: "" }]) {
		reply = bad;
		const before = asked();
		expect(await app.status()).toContain("(not confirmed by Kata yet)");
		expect(asked()).toBeGreaterThan(before);
	}
	reply = whoamiAs(tokenWhoami)(["whoami"]);
	expect(row(await app.status(), "actor")).toBe("token-actor");
	const confirmed = asked();
	await app.status();
	expect(asked()).toBe(confirmed);
});

test("with no plan, a whoami that hangs past its limit falls back to the local actor, and is asked again rather than remembered", shortened(LIMITS, "whoamiMs", 150, async () => {
	// A host kills a call at its timeout and reports it killed; a call given no timeout would never end.
	let hang = true;
	const address = "v2-builder/plain-hang", app = await open(address, { live: false, before: (args, opts) => args[0] !== "whoami" ? undefined : hang
		? new Promise(resolve => setTimeout(() => resolve({ code: 1, stdout: "", stderr: "killed", killed: true }), opts.timeout ?? 60_000))
		: whoamiAs(tokenWhoami)(args) });
	const asked = () => app.calls.filter(a => a[0] === "whoami").length;
	expect(await app.status()).toContain("(not confirmed by Kata yet)");
	const first = asked();
	expect(first).toBeGreaterThan(0);
	expect(await app.status()).toContain("(not confirmed by Kata yet)");
	expect(asked()).toBeGreaterThan(first);
	hang = false;
	expect(row(await app.status(), "actor")).toBe("token-actor");
}));

test("/kata ready in a folder Kata has no project for says so, and lists the plan's project once there is a plan", async () => {
	const app = await open("v2-builder/plain-ready", { live: false, folder: mkdtempSync(`${scratch}/no-project-`) });
	const ready = async () => { await app.commands.get("kata").handler("ready", app.ctx); return String(app.notices.at(-1)?.[0]); };
	expect(await ready()).toContain("Kata has no project for this folder yet");
	expect(app.calls.filter(args => args[0] === "ready")).toEqual([]);
	const parent = await app.init(["Plain ready task"]);
	expect(await ready()).toContain(` in ${parent.split("#")[0]}`);
});

test("/kata ready lists no other folder's project that has this folder's name, and names a configured project Kata does not know", async () => {
	const taken = `omp-v2-taken-${Date.now()}`, folder = path.join(mkdtempSync(`${scratch}/same-name-`), taken);
	mkdirSync(folder);
	await kata(["projects", "create", taken, "--json"]);
	await kata(["create", "Another folder's ticket", "--project", taken, "--json"]);
	let down = false;
	const app = await open("v2-builder/plain-taken", { live: false, folder, before: () => down ? daemonUnavailable() : undefined });
	const ready = async () => { await app.commands.get("kata").handler("ready", app.ctx); return app.notices.at(-1); };
	expect(await ready()).toEqual([expect.stringContaining("Kata has no project for this folder yet"), "info"]);
	// An outage is told as one, the first time and once the session knows of it.
	down = true;
	for (let i = 0; i < 2; i++) expect(await ready()).toEqual([expect.stringContaining("Kata could not answer /kata"), "warning"]);
	down = false;
	process.env.KATA_DEFAULT_PROJECT = "no-such-project";
	try { expect(await ready()).toEqual([expect.stringContaining('KATA_DEFAULT_PROJECT="no-such-project"'), "warning"]); }
	finally { delete process.env.KATA_DEFAULT_PROJECT; }
});

test("/kata ready lists the project another session's first plan gave the folder, and names a plan project Kata no longer knows", async () => {
	// In a repository without a remote the project is the repository's, whatever subfolder the session is in.
	const repo = mkdtempSync(`${scratch}/shared-`), folder = path.join(repo, "sub");
	mkdirSync(folder);
	expect(Bun.spawnSync(["git", "init", "-q", repo]).exitCode).toBe(0);
	let renamed = false;
	const app = await open("v2-builder/plain-early", { live: false, folder });
	const later = await open("v2-builder/plain-later", { live: false, folder, before: args => renamed && args[0] === "ready"
		? { code: 4, stdout: "", stderr: JSON.stringify({ error: { kind: "not_found", code: "project_not_initialized", message: "project old-name is not registered", exit_code: 4 } }) } : undefined });
	const ready = async (session: typeof app) => { await session.commands.get("kata").handler("ready", session.ctx); return session.notices.at(-1); };
	expect((await ready(app))![0]).toContain("Kata has no project for this folder yet");
	const parent = await later.init(["Planned by the other session"]);
	expect((await ready(app))![0]).toContain(` in ${parent.split("#")[0]}`);
	expect(await app.status()).toContain(`plans go to ${parent.split("#")[0]})`);
	// A session that knew the project by its old name follows a rename.
	const known = await open("v2-builder/plain-known", { live: false, folder }), name = `omp-v2-renamed-${Date.now()}`;
	await kata(["projects", "rename", parent.split("#")[0], name, "--json"]);
	expect((await ready(known))![0]).toContain(` in ${name}`);
	expect(await known.status()).toContain(`plans go to ${name})`);
	renamed = true;
	expect(await ready(later)).toEqual([expect.stringContaining("project old-name is not registered"), "warning"]);
});
