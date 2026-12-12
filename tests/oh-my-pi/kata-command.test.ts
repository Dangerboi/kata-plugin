import { afterEach, expect, test } from "bun:test";
import { eventually, realKata, unique } from "../support/kata-fixture";
import { ompHost, setPluginSettings } from "./omp-host";
import { TRANSCRIPT_ENV } from "../../core/platform";
import { executableSettingOf } from "../../core/settings";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import type { SessionView, StartupProblem } from "../../core/session-status";
import { inboxText, kataCommand, STATUS_POINTER, startupText, statusText, USAGE } from "../../core/session-status";
import { daemonUnavailable } from "../support/kata-errors";

// `/kata status|inbox`: the text from plain views, then omp wiring against a real Kata.
// pi's wiring is in tests/pi/pi-kata-command.test.ts, Claude Code's in tests/claude-code/claude-ui.test.ts.

const view = (over: Partial<SessionView> = {}): SessionView => ({
	workspace: "/home/a/repo", scope: "bound", outage: "", project: "v2test", actor: "alice", teammate: "lead",
	inbox: { address: "alice/lead", delivery: "per prompt" }, refs: ["kp#12", "kp#14"], contract: 1834,
	counts: { trusted: 2, foreign: 1 }, settings: { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false },
	versions: { plugin: "1.2.3", kata: { version: "0.24.0", meets: true }, host: "omp 19.4.0" }, ...over,
});

test("/kata status prints one label-value line each", () => {
	expect(statusText(view())).toBe([
		"workspace  /home/a/repo (project v2test)",
		"actor      alice",
		"teammate   lead",
		"inbox      alice/lead · per prompt",
		"refs       kp#12, kp#14",
		"contract   1834 bytes",
		"requests   2 trusted · 1 request from another actor not shown",
		"settings   executable=kata · ref guard on · live inbox off · debug off · contract source built-in",
		"versions   plugin 1.2.3 · kata 0.24.0 · omp 19.4.0",
		"More: kata doctor",
	].join("\n"));
});

test("/kata status says what Kata's hook supplies where the plugin leaves the contract and the inbox to it", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "claude" } as const;
	expect(lines(view({ ...left, hook: { kind: "hook", scope: "user" } }))).toMatchObject({ contract: "kata hook (user)", inbox: "alice/lead · kata hook (user)" });
	expect(lines(view({ ...left, hook: { kind: "hook", scope: "project" } })).contract).toBe("kata hook (project)");
	expect(lines(view({ ...left, hook: { kind: "none" } }))).toMatchObject({ contract: "none — run kata agent-hook install claude", inbox: "alice/lead · none — run kata agent-hook install claude" });
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "none" } })).contract).toBe("none — run kata agent-hook install opencode");
	expect(lines(view({ ...left, hook: { kind: "unknown", reason: "kata agent-hook status failed: boom" } })).contract).toBe("unknown — kata agent-hook status failed: boom");
	expect(lines(view({ contract: "off" })).contract).toBe("off — kata agent-hook supplies it");
});

test("/kata status names the install that adds the contract where Kata's hook writes attention only", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "claude" } as const;
	expect(lines(view({ ...left, hook: { kind: "attention", scope: "user" } })).contract).toBe("attention only (user) — turn on the plugin's contract option, or run kata agent-hook install claude");
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "attention", scope: "project" } })).contract).toBe("attention only (project) — run kata agent-hook install opencode");
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "attention", scope: "user" } })).requests).toBe("attention only (user) — run kata agent-hook install opencode");
});

test("with no Kata hook behind it, /kata status and /kata inbox do not say Kata supplies the inbox", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "pi" } as const;
	expect(lines(view({ ...left, hook: { kind: "none" } })).requests).toBe("none — run kata agent-hook install pi");
	expect(lines(view({ ...left, hook: { kind: "unknown", reason: "boom" } })).requests).toBe("unknown — boom");
	expect(lines(view({ ...left, hook: { kind: "loaded" } })).requests).toContain("Kata supplies the inbox");
	const none = inboxText({ address: "alice/lead", native: true, unsupplied: { kind: "none", text: "run kata agent-hook install pi" }, text: "\n- issue=\"kp#1\" message=\"hi\"" });
	expect(none).toStartWith('Kata inbox for "alice/lead"');
	expect(none).toContain("run kata agent-hook install pi");
	expect(none).not.toContain("Kata supplies");
	expect(none).toContain('- issue="kp#1" message="hi"');
	const unknown = inboxText({ address: "alice/lead", native: true, unsupplied: { kind: "unknown", text: "boom" }, text: "" });
	expect(unknown).toStartWith('Kata inbox for "alice/lead"');
	expect(unknown).toContain("unknown");
	expect(unknown).toContain("unknown (boom)");
	expect(unknown).not.toContain("without that filter");
	expect(unknown).toContain("empty");
});

