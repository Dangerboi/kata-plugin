import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { finishes, unique, withBound } from "../support/kata-fixture";
import { dshHost, savedLeads } from "./dsh-host";
import { quote } from "../../core/shell-lex";
import * as dsh from "../../plugins/dsh/src/kata";
import { nodePlatform } from "../../plugins/dsh/core/node-host";
import { PLUGIN_SETS } from "../../plugins/dsh/core/wording";
import { LIMITS } from "../../plugins/dsh/core/limits";
import { dshFixture, PROJECT, todos } from "./dsh-fixture";
import { leadClosesLine } from "../../core/delegate-text";
import { delegateKeys } from "../../core/model";

// Subagents: binding to plan items, their assignment, their report and their end.
const { store, cwd, show, kata, commentsOf, binary, qref, wrapper, hosts, startLead, planOf, close, kataBehind } = dshFixture();

test("a subagent binds through dsh's catalog, gets its assignment, and is handed back from subagent/end", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId, denied } = await host.spawnSubagent(id, { prompt: "Plan item Count the files: run ls and report.", description: "Count the files", name: "counter" });
	expect(denied).toBeUndefined();
	const [assignment] = await host.step(childId!);
	expect(assignment).toContain("You are subagent counter. Your Kata issue is");
	expect(assignment).toContain(qref(task));
	// A later step carries no second copy.
	expect(await host.step(childId!, 2)).toEqual([]);
	// A call before the last message leaves that message the report.
	await host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await host.callTool(childId!, "send_message", { agent: "lead", message: "Counted 2 files with ls -A | wc -l." });
	await host.endSubagent(id, childId!, "completed", "Result sent to lead.");
	expect(host.system(childId!)).toBe("");
	await host.turnStopping(id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("Counted 2 files");
});

test("two subagents started together bind to their own items by name", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Echo alpha", "pending"], ["Echo beta", "pending"]));
	const [alpha, beta] = (await planOf(id)).children;
	await host.callTool(id, "subagent", { prompt: 'Work "Echo alpha".', description: "Echo alpha", name: "alpha-runner" }, async () => {
		await host.childStarts(id, "alpha-child", "alpha-runner");
		await host.spawnSubagent(id, { prompt: 'Work "Echo beta".', description: "Echo beta", name: "beta-runner" }, "beta-child");
		return { value: { name: "alpha-runner" }, text: "started" };
	});
	expect((await host.step("alpha-child"))[0]).toContain(qref(alpha));
	expect((await host.step("beta-child"))[0]).toContain(qref(beta));
});

test("a continued local child proceeds without waiting for a new binding", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Continue work", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Continue work".', description: "Continue work", name: "continuing" });
	await host.step(childId!);
	await host.endSubagent(id, childId!, "completed");
	await host.childStarts(id, childId!, "continuing");
	const original = nodePlatform.setTimer;
	let fireBindingTimeout: (() => void) | undefined;
	nodePlatform.setTimer = (fire, ms) => { fireBindingTimeout = fire; return original(fire, ms); };
	try {
		// The step takes back the exit the child's earlier run recorded (a few Kata calls); it never waits for the binding's timeout.
		expect(await finishes(host.step(childId!))).toBe(true);
	} finally {
		fireBindingTimeout?.();
		nodePlatform.setTimer = original;
	}
});

test("a repeated catalog name cannot bind a second child to an ambiguous name", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["First item", "pending"], ["Second item", "pending"]));
	const [task] = (await planOf(id)).children;
	const first = await host.spawnSubagent(id, { prompt: 'Work "First item".', description: "First item", name: "reused" });
	expect((await host.step(first.childId!))[0]).toContain(qref(task));
	const second = await host.spawnSubagent(id, { prompt: 'Work "Second item".', description: "Second item", name: "reused" });
	expect(await host.step(second.childId!)).toEqual([]);
});

test("a Kata task line creates and assigns a plan item for a subagent", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Existing work", "pending"]));
	const { childId, denied } = await host.spawnSubagent(id, { prompt: "Kata task: Inspect the parser", description: "Inspect parser", name: "inspector" });
	expect(denied).toBeUndefined();
	const task = (await planOf(id)).children.find((item: any) => item.title === "Inspect the parser");
	expect(task).toBeDefined();
	expect((await host.step(childId!))[0]).toContain(qref(task));
});

