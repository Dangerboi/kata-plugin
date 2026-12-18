import { afterEach, beforeEach, expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { attentionOnly, openCodeKata, withHome, test } from "./opencode-fixture";
import { openCodeTui, type FakeTui, type OpenCodeInstance, type OpenCodeTuiOptions } from "./opencode-host";
import { LIMITS } from "../../plugins/opencode/core/limits";
import { tuiPlugin } from "../../plugins/opencode/src/tui";

const { startHost, newSession, kataCalls, forgetCalls, holdCalls, releaseCalls, kataDown, cwd, wrapper } = openCodeKata("opencode-tui");

// Short retries: the production delays are for a server still loading its plugins.
const FAST = { tuiRetryMs: 1, tuiCheckMs: 5000, tuiStatusMs: 5000, tuiInstallMs: 5000 } as const;
const production = { ...LIMITS };
beforeEach(() => void Object.assign(LIMITS, FAST));
const limit = (key: keyof typeof LIMITS & string, ms: number) => void ((LIMITS as Record<string, number>)[key] = ms);
afterEach(() => void Object.assign(LIMITS, production));
const STATUS = "kata.status";
const UNAVAILABLE = { type: "rpc.unavailable", message: "RPC is unavailable: kata" };

/** Loads the TUI part against `host`, as OpenCode does at launch; `idle` resolves once everything it started has finished. */
function tuiOn(host: OpenCodeInstance, options?: OpenCodeTuiOptions): FakeTui & { idle(): Promise<void> } {
	const tui = openCodeTui(host, options);
	const plugin = tuiPlugin();
	plugin.setup(tui.context);
	return Object.assign(tui, { idle: plugin.idle });
}
const inSession = (host: OpenCodeInstance) => ({ type: "session", sessionID: newSession(host).id }) as const;
const callsOf = (tui: FakeTui, method: string) => tui.rpcCalls.filter(call => call.method === method);
/** Runs `/kata:status` and waits for its dialog. */
async function status(tui: ReturnType<typeof tuiOn>) {
	tui.run(STATUS);
	await tui.idle();
	return tui.alerts.filter(alert => alert.title === "Kata status");
}
const stub = (body: string) => {
	const file = path.join(mkdtempSync(path.join(tmpdir(), "oc-stub-")), "kata");
	writeFileSync(file, `#!/bin/sh\n${body}\n`);
	chmodSync(file, 0o755);
	return file;
};

test("the TUI part registers one palette and slash command", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host);
		expect(tui.commands.map(({ id, title, group, palette, slash }) => ({ id, title, group, palette, slash }))).toEqual([{ id: STATUS, title: "Kata status", group: "Kata", palette: true, slash: { name: "kata:status" } }]);
	});
});

test("/kata:status in a session opens the status in one dialog and posts nothing into the session", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { route: inSession(host) });
		const [alert, ...more] = await status(tui);
		expect(more).toEqual([]);
		expect(alert.message).toMatch(/^workspace /);
		expect(alert.message).toMatch(/More: kata doctor$/);
		expect(host.posted).toEqual([]);
		// The call names its location: without it the server answers for its own working directory.
		expect(callsOf(tui, "status")).toHaveLength(1);
		expect(callsOf(tui, "status")[0].options).toMatchObject({ location: { directory: host.ctx.location.directory } });
	});
});

test("/kata:status asks for the folder the session is in, not the one the TUI started in", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const route = inSession(host);
		// The TUI started elsewhere; the session reports the folder this server instance serves.
		const tui = tuiOn(host, { route, directory: "/elsewhere", sessionDirectories: { [route.sessionID]: host.ctx.location.directory } });
		const [alert] = await status(tui);
		expect(alert.message).toMatch(/^workspace /);
		expect(callsOf(tui, "status")[0].options).toMatchObject({ location: { directory: host.ctx.location.directory } });
	});
});

test("/kata:status with no location for the session or the TUI says so, without calling the server", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { route: inSession(host), directory: null });
		const [alert] = await status(tui);
		expect(alert.message).toContain("did not say which folder");
		expect(alert.message).not.toContain("undefined");
		expect(callsOf(tui, "status")).toEqual([]);
	});
});

test("/kata:status in a child session says the status is the main session's", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { route: { type: "session", sessionID: host.createSession({ parentID: newSession(host).id }).id } });
		expect((await status(tui)).map(alert => alert.message)).toEqual(["/kata answers in the main session only."]);
	});
});

