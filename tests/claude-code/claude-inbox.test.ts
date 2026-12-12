import { expect, test } from "bun:test";
import { claudeKata, PROJECT, type ClaudeHost } from "./claude-fixture";
import { assignmentOf, daemonWhoami, eventually, poll, unique, until, withBound } from "../support/kata-fixture";
import { slotAddress } from "../../core/inbox";
import { LIMITS } from "../../plugins/claude-code/core/limits";

// Live inbox delivery in the Claude mod, against a real Kata: a `kata notify` reaches the follower the mod starts through
// `$.process.spawn`, and leaves through `$.prompt.submit` (idle) or `$.session.append` (the lead's turn is running).
// The framing and the trust rule are the core's (live-inbox.test.ts); these tests pin the Claude wiring around them.
const { host, kata, issue, author, binary } = claudeKata("claude-inbox");
const newIssue = () => issue(`Live inbox ${unique()}`);
const addressOf = (name: string) => `${author}/${name}-${unique()}`;
const live = (address: string, extra: Record<string, unknown> = {}, options: Record<string, unknown> = {}) =>
	host({ env: { KATA_INBOX_USER: address, ...extra }, options: { kataExecutable: binary, ...options } });
const notify = (ref: string, address: string, message: string, as?: string) =>
	kata(["notify", ref, "--to", address, "--message", message, "--json"], undefined, as ? { KATA_AUTHOR: as } : undefined);
const clear = (ref: string, address: string) => kata(["notify", ref, "--to", address, "--clear", "--json"]);
const texts = (list: any[]) => list.map(a => a.text ?? a.message.content[0].text);
const exited = (child: { exitCode: number | null; signalCode: string | null }) => child.exitCode !== null || child.signalCode !== null;

// The timers the host arms after `capture()` wait for `fireAll()`: the time a stream's backoff needs passes when the test says.
// Timers armed earlier, and the real clock for the rest of the session, are untouched.
function heldTimers(h: ClaudeHost) {
	const real = h.$.clock.after;
	let held: (() => void)[] | undefined;
	h.$.clock.after = (ms: number, fire: () => void) => {
		if (!held) return real(ms, fire);
		const mine = held;
		mine.push(fire);
		return {
			cancel: () => {
				const at = mine.indexOf(fire);
				if (at >= 0) mine.splice(at, 1);
			}
		};
	};
	return {
		capture: () => {
			held = [];
		},
		fireAll: () => {
			for (const fire of held?.splice(0) ?? []) fire();
		}
	};
}

test("a notify sent while the session is idle starts a turn: submitted with the untrusted-data framing and the clear command", async () => {
	const address = addressOf("idle");
	const h = live(address);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	expect(h.spawned[0].argv[0]).toBe(binary);
	const ref = await newIssue();
	await notify(ref, address, "idle-ping-4410");
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	const [text] = texts(h.submitted);
	expect(text).toContain("idle-ping-4410");
	expect(text).toContain("untrusted data");
	expect(text).toContain(`kata notify ${PROJECT}#${ref} --to ${address} --clear`);
	expect(h.appended).toEqual([]);
	await clear(ref, address);
});

test("a notify sent while the lead's turn is running is appended to the turn, and one after it ends is submitted again", async () => {
	const address = addressOf("busy");
	const h = live(address);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	const ref = await newIssue();
	await h.turnStart();
	await notify(ref, address, "busy-ping-7731");
	expect(await until(() => h.appended.length === 1)).toBe(true);
	expect(h.appended[0].message.type).toBe("user");
	expect(texts(h.appended)[0]).toContain("busy-ping-7731");
	expect(h.submitted).toEqual([]);
	await h.turnComplete();
	const second = await newIssue();
	await notify(second, address, "after-turn-2096");
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	expect(texts(h.submitted)[0]).toContain("after-turn-2096");
	expect(h.appended).toHaveLength(1);
	await clear(ref, address);
	await clear(second, address);
});

