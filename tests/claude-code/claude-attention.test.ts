import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";
import { claudeKata, PROJECT, type ClaudeHost } from "./claude-fixture";
import { eventually } from "../support/kata-fixture";

// Who writes session attention on Claude Code: the plugin with the `contract` option on and no Kata attention hook, Kata's hook
// when it has one, nobody otherwise. Read from `kata agent-hook status claude --json` in a HOME of its own.
const { host, issue, binary, kata, text, show, sh, cwd, userHome } = claudeKata("claude-attention");

type Install = "none" | "contract" | "all";
let homes = 0;
async function homeWith(install: Install) {
	const home = userHome(`attention-home-${++homes}`);
	if (install !== "none") await kata(["agent-hook", "install", "claude", ...install === "contract" ? ["--contract-only"] : [], "--executable", binary, "--json"], undefined, home);
	return home.HOME;
}
// `kata agent-hook attention-native <harness> <start|end> …` and `kata agent-hook status …`: the argv positions live here.
const attentionOf = (argv: readonly string[]) => argv[1] === "agent-hook" && argv[2] === "attention-native" ? { harness: argv[3], mode: argv[4] } : undefined;
const isStatusRead = (argv: readonly string[]) => argv[1] === "agent-hook" && argv[2] === "status";
const attentionCalls = (h: ClaudeHost, mode?: string) => h.calls.filter(c => { const call = attentionOf(c.argv); return call && (!mode || call.mode === mode); }).map(c => c.argv);
const statusOf = async (h: ClaudeHost) => (await h.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } })).text as string;
const rowOf = async (h: ClaudeHost) => (await statusOf(h)).split("\n").find(line => line.startsWith("attention  "))?.slice(11);
const claimed = async (h: ClaudeHost, title: string) => {
	const ref = await issue(title);
	const command = `kata claim ${ref}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, async () => ({ isError: (await sh(command)).code !== 0 }));
	// The plan adopts the claim with its next call.
	await h.todo({ op: "init", items: ["Under the claimed ticket"] });
	return ref;
};
const explicitRef = async (title: string) => {
	const ref = `${PROJECT}#${await issue(title)}`;
	await text(["claim", ref]);
	return ref;
};
// What Kata holds on the issue, which is what the hook's result is.
const stateOf = async (ref: string) => { const m = (await show(ref)).issue.metadata ?? {}; return { state: m["work.attention"], session: m["work.attention_session"], message: m["work.attention_msg"] }; };
const options = (contract: boolean) => ({ kataExecutable: binary, contract });

for (const install of ["none", "contract"] as const) {
	const setting = install === "none" ? "no hook" : "contract hook only";
	test(`contract on with no Kata attention hook (${setting}): the plugin writes a KATA_REF session's attention start and end`, async () => {
		const ref = await explicitRef("Attention lead");
		const h = host({ env: { HOME: await homeWith(install), KATA_REF: ref }, options: options(true) });
		await h.start();
		await eventually(async () => attentionCalls(h, "start").length, 1);
		expect(attentionCalls(h, "start")[0]).toContain(ref);
		expect(attentionOf(attentionCalls(h, "start")[0]!)?.harness).toBe("claude");
		expect(attentionCalls(h, "start")[0]).not.toContain("--host-pid");
		expect(h.calls.find(c => attentionOf(c.argv))?.init.env?.KATA_SESSION_ID).toBeTruthy();
		await eventually(async () => (await stateOf(ref)).state, "ok");
		expect((await stateOf(ref)).session).toBeTruthy();
		expect(await rowOf(h)).toBe("plugin");
		await h.end();
		expect(attentionCalls(h, "end").some(argv => argv.includes(ref))).toBe(true);
		expect(await stateOf(ref)).toMatchObject({ state: "needs-human", message: "session ended without hand-off" });
	});

	test(`contract on with no Kata attention hook (${setting}): the plugin starts attention for a ticket the lead claims`, async () => {
		const h = host({ env: { HOME: await homeWith(install) }, options: options(true) });
		await h.start();
		expect(attentionCalls(h)).toEqual([]);
		const mine = await claimed(h, "Claimed mid-session");
		await eventually(async () => attentionCalls(h, "start").some(argv => argv.some(arg => arg.endsWith(mine))), true);
		await eventually(async () => (await stateOf(mine)).state, "ok");
		await h.end();
		expect(attentionCalls(h, "end").some(argv => argv.some(arg => arg.endsWith(mine)))).toBe(true);
		expect(await stateOf(mine)).toMatchObject({ state: "needs-human", message: "session ended without hand-off" });
	});
}

test("contract on with Kata's attention hook at user scope: the plugin writes none for KATA_REF, and /kata status names both writers", async () => {
	const ref = await explicitRef("Hook attention lead");
	const home = await homeWith("all");
	const h = host({ env: { HOME: home, KATA_REF: ref }, options: options(true) });
	await h.start();
	expect(await rowOf(h)).toBe("kata hook (KATA_REF); plugin (other refs)");
	await h.end();
	expect(attentionCalls(h).some(argv => argv.includes(ref))).toBe(false);
});

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips this.
const attentionOnly = new TextDecoder().decode(Bun.spawnSync([binary, "agent-hook", "install", "--help"]).stdout).includes("attention only");

