import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "bun:test";
import { attachmentIdOf, docbankLink, eventually, later } from "../support/kata-fixture";
import { revisionConflict, siblingThrottle } from "../support/kata-errors";
import { piFixture } from "./pi-fixture";

// `docbank:<node id | absolute path>` evidence on a pi done: linked to the closing issue through Kata's `docbank attachments link`, then cited as `attachment:<id>`.
// The isolated store has no Docbank, so `docbankLink` answers the link in Kata's place and records the reference on the issue.
const { scratch, kata, show, host, down, message, evidence, commentsOf, closesOf } = piFixture();
const started = async (options: any = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: options.sid ? "resume" : "startup" });
  return app;
};
const childOf = async (parent: string, title: string) => (await show(parent)).children.find((c: any) => c.title === title);
const closeCalls = (app: { calls: string[][] }, child: any) => app.calls.filter(c => c[0] === "close" && c[1].endsWith(child.short_id));
const cited = async (child: any) => (await closesOf(child.short_id))[0].payload.evidence as any[];

test("a done citing docbank:<absolute path> links the file to the task's issue and closes with the attachment, keeping the revision guard", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Deliver the report"]);
  const child = await childOf(parent, "Deliver the report");
  const done = await app.call({ op: "done", task: "Deliver the report", message, evidence: ["docbank:/reports/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  const id = attachmentIdOf("/reports/r.pdf");
  expect(link.links).toHaveLength(1);
  expect(link.links[0].slice(0, 3)).toEqual(["docbank", "attachments", "link"]);
  expect(link.links[0][3]).toEndWith(child.short_id);
  expect(link.links[0][4]).toBe("/reports/r.pdf");
  expect(link.links[0]).toContain("--reuse-existing");
  expect(link.links[0]).toContain("--json");
  const [close] = closeCalls(app, child);
  expect(close).toContain("--if-match");
  expect(close).toContain(`attachment:${id}`);
  expect(close.some(a => a.startsWith("docbank:"))).toBe(false);
  expect((await show(child.short_id)).issue.status).toBe("closed");
  expect((await cited(child)).some(e => e.type === "attachment" && e.attachment_id === id)).toBe(true);
  expect((await commentsOf(child.short_id)).some(c => c.includes(`Evidence: docbank:/reports/r.pdf (attachment:${id})`))).toBe(true);
});

test("a node id selector is linked as given, and a selector repeated in one done is linked and cited once", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Node id file"]);
  const child = await childOf(parent, "Node id file");
  const done = await app.call({ op: "done", task: "Node id file", message, evidence: ["docbank:1234", "docbank: 1234"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(link.links.map(l => l[4])).toEqual(["1234"]);
  expect(closeCalls(app, child)[0].filter(a => a === `attachment:${attachmentIdOf("1234")}`)).toHaveLength(1);
});

test("docbank evidence beside another kind sends both on the close", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Mixed evidence"]);
  const child = await childOf(parent, "Mixed evidence");
  const done = await app.call({ op: "done", task: "Mixed evidence", message, evidence: ["test:bun test x", "docbank:/a.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  const types = (await cited(child)).map(e => e.type);
  expect(types).toContain("test");
  expect(types).toContain("attachment");
});

test("a done without docbank evidence makes no link", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Plain evidence"]);
  const child = await childOf(parent, "Plain evidence");
  expect((await app.call({ op: "done", task: "Plain evidence", message, evidence })).isError).toBeUndefined();
  expect(link.links).toEqual([]);
  expect(closeCalls(app, child)[0].some(a => a.startsWith("attachment:"))).toBe(false);
});

test("a second link that fails leaves the task open, carries Kata's code and names the first attachment; nothing is removed", async () => {
  const link = docbankLink({ kata }, { fail: s => s === "/missing.pdf" ? { code: "docbank_not_found", message: "no such Docbank file", exit: 4 } : undefined });
  const app = await started({ before: link.before });
  const parent = await app.init(["Two files"]);
  const child = await childOf(parent, "Two files");
  const done = await app.call({ op: "done", task: "Two files", message, evidence: ["docbank:/a.pdf", "docbank:/missing.pdf"] });
  expect(done.isError).toBe(true);
  expect(done.content[0].text).toContain("docbank_not_found");
  expect(done.content[0].text).toContain("no such Docbank file");
  expect(done.content[0].text).toContain(`attachment:${attachmentIdOf("/a.pdf")}`);
  expect(closeCalls(app, child)).toEqual([]);
  expect(app.calls.some(c => c.includes("rm"))).toBe(false);
  expect((await show(child.short_id)).issue.status).toBe("open");
  // The retry, with the failing file left out, reuses the first id and closes.
  const retried = await app.call({ op: "done", task: "Two files", message, evidence: ["docbank:/a.pdf"] });
  expect(retried.isError, retried.content[0].text).toBeUndefined();
  expect(link.links.map(l => l[4])).toEqual(["/a.pdf", "/missing.pdf"]);
});

test("a Docbank that is not configured refuses the done with Kata's code, and nothing else is attempted", async () => {
  const link = docbankLink({ kata }, { fail: () => ({ code: "docbank_not_configured", message: "Docbank is not configured" }) });
  const app = await started({ before: link.before });
  const parent = await app.init(["No docbank"]);
  const child = await childOf(parent, "No docbank");
  const done = await app.call({ op: "done", task: "No docbank", message, evidence: ["docbank:/a.pdf"] });
  expect(done.isError).toBe(true);
  expect(done.content[0].text).toContain("docbank_not_configured");
  expect(link.links).toHaveLength(1);
  expect(closeCalls(app, child)).toEqual([]);
  expect((await show(child.short_id)).issue.status).toBe("open");
});

test("a close that fails after the link leaves the task open and names the attachment; the retry links nothing again and closes", async () => {
  const link = docbankLink({ kata });
  let failing = true;
  const app = await started({ before: (args: string[]) => args[0] === "close" && failing ? revisionConflict() : link.before(args) });
  const parent = await app.init(["Close fails once"]);
  const child = await childOf(parent, "Close fails once");
  const first = await app.call({ op: "done", task: "Close fails once", message, evidence: ["docbank:/r.pdf"] });
  expect(first.isError).toBe(true);
  expect(first.content[0].text).toContain(`attachment:${attachmentIdOf("/r.pdf")}`);
  expect((await show(child.short_id)).issue.status).toBe("open");
  failing = false;
  const second = await app.call({ op: "done", task: "Close fails once", message, evidence: ["docbank:/r.pdf"] });
  expect(second.isError, second.content[0].text).toBeUndefined();
  expect(link.links).toHaveLength(1);
  expect((await show(child.short_id)).issue.status).toBe("closed");
});

test("after a reload the retry links again with --reuse-existing and cites the same attachment", async () => {
  const link = docbankLink({ kata });
  let failing = true;
  const before = (args: string[]) => args[0] === "close" && failing ? down() : link.before(args);
  const sid = `pi-docbank-reload-${Date.now()}`;
  const app = await started({ sid, before });
  const parent = await app.init(["Reloaded retry"]);
  const child = await childOf(parent, "Reloaded retry");
  expect((await app.call({ op: "done", task: "Reloaded retry", message, evidence: ["docbank:/r.pdf"] })).isError).toBe(true);
  failing = false;
  const resumed = await started({ sid, entries: app.entries, before });
  const done = await resumed.call({ op: "done", task: "Reloaded retry", message, evidence: ["docbank:/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect(link.links).toHaveLength(2);
  expect(link.links[1]).toContain("--reuse-existing");
  expect((await cited(child)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("a close Kata's throttle defers holds the attachment, so the replay links nothing", async () => {
  const link = docbankLink({ kata });
  let throttled = true;
  const app = await started({ before: (args: string[]) => args[0] === "close" && throttled ? siblingThrottle() : link.before(args) });
  const parent = await app.init(["Throttled report"]);
  const child = await childOf(parent, "Throttled report");
  const done = await app.call({ op: "done", task: "Throttled report", message, evidence: ["docbank:/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect((await show(child.short_id)).issue.status).toBe("open");
  throttled = false;
  await later(async () => {
    await app.call({ op: "view" });
    await eventually(async () => (await show(child.short_id)).issue.status, "closed");
  });
  expect(link.links).toHaveLength(1);
  expect((await cited(child)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("a selector that is neither an absolute path nor a node id is refused with Kata's text and nothing is linked; an empty one is refused before any call", async () => {
  const validation = "Docbank file must be a positive node ID or an absolute path";
  const link = docbankLink({ kata }, { fail: s => /^(\/|\d+$)/.test(s) ? undefined : { code: "validation", message: validation, exit: 3 } });
  const app = await started({ before: link.before });
  const parent = await app.init(["Bad selectors"]);
  const child = await childOf(parent, "Bad selectors");
  const relative = await app.call({ op: "done", task: "Bad selectors", message, evidence: ["docbank:report.pdf"] });
  expect(relative.isError).toBe(true);
  expect(relative.content[0].text).toContain(validation);
  const empty = await app.call({ op: "done", task: "Bad selectors", message, evidence: ["docbank:"] });
  expect(empty.isError).toBe(true);
  expect(empty.content[0].text).toContain("docbank:");
  expect(link.links).toHaveLength(1);
  expect(closeCalls(app, child)).toEqual([]);
  expect((await show(child.short_id)).issue.status).toBe("open");
});

test("a link that moves the issue's revision once closes with the revision read after it; a second writer in between refuses and names the attachment", async () => {
  const link = docbankLink({ kata });
  let raced = false;
  const app = await started({ before: async (args: string[]) => {
    const answer = await link.before(args);
    if (raced && answer) await kata(["meta", "set", args[args.indexOf("link") + 1], "someone.else", "edited", "--json"]);
    return answer;
  } });
  const parent = await app.init(["Moving revision", "Raced revision"]);
  const first = await childOf(parent, "Moving revision"), second = await childOf(parent, "Raced revision");
  expect((await app.call({ op: "done", task: "Moving revision", message, evidence: ["docbank:/a.pdf"] })).isError).toBeUndefined();
  expect((await show(first.short_id)).issue.status).toBe("closed");
  raced = true;
  const refused = await app.call({ op: "done", task: "Raced revision", message, evidence: ["docbank:/b.pdf"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain(`attachment:${attachmentIdOf("/b.pdf")}`);
  expect((await show(second.short_id)).issue.status).toBe("open");
});

test("in a local plan docbank evidence is kept as written, and the replay links and cites it", async () => {
  const dir = path.join(scratch, "pi-docbank-local"); mkdirSync(dir); execFileSync("git", ["init", "-q"], { cwd: dir }); execFileSync("git", ["remote", "add", "origin", "https://github.com/someone/pi-docbank-local.git"], { cwd: dir });
  const link = docbankLink({ kata });
  let offline = true;
  const app = await host({ cwd: dir, before: (args: string[]) => offline ? down() : link.before(args) });
  await app.event("session_start", { reason: "startup" });
  await app.init(["Written offline", "Also offline"]);
  expect((await app.call({ op: "done", task: "Written offline", message, evidence: ["docbank:/r.pdf"] })).isError).toBeUndefined();
  expect(link.links).toEqual([]);
  offline = false;
  await app.call({ op: "append", items: ["Online again"] });
  const parent = (await kata(["list", "--project", "pi-docbank-local", "--status", "all", "--json"])).issues.find((i: any) => !["Written offline", "Also offline", "Online again"].includes(i.title));
  const child = await childOf(`pi-docbank-local#${parent.short_id}`, "Written offline");
  expect(child.status).toBe("closed");
  expect(link.links).toHaveLength(1);
  const closed = (await kata(["events", "--project", "pi-docbank-local", "--json"])).events.find((e: any) => e.type === "issue.closed" && e.issue_short_id === child.short_id);
  expect(closed.payload.evidence.some((e: any) => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("docbank evidence on a drop is ignored", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  await app.init(["Dropped with docbank"]);
  const dropped = await app.call({ op: "drop", task: "Dropped with docbank", message: "Not needed any more because the work moved elsewhere.", evidence: ["docbank:/r.pdf"] });
  expect(dropped.isError, dropped.content[0].text).toBeUndefined();
  expect(link.links).toEqual([]);
});

test("Kata unreachable during the link fails the done with nothing saved; once it answers, the same done links and closes", async () => {
  const link = docbankLink({ kata });
  let offline = false;
  const app = await started({ before: (args: string[]) => offline && args[0] === "docbank" ? down() : link.before(args) });
  const parent = await app.init(["Link during an outage"]);
  const child = await childOf(parent, "Link during an outage");
  offline = true;
  const failed = await app.call({ op: "done", task: "Link during an outage", message, evidence: ["docbank:/r.pdf"] });
  expect(failed.isError).toBe(true);
  expect(closeCalls(app, child)).toEqual([]);
  expect((await show(child.short_id)).issue.status).toBe("open");
  expect((await commentsOf(child.short_id)).some(c => c.includes("Done:"))).toBe(false);
  offline = false;
  const done = await app.call({ op: "done", task: "Link during an outage", message, evidence: ["docbank:/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  expect((await show(child.short_id)).issue.status).toBe("closed");
  expect((await cited(child)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
});

test("a no-change audit beside docbank evidence links the file and sends the audit close with the attachment; Kata refuses that mix, the task stays open and the reply names the attachment", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Audit with a file"]);
  const child = await childOf(parent, "Audit with a file");
  const done = await app.call({ op: "done", task: "Audit with a file", message, evidence: ["no-change-audit:the config already had the value", "docbank:/audit.pdf"] });
  expect(done.isError).toBe(true);
  expect(link.links.map(l => l[4])).toEqual(["/audit.pdf"]);
  const [close] = closeCalls(app, child);
  expect(close).toContain("--audit-no-change");
  expect(close).toContain(`attachment:${attachmentIdOf("/audit.pdf")}`);
  expect(done.content[0].text).toContain("not allowed for reason=audit-no-change");
  expect(done.content[0].text).toContain(`attachment:${attachmentIdOf("/audit.pdf")}`);
  expect((await show(child.short_id)).issue.status).toBe("open");
});

test("the same docbank file cited for two tasks is linked once to each task's issue; a failing second link leaves the first task closed", async () => {
  let links = 0;
  const link = docbankLink({ kata });
  const app = await started({ before: (args: string[]) => {
    const answer = link.before(args);
    if (args[0] !== "docbank") return answer;
    return ++links === 2 ? { code: 1, stdout: "", stderr: JSON.stringify({ error: { kind: "internal", code: "docbank_unavailable", message: "Docbank did not answer", exit_code: 1 } }) + "\n" } : answer;
  } });
  const parent = await app.init(["First report", "Second report"]);
  const [first, second] = [await childOf(parent, "First report"), await childOf(parent, "Second report")];
  expect((await app.call({ op: "done", task: "First report", message, evidence: ["docbank:/shared.pdf"] })).isError).toBeUndefined();
  const refused = await app.call({ op: "done", task: "Second report", message, evidence: ["docbank:/shared.pdf"] });
  expect(refused.isError).toBe(true);
  expect(refused.content[0].text).toContain("docbank_unavailable");
  expect(link.links.map(l => l[3].split("#").pop())).toEqual([first.short_id, second.short_id]);
  expect((await show(first.short_id)).issue.status).toBe("closed");
  expect((await show(second.short_id)).issue.status).toBe("open");
});
