import { expect, test } from "bun:test";
import { createKataCore } from "../../core/kata-core";
import { NO_JOB } from "../../core/kata-cli";
import { teammateFor } from "../../core/delegates";
import { nodePlatform } from "../../core/node-host";
import type { HostId } from "../../core/settings";
import { memoryDelegateStore, realKata, unique, until } from "../support/kata-fixture";
import { testSettings } from "../support/core-settings";
import { assertIsolated } from "../support/isolation";
assertIsolated();

// How the core routes a shell command: whose it is, which teammate it runs under, where the actor is resolved, what a close records, what the
// lead's own `kata inbox` reads. Against real Kata, with the Kata calls the core makes recorded.
const { binary, cwd, run } = realKata({ prefix: "shell-route", author: "lead-actor", project: "delegates-test" });

type Seen = { args: string[]; cwd: string; env?: Record<string, string> };

function setup(host: HostId = "omp", transcript?: (ctx: unknown) => string | undefined) {
	const seen: Seen[] = [], entries: unknown[] = [], id = `route-${unique()}`;
	const core = createKataCore({
		platform: nodePlatform,
		delegateStore: memoryDelegateStore(),
		appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
		isMain: ctx => ctx.agent?.kind !== "sub",
		// A daemon that names the actor is what lets a session derive an inbox address.
		exec: async (_file, args, opts) => { seen.push({ args, cwd: opts.cwd, env: opts.env }); if (args[0] === "whoami") return { code: 0, stdout: JSON.stringify({ source: "daemon", actor: "lead-actor" }), stderr: "" }; return run(args, opts.cwd, undefined, opts.env, opts.input); },
		...transcript && { transcript },
	}, { settings: testSettings(binary, {}, host) });
	const ctx = { cwd, agent: { kind: "main", id: "lead" }, sessionManager: { getSessionId: () => id, getBranch: () => entries, getHeader: () => ({}) } };
	const child = (name: string) => ({ cwd, agent: { kind: "sub", id: name }, sessionManager: { getSessionId: () => name } });
	// A plan of one task, and a delegate that took it.
	async function delegated(name: string) {
		await core.session.start(ctx);
		await core.todo.apply(ctx, "init", { items: ["Build the widget"] }, NO_JOB);
		await core.delegates.apply({ type: "started", id: name, sessionId: name, leadSessionId: id, leadTeammate: "lead-mate", teammate: `mate-${name}`, text: "Build the widget" }, NO_JOB);
		return child(name);
	}
	return { core, ctx, id, seen, child, delegated };
}

test("a lead's close carries its session's transcript pair, and any other command is left as written", async () => {
	const { core, ctx, id } = setup();
	expect(await core.shell.route(ctx, "kata show ab12")).toBe("kata show ab12");
	const closed = await core.shell.route(ctx, "kata close ab12 --done");
	expect(closed).toContain("KATA_TRANSCRIPT_AGENT='omp'");
	expect(closed).toContain(`KATA_TRANSCRIPT_SESSION_ID='${id}'`);
	expect(await core.shell.route(ctx, "kata close ab12 --done", { session: "rotated" })).toContain("KATA_TRANSCRIPT_SESSION_ID='rotated'");
	expect(await core.shell.route(ctx, "kata list", { env: { KATA_AUTHOR: "someone" } })).toContain("KATA_AUTHOR='someone'");
});

test("the configured executable is never written into the agent's command", async () => {
	const { core, ctx } = setup();
	expect(binary).not.toBe("kata");
	expect(await core.shell.route(ctx, "kata list && kata show ab12")).toBe("kata list && kata show ab12");
});

test("a host Kata has no transcript reader for adds no transcript pair to a command", async () => {
	const { core, ctx } = setup("dsh");
	expect(await core.shell.route(ctx, "kata close ab12 --done")).toBe("kata close ab12 --done");
});

test("the lead's own `kata inbox` reads the address its session derived, unless the command names one", async () => {
	const { core, ctx } = setup();
	await core.session.start(ctx);
	expect(await until(() => !!core.session.derivedAddress())).toBe(true);
	const address = core.session.derivedAddress();
	expect(await core.shell.route(ctx, "kata inbox")).toContain(`KATA_INBOX_USER='${address}'`);
	expect(await core.shell.route(ctx, "KATA_INBOX_USER=me kata inbox")).toBe("KATA_INBOX_USER=me kata inbox");
	expect(await setup("opencode").core.shell.route(ctx, "kata inbox")).toBe("kata inbox");
});

