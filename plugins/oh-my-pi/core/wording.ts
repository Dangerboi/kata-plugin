// Generated from core/wording.ts; edit there.
import type { Kept } from "./engine-state";
import type { StepsAdded, StepsTicked, TickRefusal } from "./checklist";
import { clip, docbankClash, EVIDENCE, heldMessage, NEEDS_REVIEW, PROOF_MIN, waitedPrs, WONTFIX_MIN, type Change, type Plan, type Step, type Successor, type Task } from "./model";
import { LEAVE_OPEN, REMAINING_LEAVES_OPEN } from "./delegate-text";
import { type Status } from "./status";
import { LIMITS } from "./limits";
import { projectOf, shellRef, shortIdOf, ticketAction } from "./refs";
import { quoteIfNeeded } from "./shell-lex";
// What the model is told of Kata's evidence: the `<kind>:<value>` forms of the types it supplies, and the close flags that take them,
// the test form first, the rest as alternatives, the limited ones last.
const EVIDENCE_FORMS = EVIDENCE.filter(e => e.hint).map(e => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
const TEST_FLAG = "--test '<command>'";
const CLOSE_EVIDENCE_FLAGS = (() => {
	const others = EVIDENCE.filter(e => e.flag && e.kind !== "test");
	const flags = [...others.filter(e => !e.note), ...others.filter(e => e.note)].map(e => e.note ? `${e.flag} for ${e.note}` : e.flag!);
	return `${TEST_FLAG} (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
})();

const NO_TEST_EVIDENCE = "--evidence external:<where the work was done> or --reviewed <path>";
const NO_TEST_FLAGS = `${NO_TEST_EVIDENCE} (--test '<command>' only for a command you ran)`;

// The words every host's model reads about the todo tool and the Kata rules behind it: the tool wording, the shared rule
// sentences, the `todo` tool's description and parameters, and the rules a native host's prompt carries.

// How a host's todo tool is named and used, in the advice its model reads: every message of the core names the host's own tool.
// Every field is the host's to word; `OWN_LIST_WORDING` holds the three that hosts with a list of their own share.
export interface ToolWording {
	tool: string;
	// Sentences: how to load the plan again, how to make one, and the same as the step a call skipped.
	refresh: string;
	plan: string;
	planFirst: string;
	leftOut: string;
	// Clauses: how to repeat a refused call as a takeover, how to take a held task over before delegating it, and how to plan
	// work as child issues of `ticket`.
	retryTakeover: string;
	takeOverFirst: string;
	// A clause: how a spawn whose item is held gets one of its own, when the host's delegates can (a `Kata task:` line makes the item); absent when they cannot.
	ownItem?: string;
	planUnder(ticket: string): string;
	// What the host calls its own todo list in the notes and comments the core writes when it mirrors that list.
	list: string;
	// Whether the host feeds the agent's own `kata claim` to the plugin: its `parent-unowned` line then tells the agent to claim the parent.
	feedsClaims: boolean;
	// How the agent binds an issue as the plan parent (a clause that follows "with"); absent when no way of its own does.
	bind?(ref: string): string;
	// How the agent makes the plan in the Kata project of `folder`, another repo's (a clause that follows "To plan there,").
	planIn(folder: string): string;
	// The sentences of the core's refusals, notices and reminder that name the tool's own ops (`todo drop`, `todo append`, `todo done`) as the next step.
	advice: ToolAdvice;
	// What opens the plan section, where it is not the tool's own line.
	planHead?: string;
	// The rules the host's prompt carries for its own list (`listRules`), for the lead or a delegate; "" for a host whose tool description carries them.
	// `leaveOpen`: the issue the delegate was assigned is its lead's to close.
	todoRules(lead: boolean, leaveOpen?: boolean): string;
}

export interface ToolAdvice {
	// A refused list that leaves out open tasks the host's list held, and ones it never held.
	dropFirst: string;
	appendFirst: string;
	// The end of a refused done that names issues still open.
	doneAgain: string;
	// A ticket item the mirror could not track.
	unresolved: string;
	// The stop-time reminder's two instruction lines.
	reminderNext: string;
	// The reminder's line about a ticket item: its action is finished, its ticket left for review.
	reminderTicket: string;
	reminderStop: string;
	// A host whose list marks a step done with the issue left open: what a regular step may do once its PR awaits review or merge.
	// The close-first refusal says it, and the stop reminder says it on a step that has a PR URL but is not waiting yet.
	prException?(ref: string): string;
	// The sentence that closes a merged parked task Kata refuses to close without a confirmed claim (the PR sweep's line); absent: `mergedConfirmedAdvice`.
	mergedConfirmed?(ref: string, urls: readonly string[], name: string): string;
	// The reminder's hint on a regular step that has a PR URL but is not completed yet.
	prUrlSaved?: string;
	// What the reminder calls the open items, as in "Open Kata <tasks> under <parent>".
	tasks: string;
	// What a failed close or comment waits for, as in "retries it on the next <call>".
	nextCall: string;
	// Set by a host whose plugin reads only this parameter of a spawn (Codex): the lines about what a spawn named say it, not a `Kata task:` line or the task text.
	spawnName?: string;
	// A host that shows dropped items and refuses a list that leaves an open one out: how to drop a reopened one again (a clause). Absent: remove it.
	dropAgain?: string;
}

export const TODO_ADVICE: ToolAdvice = {
	dropFirst: "Call todo drop for them first, in an earlier call, then init again; or keep them in the list.",
	appendFirst: "Keep them in the list; or call todo append for them and then todo drop, in earlier calls, then init again.",
	doneAgain: "Then call todo done again.",
	unresolved: "Fix it with todo rm and append (name an open ticket of yours), or drop the ref to make it a plan task.",
	reminderNext: "Continue, or update the plan: done with evidence, block with a reason when waiting, or drop with a reason.",
	reminderTicket: "Ticket action: finish that action only and leave its ticket for review. done on a ticket's last item closes it, so block that one until the work is reviewed and merged.",
	reminderStop: "If the user asked you to stop or pause, block the remaining tasks with that reason and stop.",
	tasks: "todo tasks",
	nextCall: "todo call",
};

export const handBackQuestionComment = (asked: string) => `The flag this handed-back item carried before the lead took it up: ${asked}`;
// The `prException` of a list whose items carry no proof (see `ToolAdvice`). `item`: its name for one; `tick`: how it marks one done.
export const prException = (item: string, tick: string) => (ref: string) => `Exception: for a regular ${item} where only review or merge remains, first run \`kata meta set ${shellRef(ref)} work.pr_url <url>\` for its PR, then ${tick}; its issue stays open until the PR merges.`;

// The clause a host whose delegates read a `Kata task: <title>` line in the spawn text gives a spawn whose item is held.
const OWN_ITEM = `give this work its own item with a "Kata task: <title>" line, with a title no item has and with no issue ref in it, in place of any "task:" line`;

// What the hosts with a list of their own (no ops) word the same way: a spawn's `Kata task:` line, the agent's `kata claim` read as the plan parent,
// and child issues made with `kata create`. A host overrides what its own tool changes, and gives the rest of `ToolWording`.
export const OWN_LIST_WORDING: Pick<ToolWording, "ownItem" | "feedsClaims" | "planUnder"> = {
	ownItem: OWN_ITEM,
	feedsClaims: true,
	// The plan already has its parent when this is read, and a parent never changes: work several items share is split into child issues of the ticket.
	planUnder: ticket => `create each one with kata create --parent ${shellRef(ticket)}`,
};

// The `todo` tool of pi, which takes ops. (omp's own tool takes ops too, but not all of these, and has no takeover or ref parameter: see NATIVE_WORDING.)
export const TODO_WORDING: ToolWording = {
	tool: "todo",
	refresh: "Use todo op=view to refresh.",
	plan: "Use todo op=init.",
	planFirst: "Call todo op=init first.",
	leftOut: "To replace them, call init again with replace: true.",
	retryTakeover: "repeat the call with takeover: true",
	takeOverFirst: "todo start with takeover: true",
	ownItem: OWN_ITEM,
	list: "the todo list",
	feedsClaims: true,
	planUnder: ticket => `todo init with ref ${ticket}`,
	bind: ref => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${shellRef(ref)}\``,
	planIn: folder => `call todo op=init with workspace: "${folder}" (replace: true closes this plan's open tasks as replaced)`,
	advice: TODO_ADVICE,
	todoRules: () => "",
};

// The words of the reminder and the plan section while the host has lost the `todo` tool: the plan is finished with the kata CLI.
export const TOOL_GONE_WORDING: ToolWording = {
	...TODO_WORDING,
	refresh: "Use kata show <ref> to refresh.",
	plan: "Use kata create.",
	bind: undefined,
	planHead: "The plan is backed by Kata; finish it with kata close and kata comment.",
	advice: {
		...TODO_ADVICE,
		reminderNext: "Continue, or use the kata CLI: kata close with evidence when done (--wontfix to drop), kata comment to record a wait.",
		reminderTicket: "Ticket action: finish that action only and leave its ticket for review. Record it with kata comment; kata close the ticket only once the work is reviewed and merged.",
		reminderStop: "If the user asked you to stop or pause, record that reason on the remaining tasks with kata comment and stop.",
		tasks: "tasks",
	},
};

// omp's own todo tool, whose list is mirrored into Kata. It has no `replace`, `takeover` or `ref` parameter: a held task is taken over by
// the user's `/todo takeover`, and the plan parent is set by `kata claim` or `/todo ref`.
export const NATIVE_WORDING: ToolWording = {
	...TODO_WORDING,
	leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
	retryTakeover: "ask the user to run /todo takeover with the task's text",
	takeOverFirst: "ask the user to run /todo takeover with the task's text",
	planUnder: OWN_LIST_WORDING.planUnder,
	list: "omp's todo list",
	bind: ref => `the bare \`kata claim ${shellRef(ref)}\` or the user's \`/todo ref ${ref}\``,
	// The user's `/todo workspace` moves only a plan that has had no task yet, as `/todo ref` binds only the session's first plan.
	planIn: folder => `start the next session in ${folder}, or before a session's first plan ask the user to run /todo workspace ${folder}`,
	todoRules: (lead, leaveOpen) => listRules({
		list: "todo list", item: "task", done: "done", tick: "call todo done",
		hold: "leave the task and its issue open", holdNote: lead => lead ? " With work.pr_url set, todo done is accepted and the task stays open until the PR merges; close it then." : "",
		drop: "todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.",
		sessionTitle: "With no parent named, the plugin makes one titled after the session's name (`Todo plan: <phases>` when it has none): make one by hand only when the work needs a body or must sit under an existing issue.",
		parent: `before the first init, run \`kata claim <ref>\` (${CLAIM_SHAPE}) or ask the user to run \`/todo ref <ref>\` for`,
		delegate: () => RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" }),
		clearDelegated: "Once a delegate has closed its issue, run todo done on its task to clear it from omp's list; the plan shows it done.",
	}, lead, leaveOpen),
};

// What every host's tool description says the same way; each host's description puts the rest in the words of its own tool.
// A description holds only what the tool itself needs and no refusal or result line says at the moment it matters: the general Kata
// rules are Kata's contract (`RULES.contract` points at it), which the session gets from Kata's hook or from the plugin.
// The functions take the host's words: what an item is called, how its work is held, what a spawn's text is called.
export const RULES = {
	summary: "Track multi-step work as a todo list stored in Kata.",
	// A Docbank file is not in `EVIDENCE`: omp's close command (`closeCommand`) runs Kata's own close, which takes no `docbank:` value; the plugin's `done` links it first.
	evidence: `${EVIDENCE_FORMS}, docbank:<node-id|/path/inside/Docbank>`,
	proof: `a \`message\` of ${PROOF_MIN}+ characters: what changed and how it was verified`,
	// Who does not get a done: `hold` is what the host's agent does with the item instead.
	hold: (hold: string) => `Unverified work, an open PR, or a wait on someone or something: ${hold}.`,
	// `named`: how the host's agent names the issue its plan serves.
	parent: (named: string) => `${named} the Kata issue the plan serves (search for it first). KATA_REF, if set, wins; else the session's parent or a new one.`,
	// The one rule that settles the tool against the contract, which tells an agent to create, claim and close by hand. `by` says what does it for `item`,
	// `never` which commands the agent leaves alone; `quickstart` whether to name the command that prints the contract (omp's prompt carries the contract or a stub that does).
	contract: (item: string, by = "The tool creates, claims and closes its issues", never = "`kata create`, `kata claim` or `kata close`", quickstart = true) => `${by}: never run ${never} for ${item}, despite the Kata contract. Everything else in Kata follows the contract${quickstart ? "; with none in your prompt, read it with `kata quickstart --format contract`" : ""}.`,
	// `last`: how the host's agent finishes an item.
	ticketItem: (last: string) => `Ticket item: always start it with \`<project>#<short_id>: <action>\`; a bare id is plain text. ${last} on a ticket's last open item closes the ticket.`,
	// `list` is what the host calls its plan, `where` the text a delegate gets, `title` what names an item, `agent` what the host calls its delegates.
	delegate: (host: { list: string; where: string; title: string; agent: string }) => `Delegate: put the work in the ${host.list} and name its item in ${host.where} by its exact ${host.title} in quotes or its ref, else the ${host.agent} is untracked. A bound ${host.agent} closes its own issue unless ${host.where} says "${LEAVE_OPEN}"; it leaves a ticket for you to close.`,
	refusal: "A refusal says what to do next: follow it.",
	// `hold` is what the host's agent does with the work while its PR is open.
	openPr: (hold: string) => `An unmerged PR is not evidence: ${hold}; run \`kata meta set <ref> work.pr_url <url>\` yourself.`,
	// The same for a host whose tool has `block`: the plugin records the PR and closes the task once a later session start finds it merged.
	openPrBlock: (hold: string) => `A PR that is not merged yet is not evidence: ${hold}, with \`evidence: ["pr:<url>"]\` (one entry per PR); the plugin records it and closes the task once a resumed session finds the PR merged.`,
	// `how` follows the clause: a host whose tool has no `takeover` parameter gives "" and names the user's command in `repeat`.
	takeover: (repeat: string, how = " with `takeover: true`") => `If that session crashed or was killed (or the user says so), ${repeat}${how}; never take over work another session may still be doing.`,
	// When a ticket item's ticket is closed: the prompt rule, the lead's own ticket-done line and the native-done note all say it this way (a subagent's ticket-done line says it in fewer words).
	ticketClose: "once its work is reviewed and merged into the base branch",
};

const OPEN_PR_BLOCK = RULES.openPrBlock("block the task instead of marking it done");

export const TODO_PARAMS = {
	list: "phases for init",
	task: "the task's whole title or its Kata ref",
	items: "tasks for flat init or append, or step texts (tick: or IDs)",
	reason: "blocker note for block",
	ref: "existing Kata issue the plan serves (init)",
	workspace: "init: another repo's folder the work is in; the plan goes in its Kata project",
	replace: "init: replace a plan that still has open tasks (they close as wontfix, unless waiting on a PR)",
	takeover: "start/done/drop/rm/block/unblock: take over tasks a crashed or killed session started",
	message: "done: the proof; drop/rm: reason; init without ref: title for the automatic parent",
	body: "init without ref: body for the automatic parent; append of one item: body for that task",
	evidence: `required for done: ${RULES.evidence}. ${OPEN_PR_BLOCK}`,
};

export const DESCRIPTION = `${RULES.summary} Name a task by its text or ref, no generated IDs; lost it: view. init and done start the next pending plain task.
Init before work with 3+ steps or several requests, and ${RULES.parent("pass `ref` for")}
- done closes the task's issue. It needs \`evidence\` (${RULES.evidence}) and ${RULES.proof}. ${RULES.hold("block with a reason; none if delegated")}
- drop/rm close the issue as wontfix (ticket item: a comment only).
- Small steps inside a task: step and tick. Work that needs its own owner or evidence is a task.
- ${RULES.contract("a plan item")}
- ${RULES.ticketItem("done")}
- ${RULES.delegate({ list: "plan", where: "the delegate's task text", title: "title", agent: "delegate" })}
${RULES.refusal}`;

// The shared start of the `kata close --done` commands that `closeCommand` and the ticket-done line show the model.
const closeStart = (ref: string) => `kata close ${shellRef(ref)} --done --message`;
// `noTest`: the work touched only files no test exercises, so the evidence a test is not asked for comes first.
export const closeCommand = (ref: string, noTest = false) => `${closeStart(ref)} '<what changed and how it was verified, ${PROOF_MIN}+ characters>' ${noTest ? NO_TEST_FLAGS : CLOSE_EVIDENCE_FLAGS}`;
// A native host's open item as a row that names it by its Kata ref: the item's text without the ticket's ref that a ticket item starts with (the row prints that ref itself).
export const itemRow = (content: string, ref: string, ticket: boolean): { ref: string; text: string } => ({ ref, text: ticket ? ticketAction(content) : content });

// The hidden message that goes with a native host's stop-time reminder, whose own text names the open items without their refs. `ticket`: the row is a ticket item.
export function reminderRefs(rows: { ref: string; text: string; ticket: boolean }[]): string {
	const list = rows.map(r => `- ${r.ref} ${r.text}${r.ticket ? " (ticket item)" : ""}`);
	const tickets = rows.some(r => r.ticket);
	return ["<system-reminder>", "Kata refs of the open todo items:", ...list,
		`Close a task's issue by its ref (${closeCommand("<ref>")}), then call todo done.${tickets ? ` A ticket item is different: mark it done once its work is done here; its ticket stays open until the work is reviewed and merged.` : ""}`,
		"</system-reminder>"].join("\n");
}

// The line a drop or rm result adds when it closed a plan task as wontfix: the other reasons Kata has for it.
export const WONTFIX_OPTION = "Kata: closed as wontfix. For superseded or duplicate instead, put superseded-by:<ref> or duplicate-of:<ref> in `evidence` (a ref, or a plan item's text).";
// The same pointer for a drop or rm whose wontfix close Kata deferred: nothing is closed yet.
export const WONTFIX_DEFERRED_OPTION = "Kata: for superseded or duplicate instead, put superseded-by:<ref> or duplicate-of:<ref> in `evidence` and send it again (a ref, or a plan item's text).";
export const wontfixCommand = (ref: string) => `kata close ${shellRef(ref)} --wontfix --message '<${WONTFIX_MIN}+ characters>'`;

// How the model is told to run `kata claim` so the plugin reads it as the plan parent: core/shell-lex.ts `provenSegments`' rule, last in its chain or only `&&` after it, with anything before it but a `|` or `||`.
export const CLAIM_SHAPE = "last in its chain, or with only `&&` commands after it, so commands before it are fine, as in `kata show <ref> && kata claim <ref>`, but not behind a `|`, `||` or `!`, which stops the plugin from reading the claim";

// The Kata lines a todo result carries after the list: what the plugin did in Kata for the call. One kind per sentence; `ref` is the
// issue (a ticket's own ref for an item naming one), `content` the task's text.
export type ClaimWhy = "fixed" | "unread" | "folder" | "kept" | "refused" | "outage" | "pending";
export type TodoNotice =
	| { kind: "closed"; ref: string; content: string }
	// `written`: what the drop left on the ticket when the plugin set its `todo.status` to pending.
	| { kind: "ticket-open"; ref: string; content: string; written?: "claimed" | "pending" }
	| { kind: "ticket-done"; ref: string; content: string; by?: string }
	| { kind: "ticket-leave"; ref: string; content: string }
	| { kind: "closing"; ref: string; content: string; ticket: boolean }
	| { kind: "waiting"; ref: string; content: string; ticket: boolean }
	| { kind: "delayed"; ref: string; content: string }
	| { kind: "failed"; ref: string; content: string; ticket: boolean; reason: string }
	| { kind: "auto-parent"; ref: string; closed: boolean }
	// A ticket item the mirror left out of Kata: `why` it was not tracked.
	| { kind: "unresolved"; ref: string; content: string; why: "missing" | "closed" | "held" | "planned"; successor?: Successor; hint?: string }
	// A parent the plugin did not make. `claim`: whether the host's agent is told to claim it (`feedsClaims`).
	| { kind: "parent-unowned"; ref: string; claim: boolean }
	| { kind: "parent-open"; ref: string }
	// A line queued through the lead notice channel (`./lead-notices`), worded by its feature.
	| { kind: "lead"; line: string }
	// A settled delegate's finding: the handle of the comment that holds it, for the lead to pass on or read.
	| { kind: "finding"; name: string; ref: string; handle: string; outcome: "completed" | "failed" | "aborted" | "ended"; report?: true }
	// A delegate that failed before it ran a tool or answered: it left no comment, so there is no finding to name. `reason` is the host's own words, else its code.
	| { kind: "delegate-failed"; name: string; reason: string }
	// `now`: told at its spawn, while it runs, instead of after it exited.
	| { kind: "untracked"; name: string; title?: string; ref?: string; now?: true; parent?: { ref: string; auto: boolean } }
	// A plan item made by an agent's `Kata task:` line.
	| { kind: "item-made"; name: string; title: string; ref: string }
	// A delegate finished and left its issue for the lead to close. `where`: where its work is, for a job on another host.
	| { kind: "left-open"; name: string; ref: string; ticket: boolean; where?: string; unfinished?: true }
	// `itemRef`: the qualified ref a list item can name, when the claimed id is known well enough to qualify it.
	| { kind: "claim"; ref: string; itemRef?: string; parent?: string; why: ClaimWhy; reason?: string };

// Why a claim is not the plan parent, as the clause after the colon; undefined while the plugin is still looking it up or the claim is not the issue's to tell.
function claimReason(n: Extract<TodoNotice, { kind: "claim" }>): string | undefined {
	switch (n.why) {
		case "fixed": return "KATA_REF fixes it";
		case "kept": return `the plan moves to a claimed issue only once it has nothing open (then claim ${n.ref} again)`;
		case "unread": return `the plugin reads \`kata claim\` only when it runs ${CLAIM_SHAPE}`;
		case "folder": return "the plugin did not know the folder the claim ran in (a `cd` it cannot follow)";
		case "refused": return `the plugin could not adopt it: ${(n.reason ?? "Kata refused").replace(/\.+$/, "")}`;
		case "outage": return "Kata could not be reached to look the issue up";
		case "pending": return "the plugin had not finished looking it up";
	}
}

function claimLine(n: Extract<TodoNotice, { kind: "claim" }>): string {
	const head = `Kata: ${n.ref} is not the plan parent${n.parent ? `, which stays ${n.parent}` : ""}: `;
	const item = n.itemRef ? ` To work ${n.ref} here, add an item \`${n.itemRef}: <action>\`.` : "";
	const rest = n.parent ? item : ` The plan has no parent issue yet (its items name tickets); a plain task gets one the plugin makes.${item}`;
	return `${head}${claimReason(n)}.${n.why === "fixed" ? item : rest}`;
}

// The claim notice a host with no todo call in sight gets on a tool result: why the claim did not bind and how to bind it. Undefined when the host has no way to bind.
export function unboundClaimLine(n: Extract<TodoNotice, { kind: "claim" }>, wording: ToolWording): string | undefined {
	if (!wording.bind) return undefined;
	// A claim Kata or the plugin refused is not retried bare: only a bind that names the issue could change that.
	// An outage is not retried: the claim is not the plan parent, and binding it once Kata answers is the model's call.
	const fix = n.why === "refused" ? "Bind it with `todo init` and `ref` only if it is yours" : n.why === "outage" ? `Once Kata answers, bind it with ${wording.bind(n.ref)} before the first plan write, if new ${wording.advice.tasks} should go under it` : `Bind it with ${wording.bind(n.ref)}`;
	return `Kata: ${n.ref} is not the plan parent${n.parent ? `, which stays ${n.parent}` : ""}: ${claimReason(n)}. ${fix}.`;
}

// The line for a successful claim of `claimed` that the plan does not move to: `kept` what keeps it under `parent`, and the way on.
export const keptClaimLine = (claimed: string, parent: string, w: ToolWording, kept: Kept = {}) =>
	`Kata: claimed ${claimed}. ${kept.closed ? `The plan stays under ${parent}, which is closed, so no new ${w.advice.tasks} are created there` : `This session still adds ${w.advice.tasks} under ${parent}`}${kept.why ? `: ${kept.why}` : ""}. ${kept.next ? `${kept.next}, then claim` : "Once the plan has nothing open, claim"} ${claimed} again: ${w.tool} then adds new ${w.advice.tasks} there.`;

// The line for a claim the plan moved to, from `from`.
export const movedClaimLine = (claimed: string, from: string | undefined, w: ToolWording) =>
	`Kata: claimed ${claimed}. ${from ? `The plan under ${from}` : "The plan"} had nothing open, so it moved: new ${w.advice.tasks} go under ${claimed}.`;

// The line for a claim of an issue a finished plan would move to and may not take.
export const unmovedClaimLine = (claimed: string, parent: string | undefined, reason: string) => `Kata: claimed ${claimed}. ${parent ? `The plan stays under ${parent}` : "The plan does not move there"}: ${reason.replace(/\.+$/, "")}.`;

// The line for a claim with a ttl (`--ttl`, MCP `ttl_seconds`) whose expiry the plugin removed, so the claim no longer lapses.
export const expiryDroppedLine = (ref: string) => `Kata: the plugin removed the ttl expiry of your claim on ${ref}, so it does not lapse; release it with \`kata unassign ${shellRef(ref)}\`.`;

// The same for a claim made while KATA_REF fixes the plan parent.
export const fixedClaimLine = (claimed: string, parent: string, w: ToolWording) =>
	`Kata: claimed ${claimed}, but KATA_REF fixes the plan parent to ${parent}. Set KATA_REF to ${claimed} (or unset it and claim ${claimed}) in a new session before the first ${w.tool} to put new ${w.advice.tasks} there.`;

export const LOOKALIKES_NAMED = 3;
const LOOKALIKE_TITLE_MAX = 80;
const shortened = (text: string) => text.length > LOOKALIKE_TITLE_MAX ? `${clip(text, LOOKALIKE_TITLE_MAX - 1)}…` : text;
// Titles are untrusted text: whitespace collapsed, capped and markup-escaped.
const quotedTitle = (title: string) => `"${escapeMarkup(shortened(title.replace(/\s+/g, " ").trim()))}"`;
const namedIssues = (issues: { ref: string; title: string }[]) => issues.slice(0, LOOKALIKES_NAMED).map(a => `${a.ref} (${quotedTitle(a.title)})`).join(", ");
// An issue Kata found alike a new one.
export type Lookalike = { ref: string; title: string; status: "open" | "closed" };
// The line for a new plan task, or `kind`, that repeats issues outside the plan: open ones, and closed ones of the same title.
export function lookalikeLine(made: { ref: string; content: string }, alike: Lookalike[], kind = "new task"): string {
	const open = alike.filter(a => a.status === "open"), closed = alike.filter(a => a.status === "closed");
	const subject = `Kata: ${kind} ${made.ref} (${quotedTitle(made.content)})`;
	const ended = `closed issue${closed.length > 1 ? "s" : ""} ${namedIssues(closed)}`;
	if (!open.length) return `${subject} has the title of ${ended}; read it for earlier work.`;
	const line = `${subject} looks like open issue${open.length > 1 ? "s" : ""} ${namedIssues(open)}; if it is the same work, name that issue as a ticket item (\`${open[0].ref}: <action>\`) instead.`;
	return closed.length ? `${line} Same title as ${ended}.` : line;
}
// The line for the open sub-issues of a plan parent that are no plan items.
export function openSubissuesLine(parent: string, open: { ref: string; title: string }[]): string {
	const more = open.length - LOOKALIKES_NAMED;
	return `Kata: open sub-issues of ${parent} outside the plan: ${namedIssues(open)}${more > 0 ? `, and ${more} more` : ""}. To work one, name it as a ticket item (\`${open[0].ref}: <action>\`).`;
}

// The line of a native host's todo result whose mirror pass had not answered by the wait's end, for a list that adds a task.
export const REFS_PENDING = "Kata: refs not assigned yet; they come with the next prompt.";

// What the shell route adds to a delegate's Kata command. An agent that sees them in a call of its own (omp keeps the rewritten call in the
// history; dsh and Claude Code's auto mode have it type the command itself) otherwise reads them as its own breach of "no --as or KATA_AUTHOR".
const PLUGIN_ADDS = "The plugin sets KATA_AUTHOR, the KATA_*TRANSCRIPT* variables, --teammate, --workspace, --project and --for on your Kata commands as needed";
export const REWRITTEN_NOTE = `Kata: this command was rewritten before it ran. ${PLUGIN_ADDS}; you did not set those.`;
export const PLUGIN_SETS = `${PLUGIN_ADDS}.`;

// The lead's line when it, or one of its delegates, writes in a folder whose `.kata.toml` names another project than the plan's: once per project and plan.
export const workFolderLine = (project: string, folder: string, planProject: string, w: ToolWording) =>
	`Kata: this work is in ${project} (${folder}); the plan is in ${planProject}. To plan there, ${w.planIn(folder)}.`;

// The lead's line when a tracked delegate works in a folder of another project than its issue's: once per plan parent and project. The plugin changes nothing.
export const delegateFolderLine = (name: string, folder: string, project: string, ref: string, parent: string) =>
	`Kata: ${name} works in ${folder}, in project ${project}, and its issue ${ref} is in ${projectOf(ref)}. To track it in ${project}, run \`kata create --project ${shellRef(project)} --parent ${shellRef(parent)} --body "Part of plan ${parent}: <what it is for>" "<title>"\` (without --parent if Kata refuses the link, 409 federated_read_only, link_server_mismatch or relay_link_unsupported, naming the plan in the body), plan it as a ticket item \`${project}#<id>: <action>\` and delegate that.`;

// Plan items made in one call whose text cites a ticket: each got its own issue, related to the cited one.
export const citedLine = (items: readonly { item: string; cited: string; ref: string }[]) =>
	`Kata: ${items.map(i => `"${i.item}" cites ${i.cited} and got its own issue ${i.ref}`).join("; ")}. To work a cited ticket itself, drop its item and append "${items.length === 1 ? items[0].cited : "<ticket>"}: <action>".`;

// The lead's line when `delegateEffort` is set but omp's Per-Task Effort setting is off: once per session.
export const delegateEffortOffLine = (level: string) => `Kata: delegateEffort is ${level}, but omp's Per-Task Effort setting (task.enableEffort) is off, so no subagent's effort was set. Turn it on to let the plugin set it, or raise a running subagent with \`write agent://<id>/effort <level>\`.`;
// The effort of a spawn as its result line shows it: the level omp resolved, else what was asked, else omp's `auto`; omp caps a request at task.maxEffort and ignores it while Per-Task Effort is off.
export const effortText = (requested?: string, resolved?: string) => resolved ? `${resolved}${requested ? ` (requested ${requested})` : ""}` : `${requested ? `requested ${requested}` : "auto"}, resolved level not reported yet`;
// One spawn of a task result: `who` is the id omp gave it (or its position when none); `work` is what it works.
export const spawnResultLine = (who: string, work: string, model: string, effort: string) => `Kata: ${who}: ${work}, model ${model}, effort ${effort}.`;
// The lead's line once omp reports the model and effort a background spawn resolved to.
export const spawnResolvedLine = (who: string, model: string, effort: string) => `Kata: ${who} runs on ${model} at effort ${effort}.`;

// How the lines below say what a spawn named (`ToolAdvice.spawnName`).
export const spawnMarker = (title: string, by?: string) => {
	const quoted = by ? `${by} "${title}"` : `"Kata task: ${title}"`;
	return { title, quoted, has: by ? `has ${quoted}` : `has a ${quoted} line` };
};
type SpawnMarker = ReturnType<typeof spawnMarker>;
export const markerNoPlanLine = (name: string, marker: SpawnMarker, planFirst: string) => `Kata: subagent ${name} ${marker.has}, but the plan has no parent issue yet, so no item was made and it runs untracked. ${planFirst}`;
export const markerRemovedLine = (name: string, marker: SpawnMarker, ref: string) => `Kata: subagent ${name}'s ${marker.quoted} names ${ref}, which was removed from the plan, so it ran untracked with ${ref} as context. To work it again, append "${marker.title}" to the plan.`;
export const markerLocalLine = (name: string, marker: SpawnMarker) => `Kata: subagent ${name} ${marker.has}, but the plan is local (Kata was unreachable when it was made), so no item was made and it runs untracked.`;
export const markerTakenLine = (name: string, marker: SpawnMarker, ref: string) => `Kata: subagent ${name}'s ${marker.quoted} names ${ref}, which another agent already works or holds, so it ran untracked with ${ref} as context.`;
export const markerWaitingLine = (name: string, marker: SpawnMarker, ref: string, pr?: string) => `Kata: subagent ${name}'s ${marker.quoted} names ${ref}, which is done and waits on ${pr ? `the merge of ${pr}` : "its PR"}, so it ran untracked with ${ref} as context. For new work, plan it as an item of its own.`;
export const markerParentClosedLine = (name: string, marker: SpawnMarker, parent: string, advice: string) => `Kata: subagent ${name}'s ${marker.quoted} made no item and it ran untracked, because ${parent} is closed. ${advice}`;
export const markerRefusedLine = (name: string, marker: SpawnMarker, why: string) => `Kata: subagent ${name}'s ${marker.quoted} made no item and it ran untracked: it ${why}`;
export const markerClosedLine = (name: string, marker: SpawnMarker, ref: string) => `Kata: subagent ${name}'s ${marker.quoted} names ${ref}, which is closed, so it ran untracked with ${ref} as context. To work it again, reopen it (\`kata reopen ${shellRef(ref)}\`) and name it in the spawn: its ref in the prompt, or, where only the spawn's \`task_name\` is read (Codex), \`task_name\` \`${ref.replace(/[^a-z0-9]/g, "_")}\`.`;
const MOVES_NAMED = 5;
// The lead's line when this folder's open work is still in the stand-in project an earlier version made for the `.kata.toml` name.
// `create`: the written name has no project yet.
export const oldProjectMoveLine = (old: string, name: string, refs: readonly string[], create: boolean) => {
	const commands = [...create ? [`kata projects create -- ${shellRef(name)}`] : [], ...refs.slice(0, MOVES_NAMED).map(ref => `kata move ${shellRef(ref)} ${shellRef(name)}`)];
	const more = refs.length - MOVES_NAMED;
	return `Kata: this folder's earlier work is still open in project ${old}; .kata.toml names ${name}, where new plans go. Move it: ${commands.map(command => `\`${command}\``).join(", ")}${more > 0 ? `, and ${more} more` : ""}.`;
};

// A held close the plugin dropped because the item has other open children, which no agent of the run closes: the note on the item and the lead's line.
export const heldStuckNote = (ref: string, others: readonly string[]) => `The close held for ${ref} was dropped: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} still open and no agent of the run closes ${others.length === 1 ? "it" : "them"}, so the held close would wait for good. ${ref} stays open and needs review: close ${others.length === 1 ? "that child" : "those children"}, then close ${ref}.`;

export function todoNoticeLine(n: TodoNotice, advice: ToolAdvice = TODO_ADVICE): string {
	switch (n.kind) {
		case "auto-parent": return n.closed ? `Kata: the plan has no open task left. Parent ${n.ref} is automatic and the plugin has closed it.` : `Kata: the plan has no open task left. Parent ${n.ref} is automatic: the plugin closes it itself once delegated work settles, so ignore Kata's parent_ready hint to close it.`;
		case "lead": return n.line;
		case "unresolved": return `Kata: item "${n.content.replace(/\s+/g, " ").trim()}" is not tracked: ${n.why === "missing" ? `${n.ref} was not found (kata show)` : n.why === "closed" ? (n.successor ? `${n.ref} is already closed as ${closedAs(n.successor)}${n.successor.open ? `; name ${n.successor.ref} as the ticket instead` : `, which is closed too, and the plugin never reopens a ticket`}` : `${n.ref} is already closed, and the plugin never reopens a ticket`) : `${n.ref} ${n.why === "planned" ? "is already a task of this plan" : "is held by another actor, teammate or session"}${n.hint ? `. ${n.hint.replace(/\.+$/, "")}` : ""}`}. ${advice.unresolved}`;
		case "finding": return n.report
			? `Kata: ${n.name} ${n.outcome === "failed" ? "failed and " : n.outcome === "aborted" ? "was aborted and " : ""}reported on ${n.ref}; its finding is ${n.handle}`
			: `Kata: ${n.name} ${n.outcome === "failed" ? "failed" : n.outcome === "aborted" ? "was aborted on" : "finished"} ${n.ref}; its finding is ${n.handle}`;
		case "delegate-failed": return `Kata: ${n.name} failed before it ran a tool or answered, and left no comment: ${escapeMarkup(n.reason)}`;
		case "untracked": {
			if (n.parent) return `Kata: ${n.parent.ref} is this session's plan parent and can't be delegated (subagent ${n.name} named it); ${n.parent.auto ? "it closes when its children close (or close it yourself)" : "it never closes by itself, so close it yourself"}. Plan the work as an item and delegate that.`;
			const by = advice.spawnName;
			const how = by
				? `set the spawn's ${by} to a plan item's ref, with every character other than a lowercase letter or digit written as \`_\`, to track it${n.now ? "; this run stays untracked, so relaunch it that way" : ""}.`
				: `name a plan item by its exact title or ref to track it, or a "Kata task: <title>" line for work with no item yet${n.now ? "; this run stays untracked, so relaunch it with the item named to track it" : ""}.`;
			return `Kata: subagent ${n.name} ${n.now ? "runs" : "ran"} untracked: its ${by ?? "task text"} named no plan item or ticket. ${n.title ? `It looks like "${n.title}"${n.ref ? ` (${n.ref})` : ""}; ${how}` : `${how[0].toUpperCase()}${how.slice(1)}`}`;
		}
		case "left-open": {
			const about = `${n.ticket ? "ticket" : "task"} ${n.ref}`, where = n.where ? ` ${escapeMarkup(n.where)}` : "";
			if (n.unfinished) return `Kata: subagent ${n.name} handed ${about} back flagged, which it did not finish.${where} Check that work and the issue before you close it.`;
			return `Kata: subagent ${n.name} is done with ${about} and left it open for you.${where} Check the work; ${n.ticket ? RULES.ticketClose : "once it is verified"}, close it: ${closeCommand(n.ref)}`;
		}
		case "item-made": return `Kata: subagent ${n.name} added plan item "${n.title}" (${n.ref}) from its ${advice.spawnName ?? '"Kata task:" line'}.`;
		case "claim": return claimLine(n);
		case "parent-unowned": return `Kata: parent ${n.ref} has no owner, and the plugin claims only the issues it makes${n.claim ? `: run \`kata claim ${shellRef(n.ref)}\` to own it` : ""}.`;
		case "parent-open": return `Kata: the plan has no open task left. Parent ${n.ref} is not the plugin's, so it stays open: close it yourself once its own work is done and verified.`;
	}
	const named = `${n.ref} ("${n.content.replace(/\s+/g, " ").trim()}")`, reopen = `kata reopen ${shellRef(n.ref)}`;
	switch (n.kind) {
		case "closed": return `Kata: closed ${named} as wontfix (reopen with ${reopen}).`;
		case "ticket-open": return n.written
			? `Kata: ticket ${named} stays open${n.written === "claimed" ? " and claimed" : ""}; dropping its item commented on it and set its todo.status to pending.`
			: `Kata: ticket ${named} stays open; dropping its item only commented on it.`;
		case "ticket-done": return n.by
			? `Kata: subagent ${n.by} marked ticket ${named} done; it stays open. Once its work is reviewed and merged, close it: ${closeStart(n.ref)} '<what changed, how verified>' ${TEST_FLAG}`
			: `Kata: ticket ${named} stays open; close it with ${closeCommand(n.ref)} ${RULES.ticketClose}.`;
		case "ticket-leave": return `Kata: ticket ${named} stays open: your done does not close it. Leave closing it to the lead, and say so in your report.`;
		case "closing": return n.ticket
			? `Kata: commenting on ticket ${named} is still running; the ticket stays open.`
			: `Kata: closing ${named} as wontfix is still running; once it is closed, reopen it with ${reopen}.`;
		case "waiting": return n.ticket
			? `Kata: the comment on ticket ${named} did not go through yet (Kata unreachable or refused it); the plugin retries it on the next ${advice.nextCall}; the ticket stays open.`
			: `Kata: closing ${named} as wontfix did not go through yet (Kata unreachable or refused it); the plugin retries it on the next ${advice.nextCall}; it stays open until then.`;
		case "delayed": return `Kata: closing ${named} as wontfix is delayed by Kata's close limit; the plugin closes it later (then reopen with ${reopen}).`;
		case "failed": return n.ticket
			? `Kata: commenting on ticket ${named} failed (${n.reason}); the ticket stays open.`
			: `Kata: closing ${named} as wontfix failed (${n.reason}); it stays open. Close it with ${wontfixCommand(n.ref)}.`;
	}
}

