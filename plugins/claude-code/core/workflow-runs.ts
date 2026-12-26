// Generated from core/workflow-runs.ts; edit there.
import { FINAL, nameOf, type DelegateOutcome, type DelegateRecord, isUntracked } from "./delegate-record";
import { untrackedMarker, failedRunAttention, endedRunAttention, stoppedRunAttention, strandedAttention } from "./delegate-text";
import type { RunPlugin, RunPorts } from "./delegates";
import type { RunEngine } from "./core-api";
import { openChildren } from "./held-close";
import { LIMITS } from "./limits";
import { isKataCode, lastingRefusal, NO_JOB, type Job } from "./kata-cli";
import { CLOSE_EVIDENCE, delegateKeys, doneCloseArgs, EVIDENCE_BY_FLAG, EVIDENCE, evidenceValue, evidenceArgs, META, TITLE_MAX, clip, type KataIssue, type KataShow, RUN_PHASE_PREFIX } from "./model";
import { mcpVerb } from "./mcp";
import { DRY_FLAGS, isDryRun, shellOptions, UNHELD_OPTIONS, VALUE_OPTIONS, type KataShell } from "./shell";
import { loneCommand } from "./shell-lex";
import { sameRef } from "./refs";
import { markerParentClosedLine, refAndRow, spawnMarker, stalledHoldLine } from "./wording";
import { isRecord, OPEN } from "./status";

// Claude Code's Workflow runs layered on the delegate lifecycle (delegates.ts): the agents of one run, the plan items and child issues the plugin makes for them,
// the lines the lead is told about a run, and the tasks the lead leaves waiting on one. Only the Claude Code host builds it; every other host's core
// never imports it. The lifecycle calls the hooks below at one point each and hands this module what it needs through `RunPorts`.

// A delegate's call as the host reports it: a shell command (and the folder it runs in), or a Kata MCP tool and its input.
type OwnClose = { shell: { command: string } } | { mcp: { tool: string; input: unknown } };
type DoneClose = { ref: string; args: string[] };

// Where an evidence item of an MCP close keeps its value: the model's table, and the attachment Kata also takes.
const EVIDENCE_FIELDS = new Map([...EVIDENCE.map(spec => [spec.kind, spec.field] as const), ["attachment", "attachment_id"]]);

// The done close an MCP `close` call is, as the `kata close` arguments that run it; nothing for another verb, a dry run, another reason or evidence it cannot read.
function mcpDoneClose(tool: string, input: unknown): DoneClose | undefined {
	if (mcpVerb(tool) !== "close" || !isRecord(input) || typeof input.ref !== "string" || !input.ref || typeof input.message !== "string" || input.dry_run === true) return undefined;
	if (input.reason !== "done" && input.reason !== "audit-no-change") return undefined;
	const args = ["close", input.ref, "--reason", input.reason, "--message", input.message], values: string[] = [];
	for (const item of Array.isArray(input.evidence) ? input.evidence : []) {
		// Kata refuses evidence its reason does not take, so a close citing it is no close the plugin can repeat.
		if (!isRecord(item) || typeof item.type !== "string" || !CLOSE_EVIDENCE[input.reason].has(item.type)) return undefined;
		// A cited file (`source` and `path`) has its own shape.
		if (item.type === "file") {
			const file = item.file;
			if (!isRecord(file) || typeof file.source !== "string" || !file.source || typeof file.path !== "string" || !file.path) return undefined;
			values.push(evidenceValue("file", `${file.source}:${file.path}`));
			continue;
		}
		const field = EVIDENCE_FIELDS.get(item.type), value = field ? item[field] : undefined;
		const list = Array.isArray(value) ? value : [value];
		if (!field || !list.length || list.some(one => typeof one !== "string" || !one)) return undefined;
		for (const one of list) values.push(evidenceValue(item.type, one as string));
	}
	return { ref: input.ref, args: [...args, ...evidenceArgs(values)] };
}

// The `kata close <ref> --done` (or `--audit-no-change`, or `--reason` of either) that is the whole of `written`, as the agent wrote it: every option it gave, with its value (`--docbank`, `--test`, `--commit`,
// `--comment`, …), but not Kata's global ones, nor the revision guard and idempotency key a retry sets itself. Nothing for a command with anything else in it (what ran before or after a close in a chain
// says nothing of whether the close ran; a message written with a `$(…)` substitution or a heredoc is no lone command either, and a close written so is not held) and nothing for a dry run, which changes nothing.
function shellDoneCloses(shell: Pick<KataShell, "commands">, written: string, cwd: string): DoneClose[] {
	// A trailing `2>&1` only sends the close's errors where its output goes: the close ran as written either way. It is the one redirection a held close allows.
	const command = written.replace(/\s+2>&1\s*$/, "");
	if (!loneCommand(command)) return [];
	return shell.commands(command, cwd).flatMap(invocation => {
		const parsed = shellOptions(invocation.words), [kind, ref] = parsed.args;
		const on = (flag: string) => parsed.options.has(flag) && parsed.value(flag) !== "false";
		const done = on("--done") || on("--audit-no-change") || ["done", "audit-no-change"].includes(parsed.value("--reason") ?? "");
		if (kind !== "close" || !ref || !done || isDryRun(parsed)) return [];
		const accepted = CLOSE_EVIDENCE[on("--audit-no-change") || parsed.value("--reason") === "audit-no-change" ? "audit-no-change" : "done"];
		const args = ["close", ref];
		let positional = 0;
		for (let i = 0; i < invocation.words.length; i++) {
			const word = invocation.words[i].value, flag = word.split("=")[0];
			if (!word.startsWith("-") || word === "--") { if (word !== "--" && positional++ >= 2) args.push(word); continue; }
			const pair = VALUE_OPTIONS.has(flag) && !word.includes("=");
			// Kata refuses evidence its reason does not take, so a close citing it is no close the plugin can repeat.
			const cited = flag === "--evidence" ? (word.includes("=") ? word.slice(word.indexOf("=") + 1) : invocation.words[i + 1]?.value ?? "").split(":")[0] : EVIDENCE_BY_FLAG[flag];
			if (cited && !accepted.has(cited)) return [];
			// A false dry-run flag is left out: a throttled retry adds `--dry`, and Kata refuses the two when they disagree.
			if (!UNHELD_OPTIONS.has(flag) && !DRY_FLAGS.has(flag)) { args.push(word); if (pair && invocation.words[i + 1]) args.push(invocation.words[i + 1].value); }
			if (pair) i++;
		}
		return [{ ref, args }];
	});
}

