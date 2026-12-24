import { expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { eventually, finishes, holdKata, later, shortened } from "../support/kata-fixture";
import { LIMITS } from "../../plugins/oh-my-pi/core/limits";
import { missingExecutable, siblingThrottle } from "../support/kata-errors";
import { v2Fixture } from "./v2-fixture";
import { nodePlatform } from "../../plugins/oh-my-pi/core/node-host";
import { execKata } from "../../core/node-host";
import { OMP_KEYS } from "../support/host-keys";
import { touches } from "./omp-host";
import { ompCore } from "../support/core-host";
import { parentEntry } from "../../core/saved-state";
import { REWRITTEN_NOTE } from "../../plugins/oh-my-pi/core/wording";
import { withDelegateWorker } from "./omp-worker-stop";

const exec = promisify(execFile);
const { binary, scratch, cwd, outside, env, run, kata, show, events, issue, unique, host, down, hostTimers, throttledClose, ran, closeSessions, closesOf, sessionParents, message } = v2Fixture();

test("subagent start and shutdown never touch main attention or widget", async () => {
  const ref = await issue(); await kata(["claim", ref, "--json"]); await kata(["meta", "set", ref, "work.attention", "ok", "--json"]);
  process.env.KATA_REF = ref;
  const app = host({ agent: { kind: "sub", id: "child-a", parentId: "main" } });
  await app.event("session_start"); await app.event("session_shutdown");
  expect((await show(ref)).issue.metadata["work.attention"]).toBe("ok");
  expect(app.calls.filter(a => a[0] === "meta")).toEqual([]);
  expect(app.widgets).toEqual([]);
});

test("the main session exports its transcript identity on start and switch, and leaves it for the next start on shutdown", async () => {
  const app = host({ sid: "transcript-main", transcript: true });
  await app.event("session_start");
  expect([process.env.KATA_TRANSCRIPT_AGENT, process.env.KATA_TRANSCRIPT_SESSION_ID]).toEqual(["omp", "transcript-main"]);
  const next = host({ sid: "transcript-next", transcript: true });
  await next.event("session_switch");
  expect(process.env.KATA_TRANSCRIPT_SESSION_ID).toBe("transcript-next");
  const child = host({ agent: { kind: "sub", id: "child-t", parentId: "main" }, transcript: true });
  await child.event("session_start"); await child.event("session_shutdown");
  expect(process.env.KATA_TRANSCRIPT_SESSION_ID).toBe("transcript-next");
  await next.event("session_shutdown");
  expect([process.env.KATA_TRANSCRIPT_AGENT, process.env.KATA_TRANSCRIPT_SESSION_ID]).toEqual(["omp", "transcript-next"]);
  await host({ sid: "transcript-after", transcript: true }).event("session_start");
  expect(process.env.KATA_TRANSCRIPT_SESSION_ID).toBe("transcript-after");
});

// A host whose spawn fails reports a bare failure with no output; the paired close, spawned by the adapter, must read the same.
for (const [name, bareResult, pairedBin] of [
  ["missing", () => { throw missingExecutable(); }, (dir: string) => dir],
  ["not executable", () => ({ code: 1, stdout: "", stderr: "" }), (dir: string) => { writeFileSync(path.join(dir, "kata"), "#!/bin/sh\n", { mode: 0o644 }); return dir; }],
] as const) {
  test(`an automatic parent's close whose Kata executable is ${name} is an outage whether or not the transcript pair is set`, async () => {
    const outcome = async (withPair: boolean) => {
      const saved = process.env.PATH, bin = mkdtempSync(path.join(scratch, "nowhere-"));
      const app = host({ sid: `${name}-${withPair}`, transcript: withPair, execKata: withPair ? execKata : undefined, before: (args: string[]) => args[0] === "close" ? bareResult() : undefined });
      await app.event("session_start");
      const parent = await app.init(["only step"]);
      // The agent's own close of the task runs in its shell, which this host does not intercept.
      await app.close("only step");
      // The parent's close is spawned by the adapter itself, so PATH must lead to the broken executable.
      if (withPair) process.env.PATH = pairedBin(bin);
      try {
        const done = await app.call({ op: "done", task: "only step" });
        expect(done.isError, done.content?.[0]?.text).toBeUndefined();
        await app.event("session_stop");
        await app.call({ op: "view" }); // the audit may outlast the turn's bounded wait; the view queues behind it
        return { status: (await show(parent)).issue.status, notices: app.notices.map(n => [n[1], String(n[0]).replace(/:?\s*(Executable not found[^\n]*|spawn kata \w+)|v2test#\w+/g, "")]) };
      } finally { process.env.PATH = saved; }
    };
    const bare = await outcome(false);
    expect(bare.status).toBe("open");
    expect(await outcome(true)).toEqual(bare);
  });
}

test("with no switch in the launching environment the plugin sets none and Kata's config decides, so a close records no session", async () => {
  const app = host({ sid: "transcript-config", transcript: true, execKata });
  await app.event("session_start");
  expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBeUndefined();
  const parent = await app.init(["only step"]);
  const done = await app.done("only step");
  expect(done.isError, done.content?.[0]?.text).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  expect(await closeSessions(parent)).toEqual([undefined]);
});

test("the plugin's close of an automatic parent records the omp session as its transcript when the launching environment turns recording on", async () => {
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
  // The real runtime spawns the close itself; the fake host exec must not see it.
  const app = host({ sid: "transcript-recorded", transcript: true, execKata });
  await app.event("session_start");
  const parent = await app.init(["only step"]);
  const done = await app.done("only step");
  expect(done.isError, done.content?.[0]?.text).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  expect(app.calls.some(c => c[0] === "close")).toBe(false);
  const closes = (await events()).filter((e: any) => e.type === "issue.closed" && e.payload?.transcript?.session_id === "transcript-recorded");
  expect(closes.length).toBeGreaterThan(0);
  expect(closes[0].payload.transcript).toMatchObject({ agent: "omp", session_id: "transcript-recorded" });
});

test("the plugin's close of an automatic parent records no transcript when KATA_CLOSE_TRANSCRIPT_ENABLED is false before the session starts", async () => {
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "false";
  const app = host({ sid: "transcript-off", transcript: true });
  await app.event("session_start");
  expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBe("false");
  const parent = await app.init(["only step"]);
  const done = await app.done("only step");
  expect(done.isError, done.content?.[0]?.text).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  expect(await closeSessions(parent)).toEqual([undefined]);
});

test("an empty KATA_CLOSE_TRANSCRIPT_ENABLED reaches the plugin's own close as '', so Kata's config decides and none is recorded", async () => {
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "";
  const app = host({ sid: "transcript-empty", transcript: true });
  await app.event("session_start");
  expect(process.env.KATA_CLOSE_TRANSCRIPT_ENABLED).toBe("");
  const parent = await app.init(["only step"]);
  const done = await app.done("only step");
  expect(done.isError, done.content?.[0]?.text).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  expect(await closeSessions(parent)).toEqual([undefined]);
});

test("an empty KATA_CLOSE_TRANSCRIPT_ENABLED reaches a delegate's Bash close rewrite as ''", async () => {
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "";
  const app = host({ sid: "transcript-empty-lead", transcript: true });
  await app.event("session_start");
  await app.init(["Empty switch delegated work", "Keep leading"]);
  const sessionFile = `${scratch}/delegate-empty-switch.jsonl`;
  writeFileSync(sessionFile, '{"type":"session","version":3,"id":"delegate-empty-id"}\n{"type":"message"}\n');
  await app.emit("task:subagent:lifecycle", { id: "Empty.Delegate", agent: "task", status: "started", sessionFile, description: "Empty switch delegated work" });
  const child = host({ agent: { kind: "sub", id: "Empty.Delegate", parentId: app.ctx.agent.id }, sessionFile, transcript: true });
  await child.event("session_start");
  await child.event("before_agent_start", { systemPrompt: ["child base"] });
  await app.call({ op: "view" });
  const rewritten = await child.event("tool_call", { toolName: "bash", input: { command: "kata close v2test#ab12 --done" } });
  const command = rewritten.input.command as string;
  for (const part of ["KATA_TRANSCRIPT_AGENT='omp'", "KATA_TRANSCRIPT_SESSION_ID='delegate-empty-id'", "KATA_CLOSE_TRANSCRIPT_ENABLED=''", "KATA_AUTHOR='v2-builder'"]) expect(command).toContain(part);
  expect(command).toStartWith("env ");
  await child.event("session_shutdown");
});

test("an unreachable Kata keeps the native list working, makes no Kata mutations and warns once", async () => {
  const app = host({ cwd: outside, before: down }); await app.event("session_start");
  expect((await app.call({ op: "init", items: ["Implement fixture", "Verify fixture"] })).isError).toBeUndefined();
  expect((await app.call({ op: "done", task: "Implement fixture" })).isError).toBeUndefined();
  expect(app.list().flatMap(p => p.tasks.map(t => [t.content, t.status]))).toEqual([["Implement fixture", "completed"], ["Verify fixture", "in_progress"]]);
  expect(app.calls.some(a => ["create", "claim", "meta", "close"].includes(a[0]))).toBe(false);
  expect(app.warnings().map(args => String(args[0]))).toEqual([expect.stringContaining("Kata is unreachable")]);
  expect(app.notices).toHaveLength(1);
});

test("KATA_REF beats stored session binding and is qualified", async () => {
  const old = await issue(), next = await issue(); process.env.KATA_REF = next;
  const app = host({ entries: [{ type: "custom", customType: parentEntry("omp"), data: { parent: old } }] });
  await app.event("session_start");
  expect((await app.call({ op: "init", items: ["Explicit work"] })).isError).toBeUndefined();
  const view = await show(`v2test#${next}`);
  expect(view.children.map((c: any) => c.title)).toEqual(["Explicit work"]);
  expect((await show(old)).children ?? []).toEqual([]);
});

test("auto parents carry typed identity and close exactly once from child evidence", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init();
  expect(ref).toMatch(/^v2test#/);
  expect((await show(ref)).issue.metadata[OMP_KEYS.auto]).toBe(true);
  expect((await show(ref)).issue.metadata[OMP_KEYS.session]).toBe(app.sid);
  for (const task of ["Implement fixture", "Verify fixture"]) expect((await app.done(task)).isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(ref)).issue.status, "closed");
  await app.call({ op: "view" }); await app.event("session_stop");
  const closes = await closesOf(ref);
  expect(closes).toHaveLength(1);
  expect(closes[0].payload.evidence).toEqual([{ type: "test", command: "bun test fixture" }]);
  // Every project-scoped Kata call pins the plan's workspace, so a worktree or a moved cwd never resolves another project. Session start also fetches the agent contract, which names no project.
  expect(app.calls.filter(a => !["version", "agent-contract-hook"].includes(a[0])).every(a => a.includes("--workspace"))).toBe(true);
});

// With no session id the mirror never applies the list, so the call waits out the apply bound; shortened, the wait ends sooner with the same result.
test("a session with no id never creates an unknown automatic parent", shortened(LIMITS, "todoApplyMs", 4000, async () => {
  const app = host({ sid: null });
  expect((await app.call({ op: "init", items: ["No session identity"] })).isError).toBeUndefined();
  expect(app.calls.some(a => a[0] === "create")).toBe(false);
}));

test("contract is cached verbatim, inbox read every turn, slow hooks bounded and failures quiet", async () => {
  process.env.KATA_INBOX_USER = "v2-builder/lead";
  const app = host(); await app.event("session_start"); await app.contractReady;
  const first = await app.event("before_agent_start", { systemPrompt: ["base"] });
  const second = await app.event("before_agent_start", { systemPrompt: ["base"] });
  const contract = JSON.parse((await run(["agent-contract-hook", "--source", "kata-agent-contract-hook"])).stdout).hookSpecificOutput.additionalContext;
  expect(first.systemPrompt.join("\n")).toContain(contract);
  expect(second.systemPrompt.join("\n")).toContain(contract);
  expect(app.calls.filter(a => a[0] === "agent-contract-hook")).toHaveLength(1);
  expect(app.calls.filter(a => a[0] === "inbox")).toHaveLength(3);
  // Kata does not answer until the test lets it: the hooks must return on their own bound, not on Kata's answer.
  const held = holdKata(() => true, () => ({ code: 1, stderr: "offline", stdout: "" }));
  const slow = host({ before: held.before });
  try {
    expect(await finishes((async () => { await slow.event("session_start"); await slow.event("before_agent_start", { systemPrompt: ["base"] }); })())).toBe(true);
    expect(held.held).toBeGreaterThan(0);
    expect(slow.notices).toEqual([]);
  } finally { held.release(); }
});

test("external closes reconcile an auto parent, including non-todo children", async () => {
  const app = host(); await app.event("session_start"); const ref = await app.init(["External task"]);
  const extra = await issue("External verification child", { parent: ref });
  expect((await app.done("External task")).isError).toBeUndefined();
  await app.event("session_stop");
  await app.call({ op: "view" }); // the audit may outlast the turn's bounded wait; the view queues behind it
  expect((await show(ref)).issue.status).toBe("open");
  await kata(["close", extra, "--done", "--message", "Externally verified this additional child with an independent test run.", "--test", "external verifier", "--json"]);
  await app.event("session_stop"); await eventually(async () => (await show(ref)).issue.status, "closed");
});

test("a delegate bound to an existing plan item gets a teammate and no contract, and closes it itself", async () => {
  const parent = host(); await parent.event("session_start"); const ref = await parent.init(["Await delegated work", "Keep leading while delegated"]);
  const sessionFile = `${scratch}/delegate-one.jsonl`;
  await parent.emit("task:subagent:lifecycle", { id: "Build.Widget", agent: "task", status: "started", sessionFile, description: "Await delegated work" });
  const child = host({ agent: { kind: "sub", id: "Build.Widget", parentId: parent.ctx.agent.id }, sessionFile });
  await child.event("session_start");
  const prompt = await child.event("before_agent_start", { systemPrompt: ["child base"] });
  await parent.call({ op: "view" });
  const tracked = (await show(ref)).children.find((c: any) => c.metadata?.[OMP_KEYS.subagent] === "Build.Widget");
  expect(tracked).toBeDefined();
  const teammate = tracked.metadata.teammate;
  expect(teammate).toMatch(/^[a-z0-9][a-z0-9._-]{0,63}$/);
  expect(prompt.systemPrompt.join("\n")).toContain(`v2test#${tracked.short_id}`);
  expect(prompt.systemPrompt.join("\n")).not.toContain("<kata_contract>");
  expect(child.calls.filter((a: string[]) => a[0] === "agent-contract-hook")).toEqual([]);
  const rewritten = await child.event("tool_call", { toolName: "bash", input: { command: `kata close v2test#${tracked.short_id} --done --message '${message}' --test 'subagent verification'` } });
  expect(rewritten.input.command).toContain(`--teammate '${teammate}'`);
  // Execute the actual rewritten child command, not a parent-generated close.
  await exec("/bin/sh", ["-c", rewritten.input.command.replace(/^(env [^\n]*? )?kata /, (_: string, prefix?: string) => `${prefix ?? ""}'${binary}' `)], { env, cwd });
  expect((await show(`v2test#${tracked.short_id}`)).issue.status).toBe("closed");
  await child.event("session_shutdown");
  expect((await parent.done("Keep leading while delegated")).isError).toBeUndefined();
  await parent.event("session_stop");
  await parent.call({ op: "view" });
  expect((await show(ref)).issue.status).toBe("open"); // Native agent still running.
  await parent.emit("task:subagent:lifecycle", { id: "Build.Widget", status: "completed", sessionFile });
  await parent.call({ op: "view" }); await parent.event("session_stop");
  expect((await show(ref)).issue.status).toEqual("closed");
  expect(child.widgets).toEqual([]);
  expect(child.calls.some(a => a[0] === "meta" && a[3]?.startsWith("work."))).toBe(false);
});

test("a delegate's close carries the transcript identity from its session file header, read again until the header exists", async () => {
  const parent = host(); await parent.event("session_start"); const ref = await parent.init(["Header delegated work", "Keep leading"]);
  const sessionFile = `${scratch}/delegate-header.jsonl`;
  writeFileSync(sessionFile, "");
  await parent.emit("task:subagent:lifecycle", { id: "Header.Delegate", agent: "task", status: "started", sessionFile, description: "Header delegated work" });
  const child = host({ agent: { kind: "sub", id: "Header.Delegate", parentId: parent.ctx.agent.id }, sessionFile });
  await child.event("session_start");
  await child.event("before_agent_start", { systemPrompt: ["child base"] });
  await parent.call({ op: "view" });
  const tracked = (await show(ref)).children.find((c: any) => c.metadata?.[OMP_KEYS.subagent] === "Header.Delegate");
  const input = { command: `kata close v2test#${tracked.short_id} --done --message '${message}' --test 'header fixture'` };
  const close = (toolCallId: string) => child.event("tool_call", { toolName: "bash", toolCallId, input });
  // omp keeps the rewritten call in the delegate's history: the result of the first one, failed or not, says the additions are not its own.
  const result = async (toolCallId: string) => (await child.event("tool_result", { toolName: "bash", toolCallId, input, isError: true, content: [{ type: "text", text: "kata: refused" }] }))?.content?.map((part: any) => part.text);
  expect((await close("headerless")).input.command).not.toContain("KATA_TRANSCRIPT");
  expect(await result("headerless")).toEqual(["kata: refused", REWRITTEN_NOTE]);
  writeFileSync(sessionFile, '{"type":"session","version":3,"id":"delegate-header-id"}\n{"type":"message"}\n');
  const closing = (await close("with-header")).input.command as string;
  for (const part of ["KATA_TRANSCRIPT_AGENT='omp'", "KATA_TRANSCRIPT_SESSION_ID='delegate-header-id'", "KATA_AUTHOR='v2-builder'"]) expect(closing).toContain(part);
  expect(await result("with-header")).toBeUndefined();
  await child.event("session_shutdown");
});

test("a delegate's shell close made before its session file has a header records no session, not the lead's", async () => {
  // The lead's pair is exported and recording is on: a close run with the lead's environment would record the lead.
  process.env.KATA_CLOSE_TRANSCRIPT_ENABLED = "true";
  const parent = host({ sid: "headerless-lead", transcript: true }); await parent.event("session_start");
  const ref = await parent.init(["Headerless delegated work", "Keep leading"]);
  const sessionFile = `${scratch}/delegate-headerless.jsonl`;
  writeFileSync(sessionFile, "");
  await parent.emit("task:subagent:lifecycle", { id: "Headerless.Delegate", agent: "task", status: "started", sessionFile, description: "Headerless delegated work" });
  const child = host({ agent: { kind: "sub", id: "Headerless.Delegate", parentId: parent.ctx.agent.id }, sessionFile, transcript: true });
  await child.event("session_start");
  await child.event("before_agent_start", { systemPrompt: ["child base"] });
  await parent.call({ op: "view" });
  const tracked = (await show(ref)).children.find((c: any) => c.metadata?.[OMP_KEYS.subagent] === "Headerless.Delegate");
  const rewritten = await child.event("tool_call", { toolName: "bash", input: { command: `kata close v2test#${tracked.short_id} --done --message '${message}' --test 'headerless fixture'` } });
  // Run the rewritten command where the lead's pair is exported, as it is in the lead's process.
  const leadEnv = { ...env, KATA_TRANSCRIPT_AGENT: "omp", KATA_TRANSCRIPT_SESSION_ID: "headerless-lead", KATA_CLOSE_TRANSCRIPT_ENABLED: "true" };
  await exec("/bin/sh", ["-c", rewritten.input.command.replace(/^(env [^\n]*? )?kata /, (_: string, prefix?: string) => `${prefix ?? ""}'${binary}' `)], { env: leadEnv, cwd });
  expect((await show(`v2test#${tracked.short_id}`)).issue.status).toBe("closed");
  expect(await closeSessions(tracked.short_id)).toEqual([undefined]);
  await child.event("session_shutdown");
});

test("finished unclosed delegates remain open needs-review, with no parent proof fallback", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["Await unverified delegate", "Lead keeps working"]);
  const sessionFile = `${scratch}/delegate-unclosed.jsonl`;
  await app.emit("task:subagent:lifecycle", { id: "unclosed", agent: "task", status: "started", sessionFile, description: "Await unverified delegate" });
  await ran(app, "unclosed", sessionFile);
  await app.emit("task:subagent:lifecycle", { id: "unclosed", status: "completed", sessionFile });
  await app.done("Lead keeps working"); await app.event("session_stop");
  const child = (await show(parent)).children.find((c: any) => c.title === "Await unverified delegate");
  expect(child.status).toBe("open");
  const view = await show(`v2test#${child.short_id}`);
  expect(view.labels.some((l: any) => l.label === "needs-review")).toBe(true);
  expect((await show(parent)).issue.status).toBe("open");
});

test("a delegate on a worker thread that runs a tool before its assignment reaches it is handed back, not rolled back", async () => {
  // The lead's assignment write is held, so the worker's copy has no record yet when its delegate runs a tool. The worker's tool call waits for the
  // record, and its report reaches the lead only once the assignment has landed: the hold is lifted once the worker's delegate has started. The race is between two threads and real Kata processes, which fake timers cannot order.
  const sessionFile = `${scratch}/delegate-worker.jsonl`, id = "Worker.Delegate";
  const channel = new BroadcastChannel("kata-plugin:omp-delegates:1"), up = new BroadcastChannel("omp-worker-delegate:started");
  const { promise: reported, resolve: heard } = Promise.withResolvers<void>();
  channel.onmessage = event => { if (event.data?.kind === "ranTool" && event.data.id === id) heard(); };
  const held = holdKata(args => touches(args, OMP_KEYS.subagent));
  const app = host({ before: held.before });
  await app.event("session_start"); const parent = await app.init(["Worker delegated work", "Lead keeps working"]);
  // Not awaited: the lead's handler settles only once the held assignment write has landed.
  const emitted = app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile, description: "Worker delegated work" });
  const { promise: started, resolve: workerUp } = Promise.withResolvers<void>();
  up.onmessage = event => { if (event.data === id) workerUp(); };
  try {
    await withDelegateWorker({ binary, env, cwd, sessionFile, id, parentId: app.ctx.agent.id }, async worker => {
      try {
        await started;
        held.release();
        await reported;
        await worker.message;
        await emitted;
      } finally {
        held.release();
        channel.close(); up.close();
      }
    });
  } finally {
    held.release();
  }
  await app.emit("task:subagent:lifecycle", { id, status: "completed", sessionFile });
  await app.done("Lead keeps working"); await app.event("session_stop");
  const child = (await show(parent)).children.find((c: any) => c.title === "Worker delegated work");
  expect(child.status).toBe("open");
  expect((await show(`v2test#${child.short_id}`)).labels.some((l: any) => l.label === "needs-review")).toBe(true);
}, 20_000);

