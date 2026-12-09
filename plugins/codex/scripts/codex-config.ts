import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type UpdatePlan = "yes" | "no" | "unknown";

export const codexHome = (env: NodeJS.ProcessEnv = process.env) => env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex");
export const configPath = (env: NodeJS.ProcessEnv = process.env) => path.join(codexHome(env), "config.toml");

// A TOML header's table name with its quotes and spaces dropped: `tools . "update_plan"` is `tools.update_plan`.
const tableOf = (header: string) => header.replace(/["'\s]/g, "");
const flag = (text: string) => /^\s*(true|false)\b/.exec(text)?.[1];

// Whether `[tools.update_plan] enabled = true` is set in Codex's config.toml text. Only a line scan, so it never edits or fully parses TOML:
// the table form, the dotted form (`tools.update_plan.enabled`, or `update_plan.enabled` inside `[tools]`) and the inline form
// (`update_plan = { enabled = true }`) are read. Another place that names update_plan (a profile) leaves a "no" as "unknown", since the profile may turn it on.
type Setting = "true" | "false" | "unknown" | "unset";
export function scanSetting(text: string): Setting {
  let table = "", found: boolean | undefined, elsewhere = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = /^\[\[?([^\]]+)\]\]?/.exec(line);
    if (header) {
      table = tableOf(header[1]!);
      if (table !== "tools.update_plan" && table.includes("update_plan")) elsewhere = true;
      continue;
    }
    const assign = /^([A-Za-z0-9_."'\s-]+?)\s*=\s*(.*)$/.exec(line);
    if (!assign) continue;
    const key = tableOf(assign[1]!), value = assign[2]!;
    const full = table ? `${table}.${key}` : key;
    if (full === "tools.update_plan.enabled") { found = flag(value) === "true"; continue; }
    if (full === "tools.update_plan" || full === "tools") {
      const inline = /update_plan\s*=\s*\{[^}]*\benabled\s*=\s*(true|false)\b/.exec(value) ?? (full === "tools.update_plan" ? /\benabled\s*=\s*(true|false)\b/.exec(value) : null);
      if (inline) { found = inline[1] === "true"; continue; }
    }
    if (full.includes("update_plan") || value.includes("update_plan")) elsewhere = true;
  }
  if (found === true) return "true";
  if (elsewhere) return "unknown";
  return found === false ? "false" : "unset";
}

export function scanUpdatePlan(text: string): UpdatePlan {
  const setting = scanSetting(text);
  return setting === "true" ? "yes" : setting === "unknown" ? "unknown" : "no";
}

// The config.toml files Codex reads for a session in `cwd`: the user's, then the project layers' `.codex/config.toml` from the project root (the folder
// that holds `.git`) down to `cwd`, or `cwd` alone outside a repository.
function projectConfigs(cwd: string): string[] {
  const folders: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    folders.push(dir);
    if (existsSync(path.join(dir, ".git"))) return folders.reverse().map(folder => path.join(folder, ".codex", "config.toml"));
    if (path.dirname(dir) === dir) return [path.join(path.resolve(cwd), ".codex", "config.toml")];
  }
}

// Whether update_plan is enabled for a session in `cwd`. The layers are read from the user's config, then each project layer from the repository root down to `cwd`,
// and the nearest one that sets `enabled` wins, so a project's `enabled = false` beats the user's `true`. A layer that cannot be read, or that sets it somewhere a line
// scan does not follow (a profile), makes the answer unknown unless a nearer layer decides; a `-c` on the command line is beyond this and the notice says so.
export async function updatePlanEnabled(env: NodeJS.ProcessEnv = process.env, cwd?: string): Promise<UpdatePlan> {
  let result: UpdatePlan = "no";
  for (const file of [configPath(env), ...cwd ? projectConfigs(cwd) : []]) {
    let setting: Setting;
    try { setting = scanSetting(await readFile(file, "utf8")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; setting = "unknown"; }
    if (setting === "true") result = "yes";
    else if (setting === "false") result = "no";
    else if (setting === "unknown") result = "unknown";
  }
  return result;
}
