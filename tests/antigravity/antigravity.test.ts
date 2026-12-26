import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { antigravityHost, PROJECT, plugin, data, stop, writeTask, editTask, injected, firstTurn, shell, withBound, later } from "./antigravity-host";
import { daemonUnavailable } from "../support/kata-errors";

// The Antigravity hook against a real Kata: task.md mirrored into a plan and gated, what the lead is told about it, and the claims that pick its parent.

const { cwd, kata, show, sessionParents, titles, ticketRef, conversation, close, childrenOf, planRef, written, planned, wrapKata, withKata } = antigravityHost();

test("a conversation whose inbox is moved or switched off is not told its request was withdrawn or replaced", async () => {
  for (const other of ["antigravity-builder", "antigravity-builder/elsewhere"]) {
    const address = `antigravity-builder/${other.length}-lead`;
    process.env.KATA_INBOX_USER = address;
    const ref = await ticketRef("Moved inbox");
    await kata(["notify", ref, "--to", address, "--message", "agy-hold-4410", "--json"]);
    if (other.includes("/")) await kata(["notify", ref, "--to", other, "--message", "agy-there-4411", "--json"]);
    const c = conversation();
    await c.event("SessionStart");
    expect(injected(await firstTurn(c))).toContain("agy-hold-4410");
    process.env.KATA_INBOX_USER = other;
    const text = injected(await firstTurn(c, 1));
    expect(text, other).not.toContain("empty now");
    expect(text, other).not.toContain("Replaces the earlier");
  }
});

test("task.md lines become phases and native statuses", async () => {
  const c = await planned("# Tasks\n\n- [ ] Count files\n- [/] Write summary\n## Docs\n- [ ] Ship\nplain text\n");
  const items = await childrenOf(c.id);
  expect(items.map(item => item.title).sort()).toEqual(["Count files", "Ship", "Write summary"]);
  // `[/]` is the one in progress; plain text is no item.
  expect(items.filter(item => item.metadata["todo.status"] === "in_progress").map(item => item.title)).toEqual(["Write summary"]);
});

