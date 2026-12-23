import { expect, test } from "bun:test";
import { eventually, later } from "../support/kata-fixture";
import { siblingThrottle } from "../support/kata-errors";
import { piFixture } from "./pi-fixture";
import { OMP_KEYS } from "../support/host-keys";

// How the todo tool names and shows plan tasks, and what it starts by itself: naming `<ref>: <text>`, the listed ref, auto-start, a delegated task's mark, the order
// of a drop's lines and an adopted automatic parent.
const { kata, show, issue, host, evidence, message } = piFixture();
const start = async (options: { sid?: string; before?: (args: string[], opts: any) => unknown } = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: "startup" });
  return app;
};
const text = (result: { content: { text: string }[] }) => result.content.map(c => c.text).join("\n");
const refOf = (view: string, title: string) => new RegExp(`${title} \\((pitest#\\w+)\\)`).exec(view)![1]!;

test("a task is named as `<ref>: <text>`, the refusal lists each task with its ref, and a ticket item's ref is printed once", async () => {
  const app = await start();
  const ticket = `pitest#${await issue("Ticket for naming")}`;
  const init = text(await app.call({ op: "init", items: [`${ticket}: write hello.sh`, "Write bye.sh", "Add a README line"] }));
  expect(init).toContain(`${ticket}: write hello.sh\n`);
  expect(init).not.toContain(`write hello.sh (${ticket})`);
  const bye = refOf(init, "Write bye.sh");
  const refused = await app.call({ op: "start", task: `${bye}: No such text` });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toContain(`"Write bye.sh" (${bye})`);
  expect(text(refused)).toContain(`"${ticket}: write hello.sh"`);
  const started = await app.call({ op: "start", task: `${bye}: write nothing.sh` });
  expect(started.isError).toBe(true);
  const old = await app.call({ op: "start", task: `${ticket}: write hello.sh (${ticket})` });
  expect(old.isError, text(old)).toBeUndefined();
  const listed = await app.call({ op: "start", task: `${bye}: Write bye.sh (${bye})` });
  expect(listed.isError, text(listed)).toBeUndefined();
  const named = await app.call({ op: "start", task: `${bye}: write bye.SH` });
  expect(named.isError, text(named)).toBeUndefined();
  expect(text(named)).toMatch(/\[\/\] Write bye\.sh/);
});

