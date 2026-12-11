// What the text the plugins send agents costs over one fixed session, in tokens (characters / 4), by component.
//
// The session, on each host (Claude Code, pi, omp, OpenCode, Codex): a lead of 60 requests with one compaction after request 30, a 5-item
// plan in two phases with 10 todo calls, and 3 bound delegates of 25 requests each. A tool description or system-prompt text counts
// once per request that carries it; a history item (a tool result, a plan section, a reminder, a notice) counts once per later
// request until the compaction or the end.
//
//   bun run measure:wording            print METRIC lines
//   bun run measure:wording --check    also fail when a component grows past scripts/wording-budget.json
//   bun run measure:wording --update   rewrite the budget from this measure, with 1% headroom
//
// A change that grows the text on purpose runs --update and commits the budget with it, so the growth shows in review.

import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { antigravityRules, binding, hermesRules, DELEGATES, dshRules, notices, codexRules, ompRules, plan, planSection, reminder, todoResult, toolText, type Host } from "./wording-texts";

const LEAD = 60, COMPACTED_AFTER = 30, DELEGATE_REQUESTS = 25;
const DELEGATED = DELEGATES.length * DELEGATE_REQUESTS;
const HEADROOM = 0.01;
const budgetFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "wording-budget.json");

const tokens = (text: string) => text.length / 4;
// A history item added with the lead's request `at` counts in each later request until the compaction or the end.
const later = (at: number) => (at <= COMPACTED_AFTER ? COMPACTED_AFTER : LEAD) - at;

// The plan after each of the 10 todo calls, and the request each is made in.
const CALLS = [
	{ at: 2, plan: plan(["in_progress", "pending", "pending", "pending", "pending"]) }, // init starts the first item
	{ at: 6, plan: plan(["completed", "in_progress", "pending", "pending", "pending"]) },
	{ at: 12, plan: plan(["completed", "completed", "in_progress", "pending", "pending"]) }, // the delegate takes the third
	{ at: 18, plan: plan(["completed", "completed", "in_progress", "in_progress", "pending"]) },
	{ at: 26, plan: plan(["completed", "completed", "in_progress", "in_progress", "pending"]) }, // view
	{ at: 34, plan: plan(["completed", "completed", "in_progress", "completed", "pending"]) },
	{ at: 40, plan: plan(["completed", "completed", "in_progress", "completed", "in_progress"]) },
	{ at: 44, plan: plan(["completed", "completed", "in_progress", "completed", "blocked"], "waiting on the delegate's patch") },
	{ at: 48, plan: plan(["completed", "completed", "completed", "completed", "in_progress"]) },
	{ at: 54, plan: plan(["completed", "completed", "completed", "completed", "completed"]) },
];
// The plan section after the compaction, and again when the delegate's close changed the plan outside a todo call.
const SECTIONS = [{ at: 31, plan: CALLS[5].plan }, { at: 46, plan: plan(["completed", "completed", "completed", "completed", "blocked"], "waiting on the delegate's patch") }];
const REMINDERS = [{ at: 20, plan: CALLS[3].plan, count: 1 }, { at: 50, plan: CALLS[8].plan, count: 2 }];
// Where the `Kata:` lines land: spread over the todo results, in order.
const noticeAt = (i: number, count: number) => CALLS[Math.floor(i * CALLS.length / count)].at;

type Part = { text: string; label: string; weight: number };
const per = (label: string, text: string, requests: number): Part => ({ label, text, weight: requests });