test("a conversation taken up after an idle gap asks gh about a waiting step, and the next event does not", async () => {
  const c = await planned("- [ ] Await the merge\n");
  await kata(["meta", "set", await planRef(c.id, "Await the merge"), "work.pr_url", "https://github.com/o/r/pull/12", "--json"]);
  await written(c, writeTask(c, "- [x] Await the merge\n"), "- [x] Await the merge\n", "Updated file.");
  const bin = mkdtempSync(path.join(tmpdir(), "fake-gh-")), log = path.join(bin, "calls.log"), before = process.env.PATH;
  writeFileSync(path.join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\necho '{"state":"MERGED"}'\n`);
  chmodSync(path.join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}${path.delimiter}${before}`;
  const calls = () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  try {
    await firstTurn(c);
    expect(calls()).toEqual([]);
    await later(11 * 60_000, () => firstTurn(c));
    expect(calls()).toEqual(["pr view https://github.com/o/r/pull/12 --json state"]);
    await later(11 * 60_000, () => firstTurn(c, 1));
    expect(calls()).toHaveLength(1);
  } finally {
    process.env.PATH = before;
    rmSync(bin, { recursive: true, force: true });
  }
});

test("a tick the file kept over a reopened issue is told to the lead by ref", async () => {
  const c = await planned("- [ ] Ship the parser\n");
  const ref = await planRef(c.id, "Ship the parser");
  await close(ref);
  const ticked = "- [x] Ship the parser\n";
  await written(c, writeTask(c, ticked), ticked, "Updated file.");
  await firstTurn(c);
  await kata(["reopen", ref, "--json"]);
  await written(c, writeTask(c, ticked), ticked, "Updated file.");
  expect(injected(await firstTurn(c, 1))).toContain(`(${ref}) was reopened`);
});

test("the event after an outage at a reopened item's start does not say the list still shows it done", async () => {
  const c = await planned("- [ ] Ship the loader\n- [ ] Keep going\n");
  const ref = await planRef(c.id, "Ship the loader");
  await close(ref);
  const ticked = "- [x] Ship the loader\n- [ ] Keep going\n";
  await written(c, writeTask(c, ticked), ticked, "Updated file.");
  await kata(["reopen", ref, "--json"]);
  const started = "- [/] Ship the loader\n- [ ] Keep going\n";
  const failing = wrapKata("start-after-reopen");
  failing.refuse("claim*", daemonUnavailable());
  await withKata(failing.path, () => written(c, writeTask(c, started), started, "Updated file."));
  // A new process, with Kata answering: only the saved state says what task.md holds.
  expect(injected(await firstTurn(c, 1))).not.toContain("was reopened");
});

test("a numbered checklist is mirrored like a bulleted one", async () => {
  const c = await planned("1. [ ] Count files\n2) [ ] Write summary\n");
  expect((await childrenOf(c.id)).map(item => item.title).sort()).toEqual(["Count files", "Write summary"]);
});

test("checklist phases can be reordered", async () => {
  const content = "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Ship\n";
  const c = await planned(content);
  expect((await childrenOf(c.id)).map(item => item.title).sort()).toEqual(["Run tests", "Ship"]);
  expect(await writeTask(c, "# Frontend\n- [ ] Ship\n# Backend\n- [ ] Run tests\n").pre()).toEqual({ decision: "ask" });
});

test("a renamed heading moves its items under the new phase", async () => {
  const c = await planned("# Build\n- [ ] Head one\n# Ship\n- [ ] Head ship\n");
  const next = "# Implementation\n- [ ] Head one\n- [ ] Head new\n# Ship\n- [ ] Head ship\n";
  await written(c, writeTask(c, next), next, "Updated file.");
  const phaseOf = Object.fromEntries((await childrenOf(c.id)).map(item => [item.title, item.metadata["todo.phase"]]));
  expect(phaseOf).toEqual({ "Head one": "Implementation", "Head new": "Implementation", "Head ship": "Ship" });
});

test("a task.md without headings leaves the items in the phases they have", async () => {
  const c = await planned("# Design\n- [ ] Bare design\n# Build\n- [ ] Bare build\n");
  const next = "- [ ] Bare design\n- [ ] Bare build\n- [ ] Bare more\n";
  await written(c, writeTask(c, next), next, "Updated file.");
  const phaseOf = Object.fromEntries((await childrenOf(c.id)).map(item => [item.title, item.metadata["todo.phase"]]));
  expect(phaseOf).toEqual({ "Bare design": "Design", "Bare build": "Build", "Bare more": "Build" });
});

test("items above the first heading keep their phase, and a `# Tasks` heading below them moves its own", async () => {
  const c = await planned("# Design\n- [ ] Mixed loose\n- [ ] Mixed headed\n# Build\n- [ ] Mixed build\n");
  const next = "- [ ] Mixed loose\n- [ ] Mixed more\n# Tasks\n- [ ] Mixed headed\n# Build\n- [ ] Mixed build\n";
  await written(c, writeTask(c, next), next, "Updated file.");
  const phaseOf = Object.fromEntries((await childrenOf(c.id)).map(item => [item.title, item.metadata["todo.phase"]]));
  expect(phaseOf).toEqual({ "Mixed loose": "Design", "Mixed headed": "Tasks", "Mixed build": "Build", "Mixed more": "Tasks" });
});

// All items, and the phases of the open ones, after `next` follows a first list whose items were all closed in Kata.
async function afterFinished(first: string, next: string) {
  const c = await planned(first);
  for (const item of await childrenOf(c.id)) await kata(["close", item.short_id, "--done", "--message", "Closed by the test so that the whole first list is finished work.", "--test", "true", "--json"]);
  const done = first.replaceAll("[ ]", "[x]");
  await written(c, writeTask(c, done), done, "Updated file.");
  await written(c, writeTask(c, next), next, "Updated file.");
  const items = await childrenOf(c.id);
  return { items, open: Object.fromEntries(items.filter(item => item.status === "open").map(item => [item.title, item.metadata["todo.phase"]])) };
}

test("a finished title listed again above the first heading stays ahead of what the list puts below it", async () => {
  const { items, open } = await afterFinished("# Docs\n- [ ] Again guide\n", "- [ ] Again guide\n# Docs\n- [ ] Again index\n");
  expect(open).toEqual({ "Again guide": "Tasks", "Again index": "Docs" });
  const qualified = (title: string) => items.filter(item => item.status === "open" && item.title === title).map(item => item.qualified_id);
  expect(items.filter(item => item.status === "open").map(item => [item.title, (item.blocked_by ?? []).map((by: { qualified_id: string }) => by.qualified_id)]).sort()).toEqual([["Again guide", []], ["Again index", qualified("Again guide")]]);
});

test("a new item without a heading goes beside a finished one the list still holds, not in another heading's phase", async () => {
  const { open } = await afterFinished("- [ ] Beside done\n# Release\n- [ ] Beside release\n", "- [x] Beside done\n- [ ] Beside new\n");
  expect(open).toEqual({ "Beside new": "Tasks" });
});

test("a list an earlier version saved, a lone unmarked `Tasks` phase, moves nothing when it is replayed", async () => {
  const c = await planned("# Design\n- [ ] Saved design\n# Build\n- [ ] Saved build\n");
  const file = path.join(data, `${c.id}.json`), state = JSON.parse(readFileSync(file, "utf8"));
  state.mirrored = [{ name: "Tasks", tasks: [{ content: "Saved design", status: "in_progress" }, { content: "Saved build", status: "pending" }] }];
  writeFileSync(file, JSON.stringify(state));
  const next = "- [/] Saved design\n- [ ] Saved build\n";
  expect(await writeTask(c, next).pre()).toEqual({ decision: "ask" });
  const items = await childrenOf(c.id);
  // The replay ran: the item it starts is in progress.
  expect(items.filter(item => item.metadata["todo.status"] === "in_progress").map(item => item.title)).toEqual(["Saved design"]);
  expect(Object.fromEntries(items.map(item => [item.title, item.metadata["todo.phase"]]))).toEqual({ "Saved design": "Design", "Saved build": "Build" });
});

test("task.md rejects duplicate titles within or across headings", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const distinct = "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Ship\n";
  expect(await writeTask(c, distinct).pre()).toEqual({ decision: "ask" });
  const results = await Promise.all([
    "# Backend\n- [ ] Run tests\n# Frontend\n- [ ] Run tests\n",
    "# Backend\n- [ ] Run tests\n- [ ] Run tests\n",
  ].map(content => writeTask(c, content).pre())) as { decision: string; reason: string }[];
  expect(results.map(result => result.decision)).toEqual(["deny", "deny"]);
  for (const result of results) expect(result.reason).toContain("Run tests");
});

