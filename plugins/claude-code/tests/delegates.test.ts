import { expect, mock, test } from "claude-code/testing";

// Wiring only: the engine's own host loads the module and fires the delegate events at it. Binding against Kata itself runs
// in the repository's tests/claude-code/claude-delegates.test.ts (a real Kata needs a process, which this sandbox lacks); here Kata is
// unreachable, which is the case a spawn and a shell call must survive.

function engine(on: any) {
	const saved = new Map<string, unknown>();
	on("store.get", ($: unknown, e: { key: string }) => ({ value: saved.get(e.key) }));
	on("store.set", ($: unknown, e: { key: string; value: unknown }) => {
		saved.set(e.key, e.value);
		return { value: undefined };
	});
	on("store.delete", ($: unknown, e: { key: string }) => {
		saved.delete(e.key);
		return { value: undefined };
	});
	on("store.keys", () => ({ value: [...saved.keys()] }));
	on("session.id", () => ({ value: "22222222-2222-4222-8222-222222222222" }));
	on("session.cwd", () => ({ value: "/work" }));
	on("fs.stat", () => ({ value: { kind: "dir", size: 0, mtimeMs: 0, isLink: false, realPath: "/work" } }));
	on("process.run", () => ({ value: { exitCode: 1, stdout: "", stderr: "kata unavailable", isStdoutTruncated: false, isStderrTruncated: false } }));
	on("env.get", () => ({ value: undefined }));
	on("session.start", () => ({ cwd: "/work" }));
	on("turn.complete", () => ({ text: "" }));
}

test("a spawn that names nothing is untracked and told so even when Kata is unreachable, and its answer is taken without error", async ($, on) => {
	engine(on);
	mock.clock(on);
	let seen = "";
	on("agent.spawn", ($: unknown, e: { prompt: string }) => {
		seen = e.prompt;
		return { model: "haiku", agentId: "a1" };
	});
	await $.session.start({ surface: "terminal", isInteractive: false, cwd: "/work" });
	const started = await $.agent.spawn({ prompt: "Look at the build", description: "Look" } as any);
	expect(started).toMatchObject({ model: "haiku", agentId: "a1" });
	expect(seen.startsWith("Look at the build")).toBe(true);
	expect(seen).toContain("<kata_binding>");
	expect(seen).toContain("no Kata issue");
	await $.turn.complete({ turnId: "t1", answer: "done", durationMs: 1, isAborted: false, usage: null, agentId: "a1" } as any);
});