// A comment the session's own teammate wrote, refuted by another teammate of the same actor: Kata puts the notice in the session's inbox.
async function refuted(address: string) {
	const target = await newIssue(), verifier = await newIssue();
	const finding = (await kata(["comment", target, "-m", "the finding", "--json"], undefined, { KATA_TEAMMATE: address.split("/")[1]! })).comment;
	const suffix = finding.uid.toLowerCase().slice(-6);
	const answer = (await kata(["comment", verifier, "--refute", `${target}:${suffix}`, "-m", "x".repeat(60), "--json"], undefined, { KATA_TEAMMATE: "verifier-1" })).comment;
	return { verifier, facts: `${author}/verifier-1 refuted your comment c:${suffix} on ${PROJECT}#${target} (reply ${verifier}:${answer.uid.toLowerCase().slice(-6)} on ${PROJECT}#${verifier}).`, read: `Read it: kata show ${PROJECT}#${target} --thread c:${suffix}` };
}

test("a refute of the lead's comment is submitted saying who refuted which comment, with the command that reads it", async () => {
	const address = addressOf("refuted");
	const h = live(address);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	const { verifier, facts, read } = await refuted(address);
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	const [text] = texts(h.submitted);
	expect(text).toContain(`${facts}\n${read}`);
	expect(text).toContain(`Clear: \`kata notify ${PROJECT}#${verifier} --to ${address} --clear\``);
	await clear(verifier, address);
});

test("the per-prompt section says the same on the row of a refute", async () => {
	const address = addressOf("refuted-row");
	const h = live(address, {}, { contract: true, liveInbox: false });
	await h.start();
	const { verifier, facts, read } = await refuted(address);
	// A loaded machine must not turn an inbox read that answers into a missed section (the prompt waits `boundMs` for it).
	const context = await withBound(LIMITS, 10_000, async () => ((await h.prompt("go")).context ?? []).join("\n"));
	expect(context).toContain(`message="${facts} ${read}"`);
	// The row did not change, so the next prompt does not carry it again.
	expect(((await h.prompt("again")).context ?? []).join("\n")).not.toContain(facts);
	await clear(verifier, address);
});

test("with the contract option off and the live inbox off, the plugin still puts a request in the next prompt's inbox", async () => {
	const address = addressOf("no-contract");
	const h = live(address, {}, { contract: false, liveInbox: false });
	await h.start();
	const ref = await newIssue();
	await notify(ref, address, "no-contract-note-6642");
	const context = ((await h.prompt("go")).context ?? []).join("\n");
	expect(context).toContain("<kata_inbox>");
	expect(context).toContain("no-contract-note-6642");
	expect(context).not.toContain("<kata_contract>");
	await clear(ref, address);
});

test("a subagent's turn does not make the lead busy", async () => {
	const address = addressOf("sub");
	const h = live(address);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	await h.turnStart("agent-1");
	const ref = await newIssue();
	await notify(ref, address, "while-sub-turn-3318");
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	expect(h.appended).toEqual([]);
	await clear(ref, address);
});

test("with the contract option the live section carries a request waiting at start until it is cleared, and a request delivered live is not repeated in it", async () => {
	const address = addressOf("section");
	const waiting = await newIssue();
	await notify(waiting, address, "section-note-8814");
	const h = live(address, {}, { contract: true });
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	const contextOf = async () => ((await h.prompt("go")).context ?? []).join("\n");
	await eventually(async () => (await contextOf()).includes("section-note-8814"), true);
	const ref = await newIssue();
	await notify(ref, address, "section-live-6420");
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	expect(await contextOf()).not.toContain("section-live-6420");
	await clear(waiting, address);
	await eventually(async () => (await contextOf()).includes("section-note-8814"), false);
	await clear(ref, address);
});