test("a newer state record is not overwritten", async () => {
  const c = conversation();
  const record = '{ "version": 999, "future": [1, 2] }\n';
  const file = path.join(data, `${c.id}.json`);
  writeFileSync(file, record);
  await expect(c.tool("run_command", { CommandLine: "echo hi" }).pre()).rejects.toThrow("newer plugin");
  expect(readFileSync(file, "utf8")).toBe(record);
});

test("an edit_file the hook cannot apply to task.md is answered ask, and $ in a replacement stays literal", async () => {
  const c = await planned("- [ ] Count files\n");
  expect(await editTask(c, { Target: "- [ ] Not in the file", Replacement: "- [ ] Other" }).pre()).toEqual({ decision: "ask" });
  expect(await editTask(c, { Path: path.join(cwd, "notes.txt"), Target: "a", Replacement: "b" }).pre()).toEqual({ decision: "ask" });
  // `$&` expanded as a replacement pattern would repeat the matched item: a duplicate title, which is refused.
  expect(await editTask(c, { Target: "- [ ] Count files", Replacement: "- [ ] Count files\n$&" }).pre()).toEqual({ decision: "ask" });
});

test("only the lead is given the plan rules: a subagent's task.md is not mirrored", async () => {
  const lead = await planned("- [ ] Count files\n");
  expect(injected(await firstTurn(lead))).toContain("is mirrored into Kata");
  const child = conversation(lead.id);
  await child.event("SessionStart");
  expect(injected(await firstTurn(child))).not.toMatch(/mirrored|task\.md/);
});

