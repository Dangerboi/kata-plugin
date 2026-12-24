import { expect, test } from "bun:test";
import { MINIMUM_VERSION } from "../../core/kata-cli";
import { createKataCore } from "../../core/kata-core";
import { LIMITS } from "../../core/limits";
import { nodePlatform } from "../../core/node-host";
import { digest } from "../../core/model";
import { snapshotEntry } from "../../core/saved-state";
import { daemonWhoami, memoryDelegateStore } from "../support/kata-fixture";
import { testSettings } from "../support/core-settings";

// The address a session reads its inbox at, derived from the actor the daemon confirms: the rules are the core's, whatever host starts the session.
// Kata is a stub: `whoami` answers as the test says, every other call finds an empty store.
type Whoami = (attempt: number) => string | Error;
const confirmed = (actor = "builder"): Whoami => () => daemonWhoami(actor);

// `saved`: the teammate a resumed session's own snapshot holds.
function session(whoami: Whoami, env: Record<string, string> = {}, variables: Record<string, string> = {}, saved?: string, options: { entries?: { type: string; customType: string; data: unknown }[]; prefetch?: true } = {}) {
  let asked = 0;
  const timers: { fire: () => void; ms: number }[] = [];
  const platform = { ...nodePlatform, env: { get: (name: string) => env[name], set: () => {} }, setTimer: (fire: () => void, ms: number) => { const timer = { fire, ms }; timers.push(timer); return timer; }, clearTimer: () => {} };
  const entries = options.entries ?? [];
  const core = createKataCore({
    platform, appendEntry(customType: string, data: unknown) { entries.push({ type: "custom", customType, data }); }, delegateStore: memoryDelegateStore(), isMain: ctx => ctx.agent?.kind === "main",
    exec: async (_file, args) => {
      if (args[0] === "version") return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: MINIMUM_VERSION }), stderr: "" };
      if (args[0] === "whoami") {
        const answer = whoami(++asked);
        if (answer instanceof Error) throw answer;
        return { code: 0, stdout: answer, stderr: "" };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    },
  }, { settings: testSettings("kata", variables), ...saved ? { hostTeammate: "omp" } : {}, ...options.prefetch ? { prefetch: true } : {} });
  const branch = (id: string) => saved ? [{ type: "custom", customType: snapshotEntry("omp"), data: { version: 1, sessionId: id, teammate: saved, plan: { tasks: [] } } }] : entries.filter(entry => (entry.data as { sessionId?: string }).sessionId === id);
  const ctx = (id: string, cwd = "/work/Parser Folder") => ({ cwd, agent: { kind: "main" }, sessionManager: { getSessionId: () => id, getBranch: () => branch(id) } });
  return { core, ctx, asked: () => asked, timers, entries };
}
const start = async (s: ReturnType<typeof session>, id: string) => {
  const ctx = s.ctx(id);
  await s.core.session.start(ctx);
  await s.core.session.inboxReady();
  return ctx;
};

test("a session with no KATA_INBOX_USER derives `<actor>/<host>-<folder>-<id digest>` from the actor the daemon confirms", async () => {
  const s = session(confirmed("builder"));
  await start(s, "session-one");
  const address = s.core.session.address();
  expect(address).toBe(`builder/omp-parser-folder-${digest("session-one").slice(0, 6)}`);
});

test("two sessions of one folder whose ids share their first hex digits get different addresses", async () => {
  const address = async (id: string) => { const s = session(confirmed()); await start(s, id); return s.core.session.address(); };
  const a = await address("019350a1-2b3c-7d4e-8f50-000000000001"), b = await address("019350a1-2b3c-7d4e-8f50-000000000002");
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  expect(a).not.toBe(b);
});

test("a session resumed from another folder reads the address its saved teammate gives, and never a name other sessions share", async () => {
  const name = `omp-first-folder-${digest("s").slice(0, 6)}`;
  const resumed = session(confirmed(), {}, {}, name);
  await start(resumed, "s");
  expect(resumed.core.session.address()).toBe(`builder/${name}`);
  for (const shared of ["omp", `omp-first-folder-${digest("the fork's source").slice(0, 6)}`]) {
    const other = session(confirmed(), {}, {}, shared);
    await start(other, "s");
    expect(other.core.session.address(), shared).toBe(`builder/omp-parser-folder-${digest("s").slice(0, 6)}`);
  }
});

