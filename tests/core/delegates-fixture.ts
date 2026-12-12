import { beforeEach, expect } from "bun:test";
import { createKataCore } from "../../core/kata-core";
import { finishedEntry, savedDelegates as savedOf, snapshotEntry } from "../../core/saved-state";
import { NO_JOB } from "../../core/kata-cli";
import { nodePlatform } from "../../core/node-host";
import { type DelegateEvent } from "../../core/delegates";
import { FINAL } from "../../core/delegate-record";
import { type ToolWording } from "../../core/wording";
import { createWorkflowRuns } from "../../core/workflow-runs";
import { EVIDENCE, fakeAgentsview, MESSAGE, memoryDelegateStore, planParent, realKata, unique } from "../support/kata-fixture";
import { daemonUnavailable, siblingThrottle } from "../support/kata-errors";
import { testSettings } from "../support/core-settings";

/**
 * The delegate lifecycle through the core's delegate events, against real Kata in a throwaway store.
 * Call it once at the top of a test file; it registers that file's hooks, so every file gets its own store.
 */
const PROJECT = "delegates-test";

export function delegatesFixture() {
  const LEAD = "lead-mate";
  const { binary, env, cwd, run, kata, show, reopenings, issue, sweptClaim, deleteIssue, commentsOf, sessionParents, closesOf } = realKata({ prefix: "delegates", author: "lead-actor", project: PROJECT, process: { KATA_TEAMMATE: LEAD, KATA_AGENTSVIEW_LABELS: "on" } });
  const agentsview = fakeAgentsview();
  const labels = (view: any) => (view.labels ?? []).map((l: any) => l.label);
  // Faults a test sets for its own duration: `failing`, `throttled` and `unreachable` pick the Kata calls to refuse, `holding` pauses one, `rewrite` changes the answer of a call that went through, and `skew` moves the core's clock ahead (Kata keeps the real one).
  const fault: { failing?: (args: string[]) => boolean, throttled?: (args: string[]) => boolean, unreachable?: (args: string[]) => boolean, holding?: (args: string[], opts: any) => Promise<unknown>, refuse?: (args: string[]) => { code: number, stdout: string, stderr: string } | undefined, rewrite?: (args: string[], out: any) => any, skew?: number } = {};

  // A lead session and its delegates: each is an agent with its own core, as in omp, sharing the one delegate store.
  // `from` resumes a past session (same id and entries, no records in memory) or, with `fork`, forks it (new id, parentSession in the header).
  function lead(from?: { entries: any[]; id: string; fork?: boolean }, wording?: ToolWording, trackItems?: () => boolean) {
    const entries: any[] = from ? structuredClone(from.entries) : [], id = from?.fork ? `${from.id}-fork` : from?.id ?? `delegates-lead-${unique()}`;
    const header = from?.fork ? { parentSession: from.id } : {};
    const store = memoryDelegateStore();
    // Every core gets the Workflow run plug-in, as Claude Code's does; items are made for agents that name none only when `trackItems` says so.
    const workflows: ReturnType<typeof createWorkflowRuns>[] = [];
    const agent = () => { const made = createWorkflowRuns({ trackItems: trackItems ?? (() => false) }); workflows.push(made); return createKataCore({
      platform: nodePlatform,
      contextTimers: ctx => ctx.setTimeout ? { setTimer: ctx.setTimeout, clearTimer: ctx.clearTimer } : undefined,
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
      exec: async (file, args, opts) => { if (agentsview.claims(file)) return agentsview.run(args, opts); await fault.holding?.(args, opts); if (fault.throttled?.(args)) return siblingThrottle(); const refused = fault.refuse?.(args); if (refused) return refused; if (fault.unreachable?.(args)) return daemonUnavailable(); return fault.failing?.(args) ? { code: 1, stdout: "", stderr: "delegation service permission denied" } : fault.rewrite ? (fault.rewrite(args, await run(args, opts.cwd, undefined, undefined, opts.input)) ) : run(args, opts.cwd, undefined, undefined, opts.input); },
      isMain: ctx => ctx.agent?.kind === "main",
      delegateStore: store,
    }, { // No derived session inbox: these tests drive delegates, and a derived address adds its own reads to every session start.
      settings: testSettings(binary, { KATA_OMP_SESSION_INBOX: "off" }), wording, delegateHost: { observes: true }, workflow: made, clock: () => Date.now() + (fault.skew ?? 0) }); };
    const core = agent(), workflow = workflows[0]!;
    // omp's ctx timer: the settlement's retries are armed here and fired by the test.
    const timers: (() => void)[] = [];
    const ctx = { cwd, agent: { kind: "main", id: "lead" }, sessionManager: { getSessionId: () => id, getBranch: () => entries, getHeader: () => header },
      setTimeout: (fire: () => void) => timers.push(fire), clearTimer: () => {} };
    const plan = async (items: string[]) => {
      const result = await core.todo.apply(ctx, "init", { items }, NO_JOB);
      if (result.failed) throw new Error(result.text);
      return planParent(result);
    };
    const view = () => core.todo.apply(ctx, "view", {}, NO_JOB);
    const delegate = (name: string) => {
      const own = agent(), delegateCtx = { cwd, agent: { kind: "sub", id: name }, sessionManager: { getSessionId: () => name } };
      return {
        assignment: async () => (await own.session.beforePrompt(delegateCtx, { contract: false, inbox: false })).sections.assignment,
        unassigned: async () => (await own.todo.apply(delegateCtx, "view", {}, NO_JOB)).text as string,
        todo: (op: string, params: Record<string, unknown>) => own.todo.apply(delegateCtx, op as any, params, NO_JOB),
      };
    };
    const started = (name: string, text: string, extra: Partial<Extract<DelegateEvent, { type: "started" }>> = {}): DelegateEvent => ({
      type: "started", id: name, sessionId: name, leadSessionId: id, leadTeammate: LEAD, teammate: `mate-${name}`, text, ...extra,
    });
    // Whether the lead may still work an issue: a delegated task refuses the lead's start.
    const delegated = async (title: string) => {
      const result = await core.todo.apply(ctx, "start", { task: title }, NO_JOB);
      return !!result.failed && /delegate/.test(result.text);
    };
    const scout = async (name: string, report: string) => {
      await core.delegates.apply(started(name, "List the top-level directories of the repository"), NO_JOB);
      await core.delegates.apply({ type: "reported", id: name, text: report }, NO_JOB);
      await core.delegates.apply({ type: "exited", id: name, outcome: "completed" }, NO_JOB);
    };
    return { core, workflow, ctx, id, entries, store, plan, view, delegate, started, delegated, scout, timers, delegates: core.delegates };
  }

  beforeEach(() => { agentsview.runs.length = 0; agentsview.behavior = "ok"; fault.failing = fault.throttled = fault.unreachable = fault.holding = fault.refuse = fault.rewrite = fault.skew = undefined; });

  const taskOf = async (parent: string, title: string) => (await show(parent)).children.find((c: any) => c.title === title);
  const qref = (issue: { short_id: string }) => `${PROJECT}#${issue.short_id}`;
  const refOf = async (parent: string, title: string) => qref(await taskOf(parent, title));
  const ticketRef = async (title: string) => `${PROJECT}#${await issue(title)}`;
  // The same session resumed on `options.entries` (default: what `a` saved), or forked from it: a lead holding no records in memory.
  async function resume(a: ReturnType<typeof lead>, options: { entries?: any[]; fork?: boolean } = {}) {
    const b = lead({ entries: options.entries ?? a.entries, id: a.id, fork: options.fork });
    await b.core.session.start(b.ctx);
    return b;
  }
  const closeByDelegate = (ref: string, teammate: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", teammate, "--json"]);
  // Another session's delegate holds the issue: its teammate and markers, as an assignment writes them.
  async function heldByAnotherDelegate(ref: string, name: string, extra: [string, string][] = []) {
    for (const [key, value] of [["teammate", `mate-${name}`], ["omp.subagent_id", name], ["omp.status", "running"], ...extra]) await kata(["meta", "set", ref, key, value, "--json"]);
  }
  // A rolled-back assignment leaves the issue as it was before it: no hand back, same owner, the delegate's keys gone.
  const expectRolledBack = (view: any, before: any) => {
    expect(labels(view)).not.toContain("needs-review");
    expect(view.issue.owner).toBe(before.issue.owner);
    for (const key of ["omp.subagent_id", "omp.session_id", "omp.status", "omp.parent_agent_id", "omp.delegate_session_id"]) expect(view.issue.metadata[key]).toBeUndefined();
    for (const key of ["teammate", "work.attention", "todo.status"]) expect(view.issue.metadata[key]).toEqual(before.issue.metadata[key]);
  };

  const latestSnapshot = (entries: any[]) => entries.filter(e => e.customType === snapshotEntry("omp")).at(-1)?.data;
  // The records the lead saved, as its resume reads them: the latest snapshot's unfinished ones and the finished ones in their own entries.
  const savedDelegates = (entries: any[]): any[] => {
    const snapshot = latestSnapshot(entries), session = snapshot?.sessionId ?? entries.find(e => (e.customType ?? "").startsWith(finishedEntry("omp", "")))?.data.sessionId;
    return session ? savedOf(entries, "omp", session, snapshot) : [];
  };
  const requestsFor = async (ref: string) => (await kata(["inbox", "--for", `lead-actor/${LEAD}`, "--json"])).requests.filter((r: any) => r.ref.endsWith(ref.split("#").pop()!)).length;
  // The saved entries with `change` applied to the first saved delegate, as a process that died at that point would have left them:
  // a snapshot holding it when it is unfinished, its finished entry when it finished.
  const withSnapshot = (entries: any[], change: (record: any) => void) => {
    const snapshot = latestSnapshot(entries), record = structuredClone(savedDelegates(entries)[0]);
    change(record);
    const saved = FINAL.has(record.state)
      ? { type: "custom", customType: finishedEntry("omp", record.id), data: { version: 1, sessionId: snapshot.sessionId, id: record.id, record } }
      : { type: "custom", customType: snapshotEntry("omp"), data: { ...structuredClone(snapshot), delegates: [record, ...(snapshot.delegates ?? []).filter((d: any) => d.id !== record.id)] } };
    return [...structuredClone(entries), saved];
  };
  const reportsOf = async (ref: string): Promise<{ body: string; teammate?: string; handle?: string }[]> => ((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Report from subagent"));

  return {
    binary, env, cwd, run, kata, show, reopenings, issue, sweptClaim, deleteIssue, commentsOf, sessionParents, closesOf, labels, fault, agentsview, lead, LEAD,
    taskOf, PROJECT, qref, refOf, ticketRef, resume, closeByDelegate, heldByAnotherDelegate, expectRolledBack,
    latestSnapshot, savedDelegates, requestsFor, withSnapshot, reportsOf,
  };
}