test("Stop's reminder tells agy what it can do", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  const reminder = (await c.event("Stop", stop()) as any).reason as string;
  expect(reminder).toContain("Count files");
  expect(reminder).toContain("kata close <ref> --wontfix");
  expect(reminder).toContain("task.md");
}));

test("the packaged hook runs under plain Node, and a failing hook lets the tool run", () => {
  const run = (input: string) => spawnSync("node", ["./hook.mjs"], { cwd: plugin, input, encoding: "utf8", env: { ...process.env, PLUGIN_DATA: data } });
  const started = run(JSON.stringify({ hookEventName: "SessionStart", conversationId: "node-smoke", rootConversationId: "node-smoke", cwd }));
  expect(started.status).toBe(0);
  expect(JSON.parse(started.stdout)).toEqual({});
  // State that cannot be written (PLUGIN_DATA is a file) fails the hook: the tool call still runs.
  const file = path.join(data, "not-a-folder");
  writeFileSync(file, "");
  const pre = { hookEventName: "PreToolUse", conversationId: "node-smoke", rootConversationId: "node-smoke", cwd, toolCall: { args: { CommandLine: "echo hi" }, id: "call_1", name: "run_command" } };
  const broken = spawnSync("node", ["./hook.mjs"], { cwd: plugin, input: JSON.stringify(pre), encoding: "utf8", env: { ...process.env, PLUGIN_DATA: file } });
  expect(broken.status).toBe(0);
  expect(JSON.parse(broken.stdout)).toEqual({ decision: "ask" });
  expect(JSON.parse(run("{\"hookEventName\": \"PreToolUse\", ").stdout)).toEqual({ decision: "ask" });
});

test("a tool the plugin has no objection to is answered ask, never a bare {}", async () => {
  const c = conversation();
  await c.event("SessionStart");
  expect(await shell(c, "echo hi").pre()).toEqual({ decision: "ask" });
  expect(await c.tool("write_file", { ArtifactMetadata: { RequestFeedback: false, Summary: "notes", UserFacing: false }, Content: "hello", Overwrite: true, Path: path.join(cwd, "notes.txt") }).pre()).toEqual({ decision: "ask" });
});

test("a task.md write creates its issues only once PostToolUse reports it, and [x] waits for a close with evidence", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const content = "# Tasks\n\n- [ ] Count files\n- [ ] Write summary\n";
  const write = writeTask(c, content);
  expect(await write.pre()).toEqual({ decision: "ask" });
  // Nothing is created before agy reports the write.
  expect(await sessionParents("antigravity", c.id)).toEqual([]);
  writeFileSync(c.task, content);
  expect(await write.post("Created file.")).toEqual({});
  const statuses = async () => (await childrenOf(c.id)).map(child => [child.title, child.status]).sort();
  expect(await statuses()).toEqual([["Count files", "open"], ["Write summary", "open"]]);
  const ref = await planRef(c.id, "Count files");

  const mark = { Replacement: "- [x] Count files", Target: "- [ ] Count files" };
  const refused = await editTask(c, mark).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain(ref);
  expect(refused.reason).toContain("[x] again");

  await close(ref);
  await written(c, editTask(c, mark), content.replace("- [ ] Count files", "- [x] Count files"), "Made 1 replacement in task.md starting at line 3 (+1/-1 lines).");
  expect(await statuses()).toEqual([["Count files", "closed"], ["Write summary", "open"]]);
});

test("a task.md the shell shortened or deleted is gated against the list last mirrored", async () => {
  const c = await planned("- [ ] Keep me\n- [ ] Drop me\n");
  const dropped = await planRef(c.id, "Drop me");
  // run_command (`sed -i`, `rm`) changes the file with no task.md hook; the next write is still gated.
  for (const change of ["unchanged", "shortened", "deleted"] as const) {
    if (change === "deleted") rmSync(c.task);
    else if (change === "shortened") writeFileSync(c.task, "- [ ] Keep me\n");
    const proposed = change === "unchanged" ? "- [ ] Keep me\n" : "- [ ] Keep me\n- [ ] Another\n";
    const refused = await writeTask(c, proposed).pre() as { decision: string; reason: string };
    expect(refused.decision).toBe("deny");
    expect(refused.reason).toContain("Drop me");
    if (change === "unchanged") expect(refused.reason).toContain("kata close <ref> --wontfix");
    expect((await show(dropped)).issue.status).toBe("open");
  }
});

