import { beforeEach, expect } from "bun:test";
import { createKataCore } from "../../core/kata-core";
import { decodeSnapshot, encodeFinished, encodeSnapshot, finishedEntry, savedDelegates as savedOf, savedSnapshot, snapshotEntry, type LeftBehind } from "../../core/saved-state";
import { delegateKeys, sessionParentKeys } from "../../core/model";
import { nodePlatform } from "../../core/node-host";
import { type DelegateEvent } from "../../core/delegates";
import { FINAL } from "../../core/delegate-record";
import { type ToolWording } from "../../core/wording";
import { createWorkflowRuns } from "../../core/workflow-runs";
import { EVIDENCE, fakeAgentsview, hostTimers, labelNames, MESSAGE, memoryDelegateStore, planParent, realKata, unique, type KataLaunch } from "../support/kata-fixture";
import { daemonUnavailable, siblingThrottle } from "../support/kata-errors";
import { testSettings } from "../support/core-settings";

const PROJECT = "delegates-test";
// The keys of the host these delegates run as (omp): the metadata a delegate's issue carries and the one its session parent is found by.
const DELEGATE = delegateKeys("omp"), SESSION_PARENT = sessionParentKeys("omp");

/**
 * The delegate lifecycle through the core's delegate events, against real Kata in a throwaway store, or what `launch` answers.
 * Call it at the top of a test file, once per store; it registers that file's hooks, so every file gets its own.
 */
