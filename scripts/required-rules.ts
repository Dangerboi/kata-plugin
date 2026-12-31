// The rules an agent needs from the text the plugins send it, which nothing refuses when they go missing: a rule dropped from a
// host's text fails silently. Each rule names the texts that carry it and the patterns that must all match in each; wording may
// change, a rule may not disappear. `bun run check:rules` (scripts/check-rules.ts) checks them; a test can use `missingRules` to check
// that a text carries a rule without pinning its sentence.

import { PROOF_MIN } from "../core/model";
import { LEAVE_OPEN, REMAINING_LEAVES_OPEN } from "../core/delegate-text";
import { HOST_IDS } from "./plugins";

// `scripts/wording-texts.ts` builds the texts the rules name, and check:rules fails on a name it does not build.

const TOOLS = ["todo (claude)", "todo (pi)", "todowrite (opencode)"];
const OMP_LEAD = "omp lead rules", OMP_DELEGATE = "omp delegate rules";
const OMP = [OMP_LEAD, OMP_DELEGATE];
const CODEX = ["codex lead rules"];
// dsh keeps the rules of its todo tool in the plugin's system-prompt section (dsh's own tool description says nothing of Kata).
const DSH_LEAD = "dsh lead rules";
// A subagent's own `todo_write` list under dsh carries the rules about how items are closed and evidenced; the rules about delegating and `todo init` are the lead's.
const DSH_DELEGATE = "dsh delegate rules";
const DSH_LISTS = [DSH_LEAD, DSH_DELEGATE];
const AGY_LEAD = "antigravity lead rules";
const HERMES_LEAD = "hermes lead rules";
const LEADS = [...TOOLS, OMP_LEAD, ...CODEX, DSH_LEAD, AGY_LEAD, HERMES_LEAD];
// The ref parameter of the other hosts' todo tool names the plan's issue; dsh's `todo_write` has none (the parent comes from KATA_REF or the session), so the rule about searching for an issue before naming it does not apply to dsh.
const REF_PARAMETER = [...TOOLS, OMP_LEAD, ...CODEX, AGY_LEAD, HERMES_LEAD];
const TODO = [...TOOLS, ...OMP, DSH_LEAD, AGY_LEAD, HERMES_LEAD];
// Codex binds a spawn by its task_name alone, so its delegate sentence is not the `TODO` one; every other rule of TODO holds in its rules too.
const TODO_CODEX = [...TODO, ...CODEX];
const LISTS = [...TODO_CODEX, DSH_DELEGATE];
const BINDINGS = HOST_IDS.map(host => `binding (${host})`);
const UNTRACKED = HOST_IDS.flatMap(host => [`untracked (${host})`, `untracked parent (${host})`]);
const REMINDERS = ["reminder (claude)", "reminder (pi)"];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Words within one sentence: no full stop between them.
const near = (...words: string[]) => new RegExp(words.join("[^.]*"), "i");

export type Rule = { id: string; says: string; in: string[]; all: RegExp[] };

