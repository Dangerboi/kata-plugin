import { existsSync } from "node:fs";
import path from "node:path";
import { teammateFor } from "../../../core/delegates";
import { createKata, isKataCode, isUnusable, NO_JOB, reasonOf } from "../../../core/kata-cli";
import { digest, doneCloseArgs, hasLabel, type KataIssue, META, NEEDS_REVIEW, proofMessage, reviewLabelArgs, slug, teammateOf } from "../../../core/model";
import { execKata } from "../../../core/node-host";

type Task = {
	id: string; key: string; title: string; projectId: string; repo?: { name: string } | null;
	kind: string; reviewOf?: string | null; parentId: string | null; assignee: string | null;
	status: "open" | "active" | "done" | "dropped"; closedReason: string | null; replacedBy?: string;
	children: { total: number }; goal: string | null; outcome?: string | null;
	closing?: { note: string | null; facts?: { text: string }[] } | null;
	delivery?: { pullRequests?: { merged?: boolean; url?: string }[] } | null;
};
type Board = {
	tasks: Task[];
	projects: { id: string; name: string; repo: { name: string } | null }[];
	links: { type: string; fromId: string; toId: string }[];
};
type Links = { parent?: string; waits: string[] };
const TASK = "infinitary.task", LINKS = "infinitary.links";
const active = (task: Task) => task.status === "open" || task.status === "active";

export async function axi(...args: string[]) {
	const result = await execKata("infinitary-axi", [...args, "--json"], { cwd: process.cwd(), timeout: 65_000 });
	if (result.code || result.killed) throw new Error(result.stderr || result.stdout || "infinitary-axi timed out");
	return JSON.parse(result.stdout);
}

async function read<T>(channel: string, ...args: string[]): Promise<T> {
	return (await axi("api", channel, ...args)).value;
}