export function delegatesFixture(options: { launch?: KataLaunch } = {}) {
  const LEAD = "lead-mate";
  const { binary, env, cwd, home, run, kata, show, reopenings, issue, sweptClaim, deleteIssue, commentsOf, sessionParents, closesOf, taskOf, qref, childRef, ticketRef } = realKata({ prefix: "delegates", author: "lead-actor", project: PROJECT, process: { KATA_TEAMMATE: LEAD, KATA_AGENTSVIEW_LABELS: "on" }, launch: options.launch });
  const agentsview = fakeAgentsview();
  // Faults a test sets for its own duration: `failing`, `throttled` and `unreachable` pick the Kata calls to refuse, `holding` pauses one, `rewrite` changes the answer of a call that went through, and `skew` moves the core's clock ahead (Kata keeps the real one).
  const fault: { failing?: (args: string[]) => boolean, throttled?: (args: string[]) => boolean, unreachable?: (args: string[]) => boolean, holding?: (args: string[], opts: any) => Promise<unknown>, refuse?: (args: string[], opts: any) => { code: number, stdout: string, stderr: string } | undefined | Promise<{ code: number, stdout: string, stderr: string } | undefined>, rewrite?: (args: string[], out: any) => any, skew?: number, sessionName?: string } = {};

  // The file's cores share one answer to the version check, as a host that keeps it across sessions does: only the first core asks Kata.
  // While a test has a fault set, every core asks for itself and nothing is kept: the fault may be about that very answer.
  const releases = new Map<string, string>();
  const faulted = () => Object.values(fault).some(set => set !== undefined);
  const versions = { read: async (executable: string) => faulted() ? undefined : releases.get(executable), write: async (executable: string, version: string) => { if (!faulted()) releases.set(executable, version); } };

  // A lead session and its delegates: each is an agent with its own core, as in omp, sharing the one delegate store.
  // `from` resumes a past session (same id and entries, no records in memory) or, with `fork`, forks it (new id, parentSession in the header).
  function lead(from?: { entries: any[]; id: string; fork?: boolean; leftBehind?: LeftBehind }, wording?: ToolWording, trackItems?: () => boolean, delegateStore?: ReturnType<typeof memoryDelegateStore>, variables?: Record<string, string>, host: { resumed?: boolean } = { resumed: !!from }) {
    const entries: any[] = from ? structuredClone(from.entries) : [], id = from?.fork ? `${from.id}-fork` : from?.id ?? `delegates-lead-${unique()}`;
    const header = from?.fork ? { parentSession: from.id } : {};
    const store = delegateStore ?? memoryDelegateStore();
    // Every core gets the Workflow run plug-in, as Claude Code's does; items are made for agents that name none only when `trackItems` says so.
    const workflows: ReturnType<typeof createWorkflowRuns>[] = [];
    const agent = () => { const made = createWorkflowRuns({ trackItems: trackItems ?? (() => false) }); workflows.push(made); return createKataCore({
      platform: nodePlatform,
      contextTimers: ctx => ctx.setTimeout ? { setTimer: ctx.setTimeout, clearTimer: ctx.clearTimer } : undefined,
      appendEntry: (customType, data) => entries.push({ type: "custom", customType, data }),
      exec: async (file, args, opts) => { if (agentsview.claims(file)) return agentsview.run(args, opts); await fault.holding?.(args, opts); if (fault.throttled?.(args)) return siblingThrottle(); const refused = await fault.refuse?.(args, opts); if (refused) return refused; if (fault.unreachable?.(args)) return daemonUnavailable(); return fault.failing?.(args) ? { code: 1, stdout: "", stderr: "delegation service permission denied" } : fault.rewrite ? (fault.rewrite(args, await run(args, opts.cwd, undefined, undefined, opts.input)) ) : run(args, opts.cwd, undefined, undefined, opts.input); },
      isMain: ctx => ctx.agent?.kind === "main",
      getSessionName: () => fault.sessionName,
      delegateStore: store,
      versions,
      ...(from?.leftBehind ? { leftBehind: () => from.leftBehind } : {}),
    }, {
      settings: testSettings(binary, variables), wording, delegateHost: { observes: true }, workflow: made, resumed: host.resumed, clock: () => Date.now() + (fault.skew ?? 0) }); };
    const core = agent(), workflow = workflows[0]!;
    const ctx = { cwd, agent: { kind: "main", id: "lead" }, sessionManager: { getSessionId: () => id, getBranch: () => entries, getHeader: () => header } };
    // omp's ctx timer: the settlement's retries are armed here and none fires; a cleared one is gone.
    hostTimers(ctx);
    const plan = async (items: string[]) => {
      const result = await core.todo.apply(ctx, "init", { items });
      if (result.failed) throw new Error(result.text);
      return planParent(result);
    };
    const view = () => core.todo.apply(ctx, "view", {}, { force: true });
    const delegate = (name: string) => {
      const own = agent(), delegateCtx = { cwd, agent: { kind: "sub", id: name }, sessionManager: { getSessionId: () => name } };
      return {
        assignment: async () => (await own.session.beforePrompt(delegateCtx, { contract: false, inbox: false })).sections.assignment,
        unassigned: async () => (await own.todo.apply(delegateCtx, "view", {})).text as string,
        todo: (op: string, params: Record<string, unknown>) => own.todo.apply(delegateCtx, op as any, params),
      // What every host does before a command of the delegate's shell runs.
      route: (command: string) => own.shell.route(delegateCtx, command, { delegate: name, lead: id, cwd }),
      // A command of the delegate's shell that succeeded: routed, then reported.
      shell: async (command: string) => { await own.shell.route(delegateCtx, command, { delegate: name, lead: id, cwd }); await own.tools.result(delegateCtx, { shell: { command, cwd }, isError: false, details: { exitCode: 0 } }); },
      };
    };
    const started = (name: string, text: string, extra: Partial<Extract<DelegateEvent, { type: "started" }>> = {}): DelegateEvent => ({
      type: "started", id: name, sessionId: name, leadSessionId: id, leadTeammate: LEAD, teammate: `mate-${name}`, text, ...extra,
    });
    // Whether the lead may still work an issue: a delegated task refuses the lead's start.
    const delegated = async (title: string) => {
      const result = await core.todo.apply(ctx, "start", { task: title });
      return !!result.failed && /delegate/.test(result.text);
    };
    const scout = async (name: string, report: string) => {
      await core.delegates.apply(started(name, "List the top-level directories of the repository"));
      await core.delegates.apply({ type: "reported", id: name, text: report });
      await core.delegates.apply({ type: "exited", id: name, outcome: "completed" });
    };
    return { core, workflow, ctx, id, entries, store, plan, view, delegate, started, delegated, scout, delegates: core.delegates };
  }

  beforeEach(() => { agentsview.runs.length = 0; agentsview.behavior = "ok"; fault.failing = fault.throttled = fault.unreachable = fault.holding = fault.refuse = fault.rewrite = fault.skew = fault.sessionName = undefined; });

  // The same session resumed on `options.entries` (default: what `a` saved), or forked from it: a lead holding no records in memory.
  // `live` names the delegates whose runs are still going: their records come back unexited instead of settling as lost.
  async function resume(a: ReturnType<typeof lead>, options: { entries?: any[]; fork?: boolean; live?: string[]; leftBehind?: LeftBehind } = {}) {
    const b = lead({ entries: options.entries ?? a.entries, id: a.id, fork: options.fork, leftBehind: options.leftBehind });
    await b.core.session.start(b.ctx, options.live ? { live: new Set(options.live) } : undefined);
    return b;
  }
  const closeByDelegate = (ref: string, teammate: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--teammate", teammate, "--json"]);
  // Another session's delegate holds the issue: its teammate and markers, as an assignment writes them.
  async function heldByAnotherDelegate(ref: string, name: string, extra: [string, string][] = []) {
    for (const [key, value] of [["teammate", `mate-${name}`], [DELEGATE.subagent, name], [DELEGATE.status, "running"], ...extra]) await kata(["meta", "set", ref, key, value, "--json"]);
  }
  // A rolled-back assignment leaves the issue as it was before it: no hand back, same owner, the delegate's keys gone.
  const expectRolledBack = (view: any, before: any) => {
    expect(labelNames(view)).not.toContain("needs-review");
    expect(view.issue.owner).toBe(before.issue.owner);
    for (const key of [DELEGATE.subagent, SESSION_PARENT.session, DELEGATE.status, DELEGATE.parentAgent, DELEGATE.archive]) expect(view.issue.metadata[key]).toBeUndefined();
    for (const key of ["teammate", "work.attention", "todo.status"]) expect(view.issue.metadata[key]).toEqual(before.issue.metadata[key]);
  };

  const latestSnapshot = (entries: any[]) => savedSnapshot(entries, "omp");
  // The records the lead saved, as its resume reads them: the latest snapshot's unfinished ones and the finished ones in their own entries.
  const savedDelegates = (entries: any[]): any[] => {
    const snapshot = latestSnapshot(entries), session = snapshot?.sessionId ?? entries.find(e => (e.customType ?? "").startsWith(finishedEntry("omp", "")))?.data.sessionId;
    return session ? savedOf(entries, "omp", session, snapshot) : [];
  };
  const requestsFor = async (ref: string) => (await kata(["inbox", "--for", `lead-actor/${LEAD}`, "--json"])).requests.filter((r: any) => r.ref.endsWith(ref.split("#").pop()!)).length;
  // The saved entries with `change` applied to the first saved delegate, as a process that died at that point would have left them:
  // a snapshot holding it when it is unfinished, its finished entry when it finished.
  // The snapshot with its delegates replaced, written by the core's own encoder from what its decoder reads back.
  const rebuilt = (snapshot: any, delegates: any[]) => {
    const read = decodeSnapshot(snapshot);
    return encodeSnapshot({ sessionId: snapshot.sessionId, ownSessions: read.lineage, plan: snapshot.plan, named: read.named, deletedParent: read.deletedParent, planned: read.planned, settlement: snapshot, delegates, lead: read.lead ?? {}, verdicts: read.verdicts, native: snapshot.native });
  };
  const withSnapshot = (entries: any[], change: (record: any) => void) => {
    const snapshot = latestSnapshot(entries)!, record = structuredClone(savedDelegates(entries)[0]);
    change(record);
    const saved = FINAL.has(record.state)
      ? { type: "custom", customType: finishedEntry("omp", record.id), data: encodeFinished(snapshot.sessionId, record.id, record) }
      : { type: "custom", customType: snapshotEntry("omp"), data: rebuilt(snapshot, [record, ...(snapshot.delegates ?? []).filter((d: any) => d.id !== record.id)]) };
    return [...structuredClone(entries), saved];
  };
  const reportsOf = async (ref: string): Promise<{ body: string; teammate?: string; handle?: string }[]> => ((await show(ref)).comments ?? []).filter((c: { body: string }) => c.body.startsWith("Report from subagent"));

  return {
    binary, env, cwd, home, run, kata, show, reopenings, issue, sweptClaim, deleteIssue, commentsOf, sessionParents, closesOf, labels: labelNames, fault, agentsview, lead, LEAD,
    taskOf, PROJECT, qref, childRef, ticketRef, resume, closeByDelegate, heldByAnotherDelegate, expectRolledBack,
    latestSnapshot, savedDelegates, requestsFor, withSnapshot, reportsOf,
  };
}