test("/kata status shows a Kata below the minimum, one that proves no release, and one that never answered", () => {
	const versions = (kata: SessionView["versions"]["kata"]) => statusText(view({ versions: { plugin: "1.2.3", kata } })).split("\n").find(l => l.startsWith("versions"))!.slice(11);
	expect(versions({ version: "0.22.1", meets: false })).toStartWith(`plugin 1.2.3 · kata 0.22.1 (below ${MINIMUM_VERSION})`);
	expect(versions({ version: "dev", meets: undefined })).toStartWith("plugin 1.2.3 · kata dev (unproven)");
	expect(versions({ version: undefined, meets: undefined })).toStartWith("plugin 1.2.3 · kata unproven (reports no version)");
	expect(versions(undefined)).toBe("plugin 1.2.3 · kata unknown");
});

test("/kata status shows an OpenCode below its minimum, and only that host", () => {
	const row = (versions: SessionView["versions"]) => statusText(view({ versions })).split("\n").find(l => l.startsWith("versions"))!.slice(11);
	expect(row({ plugin: "1.2.3", kata: { version: "0.24.0", meets: true }, host: "opencode 2.1.0", hostBelow: "2.2.7" })).toBe("plugin 1.2.3 · kata 0.24.0 · opencode 2.1.0 (below 2.2.7)");
	expect(row({ plugin: "1.2.3", kata: { version: "0.24.0", meets: true }, host: "opencode 2.4.5" })).toBe("plugin 1.2.3 · kata 0.24.0 · opencode 2.4.5");
});

test("/kata status names the fix beside each failing row and ends with the first one", () => {
	const lines = (v: SessionView) => statusText(v).split("\n");
	const row = (v: SessionView, label: string) => lines(v).find(l => l.startsWith(label))!;
	const last = (v: SessionView) => lines(v).at(-1)!;
	const setting = "kataExecutable or KATA_CLAUDE_EXECUTABLE";
	const notRun = view({ scope: "down", outageKind: "notRun", outage: "kata list could not run: x", settings: { executable: "kata", executableSetting: setting, refGuard: true, liveInbox: false, debug: false } });
	expect(row(notRun, "workspace")).toContain(setting);
	expect(last(notRun)).toStartWith("Next: Install Kata");
	const unreachable = view({ scope: "down", outageKind: "unreachable", outage: "daemon unreachable" });
	expect(row(unreachable, "workspace")).toContain("kata doctor");
	expect(last(unreachable)).toStartWith("Next: Run kata doctor");
	const below = view({ versions: { plugin: "1.2.3", kata: { version: "0.22.1", meets: false } } });
	expect(row(below, "versions")).toMatch(/upgrade/i);
	expect(last(below)).toStartWith("Next: Upgrade");
	expect(row(view({ versions: { plugin: "1.2.3", kata: { version: "dev", meets: undefined } } }), "versions")).toContain("Install a versioned release");
	// No kind: no fix on the row; a healthy view keeps the doctor pointer.
	expect(row(view({ scope: "down", outage: "x" }), "workspace")).not.toContain(" — ");
	expect(last(view())).toBe("More: kata doctor");
});

test("the footer's first fix is the hook row's when the contract is left to a Kata hook that is missing", () => {
	const none = statusText(view({ contract: "off", hook: { kind: "none" }, hookHarness: "claude" }));
	expect(none.split("\n").at(-1)).toBe("Next: Run kata agent-hook install claude.");
	expect(none).toContain("none — run kata agent-hook install claude");
	expect(statusText(view({ contract: "off", hook: { kind: "hook", scope: "user" }, hookHarness: "claude" })).split("\n").at(-1)).toBe("More: kata doctor");
});

