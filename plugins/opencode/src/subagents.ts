import { spawnText, type DelegateEvent } from "../core/delegates";
import { type DelegateOutcome } from "../core/delegate-record";
import { NO_JOB } from "../core/kata-cli";
import { PROMPT_TAGS } from "../core/wording";
import { lastText, textOf } from "../core/model";
import type { Lead } from "./lead";
import { CallRefused, EXECUTION_ENDED, EXECUTION_TYPES, SESSION_ENDED, type Seam } from "./seam";

// What OpenCode puts in front of a `subagent` call's prompt to make the child's first message.
export const SUBAGENT_PREFIX = "You are a subagent spawned by another session.\n";

interface Run {
	childID: string;
	startedAt: number;
	over: boolean;
}
// A `subagent` call a lead made: read against the plan before it runs (the lead keeps what it reserved under the call's id),
// then matched to the child session it creates.
interface Call {
	id: string;
	prompt: string;
	description: string;
	background: boolean;
	// Its result said it was still running (`execute.after`): the child runs on after the call returned.
	running?: boolean;
	// A follow-up: the delegate record (the child's session id) it goes on with.
	followUp?: string;
	// The lead's turn ended with the call still without a child: what it reserved is free, and it binds a late child, losing a tie to a newer call.
	late?: boolean;
	run?: Run;
}

// The call a child's first message comes from: the one whose prompt is the whole message after OpenCode's preamble, else the
// one with the longest prompt the message ends with (one prompt can be the end of another).
function callFor(calls: Call[], message: { content?: unknown } | undefined): Call | undefined {
	// The hook's messages keep their text in content parts.
	const text = textOf(message?.content);
	const matching = calls.filter(call => !call.followUp && call.prompt && text.endsWith(call.prompt));
	// A late call is the older one: it loses only a tie.
	const byLateness = (a: Call, b: Call) => Number(!!a.late) - Number(!!b.late);
	const exact = matching.filter(call => text === SUBAGENT_PREFIX + call.prompt).sort(byLateness)[0];
	return exact ?? matching.sort((a, b) => b.prompt.length - a.prompt.length || byLateness(a, b))[0];
}

// The report of a finished foreground call: the child's final reply, without the `<subagent ...>` wrapper of the result text.
type CallResult = { output?: unknown; content?: unknown; metadata?: Record<string, unknown> } | string | undefined;
function reportOf(given: CallResult): string {
	const result = typeof given === "string" ? undefined : given;
	const output = (result?.output as { output?: unknown } | undefined)?.output;
	if (typeof output === "string") return output;
	const text = (Array.isArray(result?.content) ? result.content : []).map((part: { text?: unknown } | undefined) => part?.text ?? "").join("\n");
	return /^<subagent\b[^>]*>\n?([\s\S]*?)\n?<\/subagent>$/.exec(text.trim())?.[1] ?? text;
}