export async function mirror() {
	const cwd = process.cwd();
	const kata = createKata({ exec: execKata, path, executable: "kata", teammate: () => undefined,
		ctx: () => undefined, session: () => undefined, debug: () => {} });
	const run = (...args: string[]) => kata.run(NO_JOB, args, cwd, { workspace: false });
	const board = await read<Board>("inf:tasks:board");
	const repos = await read<{ name: string; path: string }[]>("inf:repos:list");
	const rows: KataIssue[] = JSON.parse(await run("list", "--all", "--status", "all", "--label", "infinitary")).issues;
	const issues = new Map<string, KataIssue>();
	for (const issue of rows) {
		const id = issue.metadata?.[TASK];
		if (typeof id === "string") issues.set(id, issue);
	}
	const tasks = board.tasks.filter(t => t.kind === "work" && !t.reviewOf);
	const present = new Set(board.tasks.map(t => t.id));
	const ended = new Set(tasks.filter(t => !active(t)).map(t => t.id));
	const details = new Map<string, Task>();
	async function detail(id: string) {
		if (!details.has(id)) details.set(id, await read<Task>("inf:tasks:detail", id, "--string"));
		return details.get(id);
	}

	async function create(task: Task): Promise<KataIssue> {
		const project = board.projects.find(p => p.id === task.projectId)!;
		const folder = repos.find(r => r.name === (task.repo ?? project.repo)?.name)?.path;
		const args = ["--force-new", "--label", "infinitary", "--meta", TASK + "=" + task.id,
			"--idempotency-key", "infinitary-" + digest(task.id), "--body", (await detail(task.id))?.goal ?? "", "--", task.title];
		if (folder && existsSync(folder)) {
			try {
				return JSON.parse(await kata.run(NO_JOB, ["create", ...args], folder, { env: { KATA_DEFAULT_PROJECT: "" } })).issue;
			} catch (error) {
				if (!isKataCode(error, "project_not_initialized")) throw error;
			}
		}
		const fallback = process.env.KATA_DEFAULT_PROJECT;
		if (!fallback) await kata.createProject(NO_JOB, project.name, cwd);
		const label = fallback ? ["--label", slug(project.name) ?? project.id] : [];
		return JSON.parse(await run("create", "--project", fallback || project.name, ...label, ...args)).issue;
	}

	for (const task of tasks) {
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
	}

	for (const task of tasks) {
		const issue = issues.get(task.id)!;
		const old: Links = JSON.parse(String(issue.metadata?.[LINKS] ?? '{"waits":[]}'));
		const parent = task.parentId && issues.has(task.parentId) ? task.parentId : undefined;
		const waits = board.links.filter(l => l.type === "blocks" && l.toId === task.id && issues.has(l.fromId)).map(l => l.fromId);
		const keep = (id: string) => !present.has(id) || !issues.has(id);
		const next: Links = { parent: parent ?? (old.parent && keep(old.parent) ? old.parent : undefined),
			waits: [...new Set([...waits, ...old.waits.filter(keep)])] };
		const edits: string[] = [];
		if (old.parent !== next.parent) {
			if (next.parent) edits.push("--parent", issues.get(next.parent)!.qualified_id!);
			else if (old.parent) edits.push("--remove-parent", issues.get(old.parent)!.qualified_id!);
		}
		for (const id of old.waits) if (!next.waits.includes(id)) edits.push("--remove-blocked-by", issues.get(id)!.qualified_id!);
		for (const id of next.waits) if (!old.waits.includes(id)) edits.push("--blocked-by", issues.get(id)!.qualified_id!);
		if (edits.length) {
			await run("edit", issue.qualified_id!, ...edits);
			await run("meta", "set", issue.qualified_id!, LINKS, JSON.stringify(next));
		}
		if (active(task) && task.assignee && !issue.owner) {
			const current = edits.length ? (await kata.show(NO_JOB, issue.qualified_id!, cwd)).issue : issue;
			if (current.owner) continue;
			const name = teammateFor(task.id, undefined, task.assignee);
			await run("meta", "set", issue.qualified_id!, META.teammate, name, "--if-match", String(current.revision));
			await run("claim", issue.qualified_id!, "--if-unowned", "--teammate", name);
			console.log("Claimed", task.key, name);
		}
	}

	const closing = new Map<string, Task>();
	for (const [id, issue] of issues) {
		if (issue.status === "closed" || hasLabel(issue, NEEDS_REVIEW)) continue;
		if (present.has(id) && !ended.has(id)) continue;
		const task = await detail(id);
		if (task && !active(task)) closing.set(id, task);
	}
	async function settle(task: Task) {
		if (!closing.delete(task.id)) return;
		for (const child of closing.values()) if (child.parentId === task.id) await settle(child);
		const ref = issues.get(task.id)!.qualified_id!;
		const issue = (await kata.show(NO_JOB, ref, cwd)).issue;
		if (issue.status === "closed" || hasLabel(issue, NEEDS_REVIEW)) return;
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
			const container = task.closedReason === "finished" && task.children.total > 0 && !task.assignee;
			const result = task.outcome?.trim() || task.closing?.facts?.map(f => f.text).join("\n").trim() || (container && note);
			if (!result && !evidence.length) return review("No merged pull request or result was recorded.");
			if (!evidence.length) evidence.push("external:Infinitary task " + task.key);
			const message = proofMessage({ message: "Infinitary completed task " + task.key + ": " + (result || task.title), evidence });
			args = doneCloseArgs(ref, issue.revision, message, evidence);
		}
		const teammate = teammateOf(issue);
		try {
			await run(...args, ...(teammate ? ["--teammate", teammate] : []));
			console.log("Closed", task.key, ref);
		} catch (error) {
			if (isUnusable(error)) throw error;
			if (isKataCode(error, "sibling_throttle") || isKataCode(error, "parent_has_open_children")) return;
			await review(reasonOf(error));
		}
	}
	for (const task of closing.values()) await settle(task);
}