test("every host names its executable option and variables from the registry", () => {
	expect(executableSettingOf("claude")).toBe("kataExecutable or KATA_CLAUDE_EXECUTABLE");
	expect(executableSettingOf("opencode")).toBe("executable or KATA_OPENCODE_EXECUTABLE");
	expect(executableSettingOf("dsh")).toBe("executable or KATA_DSH_EXECUTABLE");
	expect(executableSettingOf("omp")).toBe("KATA_OMP_EXECUTABLE");
	expect(executableSettingOf("pi")).toBe("KATA_PI_EXECUTABLE or KATA_OMP_EXECUTABLE");
});

test("a startup notice for a v-prefixed Kata version drops the v, as the status row does", () => {
	expect(startupText({ kind: "below", version: "v0.23.0" }, "X")).toStartWith("Kata 0.23.0 is below the minimum");
});

test("a startup notice names the problem, its fix and the status pointer, and never the model's context", () => {
	const setting = "KATA_PI_EXECUTABLE";
	for (const [problem, parts] of [
		[{ kind: "notRun", detail: "spawn kata ENOENT\nstack" }, ["cannot be started", "spawn kata ENOENT", `Install Kata ${MINIMUM_VERSION} or later`, setting]],
		[{ kind: "unreachable", detail: "daemon down" }, ["Kata is unreachable (daemon down)", "kata doctor"]],
		[{ kind: "below", version: "0.23.0" }, ["Kata 0.23.0 is below the minimum", "Upgrade Kata"]],
		[{ kind: "unproven", version: "dev" }, ["Kata dev does not prove its release", "Install a versioned release"]],
		[{ kind: "hook", hook: { kind: "none" }, harness: "claude" }, ["not set up for claude", "Run kata agent-hook install claude"]],
		[{ kind: "hook", hook: { kind: "attention", scope: "user" }, harness: "claude" }, ["Turn on the plugin's contract option, or run kata agent-hook install claude"]],
	] as const) {
		const text = startupText(problem as StartupProblem, setting);
		for (const part of parts) expect(text).toContain(part);
		expect(text).toEndWith(STATUS_POINTER);
		expect(text).not.toContain("\n");
	}
});

test("/kata status says when Kata has not confirmed the actor", () => {
	const actor = (v: SessionView) => statusText(v).split("\n").find(l => l.startsWith("actor"))!;
	expect(actor(view({ actorLocal: true }))).toBe("actor      alice (not confirmed by Kata yet)");
	expect(actor(view({ actorLocal: false }))).toBe("actor      alice");
});

test("/kata status names each missing piece", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const down = lines(view({ scope: "down", outage: "daemon unreachable\nmore", actor: undefined, actorError: "no actor\ntrace", teammate: "", refs: [], contract: "not-fetched", counts: undefined }));
	expect(down).toMatchObject({ workspace: "/home/a/repo (Kata unavailable: daemon unreachable)", actor: "unknown (no actor)", teammate: "none", refs: "none", contract: "not fetched yet", requests: "not read yet" });
	expect(lines(view({ scope: "unbound", project: "v2other" })).workspace).toBe("/home/a/repo (not a Kata workspace — plans go to v2other)");
	expect(lines(view({ inbox: { none: "unset" }, counts: undefined }))).toMatchObject({ inbox: "none — KATA_INBOX_USER is unset", requests: "none" });
	const personal = lines(view({ inbox: { none: "personal" }, counts: undefined })).inbox;
	expect(personal).toStartWith("none");
	expect(personal).toContain("KATA_INBOX_USER");
	expect(personal).toContain("<user>/<name>");
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "live" }, counts: { trusted: 0, foreign: 0 } }))).toMatchObject({ inbox: "alice/lead · live", requests: "none" });
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "failed" } }))).toMatchObject({ inbox: "alice/lead · last read failed", requests: "read failed" });
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "failed", code: "project_not_initialized" } })).requests).toBe("read failed: project_not_initialized");
	expect(lines(view({ contract: "off" })).contract).toBe("off — kata agent-hook supplies it");
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined }))).toMatchObject({ inbox: "alice/lead · kata supplies it", requests: "Kata supplies the inbox, without this plugin's actor filter" });
	expect(lines(view({ settings: { executable: "/opt/kata", executableSetting: "executable", refGuard: false, liveInbox: true, debug: true } })).settings).toBe("executable=/opt/kata · ref guard off · live inbox on · debug on · contract source built-in");
});

