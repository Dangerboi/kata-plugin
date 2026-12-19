// Generated from core/plan-parent.ts; edit there.
// Which plan parent, and which workspace, a plan serves. A pure decision over
// the sources the core gathers; it never reads the environment or calls Kata.
// Reachability of Kata (the core's `scope`) and the local plan stay outside.
import type { PathOps } from "./platform";
import type { Binding } from "./model";
import { isQualifiedRef, projectOf, shortIdOf } from "./refs";

// A plan parent remembered from an earlier bind: the session's saved state, the
// fork source's, or an automatic parent found in Kata by session id.
// (An entry from before a binding named its workspace has none.)
export type SavedParent = Omit<Binding, "workspace"> & { workspace?: string };

export type ParentSources = {
	path: Pick<PathOps, "resolve">;
	cwd: string;
	project?: string; // the Kata project the cwd resolves to, when known
	assigned?: { ref?: string; workspace?: string }; // a delegate's assignment
	explicit?: string; // KATA_REF
	initRef?: string;
	stored?: SavedParent; // the session's own snapshot, else the fork source's
	// Asked only when nothing earlier decides: the parent Kata holds for the session, "down" when Kata cannot be reached to ask, none when it holds none.
	session?: () => Promise<SavedParent | "down" | undefined>;
};

type PlanParent = {
	// The parent that decided it, or none: a plan of only ticket items has no parent.
	parent?: string;
	// "down": Kata was unreachable when the session's parent was looked for.
	provenance: "assigned" | "explicit" | "init" | "stored" | "session" | "down" | "none";
	// Always defined: the session's cwd when no parent says otherwise.
	workspace: string;
	saved?: SavedParent;
	// An init `ref` an explicit ref beat; the caller refuses it if it names another issue.
	overridden?: string;
	// The short KATA_REF that was kept on the stored qualified parent, because the session now works in another workspace.
	keptShort?: string;
};

export const isExplicitParent = (choice: PlanParent) => choice.provenance === "assigned" || choice.provenance === "explicit" || choice.provenance === "init";

export function explicitParent({ path, cwd, project, assigned, explicit, initRef, stored }: ParentSources): PlanParent | undefined {
	const here = path.resolve(cwd);
	if (assigned?.ref) return { parent: assigned.ref, provenance: "assigned", workspace: assigned.workspace || here, overridden: initRef };
	// A short KATA_REF that still names the stored qualified parent is the same ref the user set, bound in its own workspace: another project's issue of that short id is not it. A folder of the same project (a subfolder, a second worktree) resolves the short id as before.
	if (explicit && !isQualifiedRef(explicit) && stored?.workspace && isQualifiedRef(stored.parent) && shortIdOf(stored.parent) === explicit && path.resolve(stored.workspace) !== here && projectOf(stored.parent) !== project)
		return { parent: stored.parent, provenance: "explicit", workspace: stored.workspace, overridden: initRef, keptShort: explicit };
	if (explicit) return { parent: explicit, provenance: "explicit", workspace: here, overridden: initRef };
	if (initRef) return { parent: initRef, provenance: "init", workspace: here };
}

export async function decidePlanParent(sources: ParentSources): Promise<PlanParent> {
	const explicit = explicitParent(sources);
	if (explicit) return explicit;
	const here = sources.path.resolve(sources.cwd);
	if (sources.stored?.parent) return { parent: sources.stored.parent, provenance: "stored", workspace: sources.stored.workspace || here, saved: sources.stored };
	const found = await sources.session?.();
	if (found === "down") return { provenance: "down", workspace: here };
	if (found) return { parent: found.parent, provenance: "session", workspace: found.workspace || here, saved: found };
	return { provenance: "none", workspace: here };
}

// A former ref is one from before `kata move`.
export function namesPlanParent(parent: string | undefined, former: ReadonlySet<string>, ref: string): boolean {
	if (!parent) return false;
	return ref.includes("#") ? ref === parent || former.has(ref) : shortIdOf(parent) === ref;
}
