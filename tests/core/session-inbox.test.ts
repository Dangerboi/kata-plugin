import { expect, test } from "bun:test";
import { nodePlatform } from "../../core/node-host";
import { LIMITS } from "../../core/limits";
import { createSessionInbox } from "../../core/session-inbox";
import { createLedger, LEAD_RECIPIENT } from "../../core/session-ledger";
import { reminderText, TODO_ADVICE, goLocalNotice, derivedInboxLine } from "../../core/wording";

// A session inbox over a canned Kata: one request from the session's own actor, read when the inbox is polled.
function inboxOf(options: { pollSeconds?: string; delegate?: boolean; following?: boolean; state?: Record<string, unknown>; ask?: () => Promise<any>; fails?: () => boolean; derive?: { keep(): void; told: string[] } } = {}) {
	const clock = { at: 1_000_000 }, reads: number[] = [], inboxCalls: { args: string[]; workspace?: boolean }[] = [], asked: string[] = [], due = new Set<string>();
	const ctx = { cwd: "/work", sessionManager: { getSessionId: () => "s1" } } as any;
	const state: any = { scope: "workspace", plan: { tasks: [] }, ...options.state };
	const kata: any = { run: async (_job: unknown, args: string[], _cwd?: string, opts?: { workspace?: boolean }) => { if (args[0] === "inbox") { reads.push(clock.at); inboxCalls.push({ args: args.slice(3), workspace: opts?.workspace }); if (options.fails?.()) throw new Error("kata slow"); } return JSON.stringify(args[0] === "inbox" ? { kata_api_version: 1, requests: [{ ref: "p#1", from: "me", message: "please check" }] } : {}); } };
	const ledger = createLedger(() => clock.at);
	const box = createSessionInbox({
		state, currentId: () => "s1", currentCtx: () => ctx, platform: nodePlatform, kata, debug: () => {}, main: () => !options.delegate, uiOf: () => undefined,
		setting: name => name === "KATA_INBOX_USER" ? (options.derive ? undefined : "me/session") : name === "KATA_INBOX_POLL_SECONDS" ? options.pollSeconds ?? "1000" : undefined,
		serial: fn => fn({} as any), bounded: promise => promise, probe: async () => true, actor: async () => "me", whoami: async () => ({ answered: true, actor: "me" }),
		wentDown: () => {}, tellLead: (_key, line) => void options.derive?.told.push(line), assignment: () => undefined, delegateAgent: () => options.delegate ? { id: "d1", name: "d1", teammate: "mate" } as any : undefined, sessionInbox: () => "omp", liveInbox: undefined, home: dir => dir,
		executable: "kata", derivedName: () => undefined, keepDerivedName: () => options.derive?.keep(), signals: { keys: new Map(), due, following: !!options.following, derived: undefined } as any, ledger, now: () => clock.at, askKata: async (_job, folder) => { asked.push(folder); return options.ask ? options.ask() : { kind: "ok" }; }, pollVerdicts: () => undefined,
	});
	return { box, ctx, ledger, clock, reads, due, inboxCalls, asked };
}

test("forgetting the ledger gives the polled inbox section to the model again", async () => {
	const { box, ctx, ledger } = inboxOf();
	const turn = box.warm(ctx, { contract: false });
	await turn.done;
	expect(box.sections(ctx, turn, { contract: false, inbox: true }).inbox).toContain("please check");
	expect(box.toolNotice(ctx)).toBeUndefined();
	ledger.forget(LEAD_RECIPIENT);
	expect(box.toolNotice(ctx)).toContain("please check");
});

// The mark is saved with the session; the read is this process's.
test("a failed first inbox read after a restart is no withdrawal of the request the model was told", async () => {
	let down = true;
	const { box, ctx, ledger, clock } = inboxOf({ pollSeconds: "0", fails: () => down });
	ledger.inbox(LEAD_RECIPIENT).delivered = "the request told before the restart";
	for (let result = 0; result < 2; result++) { expect(box.toolNotice(ctx)).toBeUndefined(); await box.idle(); clock.at += 1; }
	const turn = box.warm(ctx, { contract: false });
	await turn.done;
	expect(box.sections(ctx, turn, { contract: false, inbox: true }).inbox).toBeUndefined();
	down = false;
	box.toolNotice(ctx); await box.idle();
	expect(box.toolNotice(ctx)).toContain("please check");
});

test("a tool result that gives a changed inbox again says it replaces the earlier one", async () => {
	const { box, ctx, ledger } = inboxOf();
	ledger.inbox(LEAD_RECIPIENT).delivered = "a request cleared since";
	box.toolNotice(ctx); await box.idle();
	expect(box.toolNotice(ctx)).toContain("Replaces the earlier Kata inbox");
});

test("a save of the derived name that fails still gives the session its address", async () => {
	const told: string[] = [];
	const { box, ctx } = inboxOf({ derive: { keep: () => { throw new Error("disk full"); }, told } });
	box.warm(ctx, { contract: false });
	await box.ready();
	expect(told).toHaveLength(1);
	expect(box.sessionAddress()).toContain("me/omp-");
});

