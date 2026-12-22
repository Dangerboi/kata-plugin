import { existsSync } from "node:fs";
import path from "node:path";
import { teammateFor } from "../../../core/delegates";
import { createKata, isKataCode, isUnusable, NO_JOB, reasonOf } from "../../../core/kata-cli";
import { digest, doneCloseArgs, hasLabel, type KataIssue as Issue, META, NEEDS_REVIEW, proofMessage, reviewLabelArgs, slug, teammateOf } from "../../../core/model";
import { execKata } from "../../../core/node-host";

type KataIssue = Issue & { parent?: { qualified_id: string } | null };
type Task = {
	id: string; key: string; title: string; projectId: string; repo?: { name: string } | null;
	kind: string; reviewOf?: string | null; parentId: string | null; assignee: string | null;
	status: "open" | "active" | "done" | "dropped"; closedReason: string | null; replacedBy?: string;
	children: { total: number }; goal: string | null; outcome?: string | null;
	firstmate?: string | null; closing?: { note: string | null } | null;
	delivery?: { pullRequests?: { merged?: boolean; url?: string }[] } | null;
};
type Board = {
	tasks: Task[];
	projects: { id: string; name: string; repo: { name: string } | null }[];
	links: { type: string; fromId: string; toId: string }[];
};
const TASK = "infinitary.task";
const active = (task: Task) => task.status === "open" || task.status === "active";

export async function axi(...args: string[]) {
	const result = await execKata("infinitary-axi", [...args, "--json"], { cwd: process.cwd(), timeout: 65_000 });
	if (result.code || result.killed) throw new Error(result.stderr || result.stdout || "infinitary-axi timed out");
	return JSON.parse(result.stdout);
}

async function read<T>(channel: string, ...args: string[]): Promise<T> {
	return (await axi("api", channel, ...args)).value;
}

// Records the crewmate's name on an issue and returns the issue as it then is. A name the mirror did not make stays,
// and an owned issue without one is given none.
async function nameTeammate(run: (...args: string[]) => Promise<string>, ref: string, task: Task, issue: KataIssue): Promise<KataIssue> {
	if (!task.assignee) return issue;
	const previous = teammateOf(issue);
	const name = teammateFor(task.id, undefined, task.assignee);
	if (previous === name || ((previous || issue.owner) && !previous.endsWith(name.slice(name.lastIndexOf("-"))))) return issue;
	return JSON.parse(await run("meta", "set", ref, META.teammate, name, "--if-match", String(issue.revision))).issue;
}

// The latest reason each task gave at each step of a pass: one is printed when it first appears or changes.
// A step that gets its list forgets the tasks no longer on it.
const reported = new Map<string, string>();

