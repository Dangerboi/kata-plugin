import { afterEach, beforeAll, expect, jest, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { eventually, holdKata, memoryDelegateStore, realKata, unique, until } from "../support/kata-fixture";
import { ompHost } from "./omp-host";
import { nodePlatform, spawnDetached } from "../../core/node-host";
import { createKataCore } from "../../core/kata-core";
import { LIMITS } from "../../core/limits";
import { recordStore, teammateFor, type DelegateRecord } from "../../core/delegates";
const store = realKata({ prefix: "omp-attention", author: "v2-builder", project: "omptest", adopt: true });
const { binary, scratch, cwd, env, run, text, kata } = store;
mkdirSync(path.join(cwd, "sub"));
const issue = async () => {
  const ref = `omptest#${await store.issue("OMP attention lead")}`;
  await text(["claim", ref]); return ref;
};
const kataRun = (args: string[], opts: Parameters<NonNullable<Parameters<typeof ompHost>[0]["run"]>>[1]) => run(args, opts.cwd, opts.timeout, opts.env, opts.input);
const apps: ReturnType<typeof ompHost>[] = [];
function host(before?: Parameters<typeof ompHost>[0]["before"], dir = cwd) {
  const app = ompHost({ cwd: dir, sid: `attention-${unique()}`, before, run: kataRun });
  apps.push(app); return app;
}
beforeAll(async () => { await text(["agent-hook", "install", "pi", "--scope", "project", "--executable", binary]); });
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); });

test("OMP publishes the native marker before session_start returns", async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  const held = holdKata(args => args[1] === "attention-native" && args[3] === "start");
  const app = host(held.before);
  const start = app.event("session_start"); await held.entered; held.release(); await start;
  const route = await kata(["daemon", "locate", "--json"]);
  expect(process.env.KATA_ATTENTION_HOST).toBeDefined();
  expect(JSON.parse(process.env.KATA_ATTENTION_HOST!)).toEqual({ pid: process.pid, identity: JSON.stringify({ ref, daemon: route.request_base_url || route.address, cwd }) });
  await app.event("session_shutdown"); expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
});

test("the attention start and daemon locate waits follow Kata's own KATA_HTTP_TIMEOUT where it is longer, up to the host's shutdown bound", async () => {
  for (const [timeout, start, locate] of [[undefined, LIMITS.attentionStartHookMs, LIMITS.daemonLocateMs], ["2s", LIMITS.attentionStartHookMs, 2000], ["5m", LIMITS.httpWaitCapMs, LIMITS.httpWaitCapMs]] as const) {
    const ref = await issue(); process.env.KATA_REF = ref;
    if (timeout) process.env.KATA_HTTP_TIMEOUT = timeout; else delete process.env.KATA_HTTP_TIMEOUT;
    const waits = new Map<string, number>();
    const app = host((args, opts) => {
      const name = args[0] === "daemon" ? "locate" : args[1] === "attention-native" ? args[3] : undefined;
      if (name && !waits.has(name)) waits.set(name, opts.timeout);
      return undefined;
    });
    await app.event("session_start");
    await app.event("session_shutdown");
    delete process.env.KATA_HTTP_TIMEOUT;
    expect(waits.get("start")).toBe(start);
    expect(waits.get("locate")).toBe(locate);
  }
});

function switched(app: ReturnType<typeof host>, id: string, parentSession?: string) {
  const sm = app.ctx.sessionManager;
  return { ...app.ctx, sessionManager: { getSessionFile: () => sm.getSessionFile(), getEntries: () => sm.getEntries(), getBranch: () => sm.getBranch(), getHeader: () => parentSession ? { parentSession } : sm.getHeader(), getSessionId: () => id } };
}

function heldBind() {
  const held = holdKata(args => args[0] === "show");
  return { app: host(held.before), held };
}

for (const phase of ["show", "start"] as const) test(`shutdown queued during ${phase} startup ends the pending baseline`, async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  const held = holdKata(args => phase === "show" ? args[0] === "show" : args[1] === "attention-native" && args[3] === "start");
  const app = host(held.before);
  const start = app.event("session_start"); await held.entered;
  const stop = app.event("session_shutdown");
  try {
    held.release(); await Promise.all([start, stop]);
    expect(app.calls.filter(a => a[1] === "attention-native").map(a => a[3])).toEqual(["start", "end"]);
    expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
    await eventually(async () => (await attention(ref)).state, "needs-human");
  } finally { held.release(); await Promise.all([start, stop]); }
});

test("switch selects the previous baseline after pending startup", async () => {
  process.env.KATA_REF = await issue();
  const { app, held } = heldBind();
  const start = app.event("session_start"); await held.entered;
  const switching = app.event("session_switch", {}, switched(app, "attention-switched")); held.release(); await Promise.all([start, switching]);
  expect(app.calls.filter(a => a[1] === "attention-native").map(a => a[3])).toEqual(["start", "end", "start"]);
});

