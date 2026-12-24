import { spawnSync } from "node:child_process";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { hookText, readAgentHooks, supplierText, type AgentHook } from "../core/agent-hook";
import { createOwed, type Owed } from "../core/file-session";
import { envelopeOf, MINIMUM_VERSION, meetsMinimum } from "../core/kata-cli";
import { expandHome } from "../core/kata-toml";
import { nodePlatform } from "../core/node-host";
import { savedSnapshot } from "../core/saved-state";
import { fixFor } from "../core/session-status";
import { executableSettingOf } from "../core/settings";
import { PLUGIN_VERSION } from "../core/version";
import { END_ATTEMPTS, END_KEEP_MS, manualEnd, owedEnds, pendingNotices } from "./attention-record";
import { codexHome, updatePlanEnabled } from "./codex-config";
import { dataRoot, lastHook, sessionStore, settings } from "./codex-runtime";

const read = async (args: string[]) => {
  const result = spawnSync(settings.executable, args, { cwd: process.cwd(), encoding: "utf8", timeout: 5_000, env: process.env });
  if (result.error) throw new Error((result.error as NodeJS.ErrnoException).code === "ENOENT"
    ? `${settings.executable} was not found. ${fixFor("notRun", executableSettingOf(settings.host))}`
    : `kata could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(envelopeOf(result)?.message || result.stderr.trim() || `kata exited with status ${result.status}`);
  return result.stdout || "";
};

const BUN_MINIMUM = [1, 4];
const bunOk = (version: string) => { const [major = 0, minor = 0] = version.split(".").map(Number); return major > BUN_MINIMUM[0]! || (major === BUN_MINIMUM[0] && minor >= BUN_MINIMUM[1]!); };
const age = (ms: number) => ms < 90_000 ? `${Math.max(0, Math.round(ms / 1000))} s` : ms < 90 * 60_000 ? `${Math.round(ms / 60_000)} min` : ms < 36 * 3600_000 ? `${Math.round(ms / 3600_000)} h` : `${Math.round(ms / 86400_000)} days`;
const row = (name: string, value: string) => `${name.padEnd(15)} ${value}`;

// Where Codex keeps this plugin's data: `$CODEX_HOME/plugins/data/kata-codex-<marketplace>`. The newest such folder wins.
async function installedData(): Promise<string | undefined> {
  const base = path.join(codexHome(), "plugins", "data");
  try {
    const found = await Promise.all((await readdir(base)).filter(name => name.startsWith("kata-codex-")).map(async name => ({ dir: path.join(base, name), at: (await stat(path.join(base, name))).mtimeMs })));
    return found.sort((a, b) => b.at - a.at)[0]?.dir;
  } catch { return undefined; }
}

// The plugin's data folder when run by hand: `--data <dir>`, else `PLUGIN_DATA`, else the folder Codex made for it, else the hook's own default.
async function resolveDataRoot(args: string[]): Promise<string> {
  const flag = args.indexOf("--data");
  const chosen = flag >= 0 && args[flag + 1] ? path.resolve(args[flag + 1]!) : undefined;
  return chosen ?? (process.env.PLUGIN_DATA ? dataRoot() : await installedData() ?? dataRoot());
}

// The newest readable saved session of this folder: its undelivered warnings, and whether its plan is local and waits to replay into Kata.
// A file that can't be read or parsed is skipped and named, never quoted; one that vanished during the scan is skipped without a word.
const gone = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
async function sessionRows(root: string): Promise<string[]> {
  const folder = path.join(root, "session");
  let names: string[];
  try { names = (await readdir(folder)).filter(name => name.endsWith(".json")); } catch { return []; }
  const broken: string[] = [];
  const stamped = (await Promise.all(names.map(async name => {
    const file = path.join(folder, name);
    try { return { name, file, at: (await stat(file)).mtimeMs }; } catch (error) { if (!gone(error)) broken.push(name); return undefined; }
  }))).filter(found => found !== undefined);
  const rows: string[] = [];
  for (const { name, file } of stamped.sort((a, b) => b.at - a.at)) {
    let state: { entries?: readonly unknown[]; owed?: readonly Owed[] };
    try { state = JSON.parse(await readFile(file, "utf8")); } catch (error) { if (!gone(error)) broken.push(name); continue; }
    let plan: NonNullable<ReturnType<typeof savedSnapshot>>["plan"] | undefined;
    let waiting: string[];
    try {
      plan = savedSnapshot(state.entries, settings.host)?.plan;
      if (!plan || path.resolve(String(plan.workspace ?? "")) !== path.resolve(process.cwd())) continue;
      waiting = createOwed(state.owed).due().messages;
    } catch { broken.push(name); continue; }
    rows.push(row("warnings", waiting.length ? `${waiting.length} undelivered: ${waiting.join(" | ")}` : "none"), ...(plan.local ? [row("local plan", "waiting to replay into Kata")] : []));
    break;
  }
  if (broken.length) rows.push(row("unreadable", `${broken.length} session file${broken.length === 1 ? "" : "s"} could not be read: ${broken.sort().join(", ")}`));
  return rows;
}

async function kataRow(): Promise<string> {
  try {
    const version = JSON.parse(await read(["version", "--json"]))?.version;
    if (typeof version !== "string") return row("kata", "unknown — kata version names no release");
    const meets = meetsMinimum(version);
    const setting = executableSettingOf(settings.host);
    return row("kata", meets === false ? `${version} — below the minimum ${MINIMUM_VERSION}. ${fixFor("below", setting)}` : meets === undefined ? `${version} — not a release. ${fixFor("unproven", setting)}` : version);
  } catch (error) { return row("kata", `unknown — ${(error instanceof Error ? error.message : String(error)).trim().split("\n")[0]}`); }
}

// The session attention ends the plugin still owes Kata (an end that failed or was cut off), whichever folder their session ran in, each with the command that ends it by hand.
async function endRows(root: string): Promise<string[]> {
  const ends = (await owedEnds(root)).map(({ session, entry, idleMs }) => {
    if (idleMs !== undefined) return row("pending end", `${entry.ref} (session ${session}, no hook for ${age(idleMs)}) — taken as ended, and ended by a lead SessionStart (at most five records and two Kata calls per sweep, as the hook's time allows); to end it now: ${manualEnd(entry, session, settings.host)}`);
    const last = entry.ending!.attempts >= END_ATTEMPTS || Date.now() - entry.ending!.at > END_KEEP_MS;
    return row("pending end", `${entry.ref} (session ${session}, ${entry.ending!.attempts} of ${END_ATTEMPTS} attempts, session ended ${age(Date.now() - entry.ending!.at)} ago) — ${last ? "dropped at the next lead SessionStart" : "retried at a later SessionStart"}; to end it now: ${manualEnd(entry, session, settings.host)}`);
  });
  const notices = (await pendingNotices(root)).map(({ text }) => row("attention notice", `${text.replace(/\s+/g, " ")} (told at the next lead SessionStart)`));
  return [...ends, ...notices];
}

