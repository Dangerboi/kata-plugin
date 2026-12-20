import { expect } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { subagentMessage, type FakeSession, type OpenCodeInstance } from "./opencode-host";
import { assignmentOf } from "../support/kata-fixture";
import { openCodeKata, todos, test } from "./opencode-fixture";

const { binary, cwd, kata, sh, qref, ticketRef, closeEvents, startHost, startLead, parentOf } = openCodeKata("opencode-shell");

// A foreground delegate bound to a plan item. `work` gets its session and its prompt's system text; what it throws fails
// the test, because the host turns an error thrown inside a tool's execute into an error result the caller never sees.
async function delegate(host: OpenCodeInstance, leadID: string, prompt: string, work: (child: FakeSession, system: string) => Promise<void>) {
	const failures: unknown[] = [];
	const result = await host.callTool(leadID, "subagent", { agent: "general", description: "Work item", prompt }, {
		execute: async given => {
			const child = host.createSession({ parentID: leadID, messages: [subagentMessage(given.prompt)] });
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

test("a claim the plan keeps its parent against is told with the request after the claim, once, and not again with the next todo result", async () => {
	const other = await ticketRef("Late claim");
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Plan item", "pending"]));
	const claim = `kata claim ${other} --agent`;
	const claimed = await host.callTool(id, "shell", { command: claim, cwd }, { execute: async () => (await sh(claim)).stdout });
	expect(claimed.text).not.toContain("still adds");
	const told = (await host.context(id)).system.join("\n");
	expect(told).toContain(`Kata: claimed ${other}. This session still adds`);
	expect(told).toContain(`Start a fresh session and claim ${other} before the first todowrite`);
	expect((await host.context(id)).system.join("\n")).not.toContain("still adds");
	const next = await host.callTool(id, "todowrite", todos(["Plan item", "pending"], ["More", "pending"]));
	expect(next.text).not.toContain("not the plan parent");
	expect(next.text).not.toContain("still adds");
});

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

test("a child session the lead does not track runs Kata under a teammate derived from its session", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	// No `subagent` call of the lead made these sessions: a delegate's own subagent, or a child from before a restart.
	const child = host.createSession({ parentID: id }), grandchild = host.createSession({ parentID: child.id });
	const teammates: string[] = [];
	for (const session of [child, grandchild]) {
		const listed = await shell(host, session.id, "kata list --agent");
		const teammate = listed.input.command.match(/--teammate '([a-z0-9._-]+)'/)?.[1];
		expect(teammate, listed.input.command).toBeDefined();
		teammates.push(teammate!);
		expect(listed.input.command).toContain("KATA_AUTHOR='opencode-builder'");
		const closed = await shell(host, session.id, "kata close x#1 --done");
		expect(closed.input.command).toContain(`KATA_TRANSCRIPT_SESSION_ID='${session.id}'`);
		expect(closed.input.command).toContain(`kata --teammate '${teammate}' close x#1 --done`);
	}
	expect(new Set(teammates).size).toBe(2);
});

test("a lead's shell command gets the author, and a close of Kata gets the transcript pair, wherever it names Kata", async () => {
	process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	const pair = [`KATA_TRANSCRIPT_AGENT='opencode'`, `KATA_TRANSCRIPT_SESSION_ID='${id}'`, `KATA_CLOSE_TRANSCRIPT_ENABLED='true'`];
	const author = "KATA_AUTHOR='opencode-builder'";
	for (const command of ["kata close x#1 --done --as someone", `'${binary}' close x#1`, `exec -a named '${binary}' close x#1`]) {
		const ran = (await shell(host, id, command)).input.command as string;
		for (const part of [...pair, author]) expect(ran, command).toContain(part);
		expect(ran, command).toContain(command);
	}
	const listed = (await shell(host, id, "kata list --agent && kata show x#1")).input.command as string;
	expect(listed.match(/KATA_AUTHOR=/g)).toHaveLength(2);
	expect(listed).not.toContain("KATA_TRANSCRIPT");
});

test("a lead's close that already sets the transcript pair gets no second pair", async () => {
	const { host, id } = await startLead({ executable: binary });
	await host.callTool(id, "todowrite", todos(["Lead item", "pending"]));
	const ran = await shell(host, id, `KATA_TRANSCRIPT_AGENT=opencode KATA_TRANSCRIPT_SESSION_ID=${id} KATA_CLOSE_TRANSCRIPT_ENABLED=true kata close x#1 --done`);
	expect(ran.input.command.match(/KATA_TRANSCRIPT_AGENT=/g)).toHaveLength(1);
	expect(ran.input.command.match(/KATA_TRANSCRIPT_SESSION_ID=/g)).toHaveLength(1);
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
