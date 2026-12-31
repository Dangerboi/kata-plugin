import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import ompKata from "../../plugins/oh-my-pi/src/kata";
import { OMP_KEYS } from "../support/host-keys";
import { eventually } from "../support/kata-fixture";
import { v2Fixture } from "./v2-fixture";
import { resultText } from "./v2-tickets-host";

// Jobs omp-supervisor runs on another host, with the events in the order omp and it emit them.
const { scratch, show, issue, host } = v2Fixture();
type Host = ReturnType<typeof host>;
const childOf = async (ref: string, title: string) => (await show(ref)).children.find((c: { title: string }) => c.title === title);
const boundTo = async (ref: string, title: string) => (await childOf(ref, title))?.metadata?.[OMP_KEYS.subagent];

// The start and the progress frame leave omp in one step; the bus waits for no handler.
async function starts(app: Host, id: string, task: string, jobId = `sub_${id}`) {
  const sessionFile = `${scratch}/${id}.jsonl`, frame = { index: 0, agent: "supervisor", agentSource: "user", sessionFile, detached: true };
  const begun = app.emit("task:subagent:lifecycle", { ...frame, id, description: `Remote job ${jobId} on win`, status: "started" });
  const told = app.emit("task:subagent:progress", { ...frame, task, progress: { id, index: 0, status: "running" } });
  await Promise.all([begun, told]);
  await app.emit("supervisor:job", { state: "started", agentId: id, jobId, machine: "win", task });
  return { sessionFile, frame, jobId };
}
async function ends(app: Host, id: string, { frame, jobId }: { frame: object; jobId: string }, work: object, status = "done") {
  await app.emit("supervisor:job", { state: "ended", agentId: id, jobId, machine: "win", status, work });
  await app.emit("task:subagent:lifecycle", { ...frame, id, status: "completed" });
}

test("a remote job binds to the plan item its task names and its landed commit closes it", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Port the parser", "Lead work"]);
  const run = await starts(app, "Porter", 'Finish "Port the parser" on the other host.');
  expect(await boundTo(ref, "Port the parser")).toBe("Porter");
  // omp keeps the agent's transcript, and emits none of its messages.
  const at = Date.now() + 1_000;
  writeFileSync(run.sessionFile, `${JSON.stringify({ type: "session", version: 3, id: "porter" })}\n${JSON.stringify({ type: "message", id: "m1", timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Ported it on the other host." }], timestamp: at } })}\n`);
  await ends(app, "Porter", run, { state: "landed", commit: "abc1234def", branch: "main", verified: true });
  const task = await childOf(ref, "Port the parser");
  expect(task.status).toBe("closed");
  const closed = await show(`v2test#${task.short_id}`);
  expect(JSON.stringify(closed)).toContain("abc1234def");
  expect(closed.comments.some((c: { body: string }) => c.body.includes("Ported it on the other host."))).toBe(true);
});

test("a remote job on a ticket leaves it open with the commit and tells the lead, and a message to its agent settles by the new job", async () => {
  const app = host(); await app.event("session_start");
  await app.init(["Lead work"]);
  const ticket = `v2test#${await issue("Remote ticket")}`;
  const run = await starts(app, "Ticketer", `task: ${ticket}`);
  expect((await show(ticket)).issue.metadata[OMP_KEYS.subagent]).toBe("Ticketer");
  // The other host's clock stamps the transcript.
  const at = Date.now() - 3_600_000;
  writeFileSync(run.sessionFile, `${JSON.stringify({ type: "message", id: "m1", timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Answered the first job." }], timestamp: at } })}\n`);
  await ends(app, "Ticketer", run, { state: "landed", commit: "abc1234def", branch: "main" });
  const left = await show(ticket);
  expect(left.issue.status).toBe("open");
  expect(left.comments.some((c: { body: string }) => c.body.includes("abc1234def"))).toBe(true);
  expect(resultText(await app.call({ op: "append", items: ["More lead work"] }))).toContain(`kata close ${ticket} --done`);

  const next = await starts(app, "Ticketer", `task: ${ticket}`, "sub_next");
  await ends(app, "Ticketer", next, { state: "waiting", branch: "supervisor/sub_next", reason: "main moved" });
  const again = await show(ticket);
  expect(again.issue.status).toBe("open");
  expect(again.comments.filter((c: { body: string }) => c.body.includes("supervisor/sub_next"))).toHaveLength(1);
  // The new job ended before its answer reached the transcript: the earlier job's is not posted as its own.
  expect(again.comments.filter((c: { body: string }) => c.body.includes("Answered the first job."))).toHaveLength(1);
});

test("a spawn moved out of a task call works what the call reserved for it, and the ones that stay keep theirs under omp's new numbers", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Alpha part", "Beta part", "Gamma part"]);
  const tasks = ["Alpha part", "Beta part", "Gamma part"].map(title => ({ task: `Finish "${title}"` }));
  await app.event("tool_call", { toolName: "task", toolCallId: "split", input: { tasks } });
  await starts(app, "FarAlpha", tasks[0]!.task);
  await app.event("tool_execution_start", { toolName: "task", toolCallId: "split", args: { tasks: tasks.slice(1) } });
  for (const [index, id] of ["NearBeta", "NearGamma"].entries()) await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile: `${scratch}/${id}.jsonl`, parentToolCallId: "split", index });
  expect(await boundTo(ref, "Alpha part")).toBe("FarAlpha");
  expect(await boundTo(ref, "Beta part")).toBe("NearBeta");
  expect(await boundTo(ref, "Gamma part")).toBe("NearGamma");
});

