import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { piFixture } from "./pi-fixture";
import { USAGE } from "../../core/session-status";

// pi's `/kata status` and `/kata inbox`: replies go to the person through notify, never to the model through sendMessage.
const { host, kata, issue, nativeKey, globalRegistry, userHome } = piFixture();

async function pi(options: any = {}) {
	const app = await host(options);
	const statuses: [string, string | undefined][] = [];
	app.ctx.ui.setStatus = (key: string, value: string | undefined) => statuses.push([key, value]);
	const kata = (args: string) => app.commands.get("kata").handler(args, app.ctx);
	const notes = () => app.notices.map((n: any[]) => String(n[0]));
	return { ...app, statuses, kata, notes };
}

test("pi /kata answers through notify, draws nothing and prints the usage for an unknown word", async () => {
	const app = await pi();
	expect(app.commands.has("kata")).toBe(true);
	await app.event("session_start", { reason: "startup" });
	await app.init(["Pi status task"]);
	await app.event("before_agent_start", { prompt: "go", systemPromptOptions: { sections: {} } });
	await app.kata("status");
	expect(app.notes().at(-1)).toMatch(/actor\s+pi-builder/);
	expect(app.notes().at(-1)).toMatch(/refs\s+pitest#\w+/);
	await app.kata("inbox");
	expect(app.notes().at(-1)).toContain("KATA_INBOX_USER");
	const calls = app.calls.length;
	await app.kata("nope");
	expect(app.notes().at(-1)).toBe(USAGE);
	expect(app.calls.length).toBe(calls);
	expect(app.messages.filter(m => m[0]?.customType !== "kata.todo.command")).toEqual([]);
	await app.event("session_shutdown", { reason: "quit" });
	expect(app.statuses).toEqual([]);
});

test("pi /kata status warns about a switch it cannot read, and shows the variable that set a value", async () => {
	process.env.KATA_PI_LIVE_INBOX = "disabled";
	const app = await pi();
	await app.event("session_start", { reason: "startup" });
	await app.kata("status");
	expect(app.notes().at(-1)).toMatch(/^warnings\s.*KATA_PI_LIVE_INBOX="disabled"/m);
	process.env.KATA_PI_LIVE_INBOX = "off";
	await app.kata("status");
	expect(app.notes().at(-1)).toContain("live inbox off (KATA_PI_LIVE_INBOX)");
	expect(app.notes().at(-1)).not.toMatch(/^warnings/m);
});

// Kata reads its hook configuration from HOME: a throwaway one, with Kata's pi hook installed in it when asked.
let homes = 0;
function homeWith(hook: boolean): Record<string, string> {
	const env = userHome(`pi-home-${++homes}`);
	if (hook) expect(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", "install", "pi", "--contract-only"], { env: { ...process.env, ...env } }).exitCode).toBe(0);
	return env;
}

for (const [hook, shown] of [[true, "kata hook (user)"], [false, "kata hook (project)"]] as const) {
	test(`pi under Kata's native adapter says what Kata's hook supplies (${hook ? "user scope" : "project scope"}), and the versions`, async () => {
		const address = "pi-builder/kata-native";
		process.env.KATA_INBOX_USER = address;
		globalRegistry[nativeKey].adapters.set("native", { options: { scope: "user", contract: true } });
		const app = await pi({ env: homeWith(hook) });
		await app.event("session_start", { reason: "startup" });
		const ref = await issue("Pi native inbox");
		await kata(["notify", ref, "--to", address, "--message", "pi-native-ping-3318", "--json"]);
		try {
			await app.kata("status");
			const rows = Object.fromEntries(app.notes().at(-1)!.split("\n").map(line => { const [, label, value] = line.match(/^(\S+)\s+(.*)$/) ?? []; return [label, value]; }));
			expect(rows.contract).toBe(shown);
			expect(rows.inbox).toContain(shown);
			expect(rows.inbox).toContain("replies to this session's own comments go to pi-builder/pi, not here");
			expect(rows.inbox).not.toContain("KATA_TEAMMATE");
			expect(rows.requests).toContain("Kata supplies the inbox");
			expect(rows.versions).toMatch(/^plugin \d+\.\d+\.\d+ · kata \d+\.\d+\.\d+/);
			await app.kata("inbox");
			expect(app.notes().at(-1)).toStartWith(`Kata inbox for "${address}"`);
			expect(app.notes().at(-1)).toContain("pi-native-ping-3318");
		} finally {
			await kata(["notify", ref, "--to", address, "--clear", "--json"]);
			await app.event("session_shutdown", { reason: "quit" });
		}
	});
}

test("pi under a loaded native adapter does not say none where Kata's offline status finds no hook", async () => {
	process.env.KATA_INBOX_USER = "pi-builder/kata-native";
	globalRegistry[nativeKey].adapters.set("native", { options: { scope: "user", contract: true } });
	const app = await pi({ env: homeWith(false) });
	await app.event("session_start", { reason: "startup" });
	const bare = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "pi-bare-"));
	expect(Bun.spawnSync(["git", "init", "-q", bare]).exitCode).toBe(0);
	try {
		await app.commands.get("kata").handler("status", { ...app.ctx, cwd: bare });
		const text = app.notes().at(-1)!;
		expect(text).toContain("kata adapter (loaded)");
		expect(text).not.toContain("none — run");
	} finally { await app.event("session_shutdown", { reason: "quit" }); }
});

test("pi completes /kata and /todo subcommands from static lists, with no Kata call", async () => {
	const app = await pi();
	await app.event("session_start", { reason: "startup" });
	const before = app.calls.length;
	const names = (command: string, prefix: string) => app.commands.get(command).getArgumentCompletions(prefix)?.map((c: any) => c.value) ?? null;
	expect(names("kata", "st")).toEqual(["status"]);
	expect(names("kata", "zz")).toBeNull();
	expect(names("todo", "t")).toEqual(["takeover"]);
	expect(app.calls.length).toBe(before);
});

const showsSince = (app: { calls: any[][] }, from: number) => app.calls.slice(from).filter(c => c[0] === "show").map(c => c[1]);

test("pi /kata refresh in a bound session reads the plan parent from Kata and says it refreshed", async () => {
	const app = await pi();
	await app.event("session_start", { reason: "startup" });
	const parent = await app.init(["Refresh me"]);
	const mark = app.calls.length;
	await app.kata("refresh");
	expect(app.notices.at(-1)).toEqual(["Kata plan refreshed.", "info"]);
	expect(showsSince(app, mark)).toEqual([parent]);
});

test("pi /kata refresh typed before the session has started says the plan could not be refreshed, as a warning, and reads nothing", async () => {
	const app = await pi();
	await app.kata("refresh");
	expect(app.notices).toEqual([["Kata plan could not be refreshed.", "warning"]]);
	expect(app.calls.map(c => c[0])).toEqual([]);
});

test("pi /kata refresh in a started session with no plan yet says it refreshed", async () => {
	const app = await pi();
	await app.event("session_start", { reason: "startup" });
	const mark = app.calls.length;
	await app.kata("refresh");
	expect(app.notices.at(-1)).toEqual(["Kata plan refreshed.", "info"]);
	expect(showsSince(app, mark)).toEqual([]);
});