test("a subagent's Kata command without its teammate is refused with the exact command, which then runs", () => withBound(LIMITS, 10_000, async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Delegate the close", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Delegate the close".', description: "Delegate the close", name: "closer" });
	await host.step(childId!);
	// The child gets the list rules and none of the lead's contract.
	expect(host.system(childId!)).toStartWith("Your todo_write list is mirrored into Kata");
	expect(host.system(childId!)).not.toContain("kata quickstart");
	expect(host.system(id)).toContain("kata quickstart");
	const command = `kata comment ${qref(task)} --body ${quote("progress")}`;
	const refused = await host.callTool(childId!, "bash", { command, description: "comment" });
	expect(refused.denied).toContain("Run Kata as your teammate, with this exact command instead:");
	// The delegate types these itself, against its assignment's "no --as or KATA_AUTHOR": the refusal says they are the plugin's.
	expect(refused.denied).toContain(PLUGIN_SETS);
	const wanted = refused.denied!.split("\n").at(-1)!;
	expect(wanted).toContain("--teammate");
	expect((await host.callTool(childId!, "bash", { command: wanted, description: "comment" })).denied).toBeUndefined();
}));

test("a subagent's Kata command with a workdir in another project's folder is routed for that folder", async () => {
	const other = path.join(store.scratch, "subagent-other");
	mkdirSync(other);
	await kata(["init", "--project", "dshchild", "--json"], other);
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Look elsewhere", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Look elsewhere".', description: "Look elsewhere", name: "looker" });
	await host.step(childId!);
	const wanted = async (args: object, target = {}) => (await host.callTool(childId!, "bash", { command: "kata create Found --body x", description: "create", ...args }, undefined, target)).denied?.split("\n").at(-1);
	const home = await wanted({});
	expect(home).toContain("--project 'dshtest'");
	const elsewhere = await wanted({ workdir: other });
	expect(elsewhere).toContain("--teammate");
	expect(elsewhere).not.toContain("--project");
	host.moveTo(childId!, other);
	expect(await wanted({})).toBe(elsewhere);
	// On another machine neither the moved folder nor the workdir says anything here.
	expect(await wanted({ workdir: other }, { host: { id: "box" } })).toBe(home);
});

test("a spawn the plan refuses is denied before dsh starts a child", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Once only", "pending"]));
	expect((await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "first" })).denied).toBeUndefined();
	const again = await host.spawnSubagent(id, { prompt: 'Work the plan item "Once only".', description: "Once only", name: "second" });
	expect(again.denied).toContain("Kata task: <title>");
});

test("an item another session holds is refused with the command that frees it, in the list and at a spawn", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Held elsewhere", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	await kata(["meta", "set", ref, "todo.session", "dead-session", "--json"]);
	const command = `kata meta unset ${ref} todo.session`;
	expect((await host.callTool(id, "todo_write", todos(["Held elsewhere", "in_progress"]))).denied).toContain(command);
	const { denied } = await host.spawnSubagent(id, { prompt: 'Work the plan item "Held elsewhere".', description: "Held elsewhere", name: "taker" });
	expect(denied).toContain(command);
	expect(denied).toMatch(/spawn again/i);
});

test("external children do not claim tasks", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["External work", "pending"]));
	await host.callTool(id, "subagent", { prompt: 'Work "External work".', description: "External work", name: "external" }, async () => {
		await host.childStarts(id, "external-child", "external", false);
		return { value: { name: "external" }, text: "started" };
	});
	expect(await host.step("external-child")).toEqual([]);
	expect((await planOf(id)).children[0].metadata?.["todo.status"]).toBe("pending");
});

