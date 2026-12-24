import { expect, test } from "bun:test";
import { KEYS } from "./claude-fixture";
import { assignmentOf, EVIDENCE, MESSAGE, notifyHas } from "../support/kata-fixture";
import { quote } from "../../core/shell-lex";
import { kataMcp } from "../support/mcp-fixture";
import { PLUGIN_SETS } from "../../plugins/claude-code/core/wording";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { testKataMeets } from "../support/kata-version";
import { delegatesKata, tagged } from "./claude-delegates-host";

// A subagent's own Kata calls on the Claude mod, against a real Kata: the teammate on its commands and MCP writes, and the folder it runs in.
const fixture = delegatesKata();
const { kata, show, closesOf, sh, sessionParents, issueOf, started } = fixture;

const mcp = kataMcp(fixture);

const lastCommentOf = async (ref: string) => ((await show(ref)).comments as any[]).at(-1);

test("a subagent's kata commands run under its teammate; --as is refused; a command that carries it is left as written", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-shell");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const rewritten = await h.agentCall("agent-shell", "Bash", { command: `kata comment ${ref} --body 'progress' && ls` });
	expect(rewritten.command.endsWith("&& ls")).toBe(true);
	const again = await h.agentCall("agent-shell", "Bash", { command: rewritten.command });
	expect(again.command).toBe(rewritten.command);
	const ran = await sh(rewritten.command.replace("&& ls", ""));
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).body).toBe("progress");
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const other = await h.agentCall("agent-shell", "Bash", { command: `kata --teammate somebody-else comment ${ref} --body 'second'` });
	expect(other.command).not.toContain("somebody-else");
	const reran = await sh(other.command);
	expect(reran.code, reran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const asked = await h.agentCall("agent-shell", "Bash", { command: `kata close ${ref} --as someone --done` });
	expect(asked.deny).toContain("--as is not permitted");
	const identity = await h.agentCall("agent-shell", "Bash", { command: `KATA_AUTHOR=boss kata close ${ref} --done` });
	expect(identity.deny).toContain("KATA_AUTHOR");
	expect((await h.agentCall("agent-shell", "Bash", { command: "ls -la" })).command).toBe("ls -la");
	expect((await h.fire("tool.call", { tool: "Bash", tool_use_id: "t", command: `kata show ${ref}` })).command).toBe(`kata show ${ref}`);
});

// Claude Code's allow rule `Bash(kata *)` does not match `K="kata ..."; $K comment ...`, so the engine denied it with a bare "permission denied" and the subagent gave up.
test("a subagent's kata call through a variable is refused with the way to write it, and a plain call is untouched", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-var");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	// The shapes of a variable call are the core's (tests/core/shell.test.ts); the adapter's part is that the refusal reaches the hook's answer.
	for (const command of [
		`K="kata --workspace /w --project p --teammate ${teammate}"; $K comment ${ref} --body-stdin <<'EOF'\nx\nEOF`,
		`K=$(command -v kata); $K comment ${ref} --body x`,
		`\${K:-kata} comment ${ref} --body x`
	]) {
		const refused = await h.agentCall("agent-var", "Bash", { command });
		expect(refused.deny).toMatch(/kata call.*in full/i);
		// The assignment's own command, to copy as it stands.
		expect(refused.deny).toContain(/Run Kata as: .+? <command>/.exec(tagged(spawned.prompt))![0]);
	}
	for (const command of [`K=value; echo $K`, `K=$(command -v ls); $K -l`, `\${K:-ls} -l`]) {
		expect((await h.agentCall("agent-var", "Bash", { command })).deny).toBeUndefined();
	}
	expect((await h.agentCall("agent-var", "Bash", { command: `kata comment ${ref} --body 'x'` })).deny).toBeUndefined();
});

