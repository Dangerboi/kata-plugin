import { expect, test } from "bun:test";
import { NO_JOB } from "../../core/kata-cli";
import { createHeldCloses } from "../../core/held-close";
import { createSettlement } from "../../core/settlement";
import { EVIDENCE, MESSAGE as message, realKata, unique } from "../support/kata-fixture";

// A purge in a project hides every event before it from `kata events`: the automatic parent's audit cites a child whose close
// event is hidden by ref and the evidence types Kata's close audit lists.
const PROJECT = "settlement-purge";
const store = realKata({ prefix: "settlement-purge", author: "actor-a", project: PROJECT });
const withJson = (args: string[]) => args.includes("--json") ? args : [...args, "--json"];
const kata = (args: string[]) => store.kata(withJson(args));
const { cwd, run, show } = store;
// The parent's close event: newer than the purge, so `kata events` still shows it.
async function closeOf(ref: string) {
  const row = (await kata(["audit", "closes", "--project", PROJECT])).rows.filter((r: any) => `${PROJECT}#${r.issue}` === ref).sort((a: any, b: any) => b.event_id - a.event_id)[0];
  return (await kata(["events", "--project", PROJECT, "--after", String(row.event_id - 1), "--limit", "1"])).events[0];
}
const SESSION = "purge-session";

async function create(title: string, parent?: string) {
  const ref = `${PROJECT}#${await store.issue(`${title} ${unique()}`, { parent, meta: [] })}`;
  if (!parent) {
    await kata(["meta", "set", ref, "omp.auto_parent", "true", "--json-value"]);
    await kata(["meta", "set", ref, "omp.session_id", JSON.stringify(SESSION), "--json-value"]);
  }
  return ref;
}

async function purgeOne() {
  const ref = await create("Leaked secret", (await create("Purge holder")));
  await kata(["purge", ref, "--force", "--confirm", `PURGE ${ref}`]);
}

function settle() {
  const runKata = async (args: string[]) => {
    const r = await run(withJson(args));
    if (r.code) throw new Error(r.stderr);
    return r.stdout;
  };
  return createSettlement({
    namespace: "omp",
    held: createHeldCloses({ namespace: "omp", identityKeys: [], isChild: () => false, agentHolds: () => false, flag: async () => {}, tell: () => {}, stuckNote: () => "", stuckLine: () => "" }),
    kata: { run: (_job, args) => runKata(args), show: async (_job, ref) => JSON.parse(await runKata(["show", ref])), projects: async () => [], fresh: job => job },
    owned: async (_job, ref) => (await show(ref)).issue,
    clock: () => 0,
    timer: () => () => {},
    due: () => {},
    delegatesRunning: () => false,
    itemsOpen: () => false, heldDropped: () => {},
    performTask: async () => {},
    performTicket: async () => {},
    performHeld: async () => {},
    flag: async (_job, ref) => { await kata(["label", "add", ref, "needs-review"]); },
    debug: () => {},
  });
}

test("a child whose close a purge hides is cited by ref with its evidence types, and the parent closes as done", async () => {
  const parent = await create("Plan");
  const child = await create("Only task", parent);
  await kata(["close", child, "--done", "--message", message, "--evidence", EVIDENCE[0]]);
  await purgeOne();
  const s = settle();
  s.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.drain(NO_JOB);
  const view = await show(parent);
  expect(view.issue.status).toBe("closed");
  expect(view.issue.closed_reason).toBe("done");
  expect((view.labels ?? []).map((l: any) => l.label)).not.toContain("needs-review");
  const close = await closeOf(parent);
  const cited = close.payload.evidence.filter((e: any) => e.type === "external");
  expect(cited).toHaveLength(1);
  expect(cited[0].account).toStartWith(`${child} closed done with test evidence`);
});

test("audit children whose close a purge hides are named in the message, and the parent closes as an audit with only its own evidence", async () => {
  const parent = await create("Audit plan");
  const children: string[] = [];
  for (const title of ["First audit", "Second audit"]) {
    const child = await create(title, parent);
    children.push(child);
    await kata(["close", child, "--audit-no-change", "--message", message, "--evidence", "no-change-audit:nothing to change", "--reviewed", "core/a.ts"]);
  }
  await purgeOne();
  const s = settle();
  s.addAutoParent({ parent, workspace: cwd, sessionId: SESSION, auto: true });
  await s.drain(NO_JOB);
  expect((await show(parent)).issue.closed_reason).toBe("audit-no-change");
  const close = await closeOf(parent);
  expect(close.payload.evidence.map((e: any) => e.type)).toEqual(["no-change-audit"]);
  for (const child of children) expect(close.payload.message).toContain(child);
});
