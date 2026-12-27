import { spawnText } from "../core/delegates";
import { type DelegateOutcome } from "../core/delegate-record";
import { lastText, textOf } from "../core/model";
import { PROMPT_TAGS } from "../core/wording";
import type { Lead } from "./lead";
import { CallRefused, EXECUTION_ENDED, EXECUTION_TYPES, SESSION_ENDED, type Seam } from "./seam";
import { tiedSubagentsLine } from "./host-wording";

// What OpenCode puts in front of a `subagent` call's prompt to make the child's first message.
export const SUBAGENT_PREFIX = "You are a subagent spawned by another session.\n";

interface Run {
	childID: string;
	startedAt: number;
	// The id of the message that asked for this run: its report is what the child said after it.
	request?: string;
	// The run a follow-up replaced before its end was handled.
	earlier?: Run;
	// The latest model request made while this run was not over, and the message that asked for it. One made after the run's end was made is a later turn's.
	step?: { at: number; request?: string };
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
	// The child session a still-running result named: no other child binds this call.
	child?: string;
	// The lead's turn ended with the call still without a child: what it reserved is free, and it binds a late child, losing a tie to a newer call.
	late?: boolean;
	run?: Run;
}

// The calls a child may come from. A call whose result named this child is the one. Else they are matched by its first message:
// those whose prompt is the whole message after OpenCode's preamble, else those with the longest prompt the message ends with
// (one prompt can be the end of another). Calls that tie have one prompt.
function callsFor(calls: Call[], childID: string, message: { content?: unknown } | undefined): Call[] {
	const named = calls.find(call => !call.followUp && call.child === childID);
	if (named) return [named];
	// The hook's messages keep their text in content parts.
	const text = textOf(message?.content);
	const matching = calls.filter(call => !call.followUp && !call.child && call.prompt && text.endsWith(call.prompt));
	const exact = matching.filter(call => text === SUBAGENT_PREFIX + call.prompt);
	const longest = Math.max(...matching.map(call => call.prompt.length));
	// A late call is the older one: it loses only a tie.
	return (exact.length ? exact : matching.filter(call => call.prompt.length === longest)).sort((a, b) => Number(!!a.late) - Number(!!b.late));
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
	const runs = new Map<string, Run>();
	// The spawn call each child began with, none for a child nothing told apart between calls; kept after its run ended.
	const took = new Map<string, string | undefined>();
	function startRun(childID: string, request: string | undefined, startedAt = Date.now()): Run {
		const last = runs.get(childID), before = last?.over ? last.earlier : last;
		const run: Run = { childID, startedAt, request, over: false, ...(before && !before.over ? { earlier: before } : {}) };
		runs.set(childID, run);
		return run;
	}
	// A run ends once, with its report: by its foreground call's result or by the child's own end, whichever comes first.
	async function exit(lead: Lead, run: Run, outcome: DelegateOutcome, report?: string, synthetic = false) {
		if (run.over) return;
		run.over = true;
		const current = runs.get(run.childID);
		// A follow-up began since: this run's answer goes ahead of that one's, and ends nothing. The host's wording of a stop is no answer.
		// Once the follow-up is over no later report takes it along, so it is posted now.
		if (current && current !== run) {
			if (report && !synthetic) {
				const keep = () => lead.core.delegates.holdReport(run.childID, report);
				// A post that cannot be made now, or has no plan parent to go on yet, is held for the lead's next settle.
				if (!current.over) keep();
				else if (!await lead.core.delegates.lateReport(run.childID, report).catch(error => { seam.debug(error); return false; })) keep();
			}
			return;
		}
		// An earlier run whose end has not been handled keeps the follow-up in place: its late event is found by its time.
		if (!run.earlier || run.earlier.over) runs.delete(run.childID);
		await lead.core.delegates.exit(run.childID, { outcome, report, ...(synthetic ? { synthetic } : {}) });
	}

	seam.before(async event => {
		const role = await seam.roleOf(event.sessionID);
		if (role.kind === "delegate") {
			// A delegate's tool call: it did something, so its assignment is no longer rolled back at exit.
			if (role.tracked) await role.lead.core.delegates.used(event.sessionID);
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
		// Kata's hook from 0.27 keeps the contract and the lead's inbox off a delegate. A hook installed by a Kata before 0.27 (reported `ok` all the same) still adds both to every session, so they are removed here; that works only when Kata's part ran first.
		for (let i = event.system.length - 1; i >= 0; i--) {
			const part = event.system[i], text = typeof part === "string" ? part : part?.text;
			if (typeof text === "string" && (text.startsWith(`<${PROMPT_TAGS.contract}>`) || text.startsWith(`<${PROMPT_TAGS.inbox}>`))) event.system.splice(i, 1);
		}
		const { lead } = role;
		await lead.ready();
		// A child with no record yet is bound from the call that spawned it, also when a follow-up to it was sent first.
		const spawned = !role.tracked && first;
		const candidates = () => spawned ? callsFor(callsOf(lead.id).filter(call => !call.run), event.sessionID, event.messages?.[0]) : [];
		// OpenCode gives a child its call's description as the session's title: it tells apart calls with one prompt.
		let title: string | undefined;
		if (new Set(candidates().map(call => call.description)).size > 1) {
			try { title = (await seam.ctx.session.get({ sessionID: event.sessionID }))?.title; } catch (error) { seam.debug(error); }
		}
		// Read again after the waits: another child may have taken a call meanwhile.
		const pending = callsOf(lead.id).filter(call => !call.run);
		let tied = candidates(), unsure = false;
		if (new Set(tied.map(call => call.description)).size > 1) {
			const titled = tied.filter(call => call.description === title);
			if (titled.length) tied = titled;
			// Nothing says which call it is: it is bound to none when the calls would work different items.
			else if (new Set(tied.map(call => {
				const reserved = lead.core.delegates.reservedFor(call.id)?.[0];
				return reserved?.ref ?? reserved?.blocked?.ref ?? spawnText(call);
			})).size > 1) {
				unsure = true;
				lead.core.todo.tell(lead.contextOf(lead.id), `tied-subagents:${tied.map(call => call.id).join()}`, tiedSubagentsLine(tied.map(call => call.description)));
			}
		}
		const call = unsure ? undefined : tied[0] ?? pending.find(other => other.followUp === event.sessionID);
		// A follow-up goes on with its delegate's record and matches nothing again (`untracked`); a follow-up to a session the
		// lead holds no record of is not tracked.
		const begins = unsure || (!!call && (role.tracked || !call.followUp));
		const request: string | undefined = [...event.messages ?? []].reverse().find((message: { role?: string }) => message.role === "user")?.id;
		if (begins) {
			const run = startRun(event.sessionID, request);
			if (call) call.run = run;
			if (spawned) took.set(event.sessionID, call?.id);
			await lead.began(event.sessionID, call
				? { text: spawnText(call), name: call.description || undefined, description: call.description || undefined, call: call.id, untracked: !!call.followUp }
				// A child that may come from several calls runs untracked and takes no call's reservation.
				: { text: tied[0]!.prompt, name: title, description: title, untracked: true });
		}
		// A background call has returned by now: nothing is left to wait for.
		if (call?.background) drop(lead, call);
		if (!role.tracked && !begins) return;
		// A turn no `subagent` call of the lead started: OpenCode wakes a child for the result of its own background command or subagent, and takes a
		// prompt for a child from its API. It gets a run, so its end reaches the core. A compaction or title request runs no context hook.
		let woken: Promise<void> | undefined;
		if (!call && role.tracked) {
			const run = runs.get(event.sessionID);
			if (run && !run.over) run.step = { at: Date.now(), request };
			else {
				startRun(event.sessionID, request);
				woken = lead.woken(event.sessionID);
			}
		}
		// A later prompt retries an assignment that failed; the first one already waited for the binding.
		const retried = call ? undefined : lead.core.delegates.retryAssignment(event.sessionID, { wake: false });
		const after = woken ? Promise.all([woken, retried]) : retried;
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
		if (running && !call.run) {
			// A follow-up names a child that ran before: its run is still to begin.
			if (call.followUp) return;
			const child: unknown = event.result?.metadata?.sessionID ?? event.result?.output?.sessionID;
			if (typeof child !== "string") return;
			if (!took.has(child)) call.child = child;
			// Its child began without a call (tied calls): no other child is this call's. A child that took another call, one with
			// the same words, leaves this one to that call's child.
			else if (!took.get(child)) drop(role.lead, call);
			return;
		}
		drop(role.lead, call);
		if (!call.run || running) return;
		if (event.status === "error") {
			const message: string = event.error?.message ?? "the call failed";
			await exit(role.lead, call.run, /\bcancelled\b/i.test(message) ? "aborted" : "failed", `Failed: ${message}`, true);
		} else await exit(role.lead, call.run, "completed", reportOf(event.result));
	});

	seam.events(EXECUTION_TYPES, async (event, role) => {
		const sessionID = event.data.sessionID;
		if (role.kind === "lead") {
			// The lead's turn ended (and freed every reservation). A call still without a child was either refused by a later hook (neither the tool nor `execute.after` ran) or has a background child not yet at a context hook.
			// One `execute.after` reported running stays matchable until the lead's session ends, so a late child binds from it and the core resolves its text again; any other is dropped.
			for (const call of [...callsOf(role.lead.id)]) {
				if (call.run) continue;
				if (call.running) call.late = true;
				else forget(role.lead, call);
			}
			return;
		}
		// A child's end ends the run it is in. With no run, a call's result ended it already; and an event OpenCode made
		// before the run began is the end of an earlier run, handled late.
		let run = runs.get(sessionID);
		// An event made before the current run began ends the run it replaced, when that one has not ended.
		while (run && typeof event.created === "number" && event.created < run.startedAt) run = run.earlier;
		if (run?.over) return;
		if (role.kind !== "delegate" || !run) return;
		// The last assistant text of this run is its report: of what follows its request, up to the request of a follow-up that began since. A session that is gone by now has none to read, and still exits.
		let report: string | undefined;
		try {
			const messages = await seam.ctx.session.context({ sessionID });
			// A turn no call started can begin before this end is handled: it gets its run here, and this end ends the earlier one only.
			if (run.step && typeof event.created === "number" && run.step.at > event.created && runs.get(sessionID) === run) startRun(sessionID, run.step.request, run.step.at);
			const at = (id: string | undefined) => id ? messages.findIndex(message => message.id === id) : -1;
			// The follow-up that replaced this run, not a later one: its request ends what this run said.
			let next = runs.get(sessionID);
			while (next && next !== run && next.earlier !== run) next = next.earlier;
			const to = next && next !== run ? at(next.request) : -1;
			const earlier = to < 0 ? messages : messages.slice(0, to);
			// A request that cannot be found (no id, or a compaction dropped it): the latest one before the follow-up's stands in.
			const own = at(run.request), from = own < 0 ? earlier.map(message => message.type).lastIndexOf("user") : own;
			report = lastText(earlier.slice(from + 1).filter(message => message.type === "assistant").map(message => message.content));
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