for (const failure of ["start", "locate"]) test(`failed ${failure} publishes no marker`, async () => {
  process.env.KATA_REF = await issue();
  const app = host(args => (failure === "start" ? args[1] === "attention-native" && args[3] === "start" : args[0] === "daemon" && args[1] === "locate") ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
  await app.event("session_start"); expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
  await app.event("session_shutdown");
});

test("failed end releases our marker and preserves a replacement marker", async () => {
  process.env.KATA_REF = await issue();
  const app = host(args => args[1] === "attention-native" && args[3] === "end" ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
  await app.event("session_start"); expect(process.env.KATA_ATTENTION_HOST).toBeDefined();
  await app.event("session_shutdown"); expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
  const other = host(); await other.event("session_start"); process.env.KATA_ATTENTION_HOST = "foreign";
  await other.event("session_shutdown"); expect(process.env.KATA_ATTENTION_HOST).toBe("foreign");
});

test("no explicit ref keeps bounded startup and makes no daemon locate call", async () => {
  const held = holdKata(args => args[0] === "list");
  const app = host(held.before);
  const start = app.event("session_start");
  try {
    await held.entered;
    await start;
    expect(app.calls.some(a => a[0] === "daemon" && a[1] === "locate")).toBe(false);
    expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
  } finally { held.release(); await start; }
});

test("a hung attention start holds explicit-ref startup for the attention bound only", async () => {
  process.env.KATA_REF = await issue();
  const held = holdKata(args => args[1] === "attention-native" && args[3] === "start");
  const app = host(held.before);
  jest.useFakeTimers();
  let returned = false;
  const start = app.event("session_start").then(() => { returned = true; });
  const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  try {
    await held.entered;
    jest.advanceTimersByTime(LIMITS.attentionStartMs - 1); await settle();
    expect(returned).toBe(false);
    jest.advanceTimersByTime(1); await settle();
    expect(returned).toBe(true);
    expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
  } finally { jest.useRealTimers(); held.release(); await start; }
});

// Run the real generated native consumer in another process: its live-parent check excludes its own PID.
const child = path.join(scratch, "native-child.ts");
writeFileSync(child, `import native from ${JSON.stringify(path.join(cwd, ".pi/extensions/kata.js"))};
const handlers = new Map(), calls = [];
native({on:(name, fn)=>handlers.set(name,fn),exec:async(_file,args)=>{calls.push(args);return {code:0,stdout:JSON.stringify({request_base_url:process.env.TEST_DAEMON})};}});
await handlers.get('session_start')({reason:'startup'}, {cwd:process.env.TEST_CWD,sessionManager:{getSessionId:()=> 'native-child'}});
console.log(JSON.stringify(calls));`);
async function nativeCalls(ref: string, dir: string, daemon: string) {
  const proc = Bun.spawn([process.execPath, child], { env: { ...env, KATA_REF: ref, KATA_ATTENTION_HOST: process.env.KATA_ATTENTION_HOST, TEST_CWD: dir, TEST_DAEMON: daemon }, stdout: "pipe", stderr: "pipe" });
  const output = await new Response(proc.stdout).text(); expect(await proc.exited).toBe(0);
  return JSON.parse(output) as string[][];
}
test("native child whitespace and cwd resolution match the producer identity", async () => {
  const ref = await issue();
  for (const space of ["", " ", "\t"]) for (const segment of [".", "sub/.."]) {
    // OMP binds its ref through Kata's strict CLI parser; native Pi trims its inherited ref.
    process.env.KATA_REF = ref;
    const app = host(undefined, `${cwd}/${segment}`); await app.event("session_start");
    const identity = JSON.parse(JSON.parse(process.env.KATA_ATTENTION_HOST!).identity);
    expect(identity.ref).toBe(ref);
    expect(identity.cwd).toBe(cwd);
    expect((await nativeCalls(`${space}${ref}${space}`, `${cwd}/${segment}`, identity.daemon)).some(a => a.includes("attention-native"))).toBe(false);
    await app.event("session_shutdown");
  }
  process.env.KATA_REF = ref;
  const app = host(); await app.event("session_start");
  const { daemon } = JSON.parse(JSON.parse(process.env.KATA_ATTENTION_HOST!).identity);
  for (const [r, dir, d] of [[`${ref}other`, cwd, daemon], [ref, path.join(cwd, "sub"), daemon], [ref, cwd, "http://other.invalid"]]) {
    expect((await nativeCalls(r, dir, d)).some(a => a.includes("attention-native") && a.includes("start"))).toBe(true);
  }
});

const meta = async (ref: string) => (await kata(["show", ref, "--json"])).issue;
const attention = async (ref: string) => { const m = (await meta(ref)).metadata ?? {}; return { state: m["work.attention"], session: m["work.attention_session"], message: m["work.attention_msg"] }; };
const fresh = async () => `omptest#${await store.issue("OMP mid-session attention")}`;
const claimed = async (app: ReturnType<typeof host>, ref: string, waitForAttention = true) => {
  await text(["claim", ref]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref}`, cwd }, isError: false });
  // The tool-result handler can return while its serialized adoption is still running.
  if (waitForAttention) await eventually(async () => (await attention(ref)).state, "ok");
};

test("a ticket the lead claims mid-session gets attention, and shutdown leaves it for a human", async () => {
  const ref = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, ref);
  const live = await attention(ref);
  expect(live.session).toBeTruthy();
  await app.event("session_shutdown");
  expect(await attention(ref)).toMatchObject({ state: "needs-human", message: "session ended without hand-off" });
});

test("real detached shutdown leaves a claimed ticket assigned to someone else as it is", async () => {
  delete process.env.KATA_REF;
  const ref = await fresh();
  const processHost = Bun.spawn(["/bin/sleep", "30"], { stdout: "ignore", stderr: "ignore" });
  const pidFile = path.join(scratch, `claimed-pid-${unique()}`), wrapper = path.join(scratch, `claimed-kata-${unique()}`);
  writeFileSync(wrapper, `#!/bin/sh\nprintf '%s' "$PPID" > '${pidFile}'\nexec '${binary}' "$@"\n`, { mode: 0o755 });
  const entries: any[] = [];
  const ctx = { cwd, sessionManager: { getSessionId: () => `claimed-${processHost.pid}`, getBranch: () => entries } };
  const core = createKataCore({
    platform: { ...nodePlatform, pid: processHost.pid },
    exec: (_file, args, opts) => run(args, opts.cwd, opts.timeout, opts.env, opts.input),
    detached: spawnDetached,
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    delegateStore: memoryDelegateStore(),
  }, { namespace: "omp", executable: wrapper, executableVars: [], attentionHarness: "pi" });
  try {
    await core.session.start(ctx);
    await text(["claim", ref]);
    await core.tools.result(ctx, { toolName: "bash", input: { command: `kata claim ${ref}`, cwd }, isError: false });
    await eventually(async () => (await attention(ref)).state, "ok");
    await text(["assign", ref, "other-actor"]);
    processHost.kill(); await processHost.exited;
    await core.session.shutdown(ctx);
    await eventually(async () => existsSync(pidFile), true);
    const guardedPid = Number(readFileSync(pidFile, "utf8"));
    await eventually(async () => { try { process.kill(guardedPid, 0); return false; } catch (error: any) { return error.code === "ESRCH"; } }, true);
    expect((await meta(ref)).owner).toBe("other-actor");
    expect(await attention(ref)).toMatchObject({ state: "ok", message: undefined });
  } finally { processHost.kill(); }
});

// A lead on the real core. Its delegate store scopes as omp's does: `records()` holds the live lead session's records, which move with `start`
// before the ended session's attention is ended. `handoff` changes the claimed ticket: its own delegate takes it, another teammate of the same actor
// takes it, it is left unowned, or nothing changes.
function leadCore(options: { detached?: typeof spawnDetached; executable?: string; platformPid?: number; failShow?: () => string | undefined } = {}) {
  const entries: any[] = [], records = new Map<string, DelegateRecord>(), leadId = `lead-${unique()}`;
  let live = leadId;
  const delegates = recordStore(
    lead => new Map([...records].filter(([, r]) => r.leadSessionId === (lead ?? live))),
    ctx => [...records.values()].find(r => r.sessionId === ctx.sessionManager.getSessionId()),
    r => { records.set(r.id, r); },
  );
  const ctxOf = (id: string) => ({ cwd, sessionManager: { getSessionId: () => id, getBranch: () => entries } });
  const core = createKataCore({
    platform: options.platformPid ? { ...nodePlatform, pid: options.platformPid } : nodePlatform,
    exec: async (_file, args, opts) => args[0] === "show" && options.failShow?.() && args.includes(options.failShow()!) ? { code: 1, stdout: "", stderr: "unreachable" } : run(args, opts.cwd, opts.timeout, opts.env, opts.input),
    ...options.detached && { detached: options.detached },
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    delegateStore: delegates,
  }, { namespace: "omp", executable: options.executable ?? binary, executableVars: [], attentionHarness: "pi" });
  const start = (id: string, begin: { wait?: number } = {}) => { live = id; return core.session.start(ctxOf(id), begin); };
  const claim = async (ref: string) => {
    await text(["claim", ref]);
    await core.tools.result(ctxOf(leadId), { toolName: "bash", input: { command: `kata claim ${ref}`, cwd }, isError: false });
    await eventually(async () => (await attention(ref)).state, "ok");
  };
  const handoff = async (ref: string, who: Handoff) => {
    if (who === "none") return;
    if (who === "unowned") { await text(["unassign", ref]); return; }
    const teammate = who === "delegate" ? "delegate-mate" : "b";
    if (who === "delegate") records.set("own-delegate", { id: "own-delegate", sessionId: "own-delegate", leadSessionId: leadId, leadTeammate: "", teammate, text: "Work the ticket", state: "settled" } satisfies DelegateRecord);
    await text(["meta", "set", ref, "teammate", teammate]);
    expect((await meta(ref)).metadata.teammate).toBe(teammate);
  };
  return { core, ctx: ctxOf(leadId), start, leadId, claim, handoff };
}
type Handoff = "none" | "delegate" | "teammate" | "unowned";
const ends = (who: Handoff | "unreadable") => who === "none" || who === "delegate";

for (const who of ["none", "delegate", "teammate", "unowned"] as const) test(`a session switch ${ends(who) ? "ends" : "leaves"} a claimed ticket (${who})`, async () => {
  delete process.env.KATA_REF;
  const ref = await fresh(), lead = leadCore();
  await lead.start(lead.leadId);
  await lead.claim(ref);
  await lead.handoff(ref, who);
  await lead.start(`next-${unique()}`, { wait: 15_000 });
  if (ends(who)) await eventually(async () => (await attention(ref)).state, "needs-human");
  else expect(await attention(ref)).toMatchObject({ state: "ok", message: undefined });
});

test("a session switch ends a claimed ticket the lead handed to its own delegate, with omp's store of delegates by lead session", async () => {
  delete process.env.KATA_REF;
  const ref = await fresh(), app = host(); await app.event("session_start");
  await claimed(app, ref);
  const id = `child-${unique()}`;
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile: `${scratch}/${id}.jsonl`, description: "Survey the tree" });
  await app.call({ op: "view" });
  const mate = teammateFor(id, app.ctx.sessionManager.getSessionId());
  await text(["meta", "set", ref, "teammate", mate]);
  expect((await meta(ref)).metadata.teammate).toBe(mate);
  await app.event("session_switch", {}, switched(app, `attention-delegate-switched-${unique()}`));
  await eventually(async () => (await attention(ref)).state, "needs-human");
});

