import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { userMessage, type FakeSession, type OpenCodeInstance } from "./opencode-host";
import { assignmentOf } from "../support/kata-fixture";
import { openCodeKata, qref, todos } from "./opencode-fixture";
import { SUBAGENT_PREFIX } from "../../plugins/opencode/src/subagents";
import { teammateFor } from "../../core/delegates";

const { binary, cwd, kata, sh, closeEvents, startHost, startLead, parentOf, itemsOf } = openCodeKata("opencode-shell");

// A foreground delegate bound to a plan item. `work` gets its session and its prompt's system text; what it throws fails
// the test, because the host turns an error thrown inside a tool's execute into an error result the caller never sees.
async function delegate(host: OpenCodeInstance, leadID: string, prompt: string, work: (child: FakeSession, system: string) => Promise<void>) {
	const failures: unknown[] = [];
	const result = await host.callTool(leadID, "subagent", { agent: "general", description: "Work item", prompt }, {
		execute: async given => {
			const child = host.createSession({ parentID: leadID, messages: [userMessage(SUBAGENT_PREFIX + given.prompt)] });
			try { await work(child, (await host.context(child.id)).system.join("\n")); }
			catch (error) { failures.push(error); throw error; }
			host.addAssistantText(child.id, "Done.");
			return { output: { sessionID: child.id, status: "completed", output: "Done." }, content: "Done.", metadata: { sessionID: child.id, status: "completed" } };
		},
	});
	if (failures.length) throw failures[0];
	expect(result.status, result.text).toBe("completed");
}
const shell = (host: OpenCodeInstance, id: string, command: string) => host.callTool(id, "shell", { command }, { execute: () => "ok" });
const closeCommand = (ref: string) => `kata close ${ref} --done --message "Implemented the item and verified it in the shell suite." --test "bun test opencode shell"`;

test("a delegate's kata close runs under its teammate with its own transcript pair", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Implement shell routing", "in_progress"]));
	let ref = "", teammate = "", childID = "", ran: any, out: { code: number; stderr: string } | undefined;
	await delegate(host, id, "Please implement shell routing.", async (child, system) => {
		({ ref, teammate } = assignmentOf(system));
		childID = child.id;
		ran = await shell(host, child.id, closeCommand(ref));
		out = await sh(ran.input.command);
	});
	expect(ran.status, ran.text).toBe("completed");
	expect(out!.code, out!.stderr).toBe(0);
	expect(ran.input.command).toContain(`--teammate '${teammate}'`);
	expect(ran.input.command).toContain(`KATA_TRANSCRIPT_SESSION_ID='${childID}'`);
	expect(ran.input.command).toContain(" kata --teammate ");
	expect(ran.input.command).not.toContain(binary);
	const view = await kata(["show", ref, "--json"]);
	expect(view.issue.status).toBe("closed");
	const close = (await closeEvents()).find(e => e.issue_uid === view.issue.uid);
	expect(close.payload.transcript).toMatchObject({ agent: "opencode", session_id: childID });
	expect((view.comments ?? []).map((comment: any) => comment.teammate)).toContain(teammate);
});

test("a delegate's shell call runs its Kata calls in the workdir the call names, so another project's folder is not pinned to the plan", async () => {
	const other = mkdtempSync(join(tmpdir(), "opencode-shell-other-"));
	writeFileSync(join(other, ".kata.toml"), 'version = 1\n[project]\nname = "elsewhere"\n');
	try {
		const { host, id } = await startLead({ executable: binary });
		await host.callTool(id, "todowrite", todos(["Implement shell workdir", "in_progress"]));
		let planned: any, elsewhere: any;
		await delegate(host, id, "Please implement shell workdir.", async child => {
			planned = await shell(host, child.id, "kata list");
			elsewhere = await host.callTool(child.id, "shell", { command: "kata list", workdir: other }, { execute: () => "ok" });
		});
		expect(planned.input.command).toContain("--project");
		expect(elsewhere.input.command).not.toContain("--project");
	} finally { rmSync(other, { recursive: true, force: true }); }
});

test("--as and an assigned author are refused for a delegate and the command does not run", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Implement shell guard", "in_progress"]));
	let refused: any, identity: any;
	await delegate(host, id, "Please implement shell guard.", async (child, system) => {
		const { ref } = assignmentOf(system);
		refused = await shell(host, child.id, `kata comment ${ref} --as someone-else --body "hi"`);
		identity = await shell(host, child.id, `KATA_AUTHOR=boss kata close ${ref} --done`);
	});
	expect(refused.status).toBe("error");
	expect(refused.text).toContain("--as is not permitted");
	expect(refused.executed).toBe(false);
	expect(identity.status).toBe("error");
	expect(identity.text).toContain("Do not assign KATA_AUTHOR");
	expect(identity.executed).toBe(false);
});