// The host keeps no default teammate (Claude Code, Codex, Hermes, dsh): the saved address is what a resume has.
test("a host that names no teammate keeps the derived address across a resume from another folder", async () => {
  const first = session(confirmed());
  await start(first, "s");
  const again = session(confirmed(), {}, {}, undefined, { entries: first.entries });
  await again.core.session.start(again.ctx("s", "/work/Other Folder"));
  await again.core.session.inboxReady();
  expect(again.core.session.address()).toBe(first.core.session.address());
});

test("a derive asked for while a session is still binding waits for what the session saved", async () => {
  let answers = false;
  const name = `omp-first-folder-${digest("next").slice(0, 6)}`;
  const s = session(() => answers ? daemonWhoami("builder") : new Error("daemon unavailable"), {}, {}, name, { prefetch: true });
  await start(s, "previous");
  // Kata answers again, and the retry pause of the unanswered derive is over.
  answers = true;
  for (const timer of s.timers) timer.fire();
  await start(s, "next");
  expect(s.core.session.address()).toBe(`builder/${name}`);
});

test("a prompt says nothing of the inbox while Kata has not named the address", async () => {
  const s = session(() => new Error("daemon unavailable"));
  const ctx = await start(s, "s");
  expect((await s.core.session.beforePrompt(ctx, { contract: false })).sections.inbox).toBeUndefined();
});

test("KATA_TEAMMATE names the derived address's session part; an explicit KATA_INBOX_USER derives nothing and asks Kata nothing", async () => {
  const named = session(confirmed("builder"), { KATA_TEAMMATE: "lead-mate" });
  await start(named, "s");
  expect(named.core.session.address()).toBe("builder/lead-mate");
  const explicit = session(confirmed("builder"), { KATA_INBOX_USER: "me/session" });
  await start(explicit, "s");
  expect(explicit.core.session.address()).toBe("me/session");
  expect(explicit.asked()).toBe(0);
});

test("an actor the daemon did not confirm makes no address, and is not asked again by later prompts", async () => {
  const s = session(() => JSON.stringify({ kata_api_version: 1, actor: "builder", source: "env" }));
  const ctx = await start(s, "s");
  expect(s.core.session.address()).toBeUndefined();
  const afterStart = s.asked();
  for (let i = 0; i < 4; i++) await s.core.session.beforePrompt(ctx, { contract: false });
  await s.core.session.inboxReady();
  expect(s.asked()).toBe(afterStart);
});

test("a whoami that failed is not asked again within the backoff; once it passes, a later prompt retries and derives the address", async () => {
  let failing = true;
  const s = session(() => failing ? new Error("kata whoami timed out") : daemonWhoami("builder"));
  const ctx = await start(s, "s");
  expect(s.core.session.address()).toBeUndefined();
  const afterStart = s.asked();
  expect(afterStart).toBeGreaterThan(0);
  for (let i = 0; i < 4; i++) await s.core.session.beforePrompt(ctx, { contract: false });
  await s.core.session.inboxReady();
  expect(s.asked()).toBe(afterStart);
  failing = false;
  for (const timer of s.timers.filter(timer => timer.ms === LIMITS.deriveRetryMs)) timer.fire();
  await s.core.session.beforePrompt(ctx, { contract: false });
  await s.core.session.inboxReady();
  expect(s.core.session.address()).toBe(`builder/omp-parser-folder-${digest("s").slice(0, 6)}`);
});

test("with the host's session inbox switched off there is no derived address and Kata is not asked", async () => {
  const s = session(confirmed(), {}, { KATA_OMP_SESSION_INBOX: "0" });
  await start(s, "s");
  expect(s.core.session.address()).toBeUndefined();
  expect(s.asked()).toBe(0);
});
