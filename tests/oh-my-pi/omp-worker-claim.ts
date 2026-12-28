// Runs on a worker thread: its copy of the bus is told of a claim its delegate made.
import { parentPort, workerData } from "node:worker_threads";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";

const { id } = workerData as { id: string };
const record = { id, sessionId: `${id}-session`, leadSessionId: `${id}-lead`, ref: "demo#8nch" };
parentPort!.on("message", message => { if (message === "end") parentPort!.postMessage("ended"); });
records.put(record);
records.flagSet(record, { ref: "demo#8nch", ttl: 3600, at: 1 });
parentPort!.postMessage("sent");