test("auto-start runs on init and done only, and never starts a ticket item", async () => {
  const app = await start();
  const ref = `pitest#${await issue("Ticket never auto-started")}`;
  const init = text(await app.call({ op: "init", items: [`${ref}: ticket step`, "Plain one", "Plain two", "Plain three"] }));
  expect(init).toMatch(/\[ \] pitest#\w+: ticket step/);
  expect(init).toMatch(/\[\/\] Plain one/);
  const blocked = text(await app.call({ op: "block", task: "Plain one", reason: "Waiting for a reply" }));
  expect(blocked).toMatch(/\[!\] Plain one/);
  expect(blocked).toMatch(/\[ \] Plain two/);
  const dropped = text(await app.call({ op: "drop", task: "Plain two", message: "Not needed any more" }));
  expect(dropped).toMatch(/\[ \] Plain three/);
  const removed = text(await app.call({ op: "rm", task: "Plain three", message: "Not needed any more" }));
  expect(removed).not.toMatch(/\[\/\]/);
  const unblocked = text(await app.call({ op: "unblock", task: "Plain one" }));
  expect(unblocked).not.toMatch(/\[\/\]/);
  const appended = text(await app.call({ op: "append", items: ["Plain four"] }));
  expect(appended).not.toMatch(/\[\/\]/);
  await app.call({ op: "start", task: "Plain one" });
  const done = text(await app.call({ op: "done", task: "Plain one", message, evidence }));
  expect(done).toMatch(/\[ \] pitest#\w+: ticket step/);
  expect(done).toMatch(/\[\/\] Plain four/);
  expect((await show(ref)).issue.metadata["todo.status"]).not.toBe("in_progress");
});

test("a task whose delegate is gone loses its delegated mark, and an init that would remove delegated tasks is refused whole", async () => {
  const app = await start();
  const parent = await app.init(["Held by a delegate", "Held by another", "Lead work"]);
  for (const title of ["Held by a delegate", "Held by another"]) {
    const child = (await show(parent)).children.find((c: any) => c.title === title);
    await kata(["meta", "set", child.short_id, OMP_KEYS.subagent, `omp-${child.short_id}`, "--json"]);
    await kata(["meta", "set", child.short_id, "teammate", `omp-worker-${child.short_id}`, "--json"]);
  }
  const view = text(await app.call({ op: "view" }));
  expect(view).toMatch(/Held by a delegate .* — delegated/);
  const refused = await app.call({ op: "init", items: ["Fresh plan"], replace: true });
  expect(refused.isError).toBe(true);
  expect(text(refused)).toMatch(/^init refused: 2 tasks are delegated \(pitest#\w+, pitest#\w+\)/);
  expect(text(refused)).not.toContain("belongs to a delegate");
  const held = (await show(parent)).children.find((c: any) => c.title === "Held by a delegate");
  await kata(["close", held.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", `omp-worker-${held.short_id}`, "--json"]);
  const after = text(await app.call({ op: "view" }));
  expect(after).toMatch(/\[x\] Held by a delegate/);
  expect(after).not.toMatch(/\[x\] Held by a delegate.*delegated/);
});

test("a drop's own line comes before the line that says the plan has no open task left", async () => {
  const app = await start();
  const parent = `pitest#${await issue("Named parent for a final drop")}`;
  await kata(["claim", parent, "--json"]);
  await app.event("tool_result", { toolName: "bash", input: { command: `kata claim ${parent}` }, isError: false, details: { exitCode: 0 } });
  await app.call({ op: "init", items: ["Only task"], ref: parent });
  const dropped = text(await app.call({ op: "drop", task: "Only task", message: "Not needed any more" }));
  expect(dropped).toContain("Kata: closed as wontfix.");
  expect(dropped).toContain("the plan has no open task left");
  expect(dropped.indexOf("Kata: closed as wontfix.")).toBeLessThan(dropped.indexOf("the plan has no open task left"));
});

// The retry of a done whose close Kata deferred auto-starts the next pending plain task only when no block, drop or rm ran in between.
for (const [title, between, started] of [["starts the next task", false, "Plain two"], ["starts nothing after a block ran in between", true, undefined]] as const) {
  test(`a deferred done's retry ${title}`, async () => {
    let throttle = true;
    const app = await start({ before: (args: string[]) => args[0] === "close" && throttle ? siblingThrottle() : undefined });
    const parent = await app.init(["Plain one", "Plain two", "Plain three"]);
    const done = await app.call({ op: "done", task: "Plain one", message, evidence });
    expect(done.isError, text(done)).toBeUndefined();
    if (between) await app.call({ op: "block", task: "Plain three", reason: "Waiting for a reply" });
    throttle = false;
    await later(async () => {
      await app.call({ op: "view" });
      await eventually(async () => (await show(parent)).children.find((c: any) => c.title === "Plain one").status, "closed");
    });
    const states = (await show(parent)).children.map((c: any) => [c.title, c.metadata["todo.status"]]);
    const running = states.filter(([, status]: string[]) => status === "in_progress").map(([title]: string[]) => title);
    expect(running).toEqual(started ? [started] : []);
  });
}

test("the header and the widget count the items a delegate holds, and neither a parked item nor one its delegate closed", async () => {
  const PR = "https://github.com/o/r/pull/9";
  const app = await start();
  const parent = await app.init(["Held now", "Parked on its PR", "Closed by its delegate", "Lead work"]);
  const child = async (title: string) => (await show(parent)).children.find((c: any) => c.title === title);
  for (const title of ["Held now", "Parked on its PR", "Closed by its delegate"]) {
    const { short_id } = await child(title);
    await kata(["meta", "set", short_id, OMP_KEYS.subagent, `omp-${short_id}`, "--json"]);
    await kata(["meta", "set", short_id, "teammate", `omp-worker-${short_id}`, "--json"]);
  }
  const parked = (await child("Parked on its PR")).short_id, closed = await child("Closed by its delegate");
  await kata(["meta", "set", parked, "todo.status", "completed", "--json"]);
  await kata(["meta", "set", parked, "work.pr_url", PR, "--json"]);
  await kata(["meta", "set", parked, "work.attention", "needs-human", "--json"]);
  await kata(["meta", "set", parked, "work.attention_msg", `Waiting on merge of ${PR}`, "--json"]);
  await kata(["close", closed.short_id, "--done", "--message", message, "--test", "external verifier", "--teammate", `omp-worker-${closed.short_id}`, "--json"]);
  const view = text(await app.call({ op: "view" }));
  expect(view).toContain("2/4 done, 1 delegated");
  expect(app.widgets.at(-1)[1]?.[0]).toContain("2/4 done, 1 delegated");
});
