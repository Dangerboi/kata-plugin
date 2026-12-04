export interface DshSettings {
  executable: string;
  defaultProject?: string;
  author?: string;
  teammate?: string;
  ref?: string;
  refGuard: boolean;
  contract: boolean;
  liveInbox: boolean;
  allowParallelInProgress: boolean;
  debugFile?: string;
}
const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim() : undefined;
const bool = (v: unknown, fallback: boolean) => v === undefined ? fallback : !["0", "false", "off", "no"].includes(String(v).trim().toLowerCase());
export function resolveSettings(options: Record<string, unknown> = {}, env: Record<string, string | undefined> = process.env): DshSettings {
  const get = (key: string, variable: string) => text(options[key]) ?? text(env[variable]);
  return {
    executable: get("executable", "KATA_DSH_EXECUTABLE") ?? "kata",
    defaultProject: get("defaultProject", "KATA_DEFAULT_PROJECT"),
    author: get("author", "KATA_AUTHOR"), teammate: get("teammate", "KATA_TEAMMATE"), ref: get("ref", "KATA_REF"),
    refGuard: bool(options.refGuard ?? env.KATA_REF_GUARD, true), contract: bool(options.contract, true),
    liveInbox: bool(options.liveInbox ?? env.KATA_DSH_LIVE_INBOX, true), debugFile: get("debugFile", "KATA_DSH_DEBUG"),
    allowParallelInProgress: bool(options.allowParallelInProgress ?? env.KATA_DSH_ALLOW_PARALLEL, true),
  };
}
