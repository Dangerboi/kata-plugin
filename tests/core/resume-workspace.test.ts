import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { delegatesFixture } from "./delegates-fixture";
import { unique } from "../support/kata-fixture";
import { shortIdOf } from "../../core/refs";

// A session resumed in another workspace while KATA_REF still holds the short id it was started with.
const { lead, show, kata, fault, ticketRef } = delegatesFixture();

const scratch = mkdtempSync(path.join(os.tmpdir(), "resume-workspace-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
async function otherRepo() {
  const folder = path.join(scratch, `repo-${unique()}`), project = `resumews${unique()}`;
  mkdirSync(folder);
  await kata(["init", "--project", project, "--json"], folder);
  return { folder, project };
}
// The resumed session starts in `folder`, as `--cd` does.
async function resumeIn(a: ReturnType<typeof lead>, folder: string) {
  const b = lead({ entries: a.entries, id: a.id });
  b.ctx.cwd = folder;
  await b.core.session.start(b.ctx);
  return b;
}
const titles = async (ref: string) => ((await show(ref)).children ?? []).map((c: { title: string }) => c.title).sort();

test("a resume in another workspace keeps the parent the short KATA_REF named, though no such issue exists there", async () => {
  const parent = await ticketRef("Epic kept across folders");
  process.env.KATA_REF = shortIdOf(parent);
  const a = lead(); await a.plan(["One", "Two"]);
  const other = await otherRepo();
  const b = await resumeIn(a, other.folder);
  const added = await b.core.todo.apply(b.ctx, "append", { items: ["Three"] });
  expect(added.failed, added.text).toBeFalsy();
  expect(await titles(parent)).toEqual(["One", "Three", "Two"]);
  expect(added.text).toContain(`Set KATA_REF=${parent}`);
});

test("a resume in another workspace never looks the short KATA_REF up there, so a same-looking issue in that project cannot take the plan", async () => {
  const parent = await ticketRef("Epic with a twin");
  const short = shortIdOf(parent);
  process.env.KATA_REF = short;
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const asked: string[][] = [];
  fault.refuse = (args, opts) => { if (opts.cwd === other.folder) asked.push(args); return undefined; };
  const b = await resumeIn(a, other.folder);
  const added = await b.core.todo.apply(b.ctx, "append", { items: ["Two"] });
  expect(added.failed, added.text).toBeFalsy();
  expect(asked.filter(args => args.includes(short))).toEqual([]);
  expect(await titles(parent)).toEqual(["One", "Two"]);
});

test("a resume in another workspace with a qualified KATA_REF for an issue there moves the plan to that issue", async () => {
  const parent = await ticketRef("Epic left behind");
  process.env.KATA_REF = shortIdOf(parent);
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const target = `${other.project}#${(await kata(["create", "Epic there", "--project", other.project, "--json"], other.folder)).issue.short_id}`;
  process.env.KATA_REF = target;
  const b = await resumeIn(a, other.folder);
  const added = await b.core.todo.apply(b.ctx, "append", { items: ["Two"] });
  expect(added.failed, added.text).toBeFalsy();
  expect(await titles(target)).toContain("Two");
  expect(await titles(parent)).toEqual(["One"]);
});

test("a resume in another workspace with a different short KATA_REF resolves it there", async () => {
  const parent = await ticketRef("Epic left behind too");
  process.env.KATA_REF = shortIdOf(parent);
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const created = (await kata(["create", "Epic there too", "--project", other.project, "--json"], other.folder)).issue;
  const target = `${other.project}#${created.short_id}`;
  process.env.KATA_REF = created.short_id;
  const b = await resumeIn(a, other.folder);
  const added = await b.core.todo.apply(b.ctx, "append", { items: ["Two"] });
  expect(added.failed, added.text).toBeFalsy();
  expect(await titles(target)).toContain("Two");
  expect(await titles(parent)).toEqual(["One"]);
});

test("a resume in another workspace sends the kept qualified parent for attention and a pin, never the short KATA_REF", async () => {
  const parent = await ticketRef("Epic attended across folders");
  const short = shortIdOf(parent);
  process.env.KATA_REF = short;
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const asked: string[][] = [];
  fault.refuse = (args, opts) => { if (opts.cwd === other.folder) asked.push(args); return undefined; };
  const b = await resumeIn(a, other.folder);
  await b.core.session.nativeAttention(b.ctx, "start", { harness: "codex", session: b.id, launcher: `codex-${b.id}` });
  await b.core.todo.command(b.ctx, `ref ${parent}`);
  const attention = asked.filter(args => args[0] === "agent-hook");
  expect(attention).toHaveLength(1);
  expect(attention[0].slice(attention[0].indexOf("--ref"), attention[0].indexOf("--ref") + 2)).toEqual(["--ref", parent]);
  expect(asked.filter(args => args.includes(short))).toEqual([]);
});

test("a resume in a subfolder or another worktree of the same project keeps KATA_REF as given and says nothing of a kept parent", async () => {
  const parent = await ticketRef("Epic in one project");
  process.env.KATA_REF = shortIdOf(parent);
  const a = lead(); await a.plan(["One"]);
  const sub = path.join(scratch, `sub-${unique()}`);
  mkdirSync(sub);
  await Bun.write(path.join(sub, ".kata.toml"), await Bun.file(path.join(a.ctx.cwd, ".kata.toml")).text());
  const inner = path.join(a.ctx.cwd, "inner");
  mkdirSync(inner);
  for (const folder of [sub, inner]) {
    const b = await resumeIn(a, folder);
    const added = await b.core.todo.apply(b.ctx, "append", { items: [`From ${path.basename(folder)}`] });
    expect(added.text).not.toContain("Set KATA_REF=");
  }
});

test("a bare claim in the new workspace that Kata resolves to that project's own issue is not the plan parent: its expiry is left alone", async () => {
  const parent = await ticketRef("Epic claimed by short id");
  const short = shortIdOf(parent);
  process.env.KATA_REF = short;
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const mine = (await kata(["create", "Issue in B", "--project", other.project, "--json"], other.folder)).issue;
  await kata(["claim", `${other.project}#${mine.short_id}`, "--ttl", "1h", "--json"], other.folder);
  const shown = await kata(["show", `${other.project}#${mine.short_id}`, "--json"], other.folder);
  const b = await resumeIn(a, other.folder);
  // The short id of the plan parent names B's issue too, as a collision would.
  fault.rewrite = (args, out) => args[0] === "show" && args[1] === short && args.includes(other.folder) ? { code: 0, stdout: JSON.stringify(shown), stderr: "" } : out;
  const asked: string[][] = [];
  fault.refuse = (args, opts) => { if (opts.cwd === other.folder) asked.push(args); return undefined; };
  await b.core.tools.result(b.ctx, { shell: { command: `kata claim ${short} --ttl 1h`, cwd: other.folder }, content: `claimed ${short}`, isError: false, details: { exitCode: 0 } });
  // Only the read that resolves the bare id: no ownership read or write on the issue it names.
  expect(asked.filter(args => args[0] !== "show" && args.includes(short))).toEqual([]);
});

test("a bare call naming the kept parent's short id does not wait on Kata: only a claim is pinned", async () => {
  const parent = await ticketRef("Epic for a bare show");
  const short = shortIdOf(parent);
  process.env.KATA_REF = short;
  const a = lead(); await a.plan(["One"]);
  const other = await otherRepo();
  const b = await resumeIn(a, other.folder);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  fault.holding = async args => { if (args[0] === "show" && args[1] === short) await gate; };
  try {
    const done = b.core.tools.result(b.ctx, { shell: { command: `kata show ${short}`, cwd: other.folder }, content: "shown", isError: false, details: { exitCode: 0 } }).then(() => true);
    expect(await Promise.race([done, new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1500))])).toBe(true);
  } finally { fault.holding = undefined; release(); }
});

test("binding another session in a folder with no .kata.toml takes no project from the plan the core held before", async () => {
  const parent = await ticketRef("Epic of the bound session");
  process.env.KATA_REF = shortIdOf(parent);
  const saved = lead(); await saved.plan(["One"]);
  const bare = path.join(scratch, `bare-${unique()}`);
  mkdirSync(bare);
  // A core whose own plan is in the same project, in the bare folder.
  const holder = lead({ entries: [], id: `holder-${unique()}` });
  holder.ctx.cwd = bare;
  await holder.core.session.start(holder.ctx);
  await holder.core.todo.apply(holder.ctx, "init", { items: ["Held"], ref: parent });
  const bound = lead({ entries: saved.entries, id: saved.id });
  bound.ctx.cwd = bare;
  await holder.core.session.start(bound.ctx);
  const added = await holder.core.todo.apply(bound.ctx, "append", { items: ["Three"] });
  expect(added.failed, added.text).toBeFalsy();
  expect(await titles(parent)).toContain("Three");
});
