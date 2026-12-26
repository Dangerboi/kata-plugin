// Generated from core/checklist.ts; edit there.
// The writes of the `todo` ops `step` and `tick` to an issue's Kata checklist (`kata checklist`).
import { isKataCode, lastingRefusal, sendable, type Job, type Kata } from "./kata-cli";
import { squeeze, stepsOf, type KataIssue, type Step } from "./model";
import { shownStep } from "./wording";

export const CHECKLIST_FROM = "0.29.0";

// The issue whose checklist is written. `read` is a fresh read of it that refuses it unless this session may write it. Every
// write names the revision it stands on (`--if-match`), of that read or of the write before it. When a write
// conflicts or its answer is lost, the issue is read again, ownership included, before it is sent once more.
export type ChecklistTarget = { kata: Kata; job: Job; ref: string; cwd: string; read: () => Promise<KataIssue> };
// What became of each step, filled as the writes go, so a failure part way can still say what was written, what failed and what was not tried.
export type StepsAdded = { added: string[]; there: string[]; failed: string[]; untried: string[] };
export type StepsTicked = { ticked: string[]; already: string[]; gone: string[]; failed: string[]; untried: string[] };
export type TickRefusal = { unknown: string[]; ambiguous: { text: string; steps: Step[] }[]; open: Step[] };

const stepsIn = (issue: KataIssue): Step[] => stepsOf(issue.metadata) ?? [];
// What a step's text is matched by: as Kata gets it, on one line.
const keyOf = (text: string) => squeeze(sendable(text));
// The same for `tick`, where the plugin's own lines quote a `"` as `'`.
const unquoted = (text: string) => text.replace(/"/g, "'");
type Written = { issue: KataIssue };
const writer = ({ kata, job, ref, cwd }: ChecklistTarget, action: "add" | "done") => async (revision: number, ...rest: string[]): Promise<Written> =>
	JSON.parse(await kata.run(job, ["checklist", action, ref, ...(action === "add" ? ["--if-match", `rev-${revision}`, "--", ...rest] : [...rest, "--if-match", `rev-${revision}`])], cwd));

export async function addSteps(target: ChecklistTarget, texts: readonly string[], out: Pick<StepsAdded, "added" | "there" | "failed" | "untried">): Promise<void> {
	const write = writer(target, "add");
	let revision = 0, open = new Set<string>();
	const look = async () => {
		const issue = await target.read();
		revision = issue.revision;
		open = new Set(stepsIn(issue).filter(step => !step.done).map(step => step.text));
	};
	await look();
	for (const [at, text] of texts.entries()) {
		const key = keyOf(text);
		if (open.has(key)) { out.there.push(text); continue; }
		const add = async () => { revision = (await write(revision, text)).issue.revision; };
		try {
			try { await add(); }
			catch (error) {
				if (lastingRefusal(error)) throw error;
				await look();
				// A conflict proves nothing of ours was written; a lost answer does not say who wrote the step.
				if (open.has(key)) { (isKataCode(error, "revision_conflict") ? out.there : out.added).push(text); continue; }
				await add();
			}
		} catch (error) {
			out.failed.push(text);
			out.untried.push(...texts.slice(at + 1));
			throw error;
		}
		open.add(key);
		out.added.push(text);
	}
}

/** Ticks the steps `items` name, each by its ID, its text, or that text as the plan shows it (cut, escaped, without a box). All are matched before the first write: when one cannot be, `refuse` words the error and nothing is written. */
export async function tickSteps(target: ChecklistTarget, items: readonly string[], out: StepsTicked, refuse: (why: TickRefusal) => Error): Promise<void> {
	const issue = await target.read();
	// The checklist and revision as last read; our own writes move the revision on and tick only what they name.
	let steps = stepsIn(issue), revision = issue.revision;
	// `byText`: named by its text alone, so a step that reads otherwise by now is not the one meant.
	const tick = new Map<string, Step & { byText: boolean }>(), unknown: string[] = [], ambiguous: TickRefusal["ambiguous"] = [];
	for (const item of items) {
		const byId = steps.find(step => step.id === item.trim()), key = unquoted(keyOf(item));
		const named = byId ? [byId] : steps.filter(step => unquoted(step.text) === key || unquoted(shownStep(step.text)) === key);
		const open = named.filter(step => !step.done);
		if (!named.length) unknown.push(item);
		else if (!open.length) out.already.push(named[0]!.text);
		// Steps that only look alike are not told apart by what was sent, even when one of them alone is open.
		else if (open.length > 1 || named.some(step => step.text !== open[0]!.text)) ambiguous.push({ text: item, steps: named });
		else tick.set(open[0]!.id, { ...open[0]!, byText: !byId && (tick.get(open[0]!.id)?.byText ?? true) });
	}
	if (unknown.length || ambiguous.length) throw refuse({ unknown, ambiguous, open: steps.filter(step => !step.done) });
	const write = writer(target, "done"), chosen = [...tick.values()];
	for (const [at, { id, text, byText }] of chosen.entries()) {
		// What the last read says in place of a write: `done` as `doneBy` words it, `gone` for a step removed or, named by its text, reworded.
		const settled = (doneBy: "already" | "ticked") => {
			const step = steps.find(step => step.id === id);
			return step?.done ? doneBy : !step || byText && step.text !== text ? "gone" as const : undefined;
		};
		const done = async () => {
			revision = (await write(revision, id)).issue.revision;
			return "ticked" as const;
		};
		try {
			const result = settled("already") ?? await done().catch(async error => {
				if (lastingRefusal(error)) throw error;
				const now = await target.read();
				steps = stepsIn(now);
				revision = now.revision;
				// A conflict proves nothing of ours was written; a lost answer does not say who ticked it.
				return settled(isKataCode(error, "revision_conflict") ? "already" : "ticked") ?? done();
			});
			out[result].push(text);
		} catch (error) {
			out.failed.push(text);
			out.untried.push(...chosen.slice(at + 1).map(step => step.text));
			throw error;
		}
	}
}
