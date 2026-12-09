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

// The project layers' `.codex/config.toml` for a session in `cwd`, outermost first, and the project root they belong to: the folder that holds `.git`, or `cwd` outside a repository.
function projectLayers(cwd: string): { root: string; files: string[] } {
  const folders: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    folders.push(dir);
    if (existsSync(path.join(dir, ".git"))) return { root: dir, files: folders.reverse().map(folder => path.join(folder, ".codex", "config.toml")) };
    if (path.dirname(dir) === dir) { const here = path.resolve(cwd); return { root: here, files: [path.join(here, ".codex", "config.toml")] }; }
  }
}

// The projects the user's config marks trusted: `[projects."<path>"]` with `trust_level = "trusted"` (also the dotted and inline spellings), by path; "untrusted" wins.
export function trustedProjects(text: string): Set<string> {
  const level = new Map<string, string>();
  const quoted = '(?:"([^"]+)"|\'([^\']+)\')';
  let table: string | undefined, inProjects = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = new RegExp(`^\\[\\s*projects\\s*\\.\\s*${quoted}\\s*\\]`).exec(line);
    if (header) { table = header[1] ?? header[2]; inProjects = false; continue; }
    if (line.startsWith("[")) { table = undefined; inProjects = /^\[\s*projects\s*\]/.test(line); continue; }
    const set = (folder: string | undefined, value: string | undefined) => { if (folder && value) level.set(folder, value); };
    if (table !== undefined) { set(table, /^trust_level\s*=\s*["']([a-z_]+)["']/.exec(line)?.[1]); continue; }
    const dotted = new RegExp(`^(?:projects\\s*\\.\\s*)?${quoted}\\s*\\.\\s*trust_level\\s*=\\s*["']([a-z_]+)["']`).exec(line);
    if (dotted && (inProjects || line.startsWith("projects"))) { set(dotted[1] ?? dotted[2], dotted[3]); continue; }
    const inline = new RegExp(`^(?:projects\\s*\\.\\s*)?${quoted}\\s*=\\s*\\{[^}]*\\btrust_level\\s*=\\s*["']([a-z_]+)["']`).exec(line);
    if (inline && (inProjects || line.startsWith("projects"))) set(inline[1] ?? inline[2], inline[3]);
  }
  return new Set([...level].filter(([, value]) => value === "trusted").map(([key]) => path.resolve(key)));
}

// Codex loads a project's `.codex/` layers only for a project the user trusts: its root, or a folder above it, is marked trusted in the user's config.
const trusts = (trusted: Set<string>, root: string): boolean => [...trusted].some(folder => root === folder || root.startsWith(folder.endsWith(path.sep) ? folder : folder + path.sep));

export type UpdatePlanReading = { enabled: UpdatePlan; file: string };

// Whether update_plan is enabled for a session in `cwd`, and the file that decided it (or that could not be read; the user's config when nothing sets it, since that is where to
// set it). The layers are the user's config, then the project layers of a trusted project from the repository root down to `cwd`; the nearest one that sets `enabled` wins, so
// a project's `enabled = false` beats the user's `true`. A layer that cannot be read, or that sets it somewhere a line scan does not follow (a profile), makes the answer unknown
// unless a nearer layer decides; a `-c` on the command line is beyond this and the notice says so.
export async function updatePlanEnabled(env: NodeJS.ProcessEnv = process.env, cwd?: string): Promise<UpdatePlanReading> {
  const user = configPath(env);
  let userText: string | undefined, result: UpdatePlanReading = { enabled: "no", file: user };
  const apply = (setting: Setting, file: string) => {
    if (setting === "true") result = { enabled: "yes", file };
    else if (setting === "false") result = { enabled: "no", file };
    else if (setting === "unknown") result = { enabled: "unknown", file };
  };
  try { userText = await readFile(user, "utf8"); apply(scanSetting(userText), user); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") apply("unknown", user); }
  if (!cwd) return result;
  const { root, files } = projectLayers(cwd);
  if (!trusts(trustedProjects(userText ?? ""), root)) return result;
  for (const file of files) {
    try { apply(scanSetting(await readFile(file, "utf8")), file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") apply("unknown", file); }
  }
  return result;
}