interface ListWords {
	// "Your <list> is mirrored into Kata": what the host calls its list.
	list: string;
	// What an entry of the list is called: task, step, item.
	item: string;
	// The status that says an item is finished, and how the host's agent sends it once the issue is closed.
	done: string;
	tick: string;
	// How the agent leaves an item and its issue open while the PR is unmerged, and what more a lead is told of the PR.
	hold: string;
	holdNote?(lead: boolean): string;
	// What follows "refused while the item is open in Kata" in the close rule: the exception to it.
	closeNote?(lead: boolean): string;
	// How an item is dropped: the command that closes its issue as wontfix, and what happens to the item.
	drop: string;
	// A clause the host adds after "A subagent closes the item you delegated to it".
	delegateNote?: string;
	// A lead-only bullet on what the lead does once a delegate has closed its issue.
	clearDelegated?: string;
	// The clause that follows "before the first <tool>, run `kata claim <ref>`" for the plan parent, a lead's; absent: the host names the parent elsewhere.
	parent?: string;
	// A lead's sentence on the automatic parent's title, for a host whose automatic parent is titled after its session (`plan-ops.ts` `newAutomaticParent`); absent: the host does not say.
	sessionTitle?: string;
	// The bullet that tells the agent how to delegate an item; absent: this recipient does not delegate.
	delegate?(lead: boolean): string | undefined;
	// Replaces the first line and the ticket sentence, for a host whose list does not fit the common words.
	intro?(lead: boolean): string;
	ticket?(lead: boolean): string;
}

