import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import { claudeKata, PROJECT, type ClaudeHost } from "./claude-fixture";
import { eventually } from "./kata-fixture";

// Who writes session attention on Claude Code: the plugin with the `contract` option on and no Kata attention hook, Kata's hook
// when it has one, nobody otherwise. Read from `kata agent-hook status claude --json` in a HOME of its own.
const { host, issue, binary, kata, text, sh, cwd, scratch } = claudeKata("claude-attention");

type Install = "none" | "contract" | "all";
async function homeWith(install: Install) {
	const home = mkdtempSync(path.join(scratch, "attention-home-"));
	if (install !== "none") await kata(["agent-hook", "install", "claude", ...install === "contract" ? ["--contract-only"] : [], "--executable", binary, "--json"], undefined, { HOME: home });
	return home;
}
const attentionCalls = (h: ClaudeHost, mode?: string) => h.calls.filter(c => c.argv[2] === "attention-native" && (!mode || c.argv[4] === mode)).map(c => c.argv);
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
const options = (contract: boolean) => ({ kataExecutable: binary, contract });

for (const install of ["none", "contract"] as const) {
	const setting = install === "none" ? "no hook" : "contract hook only";
	test(`contract on with no Kata attention hook (${setting}): the plugin writes a KATA_REF session's attention start and end`, async () => {
		const ref = await explicitRef("Attention lead");
		const h = host({ env: { HOME: await homeWith(install), KATA_REF: ref }, options: options(true) });
		await h.start();
		await eventually(async () => attentionCalls(h, "start").length, 1);
		expect(attentionCalls(h, "start")[0]).toContain(ref);
		expect(attentionCalls(h, "start")[0]!.slice(2, 4)).toEqual(["attention-native", "claude"]);
		expect(await rowOf(h)).toBe("plugin");
		await h.end();
		expect(attentionCalls(h, "end").some(argv => argv.includes(ref))).toBe(true);
	});

	test(`contract on with no Kata attention hook (${setting}): the plugin starts attention for a ticket the lead claims`, async () => {
		const h = host({ env: { HOME: await homeWith(install) }, options: options(true) });
		await h.start();
		expect(attentionCalls(h)).toEqual([]);
		const mine = await claimed(h, "Claimed mid-session");
		await eventually(async () => attentionCalls(h, "start").some(argv => argv.some(arg => arg.endsWith(mine))), true);
		await h.end();
		expect(attentionCalls(h, "end").some(argv => argv.some(arg => arg.endsWith(mine)))).toBe(true);
	});
}

test("contract on with Kata's attention hook at user scope: the plugin writes none and /kata status names the hook", async () => {
	const ref = await explicitRef("Hook attention lead");
	const home = await homeWith("all");
	const h = host({ env: { HOME: home, KATA_REF: ref }, options: options(true) });
	await h.start();
	const other = host({ env: { HOME: home }, options: options(true) });
	await other.start();
	await claimed(other, "Claimed under a hook");
	expect(await rowOf(h)).toBe("kata hook (user)");
	await h.end();
	await other.end();
	expect(attentionCalls(h)).toEqual([]);
	expect(attentionCalls(other)).toEqual([]);
});

test("contract on with Kata's attention hook at project scope: the plugin writes none", async () => {
	const ref = await explicitRef("Project hook attention lead");
	try {
		await kata(["agent-hook", "install", "claude", "--scope", "project", "--executable", binary, "--json"], undefined, { HOME: await homeWith("none") });
		const h = host({ env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(true) });
		await h.start();
		expect(await rowOf(h)).toBe("kata hook (project)");
		await h.end();
		expect(attentionCalls(h)).toEqual([]);
	} finally { rmSync(path.join(cwd, ".claude"), { recursive: true, force: true }); }
});

test("contract off: the plugin writes no attention, and /kata status says how to get Kata's", async () => {
	const ref = await explicitRef("Contract off lead");
	const h = host({ env: { HOME: await homeWith("none"), KATA_REF: ref }, options: options(false) });
	await h.start();
	expect(await rowOf(h)).toBe("none — run kata agent setup claude");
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
		before: async argv => argv[1] === "agent-hook" && argv[2] === "status" ? { exitCode: 1, stdout: "", stderr: "boom", isStdoutTruncated: false, isStderrTruncated: false } : undefined
	});
	await h.start();
	const status = await rowOf(h);
	await h.end();
	expect(attentionCalls(h)).toEqual([]);
	expect(status).toMatch(/^unknown — .*; the plugin writes none$/);
});