export const ownCloses = (shell: Pick<KataShell, "commands">, call: OwnClose, workspace: string): DoneClose[] => {
	if ("shell" in call) return shellDoneCloses(shell, call.shell.command, workspace);
	const close = mcpDoneClose(call.mcp.tool, call.mcp.input);
	return close ? [close] : [];
};

const trackedLine = (parent?: string) => `Kata: this Workflow's agents are tracked${parent ? ` under ${parent}` : ""}${parent ? "" : " (an automatic parent is made at the first agent)"}. An agent whose prompt names an open plan item works it; any other gets an item from its label under "Workflow: <name>", closed with its report when it ends. Put "Kata: untracked" on a line of its own in a prompt to leave that agent out, or a "Kata task: <title>" line to name its item yourself.`;
const localLine = `Kata: this Workflow's agents run untracked: the plan is local (Kata was unreachable when it was made), so no item can be made for an agent. A "Kata task:" line makes none either until the plan reaches Kata.`;
const offLine = `Kata: this Workflow's agents are not tracked by default (the workflowItems option is off). An agent is tracked when its prompt names one open plan item by its exact title in quotes or "task: <ref>", or has a "Kata task: <title>" line.`;
const denial = (reason: string) => `Kata refused this Workflow agent, so it did not run: ${reason} Change this agent's prompt, then run it again.`;
const capLine = (run: string, cap: number) => `Kata: Workflow run ${run} reached ${cap} plan items and child issues made for its agents; its later agents run untracked.`;
const closeHeldLine = (name: string, ref: string, children: number) => `Kata: subagent ${name} tried to close ${ref}, but ${children === 1 ? "a child issue" : `${children} child issues`} of Workflow agents that shared it ${children === 1 ? "is" : "are"} still open, so the plugin holds its close instead of running it. The plugin runs ${name}'s close of ${ref}, with its message and evidence, once ${children === 1 ? "it closes" : "they close"}, unless you block or start the item first: Kata refuses a drop while its children are open.`;
const closeHeldAgentLine = (ref: string, open: readonly string[]) => `Your close of ${ref} is held: ${open.length === 1 ? "1 child issue" : `${open.length} child issues`} of this run ${open.length === 1 ? "is" : "are"} still open as far as the plugin knows (${open.join(", ")}). The plugin will run your close as written once ${open.length === 1 ? "it closes" : "they close"}; do not close ${ref} again, and end with your report.`;
const autoCloseHeldLine = (name: string, ref: string, children: number) => `Kata: ${name}'s item ${ref} has ${children === 1 ? "a child issue" : `${children} child issues`} still open, so the plugin holds its close and runs it once ${children === 1 ? "it closes" : "they close"}, unless you block or start the item first.`;
const autoCloseStuckLine = (name: string, ref: string, open: readonly string[], flagged = true) => `Kata: ${name}'s item ${ref} stays open: ${open.join(", ")} ${open.length === 1 ? "is a child issue" : "are child issues"} no agent of its run closes, so the plugin did not close it.${flagged ? " It is flagged stuck." : ""} Close ${open.length === 1 ? "that child" : "those children"}, then close ${ref}.`;
const waitEndedLine = (label: string, names: readonly string[], status?: string) =>
	`Kata: Workflow ${label} ended${status ? ` (${status})` : ""}; ${names.join(", ")} waited on it: review its result, then mark each done with evidence, block or drop it.`;
// A failed run's tasks with a held close: no mark is asked for, and the failure is still the lead's to review.
const failedHeldCloseLine = (label: string, names: readonly string[], status: string) =>
	`Kata: Workflow ${label} ended (${status}); ${names.join(", ")} waited on it and ${names.length === 1 ? "its close is" : "their closes are"} held: review the failure.`;
// A failed run whose tasks another run still waits on: they are not the lead's to mark yet.
const failedWhileHeldLine = (label: string, names: readonly string[], status: string, others: readonly string[]) =>
	`Kata: Workflow ${label} ended (${status}); ${names.join(", ")} waited on it and still ${names.length === 1 ? "waits" : "wait"} on Workflow ${others.join(" and ")}: review the failure.`;
