import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { LIMITS } from "../../plugins/claude-code/core/limits";
import { KATA_SUBCOMMANDS, STATUS_POINTER, USAGE } from "../../core/session-status";
import { daemonUnavailable } from "../support/kata-errors";
import { claudeKata, KEYS, pausedClock, PROJECT, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, EVIDENCE, eventually, finishes, holdKata, MESSAGE, shortened } from "../support/kata-fixture";

// The Claude mod's plan band, todo cards, `#` ticket completion and /todo, against a real Kata. A todo call writes `$.state`,
// the render hooks read it back: the cards and the band are checked through `ui.render`, as the transcript would draw them.
// How each surface lays them out is drawn in plugins/claude-code/tests/ui.test.tsx.
const { host, issue, deleteIssue, sessionParents, show, binary, author, kata, scratch, userHome, cwd: workCwd, home: hostHome } = claudeKata("claude-ui");

// The engine's JSX factory, which the render hooks call: an element is its type, props and children.
(globalThis as any).h = (type: string, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props, children });

/** Swaps the host's `$.state` for one with a settable round-trip delay and a hold on the plan write, its `$.ui` for one that resolves the render components and keeps the startup notice apart from the toasts, and adds `$.command.register`. */
function engineUi(h: ClaudeHost) {
	const held = new Map<string, unknown>();
	const toasts: string[] = [];
	// The startup notice (it ends with the status pointer) is kept apart from the toasts a test counts.
	const notices: string[] = [];
	const commands: any[] = [];
	const engine = { latencyMs: 0, holdPlan: undefined as Promise<void> | undefined };
	const key = (ref: any) => (ref.id === undefined ? ref.key : `${ref.key}#${ref.id}`);
	// A real delay: writes overlap only when a state call takes longer than the Kata call of the next todo call, which no
	// ordering of promises reproduces.
	const roundTrip = () => (engine.latencyMs ? Bun.sleep(engine.latencyMs) : undefined);
	h.$.state = {
		get: async (ref: any) => {
			await roundTrip();
			return { value: held.get(key(ref)), version: 1 };
		},
		set: async (ref: any, value: unknown) => {
			await roundTrip();
			if (ref.key === "plan" && engine.holdPlan) { const hold = engine.holdPlan; engine.holdPlan = undefined; await hold; }
			held.set(key(ref), structuredClone(value));
			return { isSet: true, version: 2 };
		}
	};
	h.$.ui = {
		toast: (text: string) => {
			(text.endsWith(STATUS_POINTER) ? notices : toasts).push(text);
		},
		resolve: () => ({ Box: "Box", Text: "Text", Progress: "Progress", Link: "Link" })
	};
	h.$.command = {
		register: async (spec: any) => {
			commands.push(spec);
		}
	};
	return { toasts, notices, commands, engine, held };
}

const ENGINE_ROW = { engineRow: true };
const render = (h: ClaudeHost, component: string, props: Record<string, unknown>, surface = "terminal") => h.fire("ui.render", { component, surface, props }, () => ENGINE_ROW);
const flat = (node: any): string =>
	node === null || node === undefined || typeof node === "boolean"
		? ""
		: typeof node !== "object"
			? String(node)
			: Array.isArray(node)
				? node.map(flat).join(" ")
				: [node.props?.label ?? "", ...(node.children ?? []).map(flat)].join(" ");
const shown = (node: unknown) => flat(node).replace(/\s+/g, " ").trim();
const band = (h: ClaudeHost) => render(h, "AbovePrompt", { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 100 });
const card = (h: ClaudeHost, id: string) => render(h, "ToolResult", { tool_use_id: id, tool: "todo", output: "x", isErrored: false });
const cardText = async (h: ClaudeHost, id: string) => shown(await card(h, id));
const linksOf = (node: any): { href: string; text: string }[] =>
	node === null || typeof node !== "object" ? [] : Array.isArray(node) ? node.flatMap(linksOf) : [...(node.type === "Link" ? [{ href: node.props.href, text: shown(node.children) }] : []), ...(node.children ?? []).flatMap(linksOf)];
// An issue's `web_url` as the todo card links it: Kata prints one when its web UI is served.
const WEB = /^https?:\/\/\S+$/;

// `count` todo views one after another, each leaving a card named `<prefix><n>`.
async function viewsOf(h: ClaudeHost, prefix: string, count: number) {
	for (let n = 0; n < count; n++) await h.todo({ op: "view" }, undefined, `${prefix}${n}`);
}
// The cards the mod keeps, cut down from `LIMITS.cardsKept`, and well past it.
const CARDS_KEPT = 8;
const MANY = CARDS_KEPT + 8;
const LOCAL = { kataExecutable: "/nonexistent/kata" };
const assignment = (prompt: string) => assignmentOf(/<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(prompt)?.[1] ?? "");

const autocomplete = (h: ClaudeHost, text: string) =>
	h.fire("prompt.autocomplete", { text, cursor: text.length, token: text.split(/\s/).pop(), start: text.lastIndexOf(text.split(/\s/).pop()!) }, () => ({
		suggestions: []
	}));
