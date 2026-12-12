import { expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { assertIsolated } from "../support/isolation";

assertIsolated();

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
  let host: ReturnType<typeof spawn> | undefined;
  let exited: Promise<number | null> | undefined;
  try {
    const result = await Bun.build({ entrypoints: [path.resolve(import.meta.dir, "../../core/node-host.ts")], target: "node" });
    expect(result.success).toBe(true);
    writeFileSync(bundle, await result.outputs[0].text());
    const childScript = `const fs = require('node:fs'); fs.writeFileSync(process.argv[1] + '.tmp', String(process.pid)); fs.renameSync(process.argv[1] + '.tmp', process.argv[1]); setTimeout(() => {}, 30000)`;
    writeFileSync(hostFile, `import { spawnEvents } from ${JSON.stringify(pathToFileURL(bundle).href)};
      import { existsSync } from 'node:fs';
      spawnEvents([process.execPath, '-e', ${JSON.stringify(childScript)}, ${JSON.stringify(marker)}], ${JSON.stringify(dir)});
      const wait = setInterval(() => { if (existsSync(${JSON.stringify(marker)})) clearInterval(wait); }, 10);`);
    host = spawn(executable, [hostFile], { detached: true, stdio: "ignore" });
    exited = new Promise<number | null>((resolve, reject) => { host!.once("error", reject); host!.once("exit", resolve); });
    // The host exits only after the follower has started (the marker), then must not wait for it, and takes it along.
    await started.found;
    const childPid = Number(readFileSync(marker, "utf8"));
    expect(childPid).toBeGreaterThan(0);
    expect(await exited).toBe(0);
    // The follower is not this process's child, so no event tells of its end: poll for it, for up to 2 s.
    const gone = async () => { for (let i = 0; i < 200; i++) { try { process.kill(childPid, 0); } catch (error: any) { if (error.code === "ESRCH") return true; throw error; } await Bun.sleep(10); } return false; };
    expect(await gone()).toBe(true);
  } finally {
    started.stop();
    if (host?.pid) { try { process.kill(-host.pid, "SIGKILL"); } catch (error: any) { if (error.code !== "ESRCH") throw error; } }
    if (exited) await exited.catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}, 15000);