test("several edits in one edit_file call are read as agy sends them", async () => {
  const c = await planned("- [ ] One\n- [ ] Two\n- [ ] Three\n");
  const edits = { Edits: [{ Replacement: "- [x] One", Target: "- [ ] One" }, { Replacement: "- [x] Three", Target: "- [ ] Three" }] };
  const refused = await editTask(c, edits).pre() as { decision: string; reason: string };
  expect(refused.decision).toBe("deny");
  expect(refused.reason).toContain("\"One\"");
  expect(refused.reason).toContain("\"Three\"");
  expect(refused.reason).not.toContain("\"Two\"");
});

test("the last item of an open reused ticket may be ticked: the ticket stays open", async () => {
  const ref = await ticketRef("Reused ticket");
  await planned(`- [ ] ${ref}: fix it\n`).then(async c => {
    const titles = (await kata(["list", "--status", "all", "--json"])).issues.map((issue: any) => issue.title);
    expect(titles.filter((title: string) => /fix it|Reused ticket/.test(title))).toEqual(["Reused ticket"]);
    expect(await editTask(c, { Target: "- [ ]", Replacement: "- [x]" }).pre()).toEqual({ decision: "ask" });
  });
});

test("an unresolved ticket notice survives until the next invocation", async () => {
  const c = await planned(`- [ ] ${PROJECT}#abcd: missing ticket\n`);
  expect(injected(await firstTurn(c))).toContain("missing ticket");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("a shell call gets the transcript pair on a close", async () => {
  const c = conversation();
  await c.event("SessionStart");
  const routed = await shell(c, "kata close agytest#abcd --done").pre() as any;
  expect(routed.decision).toBe("ask");
  expect(routed.overwrite.CommandLine).toContain("KATA_TRANSCRIPT_AGENT");
  expect(routed.overwrite.CommandLine).toContain(c.id);
});

test("a kata claim counts only when its result says it exited 0", async () => {
  // agy leaves `error` empty when a command fails: only the exit line tells a refused claim from one that landed.
  const claimThenPlan = async (code: number) => {
    const ticket = await ticketRef(`Claimed with exit ${code}`);
    // Both tickets are this actor's in Kata: only the exit line says which claim the session made.
    await kata(["claim", ticket, "--json"]);
    const c = conversation();
    await c.event("SessionStart");
    await shell(c, `kata claim ${ticket}`).post(`Command exited with code ${code}.\n\nCommand output:\n${code ? "kata: claim refused" : `OK claim ${ticket}`}\n`);
    const content = `- [ ] Work after exit ${code}\n`;
    await written(c, writeTask(c, content), content, "Created file.");
    return titles(ticket);
  };
  // A refused claim (exit 4) adopts nothing: the plan gets a parent of its own.
  expect(await claimThenPlan(4)).toEqual([]);
  // A claim that exited 0 makes its ticket the plan's parent.
  expect(await claimThenPlan(0)).toEqual(["Work after exit 0"]);
});

test("a commit message or repository file that names a plan ref is refused with a reason", async () => {
  const c = await planned("- [ ] Guard refs\n");
  const ref = await planRef(c.id, "Guard refs");
  const commit = await shell(c, `git commit -m "fix ${ref}"`).pre() as any;
  expect(commit.decision).toBe("deny");
  expect(commit.reason).toContain(ref);
  const file = await c.tool("write_file", { Content: `see ${ref}`, Overwrite: true, Path: path.join(cwd, "notes.txt") }).pre() as any;
  expect(file.decision).toBe("deny");
  expect(file.reason).toContain(ref);
});

test("the plan rules are injected once; a changed plan injects only the plan", async () => {
  const c = await planned("- [ ] Count files\n");
  expect(injected(await firstTurn(c))).toContain("is mirrored into Kata");
  const two = "- [ ] Count files\n- [ ] Write summary\n";
  await written(c, writeTask(c, two), two, "Created file.");
  const second = injected(await firstTurn(c, 1));
  expect(second).toContain("Write summary");
  expect(second).not.toContain("is mirrored into Kata");
});

test("PreInvocation injects the plan once, as agy's injectSteps array", async () => {
  const c = await planned("- [ ] Count files\n");
  const first = await firstTurn(c) as any;
  expect(Array.isArray(first.injectSteps)).toBe(true);
  expect(injected(first)).toContain("Count files");
  expect(injected(first)).toContain("task.md");
  expect(await firstTurn(c, 1)).toEqual({});
});

test("Stop reminds the lead of open tasks a few times, and not while subagents still run", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  expect(await c.event("Stop", stop(false))).toEqual({});
  const first = await c.event("Stop", stop()) as any;
  expect(first.decision).toBe("continue");
  expect(first.reason).toContain("Count files");
  // A reminder waits for work done since the last one: a turn of text alone gets none.
  expect(await c.event("Stop", stop())).toEqual({});
  const answers = [first];
  for (let i = 0; i < 4; i++) {
    await c.tool("run_command", { CommandLine: "echo progress" }).post("Command exited with code 0.");
    answers.push(await c.event("Stop", stop()));
  }
  const reminders = answers.filter((answer: any) => answer.decision === "continue");
  expect(reminders).toHaveLength(3);
  expect(answers.slice(3)).toEqual([{}, {}]);
  expect((reminders[1] as any).reason).toContain("reminder 2/3");
  expect((reminders[2] as any).reason).toContain("reminder 3/3");
}));