const rows = async (h: ClaudeHost, text: string) => (await autocomplete(h, text)).suggestions as { text: string; label: string; description?: string }[];
/** A project's first list loads in the background when the typeahead's wait passes, so a cold first ask may return no rows. */
const warmRows = async (h: ClaudeHost, text: string) => {
	await eventually(async () => (await rows(h, text)).length > 0, true);
	return rows(h, text);
};

test("a todo call leaves a card, and the band follows the plan it changed", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	expect(await band(h)).toBe(ENGINE_ROW);
	const init = await h.todo(
		{
			op: "init",
			list: [
				{ phase: "Build", items: ["Write the parser", "Test the parser"] },
				{ phase: "Docs", items: ["Write the guide"] }
			]
		},
		undefined,
		"tu-card"
	);
	expect(init.isError, init.result).toBeUndefined();
	const text = await cardText(h, "tu-card");
	expect(text).toMatch(/Build[\s\S]*▶ Write the parser[\s\S]*☐ Test the parser[\s\S]*Docs[\s\S]*☐ Write the guide/);
	expect(text).toContain(`${PROJECT}#`);
	expect(shown(await band(h))).toMatch(/Kata plan 0\/3 · ▶ Write the parser/);

	await h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE });
	await h.todo({ op: "block", task: "Test the parser", reason: "waiting for a fixture" }, undefined, "tu-block");
	expect(shown(await band(h))).toMatch(/Kata plan 1\/3 · 1 blocked/);
	expect(await cardText(h, "tu-block")).toMatch(/⏸ Test the parser[\s\S]*waiting for a fixture/);
});

test("an unrelated slow ticket read does not hold the band at delegate exits", async () => {
	const ticket = `${PROJECT}#${await issue("Independent backlog ticket")}`;
	let armed = false;
	const held = holdKata(args => armed && args.includes("show") && args.includes(ticket));
	const h = host({ before: held.before });
	engineUi(h);
	await h.start();
	const items = ["Write the parser", "Test the parser", `${ticket}: Document the parser`];
	await h.todo({ op: "init", items });
	const assignments: ReturnType<typeof assignment>[] = [];
	for (let i = 0; i < 3; i++) {
		const id = `wf-slow-${i}`;
		const spawned = await h.spawn({ workflow: { runId: "wf_slow", agentIndex: i + 1 }, prompt: items[i], description: "" }, id);
		expect(spawned.deny).toBeUndefined();
		assignments.push(assignment(spawned.prompt));
		await h.agentCall(id, "Read");
	}
	armed = true;
	const turns: Promise<unknown>[] = [];
	try {
		for (let i = 0; i < 2; i++) {
			const { ref, teammate } = assignments[i];
			await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", teammate, "--json"]);
			turns.push(h.agentTurn(`wf-slow-${i}`, "Done."));
			await eventually(async () => shown(await band(h)).includes(`Kata plan ${i + 1}/3`), true);
		}
		expect(held.held).toBe(0);
	} finally {
		held.release();
		await Promise.all(turns);
	}
	const { ref, teammate } = assignments[2];
	await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", teammate, "--json"]);
	await h.agentTurn("wf-slow-2", "Done.");
	await eventually(async () => shown(await band(h)).includes("Kata plan 3/3"), true);
});

test("a ticket delegate closing its ticket completes every matching item", async () => {
	const ticket = `${PROJECT}#${await issue("Shared delegate ticket")}`;
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: [`${ticket}: First part`, "Other work"] });
	expect((await h.spawn({ prompt: `First part ${ticket}`, description: "First part" }, "shared-ticket")).deny).toBeUndefined();
	await h.agentCall("shared-ticket", "Read");
	expect((await h.todo({ op: "append", items: [`${ticket}: Second part`] })).isError).toBeUndefined();
	await kata(["close", ticket, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
	await h.agentTurn("shared-ticket", "Done.");
	await eventually(async () => shown(await band(h)).includes("Kata plan 2/3"), true);
});

test("a shared ticket held close updates the band after the child exits", async () => {
	const ticket = `${PROJECT}#${await issue("Shared Workflow ticket")}`;
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: [`${ticket}: Fix the parser`, "Other work"] });
	const first = await h.spawn({ workflow: { runId: "wf_held_band", agentIndex: 1 }, prompt: 'Work on "Fix the parser"', description: "" }, "held-band-1");
	expect(assignment(first.prompt).ref).toBe(ticket);
	expect((await h.todo({ op: "append", items: [`${ticket}: Cover the parser`] })).isError).toBeUndefined();
	const second = await h.spawn({ workflow: { runId: "wf_held_band", agentIndex: 2 }, prompt: 'Work on "Fix the parser"', description: "" }, "held-band-2");
	const child = assignment(second.prompt);
	expect(child.ref).not.toBe(ticket);
	await h.agentCall("held-band-2", "Read");
	await h.agentCall("held-band-1", "Read");
	const held = await h.agentCall("held-band-1", "Bash", { command: `kata close ${ticket} --done --message "${MESSAGE}" --evidence "${EVIDENCE[0]}"` });
	expect(held.deny).toContain(`Your close of ${ticket} is held`);
	await h.agentTurn("held-band-1", "Done.");
	await eventually(async () => (await show(ticket)).issue.metadata[KEYS.subagent], undefined);
	await kata(["close", child.ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", child.teammate, "--json"]);
	await h.agentTurn("held-band-2", "Done.");
	await eventually(async () => (await show(ticket)).issue.status, "closed");
	await eventually(async () => shown(await band(h)).includes("Kata plan 2/3"), true);
});

