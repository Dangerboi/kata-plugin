import { beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createKataCore } from "../../core/kata-core";
import type { Job } from "../../core/kata-cli";
import type { TodoResult } from "../../core/core-api";
import { NO_JOB } from "../../core/kata-cli";
import { nodePlatform } from "../../core/node-host";
import { delegateKeys, repoLabel } from "../../core/model";
import { shellRef } from "../../core/refs";
import { snapshotEntry } from "../../core/saved-state";
import { EVIDENCE, finishes, isolatedKata, later, memoryDelegateStore, MESSAGE as message, planOf, planParent, realKata, retryNote } from "../support/kata-fixture";
import { daemonUnavailable, federationOffline, internalFailure, notInitialized, notInitializedBound, notInitializedNoData, notInitializedProject, siblingThrottle } from "../support/kata-errors";
import { testSettings } from "../support/core-settings";
import { testKataMeets } from "../support/kata-version";
const OMP = delegateKeys("omp");
const { binary, scratch: root, cwd, env, run, text, kata, show, issue, closesOf, deleteIssue, sessionParents } = realKata({ prefix: "reliability", author: "actor-a", project: "reliability-test" });
const outside = path.join(root, "outside"), localProject = path.join(root, "local-project");
mkdirSync(outside); mkdirSync(localProject);
const issueOf = async (ref: string) => (await show(ref)).issue;
let seq = 0;
function app(options: any = {}) {
  const entries: any[] = options.entries || [], calls: string[][] = [], contexts: any[] = [];
  const id = options.sid || `reliability-${++seq}`;
  const ctx = { cwd: options.cwd || cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } };
  const core = createKataCore({ platform: nodePlatform, contextTimers: ctx => ctx.setTimeout ? { setTimer: ctx.setTimeout, clearTimer: ctx.clearTimer } : undefined, appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    exec: async (_file, args, opts) => { calls.push(args); contexts.push(opts.ctx); return await options.before?.(args) ?? run(args, opts.cwd); }, delegateStore: memoryDelegateStore(), isMain: options.isMain,
  }, { settings: testSettings(binary, { KATA_REF: options.ref }) });
  return { core, calls, contexts, entries, ctx, call: (p: any, job: Job = NO_JOB) => core.todo.apply(ctx, p.op, p, { within: job }) };
}
// Kata unusable: the only case that selects a local plan.
const down = daemonUnavailable;
// Kata throttles every close (or those `only` selects) until `release()`.
function throttled(only: (args: string[]) => boolean = () => true) {
  let on = true;
  return { before: (args: string[]) => args[0] === "close" && on && only(args) ? siblingThrottle() : undefined, release: () => { on = false; } };
}
const promisedDone = (args: string[]) => args.includes("--done");
// The retry deadline passes and a session resumed from `a`'s entries drains what was deferred.
const resumeAfterRetry = (a: ReturnType<typeof app>) => later(async () => { await app({ entries: a.entries, sid: a.ctx.sessionManager.getSessionId() }).call({ op: "view" }); });
const done = { op: "done", message, evidence: EVIDENCE };
async function init(a: ReturnType<typeof app>, items = ["First", "Second"], options: { replace?: true } = {}) {
  const r = await a.call({ op: "init", items, ...options }); if (r.failed) throw new Error(r.text); return planOf(r).parent!;
}
// The plan as a todo result reports it, and a plan task's qualified ref as Kata knows it.
const tasksOf = (result: TodoResult): { content: string; status: string; blocker?: string }[] => (result.view?.phases ?? []).flatMap(p => p.tasks);
async function child(parent: string, title: string) { return `${parent.split("#")[0]}#${(await show(parent)).children.find((c: any) => c.title === title).short_id}`; }
beforeAll(async () => { await text(["init", "--project", "local-reliability"], localProject); });