// The file whose text replaces the contract the plugin supplies; a relative one is read from the session folder.
async function contractSourceRow(): Promise<string> {
  const value = process.env.KATA_CONTRACT_SOURCE?.trim();
  if (!value) return row("contract source", "built-in");
  const source = expandHome(nodePlatform, value);
  const found = await realpath(path.resolve(process.cwd(), source)).then(() => true, () => false);
  return row("contract source", `${source} (KATA_CONTRACT_SOURCE)${found ? "" : " — not found, built-in used"}`);
}

const hookRow = (name: string, hook: AgentHook | undefined) => row(name, hook ? hookText(hook, settings.host) : "unknown");

export async function status(args: string[] = []): Promise<string> {
  const root = await resolveDataRoot(args);
  const hooks = await readAgentHooks(read, settings.host);
  const plan = await updatePlanEnabled(process.env, process.cwd());
  const bun = process.versions.bun;
  const last = await lastHook(root);
  const { warnings } = settings.report();
  return [
    `kata-codex ${PLUGIN_VERSION}`,
    row("bun", bun ? (bunOk(bun) ? bun : `${bun} — Bun 1.4 or later is required: install it from https://bun.sh`) : "not running under Bun — run this with Bun 1.4 or later"),
    await kataRow(),
    // With KATA_CODEX_CONTRACT on, the rows name who supplies each feature; the inbox is always the plugin's.
    ...settings.on("contract")
      ? [row("contract", supplierText(hooks.contract, "contract", settings.host)), row("attention", supplierText(hooks.attention, "attention", settings.host)), row("inbox", "plugin"), await contractSourceRow()]
      : [hookRow("contract hook", hooks.contract), hookRow("attention hook", hooks.attention)],
    row("update_plan", plan.enabled === "yes" ? `yes (${plan.file})` : plan.enabled === "no" ? `no — set [tools.update_plan] enabled = true in ${plan.file} and restart Codex` : `unknown — ${plan.file} can't be read, or a profile or -c may set it`),
    row("state", `${root} (${(await sessionStore(root).sessions()).length} session files)`),
    ...await sessionRows(root),
    ...await endRows(root),
    ...warnings.length ? [row("settings", warnings.join(" · "))] : [],
    row("last hook", last ? `${last.event} ${age(Date.now() - last.at)} ago` : "hooks never ran — trust them in /hooks and check that bun is on PATH"),
  ].join("\n");
}

if (import.meta.main) {
  try { process.stdout.write(`${await status(process.argv.slice(2))}\n`); }
  catch (error) { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; }
}
