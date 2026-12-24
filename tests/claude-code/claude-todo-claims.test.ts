import { expect, test } from "bun:test";
import { PROJECT, KEYS } from "./claude-fixture";
import { EVIDENCE, eventually, MESSAGE } from "../support/kata-fixture";
import { claudeTodo, bash, ran, bareDone, SEEN, PR, fakeGh } from "./claude-todo-host";

// The ref guard, claims from the lead's shell, what a refused done can cite, and tasks parked on a PR.
const { host, show, closesOf, cwd, issue, binary, sessionParents, sh, expiry, parentOf, runs, childNamed } = claudeTodo();

test("Write, Edit and a git commit that name a ref of the plan are denied until the refGuard option is off", async () => {
	for (const off of [false, true]) {
		const h = host(off ? { options: { kataExecutable: binary, refGuard: false } } : {});
		await h.start();
		await h.todo({ op: "init", items: ["Guarded plan item"] });
		const ref = `${PROJECT}#${(await parentOf(h.state.session)).short_id}`;
		const file = `${cwd}/notes.ts`;
		const fire = (call: Record<string, unknown>) => h.fire("tool.call", { tool_use_id: `g-${crypto.randomUUID()}`, ...call }, () => ({ result: "ok", text: "ok" }));
		const attempts = [
			{ tool: "Write", file_path: file, content: `// tracked as ${ref}` },
			{ tool: "Edit", file_path: file, old_string: "x", new_string: `// ${ref}` },
			{ tool: "MultiEdit", file_path: file, edits: [{ old_string: "x", new_string: `// ${ref}` }] },
			{ tool: "Bash", command: `git commit -m "fix ${ref}"` },
		];
		for (const attempt of attempts) {
			const result = await fire(attempt);
			if (off) { expect(result.deny).toBeUndefined(); continue; }
			expect(result.deny).toContain(ref);
			expect(result.deny).toContain("do not resolve");
			expect(result.deny).not.toContain("KATA_REF_GUARD");
		}
		for (const attempt of [{ tool: "Write", file_path: file, content: "// README.md#tasks" }, { tool: "Write", file_path: "/tmp/outside-notes.ts", content: ref }, { tool: "Bash", command: `kata comment ${ref} -m "note ${ref}"` }]) {
			expect((await fire(attempt)).deny).toBeUndefined();
		}
	}
});

test("claims made before the plan had items are told nothing once an init gives it some, not even in the result that follows", async () => {
	const h = host();
	await h.start();
	const first = await issue("Claimed first");
	const second = await issue("Claimed second");
	for (const ref of [first, second]) {
		const command = `true; kata claim ${ref}`;
		await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, runs(command));
	}
	await h.todo({ op: "init", items: ["Shell child"] });
	const next = await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command: "true" }, runs("true"));
	const lines = ((next as any)?.context ?? []) as string[];
	expect(lines.filter(line => line.includes(first))).toEqual([]);
	expect(lines.filter(line => line.includes(second))).toEqual([]);
});

test("Claude adopts a claim proved by the Bash result", async () => {
	const h = host();
	await h.start();
	const ref = await issue("Shell claim");
	const command = `true; kata claim ${ref}`;
	await h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, runs(command));
	await h.todo({ op: "init", items: ["Shell child"] });
	expect((await show(ref)).children?.some((child: any) => child.title === "Shell child") ?? false).toBe(true);
});

test("Claude tells the lead, on the Bash result itself and once, that a piped claim did not bind, and an untracked agent then reports on the claimed issue", async () => {
	const h = host();
	await h.start();
	const ref = await issue("Piped claim");
	const command = `kata claim ${ref} --if-unowned | tail -1`;
	const first = await bash(h, command, async () => ({ result: "ok", text: "ok", isError: (await sh(command)).code !== 0 }));
	expect(String(first.context)).toContain("not the plan parent");
	expect(String(first.context)).toContain("todo init");
	const again = await bash(h, `kata claim ${ref} --if-unowned | tail -1`, () => ({ result: "ok", text: "ok" }));
	expect(again.context).toBeUndefined();
	await h.spawn({ prompt: "Survey the unrelated build system.", description: "Survey" }, "agent-survey");
	await h.agentTurn("agent-survey", "The layout is flat.");
	expect(await sessionParents("claude", h.state.session, true)).toEqual([]);
	expect(((await show(ref)).comments ?? []).some((c: any) => c.body.startsWith("Report from subagent"))).toBe(true);
});

