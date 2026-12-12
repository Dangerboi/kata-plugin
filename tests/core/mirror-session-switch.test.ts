import { expect, test } from "bun:test";
import { ompCore } from "../support/core-host";
import { realKata, unique } from "../support/kata-fixture";

const { binary, cwd, run, ticketRef } = realKata({ prefix: "mirror-switch", author: "actor-a", project: "omp-v2-mirror-switch" });

// A result for one session waits for its mirror pass, and a /new lands during that wait: the lines the queued reads make are for the session the result is of.
test("a native todo result is not given the named-parent lines of a session bound while it waited", async () => {
	const own = await ticketRef("Named parent of the first session"), other = await ticketRef("Named parent of the second session");
	const entries: any[] = [];
	let hold: Promise<void> | undefined, reached: (() => void) | undefined;
	const core = ompCore({ entries, executable: binary, exec: async (_file, args, opts) => {
		if (hold && args[0] === "show") { const wait = hold; hold = undefined; reached?.(); await wait; }
		return run(args, opts.cwd, opts.timeout, undefined, opts.input);
	} });
	const ctxOf = (id: string) => ({ cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } });
	const a = ctxOf(`switch-a-${unique()}`), b = ctxOf(`switch-b-${unique()}`);
	const phases = [{ name: "Tasks", tasks: [{ content: "Alpha step", status: "completed" as const }] }];
	await core.todo.command(a, `ref ${own}`);
	const release = Promise.withResolvers<void>(), arrived = Promise.withResolvers<void>();
	hold = release.promise; reached = arrived.resolve;
	const result = core.todo.result(a, phases, { applies: true });
	await arrived.promise;
	const switching = core.todo.command(b, `ref ${other}`);
	release.resolve();
	const notice = (await result).notice ?? "";
	await switching;
	expect(notice).not.toContain(other);
});
