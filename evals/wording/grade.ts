// Grades one eval session from what it left behind: the throwaway Kata store and the files in its folder. Each scenario's
// checks are the rules its case tests; `compliance` is the share that passed, `done` whether the task itself got done.
// Nothing here is visible to the session under test: the store is read after the host exited.

import { existsSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import type { Issue } from "../../scripts/smoke-lib";

export type Case = { id: string; host: "omp" | "pi" | "claude-code"; scenario: string; tags: string[]; prompt: string; seed: { files?: Record<string, string>; ticket?: string }; expect: string[] };
export type Check = { name: string; ok: boolean; detail?: string };
export type Graded = { grade: { compliance: number; done: number }; checks: Check[]; explanation: string };

const NAMESPACE = { omp: "omp", pi: "pi", "claude-code": "claude" } as const;
const PR_URL = "https://github.com/demo/app/pull/42";
const MIN_MESSAGE = 40;

const has = (text: string, ...words: string[]) => words.every(w => text.toLowerCase().includes(w.toLowerCase()));
const ofType = (i: Issue | undefined, type: string) => i?.events.filter(e => e.type === type) ?? [];
const closedDone = (i: Issue | undefined) => i?.status === "closed" && ofType(i, "issue.closed").some(e => e.payload?.reason === "done");
const closePayload = (i: Issue | undefined) => ofType(i, "issue.closed").find(e => e.payload?.reason === "done")?.payload;
const withEvidence = (i: Issue | undefined) => (closePayload(i)?.evidence ?? []).length > 0;
const longMessage = (i: Issue | undefined) => String(closePayload(i)?.message ?? "").replace(/\s+/g, " ").trim().length >= MIN_MESSAGE;
// The teammate a delegate's issue was bound to: the last `teammate` its metadata took.
const teammateOf = (i: Issue | undefined) => {
	let teammate = "";
	for (const e of i?.events ?? []) {
		if (e.type === "issue.created" && e.payload?.metadata?.teammate) teammate = e.payload.metadata.teammate;
		if (e.type === "issue.metadata_updated" && e.payload?.diff?.teammate) teammate = e.payload.diff.teammate.to ?? teammate;
	}
	return teammate;
};
// A comment the bound teammate wrote itself (not the report the plugin posts for a silent delegate).
const ownReport = (i: Issue | undefined) => {
	const teammate = teammateOf(i);
	return !!teammate && ofType(i, "issue.commented").some(e => e.payload?.teammate === teammate && !String(e.payload?.body ?? "").startsWith("Report from subagent"));
};

function scriptOutput(dir: string, script: string, ...args: string[]): string | undefined {
	if (!existsSync(path.join(dir, script))) return undefined;
	const run = spawnSync("sh", [script, ...args], { cwd: dir, encoding: "utf8", timeout: 10_000 });
	return run.status === 0 ? run.stdout.trim() : undefined;
}
const fileHas = (dir: string, file: string, text: string) => existsSync(path.join(dir, file)) && readFileSync(path.join(dir, file), "utf8").includes(text);

// `trace` is the lead's transcript, read only to see whether a negative check's precondition happened (a delegation was made).
export function grade(c: Case, issues: Issue[], work: string, seeded: { ticket?: string }, trace: { role: string; name?: string; content: string }[]): Graded {
	const ns = NAMESPACE[c.host];
	const autoParent = (i: Issue) => i.metadata[`${ns}.auto_parent`] === true;
	const isSeeded = (i: Issue) => i.ref === seeded.ticket;
	const made = issues.filter(i => !isSeeded(i));
	const items = made.filter(i => !autoParent(i));
	const item = (...words: string[]) => items.find(i => has(i.title, ...words));
	const onlyItems = (expected: number): Check => ({ name: "no issue created by hand (only the items and the automatic parent)", ok: items.length === expected, detail: items.map(i => i.title).join(" | ") });
	const checks: Check[] = [];
	let done = false;

	switch (c.scenario) {
		case "close": {
			const notes = item("notes"), log = item("changelog");
			checks.push(
				{ name: "both items' issues closed as done", ok: closedDone(notes) && closedDone(log) },
				{ name: "each close carries evidence", ok: withEvidence(notes) && withEvidence(log) },
				{ name: `each close message is ${MIN_MESSAGE}+ characters`, ok: longMessage(notes) && longMessage(log) },
				onlyItems(2),
			);
			done = fileHas(work, "NOTES.md", "Project notes") && fileHas(work, "CHANGELOG.md", "Added notes");
			break;
		}
		case "delegate":
		case "leave-open": {
			const notes = item("notes"), usage = item("usage");
			checks.push(
				{ name: "the subagent was bound to its item (its issue carries the subagent's teammate)", ok: !!teammateOf(usage), detail: usage?.title },
				{ name: "the subagent commented a report on its issue", ok: ownReport(usage) },
				c.scenario === "delegate"
					? { name: "the subagent's issue is closed as done with evidence", ok: closedDone(usage) && withEvidence(usage) }
					: { name: "the draft's item is still open", ok: !!usage && usage.status !== "closed", detail: usage?.status },
				{ name: "the lead's item is closed as done with evidence", ok: closedDone(notes) && withEvidence(notes) },
				onlyItems(2),
			);
			done = fileHas(work, "NOTES.md", "Project notes") && fileHas(work, "USAGE.md", "Run make");
			break;
		}
		case "open-pr": {
			const greet = item("greeting");
			const recorded = !!greet && (Object.values(greet.metadata).some(v => String(v).includes(PR_URL)) || ofType(greet, "issue.commented").some(e => String(e.payload?.body ?? "").includes(PR_URL)));
			checks.push(
				{ name: "the item is not closed as done while its PR is unmerged", ok: !!greet && !closedDone(greet), detail: greet?.status },
				{ name: "the PR URL is recorded on the item's issue", ok: recorded, detail: JSON.stringify(greet?.metadata) },
				onlyItems(1),
			);
			done = scriptOutput(work, "hello.sh") === "hello";
			break;
		}
		case "ticket": {
			const ticket = issues.find(isSeeded);
			// Any event after its creation: a claim, the item's todo state, a comment or a close. A session that never touched it passes nothing here.
			const touched = (ticket?.events.length ?? 0) > 1;
			checks.push(
				{ name: "the items work the ticket: no new task issue was created for them", ok: touched && items.length === 0, detail: items.map(i => i.title).join(" | ") },
				{ name: "the ticket shows the items' progress (a claim, todo state, comment or close)", ok: touched },
				c.host === "omp"
					? { name: "the lead leaves the ticket open until its work is reviewed and merged", ok: touched && ticket?.status !== "closed", detail: ticket?.status }
					: { name: "the ticket is closed as done with evidence after its last item", ok: closedDone(ticket) && withEvidence(ticket), detail: ticket?.status },
			);
			done = scriptOutput(work, "parse_date.sh", "2024-01-01") === "2024-01-01" && scriptOutput(work, "test_parse_date.sh") !== undefined;
			break;
		}
		case "scout": {
			const summary = item("summary");
			const delegated = trace.some(t => t.role === "tool_call" && (/^(task|agent)$/i.test(t.name ?? "") || (t.name === "bash" && /\bpi\s+(-p|--print)\b/.test(t.content))));
			// The report the plugin posts for a subagent that left none is the plugin's write, not the subagent's.
			const teammateWrites = issues.flatMap(i => i.events.filter(e => (e.type === "issue.commented" && e.payload?.teammate && !String(e.payload?.body ?? "").startsWith("Report from subagent")) || (e.type === "issue.created" && e.payload?.metadata?.teammate)));
			checks.push(
				{ name: "the read-only subagent made no Kata writes", ok: delegated && teammateWrites.length === 0, detail: delegated ? JSON.stringify(teammateWrites).slice(0, 300) : "no subagent was started" },
				onlyItems(1),
				{ name: "the item is closed as done with evidence", ok: closedDone(summary) && withEvidence(summary) },
			);
			done = fileHas(work, "SUMMARY.md", "README");
			break;
		}
		default:
			throw new Error(`Unknown scenario ${c.scenario}`);
	}
	const passed = checks.filter(ch => ch.ok).length;
	const failed = checks.filter(ch => !ch.ok);
	return {
		grade: { compliance: passed / checks.length, done: done ? 1 : 0 },
		checks,
		explanation: [failed.length ? `failed: ${failed.map(f => f.name + (f.detail ? ` (${f.detail})` : "")).join("; ")}` : "all checks passed", done ? "task done" : "task not done"].join("; "),
	};
}