test("a child session the lead does not track runs Kata under a teammate derived from its session, and --as is refused", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	// No `subagent` call of the lead made these sessions: a delegate's own subagent, or a child from before a restart.
	const child = host.createSession({ parentID: id }), grandchild = host.createSession({ parentID: child.id });
	for (const session of [child, grandchild]) {
		const teammate = teammateFor(session.id, id);
		const listed = await shell(host, session.id, "kata list --agent");
		expect(listed.input.command).toContain(`--teammate '${teammate}'`);
		expect(listed.input.command).toContain("KATA_AUTHOR='opencode-builder'");
		const closed = await shell(host, session.id, "kata close x#1 --done");
		expect(closed.input.command).toContain(`KATA_TRANSCRIPT_SESSION_ID='${session.id}'`);
		expect(closed.input.command).toContain(`kata --teammate '${teammate}' close x#1 --done`);
		const refused = await shell(host, session.id, 'kata comment x#1 --as someone-else --body "hi"');
		expect(refused.status).toBe("error");
		expect(refused.text).toContain("--as is not permitted");
		expect(refused.executed).toBe(false);
	}
});

test("a lead's command is unchanged apart from the author and the close transcript pair", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	const author = "KATA_AUTHOR='opencode-builder'";
	const pair = `env KATA_TRANSCRIPT_AGENT='opencode' KATA_TRANSCRIPT_SESSION_ID='${id}' KATA_CLOSE_TRANSCRIPT_ENABLED='true' ${author} `;
	let result = await shell(host, id, "kata close x#1 --done --as someone");
	expect(result.input.command).toBe(`${pair}kata close x#1 --done --as someone`);
	result = await shell(host, id, "kata list --agent && kata show x#1");
	expect(result.input.command).toBe(`env ${author} kata list --agent && env ${author} kata show x#1`);
	result = await shell(host, id, `'${binary}' close x#1`);
	expect(result.input.command).toBe(`${pair}'${binary}' close x#1`);
	result = await shell(host, id, `exec -a named '${binary}' close x#1`);
	expect(result.input.command).toBe(`${pair.replace("env ", "")}exec -a named '${binary}' close x#1`);
});

test("a lead's close that already sets the transcript pair gets no second pair", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	const ran = await shell(host, id, `KATA_TRANSCRIPT_AGENT=opencode KATA_TRANSCRIPT_SESSION_ID=${id} KATA_CLOSE_TRANSCRIPT_ENABLED=true kata close x#1 --done`);
	expect(ran.input.command.match(/KATA_TRANSCRIPT_AGENT=/g)).toHaveLength(1);
	expect(ran.input.command.match(/KATA_TRANSCRIPT_SESSION_ID=/g)).toHaveLength(1);
});

test("an option that spells refGuard on does not beat a variable that turns it off, and a JSON true is ignored", async () => {
	for (const [option, variable, guarded] of [["on", "off", false], ["off", "on", false], [true, "off", false], ["on", undefined, true]] as const) {
		if (variable === undefined) delete process.env.KATA_REF_GUARD; else process.env.KATA_REF_GUARD = variable;
		try {
			const { host, id } = await startLead({ refGuard: option });
			await host.callTool(id, "todowrite", todos(["Guarded plan item", "in_progress"]));
			const ref = qref(await parentOf(id));
			const result = await host.callTool(id, "write", { filePath: `${cwd}/notes.ts`, content: `// ${ref}` }, { execute: () => "ok" });
			expect(result.status === "completed", `${option} over ${variable}`).toBe(!guarded);
		} finally {
			delete process.env.KATA_REF_GUARD;
		}
	}
});

test("the refGuard setting reads false and no as off, as a variable and as a string option, and an unreadable option is skipped for a readable variable", async () => {
	const cases: [option: unknown, variable: string | undefined, guarded: boolean][] = [
		[undefined, "false", false], [undefined, "no", false], [undefined, " No ", false],
		["false", undefined, false], ["no", undefined, false], ["false", "on", false],
		["maybe", "off", false], ["maybe", undefined, true],
	];
	for (const [option, variable, guarded] of cases) {
		if (variable === undefined) delete process.env.KATA_REF_GUARD; else process.env.KATA_REF_GUARD = variable;
		try {
			const { host, id } = await startLead(option === undefined ? {} : { refGuard: option });
			await host.callTool(id, "todowrite", todos(["Spelled plan item", "in_progress"]));
			const ref = qref(await parentOf(id));
			const result = await host.callTool(id, "write", { filePath: `${cwd}/notes.ts`, content: `// ${ref}` }, { execute: () => "ok" });
			expect(result.status === "completed", `${String(option)} / ${variable}`).toBe(!guarded);
		} finally {
			delete process.env.KATA_REF_GUARD;
		}
	}
});