// The prompt section of a host whose own list is mirrored into Kata: what the list does in Kata and the rules nothing refuses.
// The rest (a list that leaves a task out, a claim that is not the parent, a task another session holds) is said by the refusal or the `Kata:` line it meets.
// `leaveOpen`: this delegate's own issue is the lead's to close, so no item of its list waits for that close.
export function listRules(w: ListWords, lead: boolean, leaveOpen = false): string {
	const delegate = w.delegate?.(lead);
	const ticket = !lead && leaveOpen ? `closes no ticket, your assigned one included: mark it ${w.done} once its work is done here and say so in your report; the lead closes it.` : w.ticket?.(lead) ?? (lead
		? `is different: mark it ${w.done} once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.`
		: `works the same for the ticket you were assigned: its last open item needs the ticket closed first. For another ticket, mark the item ${w.done} once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report.`);
	return [
		w.intro?.(lead) ?? `Your ${w.list} is mirrored into Kata: each ${w.item} is a Kata issue under one parent issue.`,
		`- Close before ${w.done}: run ${closeCommand("<ref>")}, then ${w.tick} (refused while the ${w.item} is open in Kata${w.closeNote?.(lead) ?? ""}).${delegate ? ` A subagent closes the ${w.item} you delegated to it${w.delegateNote ?? ""}.` : ""} An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${ticket}`,
		`- ${RULES.openPr(w.hold)}${w.holdNote?.(lead) ?? ""}`,
		`- ${w.drop}`,
		`- ${RULES.contract(`${/^[aeiou]/i.test(w.item) ? "an" : "a"} ${w.item}`, "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}${lead ? ` New work goes in the ${w.list} first. Create and claim by hand only a ticket${w.parent ? " or the issue the plan serves (Plan parent, below)" : ""}.${w.sessionTitle ? ` ${w.sessionTitle}` : ""}` : ""}`,
		...(lead && w.parent ? [`- Plan parent: ${RULES.parent(w.parent)}`] : []),
		...(delegate ? [`- ${delegate}`] : []),
		...(lead && w.clearDelegated ? [`- ${w.clearDelegated}`] : []),
		`- There is no blocked status. To record a wait, run \`kata comment <ref> --body-stdin <<'EOF'\`, then what you wait for, then a line holding only \`EOF\`; leave the ${w.item} as it is.`,
		RULES.refusal,
	].join("\n");
}