test("/kata status says to set KATA_TEAMMATE when the inbox address names one the setting does not", () => {
	const inbox = (v: SessionView) => statusText(v).split("\n").find(l => l.startsWith("inbox"))!.slice(11);
	const address = { inbox: { address: "fleet/lead", delivery: "per prompt" } } as const;
	expect(inbox(view({ ...address, teammate: "" }))).toStartWith("fleet/lead · per prompt · ");
	expect(inbox(view({ ...address, teammate: "" }))).toContain("KATA_TEAMMATE=lead");
	expect(inbox(view({ ...address, teammate: "lead" }))).toBe("fleet/lead · per prompt");
	expect(inbox(view({ ...address, teammate: " lead " }))).toBe("fleet/lead · per prompt");
	expect(inbox(view({ inbox: { address: "fleet/ lead ", delivery: "per prompt" }, teammate: "lead" }))).toBe("fleet/ lead  · per prompt");
	const other = inbox(view({ ...address, teammate: "other" }));
	expect(other).toStartWith("fleet/lead · per prompt · ");
	expect(other).toContain("KATA_TEAMMATE=other");
	expect(other).toContain("KATA_TEAMMATE=lead");
	expect(inbox(view({ inbox: { address: "fleet/lead", delivery: "kata" }, teammate: "" }))).toContain("kata supplies it · set KATA_TEAMMATE=lead");
	expect(inbox(view({ inbox: { address: "fleet", delivery: "per prompt" }, teammate: "" }))).toBe("fleet · per prompt");
	expect(inbox(view({ inbox: { none: "unset" }, teammate: "" }))).toStartWith("none");
	expect(inbox(view({ inbox: { none: "unset" }, teammate: "" }))).toContain("KATA_INBOX_USER is unset");
	expect(inbox(view({ ...address, teammate: "", scope: "down", outage: "gone" }))).toContain("set KATA_TEAMMATE=lead");
});

test("/kata status names the contract's source, its failure reason and the configured source setting", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const source = { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false, contractSource: "docs/contract.md" };
	expect(lines(view({ contractSource: "docs/contract.md", settings: source }))).toMatchObject({ contract: "1834 bytes from docs/contract.md", settings: "executable=kata · ref guard on · live inbox off · debug off · contract source docs/contract.md" });
	expect(lines(view({ contract: "not-fetched", contractError: "kata agent-contract-hook failed: boom" })).contract).toBe("unavailable — kata agent-contract-hook failed: boom");
	expect(lines(view({ contract: "not-fetched", contractError: "prompt source must be a text file", contractSource: "docs/contract.md", settings: source })).contract).toBe("unavailable from docs/contract.md — prompt source must be a text file");
});

test("/kata status names where a non-default setting came from, and warns between the settings and the versions", () => {
	const settings = { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false, sources: { liveInbox: "env:KATA_CLAUDE_LIVE_INBOX", executable: "option" }, warnings: ['KATA_REF_GUARD="disable" is not on/off; treated as on', "x wins over y"] };
	const text = statusText(view({ settings }));
	expect(text).toContain("settings   executable=kata (option) · ref guard on · live inbox off (KATA_CLAUDE_LIVE_INBOX) · debug off · contract source built-in");
	const rows = text.split("\n").map(line => line.slice(0, 11).trim());
	expect(rows.indexOf("warnings")).toBe(rows.indexOf("settings") + 1);
	expect(rows.indexOf("versions")).toBe(rows.indexOf("warnings") + 1);
	expect(text).toContain('warnings   KATA_REF_GUARD="disable" is not on/off; treated as on · x wins over y');
	expect(statusText(view())).not.toContain("warnings");
	// A contract another extension supplies shows no contract source to configure.
	expect(statusText(view({ contract: "off", settings: { ...settings, contractSource: "a.md" } }))).not.toContain("contract source");
});