test("a tool call the PostToolUse hook is sent for is progress after a reminder, whichever tool it is", () => withBound(async () => {
  const hooks = JSON.parse(readFileSync(path.join(plugin, "hooks.json"), "utf8"));
  const sent = new RegExp(`^(?:${hooks.PostToolUse.PostToolUse[0].matcher})$`);
  const c = await planned("- [ ] Count files\n");
  expect(((await c.event("Stop", stop())) as any).decision).toBe("continue");
  expect(sent.test("send_message")).toBe(true);
  await c.tool("send_message", { Message: "hello" }).post("sent");
  expect(((await c.event("Stop", stop())) as any).decision).toBe("continue");
}));

test("Stop respects the last assistant question and settles when the transcript is missing", () => withBound(async () => {
  const c = await planned("- [ ] Count files\n");
  expect((await c.event("Stop", stop()) as any).decision).toBe("continue");
  writeFileSync(c.transcriptPath, [
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "Earlier answer." },
    { source: "MODEL", type: "PLANNER_RESPONSE", content: "Which folder?" },
    { source: "SYSTEM", type: "GENERIC", content: "Not the assistant." },
  ].map(row => JSON.stringify(row)).join("\n"));
  expect(await c.event("Stop", stop())).toEqual({});
  rmSync(c.transcriptPath);
  expect(await c.event("Stop", stop())).toEqual({});
}));

test("a second claim that the plan keeps its parent against is told with the claim's result, once", async () => {
  const [first, second] = [await ticketRef("Plan parent"), await ticketRef("Second claim")];
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const c = conversation();
  await c.event("SessionStart");
  const claim = (ref: string, code = 0) => shell(c, `kata claim ${ref}`).post(`Command exited with code ${code}.\n\nCommand output:\n${code ? "ERR claim already_claimed" : `OK claim ${ref}`}\n`);
  const next = async () => injected(await firstTurn(c, 1));
  await claim(first);
  const content = "- [ ] Step under first\n";
  await written(c, writeTask(c, content), content, "Created file.");
  await claim(first);
  expect(await next()).not.toContain("still adds");
  await claim(second);
  const told = await next();
  expect(told).toContain(second);
  expect(told).toContain(first);
  expect(told).toContain(`claim ${second} again`);
  await claim(second);
  expect(await next()).not.toContain("still adds");
  await claim(await ticketRef("Refused claim"), 4);
  expect(await next()).not.toContain("still adds");
});