test("a delegate handing back its item clears the running marker", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	const init = await h.todo({ op: "init", items: ["Write the parser"] });
	expect(init.isError, init.result).toBeUndefined();
	expect((await h.spawn({ prompt: "Write the parser", description: "" }, "handback-band")).deny).toBeUndefined();
	await h.agentCall("handback-band", "Read");
	expect(shown(await band(h))).toContain("▶ Write the parser");
	await h.agentTurn("handback-band", "Still working.");
	await eventually(async () => !shown(await band(h)).includes("▶ Write the parser"), true);
});

test("the band updates when a close lands between settle and hand back reads", async () => {
	let armed = false, reads = 0;
	// The first show belongs to settle; holdNext would stop that read instead of hand back's read.
	const held = holdKata(args => armed && args.includes("show") && ++reads === 2);
	const h = host({ before: held.before });
	engineUi(h);
	await h.start();
	const items = ["Write the parser", "Test the parser", "Document the parser"];
	await h.todo({ op: "init", items });
	const [parent] = await sessionParents("claude", h.state.session, true);
	const child = ((await show(parent.short_id)).children as any[]).find(c => c.title === items[0]);
	const ref = child.qualified_id ?? child.short_id;
	expect((await h.spawn({ workflow: { runId: "wf_race", agentIndex: 1 }, prompt: `${items[0]}. Leave the Kata issue open; the lead closes it.`, description: "" }, "close-race")).deny).toBeUndefined();
	await h.agentCall("close-race", "Read");
	expect(shown(await band(h))).toContain("Kata plan 0/3");
	armed = true;
	const turn = h.agentTurn("close-race", "Done.");
	try {
		expect(await finishes(held.entered)).toBe(true);
		await kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);
	} finally {
		held.release();
		await turn;
	}
	await eventually(async () => shown(await band(h)).includes("Kata plan 1/3"), true);
});

test("a slow plan write does not hold the lead's todo result", async () => {
	const h = host();
	const { engine } = engineUi(h);
	await h.start();
	const init = await h.todo({ op: "init", items: ["Write the parser", "Test the parser"] });
	expect(init.isError, init.result).toBeUndefined();
	let release!: () => void;
	engine.holdPlan = new Promise<void>(resolve => { release = resolve; });
	try {
		const result = h.todo({ op: "done", task: "Write the parser", message: MESSAGE, evidence: EVIDENCE }, undefined, "slow-plan-card");
		expect(await finishes(result)).toBe(true);
		expect(engine.holdPlan).toBeUndefined();
		expect(await cardText(h, "slow-plan-card")).toContain("Write the parser");
		await h.todo({ op: "done", task: "Test the parser", message: MESSAGE, evidence: EVIDENCE });
	} finally { release(); }
	await eventually(async () => shown(await band(h)).includes("Kata plan 2/2"), true);
});

test("the card counts done tasks only, as the band does: a dropped task is not done", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Kept task", "Dropped task", "Open task"] });
	await h.todo({ op: "done", task: "Kept task", message: MESSAGE, evidence: EVIDENCE });
	await h.todo({ op: "drop", task: "Dropped task", message: "Not needed any more" }, undefined, "tu-drop");
	expect(await cardText(h, "tu-drop")).toMatch(/^Todo 1 \/ 3 /);
	expect(shown(await band(h))).toMatch(/Kata plan 1\/3/);
});

test("a failed todo call keeps the engine's row: no card is drawn for it", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Only task"] });
	const refused = await h.todo({ op: "done", task: "Only task", message: " ", evidence: EVIDENCE }, undefined, "bad");
	expect(refused.isError).toBe(true);
	expect(await card(h, "bad")).toBe(ENGINE_ROW);
});

test("only the newest cards are kept", shortened(LIMITS, "cardsKept", CARDS_KEPT, async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Card item"] }, undefined, "seed");
	await viewsOf(h, "card-", MANY);
	expect(await card(h, "seed")).toBe(ENGINE_ROW);
	expect(await card(h, `card-${MANY - CARDS_KEPT - 1}`)).toBe(ENGINE_ROW);
	expect(await cardText(h, `card-${MANY - CARDS_KEPT}`)).toContain("Card item");
	expect(await cardText(h, `card-${MANY - 1}`)).toContain("Card item");
}), 60_000);

