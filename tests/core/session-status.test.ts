import { expect, test } from "bun:test";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import type { SessionView, StartupProblem } from "../../core/session-status";
import { inboxText, kataCommand, readyText, STATUS_POINTER, startupText, statusText, USAGE } from "../../core/session-status";

// `/kata status|inbox`: the text from plain views. The hosts' wiring is in tests/oh-my-pi/kata-command.test.ts, tests/pi/pi-kata-command.test.ts and tests/claude-code/claude-ui.test.ts.

const view = (over: Partial<SessionView> = {}): SessionView => ({
	workspace: "/home/a/repo", scope: "bound", outage: "", project: "v2test", actor: "alice", teammate: "lead",
	inbox: { address: "alice/lead", delivery: "per prompt" }, refs: ["kp#12", "kp#14"], contract: 1834,
	counts: { trusted: 2, foreign: 1 }, settings: { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false },
	versions: { plugin: "1.2.3", kata: { version: "0.28.0", meets: true }, host: "omp 19.4.0" }, ...over,
});

const rowsOf = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));

test("/kata status prints one label-value line each, in order, and the doctor pointer last", () => {
	const lines = statusText(view()).split("\n");
	expect(lines.map(l => l.slice(0, 11).trim()).slice(0, -1)).toEqual(["workspace", "actor", "teammate", "inbox", "refs", "contract", "requests", "settings", "versions"]);
	const rows = rowsOf(view());
	expect(rows.workspace).toContain("/home/a/repo");
	expect(rows.workspace).toContain("v2test");
	expect(rows.inbox).toContain("alice/lead");
	expect(rows.refs).toBe("kp#12, kp#14");
	expect(rows.requests).toContain("2 trusted");
	expect(rows.requests).toContain("1 request");
	expect(rows.versions).toContain("omp 19.4.0");
	expect(lines.at(-1)).toContain("kata doctor");
});

test("/kata status names the todo backend, and how to select Kata when another one is selected", () => {
	const off = view({ todoBackend: "native" });
	expect(rowsOf(off).todos).toStartWith("native");
	expect(rowsOf(off).todos).toContain("not tracking");
	expect(statusText(off).split("\n").at(-1)).toMatch(/^Next: .*Todo Backend/);
	expect(rowsOf(view({ todoBackend: "kata" })).todos).toBe("kata");
	expect(statusText(view({ todoBackend: "kata" })).split("\n").at(-1)).toBe("More: kata doctor");
	// A host with no such setting, or one that cannot read it, has no row.
	expect(rowsOf(view()).todos).toBeUndefined();
	const down = view({ todoBackend: "native", scope: "down", outageKind: "unreachable", outage: "daemon unreachable" });
	expect(rowsOf(down).todos).toStartWith("native");
	expect(statusText(down).split("\n").at(-1)).toStartWith("Next: Run kata doctor");
	const below = view({ todoBackend: "native", versions: { kata: { version: "0.22.1", meets: false } } });
	expect(statusText(below).split("\n").at(-1)).toStartWith("Next: Upgrade");
});

test("/kata status says what Kata's hook supplies where the plugin leaves the contract and the inbox to it", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "claude" } as const;
	expect(lines(view({ ...left, hook: { kind: "hook", scope: "user" } }))).toMatchObject({ contract: "kata hook (user)", inbox: expect.stringContaining("kata hook (user)") });
	expect(lines(view({ ...left, hook: { kind: "hook", scope: "project" } })).contract).toBe("kata hook (project)");
	expect(lines(view({ ...left, hook: { kind: "none" } }))).toMatchObject({ contract: expect.stringContaining("kata agent-hook install claude"), inbox: expect.stringContaining("kata agent-hook install claude") });
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "none" } })).contract).toContain("kata agent-hook install opencode");
	expect(lines(view({ ...left, hook: { kind: "unknown", reason: "kata agent-hook status failed: boom" } })).contract).toContain("boom");
});