test("/kata inbox labels the trusted lines for the person and counts the rest", () => {
	const row = '- issue="kp#1" message="hi"';
	const shown = inboxText({ address: "alice/lead", text: "\n- issue=\"kp#1\" message=\"hi\"", counts: { trusted: 1, foreign: 2 } }).split("\n");
	expect(shown[0]).toStartWith('Kata inbox for "alice/lead"');
	expect(shown[0]).toContain("shown here only");
	expect(shown.slice(1)).toEqual([row, expect.stringContaining("2 requests")]);
	const empty = inboxText({ address: "alice/lead", text: "", counts: { trusted: 0, foreign: 0 } });
	expect(empty).toStartWith('Kata inbox for "alice/lead"');
	expect(empty).toContain("empty");
	const native = inboxText({ address: "alice/lead", native: true, text: "\n- issue=\"kp#1\" message=\"hi\"", counts: { trusted: 1, foreign: 2 } }).split("\n");
	expect(native[0]).toStartWith('Kata inbox for "alice/lead"');
	expect(native[0]).toContain("without that filter");
	expect(native.slice(1)).toEqual([row]);
	const nativeEmpty = inboxText({ address: "alice/lead", native: true, text: "", counts: { trusted: 0, foreign: 3 } });
	expect(nativeEmpty).toStartWith('Kata inbox for "alice/lead"');
	expect(nativeEmpty).toContain("empty");
	expect(nativeEmpty).toContain("without that filter");
	expect(nativeEmpty).not.toContain("not shown");
	expect(inboxText({ none: "unset" })).toContain("KATA_INBOX_USER is unset");
	const failed = inboxText({ address: "alice/lead", failed: "daemon gone\nstack" });
	expect(failed).toContain("daemon gone");
	expect(failed).not.toContain("stack");
});

test("an unknown /kata subcommand prints the usage and reads nothing", async () => {
	const touched: string[] = [];
	const source = { view: async () => { touched.push("view"); return view(); }, inbox: async () => { touched.push("inbox"); return {}; }, refreshPlan: async () => { touched.push("refresh"); return true; } };
	for (const args of ["explode", "toString", "status extra", "__proto__"]) expect((await kataCommand(source, {}, args)).text).toBe(USAGE);
	expect(USAGE).toBe("Usage: /kata [status|inbox|refresh]");
	expect(touched).toEqual([]);
	expect((await kataCommand(source, {}, "  ")).text).toContain("workspace  /home/a/repo");
	expect(touched).toEqual(["view"]);
	expect(await kataCommand(source, {}, "refresh")).toEqual({ failed: false, text: "Kata plan refreshed." });
	expect(await kataCommand({ ...source, refreshPlan: async () => false }, {}, "refresh")).toEqual({ failed: true, text: "Kata plan could not be refreshed." });
	const broken = await kataCommand({ ...source, view: async () => { throw new Error("boom"); } }, {}, "status");
	expect(broken).toMatchObject({ failed: true, text: "Kata could not answer /kata: boom" });
});

// ------------------------------------------------------------------ omp

const store = realKata({ prefix: "kcmd", author: "v2-builder", project: "omp-v2-kcmd", adopt: true });
const { scratch, cwd, run, kata } = store;
const apps: { event: (name: string, data?: any, ctx?: any) => Promise<any> }[] = [];
const inboxUser = process.env.KATA_INBOX_USER;
afterEach(async () => {
	for (const app of apps.splice(0)) await app.event("session_shutdown");
	setPluginSettings(() => ({}));
	if (inboxUser === undefined) delete process.env.KATA_INBOX_USER; else process.env.KATA_INBOX_USER = inboxUser;
});

function omp(options: { agent?: object; live?: boolean; whoami?: object } = {}) {
	const sid = `kcmd-${unique()}`, statuses: [string, string | undefined][] = [];
	const outage = { down: false };
	const app = ompHost({ run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), before: (args: string[]) => outage.down ? daemonUnavailable() : options.whoami && args[0] === "whoami" ? { code: 0, stdout: JSON.stringify(options.whoami), stderr: "" } : undefined, cwd, sid, sessionFile: `${scratch}/${sid}.jsonl`, agent: options.agent, ...options.live && { sendUserMessage: () => {} },
		afterEvent: () => { for (const key of TRANSCRIPT_ENV) delete process.env[key]; } });
	Object.assign(app.ctx, { hasUI: true });
	app.ctx.ui.setStatus = (key: string, value: string | undefined) => statuses.push([key, value]);
	apps.push(app);
	const command = (args: string, ctx: any = app.ctx) => app.commands.get("kata").handler(args, ctx);
	const notes = () => app.notices.filter((n: any[]) => n[1] === "info").map((n: any[]) => String(n[0]));
	return { ...app, statuses, outage, command, notes };
}

