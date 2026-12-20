import { afterAll, beforeEach, expect, test } from "bun:test";
import os from "node:os";
import path from "node:path";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import { createKataCore } from "../../core/kata-core";
import { nodePlatform } from "../../core/node-host";
import { delegateKeys, digest, sessionParentKeys } from "../../core/model";
import type { HostId } from "../../core/settings";
import { LIMITS } from "../../core/limits";
import { daemonWhoami, labelNames, memoryDelegateStore, withBound } from "../support/kata-fixture";
import { testSettings } from "../support/core-settings";
import { delegatesFixture } from "./delegates-fixture";

// The teammate a main session writes as when KATA_TEAMMATE is unset: omp and pi take the name of the address they derive, `omp`/`pi` when none is derived; other hosts none.
function session(host: HostId, env: Record<string, string> = {}, variables: Record<string, string> = {}, answer: (actor: string) => string = daemonWhoami) {
  const calls: string[][] = [];
  const platform = { ...nodePlatform, env: { get: (name: string) => env[name], set: (name: string, value?: string) => { if (value === undefined) delete env[name]; else env[name] = value; } } };
  const core = createKataCore({
    platform, appendEntry() {}, delegateStore: memoryDelegateStore(), isMain: ctx => ctx.agent?.kind === "main",
    exec: async (_file, args) => {
      calls.push(args);
      if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }), stderr: "" };
      if (args[0] === "whoami") return { code: 0, stdout: answer("builder"), stderr: "" };
      return { code: 0, stdout: "{}", stderr: "" };
    },
  }, { settings: testSettings("kata", variables, host) });
  const ctx = { cwd: "/work/Parser Folder", agent: { kind: "main" }, sessionManager: { getSessionId: () => "sess-1", getBranch: () => [] } };
  const start = async () => { await core.session.start(ctx); await core.session.inboxReady(); };
  const teammateFlags = () => calls.filter(args => args[0] !== "version").map(args => args.includes("--teammate") ? args[args.indexOf("--teammate") + 1] : undefined);
  return { core, ctx, calls, start, teammateFlags, env };
}
const NAME = `omp-parser-folder-${digest("sess-1").slice(0, 6)}`;

test("an omp lead with no KATA_TEAMMATE takes its derived address's name, and the plugin's own Kata calls after the derive carry it", async () => {
  const s = session("omp");
  expect(s.core.session.teammate()).toBe("");
  await s.start();
  expect(s.core.session.address()).toBe(`builder/${NAME}`);
  expect(s.core.session.teammate()).toBe(NAME);
  const before = s.calls.length;
  await s.core.todo.apply(s.ctx, "init", { items: ["One"] });
  const after = s.calls.slice(before).filter(args => args[0] !== "version");
  expect(after.length).toBeGreaterThan(0);
  expect(after.some(args => args.includes(NAME))).toBe(true);
  for (const args of after) if (args.includes("--teammate")) expect(args).toContain(NAME);
});

test("pi names its lead the same way, with its own prefix", async () => {
  const s = session("pi");
  await s.start();
  expect(s.core.session.teammate()).toBe(`pi-parser-folder-${digest("sess-1").slice(0, 6)}`);
});

test("with the session inbox off the lead's teammate is the host name from the first call", async () => {
  const s = session("omp", {}, { KATA_OMP_SESSION_INBOX: "0" });
  await s.start();
  expect(s.core.session.address()).toBeUndefined();
  expect(s.core.session.teammate()).toBe("omp");
  expect(s.teammateFlags().filter(flag => flag !== undefined).every(flag => flag === "omp")).toBe(true);
  expect(s.teammateFlags()).toContain("omp");
});

test("an explicit KATA_TEAMMATE wins and the plugin adds no flag of its own: Kata reads the variable", async () => {
  const s = session("omp", { KATA_TEAMMATE: "chosen" });
  await s.start();
  expect(s.core.session.teammate()).toBe("chosen");
  expect(s.teammateFlags().every(flag => flag === undefined)).toBe(true);
});

test("a host that derives no default teammate keeps the lead without one", async () => {
  const s = session("claude");
  await s.start();
  expect(s.core.session.teammate()).toBe("");
  expect(s.teammateFlags().every(flag => flag === undefined)).toBe(true);
});

const fromEnv = (actor: string) => JSON.stringify({ kata_api_version: 1, actor, source: "env" });
const bound = (s: ReturnType<typeof session>) => s.calls.filter(args => args[0] !== "version" && args[0] !== "whoami");