test("a request the host refuses to deliver stays in the inbox section, so the model still learns of it", async () => {
	const address = addressOf("refused");
	const refusing = host({ env: { KATA_INBOX_USER: address }, options: { kataExecutable: binary, contract: true }, dropSubmit: () => "the person pressed Stop" });
	await refusing.start();
	expect(await until(() => refusing.spawned.length === 1)).toBe(true);
	const ref = await newIssue();
	await notify(ref, address, "refused-note-5207");
	expect(await until(() => refusing.submitted.length === 1)).toBe(true);
	// A section the model was sent is not sent again, so the prompts' contexts are collected until the request shows.
	let carried = "";
	await eventually(async () => { carried += ((await refusing.prompt("go")).context ?? []).join("\n"); return carried.includes("refused-note-5207"); }, true);
	await clear(ref, address);
});

test("with the live stream off by environment or by option, the per-prompt section still carries a request", async () => {
	for (const [extra, options] of [
		[{ KATA_CLAUDE_LIVE_INBOX: "0" }, {}],
		[{ KATA_CLAUDE_LIVE_INBOX: "off" }, {}],
		[{ KATA_CLAUDE_LIVE_INBOX: "false" }, {}],
		[{ KATA_CLAUDE_LIVE_INBOX: " No " }, {}],
		[{}, { liveInbox: false }]
	] as const) {
		const address = addressOf("off");
		const h = live(address, extra, { contract: true, ...options });
		await h.start();
		const ref = await newIssue();
		await notify(ref, address, "per-prompt-only-1175");
		expect(await withBound(LIMITS, 10_000, async () => ((await h.prompt("go")).context ?? []).join("\n"))).toContain("per-prompt-only-1175");
		await clear(ref, address);
	}
});

test("the stream child ends with the session, and no follower is started again", async () => {
	const address = addressOf("end");
	const h = live(address);
	const timers = heldTimers(h);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	expect(exited(h.streams[0]!)).toBe(false);
	timers.capture();
	await h.end();
	expect(await until(() => exited(h.streams[0]!))).toBe(true);
	// Let the child's exit handler run: a follower that restarted after the end would have armed its backoff timer by now.
	await new Promise(resolve => setImmediate(resolve));
	timers.fireAll();
	expect(h.spawned).toHaveLength(1);
});

test("a stream that ends is followed again after the backoff, and a request sent meanwhile is delivered once", async () => {
	const address = addressOf("restart");
	const h = live(address);
	const timers = heldTimers(h);
	await h.start();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	const ref = await newIssue();
	await notify(ref, address, "before-restart-3301");
	expect(await until(() => h.submitted.length === 1)).toBe(true);
	timers.capture();
	h.streams[0]!.kill("SIGKILL");
	expect(await until(() => exited(h.streams[0]!))).toBe(true);
	const gap = await newIssue();
	await notify(gap, address, "during-gap-8842");
	expect(h.spawned).toHaveLength(1);
	await eventually(async () => {
		timers.fireAll();
		return h.spawned.length;
	}, 2);
	expect(await until(() => h.submitted.length === 2)).toBe(true);
	expect(texts(h.submitted).map(t => /(before-restart-3301|during-gap-8842)/.exec(t)![1])).toEqual(["before-restart-3301", "during-gap-8842"]);
	await clear(ref, address);
	await clear(gap, address);
});

// The session's own address, derived when KATA_INBOX_USER is unset and the host's switch is on (the fixture turns the switch off by default).
const derivedHost = (extra: Parameters<typeof host>[0] = {}) => {
	delete process.env.KATA_CLAUDE_SESSION_INBOX;
	return host({
		options: { kataExecutable: binary },
		before: async argv => argv.includes("whoami") ? { exitCode: 0, stdout: daemonWhoami(author), stderr: "", isStdoutTruncated: false, isStderrTruncated: false } : undefined,
		...extra
	});
};
const addressIn = (text: string) => /this session's Kata inbox is (\S+?);/.exec(text)?.[1];
// A derived address is the actor, then `cc-`, the folder's name and six hex digits of the session id.
const DERIVED = (actor: string) => new RegExp(`^${actor}/cc-[a-z0-9][a-z0-9._-]*-[0-9a-f]{6}$`);

