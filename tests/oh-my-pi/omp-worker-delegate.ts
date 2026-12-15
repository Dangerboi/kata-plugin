// Runs on a worker thread: a delegate's own copy of the omp adapter, as omp loads it once enough subagents run at once.
// It starts the delegate's session and runs one tool right away, then reports back.
import { BroadcastChannel, parentPort, workerData } from "node:worker_threads";
import { isolatedKata } from "../support/kata-fixture";
import { ompHost } from "./omp-host";

const { binary, env, cwd, sessionFile, id, parentId, guardCommand, doneItem } = workerData as { binary: string; env: NodeJS.ProcessEnv; cwd: string; sessionFile: string; id: string; parentId: string; guardCommand?: string; doneItem?: string };
const run = isolatedKata(binary, env, cwd);
// The test asks the worker to drain its store before it terminates it: its calls finish and later ones are refused. The
// daemon is the lead's: the lead's own store stops it.
parentPort!.on("message", message => { if (message === "end") void run.end({ stop: false }).then(() => parentPort!.postMessage("ended")); });
const child = ompHost({ cwd, sessionFile, agent: { kind: "sub", id, parentId }, run: (args, opts) => run(args, opts.cwd, opts.timeout, undefined, opts.input) });
// omp's agent loop keeps a real worker alive; the adapter's own channel is unref'd, so hold one open while the tool call waits.
const alive = new BroadcastChannel("omp-worker-delegate:alive");
await child.event("session_start");
// The delegate's session is up: its first tool call is next. Tests that hold the lead's assignment write lift the hold on this.
const started = new BroadcastChannel("omp-worker-delegate:started");
started.postMessage(id);
started.close();
if (doneItem) {
	// A todo item naming a ticket the delegate was not assigned, marked done on this thread.
	await child.call({ op: "init", items: [doneItem] });
	const done = await child.call({ op: "done", task: doneItem });
	const again = await child.call({ op: "append", items: ["Plain step"] });
	alive.close();
	parentPort!.postMessage({ done: done.content.map((part: any) => part.text).join("\n"), again: again.content.map((part: any) => part.text).join("\n") });
	await new Promise(() => {});
}
const result = guardCommand ? await child.event("tool_call", { toolName: "bash", input: { command: guardCommand } }) : await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
alive.close();
parentPort!.postMessage(guardCommand ? { result } : "ran");
