// Generated from core/local-project.ts; edit there.
// The project of a folder without a git remote (Kata 0.28.0 and later). The plugin attaches no alias, so Kata itself remembers the
// folder: the project whose metadata names it is its project, whatever the project is called. The mark stays the folder's when its
// repository gains a remote, and keeps other repositories off the project.
import { canonicalPath } from "./canonical-path";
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

	// Each host records the folder a plan was made in on its parent issue (`<host>.workspace`). One that is not here (gone, or on another
	// machine that shares the daemon) is another folder's; only a repository's subfolders are the repository.
	async function planOwner(job: Job, name: string, folder: LocalFolder, cwd: string): Promise<"here" | "elsewhere" | undefined> {
		const issues: KataIssue[] = JSON.parse(await kata.run(job, ["list", "--project", name, "--status", "all", "--limit", "0"], cwd, options)).issues ?? [];
		const recorded = new Set(issues.flatMap(issue => Object.entries(issue.metadata ?? {}).flatMap(([key, value]) => key.endsWith(".workspace") && typeof value === "string" ? [value] : [])));
		let elsewhere = false;
		for (const file of recorded) {
			const at = await platform.realpath(path.resolve(cwd, file)).catch(() => undefined);
			const rel = at === undefined ? undefined : path.relative(folder.root, at);
			if (rel !== undefined && (rel === "" || folder.repo && !(rel === ".." || /^\.\.[\\/]/.test(rel) || /^([a-zA-Z]:)?[\\/]/.test(rel)))) return "here";
			elsewhere = true;
		}
		return elsewhere ? "elsewhere" : undefined;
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
		// The root of the repository `cwd` is in, or the folder itself: what a mark names.
		async root(cwd: string): Promise<string> {
			const folder = await canonicalPath(platform, cwd, cwd);
			for (let at = folder; ; at = path.dirname(at)) {
				if (await platform.realpath(path.join(at, ".git")).then(() => true, () => false)) return at;
				if (path.dirname(at) === at) return folder;
			}
		},
		// `own`: the project marked for `root`. `taken`: the project `name` is marked for another folder.
		async marks(job: Job, root: string, name: string | undefined, cwd: string): Promise<{ own: string | undefined; taken: boolean }> {
			const held = await fresh(job, cwd), own = markedIn(held, root);
			return { own, taken: held.some(p => p.name === name && p.folder !== undefined && p.folder !== root) };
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
