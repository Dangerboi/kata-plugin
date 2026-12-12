import { afterEach, expect, test } from "bun:test";
import { eventually, inboxChildren, realKata, settle, unique, until } from "../support/kata-fixture";
import { clearTranscriptEnv, ompHost, setPluginSettings } from "./omp-host";

// The module itself is tested in live-inbox.test.ts.
const store = realKata({ prefix: "live", author: "v2-builder", project: "omp-v2-live", adopt: true });
const { scratch, cwd, run, kata } = store;
const issue = () => store.issue(`Live inbox ${unique()}`);
const children = () => inboxChildren(cwd);
// The follower's seed read is the second `kata inbox` call, after the prefetch's: a request sent before it may predate the stream's head. It counts once
// Kata answered it: a read still running leaves the follower without a snapshot, so `/kata inbox` reads Kata fresh instead.
const followed = (app: { answered: string[][] }) => app.answered.filter(a => a[0] === "inbox").length >= 2;

function host(options: { agent?: object; sessionFile?: string; before?: (args: string[]) => unknown; /** `reject`: omp drops the aside and rejects its promise (PromptDroppedError); `silent`: it neither commits nor says. */ drop?: "reject" | "silent" } = {}) {
	const sid = `live-${unique()}`, sent: any[][] = [], answered: string[][] = [];
	const app = ompHost({ run: async (args, opts) => { const result = await run(args, opts.cwd, opts.timeout, undefined, opts.input); answered.push(args); return result; }, before: options.before, cwd, sid, sessionFile: options.sessionFile ?? `${scratch}/${sid}.jsonl`, agent: options.agent,
		// omp commits an aside to the branch as a user message; a dropped one (a rewind, a new session) rejects its promise with PromptDroppedError.
		sendUserMessage: (...args) => {
			sent.push(args);
			if (options.drop === "reject") return Promise.reject(Object.assign(new Error("Prompt dropped before provider dispatch."), { name: "PromptDroppedError" }));
			if (!options.drop) app.ctx.sessionManager.getBranch().push({ type: "message", message: { role: "user", content: [{ type: "text", text: args[0] }] } });
		},
		afterEvent: clearTranscriptEnv });
	// The hidden message is committed to the branch, as omp does, so the next prompt is compared with it.
	const section = async () => await app.event("before_agent_start", { systemPrompt: ["base"] }).then((result: any) => {
		if (result?.message) app.ctx.sessionManager.getBranch().push({ type: "custom_message", ...result.message });
		return [...(result?.systemPrompt ?? []), result?.message?.content ?? ""].join("\n");
	});
	Object.assign(app.ctx, { hasUI: true });
	const shown = async () => { await app.commands.get("kata").handler("inbox", app.ctx); return String(app.notices.filter((n: any[]) => n[1] === "info").at(-1)?.[0]); };
	return { sent, calls: app.calls, answered, event: app.event, section, shown, emit: app.emit, ctx: app.ctx };
}

const apps: ReturnType<typeof host>[] = [];
const open = async (address: string, options: Parameters<typeof host>[0] = {}) => {
	process.env.KATA_INBOX_USER = address;
	const app = host(options); apps.push(app);
	await app.event("session_start");
	return app;
};
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); setPluginSettings(() => ({})); });