test("/kata status names the install that adds the contract where Kata's hook writes attention only", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "claude" } as const;
	expect(lines(view({ ...left, hook: { kind: "attention", scope: "user" } })).contract).toContain("kata agent-hook install claude");
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "attention", scope: "project" } })).contract).toContain("kata agent-hook install opencode");
	expect(lines(view({ ...left, hookHarness: "opencode", hook: { kind: "attention", scope: "user" } })).requests).toContain("kata agent-hook install opencode");
});

test("with no Kata hook behind it, /kata status and /kata inbox do not say Kata supplies the inbox", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const left = { contract: "off", inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined, hookHarness: "pi" } as const;
	expect(lines(view({ ...left, hook: { kind: "none" } })).requests).toContain("kata agent-hook install pi");
	expect(lines(view({ ...left, hook: { kind: "unknown", reason: "boom" } })).requests).toContain("boom");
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
	expect(row({ plugin: "1.2.3", kata: { version: "0.28.0", meets: true }, host: "opencode 2.1.0", hostBelow: "2.2.7" })).toBe("plugin 1.2.3 · kata 0.28.0 · opencode 2.1.0 (below 2.2.7)");
	expect(row({ plugin: "1.2.3", kata: { version: "0.28.0", meets: true }, host: "opencode 2.4.5" })).toBe("plugin 1.2.3 · kata 0.28.0 · opencode 2.4.5");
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

test("an outdated hook's startup notice does not say the model has no contract", () => {
	expect(startupText({ kind: "hook", hook: { kind: "outdated", scope: "user" }, harness: "codex" }, "X")).not.toContain("no Kata contract");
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
		[{ kind: "hook", hook: { kind: "outdated", scope: "user" }, harness: "codex" }, ["no longer counts its codex hook as configured", "before Kata 0.27.0 skips forked sessions", "Run kata agent-hook install codex"]],
	] as const) {
		const text = startupText(problem as StartupProblem, setting);
		for (const part of parts) expect(text).toContain(part);
		expect(text).toEndWith(STATUS_POINTER);
		expect(text).not.toContain("\n");
	}
});

test("/kata status says when Kata has not confirmed the actor", () => {
	const actor = (v: SessionView) => statusText(v).split("\n").find(l => l.startsWith("actor"))!;
	expect(actor(view({ actorLocal: true }))).toContain("not confirmed");
	expect(actor(view({ actorLocal: false }))).toEndWith("alice");
});

test("/kata status names each missing piece", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const down = lines(view({ scope: "down", outage: "daemon unreachable\nmore", actor: undefined, actorError: "no actor\ntrace", teammate: "", refs: [], contract: "not-fetched", counts: undefined }));
	expect(down.workspace).toContain("Kata unavailable: daemon unreachable");
	expect(down.workspace).not.toContain("more");
	expect(down.actor).toContain("no actor");
	expect(down.actor).not.toContain("trace");
	expect(down).toMatchObject({ teammate: "none", refs: "none" });
	expect(lines(view({ scope: "unbound", project: "v2other" })).workspace).toContain("v2other");
	expect(lines(view({ inbox: { none: "unset" }, counts: undefined }))).toMatchObject({ inbox: expect.stringContaining("KATA_INBOX_USER is unset"), requests: "none" });
	const personal = lines(view({ inbox: { none: "personal" }, counts: undefined })).inbox;
	expect(personal).toStartWith("none");
	expect(personal).toContain("KATA_INBOX_USER");
	expect(personal).toContain("<user>/<name>");
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "live" }, counts: { trusted: 0, foreign: 0 } }))).toMatchObject({ inbox: expect.stringContaining("live"), requests: "none" });
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "failed" } })).requests).toContain("read failed");
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "failed", code: "project_not_initialized" } })).requests).toContain("project_not_initialized");
	expect(lines(view({ inbox: { address: "alice/lead", delivery: "kata" }, counts: undefined }))).toMatchObject({ inbox: expect.stringContaining("kata supplies it"), requests: expect.stringContaining("Kata supplies the inbox") });
	const flags = lines(view({ settings: { executable: "/opt/kata", executableSetting: "executable", refGuard: false, liveInbox: true, debug: true } })).settings;
	for (const part of ["executable=/opt/kata", "ref guard off", "live inbox on", "debug on"]) expect(flags).toContain(part);
});

