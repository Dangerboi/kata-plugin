import { expect, test } from "bun:test";
import { delegatesFixture } from "./delegates-fixture";

// How a delegate's report reaches its issue: a short one goes on the command line, a long one whole on stdin, so that a host that exits right after the report cannot cut it short.
const { lead, fault, childRef, reportsOf } = delegatesFixture();

async function reported(title: string, report: string) {
  const a = lead();
  const parent = await a.plan([title, "Lead step"]);
  const posts: { args: string[]; input?: string }[] = [];
  fault.holding = async (args, opts) => { if (args[0] === "comment") posts.push({ args, input: opts.input }); };
  await a.delegates.apply(a.started("rp", `Work "${title}"`));
  await a.delegates.apply({ type: "ranTool", id: "rp" });
  await a.delegates.apply({ type: "reported", id: "rp", text: report });
  await a.delegates.apply({ type: "exited", id: "rp", outcome: "completed" });
  const ref = await childRef(parent, title);
  const bodyOf = (post: { args: string[]; input?: string }) => post.input ?? post.args[post.args.indexOf("--body") + 1] ?? "";
  return { ref, posts: posts.filter(post => bodyOf(post).startsWith("Report from subagent")), bodies: (await reportsOf(ref)).map(r => r.body) };
}

test("a short report goes on the command line and lands whole", async () => {
  const { posts, bodies } = await reported("Short report item", "The parser is fine.");
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("The parser is fine.");
  expect(posts.length).toBeGreaterThan(0);
  for (const post of posts) {
    expect(post.args).toContain("--body");
    expect(post.args).not.toContain("--body-stdin");
    expect(post.input).toBeUndefined();
  }
});

test("a long report is posted whole through stdin, not the command line", async () => {
  const report = `${"r".repeat(50_000)}END`;
  const { posts, bodies } = await reported("Long report item", report);
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain(report);
  expect(posts.length).toBeGreaterThan(0);
  for (const post of posts) {
    expect(post.args).toContain("--body-stdin");
    expect(post.args).not.toContain("--body");
    expect(post.input).toContain(report);
  }
});

// No argument can hold a NUL: it is taken out on both ways, and the report still lands.
for (const [way, padding, flag] of [["the command line", "", "--body"], ["stdin", "s".repeat(50_000), "--body-stdin"]] as const) {
  test(`a report with a NUL is posted without it, once, on ${way}`, async () => {
    const { posts, bodies } = await reported(`NUL report item on ${way}`, `before\0after${padding}`);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.args).toContain(flag);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toContain(`beforeafter${padding}`);
    expect(bodies[0]).not.toContain("\0");
  });
}

test("a report of characters that JSON escapes to six bytes each is cut to the limit and still accepted by Kata", async () => {
  // Kata's Go encoder writes "<" as \u003c: the request body of the cut report is as large as a report can make it.
  const { bodies } = await reported("Worst report item", "<".repeat(170_000));
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toContain("<".repeat(160_000));
  expect(bodies[0].endsWith("(cut at 160000 characters)")).toBe(true);
});