const agentNames = (names: readonly string[]) => names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");
const parentNamedLine = (run: string, parent: { ref: string; auto: boolean }, tracked: boolean) =>
	`Kata: ${parent.ref} is this session's plan parent and can't be delegated (an agent of Workflow run ${run} named it); ${parent.auto ? "it closes when its children close (or close it yourself)" : "it never closes by itself, so close it yourself"}. ${tracked ? "The run's agents are tracked on items of their own instead." : "Plan the work as an item and delegate that."}`;
const untrackedRunLine = (run: string, names: readonly string[]) => {
	const c = names.length;
	return `Kata: ${c} agent${c === 1 ? "" : "s"} of Workflow run ${run} ran untracked (${agentNames(names)}): ${c === 1 ? "its prompt" : "their prompts"} said "Kata: untracked", workflowItems is off, or the plan could not take an item. A Workflow agent is tracked when its prompt names an open plan item or has a "Kata task: <title>" line; with workflowItems on, any other agent gets an item from its label.`;
};
const refusedLine = (run: string, reason: string, names: readonly string[]) => {
	const c = names.length;
	return `Kata: ${c} agent${c === 1 ? "" : "s"} of Workflow run ${run} ${c === 1 ? "was" : "were"} refused and did not run (${agentNames(names)}): ${reason}`;
};
const madeLine = (run: string, count: number, phase: string) => `Kata: Workflow run ${run} added ${count} plan item${count === 1 ? "" : "s"} under phase "${phase}" from "Kata task:" lines or agent labels.`;
const childrenLine = (run: string, item: string, count: number) => `Kata: ${count} agent${count === 1 ? " of" : "s of"} Workflow run ${run} ${count === 1 ? "works" : "work"} ${item} through ${count === 1 ? "a child issue" : "child issues"} of ${count === 1 ? "its" : "their"} own, since another agent of the run holds it. ${item} closes only after its children.`;

const keys = {
	parentNamed: (run: string) => `parent-named:${run}`,
	cap: (run: string) => `marker-cap:${run}`,
	closeHeld: (ref: string, holder: string) => `close-held:${ref}:${holder}`,
	closeStuck: (ref: string, holder: string) => `run-close-stuck:${ref}:${holder}`,
};

// `run`: the run's id, as its agents carry it. A run that found no task in progress is waited on too, with no refs.
type Wait = { call: string; task?: string; run?: string; label: string; refs: string[] };
type Refusal = { run: string; name: string; reason: string };

export interface WorkflowRuns extends RunPlugin, RunEngine {
	phase(name: string): string;
	// The delegate is about to run `call`. When it is its own done close of its issue and the records show open issues of agents that shared the item, the close is held, not run.
	// The line to tell the agent in place of running the close, or undefined when nothing is held. No Kata call decides it.
	holdOwnClose(id: string, call: OwnClose, within?: Job): string | undefined;
	// What a Workflow call owes the lead: whether its agents are tracked. Undefined for a delegate or another session.
	advice(ctx: unknown): string | undefined;
	// A Workflow agent Kata refused: told to the lead with the run's other refusals. Returns the text the agent's spawn is denied with.
	refuse(ctx: unknown, spawn: Refusal): string;
	// The lead launched a Workflow: the tasks it has in progress and leads wait on it until it ends.
	waitOn(ctx: unknown, run: { call: string; task?: string; run?: string; label: string }): void;
	// A Workflow ended, named by its call's or its task's id: the lines telling the lead to review and naming the held closes it left stalled, or undefined when there are none.
	waitEnded(ctx: unknown, id: string, status?: string): string | undefined;
	// No Workflow is running any more: every wait ends, and its line waits for the lead's next result.
	waitsEnded(ctx: unknown): void;
}