test("a subagent's kata inbox reads its own address, not the one the lead exported", async () => {
	const h = await started({ env: { KATA_INBOX_USER: "claude-builder/lead" } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-inbox-cmd");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	const own = await h.agentCall("agent-inbox-cmd", "Bash", { command: "kata inbox" });
	expect(own.command).toContain(`--for 'claude-builder/${teammate}'`);
	const named = await h.agentCall("agent-inbox-cmd", "Bash", { command: "kata inbox --for someone/else" });
	expect(named.command.match(/--for/g)).toHaveLength(1);
});

test("under auto mode the assignment's own command runs as written, and one that sets USER is pinned to the lead's actor", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-pin");
	const prompt = tagged(spawned.prompt);
	const { ref } = assignmentOf(prompt);
	const prefix = /Run Kata as: (.+?) <command>/.exec(prompt)![1];
	const asWritten = `${prefix} comment ${ref} --body 'as written'`;
	const plain = await h.agentCall("agent-pin", "Bash", { command: asWritten });
	expect(plain.deny).toBeUndefined();
	expect(plain.command).toBe(asWritten);
	const refused = await h.agentCall("agent-pin", "Bash", { command: `USER=intruder ${prefix} comment ${ref} --body 'moved'` }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect(exact).toContain("KATA_AUTHOR='claude-builder'");
	// The delegate types the pinned actor itself, against its assignment's "no --as or KATA_AUTHOR": the refusal says it is the plugin's.
	expect(refused.deny).toContain(PLUGIN_SETS);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).author).toBe("claude-builder");
});

test("under auto mode the engine refuses a changed call: the subagent is told the exact command to run, and the repeat passes", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-auto");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const refused = await h.agentCall("agent-auto", "Bash", { command: `kata comment ${ref} --body 'auto'` }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect(exact).toBeTruthy();
	expect((await h.agentCall("agent-auto", "Bash", { command: exact })).command).toBe(exact);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	// A session whose mode the module could not see: the engine's own denial of the rewrite becomes the same instruction.
	const open = await h.spawn({ prompt: "Document the parser output", description: "Docs" }, "agent-unknown");
	const docs = assignmentOf(tagged(open.prompt));
	const denied = await h.agentCall("agent-unknown", "Bash", { command: `kata comment ${docs.ref} --body 'docs'` }, () => ({
		deny: "a hook changed this call's input after auto mode reviewed it"
	}));
	const docsExact = denied.deny.split("exactly like this: ")[1];
	expect(docsExact).toBeTruthy();
	const docsRan = await sh(docsExact);
	expect(docsRan.code, docsRan.stderr).toBe(0);
	expect((await lastCommentOf(docs.ref)).teammate).toBe(docs.teammate);
	expect(teammate).not.toBe(docs.teammate);
});