test("subagent bash attribution ignores quoted data, replaces teammates and refuses --as", async () => {
  const child = host({ agent: { kind: "sub", id: "Quoted-Agent", parentId: "parent" } });
  for (const command of ["kata --as actor-b list", "kata claim abc --as=actor-b", "echo hi && '/usr/bin/kata' --as actor-b list"]) {
    expect((await child.event("tool_call", { toolName: "bash", input: { command } })).block).toBe(true);
  }
  const data = "echo 'kata --as actor-b'; printf '%s' 'kata claim abc'";
  expect(await child.event("tool_call", { toolName: "bash", input: { command: data } })).toBeUndefined();
  const command = "kata comment abc --body '--as is just prose' --teammate other && kata list";
  const result = await child.event("tool_call", { toolName: "bash", input: { command } });
  expect(result.block).toBeUndefined();
  expect(result.input.command).toContain("--body '--as is just prose'");
  expect(result.input.command).not.toContain("--teammate other");
  expect(result.input.command.match(/--teammate/g)).toHaveLength(2);
});

test("subagent bash refuses an identity assignment but lets an unrelated one through", async () => {
  const child = host({ agent: { kind: "sub", id: "Identity-Agent", parentId: "parent" } });
  const refused = await child.event("tool_call", { toolName: "bash", input: { command: "env KATA_TEAMMATE=other kata comment abc -m hi" } });
  expect(refused.block).toBe(true);
  expect(refused.reason).toContain("the plugin sets your identity");
  expect((await child.event("tool_call", { toolName: "bash", input: { command: "KATA_AUTHOR=x bun test" } }))).toBeUndefined();
});

