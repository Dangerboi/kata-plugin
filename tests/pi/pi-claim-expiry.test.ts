import { afterEach, beforeEach, expect, test } from "bun:test";
import { piFixture } from "./pi-fixture";

// `KATA_KEEP_CLAIM_EXPIRY` on pi, whose lead keeps no record of a running child and whose child's core has no mark of the lead's claim.
const { cwd, run, show, issue, sweptClaim, host, asChild } = piFixture();
beforeEach(() => { process.env.KATA_KEEP_CLAIM_EXPIRY = "1"; });
afterEach(() => { delete process.env.KATA_KEEP_CLAIM_EXPIRY; for (const key of ["KATA_TEAMMATE", "KATA_INBOX_USER", "KATA_PI_PARENT"]) delete process.env[key]; });

const STEP = "Timed child step";
const assignmentOf = async (ref: string) => (await show(ref)).issue;

/** A lead whose plan holds a ticket it claimed with a TTL, and `shell`, which runs a claim of it as the lead's own command. */
async function timedLead() {
  const ticket = `pitest#${await issue("Timed pi ticket")}`;
  const lead = await host(); await lead.event("session_start", { reason: "startup" });
  const claim = async () => {
    const command = `kata claim ${ticket} --ttl 1h --agent`;
    const out = await run(["claim", ticket, "--ttl", "1h", "--agent"], cwd);
    expect(out.code, out.stderr).toBe(0);
    await lead.event("tool_result", { toolName: "bash", toolCallId: command, input: { command }, content: [{ type: "text", text: out.stdout }], isError: false });
  };
  // The plan comes first: a session's first claim would make the ticket its plan parent.
  await lead.init([`${ticket}: ${STEP}`]);
  await claim();
  return { lead, ticket, claim };
}
async function child(ticket: string) {
  asChild();
  const made = await host(); await made.event("session_start", { reason: "startup" });
  await made.event("before_agent_start", { prompt: `task: ${ticket}`, systemPromptOptions: { sections: {} } });
  return made;
}

test("a lead that claims its lapsed ticket again leaves its running child's marks on it", async () => {
  const { lead, ticket, claim } = await timedLead();
  const working = await child(ticket);
  await working.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  const held = (await assignmentOf(ticket)).metadata;
  expect(held["pi.subagent_id"]).toBe(working.sid);
  await sweptClaim(ticket);
  await lead.command("");
  await claim();
  await lead.command("");
  const after = await assignmentOf(ticket);
  expect(after.owner).toBe("pi-builder");
  expect(after.metadata["pi.subagent_id"]).toBe(working.sid);
  expect(after.metadata.teammate).toBe(held.teammate);
});

test("a lead that releases its ticket and claims it again leaves its running child's marks on it", async () => {
  const { lead, ticket, claim } = await timedLead();
  const working = await child(ticket);
  await working.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  const held = (await assignmentOf(ticket)).metadata;
  const out = await run(["unassign", ticket, "--agent"], cwd);
  expect(out.code, out.stderr).toBe(0);
  await lead.event("tool_result", { toolName: "bash", toolCallId: "release", input: { command: `kata unassign ${ticket} --agent` }, content: [{ type: "text", text: out.stdout }], isError: false });
  await lead.command("");
  await claim();
  await lead.command("");
  const after = await assignmentOf(ticket);
  expect(after.metadata["pi.subagent_id"]).toBe(working.sid);
  expect(after.metadata.teammate).toBe(held.teammate);
});

test("a new session takes back the ticket that a crashed lead's child held", async () => {
  const { ticket } = await timedLead();
  const working = await child(ticket);
  await working.event("tool_call", { toolName: "read", input: { path: "README.md" } });
  await sweptClaim(ticket);
  for (const key of ["KATA_TEAMMATE", "KATA_INBOX_USER", "KATA_PI_PARENT"]) delete process.env[key];
  const next = await host(); await next.event("session_start", { reason: "startup" });
  await next.init([`${ticket}: ${STEP}`]);
  const started = await next.call({ op: "start", task: STEP });
  expect(JSON.stringify(started.content)).not.toContain("delegate");
  const after = await assignmentOf(ticket);
  expect(after.metadata["pi.subagent_id"]).toBeUndefined();
  expect(after.owner).toBe("pi-builder");
});

test("a child started on a ticket whose claim lapsed does not claim it", async () => {
  const { ticket } = await timedLead();
  await sweptClaim(ticket);
  await child(ticket);
  const after = await assignmentOf(ticket);
  expect(after.owner).toBeUndefined();
  expect(after.metadata["pi.subagent_id"]).toBeUndefined();
});