test("an empty KATA_CLOSE_TRANSCRIPT_ENABLED reaches a lead's shell close as '', so Kata's config decides and none is recorded", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "";
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "in_progress"]));
	const [item] = await itemsOf(id);
	const ran = await shell(host, id, closeCommand(qref(item)));
	expect(ran.input.command).toContain("KATA_CLOSE_TRANSCRIPT_ENABLED=''");
	expect(ran.input.command).not.toContain("KATA_CLOSE_TRANSCRIPT_ENABLED='true'");
	const out = await sh(ran.input.command);
	expect(out.code, out.stderr).toBe(0);
	const close = (await closeEvents()).find(e => e.issue_uid === item.uid);
	expect(close.payload.transcript).toBeUndefined();
});

test("commands that are not Kata are untouched", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Another item", "in_progress"]));
	const commands = ["ls -la", "echo kata close", "git commit -m 'kata close'", "cat <<EOF\nkata close x\nEOF"];
	for (const command of commands) expect((await shell(host, id, command)).input.command).toBe(command);
	await delegate(host, id, "Please do another item.", async child => {
		for (const command of commands) expect((await shell(host, child.id, command)).input.command).toBe(command);
	});
});

// The server's own environment holds neither setting: only the plugin options name the actor.
test("shell kata commands carry the configured author and teammate when the server environment has none", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
	delete process.env.KATA_AUTHOR;
	const host = await startHost({ executable: binary, author: "configured-author", teammate: "configured-mate" });
	const id = host.createSession().id;
	await host.callTool(id, "todowrite", todos(["Configured actor item", "in_progress"]));

	const listed = await shell(host, id, "kata list --agent");
	expect(listed.input.command).toContain("KATA_AUTHOR='configured-author'");
	expect(listed.input.command).toContain("KATA_TEAMMATE='configured-mate'");

	let ref = "", childID = "", ran: any, out: { code: number; stderr: string } | undefined;
	await delegate(host, id, "Please finish the Configured actor item.", async (child, system) => {
		ref = assignmentOf(system).ref;
		childID = child.id;
		ran = await shell(host, child.id, closeCommand(ref));
		out = await sh(ran.input.command, ["KATA_AUTHOR", "KATA_TEAMMATE"]);
	});
	expect(ran.input.command).toContain("KATA_AUTHOR='configured-author'");
	expect(out!.code, out!.stderr).toBe(0);
	const issue = (await kata(["show", ref, "--json"])).issue;
	expect(issue.status).toBe("closed");
	const close = (await closeEvents()).find(e => e.issue_uid === issue.uid);
	expect(close.actor).toBe("configured-author");
	expect(close.payload.transcript).toMatchObject({ agent: "opencode", session_id: childID });
});

test("the refGuard option accepts a JSON boolean false", async () => {
	const { host, id } = await startLead({ refGuard: false });
	await host.callTool(id, "todowrite", todos(["Guarded plan item", "in_progress"]));
	const ref = qref(await parentOf(id));
	const result = await host.callTool(id, "write", { filePath: `${cwd}/notes.ts`, content: `// ${ref}` }, { execute: () => "ok" });
	expect(result.status, result.text).toBe("completed");
});