test("omp refuses a write or commit that names a ref of the plan, for the lead and a subagent, until KATA_REF_GUARD is off", async () => {
  const app = host(); await app.event("session_start");
  const ref = await app.init(["Guarded plan task"]);
  const write = (who: typeof app, content: string) => who.event("tool_call", { toolName: "write", input: { path: `${cwd}/notes.ts`, content } });
  const refused = await write(app, `// tracked as ${ref}`);
  expect(refused).toMatchObject({ block: true });
  expect(refused.reason).toContain(ref);
  expect(refused.reason).toContain("where Kata refs do not resolve");
  expect(refused.reason).not.toContain("KATA_REF_GUARD");
  expect(await write(app, "// tracked as README.md#tasks")).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${outside}/notes.ts`, content: ref } })).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "bash", input: { command: `git commit -m "fix ${ref}"` } })).toMatchObject({ block: true });
  expect(await app.event("tool_call", { toolName: "bash", input: { command: `kata comment ${ref} -m "note ${ref}"` } })).toBeUndefined();
  const child = { ...app.ctx, agent: { kind: "sub", id: "guard-child", parentId: app.ctx.agent.id } };
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/child.ts`, content: `// ${ref}` } }, child)).toMatchObject({ block: true });
  // What the file already holds is not added; a new folder under a symlinked cwd and a path in the home folder are judged by where they land.
  writeFileSync(`${cwd}/held.md`, `see ${ref} here\n`);
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/held.md`, content: `see ${ref} here, and more\n` } })).toBeUndefined();
  expect(await app.event("tool_call", { toolName: "edit", input: { path: `${cwd}/held.md`, old_string: `see ${ref}`, new_string: `read ${ref}` } })).toBeUndefined();
  const link = `${scratch}/cwd-link`; symlinkSync(cwd, link);
  expect(await app.event("tool_call", { toolName: "write", input: { path: `${link}/new/dir/x.ts`, content: `// ${ref}` } })).toMatchObject({ block: true });
  expect(await app.event("tool_call", { toolName: "write", input: { path: "~/kata-guard-notes.md", content: `// ${ref}` } })).toBeUndefined();
  process.env.KATA_REF_GUARD = "off";
  expect(await write(app, `// tracked as ${ref}`)).toBeUndefined();
});