test("a session switch ends nothing when the owner read fails", async () => {
  delete process.env.KATA_REF;
  const ref = await fresh(); let failing: string | undefined;
  const lead = leadCore({ failShow: () => failing });
  await lead.start(lead.leadId);
  await lead.claim(ref);
  failing = ref;
  await lead.start(`next-${unique()}`, { wait: 15_000 });
  failing = undefined;
  expect(await attention(ref)).toMatchObject({ state: "ok", message: undefined });
});

for (const who of ["none", "delegate", "teammate", "unowned", "unreadable"] as const) test(`real detached shutdown ${ends(who) ? "ends" : "leaves"} a claimed ticket (${who})`, async () => {
  delete process.env.KATA_REF;
  const ref = await fresh();
  const processHost = Bun.spawn(["/bin/sleep", "30"], { stdout: "ignore", stderr: "ignore" });
  const pidFile = path.join(scratch, `handoff-pid-${unique()}`), wrapper = path.join(scratch, `handoff-kata-${unique()}`);
  const unreadable = path.join(scratch, `handoff-unreadable-${unique()}`);
  writeFileSync(wrapper, `#!/bin/sh\nprintf '%s' "$PPID" > '${pidFile}'\n[ "$1" = show ] && [ -e '${unreadable}' ] && exit 1\nexec '${binary}' "$@"\n`, { mode: 0o755 });
  const lead = leadCore({ detached: spawnDetached, executable: wrapper, platformPid: processHost.pid });
  try {
    await lead.start(lead.leadId);
    await lead.claim(ref);
    await lead.handoff(ref, who === "unreadable" ? "none" : who);
    if (who === "unreadable") writeFileSync(unreadable, "");
    processHost.kill(); await processHost.exited;
    await lead.core.session.shutdown(lead.ctx);
    if (ends(who)) await eventually(async () => (await attention(ref)).state, "needs-human");
    else {
      await eventually(async () => existsSync(pidFile), true);
      const guardedPid = Number(readFileSync(pidFile, "utf8"));
      await eventually(async () => { try { process.kill(guardedPid, 0); return false; } catch (error: any) { return error.code === "ESRCH"; } }, true);
      expect(await attention(ref)).toMatchObject({ state: "ok", message: undefined });
    }
  } finally { processHost.kill(); }
});