test("a finished delegate's accepted list is removed from the lead record", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const host = dshHost({ cwd, config: { executable: binary, liveInbox: false }, storage });
	hosts.push(host);
	await host.start(dsh);
	const id = `lead-${unique()}`;
	await host.createLead(id);
	await host.callTool(id, "todo_write", todos(["Delegate work", "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Delegate work".', description: "Delegate work", name: "planner" });
	await host.step(childId!);
	await host.callTool(childId!, "todo_write", todos(["Child work", "pending"]));
	expect((savedLeads(storage).get(id) as any).accepted[childId!]).toEqual(["Child work"]);
	await host.endSubagent(id, childId!, "completed", "Finished planning.");
	expect((savedLeads(storage).get(id) as any).accepted[childId!]).toBeUndefined();
});

test("a subagent's early message is not its report once it made a tool call after it, and its long last answer reaches Kata whole", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Report the right thing", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Report the right thing".', description: "Report the right thing", name: "reporter" });
	await host.step(childId!);
	await host.callTool(childId!, "send_message", { agent: "lead", message: "EARLY-PROGRESS-NOTE" });
	await host.callTool(childId!, "bash", { command: "echo more work", description: "more" });
	// Longer than one argument could be: the comment goes through the call's stdin.
	const answer = `FINAL-ANSWER-TEXT ${"r".repeat(50_000)}`;
	await host.endSubagent(id, childId!, "completed", answer);
	await host.turnStopping(id);
	const comments = (await commentsOf(qref(task))).join("\n");
	expect(comments).toContain(answer);
	expect(comments).not.toContain("(cut at");
	expect(comments).not.toContain("EARLY-PROGRESS-NOTE");
});

test("a list that closes or leaves out an item a spawn has only reserved is refused, and one that starts it is taken", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Reserved in the list", "pending"], ["Beside the reserved one", "pending"]));
	const task = (await planOf(id)).children.find((c: any) => c.title === "Reserved in the list");
	const answers: { denied?: string; text: string }[] = [];
	// The tool's body runs between the plan check, which reserves, and the child's start.
	await host.callTool(id, "subagent", { prompt: 'Work "Reserved in the list".', description: "Reserved in the list", name: "first" }, async () => {
		for (const items of [[["Reserved in the list", "completed"], ["Beside the reserved one", "pending"]], [["Beside the reserved one", "pending"]], [["Reserved in the list", "in_progress"], ["Beside the reserved one", "pending"]]] as [string, string][][])
			answers.push(await host.callTool(id, "todo_write", todos(...items)));
		expect((await show(qref(task))).issue.revision).toBe(task.revision);
		await host.childStarts(id, `child-${unique()}`, "first");
		return { value: { kind: "activation", name: "first" }, text: "started subagent first" };
	});
	const [closed, removed, started] = answers;
	for (const refused of [closed!, removed!]) expect(refused.denied).toContain(`A subagent is being started on "Reserved in the list" (${qref(task)}).`);
	expect(started!.denied).toBeUndefined();
}, 30_000);

test("a subagent's message is not its report after a call dsh refused", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refused call after message", "pending"]));
	const [task] = (await planOf(id)).children;
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Refused call after message".', description: "Refused call after message", name: "refused" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "echo first", description: "first" });
	await host.callTool(childId!, "send_message", { agent: "lead", message: "MESSAGE-BEFORE-REFUSED-CALL" });
	host.setPreDecision("deny");
	await host.callTool(childId!, "bash", { command: "echo refused", description: "refused" });
	host.setPreDecision("allow");
	await host.endSubagent(id, childId!, "completed", "ANSWER-AFTER-REFUSED-CALL");
	await host.turnStopping(id);
	const comments = (await commentsOf(qref(task))).join("\n");
	expect(comments).toContain("ANSWER-AFTER-REFUSED-CALL");
	expect(comments).not.toContain("MESSAGE-BEFORE-REFUSED-CALL");
});

test("a new child's first step carries its assignment, however early the step comes", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["First step assignment", "pending"]));
	const childId = `child-${unique()}`;
	let early: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "First step assignment".', description: "First step assignment", name: "early" }, async () => {
		await host.childStarts(id, childId, "early");
		// The child's first step comes right at its start, before the lead's call has returned.
		early = host.step(childId);
		return { value: { name: "early" }, text: "started" };
	});
	expect((await early!).join("\n")).toContain("Your Kata issue is");
});

test("a child of the lead that started during another spawn is not held for that spawn's binding", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Spawn in flight", "pending"]));
	const other = `child-${unique()}`;
	let step: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "Spawn in flight".', description: "Spawn in flight", name: "inflight" }, async () => {
		await host.childStarts(id, `child-${unique()}`, "inflight");
		// A child of the same lead the plugin has no spawn for (a Workflow's agent, a continuation) starts while the call is in flight.
		await host.continueChild(id, other);
		step = host.step(other);
		return { value: { name: "inflight" }, text: "started" };
	});
	expect(await finishes(step!)).toBe(true);
});