test("Claude tells the lead, on the Bash result of a claim the plan keeps its parent against and once, where new items stay, and the next todo result does not repeat it", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["First step"] });
	const ref = await issue("Late claim");
	const command = `kata claim ${ref} --if-unowned`;
	const first = await bash(h, command, async () => ({ result: "ok", text: "ok", isError: (await sh(command)).code !== 0 }));
	const told = String(first.context);
	expect(told).toContain("This session still adds");
	expect(told).toContain(`claim claudetest#${ref} again`);
	const again = await bash(h, command, () => ({ result: "ok", text: "ok" }));
	expect(String(again.context ?? "")).not.toContain("still adds");
	const next = await h.todo({ op: "append", items: ["Second step"] });
	expect(JSON.stringify(next)).not.toContain("not the plan parent");
});

test("Claude learns an issue from a Bash result that has only stdout", async () => {
	const h = host();
	await h.start();
	const call = (command: string, result: unknown = "ok") => h.fire("tool.call", { tool: "Bash", tool_use_id: crypto.randomUUID(), command }, () => ({ result }));
	await call("kata next --agent", { stdout: "OK next issue=z7x2" });
	expect((await call('git commit -m "fix z7x2"')).deny).toBeDefined();
});

test("a Bash kata claim --ttl of a held ticket loses the TTL, by its qualified ref and by its bare short id", async () => {
	const h = host();
	await h.start();
	const [first, second] = [await issue("Held ticket"), await issue("Bare id held ticket")];
	const init = await h.todo({ op: "init", items: [`${PROJECT}#${first}: write the greeting`, `${PROJECT}#${second}: bump the version`] });
	expect(init.isError, init.result).toBeUndefined();
	for (const [ref, command] of [[first, `kata claim ${PROJECT}#${first} --ttl 2m`], [second, `kata claim ${second} --ttl 2m`]]) {
		const told = await bash(h, command, runs(command));
		expect((told.context ?? []).join("\n")).toContain("removed the ttl expiry of your claim on");
		expect((await show(ref)).issue.owner).toBe("claude-builder");
		expect(await expiry(ref)).toBeNull();
	}
});

test("an item naming a ticket the session's own subagent already holds joins the plan, and the lead may not finish it", async () => {
	const h = host(); await h.start();
	const ticket = `${PROJECT}#${await issue("Delegated ticket")}`;
	await h.spawn({ prompt: `Work ${ticket} and report back.`, description: "Ticket work" }, "agent-held");
	expect((await show(ticket)).issue.metadata[KEYS.subagent]).toBeDefined();
	const item = `${ticket}: make the change`;
	const init = await h.todo({ op: "init", items: [item] });
	expect(init.isError, String(init.result)).toBeFalsy();
	const done = await h.todo({ op: "done", task: item, message: MESSAGE, evidence: EVIDENCE });
	expect(done.isError).toBe(true);
	expect(String(done.result)).toMatch(/delegated/i);
});

test("a test that failed, a backgrounded one and a failed commit are not listed", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test", "ok", {}, () => ({ isError: true, result: "Exit code 1" }));
	await ran(h, "npm test", "ok", { run_in_background: true });
	await ran(h, "git commit -m x", "nothing to commit, working tree clean", {}, () => ({ isError: true, result: "Exit code 1" }));
	await ran(h, "git commit -m x", "no bracket line here");
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
});

test("the commit sha comes from git's own line, also when the hook forwards only stdout", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, 'git commit -m "x"', "[main (root-commit) abc1234] x\n 1 file changed");
	await ran(h, "git add . && git commit -m y", { stdout: "[detached HEAD def5678] y" } as any);
	const refused = (await bareDone(h, "Task A")).result;
	expect(refused).toContain("commit:abc1234");
	expect(refused).toContain("commit:def5678");
});

test("a subagent's shell calls are not the lead's record", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Task A"] });
	await h.todo({ op: "start", task: "Task A" });
	await ran(h, "bun test", "ok", { agentId: "sub-1" });
	expect((await bareDone(h, "Task A")).result).not.toContain(SEEN);
});

const metaOf = async (ref: string) => (await show(ref)).issue.metadata as Record<string, unknown>;

