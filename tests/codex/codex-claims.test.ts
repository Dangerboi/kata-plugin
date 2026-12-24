import { expect, test } from "bun:test";
import { kataWrapper } from "../support/kata-wrapper";
import path from "node:path";
import { codexReal, E, hook, contextOf, claimedTwice, POLLED } from "./codex-host";

// Adopting a lead's shell claim, and a second claim beside the plan parent.

const real = codexReal();

async function claimedByShell(session: string, wrapMs: number) {
  const root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const slowed = kataWrapper(real.scratch, { target: real.binary, name: `slow-${wrapMs}` });
  if (wrapMs) slowed.slow(wrapMs, ["show"]);
  const binary = wrapMs ? slowed.path : real.binary;
  const env = { ...real.env, PLUGIN_DATA: data, KATA_CODEX_EXECUTABLE: binary };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const made = await real.run(["create", `Shell claimed parent ${session}`, "--agent", "--idempotency-key", `${session}-parent`], root, undefined, real.env);
  const ref = `codextest#${/OK create (\w+)/.exec(made.stdout)![1]}`;
  const claimed = await real.run(["claim", ref], root, undefined, real.env);
  expect(claimed.code).toBe(0);
  run(E.start());
  const call = { tool_use_id: "exec-claim", tool_input: { command: `kata claim ${ref}` } };
  run(E.bashPre(call));
  expect(run(E.bashPost({ ...call, tool_response: claimed.stdout })).status).toBe(0);
  return { ref, adopted: contextOf(run(E.start({ source: "resume" })).stdout) };
}

test("a lead's shell kata claim is adopted before its hook ends", { timeout: 60000 }, async () => {
  const { ref, adopted } = await claimedByShell("shell-claim", 0);
  expect(adopted).toContain(`Kata parent ${ref}`);
});

test("a lead's shell kata claim is adopted before its hook ends when Kata is slow", { timeout: 120000 }, async () => {
  const { ref, adopted } = await claimedByShell("shell-claim-slow", 150);
  expect(adopted).toContain(`Kata parent ${ref}`);
});

test("Codex says where new steps go when a second claim keeps the first plan parent, once, before the next plan write", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "keep-parent");
  expect(await s.claim(s.first)).not.toContain("still adds steps");
  expect(s.plan(`Step under first`)).toContain(s.first);
  const told = await s.claim(s.second);
  expect(told).toContain(s.first);
  expect(told).toContain(s.second);
  expect(told).toContain("update_plan");
  expect(told).toContain(`claim ${s.second} again`);
  // The steps stay where they are, and the notice is not repeated.
  const next = s.plan("Step under first", `Step added later`);
  expect(next).not.toContain("still adds steps");
  expect(next).not.toContain(`${s.second} is not the plan parent`);
  expect(await s.claim(s.second)).not.toContain("still adds steps");
  expect(await s.children(s.second)).not.toContain("Step added later");
});

test("Codex stays quiet about a repeat claim of the plan parent and about a second claim that failed", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "quiet-claims");
  await s.claim(s.first);
  s.plan("Step under first");
  expect(await s.claim(s.first)).not.toContain("still adds steps");
  expect(await s.claim(s.second, `ERR claim conflict: ${s.second} is claimed by someone else\n`)).not.toContain("still adds steps");
  expect(s.plan("Step under first", "Step added later")).not.toContain(s.second);
});

test("Codex tells a repeat claim of a kept second issue once even when Kata is slow, across hook processes", { timeout: 120000 }, async () => {
  const s = await claimedTwice(real, "slow-kept", { wrapMs: 400 });
  await s.claim(s.first);
  s.plan("Step under first");
  expect(await s.claim(s.second)).toContain("still adds");
  expect(await s.claim(s.second)).not.toContain("still adds");
});

test("Codex says KATA_REF keeps the plan parent when a second issue is claimed, once", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "fixed-ref", { fixed: true });
  s.plan("Step under first");
  const told = await s.claim(s.second);
  expect(told).toContain("KATA_REF");
  expect(told).toContain(s.first);
  expect(told).toContain(s.second);
  expect(await s.claim(s.second)).not.toContain("KATA_REF");
});

// The lead's one step under the first claimed issue, closed in Kata as the agent closes it.
async function finishStep(s: Awaited<ReturnType<typeof claimedTwice>>, step: string) {
  const shown = JSON.parse((await real.run(["show", s.first, "--json"], s.root, undefined, s.env)).stdout);
  const id = shown.children.find((child: any) => child.title === step).short_id;
  expect((await real.run(["close", `codextest#${id}`, "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed."], s.root, undefined, s.env)).code).toBe(0);
}