test.skipIf(!attentionOnly)("contract on with Kata's attention hook (--contract=false): the plugin writes attention for a ticket the lead claims, and none for KATA_REF", async () => {
	const ref = await explicitRef("Split attention lead");
	const home = userHome("attention-home-split").HOME;
	await kata(["agent-hook", "install", "claude", "--contract=false", "--executable", binary, "--json"], undefined, userHome("attention-home-split"));
	const pinned = host({ env: { HOME: home, KATA_REF: ref }, options: options(true) });
	await pinned.start();
	await pinned.end();
	expect(attentionCalls(pinned).some(argv => argv.includes(ref))).toBe(false);
	const h = host({ env: { HOME: home }, options: options(true) });
	await h.start();
	expect(attentionCalls(h)).toEqual([]);
	const mine = await claimed(h, "Claimed beside the hook");
	await eventually(async () => attentionCalls(h, "start").some(argv => argv.some(arg => arg.endsWith(mine))), true);
	await eventually(async () => (await stateOf(mine)).state, "ok");
	await h.end();
	expect(attentionCalls(h, "end").some(argv => argv.some(arg => arg.endsWith(mine)))).toBe(true);
});

test("contract on with Kata's attention hook at project scope: the plugin writes none for KATA_REF", async () => {
	const ref = await explicitRef("Project hook attention lead");
	try {
		await kata(["agent-hook", "install", "claude", "--scope", "project", "--executable", binary, "--json"], undefined, { HOME: await homeWith("none") });
		const h = host({ env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(true) });
		await h.start();
		expect(await rowOf(h)).toBe("kata hook (KATA_REF); plugin (other refs)");
		await h.end();
		expect(attentionCalls(h).some(argv => argv.includes(ref))).toBe(false);
	} finally { rmSync(path.join(cwd, ".claude"), { recursive: true, force: true }); }
});

test("contract off: the plugin writes no attention, and /kata status says how to get Kata's", async () => {
	const ref = await explicitRef("Contract off lead");
	const h = host({ env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(false) });
	await h.start();
	expect(await rowOf(h)).toBe("none — run kata agent-hook install claude");
	await h.end();
	const other = host({ env: { HOME: await homeWith("none") }, options: options(false) });
	await other.start();
	await claimed(other, "Claimed with the contract off");
	await other.end();
	expect(attentionCalls(h)).toEqual([]);
	expect(attentionCalls(other)).toEqual([]);
});

test("a failed status read leaves attention off and /kata status says it is unknown", async () => {
	const ref = await explicitRef("Unknown status lead");
	const h = host({
		env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(true),
		before: async argv => isStatusRead(argv) ? { exitCode: 1, stdout: "", stderr: "boom", isStdoutTruncated: false, isStderrTruncated: false } : undefined
	});
	await h.start();
	const status = await rowOf(h);
	await h.end();
	expect(attentionCalls(h)).toEqual([]);
	expect(status).toMatch(/^unknown — .*; the plugin writes none$/);
});

test("a session switch whose status read fails ends the session it leaves under the harness it started with, and starts nothing", async () => {
	const ref = await explicitRef("Switch lead");
	let failing = false;
	const h = host({
		env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(true),
		before: async argv => failing && isStatusRead(argv) ? { exitCode: 1, stdout: "", stderr: "boom", isStdoutTruncated: false, isStderrTruncated: false } : undefined
	});
	await h.start();
	await eventually(async () => (await stateOf(ref)).state, "ok");
	failing = true;
	h.state.session = crypto.randomUUID();
	await h.todo({ op: "view" });
	await eventually(async () => (await stateOf(ref)).state, "needs-human");
	expect(await rowOf(h)).toMatch(/^unknown — .*; the plugin writes none$/);
	await h.end();
	expect(attentionCalls(h).every(argv => attentionOf(argv)?.harness === "claude")).toBe(true);
	expect(attentionCalls(h, "start")).toHaveLength(1);
	expect(attentionCalls(h, "end")).toHaveLength(1);
});

test("a shutdown ends attention before the plan's audit", async () => {
	const ref = await explicitRef("Order lead");
	const h = host({ env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(true) });
	await h.start();
	await h.todo({ op: "init", items: ["Audit me"] });
	await eventually(async () => (await stateOf(ref)).state, "ok");
	const before = h.calls.length;
	await h.end();
	const after = h.calls.slice(before).map(c => c.argv);
	const ended = after.findIndex(argv => attentionOf(argv)?.mode === "end");
	expect(ended).toBeGreaterThanOrEqual(0);
	expect(after.slice(0, ended).some(argv => ["close", "comment"].includes(argv[1]!))).toBe(false);
});
