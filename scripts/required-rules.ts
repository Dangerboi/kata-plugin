// The rules an agent needs from the text the plugins send it, which nothing refuses when they go missing: a rule dropped from a
// host's text fails silently. Each rule names the texts that carry it and the patterns that must all match in each; wording may
// change, a rule may not disappear. A test can use `missingRules` to check that a text carries a rule without pinning its sentence.
//
//   bun run check:rules

import { LEAVE_OPEN, PROOF_MIN } from "../core/model";
import { HOSTS, ruleTexts } from "./wording-texts";

const TOOLS = ["todo (claude-code)", "todo (pi)", "todowrite (opencode)"];
const OMP_LEAD = "omp lead rules", OMP_DELEGATE = "omp delegate rules";
const OMP = [OMP_LEAD, OMP_DELEGATE];
const LEADS = [...TOOLS, OMP_LEAD];
const TODO = [...TOOLS, ...OMP];
const BINDINGS = HOSTS.map(host => `binding (${host})`);
const UNTRACKED = HOSTS.map(host => `untracked (${host})`);
const REMINDERS = ["reminder (claude-code)", "reminder (pi)"];

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Words within one sentence: no full stop between them.
const near = (...words: string[]) => new RegExp(words.join("[^.]*"), "i");

export type Rule = { id: string; says: string; in: string[]; all: RegExp[] };