test("todo calls that finish while another card is being written each leave a card that is later pruned with the rest", shortened(LIMITS, "cardsKept", CARDS_KEPT, async () => {
	const h = host();
	const ui = engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Card item"] });
	const together = Array.from({ length: 6 }, (_, i) => `par-${i}`);
	ui.engine.latencyMs = 80;
	await Promise.all(together.map(id => h.todo({ op: "view" }, undefined, id)));
	ui.engine.latencyMs = 0;
	for (const id of together) expect(await cardText(h, id), id).toContain("Card item");
	await viewsOf(h, "later-", MANY);
	for (const id of together) expect(await card(h, id), id).toBe(ENGINE_ROW);
}), 60_000);

test("/todo is registered at the session start and answers the omp subcommands for the person", async () => {
	const h = host();
	const ui = engineUi(h);
	await h.start();
	expect(ui.commands.find(c => c.name === "todo")).toBeDefined();
	const run = (args: string) => h.fire("command.run", { command: "todo", args, origin: { kind: "composer" } });
	expect(await run("")).toMatchObject({ text: expect.stringContaining("No todo plan"), isTextDisplayOnly: true });
	await h.todo({ op: "init", items: ["First item"] });
	const append = await run("append Write the guide");
	expect(append.text).toContain("Write the guide");
	const start = await run("start Write the guide");
	expect(start.text).toContain("[/] Write the guide");
	const block = await run("block -- waiting for review");
	expect(block.text).toContain("waiting for review");
	expect(shown(await band(h))).toMatch(/Kata plan 0\/2 · 1 blocked/);
	expect((await run("unblock Write the guide")).text).toContain("[ ] Write the guide");
	expect((await run("start Write the guide")).text).toContain("[/] Write the guide");
	const done = await run("done Write the guide");
	expect(done.text).toContain("[x] Write the guide");
	expect(shown(await band(h))).toMatch(/Kata plan 1\/2/);
	expect((await run("drop First item")).text).toContain("First item");
	expect((await run("explode")).text).toContain("/todo explode is not available with Kata");
	const before = (await run("")).text;
	for (const inherited of ["toString", "constructor", "__proto__"]) expect((await run(inherited)).text, inherited).toContain(`/todo ${inherited} is not available with Kata`);
	expect((await run("")).text).toBe(before);
});

test("/kata is registered beside /todo and answers for the person only", async () => {
	const h = host();
	const ui = engineUi(h);
	await h.start();
	expect(ui.commands.find(c => c.name === "kata")).toMatchObject({ argumentHint: `[${KATA_SUBCOMMANDS.join("|")}]` });
	const run = (args: string) => h.fire("command.run", { command: "kata", args, origin: { kind: "composer" } });
	const status = await run("");
	expect(status).toMatchObject({ isTextDisplayOnly: true });
	expect(status.text).toMatch(/^workspace  /);
	expect(status.text).toContain("contract   none — run kata agent-hook install claude");
	expect(status.text).toMatch(/\nversions   plugin \d+\.\d+\.\d+ · kata \d+\.\d+\.\d+(?:-\S+)? · claude 2\.1\.334\nNext: Run kata agent-hook install claude\.$/);
	expect(await run("nope")).toEqual({ text: USAGE, isTextDisplayOnly: true });
});

test("/kata status warns about a switch it cannot read and says what it treated it as", async () => {
	const h = host({ env: { KATA_CLAUDE_LIVE_INBOX: "disabled" } });
	engineUi(h);
	await h.start();
	const status = await h.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } });
	expect(status.text).toMatch(/^warnings {3}KATA_CLAUDE_LIVE_INBOX="disabled" is not on\/off; treated as on$/m);
	const healthy = host();
	engineUi(healthy);
	await healthy.start();
	expect((await healthy.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } })).text).not.toMatch(/^warnings/m);
});

// A HOME of its own, with Kata's contract hook installed in it for the Claude user scope when asked.
let homes = 0;
async function homeWith(hook: boolean) {
	const home = userHome(`hook-home-${++homes}`);
	if (hook) await kata(["agent-hook", "install", "claude", "--contract-only", "--json"], undefined, home);
	return home.HOME;
}
const contextOf = async (h: ClaudeHost) => ((await h.prompt("go")).context ?? []).join("\n");
const statusOf = async (h: ClaudeHost) => (await h.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } })).text as string;

test("with the contract option on and Kata's contract hook installed, the mod sends no contract and /kata status names the hook", async () => {
	const h = host({ env: { HOME: await homeWith(true) }, options: { kataExecutable: binary, contract: true } });
	engineUi(h);
	await h.start();
	expect(await contextOf(h)).not.toContain("<kata_contract>");
	expect(await statusOf(h)).toContain("contract   kata hook (user)");
});

test("/kata status reads debug off when the debug file is off, and on for a real path", async () => {
	for (const [debugFile, shownAs] of [["off", "debug off"], [path.join(scratch, "claude-debug.log"), "debug on"]] as const) {
		const h = host({ options: { kataExecutable: binary, debugFile } });
		engineUi(h);
		await h.start();
		expect(await statusOf(h)).toMatch(new RegExp(`^settings .*${shownAs}( |$)`, "m"));
	}
});

