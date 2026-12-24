// Generated from core/local-project.ts; edit there.
// The project of a folder without a git remote (Kata 0.28.0 and later). The plugin attaches no alias, so Kata itself remembers the
// folder: the project whose metadata names it is its project, whatever the project is called.
import { canonicalNew, canonicalPath } from "./canonical-path";
import { FOLDER_KEY, isKataCode, meetsMinimum, type Job, type Kata, type Project } from "./kata-cli";
import { LIMITS } from "./limits";
import { digest, type KataIssue } from "./model";
import type { PathOps, Platform } from "./platform";
import { QUALIFIED_REF_ONLY, UNREADABLE_IN_PROJECT } from "./refs";

// The release that has project metadata and names local folders apart.
const LOCAL_NAMES_FROM = "0.28.0";

// `root`: the canonical path of the repository, or of the folder when it is no repository. `alias`: the identity Kata would attach to it.
export type LocalFolder = { root: string; alias: string; repo: boolean };

// A name Kata takes but the ref grammar cannot read is made readable; a digest keeps names apart whose letters are lost.
export function refName(name: string): string {
	if (QUALIFIED_REF_ONLY.test(`${name}#0000`)) return name;
	const readable = name.replace(UNREADABLE_IN_PROJECT, "-").replace(/^[-.\p{M}]+|-+$/gu, "");
	const lost = name.match(UNREADABLE_IN_PROJECT)?.some(part => /[\p{L}\p{N}]/u.test(part));
	return readable && !lost ? readable : `${readable || "workspace"}-${digest(name).slice(0, 8)}`;
}

// Kata's `LocalNameCandidates`: the folder, then the folder with each parent (`api`, `work-api`, …), and on Windows with the volume.
function localNames(path: Pick<PathOps, "dirname" | "basename">, root: string): string[] {
	const parts: string[] = [], names: string[] = [];
	let dir = root;
	for (; path.dirname(dir) !== dir; dir = path.dirname(dir)) {
		parts.unshift(path.basename(dir).trim());
		names.push(parts.join("-"));
	}
	const volume = dir.replace(/[:\\/]+/g, "-").replace(/^-+|-+$/g, "");
	if (volume && parts.length) names.push([volume, ...parts].join("-"));
	return names.map(refName);
}

