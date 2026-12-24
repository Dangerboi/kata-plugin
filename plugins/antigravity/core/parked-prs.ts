// Generated from core/parked-prs.ts; edit there.
// A session start's check of the PRs its waiting tasks wait on. A task blocked with `pr:<url>` closes done, citing each PR, once `gh` says every one is merged and the issue still waits on them (see `closeParked`);
// a task marked done and waiting on the merge is only reported, its close stays the agent's. A PR closed unmerged is reported and closes nothing. Only `gh`'s own answer counts here.
// Background work that never holds the prompt.
// A `gh` that is missing, not logged in, offline, too slow or without an answer for the URL means the PR's state is unknown: the task stays parked and a later start asks again.
import type { Job } from "./kata-cli";
import { LIMITS } from "./limits";
import { waitedPrs, type Task } from "./model";
import type { Exec } from "./platform";

interface ParkedPlan {
	id: string | undefined;
	local: boolean;
	down: boolean;
	workspace: string;
	tasks: readonly Task[];
}

export interface ParkedSweepDeps {
	// Runs `gh`: work that outlives the event that started it.
	run: Exec;
	now(): number;
	debug(error: unknown): void;
	plan(): ParkedPlan;
	// A waiting task this session may act on: no delegate or other session holds it.
	sweepable(task: Task): boolean;
	key(task: Task): string;
	// The keys the last start asked about, in order, when it did not reach every waiting task.
	asked(): readonly string[];
	saveAsked(job: Job, keys: string[]): void;
	serial<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	reload(job: Job): Promise<void>;
	close(job: Job, task: Task, urls: string[]): Promise<void>;
	// Told once per task and URL, and again after the PR was seen open.
	closedUnmerged(task: Task, url: string): void;
	toldClosed(task: Task, url: string): boolean;
	reopened(task: Task, url: string): void;
	mergedWaiting(task: Task, urls: string[]): void;
	drain(job: Job): Promise<void>;
}

async function prState(deps: ParkedSweepDeps, url: string, cwd: string, timeout: number): Promise<string | undefined> {
	try {
		const out = await deps.run("gh", ["pr", "view", url, "--json", "state"], { cwd, timeout });
		if (out.code !== 0 || out.killed) { deps.debug(`gh pr view ${url} gave no state (exit ${out.code}): ${out.stderr ?? ""}`); return undefined; }
		const found = JSON.parse(out.stdout)?.state;
		return typeof found === "string" ? found : undefined;
	} catch (error) { deps.debug(error); return undefined; }
}

// The waiting tasks from the one after the last asked, and as many whole tasks of them as name at most `parkedPrMax` PRs.
function batchOf(deps: ParkedSweepDeps, waiting: readonly Task[]): Task[] {
	const keys = waiting.map(deps.key);
	const last = [...deps.asked()].reverse().find(key => keys.includes(key));
	const from = last === undefined ? 0 : keys.indexOf(last) + 1;
	const batch: Task[] = [], urls = new Set<string>();
	for (const task of [...waiting.slice(from), ...waiting.slice(0, from)]) {
		const more = waitedPrs(task).filter(url => !urls.has(url));
		if (batch.length && urls.size + more.length > LIMITS.parkedPrMax) break;
		batch.push(task);
		for (const url of more) urls.add(url);
	}
	return batch;
}

export async function sweepParked(deps: ParkedSweepDeps, id: string, ms: number = LIMITS.parkedPrSweepMs): Promise<void> {
	const open = () => { const plan = deps.plan(); return plan.id === id && !plan.local && !plan.down; };
	if (!open()) return;
	const plan = deps.plan();
	const waiting = plan.tasks.filter(deps.sweepable);
	if (!waiting.length) return;
	const batch = batchOf(deps, waiting);
	const deadline = deps.now() + ms, states = new Map<string, string | undefined>(), asked: Task[] = [];
	for (const task of batch) {
		for (const url of waitedPrs(task)) {
			const left = deadline - deps.now();
			if (!states.has(url) && left >= LIMITS.parkedPrMinViewMs) states.set(url, await prState(deps, url, plan.workspace, Math.min(LIMITS.parkedPrViewMs, left)));
		}
		if (!waitedPrs(task).every(url => states.has(url))) break;
		asked.push(task);
	}
	// Nothing asked, for want of time: the next start begins where this one did.
	if (!states.size) return;
	// A task whose PRs outlast the whole check still counts, so that it never holds the others back.
	if (!asked.length) asked.push(batch[0]!);
	const found = [...states.values()].some(state => state === "MERGED" || state === "CLOSED")
		|| batch.some(task => waitedPrs(task).some(url => states.get(url) === "OPEN" && deps.toldClosed(task, url)));
	const partial = asked.length < waiting.length;
	if (!found && !partial && !deps.asked().length) return;
	await deps.serial(async job => {
		const now = deps.plan();
		if (now.id !== id || now.local) return;
		deps.saveAsked(job, partial ? asked.map(deps.key) : []);
		if (!found) return;
		await deps.reload(job);
		for (const task of deps.plan().tasks.filter(deps.sweepable)) {
			const urls = waitedPrs(task);
			for (const url of urls) {
				if (states.get(url) === "CLOSED") deps.closedUnmerged(task, url);
				else if (states.get(url) === "OPEN") deps.reopened(task, url);
			}
			if (!urls.length || !urls.every(url => states.get(url) === "MERGED")) continue;
			if (task.waiting) deps.mergedWaiting(task, urls);
			else await deps.close(job, task, urls).catch(deps.debug);
		}
		await deps.drain(job);
	});
}