// A task that fails or waits in a pass makes its parent wait for the next one, unless a person moved its issue elsewhere.
export async function mirror() {
	const cwd = process.cwd();
	const kata = createKata({ exec: execKata, path, executable: "kata", teammate: () => undefined,
		ctx: () => undefined, session: () => undefined, debug: () => {} });
	const run = (...args: string[]) => kata.run(NO_JOB, args, cwd, { workspace: false });
	const board = await read<Board>("inf:tasks:board");
	const repos = await read<{ name: string; path: string }[]>("inf:repos:list");
	const rows: KataIssue[] = JSON.parse(await run("list", "--all", "--status", "all", "--meta", TASK)).issues;
	const issues = new Map<string, KataIssue>();
	for (const issue of rows) {
		const id = issue.metadata?.[TASK];
		if (typeof id === "string") issues.set(id, issue);
	}
	const tasks = board.tasks.filter(t => t.kind === "work" && !t.reviewOf);
	const running = new Set(board.tasks.filter(active).map(t => t.id));
	const detail = (id: string) => read<Task>("inf:tasks:detail", id, "--string");
	const deferred = new Set<string>();
	let step = 0;

	async function create(task: Task): Promise<KataIssue> {
		const project = board.projects.find(p => p.id === task.projectId)!;
		const folder = repos.find(r => r.name === (task.repo ?? project.repo)?.name)?.path;
		const args = ["--force-new", "--idempotency-key", "infinitary-" + task.id, "--label", "infinitary", "--meta", TASK + "=" + task.id,
			"--body", (await detail(task.id)).goal ?? "", "--", task.title];
		if (folder && existsSync(folder)) {
			const bound = await kata.run(NO_JOB, ["create", ...args], folder, { env: { KATA_DEFAULT_PROJECT: "" } }).catch((error: unknown): undefined => {
				if (!isKataCode(error, "project_not_initialized")) throw error;
			});
			if (bound !== undefined) return JSON.parse(bound).issue;
		}
		const fallback = process.env.KATA_DEFAULT_PROJECT;
		const name = fallback || project.name.replaceAll("#", "-");
		if (!fallback) await kata.createProject(NO_JOB, name, cwd);
		const label = fallback ? ["--label", slug("project " + (slug(project.name) ?? project.id))!] : [];
		return JSON.parse(await run("create", "--project", name, ...label, ...args)).issue;
	}

	async function eachTask<T extends { id: string; key: string }>(list: T[], action: (task: T) => Promise<void>) {
		step++;
		for (const at of reported.keys()) if (at.startsWith(step + " ") && !list.some(task => step + " " + task.id === at)) reported.delete(at);
		for (const task of list) {
			const at = step + " " + task.id;
			try {
				await action(task);
				reported.delete(at);
			} catch (error) {
				if (isUnusable(error)) throw error;
				const reason = reasonOf(error);
				if (reported.get(at) !== reason) console.error(task.key, reason);
				reported.set(at, reason);
				// A task deleted in Infinitary fails every read, so no parent waits for it.
				if (!reason.startsWith('error: "Unknown task ')) deferred.add(task.id);
			}
		}
	}

	await eachTask(tasks, async task => {
		const issue = issues.get(task.id);
		if (!issue) {
			const created = await create(task);
			created.qualified_id = await kata.qualify(NO_JOB, created, cwd);
			issues.set(task.id, created);
			console.log("Created", task.key, created.uid);
		} else if (active(task) && issue.status === "closed") {
			await run("reopen", issue.qualified_id!);
			Object.assign(issue, (await kata.show(NO_JOB, issue.qualified_id!, cwd)).issue);
		}
	});

	const refOf = (id: string) => issues.get(id)?.qualified_id;
	const mirrored = new Set([...issues.values()].map(issue => issue.qualified_id));
	const onBoard = new Set(board.tasks.map(t => refOf(t.id)));
	await eachTask(tasks, async task => {
		const issue = issues.get(task.id);
		if (!issue) return;
		const parent = task.parentId && refOf(task.parentId);
		const currentParent = issue.parent?.qualified_id;
		const waits = new Set(board.links.filter(l => l.type === "blocks" && l.toId === task.id).map(l => refOf(l.fromId)));
		const blockers = new Set(issue.blocked_by?.map(link => link.qualified_id));
		const edits = task.title === issue.title ? [] : ["--title", task.title];
		if (parent && parent !== currentParent && (!currentParent || mirrored.has(currentParent))) edits.push("--parent", parent);
		else if (!task.parentId && currentParent && onBoard.has(currentParent)) edits.push("--remove-parent", currentParent);
		for (const ref of blockers) if (ref && onBoard.has(ref) && !waits.has(ref)) edits.push("--remove-blocked-by", ref);
		for (const ref of waits) if (ref && !blockers.has(ref)) edits.push("--blocked-by", ref);
		const reply = edits.length ? JSON.parse(await run("edit", issue.qualified_id!, ...edits)) : { issue };
		// A changed parent is named apart from the reply's issue, and the wait check below reads it.
		if (reply.changes?.parent_set || reply.changes?.parent_removed) issue.parent = reply.changes.parent_set;
		const current: KataIssue = reply.issue;
		if (issue.status === "closed" || !task.assignee) return;
		const name = teammateOf(await nameTeammate(run, issue.qualified_id!, task, current));
		if (current.owner) return;
		await run("claim", issue.qualified_id!, "--if-unowned", "--teammate", name);
		console.log("Claimed", task.key, name);
	});

	const closing = new Map<string, Task>();
	await eachTask([...issues].map(([key, issue]) => ({ id: key, key, issue })), async ({ key, issue }) => {
		if (issue.status === "closed" || hasLabel(issue, NEEDS_REVIEW) || running.has(key)) return;
		const task = await detail(key);
		if (!active(task)) closing.set(key, task);
	});
	async function settle(task: Task) {
		if (!closing.delete(task.id)) return;
		for (const child of closing.values()) if (child.parentId === task.id) await settle(child);
		const ref = issues.get(task.id)!.qualified_id!;
		if (tasks.some(t => t.parentId === task.id && deferred.has(t.id) && mirrored.has(issues.get(t.id)?.parent?.qualified_id ?? ref))) return void deferred.add(task.id);
		// A child that has left the board is known only by its issue's parent.
		if ([...deferred].some(id => issues.get(id)?.parent?.qualified_id === ref)) return void deferred.add(task.id);
		const shown = (await kata.show(NO_JOB, ref, cwd)).issue;
		if (shown.status === "closed" || hasLabel(shown, NEEDS_REVIEW)) return;
		const issue = await nameTeammate(run, ref, task, shown);
		async function review(why: string) {
			await run("comment", ref, "--idempotency-key", "infinitary-review-" + digest(ref, why), "--body", "Infinitary task " + task.key + ": " + why);
			await run(...reviewLabelArgs(ref));
			console.log("Needs review", task.key, why);
		}
		const note = task.closing?.note?.trim();
		if (task.closedReason === "failed") return review(note ? "Failed: " + note : "Task failed.");
		let args: string[];
		if (task.status === "dropped") {
			const reason = [task.closedReason, note, task.replacedBy && "replaced by " + task.replacedBy].filter(Boolean).join(", ");
			args = ["close", ref, "--wontfix", "--if-match", String(issue.revision), "--message",
				"Infinitary dropped task " + task.key + ". Work on this task was discontinued for the recorded reason: " + reason];
		} else {
			const evidence = (task.delivery?.pullRequests ?? []).flatMap(pr => pr.merged && pr.url ? ["pr:" + pr.url] : []);
			const noteIsResult = task.closedReason === "finished" && (task.firstmate || (task.children.total > 0 && !task.assignee));
			const result = task.closedReason !== "superseded" && (task.outcome?.trim() || (noteIsResult && note));
			if (!result && !evidence.length) return review("No merged pull request or result was recorded.");
			if (!evidence.length) evidence.push("external:Infinitary task " + task.key);
			const message = proofMessage({ message: "Infinitary completed task " + task.key + ": " + (result || task.title), evidence });
			args = doneCloseArgs(ref, issue.revision, message, evidence);
		}
		const teammate = teammateOf(issue);
		try {
			if (issue.owner) await run("claim", ref);
			await run(...args, ...(teammate ? ["--teammate", teammate] : []));
			console.log("Closed", task.key, ref);
		} catch (error) {
			if (isUnusable(error) || isKataCode(error, "sibling_throttle") || isKataCode(error, "revision_conflict")) throw error;
			await review(reasonOf(error));
		}
	}
	for (const task of closing.values()) await settle(task);
}