test("with the contract option on and no Kata hook, the mod keeps sending the contract", async () => {
	const h = host({ env: { HOME: await homeWith(false) }, options: { kataExecutable: binary, contract: true } });
	engineUi(h);
	await h.start();
	expect(await contextOf(h)).toContain("<kata_contract>");
});

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips this.
const attentionOnly = new TextDecoder().decode(Bun.spawnSync([binary, "agent-hook", "install", "--help"]).stdout).includes("attention only");

test.skipIf(!attentionOnly)("with Kata's hook installed for attention only, the contract option still sends the contract, and with it off /kata status names the fix", async () => {
	const attention = userHome("hook-home-attention"), home = attention.HOME;
	await kata(["agent-hook", "install", "claude", "--contract=false", "--json"], undefined, attention);
	const on = host({ env: { HOME: home }, options: { kataExecutable: binary, contract: true } });
	engineUi(on);
	await on.start();
	expect(await contextOf(on)).toContain("<kata_contract>");
	expect(await statusOf(on)).toMatch(/\ncontract   \d+ bytes\nattention  kata hook \(KATA_REF\); plugin \(other refs\)\n/);
	const off = host({ env: { HOME: home }, options: { kataExecutable: binary } });
	engineUi(off);
	await off.start();
	expect(await statusOf(off)).toContain("contract   attention only (user) — turn on the plugin's contract option, or run kata agent-hook install claude");
});

test("a failed hook read keeps the contract option's behaviour", async () => {
	const h = host({ env: { HOME: await homeWith(true) }, options: { kataExecutable: binary, contract: true }, before: async argv => argv[1] === "agent-hook" ? { exitCode: 1, stdout: "", stderr: "boom", isStdoutTruncated: false, isStderrTruncated: false } : undefined });
	engineUi(h);
	await h.start();
	expect(await contextOf(h)).toContain("<kata_contract>");
	expect(await statusOf(h)).toMatch(/\ncontract   \d+ bytes\n/);
});

test("an unknown /kata subcommand answers with the usage before any session work", async () => {
	const h = host();
	engineUi(h);
	const reply = await h.fire("command.run", { command: "kata", args: "explode", origin: { kind: "composer" } });
	expect(reply).toEqual({ text: USAGE, isTextDisplayOnly: true });
	expect(h.calls).toEqual([]);
});

test("/kata names the plugin's inbox delivery whatever the contract option", async () => {
	const address = `${author}/kata-owner`;
	const rows = async (contract: boolean, liveInbox: boolean) => {
		const h = host({ env: { KATA_INBOX_USER: address }, options: { kataExecutable: binary, contract, liveInbox } });
		engineUi(h);
		await h.start();
		const { text } = await h.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } });
		await h.end();
		return text.split("\n").find((line: string) => line.startsWith("inbox      "))?.slice(11);
	};
	const hint = " · set KATA_TEAMMATE=kata-owner to receive replies to your comments";
	expect(await rows(false, false)).toBe(`${address} · per prompt${hint}`);
	expect(await rows(true, false)).toBe(`${address} · per prompt${hint}`);
	expect(await rows(false, true)).toBe(`${address} · live${hint}`);
});

test("/todo takeover starts a ticket item of the plan", async () => {
	const ticket = `${PROJECT}#${await issue("Held ticket")}`;
	const first = host();
	engineUi(first);
	await first.start();
	expect((await first.todo({ op: "init", items: [`${ticket}: work the held ticket`] })).isError).toBeUndefined();
	expect((await first.todo({ op: "start", task: ticket })).isError).toBeUndefined();
	const second = host();
	engineUi(second);
	await second.start();
	await second.todo({ op: "init", items: [`${ticket}: work the held ticket`] });
	const run = (args: string) => second.fire("command.run", { command: "todo", args, origin: { kind: "composer" } });
	const taken = await run(`takeover ${ticket}`);
	expect(taken.text).toContain("[/]");
	expect(taken.text).not.toContain("not available");
});

test("# offers open tickets from the bound project, in a project named after a second #, and leaves digits to GitHub", async () => {
	// A prefix of digits only is GitHub's, so the lookup by id needs a short id with a letter in it.
	let sampleId = await issue("Tidy the sample board");
	while (/^\d+$/.test(sampleId)) {
		await deleteIssue(`${PROJECT}#${sampleId}`);
		sampleId = await issue("Tidy the sample board");
	}
	await issue("Rework the ticket cache");
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Bind the plan"] });
	const found = await warmRows(h, "see #tid");
	expect(found).toHaveLength(1);
	expect(found[0]).toEqual({ text: `${PROJECT}#${sampleId} `, label: `${PROJECT}#${sampleId}`, description: "Tidy the sample board" });
	// Another project's name needs its own `#`; that project's list is a cache of its own, warmed here.
	expect((await warmRows(h, `#${PROJECT}#cac`)).map(r => r.description)).toEqual(["Rework the ticket cache"]);
	expect((await rows(h, `#${sampleId.match(/^\d*\D/)![0]}`)).map(r => r.label)).toContain(`${PROJECT}#${sampleId}`);
	expect(await rows(h, "build #3164")).toEqual([]);
	expect(await rows(h, "#")).toEqual([]);
	// Rows of plugins beneath stay, ahead of ours.
	const mixed = await h.fire("prompt.autocomplete", { text: "#tid", cursor: 4, token: "#tid", start: 0 }, () => ({ suggestions: [{ text: "mine" }] }));
	expect(mixed.suggestions.map((r: any) => r.text)).toEqual(["mine", `${PROJECT}#${sampleId} `]);
});