export const unresolvedRefLine = (ref: string) => `Kata: ${ref} in a subagent's task text is no Kata issue (a GitHub ref, say), so it was read as text and bound nothing. To have a subagent work a Kata ticket, write "task: <ref>".`;

export const refusedReportLine = (name: string, ref: string | undefined, reason: string, report: string) => `Kata: the report of an earlier turn of subagent ${name}${ref ? ` could not be posted on ${ref}` : " could not be posted"}: Kata refused it (${reason}). It is not tried again, so post what you need of it yourself. It reads: ${report}`;

/** Request text must not close `<kata_inbox>` or open a tag: `&`, `<`, `>` become entities. */
export const escapeMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const MARK: Record<Status, string> = { pending: "[ ]", in_progress: "[/]", completed: "[x]", abandoned: "[~]", blocked: "[!]" };
// The plan view lists an item as '<content> (<ticket or ref>)'; a name copied from it names that item.
// A ticket item's text already starts with its ticket's ref, so the suffix would print it twice.
export const withRef = (task: Task) => `${task.content} (${task.ticket ?? task.ref})`;
const startsWithRef = (task: Task) => task.content.startsWith(task.ticket ?? task.ref);
export const listedName = (task: Task) => startsWithRef(task) ? task.content : withRef(task);
// An item named by its ref and row text, the ref said once.
export const refAndRow = (task: Task) => {
	const ref = task.ticket ?? task.ref;
	const row = startsWithRef(task) ? task.content.slice(ref.length).replace(/^\s*:/, "") : task.content;
	return `${ref} ("${row.replace(/\s+/g, " ").trim()}")`;
};
const whyDropped = (change: Change) => change.message || change.reason || "no longer needed";
// The reason as a sentence: one that already ends one gets no second mark.
const reasonSentence = (change: Change) => whyDropped(change).replace(/(?<![.!?\u3002\uff01\uff1f])$/u, ".");
// The comment a ticket gets when its item leaves the plan: a drop never closes a ticket.
export const leftPlan = (verb: "Dropped" | "Removed", task: Task, change: Change) => `${verb} from the todo plan: "${task.content}". Reason: ${reasonSentence(change)} The ticket stays open.`;
export const delegatedMessage = (kind: "task" | "ticket", ref: string, wording: ToolWording, name?: string) => `Kata ${kind} ${ref} is delegated. ${kind === "ticket" ? "Its subagent works it; once that has finished, close it if it is still open." : "Its subagent must manage and close it."}${name ? ` That subagent is ${name}.` : ""} ${wording.refresh}`;
// A spawn has reserved the item and no subagent has started on it yet, which may still fail to happen: unlike `delegatedMessage`, it says to try again.
export const reservedLine = (subject: string) => `A subagent is being started on ${subject}. Try again once that call has ended.`;
export const reservedStartLine = (content: string) => `"${content}" is left as it is: the subagent being started on it starts it.`;
// A list change that would take out an item a subagent works.
export const delegatedKeepLine = (content: string, ref: string, name?: string) => `"${content}" (${ref}) is worked by ${name ? `subagent ${name}` : "a subagent"}: keep it in the list, not cancelled, until that finishes.`;
// The list already deleted or dropped it (a person's edit), which cannot be refused. `by`: a delegate (`delegate`, its name if known), or else the `owner`, or another session.
export const leftHeldLine = (content: string, ref: string, by: { delegate?: string } | { owner?: string }, dropped: boolean) => `"${content}" (${ref}) stays open in Kata: ${"delegate" in by ? `${by.delegate ? `subagent ${by.delegate}` : "a subagent"} works it` : "owner" in by && by.owner ? `${by.owner} owns it` : "another session holds it"}. To drop it once it is free, ${dropped ? "remove it from the list" : "add it to the list again, then drop it"}.`;
// Issues a person changed in Kata under a plan or a host's list.
export const reopenedLine = (content: string, ref: string, list: string, dropped: boolean, dropAgain = "remove it from the list") => `"${content}" (${ref}) was reopened in Kata, but ${list} still shows it ${dropped ? `dropped. Send it as in progress to work it, or ${dropAgain} to close it again.` : `done. Send it as still open, finish it and ${closeCommand(ref)}, then mark it done.`}`;
export const deletedItemLine = (content: string, ref: string) => `"${content}" (${ref}) was deleted in Kata and left the plan. \`kata restore ${ref}\` brings it back; adding the title again makes a new issue.`;
export const deletedTicketLine = (content: string, ticket: string) => `"${content}": ticket ${ticket} was deleted in Kata, so the item left the plan. \`kata restore ${ticket}\` brings the ticket back.`;
export const goneRestoredLine = (content: string, ticket: string) => `"${content}" left the plan when ${ticket} was deleted. ${ticket} exists again: add the item again (append) to work on it.`;
export const goneTicketLine = (content: string, ticket: string) => `"${content}": ticket ${ticket} was deleted in Kata, so the item is no longer in the plan. \`kata restore ${ticket}\` brings the ticket back. Nothing changed.`;
export const remadeItemLine = (content: string, ref: string, deleted: string) => `"${content}" got a new issue, ${ref}: its earlier one was deleted (\`kata restore ${deleted}\` brings that back).`;
export const renamedInKataLine = (from: string, to: string, ref: string, anothers = false) => `"${from}" is "${to}" in Kata now (${ref})${anothers ? `, the title of another step: keep listing it as "${from}"` : ": the list may take that title"}.`;
export const sameIssueLine = (from: string, to: string, ref: string) => `"${from}" and "${to}" are one issue in Kata (${ref}): list it once, as "${to}", and word a different step differently.`;
export const movedDoneLine = (content: string, ref: string, noTest = false) => `${closeFirstLine(content, ref, undefined, noTest)} It was moved out of this plan, so you may also drop it from the list.`;

// `order`: a host's own list, by content. Within a phase the tasks it lists take the places the phase gives its listed tasks, in the list's order; the others keep their places.
export function phasesOf(tasks: Task[], order: readonly string[] = []): { name: string; tasks: Task[] }[] {
	const phases: { name: string; tasks: Task[] }[] = [];
	for (const task of tasks) {
		let phase = phases.find(p => p.name === task.phase);
		if (!phase) phases.push((phase = { name: task.phase, tasks: [] }));
		phase.tasks.push(task);
	}
	if (!order.length) return phases;
	const rank = new Map<string, number>();
	order.forEach((content, at) => { if (!rank.has(content)) rank.set(content, at); });
	for (const phase of phases) {
		const places = phase.tasks.flatMap((task, at) => rank.has(task.content) ? [at] : []);
		const listed = places.map(at => phase.tasks[at]!).sort((a, b) => rank.get(a.content)! - rank.get(b.content)!);
		places.forEach((at, i) => { phase.tasks[at] = listed[i]!; });
	}
	return phases;
}


// What a pending plain task a subagent handed back shows: it is no plain pending item, a report waits for the lead. A task the lead started or
// a new delegate holds is no longer the hand-back's (its label and message stay until that run closes or hands back again).
const handedBackMark = (t: Task) => t.handedBack && t.status === "pending" ? ` — handed back by ${t.handedBack}: review its report` : "";

// What the list says after a task done and waiting on its PRs. What a tool recorded is of the first PR alone, so with several it closes none of them.
function prSuffix(t: Task): string {
	const urls = waitedPrs(t);
	if (urls.length > 1) return `waiting on merge of ${urls.join(", ")}${t.prState ? ` (${urls[0]} recorded ${t.prState})` : ""}`;
	return `${t.prState === "closed" ? "PR closed, not merged:" : t.prState === "merged" ? "PR merged, close it:" : "waiting on merge of"} ${urls[0]}`;
}

const STEPS_LISTED = 10;
// A step's text is written by others: no control character or bidi override, capped, markup-escaped, and no leading task box (with the bullets
// around it), as a host's own list would take a copy for an item. One goes only with text after it: a text that is all box is no task.
export const shownStep = (text: string) => escapeMarkup(shortened(text.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").replace(/\s+/g, " ").trim()
	.replace(/^(?:(?:[-*+]|\d+[.)]) )*\[[ \/xX]\] (?:(?:[-*+]|\d+[.)]|\[[ \/xX]\]) )*/, "")));
// Quoted in a line of the plugin's own, so a text with a comma or a full stop reads as no further step or notice.
const inQuotes = (shown: string) => `"${shown.replace(/"/g, "'")}"`;
const quotedStep = (text: string) => inQuotes(shownStep(text));
// The open steps as they are listed: the first STEPS_LISTED, then `+N more`.
function openSteps(steps: readonly Step[]): { count: number; listed: string[]; more: string[] } {
	const open = steps.filter(step => !step.done), left = open.length - STEPS_LISTED;
	return { count: open.length, listed: open.slice(0, STEPS_LISTED).map(step => shownStep(step.text)), more: left > 0 ? [`+${left} more`] : [] };
}

// What a `done` that closed an item's issue says about the steps still open on it: nothing when there are none.
export function closedWithStepsLine(task: Task): string | undefined {
	const { count, listed, more } = openSteps(task.steps ?? []);
	const named = [...listed.map(inQuotes), ...more];
	return count ? `Closed ${listedName(task)} with ${count} open ${count === 1 ? "step" : "steps"}: ${named.join(", ")}.` : undefined;
}

