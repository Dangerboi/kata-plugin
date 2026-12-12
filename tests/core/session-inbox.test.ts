import { expect, test } from "bun:test";
import { nodePlatform } from "../../core/node-host";
import { createSessionInbox } from "../../core/session-inbox";
import { createLedger, LEAD_RECIPIENT } from "../../core/session-ledger";
import { reminderText, TODO_ADVICE, goLocalNotice } from "../../core/wording";

// A session inbox over a canned Kata: one request from the session's own actor, read when the inbox is polled.
function inboxOf() {
	const ctx = { cwd: "/work", sessionManager: { getSessionId: () => "s1" } } as any;
	const state: any = { scope: "workspace", plan: { tasks: [] } };
	const kata: any = { run: async (_job: unknown, args: string[]) => JSON.stringify(args[0] === "inbox" ? { kata_api_version: 1, requests: [{ ref: "p#1", from: "me", message: "please check" }] } : {}) };
	const ledger = createLedger(Date.now);
	const box = createSessionInbox({
		state, currentId: () => "s1", currentCtx: () => ctx, platform: nodePlatform, kata, debug: () => {}, main: () => true, uiOf: () => undefined,
		setting: name => name === "KATA_INBOX_USER" ? "me/session" : name === "KATA_INBOX_POLL_SECONDS" ? "1000" : undefined,
		serial: fn => fn({} as any), bounded: promise => promise, probe: async () => true, actor: async () => "me", whoami: async () => ({ answered: true, actor: "me" }),
		wentDown: () => {}, tellLead: () => {}, assignment: () => undefined, delegateAgent: () => undefined, sessionInbox: () => "omp", liveInbox: undefined, home: dir => dir,
		executable: "kata", signals: { keys: new Map(), due: new Set(), following: false, derived: undefined } as any, ledger, now: Date.now, askKata: async () => ({ kind: "ok" }), pollVerdicts: () => undefined,
	});
	return { box, ctx, ledger };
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
