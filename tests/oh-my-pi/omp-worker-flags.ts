// Runs on a worker thread: its copy of the bus keeps a delegate's record three ways, so the test sees what each sends the lead.
import { parentPort, workerData } from "node:worker_threads";
import { records } from "../../plugins/oh-my-pi/src/worker-bus";

const { id } = workerData as { id: string };
const record = { id, sessionId: `${id}-session`, leadSessionId: `${id}-lead`, ref: "demo#8nch", leftFlag: { attention: "needs-human" } };
parentPort!.on("message", message => { if (message === "end") parentPort!.postMessage("ended"); });
records.put(record);
records.flagSet(record);
// A later save of the same record, with news for the lead of its own.
records.put({ ...record, doneTickets: [{ ref: "demo#other", content: "Other" }] } as Parameters<typeof records.put>[0]);
parentPort!.postMessage("sent");