test("a session switch leaves a claimed ticket assigned to someone else as it is, and ends an unchanged one", async () => {
  const handed = await fresh(), kept = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, handed); await claimed(app, kept);
  await text(["assign", handed, "other-actor"]);
  await app.event("session_switch", {}, switched(app, "attention-owner-switched"));
  await eventually(async () => (await attention(kept)).state, "needs-human");
  expect(await attention(handed)).toMatchObject({ state: "ok", message: undefined });
});

test("/todo ref starts attention for the issue it pins", async () => {
  const ref = await fresh(); await text(["claim", ref]);
  const app = host(); await app.event("session_start");
  await app.event("input", { text: `/todo ref ${ref}`, source: "interactive" });
  await eventually(async () => (await attention(ref)).state, "ok");
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("a ref whose attention start is still pending when shutdown begins is not left ok", async () => {
  const ref = await fresh(); await text(["claim", ref]);
  const held = holdKata(args => args[1] === "attention-native" && args[3] === "start");
  const app = host(held.before); await app.event("session_start");
  const todo = app.event("input", { text: `/todo ref ${ref}`, source: "interactive" });
  await held.entered;
  const stop = app.event("session_shutdown");
  try {
    // A real Kata round trip outlasts every microtask and timer the shutdown's early step runs on, which would have spawned the end by now.
    await text(["version"]);
    // The early detached end must not run ahead of the start it ends: it would find nothing, and the start would then leave the ref ok.
    expect(app.calls.some(a => a[1] === "attention-native" && a[3] === "end")).toBe(false);
    held.release(); await Promise.all([todo, stop]);
    await eventually(async () => (await attention(ref)).state, "needs-human");
  } finally { held.release(); await Promise.all([todo, stop]); }
});

test("shutdown ends a ref whose attention start finished while another ref's start is still pending", async () => {
  const settled = await fresh(), starting = await fresh();
  const held = holdKata(args => args[1] === "attention-native" && args[3] === "start" && args.includes(starting));
  const app = host(held.before); await app.event("session_start");
  await claimed(app, settled);
  const claim = claimed(app, starting, false);
  await held.entered;
  const stop = app.event("session_shutdown");
  try {
    // The pending start keeps its own end behind it; the finished ref's end must not wait for it.
    await eventually(async () => (await attention(settled)).state, "needs-human");
    expect((await attention(starting)).state).not.toBe("needs-human");
    held.release(); await Promise.all([claim, stop]);
    await eventually(async () => (await attention(starting)).state, "needs-human");
  } finally { held.release(); await Promise.all([claim, stop]); }
});

test("a quit during the next session's slow attention start ends the previous session's claimed ticket at once", async () => {
  const pinned = await fresh(); await text(["claim", pinned]);
  const claimedRef = await fresh();
  let hold = false, release!: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  let entered!: () => void;
  const reached = new Promise<void>(resolve => entered = resolve);
  const app = host(async args => { if (hold && args[1] === "attention-native" && args[3] === "start") { entered(); await gate; } });
  await app.event("session_start");
  await app.event("input", { text: `/todo ref ${pinned}`, source: "interactive" });
  await eventually(async () => (await attention(pinned)).state, "ok");
  await claimed(app, claimedRef);
  hold = true;
  const move = app.event("session_switch", { reason: "fork" }, switched(app, "attention-slow-next", app.sid));
  let stop: Promise<unknown> | undefined;
  try {
    await reached;
    stop = app.event("session_shutdown");
    await eventually(async () => (await attention(claimedRef)).state, "needs-human");
  } finally { release(); await Promise.all([move, stop]); }
});

test("a claimed ticket closed before shutdown stays closed and is not flagged", async () => {
  const ref = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, ref);
  await text(["close", ref, "--done", "--message", "Finished the work before the session ended.", "--commit", "deadbeef"]);
  await app.event("session_shutdown");
  expect((await meta(ref)).status).toBe("closed");
  expect((await attention(ref)).state).not.toBe("needs-human");
});

test("a ticket already flagged needs-human keeps its flag when the lead claims it", async () => {
  const ref = await fresh(); await text(["meta", "set", ref, "work.attention", "needs-human"]);
  const stuck = await fresh(); await text(["meta", "set", stuck, "work.attention", "stuck"]);
  const app = host(); await app.event("session_start");
  await claimed(app, ref, false); await claimed(app, stuck, false);
  // Shutdown queues behind both adoptions, so the negative checks follow their decisions.
  await app.event("session_shutdown");
  expect(app.calls.some(a => a[1] === "attention-native")).toBe(false);
  expect(await attention(ref)).toMatchObject({ state: "needs-human", session: undefined });
  expect(await attention(stuck)).toMatchObject({ state: "stuck", session: undefined });
});

test("a needs-human a person sets on the attended ticket survives a fork", async () => {
  const ref = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, ref);
  await text(["meta", "set", ref, "work.attention", "needs-human"]);
  const starts = () => app.calls.filter(a => a[1] === "attention-native" && a[3] === "start").length;
  const before = starts();
  const forked = switched(app, "attention-person-fork", app.sid);
  await app.event("session_switch", { reason: "fork" }, forked);
  await app.bound(forked); // Queues behind the fork's handoff, which a switch without `KATA_REF` waits for only 250 ms.
  expect(starts()).toBe(before);
  expect((await attention(ref)).state).toBe("needs-human");
});