test("Codex moves a finished plan to the claimed issue and says so with the claim's own result", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "move-finished");
  await s.claim(s.first);
  s.plan("Step under first");
  await finishStep(s, "Step under first");
  expect(await s.claim(s.second)).toContain(`go under ${s.second}`);
  s.plan("Step under second");
  const titles = async (ref: string) => JSON.parse((await real.run(["show", ref, "--json"], s.root, undefined, s.env)).stdout).children.map((child: any) => child.title);
  expect(await titles(s.second)).toEqual(["Step under second"]);
  expect(await titles(s.first)).toEqual(["Step under first"]);
});

test("Codex tells the model when a closed parent refuses a step", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "refused-step");
  await s.claim(s.first);
  s.plan("Step under first");
  await finishStep(s, "Step under first");
  expect((await real.run(["close", s.first, "--wontfix", "--message", "Closed by the test so that every new step is refused under this closed parent."], s.root, undefined, s.env)).code).toBe(0);
  expect(s.plan("Step after close")).toContain("Kata refused the latest change");
});

test("Codex says with the claim's own result, once, that the expiry of a --ttl claim is gone", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "ttl-line");
  s.plan(`${s.first}: review the change`);
  expect(await s.claim(s.first, undefined, false, true)).toContain(`removed the ttl expiry of your claim on ${s.first}`);
  expect(JSON.parse((await real.run(["show", s.first, "--json"], s.root, undefined, s.env)).stdout).issue.assignment_expires_on ?? null).toBeNull();
  expect(await s.claim(s.first)).not.toContain("removed the ttl expiry");
});

type Claimed = Awaited<ReturnType<typeof claimedTwice>>;
function listed(s: Claimed, id: string, ...steps: [string, string][]) {
  const call = { tool_input: { plan: steps.map(([step, status]) => ({ step, status })) }, tool_use_id: id };
  s.run(E.planPre(call));
  return contextOf(s.run(E.planPost(call)).stdout);
}
const askPerson = async (s: Claimed, ref: string) => expect((await real.run(["meta", "set", ref, "work.attention", "needs-human"], s.root, undefined, s.env)).code).toBe(0);
const stopped = (s: Claimed) => s.run(E.stop({ last_assistant_message: "Done for now." })).stdout;

test("Codex's Stop leaves out what asks for a person, tells a ticket action apart, and stays silent when nothing else is open", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "stop-person");
  const context = listed(s, "exec-plan", ["Wait for sign-off", "pending"], [`${s.first}: review the change`, "pending"]);
  await askPerson(s, /Wait for sign-off \((codextest#\w+)\)/.exec(context)![1]!);
  const reason = JSON.parse(stopped(s)).reason;
  expect(reason).not.toContain("Wait for sign-off");
  expect(reason).toContain("pending, ticket action");
  expect(reason).toContain("the ticket stays open for its review");
  expect(reason).not.toContain("close with");
  await askPerson(s, s.first);
  s.run(POLLED);
  expect(stopped(s)).toBe("");
});

test("Codex says what dropping a ticket step in progress left on its ticket", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "drop-ticket");
  listed(s, "exec-plan-1", [`${s.first}: review the change`, "in_progress"], ["Other work", "pending"]);
  expect(listed(s, "exec-plan-2", ["Other work", "pending"])).toContain("stays open and claimed; dropping its item commented on it and set its todo.status to pending");
  const issue = JSON.parse((await real.run(["show", s.first, "--json"], s.root, undefined, s.env)).stdout).issue;
  expect(issue.owner).toBeTruthy();
  expect(issue.metadata["todo.status"]).toBe("pending");
});

test("Codex says with the next plan update that a claim it could not read the ref of did not move the plan, once", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "unread-claim");
  const call = { tool_use_id: "exec-unread", tool_input: { command: `kata claim "$ref"` } };
  s.run(E.bashPre(call));
  s.run(E.bashPost({ ...call, tool_response: "" }));
  expect(s.plan("First step")).toContain("could not read which ticket `kata claim $ref` claimed");
  expect(s.plan("First step", "Second step")).not.toContain("kata claim $ref");
});

test("Codex takes a spelled claim's success line also when the same command shows the issue", { timeout: 90000 }, async () => {
  const s = await claimedTwice(real, "claim-and-show");
  const claimed = await real.run(["claim", s.first], s.root, undefined, s.env);
  const call = { tool_use_id: "exec-shown", tool_input: { command: `kata claim ${s.first} && kata show ${s.first}` } };
  s.run(E.bashPre(call));
  s.run(E.bashPost({ ...call, tool_response: claimed.stdout }));
  expect(s.plan("First step")).toContain(s.first);
});
