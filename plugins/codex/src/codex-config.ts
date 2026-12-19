import { lstat, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type UpdatePlan = "yes" | "no" | "unknown";

export const codexHome = (env: NodeJS.ProcessEnv = process.env) => env.CODEX_HOME || path.join(env.HOME || os.homedir(), ".codex");
const configPath = (env: NodeJS.ProcessEnv = process.env) => path.join(codexHome(env), "config.toml");

// A TOML header's table name with its quotes and spaces dropped: `tools . "update_plan"` is `tools.update_plan`.
const tableOf = (header: string) => header.replace(/["'\s]/g, "");
// A table header line: a key path (bare, "quoted" or 'quoted' keys joined by dots) in one or two brackets, then at most a comment.
const KEY = `(?:[A-Za-z0-9_-]+|"[^"]*"|'[^']*')`;
const HEADER = new RegExp(`^\\[\\[?\\s*(${KEY}(?:\\s*\\.\\s*${KEY})*)\\s*\\]\\]?\\s*(?:#.*)?$`);
// What is still open at the end of a line: a multiline string's delimiter, and how many brackets deep a value is (a multiline array).
type Open = { string?: '"""' | "'''"; depth: number };
// Steps `open` over `line`. Single-line strings and comments are stepped over so their quotes and brackets do not count.
function scanLine(line: string, open: Open): void {
  for (let i = 0; i < line.length;) {
    if (open.string) {
      if (open.string === '"""' && line[i] === "\\") i += 2;
      else if (line.startsWith(open.string, i)) {
        // Up to two quotes may end the string's content right before its delimiter: the run's last three quotes close it.
        let run = 3;
        while (run < 5 && line[i + run] === open.string[0]) run++;
        open.string = undefined;
        i += run;
      }
      else i++;
      continue;
    }
    const c = line[i];
    if (c === "#") break;
    if (line.startsWith('"""', i) || line.startsWith("'''", i)) { open.string = line.slice(i, i + 3) as '"""' | "'''"; i += 3; }
    else if (c === '"' || c === "'") {
      for (i++; i < line.length && line[i] !== c; i++) if (c === '"' && line[i] === "\\") i++;
      i++;
    } else {
      if (c === "[") open.depth++;
      else if (c === "]" && open.depth > 0) open.depth--;
      i++;
    }
  }
}
// The lines of a TOML text outside multiline strings and arrays: a line that opens one is kept (its key and value start are real), its other lines are dropped.
function* settingLines(text: string): Generator<string> {
  const open: Open = { depth: 0 };
  for (const raw of text.split(/\r?\n/)) {
    const inside = open.string !== undefined || open.depth > 0;
    scanLine(raw, open);
    if (!inside) yield raw;
  }
}
const flag = (text: string) => /^\s*(true|false)\b/.exec(text)?.[1];

// Whether `[tools.update_plan] enabled = true` is set in Codex's config.toml text. Only a line scan, so it never edits or fully parses TOML:
// the table form, the dotted form (`tools.update_plan.enabled`, or `update_plan.enabled` inside `[tools]`) and the inline form
// (`update_plan = { enabled = true }`) are read. Another place that names update_plan (a profile) leaves a "no" as "unknown", since the profile may turn it on.
export type Setting = "true" | "false" | "unknown" | "unset";
function scanSetting(text: string): Setting {
  let table = "", found: boolean | undefined, elsewhere = false;
  for (const raw of settingLines(text)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = HEADER.exec(line);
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

const exists = (file: string) => stat(file).then(() => true, () => false);

// The nearest checkout above `cwd` (itself included): the nearest folder holding `.git`, except a `.git` folder without a `HEAD` (that is no repository), and the folders walked on the way, `cwd` first.
async function walkUp(cwd: string): Promise<{ checkout?: string; walked: string[] }> {
  const walked: string[] = [];
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    walked.push(dir);
    const dotGit = await stat(path.join(dir, ".git")).catch(() => undefined);
    if (dotGit && (!dotGit.isDirectory() || await exists(path.join(dir, ".git", "HEAD")))) return { checkout: dir, walked };
    if (path.dirname(dir) === dir) return { walked };
  }
}

// The project root Codex's layers run down from, and the folders from there down to `cwd`, outermost first; `cwd` alone when there is no checkout.
// (Codex's `project_root_markers` setting is not read: only the default `.git`.)
async function projectFolders(cwd: string): Promise<{ root: string; folders: string[] }> {
  const { checkout, walked } = await walkUp(cwd);
  return checkout ? { root: checkout, folders: walked.reverse() } : { root: path.resolve(cwd), folders: [path.resolve(cwd)] };
}

const realPath = (folder: string) => realpath(folder).catch(() => folder);
// The spellings Codex looks a folder up by: its canonical path, then the path as written.
async function keysOf(folder: string): Promise<string[]> { const real = await realPath(folder); return real === folder ? [real] : [real, folder]; }
// A small regular file that is not a link, as Codex reads its git metadata.
const metadataFile = async (file: string): Promise<string | undefined> => {
  const info = await lstat(file).catch(() => undefined);
  return info?.isFile() && info.size <= 64 * 1024 ? readFile(file, "utf8").catch(() => undefined) : undefined;
};
// The folder a `.git` file points to (`gitdir: <path>` at the start of the file, relative to the file's folder), when it is a folder: a link is refused for a worktree's own pointer,
// and followed (Codex canonicalizes it) for the main checkout's.
async function gitdirOf(dotGitFile: string, followLink = false): Promise<string | undefined> {
  const target = /^gitdir:\s*([^\r\n]+)/.exec((await metadataFile(dotGitFile))?.trim() ?? "")?.[1]?.trim();
  if (!target) return undefined;
  const folder = path.resolve(path.dirname(dotGitFile), target);
  return (await (followLink ? stat : lstat)(folder).catch(() => undefined))?.isDirectory() ? folder : undefined;
}

// The root of the main repository for a session in `cwd`, as Codex resolves it for trust: the nearest checkout (a `.git` file, or a `.git` folder holding a `HEAD`) is its own root when
// its `.git` is a folder; when it is a file, the checkout must be a linked worktree: the file names a `worktrees/<name>` folder of the main git folder, whose `gitdir` points back at this
// checkout and whose `commondir` is that git folder, and the main checkout's own `.git` (a folder, or a file naming that git folder, as `--separate-git-dir` makes) must be it.
// Undefined when it cannot be proven.
async function repositoryRoot(cwd: string): Promise<string | undefined> {
  const { checkout } = await walkUp(cwd);
  if (!checkout) return undefined;
  const dotGit = path.join(checkout, ".git"), info = await stat(dotGit).catch(() => undefined);
  if (!info) return undefined;
  if (info.isDirectory()) return checkout;
  const gitDir = await gitdirOf(dotGit);
  if (!gitDir) return undefined;
  const canonical = await realPath(gitDir);
  if (path.basename(path.dirname(canonical)) !== "worktrees") return undefined;
  const commonDir = path.dirname(path.dirname(canonical));
  const back = (await metadataFile(path.join(canonical, "gitdir")))?.trim(), common = (await metadataFile(path.join(canonical, "commondir")))?.trim();
  if (!back || !common || path.basename(back) !== ".git") return undefined;
  if (await realPath(path.dirname(path.resolve(canonical, back))) !== await realPath(checkout)) return undefined;
  if (await realPath(path.resolve(canonical, common)) !== commonDir) return undefined;
  const main = path.dirname(path.dirname(path.dirname(gitDir)));
  const mainDotGit = path.join(main, ".git"), mainInfo = await stat(mainDotGit).catch(() => undefined);
  const mainGitDir = mainInfo?.isDirectory() ? mainDotGit : mainInfo ? await gitdirOf(mainDotGit, true) : undefined;
  return mainGitDir && await realPath(mainGitDir) === commonDir ? main : undefined;
}

// What the user's config says of each project, by the path as written: `[projects."<path>"]` with `trust_level` (also the dotted and inline spellings). A later entry for
// the same path replaces an earlier one. Only the exact path counts.
function projectTrust(text: string): Map<string, string> {
  const level = new Map<string, string>();
  const quoted = '(?:"([^"]+)"|\'([^\']+)\')';
  let table: string | undefined, inProjects = false;
  for (const raw of settingLines(text)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const header = new RegExp(`^\\[\\s*projects\\s*\\.\\s*${quoted}\\s*\\]\\s*(?:#.*)?$`).exec(line);
    if (header) { table = header[1] ?? header[2]; inProjects = false; continue; }
    if (HEADER.test(line)) { table = undefined; inProjects = /^\[\s*projects\s*\]/.test(line); continue; }
    const set = (folder: string | undefined, value: string | undefined) => { if (folder && value) level.set(folder, value); };
    if (table !== undefined) { set(table, /^trust_level\s*=\s*["']([a-z_]+)["']/.exec(line)?.[1]); continue; }
    const dotted = new RegExp(`^(?:projects\\s*\\.\\s*)?${quoted}\\s*\\.\\s*trust_level\\s*=\\s*["']([a-z_]+)["']`).exec(line);
    if (dotted && (inProjects || line.startsWith("projects"))) { set(dotted[1] ?? dotted[2], dotted[3]); continue; }
    const inline = new RegExp(`^(?:projects\\s*\\.\\s*)?${quoted}\\s*=\\s*\\{[^}]*\\btrust_level\\s*=\\s*["']([a-z_]+)["']`).exec(line);
    if (inline && (inProjects || line.startsWith("projects"))) set(inline[1] ?? inline[2], inline[3]);
  }
  return level;
}

type UpdatePlanReading = { enabled: UpdatePlan; file: string };

// Whether update_plan is enabled for a session in `cwd`, and the file that decided it (or that could not be read; the user's config when nothing sets it, since that is where to
// set it). The layers are the user's config, then the `.codex/config.toml` of each folder from the project root down to `cwd` that Codex trusts; the nearest layer that sets
// `enabled` wins, so a project's `enabled = false` beats the user's `true`. Codex decides trust per layer, by exact paths only: the first of the layer's own folder, the project
// root and the main repository's root (a linked worktree's) that the user's config has an entry for decides, and anything but `trusted` skips the layer. A layer that cannot be read,
// or that sets it somewhere a line scan does not follow (a profile), makes the answer unknown unless a nearer layer decides; a `-c` on the command line is beyond this and the notice says so.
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
  const trust = projectTrust(userText ?? ""), { root, folders } = await projectFolders(cwd);
  const shared = [...await keysOf(root), ...await keysOf(await repositoryRoot(cwd) ?? root)];
  const home = await realPath(codexHome(env));
  for (const folder of folders) {
    const layer = path.join(folder, ".codex");
    if (!(await stat(layer).then(info => info.isDirectory(), () => false)) || await realPath(layer) === home) continue;
    const decided = [...await keysOf(folder), ...shared].find(key => trust.has(key));
    if (decided === undefined || trust.get(decided) !== "trusted") continue;
    const file = path.join(layer, "config.toml");
    try { apply(scanSetting(await readFile(file, "utf8")), file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") apply("unknown", file); }
  }
  return result;
}
