import { expect } from "bun:test";
import { describe } from "../../core/delegate-record";
import type { delegatesFixture } from "./delegates-fixture";

// What the tests/core/delegates-*.test.ts files that settle delegates and read their finding lines share.

type Fixture = ReturnType<typeof delegatesFixture>;

export type Session = ReturnType<Fixture["lead"]>;
export type Lead = Session & { parent: string };

// Whether the delegate's exit is settled: nothing more is written to its issue.
export const settled = (a: Session, id: string) => describe(a.store.get(id)!).settled;

export const todoText = async (a: Session, task: string) => (await a.core.todo.apply(a.ctx, "start", { task })).text as string;
export const findingLines = (text: string) => text.split("\n").filter(line => line.includes("its finding is"));

// The line names the delegate, what it did, its issue and the comment of its finding: the issue's ref and the comment's handle suffix.
export function expectFinding(lines: string[], name: string, verb: string, ref: string, comment: { handle: string }) {
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(`${name} ${verb} ${ref}`);
  expect(lines[0]).toEndWith(`${ref}:${comment.handle.replace(/^c:/, "")}`);
}

/** The helpers that need a fixture: its Kata store and lead sessions. */
export function findingHelpers({ kata, show, childRef, lead }: Fixture) {
  const commentsBy = async (ref: string, teammate: string) => ((await show(ref)).comments ?? []).filter((c: any) => c.teammate === teammate);

  // A delegate that works `title`, runs a tool and exits `outcome` without closing, having `reported` (or not) and written `own` comments first.
  async function runs(a: Lead, name: string, title: string, { own = [], report, outcome = "completed" }: { own?: string[]; report?: string; outcome?: "completed" | "failed" | "aborted" | "ended" } = {}) {
    await a.delegates.apply(a.started(name, title));
    await a.delegates.apply({ type: "ranTool", id: name });
    for (const body of own) await kata(["comment", await childRef(a.parent, title), "--teammate", `mate-${name}`, "--body", body, "--json"]);
    if (report) await a.delegates.apply({ type: "reported", id: name, text: report });
    await a.delegates.apply({ type: "exited", id: name, outcome });
  }

  const withParent = async (titles: string[]): Promise<Lead> => { const a = Object.assign(lead(), { parent: "" }); a.parent = await a.plan([...titles, "Lead step", "Lead step two", "Lead step three"]); return a; };

  const reportsBy = async (ref: string, teammate: string) => (await commentsBy(ref, teammate)).filter((c: any) => c.body.startsWith("Report from subagent"));

  async function followUp(a: Lead, name: string, title: string, text: string, ranTool = true) {
    await a.delegates.apply(a.started(name, title));
    if (ranTool) await a.delegates.apply({ type: "ranTool", id: name });
    await a.delegates.apply({ type: "reported", id: name, text });
    await a.delegates.apply({ type: "exited", id: name, outcome: "completed" });
  }

  return { commentsBy, runs, withParent, reportsBy, followUp };
}