export const stepItemsLine = (op: string) => `${op} takes ${op === "tick" ? "the text or ID of each step done" : "the text of each new step"} in \`items\`, none of them blank, so nothing changed.`;
export const stepsTakeoverLine = (op: string) => `${op} takes nothing over, so nothing changed. Run it again without takeover; to take the item over, start it with takeover: true first.`;
// A refusal after the call already wrote a step, whose own ending would say that nothing was written.
export const stepsStoppedLine = (why: string, advice: string) => `${why}; nothing more was written.${advice ? ` ${advice}` : ""}`;
// How an item another session holds is taken over for `step` or `tick`, which refuse `takeover`.
export const stepsRetryTakeover = (op: string) => `start the item with takeover: true, then send ${op} again`;
export const STEPS_IN_SHELL = "`kata checklist` in the shell edits its checklist.";
export const stepsLocalLine = (op: string) => `${op} writes to a task's Kata issue, and this plan has none until Kata is reachable, so nothing changed.`;
export const stepsVersionLine = (op: string, minimum: string, found: string) => `${op} needs Kata ${minimum} or later (found ${found}), so nothing changed. Upgrade Kata, then restart this session: the plugin reads Kata's version once.`;
// What `step` and `tick` did to the checklist of the item `name`, one line for each thing that happened.
export function stepsLines(name: string, done: Partial<StepsAdded & StepsTicked>): string[] {
	const line = (head: string, texts: string[] | undefined) => texts?.length ? [`Kata: ${head}: ${texts.map(quotedStep).join(", ")}.`] : [];
	return [
		...line(`added to ${name}`, done.added),
		...line(`already a step of ${name}, not added again`, done.there),
		...line(`ticked on ${name}`, done.ticked),
		...line(`already done on ${name}`, done.already),
		...line(`no longer on ${name}, not ticked`, done.gone),
		...line(`failed on ${name}`, done.failed),
		...done.untried?.length ? [notTriedLine(done.untried.map(text => shownStep(text).replace(/"/g, "'")))] : [],
	];
}
// Why a `tick` wrote nothing: a text that two open steps have or that steps which only look alike share, or a text no step has.
export function tickRefusedLine(name: string, { unknown, ambiguous, open }: TickRefusal): string {
	const listed = open.slice(0, STEPS_LISTED).map(step => quotedStep(step.text));
	if (open.length > STEPS_LISTED) listed.push(`+${open.length - STEPS_LISTED} more`);
	return [
		...ambiguous.map(a => `${a.steps.length} steps of ${name} read like ${quotedStep(a.text)}: send the ID of one instead (${a.steps.map(step => step.done ? `${step.id} done` : step.id).join(", ")}).`),
		...unknown.length ? [`${name} has no step ${unknown.map(quotedStep).join(", ")}; ${listed.length ? `its open steps are: ${listed.join(", ")}` : "it has no open step"}.`] : [],
		"Nothing changed.",
	].join(" ");
}

// `delegation` returns the mark for a task its subagent holds (empty for any other); `isDelegated` says whether an open task is held by a subagent.
// An open item with a checklist says below its row how many steps are done. The open ones are listed under an item in progress that this session works itself, a ticket's once.
// Counts of delegated items show in the header, and per phase once the plan has two phases and a delegated item; a line names an active phase (the first with an open item) whose open items all are delegated.
export function render(plan: Plan, wording: ToolWording, delegation: (task: Task) => string, isDelegated: (task: Task) => boolean, order: readonly string[] = []): string {
	if (plan.error) return `Kata state unavailable${plan.parent ? ` for ${plan.parent}` : ""}: ${plan.error}. ${wording.refresh}`;
	if (!plan.parent && !plan.local && plan.tasks.length === 0) return `No todo plan. ${wording.plan}`;
	if (plan.tasks.length === 0) return `Kata parent ${plan.parent}: no tasks.${plan.auto && wording.bind ? ` To plan under another issue, use ${wording.bind("<issue>")}.` : ""}`;
	const count = (tasks: Task[]) => {
		const delegated = tasks.filter(isDelegated).length;
		return `${tasks.filter(t => t.status === "completed" || t.waiting).length}/${tasks.length} done${delegated ? `, ${delegated} delegated` : ""}`;
	};
	const lines = [`${plan.local ? "Session-local plan (Kata is unreachable; it replays into Kata when Kata returns)" : plan.parent ? `Kata parent ${plan.parent}` : "Kata tickets (no parent issue)"}: ${count(plan.tasks)}`];
	const phases = phasesOf(plan.tasks, order);
	const perPhase = phases.length > 1 && plan.tasks.some(isDelegated);
	const open = (t: Task) => (t.status === "pending" || t.status === "in_progress" || t.status === "blocked") && !t.waiting;
	const active = phases.find(p => p.tasks.some(open));
	if (active && active.tasks.filter(open).every(isDelegated)) lines.push(`Active phase "${active.name}": a delegate holds every open item.`);
	const listedTickets = new Set<string>();
	for (const phase of phases) {
		lines.push(perPhase ? `${phase.name} (${count(phase.tasks)}):` : `${phase.name}:`);
		for (const t of phase.tasks) {
			const steps = !plan.local && open(t) ? t.steps : undefined;
			lines.push(`  ${t.waiting ? MARK.completed : MARK[t.status]} ${listedName(t)}${t.waiting && t.prUrl ? ` — ${prSuffix(t)}` : ""}${t.blocker ? ` — blocked: ${t.blocker.replace(/\r?\n/g, "\n    ")}` : ""}${t.holder ? ` — held by session ${t.holder}` : ""}${t.owner ? ` — owned by ${t.owner}` : ""}${delegation(t) || handedBackMark(t)}`);
			// A line of its own, so an item's row copied from the plan is still its name. Six spaces keep these lines with their item (see `cutPlan`).
			if (steps) lines.push(`      steps ${steps.filter(step => step.done).length}/${steps.length}`);
			if (!steps || t.status !== "in_progress" || isDelegated(t) || t.holder || t.owner || (t.ticket && listedTickets.has(t.ticket))) continue;
			if (t.ticket) listedTickets.add(t.ticket);
			const { listed, more } = openSteps(steps);
			// No checkbox, which keeps a copy of them out of a host's own list.
			lines.push(...listed.map(text => `      - ${text}`), ...more.map(text => `      ${text}`));
		}
	}
	return lines.join("\n");
}

// A plan section in `limit` characters at most, cut at whole lines: the heading lines and the open items are kept before the finished ones, all in the
// plan's order, and the last line says how many items are left out and how to read them. An item's indented continuation lines go or stay with it.
export function cutPlan(text: string, limit: number, wording: ToolWording): string {
	const lines = text.split(/\n(?! {4})/);
	const items = lines.filter(line => line.startsWith("  [")).length;
	const last = (left: number) => `(${left} more plan ${left === 1 ? "item is" : "items are"} not shown here. ${wording.refresh})`;
	const rank = (line: string) => !line.startsWith("  [") ? 0 : line.startsWith(`  ${MARK.completed}`) || line.startsWith(`  ${MARK.abandoned}`) ? 2 : 1;
	const kept = new Set<number>();
	let room = limit - last(items).length, left = items;
	for (const [at, line] of lines.map((line, at) => [at, line] as const).sort((a, b) => rank(a[1]) - rank(b[1]))) {
		if (line.length + 1 > room) break;
		room -= line.length + 1;
		kept.add(at);
		if (rank(line)) left--;
	}
	return [...lines.filter((_, at) => kept.has(at)), last(left)].join("\n");
}

// The mark of an open task a delegate holds, naming the delegate (`name`) where this session has one that runs.
export const delegatedMark = (name?: string) => name ? ` — delegated to ${name}` : " — delegated";

// The plan section of a prompt (a host with its own todo tracker has `nativePlanText` instead): "" when there is no plan.
export const todoSectionText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string, isDelegated: (task: Task) => boolean) =>
	plan.parent || plan.tasks.some(t => t.ticket) ? `${wording.planHead ?? `The ${wording.tool} tool is backed by Kata.`} Current plan:\n${render(plan, wording, delegation, isDelegated)}` : "";

// The plan section of a prompt for a host with its own todo tracker: "" when there is no plan.
// `order`: the host's list order, by content, which the tasks it lists follow (see `phasesOf`).
export const nativePlanText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string, isDelegated: (task: Task) => boolean, order: readonly string[] = []) =>
	plan.parent || plan.local || plan.tasks.some(t => t.ticket) ? `Current plan (refs in parentheses):\n${render(plan, wording, delegation, isDelegated, order)}` : "";

// The end-of-turn reminder of the open tasks the lead works itself (`open`), the `count`th of the session. A host that escapes markup in the text it
// shows the model (`plain`) gets plain text and one instruction line.
export function reminderText(parent: string | undefined, count: number, open: Task[], plain: boolean, advice: ToolAdvice = TODO_ADVICE, note: (task: Task) => string = () => ""): string {
	const head = `Open Kata ${advice.tasks}${parent ? ` under ${parent}` : ""} (reminder ${count}/${LIMITS.maxReminders}):`;
	const next = [...open.some(t => !t.ticket) ? [advice.reminderNext] : [], ...open.some(t => t.ticket) ? [advice.reminderTicket] : []];
	const list = open.map(t => `- ${listedName(t)} — ${t.status}${t.ticket ? ", ticket action" : ""}${note(t) || handedBackMark(t)}${t.prUrl && !t.ticket && advice.prUrlSaved ? ` (${t.prUrl}: ${advice.prUrlSaved})` : ""}`);
	if (plain) return [head, ...list, `${next.join(" ")} ${advice.reminderStop}`].join("\n");
	return [
		"<system-reminder>",
		head,
		...list,
		...next,
		advice.reminderStop,
		"</system-reminder>",
	].join("\n");
}

// A held close whose open children no working agent will close: on the item's line of the plan and the reminder, and when the run ends.
// `block`: whether there is a `todo` tool to block the item with.
export const stalledHoldMark = (children: readonly string[], block: boolean) => ` — close held for ${children.join(", ")}, still open after the agents ended: close ${children.length === 1 ? "it" : "them"} and the close runs${block ? ", or block this item to take it up" : ""}`;
export const stalledHoldLine = (label: string, ref: string, children: readonly string[], block: boolean) => `Kata: Workflow ${label} ended, and the close of ${ref} is still held for ${children.join(", ")}, which no agent closed: close ${children.length === 1 ? "it" : "them"} and the plugin runs that close${block ? `, or block ${ref} to take it up` : ""}.`;

// Why Kata work on an issue is refused before anything is written (see `OwnershipRefused`).
// A timed claim the session held that expired or changed hands: the one line that says so, and the refusal of a change to its issue.
export const claimLapsedLine = (ref: string, dropped: boolean) => `Your claim of ${ref} expired or was taken. Claim it again (kata claim ${shellRef(ref)} --ttl 1h) before changing it.${dropped ? " Its pending close was dropped: ask to close it again after that." : ""}`;
export const closeLapsedLine = (ref: string) => `Your claim of ${ref} had expired before you claimed it again: its pending close was dropped. Ask to close it again.`;
export const closedLapsedLine = (ref: string) => `Your claim of ${ref} expired or was taken, and the issue is closed now: its pending close was dropped.`;
export const releasedLapsedLine = (ref: string) => `Your claim of ${ref} had expired: its pending close was dropped.`;
export const claimedAgainLine = (ref: string) => `Claimed ${ref} again.`;
export const claimTakenLine = (ref: string, owner: string) => `${ref} is owned by ${owner}: it was not claimed.`;
export const claimClosedRefusal = (ref: string) => `Your claim of ${ref} expired or was taken, and the issue is closed now`;
export const claimLapsedRefusal = (ref: string) => `Your claim of ${ref} expired or was taken: claim it again (kata claim ${shellRef(ref)} --ttl 1h)`;
export const ownership = {
	changed: (ref: string) => `Kata issue ${ref} changed since the task was selected`,
	delegated: (ref: string) => `Kata issue ${ref} belongs to a delegate`,
	closed: (ref: string) => `Kata issue ${ref} is closed or unavailable`,
	teammate: (ref: string, assigned: string | undefined, own: string | undefined, owner?: string) => `Kata issue ${ref} belongs to teammate ${assigned || "(none)"}, not ${own || "(none)"}${owner ? `, and ${owner} owns it` : ""}`,
	lost: (ref: string, actor: string) => `Kata issue ${ref} is no longer owned by ${actor}`,
	notOwned: (ref: string, actor: string, teammate: string | undefined, owner?: string) => `Kata issue ${ref} is not owned by actor ${actor} and teammate ${teammate || "(none)"}${owner ? `: ${owner} owns it` : ""}`,
	// Kata's claim writes no teammate, so a session that has one also sets it, as the plugin's own claim does.
	claimHint: (ref: string, owner: string, teammate?: { key: string; value: string }) => `It is owned by ${owner}. If it was assigned to you on its Kata page (a local Kata only), run \`kata claim ${shellRef(ref)}${teammate ? ` && kata meta set ${shellRef(ref)} ${teammate.key} ${shellRef(teammate.value)}` : ""}\` first.`,
	noRevision: (ref: string) => `Kata issue ${ref} has no valid metadata revision`,
	expiryChanged: (ref: string) => `Kata issue ${ref} changed while its claim expiry was being dropped`,
	claimChanged: (ref: string) => `Kata issue ${ref} changed while its claim was held`,
	// An issue another session of the lead's plan started: what refuses, and what the model may do about it.
	held: (ref: string, holder: string, retryTakeover: string): [why: string, advice: string] =>
		[heldMessage(ref, holder), `If that session crashed or was killed, ${takeoverClause(retryTakeover, ref)}${retryTakeover.includes("<ref>") ? "" : "; the takeover is recorded on the issue"}.`],
};
// A host with no takeover names the command the user runs, with `<ref>` for the held item: one command for each of several.
export const takeoverClause = (clause: string, ...refs: string[]) => clause.replace(/`([^`]*)<ref>([^`]*)`/, (_, before, after) => refs.map(ref => `\`${before}${shellRef(ref)}${after}\``).join(" and "));

// The tag each section is wrapped in where a host's prompt has no structure of its own.
export const PROMPT_TAGS = { contract: "kata_contract", inbox: "kata_inbox", assignment: "kata_binding", todo: "kata_todo" } as const satisfies Record<"contract" | "inbox" | "assignment" | "todo", string>;
export const PROMPT_SECTIONS = Object.keys(PROMPT_TAGS) as (keyof typeof PROMPT_TAGS)[];
export const tagged = (name: keyof typeof PROMPT_TAGS, text: string) => `<${PROMPT_TAGS[name]}>\n${text}\n</${PROMPT_TAGS[name]}>`;

export const noSessionIdLine = () => "Kata needs a real session id before creating an automatic parent.";
export const parentDeletedLine = (parent: string) => `Kata parent ${parent} was deleted, and this session's plan with it. Its tasks stay in Kata as they were.`;
export const changedBeforeRestartLine = (ref: string) => `Kata task ${ref} changed before restart.`;
const EMPTY_DOCBANK = "A docbank: evidence names a Docbank file as docbank:<node-id|/path/inside/Docbank>; this one is empty, so nothing changed.";
// Why a done's `docbank:` evidence is refused before anything is linked.
export function docbankProblem(evidence?: readonly string[]): string | undefined {
	const clash = docbankClash(evidence);
	if (clash === undefined) return;
	return clash ? `Kata's close takes no docbank: file beside ${clash} evidence. Drop one of the two; nothing changed.` : EMPTY_DOCBANK;
}
export const DOCBANK_PATH_HINT = "A docbank: path is a path inside Docbank, not a file on this machine: add the file to Docbank first, then cite its node id or its Docbank path.";
export const docbankRaceLine = (issue: string | number) => `Kata issue ${issue} changed while its Docbank files were linked; nothing was closed.`;
export const closedAs = (successor: Successor) => `${successor.reason === "duplicate" ? "duplicate of" : "superseded by"} ${successor.ref}`;
export const ticketClosedLine = (ticket: string, content: string, successor?: Successor) => successor?.open
	? `Kata ticket ${ticket} ("${content}") is already closed as ${closedAs(successor)}; the plugin never reopens a ticket. Name ${successor.ref} as the ticket instead.`
	: `Kata ticket ${ticket} ("${content}") is already closed${successor ? ` as ${closedAs(successor)}, which is closed too` : ""}; the plugin never reopens a ticket. Reopen it yourself if the work continues.`;
// A named item the call writes nothing for; `closedReason`: Kata's, when the item's issue is closed.
export const notOpenLine = (content: string, status: Status, closedReason?: string) => `Kata: "${content}" is already ${closedReason ? `closed as ${closedReason}` : status === "abandoned" ? "dropped" : "done"}; nothing recorded`;
export const notBlockedLine = (content: string) => `Kata: "${content}" is not blocked; nothing recorded`;
export const itemNotCreatedLine = (content: string, why: string) => `Todo item "${content}" ${why} Nothing was created.`;
export const unresolvableRefLine = (ref: string, why: string) => `names ${ref}, which Kata cannot resolve: ${why}.`;
export const noProjectLine = (project: string) => `Kata lists no project "${project}"`;
export const spawnTicketLine = (ref: string) => `names ${ref}, which is a ticket: a "Kata task:" line makes only a plan task.`;
export const ticketBlockedByChildrenLine = (ticket: string, open: number) => `Every todo item for ${ticket} is done, but ${open} open ${open > 1 ? "children block" : "child blocks"} closing it, so it stays open.`;
export const confirmationRequiredLine = (ref: string) => `Kata will not close ${ref} without confirmation: post a claim comment on it, have another teammate or author confirm it, then mark it done again with evidence confirmed:c:<claim>.`;
// What a retry or a sweep shows, which neither the model nor the user asked for just now: no instruction aimed at one surface's tool.
export const confirmationRequiredNeutralLine = (ref: string) => `Kata will not close ${ref} without confirmation: it needs a claim comment on it that another teammate or author has confirmed, cited as confirmed:c:<claim> evidence on the close.`;
// The user's `/todo done` cites only the user, so the way on is the user's own close.
export const confirmationRequiredUserLine = (ref: string) => `Kata will not close ${ref} without confirmation: have another teammate or author confirm a claim comment on it, then run ${closeStart(ref)} '<what changed>' --confirmed c:<claim>`;
export const ticketRetriesLine = (why: string, open: number) => `${why} It closes once ${open > 1 ? "they are" : "that child is"} closed; the plugin retries when ${open > 1 ? "they close" : "it closes"} during this session.`;
export const severalActiveLine = (contents: string[]) => `Several tasks are in progress (${contents.map(c => `"${c}"`).join(", ")}); name the task.`;
export const NAME_THE_TASK = "Name the task (verbatim content or Kata ref).";
export const INIT_REF_AND_WORKSPACE = "init takes ref or workspace, not both: ref names an existing parent, workspace the folder whose project gets a new one. Nothing changed.";
export const WORKSPACE_NEEDS_KATA = "Kata is unreachable, so the plan is kept locally and has no project yet; workspace needs Kata. Nothing changed.";
export const noKataTomlLine = (folder: string) => `${folder} has no .kata.toml naming a Kata project (looked for up to its git root), so nothing changed. Run kata init there, or leave workspace out.`;
export const explicitParentKeepsLine = (parent: string, project: string) => `The plan's parent ${parent} was named explicitly, so workspace does not replace it and nothing changed. To plan in ${project}, name an issue there as the parent instead.`;
export const keptQualifiedParentLine = (parent: string, workspace: string) => `This session now runs outside ${workspace}, but KATA_REF is the short id ${shortIdOf(parent)}, which could name another project's issue there. The plan stays on ${parent}. Set KATA_REF=${parent} to keep it there.`;
export const closeDroppedLine = (ref: string, reason: string) => `Kata: the close held for ${ref} was dropped because ${reason}. The item stays open.`;
export const initDelegatedLine = (refs: string[]) => `init refused: ${refs.length} ${refs.length === 1 ? "task is" : "tasks are"} delegated (${refs.join(", ")}). Wait for ${refs.length === 1 ? "it" : "them"}, or append instead.`;
export const leavesOutHeldLine = (held: { status: Status; content: string; ref: string; holder?: string }[], wording: ToolWording) => `The new list leaves out tasks another session started, so nothing changed:\n${held.map(t => `- ${MARK[t.status]} ${t.content} (session ${t.holder})`).join("\n")}\nKeep them in the list. Only if that session crashed or was killed, then take them over (${takeoverClause(wording.takeOverFirst, ...held.map(t => t.ref))}).`;
export const leavesOutOpenLine = (open: { status: Status; content: string }[], wording: ToolWording) => `The new list leaves out open tasks, so nothing changed:\n${open.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\n${wording.leftOut}`;
export const BODY_NO_AUTO_PARENT = "body is for the automatic parent init creates, and this init creates none (the plan already has a parent, or every item is a ticket item), so nothing changed. Drop body.";
export const BODY_WITH_REF = "body is for the plan parent init creates, and init with ref uses an existing issue as the parent, so nothing changed. Drop body or ref.";
export const BODY_SEVERAL_ITEMS = "body is one task's body, and append with several items would give it to each, so nothing changed. Append one item per body.";
export const BODY_TICKET_ITEM = "body is for a task the plugin creates, and a ticket item uses its ticket's issue, so nothing changed. Drop body.";
export const BODY_NOT_KEPT = "The init body was not kept: every step is a ticket item, so no plan parent was made for it.";
export const unreachableViewLine = (outage: string | undefined) => `Kata is unreachable${outage ? ` (${outage})` : ""}, so this view may not be the whole plan.`;
export const replayFailedLine = (why: string) => `Kata is reachable again, but the local plan could not be replayed into it: ${why}`;
export const initTakeoverLine = (wording: ToolWording) => `init does not take tasks over, so nothing changed. Run it again without takeover, keeping the tasks another session started in the list; only if that session crashed or was killed, then take them over (${wording.takeOverFirst}).`;
export const BLANK_NAMES = "Task and phase names must not be blank.";
export const WORKSPACE_TICKETS_ONLY = "workspace places the plan's parent issue, and a plan of only ticket items has none, so nothing changed. Leave workspace out.";
export const workspaceLeavesOpenLine = (project: string, parent: string, left: { status: Status; content: string }[]) => `init with workspace makes a new plan in ${project}, and the open tasks of ${parent} would stay in ${projectOf(parent)}, so nothing changed:\n${left.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\nTo close them there as replaced, call init again with replace: true.`;
export const refLeavesOpenLine = (ref: string, parent: string, left: { status: Status; content: string }[]) => `init with ref plans under ${ref}, and the open tasks of ${parent} would stay there, so nothing changed:\n${left.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\nTo close them there as replaced, call init again with replace: true.`;
export const unreadClaimLine = (word: string) => `Kata: the plugin could not read which ticket \`kata claim ${word}\` claimed, so the plan did not move. Claim it by its full ref (\`kata claim <project>#<id>\`), or name it in the plan: \`<project>#<id>: <action>\`.`;
export const workspaceNotFolderLine = (folder: string) => `The workspace ${folder} is a file, not a folder, so nothing changed.`;
export const workspaceMissingLine = (folder: string) => `The workspace folder ${folder} does not exist, so nothing changed.`;
export const refConflictLine = (ref: unknown, target: string) => `Kata init ref ${ref} conflicts with the explicit binding ${target}; neither plan was replaced.`;
// What to do for new work when the plan's parent is closed.
const closedParentNewWork = (wording: ToolWording, fromEnv: boolean) => fromEnv
	? "KATA_REF fixes the plan parent, so a claim does not move it: set KATA_REF to the new issue, or unset it, and start a new session before the first plan write."
	: "claim its issue (`kata claim <ref>`): the plan moves there once it has nothing open.";
export const closedParentLine = (parent: string, wording: ToolWording, fromEnv = false) => `${parent} is the plan's parent and it is closed, so no task was created. If the work belongs there, reopen it (\`kata reopen ${shellRef(parent)}\`) and repeat the call. For new work, ${closedParentNewWork(wording, fromEnv)}`;
// The advice after a spawn's `Kata task:` line met a closed parent; the line before it says what happened.
export const spawnParentClosedAdvice = (parent: string, wording: ToolWording, fromEnv = false) => `If the work belongs in ${parent}, reopen it (\`kata reopen ${shellRef(parent)}\`) and spawn the subagent again. Otherwise: ${closedParentNewWork(wording, fromEnv)}`;
export const noPlanYetLine = (wording: ToolWording) => `No todo plan yet. ${wording.planFirst}`;
export const ambiguousLocalLine = (content: string) => `Ambiguous local task "${content}"; no task was appended.`;
export const IDENTITY_CHANGED = "Kata agent identity changed; use this worker's own extension context.";
export const mergedHeldLine = (url: string, named: string) => `Kata: PR ${url} is merged; closing ${named} is held until its child issues of Workflow agents close, and the plugin closes it then.`;
export const mergedDelayedLine = (url: string, named: string) => `Kata: PR ${url} is merged; closing ${named} is delayed by Kata's close limit, and the plugin closes it later.`;
// Why an automatic close on a merged PR did not go ahead, one phrase each.
export const mergeHold = {
	closed: "it is already closed",
	otherPr: (url: unknown) => typeof url === "string" && url ? `it now waits on ${url}` : "it no longer names a PR",
	attention: (attention: unknown, message: unknown) => `its attention is no longer that PR's wait (${String(attention ?? "unset")}${typeof message === "string" && message ? `: ${clip(message.replace(/\s+/g, " "), 200)}` : ""})`,
	blockers: (refs: readonly string[]) => `open blockers ${refs.join(", ")}`,
	children: (refs: readonly string[]) => `open child issues ${refs.join(", ")}`,
};
// `recheck`: only blockers and children hold it, which the next session start looks at again.
export const mergedNotClosedLine = (url: string, named: string, why: readonly string[], recheck: boolean) => `Kata: PR ${url} is merged; the plugin did not close ${named}: ${why.join("; ")}. ${recheck ? "Once that is settled, the next session start checks it again." : "The plugin does not close it; close it yourself if it is done."}`;
// `unwatched`: tickets whose waiting item left the plan, which the plugin then has nothing to close for.
export const stayedOpenLine = (named: readonly string[], unwatched: readonly string[] = []) => `Waiting on a PR, so they were not closed and stay open in Kata: ${named.join(", ")}.${unwatched.length ? ` The plugin no longer watches ${unwatched.join(", ")}: once the PR is merged, close ${unwatched.length === 1 ? "it" : "them"} yourself.` : ""}`;
export const bulkWaitingLine = (tasks: readonly { content: string; pr?: string; prs?: string[]; prUrl?: string }[]) => `This done covers tasks waiting on a PR that is not merged, so nothing changed:\n${tasks.map(t => `- "${t.content}" (${waitedPrs(t).join(", ")})`).join("\n")}\nDo not cite other evidence for them. A later session start closes a blocked one once its PR is merged; close one marked done and waiting yourself after the merge. To close one now, name it in done.`;
export const mergedTicketOpenLine = (url: string, named: string, ticket: string) => `Kata: PR ${url} is merged; the plugin marked ${named} done, and ${ticket} is still open.`;
// `name`: the task as the todo tool takes it: its text, which names one item where a ticket's ref can name several.
const mergedConfirmedAdvice = (wording: ToolWording, urls: readonly string[], name: string) => `Then call ${wording.tool} done on "${name}", keeping ${urls.map(url => `pr:${url}`).join(" and ")} and adding confirmed:c:<claim> evidence.`;
export const mergedUnconfirmedLine = (urls: readonly string[], ref: string, wording: ToolWording, name: string) => `PR ${urls.join(", ")} is merged. ${confirmationRequiredNeutralLine(ref)} ${wording.advice.mergedConfirmed?.(ref, urls, name) ?? mergedConfirmedAdvice(wording, urls, name)}`;
export const closedPrLine = (url: string, named: string) => `Kata: PR ${url} was closed without merging; ${named} still waits on it and stays open. Name the replacement PR, or decide what happens to the work.`;
export const recordedClosedPrLine = (url: string, named: string) => `Kata: work.pr_state records PR ${url} as closed; ${named} still waits on it. Check it, then name the replacement PR or decide what happens to the work.`;
export const recordedMergedPrLine = (url: string, named: string, waited: number) => waited > 1
	? `Kata: work.pr_state records PR ${url}, one of the ${waited} that ${named} waits on, as merged; it still waits on the others.`
	: `Kata: work.pr_state records PR ${url} as merged; ${named} still waits on it. Check it, then close it with pr: evidence.`;
export const badPrUrlLine = (url: string, ref: string) => `Kata: work.pr_url of ${ref} is now "${url}", which is no https URL, so the wait on the earlier PR stays. Set work.pr_url to the PR's https URL.`;
export const mergedWaitingLine = (urls: readonly string[], named: string) => `Kata: PR ${urls.join(", ")} is merged; ${named} is marked done and still open. Close it with pr: evidence.`;
// A done-and-waiting task whose issue no longer names a PR.
export const unwaitedComment = (content: string) => `"${content}" was marked done waiting on a PR, and its issue no longer names one. The task stays open: close it with its evidence, or set it back to pending.`;
export const mergedClosedLine = (url: string, named: string) => `Kata: PR ${url} is merged; the plugin closed ${named} as done.`;
export const ticketDropCitedLine = (ticket: string, cited: { reason: string; flag: string }, by: string) => `A ticket item's drop or rm only comments on its ticket, so it cannot close ${ticket} as ${cited.reason}. Close the ticket yourself with \`kata close ${shellRef(ticket)} ${cited.flag} ${by} --message '<reason>'\`; nothing changed.`;
export const assignedIssueLine = (target: string, ref: string, command: string, quoted: string, leaveOpen = false) => `"${target}" is your assigned issue ${ref}, not a task in your todo list: the tasks you plan are its sub-tasks. ${leaveOpen ? `The lead closes it: comment your report on it (${command} comment ${quoted} --body-stdin) and leave it open.` : `Finish it with Kata: ${command} close ${quoted} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>'.`} If you cannot finish it, ${command} meta set ${quoted} work.attention needs-human (or stuck), and say why in a comment.`;
export const gaveUpLine = (ref: string, attempts: number, code: string | undefined, why: string) => `The plugin gave up closing ${ref} after ${attempts} failed attempts (Kata error code: ${code ?? "none, not a Kata error"}): ${why.replace(/\.+$/, "")}. Review it and close it yourself.`;
export const dropRefusedLine = (content: string, ref: string, open: string[], held: boolean) => `"${content}" cannot be dropped yet: Kata closes ${ref} only after its children${open.length ? `, and ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open` : ""}. Close ${open.length === 1 ? "it" : "them"} first.${held ? " Its held done stays; block the item to cancel it." : ""}`;
export const doneRefusedLine = (content: string, ref: string, open: string[]) => `"${content}" cannot be done yet: Kata closes ${ref} only after its children, and ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open. Close ${open.length === 1 ? "it" : "them"} first.`;
export const NOTHING_CHANGED = "Nothing was changed.";
// The report of a done, drop or removal of several items that Kata delayed or refused some of: what closed, then each delay, then each refusal.
export const closeReport = (verb: "Done" | "Dropped" | "Removed", closed: string[], delayed: string[], refused: string[]) => [...(closed.length ? [`${verb}: ${closed.join(", ")}.`] : []), ...delayed, ...refused].join("\n");
export const closeFailedLine = (content: string, ref: string, why: string) => `Failed "${content}" (${ref}): ${why}`;
export const notTriedLine = (contents: string[]) => `Not tried: ${contents.map(c => `"${c}"`).join(", ")}.`;
export const PLAN_NOT_MADE = "The new plan was not made.";
// `item`: the todo item whose close was owed. It is open again unless the ticket is closed or `waits` on other items of it.
export const ticketDroppedLine = (ticket: string, reason: string, closed: boolean, item?: string, waits: string[] = [], unposted = false) => `Kata: the close owed for ${ticket} was dropped because ${reason}. Its done note ${unposted ? "could not be posted" : "is"} on the ticket${closed ? ", which is closed." : waits.length ? `, which closes when ${waits.map(w => `"${w}"`).join(" and ")} ${waits.length === 1 ? "is" : "are"} done; a drop leaves it open.` : item ? `, and "${item}" is open again: mark it done again.` : "."}`;
export const closeRefusedLine = (content: string, ref: string, why: string) => `Refused "${content}" (${ref}): ${why}`;
export const ticketDelayedLine = (content: string, ticket: string) => `Done for "${content}": Kata's sibling throttle delayed closing ${ticket}. It remains open, and the plugin retries until the throttle window clears.`;
export const ticketStaysOpenLine = (content: string, ticket: string, open: string[]) => `Kata: "${content}" is done, but ${ticket} stays open: ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open and not in this todo plan. Close the ticket yourself once ${open.length === 1 ? "it is" : "they are"} done.`;
export const doneHeldLine = (content: string, ref: string, open: string[]) => `Done for "${content}" is held: ${open.join(", ")} ${open.length === 1 ? "is a child issue" : "are child issues"} of Workflow agents that shared it, and Kata closes ${ref} only after its children. It stays open; the plugin closes it with this evidence once ${open.length === 1 ? "that child closes" : "they close"}, unless you block the item first (Kata refuses a drop while its children are open).`;
export const heldRefusalLine = (t: { content: string; ref: string; holder?: string }, wording: ToolWording) => `"${t.content}": ${heldMessage(t.ref, t.holder!)}. Do not work around it. ${RULES.takeover(takeoverClause(wording.takeOverFirst, t.ref), "")}`;
// The same for a list that left the held task out: keeping it listed is the way on, whatever that session does.
export const heldLeftOutLine = (t: { content: string; ref: string; holder?: string }, wording: ToolWording) => `"${t.content}": ${heldMessage(t.ref, t.holder!)}. Keep it in your list, under the same title. ${RULES.takeover(takeoverClause(wording.takeOverFirst, t.ref), "")}`;
// A todo call that would close, drop or start an item somebody else holds.
export const somebodyElseLine = (content: string, ref: string | undefined, owner: string) => `"${content}"${ref ? ` (${ref})` : ""} is owned by ${owner}, so it is not yours to finish or change. Leave it open in your list, as it was.`;
export const OWN_TITLE_ADVICE = "If you meant a step of your own, add it under another title.";
export const listLeavesOutLine = (listed: string, advice: string) => `The new list leaves out tasks that are still open in Kata:\n${listed}\n${advice}`;
export const listLeavesOutUnlistedLine = (listed: string, advice: string) => `The new list leaves out tasks that are open in Kata but were never in your list:\n${listed}\n${advice}`;
export const delegatedDoneLine = (content: string, ref: string) => `"${content}" is delegated as ${ref}: its subagent holds it. Leave it, or wait for the subagent to finish.`;
export const closeFirstLine = (content: string, ref: string, exception?: string, noTest = false) => `"${content}" is open in Kata as ${ref}. Close it first: ${closeCommand(ref, noTest)}.${exception ? ` ${exception}` : ""}`;
export const delegatedTicketLine = (content: string, ticket: string) => `"${content}" works ticket ${ticket}, which is delegated: its subagent holds it. Leave it, or wait for the subagent to finish.`;
export const closeTicketFirstLine = (content: string, ticket: string) => `"${content}" is the last open item of ticket ${ticket}, which is open in Kata. Close the ticket first: ${closeCommand(ticket)}.`;
export const ticketNotWritableLine = (content: string, why: string, claimable = false) => `"${content}": ${why}. ${claimable ? "Otherwise leave" : "Leave"} the item open or drop it from your list, or ask the user to free the ticket${claimable ? "" : "; do not work around it"}.`;
export const listedTwiceLine = (content: string, list: string) => `"${content}" is listed more than once in ${list}. Give each task its own title.`;
// A step marked done whose issue Kata refused to create.
export const noIssueDoneLine = (content: string, why: "create" | "restore" | "setup") => why === "restore"
	? `"${content}" is still closed as wontfix, so it cannot be completed: Kata refused to restore it. Send it as still open; once its issue is open, close it before marking it done.`
	: `"${content}" has no Kata issue yet, so it cannot be completed: ${why === "setup" ? "the plan could not be set up in Kata" : "Kata refused to create it"}. Send it as still open; once it has an issue, close that issue before marking it done.`;
export const listItemUnissued = (content: string) => `"${content}" has no Kata issue here, so it cannot be completed: send it as in_progress first.`;
// The same for a mirrored list, where only another title makes a step of one's own.
export const leftItemDoneLine = (content: string) => `"${content}" has no Kata issue here, so it cannot be completed: it was left open under the old plan. Leave it as it was; a step of your own takes another title.`;
export const newItemDoneLine = (content: string, list: string) => `"${content}" is not in ${list} yet: add it as pending first, then close its issue with kata close before marking it done.`;
// The same where finished steps the list no longer holds may be the one sent, reworded: only their own titles keep their issues.
export const retitledDoneLine = (content: string, titles: readonly string[], list: string) => `"${content}" is not in ${list}. A finished step keeps its title: send ${titles.map(title => `"${title}"`).join(" or ")} as completed. Only a different step is added as pending first.`;

// A federated spoke's hub that does not answer while the local daemon does: the todo tool does not retry, so it says to call again. The mirror's own lines name the hub and keep their retry wording.
export const HUB_UNREACHABLE = "Kata's hub is unreachable, so the call may not have gone through. Call it again once the hub answers.";
// The held plan parent while the hub does not answer; the step is retried on its own backoff.
export const heldHubOutageLine = (parent: string | undefined) => `plan parent${parent ? ` ${parent}` : ""} held; Kata's hub is unreachable, retrying`;
export const goLocalNotice = (outage: string | undefined, tool: string) => `Kata is unreachable${outage ? ` (${outage})` : ""}. ${tool} keeps a local plan and replays it into Kata when Kata returns.`;
export const adoptedParentClose = (parent: string) => `This session adopted ${parent} as its plan parent.`;
export const takeoverComment = (to: string, from: string, kind: string) => `Taken over by session ${to} from session ${from}, ${kind}.`;
export const movedPlanClose = (by: string) => `This session moved its plan to ${by}, in project ${projectOf(by)}; this parent held no completed work.`;
// The close message of an automatic parent whose session ended before any task was planned (Kata wants a wontfix message of 60 characters or more).
export const endedEmptyParent = (namespace: string, sessionId: string) => `${namespace.toUpperCase()} session ${sessionId}: session ended before it planned any task, so this parent held no work and is closed as wontfix.`;
// The agent's block or start met a question somebody else left on the issue.
export const questionStandsLine = (ref: string, noted: boolean) => `Kata: the question on ${ref} (work.attention) is not the plugin's, so it stays${noted ? "; your reason is in a comment" : ""}.`;
export const blockNoteBody = (reason: string) => `Blocked in the plan: ${reason}`;
export const replacedNoteBody = (note: string) => `work.attention_msg before the plan's wait replaced it: ${note}`;
export const parentQuestionLine = (ref: string) => `Kata: automatic parent ${ref} stays open: the question on it (work.attention) is unanswered.`;
export const endedParentComment = (namespace: string, sessionId: string, open: { ref: string; title: string }[]) =>
	`${namespace.toUpperCase()}: session ${sessionId} ended with ${open.length} task${open.length === 1 ? "" : "s"} still open, so this automatic parent is labelled needs-review and flagged for a person to decide what happens to ${open.length === 1 ? "it" : "them"}:\n${open.map(t => `- ${t.ref} ${t.title}`).join("\n")}`;
export const planParentBody = (namespace: string, sessionId: string) => `Todo plan from ${namespace} session ${sessionId}.`;
// A refused done: what Kata needs to close `ref`, where the evidence goes and how to hold the task instead.
// `noTest`: the work touched only docs or data (see `exercisedByNoTest`), so the evidence that fits it is named before a test. `leave`: a delegate is told to leave an unfinished issue open.
export const requireProofLine = (problem: string, ref: string, content: string, hold: string, seen?: string, options: { noTest?: boolean; delegate?: boolean } = {}) => `Kata needs ${problem} to close ${ref} ("${content}") as done; evidence is ${RULES.evidence}.${options.noTest ? ` This work touched only docs or data a test does not run: cite ${NO_TEST_EVIDENCE} before a test.` : ""} If it is not verified, block it instead. ${hold}${options.delegate ? ` ${REMAINING_LEAVES_OPEN}` : ""}${seen ? `\n${seen}` : ""}`;
// The one note for a done close that cites a test command the plugin never saw this actor run. `ran`: commands it did run, newest first. `settled`: the close already ran and succeeded. The close is never refused: Kata judges it.
export const testNotRunLine = (ref: string, test: string, ran: readonly string[], noTest: boolean, settled: boolean) => `Kata: your close of ${ref} cites test:${test.length > 160 ? `${clip(test, 160)}…` : test}, but the plugin saw no such command succeed in your session${ran.length ? ` (it saw: ${ran.map(text => `\`${text.length > 120 ? `${clip(text, 120)}…` : text}\``).join(", ")})` : ""}. ${settled ? "The close stands and Kata judges it" : "Kata judges the close"}; cite a command you ran, or${noTest ? " since you touched only docs or data," : ""} use ${NO_TEST_EVIDENCE}.`;
// The note on a ticket whose last item is done while open children outside this todo plan keep Kata from closing it.
export const ticketOutsidePlanLine = (why: string, open: number) => `${why} ${open !== 1 ? "They are" : "It is"} outside this todo plan, so close the ticket yourself once ${open !== 1 ? "they are" : "it is"} done.`;
// The reason a dropped or removed task is closed as wontfix with: Kata wants WONTFIX_MIN characters, so the plan's context pads the caller's reason.
export const wontfixMessage = (verb: string, parent: string, content: string, ref: string, change: Change) => `${verb} from the todo plan under ${parent}: "${content}" (${ref}). Reason: ${reasonSentence(change)} This task was intentionally retired from the plan without asserting completion.`;
export const noPhaseLine = (phase: string, names: string[]) => `No phase "${phase}". Phases: ${names.join(", ") || "none"}`;
// `tasks`: every item the name stands for when ambiguous, else the closest titles.
export const noTaskLine = (ambiguous: boolean, target: string, tasks: Task[]) => `${ambiguous ? "Ambiguous" : "No"} task "${target}". Tasks: ${tasks.map(t => `"${t.content}"${startsWithRef(t) ? "" : ` (${t.ticket ?? t.ref})`}${ambiguous ? ` in phase ${t.phase}` : ""}`).join(", ") || "none"}. ${ambiguous ? "Name one by its ref, or add `phase`." : "Name a task by its whole title or its ref."} Nothing changed.`;
export const otherPhaseLine = (target: string, phase: string, holding: string[]) => `Task "${target}" is not in phase "${phase}": it is in ${holding.map(name => `"${name}"`).join(", ")}. Nothing changed.`;
export const misnamedTaskLine = (op: string, given: string, orActive: boolean) => `${op} names its item in \`task\`, not in ${given === "task" ? "a blank one" : `\`${given}\``}, so nothing changed. Name it there${orActive ? ", or leave it out to mean the task in progress" : ""}.`;
export const planChildTicketLine = (content: string, ticket: string, child: string) => `"${content}" names ${ticket}, which is already the task "${child}" of this plan, so nothing changed. Work that task instead.`;
export const WORKSPACE_NEEDS_FOLDER = "workspace needs the folder of the repo the work is in, so nothing changed.";
export const workspaceFixedLine = (fixed: string) => `${fixed} fixes the plan parent, so workspace is not used and nothing changed.`;
export const lineNotKeptLine = (name: string | undefined, parent: string) => `The line for ${name ?? "a delegate"} did not stay in the body of ${parent}.`;
export const TAKEOVER_NEEDS_SESSION = "takeover needs a lead session with an id; nothing was taken over.";
export const TAKEOVER_NEEDS_TASK = "takeover needs the task it takes over; nothing was taken over.";
export const bodyNotForOpLine = (op: string) => `body is for init or append, not ${op}, so nothing changed.`;
export const INIT_NEEDS_LIST = "init needs list (phases with items) or items.";
export const APPEND_NEEDS_ITEMS = "append needs items.";
export const listAndItemsLine = (op: string) => `${op} takes \`list\` or \`items\`, not both. Nothing changed; send one of them.`;
export const notStartedLine = (content: string, why: string) => `"${content}" was not started: ${why.replace(/\.+$/, "")}.`;
export const nothingStartedLine = (content: string, why: string) => `Nothing was started: "${content}" ${why}.`;
export const phaseStaysLine = (content: string, ref: string, phase: string, why: string) => `"${content}" (${ref}) is still in phase "${phase}" in Kata, which refused to move it (${why.replace(/\.+$/, "")}). The next change to the list tries again.`;
export const phaseOrderUnsavedLine = (why: string) => `The new phase order was not saved (${why.replace(/\.+$/, "")}), so phase links keep the old order; send the list again.`;
export const linkRefusedLine = (ref: string, more: number, why: string) => `A phase link of ${ref}${more ? ` (and ${more} more)` : ""} was refused (${why.replace(/\.+$/, "")}) and is not retried until the plugin restarts.`;
export const linkWaitingLine = (ref: string, why: string) => `A phase link of ${ref} is refused (${why.replace(/\.+$/, "")}); it is tried again on each plan change.`;
export const blockedFirstLine = (content: string) => `"${content}" is blocked; unblock it first.`;
export const sentBackLine = (names: string) => `${names} went back to pending: one item of yours is in progress at a time. A delegate spawned on an item starts it, so parallel delegates need no start.`;

export const PIN_REF_NEEDS_REF = "/todo ref needs the Kata issue the todo plan serves: /todo ref <project>#<id>.";
export const PIN_REF_MAIN_ONLY = "/todo ref sets the main session's plan parent.";
export const pinRefFixedLine = (explicit: string, ref: string) => `KATA_REF is set to ${explicit}, which fixes the plan parent; ${ref} is not used.`;
export const pinRefKeptLine = (parent: string | undefined) => parent ? `This plan's parent is ${parent}; it is not changed.` : "This plan already has items and no parent issue; it is not changed.";
export const pinRefAlreadyLine = (parent: string) => `${parent} is already this plan's parent.`;
export const pinRefExplicitLine = (parent: string) => `${parent} is now this plan's parent, and it will not close automatically.`;
export const pinRefDoneLine = (parent: string) => `${parent} is now this plan's parent.`;
export const PIN_WORKSPACE_NEEDS_FOLDER = "/todo workspace needs the folder of the repo the plan's work is in: /todo workspace <folder>.";
export const PIN_WORKSPACE_MAIN_ONLY = "/todo workspace sets the main session's plan.";
export const pinWorkspaceAlreadyLine = (project: string, parent: string | undefined) => `The plan is already in ${project}${parent ? `, under ${parent}` : ""}.`;
export const pinWorkspaceStaysLine = (stays: string, project: string, folder: string) => `This plan has had tasks, so it stays in ${stays}. To plan in ${project}, start the next session in ${folder}.`;
export const pinWorkspaceDoneLine = (ref: string | undefined, project: string) => `${ref} is now this plan's parent, in ${project}.`;
export const commandFailedLine = (sub: string, arg: string, why: string) => `/todo ${sub} ${arg} failed: ${why}`;
export const commandUnavailableLine = (sub: string, commands: readonly string[]) => `/todo ${sub} is not available with Kata. Use /todo [${commands.join("|")}], or kata tui.`;
export const commandDoneMessage = (user: string, namespace: string) => `Marked done by ${user} through /todo in ${namespace}; the user attests the work is complete.`;
export const commandDropMessage = (user: string) => `dropped by ${user} through /todo`;
export const commandRmMessage = (user: string) => `removed by ${user} through /todo`;

// The prompt's stand-in for a contract Kata could not give: how the agent reads it itself. `source`: the configured contract source, else the command that prints it.
export const contractStubLine = (reason: string, how: { source: string } | { command: string }) =>
	`Kata contract is unavailable (${escapeMarkup(reason)}). Before using kata, ${"source" in how ? `read the configured contract source \`${escapeMarkup(how.source)}\`` : `run: ${how.command} quickstart --format contract`}`;
export const contractUnreadNotice = (reason: string, source: string | undefined) => source ? `Kata contract source \`${source}\` could not be read (${reason}).` : `Kata contract was unavailable (${reason}).`;
export const contractSourceMissingNotice = (source: string) => `Kata contract source \`${source}\` does not exist; Kata uses its built-in contract.`;
export const personalInboxNotice = (user: string) => `KATA_INBOX_USER=${user} is a personal inbox, so this session reads none. Use ${user}/<name> for a session inbox.`;
export const derivedInboxLine = (address: string) => `Kata: this session's Kata inbox is ${address}; a request sent there (\`kata notify <ref> --to ${quoteIfNeeded(address, /^[\w.@\/:-]+$/)}\`) reaches it.`;