test("a subagent's Bash kata close records the lead's session, also through the auto-mode refusal; the switch still turns it off", async () => {
	const closeCommand = (ref: string) => `kata close ${ref} --done --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`;
	const h = await started({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "true" } });
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-closes");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const refused = await h.agentCall("agent-closes", "Bash", { command: closeCommand(ref) }, () => {
		throw new Error("the engine ran a changed call");
	});
	const exact = refused.deny.split("exactly like this: ")[1];
	expect((await h.agentCall("agent-closes", "Bash", { command: exact })).command).toBe(exact);
	const ran = await sh(exact);
	expect(ran.code, ran.stderr).toBe(0);
	expect((await closesOf(ref))[0].payload.transcript).toMatchObject({ agent: "claude", session_id: h.state.session });

	const off = await started({ env: { KATA_CLOSE_TRANSCRIPT_ENABLED: "false" } });
	const quiet = assignmentOf(tagged((await off.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-quiet")).prompt));
	const routed = await off.agentCall("agent-quiet", "Bash", { command: closeCommand(quiet.ref) });
	const ranQuiet = await sh(routed.command);
	expect(ranQuiet.code, ranQuiet.stderr).toBe(0);
	expect((await closesOf(quiet.ref))[0].payload.transcript).toBeUndefined();
});

test("a rewritten Bash call is allowed where the model's own command is; a hook's ask and the rules' other verdicts stand", async () => {
	// Allow rule `Bash(kata *)`, which matches nothing past an `env NAME=…` prefix, and a PreToolUse guard that asks about any
	// call naming zz99 (a `$.tool.check` query runs no PreToolUse hook and carries no call id).
	const rules = (e: any) =>
		e.tool_use_id && /zz99/.test(e.input.command) ? { decision: "ask" as const, hook: "PreToolUse" } : { decision: /^kata /.test(e.input.command) ? ("allow" as const) : ("ask" as const) };
	const h = await started({ rules });
	const lead = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-lead", command: "kata close ab12 --done" });
	expect(lead.command).toStartWith("env KATA_TRANSCRIPT_AGENT=");
	expect((await h.check(lead.command)).decision).toBe("allow");
	const { ref } = assignmentOf(tagged((await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-rules")).prompt));
	const sub = await h.agentCall("agent-rules", "Bash", { command: `kata close ${ref} --done` });
	expect((await h.check(sub.command, "agent-rules")).decision).toBe("allow");
	const guarded = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-guarded", command: "kata close zz99 --done" });
	expect(await h.check(guarded.command)).toMatchObject({ decision: "ask", hook: "PreToolUse" });

	const chained = await h.fire("tool.call", { tool: "Bash", tool_use_id: "b-chained", command: "rm -rf build && kata close ab12 --done" });
	expect((await h.check(chained.command)).decision).toBe("ask");
	expect((await h.check("env KATA_TRANSCRIPT_AGENT=claude kata close ab12 --done")).decision).toBe("ask");
});

test("an agent the lead does not track still gets a teammate of its own on its kata commands", async () => {
	const h = await started();
	const out = await h.agentCall("engine-fork-1", "Bash", { command: "kata list" });
	const other = await h.agentCall("engine-fork-2", "Bash", { command: "kata list" });
	const teammateOf = (command: string) => /--teammate '([^']+)'/.exec(command)?.[1];
	expect(teammateOf(out.command)).toBeTruthy();
	expect(teammateOf(out.command)).not.toBe(teammateOf(other.command));
});

test("a subagent's Kata MCP create and comment carry its teammate, overwriting another; only teammate is added, and the lead's calls are untouched; its claim and close and other writes carry it on Kata 0.27 or later", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp");
	const { ref, teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Found while parsing", idempotency_key: `mcp-create-${Date.now()}` };
	const made = await h.agentCall("agent-mcp", "mcp__kata__kata_create", { ...create, teammate: "somebody-else", project: "omptest" });
	expect(made).toEqual({ ...made, ...create, teammate, project: "omptest" });
	expect(Object.keys(made).sort()).toEqual(["agentId", "idempotency_key", "project", "result", "teammate", "title", "tool", "tool_use_id"]);
	const plain = await h.agentCall("agent-mcp", "mcp__kata__kata_create", create);
	expect(plain.teammate).toBe(teammate);
	const ran = await mcp.call("create", { ...create, idempotency_key: `${create.idempotency_key}-ran`, teammate: plain.teammate });
	expect(ran.isError, JSON.stringify(ran)).toBeFalsy();
	expect(JSON.stringify((await show(ran.structuredContent.issue.ref)))).toContain(teammate);

	const comment = { ref, body: "from mcp", idempotency_key: `mcp-comment-${Date.now()}`, kind: "note" };
	const commented = await h.agentCall("agent-mcp", "mcp__kata__kata_comment", comment);
	expect(commented.teammate).toBe(teammate);
	expect(commented.kind).toBe("note");
	const said = await mcp.call("comment", { ref, body: "from mcp", idempotency_key: comment.idempotency_key, teammate: commented.teammate });
	expect(said.isError, JSON.stringify(said)).toBeFalsy();
	expect((await lastCommentOf(ref)).teammate).toBe(teammate);

	const notify = { ref, to: "boss", message: "from mcp", re: "c:1" };
	const notified = await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ...notify, teammate: "somebody-else" });
	expect(notified).toEqual({ ...notified, ...notify, teammate });
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, broadcast: true, message: "all" })).teammate).toBe(teammate);
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, to: "boss", clear: true })).teammate).toBeUndefined();
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_notify", { ref, message: "nobody" })).teammate).toBeUndefined();
	// Kata 0.24.0 has no notify tool; the hook above still tags the call, and the round trip runs where Kata has the tool.
	// The CLI's `--if-from` marks the releases after 0.24.0, so a 0.25 Kata whose notify tool failed to load fails here.
	expect(await mcp.has("notify")).toBe(await notifyHas(fixture, "--if-from"));
	if (await mcp.has("notify")) {
		const sent = await mcp.call("notify", { ref, to: "boss", message: "from mcp", teammate: notified.teammate });
		expect(sent.isError, JSON.stringify(sent)).toBeFalsy();
	} else {
		await expect(mcp.call("notify", { ref, to: "boss", message: "from mcp" })).rejects.toThrow("unknown tool");
	}

	const again = await h.agentCall("agent-mcp", "mcp__kata__kata_comment", { ...comment, teammate });
	expect(again.teammate).toBe(teammate);
	// From Kata 0.27 every issue write is the delegate's; before it the call is left as written.
	for (const [tool, input] of [["mcp__kata__kata_claim", { ref }], ["mcp__kata__kata_close", { ref, reason: "done", message: "m", evidence: [] }], ["mcp__kata__kata_set_label", { ref, label: "bug", present: true }], ["mcp__kata__kata_reopen", { ref, teammate: "somebody-else" }]] as const) {
		const out = await h.agentCall("agent-mcp", tool, input);
		expect(out.teammate, tool).toBe(testKataMeets("0.27.0") ? teammate : "teammate" in input ? input.teammate : undefined);
	}
	expect((await h.agentCall("agent-mcp", "mcp__kata__kata_show", { ref })).teammate).toBeUndefined();
	expect((await h.agentCall("agent-mcp", "mcp__other__x_kata_create", { name: "widget" })).teammate).toBeUndefined();
	expect((await h.fire("tool.call", { tool: "mcp__kata__kata_create", tool_use_id: "t", ...create })).teammate).toBeUndefined();
});