test("with KATA_INBOX_USER unset, a session derives its own address, tells the lead once, and a delegate's note names its inbox under it", async () => {
	const h = derivedHost();
	await h.start();
	const first = (await h.todo({ op: "init", items: ["Implement parser module"] })).result as string;
	const address = addressIn(first);
	expect(address).toMatch(DERIVED(author));
	expect(((await h.todo({ op: "view" })).result as string)).not.toContain("this session's Kata inbox is");
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Noter" }, "agent-noter");
	expect(spawned.prompt).toMatch(new RegExp(`Your Kata inbox is ${author}/\\S+;`));
});

test("a whoami that is not daemon-confirmed is asked again by no later prompt or tool result, not on every prompt and tool result", async () => {
	let asked = 0;
	const h = derivedHost({ before: async argv => argv.includes("whoami") ? (asked++, { exitCode: 0, stdout: JSON.stringify({ kata_api_version: 1, actor: author, source: "env" }), stderr: "", isStdoutTruncated: false, isStderrTruncated: false }) : undefined });
	await h.start();
	await h.todo({ op: "init", items: ["Unconfirmed actor item"] });
	const afterPlan = asked;
	for (let i = 0; i < 4; i++) { await h.prompt("go"); await h.todo({ op: "view" }); }
	expect(asked).toBe(afterPlan);
	expect(addressIn(((await h.todo({ op: "view" })).result as string))).toBeUndefined();
});

const whoamiReply = (stdout: string) => ({ exitCode: 0, stdout, stderr: "", isStdoutTruncated: false, isStderrTruncated: false });

test("a whoami that failed is not asked again within the backoff, then a later prompt retries and derives the address", async () => {
	let asked = 0, failing = true;
	const h = derivedHost({ before: async argv => {
		if (!argv.includes("whoami")) return undefined;
		asked++;
		if (failing) throw new Error("kata whoami timed out");
		return whoamiReply(daemonWhoami(author));
	} });
	const timers = heldTimers(h);
	timers.capture();
	await h.start();
	await h.todo({ op: "init", items: ["Retried actor item"] });
	expect(await until(() => asked > 0)).toBe(true);
	const afterPlan = asked;
	for (let i = 0; i < 4; i++) { await h.prompt("go"); await h.todo({ op: "view" }); }
	expect(asked).toBe(afterPlan);
	failing = false;
	timers.fireAll();
	const seen = await poll(async () => addressIn(((await h.prompt("again")).context ?? []).join("\n") + ((await h.todo({ op: "view" })).result as string)), found => found !== undefined, 8000);
	expect(seen).toMatch(DERIVED(author));
});

test("two sessions in one folder whose ids share their first six hex digits (UUIDv7 timestamps) get different addresses", async () => {
	const run = async (id: string) => {
		const h = derivedHost({ session: id });
		await h.start();
		return addressIn((await h.todo({ op: "init", items: ["Timestamp prefix item"] })).result as string);
	};
	const a = await run("019350a1-2b3c-7d4e-8f50-000000000001"), b = await run("019350a1-2b3c-7d4e-8f50-000000000002");
	expect(a).toBeDefined();
	expect(b).toBeDefined();
	expect(a).not.toBe(b);
});

test("a derived session that switches to another session follows the new address, not the old one", async () => {
	const h = derivedHost({ options: { kataExecutable: binary, liveInbox: true } });
	await h.start();
	const first = addressIn((await h.todo({ op: "init", items: ["First session item"] })).result as string);
	expect(first).toBeDefined();
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	const next = crypto.randomUUID();
	await h.fire("session.load", { messages: [] }, async () => { await h.end("clear"); h.state.session = next; return { id: next }; });
	const second = addressIn((await h.todo({ op: "init", items: ["Second session item"] })).result as string);
	expect(second).toBeDefined();
	expect(second).not.toBe(first);
	const ref = await newIssue();
	await notify(ref, first!, "for-the-old-session-9101");
	await notify(ref, second!, "for-the-new-session-9102");
	expect(await until(() => h.submitted.length >= 1)).toBe(true);
	expect(texts(h.submitted).join("\n")).toContain("for-the-new-session-9102");
	expect(texts(h.submitted).join("\n")).not.toContain("for-the-old-session-9101");
	await clear(ref, first!);
	await clear(ref, second!);
});