// V2 requires real Kata evidence even when a project name starts with local-.
test("local-prefixed projects still require Kata completion evidence", async () => {
  const a = app({ cwd: localProject }); const parent = await init(a);
  const ref = await child(parent, "First");
  expect((await a.call({ op: "done", task: "First" })).failed).toBeDefined();
  expect((await issueOf(ref)).status).toBe("open");
  expect((await issueOf(parent)).status).toBe("open");
});
test("ambiguous recovered local identities are rejected without replacing tasks", async () => {
  const a = app({ cwd: outside, before: down }); await init(a, ["Repeated"]);
  const saved = a.entries.filter(e => e.customType === snapshotEntry("omp")).at(-1).data;
  saved.plan.tasks.push({ ...saved.plan.tasks[0] });
  const b = app({ cwd: outside, before: down, entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  const result = await b.call({ op: "append", items: ["Repeated"] });
  expect(result.failed).toBeDefined();
  expect(tasksOf(await b.call({ op: "view" }))).toHaveLength(2);
});

test("a done child closed without evidence holds the parent with one comment naming it, even across audit passes", async () => {
  const a = app({ before: async (args: string[]) => {
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    delete data.events[0].payload.evidence;
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Closed elsewhere"]);
  await a.call({ ...done, task: "Closed elsewhere" });
  await a.call({ op: "list" });
  const parent = await show(p);
  expect(parent.issue.status).toBe("open");
  expect(parent.labels.some((label: any) => label.label === "needs-review")).toBe(true);
  const notes = parent.comments.filter((c: any) => /closed done by .* with no evidence/.test(c.body));
  expect(notes.length).toBe(1);
  expect(notes[0].body).toContain(parent.children[0].qualified_id ?? parent.children[0].short_id);
});
// A step as a plan of an older plugin version left it: pending and nobody's.
const disown = (ref: string) => kata(["unassign", ref, "--json"]);
for (const op of ["done", "drop", "rm"]) test(`${op} preserves foreign ownership and all issue state`, async () => {
  const a = app(); const ref = await child(await init(a), "First");
  await kata(["claim", ref, "--as", "actor-b", "--force", "--json"]);
  const before = await issueOf(ref);
  expect((await a.call({ ...done, op, task: "First" })).failed).toBeDefined();
  expect(await issueOf(ref)).toEqual(before);
});
test("a final status write cannot overwrite a concurrent teammate handoff", async () => {
  let ref = "", armed = false;
  const a = app({ before: async (args: string[]) => {
    if (armed && args[0] === "meta" && args.includes("set") && args.includes(ref) && args.includes("todo.status")) {
      armed = false; await kata(["meta", "set", ref, "teammate", "other", "--json"]);
    }
  } });
  ref = await child(await init(a), "First"); armed = true;
  expect((await a.call({ op: "block", task: "First", reason: "waiting" })).failed).toBeDefined();
  const state = await issueOf(ref); expect(state.metadata.teammate).toBe("other"); expect(state.metadata["todo.status"]).toBe("in_progress");
});
test("a delegate marker added during claim preserves the active task", async () => {
  let ref = "";
  const a = app({ before: async (args: string[]) => {
    if (args[0] === "claim" && args.includes(ref)) {
      const claimed = await run(args);
      await kata(["meta", "set", ref, OMP.subagent, "new-worker", "--json"]);
      return claimed;
    }
  } });
  const p = await init(a); const active = await child(p, "First"); ref = await child(p, "Second");
  await disown(ref);
  const before = await issueOf(active);
  expect((await a.call({ op: "start", task: "Second" })).failed).toBeDefined();
  expect(await issueOf(active)).toEqual(before);
  const delegated = await issueOf(ref);
  expect(delegated.metadata[OMP.subagent]).toBe("new-worker");
  expect(delegated.metadata["todo.status"]).toBe("pending");
});
test("init rejects blank input before retiring existing tasks", async () => {
  const a = app(); const ref = await child(await init(a), "Second"), before = await issueOf(ref);
  expect((await a.call({ op: "init", items: ["First", "   "] })).failed).toBeDefined();
  expect(await issueOf(ref)).toEqual(before);
});
// `--json` is a flag the core itself appends to its calls.
test("a plan or task title that reads like a flag is data, not a Kata option", async () => {
  const a = app(); const r = await a.call({ op: "init", message: "--json", items: ["--json"] });
  expect(r.failed).toBeUndefined();
  expect(tasksOf(r).map(t => t.content)).toEqual(["--json"]);
  const parent = await show(planParent(r));
  expect(parent.issue.title).toBe("--json");
  expect(parent.children[0].title).toBe("--json");
});
test("a conflicting explicit binding is refused before either plan changes", async () => {
  const a = app(); const p = await init(a); const b = app(); const q = await init(b, ["Other"]);
  const bound = app({ ref: p }); await bound.call({ op: "view" });
  const before = await show(p);
  expect((await bound.call({ op: "init", ref: q, items: ["Replacement"] })).failed).toBeDefined();
  expect(await show(p)).toEqual(before);
});
test("qualified full UID and short ref restore the same removed child", async () => {
  // One session throughout: another session's replace may not drop the task this session started.
  const sid = "reliability-replay";
  const a = app({ sid }); const p = await init(a); const uid = (await issueOf(p)).uid;
  const b = app({ sid, ref: `reliability-test#${uid.toLowerCase()}` });
  const first = await child(await init(b, ["Replay"], { replace: true }), "Replay");
  await b.call({ op: "rm", task: "Replay" });
  const c = app({ sid, ref: p }); await init(c, ["Replay"]);
  expect(await child(p, "Replay")).toBe(first);
});
test("automatic parent setup recovers after a failed marker", async () => {
  let once = true;
  const a = app({ before: (args: string[]) => {
    if (once && args[0] === "meta" && args[3] === "omp.auto_parent") {
      once = false; return { code: 1, stdout: "", stderr: "transport interrupted" };
    }
  } });
  expect((await a.call({ op: "init", items: ["Recovered"] })).failed).toBeDefined();
  const p = await init(a, ["Recovered"]);
  const state = await issueOf(p); expect(state.owner).toBe("actor-a"); expect(state.metadata["work.attention"]).toBe("ok");
});
// A hub that cannot be reached is not the local daemon being down: no local plan, and the failed call says the hub is unreachable and to call again (the tool does not retry).
test("an unreachable hub on a start keeps the plan out of local mode, says so, and the next call succeeds", async () => {
  let offline = false;
  const b = app({ before: (args: string[]) => { if (offline && args[0] === "claim") { offline = false; return federationOffline(); } } });
  await disown(await child(await init(b, ["Hub", "Other"]), "Other"));
  offline = true;
  const first = await b.call({ op: "start", task: "Other" });
  expect(first.outage).toBe(true);
  expect(first.text).toContain("Kata's hub is unreachable");
  expect(first.text).toContain("Call it again once the hub answers");
  expect(first.text).not.toContain("retries");
  expect(first.text).not.toContain("did not go through");
  expect(first.text).not.toContain("Session-local");
  expect(first.text).not.toContain("Kata is unreachable");
  // The tool queued nothing: a different op leaves the task as it was.
  const other = await b.call({ op: "view" });
  expect(tasksOf(other).find(t => t.content === "Other")!.status).toBe("pending");
  const second = await b.call({ op: "start", task: "Other" });
  expect(second.failed).toBeUndefined();
  expect(tasksOf(second).find(t => t.content === "Other")!.status).toBe("in_progress");
});
test("an unreachable hub on a close says so and leaves the task open", async () => {
  let offline = false;
  const b = app({ before: (args: string[]) => { if (offline && args[0] === "close") { offline = false; return federationOffline(); } } });
  await init(b, ["Hub", "Other"]);
  offline = true;
  const first = await b.call({ ...done, task: "Hub" });
  expect(first.outage).toBe(true);
  expect(first.text).toContain("Kata's hub is unreachable");
  expect(first.text).toContain("Call it again once the hub answers");
  expect(first.text).not.toContain("Session-local");
  expect(tasksOf(await b.call({ op: "view" })).find(t => t.content === "Hub")!.status).not.toBe("completed");
});
test("federation_offline with exit 1 (Kata 0.24-0.26) is a plain failure, not a hub outage", async () => {
  let offline = false;
  const b = app({ before: (args: string[]) => { if (offline && args[0] === "claim") { offline = false; return { ...federationOffline(), code: 1 }; } } });
  await disown(await child(await init(b, ["Hub", "Other"]), "Other"));
  offline = true;
  const first = await b.call({ op: "start", task: "Other" });
  expect(first.failed).toBeDefined();
  expect(first.outage).toBeUndefined();
  expect(first.text).not.toContain("Call it again once the hub answers");
});
for (const status of ["pending", "in_progress", "completed", "blocked"]) test(`local append reuses a ${status} task without losing state`, async () => {
  const a = app({ cwd: outside, before: down }); await init(a, ["Anchor", "Repeated"]);
  if (status === "in_progress") await a.call({ op: "start", task: "Repeated" });
  if (status === "completed") await a.call({ op: "done", task: "Repeated" });
  if (status === "blocked") await a.call({ op: "block", task: "Repeated", reason: "Retained blocker" });
  const appended = tasksOf(await a.call({ op: "append", items: ["Repeated", "Repeated"] }));
  expect(appended).toHaveLength(2);
  const task = appended.find(t => t.content === "Repeated")!;
  expect(task.status).toBe(status);
  expect(task.blocker).toBe(status === "blocked" ? "Retained blocker" : undefined);
});
test("a local plan resumes with its tasks after a failed bind, and the view clears the error", async () => {
  const a = app({ cwd: outside, before: down }); await init(a);
  await a.call({ op: "block", task: "Second", reason: "Retained wait" });
  // Kata answers with a failure that is not an outage: the resumed session cannot bind, so its snapshot carries the error.
  const refused = { code: 1, stdout: "", stderr: '{"error":{"kind":"internal","code":"internal","message":"transient bind failure","exit_code":1}}\n' };
  const failed = app({ cwd: outside, before: (args: string[]) => args[0] === "list" ? refused : undefined, entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  expect((await failed.call({ op: "view" })).failed).toBeDefined();
  const b = app({ cwd: outside, before: down, entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  const view = await b.call({ op: "view" });
  expect(view.text).toContain("Session-local");
  expect(view.text).not.toContain("transient bind failure");
  expect(tasksOf(view)).toHaveLength(2);
  expect(tasksOf(view).find(t => t.content === "Second")?.blocker).toBe("Retained wait");
});
test("automatic parent refuses foreign owner after children close", async () => {
  const a = app(); const p = await init(a, ["Only"]);
  await kata(["claim", p, "--as", "actor-b", "--force", "--json"]); const before = await issueOf(p);
  await a.call({ ...done, task: "Only" }); expect(await issueOf(p)).toEqual(before);
});
test("a deferred removal is invalidated when init keeps the task", async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const p = await init(a); const ref = await child(p, "First");
  await a.call({ op: "rm", task: "First" });
  await init(a);
  closes.release();
  await resumeAfterRetry(a);
  expect((await issueOf(ref)).status).toBe("open"); expect((await issueOf(ref)).metadata["todo.removed"]).not.toBe(true);
  expect((await issueOf(p)).status).toBe("open");
});

for (const op of ["init", "append"]) test(`kept ${op} preserves a promised completion through restored retry`, async () => {
  const closes = throttled(promisedDone);
  const a = app({ before: closes.before });
  const ref = await child(await init(a), "First");
  expect((await a.call({ ...done, task: "First" })).failed).toBeUndefined();
  expect((await a.call({ op, items: op === "init" ? ["First", "Second"] : ["First"] })).failed).toBeUndefined();
  closes.release();
  await resumeAfterRetry(a);
  const state = await issueOf(ref);
  expect(state.status).toBe("closed");
  expect(state.closed_reason).toBe("done");
});

test("rm leaves a foreign closed task unchanged", async () => {
  const a = app(); const ref = await child(await init(a), "Second");
  await kata(["claim", ref, "--as", "actor-b", "--force", "--json"]);
  await kata(["close", ref, "--done", "--message", message, "--test", "foreign proof", "--json"]);
  const before = await issueOf(ref);
  expect((await a.call({ op: "rm", task: "Second" })).failed).toBeDefined();
  expect(await issueOf(ref)).toEqual(before);
});
test("starting foreign work does not demote the current task", async () => {
  const a = app(); const p = await init(a); const first = await child(p, "First"), second = await child(p, "Second");
  await kata(["claim", second, "--as", "actor-b", "--force", "--json"]);
  const before = await issueOf(first);
  expect((await a.call({ op: "start", task: "Second" })).failed).toBeDefined();
  expect(await issueOf(first)).toEqual(before);
});
test("numeric creation times choose the earliest pending task", async () => {
  let reorder = false;
  const a = app({ before: async (args: string[]) => {
    if (!reorder || args[0] !== "show") return;
    const out = await run(args); if (out.code) return out;
    const data = JSON.parse(out.stdout);
    const times: Record<string, string> = { First: "2026-10-26T01:02:03Z", Second: "2026-10-26T01:02:03.6Z", Third: "2026-10-26T01:02:03.65Z" };
    for (const child of data.children || []) child.created_at = times[child.title];
    return { ...out, stdout: JSON.stringify(data) };
  } });
  await init(a, ["First", "Second", "Third"]);
  await a.call({ op: "block", task: "First", reason: "wait" });
  await a.call({ op: "block", task: "Second", reason: "wait" });
  await a.call({ op: "block", task: "Third", reason: "wait" });
  reorder = true;
  expect(tasksOf(await a.call({ op: "view" })).map(t => t.content)).toEqual(["First", "Second", "Third"]);
});
test("bounded audit still closes with the exact current evidence union", async () => {
  let bounded = false;
  const a = app({ before: (args: string[]) => {
    if (args[0] === "audit") { bounded = args.includes("--since"); if (!bounded) return { code: 1, stderr: "unbounded audit rejected", stdout: "" }; }
  } });
  const p = await init(a);
  await a.call({ ...done, task: "First", evidence: ["test:first accepted proof"] });
  await a.call({ ...done, task: "Second", evidence: ["test:second accepted proof"] });
  expect((await issueOf(p)).status).toBe("closed");
  const [close] = await closesOf(p);
  expect(close.payload.evidence.toSorted((a: any, b: any) => a.command.localeCompare(b.command))).toEqual([{ type: "test", command: "first accepted proof" }, { type: "test", command: "second accepted proof" }]);
});

test("authenticated daemon actor can create and complete a plan despite local actor mismatch", async () => {
  const authRoot = mkdtempSync(path.join(root, "auth-"));
  const authHome = path.join(authRoot, "home"), authCwd = path.join(authRoot, "workspace");
  mkdirSync(authHome); mkdirSync(authCwd);
  const tokenFile = path.join(authRoot, "token");
  const bootstrapFile = path.join(authRoot, "bootstrap");
  writeFileSync(bootstrapFile, "isolated-bootstrap-only", { mode: 0o600 });
  writeFileSync(tokenFile, "isolated-bootstrap-only", { mode: 0o600 });
  writeFileSync(path.join(authHome, "config.toml"), `[auth]\ntoken_file = ${JSON.stringify(bootstrapFile)}\nrequire_token_identity = true\n`);
  const authEnv = { ...env, KATA_HOME: authHome, KATA_AUTH_TOKEN_FILE: tokenFile };
  const authRun = isolatedKata(binary, authEnv, authCwd);
  try {
    const issued = await authRun(["tokens", "create", "--actor", "token-actor", "--json"]); if (issued.code) throw new Error(issued.stderr);
    const token = JSON.parse(issued.stdout).plaintext; expect(typeof token).toBe("string");
    writeFileSync(tokenFile, token, { mode: 0o600 });
    const setup = await authRun(["init", "--project", "authenticated-fixture"]); if (setup.code) throw new Error(setup.stderr);
    const ref = JSON.parse((await authRun(["create", "Token actor plan", "--json"])).stdout).issue.short_id;
    const status = JSON.parse((await authRun(["status", ref, "--json"])).stdout); expect(status.actor).toBe("token-actor");
    const core = createKataCore({ platform: nodePlatform, appendEntry() {}, exec: (_file, args) => authRun(args), delegateStore: memoryDelegateStore() }, { settings: testSettings(binary, { KATA_REF: ref }) });
    const ctx = { cwd: authCwd, sessionManager: { getSessionId: () => "auth-fixture", getBranch: () => [] } };
    const initialized = await core.todo.apply(ctx, "init", { items: ["Authenticated task"] });
    expect(initialized.failed, initialized.text).toBeUndefined();
    expect((await core.todo.apply(ctx, "done", { ...done, task: "Authenticated task" })).failed).toBeUndefined();
    const parent = planParent(initialized);
    const taskId = JSON.parse((await authRun(["show", parent, "--json"])).stdout).children[0].short_id;
    const child = JSON.parse((await authRun(["show", `${parent.split("#")[0]}#${taskId}`, "--json"])).stdout).issue;
    expect(child.status).toBe("closed"); expect(child.owner).toBe("token-actor");
  } finally { await authRun.end(); }
});

// The agent's own `kata claim` of another issue makes that issue the plan parent only of the session's first plan. The result is read through a view: adoption runs in the session queue.
const claimed = (a: ReturnType<typeof app>, ref: string) => a.core.tools.result(a.ctx, { shell: { command: `kata claim ${ref}` }, details: { exitCode: 0 } });
test("a claim after the plan has a populated automatic parent leaves the plan under it, and the parent unchanged", async () => {
  const a = app(); const old = await init(a); const b = app(); const next = await init(b, ["Elsewhere"]);
  const before = await issueOf(old);
  await claimed(a, next);
  expect(planParent(await a.call({ op: "view" }))).toBe(old);
  expect(await issueOf(old)).toEqual(before);
});
test("adoption refuses a foreign empty automatic parent", async () => {
  const a = app(); const old = (await a.core.tools.call(a.ctx, { startsChild: true })).parent!;
  await kata(["claim", old, "--as", "actor-b", "--force", "--json"]);
  const next = `reliability-test#${await issue("Adoption destination")}`;
  await kata(["claim", next, "--ttl", "1h", "--json"]);
  const before = await issueOf(old), expiry = (await issueOf(next)).assignment_expires_on;
  expect(expiry).toBeTruthy();
  await claimed(a, next);
  expect(planParent(await a.call({ op: "view" }))).toBe(old);
  expect(await issueOf(old)).toEqual(before);
  // The refused retire leaves the claimed issue's TTL alone.
  expect((await issueOf(next)).assignment_expires_on).toBe(expiry);
});

test("blank append leaves a completed automatic parent closed", async () => {
  const a = app(); const p = await init(a, ["Complete first"]);
  await a.call({ ...done, task: "Complete first" });
  const before = await issueOf(p); expect(before.status).toBe("closed");
  expect((await a.call({ op: "append", items: ["  "] })).failed).toBeDefined();
  expect(await issueOf(p)).toEqual(before);
});

// Current membership, not the parent recorded at close time, determines the union.
test("bounded evidence lookup includes a reparented closed child", async () => {
  const a = app(); const p = await init(a, ["Current child"]);
  const other = await issue("Previous parent");
  const child = await issue("Reparented proof", { parent: other });
  await kata(["close", child, "--done", "--message", message, "--test", "reparented verification", "--json"]);
  await kata(["edit", child, "--parent", p, "--json"]);
  expect((await a.call({ ...done, task: "Current child" })).failed).toBeUndefined();
  expect((await issueOf(p)).status).toBe("closed");
});
// A reset (a purge hides the close event) is cited from the close audit instead: see settlement-purge.test.ts.
for (const corrupt of ["uid", "time", "evidence"]) test(`parent remains open when current child evidence has invalid ${corrupt}`, async () => {
  const a = app({ before: async (args: string[]) => {
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    if (corrupt === "uid") data.events[0].issue_uid = "foreign-child";
    else if (corrupt === "time") data.events[0].payload.closed_at = "2000-01-01T00:00:00Z";
    else data.events[0].payload.evidence = [{ type: "test" }];
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Proof to validate"]);
  await a.call({ ...done, task: "Proof to validate" });
  const parent = await show(p);
  expect(parent.issue.status).toBe("open");
  expect(parent.labels.some((label: any) => label.label === "needs-review")).toBe(true);
});
for (const op of ["done", "drop", "rm"]) test(`${op} preserves another delegate's marker even with the same teammate`, async () => {
  const a = app(); const ref = await child(await init(a), "First");
  await kata(["meta", "set", ref, OMP.subagent, "other-session-worker", "--json"]);
  const before = await issueOf(ref);
  expect((await a.call({ ...done, op, task: "First" })).failed).toBeDefined();
  expect(await issueOf(ref)).toEqual(before);
});

test("throttled First completion survives starting Second and retry drain", async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const p = await init(a);
  const first = await child(p, "First");
  const completion = await a.call({ ...done, task: "First" });
  expect(completion.failed).toBeUndefined();
  expect(completion.text).toContain(retryNote);
  const started = await a.call({ op: "start", task: "Second" });
  expect(started.failed).toBeUndefined();
  closes.release();
  await resumeAfterRetry(a);
  const actual = await issueOf(first);
  expect(actual.status).toBe("closed");
  expect(actual.metadata["todo.status"]).toBe("completed");
  expect((await issueOf(await child(p, "Second"))).metadata["todo.status"]).toBe("in_progress");
});

for (const invalid of ["missing proof", "short message"]) test(`rejected done with ${invalid} preserves its promised close`, async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const ref = await child(await init(a), "First");
  const promised = await a.call({ ...done, task: "First" });
  expect(promised.failed).toBeUndefined();
  expect(promised.text).toContain(retryNote);
  const refused = await a.call({ ...done, task: "First", ...(invalid === "missing proof" ? { evidence: [] } : { message: " " }) });
  expect(refused.failed).toBeDefined();
  closes.release();
  await resumeAfterRetry(a);
  const actual = await issueOf(ref);
  expect(actual.status).toBe("closed");
  expect(actual.metadata["todo.status"]).toBe("completed");
});

test("invalid typed proof preserves an unowned task", async () => {
  const a = app(); const ref = await child(await init(a), "Second"); await disown(ref);
  const before = await issueOf(ref);
  expect(before.owner).toBeFalsy();
  expect((await a.call({ ...done, task: "Second", evidence: ["bogus"] })).failed).toBeDefined();
  expect(await issueOf(ref)).toEqual(before);
});
test("an unclaimed pending task can retire, re-add and complete without being claimed", async () => {
  const a = app(); const p = await init(a); const ref = await child(p, "Second");
  await disown(ref);
  expect((await issueOf(ref)).owner).toBeFalsy();
  expect((await a.call({ op: "drop", task: "Second", message: "This planned task is no longer needed." })).failed).toBeUndefined();
  expect((await issueOf(ref)).owner).toBeFalsy();
  expect((await a.call({ op: "rm", task: "Second" })).failed).toBeUndefined();
  expect((await a.call({ op: "append", items: ["Second"] })).failed).toBeUndefined();
  expect(await child(p, "Second")).toBe(ref);
  expect((await issueOf(ref)).status).toBe("open");
  expect((await issueOf(ref)).owner).toBeFalsy();
  expect((await a.call({ ...done, task: "Second" })).failed).toBeUndefined();
  const final = await issueOf(ref);
  expect(final.status).toBe("closed");
  expect(final.owner).toBeFalsy();
  expect(final.metadata["todo.status"]).toBe("completed");
});
test("drop with superseded-by closes the task as superseded, and done with an audit rationale closes it as an audit", async () => {
  const a = app(); const p = await init(a, ["First", "Second", "Third"]);
  const [first, second, third] = [await child(p, "First"), await child(p, "Second"), await child(p, "Third")];
  expect((await a.call({ op: "drop", task: "Second", message: "Replaced by the first task.", evidence: [`superseded-by:${first}`] })).failed).toBeUndefined();
  const retired = await issueOf(second);
  expect(retired.closed_reason).toBe("superseded");
  expect((await a.call({ op: "drop", task: "Third", message: "Same work as the first task.", evidence: [`duplicate-of:First`] })).failed).toBeUndefined();
  expect((await issueOf(third)).closed_reason).toBe("duplicate");
  const audit = await a.call({ ...done, task: "First", evidence: ["no-change-audit:read the module, nothing needed to change"] });
  expect(audit.failed).toBeUndefined();
  expect((await issueOf(first)).closed_reason).toBe("audit-no-change");
});
test("a done, drop or unblock that names a closed item says how it was closed and writes nothing; a phase call stays silent", async () => {
  const a = app(); const p = await init(a, ["First", "Second", "Third"]);
  const ref = await child(p, "Second");
  await kata(["close", ref, "--wontfix", "--message", "Closed outside the plan: this work is not needed any more, as agreed.", "--json"]);
  // The first read tidies what the plan wrote on the closed issue.
  await a.call({ op: "view" });
  const before = await issueOf(ref);
  for (const call of [{ ...done, task: "Second" }, { op: "drop", task: "Second", message: "Not needed." }, { ...done, task: "Second", takeover: true }, { op: "unblock", task: "Second" }]) {
    const result = await a.call(call);
    expect(result.failed, result.text).toBeUndefined();
    expect(result.text).toContain('"Second" is already closed as wontfix; nothing recorded');
  }
  expect(await issueOf(ref)).toEqual(before);
  expect((await a.call({ op: "unblock", task: "Third" })).text).toContain('"Third" is not blocked');
  const phase = await a.call({ ...done, phase: "Tasks" });
  expect(phase.failed, phase.text).toBeUndefined();
  expect(phase.text).not.toContain("nothing recorded");
});
test("a done on an item closed as duplicate or as done, and on a ticket item whose ticket is closed, says how it was closed and writes nothing", async () => {
  const ticket = `reliability-test#${await issue("Closed ticket")}`;
  const a = app(); const p = await init(a, ["Original", "Copy", "Finished", `${ticket}: its step`]);
  const [original, copy, finished] = [await child(p, "Original"), await child(p, "Copy"), await child(p, "Finished")];
  const closedWith = "Closed outside the plan, with the work recorded where it was done.";
  await kata(["close", copy, "--duplicate-of", original, "--message", closedWith, "--json"]);
  for (const ref of [finished, ticket]) await kata(["close", ref, "--done", "--message", closedWith, "--test", "outside-fixture", "--json"]);
  await a.call({ op: "view" });
  for (const [item, ref, reason] of [["Copy", copy, "duplicate"], ["Finished", finished, "done"], [`${ticket}: its step`, ticket, "done"]] as const) {
    const before = await issueOf(ref);
    const result = await a.call({ ...done, task: item });
    expect(result.failed, result.text).toBeUndefined();
    expect(result.text).toContain(`"${item}" is already closed as ${reason}; nothing recorded`);
    expect(await issueOf(ref)).toEqual(before);
  }
});
test("a done on a ticket item that is done while its ticket stays open says so", async () => {
  const ticket = `reliability-test#${await issue("Two-step ticket")}`;
  const a = app(); await init(a, [`${ticket}: first step`, `${ticket}: second step`]);
  expect((await a.call({ ...done, task: `${ticket}: first step` })).failed).toBeUndefined();
  const again = await a.call({ ...done, task: `${ticket}: first step` });
  expect(again.text).toContain("is already done; nothing recorded");
  expect((await issueOf(ticket)).status).toBe("open");
});
test("matching qualified init resolves a short explicit binding in its pinned workspace", async () => {
  const origin = app(); const parent = await init(origin), short = parent.split("#")[1];
  // omp takes KATA_REF from the process, not from its settings.
  process.env.KATA_REF = short;
  try {
    const bound = app(); await init(bound);
    bound.ctx.cwd = outside;
    const result = await bound.call({ op: "init", ref: parent, items: ["First", "Second"] });
    expect(result.failed, result.text).toBeUndefined();
    expect(planParent(result)).toBe(parent);
  } finally { delete process.env.KATA_REF; }
});
test("a drop whose wontfix close Kata deferred points at the other close reasons without saying it closed", async () => {
  const a = app({ before: (args: string[]) => args[0] === "close" ? siblingThrottle() : undefined });
  await init(a, ["First"]);
  const text = (await a.call({ op: "drop", task: "First", message: "Not needed any more." })).text;
  expect(text).toContain(retryNote);
  expect(text).toContain("superseded-by:<ref> or duplicate-of:<ref>");
  expect(text).not.toContain("Kata: closed as wontfix");
});
test("a phase drop that closed one task as wontfix and was then refused on the next still points at the other close reasons", async () => {
  let second = "";
  // The task changes hands once the first close is on its way, after the plan was read.
  const a = app({ before: async (args: string[]) => { if (args[0] === "close" && second) { const ref = second; second = ""; await kata(["meta", "set", ref, "teammate", "someone-else", "--json"]); } } });
  const p = await init(a, ["First", "Second"]);
  second = await child(p, "Second");
  const result = await a.call({ op: "drop", phase: "Tasks", message: "Dropping the phase." });
  expect(result.failed).toBeDefined();
  expect((await issueOf(await child(p, "First"))).closed_reason).toBe("wontfix");
  expect(result.text).toContain("superseded-by:<ref> or duplicate-of:<ref>");
});
for (const outcome of ["interrupted", "unrelated", "reassigned"]) test(`deferred removal handles an ${outcome} close without hiding newer work`, async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const ref = await child(await init(a), "First");
  const removed = await a.call({ op: "rm", task: "First" });
  expect(removed.failed).toBeUndefined();
  expect(removed.text).toContain(retryNote);
  closes.release();
  let interrupted = false, newer: any;
  if (outcome === "unrelated") {
    await kata(["close", ref, "--wontfix", "--message", "Another instruction retired this task independently after reviewing the outstanding work.", "--json"]);
    newer = await issueOf(ref);
  }
  const b = app({ entries: a.entries, sid: a.ctx.sessionManager.getSessionId(), before: async (args: string[]) => {
    // The resumed session keeps the throttle backoff, so it probes with --dry first: the accepted close is the real one after it.
    if (args[0] === "close" && args[1] === ref && !args.includes("--dry") && outcome !== "unrelated" && !interrupted) {
      const result = await run(args); expect(result.code).toBe(0); interrupted = true;
      if (outcome === "reassigned") {
        await kata(["meta", "set", ref, "teammate", "new-worker", "--json"]);
        newer = await issueOf(ref);
      }
      return { code: 1, stdout: "", stderr: "response interrupted after accepted close" };
    }
  } });
  await later(async () => { await b.call({ op: "view" }); });
  expect(interrupted).toBe(outcome !== "unrelated");
  await later(async () => { await b.call({ op: "view" }); });
  const final = await issueOf(ref);
  expect(final.status).toBe("closed");
  expect(final.metadata["todo.removed"]).not.toBe(true);
  if (outcome === "interrupted") {
    expect((await b.call({ op: "rm", task: "First" })).failed).toBeUndefined();
    expect((await issueOf(ref)).metadata["todo.removed"]).toBe(true);
  } else if (outcome === "unrelated") expect(final.metadata).toEqual({ ...newer.metadata, "todo.status": "abandoned" });
  else expect(final).toEqual(newer);
  expect(tasksOf(await b.call({ op: "view" })).some(t => t.content === "First")).toBe(outcome !== "interrupted");
});

test("rejected append preserves a completed automatic parent and its foreign child that was dropped", async () => {
  const a = app(); const parent = await init(a, ["Foreign closed", "Finished here"]), ref = await child(parent, "Foreign closed");
  await kata(["claim", ref, "--as", "actor-b", "--force", "--json"]);
  await kata(["close", ref, "--wontfix", "--message", "Another writer set this aside because the work is no longer wanted by anyone here.", "--json"]);
  expect((await a.call({ ...done, task: "Finished here" })).failed).toBeUndefined();
  const before = await issueOf(parent), childBefore = await issueOf(ref);
  expect(before.status).toBe("closed");
  expect((await a.call({ op: "append", items: ["Foreign closed"] })).failed).toBeDefined();
  expect(await issueOf(parent)).toEqual(before);
  expect(await issueOf(ref)).toEqual(childBefore);
});
for (const [name, title] of [
  ["qualified lowercase UID", "First"],
  ["verbatim UID-shaped title", "00000000000000000000000000"],
  ["verbatim title ending in #UID", "Follow up kata#00000000000000000000000000"],
]) test(`${name} selects the same task as its short reference`, async () => {
  const a = app(); const ref = await child(await init(a, [title, "Second"]), title), issue = await issueOf(ref);
  const result = await a.call({ ...done, task: title === "First" ? `reliability-test#${issue.uid.toLowerCase()}` : title });
  expect(result.failed, result.text).toBeUndefined();
  expect((await issueOf(ref)).status).toBe("closed");
});
for (const [kind, proof] of [["missing", undefined], ["empty", []], ["empty paths", [{ type: "reviewed-paths", paths: [] }]]]) {
  test(`valid sibling proof cannot hide ${kind} child evidence`, async () => {
    let corruptUID = "";
    const a = app({ before: async (args: string[]) => {
      if (args[0] !== "events") return;
      const out = await run(args), data = JSON.parse(out.stdout);
      if (data.events?.[0]?.issue_uid === corruptUID) data.events[0].payload.evidence = proof;
      return { ...out, stdout: JSON.stringify(data) };
    } });
    const parent = await init(a); corruptUID = (await issueOf(await child(parent, "First"))).uid;
    expect((await a.call({ ...done, task: "First" })).failed).toBeUndefined();
    expect((await a.call({ ...done, task: "Second" })).failed).toBeUndefined();
    const final = await show(parent);
    expect(final.children.every((child: any) => child.status === "closed")).toBe(true);
    expect(final.issue.status).toBe("open");
    expect(final.labels.some((label: any) => label.label === "needs-review")).toBe(true);
  });
}
test("refused replacement leaves every previous task unchanged", async () => {
  const a = app(); const p = await init(a); const first = await child(p, "First"), second = await child(p, "Second");
  await kata(["claim", second, "--as", "actor-b", "--force", "--json"]);
  const before = await issueOf(first), foreign = await issueOf(second);
  expect((await a.call({ op: "init", items: ["Replacement"] })).failed).toBeDefined();
  expect(await issueOf(first)).toEqual(before);
  expect(await issueOf(second)).toEqual(foreign);
});
test("a list that leaves out another actor's task retains a previously promised completion", async () => {
  const closes = throttled(promisedDone);
  const a = app({ before: closes.before });
  const p = await init(a); const first = await child(p, "First"), second = await child(p, "Second");
  expect((await a.call({ ...done, task: "First" })).failed).toBeUndefined();
  await kata(["claim", second, "--as", "actor-b", "--force", "--json"]);
  const foreign = await issueOf(second);
  expect((await a.call({ op: "init", items: ["First"] })).failed).toBeUndefined();
  closes.release();
  await resumeAfterRetry(a);
  expect((await issueOf(first)).status).toBe("closed");
  expect(await issueOf(second)).toEqual(foreign);
});

// Kata's error codes and exit codes decide the branch; the wording around them may change.
const reworded = <F extends { stderr: string }>(failure: F, from: string, to: string): F => ({ ...failure, stderr: failure.stderr.replace(from, to) });
test("an unreachable daemon is recognised by its code, whatever the message says", async () => {
  const a = app({ cwd: outside, before: () => reworded(daemonUnavailable(), "selected daemon is unavailable while connecting", "kata could not reach its server") });
  const r = await a.call({ op: "init", items: ["Offline by code"] });
  expect(r.failed).toBeUndefined();
  expect(r.text).toContain("Session-local");
});
test("outage wording on a failure Kata gave another code is an error, not a local plan", async () => {
  const a = app({ cwd: outside, before: () => ({ code: 1, stdout: "", stderr: '{"error":{"kind":"internal","code":"internal","message":"connection refused by upstream hook; dial tcp daemon unreachable","exit_code":1}}\n' }) });
  const r = await a.call({ op: "init", items: ["Not offline"] });
  expect(r.failed).toBeDefined();
  expect(r.text).not.toContain("Session-local");
});
test("a throttled close is deferred by its code, whatever the message says", async () => {
  const a = app({ before: (args: string[]) => args[0] === "close" ? reworded(siblingThrottle(), "sibling-close throttle", "too fast") : undefined });
  const ref = await child(await init(a), "First");
  const r = await a.call({ ...done, task: "First" });
  expect(r.failed).toBeUndefined();
  expect(r.text).toContain(retryNote);
  expect((await issueOf(ref)).status).toBe("open");
});
test("a throttled close is deferred when Kata prints a warning line before the envelope", async () => {
  // Kata 0.21 with close transcripts on and no session prints this line ahead of the JSON error.
  const warned = () => { const t = siblingThrottle(); return { ...t, stderr: `close: transcript: current session unavailable or invalid; skipping attachment\n${t.stderr}` }; };
  const a = app({ before: (args: string[]) => args[0] === "close" ? warned() : undefined });
  const ref = await child(await init(a), "First");
  const r = await a.call({ ...done, task: "First" });
  expect(r.failed).toBeUndefined();
  expect(r.text).toContain(retryNote);
  expect((await issueOf(ref)).status).toBe("open");
});
test("throttle wording on a close Kata refused for another reason is an error, not a deferral", async () => {
  const a = app({ before: (args: string[]) => args[0] === "close" ? { code: 1, stdout: "", stderr: '{"error":{"kind":"internal","code":"internal","message":"sibling-close throttle: too many closes","exit_code":1}}\n' } : undefined });
  await init(a);
  const r = await a.call({ ...done, task: "First" });
  expect(r.failed).toBeDefined();
  expect(r.text).not.toContain("retry after");
});
const refuseList = (failure: ReturnType<typeof notInitialized>) => (args: string[]) => args[0] === "list" && args.includes("--limit") && args[args.indexOf("--limit") + 1] === "1" ? failure : undefined;
test("an unregistered git workspace plans in the project named by the refusal's alias, whatever the message says", async () => {
  const a = app({ cwd: outside, before: refuseList(reworded(notInitialized(), "alias github.com/acme/inferred-widgets is not registered", "nothing found here")) });
  expect(await init(a)).toMatch(/^inferred-widgets#/);
});
// Kata 0.27.0's `kata init` names a git workspace after the repository, then the path without the host, then the whole remote: the first no project holds, or whose project has no alias yet.
function kataWithProjects(version: string, held: Record<string, string[]>, remote: string) {
  const names = Object.keys(held), ok = (body: unknown) => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
  return (args: string[]) => {
    if (args[0] === "version") return ok({ kata_api_version: 1, version });
    if (args[0] === "projects" && args[1] === "list") return ok({ kata_api_version: 1, projects: names.map((name, i) => ({ id: i + 1, name })) });
    if (args[0] === "projects" && args[1] === "show") return ok({ kata_api_version: 1, aliases: held[names[Number(args[2]) - 1]].map(alias_identity => ({ alias_identity })) });
    return refuseList(slugged(remote))(args);
  };
  function slugged(alias: string) { return { ...notInitialized(), stderr: notInitialized().stderr.replaceAll("github.com/acme/inferred-widgets", alias) }; }
}
test("an unregistered git workspace plans in the first project name Kata 0.27 would init it with", async () => {
  const remote = "github.com/work-co/dup-api";
  for (const [held, name] of [
    [{}, "dup-api"],
    [{ "dup-api": ["github.com/personal-co/dup-api"] }, "work-co-dup-api"],
    [{ "dup-api": ["github.com/personal-co/dup-api"], "work-co-dup-api": ["github.com/other/dup-api"] }, "github.com-work-co-dup-api"],
    [{ "dup-api": [] }, "dup-api"],
  ] as [Record<string, string[]>, string][]) {
    const a = app({ cwd: outside, before: kataWithProjects("0.27.0", held, remote) });
    expect(await init(a)).toMatch(new RegExp(`^${name.replace(/\./g, "\\.")}#`));
  }
});
test("on a Kata before 0.27.0 the unregistered workspace keeps the last segment, as Kata itself does", async () => {
  const a = app({ cwd: outside, before: kataWithProjects("0.26.0", { "old-dup-api": ["github.com/personal-co/old-dup-api"] }, "github.com/work-co/old-dup-api") });
  expect(await init(a)).toMatch(/^old-dup-api#/);
});
test("a refusal naming a project plans in that project, whatever the message says", async () => {
  const a = app({ cwd: outside, before: refuseList(reworded(notInitializedProject(), "project nope is not registered", "nothing found here")) });
  expect(await init(a)).toMatch(/^nope#/);
});
test("a .kata.toml-bound unregistered project plans in the bound project", async () => {
  const a = app({ cwd: outside, before: refuseList(notInitializedBound()) });
  expect(await init(a)).toMatch(/^bound-proj#/);
});
test("the alias is slugged: local:// scheme, trailing slashes and .git dropped, last segment kept", async () => {
  const slugged = (alias: string) => ({ ...notInitialized(), stderr: notInitialized().stderr.replaceAll("github.com/acme/inferred-widgets", alias) });
  for (const [alias, name] of [["local:///tmp/work/My.Repo/", "My.Repo"], ["github.com/acme/widgets.git", "widgets"]]) {
    const a = app({ cwd: outside, before: refuseList(slugged(alias)) });
    expect(await init(a)).toMatch(new RegExp(`^${name.replace(/\./g, "\\.")}#`));
  }
});
test("a refusal without data falls back to the folder name", async () => {
  const a = app({ cwd: outside, before: refuseList(notInitializedNoData()) });
  expect(await init(a)).toMatch(/^outside#/);
});

const reports = (version: string) => (args: string[]) => args[0] === "version" ? { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version }), stderr: "" } : undefined;
// A new session in a folder under the scratch root.
// The project mark needs a real Kata 0.28.0; an older one has no `projects meta`.
const on028 = test.skipIf(!testKataMeets("0.28.0"));
function at(folder: string[], version = "0.28.0", before?: (args: string[]) => unknown) {
  const dir = path.join(root, ...folder);
  mkdirSync(dir, { recursive: true });
  return app({ cwd: dir, before: async (args: string[]) => await before?.(args) ?? reports(version)(args) });
}
const projectOfPlan = async (a: ReturnType<typeof app>) => (await init(a)).split("#")[0];
const projectIn = (...folder: string[]) => projectOfPlan(at(folder));
const projectNamed = async (name: string) => (await kata(["projects", "list", "--json"])).projects.find((p: any) => p.name === name);

test("a repository label keeps apart the names that lose letters, and is never empty", () => {
  expect(repoLabel("My.Repo")).toBe("my.repo");
  const names = ["cafe", "x", "x\u0302", "caf\u00e9", "\u8cc7\u6599", "\u5199\u771f", "\u{1f389}"], labels = names.map(repoLabel);
  expect(new Set(labels).size).toBe(names.length);
  for (const label of labels) expect(label).toMatch(/^[a-z0-9][a-z0-9._-]*$/);
  // One name however its accent is composed.
  expect(repoLabel("cafe\u0301")).toBe(repoLabel("caf\u00e9"));
});
on028("same-named folders without a remote get projects of their own by Kata 0.28's names, and each finds its own again", async () => {
  expect(await projectIn("work", "twin-api")).toBe("twin-api");
  expect(await projectIn("home", "twin-api")).toBe("home-twin-api");
  expect(await projectIn("home", "twin-api")).toBe("home-twin-api");
  expect(await projectIn("work", "twin-api")).toBe("twin-api");
});
on028("two folders of one name that both probed before either planned get two projects, and two sessions of one folder get one", async () => {
  const probed = async (...folder: string[]) => { const a = at(folder); await a.call({ op: "view" }); return a; };
  const first = await probed("one", "race"), second = await probed("two", "race"), again = await probed("one", "race");
  expect(await projectOfPlan(first)).toBe("race");
  expect(await projectOfPlan(second)).toBe("two-race");
  expect(await projectOfPlan(again)).toBe("race");
});
on028("a probe reads the project list once and no project's issues or aliases", async () => {
  await projectIn("seen", "quiet");
  const a = at(["elsewhere", "quiet"]);
  await a.call({ op: "view" });
  expect(a.calls.filter(args => args[0] === "projects").map(args => args[1])).toEqual(["list"]);
  expect(a.calls.filter(args => args[0] === "list" && args[args.indexOf("--limit") + 1] === "0")).toEqual([]);
});
on028("folders named in any script, or in digits, get separate readable projects", async () => {
  expect(await projectIn("проект")).toBe("проект");
  expect(await projectIn("2024")).toBe("2024");
  const [notes, photos] = [await projectIn("資料"), await projectIn("写真")];
  expect(notes).toMatch(/^workspace-[0-9a-f]{8}$/);
  expect(photos).toMatch(/^workspace-[0-9a-f]{8}$/);
  expect(photos).not.toBe(notes);
  expect(await projectIn("資料")).toBe(notes);
});
on028("a renamed project is found again by its folder", async () => {
  expect(await projectIn("moved-name")).toBe("moved-name");
  await text(["projects", "rename", String((await projectNamed("moved-name")).id), "new-name"]);
  expect(await projectIn("moved-name")).toBe("new-name");
});
on028("an archived name is skipped, and so is one whose project is attached elsewhere", async () => {
  await text(["projects", "create", "localgone"]);
  await text(["projects", "remove", String((await projectNamed("localgone")).id), "--force"]);
  expect(await projectIn("attic", "localgone")).toBe("attic-localgone");
  const bound = path.join(root, "bound", "localtaken");
  mkdirSync(bound, { recursive: true });
  await text(["init", "--project", "localtaken"], bound);
  expect(await projectIn("free", "localtaken")).toBe("free-localtaken");
});
on028("a plan made in a repository's subfolder is the repository's, and a nested plain folder of one name is its own", async () => {
  // A plan an older plugin left, recorded in a subfolder of the repository.
  mkdirSync(path.join(root, "src", "localmono", "web"), { recursive: true });
  expect(Bun.spawnSync(["git", "init", "-q", path.join(root, "src", "localmono")]).exitCode).toBe(0);
  await text(["projects", "create", "localmono"]);
  await issue("Old plan", { project: "localmono", meta: [`omp.workspace=${path.join(root, "src", "localmono", "web")}`] });
  expect(await projectIn("src", "localmono")).toBe("localmono");
  expect(await projectIn("nest", "box", "box")).toBe("box");
  expect(await projectIn("nest", "box")).toBe("nest-box");
});
on028("two folders whose plans were mixed in one project separate: the first to plan keeps it", async () => {
  // The name every such folder once got. A person's own store can hold it, so it is no fixture name for the canary.
  const shared = "workspace";
  await text(["projects", "create", shared]);
  for (const folder of ["甲", "乙"]) {
    mkdirSync(path.join(root, "mix", folder), { recursive: true });
    await issue("Mixed plan", { project: shared, meta: [`omp.workspace=${path.join(root, "mix", folder)}`] });
  }
  expect(await projectIn("mix", "甲")).toBe(shared);
  expect(await projectIn("mix", "乙")).toMatch(/^workspace-[0-9a-f]{8}$/);
});
on028("a failed read plans nowhere and the next call chooses the folder's project", async () => {
  await text(["projects", "create", "localflaky"]);
  let failing = true;
  const a = at(["shaky", "localflaky"], "0.28.0", args => args[0] === "projects" && args[1] === "show" && failing ? { code: 1, stdout: "", stderr: "boom" } : undefined);
  expect((await a.call({ op: "init", items: ["First"] }).catch((error: Error) => ({ failed: true, text: error.message }))).text).toContain("boom");
  expect(a.calls.filter(args => args[0] === "create")).toEqual([]);
  failing = false;
  expect(await projectOfPlan(a)).toBe("localflaky");
});
on028("a repository with a remote reads and marks nothing of folders' projects, and takes the name Kata gives, marked or not", async () => {
  expect(await projectIn("plain", "localweb")).toBe("localweb");
  const dir = path.join(root, "cloned", "clone");
  mkdirSync(dir, { recursive: true });
  expect(Bun.spawnSync(["git", "init", "-q", dir]).exitCode).toBe(0);
  expect(Bun.spawnSync(["git", "-C", dir, "remote", "add", "origin", "https://github.com/co/localweb.git"]).exitCode).toBe(0);
  const a = at(["cloned", "clone"]);
  await a.call({ op: "view" });
  expect(a.calls.filter(args => args[0] === "projects")).toEqual([]);
  expect(await projectOfPlan(a)).toBe("localweb");
  expect(a.calls.filter(args => args[0] === "projects" && args[1] !== "list").map(args => args[1])).toEqual(["create"]);
});
on028("a plan recorded in a subfolder since deleted is still the repository's", async () => {
  const repo = path.join(root, "kept", "localdel");
  mkdirSync(repo, { recursive: true });
  expect(Bun.spawnSync(["git", "init", "-q", repo]).exitCode).toBe(0);
  await text(["projects", "create", "localdel"]);
  await issue("Old plan", { project: "localdel", meta: [`omp.workspace=${path.join(repo, "gone")}`] });
  expect(await projectIn("kept", "localdel")).toBe("localdel");
});
on028("the old name is not taken from a project attached to another folder, and a moved folder's plans stay the old project's", async () => {
  const bound = path.join(root, "owner", "localbound"), old = path.join(root, "guest", "localbound");
  mkdirSync(bound, { recursive: true }); mkdirSync(old, { recursive: true });
  await text(["init", "--project", "localbound"], bound);
  await issue("Old plan", { project: "localbound", meta: [`omp.workspace=${old}`] });
  expect(await projectIn("guest", "localbound")).toBe("guest-localbound");
  await text(["projects", "create", "localafar"]);
  await issue("Plan from another machine", { project: "localafar", meta: ["omp.workspace=/not/on/this/machine/localafar"] });
  expect(await projectIn("hub", "localafar")).toBe("hub-localafar");
});
on028("the status before a local folder's first plan says the project is chosen then, and names it once it is", async () => {
  const before = at(["status", "проект-status"]);
  const unchosen = await before.core.session.view(before.ctx);
  expect([unchosen.chosenLater, unchosen.project]).toEqual([true, undefined]);
  const project = await projectIn("status", "проект-status");
  const after = at(["status", "проект-status"]);
  expect((await after.core.session.view(after.ctx)).project).toBe(project);
});
// Writes a mark on the project the plugin is about to mark, between its list and its write.
function markedMeanwhile(folder: (root: string) => string) {
  let done = false;
  return async (args: string[]) => {
    if (done || args[0] !== "projects" || args[2] !== "set") return undefined;
    done = true;
    await text(["projects", "meta", "set", args[3], args[4], folder(args[5])]);
    return undefined;
  };
}
on028("another folder's mark landing first sends the plan to the next name, and the same folder's is used", async () => {
  expect(await projectOfPlan(at(["lost", "contest"], "0.28.0", markedMeanwhile(() => "/another/folder")))).toBe("lost-contest");
  expect(await projectOfPlan(at(["won", "agreed"], "0.28.0", markedMeanwhile(root => root)))).toBe("agreed");
});
on028("a folder whose every name is taken gets one with a digest", async () => {
  const archived = { code: 5, stdout: "", stderr: '{"error":{"kind":"conflict","code":"project_archived","message":"archived","exit_code":5}}\n' };
  const a = at(["crowded", "full"], "0.28.0", args => args[0] === "projects" && args[1] === "create" && !/-[0-9a-f]{8}$/.test(args.at(-1)!) ? archived : undefined);
  expect(await projectOfPlan(a)).toMatch(/^full-[0-9a-f]{8}$/);
});
test("a name Kata supplies is used as written, whether or not a ref can carry it, on every Kata version", async () => {
  for (const [name, version] of [["資料", "0.28.0"], ["Two Words", "0.27.0"]]) {
    const a = app({ cwd: outside, before: async (args: string[]) => refuseList(reworded(notInitializedProject(), '"project":"nope"', `"project":"${name}"`))(args) ?? reports(version!)(args) });
    expect(await projectOfPlan(a)).toBe(name!);
  }
});
test("a name that starts with a dash, whose refs Kata would read as options, is made readable", async () => {
  const a = app({ cwd: named("-dashed") });
  expect(await init(a)).toStartWith("dashed#");
});
// A folder whose `.kata.toml` names a project Kata does not have yet.
function named(name: string) {
  const dir = mkdtempSync(path.join(root, "toml-"));
  writeFileSync(path.join(dir, ".kata.toml"), `version = 1\n\n[project]\nname = ${JSON.stringify(name)}\n`);
  return dir;
}
test.each(["My Project", "プロジェクト"])("a plan, a delegate, a close and the parent's close work in the project %s", async name => {
  const dir = named(name), a = app({ cwd: dir });
  const parent = await init(a);
  expect(parent.startsWith(`${name}#`)).toBe(true);
  const rows = async () => (await show(parent)).children as { title: string; short_id: string; status: string }[];
  const second = `${name}#${(await rows()).find(c => c.title === "Second")!.short_id}`;
  const lead = a.ctx.sessionManager.getSessionId();
  await a.core.delegates.apply({ type: "started", id: "alpha", sessionId: "alpha", leadSessionId: lead, leadTeammate: (await show(second)).issue.metadata.teammate, teammate: "mate-alpha", text: 'Work on "Second".' });
  expect((await show(second)).issue.metadata.teammate).toBe("mate-alpha");
  expect((await a.call({ ...done, task: "First" })).failed).toBeUndefined();
  await kata(["close", second, "--done", "--message", message, "--evidence", EVIDENCE[0]!, "--teammate", "mate-alpha", "--json"], dir);
  await a.core.delegates.apply({ type: "exited", id: "alpha", outcome: "completed" });
  await a.call({ op: "view" });
  expect((await rows()).map(c => c.status)).toEqual(["closed", "closed"]);
  expect((await show(parent)).issue.status).toBe("closed");
});
// The plan an earlier version left in the readable stand-in of `name`.
async function leftBehind(name: string, standIn: string) {
  const dir = named(name);
  await text(["projects", "create", standIn]);
  const ref = `${standIn}#${await issue("Old plan", { project: standIn, meta: [`omp.workspace=${dir}`] })}`;
  return { dir, ref };
}
on028("a new session plans in the written name and is told once how to move the stand-in project's open work", async () => {
  const { dir, ref } = await leftBehind("Moved Name", "Moved-Name");
  const a = app({ cwd: dir });
  const made = await a.call({ op: "init", items: ["First"] });
  expect(planParent(made).startsWith("Moved Name#")).toBe(true);
  expect(made.text).toContain(`\`kata move ${shellRef(ref)} 'Moved Name'\``);
  expect((await a.call({ op: "view" })).text).not.toContain("kata move");
});
on028("before the written name exists, the line makes the project and then moves the plan, never renaming the stand-in", async () => {
  const { dir, ref } = await leftBehind("Fresh Name", "Fresh-Name");
  const told = (await app({ cwd: dir }).call({ op: "view" })).text;
  expect(told).toContain(`\`kata projects create -- 'Fresh Name'\`, \`kata move ${shellRef(ref)} 'Fresh Name'\``);
  expect(told).not.toContain("projects rename");
});
on028("a stand-in project holding none of the folder's open work is not mentioned", async () => {
  await leftBehind("Other Folder", "Other-Folder");
  const made = await app({ cwd: named("Other Folder") }).call({ op: "init", items: ["First"] });
  expect(made.text).not.toContain("Other-Folder");
});
on028("only the folder's own plans are named, at most five and a count of the rest", async () => {
  const { dir } = await leftBehind("Shared Name", "Shared-Name");
  const theirs = await issue("Their plan", { project: "Shared-Name", meta: ["omp.workspace=/another/folder"] });
  for (let i = 0; i < 6; i++) await issue(`Old plan ${i}`, { project: "Shared-Name", meta: [`omp.workspace=${dir}`] });
  const told = (await app({ cwd: dir }).call({ op: "view" })).text!;
  expect(told).not.toContain(`Shared-Name#${theirs}`);
  expect(told.match(/`kata move /g)).toHaveLength(5);
  expect(told).toContain("and 2 more");
});
on028("a move told on a view is not told again when the first plan makes the written project", async () => {
  const { dir, ref } = await leftBehind("Early Name", "Early-Name");
  const a = app({ cwd: dir });
  expect((await a.call({ op: "view" })).text).toContain(`\`kata move ${shellRef(ref)} 'Early Name'\``);
  expect((await a.call({ op: "init", items: ["First"] })).text).not.toContain("kata move");
});
on028("each stand-in with the folder's open work is reported", async () => {
  const { dir, ref } = await leftBehind("Café Plan", "Café-Plan");
  await text(["projects", "create", "Caf-Plan"]);
  const older = `Caf-Plan#${await issue("Older plan", { project: "Caf-Plan", meta: [`omp.workspace=${dir}`] })}`;
  const told = (await app({ cwd: dir }).call({ op: "view" })).text!;
  for (const each of [ref, older]) expect(told).toContain(`\`kata move ${shellRef(each)} ${shellRef("Café Plan")}\``);
  expect(told.match(/`kata projects create /g)).toHaveLength(1);
});
on028("a stand-in with nothing of the folder's left is read once a session", async () => {
  await text(["projects", "create", "Quiet-Name"]);
  const a = app({ cwd: named("Quiet Name") });
  await a.call({ op: "view" });
  await a.call({ op: "view" });
  expect(a.calls.filter(args => args[0] === "list" && args.includes("Quiet-Name"))).toHaveLength(1);
});
test("a resumed session whose plan is in the stand-in project stays there", async () => {
  const dir = named("Resumed-Stand"), a = app({ cwd: dir });
  const parent = await init(a);
  writeFileSync(path.join(dir, ".kata.toml"), 'version = 1\n\n[project]\nname = "Resumed Stand"\n');
  const b = app({ cwd: dir, entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  expect(planParent(await b.call({ op: "append", items: ["Later"] }))).toBe(parent);
  const kept = (await kata(["list", "--project", "Resumed-Stand", "--json"])).issues.map((i: { title: string }) => i.title);
  expect(kept).toContain("Later");
});
test("a plan made while Kata was unreachable replays into the written name", async () => {
  let off = true;
  const a = app({ cwd: named("Outage Name"), before: () => off ? down() : undefined });
  expect((await a.call({ op: "init", items: ["First"] })).text).toContain("Session-local");
  off = false;
  expect(planParent(await a.call({ op: "append", items: ["Later"] }))).toStartWith("Outage Name#");
});
on028("a name that starts with a dash and has no letter a ref can carry keeps apart from other names", async () => {
  expect(await projectOfPlan(app({ cwd: named("-資料") }))).toMatch(/^workspace-[0-9a-f]{8}$/);
});
test("an older Kata keeps one project per folder name", async () => {
  expect(await projectOfPlan(at(["old", "Ünï café"], "0.27.0"))).toBe("n-caf");
  expect(await projectOfPlan(at(["other", "Ünï café"], "0.27.0"))).toBe("n-caf");
});
test("an unregistered project .kata.toml names is planned in as written", async () => {
  const a = app({ cwd: outside, before: refuseList(reworded(notInitializedProject(), '"project":"nope"', '"project":"Проект"')) });
  expect(await init(a)).toMatch(/^Проект#/);
});

// A person can delete the automatic parent (Kata 0.22's TUI does it with X). The plan goes with it; its tasks stay.
test("after the automatic parent is deleted, init says so, creates a new parent and leaves the old tasks alone", async () => {
  const a = app(); const parent = await init(a); const first = await child(parent, "First");
  await deleteIssue(parent);
  const fresh = await a.call({ op: "init", items: ["Fresh"] });
  expect(fresh.failed).toBeFalsy();
  expect(fresh.text).toContain(`${parent} was deleted`);
  const next = planParent(fresh);
  expect(next).not.toBe(parent);
  expect((await show(next)).children.map((c: any) => c.title)).toEqual(["Fresh"]);
  expect((await issueOf(first)).status).toBe("open");
});
test("a deleted automatic parent is reported on every op beside ticket items, until a ticket-only init starts a new plan", async () => {
  const ticket = `reliability-test#${await issue("Deletion notice ticket")}`;
  const a = app(); const parent = await init(a, ["First", `${ticket}: check it`]);
  await deleteIssue(parent);
  const finished = await a.call({ ...done, task: "First" });
  expect(finished.failed).toBeDefined();
  expect(finished.text).toContain(`${parent} was deleted`);
  const view = await a.call({ op: "view" });
  expect(view.failed).toBeFalsy();
  expect(view.text).toContain(`${parent} was deleted`);
  expect(tasksOf(view).map(t => t.content)).toEqual([`${ticket}: check it`]);
  const restarted = await a.call({ op: "init", items: [`${ticket}: check it`] });
  expect(restarted.text).toContain(`${parent} was deleted`);
  expect((await a.call({ op: "view" })).text).not.toContain("was deleted");
});
// The session's automatic parents Kata still has (a deleted one is left out).
const parentsOf = (a: { ctx: any }) => sessionParents("omp", a.ctx.sessionManager.getSessionId(), true);
test("a session resumed after its automatic parent was deleted reports it and starts a new plan on init", async () => {
  const a = app(); const parent = await init(a);
  await deleteIssue(parent);
  const b = app({ entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  const resumed = await b.call({ op: "view" });
  expect(resumed.failed).toBeFalsy();
  expect(resumed.text).toContain(`${parent} was deleted`);
  expect(await init(b, ["Fresh"])).not.toBe(parent);
});
test("a deletion noticed at shutdown is still reported after a resume, in todo and /todo", async () => {
  const a = app(); const parent = await init(a);
  await deleteIssue(parent);
  await a.core.session.shutdown(a.ctx);
  const b = app({ entries: a.entries, sid: a.ctx.sessionManager.getSessionId() });
  expect((await b.core.todo.command(b.ctx, "")).text).toContain(`${parent} was deleted`);
  expect((await b.call({ op: "view" })).text).toContain(`${parent} was deleted`);
});
test("append after the automatic parent is deleted asks for init and creates no parent", async () => {
  const a = app(); const parent = await init(a);
  await deleteIssue(parent);
  const appended = await a.call({ op: "append", items: ["Later"] });
  expect(appended.failed).toBeDefined();
  expect(appended.text).toContain(`${parent} was deleted`);
  expect(appended.text).toContain("op=init");
  expect(await parentsOf(a)).toEqual([]);
});
test("init refuses to drop the open tasks of a deleted parent that was restored meanwhile", async () => {
  const a = app(); const parent = await init(a); const first = await child(parent, "First");
  await deleteIssue(parent);
  await a.call({ op: "view" });
  await kata(["restore", parent, "--json"]);
  expect((await a.call({ op: "init", items: ["Fresh"] })).failed).toBeDefined();
  expect((await issueOf(first)).status).toBe("open");
});
test("a deleted explicit parent stays an error and no automatic parent replaces it", async () => {
  const ref = `reliability-test#${await issue("Explicit parent to delete")}`;
  const a = app();
  expect((await a.call({ op: "init", ref, items: ["First"] })).failed).toBeUndefined();
  await deleteIssue(ref);
  expect((await a.call({ op: "view" })).failed).toBeDefined();
  expect((await a.call({ op: "init", items: ["Fresh"] })).failed).toBeDefined();
  expect(await parentsOf(a)).toEqual([]);
});
test("a deleted automatic parent's pending task closes never run, also when the retry timer fires first", async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const fires: (() => void)[] = [];
  Object.assign(a.ctx, { setTimeout: (fire: () => void) => fires.push(fire), clearTimer: () => {} });
  const parent = await init(a); const first = await child(parent, "First");
  expect((await a.call({ ...done, task: "First" })).text).toContain(retryNote);
  await deleteIssue(parent);
  closes.release();
  // The timer's drain runs in the serial queue; the view after it waits for it.
  await later(async () => { fires.at(-1)!(); await a.call({ op: "view" }); });
  expect((await issueOf(first)).status).toBe("open");
});

test("a todo call's Kata calls serve its own context while another event moves the latest one", async () => {
  const mover: { ctx?: any; moved?: boolean; movedAt?: number } = {};
  const a = app({ before: (args: string[]) => {
    if (args[0] !== "meta" || mover.moved) return undefined;
    mover.moved = true;
    mover.movedAt = a.contexts.length;
    void a.core.tools.call(mover.ctx);
    return undefined;
  } });
  await init(a);
  mover.ctx = { ...a.ctx, sessionManager: { ...a.ctx.sessionManager, getSessionId: () => "other-event" } };
  mover.moved = false;
  a.contexts.length = 0;
  expect((await a.call({ op: "start", task: "Second" })).failed).toBeUndefined();
  expect(mover.moved).toBe(true);
  expect(a.contexts.length).toBeGreaterThan(mover.movedAt!);
  expect(a.contexts.every(ctx => ctx === a.ctx)).toBe(true);
});

test("a batch is one job: its todo calls run inside it in order, and a call made meanwhile waits for the whole batch", async () => {
  const a = app(); await init(a);
  const order: string[] = [];
  const gate = Promise.withResolvers<void>();
  const batch = a.core.todo.batch(a.ctx, async job => {
    await gate.promise;
    order.push("batch: start");
    expect((await a.call({ op: "start", task: "Second" }, job)).failed).toBeUndefined();
    order.push("batch: started Second");
    expect((await a.call({ op: "start", task: "First" }, job)).failed).toBeUndefined();
    order.push("batch: started First");
    return "done";
  });
  // Made from outside the batch while it holds the queue: on its own it would run between the batch's two calls.
  const outside = a.call({ op: "view" }).then(result => { order.push(`outside: ${tasksOf(result).map(t => t.status).join()}`); });
  gate.resolve();
  expect(await batch).toBe("done");
  await outside;
  expect(order).toEqual(["batch: start", "batch: started Second", "batch: started First", "outside: in_progress,pending"]);
});
test("a delegate check made with a batch's job runs inside the batch instead of queueing behind it", async () => {
  const a = app(); await init(a);
  const batch = a.core.todo.batch(a.ctx, async job => {
    const reserved = await a.core.delegates.check(["Work nothing the plan names"], "batch-call", undefined, job);
    expect((await a.call({ op: "view" }, job)).failed).toBeUndefined();
    return reserved.length;
  });
  // A check that queued behind its own batch would never settle.
  expect(await finishes(batch)).toBe(true);
  expect(await batch).toBe(1);
  a.core.delegates.release("batch-call");
});

test("a job held after its batch ended queues like any other call", async () => {
  const a = app(); await init(a);
  let held!: Job;
  await a.core.todo.batch(a.ctx, async job => { held = job; });
  const call = a.call({ op: "view" }, held);
  expect(await finishes(call)).toBe(true);
  expect((await call).failed).toBeUndefined();
});

test("a turn's inbox section shows a request sent while an earlier inbox read was still answering", async () => {
  // A delegate's prompt waits up to 3 s for the inbox, so the held read below decides the result, not the machine's speed.
  const note = `inflight-note-${++seq}`;
  // The lead's setting only opts delegates in; a delegate reads its own address.
  const previousUser = process.env.KATA_INBOX_USER;
  process.env.KATA_INBOX_USER = "actor-a/inflight-lead";
  try {
    let holding = true;
    const answered = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
    const a = app({ isMain: () => false, before: async (args: string[]) => {
      if (args[0] !== "inbox" || !holding) return undefined;
      // The first read answers from before the notify, but only once the second turn has started.
      holding = false;
      const out = await run(args, cwd);
      answered.resolve();
      await released.promise;
      return out;
    } });
    await a.core.delegates.start({ id: "inflight-delegate", sessionId: a.ctx.sessionManager.getSessionId(), leadSessionId: "inflight-lead", text: "Survey the tree", untracked: true });
    const ref = await issue("In-flight inbox read");
    const first = a.core.session.beforePrompt(a.ctx);
    await answered.promise;
    // The delegate's own address, as its first read asked for it.
    const address = a.calls.find(c => c[0] === "inbox")![2];
    expect(address).toMatch(/^actor-a\/.+/);
    await kata(["notify", ref, "--to", address, "--message", note, "--json"]);
    const second = a.core.session.beforePrompt(a.ctx);
    released.resolve();
    expect((await first).sections.inbox ?? "").not.toContain(note);
    expect((await second).sections.inbox).toContain(note);
    await kata(["notify", ref, "--to", address, "--clear", "--json"]);
  } finally {
    if (previousUser === undefined) delete process.env.KATA_INBOX_USER; else process.env.KATA_INBOX_USER = previousUser;
  }
});
for (const [title, forgotten, kept] of [
  ["a context reset that lands while the inbox is being read is not undone by the read", undefined, false],
  ["another recipient's reset that lands while the lead's inbox is being read leaves the lead's delivered mark", "subagent-x", true],
] as const) test(title, async () => {
  const note = `forget-note-${++seq}`;
  const previous = { user: process.env.KATA_INBOX_USER, poll: process.env.KATA_INBOX_POLL_SECONDS };
  process.env.KATA_INBOX_USER = "actor-a/forget-lead";
  process.env.KATA_INBOX_POLL_SECONDS = "0";
  try {
    let holding = false;
    const reading = Promise.withResolvers<void>(), released = Promise.withResolvers<void>();
    const a = app({ before: async (args: string[]) => {
      if (args[0] !== "inbox" || !holding) return undefined;
      holding = false;
      const out = await run(args, cwd);
      reading.resolve();
      await released.promise;
      return out;
    } });
    const ref = await issue("Forgotten inbox");
    const first = await a.core.session.inboxDue(a.ctx);
    const address = a.calls.find(c => c[0] === "inbox")![2];
    await kata(["notify", ref, "--to", address, "--message", note, "--json"]);
    const second = await a.core.session.inboxDue(a.ctx);
    expect(second.text).toContain(note);
    second.mark();
    await kata(["notify", ref, "--to", address, "--clear", "--json"]);
    holding = true;
    const third = a.core.session.inboxDue(a.ctx);
    await reading.promise;
    a.core.session.forgetTold(forgotten);
    released.resolve();
    await third;
    const delivered = a.core.session.ledger.inbox("lead").delivered;
    if (kept) expect(delivered).toContain(note); else expect(delivered).toBeUndefined();
    void first;
  } finally {
    for (const [key, value] of [["KATA_INBOX_USER", previous.user], ["KATA_INBOX_POLL_SECONDS", previous.poll]] as const) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});
test("/todo ref makes an issue the plan parent on a host that does not mirror its list", async () => {
  const other = app(); const p = await init(other, ["Existing"]);
  const a = app();
  const said = await a.core.todo.command(a.ctx, `ref ${p}`);
  expect(said).toEqual({ text: `${p} is now this plan's parent.`, changed: false });
  expect(planParent((await a.call({ op: "view" })))).toBe(p);
});

test("a plain task close Kata refuses for lack of confirmation tells the model to cite confirmed evidence in todo done, and the user's /todo done a kata close of their own", async () => {
  const refused = { code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "conflict", code: "confirmation_required", message: "verify.required=true requires confirmed evidence", exit_code: 5 } })}\n` };
  const a = app({ before: (args: string[]) => args[0] === "close" ? refused : undefined });
  await init(a, ["Needs confirming", "Needs confirming too"]);
  const result = await a.call({ ...done, task: "Needs confirming" });
  expect(result.failed).toBeDefined();
  expect(result.text).toContain("confirmed:c:<claim>");
  expect(result.text).not.toContain("kata close");
  const said = await a.core.todo.command(a.ctx, "done Needs confirming too");
  expect(said.text).toContain("kata close");
  expect(said.text).toContain("--message");
  expect(said.text).toContain("--confirmed c:<claim>");
  expect(said.text).not.toContain("todo done");
});

test("who a refused close is worded for is whoever asked, never a call that came before: a retry's give-up carries neither the model's nor the user's instruction", async () => {
  const refused = { code: 5, stdout: "", stderr: `${JSON.stringify({ error: { kind: "conflict", code: "confirmation_required", message: "verify.required=true requires confirmed evidence", exit_code: 5 } })}\n` };
  let mode: "throttle" | "refuse" = "throttle";
  const a = app({ before: (args: string[]) => args[0] === "close" ? mode === "throttle" ? siblingThrottle() : refused : undefined });
  const p = await init(a, ["Deferred by the user", "Closed by the model"]);
  const deferred = await child(p, "Deferred by the user");
  expect((await a.core.todo.command(a.ctx, "done Deferred by the user")).text).toContain(retryNote);
  mode = "refuse";
  await a.call({ op: "view" });
  for (let i = 0; i < 4; i++) await later(() => a.call({ op: "view" }));
  const gaveUp = (await show(deferred)).comments.map((c: any) => c.body).find((body: string) => body.includes("gave up closing"));
  expect(gaveUp).toContain("without confirmation");
  expect(gaveUp).not.toContain("mark it done again");
  expect(gaveUp).not.toContain("kata close");
  expect(gaveUp).not.toContain("..");
  const model = await a.call({ ...done, task: "Closed by the model" });
  expect(model.text).toContain("confirmed:c:<claim>");
  expect(model.text).not.toContain("kata close");
});

test("a closed child's confirmed evidence is cited on the automatic parent as an external account, never as a confirmed handle", async () => {
  const a = app({ before: async (args: string[]) => {
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    for (const event of data.events) if (event.type === "issue.closed") event.payload.evidence = [{ type: "confirmed", comment: "01CLAIMCOMMENTUID" }];
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Confirmed elsewhere"]);
  await a.call({ ...done, task: "Confirmed elsewhere" });
  await a.call({ op: "list" });
  const close = a.calls.filter(args => args[0] === "close" && args[1] === p).at(-1)!;
  const values = close.flatMap((arg, i) => close[i - 1] === "--evidence" ? [arg] : []);
  expect(values.some(v => /^external:confirmed evidence 01CLAIMCOMMENTUID on /.test(v))).toBe(true);
  expect(values.some(v => v.startsWith("confirmed:"))).toBe(false);
});

// Kata re-reads a cited file at the parent's close and refuses it when the file is gone, so the parent names the file as external evidence and never cites `file:`.
const fileEvidence = { type: "file", file: { source: "docs", path: "a.md", origin: "o", size: 1, sha256: "ab12" } };
test("a closed child's file evidence is cited on the automatic parent as external evidence naming the file and its hash, and the parent closes", async () => {
  const a = app({ before: async (args: string[]) => {
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    for (const event of data.events) if (event.type === "issue.closed") event.payload.evidence.push(fileEvidence);
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Cited a file"]);
  await a.call({ ...done, task: "Cited a file" });
  await a.call({ op: "list" });
  const close = a.calls.filter(args => args[0] === "close" && args[1] === p).at(-1)!;
  const values = close.flatMap((arg, i) => close[i - 1] === "--evidence" ? [arg] : []);
  expect(values.some(v => v.startsWith("file:"))).toBe(false);
  expect(values.some(v => v.startsWith("external:file docs:a.md (sha256 ab12) on "))).toBe(true);
  expect(values.some(v => v.startsWith("external:file evidence"))).toBe(false);
  expect((await show(p)).issue.status).toBe("closed");
});

test("an automatic parent of audits names a child's file evidence in its close message, cites no file, and does not call the type unknown", async () => {
  let childRef = "";
  const a = app({ before: async (args: string[]) => {
    // The child closes as an audit that found nothing, as a delegate's own close would.
    if (args[0] === "close" && args[1] === childRef) return run(["close", childRef, "--audit-no-change", "--message", "Audited the current implementation and verified no additional changes were required.", "--reviewed", "README.md", "--evidence", "no-change-audit:Existing behavior already satisfies the specification", "--json"]);
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    for (const event of data.events) if (event.type === "issue.closed") event.payload.evidence.push(fileEvidence);
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Audited a file"]);
  childRef = await child(p, "Audited a file");
  await a.call({ ...done, task: "Audited a file" });
  await a.call({ op: "list" });
  const close = a.calls.filter(args => args[0] === "close" && args[1] === p).at(-1)!;
  const values = close.flatMap((arg, i) => close[i - 1] === "--evidence" ? [arg] : []);
  expect(close).toContain("--audit-no-change");
  expect(values.some(v => v.startsWith("file:") || v.startsWith("external:"))).toBe(false);
  expect(close.join(" ")).toContain("file docs:a.md (sha256 ab12) on ");
  expect(close.join(" ")).not.toContain("does not know the evidence type");
  expect((await show(p)).issue.status).toBe("closed");
});

test("the comment on a parent held by an evidence-free child is posted once across later audit passes, and names who closed it", async () => {
  const a = app({ before: async (args: string[]) => {
    if (args[0] !== "events") return;
    const out = await run(args); const data = JSON.parse(out.stdout);
    delete data.events[0].payload.evidence;
    return { ...out, stdout: JSON.stringify(data) };
  } });
  const p = await init(a, ["Closed elsewhere"]);
  await a.call({ ...done, task: "Closed elsewhere" });
  await a.call({ op: "list" });
  await text(["meta", "set", p, "touched", "yes"]);
  await a.call({ op: "list" });
  const notes = (await show(p)).comments.filter((c: any) => /with no evidence/.test(c.body));
  expect(notes.length).toBe(1);
  expect(notes[0].body).toContain("actor-a");
});

// Four tasks of one phase, so what goes wrong is in the middle of the list.
const FOUR = ["One", "Two", "Three", "Four"];
async function four(a: ReturnType<typeof app>) {
  const parent = await init(a, FOUR);
  return { parent, refs: await Promise.all(FOUR.map(title => child(parent, title))) };
}
const phaseCall = (op: "done" | "drop" | "rm" | "replace") => op === "replace" ? { op: "init", items: ["Fresh"], replace: true }
  : { op, phase: "Tasks", message: op === "done" ? message : "Dropping the whole phase now.", ...(op === "done" ? { evidence: EVIDENCE } : {}) };

for (const op of ["done", "drop", "rm", "replace"] as const) test(`a ${op} over a list with an open sub-issue under its third task is refused before anything is written`, async () => {
  const a = app(); const { parent, refs } = await four(a);
  await issue(`Sub-issue blocking ${op}`, { parent: refs[2] });
  const before = await Promise.all(refs.map(issueOf));
  const result = await a.call(phaseCall(op));
  expect(result.failed).toBeDefined();
  expect(result.text).toContain(refs[2]!);
  expect(await Promise.all(refs.map(issueOf))).toEqual(before);
  expect((await show(parent)).children).toHaveLength(FOUR.length);
});

for (const op of ["done", "drop", "rm", "replace"] as const) test(`a ${op} goes past a close Kata delays in the middle of the list and says so`, async () => {
  let second = "";
  const closes = throttled(args => args[1] === second);
  const a = app({ before: closes.before }); const { refs } = await four(a);
  second = refs[1]!;
  const result = await a.call(phaseCall(op));
  expect(result.failed, result.text).toBeUndefined();
  expect(result.text).toContain(retryNote);
  expect((await Promise.all(refs.map(issueOf))).map(i => i.status)).toEqual(["closed", "open", "closed", "closed"]);
  if (op !== "replace") return;
  // The delayed close is no task left out of the next plan.
  const next = await a.call({ op: "init", items: ["Fresh"] });
  expect(next.failed, next.text).toBeUndefined();
});

test("a ticket item's done comment is written with its close, and a restarted item gets a comment of its own", async () => {
  const first = await issue("Refused close ticket"), second = await issue("Restarted ticket");
  let refuse = true;
  const a = app({ before: (args: string[]) => args[0] === "close" && refuse ? internalFailure("evidence rejected") : undefined });
  const only = `reliability-test#${first}: finish it`, early = `reliability-test#${second}: early step`, late = `reliability-test#${second}: late step`;
  await init(a, [only, early, late]);
  const comments = async (short: string) => ((await show(`reliability-test#${short}`)).comments ?? []).map((c: { body: string }) => c.body).filter((body: string) => body.startsWith("Todo item"));
  expect((await a.call({ ...done, task: only })).failed).toBeDefined();
  expect(await comments(first)).toEqual([]);
  refuse = false;
  expect((await a.call({ ...done, task: only })).failed).toBeUndefined();
  expect(await comments(first)).toHaveLength(1);
  expect((await a.call({ ...done, task: early })).failed).toBeUndefined();
  expect((await a.call({ op: "start", task: early })).failed).toBeUndefined();
  expect((await a.call({ ...done, task: early, evidence: ["test:bun test second run"] })).failed).toBeUndefined();
  expect((await comments(second)).at(-1)).toContain("test:bun test second run");
  expect(await comments(second)).toHaveLength(2);
});

on028("an owed ticket close that is dropped posts its done comment and opens the item again, and a new done closes the ticket", async () => {
  const ticket = await issue("Dropped owed close");
  const closes = throttled();
  const a = app({ before: closes.before });
  const item = `reliability-test#${ticket}: finish it`;
  await init(a, [item]);
  const ref = `reliability-test#${ticket}`;
  const comments = async () => ((await show(ref)).comments ?? []).map((c: { body: string }) => c.body).filter((body: string) => body.startsWith("Todo item done"));
  expect((await a.call({ ...done, task: item })).text).toContain("delayed closing");
  expect(await comments()).toEqual([]);
  await kata(["edit", ref, "--body", "The requirement changed.", "--json"]);
  closes.release();
  const told = await a.call({ op: "view" });
  expect(told.text).toContain("is open again");
  expect(await comments()).toHaveLength(1);
  expect(tasksOf(told).map(t => t.status)).toEqual(["pending"]);
  await later(async () => { expect((await a.call({ ...done, task: item, evidence: ["test:bun test again"] })).failed).toBeUndefined(); });
  expect((await issueOf(ref)).status).toBe("closed");
});

test("an owed ticket close somebody else's close overtakes still leaves the done comment on the ticket", async () => {
  const ticket = await issue("Overtaken owed close");
  const a = app({ before: throttled().before });
  const item = `reliability-test#${ticket}: finish it`, ref = `reliability-test#${ticket}`;
  await init(a, [item]);
  await a.call({ ...done, task: item });
  await kata(["close", ref, "--wontfix", "--message", "Somebody else retired this ticket after reviewing the outstanding work on it.", "--json"]);
  await a.call({ op: "view" });
  expect(((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Todo item done"))).toHaveLength(1);
});

for (const [name, fail] of [["refusal", () => internalFailure("close rejected")], ["outage", daemonUnavailable]] as const) test(`an ${name} in the middle of a phase done says what closed and what is left`, async () => {
  let third = "";
  const a = app({ before: (args: string[]) => args[0] === "close" && args[1] === third ? fail() : undefined });
  const { refs } = await four(a);
  third = refs[2]!;
  const result = await a.call(phaseCall("done"));
  expect(result.failed).toBeDefined();
  expect(result.text).toContain(name === "outage" ? `Done: "One", "Two".` : `Done: "One", "Two", "Four".`);
  expect(result.text).toContain(name === "outage" ? `Not tried: "Four".` : `Refused "Three"`);
  if (name === "refusal") expect((await issueOf(refs[3]!)).status).toBe("closed");
});

test("a replace a refusal stops part way says the new plan was not made", async () => {
  let third = "";
  const a = app({ before: (args: string[]) => args[0] === "close" && args[1] === third ? internalFailure("close rejected") : undefined });
  const { parent, refs } = await four(a);
  third = refs[2]!;
  const result = await a.call(phaseCall("replace"));
  expect(result.failed).toBeDefined();
  expect(result.text).toContain("The new plan was not made.");
  expect((await show(parent)).children.map((c: { title: string }) => c.title)).not.toContain("Fresh");
});

on028("a done whose delayed close is edited before it lands is not closed, and is told", async () => {
  const closes = throttled();
  const a = app({ before: closes.before });
  const ref = await child(await init(a), "First");
  await a.call({ ...done, task: "First" });
  await kata(["edit", ref, "--body", "The requirement changed.", "--json"]);
  closes.release();
  let text = "";
  await later(async () => { text = (await app({ entries: a.entries, sid: a.ctx.sessionManager.getSessionId() }).call({ op: "view" })).text; });
  expect((await issueOf(ref)).status).toBe("open");
  expect(text).toContain("was dropped because");
});

test("a restarted ticket item's drop takes a new reason", async () => {
  const ticket = await issue("Dropped twice");
  const a = app();
  const item = `reliability-test#${ticket}: try it`, ref = `reliability-test#${ticket}`;
  await init(a, [item]);
  expect((await a.call({ op: "drop", task: item, message: "First reason to leave it." })).failed).toBeUndefined();
  expect((await a.call({ op: "start", task: item })).failed).toBeUndefined();
  expect((await a.call({ op: "drop", task: item, message: "Second, different reason." })).failed).toBeUndefined();
  expect(JSON.stringify((await show(ref)).comments)).toContain("Second, different reason.");
});

test("a delayed ticket done that lands starts the next task", async () => {
  const ticket = await issue("Delayed then next");
  const closes = throttled();
  const a = app({ before: closes.before });
  const item = `reliability-test#${ticket}: finish it`;
  await init(a, [item, "After it"]);
  expect((await a.call({ op: "start", task: item })).failed).toBeUndefined();
  expect((await a.call({ ...done, task: item })).text).toContain("delayed closing");
  closes.release();
  let view: TodoResult | undefined;
  await later(async () => { view = await a.call({ op: "view" }); });
  expect((await issueOf(`reliability-test#${ticket}`)).status).toBe("closed");
  expect(tasksOf(view!).find(t => t.content === "After it")!.status).toBe("in_progress");
});

on028("a dropped ticket close whose comment landed unanswered still opens the item again", async () => {
  const ticket = await issue("Unanswered done comment");
  const closes = throttled();
  let lost = true;
  const a = app({ before: async (args: string[]) => {
    if (args[0] === "comment" && lost && args.some(arg => arg.startsWith("Todo item done"))) { lost = false; await run(args); return internalFailure("no answer"); }
    return closes.before(args);
  } });
  const item = `reliability-test#${ticket}: finish it`, ref = `reliability-test#${ticket}`;
  await init(a, [item]);
  await a.call({ ...done, task: item });
  await kata(["edit", ref, "--body", "The requirement changed.", "--json"]);
  await a.call({ op: "view" });
  const told = await a.call({ op: "view" });
  expect(tasksOf(told).map(t => t.status)).toEqual(["pending"]);
  expect(((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Todo item done"))).toHaveLength(1);
});

test("a step added to a ticket whose close is owed leaves the done step done, and its own done closes the ticket", async () => {
  const ticket = await issue("Step added late");
  const closes = throttled();
  const a = app({ before: closes.before });
  const first = `reliability-test#${ticket}: first step`, second = `reliability-test#${ticket}: second step`, ref = `reliability-test#${ticket}`;
  await init(a, [first]);
  await a.call({ ...done, task: first });
  const added = await a.call({ op: "append", items: [second] });
  expect(added.text).toContain(`closes when "${second}" is done; a drop leaves it open`);
  expect(tasksOf(added).map(t => t.status)).toEqual(["completed", "pending"]);
  closes.release();
  expect((await a.call({ ...done, task: second })).failed).toBeUndefined();
  expect((await issueOf(ref)).status).toBe("closed");
});

test("an owed close of a ticket deleted meanwhile is given up, told and no longer owed", async () => {
  const ticket = await issue("Deleted while owed");
  const a = app({ before: throttled().before });
  const item = `reliability-test#${ticket}: finish it`;
  await init(a, [item]);
  await a.call({ ...done, task: item });
  await deleteIssue(`reliability-test#${ticket}`);
  const texts: string[] = [];
  for (let i = 0; i < 4; i++) texts.push((await a.call({ op: "view" })).text);
  expect(texts.join("\n")).toContain("could not be posted");
  expect(a.entries.filter(e => e.customType === snapshotEntry("omp")).at(-1).data.pendingCloses).toBeUndefined();
  expect(tasksOf(await a.call({ op: "view" })).map(t => t.status)).toEqual(["completed"]);
  // The ticket takes no more writes, so nothing about the item may need one.
  for (const call of [{ op: "drop", task: item, message: "The ticket is gone." }, { op: "init", items: ["Fresh"], replace: true }]) {
    const result = await a.call(call);
    expect(result.failed, result.text).toBeUndefined();
  }
});