// A lead's turn and session end free every reservation (see Lead.settle, Lead.end), so this file only keeps its own list of calls.
export function install(seam: Seam): void {
	const calls = new Map<string, Call[]>();
	const callsOf = (leadID: string) => calls.get(leadID) ?? (calls.set(leadID, []), calls.get(leadID)!);
	const forget = (lead: Lead, call: Call) => {
		const list = calls.get(lead.id);
		const index = list?.indexOf(call) ?? -1;
		if (index >= 0) list!.splice(index, 1);
	};
	const drop = (lead: Lead, call: Call) => {
		forget(lead, call);
		lead.release(call.id);
	};
	const delegateEvent = (lead: Lead, event: DelegateEvent) => lead.core.delegates.apply(event, NO_JOB);
	const runs = new Map<string, Run>();
	// A run ends once, with its report: by its foreground call's result or by the child's own end, whichever comes first.
	async function exit(lead: Lead, run: Run, outcome: DelegateOutcome, report?: string) {
		if (run.over) return;
		run.over = true;
		if (runs.get(run.childID) === run) runs.delete(run.childID);
		await lead.core.delegates.exit(run.childID, { outcome, report });
	}

	seam.before(async event => {
		const role = await seam.roleOf(event.sessionID);
		if (role.kind === "delegate") {
			// A delegate's tool call: it did something, so its assignment is no longer rolled back at exit.
			if (role.tracked) await role.lead.core.delegates.used(event.sessionID, NO_JOB);
			return;
		}
		if (role.kind !== "lead" || event.tool !== "subagent") return;
		const { lead } = role;
		await lead.ready();
		const input = (event.input ?? {}) as { prompt?: unknown; description?: unknown; background?: unknown; sessionID?: unknown };
		const call: Call = {
			id: event.id,
			prompt: typeof input.prompt === "string" ? input.prompt : "",
			description: typeof input.description === "string" ? input.description : "",
			background: input.background === true,
		};
		// A follow-up stays on its delegate's record and issue: nothing is matched or reserved for it.
		if (typeof input.sessionID === "string" && input.sessionID) call.followUp = input.sessionID;
		else {
			// A spawn Kata could not be asked about runs unreserved: its child decides from the call's text when it starts.
			const refusal = await lead.reserve(call.id, spawnText(call)).catch(error => { seam.debug(error); });
			if (refusal) throw new CallRefused(refusal);
		}
		callsOf(lead.id).push(call);
	});

	// OpenCode's own `first` flag is not part of the hook's contract, so this instance's first context hook per session is tracked here.
	const contextSeen = new Set<string>();
	seam.context(async event => {
		const first = !contextSeen.has(event.sessionID);
		contextSeen.add(event.sessionID);
		const role = await seam.roleOf(event.sessionID);
		if (role.kind !== "delegate") return;
		// Kata's own OpenCode hook gives every session its contract and the lead's inbox; a delegate has its assignment and no inbox of its own here.
		for (let i = event.system.length - 1; i >= 0; i--) {
			const part = event.system[i], text = typeof part === "string" ? part : part?.text;
			if (typeof text === "string" && (text.startsWith(`<${PROMPT_TAGS.contract}>`) || text.startsWith(`<${PROMPT_TAGS.inbox}>`))) event.system.splice(i, 1);
		}
		const { lead } = role;
		await lead.ready();
		const pending = callsOf(lead.id).filter(call => !call.run);
		// A child with no record yet is bound from the call that spawned it, also when a follow-up to it was sent first.
		const call = (!role.tracked && first ? callFor(pending, event.messages?.[0]) : undefined) ?? pending.find(other => other.followUp === event.sessionID);
		// A follow-up goes on with its delegate's record and matches nothing again (`untracked`); a follow-up to a session the
		// lead holds no record of is not tracked.
		const begins = !!call && (role.tracked || !call.followUp);
		if (call && begins) {
			runs.set(event.sessionID, call.run = { childID: event.sessionID, startedAt: Date.now(), over: false });
			await lead.began(event.sessionID, { text: spawnText(call), name: call.description || undefined, description: call.description || undefined, call: call.id, untracked: !!call.followUp });
		}
		// A background call has returned by now: nothing is left to wait for.
		if (call?.background) drop(lead, call);
		if (!role.tracked && !begins) return;
		// A later prompt retries an assignment that failed; the first one already waited for the binding.
		const after = call ? undefined : lead.core.delegates.retryAssignment(event.sessionID, NO_JOB, { wake: false });
		const { sections } = await lead.core.delegate(event.sessionID).session.beforePrompt(lead.contextOf(event.sessionID), { contract: false, inbox: false, after });
		if (sections.assignment) event.system.push({ type: "text", text: sections.assignment });
	});

	seam.after(async event => {
		if (event.tool !== "subagent") return;
		const role = await seam.roleOf(event.sessionID);
		const call = role.kind === "lead" ? callsOf(role.lead.id).find(other => other.id === event.id) : undefined;
		if (role.kind !== "lead" || !call) return;
		const running = event.status !== "error" && (event.result?.metadata?.status ?? event.result?.output?.status) === "running";
		// OpenCode 2.4.2 has no `background` input: a result that is still running says the call is a background one.
		if (running) call.background = call.running = true;
		if (running && !call.run) return;
		drop(role.lead, call);
		if (!call.run || running) return;
		if (event.status === "error") {
			const message: string = event.error?.message ?? "the call failed";
			await exit(role.lead, call.run, /\bcancelled\b/i.test(message) ? "aborted" : "failed", `Failed: ${message}`);
		} else await exit(role.lead, call.run, "completed", reportOf(event.result));
	});

	seam.events(EXECUTION_TYPES, async (event, role) => {
		const sessionID = event.data.sessionID;
		if (role.kind === "lead") {
			// The lead's turn ended (and freed every reservation). A call still without a child either was refused by a later
			// hook (neither the tool nor `execute.after` ran) or has a background child that has not reached a context hook yet
			// (every call on OpenCode 2.4.2). A call `execute.after` reported running stays matchable until the lead's session
			// ends, so a child that starts now binds from it and the core resolves its text again; any other is dropped.
			for (const call of [...callsOf(role.lead.id)]) {
				if (call.run) continue;
				if (call.running) call.late = true;
				else forget(role.lead, call);
			}
			return;
		}
		// A child's end ends the run it is in. With no run, a call's result ended it already; and an event OpenCode made
		// before the run began is the end of an earlier run, handled late.
		const run = runs.get(sessionID);
		if (role.kind !== "delegate" || !run || (typeof event.created === "number" && event.created < run.startedAt)) return;
		// Its last assistant text is its report. A session that is gone by now has none to read, and still exits.
		let report: string | undefined;
		try {
			const messages = await seam.ctx.session.context({ sessionID });
			report = lastText(messages.filter(message => message.type === "assistant").map(message => message.content));
		} catch (error) { seam.debug(error); }
		await exit(role.lead, run, EXECUTION_ENDED[event.type as keyof typeof EXECUTION_ENDED], report);
	});

	seam.events(SESSION_ENDED, async (event, role) => {
		const sessionID = event.data.sessionID;
		calls.delete(sessionID);
		// A delegate's own session ended under it: nothing more runs there.
		const run = runs.get(sessionID);
		if (role.kind === "delegate" && run) await exit(role.lead, run, "aborted");
	});
}