test("omp keeps the refs a shell claim named across /tree and qualifies a bare claimed id", async () => {
  const app = host(); await app.event("session_start");
  const short = await issue(), ref = `v2test#${short}`, foreign = "elsewhere#q7x2";
  const write = (content: string) => app.event("tool_call", { toolName: "write", input: { path: `${cwd}/claimed.ts`, content } });
  // The unexecuted claim is recorded; a bare id is recorded with the project it resolves in.
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${short} && echo claimed` }, isError: false, details: { exitCode: 0 } });
  expect(await write(`// ${short} on its own`)).toMatchObject({ block: true });
  await eventually(async () => !!(await write(`// ${ref}`))?.block, true);
  await app.event("session_tree");
  expect(await write(`// ${ref}`)).toMatchObject({ block: true });
  // A claim of another project's issue is recorded as written.
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${foreign} && echo claimed` }, isError: false, details: { exitCode: 0 } });
  expect(await write(`// ${foreign}`)).toMatchObject({ block: true });
  // A fork shares its source's claims; any other new session starts with none.
  await app.switchSession("claims-fork", { fork: true });
  expect(await write(`// ${ref}`)).toMatchObject({ block: true });
  expect(await write(`// ${foreign}`)).toMatchObject({ block: true });
  await app.switchSession("claims-new");
  expect(await write(`// ${foreign} and ${short}`)).toBeUndefined();
});

