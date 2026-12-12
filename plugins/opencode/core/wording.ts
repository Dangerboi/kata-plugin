// Generated from core/wording.ts; edit there.
import { EVIDENCE, heldMessage, itemTicket, PROOF_MIN, WONTFIX_MIN, type Change, type Plan, type Task } from "./model";
import { LEAVE_OPEN } from "./delegate-text";
import { type Status } from "./status";
import { LIMITS } from "./limits";
import { projectOf } from "./refs";
// What the model is told of Kata's evidence: the `<kind>:<value>` forms of the types it supplies, and the close flags that take them,
// the test form first, the rest as alternatives, the limited ones last.
const EVIDENCE_FORMS = EVIDENCE.filter(e => e.hint).map(e => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
const TEST_FLAG = "--test '<command>'";
const CLOSE_EVIDENCE_FLAGS = (() => {
	const others = EVIDENCE.filter(e => e.flag && e.kind !== "test");
	const flags = [...others.filter(e => !e.note), ...others.filter(e => e.note)].map(e => e.note ? `${e.flag} for ${e.note}` : e.flag!);
	return `${TEST_FLAG} (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
})();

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
	// The rules the host's prompt carries for its own list (`listRules`), for the lead or a delegate; "" for a host whose tool description carries them.
	todoRules(lead: boolean): string;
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
	reminderStop: string;
	// What the reminder calls the open items, as in "Open Kata <tasks> under <parent>".
	tasks: string;
	// What a failed close or comment waits for, as in "retries it on the next <call>".
	nextCall: string;
}

export const TODO_ADVICE: ToolAdvice = {
	dropFirst: "Call todo drop for them first, in an earlier call, then init again; or keep them in the list.",
	appendFirst: "Keep them in the list; or call todo append for them and then todo drop, in earlier calls, then init again.",
	doneAgain: "Then call todo done again.",
	unresolved: "Fix it with todo rm and append (name an open ticket of yours), or drop the ref to make it a plan task.",
	reminderNext: "Continue, or update the plan: done with evidence, block with a reason when waiting, or drop with a reason.",
	reminderStop: "If the user asked you to stop or pause, block the remaining tasks with that reason and stop.",
	tasks: "todo tasks",
	nextCall: "todo call",
};

// The clause a host whose delegates read a `Kata task: <title>` line in the spawn text gives a spawn whose item is held.
export const OWN_ITEM = `give this work its own item with a "Kata task: <title>" line`;

// What the hosts with a list of their own (no ops) word the same way: a spawn's `Kata task:` line, the agent's `kata claim` read as the plan parent,
// and child issues made with `kata create`. A host overrides what its own tool changes, and gives the rest of `ToolWording`.
export const OWN_LIST_WORDING: Pick<ToolWording, "ownItem" | "feedsClaims" | "planUnder"> = {
	ownItem: OWN_ITEM,
	feedsClaims: true,
	// The plan already has its parent when this is read, and a parent never changes: work several items share is split into child issues of the ticket.
	planUnder: ticket => `create each one with kata create --parent ${ticket}`,
};

// The `todo` tool of pi, which takes ops. (omp's own tool takes the same ops, but has no takeover or ref parameter: see NATIVE_WORDING.)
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
	bind: ref => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${ref}\``,
	planIn: folder => `call todo op=init with workspace: "${folder}" (replace: true closes this plan's open tasks as replaced)`,
	advice: TODO_ADVICE,
	todoRules: () => "",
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
	bind: ref => `the bare \`kata claim ${ref}\` or the user's \`/todo ref ${ref}\``,
	// The user's `/todo workspace` moves only a plan that has had no task yet, as `/todo ref` binds only the session's first plan.
	planIn: folder => `start the next session in ${folder}, or before a session's first plan ask the user to run /todo workspace ${folder}`,
	todoRules: lead => listRules({
		list: "todo list", item: "task", done: "done", tick: "call todo done",
		hold: "leave the task and its issue open", holdNote: lead => lead ? " With work.pr_url set, todo done is accepted and the task stays open until the PR merges; close it then." : "",
		drop: "todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.",
		parent: `before the first init, run \`kata claim <ref>\` (${CLAIM_SHAPE}) or ask the user to run \`/todo ref <ref>\` for`,
		delegate: () => RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" }),
	}, lead),
};

// What every host's tool description says the same way; each host's description puts the rest in the words of its own tool.
// A description holds only what the tool itself needs and no refusal or result line says at the moment it matters: the general Kata
// rules are Kata's contract (`RULES.contract` points at it), which the session gets from Kata's hook or from the plugin.
// The functions take the host's words: what an item is called, how its work is held, what a spawn's text is called.
export const RULES = {
	summary: "Track multi-step work as a todo list stored in Kata.",
	// A Docbank file is not in `EVIDENCE`: omp's close command (`closeCommand`) runs Kata's own close, which takes no `docbank:` value; the plugin's `done` links it first.
	evidence: `${EVIDENCE_FORMS}, docbank:<node-id|/absolute/path> (Docbank file)`,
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
	delegate: (host: { list: string; where: string; title: string; agent: string }) => `Delegate: put the work in the ${host.list} and name its item in ${host.where} by its exact ${host.title} in quotes or its ref, else the ${host.agent} is untracked. A bound ${host.agent} closes its own issue unless ${host.where} says "${LEAVE_OPEN}".`,
	refusal: "A refusal says what to do next: follow it.",
	// `hold` is what the host's agent does with the work while its PR is open.
	openPr: (hold: string) => `An unmerged PR is not evidence: ${hold}; run \`kata meta set <ref> work.pr_url <url>\` yourself.`,
	// The same for a host whose tool has `block`: the plugin records the PR and closes the task once a later session start finds it merged.
	openPrBlock: (hold: string) => `A PR that is not merged yet is not evidence: ${hold}, with \`evidence: ["pr:<url>"]\`; the plugin records it and closes the task once a resumed session finds the PR merged.`,
	// `how` follows the clause: a host whose tool has no `takeover` parameter gives "" and names the user's command in `repeat`.
	takeover: (repeat: string, how = " with `takeover: true`") => `If that session crashed or was killed (or the user says so), ${repeat}${how}; never take over work another session may still be doing.`,
	// When a ticket item's ticket is closed: the prompt rule, the lead's own ticket-done line and the native-done note all say it this way (a subagent's ticket-done line says it in fewer words).
	ticketClose: "once its work is reviewed and merged into the base branch",
};

const OPEN_PR_BLOCK = RULES.openPrBlock("block the task instead of marking it done");

export const TODO_PARAMS = {
	list: "phases for init",
	task: "verbatim task content or Kata ref",
	items: "tasks for flat init or append",
	reason: "blocker note for block",
	ref: "existing Kata issue the plan serves (init)",
	workspace: "init: another repo's folder the work is in; the plan goes in its Kata project",
	replace: "init: replace a plan that still has open tasks (they close as wontfix)",
	takeover: "start/done/drop/rm/block/unblock: take over tasks a crashed or killed session started",
	message: "done: the proof; drop/rm: reason; init without ref: title for the automatic parent",
	body: "init without ref: body for the automatic parent; append of one item: body for that task",
	evidence: `required for done: ${RULES.evidence}. ${OPEN_PR_BLOCK}`,
};

export const DESCRIPTION = `${RULES.summary} Name a task by its text or ref, no generated IDs; lost it: view. init and done start the next pending plain task.
Init before work with 3+ steps or several requests, and ${RULES.parent("pass `ref` for")}
- done closes the task's issue. It needs \`evidence\` (${RULES.evidence}) and ${RULES.proof}. ${RULES.hold("block with a reason; none if delegated")}
- drop/rm close the issue as wontfix (ticket item: a comment only).
- ${RULES.contract("a plan item")}
- ${RULES.ticketItem("done")}
- ${RULES.delegate({ list: "plan", where: "the delegate's task text", title: "title", agent: "delegate" })}
${RULES.refusal}`;

// The shared start of the `kata close --done` commands that `closeCommand` and the ticket-done line show the model.
const closeStart = (ref: string) => `kata close ${ref} --done --message`;
export const closeCommand = (ref: string) => `${closeStart(ref)} '<what changed and how it was verified, ${PROOF_MIN}+ characters>' ${CLOSE_EVIDENCE_FLAGS}`;
// A native host's open item as a row that names it by its Kata ref: the item's text without the ticket's ref that a ticket item starts with (the row prints that ref itself).
export const itemRow = (content: string, ref: string): { ref: string; text: string } => ({ ref, text: itemTicket(content)?.action ?? content });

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
export const wontfixCommand = (ref: string) => `kata close ${ref} --wontfix --message '<${WONTFIX_MIN}+ characters>'`;

// How the model is told to run `kata claim` so the plugin reads it as the plan parent, in the prompt rule and in the claim notice: a narrower form than
// core/shell.ts `proven` accepts (a command before the claim is read too), so the notice understates what the plugin reads; the wording is the issue's own.
export const CLAIM_SHAPE = "alone or with only `&&` commands after it";

// The Kata lines a todo result carries after the list: what the plugin did in Kata for the call. One kind per sentence; `ref` is the
// issue (a ticket's own ref for an item naming one), `content` the task's text.
export type ClaimWhy = "fixed" | "unread" | "folder" | "kept" | "refused" | "pending";
export type TodoNotice =
	| { kind: "closed"; ref: string; content: string }
	| { kind: "ticket-open"; ref: string; content: string }
	| { kind: "ticket-done"; ref: string; content: string; by?: string }
	| { kind: "ticket-leave"; ref: string; content: string }
	| { kind: "closing"; ref: string; content: string; ticket: boolean }
	| { kind: "waiting"; ref: string; content: string; ticket: boolean }
	| { kind: "delayed"; ref: string; content: string }
	| { kind: "failed"; ref: string; content: string; ticket: boolean; reason: string }
	| { kind: "auto-parent"; ref: string; closed: boolean }
	// A ticket item the mirror left out of Kata: `why` it was not tracked.
	| { kind: "unresolved"; ref: string; content: string; why: "missing" | "closed" | "held" }
	// A parent the plugin did not make. `claim`: whether the host's agent is told to claim it (`feedsClaims`).
	| { kind: "parent-unowned"; ref: string; claim: boolean }
	| { kind: "parent-open"; ref: string }
	// A line queued through the lead notice channel (`./lead-notices`), worded by its feature.
	| { kind: "lead"; line: string }
	// A settled delegate's finding: the handle of the comment that holds it, for the lead to pass on or read.
	| { kind: "finding"; name: string; ref: string; handle: string; outcome: "completed" | "failed" | "aborted" | "ended" }
	// A delegate that failed before it ran a tool or answered: it left no comment, so there is no finding to name. `reason` is the host's own words, else its code.
	| { kind: "delegate-failed"; name: string; reason: string }
	// `now`: told at its spawn, while it runs, instead of after it exited.
	| { kind: "untracked"; name: string; title?: string; ref?: string; now?: true; parent?: { ref: string; auto: boolean } }
	// A plan item made by an agent's `Kata task:` line.
	| { kind: "item-made"; name: string; title: string; ref: string }
	// `itemRef`: the qualified ref a list item can name, when the claimed id is known well enough to qualify it.
	| { kind: "claim"; ref: string; itemRef?: string; parent?: string; why: ClaimWhy; reason?: string };

// Why a claim is not the plan parent, as the clause after the colon; undefined while the plugin is still looking it up or the claim is not the issue's to tell.
function claimReason(n: Extract<TodoNotice, { kind: "claim" }>): string | undefined {
	switch (n.why) {
		case "fixed": return "KATA_REF fixes it";
		case "kept": return "a claim sets the parent only of the session's first plan, and this plan already has items";
		case "unread": return `the plugin reads \`kata claim\` only when it runs ${CLAIM_SHAPE}`;
		case "folder": return "the plugin did not know the folder the claim ran in (a `cd` it cannot follow)";
		case "refused": return `the plugin could not adopt it: ${(n.reason ?? "Kata refused").replace(/\.+$/, "")}`;
		case "pending": return "the plugin had not finished looking it up, and a claim sets the parent only of the session's first plan";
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
	const fix = n.why === "refused" ? "Bind it with `todo init` and `ref` only if it is yours" : `Bind it with ${wording.bind(n.ref)}`;
	return `Kata: ${n.ref} is not the plan parent${n.parent ? `, which stays ${n.parent}` : ""}: ${claimReason(n)}. ${fix}.`;
}

// How many look-alikes one line names, and how long each quoted title runs.
export const LOOKALIKES_NAMED = 3;
const LOOKALIKE_TITLE_MAX = 80;
// The line for a new plan task that repeats open issues outside the plan. Titles are untrusted text: whitespace collapsed, capped and markup-escaped.
export function lookalikeLine(task: { ref: string; content: string }, alike: { ref: string; title: string }[]): string {
	const quoted = (title: string) => {
		const text = title.replace(/\s+/g, " ").trim();
		return `"${escapeMarkup(text.length > LOOKALIKE_TITLE_MAX ? `${text.slice(0, LOOKALIKE_TITLE_MAX - 1)}…` : text)}"`;
	};
	const named = alike.slice(0, LOOKALIKES_NAMED).map(a => `${a.ref} (${quoted(a.title)})`).join(", ");
	return `Kata: new task ${task.ref} (${quoted(task.content)}) looks like open issue${alike.length > 1 ? "s" : ""} ${named}; if it is the same work, name that issue as a ticket item (\`${alike[0].ref}: <action>\`) instead.`;
}

// The line of a native host's todo result whose mirror pass had not answered by the wait's end, for a list that adds a task.
export const REFS_PENDING = "Kata: refs not assigned yet; they come with the next prompt.";

// The lead's line when it, or one of its delegates, writes in a folder whose `.kata.toml` names another project than the plan's: once per project and plan.
export const workFolderLine = (project: string, folder: string, planProject: string, w: ToolWording) =>
	`Kata: this work is in ${project} (${folder}); the plan is in ${planProject}. To plan there, ${w.planIn(folder)}.`;

// The lead's line when a tracked delegate works in a folder of another project than its issue's: once per plan parent and project. The plugin changes nothing.
export const delegateFolderLine = (name: string, folder: string, project: string, ref: string, parent: string) =>
	`Kata: ${name} works in ${folder}, in project ${project}, and its issue ${ref} is in ${projectOf(ref)}. To track it in ${project}, run \`kata create --project ${project} --parent ${parent} --body "Part of plan ${parent}: <what it is for>" "<title>"\` (without --parent if Kata refuses the link with 409 federated_read_only, naming the plan in the body), plan it as a ticket item \`${project}#<id>: <action>\` and delegate that.`;

// Plan items made in one call whose text cites a ticket: each got its own issue, related to the cited one.
export const citedLine = (items: readonly { item: string; cited: string; ref: string }[]) =>
	`Kata: ${items.map(i => `"${i.item}" cites ${i.cited} and got its own issue ${i.ref}`).join("; ")}. To work a cited ticket itself, drop its item and append "${items.length === 1 ? items[0].cited : "<ticket>"}: <action>".`;

export const markerNoPlanLine = (name: string, title: string, planFirst: string) => `Kata: subagent ${name} has a "Kata task: ${title}" line, but the plan has no parent issue yet, so no item was made and it runs untracked. ${planFirst}`;
export const markerRemovedLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which was removed from the plan, so it ran untracked with ${ref} as context. To work it again, append "${title}" to the plan.`;
export const markerLocalLine = (name: string, title: string) => `Kata: subagent ${name} has a "Kata task: ${title}" line, but the plan is local (Kata was unreachable when it was made), so no item was made and it runs untracked.`;
export const markerTakenLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which another agent already works or holds, so it ran untracked with ${ref} as context.`;
export const markerWaitingLine = (name: string, title: string, ref: string, pr?: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which is done and waits on ${pr ? `the merge of ${pr}` : "its PR"}, so it ran untracked with ${ref} as context. For new work, plan it as an item of its own.`;
export const markerClosedLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which is closed, so it ran untracked with ${ref} as context. To work it again, reopen it (\`kata reopen ${ref}\`) and name it in the prompt.`;
// A held close the plugin dropped because the item has other open children, which no agent of the run closes: the note on the item and the lead's line.
export const heldStuckNote = (ref: string, others: readonly string[]) => `The close held for ${ref} was dropped: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} still open and no agent of the run closes ${others.length === 1 ? "it" : "them"}, so the held close would wait for good. ${ref} stays open and needs review: close ${others.length === 1 ? "that child" : "those children"}, then close ${ref}.`;
export const heldStuckLine = (ref: string, others: readonly string[]) => `Kata: ${heldStuckNote(ref, others)}`;

export function todoNoticeLine(n: TodoNotice, advice: ToolAdvice = TODO_ADVICE): string {
	switch (n.kind) {
		case "auto-parent": return n.closed ? `Kata: the plan has no open task left. Parent ${n.ref} is automatic and the plugin has closed it.` : `Kata: the plan has no open task left. Parent ${n.ref} is automatic: the plugin closes it itself once delegated work settles, so ignore Kata's parent_ready hint to close it.`;
		case "lead": return n.line;
		case "unresolved": return `Kata: item "${n.content.replace(/\s+/g, " ").trim()}" is not tracked: ${n.why === "missing" ? `${n.ref} was not found (kata show)` : n.why === "closed" ? `${n.ref} is already closed, and the plugin never reopens a ticket` : `${n.ref} is held by another actor, teammate or session`}. ${advice.unresolved}`;
		case "finding": return `Kata: ${n.name} ${n.outcome === "failed" ? "failed" : n.outcome === "aborted" ? "was aborted on" : "finished"} ${n.ref}; its finding is ${n.handle}`;
		case "delegate-failed": return `Kata: ${n.name} failed before it ran a tool or answered, and left no comment: ${escapeMarkup(n.reason)}`;
		case "untracked": {
			if (n.parent) return `Kata: ${n.parent.ref} is this session's plan parent and can't be delegated (subagent ${n.name} named it); ${n.parent.auto ? "it closes when its children close (or close it yourself)" : "it never closes by itself, so close it yourself"}. Plan the work as an item and delegate that.`;
			const how = `name a plan item by its exact title or ref to track it, or a "Kata task: <title>" line for work with no item yet${n.now ? "; this run stays untracked, so relaunch it with the item named to track it" : ""}.`;
			return `Kata: subagent ${n.name} ${n.now ? "runs" : "ran"} untracked: its task text named no plan item or ticket. ${n.title ? `It looks like "${n.title}"${n.ref ? ` (${n.ref})` : ""}; ${how}` : `${how[0].toUpperCase()}${how.slice(1)}`}`;
		}
		case "item-made": return `Kata: subagent ${n.name} added plan item "${n.title}" (${n.ref}) from its "Kata task:" line.`;
		case "claim": return claimLine(n);
		case "parent-unowned": return `Kata: parent ${n.ref} has no owner, and the plugin claims only the issues it makes${n.claim ? `: run \`kata claim ${n.ref}\` to own it` : ""}.`;
		case "parent-open": return `Kata: the plan has no open task left. Parent ${n.ref} is not the plugin's, so it stays open: close it yourself once its own work is done and verified.`;
	}
	const named = `${n.ref} ("${n.content.replace(/\s+/g, " ").trim()}")`, reopen = `kata reopen ${n.ref}`;
	switch (n.kind) {
		case "closed": return `Kata: closed ${named} as wontfix (reopen with ${reopen}).`;
		case "ticket-open": return `Kata: ticket ${named} stays open; dropping its item only commented on it.`;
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

// What a host's own list is called and done with, in the rules of its prompt.
export interface ListWords {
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
	// How an item is dropped: the command that closes its issue as wontfix, and what happens to the item.
	drop: string;
	// A clause the host adds after "A subagent closes the item you delegated to it".
	delegateNote?: string;
	// The clause that follows "before the first <tool>, run `kata claim <ref>`" for the plan parent, a lead's; absent: the host names the parent elsewhere.
	parent?: string;
	// The bullet that tells the agent how to delegate an item; absent: this recipient does not delegate.
	delegate?(lead: boolean): string | undefined;
	// Replaces the first line and the ticket sentence, for a host whose list does not fit the common words.
	intro?(lead: boolean): string;
	ticket?(lead: boolean): string;
}

// The prompt section of a host whose own list is mirrored into Kata: what the list does in Kata and the rules nothing refuses.
// The rest (a list that leaves a task out, a claim that is not the parent, a task another session holds) is said by the refusal or the `Kata:` line it meets.
// A delegate closes the ticket it was assigned itself, so only the lead is told that a ticket item is done with its ticket left open.
export function listRules(w: ListWords, lead: boolean): string {
	const delegate = w.delegate?.(lead);
	const ticket = w.ticket?.(lead) ?? (lead
		? `is different: mark it ${w.done} once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.`
		: `works the same for the ticket you were assigned: its last open item needs the ticket closed first. For another ticket, mark the item ${w.done} once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report.`);
	return [
		w.intro?.(lead) ?? `Your ${w.list} is mirrored into Kata: each ${w.item} is a Kata issue under one parent issue.`,
		`- Close before ${w.done}: run ${closeCommand("<ref>")}, then ${w.tick} (refused while the ${w.item} is open in Kata).${delegate ? ` A subagent closes the ${w.item} you delegated to it${w.delegateNote ?? ""}.` : ""} An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${ticket}`,
		`- ${RULES.openPr(w.hold)}${w.holdNote?.(lead) ?? ""}`,
		`- ${w.drop}`,
		`- ${RULES.contract(`a ${w.item}`, "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
		...(lead && w.parent ? [`- Plan parent: ${RULES.parent(w.parent)}`] : []),
		...(delegate ? [`- ${delegate}`] : []),
		`- There is no blocked status. To record a wait, run \`kata comment <ref> --body-stdin <<'EOF'\`, then what you wait for, then a line holding only \`EOF\`; leave the ${w.item} as it is.`,
		RULES.refusal,
	].join("\n");
}

export const unresolvedRefLine = (ref: string) => `Kata: ${ref} in a subagent's task text is no Kata issue (a GitHub ref, say), so it was read as text and bound nothing. To have a subagent work a Kata ticket, write "task: <ref>".`;

// ---- the plan as text: the todo result, the prompt's plan section, the reminder

/** Request text must not close `<kata_inbox>` or open a tag: `&`, `<`, `>` become entities. */
export const escapeMarkup = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const MARK: Record<Status, string> = { pending: "[ ]", in_progress: "[/]", completed: "[x]", abandoned: "[~]", blocked: "[!]" };
// The plan view lists an item as '<content> (<ticket or ref>)'; a name copied from it names that item.
// A ticket item's text already starts with its ticket's ref, so the suffix would print it twice.
export const withRef = (task: Task) => `${task.content} (${task.ticket ?? task.ref})`;
export const startsWithRef = (task: Task) => task.content.startsWith(task.ticket ?? task.ref);
export const listedName = (task: Task) => startsWithRef(task) ? task.content : withRef(task);
export const whyDropped = (change: Change) => change.message || change.reason || "no longer needed";
// The comment a ticket gets when its item leaves the plan: a drop never closes a ticket.
export const leftPlan = (verb: "Dropped" | "Removed", task: Task, change: Change) => `${verb} from the todo plan: "${task.content}". Reason: ${whyDropped(change)}. The ticket stays open.`;
export const delegatedMessage = (kind: "task" | "ticket", ref: string, wording: ToolWording) => `Kata ${kind} ${ref} is delegated. Its subagent must manage and close it. ${wording.refresh}`;

export function phasesOf(tasks: Task[]): { name: string; tasks: Task[] }[] {
	const phases: { name: string; tasks: Task[] }[] = [];
	for (const task of tasks) {
		let phase = phases.find(p => p.name === task.phase);
		if (!phase) phases.push((phase = { name: task.phase, tasks: [] }));
		phase.tasks.push(task);
	}
	return phases;
}


// What a pending plain task a subagent handed back shows: it is no plain pending item, a report waits for the lead. A task the lead started or
// a new delegate holds is no longer the hand-back's (its label and message stay until that run closes or hands back again).
const handedBackMark = (t: Task) => t.handedBack && t.status === "pending" ? ` — handed back by ${t.handedBack}: review its report` : "";

// `delegation` returns the mark for a task its subagent holds (empty for any other).
export function render(plan: Plan, wording: ToolWording, delegation: (task: Task) => string): string {
	if (plan.error) return `Kata state unavailable${plan.parent ? ` for ${plan.parent}` : ""}: ${plan.error}. ${wording.refresh}`;
	if (!plan.parent && !plan.local && plan.tasks.length === 0) return `No todo plan. ${wording.plan}`;
	if (plan.tasks.length === 0) return `Kata parent ${plan.parent}: no tasks.${plan.auto && wording.bind ? ` To plan under another issue, use ${wording.bind("<issue>")}.` : ""}`;
	const done = plan.tasks.filter(t => t.status === "completed" || t.waiting).length;
	const lines = [`${plan.local ? "Session-local plan (Kata is unreachable; it replays into Kata when Kata returns)" : plan.parent ? `Kata parent ${plan.parent}` : "Kata tickets (no parent issue)"}: ${done}/${plan.tasks.length} done`];
	for (const phase of phasesOf(plan.tasks)) {
		lines.push(`${phase.name}:`);
		for (const t of phase.tasks) lines.push(`  ${t.waiting ? MARK.completed : MARK[t.status]} ${listedName(t)}${t.waiting && t.prUrl ? ` — waiting on merge of ${t.prUrl}` : ""}${t.blocker ? ` — blocked: ${t.blocker}` : ""}${t.holder ? ` — started by session ${t.holder}` : ""}${delegation(t) || handedBackMark(t)}`);
	}
	return lines.join("\n");
}

// The mark of an open task a delegate holds, naming the delegate (`name`) where this session has one that runs.
export const delegatedMark = (name?: string) => name ? ` — delegated to ${name}` : " — delegated";

// The plan section of a prompt (a host with its own todo tracker has `nativePlanText` instead): "" when there is no plan.
export const todoSectionText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string) =>
	plan.parent || plan.tasks.some(t => t.ticket) ? `The ${wording.tool} tool is backed by Kata. Current plan:\n${render(plan, wording, delegation)}` : "";

// The plan section of a prompt for a host with its own todo tracker: "" when there is no plan.
export const nativePlanText = (plan: Plan, wording: ToolWording, delegation: (task: Task) => string) =>
	plan.parent || plan.local || plan.tasks.some(t => t.ticket) ? `Current plan (refs in parentheses):\n${render(plan, wording, delegation)}` : "";

// The end-of-turn reminder of the open tasks the lead works itself (`open`), the `count`th of the session. A host that escapes markup in the text it
// shows the model (`plain`) gets plain text and one instruction line.
export function reminderText(parent: string | undefined, count: number, open: Task[], plain: boolean, advice: ToolAdvice = TODO_ADVICE): string {
	const head = `Open Kata ${advice.tasks}${parent ? ` under ${parent}` : ""} (reminder ${count}/${LIMITS.maxReminders}):`;
	const list = open.map(t => `- ${listedName(t)} — ${t.status}${handedBackMark(t)}`);
	if (plain) return [head, ...list, "Continue, or update the plan: done with evidence, block or drop with a reason. If the user asked you to stop, block them with that reason."].join("\n");
	return [
		"<system-reminder>",
		head,
		...list,
		advice.reminderNext,
		advice.reminderStop,
		"</system-reminder>",
	].join("\n");
}

// Why Kata work on an issue is refused before anything is written (see `OwnershipRefused`).
export const ownership = {
	changed: (ref: string) => `Kata issue ${ref} changed since the task was selected`,
	delegated: (ref: string) => `Kata issue ${ref} belongs to a delegate`,
	closed: (ref: string) => `Kata issue ${ref} is closed or unavailable`,
	teammate: (ref: string, assigned: string | undefined, own: string | undefined) => `Kata issue ${ref} belongs to teammate ${assigned || "(none)"}, not ${own || "(none)"}`,
	lost: (ref: string, actor: string) => `Kata issue ${ref} is no longer owned by ${actor}`,
	notOwned: (ref: string, actor: string, teammate: string | undefined) => `Kata issue ${ref} is not owned by actor ${actor} and teammate ${teammate || "(none)"}`,
	noRevision: (ref: string) => `Kata issue ${ref} has no valid metadata revision`,
	expiryChanged: (ref: string) => `Kata issue ${ref} changed while its claim expiry was being dropped`,
	claimChanged: (ref: string) => `Kata issue ${ref} changed while its claim was held`,
	// An issue another session of the lead's plan started: what refuses, and what the model may do about it.
	held: (ref: string, holder: string, retryTakeover: string): [why: string, advice: string] =>
		[heldMessage(ref, holder), `If that session crashed or was killed, ${retryTakeover}; the takeover is recorded on the issue.`],
};

// The tag each section is wrapped in where a host's prompt has no structure of its own.
export const PROMPT_TAGS = { contract: "kata_contract", inbox: "kata_inbox", assignment: "kata_binding", todo: "kata_todo" } as const satisfies Record<"contract" | "inbox" | "assignment" | "todo", string>;
export const PROMPT_SECTIONS = Object.keys(PROMPT_TAGS) as (keyof typeof PROMPT_TAGS)[];
export const tagged = (name: keyof typeof PROMPT_TAGS, text: string) => `<${PROMPT_TAGS[name]}>\n${text}\n</${PROMPT_TAGS[name]}>`;

// ---- sentences of the engine's refusals and notices, which the model reads
export const noSessionIdLine = () => "Kata needs a real session id before creating an automatic parent.";
export const parentDeletedLine = (parent: string) => `Kata parent ${parent} was deleted, and this session's plan with it. Its tasks stay in Kata as they were.`;
export const changedBeforeRestartLine = (ref: string) => `Kata task ${ref} changed before restart.`;
export const EMPTY_DOCBANK = "A docbank: evidence names a Docbank file as docbank:<node-id|/absolute/path>; this one is empty, so nothing changed.";
export const docbankRaceLine = (issue: string | number) => `Kata issue ${issue} changed while its Docbank files were linked; nothing was closed.`;
export const ticketClosedLine = (ticket: string, content: string) => `Kata ticket ${ticket} ("${content}") is already closed; the plugin never reopens a ticket. Reopen it yourself if the work continues.`;
export const itemNotCreatedLine = (content: string, why: string) => `Todo item "${content}" ${why} Nothing was created.`;
export const unresolvableRefLine = (ref: string, why: string) => `names ${ref}, which Kata cannot resolve: ${why}.`;
export const ticketBlockedByChildrenLine = (ticket: string, open: number) => `Every todo item for ${ticket} is done, but ${open} open ${open > 1 ? "children block" : "child blocks"} closing it, so it stays open.`;
export const ticketRetriesLine = (why: string, open: number) => `${why} It closes once ${open > 1 ? "they are" : "that child is"} closed; the plugin retries when ${open > 1 ? "they close" : "it closes"} during this session.`;
export const severalActiveLine = (contents: string[]) => `Several tasks are in progress (${contents.map(c => `"${c}"`).join(", ")}); name the task.`;
export const NAME_THE_TASK = "Name the task (verbatim content or Kata ref).";
export const INIT_REF_AND_WORKSPACE = "init takes ref or workspace, not both: ref names an existing parent, workspace the folder whose project gets a new one. Nothing changed.";
export const WORKSPACE_NEEDS_KATA = "Kata is unreachable, so the plan is kept locally and has no project yet; workspace needs Kata. Nothing changed.";
export const noKataTomlLine = (folder: string) => `${folder} has no .kata.toml naming a Kata project (looked for up to its git root), so nothing changed. Run kata init there, or leave workspace out.`;
export const explicitParentKeepsLine = (parent: string, project: string) => `The plan's parent ${parent} was named explicitly, so workspace does not replace it and nothing changed. To plan in ${project}, name an issue there as the parent instead.`;
export const closeDroppedLine = (ref: string, reason: string) => `Kata: the close held for ${ref} was dropped because ${reason}. The item stays open.`;
export const initDelegatedLine = (refs: string[]) => `init refused: ${refs.length} ${refs.length === 1 ? "task is" : "tasks are"} delegated (${refs.join(", ")}). Wait for ${refs.length === 1 ? "it" : "them"}, or append instead.`;
export const leavesOutHeldLine = (held: { status: Status; content: string; holder?: string }[], wording: ToolWording) => `The new list leaves out tasks another session started, so nothing changed:\n${held.map(t => `- ${MARK[t.status]} ${t.content} (session ${t.holder})`).join("\n")}\nIf that session crashed or was killed, take them over first (${wording.takeOverFirst}), or keep them in the list.`;
export const leavesOutOpenLine = (open: { status: Status; content: string }[], wording: ToolWording) => `The new list leaves out open tasks, so nothing changed:\n${open.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\n${wording.leftOut}`;
export const BODY_NO_AUTO_PARENT = "body is for the automatic parent init creates, and this init creates none (the plan already has a parent, or every item is a ticket item), so nothing changed. Drop body.";
export const BODY_WITH_REF = "body is for the plan parent init creates, and init with ref uses an existing issue as the parent, so nothing changed. Drop body or ref.";
export const BODY_SEVERAL_ITEMS = "body is one task's body, and append with several items would give it to each, so nothing changed. Append one item per body.";
export const BODY_TICKET_ITEM = "body is for a task the plugin creates, and a ticket item uses its ticket's issue, so nothing changed. Drop body.";
export const replayFailedLine = (why: string) => `Kata is reachable again, but the local plan could not be replayed into it: ${why}`;
export const initTakeoverLine = (wording: ToolWording) => `init does not take tasks over, so nothing changed. Take them over first (${wording.takeOverFirst}), then init.`;
export const BLANK_NAMES = "Task and phase names must not be blank.";
export const WORKSPACE_TICKETS_ONLY = "workspace places the plan's parent issue, and a plan of only ticket items has none, so nothing changed. Leave workspace out.";
export const workspaceLeavesOpenLine = (project: string, parent: string, left: { status: Status; content: string }[]) => `init with workspace makes a new plan in ${project}, and the open tasks of ${parent} would stay in ${projectOf(parent)}, so nothing changed:\n${left.map(t => `- ${MARK[t.status]} ${t.content}`).join("\n")}\nTo close them there as replaced, call init again with replace: true.`;
export const refConflictLine = (ref: unknown, target: string) => `Kata init ref ${ref} conflicts with the explicit binding ${target}; neither plan was replaced.`;
export const noPlanYetLine = (wording: ToolWording) => `No todo plan yet. ${wording.planFirst}`;
export const ambiguousLocalLine = (content: string) => `Ambiguous local task "${content}"; no task was appended.`;
export const IDENTITY_CHANGED = "Kata agent identity changed; use this worker's own extension context.";
export const mergedHeldLine = (url: string, named: string) => `Kata: PR ${url} is merged; closing ${named} is held until its child issues of Workflow agents close, and the plugin closes it then.`;
export const mergedDelayedLine = (url: string, named: string) => `Kata: PR ${url} is merged; closing ${named} is delayed by Kata's close limit, and the plugin closes it later.`;
export const mergedTicketOpenLine = (url: string, named: string, ticket: string) => `Kata: PR ${url} is merged; the plugin marked ${named} done, and ${ticket} is still open.`;
export const mergedClosedLine = (url: string, named: string) => `Kata: PR ${url} is merged; the plugin closed ${named} as done.`;
export const ticketDropCitedLine = (ticket: string, cited: { reason: string; flag: string }, by: string) => `A ticket item's drop or rm only comments on its ticket, so it cannot close ${ticket} as ${cited.reason}. Close the ticket yourself with \`kata close ${ticket} ${cited.flag} ${by} --message '<reason>'\`; nothing changed.`;
export const assignedIssueLine = (target: string, ref: string, command: string, quoted: string) => `"${target}" is your assigned issue ${ref}, not a task in your todo list: the tasks you plan are its sub-tasks. Finish it with Kata: ${command} close ${quoted} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>'. If you cannot finish it, ${command} meta set ${quoted} work.attention needs-human (or stuck), and say why in a comment.`;
export const gaveUpLine = (ref: string, attempts: number, code: string | undefined, why: string) => `The plugin gave up closing ${ref} after ${attempts} failed attempts (Kata error code: ${code ?? "none, not a Kata error"}): ${why}. Review it and close it yourself.`;
export const dropRefusedLine = (content: string, ref: string, open: string[], held: boolean) => `"${content}" cannot be dropped yet: Kata closes ${ref} only after its children${open.length ? `, and ${open.join(", ")} ${open.length === 1 ? "is" : "are"} still open` : ""}. Close ${open.length === 1 ? "it" : "them"} first.${held ? " Its held done stays; block the item to cancel it." : ""}`;
export const doneHeldLine = (content: string, ref: string, open: string[]) => `Done for "${content}" is held: ${open.join(", ")} ${open.length === 1 ? "is a child issue" : "are child issues"} of Workflow agents that shared it, and Kata closes ${ref} only after its children. It stays open; the plugin closes it with this evidence once ${open.length === 1 ? "that child closes" : "they close"}, unless you block the item first (Kata refuses a drop while its children are open).`;
export const heldRefusalLine = (t: { content: string; ref: string; holder?: string }, wording: ToolWording) => `"${t.content}": ${heldMessage(t.ref, t.holder!)}. Do not work around it. ${RULES.takeover(wording.takeOverFirst, "")}`;
export const listLeavesOutLine = (listed: string, advice: string) => `The new list leaves out tasks that are still open in Kata:\n${listed}\n${advice}`;
export const listLeavesOutUnlistedLine = (listed: string, advice: string) => `The new list leaves out tasks that are open in Kata but were never in your list:\n${listed}\n${advice}`;
export const delegatedDoneLine = (content: string, ref: string) => `"${content}" is delegated as ${ref}: its subagent holds it. Leave it, or wait for the subagent to finish.`;
export const closeFirstLine = (content: string, ref: string) => `"${content}" is open in Kata as ${ref}. Close it first: ${closeCommand(ref)}.`;
export const delegatedTicketLine = (content: string, ticket: string) => `"${content}" works ticket ${ticket}, which is delegated: its subagent holds it. Leave it, or wait for the subagent to finish.`;
export const closeTicketFirstLine = (content: string, ticket: string) => `"${content}" is the last open item of ticket ${ticket}, which is open in Kata. Close the ticket first: ${closeCommand(ticket)}.`;
export const ticketNotWritableLine = (content: string, why: string) => `"${content}": ${why}. Leave the item open or drop it from your list, or ask the user to free the ticket; do not work around it.`;
export const listedTwiceLine = (content: string, list: string) => `"${content}" is listed more than once in ${list}. Give each task its own title.`;
export const newItemDoneLine = (content: string, list: string) => `"${content}" is not in ${list} yet: add it as pending first, then close its issue with kata close before marking it done.`;