test("a slow Kata adds no rows and holds typing for 400 ms at most; the list shows once it has loaded", async () => {
	await issue("Slow board ticket");
	let slow = false;
	const list = holdKata(argv => slow && argv.includes("list"));
	const h = host({ before: list.before });
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Bind the plan"] });
	const clock = pausedClock(h.$);
	slow = true;
	let first: unknown;
	const asking = rows(h, "#slow").then(found => (first = found));
	await eventually(async () => {
		if (first !== undefined) return true;
		clock.fireNext();
		return false;
	}, true);
	await asking;
	expect(first).toEqual([]);
	expect(clock.elapsed()).toBeLessThanOrEqual(400);
	list.release();
	await eventually(async () => (await rows(h, "#slow")).length > 0, true);
	expect((await rows(h, "#slow")).map(r => r.description)).toEqual(["Slow board ticket"]);
});

const reply = (stdout: string, exitCode = 0, stderr = "") => ({ exitCode, stdout, stderr, isStdoutTruncated: false, isStderrTruncated: false });

test("with no Kata the session start shows one notice naming the fix, and a todo call adds no second one", async () => {
	const h = host({ options: LOCAL });
	const ui = engineUi(h);
	await h.start();
	expect(ui.notices).toHaveLength(1);
	expect(ui.notices[0]).toMatch(/cannot be started/);
	expect(ui.notices[0]).toContain("kataExecutable or KATA_CLAUDE_EXECUTABLE");
	const init = await h.todo({ op: "init", items: ["Offline task"] });
	expect(init.isError, init.result).toBeUndefined();
	expect(ui.notices).toHaveLength(1);
	expect(ui.toasts.filter(t => /unreachable/i.test(t))).toEqual([]);
	const status = (await h.fire("command.run", { command: "kata", args: "", origin: { kind: "composer" } })).text as string;
	expect(status).toMatch(/workspace .*\(Kata unavailable: .*\) — Install Kata \S+ or later, or set kataExecutable or KATA_CLAUDE_EXECUTABLE/);
	expect(status).toMatch(/\nNext: Install Kata/);
});

test("an executable the OS cannot start (a path through a file, a file that is not executable) is Kata cannot be started, not a version problem", async () => {
  const file = path.join(scratch, "plain-file");
  await Bun.write(file, "not a program");
  for (const kataExecutable of [`${file}/kata`, file]) {
    const h = host({ options: { kataExecutable } });
    const ui = engineUi(h);
    await h.start();
    expect(ui.notices, kataExecutable).toHaveLength(1);
    expect(ui.notices[0]).toMatch(/cannot be started/);
    expect(ui.notices[0]).toContain("Install Kata");
    expect(ui.notices[0]).not.toContain("versioned release");
  }
});

test("a Kata below the minimum, and a daemon that is down, each show one notice with their fix", async () => {
	const old = host({ before: async argv => argv[1] === "version" ? reply('{"kata_api_version":1,"version":"0.23.9"}') : undefined });
	const oldUi = engineUi(old);
	await old.start();
	expect(oldUi.notices).toHaveLength(1);
	expect(oldUi.notices[0]).toContain("is below the minimum");
	expect(oldUi.notices[0]).toContain("Upgrade Kata");
	const down = host({ before: async argv => argv[1] === "list" ? reply("", 7, daemonUnavailable().stderr) : undefined });
	const downUi = engineUi(down);
	await down.start();
	expect(downUi.notices).toHaveLength(1);
	expect(downUi.notices[0]).toMatch(/Kata is unreachable/);
	expect(downUi.notices[0]).toContain("kata doctor");
});

test("with the contract option off and no Kata hook the session start says so once; with the hook, or the option on, it says nothing", async () => {
	const missing = host({ env: { HOME: await homeWith(false) }, options: { kataExecutable: binary } });
	const missingUi = engineUi(missing);
	await missing.start();
	expect(missingUi.notices).toHaveLength(1);
	expect(missingUi.notices[0]).toContain("not set up for claude");
	expect(missingUi.notices[0]).toContain("kata agent-hook install claude");
	for (const options of [{ kataExecutable: binary }, { kataExecutable: binary, contract: true }]) {
		const h = host({ env: { HOME: await homeWith(true) }, options });
		const ui = engineUi(h);
		await h.start();
		expect(ui.notices, JSON.stringify(options)).toEqual([]);
	}
});

test("a session.load and a subagent never show the startup notice", async () => {
	// A fresh host that has shown no notice yet: were `session.load` or a subagent able to notify, it would here.
	const h = host({ options: LOCAL });
	const ui = engineUi(h);
	await h.fire("session.load", { id: "11111111-1111-4111-8111-111111111111", messages: [] });
	await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-card");
	expect(ui.notices).toEqual([]);
});