test("a claimed bare id is known at once, though Kata is slow to resolve it, and the hook does not wait", async () => {
  let slow = false;
  const held = holdKata(() => slow, () => ({ code: 1, stderr: "offline", stdout: "" }));
  const app = host({ before: held.before }); await app.event("session_start");
  const short = await issue();
  slow = true;
  try {
    expect(await finishes(app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${short} && echo claimed` }, isError: false, details: { exitCode: 0 } }), 1000)).toBe(true);
    expect(await app.event("tool_call", { toolName: "write", input: { path: `${cwd}/slow.ts`, content: `// ${short}` } })).toMatchObject({ block: true });
  } finally { held.release(); }
});

test("pinned plan survives cwd changes and ignores another session's saved binding", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["Pinned task"]);
  app.ctx.cwd = outside;
  expect((await app.call({ op: "append", items: ["Another pinned task"] })).isError).toBeUndefined();
  expect((await show(parent)).children).toHaveLength(2);
  const next = host({ entries: app.entries }); await next.event("session_start");
  const own = await next.init(["Own task"]);
  expect(own).not.toBe(parent);
  expect((await show(parent)).children).toHaveLength(2);
});

test("new work reopens an auto parent; all-wontfix parents require review", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["Initial work"]);
  await app.done("Initial work"); await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
  await app.call({ op: "append", items: ["Additional work"] });
  expect((await show(parent)).issue.status).toBe("open");
  const dropped = host(); await dropped.event("session_start"); const retired = await dropped.init(["x"]);
  await dropped.call({ op: "drop", task: "x" }); await dropped.event("session_stop");
  await eventually(async () => (await show(retired)).labels.some((l: any) => l.label === "needs-review"), true);
  const view = await show(retired);
  expect(view.issue.status).toBe("open");
  expect(view.labels.some((l: any) => l.label === "needs-review")).toBe(true);
});