test("a spawn dsh refused releases the lead's other children once no spawn is in flight, and leaves its item free", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Refused in flight", "pending"], ["Succeeds in flight", "pending"]));
	// Call A reached dsh's approval, which has not answered yet.
	host.setPreDecision("ask");
	host.setApproval("denied");
	const { release, reached } = host.holdApproval();
	const refused = host.spawnSubagent(id, { prompt: 'Work "Refused in flight".', description: "Refused in flight", name: "refused" });
	await reached;
	host.setPreDecision("allow");
	// Call B succeeds, and an unrelated child of the lead starts meanwhile.
	const other = `child-${unique()}`;
	let step: Promise<string[]> | undefined;
	await host.callTool(id, "subagent", { prompt: 'Work "Succeeds in flight".', description: "Succeeds in flight", name: "succeeds" }, async () => {
		await host.childStarts(id, `child-${unique()}`, "succeeds");
		await host.continueChild(id, other);
		step = host.step(other);
		return { value: { name: "succeeds" }, text: "started" };
	});
	// A is still in flight: the other child is held.
	expect(await finishes(step!, 500)).toBe(false);
	release();
	expect((await refused).denied).toBeDefined();
	expect(await finishes(step!)).toBe(true);
	const again = await host.spawnSubagent(id, { prompt: 'Work "Refused in flight".', description: "Refused in flight", name: "again" });
	expect(again.denied).toBeUndefined();
}, 60_000);

test("a child that ends while its lead is being taken up has its end recorded", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Ends during take-up", "pending"]));
	const [task] = (await planOf(first.id)).children;
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Ends during take-up".', description: "Ends during take-up", name: "uptake" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.reload();
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	second.live(first.id);
	second.live(childId!, first.id);
	await second.start(dsh);
	// The child ends at once, before the lead's start has put its records back.
	await second.endSubagent(first.id, childId!, "completed", "UPTAKE-REPORT");
	await second.turnStopping(first.id);
	expect((await commentsOf(qref(task))).join("\n")).toContain("UPTAKE-REPORT");
}, 60_000);

test("a child that ran a tool before the lead's exit gets its assignment again when the lead resumes and continues it", async () => {
	const storage = new Map<string, Map<string, unknown>>();
	const first = await startLead({ liveInbox: false }, storage);
	await first.host.callTool(first.id, "todo_write", todos(["Acted before the exit", "pending"]));
	const { childId } = await first.host.spawnSubagent(first.id, { prompt: 'Work "Acted before the exit".', description: "Acted before the exit", name: "acted" });
	await first.host.step(childId!);
	await first.host.callTool(childId!, "bash", { command: "echo work", description: "work" });
	await first.host.shutdown();
	hosts.splice(hosts.indexOf(first.host), 1);
	const second = dshHost({ cwd, config: { executable: wrapper, liveInbox: false }, storage });
	hosts.push(second);
	await second.start(dsh);
	await second.createLead(first.id, "resume");
	// dsh continues the child once the lead is back; createLead returns after the lead's delegate records are restored.
	await second.continueChild(first.id, childId!);
	// The step does not wait out the binding for a spawn call that never comes.
	const step = second.step(childId!);
	expect(await finishes(step)).toBe(true);
	expect((await step).join("\n")).toContain("Your Kata issue is");
}, 60_000);

test("an item a subagent handed back with a question stays unstarted until the list sends it pending first, also across another spawn", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"], ["Other work", "pending"]));
	const ref = qref((await planOf(id)).children.find((c: any) => c.title === "Count the files"));
	const { childId } = await host.spawnSubagent(id, { prompt: "Plan item Count the files: run ls and report.", description: "Count the files", name: "counter" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "ls" });
	await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
	await kata(["meta", "set", ref, "work.attention_msg", "Which folder do you mean?", "--json"]);
	await host.endSubagent(id, childId!, "completed", "Asked.");
	await host.turnStopping(id);
	const list = (status: string) => todos(["Count the files", status], ["Other work", "pending"]);
	expect((await host.callTool(id, "todo_write", list("in_progress"))).text).toContain("the hand-back is for you to review");
	expect((await show(ref)).issue.metadata["work.attention_msg"]).toBe("Which folder do you mean?");
	await host.callTool(id, "todo_write", list("pending"));
	// A spawn on another item leaves the release in place.
	await host.spawnSubagent(id, { prompt: "Plan item Other work: report.", description: "Other work", name: "other" });
	// The spawn started the other item, which cannot go back to pending.
	const started = await host.callTool(id, "todo_write", todos(["Count the files", "in_progress"], ["Other work", "in_progress"]));
	expect(started.denied).toBeUndefined();
	expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
	expect((await commentsOf(ref)).join("\n")).toContain("Which folder do you mean?");
});