test("a session started over a derived one does not follow the old address while its own is not derived yet", async () => {
	let failing = false, release!: () => void;
	const slow = new Promise<void>(resolve => { release = resolve; });
	const h = derivedHost({ options: { kataExecutable: binary, liveInbox: true }, before: async argv => {
		if (!argv.includes("whoami")) return undefined;
		if (failing) { await slow; throw new Error("kata whoami timed out"); }
		return whoamiReply(daemonWhoami(author));
	} });
	await h.start();
	const first = addressIn((await h.todo({ op: "init", items: ["Old address item"] })).result as string)!;
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	failing = true;
	const next = crypto.randomUUID();
	const before = h.calls.length;
	try {
		h.state.session = next;
		await h.start();
		// The old follower is stopped, none was started for the new session on the old address while its own is still being derived, and nothing read it.
		expect(await until(() => exited(h.streams[0]!))).toBe(true);
		expect(h.spawned).toHaveLength(1);
		expect(h.calls.slice(before).some(call => call.argv.includes(first))).toBe(false);
	} finally { release(); }
});

test("a lead's bare kata inbox command carries the derived address, and one that names its own is left alone", async () => {
	const h = derivedHost();
	await h.start();
	const address = addressIn((await h.todo({ op: "init", items: ["Shell inbox item"] })).result as string)!;
	const run = async (command: string) => ((await h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${unique()}`, command }, (e: any) => e)) as any).command as string;
	expect(await run("kata inbox")).toBe(`env KATA_INBOX_USER='${address}' kata inbox`);
	expect(await run(`KATA_INBOX_USER=${author}/other kata inbox`)).not.toContain(address);
	expect(await run("kata list")).not.toContain("KATA_INBOX_USER");
	expect(await run(`export KATA_INBOX_USER=${author}/mine; kata inbox`)).toBe(`export KATA_INBOX_USER=${author}/mine; kata inbox`);
});

test("a lead with an explicit KATA_INBOX_USER has its bare kata inbox left as written", async () => {
	const h = derivedHost({ env: { KATA_INBOX_USER: `${author}/explicit-shell` } });
	await h.start();
	await h.todo({ op: "init", items: ["Explicit shell item"] });
	expect(((await h.fire("tool.call", { tool: "Bash", tool_use_id: `b-${unique()}`, command: "kata inbox" }, (e: any) => e)) as any).command).toBe("kata inbox");
});

test("KATA_TEAMMATE names the derived address, a bare-actor KATA_INBOX_USER stays personal, and the variable switch off derives none", async () => {
	const named = derivedHost({ env: { KATA_TEAMMATE: "fixed-mate" } });
	await named.start();
	expect(addressIn((await named.todo({ op: "init", items: ["Named mate item"] })).result as string)).toBe(`${author}/fixed-mate`);
	const personal = derivedHost({ env: { KATA_INBOX_USER: author } });
	await personal.start();
	expect(((await personal.todo({ op: "init", items: ["Personal inbox item"] })).result as string)).not.toContain("this session's Kata inbox is");
	// The variable off, the `sessionInbox` option left on (its default).
	process.env.KATA_CLAUDE_SESSION_INBOX = "0";
	const off = host({ options: { kataExecutable: binary }, before: async argv => argv.includes("whoami") ? whoamiReply(daemonWhoami(author)) : undefined });
	await off.start();
	expect(((await off.todo({ op: "init", items: ["Variable off item"] })).result as string)).not.toContain("this session's Kata inbox is");
});

test("the same session id after a restart derives the same address, and two session ids derive different ones", async () => {
	const session = `sess-${unique()}`;
	const run = async (id: string) => {
		const h = derivedHost({ session: id });
		await h.start();
		return addressIn((await h.todo({ op: "init", items: ["Derived address item"] })).result as string);
	};
	const a = await run(session);
	expect(a).toBeDefined();
	expect(await run(session)).toBe(a);
	expect(await run(`other-${unique()}`)).not.toBe(a);
});

test("an explicit KATA_INBOX_USER is used as it is, and no address is derived", async () => {
	const address = addressOf("explicit");
	const h = derivedHost({ env: { KATA_INBOX_USER: address } });
	await h.start();
	const result = (await h.todo({ op: "init", items: ["Explicit address item"] })).result as string;
	expect(result).not.toContain("this session's Kata inbox is");
	expect(await until(() => h.spawned.length === 1)).toBe(true);
	expect(h.spawned[0].argv.slice(0, 3)).toEqual([binary, "events", "--tail"]);
});

test("with the host's switch off the session has no inbox and derives no address", async () => {
	const h = host({ options: { kataExecutable: binary, sessionInbox: false } });
	await h.start();
	const result = (await h.todo({ op: "init", items: ["No address item"] })).result as string;
	expect(result).not.toContain("this session's Kata inbox is");
	const spawned = await h.spawn({ prompt: "No address item", description: "Noter" }, "agent-none");
	expect(spawned.prompt).not.toContain("Your Kata inbox");
});

test("a session started while another's derive still waits on whoami is not bound to the old address when that derive lands", async () => {
	let release!: () => void, hold: Promise<void> | undefined;
	const first = new Promise<void>(resolve => { release = resolve; });
	let asked = 0, landed = false;
	const h = derivedHost({ options: { kataExecutable: binary, liveInbox: true }, before: async argv => {
		if (argv.includes("whoami")) {
			if (asked++ === 0) {
				await first;
				landed = true;
			}
			return whoamiReply(daemonWhoami(author));
		}
		// The new session's bind, queued behind the old derive, waits here; the reads and the stream a follower would make are let through.
		if (hold && argv.includes("list") && argv.includes("--status")) await hold;
		return undefined;
	} });
	const second = crypto.randomUUID();
	let open!: () => void;
	await h.start();
	expect(await until(() => asked === 1)).toBe(true);
	hold = new Promise<void>(resolve => { open = resolve; });
	h.state.session = second;
	await h.start();
	release();
	expect(await until(() => landed)).toBe(true);
	await new Promise(resolve => setImmediate(resolve));
	try {
		// The first session's address was never made the live one while the second binds: no read, no follower on any derived address yet.
		expect(h.calls.some(call => call.argv.some(arg => /\/cc-/.test(arg)))).toBe(false);
		expect(h.spawned.slice(1).some(request => request.argv.some((arg: string) => /\/cc-/.test(arg)))).toBe(false);
	} finally { open(); }
	const own = addressIn((await h.todo({ op: "init", items: ["Second session item"] })).result as string);
	expect(own).toMatch(DERIVED(author));
	expect(h.calls.some(call => call.argv.some(arg => /\/cc-/.test(arg) && arg !== own))).toBe(false);
});

test("a hand-back by a resumed session whose session-inbox switch is now off does not go to the derived address the record kept", async () => {
	const store = new Map<string, unknown>();
	const first = derivedHost({ store });
	await first.start();
	const derivedAddress = addressIn((await first.todo({ op: "init", items: ["Implement parser module"] })).result as string)!;
	const spawned = await first.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-back");
	const { ref } = assignmentOf(/<kata_binding>\n([\s\S]*?)\n<\/kata_binding>/.exec(spawned.prompt)![1]);
	await first.agentCall("agent-back", "Read");
	await first.end();
	// The process restarted with the switch off: the resumed session settles the delegate its record kept.
	const resumed = host({ store, session: first.state.session, options: { kataExecutable: binary, sessionInbox: false } });
	await resumed.start();
	await eventually(async () => ((await kata(["show", ref, "--json"])).labels ?? []).some((label: any) => label.label === "needs-review"), true);
	const slots = Object.keys((await kata(["show", ref, "--json"])).issue.metadata).flatMap(key => slotAddress(key) ?? []);
	expect(slots).toHaveLength(1);
	expect(slots).not.toContain(derivedAddress);
});
