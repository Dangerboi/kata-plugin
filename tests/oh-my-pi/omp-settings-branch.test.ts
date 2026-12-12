import { afterEach, expect, test } from "bun:test";
import { inboxChildren, realKata, until } from "../support/kata-fixture";
import { ompHost, setPluginSettings } from "./omp-host";

const store = realKata({ prefix: "omp-settings-branch", author: "v2-builder", project: "omp-v2-live", adopt: true });
const apps: ReturnType<typeof ompHost>[] = [];
afterEach(async () => { for (const app of apps.splice(0)) await app.event("session_shutdown"); setPluginSettings(() => ({})); });

for (const [initial, next] of [[false, true], [true, false]] as const) test(`branch applies liveInbox ${initial} -> ${next}`, async () => {
  let liveInbox = initial;
  setPluginSettings(() => ({ liveInbox }));
  process.env.KATA_INBOX_USER = `v2-builder/branch-${initial}`;
  const sent: string[] = [];
  const app = ompHost({ cwd: store.cwd, sid: `branch-${initial}`, run: (args, opts) => store.run(args, opts.cwd, opts.timeout, undefined, opts.input), sendUserMessage: (text) => { sent.push(text); } });
  apps.push(app);
  await app.event("session_start");
  if (initial) expect(await until(() => app.calls.some(a => a[0] === "inbox"))).toBe(true);
  const refs = await Promise.all([store.issue("Branch selected"), store.issue("Branch other 1"), store.issue("Branch other 2")]);
  if (!initial) await store.kata(["notify", refs[1], "--to", process.env.KATA_INBOX_USER!, "--message", "already-present", "--json"]);
  liveInbox = next;
  app.ctx.sessionManager.switchTo(`branch-new-${initial}`, {});
  await app.event("session_branch");
  // A follower counts what is already in the inbox when it reads the head as present, not new; its first inbox read
  // follows that head read, so notify only once that read is issued.
  const reads = () => app.calls.filter(a => a[0] === "inbox").length, before = reads();
  if (next) expect(await until(() => reads() > before)).toBe(true);
  if (!next) expect(await until(() => inboxChildren(store.cwd).length === 0)).toBe(true);
  await store.kata(["notify", refs[0], "--to", process.env.KATA_INBOX_USER!, "--message", "branch-message", "--json"]);
  if (next) {
    expect(await until(() => sent.some(text => text.includes("branch-message")))).toBe(true);
    expect(sent.some(text => text.includes("already-present"))).toBe(false);
  } else {
    const prompt = await app.event("before_agent_start", { systemPrompt: ["base"] });
    const section = [...(prompt?.systemPrompt ?? []), prompt?.message?.content ?? ""].join("\n");
    expect(section).toContain("branch-message");
    expect(sent).toEqual([]);
  }
});

test("an unchanged live setting keeps the existing follower on branch", async () => {
  setPluginSettings(() => ({ liveInbox: true }));
  process.env.KATA_INBOX_USER = "v2-builder/branch-unchanged";
  const app = ompHost({ cwd: store.cwd, sid: "branch-unchanged", run: (args, opts) => store.run(args, opts.cwd, opts.timeout, undefined, opts.input), sendUserMessage: () => {} });
  apps.push(app);
  await app.event("session_start");
  expect(await until(() => inboxChildren(store.cwd).length === 1)).toBe(true);
  const [first] = inboxChildren(store.cwd);
  app.ctx.sessionManager.switchTo("branch-unchanged-new", {});
  await app.event("session_branch");
  expect(inboxChildren(store.cwd)).toEqual([first]);
});