test("a fork whose start fails leaves the ticket ok, and the next claim takes it over", async () => {
  let failing = false;
  const ref = await fresh();
  const app = host(args => failing && args[1] === "attention-native" && args[3] === "start" ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
  await app.event("session_start");
  await claimed(app, ref);
  const first = (await attention(ref)).session;
  failing = true;
  const forked = switched(app, "attention-fail-fork", app.sid);
  await app.event("session_switch", { reason: "fork" }, forked);
  await app.bound(forked); // Queues behind the fork's failed start before it is checked to have changed nothing.
  expect(await attention(ref)).toMatchObject({ state: "ok", session: first });
  failing = false;
  await claimed(app, ref);
  await eventually(async () => { const value = await attention(ref); return value.state === "ok" && !!value.session && value.session !== first; }, true);
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("a session switch ends the refs the old session started attention for", async () => {
  const ref = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, ref);
  expect((await attention(ref)).state).toBe("ok");
  await app.event("session_switch", {}, switched(app, "attention-late-switched"));
  await eventually(async () => (await attention(ref)).state, "needs-human");
});

test("a fork whose plan parent is the claimed ticket keeps it ok under the new session", async () => {
  const ref = await fresh(); const app = host(); await app.event("session_start");
  await claimed(app, ref);
  const before = (await attention(ref)).session;
  await app.event("session_switch", { reason: "fork" }, switched(app, "attention-fork", app.sid));
  await eventually(async () => { const value = await attention(ref); return value.state === "ok" && !!value.session && value.session !== before; }, true);
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("a ticket Kata flagged when its session ended stays needs-human when the lead claims it in a new session", async () => {
  const ref = await fresh(); const first = host(); await first.event("session_start");
  await claimed(first, ref); await first.event("session_shutdown");
  const second = host(); await second.event("session_start");
  await second.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref.split("#")[1]}`, cwd }, isError: false });
  await second.bound(); // Queues behind the claim adoption, so the check that it made no start does not pass before it ran.
  expect(second.calls.some(a => a[1] === "attention-native")).toBe(false);
  expect(await attention(ref)).toMatchObject({ state: "needs-human", message: "session ended without hand-off" });
});

test("kata meta set work.attention ok clears a needs-human flag and starts attention", async () => {
  const ref = await fresh(); await text(["claim", ref]); await text(["meta", "set", ref, "work.attention", "needs-human"]);
  const app = host(); await app.event("session_start");
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref}`, cwd }, isError: false });
  await app.bound(); // Queues behind the claim adoption, so the flag is checked after it ran.
  expect((await attention(ref)).state).toBe("needs-human");
  await text(["meta", "set", ref, "work.attention", "ok"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata meta set ${ref} work.attention ok`, cwd }, isError: false });
  await eventually(async () => !!(await attention(ref)).session, true);
  const live = await attention(ref);
  expect(live.state).toBe("ok"); expect(live.session).toBeTruthy();
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("two claimed tickets keep attention until shutdown, then both are flagged", async () => {
  const [one, two] = [await fresh(), await fresh()]; const app = host(); await app.event("session_start");
  await claimed(app, one); await claimed(app, two);
  await app.event("session_shutdown");
  expect((await attention(one)).state).toBe("needs-human"); expect((await attention(two)).state).toBe("needs-human");
});

test("a start that failed is retried by the next claim", async () => {
  const ref = await fresh(); let failed = false;
  const app = host(args => {
    if (args[1] !== "attention-native" || args[3] !== "start" || failed) return;
    failed = true;
    return { code: 1, stdout: "", stderr: "fixture failure" };
  });
  await app.event("session_start");
  await claimed(app, ref, false);
  await eventually(async () => failed, true);
  await app.bound(); // Queues behind the failed adoption, so the unchanged flag is checked after it ran.
  expect((await attention(ref)).state).toBeUndefined();
  await claimed(app, ref);
});

for (const [how, make] of [["start fails", () => (args: string[]) => args[1] === "attention-native" && args[3] === "start"], ["ownership read fails", () => (args: string[]) => args[0] === "status"]] as const) {
  test(`a fork whose ${how} and never claims again still has the ticket flagged when it ends`, async () => {
    let failing = false; const fails = make(); const ref = await fresh();
    const app = host(args => failing && fails(args) ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
    await app.event("session_start"); await claimed(app, ref);
    const first = (await attention(ref)).session;
    failing = true;
    const forked = switched(app, "attention-fork-never", app.sid);
    await app.event("session_switch", { reason: "fork" }, forked);
    await app.bound(forked); // Queues behind the fork's failed handoff.
    expect(await attention(ref)).toMatchObject({ state: "ok", session: first });
    await app.event("session_shutdown");
    expect((await attention(ref)).state).toBe("needs-human");
  });
}

test("switching back after a fork whose start failed keeps the ticket ok", async () => {
  let failing = false; const ref = await fresh();
  const app = host(args => failing && args[1] === "attention-native" && args[3] === "start" ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
  await app.event("session_start"); await claimed(app, ref);
  const first = (await attention(ref)).session;
  failing = true;
  await app.event("session_switch", { reason: "fork" }, switched(app, "attention-fork-back", app.sid));
  failing = false;
  const back = switched(app, app.sid!);
  await app.event("session_switch", {}, back);
  await app.bound(back); // Queues behind the switch's handoff.
  expect(await attention(ref)).toMatchObject({ state: "ok", session: first });
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("two failed fork starts in a row still leave the ticket flagged when the last fork ends", async () => {
  let failing = false; const ref = await fresh();
  const app = host(args => failing && args[1] === "attention-native" && args[3] === "start" ? { code: 1, stdout: "", stderr: "fixture failure" } : undefined);
  await app.event("session_start"); await claimed(app, ref);
  failing = true;
  const one = switched(app, "attention-fork-one", app.sid!);
  await app.event("session_switch", { reason: "fork" }, one);
  const two = switched(app, "attention-fork-two", "attention-fork-one");
  await app.event("session_switch", { reason: "fork" }, two);
  await app.bound(two); // Queues behind both failed handoffs.
  expect((await attention(ref)).state).toBe("ok");
  await app.event("session_shutdown");
  expect((await attention(ref)).state).toBe("needs-human");
});

test("shutdown preserves reassigned attention after returning to the original session", async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  const app = host(); await app.event("session_start");
  const started = await attention(ref);
  expect(started.state).toBe("ok"); expect(started.session).toBeTruthy();
  await text(["assign", ref, "new-owner"]);
  await app.event("session_switch", {}, switched(app, "other-session"));
  await app.event("session_switch", {}, switched(app, app.sid!));
  expect(await attention(ref)).toMatchObject({ state: "ok", session: started.session });
  await app.event("session_shutdown");
  expect((await meta(ref)).owner).toBe("new-owner");
  expect(await attention(ref)).toMatchObject({ state: "ok", session: started.session });
});

test("shutdown ends attention before the held cleanup of a missed delegate exit", async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  let recent: Record<string, unknown>[] = [], slow = false;
  const held = holdKata(args => slow && ["show", "label", "comment", "close"].includes(args[0]));
  const app = ompHost({ cwd, sid: `held-cleanup-${unique()}`, snapshot: () => ({ running: [], recent }), before: held.before, run: kataRun });
  apps.push(app);
  await app.event("session_start");
  await app.init(["Implement the widget", "Verify the widget"]);
  const id = `child-${unique()}`, sessionFile = `${scratch}/${id}.jsonl`;
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile, description: "Implement the widget" });
  await app.call({ op: "view" });
  const child = ompHost({ cwd, sid: `sub-${unique()}`, sessionFile, agent: { kind: "sub", id, parentId: app.ctx.agent.id }, run: kataRun });
  apps.push(child);
  await child.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await eventually(async () => app.entries.some(e => e.data?.delegates?.some((d: any) => d.id === id && d.state === "assigned")), true);
  recent = [{ id, type: "task", status: "completed" }];
  slow = true;
  const stop = app.event("session_shutdown");
  try {
    await held.entered;
    expect(app.calls.some(a => a[1] === "attention-native" && a[3] === "end" && a.includes(ref))).toBe(true);
    expect(process.env.KATA_ATTENTION_HOST).toBeUndefined();
    await eventually(async () => (await attention(ref)).state, "needs-human");
  } finally { held.release(); await stop; }
});

test("shutdown ends attention before the held parent-close sweep", async () => {
  let slow = false;
  const held = holdKata(args => slow && args[0] === "close");
  const app = ompHost({ cwd, sid: `held-cleanup-${unique()}`, snapshot: () => ({ running: [], recent: [] }), before: held.before, run: kataRun });
  apps.push(app);
  await app.event("session_start");
  await app.init(["Complete the parent task"]);
  const ref = await fresh(); await claimed(app, ref);
  await app.done("Complete the parent task");
  slow = true;
  const stop = app.event("session_shutdown");
  try {
    await held.entered;
    expect(app.calls.some(a => a[1] === "attention-native" && a[3] === "end" && a.includes(ref))).toBe(true);
    await eventually(async () => (await attention(ref)).state, "needs-human");
  } finally { held.release(); await stop; }
});

for (const change of ["none", "actor", "teammate"] as const) test(`real detached spawn ends held attention and checks actor and teammate (${change})`, async () => {
    const ref = await issue(); process.env.KATA_REF = ref;
    const processHost = Bun.spawn(["/bin/sleep", "30"], { stdout: "ignore", stderr: "ignore" });
    const pidFile = path.join(scratch, `guard-pid-${unique()}`), wrapper = path.join(scratch, `guard-kata-${unique()}`);
    // The guarded child's Kata read records its parent PID; its exit proves the guarded child finished.
    writeFileSync(wrapper, `#!/bin/sh\nprintf '%s' "$PPID" > '${pidFile}'\nexec '${binary}' "$@"\n`, { mode: 0o755 });
    const entries: any[] = [];
    const ctx = { cwd, sessionManager: { getSessionId: () => `spawn-${change}-${processHost.pid}`, getBranch: () => entries } };
    const core = createKataCore({
      platform: { ...nodePlatform, pid: processHost.pid },
      exec: (_file, args, opts) => run(args, opts.cwd, opts.timeout, opts.env, opts.input),
      detached: spawnDetached,
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
      delegateStore: memoryDelegateStore(),
    }, { namespace: "omp", executable: change === "none" ? binary : wrapper, executableVars: [], attentionHarness: "pi" });
    try {
      await core.session.start(ctx);
      const held = await attention(ref);
      expect(held.state).toBe("ok"); expect(held.session).toBeTruthy();
      if (change === "actor") await text(["assign", ref, "new-owner"]);
      else if (change === "teammate") await text(["meta", "set", ref, "teammate", "new-teammate"]);
      const attended: string[] = [];
      if (change === "none") {
        delete process.env.KATA_REF;
        for (const ticket of [await fresh(), await fresh()]) {
          attended.push(ticket); await text(["claim", ticket]);
          await core.tools.result(ctx, { toolName: "bash", input: { command: `kata claim ${ticket}`, cwd }, isError: false });
          await eventually(async () => (await attention(ticket)).state, "ok");
        }
      }
      processHost.kill(); await processHost.exited;
      await core.session.shutdown(ctx);
      if (change === "none") {
        await eventually(async () => (await attention(ref)).state, "needs-human");
        expect((await attention(ref)).session).toBe(`ended:${held.session}`);
        for (const ticket of attended) await eventually(async () => (await attention(ticket)).state, "needs-human");
      } else {
        await eventually(async () => existsSync(pidFile), true);
        const guardedPid = Number(readFileSync(pidFile, "utf8"));
        expect(guardedPid).toBeGreaterThan(1);
        await eventually(async () => { try { process.kill(guardedPid, 0); return false; } catch (error: any) { return error.code === "ESRCH"; } }, true);
        const current = await meta(ref);
        if (change === "actor") expect(current.owner).toBe("new-owner");
        else expect(current.metadata.teammate).toBe("new-teammate");
        expect(await attention(ref)).toMatchObject({ state: "ok", session: held.session });
      }
    } finally { processHost.kill(); await processHost.exited; }
});

test("a host with a detached spawn gets its detached ends at once, whatever slow work is queued ahead of the shutdown", async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  const entries: any[] = [], spawned: string[][] = [];
  let slow = false, release!: () => void;
  const gate = new Promise<void>(resolve => release = resolve);
  const ctx = { cwd, sessionManager: { getSessionId: () => `detached-${unique()}`, getBranch: () => entries } };
  const core = createKataCore({
    platform: nodePlatform,
    exec: async (_file, args, opts) => { if (slow && args[0] !== "agent-hook") await gate; return run(args, opts.cwd, opts.timeout, opts.env, opts.input); },
    detached: (_file, args) => { spawned.push(args); },
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    delegateStore: memoryDelegateStore(),
  }, { namespace: "omp", executable: binary, executableVars: [], attentionHarness: "pi" });
  await core.session.start(ctx);
  slow = true;
  const turnEnd = core.session.settle(ctx);
  const stop = core.session.shutdown(ctx);
  try {
    await until(() => spawned.some(args => args.includes("end") && args.includes(ref)));
    expect(spawned.some(args => args.includes("end") && args.includes(ref))).toBe(true);
  } finally { release(); await Promise.all([turnEnd, stop]); }
});

test("a host without a detached spawn still ends attention at shutdown", async () => {
  const ref = await issue(); process.env.KATA_REF = ref;
  const entries: any[] = [];
  const ctx = { cwd, sessionManager: { getSessionId: () => `awaited-${unique()}`, getBranch: () => entries } };
  const core = createKataCore({
    platform: nodePlatform,
    exec: (_file, args, opts) => run(args, opts.cwd, opts.timeout, opts.env, opts.input),
    appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
    delegateStore: memoryDelegateStore(),
  }, { namespace: "omp", executable: binary, executableVars: [], attentionHarness: "pi" });
  await core.session.start(ctx);
  expect((await attention(ref)).state).toBe("ok");
  await core.session.shutdown(ctx);
  expect((await attention(ref)).state).toBe("needs-human");
});

test("attention uses one launcher across session switches", async () => {
  process.env.KATA_REF = await issue();
  const launches: { mode: string; session: string; launcher?: string }[] = [];
  const app = host((args, opts) => {
    if (args[1] === "attention-native") launches.push({ mode: args[3], session: args[5], launcher: opts.env?.KATA_SESSION_ID });
  });
  await app.event("session_start");
  await app.event("session_switch", {}, switched(app, "other-session"));
  await app.event("session_shutdown");
  expect(launches.length).toBeGreaterThan(1);
  expect(new Set(launches.map(x => x.session)).size).toBeGreaterThan(1);
  expect(launches[0].launcher).toBe(`omp-${process.pid}-${performance.timeOrigin}`);
  expect(new Set(launches.map(x => x.launcher)).size).toBe(1);
});
