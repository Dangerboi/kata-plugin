// Generated from core/wording.ts; edit there.
import { EVIDENCE, itemTicket, LEAVE_OPEN, PROOF_MIN, WONTFIX_MIN } from "./model";
import { escapeMarkup } from "./inbox";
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
	// What the host calls its own todo list in the notes and comments the core writes when it mirrors that list; absent: "the todo list".
	list?: string;
	// Whether the host feeds the agent's own `kata claim` to the plugin: its `parent-unowned` line then tells the agent to claim the parent.
	feedsClaims: boolean;
	// How the agent binds an issue as the plan parent (a clause that follows "with"); absent when no way of its own does.
	bind?(ref: string): string;
	// How the agent makes the plan in the Kata project of `folder`, another repo's (a clause that follows "To plan there,").
	planIn(folder: string): string;
	// Sentences of the core's refusals, notices and reminder that name the todo tool's own ops (`todo drop`, `todo append`, `todo done`) as the next step;
	// a host whose tool has no such ops words them its own way. Absent: the todo tool's words.
	advice?: Partial<ToolAdvice>;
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

// The `todo` tool of pi, which takes ops. (omp's own tool takes the same ops, but has no takeover or ref parameter: see NATIVE_WORDING.)
export const TODO_WORDING: ToolWording = {
	tool: "todo",
	refresh: "Use todo op=view to refresh.",
	plan: "Use todo op=init.",
	planFirst: "Call todo op=init first.",
	leftOut: "To replace them, call init again with replace: true.",
	retryTakeover: "repeat the call with takeover: true",
	takeOverFirst: "todo start with takeover: true",
	ownItem: `give this work its own item with a "Kata task: <title>" line`,
	feedsClaims: true,
	planUnder: ticket => `todo init with ref ${ticket}`,
	bind: ref => `\`todo init\` with \`ref: ${ref}\`, or the bare \`kata claim ${ref}\``,
	planIn: folder => `call todo op=init with workspace: "${folder}" (replace: true closes this plan's open tasks as replaced)`,
};

