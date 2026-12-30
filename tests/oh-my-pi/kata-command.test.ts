import { afterEach, expect, test } from "bun:test";
import { eventually, realKata, unique } from "../support/kata-fixture";
import { ompHost, setPluginSettings } from "./omp-host";
import { isRead } from "../../core/kata-cli";
import { TRANSCRIPT_ENV } from "../../core/platform";
import { daemonUnavailable } from "../support/kata-errors";

// `/kata status|inbox` wiring in omp against a real Kata. The text of the status and inbox views is tested in tests/core/session-status.test.ts.
// pi's wiring is in tests/pi/pi-kata-command.test.ts, Claude Code's in tests/claude-code/claude-ui.test.ts.

const store = realKata({ prefix: "kcmd", author: "v2-builder", project: "omp-v2-kcmd", adopt: true });
const { scratch, cwd, run, kata } = store;
const apps: { event: (name: string, data?: any, ctx?: any) => Promise<any> }[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

function omp(options: { agent?: object; live?: boolean; whoami?: object; ompVersion?: string } = {}) {
	const sid = `kcmd-${unique()}`, statuses: [string, string | undefined][] = [], sent: any[][] = [];
	const outage = { down: false };
	const app = ompHost({ run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input), before: (args: string[]) => outage.down ? daemonUnavailable() : options.whoami && args[0] === "whoami" ? { code: 0, stdout: JSON.stringify(options.whoami), stderr: "" } : undefined, cwd, sid, sessionFile: `${scratch}/${sid}.jsonl`, agent: options.agent, ompVersion: options.ompVersion, sendMessage: (...args) => { sent.push(args); }, ...options.live && { sendUserMessage: () => {} },
		afterEvent: () => { for (const key of TRANSCRIPT_ENV) delete process.env[key]; } });
	Object.assign(app.ctx, { hasUI: true });
	app.ctx.ui.setStatus = (key: string, value: string | undefined) => statuses.push([key, value]);
	apps.push(app);
	const command = (args: string, ctx: any = app.ctx) => app.commands.get("kata").handler(args, ctx);
	const notes = () => app.notices.filter((n: any[]) => n[1] === "info").map((n: any[]) => String(n[0]));
	return { ...app, statuses, sent, outage, command, notes };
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
	const rows = Object.fromEntries(status.split("\n").map(line => [line.slice(0, 11).trim(), line.slice(11)]));
	expect(rows.actor).toBe("v2-builder");
	expect(rows.inbox).toContain("v2-builder/omp-lead");
	expect(rows.refs).toBe(parent);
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

test("omp /kata status shows the stored live inbox and ref guard settings", async () => {
	process.env.KATA_INBOX_USER = "v2-builder/status-settings";
	const settingsLine = async (stored: object) => {
		setPluginSettings(() => stored);
		const app = omp({ live: true });
		await app.event("session_start");
		await app.command("status");
		return app.notes().at(-1)!.split("\n").find(line => line.startsWith("settings"))!;
	};
	expect(await settingsLine({ liveInbox: true, refGuard: "off" })).toMatch(/ref guard off \(option\).*live inbox on/);
	expect(await settingsLine({ liveInbox: false, refGuard: "block" })).toMatch(/ref guard on.*live inbox off \(option\)/);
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
	expect((await statusRows(app)).actor).toContain("not confirmed");
	expect(app.calls.some(a => a[0] === "whoami")).toBe(true);
	await app.init(["Confirm the actor"]);
	expect((await statusRows(app)).actor).toBe("v2-builder");
});

test("omp /kata status says why no session address was derived when Kata names the actor from somewhere but its daemon", async () => {
	delete process.env.KATA_OMP_SESSION_INBOX;
	const app = omp({ whoami: { kata_api_version: 1, actor: "v2-builder", source: "env" } });
	await app.event("session_start");
	await eventually(async () => (await statusRows(app)).inbox?.includes("no session address: Kata names the actor from env") ?? false, true);
});

test("omp /kata status drops a derived address once the session-inbox setting is turned off and the session branches", async () => {
	delete process.env.KATA_OMP_SESSION_INBOX;
	const daemon = { kata_api_version: 1, actor: "v2-builder", source: "daemon" };
	const app = omp({ whoami: daemon });
	await app.event("session_start");
	await eventually(async () => (await statusRows(app)).inbox?.startsWith("v2-builder/omp-") ?? false, true);
	setPluginSettings(() => ({ sessionInbox: false }));
	await app.event("session_branch");
	expect((await statusRows(app)).inbox).toMatch(/^none/);
});

test("omp /kata status makes no whoami call while the daemon is down", async () => {
	const app = omp();
	app.outage.down = true;
	await app.event("session_start");
	await app.command("status");
	expect(app.calls.some(a => a[0] === "whoami")).toBe(false);
});

test("omp /kata status reads the todo backend at each call and names the fix while it is not Kata", async () => {
	const app = omp();
	await app.event("session_start");
	expect((await statusRows(app)).todos).toBe("kata");
	await app.backend("native");
	expect((await statusRows(app)).todos).toStartWith("native");
	expect(app.notes().at(-1)!.split("\n").at(-1)).toMatch(/^Next: .*Todo Backend/);
	app.outage.down = true;
	expect((await statusRows(app)).todos).toStartWith("native");
	app.outage.down = false;
	await app.backend("kata");
	expect((await statusRows(app)).todos).toBe("kata");
});

test("omp /kata status marks an omp below the minimum, and only such a one", async () => {
	const versions = async (ompVersion: string) => {
		const app = omp({ ompVersion });
		await app.event("session_start");
		return (await statusRows(app)).versions;
	};
	expect(await versions("19.2.9")).toContain("omp 19.2.9 (below 19.3.0)");
	expect(await versions("19.3.0")).toEndWith("omp 19.3.0");
});


test("omp /kata refresh in a bound session reads the plan parent from Kata and says it refreshed", async () => {
	const app = omp();
	await app.event("session_start");
	const parent = await app.init(["Refresh me"]);
	const mark = app.calls.length;
	await app.command("refresh");
	expect(app.notices.at(-1)).toEqual(["Kata plan refreshed.", "info"]);
	expect(app.calls.slice(mark).filter(c => c[0] === "show").map(c => c[1])).toContain(parent);
});

test("omp /kata refresh typed before the session has started says the plan could not be refreshed, as a warning, and reads nothing", async () => {
	const app = omp();
	await app.command("refresh");
	expect(app.notices).toEqual([["Kata plan could not be refreshed.", "warning"]]);
	expect(app.calls.map((c: any) => c[0])).toEqual([]);
});

test("omp /kata refresh in a started session with no plan yet says it refreshed", async () => {
  const app = omp();
  await app.event("session_start");
  await app.command("refresh");
  expect(app.notices.at(-1)).toEqual(["Kata plan refreshed.", "info"]);
});

test("omp /kata ready lists the unowned, unblocked tickets by priority, narrows by label and priority and changes nothing in Kata", async () => {
	const label = `ready-${unique()}`.toLowerCase();
	const create = async (title: string, ...flags: string[]) => (await kata(["create", title, "--force-new", "--label", label, ...flags, "--json"])).issue.short_id as string;
	const later = await create("Ready later", "--priority", "3"), first = await create("Ready first", "--priority", "1");
	const owned = await create("Ready but owned", "--owner", "someone"), blocked = await create("Ready but blocked", "--blocked-by", later);
	const app = omp();
	await app.event("session_start");
	const mark = app.calls.length;
	await app.command(`ready --label ${label}`);
	const text = app.notes().at(-1)!;
	expect(text.split("\n").filter(line => /^P\d/.test(line))).toEqual([`P1  ${first}  Ready first [${label}]`, `P3  ${later}  Ready later [${label}]`]);
	expect(text).not.toContain(owned);
	expect(text).not.toContain(blocked);
	const unset = await create("Ready without a priority");
	const listed = async (args: string) => { await app.command(`ready --label ${label} ${args}`); return app.notes().at(-1)!.split("\n").slice(2, -2).map(line => line.split(/ +/)[1]); };
	expect(await listed("")).toEqual([first, later, unset]);
	expect(await listed("--priority P4")).toEqual([first, later]);
	expect(await listed("--priority P3")).toEqual([first, later]);
	expect(await listed("--priority P2")).toEqual([first]);
	// Without a label the tests of this file share the project, so only this test's own tickets are looked at.
	await app.command("ready --priority P2");
	const alone = app.notes().at(-1)!;
	expect(alone).toContain(` ${first} `);
	expect([later, unset].filter(ref => alone.includes(` ${ref} `))).toEqual([]);
	await app.command(`ready --priority P0 --label ${label}`);
	expect(app.notes().at(-1)).toBe(`No unowned ticket is ready to work on in omp-v2-kcmd with the label ${label} at P0. 3 ready tickets have a lower priority or none.`);
	await kata(["close", unset, "--wontfix", "--message", "Only here to have no priority; the rest of the test lists the others.", "--json"]);
	expect(app.calls.slice(mark).filter(args => !isRead(args))).toEqual([]);
	// The terminal gets the Markdown card, kept from the model; during a run, when omp would hold the card back, the notice.
	let idle = true;
	Object.assign(app.ctx, { mode: "tui", isIdle: () => idle });
	const notices = app.notices.length;
	await app.command(`ready --label ${label}`);
	expect(app.notices).toHaveLength(notices);
	expect(app.sent).toEqual([[expect.objectContaining({ content: expect.stringContaining(`| P1 | \`${first}\` | Ready first |`), display: true, excludeFromContext: true }), { triggerTurn: false }]]);
	idle = false;
	await app.command(`ready --label ${label}`);
	expect(app.notes().at(-1)).toBe(text);
	expect(app.sent).toHaveLength(1);
	await app.command("ready --label no-such-label");
	expect(app.notes().at(-1)).toBe("No unowned ticket is ready to work on in omp-v2-kcmd with the label no-such-label.");
	app.outage.down = true;
	await app.command("ready");
	expect(app.notices.at(-1)).toEqual([expect.stringContaining("Kata could not answer /kata"), "warning"]);
});

test("omp /kata ready lists the plan parent's project over the folder's, and gives no card to a session that took over meanwhile", async () => {
	const other = `omp-v2-elsewhere-${Date.now()}`;
	await kata(["projects", "create", other, "--json"]);
	const create = async (title: string) => `${other}#${(await kata(["create", title, "--project", other, "--json"])).issue.short_id}`;
	const parent = await create("Parent elsewhere");
	await create("Ready elsewhere");
	process.env.KATA_REF = parent;
	try {
		const app = omp();
		await app.event("session_start");
		await app.init(["Under the other project"]);
		await app.command("ready");
		expect(app.notes().at(-1)).toContain(` in ${other} (unowned)`);
		expect(app.notes().at(-1)).toContain("Ready elsewhere");
		Object.assign(app.ctx, { mode: "tui", isIdle: () => true });
		const answer = app.command("ready");
		app.ctx.sessionManager.switchTo(`kcmd-${unique()}`, {});
		await answer;
		expect(app.sent).toEqual([]);
		expect(app.notes().at(-1)).toContain("Ready elsewhere");
	} finally { delete process.env.KATA_REF; }
});