test("a held Kata does not hold the session start past its bound", async () => {
	const slow = holdKata(argv => argv.includes("list"));
	const h = host({ env: { HOME: await homeWith(true) }, options: { kataExecutable: binary }, before: slow.before });
	const ui = engineUi(h);
	// The start returns while the list is still held: its wait ends at the bound.
	await shortened(LIMITS, "sessionReadyMs", 300, async () => { await h.start(); })();
	slow.release();
	expect(ui.notices).toEqual([]);
});

test("a subagent's todo call leaves no card, and the lead's cards stay", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Implement parser module", "Document the output"] }, undefined, "lead-card");
	await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-card");
	const sub = await h.todo({ op: "view" }, "agent-card", "sub-card");
	expect(sub.isError, sub.result).toBeUndefined();
	expect(await card(h, "sub-card")).toBe(ENGINE_ROW);
	expect(await cardText(h, "lead-card")).toContain("Document the output");
});

test("a result's notice (a deleted parent) is kept on the card", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Notice task"] });
	const [parent] = await sessionParents("claude", h.state.session, true);
	await deleteIssue(`${PROJECT}#${parent.short_id}`);
	const out = await h.todo({ op: "init", items: ["Fresh task"] }, undefined, "note-card");
	expect(out.isError, out.result).toBeUndefined();
	expect(out.result).toMatch(/deleted/);
	expect(await cardText(h, "note-card")).toMatch(/was deleted/);
});

test("the wait for a first list runs beside the plugins beneath, not after them", async () => {
	await issue("Parallel board ticket");
	let hanging = false;
	const list = holdKata(argv => hanging && argv.includes("list"));
	const h = host({ before: list.before });
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Bind the plan"] });
	hanging = true;
	const beneath = Promise.withResolvers<{ suggestions: { text: string }[] }>();
	const asking = h.fire("prompt.autocomplete", { text: "#par", cursor: 4, token: "#par", start: 0 }, () => beneath.promise);
	// The first list is asked for while the plugins beneath have not answered.
	expect(await finishes(list.entered)).toBe(true);
	beneath.resolve({ suggestions: [{ text: "mine" }] });
	expect((await asking).suggestions.map((r: any) => r.text)).toEqual(["mine"]);
	list.release();
});

test("the band names the unavailable todo until a todo call works again", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	h.thread.push({ role: "user", text: "", toolUses: [], uuid: "r1", toolResults: [{ tool_use_id: "t", isError: true, text: "<tool_use_error>Error: No such tool available: todo. todo is still listed for this conversation</tool_use_error>" }] });
	await h.turnComplete();
	expect(shown(await band(h))).toBe("Kata: todo is unavailable in this session; use the kata CLI");
	expect((await h.todo({ op: "init", items: ["Back"] })).isError).toBeUndefined();
	expect(shown(await band(h))).toMatch(/Kata plan 0\/1/);
});

test("the todo card links every task's ref, a blocked one too, to its issue's web page; the blocker line and the header stay plain", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Write the parser", "Test the parser"] });
	await h.todo({ op: "block", task: "Test the parser", reason: "waiting for a fixture" }, undefined, "tu-links");
	const tree = await card(h, "tu-links");
	const links = linksOf(tree);
	expect(links).toHaveLength(2);
	for (const link of links) {
		expect(link.href).toMatch(WEB);
		expect(link.text).toMatch(new RegExp(`^${PROJECT}#\\w+$`));
	}
	expect(new Set(links.map(link => link.text)).size).toBe(2);
	expect(shown(tree)).toMatch(/⏸ Test the parser[\s\S]*waiting for a fixture/);
	expect(links.some(link => shown(link.text).includes("waiting"))).toBe(false);
});

test("a saved card holds no address: an old card with a dead one links the live plan's, and a ref the live plan lacks stays plain", async () => {
	const h = host();
	const { held } = engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Write the parser"] }, undefined, "tu-old");
	const key = [...held.keys()].find(k => k.endsWith("#tu-old"))!;
	expect(key).toBeDefined();
	expect(JSON.stringify(held.get(key))).not.toContain("http");
	// A card saved before this change, with the address of a daemon that is gone, and one more task the live plan does not have.
	const old: any = structuredClone(held.get(key));
	const [task] = old.view.phases[0].tasks;
	task.url = "http://127.0.0.1:1/dead";
	old.view.phases[0].tasks.push({ content: "Gone task", status: "pending", ref: `${PROJECT}#gone`, url: "http://127.0.0.1:1/gone" });
	held.set(key, old);
	const links = linksOf(await card(h, "tu-old"));
	expect(links).toHaveLength(1);
	expect(links[0].text).toBe(task.ref);
	expect(links[0].href).toMatch(WEB);
	expect(links[0].href).not.toContain(":1/");
});