test("a flagged automatic parent is not re-audited until its revision changes", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["x"]);
  await app.call({ op: "drop", task: "x" });
  const turn = async () => {
    const before = app.calls.length;
    await app.event("session_stop"); await app.call({ op: "view" });
    return app.calls.slice(before).map(a => a[0]).filter(verb => ["audit", "events", "label"].includes(verb));
  };
  expect(await turn()).toEqual([]);
  await kata(["meta", "set", parent, "reviewer", "someone", "--json"]);
  expect(await turn()).toContain("label");
  expect(await turn()).toEqual([]);
});

test("a throttled automatic-parent close does not label the parent for review", async () => {
  let parent = "";
  const app = host({ before: (a: string[]) => a[0] === "close" && a.includes(parent) ? siblingThrottle() : undefined });
  const timers = hostTimers(app);
  await app.event("session_start");
  parent = await app.init(["Throttled parent"]);
  await app.done("Throttled parent"); await app.event("session_stop");
  // The turn's settle waits a bounded time and finishes in the background: the throttled close sets its retry timer when it lands.
  await eventually(async () => timers.size, 1);
  const view = await show(parent);
  expect(view.issue.status).toBe("open");
  expect(view.labels.some((l: any) => l.label === "needs-review")).toBe(false);
});

test("a throttled automatic-parent close is retried by the host timer", async () => {
  const { app, timers, closing, lift } = throttledClose();
  await app.event("session_start");
  const parent = await app.init(["Throttled task"]);
  await app.done("Throttled task"); await app.event("session_stop");
  await eventually(async () => timers.size, 1);
  expect((await show(parent)).issue.status).toBe("open");
  lift();
  await later(async () => { for (const timer of [...timers]) timer.run(); await closing; });
  await app.event("session_stop");
  await eventually(async () => (await show(parent)).issue.status, "closed");
});
test("binding another session cancels the pending retry through the host", async () => {
  const { app, timers } = throttledClose();
  await app.event("session_start");
  await app.init(["Throttled task"]);
  await app.done("Throttled task"); await app.event("session_stop");
  await eventually(async () => timers.size, 1);
  const other = { ...app.ctx, sessionManager: { getSessionId: () => `${app.sid}-other`, getBranch: () => [] } };
  await app.event("session_branch", {}, other);
  expect(timers.size).toBe(0);
});

