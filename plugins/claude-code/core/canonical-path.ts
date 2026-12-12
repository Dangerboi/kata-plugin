// Generated from core/canonical-path.ts; edit there.
import type { PathOps, Platform } from "./platform";

function* ancestors(path: Pick<PathOps, "resolve" | "dirname" | "basename">, file: string, cwd: string, levels: number): Generator<{ at: string; rest: string[] }, string> {
	const absolute = path.resolve(cwd, file), rest: string[] = [];
	for (let at = absolute, up = 0; up <= levels; up++) {
		yield { at, rest };
		const parent = path.dirname(at);
		if (parent === at) break;
		rest.unshift(path.basename(at));
		at = parent;
	}
	return absolute;
}

type Host = Pick<Platform, "path" | "realpath">;

async function resolved(host: Host, file: string, cwd: string, levels: number): Promise<string> {
	const walk = ancestors(host.path, file, cwd, levels);
	for (let step = walk.next(); ; step = walk.next()) {
		if (step.done) return step.value;
		const { at, rest } = step.value;
		try { return rest.length ? host.path.join(await host.realpath(at), ...rest) : await host.realpath(at); }
		catch { /* climb */ }
	}
}

// The path as the host's filesystem names it: a file that does not exist yet resolves through its folder, and a folder that does not either
// stays as written. Two workspaces are the same when their canonical paths are.
export const canonicalPath = (host: Host, file: string, cwd: string): Promise<string> => resolved(host, file, cwd, 1);

// The same for a file in folders that do not exist yet (a write creates them): the nearest existing ancestor decides.
export const canonicalNew = (host: Host, file: string, cwd: string): Promise<string> => resolved(host, file, cwd, Infinity);

// `canonicalPath` for an adapter that keys records by it and cannot wait: synchronous, over Node's `path` and `realpathSync`.
export function canonicalPathSync(host: { path: Pick<PathOps, "resolve" | "dirname" | "basename" | "join">; realpath(file: string): string }, file: string, cwd: string): string {
	const walk = ancestors(host.path, file, cwd, 1);
	for (let step = walk.next(); ; step = walk.next()) {
		if (step.done) return step.value;
		const { at, rest } = step.value;
		try { return rest.length ? host.path.join(host.realpath(at), ...rest) : host.realpath(at); }
		catch { /* climb */ }
	}
}