test("the hand-back's mark goes with a new subagent's start on the item and with its close", async () => {
	const { host, id } = await startLead();
	const list = todos(["Count the files", "pending"]);
	await host.callTool(id, "todo_write", list);
	const ref = qref((await planOf(id)).children[0]);
	const handBack = async (name: string) => {
		const { childId } = await host.spawnSubagent(id, { prompt: "Plan item Count the files: run ls and report.", description: "Count the files", name });
		await host.step(childId!);
		expect((await show(ref)).issue.metadata["todo.handed_back"]).toBeUndefined();
		await host.callTool(childId!, "bash", { command: "ls" });
		await host.endSubagent(id, childId!, "completed", "Left it open.");
		await host.turnStopping(id);
		expect((await show(ref)).issue.metadata["todo.handed_back"]).toBeDefined();
	};
	await handBack("first");
	await handBack("second");
	await close(ref);
	await host.callTool(id, "todo_write", todos(["Count the files", "completed"]));
	expect((await show(ref)).issue.metadata["todo.handed_back"]).toBeUndefined();
});

test("a new subagent's start ends the earlier review: its question is kept and a run that leaves the item open holds no start", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	const run = async (name: string, prompt: string) => {
		const { childId } = await host.spawnSubagent(id, { prompt, description: "Count the files", name });
		await host.step(childId!);
		await host.callTool(childId!, "bash", { command: "ls" });
		return childId!;
	};
	const first = await run("first", "Plan item Count the files: run ls and report.");
	await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
	await kata(["meta", "set", ref, "work.attention_msg", "Which folder do you mean?", "--json"]);
	await host.endSubagent(id, first, "completed", "Asked.");
	await host.turnStopping(id);
	const second = await run("second", "Plan item Count the files: run ls and report, leave the Kata issue open.");
	expect((await commentsOf(ref)).join("\n")).toContain("Which folder do you mean?");
	expect((await show(ref)).labels?.map((l: any) => l.label) ?? []).not.toContain("needs-review");
	await host.endSubagent(id, second, "completed", "Done, left open.");
	await host.turnStopping(id);
	const started = await host.callTool(id, "todo_write", todos(["Count the files", "in_progress"]));
	expect(started.text).not.toContain("hand-back");
	expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

test("a question another teammate already kept in a comment does not refuse the start", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	const { childId } = await host.spawnSubagent(id, { prompt: "Plan item Count the files: run ls and report.", description: "Count the files", name: "counter" });
	await host.step(childId!);
	await host.callTool(childId!, "bash", { command: "ls" });
	await kata(["meta", "set", ref, "work.attention", "needs-human", "--json"]);
	await kata(["meta", "set", ref, "work.attention_msg", "Which folder do you mean?", "--json"]);
	await host.endSubagent(id, childId!, "completed", "Asked.");
	await host.turnStopping(id);
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	kataBehind.refuse("comment*", { code: 6, stderr: '{"error":{"kind":"confirm","code":"idempotency_mismatch","message":"idempotency key reused with a different request","exit_code":6}}\n' });
	await host.callTool(id, "todo_write", todos(["Count the files", "in_progress"]));
	kataBehind.refuse(undefined);
	expect((await show(ref)).issue.metadata["todo.status"]).toBe("in_progress");
});

for (const work of ["a ticket", "a plan task"] as const) test(`a subagent on ${work} ${work === "a ticket" ? "is denied" : "is let through"} a shell close of it`, async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const ref = work === "a ticket" ? `${PROJECT}#${await store.issue("Lead's ticket")}` : qref((await planOf(id)).children[0]);
	const { childId } = await host.spawnSubagent(id, { prompt: work === "a ticket" ? `task: ${ref}` : 'Work "Count the files".', description: "Count the files", name: "worker" });
	expect((await host.step(childId!))[0]).toContain(ref);
	const close = (command: string) => host.callTool(childId!, "bash", { command, description: "close" });
	const refused = (await close(`kata close ${ref} --done --message 'It is all done and verified by a test run' --test 'bun test'`)).denied!;
	if (work === "a ticket") expect(refused).toBe(leadClosesLine(ref));
	else {
		// The plan task's close lacks only its teammate: the command dsh hands back runs.
		expect(refused).toContain(PLUGIN_SETS);
		expect((await close(refused.split("\n").at(-1)!)).denied).toBeUndefined();
	}
	expect((await show(ref)).issue.status).toBe("open");
});

