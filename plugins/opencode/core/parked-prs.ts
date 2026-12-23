// Generated from core/parked-prs.ts; edit there.
// A session start's check of the PRs its parked tasks wait on: a task blocked with `pr:<url>` closes done, citing the PR, once `gh` says the PR is merged and the issue still waits on it (see `closeParked`).
// Background work that never holds the prompt.
// A `gh` that is missing, not logged in, offline, too slow or without an answer for the URL means the PR's state is unknown: the task stays parked and the next start asks again.
import type { Job } from "./kata-cli";
import { LIMITS } from "./limits";
import type { Task } from "./model";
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
	// A parked task this session may close: no delegate or other session holds it.
	sweepable(task: Task): boolean;
	serial<T>(fn: (job: Job) => Promise<T>): Promise<T>;
	reload(job: Job): Promise<void>;
	close(job: Job, task: Task, url: string): Promise<void>;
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

export async function sweepParked(deps: ParkedSweepDeps, id: string): Promise<void> {
	const open = () => { const plan = deps.plan(); return plan.id === id && !plan.local && !plan.down; };
	if (!open()) return;
	const plan = deps.plan();
	const urls = [...new Set(plan.tasks.filter(deps.sweepable).map(t => t.pr!))].slice(0, LIMITS.parkedPrMax);
	if (!urls.length) return;
	const deadline = deps.now() + LIMITS.parkedPrSweepMs, merged = new Set<string>();
	for (const url of urls) {
		const left = deadline - deps.now();
		if (left <= 0) break;
		if (await prState(deps, url, plan.workspace, Math.min(LIMITS.parkedPrViewMs, left)) === "MERGED") merged.add(url);
	}
	if (!merged.size) return;
	await deps.serial(async job => {
		const now = deps.plan();
		if (now.id !== id || now.local) return;
		await deps.reload(job);
		const after = deps.plan();
		for (const task of after.tasks.filter(t => deps.sweepable(t) && merged.has(t.pr!))) await deps.close(job, task, task.pr!).catch(deps.debug);
		await deps.drain(job);
	});
}
