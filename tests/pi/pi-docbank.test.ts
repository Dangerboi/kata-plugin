import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { expect, test } from "bun:test";
import { attachmentIdOf, docbankLink } from "../support/kata-fixture";
import { piFixture } from "./pi-fixture";

// `docbank:<node id | absolute path>` evidence on a pi done: linked to the closing issue through Kata's `docbank attachments link`, then cited as `attachment:<id>`.
// The isolated store has no Docbank, so `docbankLink` answers the link in Kata's place and records the reference on the issue.
const { scratch, kata, show, host, down, message, commentsOf, closesOf } = piFixture();
const started = async (options: any = {}) => {
  const app = await host(options);
  await app.event("session_start", { reason: options.sid ? "resume" : "startup" });
  return app;
};
const childOf = async (parent: string, title: string) => (await show(parent)).children.find((c: any) => c.title === title);
const closeCalls = (app: { calls: string[][] }, child: any) => app.calls.filter(c => c[0] === "close" && c[1].endsWith(child.short_id));
// A recorded `docbank attachments link` call: the issue's short id, the selector as given, and whether it reuses an attachment already made.
const linked = (link: ReturnType<typeof docbankLink>) => link.links.map(argv => {
  const [issue, selector, ...flags] = argv.slice(argv.indexOf("link") + 1);
  return { issue: issue.split("#").pop()!, selector, reuse: flags.includes("--reuse-existing") };
});
const cited = async (child: any) => (await closesOf(child.short_id))[0].payload.evidence as any[];

test("a done citing docbank:<absolute path> links the file to the task's issue and closes with the attachment, keeping the revision guard", async () => {
  const link = docbankLink({ kata });
  const app = await started({ before: link.before });
  const parent = await app.init(["Deliver the report"]);
  const child = await childOf(parent, "Deliver the report");
  const done = await app.call({ op: "done", task: "Deliver the report", message, evidence: ["docbank:/reports/r.pdf"] });
  expect(done.isError, done.content[0].text).toBeUndefined();
  const id = attachmentIdOf("/reports/r.pdf");
  expect(linked(link)).toEqual([{ issue: child.short_id, selector: "/reports/r.pdf", reuse: true }]);
  const [close] = closeCalls(app, child);
  expect(close).toContain("--if-match");
  expect(close).toContain(`attachment:${id}`);
  expect(close.some(a => a.startsWith("docbank:"))).toBe(false);
  expect((await show(child.short_id)).issue.status).toBe("closed");
  expect((await cited(child)).some(e => e.type === "attachment" && e.attachment_id === id)).toBe(true);
  expect((await commentsOf(child.short_id)).some(c => c.includes(`Evidence: docbank:/reports/r.pdf (attachment:${id})`))).toBe(true);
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
  expect(linked(link)[1]!.reuse).toBe(true);
  expect((await cited(child)).some(e => e.attachment_id === attachmentIdOf("/r.pdf"))).toBe(true);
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

