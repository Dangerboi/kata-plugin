// A worker that dies with an error when asked to end, for the tests of `startWorker`.
import { parentPort } from "node:worker_threads";
setInterval(() => {}, 1000);
parentPort!.on("message", () => { throw new Error("worker died while ending"); });