test("/kata status says to set KATA_TEAMMATE when the inbox address names one the setting does not", () => {
	const inbox = (v: SessionView) => statusText(v).split("\n").find(l => l.startsWith("inbox"))!.slice(11);
	const address = { inbox: { address: "fleet/lead", delivery: "per prompt" } } as const;
	expect(inbox(view({ ...address, teammate: "" }))).toStartWith("fleet/lead · per prompt · ");
	expect(inbox(view({ ...address, teammate: "" }))).toContain("KATA_TEAMMATE=lead");
	expect(inbox(view({ ...address, teammate: "lead" }))).not.toContain("KATA_TEAMMATE");
	expect(inbox(view({ ...address, teammate: " lead " }))).not.toContain("KATA_TEAMMATE");
	expect(inbox(view({ inbox: { address: "fleet/ lead ", delivery: "per prompt" }, teammate: "lead" }))).not.toContain("KATA_TEAMMATE");
	const other = inbox(view({ ...address, teammate: "other" }));
	expect(other).toStartWith("fleet/lead · per prompt · ");
	expect(other).toContain("KATA_TEAMMATE=other");
	expect(other).toContain("KATA_TEAMMATE=lead");
	expect(inbox(view({ inbox: { address: "fleet/lead", delivery: "kata" }, teammate: "" }))).toContain("kata supplies it · set KATA_TEAMMATE=lead");
	expect(inbox(view({ inbox: { address: "fleet", delivery: "per prompt" }, teammate: "" }))).not.toContain("KATA_TEAMMATE");
	expect(inbox(view({ inbox: { none: "unset" }, teammate: "" }))).toStartWith("none");
	expect(inbox(view({ inbox: { none: "unset" }, teammate: "" }))).toContain("KATA_INBOX_USER is unset");
	expect(inbox(view({ ...address, teammate: "", scope: "down", outage: "gone" }))).toContain("set KATA_TEAMMATE=lead");
});

test("/kata status names the contract's source, its failure reason and the configured source setting", () => {
	const lines = (v: SessionView) => Object.fromEntries(statusText(v).split("\n").map(l => [l.slice(0, 11).trim(), l.slice(11)]));
	const source = { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false, contractSource: "docs/contract.md" };
	expect(lines(view({ contractSource: "docs/contract.md", settings: source }))).toMatchObject({ contract: expect.stringContaining("docs/contract.md"), settings: expect.stringContaining("contract source docs/contract.md") });
	expect(lines(view({ contract: "not-fetched", contractError: "kata agent-contract-hook failed: boom" })).contract).toContain("boom");
	const unavailable = lines(view({ contract: "not-fetched", contractError: "prompt source must be a text file", contractSource: "docs/contract.md", settings: source })).contract;
	expect(unavailable).toContain("docs/contract.md");
	expect(unavailable).toContain("prompt source must be a text file");
});