test("a Claude Code result teaches through the text the model reads, its top-level isError and a lead's own call; a failure teaches only that `teammate` is unexpected", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-mcp-text");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Found while parsing", idempotency_key: `mcp-text-${Date.now()}` };
	const created = await mcp.call("create", { title: "Created for the text", idempotency_key: `mcp-text-a-${Date.now()}` });
	expect(created.isError).toBeUndefined();
	const carries = async (tool: string, answer: object) => (await h.agentCall("agent-mcp-text", tool, create, e => ({ ...e, ...answer }))).teammate === teammate;
	const json = (value: unknown) => JSON.stringify(value);
	// The model's text decides when the record carries nothing: another shape in it is another server's, Kata's shape is Kata's.
	expect(await carries("mcp__texty__kata_create", { text: json({ ok: true }) })).toBe(true);
	expect(await carries("mcp__texty__kata_create", { text: json(created.structuredContent) })).toBe(false);
	expect(await carries("mcp__ktexty__kata_create", { text: json(created.structuredContent) })).toBe(true);
	expect(await carries("mcp__ktexty__kata_create", { text: json({ ok: true }) })).toBe(true);
	// A result that delivers nothing, and a failure flagged beside the result, teach nothing.
	expect(await carries("mcp__quiet__kata_create", {})).toBe(true);
	expect(await carries("mcp__quiet__kata_create", {})).toBe(true);
	expect(await carries("mcp__flagged__kata_create", { isError: true, text: json({ ok: true }) })).toBe(true);
	expect(await carries("mcp__flagged__kata_create", { result: { content: [], structuredContent: { ok: true }, isError: true } })).toBe(true);
	expect(await carries("mcp__flagged__kata_create", {})).toBe(true);
	// A successful `{data, error: null}` is not Kata's shape.
	expect(await carries("mcp__enveloped__kata_create", { result: { data: { id: 1 }, error: null } })).toBe(true);
	expect(await carries("mcp__enveloped__kata_create", {})).toBe(false);
	// A failed create that says `teammate` is an unexpected property is another server's.
	const strict = 'validating "arguments": validating root: unexpected additional properties ["teammate"]';
	expect(await carries("mcp__strict__kata_create", { isError: true, result: { content: [{ type: "text", text: strict }], isError: true }, text: strict })).toBe(true);
	expect(await carries("mcp__strict__kata_create", {})).toBe(false);
	// The lead's own look-alike result teaches the session too.
	await h.fire("tool.call", { tool: "mcp__leadlook__kata_create", tool_use_id: "t-lead-look", ...create }, () => ({ result: { ok: true } }));
	expect(await carries("mcp__leadlook__kata_create", {})).toBe(false);
});

test("under auto mode a subagent's Kata MCP create is refused with the exact call carrying its teammate, and the repeat passes", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser", permissionMode: "auto" }, "agent-mcp-auto");
	const { teammate } = assignmentOf(tagged(spawned.prompt));
	const create = { title: "Auto found", idempotency_key: `mcp-auto-${Date.now()}` };
	const refused = await h.agentCall("agent-mcp-auto", "mcp__kata__kata_create", create, () => { throw new Error("the engine ran a changed call"); });
	expect(refused.deny).toContain("create, comment, notify and, on Kata 0.27.0 and later, claim, close");
	const exact = JSON.parse(refused.deny.split("exactly like this: ")[1]);
	expect(exact).toEqual({ ...create, teammate });
	const repeat = await h.agentCall("agent-mcp-auto", "mcp__kata__kata_create", exact);
	expect(repeat.deny).toBeUndefined();
	expect(repeat.teammate).toBe(teammate);

	// A session whose mode the module could not see: the engine's own denial of the rewrite becomes the same instruction.
	const open = await h.spawn({ prompt: "Document the parser output", description: "Docs" }, "agent-mcp-unknown");
	const denied = await h.agentCall("agent-mcp-unknown", "mcp__kata__kata_create", create, () => ({ deny: "a hook changed this call's input after auto mode reviewed it" }));
	expect(JSON.parse(denied.deny.split("exactly like this: ")[1]).teammate).toBe(assignmentOf(tagged(open.prompt)).teammate);
});

