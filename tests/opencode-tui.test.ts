import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openCodeKata, withHome } from "./opencode-fixture";
import { openCodeTui, waitFor, type FakeTui, type OpenCodeInstance, type OpenCodeTuiOptions } from "./opencode-host";
import { tuiPlugin, type Timing } from "../plugins/opencode/tui";

const { startHost, newSession, kataCalls, forgetCalls, holdCalls, releaseCalls, kataDown } = openCodeKata("opencode-tui");

// Short retries: the production delays are for a server still loading its plugins.
const FAST: Timing = { retryMs: [1, 1, 1], checkMs: 5000 };
const STATUS = "kata.status";
const UNAVAILABLE = { type: "rpc.unavailable", message: "RPC is unavailable: kata" };

/** Loads the TUI part against `host`, as OpenCode does at launch. */
function tuiOn(host: OpenCodeInstance, options?: OpenCodeTuiOptions, timing = FAST): FakeTui {
	const tui = openCodeTui(host, options);
	void tuiPlugin(timing).setup(tui.context);
	return tui;
}
const inSession = (host: OpenCodeInstance) => ({ type: "session", sessionID: newSession(host).id }) as const;
const settle = () => Bun.sleep(150);
const statusCalls = (tui: FakeTui) => tui.rpcCalls.filter(call => call.method === "status");

test("the TUI part registers one palette and slash command", async () => {
	const host = await startHost();
	const tui = tuiOn(host);
	expect(tui.commands.map(({ id, title, group, palette, slash }) => ({ id, title, group, palette, slash }))).toEqual([{ id: STATUS, title: "Kata status", group: "Kata", palette: true, slash: { name: "kata:status" } }]);
});

test("/kata:status in a session opens the status in one dialog and posts nothing into the session", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { route: inSession(host) });
		tui.run(STATUS);
		await waitFor(() => tui.alerts.length > 0);
		await settle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].title).toBe("Kata status");
		expect(tui.alerts[0].message).toMatch(/^workspace /);
		expect(tui.alerts[0].message).toMatch(/More: kata doctor$/);
		expect(host.posted).toEqual([]);
		// The call names its location: without it the server answers for its own working directory.
		expect(statusCalls(tui)).toHaveLength(1);
		expect(statusCalls(tui)[0].options).toMatchObject({ location: { directory: host.ctx.location.directory } });
	});
});

test("/kata:status in a child session says the status is the main session's", async () => {
	const host = await startHost();
	const tui = tuiOn(host, { route: { type: "session", sessionID: host.createSession({ parentID: newSession(host).id }).id } });
	tui.run(STATUS);
	await waitFor(() => tui.alerts.length > 0);
	await settle();
	expect(tui.alerts.map(alert => alert.message)).toEqual(["/kata answers in the main session only."]);
});

test("/kata:status on the home screen asks for a session and calls no status RPC", async () => {
	const host = await startHost();
	const tui = tuiOn(host, { route: { type: "home" } });
	tui.run(STATUS);
	await waitFor(() => tui.alerts.length > 0);
	await settle();
	expect(tui.alerts).toEqual([{ title: "Kata status", message: "Open a session: /kata:status answers for the current session." }]);
	expect(statusCalls(tui)).toEqual([]);
});

test("a failed status call is one alert and no unhandled rejection", async () => {
	const rejections: unknown[] = [];
	const onRejection = (reason: unknown) => void rejections.push(reason);
	process.on("unhandledRejection", onRejection);
	try {
		const host = await startHost();
		const tui = tuiOn(host, { route: inSession(host), rpcErrors: { status: [{ type: "rpc.internal", message: "boom" }] } });
		tui.run(STATUS);
		await waitFor(() => tui.alerts.length > 0);
		await settle();
		expect(rejections).toEqual([]);
		expect(tui.alerts.map(alert => alert.message)).toEqual(["Kata could not answer /kata: boom"]);
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("a status call the server answers rpc.unavailable is retried, and a server that never loads ends in one alert", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const loaded = tuiOn(host, { route: inSession(host), rpcErrors: { status: [UNAVAILABLE, UNAVAILABLE] } });
		loaded.run(STATUS);
		await waitFor(() => loaded.alerts.length > 0);
		await settle();
		expect(loaded.alerts).toHaveLength(1);
		expect(loaded.alerts[0].message).toMatch(/^workspace /);
		expect(statusCalls(loaded)).toHaveLength(3);

		const never = tuiOn(host, { route: inSession(host), rpcErrors: { status: Array(4).fill(UNAVAILABLE) } });
		never.run(STATUS);
		await waitFor(() => never.alerts.length > 0);
		await settle();
		expect(never.alerts.map(alert => alert.message)).toEqual(["Kata could not answer /kata: RPC is unavailable: kata"]);
		expect(statusCalls(never)).toHaveLength(4);
		expect(host.posted).toEqual([]);
	});
});