test("/kata status names where a non-default setting came from, and warns between the settings and the versions", () => {
	const settings = { executable: "kata", executableSetting: "executable", refGuard: true, liveInbox: false, debug: false, sources: { liveInbox: "env:KATA_CLAUDE_LIVE_INBOX", executable: "option" }, warnings: ['KATA_REF_GUARD="disable" is not on/off; treated as on', "x wins over y"] };
	const text = statusText(view({ settings }));
	expect(text).toContain("executable=kata (option)");
	expect(text).toContain("live inbox off (KATA_CLAUDE_LIVE_INBOX)");
	const rows = text.split("\n").map(line => line.slice(0, 11).trim());
	expect(rows.indexOf("warnings")).toBe(rows.indexOf("settings") + 1);
	expect(rows.indexOf("versions")).toBe(rows.indexOf("warnings") + 1);
	expect(text).toContain('KATA_REF_GUARD="disable" is not on/off; treated as on');
	expect(text).toContain("x wins over y");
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

test("/kata status marks a derived address as the session's own and says where replies to its own comments go", () => {
	const text = statusText(view({ teammate: "", inbox: { address: "alice/cc-repo-ab12cd", derived: true, delivery: "per prompt" } }));
	const inbox = text.split("\n").find(l => l.startsWith("inbox"))!;
	expect(inbox).toContain("alice/cc-repo-ab12cd");
	expect(inbox).toContain("go to alice");
	expect(text).not.toContain("set KATA_TEAMMATE");
	const named = statusText(view({ teammate: "fixed-mate", inbox: { address: "alice/fixed-mate", derived: true, delivery: "live" } }));
	expect(named.split("\n").find(l => l.startsWith("inbox"))).toContain("alice/fixed-mate");
});

test("an unknown /kata subcommand prints the usage and reads nothing", async () => {
	const touched: string[] = [];
	const source = { view: async () => { touched.push("view"); return view(); }, inbox: async () => { touched.push("inbox"); return {}; }, refreshPlan: async () => { touched.push("refresh"); return true; }, ready: async (_: unknown, filter?: object) => { touched.push(`ready ${JSON.stringify(filter)}`); return { ...filter, tickets: [] }; } };
	for (const args of ["explode", "toString", "status extra", "status --label bug", "__proto__",
		"ready bug", "ready --label", "ready --label bug omp", "ready --label bug --label omp", "ready --label --priority P2", "ready --owner me",
		"ready --priority", "ready --priority P5", "ready --priority P22", "ready --priority high", "ready --priority P2 --priority P3", "ready --priority P0 --priority P1"]) expect((await kataCommand(source, {}, args)).text, args).toBe(USAGE);
	for (const word of ["status", "inbox", "refresh", "ready [--label LABEL] [--priority P0-P4]"]) expect(USAGE).toContain(word);
	expect(touched).toEqual([]);
	expect((await kataCommand(source, {}, "  ")).text).toContain("workspace  /home/a/repo");
	expect(touched).toEqual(["view"]);
	await kataCommand(source, {}, "ready");
	await kataCommand(source, {}, " ready   --label  bug ");
	await kataCommand(source, {}, "ready --label bug --priority P2");
	await kataCommand(source, {}, "ready --priority p0 --label bug");
	await kataCommand(source, {}, "ready --priority 4");
	expect(touched.splice(1)).toEqual(["ready {}", 'ready {"label":"bug"}', 'ready {"label":"bug","priority":2}', 'ready {"priority":0,"label":"bug"}', 'ready {"priority":4}']);
	expect((await kataCommand(source, {}, "refresh")).failed).toBe(false);
	expect((await kataCommand({ ...source, refreshPlan: async () => false }, {}, "refresh")).failed).toBe(true);
	const broken = await kataCommand({ ...source, view: async () => { throw new Error("boom"); } }, {}, "status");
	expect(broken.failed).toBe(true);
	expect(broken.text).toContain("boom");
});

test("/kata ready lists ten tickets and counts the rest, as aligned text and as a Markdown table", () => {
	const tickets = Array.from({ length: 12 }, (_, i) => ({ ref: `pitest#a${i}`, title: `Ticket ${i}`, priority: i ? 2 : 0, labels: i ? [] : ["bug", "omp"] }));
	const { text, markdown } = readyText({ project: "pitest", label: "bug", tickets });
	const all = "kata ready --unowned --sort priority --project pitest --label bug";
	const lines = text.split("\n"), marked = markdown!.split("\n");
	expect(lines.slice(0, 4)).toEqual(["12 tickets ready in pitest (unowned, labelled bug)", "", "P0  a0  Ticket 0 [bug, omp]", "P2  a1  Ticket 1"]);
	expect(lines.slice(12)).toEqual(["", `2 more: ${all}`, "Start one by asking the agent: work on pitest#a0"]);
	expect(marked.slice(0, 6)).toEqual(["**12 tickets ready** in **pitest** · unowned, labelled bug", "", "| | Ticket | Title | Labels |", "|---|---|---|---|", "| P0 | `a0` | Ticket 0 | `bug` `omp` |", "| P2 | `a1` | Ticket 1 |  |"]);
	expect(marked.filter(line => line.startsWith("| P"))).toHaveLength(10);
	expect(markdown).toContain(`**2 more:** \`${all}\``);
});

test("/kata ready names the priority it lists up to, and the command for the rest prints only the matching tickets", () => {
	const tickets = Array.from({ length: 12 }, (_, i) => ({ ref: `pitest#a${i}`, title: `Ticket ${i}`, priority: 2 }));
	const { text, markdown } = readyText({ project: "pitest", label: "bug", priority: 2, leftOut: 5, tickets });
	const all = "kata ready --unowned --sort priority --project pitest --label bug --limit 12";
	expect(text.split("\n")[0]).toBe("12 tickets ready in pitest (unowned, labelled bug, P2 and up)");
	expect(text).toContain(`2 more: ${all}\n`);
	expect(markdown!.split("\n")[0]).toBe("**12 tickets ready** in **pitest** · unowned, labelled bug, P2 and up");
	expect(markdown).toContain(`**2 more:** \`${all}\``);
	const top = readyText({ project: "pitest", priority: 0, leftOut: 0, tickets }).text;
	expect(top).toStartWith("12 tickets ready in pitest (unowned, P0)\n");
	expect(top).toContain("2 more: kata ready --unowned --sort priority --project pitest --limit 12\n");
	expect(readyText({ project: "pitest", label: "bug", priority: 1, leftOut: 3, tickets: [] }).text).toBe("No unowned ticket is ready to work on in pitest with the label bug at P1 and up. 3 ready tickets have a lower priority or none.");
	expect(readyText({ project: "pitest", priority: 0, leftOut: 1, tickets: [] }).text).toBe("No unowned ticket is ready to work on in pitest at P0. 1 ready ticket has a lower priority or none.");
	expect(readyText({ project: "pitest", priority: 1, leftOut: 0, tickets: [] }).text).toBe("No unowned ticket is ready to work on in pitest at P1 and up.");
});

test("/kata ready keeps a title on its row whatever it holds, and has no table without tickets", () => {
	const { text, markdown } = readyText({ project: "pitest", tickets: [{ ref: "pitest#b", title: "Two\nlines \x1b[31m a|b `c` <d>", priority: null }] });
	expect(text.split("\n")).toEqual(["1 ticket ready in pitest (unowned)", "", "–   b  Two lines [31m a|b `c` <d>", "", "Start one by asking the agent: work on pitest#b"]);
	expect(markdown!.split("\n")[4]).toBe("| – | `b` | Two lines [31m a\\|b \\`c\\` \\<d\\> |");
	const many = Array.from({ length: 11 }, () => ({ ref: "Late App#b", title: "x" }));
	expect(readyText({ project: "Late App", tickets: many }).text).toContain("1 more: kata ready --unowned --sort priority --project 'Late App'\n");
	expect(readyText({ project: "pitest", label: "bug", tickets: [] })).toEqual({ text: "No unowned ticket is ready to work on in pitest with the label bug." });
	const none = readyText({ noProject: true, tickets: [] });
	expect(none.text).toContain("kata init");
	expect(none.markdown).toBeUndefined();
});

test("/kata status does not blame a KATA_TEAMMATE nobody set when the default teammate differs from the inbox address", () => {
	const text = statusText(view({ inbox: { address: "fleet/session", delivery: "per prompt" }, teammate: "omp", teammateDefault: true }));
	const inbox = text.split("\n").find(l => l.startsWith("inbox"))!;
	expect(inbox).not.toContain("KATA_TEAMMATE");
	expect(inbox).toContain("replies to this session's own comments go to fleet/omp, not here");
	expect(text.split("\n").find(l => l.startsWith("teammate"))).toContain("omp (default)");
});

test("/kata inbox gives the reason no session address was derived, as status does, and not that the variable is unset", () => {
	const text = inboxText({ none: "unset", unconfirmed: "env" });
	expect(text).toContain("Kata names the actor from env");
	expect(text).not.toContain("is unset");
	expect(inboxText({ none: "unset", unconfirmed: "" })).toContain("did not say where the actor comes from");
	expect(rowsOf(view({ inbox: { none: "unset", unconfirmed: "env" } })).inbox).toContain("Kata names the actor from env");
});