test("a sibling throttle on the automatic parent's close is retried by a resumed session", async () => {
  let throttled = false;
  const app = host({ before: (a: string[]) => {
    if (!throttled && a[0] === "close") { throttled = true; return siblingThrottle(); }
  } });
  await app.event("session_start");
  const parent = await app.init(["Throttled task"]);
  const result = await app.done("Throttled task");
  expect(result.isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => throttled, true);
  expect((await show(parent)).issue.status).toBe("open");
  await later(async () => { const resumed = host({ cwd: outside, sid: app.sid, entries: app.entries }); await resumed.event("session_start"); await resumed.event("session_stop"); await resumed.call({ op: "view" }); await eventually(async () => (await show(parent)).issue.status, "closed"); });
  expect((await show(parent)).issue.status).toBe("closed");
});

test("membership changes during evidence retrieval prevent auto-parent close", async () => {
  let mutate = false;
  let parent: string;
  const app = host({ before: async (a: string[]) => {
    if (mutate && a[0] === "events") { mutate = false; await kata(["create", "Concurrent child", "--parent", parent, "--force-new", "--json"]); }
  } });
  await app.event("session_start");
  parent = await app.init(["Initial closed child"]); mutate = true;
  await app.done("Initial closed child"); await app.event("session_stop");
  await eventually(async () => mutate, false); // the evidence read ran, so the audit reached its close decision
  await app.call({ op: "view" });
  expect((await show(parent)).issue.status).toBe("open");
});

test("cross-project adoption pins new children to the claimed project", async () => {
  const name = `other-${unique()}`, other = path.join(scratch, name), nested = path.join(other, "nested");
  mkdirSync(nested, { recursive: true });
  const oldHome = nodePlatform.home;
  nodePlatform.home = scratch;
  try {
    await kata(["init", "--project", "v2other", "--json"], other);
    const commands = [
      (ref: string) => `kata --workspace '${other}' claim ${ref}`,
      (ref: string) => `env -C ~/${name} kata claim ${ref}`,
      (ref: string) => `kata --workspace ~/${name} claim ${ref}`,
      (ref: string) => `env -C '${other}' env --chdir=nested kata --workspace .. claim ${ref}`,
    ];
    for (const makeCommand of commands) {
      const foreign = await issue("Cross-project claimed issue", { owner: "v2-builder", workspace: other });
      const app = host(); await app.event("session_start");
      await app.event("tool_result", { toolName: "bash", input: { command: makeCommand(foreign), cwd }, isError: false, details: { exitCode: 0 } });
      expect((await app.call({ op: "init", items: ["Claimed-project task"] })).isError).toBeUndefined();
      const view = await show(`v2other#${foreign}`);
      const child = view.children.find((c: any) => c.title === "Claimed-project task");
      expect(child.project_id).toBe(view.issue.project_id);
      expect(await sessionParents(app.sid)).toHaveLength(0);
      await app.event("session_shutdown");
    }
  } finally { nodePlatform.home = oldHome; }
});

test("typed automatic parent can be recovered after losing the session entry", async () => {
  const app = host(); await app.event("session_start"); const parent = await app.init(["Durable existing task"]);
  const recovered = host({ sid: app.sid }); await recovered.event("session_start");
  expect((await recovered.call({ op: "init", items: ["Durable existing task", "Recovered task"] })).isError).toBeUndefined();
  expect((await show(parent)).children.map((c: any) => c.title).sort()).toEqual(["Durable existing task", "Recovered task"]);
  expect(await sessionParents(app.sid)).toHaveLength(1);
});


test("only shell claims proved by the command status adopt owned issues", async () => {
  for (const [template, adopts] of [
    ["true; kata claim REF", true], ["kata claim REF; true", false],
    ["true; kata meta set REF work.attention ok", true], ["kata meta set REF work.attention ok; true", false],
  ] as const) {
    const ref = await issue(); await kata(["claim", ref, "--json"]);
    const app = host({ sid: String(unique()) }); await app.event("session_start");
    const command = template.replace("REF", ref);
    await exec("bash", ["-c", command.replace("kata", `\"${binary}\"`)], { cwd, env });
    await app.event("tool_result", { toolName: "bash", input: { command }, isError: false });
    await app.call({ op: "init", items: ["Check shell claim"] });
    expect((await show(ref)).children?.some((c: any) => c.title === "Check shell claim") ?? false, template).toBe(adopts);
  }
});