test("a delegate's command runs under its teammate, in its binding's workspace and project, as the session's actor", async () => {
	const { core, delegated } = setup();
	const kid = await delegated("kid");
	const routed = await core.shell.route(kid, "kata close ab12 --done", { delegate: "kid" });
	expect(routed).toContain("--teammate 'mate-kid'");
	expect(routed).toContain(`--workspace '${cwd}'`);
	expect(routed).toContain("--project 'delegates-test'");
	expect(routed).toContain("KATA_AUTHOR='lead-actor'");
	expect(routed).toContain("KATA_TRANSCRIPT_SESSION_ID='kid'");
});

test("a delegate may not choose its actor: --as and an identity variable are refused", async () => {
	const { core, delegated } = setup();
	const kid = await delegated("kid");
	await expect(core.shell.route(kid, "kata close ab12 --as bob", { delegate: "kid" })).rejects.toThrow(/--as/);
	await expect(core.shell.route(kid, "KATA_TEAMMATE=other kata list", { delegate: "kid" })).rejects.toThrow(/KATA_TEAMMATE/);
});

test("an agent no record names runs under the teammate its lead's session gives it, and under no binding", async () => {
	const { core, ctx } = setup();
	const own = await core.shell.route(ctx, "kata list", { delegate: "stranger", lead: "lead-one" });
	expect(own).toContain(`--teammate '${teammateFor("stranger", "lead-one")}'`);
	expect(own).not.toContain("--workspace");
	expect(await core.shell.route(ctx, "kata list", { delegate: "stranger", lead: "lead-two" })).toContain(`--teammate '${teammateFor("stranger", "lead-two")}'`);
	expect(teammateFor("stranger", "lead-one")).not.toBe(teammateFor("stranger", "lead-two"));
});

test("the actor is resolved in the binding's workspace, wherever the command runs; an unbound agent's in its command's folder", async () => {
	const { core, delegated, seen, ctx } = setup();
	const kid = await delegated("kid");
	seen.length = 0;
	await core.shell.route(kid, "kata list", { delegate: "kid", cwd: "/nonexistent/elsewhere" });
	expect(seen.filter(call => call.cwd === "/nonexistent/elsewhere")).toEqual([]);
	await core.shell.route(ctx, "kata list", { delegate: "stranger", cwd: "/nonexistent/elsewhere" });
	expect(seen.filter(call => call.cwd === "/nonexistent/elsewhere").length).toBeGreaterThan(0);
});

test("a host that keeps no variable between calls pins the actor only on a command that may move it", async () => {
	const { core, delegated } = setup();
	const kid = await delegated("kid");
	expect(await core.shell.route(kid, "kata list", { delegate: "kid", onlyWhenMoved: true })).not.toContain("KATA_AUTHOR");
	expect(await core.shell.route(kid, "USER=other kata list", { delegate: "kid", onlyWhenMoved: true })).toContain("KATA_AUTHOR='lead-actor'");
	expect(await core.shell.route(kid, "kata list", { delegate: "kid" })).toContain("KATA_AUTHOR='lead-actor'");
});

test("a close the plugin runs records the session that made it, on every host that has a reader", async () => {
	const dropped = async (host: HostId, transcript?: (ctx: unknown) => string | undefined) => {
		const { core, ctx, id, seen } = setup(host, transcript);
		await core.session.start(ctx);
		await core.todo.apply(ctx, "init", { items: ["Drop me"] }, NO_JOB);
		const result = await core.todo.apply(ctx, "drop", { task: "Drop me", message: "This planned task is no longer needed." }, NO_JOB);
		expect(result.failed, result.text).toBeUndefined();
		return { id, closes: seen.filter(call => call.args[0] === "close").map(call => call.env) };
	};
	for (const host of ["omp", "codex", "hermes", "antigravity"] as const) {
		const { id, closes } = await dropped(host);
		expect(closes, host).toEqual([{ KATA_TRANSCRIPT_AGENT: host, KATA_TRANSCRIPT_SESSION_ID: id }]);
	}
	expect((await dropped("dsh")).closes).toEqual([{ KATA_CLOSE_TRANSCRIPT_ENABLED: "false" }]);
	expect((await dropped("omp", () => "own-session")).closes).toEqual([{ KATA_TRANSCRIPT_AGENT: "omp", KATA_TRANSCRIPT_SESSION_ID: "own-session" }]);
	expect((await dropped("omp", () => undefined)).closes).toEqual([{ KATA_CLOSE_TRANSCRIPT_ENABLED: "false" }]);
});