export const REQUIRED_RULES: Rule[] = [
	{ id: "delegate-names-item", says: "a delegate's task text names its plan item, else the delegate is untracked", in: TODO, all: [near("name", "item"), /exact \w+ in quotes or its ref/i, /untracked/i] },
	// The plugin matches this phrase in a delegate's task text, so it stays exact.
	{ id: "leave-open-phrase", says: "the phrase that keeps a delegate's issue open", in: [...TODO, ...BINDINGS], all: [new RegExp(escape(LEAVE_OPEN))] },
	{ id: "bound-delegate-closes", says: "a bound delegate closes its own plan item", in: TODO, all: [near("bound", "closes", "own plan item")] },
	{ id: "lead-closes-ticket", says: "the lead closes a ticket its delegate worked", in: TODO, all: [near("ticket", "leaves open", "close it yourself")] },
	{ id: "clear-delegated-item", says: "the lead runs todo done on an item once its delegate closed the issue", in: [OMP_LEAD], all: [near("delegate", "closed its issue", "todo done")] },
	{ id: "ticket-item-prefix", says: "a ticket item starts with its qualified ref; a bare id is plain text", in: LISTS, all: [/`<project>#<(short_)?id>: <action>`/, near("bare id", "plain text")] },
	{ id: "ticket-last-item", says: "a ticket closes with its last open item", in: [...TOOLS, OMP_DELEGATE], all: [near("last open item", "(closes the ticket|ticket closed)")] },
	{ id: "ticket-stays-open", says: "the lead's done on a ticket item leaves the ticket open until its work is merged", in: [OMP_LEAD, ...CODEX, AGY_LEAD, HERMES_LEAD], all: [/ticket stays open/i, /merged/i] },
	{ id: "init-new-parent", says: "with no ref and no KATA_REF the plan uses the session's parent or a new one", in: LEADS, all: [/session's parent/i, /new one/i] },
	{ id: "kata-ref-wins", says: "KATA_REF wins over the ref the agent names", in: LEADS, all: [near("KATA_REF", "wins")] },
	{ id: "search-parent-first", says: "search for the plan's issue before naming it", in: REF_PARAMETER, all: [/\bsearch\b/i] },
	{ id: "never-create-claim", says: "never `kata create` or `kata claim` a plan item by hand", in: LISTS, all: [near("never", "kata create", "kata claim")] },
	{ id: "list-first", says: "new work goes in the list first; the plugin makes its issue", in: [OMP_LEAD, ...CODEX, DSH_LEAD, AGY_LEAD, HERMES_LEAD], all: [/new work goes in the .* first/i] },
	{ id: "claim-shape", says: "a plan-parent claim may follow other commands", in: [OMP_LEAD, ...CODEX, AGY_LEAD, HERMES_LEAD], all: [/commands before it are fine/] },
	{ id: "never-close", says: "never `kata close` a plan item by hand", in: TOOLS, all: [near("never", "kata close")] },
	{ id: "close-before-done", says: "omp: close the task's issue yourself, then mark it done", in: OMP, all: [/kata close <ref> --done/, /todo done/] },
	{ id: "remaining-leaves-open", says: "a delegate whose report lists work that remains leaves its issue open for the lead", in: BINDINGS, all: [new RegExp(escape(REMAINING_LEAVES_OPEN))] },
	{ id: "open-pr", says: "an unmerged PR is not evidence", in: [...LISTS, ...BINDINGS], all: [/\bPR\b[^.]*\b(not merged|unmerged)\b|\b(not merged|unmerged)\b[^.]*\bPR\b/i] },
	{ id: "pr-url", says: "record an unmerged PR in work.pr_url", in: [...OMP, ...CODEX, ...DSH_LISTS, AGY_LEAD, HERMES_LEAD, ...BINDINGS], all: [/work\.pr_url/] },
	{ id: "pr-wait-done", says: "an item that only waits on its PR may be done once work.pr_url records it", in: [OMP_LEAD, ...CODEX, DSH_LEAD, AGY_LEAD, HERMES_LEAD], all: [/work\.pr_url[\s\S]{0,120}stays open until the PR merges/i] },
	{ id: "evidence-kinds", says: "the evidence a close takes", in: [...LISTS, ...BINDINGS], all: [/(\bcommit:|--commit\b)/, /(\btest:|--test\b)/, /(\bpr:|--pr\b)/] },
	{ id: "message-length", says: `a close needs a message of ${PROOF_MIN}+ characters`, in: [...LISTS, ...BINDINGS], all: [new RegExp(`${PROOF_MIN}\\+ characters`)] },
	{ id: "unverified-holds", says: "unverified work is held, not done", in: TOOLS, all: [/unverified/i] },
	{ id: "verified-close", says: "a delegate closes its issue only when verified, and leaves it open if unfinished", in: BINDINGS, all: [/\bverified\b/i, /unfinished/i] },
	{ id: "task-identity", says: "a task is named by its text (or ref), no generated ids", in: TOOLS, all: [/\b(name|identifie)\w*\b[^.]*\b(text|content)\b/i] },
	{ id: "follow-refusal", says: "a refusal says what to do next: follow it", in: LISTS, all: [near("refusal", "follow")] },
	{ id: "wait-as-comment", says: "omp has no blocked status: record a wait as a comment", in: [...OMP, ...CODEX, AGY_LEAD, HERMES_LEAD], all: [/no blocked status/i, /kata comment <ref>/] },
	{ id: "binding-claimed", says: "a bound delegate's issue is already claimed", in: BINDINGS, all: [near("do not", "kata claim")] },
	{ id: "binding-report", says: "a delegate comments its report before it finishes, whatever the outcome", in: BINDINGS, all: [/before you finish/i, /--body-stdin/] },
	{ id: "binding-teammate", says: "a delegate runs Kata as its teammate, never --as or KATA_AUTHOR", in: BINDINGS, all: [/--teammate/, /--as\b/, /KATA_AUTHOR/] },
	{ id: "binding-attention", says: "a delegate sets work.attention when it needs someone", in: BINDINGS, all: [/work\.attention/, /needs-human/, /stuck/] },
	{ id: "untracked-hands-off", says: "an untracked delegate leaves Kata issues alone and reports in its reply", in: UNTRACKED, all: [near("do not", "create", "claim", "close"), /KATA_REF/, near("\\b(report|results?)\\b", "\\breply\\b")] },
	{ id: "codex-task-name", says: "a Codex spawn names its plan item by task_name, and any other name makes a new item", in: CODEX, all: [/task_name/, /new plan item/i] },
	{ id: "codex-reminder-stop", says: "a user's stop is obeyed: keep the rest in the list", in: ["reminder (codex)"], all: [/asked you to stop/i, /keep the remaining steps/i] },
	{ id: "antigravity-reminder-stop", says: "a user's stop is obeyed: keep the rest in task.md", in: ["reminder (antigravity)"], all: [/asked you to stop/i, /keep the remaining items/i] },
	{ id: "hermes-reminder-stop", says: "a user's stop is obeyed: keep the rest pending in the todo_list", in: ["reminder (hermes)"], all: [/asked you to stop/i, /keep the remaining items/i] },
	{ id: "dsh-reminder-stop", says: "a user's stop is obeyed: keep the rest in the list", in: ["reminder (dsh)"], all: [/asked you to stop/i, /keep the remaining items/i] },
	{ id: "reminder-stop", says: "a user's stop is obeyed: block the rest with that reason", in: REMINDERS, all: [/asked you to stop/i, /\bblock\b/i] },
];

export function missingRules(text: string, ids: string[]): string[] {
	return ids.flatMap(id => {
		const rule = REQUIRED_RULES.find(r => r.id === id);
		if (!rule) throw new Error(`No required rule ${id}.`);
		return rule.all.filter(pattern => !pattern.test(text)).map(pattern => `${id}: ${pattern}`);
	});
}