test("proven claims adopt in order and invalid refs never reach show", async () => {
  const first = await issue(), second = await issue("Plan child", { parent: first, meta: ["todo.phase=implementation", "todo.status=pending"] });
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const app = host({ sid: String(unique()) }); await app.event("session_start");
  const refs = [`v2test#${first}`, `v2test#${second}`];
  const command = `kata claim ${refs[0]} && kata claim ${refs[1]}`;
  await exec("/bin/bash", ["-c", command.replaceAll("kata", `\"${binary}\"`)], { cwd, env });
  await app.event("tool_result", { toolName: "bash", input: { command }, isError: false });
  await eventually(async () => app.entries.some(e => e.customType === parentEntry("omp") && e.data?.parent === refs[0]), true);
  await app.call({ op: "append", items: ["Under the first claim"] });
  expect((await show(first)).children.some((c: any) => c.title === "Under the first claim")).toBe(true);
  expect((await show(`v2test#${second}`)).children ?? []).toEqual([]);
  const calls = app.calls.length;
  for (const ref of ["$ID", "2h"]) await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${ref}` }, isError: false });
  expect(app.calls.slice(calls).filter(c => c[0] === "show")).toEqual([]);
});

test("worker guard receives projects learned by its lead from list output", async () => {
  const app = host(); await app.event("session_start"); await app.init(["Worker project propagation", "Lead work"]);
  await app.event("tool_result", { toolName: "bash", input: { command: "kata list --all" }, content: [{ type: "text", text: "otherproject#d7x2" }] });
  const sessionFile = `${scratch}/r6-worker-${crypto.randomUUID()}.jsonl`, id = `r6-worker-${crypto.randomUUID()}`;
  await app.emit("task:subagent:lifecycle", { id, agent: "task", status: "started", sessionFile, description: "Worker project propagation" });
  await withDelegateWorker({ binary, env, cwd, sessionFile, id, parentId: app.ctx.agent.id, guardCommand: 'git commit -m "otherproject#z7x2"' }, async worker => {
    const answer = await worker.message;
    expect(answer.result).toMatchObject({ block: true });
  });
}, 20_000);

test("an omp list item added after a resume on a closed automatic parent goes under a new open parent, and the closed one stays closed", async () => {
  const app = host(); await app.event("session_start");
  const old = await app.init(["Earlier step"]);
  expect((await app.done("Earlier step")).isError).toBeUndefined();
  await app.event("session_stop");
  await eventually(async () => (await show(old)).issue.status, "closed");
  const reason = (await show(old)).issue.closed_reason;
  const next = host({ sid: app.sid, entries: app.entries }); await next.event("session_start");
  const fresh = await next.init(["Brand new step"]);
  expect(fresh).not.toBe(old);
  expect((await show(fresh)).issue.status).toBe("open");
  expect((await show(fresh)).children.map((c: any) => c.title)).toEqual(["Brand new step"]);
  expect((await show(old)).issue).toMatchObject({ status: "closed", closed_reason: reason });
  expect((await sessionParents(app.sid, true)).map((p: any) => p.qualified_id).sort()).toEqual([old, fresh].sort());
});

test("omp's session start asks gh about its waiting tasks, at most the limit and once, and nothing when no task waits", async () => {
  const app = host(); await app.event("session_start");
  const parent = await app.init(Array.from({ length: LIMITS.parkedPrMax + 1 }, (_, i) => `Waiting ${i}`));
  const asked: string[] = [];
  const start = async () => {
    const entries = [...app.entries];
    const core = ompCore({ entries, executable: binary, exec: async (file, args, opts) => {
      if (file !== "gh") return run(args, opts.cwd, opts.timeout, undefined, opts.input);
      asked.push(args[2]!);
      return { code: 0, stdout: '{"state":"MERGED"}', stderr: "", killed: false };
    } });
    const again = async () => {
      await core.session.start({ cwd, sessionManager: { getSessionId: () => app.sid, getBranch: () => entries } });
      await core.tools.idle(10_000);
    };
    await again();
    return again;
  };
  await start();
  expect(asked).toEqual([]);
  await Promise.all((await show(parent)).children.map(async (child: any, i: number) => {
    const url = `https://github.com/o/r/pull/${i + 1}`;
    for (const [key, value] of [["work.pr_url", url], ["work.attention", "needs-human"], ["work.attention_msg", `Waiting on merge of ${url}`], ["todo.status", "completed"]]) await kata(["meta", "set", child.short_id, key!, JSON.stringify(value), "--json-value", "--json"]);
  }));
  const again = await start();
  expect(new Set(asked).size).toBe(LIMITS.parkedPrMax);
  expect(asked).toHaveLength(LIMITS.parkedPrMax);
  await again();
  expect(asked).toHaveLength(LIMITS.parkedPrMax);
  // A merge is only told: closing a task marked done and waiting stays the agent's.
  expect((await show(parent)).children.every((c: any) => c.status === "open")).toBe(true);
});
