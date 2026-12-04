import { spawnSync } from "node:child_process";
import { hookText, readAgentHook } from "../core/agent-hook";
import { PLUGIN_VERSION } from "../version";

const read = async (args: string[]) => {
  const result = spawnSync(process.env.KATA_EXECUTABLE || "kata", args, { cwd: process.cwd(), encoding: "utf8", timeout: 5_000, env: process.env });
  if (result.status !== 0) throw new Error(result.stderr || `kata exited with status ${result.status}`);
  return result.stdout || "";
};

export async function status(): Promise<string> {
  const hook = await readAgentHook(read, "codex");
  return [`plugin ${PLUGIN_VERSION}`, `kata hook ${hookText(hook, "codex")}`].join("\n");
}

if (import.meta.main) {
  try { process.stdout.write(`${await status()}\n`); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
}