test("a subagent the lead does not track gets the teammate derived for it on its Kata MCP create", async () => {
	const h = await started();
	const out = await h.agentCall("agent-stranger", "mcp__kata__kata_create", { title: "Untracked find", idempotency_key: `mcp-untracked-${Date.now()}` });
	expect(out.teammate).toMatch(/^[a-z0-9._-]+$/);
});

test("an Agent call with isolation remote gets no plan task: its agent is untracked and its item stays the lead's", async () => {
	const h = await started();
	const call = `toolu_${crypto.randomUUID()}`;
	const spawned = await h.fire(
		"tool.call",
		{ tool: "Agent", tool_use_id: call, isolation: "remote", prompt: "Implement parser module" },
		() => h.spawn({ tool_use_id: call, prompt: "Implement parser module", description: "Remote parser" }, "agent-remote")
	);
	expect(tagged(spawned.prompt)).toContain("you have no Kata issue");
	const issue = await issueOf(h, "Implement parser module");
	expect(issue.metadata[KEYS.subagent]).toBeUndefined();
	expect(issue.metadata.teammate).toBeUndefined();
	expect((await h.todo({ op: "view" })).result).not.toMatch(/Implement parser module \(.*\) — delegated/);
	const local = await h.spawn({ prompt: "Implement parser module", description: "Local parser" }, "agent-local");
	expect(tagged(local.prompt)).toContain("You are subagent Local parser.");
});