test("Antigravity moves a finished plan to the claimed issue: the same list again recreates nothing, a new step goes under it", async () => {
  const [first, second] = [await ticketRef("Finished parent"), await ticketRef("Next parent")];
  await kata(["claim", first, "--json"]); await kata(["claim", second, "--json"]);
  const c = conversation();
  await c.event("SessionStart");
  const claim = (ref: string) => shell(c, `kata claim ${ref}`).post(`Command exited with code 0.\n\nCommand output:\nOK claim ${ref}\n`);
  await claim(first);
  const content = "- [ ] Old step\n";
  await written(c, writeTask(c, content), content, "Created file.");
  await kata(["close", `${PROJECT}#${(await show(first)).children[0]!.short_id}`, "--wontfix", "--message", "Closed by the test so that the plan has nothing open when the next issue is claimed.", "--json"]);
  const done = "- [x] Old step\n";
  await written(c, editTask(c, { Target: "- [ ]", Replacement: "- [x]" }), done, "Edited file.");
  await claim(second);
  expect(injected(await firstTurn(c, 1))).toContain(`go under ${second}`);
  await written(c, writeTask(c, done), done, "Created file.");
  const more = `${done}- [ ] New step\n`;
  await written(c, writeTask(c, more), more, "Created file.");
  expect((await show(second)).children.map((child: any) => child.title)).toEqual(["New step"]);
});

test("Antigravity tells the model of a step Kata refused to create", async () => {
  const c = await planned("- [ ] Count files\n");
  const refusing = wrapKata("refused-create");
  refusing.refuse("create*", { code: 1, stderr: "create refused by the test" });
  const content = "- [ ] Count files\n- [ ] Refused step\n";
  await withKata(refusing.path, () => written(c, writeTask(c, content), content, "Created file."));
  expect(injected(await firstTurn(c, 1))).toContain("create refused by the test");
});

test("a task.md that cannot be read after an edit mirrors nothing, and the agent is told", async () => {
  const c = await planned("- [ ] Count files\n- [ ] Write summary\n");
  const write = writeTask(c, "- [ ] Count files\n");
  await write.pre();
  rmSync(c.task);
  mkdirSync(c.task);
  await write.post("Created file.");
  expect((await childrenOf(c.id)).map(child => child.status)).toEqual(["open", "open"]);
  expect(injected(await firstTurn(c))).toContain("could not read task.md");
});

test("an item completed while Kata was down is replayed once, stays open for its proof, and the lead is told", async () => {
  const wrapper = wrapKata("completed-while-down");
  await withKata(wrapper.path, async () => {
    const c = conversation();
    await c.event("SessionStart");
    wrapper.kataDown();
    const post = async (content: string) => {
      writeFileSync(c.task, content);
      await writeTask(c, content).post("Created file.");
      return injected(await firstTurn(c));
    };
    expect(await post("- [ ] Count files\n")).toContain("not all recorded");
    await post("- [x] Count files\n");
    wrapper.kataDown(false);
    expect(await post("- [x] Count files\n")).toContain("was completed while Kata was unreachable");
    await post("- [x] Count files\n");
    expect((await childrenOf(c.id)).map(child => [child.title, child.status])).toEqual([["Count files", "open"]]);
  });
});

test("after everything was done, another item goes under the same parent, and a finished one sent reworded is answered with its title", async () => {
  const c = await planned("- [ ] Count files\n");
  const ref = await planRef(c.id, "Count files");
  await close(ref);
  await written(c, writeTask(c, "- [x] Count files\n"), "- [x] Count files\n", "Updated file.");
  await c.event("Stop", stop());
  const [parent] = await sessionParents("antigravity", c.id, true);
  const annotated = await writeTask(c, "- [x] Count files (7 entries)\n").pre() as { decision: string; reason: string };
  expect(annotated.decision).toBe("deny");
  expect(annotated.reason).toContain('send "Count files"');
  const next = "- [x] Count files\n- [ ] Write summary\n";
  await written(c, writeTask(c, next), next, "Updated file.");
  const after = await sessionParents("antigravity", c.id, true);
  expect(after.map((p: any) => p.short_id)).toEqual([parent.short_id]);
  expect(after[0].status).toBe("open");
});