export function createWorkflowRuns(options: { trackItems(): boolean; toolGone?(): boolean }): WorkflowRuns {
	let p: RunPorts | undefined;
	const ports = (): RunPorts => p!;
	// Waits and refused spawns are the lead session's: kept by its id, so a rebind to another session leaves them.
	const waits = new Map<string, Wait[]>();
	const refused = new Map<string, Refusal[]>();
	const own = <T>(map: Map<string, T[]>, session: string | undefined): T[] => {
		const id = session ?? "";
		let list = map.get(id);
		if (!list) map.set(id, list = []);
		return list;
	};
	const isLead = (ctx: unknown) => ports().isLead(ctx);
	// Those of `refs` still open and the lead's, with the name a line gives each.
	const stillLed = (refs: readonly string[]) => refs.flatMap(ref => {
		const task = ports().plan.current().tasks.find(t => t.ref === ref && OPEN.has(t.status) && ports().plan.leads(t));
		// The plan's ref of a ticket action is an internal id: the lead knows it by its ticket and row text.
		// `held`: the ref a held close of it is kept under.
		return task ? [{ ref, held: task.ticket ?? ref, name: task.ticket ? refAndRow(task) : ref }] : [];
	});
	const lead = () => ports().sessionId();
	const records = () => ports().store.records().filter(r => r.leadSessionId === lead());
	// A held close waits for good once every agent of its children's runs has settled, a child is still open and no unfinished record of the session holds any open child: every child the hold's last review read as open, the agents' and any other, and those runs.
	// A Workflow whose run id is unknown may be one of those runs.
	const stall = (ref: string): { children: string[]; runs: Set<string | undefined> } | undefined => {
		const open = ports().held.openAt(ref);
		if (!open?.length) return undefined;
		const all = records();
		const left = all.filter(o => o.pluginIssue?.kind === "child" && o.pluginIssue.ref && open.some(child => sameRef(child, o.pluginIssue!.ref!)));
		const runs = new Set(left.map(o => o.run));
		if (!left.length || own(waits, lead()).some(w => w.run === undefined || runs.has(w.run))) return undefined;
		if (all.some(o => runs.has(o.run) && !FINAL.has(o.state))) return undefined;
		const holders = [...ports().holders().keys()];
		if (open.some(child => holders.some(ref => sameRef(ref, child)))) return undefined;
		return { children: [...open], runs };
	};
	// The lines for the held closes a run that just ended left stalled: those of its own children, and those of items that waited on it.
	const stalledLines = (wait: Wait) => {
		const waitedOn = new Set(stillLed(wait.refs).map(t => t.held));
		return ports().held.entries().flatMap(([ref]) => {
			const found = stall(ref);
			return found && (wait.run === undefined || found.runs.has(wait.run) || waitedOn.has(ref)) ? [{ ref, line: stalledHoldLine(wait.label, ref, found.children, !options.toolGone?.()) }] : [];
		});
	};

	// The run's items made so far; with `due`, also those still to be made for agents other than it, which its agent comes after.
	const itemsOfRun = (r: DelegateRecord, due: boolean) => ports().store.records(r.leadSessionId).filter(o => o.leadSessionId === r.leadSessionId && o.run === r.run && (o.madeItem || o.pluginIssue?.ref || (due && o !== r && o.itemDue))).length;
	function capped(r: DelegateRecord): boolean {
		// An agent whose item is due was counted when it started; any other comes after all of those.
		if (!r.run || itemsOfRun(r, !r.itemDue) < LIMITS.workflowItemsPerRun) return false;
		ports().notices.tell(keys.cap(r.run), capLine(r.run, LIMITS.workflowItemsPerRun), r.leadSessionId);
		return true;
	}

	const childArgs = (r: DelegateRecord, issue: NonNullable<DelegateRecord["pluginIssue"]>, workspace: string) => ({
		parent: issue.shares!, workspace, title: clip(`${nameOf(r)}: ${issue.title}`, TITLE_MAX), key: issue.key, meta: ports().identity(r),
		body: `Work of ${nameOf(r)}, an agent of the Workflow run ${r.run} that shares ${issue.shares} with the agent that holds it. ${issue.shares} closes only after its children.`,
	});

	// Closes the issue of an agent that did no work as wontfix. The issue is the agent's own (its teammate), or no one's after a failed assignment.
	const dropMessage = (r: DelegateRecord, ref: string) => {
		const issue = r.pluginIssue;
		const why = r.ranTool ? "ran without this issue, its assignment having failed" : "ended before it ran a tool";
		const what = issue?.kind === "child" ? `this issue, made under ${issue.shares} for its work,` : `its item ${ref}`;
		return `${nameOf(r)}, an agent of the Workflow run ${r.run}, ${why}, so ${what} was dropped with no work done under it. Nothing was changed.`;
	};
	async function dropIssue(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue) {
		if (issue.status !== "open") return;
		await ports().kata.run(job, ["close", ref, "--wontfix", "--if-match", String(issue.revision), "--message", dropMessage(r, ref)], cwd);
	}

	// A create the plugin sent but never saw answered: Kata may hold the issue. Replaying the keyed create names it; it is then closed as dropped.
	// An issue Kata no longer holds (its key answered as deleted, or the issue gone) leaves nothing to drop.
	async function dropOrphan(job: Job, r: DelegateRecord, cwd: string) {
		const issue = r.pluginIssue!;
		let ref = issue.ref;
		// The ref is kept only once the drop is done: a failed show or close replays the create again, and a record with a ref and no drop would skip this.
		if (!ref) {
			if (issue.kind === "item") ref = (await ports().plan.append(job, { title: issue.title, phase: issue.phase, key: issue.key, distinct: true, meta: ports().identity(r) })).ref;
			else {
				// A replay naming a parent Kata no longer has (`issue_not_found`) fails before Kata looks up the key, and a deleted item leaves its child open:
				// the same keyed create without the parent is answered with the original issue (adopted), or finds none when the child is gone too.
				// A key Kata never saw makes a parentless issue here, which is closed as dropped like any other.
				const made = await ports().plan.appendChild(job, childArgs(r, issue, cwd)).catch(error => {
					if (!isKataCode(error, "issue_not_found")) throw error;
					return ports().plan.appendChild(job, { ...childArgs(r, issue, cwd), withoutParent: true });
				});
				if ("ref" in made) ref = made.ref;
			}
		}
		if (ref) {
			const shown = await ports().kata.show(job, ref, cwd).then(v => v.issue, e => { if (isKataCode(e, "issue_not_found")) return undefined; throw e; });
			if (shown) await dropIssue(job, r, ref, cwd, shown);
		}
		r.pluginIssue = undefined;
		ports().save(job, r);
	}

	// The item of an agent that did no work: closed as wontfix, so it does not become the lead's next task, and the record forgets it, so a resumed agent goes on untracked.
	// A close held for open children lands through the drain.
	async function dropItem(job: Job, r: DelegateRecord, ref: string, cwd: string, issue: KataIssue) {
		if (issue.status === "open" && await closeOrHold(job, r, ref, cwd, ["close", ref, "--wontfix", "--if-match", String(issue.revision), "--message", dropMessage(r, ref)])) await ports().returnAfterClose(job, r, ref, cwd);
		r.pluginIssue = r.ref = r.planRef = r.binding = undefined;
		r.ticket = false;
	}


	// The plugin's close of an agent's item. Kata closes an item only after its children, and its sibling throttle may refuse a close: either way the close is held as an agent's own held close is,
	// and lands through the drain (which probes a throttled ref with `--dry` and backs off), while the item is handed back so it does not stay marked as the agent's.
	// True when the close ran now. `teammate`: the agent whose work the close records, now or when held; absent, the lead's.
	async function closeOrHold(job: Job, r: DelegateRecord, ref: string, cwd: string, args: string[], teammate?: string): Promise<boolean> {
		const { kata, held } = ports();
		const view = await kata.show(job, ref, cwd);
		const open = openChildren(view, ref);
		const stranded = held.stranded(view, ref, r.run);
		if (!open.length) {
			try { await ports().guard.close(job, teammate ? [...args, "--teammate", teammate] : args, cwd); return true; }
			catch (error) { if (!isKataCode(error, "parent_has_open_children") && !isKataCode(error, "sibling_throttle")) throw error; }
		} else if (stranded.length) {
			// A child no agent of the run closes would hold the close for good: the item is left open, flagged and handed back, and the lead is told once.
			const { issue } = view;
			const flagged = await ports().flag(job, r, ref, cwd, issue, "stuck", strandedAttention(nameOf(r), stranded));
			ports().notices.tell(keys.closeStuck(ref, r.id), autoCloseStuckLine(nameOf(r), ref, stranded, flagged), r.leadSessionId);
			await ports().handBack(job, r, ref, cwd, true, false);
			return false;
		}
		const content = view.issue.content_revision;
		held.hold(ref, cwd, { args, holder: r.id, teammate, run: r.run, mark: { ...ports().assignedMark(r), ...(content === undefined ? {} : { content }) } });
		ports().persist(job);
		if (open.length) ports().notices.tell(keys.closeHeld(ref, r.id), autoCloseHeldLine(nameOf(r), ref, open.length), r.leadSessionId);
		await ports().handBack(job, r, ref, cwd, true, true);
		return false;
	}

	// The exit of an agent whose item the plugin made from its label, which the agent knows nothing of: a finished agent's report is posted and the item closed as done
	// (the plugin cannot verify the work, so the evidence says where it was done); one that failed or was stopped after working has its report posted and the item
	// handed back blocked and flagged stuck, the reason in the flag's message. Every step can run again after a failure: Kata takes a repeated post and close once.
	async function settleItem(job: Job, r: DelegateRecord, ref: string, cwd: string, shown: KataShow, exited: DelegateOutcome) {
		const { kata } = ports();
		const name = nameOf(r);
		await ports().postReport(job, r, ref, cwd, shown, exited);
		// The finding is this item's close, which the lead sees in the plan: no line per agent.
		if (r.finding) r.finding.told = true;
		const view = await kata.show(job, ref, cwd), { issue } = view;
		if (exited === "completed") {
			const run = r.run ?? "", where = `${r.name ? `Workflow agent ${name}` : name}, run ${run}`;
			if (issue.status === "open") {
				// An agent that answered nothing (one that returns a schema, say) leaves a report only if it commented itself.
				const reported = !!r.report || (view.comments ?? []).some(c => !!r.teammate && c.teammate === r.teammate);
				const left = reported ? "its report is on this issue" : "no report or comment of its was found on this issue";
				const who = r.name ? `${name}, agent ${r.runAgent ?? "?"}` : name;
				const closed = await closeOrHold(job, r, ref, cwd, doneCloseArgs(ref, issue.revision, `${who} of the Workflow run ${run}, finished; ${left}. The plugin closed it for the agent.`, [`external:${where}`], { key: `${ports().namespace}-autoclose:${r.leadSessionId}:${r.id}` }), r.teammate);
				if (closed) await ports().returnAfterClose(job, r, ref, cwd);
			} else await ports().returnAfterClose(job, r, ref, cwd);
			r.state = "settled"; ports().save(job, r);
			return;
		}
		const reason = r.failure?.reason;
		const said = exited === "failed" ? failedRunAttention(name, reason ?? "no reason given") : r.lostExit || exited === "ended" ? endedRunAttention(name) : stoppedRunAttention(name, reason);
		await ports().flag(job, r, ref, cwd, issue, "stuck", said);
		await ports().handBack(job, r, ref, cwd, true, false, "blocked");
		// An assignment that never landed leaves no delegate marks for the hand back to write over: the status is written directly.
		const now = (await kata.show(job, ref, cwd)).issue;
		if (now.status === "open" && now.metadata?.[META.status] !== "blocked") await kata.run(job, ["meta", "set", ref, META.status, "blocked", "--if-match", String(now.revision)], cwd);
		r.state = "handed-back"; ports().save(job, r);
	}

	const madeBy = (r: DelegateRecord): { phase: string; flag: { told?: true } } | undefined =>
		r.madeItem ? { phase: r.madeItem.phase, flag: r.madeItem } : r.pluginIssue?.kind === "item" && r.pluginIssue.ref ? { phase: r.pluginIssue.phase ?? "", flag: r.pluginIssue } : undefined;

	// The line that holds `close`, one of the agent's own done closes, while agents that share its item have issues open: the plugin runs it as written once Kata reports them closed.
	function holdClose(id: string, close: DoneClose, within: Job): string | undefined {
		const { store } = ports();
		// A child still being made (its record names the item, no issue yet) is open too, until its agent is done.
		const openOf = (item: string) => store.records().flatMap(o => {
			const child = o.pluginIssue;
			if (child?.kind !== "child" || child.closed || !child.shares || !sameRef(child.shares, item)) return [];
			return child.ref || (!o.exited && !FINAL.has(o.state) && o.state !== "untracked") ? [child.ref ?? `${nameOf(o)}'s, being made`] : [];
		});
		const r = store.get(id), ref = r && (r.ref ?? r.planRef);
		if (!r || !ref || !r.binding || r.state !== "assigned" || r.pluginIssue?.kind === "child" || !sameRef(ref, close.ref)) return undefined;
		const open = openOf(ref);
		if (!open.length) return undefined;
		const workspace = r.binding.workspace;
		// The item as this agent's assignment wrote it: any change made to it since the assignment (before or after this deny) moves the item off it, and the close is dropped.
		const mark = ports().assignedMark(r);
		void ports().serial(async job => {
			// The text the close was made on; a read that fails leaves the hold without that check.
			const content = await ports().kata.show(job, ref, workspace).then(shown => shown.issue.content_revision, ports().debug);
			ports().held.hold(ref, workspace, { args: close.args, holder: r.id, teammate: r.teammate, run: r.run, mark: { ...mark, ...(typeof content === "number" ? { content } : {}) } });
			ports().persist(job);
			ports().notices.tell(keys.closeHeld(ref, r.id), closeHeldLine(nameOf(r), ref, open.length), r.leadSessionId);
		}, within).catch(ports().debug);
		return closeHeldAgentLine(ref, open);
	}
	const plugin: WorkflowRuns = {
		attach(given) {
			if (p) throw new Error("The Workflow runs plug-in is attached to the lead's core once.");
			p = given;
		},
		phase: name => `${RUN_PHASE_PREFIX}${name}`,
		owns: phase => phase.startsWith(RUN_PHASE_PREFIX),

		claims(r) {
			if (r.run === undefined) return undefined;
			return !options.trackItems() || untrackedMarker(r.text) ? "skip" : "make";
		},
		identityKeys(namespace) {
			const k = delegateKeys(namespace);
			return [k.run, k.runAgent, k.workflowName];
		},
		identity(r) {
			const [run, runAgent, workflowName] = plugin.identityKeys(ports().namespace);
			return [[run!, r.run], [runAgent!, r.runAgent === undefined ? undefined : String(r.runAgent)], [workflowName!, r.workflowName]];
		},
		share(r, item, title) {
			r.pluginIssue = { kind: "child", shares: item, title, key: `${ports().namespace}-child:${r.leadSessionId}:${r.id}:${item}` };
		},
		capped,
		makes: r => plugin.claims(r) === "make" && !ports().plan.current().local && itemsOfRun(r, true) < LIMITS.workflowItemsPerRun,

		// The plan item of a Workflow agent that named none, made from its label under the run's phase: one per agent (a key of this spawn, never matched by title), or undefined when the agent runs untracked.
		async autoItem(job, r, src, parentMarked) {
			if (r.parent) return undefined;
			// A local plan or none: the per-run line tells the lead the agent ran untracked.
			if (src.local || !src.parent) { r.unnamed = {}; return undefined; }
			if (capped(r)) return undefined;
			const title = clip(r.name?.replace(/\s+/g, " ").trim() || nameOf({ ...r, name: undefined }), TITLE_MAX);
			const key = `${r.run}:${r.id}`;
			const owner = await ports().guard.actor(job, src.workspace, src.parent);
			// Set before the create goes out: Kata may take it while the answer is lost, and the settle then replays it under the same key.
			r.pluginIssue = { kind: "item", title, phase: r.itemPhase, key, asked: true, marked: true };
			ports().save(job, r);
			const made = await ports().plan.append(job, { title, phase: r.itemPhase, key, distinct: true, meta: ports().marks(r), owner }).catch(error => {
				// Refused for good, and no earlier try made the item (`append` looked): the agent runs untracked. Else the item may be there or
				// made later, and the record stays owed.
				if (!lastingRefusal(error)) throw error;
				ports().debug(error);
				r.pluginIssue = undefined; r.unnamed = {};
			});
			if (!made) return undefined;
			if (made.gone) { r.pluginIssue = undefined; return undefined; }
			// The plan's explicit parent is closed: the answer's ref is that parent, which the agent is not bound to.
			if (made.parentClosed) {
				r.pluginIssue = undefined; r.markerTold = true;
				ports().notices.tell(`marker-parent-closed:${made.ref}:${r.run}`, markerParentClosedLine(nameOf(r), spawnMarker(title, "label"), made.ref, made.parentClosed), r.leadSessionId);
				return undefined;
			}
			r.pluginIssue = { kind: "item", title, phase: r.itemPhase, key, ref: made.ref, marked: true };
			if (parentMarked) {
				r.parentNamed = parentMarked;
				ports().notices.tell(keys.parentNamed(r.run!), parentNamedLine(r.run!, parentMarked, true), r.leadSessionId);
			}
			return made.ref;
		},

		// The agent works a child issue of the item another agent of its run holds. Made only now, in the delegate's own start before the engine accepts the spawn, under a key of this spawn, so a retry makes no second one;
		// an agent that is then denied or ends before a tool closes it as wontfix.
		async bind(job, r, src) {
			const issue = r.pluginIssue;
			if (issue?.kind !== "child" || issue.ref) return undefined;
			// The agent that held the item when this spawn was checked may have been denied, or handed the item back, since: with no holder of its run left the spawn resolves again, as one that reserved nothing.
			if (r.run === undefined || ports().holders(r).get(issue.shares!) !== r.run) {
				if (issue.asked) await dropOrphan(job, r, src.workspace);
				r.pluginIssue = undefined; r.planRef = undefined; r.contextRefs = undefined;
				return "again";
			}
			if (capped(r)) { r.pluginIssue = undefined; r.planRef = undefined; r.state = "untracked"; return "stop"; }
			r.planRef = undefined;
			// Set before the create goes out: Kata may take it while the answer is lost, and the settle then replays it under the same key.
			issue.asked = true; ports().save(job, r);
			const made = await ports().plan.appendChild(job, childArgs(r, issue, src.workspace));
			if ("deleted" in made) throw made.deleted;
			issue.ref = made.ref;
			r.planRef = made.ref;
			r.ticket = true;
			r.contextRefs = [...new Set([issue.shares!, ...(r.contextRefs ?? [])])];
			ports().save(job, r);
			return undefined;
		},

		async replay(job, r) {
			const issue = r.pluginIssue;
			if (!issue || r.ref || r.planRef || r.state === "untracked" || !(issue.asked || (issue.kind === "child" && issue.ref))) return;
			await dropOrphan(job, r, (await ports().source(job, r)).workspace);
		},
		closed(r) { if (r.pluginIssue?.kind === "child" && r.pluginIssue.ref) r.pluginIssue.closed = true; },

		// An agent whose item the plugin made from its label is settled by the plugin, unless its prompt asked to leave the issue open; one that did nothing falls to the drop.
		// Work is a tool it ran or a report it wrote itself: the host's wording of a stop is none.
		async settle(job, r, ref, cwd, shown, exited) {
			const issue = r.pluginIssue;
			if (issue?.kind !== "item" || !issue.ref || r.leaveOpen || !(r.state === "assigned" || r.state === "failed" || r.state === "started")) return false;
			if (!(r.ranTool || r.answered || (!!r.report && !r.reportSynthetic))) return false;
			await settleItem(job, r, ref, cwd, shown, exited);
			return true;
		},
		// A child issue made for a spawn that never ran a tool holds nothing and would block its item's close: it is dropped, not rolled back; a resume of the agent then finds no child to bind
		// and goes on untracked. The item made from the agent's label holds no work either.
		async drop(job, r, ref, cwd, issue) {
			const mine = r.pluginIssue;
			if (!mine?.ref || r.followUp) return false;
			if (mine.kind === "child") { await dropIssue(job, r, ref, cwd, issue); r.pluginIssue = r.ref = r.planRef = r.binding = undefined; r.ticket = false; }
			else await dropItem(job, r, ref, cwd, issue);
			return true;
		},

		noTodo(r) {
			if (!r.itemDue && (r.pluginIssue?.kind !== "item" || !r.pluginIssue.ref)) return undefined;
			return `Subagent ${nameOf(r)}'s work is tracked by the plugin on an item of its own, so it has no todo list; report in your reply.`;
		},

		// The delegate is about to run `call`. When it is its own done close of its issue and the records show open child issues of Workflow agents that shared the item, the close is held, not run:
		// the plugin runs it as written once Kata reports the children closed. The line to tell the agent in place of running the close, or undefined when nothing is held. No Kata call decides it.
		holdOwnClose(id, call, within = NO_JOB) {
			const workspace = ports().store.get(id)?.binding?.workspace;
			if (!workspace) return undefined;
			for (const close of ownCloses(ports().shell, call, workspace)) {
				const line = holdClose(id, close, within);
				if (line) return line;
			}
			return undefined;
		},
		isChild: ref => ports().store.records().some(r => r.pluginIssue?.kind === "child" && !!r.pluginIssue.ref && sameRef(r.pluginIssue.ref, ref)),

		ownsChild(child, qualified) {
			const mine = records();
			const runs = new Set(mine.flatMap(r => r.run === undefined ? [] : [r.run]));
			const made = mine.flatMap(r => [r.madeItem?.ref, r.pluginIssue?.ref, r.ref, r.planRef].filter((x): x is string => !!x));
			if (!plugin.owns(String(child.metadata?.[META.phase] ?? ""))) return false;
			return runs.has(String(child.metadata?.[delegateKeys(ports().namespace).run] ?? "")) || made.some(m => sameRef(m, qualified));
		},

		advice(ctx) {
			if (!isLead(ctx)) return undefined;
			if (!options.trackItems()) return offLine;
			const plan = ports().plan.current();
			return plan.local ? localLine : trackedLine(plan.parent);
		},
		refuse(ctx, spawn) {
			if (isLead(ctx)) own(refused, lead()).push(spawn);
			return denial(spawn.reason);
		},

		owed(ctx) {
			if (!isLead(ctx)) return [];
			const { notices: { once }, plan, namedParent } = ports(), toldOnce = (r: DelegateRecord, flag: { told?: true }) => { if (flag.told) return false; flag.told = true; ports().store.put(r); return true; };
			const lines: string[] = [];
			const made = new Map<string, { count: number; phase: string }>();
			const children = new Map<string, { run: string; item: string; count: number }>();
			const untracked = new Map<string, string[]>();
			for (const r of records()) {
				if (r.run === undefined) continue;
				const item = madeBy(r);
				if (item && toldOnce(r, item.flag)) {
					const seen = made.get(r.run);
					const phase = plan.current().tasks.find(t => t.ref === (r.ref ?? r.planRef))?.phase || item.phase;
					if (seen) seen.count++; else made.set(r.run, { count: 1, phase });
				}
				if (r.pluginIssue?.kind === "child" && r.pluginIssue.ref && toldOnce(r, r.pluginIssue)) {
					const key = `${r.run}\0${r.pluginIssue.shares}`, seen = children.get(key);
					if (seen) seen.count++; else children.set(key, { run: r.run, item: r.pluginIssue.shares!, count: 1 });
				}
				if (r.exited && isUntracked(r) && r.unnamed && toldOnce(r, r.unnamed)) {
					// A mark of the plan parent that the plan has since moved off is no news; a run is told once, whichever of its agents exits first.
					if (r.unnamed.parent) {
						const parent = namedParent(r);
						if (parent && once(keys.parentNamed(r.run))) lines.push(parentNamedLine(r.run, parent, false));
					} else untracked.set(r.run, [...untracked.get(r.run) ?? [], nameOf(r)]);
				}
			}
			for (const [run, { count, phase }] of made) lines.push(madeLine(run, count, phase));
			for (const c of children.values()) lines.push(childrenLine(c.run, c.item, c.count));
			for (const [run, names] of untracked) lines.push(untrackedRunLine(run, names));
			const groups = new Map<string, { run: string; reason: string; names: string[] }>();
			for (const s of own(refused, lead()).splice(0)) {
				const key = `${s.run}\0${s.reason}`;
				const group = groups.get(key) ?? { run: s.run, reason: s.reason, names: [] };
				group.names.push(s.name);
				groups.set(key, group);
			}
			for (const g of groups.values()) lines.push(refusedLine(g.run, g.reason, g.names));
			return lines;
		},
		waitOn(ctx, run) {
			if (!isLead(ctx)) return;
			const refs = ports().plan.current().tasks.filter(t => t.status === "in_progress" && ports().plan.leads(t)).map(t => t.ref);
			own(waits, lead()).push({ ...run, refs });
		},
		waitEnded(ctx, id, status) {
			if (!isLead(ctx)) return undefined;
			const list = own(waits, lead());
			const at = list.findIndex(w => w.call === id || w.task === id);
			if (at < 0) return undefined;
			const [wait] = list.splice(at, 1);
			const failed = status !== undefined && status !== "completed";
			const free: string[] = [], busy: string[] = [], others = new Set<string>();
			// A task whose close is held is not the lead's to mark: a stalled one gets its own line, and one whose agents have not all settled gets none yet.
			const stalled = stalledLines(wait!);
			const led = stillLed(wait!.refs);
			const heldNames = failed ? led.filter(t => ports().held.has(t.held)).map(t => t.name) : [];
			for (const { ref, name } of led.filter(t => !ports().held.has(t.held))) {
				const holding = list.filter(w => w.refs.includes(ref));
				if (!holding.length) free.push(name);
				else if (failed) {
					busy.push(name);
					// Two runs of one script share a label: the task or call id tells them apart.
					for (const w of holding) others.add(w.label === wait!.label ? `${w.label} (${w.task ?? w.call})` : w.label);
				}
			}
			const lines = [
				...(free.length ? [waitEndedLine(wait!.label, free, status)] : []),
				...(busy.length ? [failedWhileHeldLine(wait!.label, busy, status!, [...others])] : []),
				...(heldNames.length ? [failedHeldCloseLine(wait!.label, heldNames, status!)] : []),
				...stalled.map(s => s.line),
			];
			return lines.join("\n") || undefined;
		},
		waitsEnded(ctx) {
			if (!isLead(ctx)) return;
			const named = new Set<string>();
			for (const w of own(waits, lead()).splice(0)) {
				const stalled = stalledLines(w).filter(s => !named.has(s.ref));
				stalled.forEach(s => named.add(s.ref));
				const tasks = stillLed(w.refs).filter(t => !named.has(t.ref) && !ports().held.has(t.held));
				tasks.forEach(t => named.add(t.ref));
				const lines = [...(tasks.length ? [waitEndedLine(w.label, tasks.map(t => t.name))] : []), ...stalled.map(s => s.line)];
				if (lines.length) ports().notices.tell(`wait-ended:${w.call}`, lines.join("\n"), lead());
			}
		},
		stalled: ref => stall(ref)?.children ?? [],
		waitLabel: ref => own(waits, lead()).find(w => w.refs.includes(ref))?.label,
		waited: () => new Set(own(waits, lead()).flatMap(w => w.refs)),
	};
	return plugin;
}