test("the todo card draws plain refs off the terminal surface and when the refLinks option or KATA_CLAUDE_REF_LINKS is off", async () => {
	const cases: [string, Parameters<typeof host>[0], string][] = [
		["on the desktop surface", {}, "desktop"],
		["with the refLinks option off", { options: { kataExecutable: binary, refLinks: false } }, "terminal"],
		["with KATA_CLAUDE_REF_LINKS=off", { env: { KATA_CLAUDE_REF_LINKS: "off" } }, "terminal"]
	];
	for (const [name, extra, surface] of cases) {
		const h = host(extra);
		engineUi(h);
		await h.start();
		await h.todo({ op: "init", items: ["Plain ref task"] }, undefined, "tu-plain");
		const tree = await render(h, "ToolResult", { tool_use_id: "tu-plain", tool: "todo", output: "x", isErrored: false }, surface);
		expect(linksOf(tree), name).toEqual([]);
		expect(shown(tree), name).toContain(`${PROJECT}#`);
	}
});

test("a ticket item's ref is drawn once, and the todo result text carries no escape sequence", async () => {
	const ticket = `${PROJECT}#${await issue("Linked ticket")}`;
	const h = host();
	engineUi(h);
	await h.start();
	const done = await h.todo({ op: "init", items: [`${ticket}: follow the ticket`, "Own task"] }, undefined, "tu-ticket");
	expect(done.result).not.toContain("\x1b");
	expect((await h.todo({ op: "view" })).result).not.toContain("\x1b");
	const text = shown(await card(h, "tu-ticket"));
	expect(text.split(ticket)).toHaveLength(2);
	expect(text).toContain(`${ticket} : follow the ticket`);
});

// The core's rules for `/todo ref` and `/todo workspace` are in tests/core; these go through Claude Code's own /todo command.
const todoCommand = (h: ClaudeHost, args: string) => h.fire("command.run", { command: "todo", args, origin: { kind: "composer" } });
async function otherRepo(where: string, project = `ccother${Math.random().toString(36).slice(2, 8)}`) {
	mkdirSync(where, { recursive: true });
	await kata(["init", "--project", project, "--json"], where);
	return { folder: where, project };
}

test("/todo ref with a short id makes that issue the plan's parent through Claude Code's command", async () => {
	const short = await issue("Short ref parent");
	const h = host();
	engineUi(h);
	await h.start();
	const said = await todoCommand(h, `ref ${short}`);
	expect(said).toEqual({ text: `${PROJECT}#${short} is now this plan's parent.`, isTextDisplayOnly: true });
	expect((await h.todo({ op: "init", items: ["Under the pinned parent"] })).isError).toBeUndefined();
	expect((await show(`${PROJECT}#${short}`)).children.map((c: any) => c.title)).toEqual(["Under the pinned parent"]);
});

for (const [name, folderFor] of [
	["a relative folder", (abs: string) => path.relative(workCwd, abs)],
	["a ~ folder", (abs: string) => `~/${path.relative(hostHome, abs)}`],
] as const) {
	test(`/todo workspace with ${name} plans in that folder's project through Claude Code's command`, async () => {
		const base = name === "a ~ folder" ? hostHome : scratch;
		// The host's HOME is the test's throwaway one: a folder is never made in the machine's own home.
		expect(path.resolve(base).startsWith(process.env.KATA_TEST_ROOT!)).toBe(true);
		const other = await otherRepo(path.join(base, `ws-${crypto.randomUUID().slice(0, 8)}`));
		const h = host();
		engineUi(h);
		await h.start();
		const said = await todoCommand(h, `workspace ${folderFor(other.folder)}`);
		expect(said.text).toContain(`is now this plan's parent, in ${other.project}`);
		const parent = said.text.split(" ")[0];
		expect(parent.startsWith(`${other.project}#`)).toBe(true);
		expect((await h.todo({ op: "init", items: ["Work there"] })).isError).toBeUndefined();
		expect((await show(parent)).children.map((c: any) => c.title)).toEqual(["Work there"]);
	});
}

const kataRefresh = (h: ClaudeHost) => h.fire("command.run", { command: "kata", args: "refresh", origin: { kind: "composer" } });
const shows = (h: ClaudeHost, from: number) => h.calls.slice(from).filter(c => c.argv.includes("show")).map(c => c.argv[c.argv.indexOf("show") + 1]);

test("/kata refresh in a bound session reads the session's plan parent from Kata and answers that it refreshed", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	await h.todo({ op: "init", items: ["Planned here"] });
	const [parent] = await sessionParents("claude", h.state.session, true);
	const mark = h.calls.length;
	expect(await kataRefresh(h)).toEqual({ text: "Kata plan refreshed.", isTextDisplayOnly: true });
	expect(shows(h, mark)).toEqual([`${PROJECT}#${parent.short_id}`]);
});

test("/kata refresh typed before the session's first plan binds the session and answers that it refreshed, with no plan to read", async () => {
	const h = host();
	engineUi(h);
	await h.start();
	const mark = h.calls.length;
	expect(await kataRefresh(h)).toEqual({ text: "Kata plan refreshed.", isTextDisplayOnly: true });
	expect(shows(h, mark)).toEqual([]);
});