test("/kata:status on the home screen asks for a session and calls no status RPC", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { route: { type: "home" } });
		expect(await status(tui)).toEqual([{ title: "Kata status", message: "Open a session: /kata:status answers for the current session." }]);
		expect(callsOf(tui, "status")).toEqual([]);
	});
});

test("a failed status call is one alert and no unhandled rejection", async () => {
	const rejections: unknown[] = [];
	const onRejection = (reason: unknown) => void rejections.push(reason);
	process.on("unhandledRejection", onRejection);
	try {
		await withHome(true, async () => {
			const host = await startHost();
			const tui = tuiOn(host, { route: inSession(host), rpcErrors: { status: [{ type: "rpc.internal", message: "boom" }] } });
			expect((await status(tui)).map(alert => alert.message)).toEqual(["Kata could not answer /kata: boom"]);
			await tui.idle();
			expect(rejections).toEqual([]);
		});
	} finally {
		process.off("unhandledRejection", onRejection);
	}
});

test("a call the server answers rpc.unavailable is retried until its window ends, then ends in one alert", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		// Ten refusals: more than any fixed number of tries.
		const loaded = tuiOn(host, { route: inSession(host), rpcErrors: { status: Array(10).fill(UNAVAILABLE) } });
		const [alert] = await status(loaded);
		expect(alert.message).toMatch(/^workspace /);
		expect(callsOf(loaded, "status")).toHaveLength(11);

		// A server that never loads: the window (50 ms) ends the retries.
		limit("tuiStatusMs", 50);
		const never = tuiOn(host, { route: inSession(host), rpcErrors: { status: Array(100_000).fill(UNAVAILABLE) } });
		const [last] = await status(never);
		expect(last.message).toBe("Kata could not answer /kata: RPC is unavailable: kata");
		expect(host.posted).toEqual([]);
	});
});

// Launch check

test("a missing hook is offered at launch: confirmed, it installs the hook in the folder and says to restart", async () => {
	await withHome(false, async () => {
		const log = path.join(mkdtempSync(path.join(tmpdir(), "oc-cwd-")), "log");
		const host = await startHost({ executable: stub(`echo "$PWD|$*" >> '${log}'\nexec '${wrapper}' "$@"`) });
		const tui = tuiOn(host, { confirm: true });
		await tui.idle();
		expect(tui.confirms).toHaveLength(1);
		expect(tui.confirms[0]).toMatchObject({ title: "Kata", label: { confirm: "Install", cancel: "Not now" } });
		expect(tui.confirms[0].message).toContain("Kata's contract hook is not set up for opencode");
		expect(tui.confirms[0].message).toContain("kata agent-hook install opencode` and edits your user OpenCode config");
		const installs = readFileSync(log, "utf8").split("\n").filter(line => line.includes("|agent-hook install opencode"));
		expect(installs).toHaveLength(1);
		expect(installs[0].split("|")[0]).toBe(cwd);
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toContain("Restart OpenCode");
		expect(host.posted).toEqual([]);
	});
});

test.skipIf(!attentionOnly)("a hook that writes attention only is offered the full install at launch", async () => {
	const saved = process.env.KATA_INBOX_USER;
	process.env.KATA_INBOX_USER = "oc-builder/attention-only";
	try {
		await withHome("attention", async () => {
			const host = await startHost();
			const tui = tuiOn(host, { confirm: true });
			await tui.idle();
			expect(tui.confirms).toHaveLength(1);
			expect(tui.confirms[0].message).toContain("Turn on the plugin's contract option, or run kata agent-hook install opencode");
			expect(kataCalls().filter(line => line.startsWith("agent-hook install opencode"))).toHaveLength(1);
		});
	} finally {
		if (saved === undefined) delete process.env.KATA_INBOX_USER; else process.env.KATA_INBOX_USER = saved;
	}
});

test("a declined offer installs nothing and is not made again for the same hook state, also after a restart", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const durable = {};
		const first = tuiOn(host, { confirm: false, durable });
		await first.idle();
		expect(first.confirms).toHaveLength(1);
		expect(kataCalls().filter(line => line.startsWith("agent-hook install"))).toEqual([]);
		expect(first.alerts).toEqual([]);
		// A new TUI process: its memory is gone, the decline is kept.
		const second = tuiOn(host, { confirm: true, durable });
		await second.idle();
		expect(second.confirms).toEqual([]);
		expect(second.alerts).toEqual([]);
	});
});