test("whoami naming the actor from the environment still gives the lead its teammate, from the bind", async () => {
  const s = session("omp", {}, {}, fromEnv);
  await s.start();
  expect(s.core.session.address()).toBeUndefined();
  expect(s.core.session.teammate()).toBe(NAME);
  await s.core.todo.apply(s.ctx, "init", { items: ["One"] });
  expect(bound(s).length).toBeGreaterThan(0);
  expect(bound(s).some(args => args.includes(NAME))).toBe(true);
  for (const args of bound(s)) if (args.includes("--teammate")) expect(args).toContain(NAME);
});

test("the teammate is there when session.start returns, before any answer of whoami", async () => {
  const s = session("omp", {}, {}, () => { throw new Error("daemon down"); });
  await s.core.session.start(s.ctx);
  expect(s.core.session.teammate()).toBe(NAME);
  expect(s.core.session.teammateImplicit()).toBe(true);
});

test("the teammate is kept by the plugin and not written into the process environment, also across a rebind", async () => {
  const s = session("omp");
  await s.start();
  expect(s.env.KATA_TEAMMATE).toBeUndefined();
  await s.core.session.tree(s.ctx);
  expect(s.core.session.teammate()).toBe(NAME);
  expect(s.core.session.teammateImplicit()).toBe(true);
});

test("an explicit KATA_TEAMMATE is left as set and is not implicit", async () => {
  const s = session("omp", { KATA_TEAMMATE: "chosen" });
  await s.start();
  expect(s.env.KATA_TEAMMATE).toBe("chosen");
  expect(s.core.session.teammateImplicit()).toBe(false);
});

// Sessions on real Kata, which names the actor from the environment (KATA_AUTHOR).
const { lead, kata, ticketRef, env, show, resume, cwd, fault, childRef } = delegatesFixture();
// The daemon names the actor (source `daemon`), as it does with Kata's token identity mode: the case a derived address needs.
const daemonNames = () => { fault.rewrite = (args, out) => args[0] === "whoami" ? { ...out, stdout: JSON.stringify({ kata_api_version: 1, actor: "lead-actor", source: "daemon" }) } : out; };
const DELEGATE = delegateKeys("omp");
const started = async (a: ReturnType<typeof lead>) => { await a.core.session.start(a.ctx); await a.core.session.inboxReady(); };
const unsetTeammate = () => { delete process.env.KATA_TEAMMATE; delete env.KATA_TEAMMATE; };
const savedTeammate = process.env.KATA_TEAMMATE;
beforeEach(unsetTeammate);
afterAll(() => { if (savedTeammate !== undefined) process.env.KATA_TEAMMATE = savedTeammate; });
const KEYS = sessionParentKeys("omp");

test("a resume in another folder and a fork keep the teammate the session first had", async () => {
  const a = lead();
  await a.plan(["Own step"]);
  const teammate = a.core.session.teammate();
  expect(teammate).toStartWith("omp-");
  unsetTeammate();
  const b = lead({ entries: a.entries, id: a.id });
  b.ctx.cwd = path.join(os.tmpdir(), "another-folder");
  await b.core.session.start(b.ctx);
  expect(b.core.session.teammate()).toBe(teammate);
  unsetTeammate();
  const fork = await resume(a, { fork: true });
  expect(fork.id).not.toBe(a.id);
  expect(fork.core.session.teammate()).toBe(teammate);
});

test("a resumed session takes back the end marks of its automatic parent", async () => {
  daemonNames();
  const a = lead(); await started(a); const parent = await a.plan(["Open alpha", "Open beta"]);
  await a.core.session.shutdown(a.ctx);
  expect((await show(parent)).issue.metadata[KEYS.ended]).toBe(a.id);
  unsetTeammate();
  const b = await resume(a);
  b.core.session.input("carry on");
  // The prompt waits `boundMs` for the take-back; a loaded machine must not cut it short.
  await withBound(LIMITS, 10_000, () => b.core.session.beforePrompt(b.ctx, {}));
  const back = await show(parent);
  expect(labelNames(back)).not.toContain("needs-review");
  expect(back.issue.metadata[KEYS.ended]).toBeUndefined();
});

