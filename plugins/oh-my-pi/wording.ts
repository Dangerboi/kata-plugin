// Generated from core/wording.ts; edit there.
import { EVIDENCE, LEAVE_OPEN, NEEDS_REVIEW, PROOF_MIN, WONTFIX_MIN } from "./model";

// What the model is told of Kata's evidence: the `<kind>:<value>` forms of the types it supplies, and the close flags that take them,
// the test form first, the rest as alternatives, the limited ones last.
const EVIDENCE_FORMS = EVIDENCE.filter(e => e.hint).map(e => `${e.kind}:${e.hint}${e.note ? ` (${e.note})` : ""}`).join(", ");
const CLOSE_EVIDENCE_FLAGS = (() => {
	const others = EVIDENCE.filter(e => e.flag && e.kind !== "test");
	const flags = [...others.filter(e => !e.note), ...others.filter(e => e.note)].map(e => e.note ? `${e.flag} for ${e.note}` : e.flag!);
	return `--test '<command>' (or ${flags.slice(0, -1).join(", ")}, or ${flags.at(-1)})`;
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
	planUnder(ticket: string): string;
	// What the host calls its own todo list in the notes and comments the core writes when it mirrors that list; absent: "the todo list".
	list?: string;
	// Whether the host feeds the agent's own `kata claim` to the plugin (see RULES.heldClaims).
	feedsClaims: boolean;
}

// The `todo` tool of pi, which takes ops. (omp's own tool takes the same ops, but has no takeover or ref parameter: see NATIVE_WORDING.)
export const TODO_WORDING: ToolWording = {
	tool: "todo",
	refresh: "Use todo op=view to refresh.",
	plan: "Use todo op=init.",
	planFirst: "Call todo op=init first.",
	leftOut: "To replace them, call init again with replace: true.",
	retryTakeover: "repeat the call with takeover: true",
	takeOverFirst: "todo start with takeover: true",
	feedsClaims: true,
	planUnder: ticket => `todo init with ref ${ticket}`,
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
};

// What every host's tool description says the same way; each host's description puts the rest in the words of its own tool.
// The functions take the host's words: what an item is called in a plan, what a spawn's text and an item's text are called,
// and how a call is repeated.
export const RULES = {
	summary: "Track multi-step work as a todo list stored in Kata.",
	evidence: EVIDENCE_FORMS,
	ticketItem: "An item that works an existing ticket starts with its qualified ref: `<project>#<short_id>: <action>`",
	ticketError: "A ref that does not resolve, or a closed ticket, is an error.",
	// `named`: how the host's agent can name the plan parent (a `ref`, KATA_REF, `/todo ref`). `host`: whether its agent's own `kata claim` reaches the plugin (`feedsClaims`).
	heldClaims: (named: string, host: Pick<ToolWording, "feedsClaims">) => `The plugin drops the TTL of a ticket when its item starts and of the plan parent when it adopts it${host.feedsClaims ? " (a `kata claim` you run on either drops it again)" : ""}, if this session holds it. A parent named through ${named} that nobody owns stays unowned${host.feedsClaims ? " until you run `kata claim <ref>`, which also recovers a parent whose claim expired" : ""}.`,
	search: 'search first: kata search "<terms>" --agent',
	delegate: "Delegate by putting the work in the plan, not by creating child issues yourself (`kata create`) for delegates to claim. The plugin claims and assigns the issue; a delegate never runs `kata claim`.",
	bookkeeping: (item: string) => `Do not run \`kata claim\`, \`kata meta set ... work.attention\` or \`kata close\` for them yourself, and never add such bookkeeping as ${item}. Recording an open PR with \`kata meta set <ref> work.pr_url <url>\` is yours to do.`,
	// `hold` is what the host's agent does with the work while its PR is open.
	openPr: (hold: string) => `A PR that is not merged yet is not evidence: ${hold}, and run \`kata meta set <ref> work.pr_url <url>\` yourself to record it.`,
	named: (text: string, title: string) => `only when its ${text} names that item: its exact ${title} in quotes, its ref, or for a ticket item its ticket's ref. Naming a ticket outside the plan by qualified ref binds it to that ticket.`,
	untracked: "gets no issue to work, the plugin records its run and report as a closed child issue of the plan parent",
	// What a lead writes to close a delegate's issue itself, and what each outcome then does; `agent` is what the host calls its delegates, `where` the text they get.
	leaveOpen: (agent: string, where: string) => `To close it yourself after your own checks, write "${LEAVE_OPEN}" in ${where}: the ${agent} then hands the issue back with its comment alone, when it exits normally. Any other ${agent} that exits with its issue still open, or fails, hands it back to you, labeled \`${NEEDS_REVIEW}\`.`,
	ownClose: (text: string) => `that issue itself, with its own evidence, once its work is verified, unless its ${text} says "${LEAVE_OPEN}"`,
	// `how` follows the clause: a host whose tool has no `takeover` parameter gives "" and names the user's command in `repeat`.
	takeover: (repeat: string, how = " with `takeover: true`") => `If that session crashed or was killed (or the user says so), ${repeat}${how}; never take over work another session may still be doing.`,
};

const OPEN_PR_BLOCK = RULES.openPr("block the task instead of marking it done");

export const TODO_PARAMS = {
	list: "phases for init",
	task: "verbatim task content or Kata ref",
	items: "tasks for flat init or append",
	reason: "blocker note for block",
	ref: "existing Kata issue this plan serves (init)",
	replace: "init: replace a plan that still has open tasks (they close as wontfix); without it init refuses",
	takeover: "start/done/drop/rm/block/unblock: take over the named tasks from another session that started them and crashed or was killed (a session that ends normally releases its tasks); recorded on each issue",
	message: `done: what changed and how it was verified (${PROOF_MIN}+ characters); drop/rm: reason; init without ref: title for the automatic parent`,
	evidence: `required for done: ${RULES.evidence}. ${OPEN_PR_BLOCK}`,
};

// The plan-item paragraph on what a host's delegated agents do with the plan item they are bound to: the same sentences for the `todo` tool's
// description and a native host's rules. `agent` is what the host calls them, `intro` names who is bound, `shown` how the item shows their close, `leaveIn` where "leave the Kata issue open" goes.
const delegateRule = (host: { agent: string; intro: string; shown: string; leaveIn: string }) =>
	`${RULES.delegate} ${host.intro} is bound to a plan item ${RULES.named("task text", "title")} A ${host.agent} whose text names neither is untracked: it ${RULES.untracked}, and you finish the item yourself with done. A bound ${host.agent} is told to close ${RULES.ownClose("task text")}. That close is expected: the item then shows done ${host.shown}. ${RULES.leaveOpen(host.agent, host.leaveIn)}`;

export const DESCRIPTION = `${RULES.summary} Tasks are identified by verbatim content (or Kata ref), NEVER generated IDs. Unique, stable task/phase names; lost text: view, NEVER guess.
Before work, init for 3+ steps, requested task sets, or new instructions. MUST list EVERY user item separately; NEVER omit or remember leftovers.
After each change: with no active task the earliest pending starts (phase order). Blocked NEVER starts automatically; unblock returns pending. Mark done immediately; follow phase order.
External waits (user/agent/service): block with a reason; it suppresses the stop reminder and starts the next pending task.
NEVER call todo alone: init with first work; done/start with next action.

Kata specifics:
- ${RULES.ticketItem} (for example \`myproj#a1b2: write the smoke script\`). It creates no issue: start claims the ticket and marks it in progress, done comments on it, and the last item of a ticket to be done closes it with that item's evidence (a ticket with open children stays open and gets a comment), drop/rm only comment and never close it. ${RULES.ticketError} Only that prefix names a ticket; a bare id is text. A plan whose items all name tickets creates no parent issue.
- Every other task is a Kata child issue of one parent issue. On init pass \`ref\` with the Kata issue this plan serves (${RULES.search}); an explicit KATA_REF or a delegate's assignment must match it. Without a ref, use that issue, the session's existing parent, or a new parent titled by \`message\`.
- ${RULES.heldClaims("an init `ref` or KATA_REF", TODO_WORDING)}
- done closes the issue (an item naming a ticket: see above). Kata requires \`evidence\` (${RULES.evidence}) and a \`message\` of ${PROOF_MIN}+ characters saying what changed and how it was verified. Unverified work: block it instead. ${OPEN_PR_BLOCK}
- The tool does the Kata bookkeeping for its tasks and ticket items: it claims them, sets \`work.attention\` (block: stuck with the reason; start/unblock: ok) and closes them on done. ${RULES.bookkeeping("a plan item")}
- ${delegateRule({ agent: "delegate", intro: "A delegate (a pi started from this session, or a Claude Code `Agent`)", shown: "without your `done`, and a later `done` on it changes nothing", leaveIn: "the delegate's task text" })}
- init whose new list leaves out open tasks changes nothing and returns an error listing the missing ones; pass \`replace: true\` only to deliberately drop them (they close as wontfix).
- A task another session started stays that session's until it ends; a session that ends normally releases its tasks. Ops on a held task are refused. ${RULES.takeover("repeat the op naming the task")}
- drop/rm take the reason in \`message\`.
- drop and rm close those tasks as wontfix (Kata never deletes). Automatic session parents close from their children’s Kata-recorded evidence once all work has settled. Explicit/claimed parents remain yours to close. Folders with no Kata project use KATA_DEFAULT_PROJECT (labeled with the repo) or register their inferred project; the plan is session-local only while Kata is unreachable and replays when it returns.`;

export const closeCommand = (ref: string) => `kata close ${ref} --done --message '<what changed and how it was verified, ${PROOF_MIN}+ characters>' ${CLOSE_EVIDENCE_FLAGS}`;
export const wontfixCommand = (ref: string) => `kata close ${ref} --wontfix --message '<${WONTFIX_MIN}+ characters>'`;

// The prompt section of a host whose own todo list is mirrored into Kata: the rules `todo.applyRefusal` and `todo.guard` enforce, so the model meets them before a refusal.
export const NATIVE_TODO_RULES = [
	"Your todo list is mirrored into Kata: each task is a Kata issue under one parent issue, and the plugin keeps them in step with your list.",
	`- Close before done: close a task's issue yourself, with its evidence, then mark it done. Run ${closeCommand("<ref>")}, then call todo done. todo done on a task still open in Kata is refused, except a task delegated to a subagent: its subagent closes it. An item that names a ticket (\`<project>#<id>: <action>\`) works the same: the ticket's last open item needs the ticket closed first.`,
	`- ${RULES.openPr("leave the task and its issue open")}`,
	"- Leave no open task out of an init. A task your list holds: todo drop it first, in an earlier call, then init. A task your list never held (it came from Kata): keep it in the list, or todo append it and then todo drop it, in earlier calls. An init that leaves open Kata tasks out is refused.",
	"- Set the plan parent before the first init: run `kata claim <ref>` on the issue this plan serves, or ask the user to run `/todo ref <ref>`. Without one the plugin makes a parent issue for this session.",
	`- ${RULES.heldClaims("`/todo ref` or KATA_REF", NATIVE_WORDING)}`,
	`- ${delegateRule({ agent: "subagent", intro: "A subagent you start with the task tool", shown: "in Kata, so mark it done in your list without a close of your own", leaveIn: "the task text" })}`,
	"- A task another session started stays that session's: ops on it are refused, and only the user's `/todo takeover <task>` moves it here.",
	"- There is no blocked status. Record a wait by running `kata comment <ref> --body-stdin <<'EOF'` with what you wait for on the next line and a line holding only `EOF` after it, and leave the task as it is.",
].join("\n");