test("a decline is forgotten once the hook is in place, so a later loss is offered again", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const durable = {};
		await tuiOn(host, { confirm: false, durable }).idle();
		const hook = (verb: string) => Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", verb, "opencode", ...(verb === "install" ? ["--api", "v2", "--contract-only"] : [])], { env: { ...process.env } }).exitCode;
		expect(hook("install")).toBe(0);
		const installed = tuiOn(host, { confirm: true, durable });
		await installed.idle();
		expect(installed.confirms).toEqual([]);
		expect(hook("uninstall")).toBe(0);
		const lost = tuiOn(host, { confirm: true, durable });
		await lost.idle();
		expect(lost.confirms).toHaveLength(1);
	});
});

test("a hook state that cannot be read keeps the decline instead of forgetting it", async () => {
	await withHome(false, async () => {
		const durable = {};
		const declined = tuiOn(await startHost(), { confirm: false, durable });
		await declined.idle();
		expect(declined.confirms).toHaveLength(1);
		const cold = await startHost({ executable: stub(`case "$*" in *"agent-hook status"*) echo '{"error":{"code":"x","message":"cold"}}' >&2; exit 1;; esac\nexec '${wrapper}' "$@"`) });
		const unreadable = tuiOn(cold, { confirm: true, durable });
		await unreadable.idle();
		expect(unreadable.confirms).toEqual([]);
		expect(unreadable.alerts).toEqual([]);
		// Once the state reads again and the hook is still missing, the earlier decline still holds.
		const again = tuiOn(await startHost(), { confirm: true, durable });
		await again.idle();
		expect(again.confirms).toEqual([]);
	});
});

test("the install failure alert does not wait for, or depend on, the diagnostics report", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { confirm: true, rpcErrors: { installHook: [{ type: "rpc.internal", message: "boom" }], report: [{ type: "rpc.internal", message: "no sink" }] } });
		await tui.idle();
		expect(tui.alerts.map(alert => alert.message)).toEqual(["Could not install the hook: boom"]);
	});
});

test("a failed install says it could not install the hook, and so does a rejected call", async () => {
	await withHome(false, async () => {
		const failing = await startHost({ executable: stub(`case "$*" in *"agent-hook install"*) echo '{"error":{"code":"x","message":"disk full"}}' >&2; exit 1;; esac\nexec '${wrapper}' "$@"`) });
		const tui = tuiOn(failing, { confirm: true });
		await tui.idle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toMatch(/^Could not install the hook: .*disk full/);

		const host = await startHost();
		const rejected = tuiOn(host, { confirm: true, rpcErrors: { installHook: [{ type: "rpc.internal", message: "boom" }] } });
		await rejected.idle();
		expect(rejected.alerts.map(alert => alert.message)).toEqual(["Could not install the hook: boom"]);
	});
});

test("an installed hook and a working Kata show no dialog at launch", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.confirms).toEqual([]);
		expect(tui.alerts).toEqual([]);
		expect(host.posted).toEqual([]);
	});
});

// Kata's OpenCode adapter as it registers itself in the server when OpenCode loads it, from whatever file; "broken": a registry the plugin cannot read.
function registered(state: "loaded" | "broken", body: () => Promise<void>) {
	const key = Symbol.for("kata.opencode.native.plugins.v1"), global = globalThis as Record<symbol, unknown>;
	const before = global[key];
	global[key] = state === "broken" ? { adapters: {} } : { adapters: new Map([["user::", { options: { scope: "user", workspace: "" }, key: "user::", route: "", enabled: { contract: true, attention: true } }]]) };
	return body().finally(() => { if (before === undefined) delete global[key]; else global[key] = before; });
}

test("a Kata adapter loaded from a file the offline status cannot see is no missing hook at launch", async () => {
	await withHome(false, () => registered("loaded", async () => {
		const tui = tuiOn(await startHost(), { confirm: true });
		await tui.idle();
		expect(tui.confirms).toEqual([]);
		expect(tui.alerts).toEqual([]);
	}));
});

test("with the contract option on, a missing hook is not offered at launch, and an unreadable adapter registry is named", async () => {
	await withHome(false, async () => {
		const plain = tuiOn(await startHost({ contract: true }), { confirm: true });
		await plain.idle();
		expect(plain.confirms).toEqual([]);
		expect(plain.alerts).toEqual([]);
		await registered("broken", async () => {
			const unclear = tuiOn(await startHost({ contract: true }), { confirm: true });
			await unclear.idle();
			expect(unclear.confirms).toEqual([]);
			expect(unclear.alerts.map(alert => alert.message)).toEqual(["Kata: it is unclear whether Kata's opencode hook supplies the Kata contract (unknown — Kata's OpenCode adapter registry is unreadable), so this plugin supplies none. /kata:status for more."]);
		});
	});
});

