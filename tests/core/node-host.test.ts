import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ancestorNamed, processes, spawnDetached, statRow, type ProcessInfo } from "../../core/node-host";
import { assertIsolated } from "../support/isolation";

assertIsolated();

test.skipIf(process.platform !== "linux")("the Linux process table reads this process's own row and pid namespace", () => {
  const row = processes.table()(process.pid)!;
  expect(row.ppid).toBe(process.ppid);
  // `comm` is what the kernel names the main thread, cut to 15 bytes.
  expect(row.command).toBe(readFileSync(`/proc/${process.pid}/comm`, "utf8").trim());
  // Clock ticks since boot, so later than the start of the parent.
  expect(Number(row.start)).toBeGreaterThanOrEqual(Number(processes.table()(process.ppid)!.start));
  expect(row.ended).toBeUndefined();
  expect(processes.namespace()).toMatch(/^pid:\[\d+\]$/);
});

test("a stat line gives a command holding parentheses, and a zombie or dead state as ended", () => {
  const line = (state: string) => `57 (a) (b) ${state} 1 ${"0 ".repeat(17)}4242 0 0`;
  expect(statRow(line("S"))).toEqual({ command: "a) (b", ppid: 1, start: "4242" });
  expect([statRow(line("Z")).ended, statRow(line("X")).ended]).toEqual([true, true]);
});

/** Resolves once `file` exists: the watch is armed before the existence check, so a file created in between is not missed. */
function appears(dir: string, file: string): { found: Promise<void>; stop: () => void } {
  const name = path.basename(file);
  const ready = Promise.withResolvers<void>();
  const watcher = watch(dir, (_event, changed) => { if (changed === name && existsSync(file)) ready.resolve(); });
  if (existsSync(file)) ready.resolve();
  return { found: ready.promise, stop: () => watcher.close() };
}

// omp runs on Bun, pi on Node.
for (const runtime of ["node", "bun"] as const) test(`an events follower does not keep its ${runtime} host alive, and is stopped when the host exits`, async () => {
  const executable = runtime === "bun" ? process.execPath : Bun.which("node");
  if (!executable) throw new Error("This test needs `node` on PATH.");
  const dir = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "node-host-"));
  const marker = path.join(dir, "started"), bundle = path.join(dir, "node-host.mjs"), hostFile = path.join(dir, "host.mjs");
  const started = appears(dir, marker);
  // The follower is not this process's child, so no event tells of its end; it holds a connection to this server, which closes when the follower dies.
  const server = net.createServer();
  // Both listeners are attached when the follower connects: the host may exit and take the follower along before this test resumes from `started`, and a close missed that way is never reported again.
  const connected = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  server.once("connection", socket => {
    socket.on("error", () => {});
    socket.once("close", () => closed.resolve());
    connected.resolve();
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  let host: ReturnType<typeof spawn> | undefined;
  let exited: Promise<number | null> | undefined;
  try {
    const result = await Bun.build({ entrypoints: [path.resolve(import.meta.dir, "../../core/node-host.ts")], target: "node" });
    expect(result.success).toBe(true);
    writeFileSync(bundle, await result.outputs[0].text());
    const childScript = `const fs = require('node:fs'); require('node:net').connect(Number(process.argv[2]), '127.0.0.1', () => { fs.writeFileSync(process.argv[1] + '.tmp', ''); fs.renameSync(process.argv[1] + '.tmp', process.argv[1]); }); setTimeout(() => {}, 30000)`;
    writeFileSync(hostFile, `import { spawnEvents } from ${JSON.stringify(pathToFileURL(bundle).href)};
      import { existsSync } from 'node:fs';
      spawnEvents([process.execPath, '-e', ${JSON.stringify(childScript)}, ${JSON.stringify(marker)}, ${JSON.stringify(String(port))}], ${JSON.stringify(dir)});
      const wait = setInterval(() => { if (existsSync(${JSON.stringify(marker)})) clearInterval(wait); }, 10);`);
    host = spawn(executable, [hostFile], { detached: true, stdio: "ignore" });
    exited = new Promise<number | null>((resolve, reject) => { host!.once("error", reject); host!.once("exit", resolve); });
    exited.catch(() => {});
    // An exit before the marker means the follower can never write it or connect, so each wait below fails at once instead of waiting out the test's timeout; an exit after the marker is the expected one.
    const orExit = (name: string, wait: Promise<void>) => Promise.race([wait, exited!.then(
      code => { if (existsSync(marker)) return new Promise<never>(() => {}); throw new Error(`the host exited (${code}) before ${name}`); },
      error => { throw new Error(`the host failed before ${name}: ${error.message}`); },
    )]);
    // The host exits only after the follower has started (the marker), then must not wait for it, and takes it along.
    await orExit("the follower wrote its marker", started.found);
    await orExit("the follower connected", connected.promise);
    expect(await exited).toBe(0);
    await closed.promise;
  } finally {
    started.stop();
    server.close();
    if (host?.pid) { try { process.kill(-host.pid, "SIGKILL"); } catch (error: any) { if (error.code !== "ESRCH") throw error; } }
    if (exited) await exited.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);

test("a guarded detached end reads an issue whose show prints megabytes of comments, and runs", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "guarded-")), marker = path.join(dir, "ran"), shown = path.join(dir, "show.json"), file = path.join(dir, "kata");
  const ran = appears(dir, marker);
  try {
    writeFileSync(shown, JSON.stringify({ issue: { owner: "lead", metadata: {} }, comments: [{ body: "x".repeat(3 * 1024 * 1024) }] }));
    writeFileSync(file, `#!/bin/sh\nif [ "$1" = show ]; then cat "${shown}"; else touch "${marker}"; fi\n`);
    chmodSync(file, 0o755);
    spawnDetached(file, ["agent-hook", "attention-native", "end"], { cwd: dir, guard: { show: ["show", "proj#a1"], owner: "lead", teammates: [""] } });
    await ran.found;
  } finally { ran.stop(); rmSync(dir, { recursive: true, force: true }); }
});

test("the host process is the nearest ancestor with the host's command, through a shell, and no other process", () => {
  const rows: Record<number, ProcessInfo> = { 10: { ppid: 1, command: "codex", start: "7" }, 20: { ppid: 10, command: "sh" }, 30: { ppid: 1, command: "bash" }, 40: { ppid: 30, command: "sh" } };
  const table = (pid: number) => rows[pid];
  expect(ancestorNamed("codex", 10, table)).toEqual({ pid: 10, start: "7" });
  expect(ancestorNamed("codex", 20, table)).toEqual({ pid: 10, start: "7" });
  expect(ancestorNamed("codex", 40, table)).toBeUndefined();
  expect(ancestorNamed("codex", 99, table)).toBeUndefined();
  expect(ancestorNamed("codex", 20, table, 1)).toBeUndefined();
});
