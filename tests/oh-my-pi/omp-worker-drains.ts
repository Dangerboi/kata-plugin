// A worker that says 'ended' when asked to end and keeps running, for the tests of `startWorker`.
import { parentPort } from "node:worker_threads";
setInterval(() => {}, 1000);
parentPort!.on("message", message => { if (message === "end") parentPort!.postMessage("ended"); });
