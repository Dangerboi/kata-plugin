import { readFileSync } from "node:fs";
import path from "node:path";

// Codex's own hook payloads as recorded from Codex 0.174.0 (see tests/codex/fixtures/README.md). A test overrides only what
// names its own session: session_id, cwd, agent_id and transcript_path, plus the tool input or reply it is about.
const DIR = path.join(import.meta.dir, "fixtures");
const VERSION = "0.174.0";

const fixturePath = (name: string) => path.join(DIR, VERSION, name);
export const schemaOf = (name: string): Record<string, any> => JSON.parse(readFileSync(path.join(DIR, "schema", name), "utf8"));

export function payload(name: string, over: Record<string, unknown> = {}): Record<string, any> {
  return { ...JSON.parse(readFileSync(fixturePath(name), "utf8")), ...over };
}

// The first line of a delegate's rollout, bound to the agent path the test names, and to the child and lead ids when it names them.
export function rolloutLine(agentPath: string, ids: { id?: string; parent?: string } = {}): string {
  const line = JSON.parse(readFileSync(fixturePath("child-rollout.jsonl"), "utf8").split("\n")[0]!);
  const spawn = line.payload.source.subagent.thread_spawn;
  spawn.agent_path = agentPath;
  line.payload.agent_path = agentPath;
  if (ids.id) line.payload.id = ids.id;
  if (ids.parent) line.payload.parent_thread_id = spawn.parent_thread_id = ids.parent;
  return JSON.stringify(line);
}
