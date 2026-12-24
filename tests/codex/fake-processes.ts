// Preloaded into a hook under test: the process lookups read the table in KATA_TEST_PROCESSES, so the hook records and judges no real process.
import { readFileSync } from "node:fs";
import { processes, type ProcessInfo } from "../../plugins/codex/core/node-host";

const { host, ns, parent, procs } = JSON.parse(readFileSync(process.env.KATA_TEST_PROCESSES!, "utf8")) as { host: string; ns: string; parent: number; procs: Record<number, ProcessInfo> };
Object.assign(processes, { platform: "linux", hostname: () => host, namespace: () => ns, parent: () => parent, table: () => (pid: number) => procs[pid], alive: (pid: number) => pid in procs });
