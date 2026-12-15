import { expect, test } from "bun:test";
import { ompCore } from "../support/core-host";
import { daemonUnavailable } from "../support/kata-errors";
import { realKata, unique } from "../support/kata-fixture";

const { binary, cwd, run } = realKata({ prefix: "bind-concurrency", author: "actor-a", project: "omp-v2-bind-concurrency" });

const phases = [{ name: "Tasks", tasks: [{ content: "Alpha step", status: "pending" as const }, { content: "Beta step", status: "pending" as const }] }];
const ctxOf = (id: string, entries: any[]) => ({ cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } });

// A call of `verb` waits until `release`, once `reached` says it began.
function held(verb: string) {
	const release = Promise.withResolvers<void>(), reached = Promise.withResolvers<void>();
	let armed = false;
	const calls: string[][] = [];
	const exec = (down: () => boolean) => async (_file: string, args: string[], opts: any) => {
		calls.push(args);
		if (down()) return daemonUnavailable();
		if (armed && args[0] === verb) { armed = false; reached.resolve(); await release.promise; }
		return run(args, opts.cwd, opts.timeout, undefined, opts.input);
	};
	return { release: release.resolve, reached: reached.promise, arm: () => { armed = true; }, calls, exec };
}

test("a prompt during a local plan's replay drain is told nothing about the plan until the replay has ended", async () => {
	const id = `replay-${unique()}`, entries: any[] = [];
	const gate = held("create");
	let down = true;
	const first = ompCore({ entries, executable: binary, exec: gate.exec(() => down) });
	await first.todo.result(ctxOf(id, entries), phases, { applies: true });
	down = false;
	const core = ompCore({ entries, executable: binary, exec: gate.exec(() => down) });
	const ctx = ctxOf(id, entries);
	gate.arm();
	const starting = core.session.start(ctx, { wait: 20_000 });
	await gate.reached;
	const prompt = await core.session.beforePrompt(ctx, { contract: false, inbox: false });
	gate.release();
	await starting;
	expect(prompt.sections.plan).toBeUndefined();
	expect(entries.length).toBeGreaterThan(0);
	expect((await core.session.beforePrompt(ctx, { contract: false, inbox: false })).sections.plan).toContain("Alpha step");
});

test("a prompt that arrives while the start bind runs makes no second bind", async () => {
	const id = `single-${unique()}`, entries: any[] = [];
	const seed = ompCore({ entries, executable: binary, exec: async (_f, args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input) });
	await seed.todo.result(ctxOf(id, entries), phases, { applies: true });
	const shows = async (prompt: boolean) => {
		const gate = held("show");
		const core = ompCore({ entries, executable: binary, exec: gate.exec(() => false) });
		const ctx = ctxOf(id, entries);
		gate.arm();
		const starting = core.session.start(ctx, { wait: 20_000 });
		await gate.reached;
		const prompted = prompt ? core.session.beforePrompt(ctx, { contract: false, inbox: false }) : undefined;
		await new Promise(resolve => setTimeout(resolve, 300));
		gate.release();
		await Promise.all([starting, prompted]);
		await core.tools.idle(10_000);
		return gate.calls.filter(args => args[0] === "show").length;
	};
	const alone = await shows(false);
	expect(await shows(true)).toBe(alone);
});