test("a delegate that runs in another folder has its kata commands read there, not in the lead's folder", async () => {
	const other = mkdtempSync(path.join(tmpdir(), "claude-delegate-other-"));
	writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-home");
		const home = await h.agentCall("agent-home", "Bash", { command: "kata list --agent" });
		expect(home.command).toContain("--project");
		await h.spawn({ prompt: "Document the parser output", description: "Docs", cwd: other }, "agent-docs");
		const away = await h.agentCall("agent-docs", "Bash", { command: "kata list --agent" });
		expect(away.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree agent's own folder, as the engine lists it, is where its kata commands are read", async () => {
	const other = mkdtempSync(path.join(tmpdir(), "claude-delegate-tree-"));
	writeFileSync(path.join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const h = await started();
		h.agents.push({ id: "agent-tree", status: "running", cwd: other });
		await h.spawn({ prompt: "Implement parser module", description: "Tree" }, "agent-tree");
		const away = await h.agentCall("agent-tree", "Bash", { command: "kata list --agent" });
		expect(away.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

// A folder that holds its own `.kata.toml`, naming `project`.
const repoOf = (project?: string) => {
	const folder = mkdtempSync(path.join(tmpdir(), "claude-delegate-repo-"));
	if (project) writeFileSync(path.join(folder, ".kata.toml"), `version = 1\n[project]\nname = "${project}"\n`);
	return folder;
};

const folderLines = (result: string) => result.split("\n").filter(line => line.includes("kata create --project"));

test("a tracked delegate whose folder is in another project tells the lead once how to get an issue there", async () => {
	const other = repoOf("elsewhere");
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser", cwd: other }, "agent-away-1");
		await h.spawn({ prompt: "Document the parser output", description: "Docs", cwd: other }, "agent-away-2");
		const [parent] = await sessionParents("claude", h.state.session, true);
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`Kata: Parser works in ${other}, in project elsewhere, and its issue `);
		expect(lines[0]).toContain(`kata create --project elsewhere --parent ${parent.qualified_id}`);
		expect(lines[0]).toContain("409 federated_read_only");
		expect(lines[0]).toContain("link_server_mismatch");
		expect(lines[0]).toContain("relay_link_unsupported");
		expect(lines[0]).toContain("elsewhere#<id>: <action>");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree folder that arrives with the second started event tells the lead too", async () => {
	const tree = repoOf("elsewhere");
	try {
		const h = await started();
		h.agents.push({ id: "agent-tree-away", status: "running", cwd: tree });
		await h.spawn({ prompt: "Implement parser module", description: "Tree" }, "agent-tree-away");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(1);
	} finally { rmSync(tree, { recursive: true, force: true }); }
});

test("a delegate's relative folder is read from the lead's folder, not from the process's", async () => {
	const other = repoOf("elsewhere");
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser", cwd: path.relative(h.state.cwd, other) }, "agent-relative-away");
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(`works in ${other},`);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a delegate's folder in the issue's own project, or in none, tells the lead nothing", async () => {
	const none = repoOf();
	try {
		const h = await started();
		const [parent] = await sessionParents("claude", h.state.session, true);
		const same = repoOf(parent.qualified_id.split("#")[0]);
		try {
			await h.spawn({ prompt: "Implement parser module", description: "Same", cwd: same }, "agent-same");
			await h.spawn({ prompt: "Document the parser output", description: "None", cwd: none }, "agent-none");
			expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
		} finally { rmSync(same, { recursive: true, force: true }); }
	} finally { rmSync(none, { recursive: true, force: true }); }
});

test("a delegate bound to a ticket in the folder's project tells the lead nothing", async () => {
	const other = repoOf(), project = `tk${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: other }, "agent-ticket");
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a delegate of a ticket from another project that runs in the lead's own folder tells the lead nothing", async () => {
	const other = repoOf(), project = `tl${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket" }, "agent-lead-folder");
		expect(h.agents.find(row => row.id === "agent-lead-folder")?.cwd).toBe(h.state.cwd);
		expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a worktree of the lead's repo delegated a ticket from another project tells the lead nothing", async () => {
	const other = repoOf(), project = `tm${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], other);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		const [parent] = await sessionParents("claude", h.state.session, true);
		const tree = repoOf(parent.qualified_id.split("#")[0]);
		try {
			await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
			await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: tree }, "agent-lead-tree");
			expect(folderLines((await h.todo({ op: "view" })).result)).toHaveLength(0);
		} finally { rmSync(tree, { recursive: true, force: true }); }
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("a ticket from one project worked in a folder of a third project still tells the lead once", async () => {
	const home = repoOf(), third = repoOf("thirdproj"), project = `tn${Date.now().toString(36)}`;
	try {
		await kata(["init", "--project", project, "--json"], home);
		const ticket = `${project}#${(await kata(["create", "Ticket elsewhere", "--force-new", "--project", project, "--json"])).issue.short_id}`;
		const h = await started();
		await h.todo({ op: "append", items: [`${ticket}: Work the ticket`] });
		await h.spawn({ prompt: `Work the ticket ${ticket}`, description: "Ticket", cwd: third }, "agent-third");
		const lines = folderLines((await h.todo({ op: "view" })).result);
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("kata create --project thirdproj");
	} finally { rmSync(home, { recursive: true, force: true }); rmSync(third, { recursive: true, force: true }); }
});

test("a subagent's close that cites a test it never ran is noted in its own tool results", async () => {
	const h = await started();
	const spawned = await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-cites");
	const { ref } = assignmentOf(tagged(spawned.prompt));
	const run = (command: string) => h.agentCall("agent-cites", "Bash", { command }, (e: any) => ({ ...e, result: "", text: "" }));
	const results = [await run("ls"), await run(`kata close ${ref} --done --message '${MESSAGE}' --test 'bun test'`), await run("ls")];
	expect(results.flatMap(result => result.context ?? []).join("\n")).toContain("cites test:bun test");
});

test("a tracked subagent that writes in another project's folder tells the lead once", async () => {
	const other = repoOf("elsewhere");
	try {
		const h = await started();
		await h.spawn({ prompt: "Implement parser module", description: "Parser" }, "agent-writes");
		for (const name of ["a.ts", "b.ts"]) await h.agentCall("agent-writes", "Write", { file_path: path.join(other, name), content: "export {};" });
		const lines = (await h.todo({ op: "view" })).result.split("\n").filter((line: string) => line.startsWith("Kata: this work is in elsewhere"));
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain(other);
	} finally { rmSync(other, { recursive: true, force: true }); }
});