export function localProjects({ kata, platform }: { kata: Kata; platform: Pick<Platform, "path" | "realpath"> }) {
	const { path } = platform;
	const fresh = (job: Job, cwd: string) => kata.projects(job, cwd, true);
	const markedIn = (held: readonly Project[], root: string) => held.find(p => p.folder === root)?.name;
	const options = { timeout: LIMITS.projectCreateMs, workspace: false };

	// Each host records the folder a plan was made in on its parent issue (`<host>.workspace`). Only a repository's subfolders are the
	// repository, deleted ones too; any other folder, gone or on another machine that shares the daemon, is another's.
	const issuesOf = async (job: Job, name: string, cwd: string): Promise<(KataIssue & { parent?: { uid?: string } })[]> =>
		JSON.parse(await kata.run(job, ["list", "--project", name, "--status", "all", "--limit", "0"], cwd, options)).issues ?? [];
	const foldersOf = (issue: KataIssue) => Object.entries(issue.metadata ?? {}).flatMap(([key, value]) => key.endsWith(".workspace") && typeof value === "string" ? [value] : []);
	async function within(folder: Pick<LocalFolder, "root" | "repo">, file: string, cwd: string): Promise<boolean> {
		const rel = path.relative(folder.root, await canonicalNew(platform, file, cwd));
		return rel === "" || folder.repo && !(rel === ".." || /^\.\.[\\/]/.test(rel) || /^([a-zA-Z]:)?[\\/]/.test(rel));
	}
	async function planOwner(job: Job, name: string, folder: LocalFolder, cwd: string): Promise<"here" | "elsewhere" | undefined> {
		const recorded = new Set((await issuesOf(job, name, cwd)).flatMap(foldersOf));
		for (const file of recorded) if (await within(folder, file, cwd)) return "here";
		return recorded.size ? "elsewhere" : undefined;
	}

	// Whether an unmarked project can become this folder's. `before`: the name the plugin took before it marked projects, which is this
	// folder's only when it holds its plans. `owner`: whose plans a project holds.
	async function free(job: Job, project: Project, folder: LocalFolder, cwd: string, before: boolean, owner: () => ReturnType<typeof planOwner>): Promise<boolean> {
		const aliases = await kata.aliases(job, project, cwd);
		const own = aliases.includes(folder.alias) || aliases.includes(`local://${folder.root}`);
		if (aliases.length && !own) return false;
		if (before) return await owner() === "here";
		return own || await owner() !== "elsewhere";
	}

	return {
		supported(): boolean {
			const version = kata.release()?.version;
			return !!version && !!meetsMinimum(version, LOCAL_NAMES_FROM);
		},
		// `alias`: the refusal's, which Kata gives for a repository only.
		async locate(alias: string | undefined, cwd: string): Promise<LocalFolder> {
			const written = alias ? alias.slice("local://".length) : path.resolve(cwd);
			return { root: await canonicalPath(platform, written, cwd), alias: `local://${written}`, repo: alias !== undefined };
		},
		marked: async (job: Job, folder: LocalFolder, cwd: string) => markedIn(await fresh(job, cwd), folder.root),
		// The folder's open plans and open plan tasks in a project, each named once: Kata moves an issue's children along.
		// `sole`: no plan there is another folder's, and no other folder's mark or alias is on it, so the whole project is this folder's.
		async openWork(job: Job, project: Project, folder: string, cwd: string): Promise<{ refs: string[]; sole: boolean }> {
			const issues = await issuesOf(job, project.name, cwd), root = { root: await canonicalPath(platform, folder, cwd), repo: true };
			const plans = new Set<string>();
			let sole = project.folder === undefined || project.folder === root.root;
			for (const issue of issues) for (const file of foldersOf(issue)) {
				if (await within(root, file, cwd)) plans.add(issue.uid);
				else sole = false;
			}
			const open = issues.filter(issue => issue.status === "open" && (plans.has(issue.uid) || plans.has(issue.parent?.uid ?? "")));
			const refs = open.filter(issue => !open.some(other => other.uid === issue.parent?.uid)).map(issue => issue.qualified_id ?? `${project.name}#${issue.short_id}`);
			if (sole && refs.length) sole = (await kata.aliases(job, project, cwd)).every(alias => alias === `local://${root.root}` || alias === `local://${folder}`);
			return { refs, sole };
		},
		// The folder's project, chosen and marked when none is yet: `before`, then Kata's names in order. Kata's revision guard lets only
		// one folder mark a project. Any failed read or write is thrown: a guessed name could be another folder's project.
		async take(job: Job, folder: LocalFolder, before: string, cwd: string): Promise<string> {
			let held = await fresh(job, cwd);
			const owners = new Map<number, ReturnType<typeof planOwner>>();
			const names = localNames(path, folder.root);
			const candidates = [before, ...names, `${names[0] ?? "workspace"}-${digest(folder.root).slice(0, 8)}`];
			for (const [at, name] of candidates.entries()) {
				for (;;) {
					const mine = markedIn(held, folder.root);
					if (mine) return mine;
					let project = held.find(p => p.name === name), made = false;
					if (!project) {
						if (at === 0) break;
						try {
							const created = JSON.parse(await kata.createProject(job, name, cwd));
							project = { id: created.project.id, name, revision: created.project.revision, folder: created.project.metadata?.[FOLDER_KEY] };
							made = created.created === true;
						} catch (error) {
							if (isKataCode(error, "project_archived")) break;
							throw error;
						}
					}
					if (project.folder !== undefined) {
						if (project.folder === folder.root) return name;
						break;
					}
					const { id } = project;
					if (!made && !await free(job, project, folder, cwd, at === 0, () => owners.get(id) ?? owners.set(id, planOwner(job, name, folder, cwd)).get(id)!)) break;
					try {
						await kata.run(job, ["projects", "meta", "set", String(project.id), FOLDER_KEY, folder.root, "--if-match", String(project.revision)], cwd, options);
						return name;
					} catch (error) {
						if (!isKataCode(error, "revision_conflict")) throw error;
						held = await fresh(job, cwd);
					}
				}
			}
			throw new Error(`Every Kata project name for ${folder.root} is taken: run \`kata init --project <name>\` in the folder.`);
		},
	};
}