test("a ticket the lead claimed from its shell, with no teammate, is delegated and assigned", async () => {
  daemonNames();
  const a = lead(); await started(a); await a.plan(["Build the sigma widget"]);
  const ref = await ticketRef("Shell claimed ticket");
  await kata(["claim", ref, "--json"]);
  const [reserved] = await a.delegates.check([`Work ${ref}: write the thing`], "sigma-call", undefined);
  expect(reserved).toMatchObject({ ref, ticket: true });
  await a.delegates.start({ id: "sigma", sessionId: "sigma", leadSessionId: a.id, text: `Work ${ref}`, call: "sigma-call" });
  expect((await show(ref)).issue.metadata[DELEGATE.subagent]).toBe("sigma");
});

test("a pi child's check treats the lead's children with no teammate as the lead's own when the marker says its teammate is the default", async () => {
  // The core here is no pi lead: its own teammate is explicit, as a child process's core never has the lead's default to go by.
  const a = lead(undefined, undefined, undefined, undefined, { KATA_TEAMMATE: "lead-x" }); const parent = await a.plan(["Own step"]);
  const ticket = await ticketRef("Child ticket");
  await a.core.todo.apply(a.ctx, "append", { items: [`${ticket}: do the child thing`] });
  await kata(["claim", ticket, "--json"]);
  const scope = { parent, workspace: cwd, leadTeammate: "pi-lead-abc123", leadSession: a.id };
  const asked = (implicit: boolean) => a.delegates.check([`Work ${ticket}`], undefined, { ...scope, leadImplicit: implicit });
  const [reserved] = await asked(true);
  expect(reserved).toMatchObject({ ref: ticket, ticket: true });
  await expect(asked(false)).rejects.toThrow();
});

test("a plan parent is claimed and checked without a teammate: a second session binds the explicit parent the first claimed", async () => {
  const a = lead(); const parent = await a.plan(["Own step"]);
  expect((await show(parent)).issue.metadata.teammate).toBeUndefined();
  unsetTeammate();
  const b = lead(undefined, undefined, undefined, undefined, { KATA_REF: parent });
  const result = await b.core.todo.apply(b.ctx, "init", { items: ["Second step"] });
  expect(result.failed, result.text).toBeFalsy();
  const own = (await show(parent)).children.find((c: any) => c.title === "Own step");
  expect(own.metadata.teammate).toStartWith("omp-");
  expect((await show(parent)).issue.metadata.teammate).toBeUndefined();
});

test("the plugin's own writes of the new session carry the teammate from its first call after a resume with delegates", async () => {
  const a = lead(); await started(a); const parent = await a.plan(["Build the tau widget"]);
  await a.delegates.apply(a.started("tau", "Build the tau widget"));
  unsetTeammate();
  const seen: string[][] = [];
  fault.refuse = async args => { seen.push(args); return undefined; };
  try { await resume(a); } finally { fault.refuse = undefined; }
  const calls = seen.filter(args => !["version", "whoami"].includes(args[0]!));
  expect(calls.length).toBeGreaterThan(0);
  for (const args of calls) expect(args).toContain("--teammate");
  expect(parent).toBeString();
});

test("an item another session still holds stays refused under its default teammate; once that session ended, the next takes it and restamps its teammate", async () => {
  const a = lead(); const parent = await a.plan(["Held item", "Other item"]);
  const ref = await childRef(parent, "Held item");
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Held item" })).failed).toBeFalsy();
  const teammateA = (await show(ref)).issue.metadata.teammate;
  expect(teammateA).toStartWith("omp-");
  unsetTeammate();
  const b = lead();
  expect((await b.core.todo.apply(b.ctx, "init", { ref: parent, items: ["Held item", "Other item"] })).failed).toBeFalsy();
  const refused = await b.core.todo.apply(b.ctx, "block", { task: "Held item", reason: "waiting on review" });
  expect(refused.failed, refused.text + JSON.stringify((await show(ref)).issue.metadata)).toBeTruthy();
  expect((await show(ref)).issue.metadata.teammate).toBe(teammateA);
  await a.core.session.shutdown(a.ctx);
  expect((await show(ref)).issue.metadata["todo.session"]).toBeUndefined();
  const taken = await b.core.todo.apply(b.ctx, "block", { task: "Held item", reason: "waiting on review" });
  expect(taken.failed, taken.text).toBeFalsy();
  const now = (await show(ref)).issue.metadata.teammate;
  expect(now).toStartWith("omp-");
  expect(now).not.toBe(teammateA);
});