// A session that parks `titles` on `urls` and ends, and the store it leaves.
async function parked(titles: string[], urls: string[]) {
	const store = new Map<string, unknown>();
	const first = host({ store });
	await first.start();
	await first.todo({ op: "init", items: titles });
	for (const [i, title] of titles.entries()) {
		const blocked = await first.todo({ op: "block", task: title, reason: "review", evidence: [`pr:${urls[i]}`] });
		expect(blocked.isError, blocked.result).toBeUndefined();
	}
	await first.end("clear");
	return { store, session: first.state.session };
}

test("block with pr:<url> parks the task: the PR is recorded, attention asks for review, the task is blocked", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Ship the change"] });
	const blocked = await h.todo({ op: "block", task: "Ship the change", reason: "review", evidence: [`pr:${PR}`] });
	expect(blocked.isError, blocked.result).toBeUndefined();
	expect(blocked.result).toContain("Ship the change");
	const meta = await metaOf((await childNamed(h, "Ship the change")).short_id);
	expect(meta["work.pr_url"]).toBe(PR);
	expect(meta["work.attention"]).toBe("needs-human");
	expect(meta["work.attention_msg"]).toBe(`Waiting on review of ${PR}: review`);
	expect(meta["todo.status"]).toBe("blocked");
});

test("a resumed session closes a task parked on a merged PR with pr:<url>, and tells the lead once; OPEN and CLOSED PRs stay parked", async () => {
	const { store, session } = await parked(["Merged one", "Still open", "Closed unmerged"], [PR, "https://github.com/o/r/pull/10", "https://github.com/o/r/pull/11"]);
	const gh = fakeGh({ [PR]: "MERGED", "https://github.com/o/r/pull/10": "OPEN", "https://github.com/o/r/pull/11": "CLOSED" });
	const h = host({ store, session, before: gh.before });
	await h.start();
	const merged = await childNamed(h, "Merged one");
	await eventually(async () => (await show(merged.short_id)).issue.status, "closed");
	const close = (await closesOf(merged.short_id))[0];
	expect(close.payload.evidence).toEqual(expect.arrayContaining([expect.objectContaining({ type: "pr", url: PR })]));
	expect(close.payload.message.length).toBeGreaterThanOrEqual(40);
	expect(close.payload.message).toContain(PR);
	expect(close.payload.message).toContain("Merged one");
	// The status and the flag are written after the close.
	await eventually(async () => (await metaOf(merged.short_id))["todo.status"], "completed");
	const meta = await metaOf(merged.short_id);
	expect(meta["work.attention"]).not.toBe("needs-human");
	const open = await childNamed(h, "Still open"), closed = await childNamed(h, "Closed unmerged");
	for (const child of [open, closed]) {
		expect((await show(child.short_id)).issue.status).toBe("open");
		expect((await metaOf(child.short_id))["todo.status"]).toBe("blocked");
	}
	const next = await h.todo({ op: "append", items: ["The next job"] });
	const mergedLines = next.result.split("\n").filter((l: string) => l.startsWith("Kata:") && l.includes(PR));
	expect(mergedLines).toHaveLength(1);
	expect(mergedLines[0]).toContain(`${merged.qualified_id} ("Merged one")`);
	expect(mergedLines[0]).toContain("closed");
	expect((await h.todo({ op: "append", items: ["The job after"] })).result).not.toMatch(/^Kata: PR /m);
	expect(gh.asked.sort()).toEqual([PR, "https://github.com/o/r/pull/10", "https://github.com/o/r/pull/11"].sort());
	// gh runs on the spawn a hook's end does not cancel, never on the start event's own run.
	expect(h.background.filter(argv => argv[0] === "gh")).toHaveLength(3);
	expect(h.calls.filter(c => c.argv[0] === "gh")).toEqual([]);
});

test("Claude moves a finished plan to the claimed issue, and new items go under it", async () => {
	const h = host();
	await h.start();
	await h.todo({ op: "init", items: ["Move finished step"] });
	await h.todo({ op: "rm", task: "Move finished step" });
	const ref = `claudetest#${await issue("Claimed after the plan")}`;
	const command = `kata claim ${ref}`;
	const told = await bash(h, command, async () => ({ result: "ok", text: "ok", isError: (await sh(command)).code !== 0 }));
	expect(String(told.context)).toContain(`go under ${ref}`);
	await h.todo({ op: "append", items: ["Step under the claimed one"] });
	expect(((await show(ref)).children ?? []).map((c: any) => c.title)).toEqual(["Step under the claimed one"]);
});