test("spawns that stay keep their items when the moved one got no omp agent, and of two with one task text the named one moves", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Delta part", "Epsilon part"]);
  const tasks = [{ name: "Unseen", task: "Look around." }, { task: 'Finish "Delta part"' }];
  await app.event("tool_call", { toolName: "task", toolCallId: "unseen", input: { tasks } });
  await app.event("tool_execution_start", { toolName: "task", toolCallId: "unseen", args: { tasks: tasks.slice(1) } });
  await app.emit("task:subagent:lifecycle", { id: "NearDelta", status: "started", sessionFile: `${scratch}/NearDelta.jsonl`, parentToolCallId: "unseen", index: 0 });
  expect(await boundTo(ref, "Delta part")).toBe("NearDelta");

  const same = [{ name: "Plain", task: "Do your part." }, { name: "FarEpsilon", description: "Epsilon part", task: "Do your part." }];
  await app.event("tool_call", { toolName: "task", toolCallId: "same", input: { tasks: same } });
  await starts(app, "FarEpsilon", "Do your part.");
  expect(await boundTo(ref, "Epsilon part")).toBe("FarEpsilon");
});

test("a task call whose spawns all moved is blocked, and its agents keep what it reserved", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Zeta part", "Eta part"]);
  const tasks = ["Zeta part", "Eta part"].map(title => ({ task: `Finish "${title}"` }));
  await app.event("tool_call", { toolName: "task", toolCallId: "gone", input: { tasks } });
  await starts(app, "FarZeta", tasks[0]!.task);
  await starts(app, "FarEta", tasks[1]!.task);
  await app.event("tool_execution_end", { toolName: "task", toolCallId: "gone", isError: true });
  expect(await boundTo(ref, "Zeta part")).toBe("FarZeta");
  expect(await boundTo(ref, "Eta part")).toBe("FarEta");
});

test("a job taken up before this plugin's session start is heard after it, and its report is read though its messages are older than its agent", async () => {
  const first = host(); await first.event("session_start");
  const ref = await first.init(["Resumed port", "Lead work"]);
  await first.event("session_shutdown");
  const app = host({ sid: first.sid, entries: structuredClone(first.entries) });
  const begun = starts(app, "Again", 'Finish "Resumed port"');
  await app.event("session_start");
  const run = await begun;
  await eventually(() => boundTo(ref, "Resumed port"), "Again");
  const at = Date.now() - 3_600_000;
  writeFileSync(run.sessionFile, `${JSON.stringify({ type: "message", id: "m1", timestamp: new Date(at).toISOString(), message: { role: "assistant", content: [{ type: "text", text: "Ported an hour ago." }], timestamp: at } })}\n`);
  await ends(app, "Again", run, { state: "landed", commit: "abc1234def", branch: "main" });
  const task = await childOf(ref, "Resumed port");
  expect(task.status).toBe("closed");
  expect((await show(`v2test#${task.short_id}`)).comments.some((c: { body: string }) => c.body.includes("Ported an hour ago."))).toBe(true);
});

test("an agent of another extension, with no job told, binds by its progress frame and closes nothing by itself", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Queue work", "Lead work"]);
  const sessionFile = `${scratch}/Queued.jsonl`;
  await Promise.all([
    app.emit("task:subagent:lifecycle", { id: "Queued", status: "started", sessionFile, index: 0, detached: true, description: "queue job" }),
    app.emit("task:subagent:progress", { index: 0, sessionFile, task: 'Finish "Queue work"', progress: { id: "Queued" } }),
  ]);
  expect(await boundTo(ref, "Queue work")).toBe("Queued");
});

test("inside a remote session the plugin gives no contract and refuses Kata writes, while reads run", () => {
  const before = process.env.OMP_SUPERVISOR_REMOTE;
  process.env.OMP_SUPERVISOR_REMOTE = "1";
  const handlers = new Map<string, (event: object) => { block?: boolean } | undefined>();
  try { ompKata({ on: (name: string, run: never) => handlers.set(name, run), registerTodoBackend() {} }); }
  finally { if (before === undefined) delete process.env.OMP_SUPERVISOR_REMOTE; else process.env.OMP_SUPERVISOR_REMOTE = before; }
  expect([...handlers.keys()]).toEqual(["tool_call"]);
  const bash = (command: string) => !!handlers.get("tool_call")!({ toolName: "bash", input: { command } })?.block;
  for (const command of ["kata close ab12 --done", "cd x && kata comment ab12 --body hi", "kata claim ab12", "kata next --claim", "kata meta set ab12 k v", "K=kata; $K close ab12", "mcp__kata_close ab12", "mcp__kata_create -j '{\"title\":\"x\"}'"]) expect(bash(command), command).toBe(true);
  for (const command of ["kata show ab12 --agent", "kata list | head", "git commit -m 'kata close'", "kata next"]) expect(bash(command), command).toBe(false);
  const mcp = (toolName: string) => !!handlers.get("tool_call")!({ toolName, input: { ref: "ab12" } })?.block;
  expect(mcp("mcp__kata_close")).toBe(true);
  expect(mcp("mcp__kata_show")).toBe(false);
});