// Launch check

test("a missing hook is offered at launch: confirmed, it installs the hook on the server and says to restart", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { confirm: true });
		await waitFor(() => tui.alerts.length > 0);
		await settle();
		expect(tui.confirms).toEqual([{ title: "Kata", message: "Install Kata's hook for OpenCode? This runs `kata agent-hook install opencode` and edits your user OpenCode config.", label: { confirm: "Install", cancel: "Not now" } }]);
		expect(kataCalls().filter(line => line.startsWith("agent-hook install opencode"))).toHaveLength(1);
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toContain("Restart OpenCode");
		expect(host.posted).toEqual([]);
		// The hook is there now: a later launch finds nothing to offer.
		const again = tuiOn(host, { confirm: true });
		await settle();
		expect(again.confirms).toEqual([]);
	});
});

test("a declined offer installs nothing and shows nothing more", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { confirm: false });
		await waitFor(() => tui.confirms.length > 0);
		await settle();
		expect(kataCalls().filter(line => line.startsWith("agent-hook install"))).toEqual([]);
		expect(tui.alerts).toEqual([]);
	});
});

test("an installed hook and a working Kata show no dialog at launch", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host);
		await waitFor(() => kataCalls().some(line => line.startsWith("agent-hook status")));
		await settle();
		expect(tui.confirms).toEqual([]);
		expect(tui.alerts).toEqual([]);
		expect(host.posted).toEqual([]);
	});
});

test("a Kata that cannot start is named once at launch, with the fix", async () => {
	const host = await startHost({ executable: "/nonexistent/kata" });
	const tui = tuiOn(host);
	await waitFor(() => tui.alerts.length > 0);
	await settle();
	expect(tui.alerts).toHaveLength(1);
	expect(tui.alerts[0].title).toBe("Kata");
	expect(tui.alerts[0].message).toContain("Kata cannot be started");
	expect(tui.alerts[0].message).toContain("Install Kata");
	expect(tui.alerts[0].message).toMatch(/ \/kata:status for more\.$/);
	expect(tui.confirms).toEqual([]);
	expect(host.posted).toEqual([]);
});

test("a Kata below the minimum is named once at launch", async () => {
	const stub = path.join(mkdtempSync(path.join(tmpdir(), "oc-old-kata-")), "kata");
	writeFileSync(stub, `#!/bin/sh\nprintf '%s\\n' '{"kata_api_version":1,"version":"0.23.0"}'\n`);
	chmodSync(stub, 0o755);
	const host = await startHost({ executable: stub });
	const tui = tuiOn(host);
	await waitFor(() => tui.alerts.length > 0);
	await settle();
	expect(tui.alerts).toHaveLength(1);
	expect(tui.alerts[0].message).toContain("Upgrade Kata");
	expect(tui.alerts[0].message).toMatch(/ \/kata:status for more\.$/);
});

test("an unreachable Kata daemon is named once at launch", async () => {
	kataDown();
	const host = await startHost();
	const tui = tuiOn(host);
	await waitFor(() => tui.alerts.length > 0);
	await settle();
	expect(tui.alerts).toHaveLength(1);
	expect(tui.alerts[0].message).toContain("Kata is unreachable");
	expect(tui.alerts[0].message).toContain("kata doctor");
});

test("a launch check that hangs shows nothing, however late Kata answers", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		holdCalls("agent-hook");
		const tui = tuiOn(host, { confirm: true }, { retryMs: [1], checkMs: 100 });
		await waitFor(() => kataCalls().some(line => line.startsWith("agent-hook")));
		await Bun.sleep(150);
		releaseCalls();
		await Bun.sleep(200);
		expect(tui.confirms).toEqual([]);
		expect(tui.alerts).toEqual([]);
	});
});

test("a TUI that loads the part again checks Kata only once", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const storage = {};
		tuiOn(host, { storage });
		await waitFor(() => kataCalls().some(line => line.startsWith("agent-hook status")));
		await settle();
		forgetCalls();
		const reloaded = tuiOn(host, { storage });
		await settle();
		expect(kataCalls()).toEqual([]);
		expect(reloaded.rpcCalls).toEqual([]);
		expect(reloaded.alerts).toEqual([]);
	});
});