test("the derived inbox line quotes an address a shell would split", () => {
	expect(derivedInboxLine("Ada Lovelace/omp-x")).toContain("--to 'Ada Lovelace/omp-x'`");
	expect(derivedInboxLine("ada/omp-x")).toContain("--to ada/omp-x`");
});

test("the plain reminder carries the host's own advice lines", () => {
	const advice = { ...TODO_ADVICE, reminderNext: "Call todowrite with the next step.", reminderStop: "To stop, say so." };
	const text = reminderText("p#1", 1, [{ ref: "p#2", content: "Build", phase: "Tasks", status: "pending" }], true, advice);
	expect(text).toContain("Call todowrite with the next step.");
	expect(text).toContain("To stop, say so.");
});

test("the local-plan notice names the host's own todo tool", () => {
	const notice = goLocalNotice("offline", "todowrite");
	expect(notice).toContain("offline");
	expect(notice).toContain("todowrite");
});

// A tool result reads the inbox again only once the poll interval has passed since the last read; a delegate whose lead's stream runs waits the longer followed interval,
// unless the stream named its address.
test("a tool result reads the inbox when the poll interval has passed, and the default interval applies when the setting is not a number", async () => {
	for (const [pollSeconds, interval] of [["15", 15_000], ["junk", LIMITS.inboxPollMs], ["0", 0]] as const) {
		const { box, ctx, clock, reads } = inboxOf({ pollSeconds });
		const call = async () => { box.toolNotice(ctx); await box.idle(); };
		await call();
		expect(reads, `${pollSeconds}: first call reads`).toHaveLength(1);
		if (interval > 0) { clock.at += interval - 1; await call(); expect(reads, `${pollSeconds}: just before`).toHaveLength(1); }
		clock.at += 1; await call();
		expect(reads, `${pollSeconds}: at the interval`).toHaveLength(2);
	}
});

test("a delegate under a live stream reads at the followed interval, or when the stream marks it due", async () => {
	const { box, ctx, clock, reads, due } = inboxOf({ delegate: true, following: true, pollSeconds: "15" });
	const call = async () => { box.toolNotice(ctx); await box.idle(); };
	await call();
	expect(reads).toHaveLength(1);
	clock.at += LIMITS.followedInboxPollMs - 1; await call();
	expect(reads).toHaveLength(1);
	clock.at += 1; await call();
	expect(reads).toHaveLength(2);
	due.add("d1"); await call();
	expect(reads).toHaveLength(3);
	expect(due.size).toBe(0);
	await call();
	expect(reads).toHaveLength(3);
});

// Where the inbox is read depends on whether Kata can name a project for the folder: a project folder reads its own workspace's inbox, a folder with none reads
// the plan's project when a plan exists and every project otherwise (`--all` and `--workspace` exclude each other).
test("the inbox is read in the folder's workspace, the plan's project or every project, by whether the folder belongs to a Kata project", async () => {
	const unbound = async () => ({ kind: "unbound" });
	const table: [string, Parameters<typeof inboxOf>[0], { args: string[]; workspace?: boolean }][] = [
		["a project folder", { state: { scope: "bound" } }, { args: [], workspace: true }],
		["a folder with no project, no plan", { state: { scope: "bound" }, ask: unbound }, { args: ["--all"], workspace: false }],
		["a folder with no project, a plan in another project", { state: { scope: "bound", plan: { tasks: [], parent: "v2other#abcd" } }, ask: unbound }, { args: ["--project", "v2other"], workspace: true }],
		["a folder Kata refused to list", { state: { scope: "bound", refusal: "no project" } }, { args: ["--all"], workspace: false }],
		["a plan with no Kata scope yet", { state: { scope: "workspace" } }, { args: [], workspace: true }],
	];
	for (const [name, options, expected] of table) {
		const { box, ctx, inboxCalls, asked } = inboxOf(options);
		box.toolNotice(ctx); await box.idle();
		expect(inboxCalls, name).toEqual([expected]);
		expect(asked.length, name).toBeLessThanOrEqual(1);
	}
});

test("a folder's verdict is asked of Kata once and kept; one taken while Kata is down is not", async () => {
	let answer: { kind: string } = { kind: "down" };
	const { box, ctx, clock, inboxCalls, asked } = inboxOf({ pollSeconds: "0", state: { scope: "bound", plan: { tasks: [], parent: "v2other#abcd" } }, ask: async () => answer });
	const read = async () => { clock.at += 1; box.toolNotice(ctx); await box.idle(); };
	await read();
	expect(inboxCalls.at(-1)).toEqual({ args: [], workspace: true });
	answer = { kind: "unbound" };
	await read(); await read();
	expect(inboxCalls.at(-1)).toEqual({ args: ["--project", "v2other"], workspace: true });
	expect(asked).toHaveLength(2);
});