// What the native-list mirror tells the user when Kata refused or missed part of a change to the host's list.
const retryClause = (again: boolean) => again ? "the next change tries again" : "nothing tries again";
const hubClause = (hub: boolean) => hub ? ": Kata's hub is unreachable" : "";
export const mirrorStatusFailedLine = (why: string, again: boolean, hub = false) => `Kata did not write the ticket's todo.status${hubClause(hub)} (${why}). The status was not written, and ${retryClause(again)}.`;
export const mirrorStartFailedLine = (content: string, why: string, again: boolean, hub = false) => `Kata added "${content}" but did not start it${hubClause(hub)} (${why}). The item is added, and ${retryClause(again)}.`;
export const mirrorLabelFailedLine = (content: string, why: string, again: boolean, hub = false) => `Kata did not add the ${NEEDS_REVIEW} label to "${content}"${hubClause(hub)} (${why}). The flag comment is on the task, and ${retryClause(again)}.`;
// The steps of an accepted list that have no Kata issue yet, which a replay on the next prompt or resume could not make: at most five titles.
export const planGapLine = (titles: readonly string[], list: string) => {
	const shown = titles.slice(0, 5).map(title => `"${title}"`).join(", "), more = titles.length > 5 ? ` and ${titles.length - 5} more` : "";
	return `Kata did not take ${titles.length === 1 ? "this step" : "these steps"} of ${list} yet: ${shown}${more}. ${titles.length === 1 ? "It has no ref, so it cannot" : "They have no refs, so they cannot"} be bound or delegated by ref until the next change or prompt creates ${titles.length === 1 ? "it" : "them"}.`;
};
export const mirrorOutageLine = (why: string, list: string, hub = false) => `Kata did not take the latest change to the todo list${hubClause(hub)} (${why}). The change stays in ${list}; the next change tries again.`;
export const mirrorRefusedLine = (why: string, stays: string) => `Kata refused the latest change to the todo list (${why}). ${stays}`;
// What stays after a refusal: `tasks` the items it concerned, `removed` how they were taken out of the list.
export function mirrorStaysLine(list: string, tasks: { content: string; ref?: string }[], removed: "task" | "ticket" | undefined): string {
	if (!tasks.length) return `The change stays in ${list}; the next change tries again.`;
	const names = tasks.map(t => `"${t.content}"`).join(", "), many = tasks.length > 1;
	if (removed === "ticket") return `${names} ${many ? "are ticket items" : "is a ticket item"}. Kata refused part of removing ${many ? "them" : "it"} from the plan; ${many ? "the tickets stay" : "the ticket stays"} open and ${many ? "need" : "needs"} no close, and if ${many ? "one was" : "it was"} in progress or blocked, Kata may still show it so.`;
	if (removed) return `${names} ${many ? "stay" : "stays"} open in Kata; close ${many ? "them" : "it"} there with ${tasks.map(t => `\`${wontfixCommand(String(t.ref))}\``).join(", ")}.`;
	// A task with no ref is one Kata refused to create: the next list asks for it again.
	const again = tasks.every(t => !t.ref) ? "with the next change to the list" : `only when ${many ? "it" : "that task"} changes in the list`;
	return `${names} ${many ? "stay" : "stays"} in ${list}. ${many ? "Each is" : "It is"} sent to Kata again ${again}.`;
}
// The comment on a plan task whose item the host's list marked completed with the issue naming an open PR, and the attention message beside it.
export const parkedComment = (content: string, list: string, pr: string) => `Todo item done: "${content}"\nMarked completed in ${list}: its work is done here and waits on ${pr}. The issue stays open; close it with the merged PR as evidence once the PR is merged.`;
// The comment on a ticket whose last item is done: it stays open. `delegated`: a delegate's item, so the note names no close command.
export const ticketItemDoneNote = (content: string, list: string, delegated: boolean) => `Todo item done: "${content}"\nMarked completed in ${list}: its work is done here. The ticket stays open${delegated ? "." : `; close it ${RULES.ticketClose}.`}`;
export const ticketItemDoneEarlierNote = (content: string, list: string) => `Todo item done: "${content}"\nMarked completed in ${list}; the ticket stays open while other items of it are open.`;
export const completedUnclosedFlag = (content: string, list: string) => `"${content}" was marked completed in ${list} without a Kata close, so it stays open. Close it with its evidence, or set it back to pending in ${list}.`;
export const removedFromListMessage = (list: string) => `removed from ${list}`;
export const droppedInListMessage = (list: string) => `dropped in ${list}`;
export const movedLeftFailedLine = (made: string, ref: string, content: string, why: string) => `Kata: the plan moved to ${made}, but closing ${ref} ("${content}") in ${projectOf(ref)} failed (${why}); close it with ${wontfixCommand(ref)}.`;
const FOUND_MERGED = "; the session start found its PR merged";
export const mergedCloseMessage = (content: string, url: string) => `Merged: ${content} (${url})${FOUND_MERGED}`;
// The PR an owed close was made for on finding it merged, read back from the close as it was saved; undefined: any other close.
export function mergedCloseUrls(message: string | undefined, evidence: readonly string[]): string[] | undefined {
	const urls = evidence.length && evidence.every(e => e.startsWith("pr:")) ? evidence.map(e => e.slice("pr:".length)) : undefined;
	return urls && message?.includes(`(${urls.join(", ")})${FOUND_MERGED}`) ? urls : undefined;
}
export const retireFailedMessage = (old: string, why: string) => `could not retire the empty automatic parent ${old}: ${why}`;
export const ticketItemDoneComment = (content: string, proof: string, evidence: readonly string[]) => `Todo item done: "${content}"\n${proof}\nEvidence: ${evidence.join(", ")}`;
export const COMPLETED_WHILE_DOWN = "Completed while Kata was unreachable; add evidence and close it.";
export const completedWhileDownLine = (content: string, ref: string) => `"${content}" was completed while Kata was unreachable: ${ref} stays open until it is closed with a message and evidence.`;
export const LIST_NOT_RECORDED = "Kata is unreachable: this list is not all recorded there yet.";
export const replacedByPlanMessage = (moved?: { project: string; parent: string }) => moved ? `replaced by a new todo plan in ${moved.project} (${moved.parent})` : "replaced by a new todo plan";
// What a refused done says of the attachments it had already linked: they stay linked and a retry reuses them. `attachments`: their evidence forms.
export const linkedKeptNote = (attachments: readonly string[], issue: string) => `. The task stays open; ${attachments.join(", ")} ${attachments.length === 1 ? "is" : "are"} already linked to ${issue}, and the same docbank: evidence on a retry reuses ${attachments.length === 1 ? "it" : "them"}.`;
export const refGuardRefusal = (kind: "shell" | "write", found: readonly string[]) => `Refused: this ${kind} call puts ${found.join(", ")} into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.`;
// What a recipient is told when its inbox section was non-empty and is empty now.
export const INBOX_EMPTY = "Kata inbox: empty now; the earlier requests need no action.";
export const INBOX_SECTION_CLEARED = "The Kata inbox section no longer lists any request. Requests delivered to you as separate messages still stand.";
// An inbox given again: a request it no longer lists is withdrawn.
export const inboxAgain = (inbox: string, told?: true) => `Replaces the earlier Kata inbox${told ? "; requests delivered to you as separate messages still stand" : ""}.\n${inbox}`;

// The blocked reason a task keeps: its PR's review, or the lead's own words, else the plan's tool says it is blocked.
export const blockedInPlanReason = (tool: string) => `Blocked in the ${tool} plan.`;
export const BLOCKED_IN_LOCAL_PLAN = "Blocked in the local plan.";
// The comment of a plan task's done close: what was said and the evidence cited.
export const taskDoneComment = (said: string, evidence: readonly string[]) => `Done: ${said}\nEvidence: ${evidence.join(", ")}`;
// The comment of a task whose replay from the local plan failed, flagged for review (a host whose list has no blocked status).
export const replayFailedReason = (status: string, why: string) => `Replaying "${status}" from the local plan failed: ${why}`;
export const replayFlagComment = (reason: string, list: string) => `${reason}\nThe task stays open: check it, then set it in ${list}.`;

// A call of several core ops that failed part way.
export const earlierChangesLine = "Earlier changes of this call may have been applied.";
export const nothingChangedLine = "Nothing was changed.";

// A whole list (OpenCode's `todowrite`, dsh's `todo_write`) refused against the Kata plan.
export const listRefusal = (problems: readonly string[], tail: string) => ["Refused: this list disagrees with the Kata plan. Nothing was changed.", ...problems.map(p => `- ${p}`), tail].join("\n");
// What a list's start says when the item stays pending: its ticket is held by the host's agent (`agent`: its name for one), or was and awaits the lead's review.
export const listStays = (agent: string) => ({
	held: (task: string, held: { ref: string; delegate: string }) => `"${task}" stays pending: its ticket ${held.ref} is held by your ${agent} ${held.delegate}. Once the ${agent} lets go, send the item pending, then in_progress, to start it.`,
	unstarted: (task: string) => `"${task}" stays pending: your ${agent} had it, and the hand-back is for you to review. Send the item pending, then in_progress, to start it.`,
	skipped: (wrote: boolean) => `${wrote ? "The rest of the list was written. " : ""}Point each item above at an open ticket of yours, drop its ref to make it a plain item, or leave it out.`,
});
export const listItemGone = (content: string) => `Kata: "${content}" has no issue in this plan any more (deleted, moved or renamed in Kata), so nothing was written for it. Leave it out; add it again in a later list only for a new issue.`;
export const listPlanTail = (plan: string) => `The current Kata plan is below. Send it again with your changes applied on top:\n${plan}`;
export const LIST_BLANK_ITEM = "an item has blank content";
export const listRepeatedItem = (content: string) => `"${content}" appears more than once`;
export const listSharedTicketItem = (content: string, tool: string) => `"${content}" appears in more than one phase naming the same ticket, so ${tool} cannot change it: ask the user to remove the duplicate item (for example from the session that made it), then send the list again`;
export const listNewItemCancelled = (content: string) => `"${content}" is new and cannot be cancelled: leave it out instead`;
export const listItemAlreadyClosed = (content: string, closed: string, sent: string, ref?: string) => `"${content}" is already ${closed} in Kata and cannot be sent as ${sent}: to do it again, ${ref ? `run \`kata reopen ${shellRef(ref)}\` and send it as in_progress, or ` : ""}send it under a new title`;
export const listItemReopened = (content: string) => `"${content}" was reopened in Kata after it was finished, so it is not closed again: send it as in_progress, then complete it with a new message and evidence`;
export const listItemReopenedDropped = (content: string) => `"${content}" was reopened in Kata after it was dropped, so it is not dropped again: send it as in_progress, then cancel it with a new reason if it is still not wanted`;
// dsh's list carries no proof, so a reopened task is finished again by a close in the shell.
export const listItemReopenedClose = (content: string, ref: string, closed: "completed" | "abandoned") => `"${content}" was reopened in Kata after it was ${closed === "abandoned" ? "dropped" : "finished"}: send it as in_progress, and once it is done${closed === "abandoned" ? "" : " again"}, close it with a new message and evidence (${closeCommand(ref)}) and send it completed`;
export const listCancelNeedsReason = (content: string) => `"${content}" cannot be cancelled without a reason`;
export const listCompleteNeedsProof = (content: string, problem: string, cited?: string) => `"${content}" cannot be completed without ${problem}${cited ? `\n  ${cited}` : ""}`;
export const listBackToPending = (content: string) => `"${content}" is in progress and cannot go back to pending: to pause it, keep it in_progress and set blocker`;
export const listItemMissing = (content: string, listed: boolean) => listed
	? `"${content}" is missing from the list: keep it, or mark it cancelled with a reason`
	: `"${content}" was added to the Kata plan outside this session and is requested work: send it back unchanged`;
// What a close message of a plan task (or of a ticket item) ends with, naming it.
export const taskTail = (kind: "task" | "item", content: string, ref: string) => `(${kind}: ${content}; ${ref})`;