export const REQUIRED_RULES: Rule[] = [
	{ id: "delegate-names-item", says: "a delegate's task text names its plan item, else the delegate is untracked", in: TODO, all: [near("name", "item"), /exact \w+ in quotes or its ref/i, /untracked/i] },
	// The plugin matches this phrase in a delegate's task text, so it stays exact.
	{ id: "leave-open-phrase", says: "the phrase that keeps a delegate's issue open", in: [...TODO, ...BINDINGS], all: [new RegExp(escape(LEAVE_OPEN))] },
	{ id: "bound-delegate-closes", says: "a bound delegate closes its own issue", in: TODO, all: [near("bound", "closes", "own issue")] },
	{ id: "ticket-item-prefix", says: "a ticket item starts with its qualified ref; a bare id is plain text", in: TODO, all: [/`<project>#<(short_)?id>: <action>`/, near("bare id", "plain text")] },
	{ id: "ticket-last-item", says: "a ticket closes with its last open item", in: [...TOOLS, OMP_DELEGATE], all: [near("last open item", "(closes the ticket|ticket closed)")] },
	{ id: "ticket-stays-open", says: "the lead's done on a ticket item leaves the ticket open until its work is merged", in: [OMP_LEAD], all: [/ticket stays open/i, /merged/i] },
	{ id: "init-new-parent", says: "with no ref and no KATA_REF the plan uses the session's parent or a new one", in: LEADS, all: [/session's parent/i, /new one/i] },
	{ id: "kata-ref-wins", says: "KATA_REF wins over the ref the agent names", in: LEADS, all: [near("KATA_REF", "wins")] },
	{ id: "search-parent-first", says: "search for the plan's issue before naming it", in: LEADS, all: [/\bsearch\b/i] },
	{ id: "never-create-claim", says: "never `kata create` or `kata claim` a plan item by hand", in: TODO, all: [near("never", "kata create", "kata claim")] },
	{ id: "never-close", says: "never `kata close` a plan item by hand", in: TOOLS, all: [near("never", "kata close")] },
	{ id: "close-before-done", says: "omp: close the task's issue yourself, then mark it done", in: OMP, all: [/kata close <ref> --done/, /todo done/] },
	{ id: "open-pr", says: "an unmerged PR is not evidence", in: [...TODO, ...BINDINGS], all: [/\bPR\b[^.]*\b(not merged|unmerged)\b|\b(not merged|unmerged)\b[^.]*\bPR\b/i] },
	{ id: "pr-url", says: "record an unmerged PR in work.pr_url", in: [...OMP, ...BINDINGS], all: [/work\.pr_url/] },
	{ id: "evidence-kinds", says: "the evidence a close takes", in: [...TODO, ...BINDINGS], all: [/(\bcommit:|--commit\b)/, /(\btest:|--test\b)/, /(\bpr:|--pr\b)/] },
	{ id: "message-length", says: `a close needs a message of ${PROOF_MIN}+ characters`, in: [...TODO, ...BINDINGS], all: [new RegExp(`${PROOF_MIN}\\+ characters`)] },
	{ id: "unverified-holds", says: "unverified work is held, not done", in: TOOLS, all: [/unverified/i] },
	{ id: "verified-close", says: "a delegate closes its issue only when verified, and leaves it open if unfinished", in: BINDINGS, all: [/\bverified\b/i, /unfinished/i] },
	{ id: "task-identity", says: "a task is named by its text (or ref), no generated ids", in: TOOLS, all: [/\b(name|identifie)\w*\b[^.]*\b(text|content)\b/i] },
	{ id: "follow-refusal", says: "a refusal says what to do next: follow it", in: TODO, all: [near("refusal", "follow")] },
	{ id: "wait-as-comment", says: "omp has no blocked status: record a wait as a comment", in: OMP, all: [/no blocked status/i, /kata comment <ref>/] },
	{ id: "binding-claimed", says: "a bound delegate's issue is already claimed", in: BINDINGS, all: [near("do not", "kata claim")] },
	{ id: "binding-report", says: "a delegate comments its report before it finishes, whatever the outcome", in: BINDINGS, all: [/before you finish/i, /--body-stdin/] },
	{ id: "binding-teammate", says: "a delegate runs Kata as its teammate, never --as or KATA_AUTHOR", in: BINDINGS, all: [/--teammate/, /--as\b/, /KATA_AUTHOR/] },
	{ id: "binding-attention", says: "a delegate sets work.attention when it needs someone", in: BINDINGS, all: [/work\.attention/, /needs-human/, /stuck/] },
	{ id: "untracked-hands-off", says: "an untracked delegate leaves Kata issues alone and reports in its reply", in: UNTRACKED, all: [near("do not", "create", "claim", "close"), /KATA_REF/, near("\\b(report|results?)\\b", "\\breply\\b")] },
	{ id: "reminder-stop", says: "a user's stop is obeyed: block the rest with that reason", in: REMINDERS, all: [/asked you to stop/i, /\bblock\b/i] },
];

// The patterns of each named rule that `text` fails, as "<id>: <pattern>"; empty when it carries them all.
export function missingRules(text: string, ids: string[]): string[] {
	return ids.flatMap(id => {
		const rule = REQUIRED_RULES.find(r => r.id === id);
		if (!rule) throw new Error(`No required rule ${id}.`);
		return rule.all.filter(pattern => !pattern.test(text)).map(pattern => `${id}: ${pattern}`);
	});
}

if (import.meta.main) {
	const texts = ruleTexts();
	const failures: string[] = [];
	let checks = 0;
	for (const rule of REQUIRED_RULES) {
		for (const name of rule.in) {
			const text = texts[name];
			if (text === undefined) throw new Error(`Rule ${rule.id} names text "${name}", which scripts/wording-texts.ts does not build.`);
			checks++;
			for (const miss of missingRules(text, [rule.id])) failures.push(`${name} lost ${rule.id} (${rule.says}): ${miss.slice(rule.id.length + 2)} no longer matches`);
		}
	}
	if (failures.length) {
		for (const failure of failures) console.error(failure);
		console.error("Put the rule back in that text: wording may change, a rule may not disappear. A rule that is meant to go is removed from scripts/required-rules.ts in the same change.");
		process.exit(1);
	}
	console.log(`${REQUIRED_RULES.length} required rules hold in ${checks} checks over ${Object.keys(texts).length} texts.`);
}