test("a Kata that cannot start is named once at launch, with the fix in the plugin's own words", async () => {
	await withHome(true, async () => {
		const host = await startHost({ executable: "/nonexistent/kata" });
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].title).toBe("Kata");
		expect(tui.alerts[0].message).toContain("Kata cannot be started");
		expect(tui.alerts[0].message).toContain("or set executable or KATA_OPENCODE_EXECUTABLE to its path");
		expect(tui.alerts[0].message).toMatch(/ \/kata:status for more\.$/);
		expect(tui.confirms).toEqual([]);
		expect(host.posted).toEqual([]);
	});
});

test("a Kata below the minimum is named once at launch", async () => {
	await withHome(true, async () => {
		const host = await startHost({ executable: stub(`printf '%s\\n' '{"kata_api_version":1,"version":"0.23.0"}'`) });
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toContain("Upgrade Kata");
		expect(tui.alerts[0].message).toMatch(/ \/kata:status for more\.$/);
	});
});

test("a Kata older than OpenCode's own minimum is refused at launch with that minimum named", async () => {
	await withHome(true, async () => {
		const host = await startHost({ executable: stub(`printf '%s\\n' '{"kata_api_version":1,"version":"0.26.0"}'`) });
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toContain("Kata 0.26.0 is below the minimum 0.27.0. Upgrade Kata");
	});
});

test("a slow Kata is not mistaken for an unreachable one: the probe has the startup notice's budget", async () => {
	await withHome(true, async () => {
		// Answers after 1 s: longer than a hook read's limit (shortened here), within the probe's budget.
		const host = await startHost({ executable: stub(`if [ "$1" = list ]; then sleep 1; fi\nexec '${wrapper}' "$@"`) });
		limit("agentHookMs", 300);
		limit("tuiCheckMs", 20_000);
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.alerts).toEqual([]);
	});
});

test("an unreachable Kata daemon is named once at launch", async () => {
	await withHome(true, async () => {
		kataDown();
		const host = await startHost();
		const tui = tuiOn(host);
		await tui.idle();
		expect(tui.alerts).toHaveLength(1);
		expect(tui.alerts[0].message).toContain("Kata is unreachable");
		expect(tui.alerts[0].message).toContain("kata doctor");
	});
});

test("a launch check retried past the server's loading shows its answer", async () => {
	await withHome(false, async () => {
		const host = await startHost();
		const tui = tuiOn(host, { confirm: false, rpcErrors: { check: Array(8).fill(UNAVAILABLE) } });
		await tui.idle();
		expect(callsOf(tui, "check")).toHaveLength(9);
	});
});

test("a launch check that hangs shows nothing, and the TUI's failure reaches the server's diagnostics", async () => {
	await withHome(false, async () => {
		const debugFile = path.join(mkdtempSync(path.join(tmpdir(), "oc-debug-")), "debug.log");
		const host = await startHost({ debugFile });
		holdCalls("agent-hook");
		limit("tuiCheckMs", 100);
		const tui = tuiOn(host, { confirm: true });
		await tui.idle();
				releaseCalls();
		expect(tui.confirms).toEqual([]);
		expect(tui.alerts).toEqual([]);
		expect(existsSync(debugFile) ? readFileSync(debugFile, "utf8") : "").toContain("kata-opencode TUI: launch check failed");
	});
});

test("a TUI that loads the part again checks Kata only once", async () => {
	await withHome(true, async () => {
		const host = await startHost();
		const storage = {};
		const first = tuiOn(host, { storage });
		await first.idle();
		forgetCalls();
		const reloaded = tuiOn(host, { storage });
		await reloaded.idle();
		expect(kataCalls()).toEqual([]);
		expect(reloaded.rpcCalls).toEqual([]);
		expect(reloaded.alerts).toEqual([]);
	});
});

test("each wait of the TUI outlasts what the server spends on its call", () => {
	expect(production.tuiCheckMs).toBeGreaterThan(production.versionProbeMs + production.probeMs + 2 * production.agentHookMs);
	expect(production.tuiStatusMs).toBeGreaterThan(production.probeMs);
	expect(production.tuiInstallMs).toBeGreaterThan(production.probeMs);
});