test("a write, patch or commit that names a ref of the plan is refused until the refGuard option is off", async () => {
	const call = (host: OpenCodeInstance, id: string, tool: string, input: Record<string, unknown>) => host.callTool(id, tool, input, { execute: () => "ok" });
	for (const off of [false, true]) {
		const { host, id } = await startLead(off ? { refGuard: "off" } : {});
		await host.callTool(id, "todowrite", todos(["Guarded plan item", "in_progress"]));
		const ref = qref(await parentOf(id));
		const file = `${cwd}/notes.ts`;
		const attempts = [
			call(host, id, "write", { filePath: file, content: `// tracked as ${ref}` }),
			call(host, id, "edit", { filePath: file, oldString: "x", newString: `// ${ref}` }),
			call(host, id, "patch", { patchText: `*** Begin Patch\n*** Update File: ${file}\n+// ${ref}\n*** End Patch` }),
			call(host, id, "shell", { command: `git commit -m "fix ${ref}"` }),
		];
		for (const result of await Promise.all(attempts)) {
			if (off) { expect(result.status, result.text).toBe("completed"); continue; }
			expect(result.status).toBe("error");
			expect(result.executed).toBe(false);
			expect(result.text).toContain(ref);
			expect(result.text).toContain("where Kata refs do not resolve");
			expect(result.text).not.toContain("KATA_REF_GUARD");
		}
		for (const [tool, input] of [["write", { filePath: file, content: "// README.md#tasks" }], ["write", { filePath: "/tmp/outside-notes.ts", content: ref }], ["shell", { command: `kata comment ${ref} -m "note ${ref}"` }]] as const) {
			const result = await call(host, id, tool, { ...input });
			expect(result.status, result.text).toBe("completed");
		}
	}
});

test("a git commit -F file is read from disk: outside the workspace, relative to the session folder, never a device", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todowrite", todos(["Guarded plan item", "in_progress"]));
	const ref = qref(await parentOf(id));
	const outside = mkdtempSync(join(tmpdir(), "ref-guard-msg-"));
	const inside = join(cwd, "ref-guard-msg.txt");
	try {
		writeFileSync(join(outside, "ref.txt"), `fix\n\nCloses ${ref}\n`);
		writeFileSync(join(outside, "clean.txt"), "fix the thing\n");
		writeFileSync(inside, `Closes ${ref}\n`);
		const run = (command: string) => shell(host, id, command);
		for (const command of [`git commit -F ${join(outside, "ref.txt")}`, `git commit --file=${join(outside, "ref.txt")}`, "git commit -F ref-guard-msg.txt"]) {
			const result = await run(command);
			expect(result.status, command).toBe("error");
			expect(result.text).toContain(ref);
		}
		for (const command of [`git commit -F ${join(outside, "clean.txt")}`, `git commit -F ${join(outside, "missing.txt")}`, "git commit -F /dev/zero"]) expect((await run(command)).status, command).toBe("completed");
		// A file the same call writes is a shell file write, which is not checked.
		expect((await run(`printf 'Closes ${ref}' > ${join(outside, "clean.txt")} && git commit -F ${join(outside, "clean.txt")}`)).status).toBe("completed");
	} finally { rmSync(outside, { recursive: true, force: true }); rmSync(inside, { force: true }); }
});

test("OpenCode learns lone issue output", async () => {
  const { host, id } = await startLead();
  const call = (command: string, result: unknown = "ok") => host.callTool(id, "shell", { command }, { execute: () => result });
  await call("kata next --agent", { content: [{ type: "text", text: "OK next issue=z7x2" }] });
  expect((await call('git commit -m "fix z7x2"')).status).toBe("error");
});

test("OpenCode learns nothing from a shell call that exited non-zero, and a write with its bare id passes", async () => {
	const { host, id } = await startLead();
	const call = (command: string, exitCode: number | null, text = "") => host.callTool(id, "shell", { command }, { execute: () => ({ output: { exitCode }, content: [{ type: "text", text }] }) });
	await call("kata next --agent", 1, "OK next issue=z7x2");
	expect((await call('git commit -m "fix z7x2"', 0)).status).toBe("completed");
	await call("kata next --agent", 0, "OK next issue=z7x2");
	expect((await call('git commit -m "fix z7x2"', 0)).status).toBe("error");
});

test("OpenCode learns nothing from a shell call a signal, kill or timeout ended, or one that threw", async () => {
	const { host, id } = await startLead();
	const call = (command: string, metadata: unknown, text = "OK next issue=z7x2") => host.callTool(id, "shell", { command }, { execute: () => ({ output: { exitCode: null }, content: [{ type: "text", text }], metadata }) });
	for (const metadata of [{ signal: "SIGTERM" }, { killed: true }, { timeout: 1000 }]) {
		await call("kata next --agent", metadata);
		expect((await host.callTool(id, "shell", { command: 'git commit -m "fix z7x2"' }, { execute: () => ({ output: { exitCode: 0 }, content: [{ type: "text", text: "" }] }) })).status).toBe("completed");
	}
	await host.callTool(id, "shell", { command: "kata next --agent" }, { execute: () => { throw new Error("OK next issue=z7x2"); } });
	expect((await host.callTool(id, "shell", { command: 'git commit -m "fix z7x2"' }, { execute: () => ({ output: { exitCode: 0 }, content: [{ type: "text", text: "" }] }) })).status).toBe("completed");
});