test("a notify reaches the main session as an aside, the section is current without an inbox read, and a clear delivers nothing", async () => {
	const address = "v2-builder/live-main";
	const app = await open(address);
	const ref = await issue();
	expect(await until(() => followed(app))).toBe(true);
	await kata(["notify", ref, "--to", address, "--message", "live-ping-8841", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(app.sent[0][1]).toEqual({ deliverAs: "aside", attribution: "agent" });
	expect(app.sent[0][0]).toContain("live-ping-8841");
	expect(app.sent[0][0]).toContain(`kata notify omp-v2-live#${ref} --to ${address} --clear`);
	// The aside told the model the request: the next prompt does not carry it again, in a section or in a message, and `/kata inbox` still lists it.
	const turn = await app.section();
	expect(turn).not.toContain("<kata_inbox>");
	expect(turn).not.toContain("live-ping-8841");
	expect(await app.shown()).toContain("live-ping-8841");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
	// The stream is ordered: a later notify is delivered after the clear, so the clear was processed before it reached us.
	const sentinel = await issue();
	await kata(["notify", sentinel, "--to", address, "--message", "after-clear-5530", "--json"]);
	expect(await until(() => app.sent.length === 2)).toBe(true);
	expect(app.sent[1][0]).toContain("after-clear-5530");
	await kata(["notify", sentinel, "--to", address, "--clear", "--json"]);
	await eventually(async () => (await app.section()).includes("live-ping-8841"), false);
});

test("a tool result reads no inbox while the live follower runs", async () => {
	const address = "v2-builder/live-tool-result";
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	const reads = app.calls.filter(a => a[0] === "inbox").length;
	process.env.KATA_INBOX_POLL_SECONDS = "0";
	expect(await app.event("tool_result", { toolName: "read", content: [], isError: false })).toBeUndefined();
	expect(app.calls.filter(a => a[0] === "inbox").length).toBe(reads);
});

test("a refute of the lead's comment is delivered saying who refuted which comment, and the section row says the same", async () => {
	const address = "v2-builder/live-reply", app = await open(address);
	const target = await issue(), verifier = await issue();
	expect(await until(() => followed(app))).toBe(true);
	const finding = (await kata(["comment", target, "-m", "the finding", "--json"], undefined, { KATA_TEAMMATE: "live-reply" })).comment;
	const suffix = finding.uid.toLowerCase().slice(-6);
	const answer = (await kata(["comment", verifier, "--refute", `${target}:${suffix}`, "-m", "x".repeat(60), "--json"], undefined, { KATA_TEAMMATE: "verifier-1" })).comment;
	expect(await until(() => app.sent.length === 1)).toBe(true);
	const facts = `v2-builder/verifier-1 refuted your comment c:${suffix} on omp-v2-live#${target} (reply ${verifier}:${answer.uid.toLowerCase().slice(-6)} on omp-v2-live#${verifier}).`;
	expect(app.sent[0][0]).toContain(`${facts}\nRead it: kata show omp-v2-live#${target} --thread c:${suffix}`);
	expect(app.sent[0][0]).toContain(`Clear: \`kata notify omp-v2-live#${verifier} --to ${address} --clear\``);
	expect(await app.section()).not.toContain(`refuted your comment c:${suffix}`);
	expect(await app.shown()).toContain(`refuted your comment c:${suffix}`);
	await kata(["notify", verifier, "--to", address, "--clear", "--json"]);
});

test("a section that empties because its requests were cleared or delivered as asides never says the inbox is empty while a delivered request stands", async () => {
	const address = "v2-builder/live-told-a";
	const [seeded, live] = [await issue(), await issue()];
	await kata(["notify", seeded, "--to", address, "--message", "seeded-a-3301", "--json"]);
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	let carried = "";
	await eventually(async () => { carried += await app.section(); return carried.includes("seeded-a-3301"); }, true);
	await kata(["notify", live, "--to", address, "--message", "live-b-3302", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	await kata(["notify", seeded, "--to", address, "--clear", "--json"]);
	carried = "";
	await eventually(async () => { carried += await app.section(); return carried.includes("no longer lists any request"); }, true);
	expect(carried).not.toContain("empty or disabled");
	expect(carried).not.toContain("no longer apply");
	expect(carried).toContain("separate messages still stand");
	await kata(["notify", live, "--to", address, "--clear", "--json"]);
});

test("a seeded request that is written again and delivered as an aside leaves the section without calling the inbox empty", async () => {
	const address = "v2-builder/live-told-b";
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "seeded-c-3311", "--json"]);
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	let seen = "";
	await eventually(async () => { seen += await app.section(); return seen.includes("seeded-c-3311"); }, true);
	await kata(["notify", ref, "--to", address, "--message", "again-c-3312", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	let carried = "";
	await eventually(async () => { carried += await app.section(); return carried.includes("no longer lists any request"); }, true);
	expect(carried).not.toContain("empty or disabled");
	expect(carried).toContain("separate messages still stand");
	expect(carried).not.toContain("again-c-3312");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("the head found for a project is kept per daemon, and not kept at all when Kata names no daemon", async () => {
	const firstEvents = (app: { calls: string[][] }) => app.calls.find(a => a[0] === "events")!;
	const after = (call: string[]) => call[call.indexOf("--after") + 1];
	const located = await open("v2-builder/live-head-a");
	expect(await until(() => followed(located))).toBe(true);
	await issue();
	await located.event("session_shutdown");
	const again = await open("v2-builder/live-head-b");
	expect(await until(() => followed(again))).toBe(true);
	// The daemon is known, so the second start begins where the first one found the head.
	expect(Number(after(firstEvents(again)))).toBeGreaterThan(0);
	await again.event("session_shutdown");
	const unlocated = await open("v2-builder/live-head-c", { before: args => args[0] === "daemon" ? { code: 1, stdout: "", stderr: "no daemon" } : undefined });
	expect(await until(() => followed(unlocated))).toBe(true);
	expect(after(firstEvents(unlocated))).toBe("0");
});

test("an aside omp rejects as dropped stays in the section; one still pending is kept out of it; one it committed is not repeated", async () => {
	const address = "v2-builder/live-dropped";
	const dropped = await open(address, { drop: "reject" });
	expect(await until(() => followed(dropped))).toBe(true);
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "dropped-aside-3401", "--json"]);
	expect(await until(() => dropped.sent.length === 1)).toBe(true);
	let carried = "";
	await eventually(async () => { carried += await dropped.section(); return carried.includes("dropped-aside-3401"); }, true);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);

	const pending = await open("v2-builder/live-pending", { drop: "silent" });
	expect(await until(() => followed(pending))).toBe(true);
	const other = await issue();
	await kata(["notify", other, "--to", "v2-builder/live-pending", "--message", "pending-aside-3402", "--json"]);
	expect(await until(() => pending.sent.length === 1)).toBe(true);
	// Neither committed nor rejected, sent while idle: it starts a turn of its own, so it is kept out of the section for that turn start (not told, and not
	// in the section either, or the model would read it twice); a turn start after it that still finds it missing gives it up.
	expect(await pending.section()).not.toContain("pending-aside-3402");
	let later = "";
	await eventually(async () => { later += await pending.section(); return later.includes("pending-aside-3402"); }, true);
	await kata(["notify", other, "--to", "v2-builder/live-pending", "--clear", "--json"]);
});

test("a compaction right after an aside was sent puts the request back in the section: what it confirms must come after the compaction", async () => {
	const address = "v2-builder/live-compact-pending";
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "pre-pending-3431", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	await app.event("session_compact", {});
	let carried = "";
	await eventually(async () => { carried += await app.section(); return carried.includes("pre-pending-3431"); }, true);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("a /clear forgets what was said before it: a delivered request and one whose aside was never committed are both in the next section", async () => {
	const address = "v2-builder/live-clear";
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "pre-clear-3441", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(await app.section()).not.toContain("pre-clear-3441");
	await app.event("session_clear", {});
	let carried = "";
	await eventually(async () => { carried += await app.section(); return carried.includes("pre-clear-3441"); }, true);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);

	// The aside that was queued and never committed would otherwise stay hidden: it is dropped at the clear.
	const silent = await open("v2-builder/live-clear-pending", { drop: "silent" });
	expect(await until(() => followed(silent))).toBe(true);
	const other = await issue();
	await kata(["notify", other, "--to", "v2-builder/live-clear-pending", "--message", "pending-clear-3442", "--json"]);
	expect(await until(() => silent.sent.length === 1)).toBe(true);
	await silent.event("session_clear", {});
	expect(await silent.section()).toContain("pending-clear-3442");
	await kata(["notify", other, "--to", "v2-builder/live-clear-pending", "--clear", "--json"]);
});

test("an aside sent while a turn ran that is not on the branch by the next turn start is back in the section", async () => {
	const address = "v2-builder/live-working";
	const app = await open(address, { drop: "silent" });
	expect(await until(() => followed(app))).toBe(true);
	await app.section();
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "working-aside-3451", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(await app.section()).toContain("working-aside-3451");
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("after a compaction the section carries the requests delivered before it, and a request delivered after it is not repeated in its own turn", async () => {
	const address = "v2-builder/live-compact";
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	const [before, after] = [await issue(), await issue()];
	await kata(["notify", before, "--to", address, "--message", "pre-compact-3411", "--json"]);
	expect(await until(() => app.sent.length === 1)).toBe(true);
	expect(await app.section()).not.toContain("pre-compact-3411");
	await app.event("session_compact", {});
	await kata(["notify", after, "--to", address, "--message", "post-compact-3412", "--json"]);
	expect(await until(() => app.sent.length === 2)).toBe(true);
	const turn = await app.section();
	expect(turn).toContain("pre-compact-3411");
	expect(turn).not.toContain("post-compact-3412");
	await kata(["notify", before, "--to", address, "--clear", "--json"]);
	await kata(["notify", after, "--to", address, "--clear", "--json"]);
});

test("nothing is delivered after session shutdown", async () => {
	const address = "v2-builder/live-shutdown";
	const app = await open(address);
	const ref = await issue();
	expect(await until(() => followed(app))).toBe(true);
	await app.event("session_shutdown");
	await kata(["notify", ref, "--to", address, "--message", "after-shutdown-2207", "--json"]);
	// A stopped stream child cannot deliver.
	expect(await until(() => children().length === 0)).toBe(true);
	expect(app.sent).toEqual([]);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("a session switch kills the old stream child and leaves exactly one", async () => {
	const address = "v2-builder/live-switch";
	const app = await open(address);
	expect(await until(() => children().length === 1)).toBe(true);
	const [first] = children();
	await app.event("session_switch");
	expect(await until(() => children().length === 1 && children()[0] !== first)).toBe(true);
	await settle();
	expect(children()).toHaveLength(1);
});

test("a delegate starts no follower and keeps the per-turn section of its own address", async () => {
	const lead = await open("v2-builder/live-delegate-lead");
	const sessionFile = `${scratch}/live-delegate.jsonl`;
	lead.emit("task:subagent:lifecycle", { id: "Worker", agent: "scout", status: "started", sessionFile, description: "Survey the tree" });
	await lead.section();
	const worker = host({ sessionFile, agent: { kind: "sub", id: "Worker", parentId: lead.ctx.agent.id } }); apps.push(worker);
	await worker.event("session_start");
	const address = /Your Kata inbox is (\S+?);/.exec(await worker.section())?.[1];
	expect(address).toMatch(/^v2-builder\/.+/);
	expect(address).not.toBe("v2-builder/live-delegate-lead");
	const ref = await issue();
	await kata(["notify", ref, "--to", address!, "--message", "delegate-note-6602", "--json"]);
	expect(await worker.section()).toContain("delegate-note-6602");
	expect(worker.calls.some(a => a[0] === "events")).toBe(false);
	expect(worker.sent).toEqual([]);
	await kata(["notify", ref, "--to", address!, "--clear", "--json"]);
});

test("KATA_OMP_LIVE_INBOX=0 overrides stored true and keeps the per-turn section", async () => {
	setPluginSettings(() => ({ liveInbox: true }));
	process.env.KATA_OMP_LIVE_INBOX = "0";
	const address = "v2-builder/live-off";
	const app = await open(address);
	const ref = await issue();
	await kata(["notify", ref, "--to", address, "--message", "per-turn-only-9912", "--json"]);
	expect(await app.section()).toContain("per-turn-only-9912");
	expect(app.calls.some(a => a[0] === "events")).toBe(false);
	expect(app.sent).toEqual([]);
	// The host delivers the lead's requests itself, so the main session's tool results carry none.
	process.env.KATA_INBOX_POLL_SECONDS = "0";
	const reads = app.calls.filter(a => a[0] === "inbox").length;
	await kata(["notify", ref, "--to", address, "--message", "later-request-9913", "--json"]);
	const result = { toolName: "read", content: [{ type: "text", text: "original" }], isError: false };
	expect(await app.event("tool_result", result)).toBeUndefined();
	expect(await app.event("tool_result", result)).toBeUndefined();
	expect(app.calls.filter(a => a[0] === "inbox").length).toBe(reads);
	await kata(["notify", ref, "--to", address, "--clear", "--json"]);
});

test("a bare actor address starts no follower", async () => {
	const app = await open("v2-builder");
	const ref = await issue();
	await kata(["notify", ref, "--to", "v2-builder", "--message", "person-only-live-1", "--json"]);
	await app.section();
	expect(app.calls.some(a => a[0] === "events")).toBe(false);
	expect(app.sent).toEqual([]);
	await kata(["notify", ref, "--to", "v2-builder", "--clear", "--json"]);
});

test("/kata inbox lists every request the live follower holds, the next prompt carries those the model has not been told, and a fresh read lists them when none runs", async () => {
	const address = "v2-builder/live-view";
	const [first, second, late] = [await issue(), await issue(), await issue()];
	const notify = (ref: string, message: string, teammate?: string) => kata([...teammate ? ["--teammate", teammate] : [], "notify", ref, "--to", address, "--message", message, "--json"]);
	await notify(second, "seeded-view-2", "helper-a");
	await notify(first, "seeded-view-1");
	const app = await open(address);
	expect(await until(() => followed(app))).toBe(true);
	await notify(late, "arrived-view-3", "helper-b");
	expect(await until(() => app.sent.length === 1)).toBe(true);
	const lines = (text: string) => text.split("\n").filter(line => line.startsWith("- issue="));
	// The late request reached the model as an aside, so the prompt carries only the two that waited at start; the person's view lists all three.
	// The section carries the two once the follower has published its seed read; `/kata inbox` answers from that snapshot without a read.
	let seen = "";
	await eventually(async () => { seen += await app.section(); return lines(seen).length >= 2; }, true);
	const carried = lines(seen);
	expect(carried).toHaveLength(2);
	expect(carried.join("\n")).not.toContain("arrived-view-3");
	const reads = app.calls.filter(a => a[0] === "inbox").length;
	const live = lines(await app.shown());
	expect(live).toHaveLength(3);
	expect(live.filter(line => !line.includes("arrived-view-3"))).toEqual(carried);
	expect(app.calls.filter(a => a[0] === "inbox").length).toBe(reads);
	for (const ref of [first, second, late]) await kata(["notify", ref, "--to", address, "--clear", "--json"]);

	// No follower: the person's view is a fresh read, which lists what Kata holds with its teammates.
	process.env.KATA_OMP_LIVE_INBOX = "0";
	const per = await open("v2-builder/live-view-fresh");
	await kata(["--teammate", "helper-c", "notify", first, "--to", "v2-builder/live-view-fresh", "--message", "fresh-view-4", "--json"]);
	const text = await per.shown();
	expect(text).toContain("fresh-view-4");
	expect(text).toContain("teammate=\"helper-c\"");
	await kata(["notify", first, "--to", "v2-builder/live-view-fresh", "--clear", "--json"]);
});
