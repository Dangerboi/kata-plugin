import { v2Fixture } from "./v2-fixture";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";
import { sessionKey } from "../../plugins/oh-my-pi/src/session-file";

// The fixture and helpers that v2-tickets*.test.ts, v2-delegate-records.test.ts and v2-delegate-switches.test.ts share.
export const notified = (app: { notices: any[][] }, pattern: RegExp) => app.notices.some(args => pattern.test(String(args[0])));

export const resultText = (result: any) => result.content.map((part: any) => part.text).join("\n") as string;

export const stays = (text: string) => text.split("\n").filter(line => line.includes("stays open; close it"));

// The async-job rows the host's snapshot lists, and the task call's tool result that tells the adapter which job id a session's call started.
let clock = 0;

export const nextStart = () => (clock = Math.max(Date.now(), clock + 1));

export const jobBoard = () => ({ running: [] as any[], recent: [] as any[] });

export const settleJob = (rows: ReturnType<typeof jobBoard>, jobId: string, agentId: string, status = "completed") => {
  const startTime = rows.running.find(row => row.id === jobId)?.startTime;
  rows.running = rows.running.filter(row => row.id !== jobId);
  rows.recent.push({ id: jobId, agentId, type: "task", status, startTime, endTime: Date.now() });
};

export const text = (value: string) => ({ type: "message_end", message: { role: "assistant", content: [{ type: "text", text: value }] } });

export function v2Tickets() {
  const fixture = v2Fixture();
  const { scratch, cwd, kata, show, childRef, issue, host, message } = fixture;

  const closeRef = (ref: string, proof: string) => kata(["close", ref, "--done", "--message", message, "--test", proof, "--json"]);

  const begin = async () => { const app = host(); await app.event("session_start"); return app; };

  const todoStatusOf = async (ref: string) => (await show(ref)).issue.metadata?.["todo.status"];

  const claimedParent = async () => {
    const app = await begin();
    const ticket = await issue("Claimed ticket"); await kata(["claim", ticket, "--json"]);
    await app.event("tool_result", { toolName: "bash", input: { command: `kata claim v2test#${ticket}` }, isError: false, details: { exitCode: 0 } });
    return { app, ticket, item: `v2test#${ticket}: write the greeting` };
  };

  // omp: a job id is the agent id, with `-N` when an earlier job is still registered under it; every progress id is the agent's name.
  const launched = async (app: ReturnType<typeof host>, rows: ReturnType<typeof jobBoard>, call: string, jobId: string, agentId: string) => {
    rows.running.push({ id: jobId, agentId, type: "task", status: "running", startTime: nextStart() });
    await app.event("tool_result", { toolName: "task", toolCallId: call, isError: false, input: {}, content: [], details: { async: { state: "running", jobId, type: "task" }, progress: [{ id: "Parser" }] } });
  };

  const spawnAs = async (app: ReturnType<typeof host>, id: string, name: string) => {
    const sessionFile = `${scratch}/${name}.jsonl`;
    await app.event("tool_call", { toolName: "task", toolCallId: name, input: { name: "Parser", task: "Survey the repository layout and report the top-level directories." } });
    await app.emit("task:subagent:lifecycle", { id, status: "started", sessionFile, parentToolCallId: name, index: 0 });
    return { sessionFile, record: records.at(sessionKey(sessionFile, cwd))! };
  };

  const closeChild = (ticket: string) => childRef(`v2test#${ticket}`, "Add the ignore file").then(ref => closeRef(ref, "child done"));

  return { ...fixture, closeRef, begin, todoStatusOf, claimedParent, launched, spawnAs, closeChild };
}