test("a pending item whose todo.session names a live session is held, and refused to another session", async () => {
  const a = lead(); const parent = await a.plan(["First", "Held pending"]);
  const ref = await childRef(parent, "Held pending");
  await kata(["meta", "set", ref, "todo.session", a.id, "--json"]);
  expect((await show(ref)).issue.metadata["todo.status"]).toBe("pending");
  unsetTeammate();
  const b = lead();
  expect((await b.core.todo.apply(b.ctx, "init", { ref: parent, items: ["First", "Held pending"] })).failed).toBeFalsy();
  const refused = await b.core.todo.apply(b.ctx, "block", { task: "Held pending", reason: "waiting on review" });
  expect(refused.failed, refused.text).toBeTruthy();
  expect(refused.text).toContain(a.id);
});

test("only the generated default shape is taken over: a user's omp-reviewer stays refused", async () => {
  const a = lead(); const parent = await a.plan(["First", "Reviewed item"]);
  const ref = await childRef(parent, "Reviewed item");
  await kata(["meta", "set", ref, "teammate", "omp-reviewer", "--json"]);
  await a.core.session.shutdown(a.ctx);
  unsetTeammate();
  const b = lead();
  await b.core.todo.apply(b.ctx, "init", { ref: parent, items: ["First", "Reviewed item"] });
  const refused = await b.core.todo.apply(b.ctx, "block", { task: "Reviewed item", reason: "waiting on review" });
  expect(refused.failed, refused.text).toBeTruthy();
  expect(refused.text).toContain("omp-reviewer");
  expect((await show(ref)).issue.metadata.teammate).toBe("omp-reviewer");
});

test("a graceful end reads no item the loaded plan shows unmarked, and releases a started item before a pending one", async () => {
  const a = lead(); const parent = await a.plan(["Started", "Pending marked", "Unmarked"]);
  const [started, pending, unmarked] = [await childRef(parent, "Started"), await childRef(parent, "Pending marked"), await childRef(parent, "Unmarked")];
  await kata(["meta", "unset", unmarked, "todo.session", "--json"]);
  await a.core.todo.apply(a.ctx, "view", {}, { force: true });
  const shows: string[] = [];
  fault.refuse = async args => { if (args[0] === "show") shows.push(args[1]!); return undefined; };
  try { await a.core.session.shutdown(a.ctx); } finally { fault.refuse = undefined; }
  expect(shows).not.toContain(unmarked);
  expect(shows.indexOf(started)).toBeGreaterThanOrEqual(0);
  expect(shows.indexOf(started)).toBeLessThan(shows.indexOf(pending));
  expect((await show(pending)).issue.metadata["todo.session"]).toBeUndefined();
});

test("another session's default teammate on a ticket is no bar to refusal: a ticket the first session claimed stays refused to the second", async () => {
  const a = lead(); const parent = await a.plan(["Held item"]);
  const item = await childRef(parent, "Held item");
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Held item" })).failed).toBeFalsy();
  const teammateA = (await show(item)).issue.metadata.teammate;
  const ticket = await ticketRef("Ticket of the first session");
  await kata(["claim", ticket, "--json"]);
  await kata(["meta", "set", ticket, "teammate", teammateA, "--json"]);
  unsetTeammate();
  const b = lead();
  expect((await b.core.todo.apply(b.ctx, "init", { ref: parent, items: ["Held item"] })).failed).toBeFalsy();
  await expect(b.delegates.check([`Work ${ticket}: write the thing`], "b-call", undefined)).rejects.toThrow();
  expect((await show(ticket)).issue.metadata.teammate).toBe(teammateA);
});

test("an explicit takeover of an item a crashed session still marks takes it and restamps the teammate", async () => {
  const a = lead(); const parent = await a.plan(["Held item", "Other item"]);
  const ref = await childRef(parent, "Held item");
  expect((await a.core.todo.apply(a.ctx, "start", { task: "Held item" })).failed).toBeFalsy();
  const teammateA = (await show(ref)).issue.metadata.teammate;
  unsetTeammate();
  const b = lead();
  expect((await b.core.todo.apply(b.ctx, "init", { ref: parent, items: ["Held item", "Other item"] })).failed).toBeFalsy();
  expect((await show(ref)).issue.metadata["todo.session"]).toBe(a.id);
  const taken = await b.core.todo.apply(b.ctx, "start", { task: "Held item", takeover: true });
  expect(taken.failed, taken.text).toBeFalsy();
  const after = (await show(ref)).issue.metadata;
  expect(after["todo.session"]).toBe(b.id);
  expect(after.teammate).toStartWith("omp-");
  expect(after.teammate).not.toBe(teammateA);
});