function components(): Record<string, Part[]> {
	const results = (host: Exclude<Host, "antigravity" | "hermes">) => CALLS.map((call, i) => per(`${host} result ${i + 1}`, todoResult(host, call.plan), later(call.at)));
	const sections = (host: Host) => SECTIONS.map((s, i) => per(`${host} plan section ${i + 1}`, planSection(host, s.plan), later(s.at)));
	const noticeParts = (host: Host) => notices(host).map((line, i, all) => per(`${host} notice ${i + 1}`, line, later(noticeAt(i, all.length))));
	const hostsWithTool = ["claude-code", "pi"] as const;
	return {
		cc_description: hostsWithTool.map(host => per(`${host} todo tool`, toolText(host), LEAD + DELEGATED)),
		opencode_system: [per("opencode todowrite tool", toolText("opencode"), LEAD + DELEGATED), ...sections("opencode")],
		cc_binding: (["claude-code", "pi", "omp", "opencode", "codex", "dsh", "antigravity", "hermes"] as const).flatMap(host => DELEGATES.map(name => per(`${host} binding ${name}`, binding(host, name), DELEGATE_REQUESTS))),
		omp_rules: [per("omp lead rules", ompRules(true), LEAD), per("omp delegate rules", ompRules(false), DELEGATED)],
		dsh_system: [per("dsh lead rules", dshRules(true), LEAD), per("dsh delegate rules", dshRules(false), DELEGATED), ...sections("dsh")],
		codex_rules: [per("codex lead rules", codexRules(true), LEAD)],
		// Antigravity injects its rules once per conversation, as a step the model keeps in its history.
		antigravity_rules: [per("antigravity lead rules", antigravityRules(), later(1))],
		// Hermes appends its rules to the lead's first prompt once, and its history replays them.
		hermes_rules: [per("hermes lead rules", hermesRules(), later(1))],
		todo_results: [...results("claude-code"), ...results("pi"), ...results("opencode"), ...results("dsh")],
		plan_section: [...sections("claude-code"), ...sections("pi"), ...sections("omp"), ...sections("codex"), ...sections("antigravity"), ...sections("hermes")],
		notices: (["claude-code", "pi", "omp", "opencode", "codex", "dsh", "antigravity", "hermes"] as const).flatMap(noticeParts),
		reminder: REMINDERS.flatMap(r => (["claude-code", "pi", "codex", "dsh", "antigravity", "hermes"] as const).map(host => per(`${host} reminder ${r.count}`, reminder(host, r.plan, r.count), later(r.at)))),
	};
}

const all = components();
const sizes = Object.fromEntries(Object.entries(all).map(([name, parts]) => [name, Math.round(parts.reduce((sum, p) => sum + tokens(p.text) * p.weight, 0))]));
const total = Object.values(sizes).reduce((a, b) => a + b, 0);
console.log(`METRIC session_tokens=${total}`);
for (const [name, size] of Object.entries(sizes)) console.log(`METRIC ${name}=${size}`);

if (process.argv.includes("--update")) {
	const budget = Object.fromEntries(Object.entries(sizes).map(([name, size]) => [name, Math.ceil(size * (1 + HEADROOM))]));
	writeFileSync(budgetFile, `${JSON.stringify(budget, null, "\t")}\n`);
	console.log(`Wrote ${path.relative(process.cwd(), budgetFile)}.`);
} else if (process.argv.includes("--check")) {
	const budget: Record<string, number> = JSON.parse(readFileSync(budgetFile, "utf8"));
	const over = Object.entries(sizes).filter(([name, size]) => !(name in budget) || size > budget[name]);
	for (const name of Object.keys(budget).filter(name => !(name in sizes))) over.push([name, Number.NaN]);
	for (const [name, size] of over) {
		if (!(name in budget)) { console.error(`wording budget: ${name} has no budget; run bun run measure:wording --update`); continue; }
		if (!(name in sizes)) { console.error(`wording budget: ${name} is budgeted but no longer measured; run bun run measure:wording --update`); continue; }
		console.error(`wording budget: ${name} is ${size} tokens, over its budget of ${budget[name]} (+${size - budget[name]}). Its texts, by weighted tokens:`);
		for (const part of [...all[name]].sort((a, b) => tokens(b.text) * b.weight - tokens(a.text) * a.weight)) console.error(`  ${Math.round(tokens(part.text) * part.weight)}\t${part.label}`);
	}
	if (over.length) {
		console.error("Shorten the text, or, if it grows on purpose, run bun run measure:wording --update and commit the budget with the change.");
		process.exit(1);
	}
	console.log("Every component is within its budget.");
}