// omp's own todo tool, whose list is mirrored into Kata. It has no `replace`, `takeover` or `ref` parameter: a held task is taken over by
// the user's `/todo takeover`, and the plan parent is set by `kata claim` or `/todo ref`.
export const NATIVE_WORDING: ToolWording = {
	...TODO_WORDING,
	leftOut: "Keep them in the list, or todo drop them first (todo append any that omp's list lacks), then call init again.",
	retryTakeover: "ask the user to run /todo takeover with the task's text",
	takeOverFirst: "ask the user to run /todo takeover with the task's text",
	// The plan already has its parent when this is read, and a parent never changes: work several items share is split into child issues of the ticket.
	planUnder: ticket => `create each one with kata create --parent ${ticket}`,
	list: "omp's todo list",
	bind: ref => `the bare \`kata claim ${ref}\` or the user's \`/todo ref ${ref}\``,
	// The user's `/todo workspace` moves only a plan that has had no task yet, as `/todo ref` binds only the session's first plan.
	planIn: folder => `start the next session in ${folder}, or before a session's first plan ask the user to run /todo workspace ${folder}`,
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
	| { kind: "untracked"; name: string; title?: string; ref?: string; now?: true; run?: string; parent?: { ref: string; auto: boolean; item?: true } }
	// The untracked agents of one Workflow run, told together; the agents Kata refused of a run, by reason.
	| { kind: "untracked-run"; run: string; names: string[] }
	| { kind: "workflow-refused"; run: string; reason: string; names: string[] }
	// Plan items made by `Kata task:` lines: a run's together (`run`), or one agent's own.
	| { kind: "items-made"; run: string; count: number; phase: string }
	| { kind: "run-children"; run: string; item: string; count: number }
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

// The Workflow tool: what the lead is told about the agents of a script, of a run and of a refusal.
export const workflowTrackedLine = (parent?: string) => `Kata: this Workflow's agents are tracked${parent ? ` under ${parent}` : ""}${parent ? "" : " (an automatic parent is made at the first agent)"}. An agent whose prompt names an open plan item works it; any other gets an item from its label under "Workflow: <name>", closed with its report when it ends. Put "Kata: untracked" on a line of its own in a prompt to leave that agent out, or a "Kata task: <title>" line to name its item yourself.`;
export const workflowLocalLine = `Kata: this Workflow's agents run untracked: the plan is local (Kata was unreachable when it was made), so no item can be made for an agent. A "Kata task:" line makes none either until the plan reaches Kata.`;
export const workflowOffLine = `Kata: this Workflow's agents are not tracked by default (the workflowItems option is off). An agent is tracked when its prompt names one open plan item by its exact title in quotes or "task: <ref>", or has a "Kata task: <title>" line.`;
export const workflowDenial = (reason: string) => `Kata refused this Workflow agent, so it did not run: ${reason} Change this agent's prompt, then run it again.`;
export const markerNoPlanLine = (name: string, title: string, planFirst: string) => `Kata: subagent ${name} has a "Kata task: ${title}" line, but the plan has no parent issue yet, so no item was made and it runs untracked. ${planFirst}`;
export const markerRemovedLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which was removed from the plan, so it ran untracked with ${ref} as context. To work it again, append "${title}" to the plan.`;
export const markerLocalLine = (name: string, title: string) => `Kata: subagent ${name} has a "Kata task: ${title}" line, but the plan is local (Kata was unreachable when it was made), so no item was made and it runs untracked.`;
export const markerTakenLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which another agent already works or holds, so it ran untracked with ${ref} as context.`;
export const markerWaitingLine = (name: string, title: string, ref: string, pr?: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which is done and waits on ${pr ? `the merge of ${pr}` : "its PR"}, so it ran untracked with ${ref} as context. For new work, plan it as an item of its own.`;
export const markerClosedLine = (name: string, title: string, ref: string) => `Kata: subagent ${name}'s "Kata task: ${title}" names ${ref}, which is closed, so it ran untracked with ${ref} as context. To work it again, reopen it (\`kata reopen ${ref}\`) and name it in the prompt.`;
// The plan items made by "Kata task:" lines and the child issues made for agents that share an item count together.
export const runCapLine = (run: string, cap: number) => `Kata: Workflow run ${run} reached ${cap} plan items and child issues made for its agents; its later agents run untracked.`;
// The lead's line when an agent's own close of an item is held for open child issues instead of run; the agent's own line says the same to the agent.
export const closeHeldLine = (name: string, ref: string, children: number) => `Kata: subagent ${name} tried to close ${ref}, but ${children === 1 ? "a child issue" : `${children} child issues`} of Workflow agents that shared it ${children === 1 ? "is" : "are"} still open, so the plugin holds its close instead of running it. The plugin runs ${name}'s close of ${ref}, with its message and evidence, once ${children === 1 ? "it closes" : "they close"}, unless you block or start the item first: Kata refuses a drop while its children are open.`;
// The lead's line when the plugin's close of the item it made for a Workflow agent is held for child issues that are still open.
export const autoCloseHeldLine = (name: string, ref: string, children: number) => `Kata: ${name}'s item ${ref} has ${children === 1 ? "a child issue" : `${children} child issues`} still open, so the plugin holds its close and runs it once ${children === 1 ? "it closes" : "they close"}, unless you block or start the item first.`;
// The lead's line when the plugin did not close the item it made for a Workflow agent: child issues no agent of the run closes are open, so a held close would wait for good.
export const autoCloseStuckLine = (name: string, ref: string, open: readonly string[], flagged = true) => `Kata: ${name}'s item ${ref} stays open: ${open.join(", ")} ${open.length === 1 ? "is a child issue" : "are child issues"} no agent of its run closes, so the plugin did not close it.${flagged ? " It is flagged stuck." : ""} Close ${open.length === 1 ? "that child" : "those children"}, then close ${ref}.`;
export const closeHeldAgentLine = (ref: string, open: readonly string[]) => `Your close of ${ref} is held: ${open.length === 1 ? "1 child issue" : `${open.length} child issues`} of this run ${open.length === 1 ? "is" : "are"} still open as far as the plugin knows (${open.join(", ")}). The plugin will run your close as written once ${open.length === 1 ? "it closes" : "they close"}; do not close ${ref} again, and end with your report.`;
// A held close the plugin dropped because the item has other open children, which no agent of the run closes: the note on the item and the lead's line.
export const heldStuckNote = (ref: string, others: readonly string[]) => `The close held for ${ref} was dropped: ${others.join(", ")} ${others.length === 1 ? "is" : "are"} still open and no agent of the run closes ${others.length === 1 ? "it" : "them"}, so the held close would wait for good. ${ref} stays open and needs review: close ${others.length === 1 ? "that child" : "those children"}, then close ${ref}.`;
export const heldStuckLine = (ref: string, others: readonly string[]) => `Kata: ${heldStuckNote(ref, others)}`;
export const waitEndedLine = (wait: { label: string; refs: readonly string[] }, status?: string) =>
	`Kata: Workflow ${wait.label} ended${status ? ` (${status})` : ""}; ${wait.refs.join(", ")} waited on it: review its result, then mark each done with evidence, block or drop it.`;
const agentNames = (names: readonly string[]) => names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");

export function todoNoticeLine(n: TodoNotice, advice: ToolAdvice = TODO_ADVICE): string {
	switch (n.kind) {
		case "auto-parent": return n.closed ? `Kata: the plan has no open task left. Parent ${n.ref} is automatic and the plugin has closed it.` : `Kata: the plan has no open task left. Parent ${n.ref} is automatic: the plugin closes it itself once delegated work settles, so ignore Kata's parent_ready hint to close it.`;
		case "lead": return n.line;
		case "unresolved": return `Kata: item "${n.content.replace(/\s+/g, " ").trim()}" is not tracked: ${n.why === "missing" ? `${n.ref} was not found (kata show)` : n.why === "closed" ? `${n.ref} is already closed, and the plugin never reopens a ticket` : `${n.ref} is held by another actor, teammate or session`}. ${advice.unresolved}`;
		case "finding": return `Kata: ${n.name} ${n.outcome === "failed" ? "failed" : n.outcome === "aborted" ? "was aborted on" : "finished"} ${n.ref}; its finding is ${n.handle}`;
		case "delegate-failed": return `Kata: ${n.name} failed before it ran a tool or answered, and left no comment: ${escapeMarkup(n.reason)}`;
		case "untracked": {
			if (n.parent) return `Kata: ${n.parent.ref} is this session's plan parent and can't be delegated (${n.run ? `an agent of Workflow run ${n.run}` : `subagent ${n.name}`} named it); ${n.parent.auto ? "it closes when its children close (or close it yourself)" : "it never closes by itself, so close it yourself"}. ${n.parent.item ? "The run's agents are tracked on items of their own instead." : "Plan the work as an item and delegate that."}`;
			const how = `name a plan item by its exact title or ref to track it, or a "Kata task: <title>" line for work with no item yet${n.now ? "; this run stays untracked, so relaunch it with the item named to track it" : ""}.`;
			return `Kata: subagent ${n.name} ${n.now ? "runs" : "ran"} untracked: its task text named no plan item or ticket. ${n.title ? `It looks like "${n.title}"${n.ref ? ` (${n.ref})` : ""}; ${how}` : `${how[0].toUpperCase()}${how.slice(1)}`}`;
		}
		case "untracked-run": {
			const c = n.names.length;
			return `Kata: ${c} agent${c === 1 ? "" : "s"} of Workflow run ${n.run} ran untracked (${agentNames(n.names)}): ${c === 1 ? "its prompt" : "their prompts"} said "Kata: untracked", workflowItems is off, or the plan could not take an item. A Workflow agent is tracked when its prompt names an open plan item or has a "Kata task: <title>" line; with workflowItems on, any other agent gets an item from its label.`;
		}
		case "workflow-refused": {
			const c = n.names.length;
			return `Kata: ${c} agent${c === 1 ? "" : "s"} of Workflow run ${n.run} ${c === 1 ? "was" : "were"} refused and did not run (${agentNames(n.names)}): ${n.reason}`;
		}
		case "items-made": return `Kata: Workflow run ${n.run} added ${n.count} plan item${n.count === 1 ? "" : "s"} under phase "${n.phase}" from "Kata task:" lines or agent labels.`;
		case "run-children": return `Kata: ${n.count} agent${n.count === 1 ? " of" : "s of"} Workflow run ${n.run} ${n.count === 1 ? "works" : "work"} ${n.item} through ${n.count === 1 ? "a child issue" : "child issues"} of ${n.count === 1 ? "its" : "their"} own, since another agent of the run holds it. ${n.item} closes only after its children.`;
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

// The prompt section of a host whose own todo list is mirrored into Kata: what the list does in Kata and the rules nothing refuses.
// The rest (an init that leaves a task out, a claim that is not the parent, a task another session holds) is said by the refusal or the `Kata:` line it meets.
// A delegate closes the ticket it was assigned itself, so only the lead is told that a ticket item is done with its ticket left open.
export const nativeTodoRules = (lead: boolean) => [
	"Your todo list is mirrored into Kata: each task is a Kata issue under one parent issue.",
	`- Close before done: run ${closeCommand("<ref>")}, then call todo done (refused while the task is open in Kata). A subagent closes the task you delegated to it. An item for a ticket starts with \`<project>#<id>: <action>\` (a bare id is plain text) and ${lead ? `is different: mark it done once its work is done here; the ticket stays open, so close it the same way ${RULES.ticketClose}.` : "works the same for the ticket you were assigned: its last open item needs the ticket closed first. For another ticket, mark the item done once its work is done here; that does not close the ticket: leave closing it to the lead, and say so in your report."}`,
	`- ${RULES.openPr("leave the task and its issue open")}${lead ? " With work.pr_url set, todo done is accepted and the task stays open until the PR merges; close it then." : ""}`,
	"- todo drop and rm close the task's issue as wontfix; a ticket item only gets a comment.",
	`- ${RULES.contract("a task", "The plugin creates and claims the issues of your list", "`kata create` or `kata claim`", false)}`,
	...(lead ? [`- Plan parent: ${RULES.parent(`before the first init, run \`kata claim <ref>\` (${CLAIM_SHAPE}) or ask the user to run \`/todo ref <ref>\` for`)}`] : []),
	`- ${RULES.delegate({ list: "list", where: "the subagent's task text", title: "title", agent: "subagent" })}`,
	"- There is no blocked status. To record a wait, run `kata comment <ref> --body-stdin <<'EOF'`, then what you wait for, then a line holding only `EOF`; leave the task as it is.",
	RULES.refusal,
].join("\n");

export const unresolvedRefLine = (ref: string) => `Kata: ${ref} in a subagent's task text is no Kata issue (a GitHub ref, say), so it was read as text and bound nothing. To have a subagent work a Kata ticket, write "task: <ref>".`;