test("omp /kata status answers for the person and draws nothing", async () => {
	process.env.KATA_INBOX_USER = "v2-builder/omp-lead";
	const app = omp();
	expect(app.commands.has("kata")).toBe(true);
	await app.event("session_start");
	const parent = await app.init(["Status task"]);
	await app.event("before_agent_start", { systemPrompt: ["base"] });
	await app.command("");
	const status = app.notes().at(-1)!;
	expect(status).toContain("actor      v2-builder");
	expect(status).toContain("inbox      v2-builder/omp-lead · per prompt");
	expect(status).toContain(`refs       ${parent}`);
	expect(status).not.toContain("Kata unavailable");
	expect(app.statuses).toEqual([]);
});

test("omp /kata status says Kata is unavailable when Kata stops mid-session", async () => {
	const app = omp();
	await app.event("session_start");
	await app.init(["Outage task"]);
	await app.command("status");
	expect(app.notes().at(-1)).not.toContain("Kata unavailable");
	app.outage.down = true;
	await app.command("status");
	expect(app.notes().at(-1)).toMatch(/^workspace  .* \(Kata unavailable: /);
	app.outage.down = false;
	await app.command("status");
	expect(app.notes().at(-1)).not.toContain("Kata unavailable");
});

test("omp /kata inbox shows the trusted inbox without changing the next prompt", async () => {
	const address = "v2-builder/omp-inbox";
	process.env.KATA_INBOX_USER = address;
	const app = omp();
	await app.event("session_start");
	const ref = await store.issue(`Inbox ${unique()}`);
	await kata(["notify", ref, "--to", address, "--message", "kcmd-ping-4410", "--json"]);
	// The inbox rides in the hidden kata-prompt message, not the system prompt.
	const section = async () => {
		const result = await app.event("before_agent_start", { systemPrompt: ["base"] });
		return [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n");
	};
	let prompt = "";
	await eventually(async () => (prompt = await section()).includes("kcmd-ping-4410"), true);
	await app.command("inbox"); await app.command("inbox");
	expect(app.notes().at(-1)).toStartWith(`Kata inbox for "${address}"`);
	expect(app.notes().at(-1)).toContain("shown here only");
	expect(app.notes().at(-1)).toContain("kcmd-ping-4410");
	expect(await section()).toBe(prompt);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("a sub-agent omp context gets no /kata answer", async () => {
	const app = omp({ agent: { kind: "sub", id: "sub-1" } });
	await app.event("session_start");
	await app.event("before_agent_start", { systemPrompt: ["base"] });
	await app.command("status");
	expect(app.notes()).toHaveLength(1);
	expect(app.notes()[0]).toContain("main session");
});

test("omp /kata status shows a failed contract fetch's reason and the custom source it was read from", async () => {
	process.env.KATA_CONTRACT_SOURCE = "missing-folder-source";
	const sid = `kcmd-${unique()}`;
	const app = ompHost({ run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), before: (args: string[]) => args[0] === "agent-contract-hook" ? { code: 1, stdout: "", stderr: "hook broke" } : undefined, cwd, sid, sessionFile: `${scratch}/${sid}.jsonl`,
		afterEvent: () => { for (const key of TRANSCRIPT_ENV) delete process.env[key]; } });
	apps.push(app);
	try {
		await app.event("session_start");
		await app.contractReady;
		await app.commands.get("kata").handler("", app.ctx);
		const status = app.notices.filter((n: any[]) => n[1] === "info").map((n: any[]) => String(n[0])).at(-1)!;
		expect(status).toContain("contract   unavailable from missing-folder-source — hook broke");
		expect(status).toContain("contract source missing-folder-source");
	} finally { delete process.env.KATA_CONTRACT_SOURCE; }
});

test("omp /kata status shows the stored live inbox and ref guard settings", async () => {
	process.env.KATA_INBOX_USER = "v2-builder/status-settings";
	const settingsLine = async (stored: object) => {
		setPluginSettings(() => stored);
		const app = omp({ live: true });
		await app.event("session_start");
		await app.command("status");
		return app.notes().at(-1)!.split("\n").find(line => line.startsWith("settings"))!;
	};
	expect(await settingsLine({ liveInbox: true, refGuard: "off" })).toContain("· ref guard off (option) · live inbox on ·");
	expect(await settingsLine({ liveInbox: false, refGuard: "block" })).toContain("· ref guard on · live inbox off (option) ·");
});

const statusRows = async (app: ReturnType<typeof omp>) => {
	await app.command("status");
	return Object.fromEntries(app.notes().at(-1)!.split("\n").map(line => [line.slice(0, 11).trim(), line.slice(11)]));
};

test("omp /kata status names the project of a bound folder before any plan exists", async () => {
	const app = omp();
	await app.event("session_start");
	expect((await statusRows(app)).workspace).toMatch(/ \(project omp-v2-kcmd\)$/);
});

test("omp /kata status keeps the local actor unconfirmed when whoami names no daemon actor, asks Kata for it, and drops the note once a plan has confirmed it", async () => {
	const app = omp();
	await app.event("session_start");
	expect((await statusRows(app)).actor).toBe("v2-builder (not confirmed by Kata yet)");
	expect(app.calls.some(a => a[0] === "whoami")).toBe(true);
	await app.init(["Confirm the actor"]);
	expect((await statusRows(app)).actor).toBe("v2-builder");
});

test("omp /kata status shows the actor confirmed, with no note, when the daemon's token actor is the local actor", async () => {
	const app = omp({ whoami: { kata_api_version: 1, actor: "v2-builder", source: "daemon", client_actor: "v2-builder", client_source: "USER" } });
	await app.event("session_start");
	expect((await statusRows(app)).actor).toBe("v2-builder");
});

test("omp /kata status says why no session address was derived when Kata names the actor from somewhere but its daemon", async () => {
	delete process.env.KATA_OMP_SESSION_INBOX;
	try {
		const app = omp({ whoami: { kata_api_version: 1, actor: "v2-builder", source: "env" } });
		await app.event("session_start");
		await eventually(async () => (await statusRows(app)).inbox?.includes("no session address: Kata names the actor from env") ?? false, true);
	} finally { process.env.KATA_OMP_SESSION_INBOX = "0"; }
});

test("omp /kata status drops a derived address once the session-inbox setting is turned off and the session branches", async () => {
	delete process.env.KATA_OMP_SESSION_INBOX;
	const daemon = { kata_api_version: 1, actor: "v2-builder", source: "daemon" };
	try {
		setPluginSettings(() => ({}));
		const app = omp({ whoami: daemon });
		await app.event("session_start");
		await eventually(async () => (await statusRows(app)).inbox?.startsWith("v2-builder/omp-") ?? false, true);
		setPluginSettings(() => ({ sessionInbox: false }));
		await app.event("session_branch");
		expect((await statusRows(app)).inbox).toMatch(/^none/);
	} finally { process.env.KATA_OMP_SESSION_INBOX = "0"; setPluginSettings(() => ({})); }
});

test("omp /kata status makes no whoami call while the daemon is down", async () => {
	const app = omp();
	app.outage.down = true;
	await app.event("session_start");
	await app.command("status");
	expect(app.calls.some(a => a[0] === "whoami")).toBe(false);
});

test("/kata status marks a derived address as the session's own and says where replies to its own comments go", () => {
	const text = statusText(view({ teammate: "", inbox: { address: "alice/cc-repo-ab12cd", derived: true, delivery: "per prompt" } }));
	expect(text).toContain("inbox      alice/cc-repo-ab12cd · per prompt · this session's own address · replies to this session's own comments go to alice, not here\n");
	expect(text).not.toContain("set KATA_TEAMMATE");
	const named = statusText(view({ teammate: "fixed-mate", inbox: { address: "alice/fixed-mate", derived: true, delivery: "live" } }));
	expect(named).toContain("inbox      alice/fixed-mate · live · this session's own address\n");
});