test("a subagent's list marks the item of a ticket its lead closes done: the list is taken and the ticket stays open and its own", async () => {
	const { host, id } = await startLead();
	const ref = `${PROJECT}#${await store.issue("Lead's ticket")}`, item = `${ref}: count them`;
	await host.callTool(id, "todo_write", todos([item, "pending"]));
	const { childId } = await host.spawnSubagent(id, { prompt: `task: ${ref}`, description: "Count the files", name: "worker" });
	expect((await host.step(childId!))[0]).toContain(ref);
	const send = async (...items: [string, string][]) => {
		const sent = await host.callTool(childId!, "todo_write", todos(...items));
		expect(sent.denied).toBeUndefined();
		expect(sent.text).not.toContain("dsh stored this list");
	};
	await send([item, "in_progress"]);
	const held = (await show(ref)).issue.metadata[delegateKeys("dsh").subagent];
	expect(held).toBeDefined();
	for (const _ of ["first", "again"]) {
		await send([item, "completed"]);
		const { issue } = await show(ref);
		expect(issue.status).toBe("open");
		expect(issue.metadata[delegateKeys("dsh").subagent]).toBe(held);
		expect(issue.metadata["todo.status"]).not.toBe("completed");
	}
	// A step of its own is no ticket: that still needs its close.
	await send([item, "completed"], ["Own step", "in_progress"]);
	expect((await host.callTool(childId!, "todo_write", todos([item, "completed"], ["Own step", "completed"]))).denied).toContain("Own step");
	await host.endSubagent(id, childId!, "completed", "Counted them.");
	await host.turnStopping(id);
	expect((await host.callTool(id, "todo_write", todos([item, "in_progress"]))).denied).toBeUndefined();
	expect((await host.callTool(id, "todo_write", todos([item, "completed"]))).denied).toContain(`is open in Kata as ${ref}`);
	expect((await show(ref)).issue.status).toBe("open");
});

for (const state of ["pending", "blocked"]) test(`another ticket's item a subagent marks done stays ${state} in Kata`, async () => {
	const { host, id } = await startLead();
	const ref = `${PROJECT}#${await store.issue("Lead's ticket")}`, other = `${PROJECT}#${await store.issue("Another ticket")}`, item = `${other}: note it`;
	const { childId } = await host.spawnSubagent(id, { prompt: `task: ${ref}`, description: "Count the files", name: "worker" });
	await host.step(childId!);
	expect((await host.callTool(childId!, "todo_write", todos([item, "pending"]))).denied).toBeUndefined();
	if (state === "blocked") {
		await kata(["meta", "set", other, "todo.status", "blocked", "--json"]);
		await kata(["meta", "set", other, "work.attention_msg", "Waits for the disk", "--json"]);
	}
	const before = (await show(other)).issue;
	const sent = await host.callTool(childId!, "todo_write", todos([item, "completed"]));
	expect(sent.denied).toBeUndefined();
	expect(sent.text).not.toContain("dsh stored this list");
	const { issue } = await show(other);
	expect(issue.status).toBe("open");
	expect(issue.metadata["todo.status"]).toBe(before.metadata["todo.status"]);
	expect(issue.owner).toBe(before.owner);
	// Once somebody else has it, the subagent is told.
	await kata(["claim", other, "--force", "--as", "somebody-else", "--json"]);
	expect((await host.callTool(childId!, "todo_write", todos([item, "completed"]))).denied).toContain("somebody-else");
});

test("a subagent's list may not mark done the item of a plan task it has not closed", async () => {
	const { host, id } = await startLead();
	await host.callTool(id, "todo_write", todos(["Count the files", "pending"]));
	const ref = qref((await planOf(id)).children[0]);
	const { childId } = await host.spawnSubagent(id, { prompt: 'Work "Count the files".', description: "Count the files", name: "worker" });
	expect((await host.step(childId!))[0]).toContain(ref);
	const item = `${ref}: count them`;
	expect((await host.callTool(childId!, "todo_write", todos([item, "in_progress"]))).denied).toBeUndefined();
	expect((await host.callTool(childId!, "todo_write", todos([item, "completed"]))).denied).toContain(`is open in Kata as ${ref}`);
	expect((await show(ref)).issue.status).toBe("open");
});
