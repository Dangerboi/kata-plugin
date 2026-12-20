// omp's `todo.backend` setting, found once per module copy (per thread). One settings listener feeds the watchers; whether the backend is Kata is read through `setting`
// against the calling instance's own settings, so it stays right when the listener's settings object is gone.

import type { Setting } from "@oh-my-pi/pi-coding-agent/config/registry";

let setting: Setting | undefined;
const watchers = new Set<(next: string) => void>();
let following: Promise<void> | undefined;

function follow(settings: unknown, debug: (error: unknown) => void): Promise<void> {
	following ??= (async () => {
		try {
			// A static import cannot work: the module resolves only inside omp, and tests mock it after this module loads.
			const { lookup } = await import("@oh-my-pi/pi-coding-agent/config/registry");
			const found = lookup("todo.backend");
			if (!found) { following = undefined; return; }
			found.listen(settings, (next: string) => { for (const watcher of watchers) watcher(next); });
			setting = found;
		} catch (error) { following = undefined; debug(error); }
	})();
	return following;
}

/** The selected backend of `settings`, or undefined while omp's registry is not available. */
export async function selectedBackend(settings: unknown, debug: (error: unknown) => void): Promise<string | undefined> {
	await follow(settings, debug);
	return setting?.get(settings);
}

export function watchBackend(watcher: (next: string) => void): () => void {
	watchers.add(watcher);
	return () => { watchers.delete(watcher); };
}

/** omp's `task.enableEffort` for `settings`: whether the task tool takes an `effort` field. Undefined when omp's registry or the setting cannot be read, which callers treat as "do not touch effort". */
export async function effortEnabled(settings: unknown, debug: (error: unknown) => void): Promise<boolean | undefined> {
	try {
		const { lookup } = await import("@oh-my-pi/pi-coding-agent/config/registry");
		const on = lookup("task.enableEffort")?.get(settings);
		return typeof on === "boolean" ? on : undefined;
	} catch (error) { debug(error); return undefined; }
}
