import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyEdit, handle, parseTask, refGuard, taskFile } from "../plugins/antigravity/hook";

test("the packaged hook command starts under plain Node", () => isolatedData(root => {
  const hooks = JSON.parse(readFileSync(path.join(import.meta.dir, "../plugins/antigravity/hooks.json"), "utf8"));
  const command = hooks.SessionStart.SessionStart[0].command as string;
  expect(command).toBe("node ./hook.mjs");
  const [executable, ...args] = command.split(" ");
  const result = spawnSync(executable, args, {
    cwd: path.join(import.meta.dir, "../plugins/antigravity"),
    input: JSON.stringify({ hookEventName: "SessionStart", conversationId: "node-smoke" }),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_DATA: root },
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ decision: "ask" });
}));

test("the shipped hook.mjs preserves the TypeScript hook behavior", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [], refs: { task: "demo#ab3d" }, children: {} }));
  const event = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "cd /tmp && kata close demo#ab3d --done\nkata close demo#efgh --done" } } };
  const expected = handle(event);
  const result = spawnSync("node", ["./hook.mjs"], {
    cwd: path.join(import.meta.dir, "../plugins/antigravity"),
    input: JSON.stringify(event),
    encoding: "utf8",
    env: { ...process.env, PLUGIN_DATA: root },
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(expected);
  expect(JSON.parse(result.stdout).overwrite.CommandLine).toContain("KATA_TRANSCRIPT_AGENT=antigravity");
  expect(JSON.parse(result.stdout).overwrite.CommandLine.match(/KATA_TRANSCRIPT_AGENT=antigravity/g)?.length).toBe(2);
}));

function isolatedData<T>(run: (root: string) => T): T {
  const previous = process.env.PLUGIN_DATA;
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-antigravity-test-"));
  process.env.PLUGIN_DATA = root;
  try { return run(root); }
  finally {
    if (previous === undefined) delete process.env.PLUGIN_DATA;
    else process.env.PLUGIN_DATA = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

test("parses Antigravity task checklist phases and statuses", () => {
  expect(parseTask("# Build\n- [ ] wire hook\n- [/] test it\n- [x] ship\n## Docs\n- [ ] explain")).toEqual([
    { phase: "Build", content: "wire hook", status: "open" },
    { phase: "Build", content: "test it", status: "working" },
    { phase: "Build", content: "ship", status: "done" },
    { phase: "Docs", content: "explain", status: "open" },
  ]);
});

test("applies write_file content and edit_file replacement", () => {
  expect(applyEdit("old\n", { Target: "old", Replacement: "new" })).toBe("new\n");
  expect(applyEdit("old", { Content: "whole file" })).toBe("whole file");
  expect(applyEdit("old\none\n", { Target: "old", Replacement: "new" })).toBe("new\none\n");
  expect(applyEdit("old\none\n", { Edits: [{ Target: "old", Replacement: "new" }, { Target: "one", Replacement: "two" }] })).toBe("new\ntwo\n");
  expect(applyEdit("x x", { Target: "x", Replacement: "$& $$", AllowMultiple: true })).toBe("$& $$ $& $$");
  expect(applyEdit("old old\none\n", { Edits: [{ Target: "old", Replacement: "new", AllowMultiple: true }, { Target: "one", Replacement: "two" }] })).toBe("new new\ntwo\n");
  expect(applyEdit("abc", { Target: "", Replacement: "x", AllowMultiple: true })).toBe("abc");
});

test("accepts Antigravity native file tool names and payloads", () => {
  expect(applyEdit("native write", { Target: "native write", Replacement: "native replace" })).toBe("native replace");
  expect(applyEdit("a\nb\n", { Edits: [{ Target: "a", Replacement: "A" }, { Target: "b", Replacement: "B" }] })).toBe("A\nB\n");
  expect(applyEdit("a\nb\n", { Edits: [{ Target: "a", Replacement: "A" }, { Target: "b", Replacement: "B" }] })).toBe("A\nB\n");
  expect(applyEdit("- [ ] x\n- [ ] x\n", { Target: "- [ ] x", Replacement: "- [x] x", StartLine: 2, EndLine: 2 })).toBe("- [ ] x\n- [x] x\n");
  expect(applyEdit("a\nb\n", { Edits: [
    { Target: "a", Replacement: "a\nx", StartLine: 1, EndLine: 1 },
    { Target: "b", Replacement: "B", StartLine: 2, EndLine: 2 },
  ] })).toBe("a\nx\nB\n");
  const hooks = JSON.parse(readFileSync(path.join(import.meta.dir, "../plugins/antigravity/hooks.json"), "utf8"));
  expect(hooks.PreToolUse.PreToolUse[0].matcher).toContain("write_file");
  expect(hooks.PreToolUse.PreToolUse[0].matcher).toBe("write_file|edit_file|run_command|invoke_subagent|send_message");
});

test("denies an unscoped edit when a task target is duplicated", () => isolatedData(() => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  try {
    writeFileSync(path.join(artifact, "task.md"), "# First\n- [ ] x\n# Second\n- [ ] x\n");
    const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: {
      name: "edit_file", args: { Path: "task.md", Edits: [{ Target: "- [ ] x", Replacement: "- [x] x" }] },
    } });
    expect(result).toMatchObject({ decision: "deny" });
  } finally {
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("denies an edit when any requested target is missing", () => isolatedData(() => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  try {
    writeFileSync(path.join(artifact, "task.md"), "- [ ] present\n");
    const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: {
      name: "edit_file", args: { Path: "task.md", Edits: [
        { Target: "present", Replacement: "done" }, { Target: "missing", Replacement: "ignored" },
      ] },
    } });
    expect(result).toMatchObject({ decision: "deny" });
  } finally {
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("recognizes only the artifact task file", () => {
  expect(taskFile({ artifactDirectoryPath: "/tmp/brain/a", toolCall: { args: { Path: "task.md" } } })).toBe("/tmp/brain/a/task.md");
  expect(taskFile({ artifactDirectoryPath: "/tmp/brain/a", toolCall: { args: { Path: "../task.md" } } })).toBeUndefined();
});

test("ref guard names the first known tracker ref", () => {
  expect(refGuard("git commit -m 'fix P#12'", ["P#12"])).toContain("P#12");
  expect(refGuard("git status", ["P#12"])).toBeUndefined();
});

test("allows Kata closes while guarding repository commit messages", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [], refs: { task: "demo#ab3d" }, children: {}, assignment: { content: "task", ref: "demo#ab3d" } }));
  const close = handle({ conversationId: "conversation", hookEventName: "PreToolUse", cwd: "/tmp", toolCall: { name: "run_command", args: { CommandLine: "cd /tmp && kata close demo#ab3d --done" } } });
  expect(close.overwrite?.CommandLine).toContain("cd /tmp && KATA_TRANSCRIPT_AGENT=antigravity");
  expect(close.overwrite?.CommandLine).not.toContain("--teammate");
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "kata --teammate=other close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "kata close demo#ab3d --done && git commit -m 'wire hook'" } } })).toMatchObject({ overwrite: { CommandLine: expect.stringContaining("git commit") } });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'fix parser; see demo#ab3d'" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "git commit -m \"$(cat <<'EOF'\nRefs demo#ab3d\nEOF\n)\"" } } })).toMatchObject({ decision: "deny" });
  const commit = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'fix demo#ab3d'" } } });
  expect(commit).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "KATA_AUTHOR=mallory kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "KATA_INBOX_USER=other/lead kata inbox" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "env KATA_TRANSCRIPT_SESSION_ID=other kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "KATA_TRANSCRIPT_AGENT=antigravity KATA_TRANSCRIPT_SESSION_ID=conversation kata close demo#ab3d --done" } } })).toMatchObject({ decision: "ask" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "export KATA_AUTHOR=mallory && kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  for (const command of [
    "if true; then kata close demo#ab3d --done; fi",
    "(kata close demo#ab3d --done)",
    "echo $(kata close demo#ab3d --done)",
    "kata --json close demo#ab3d --done",
  ]) {
    expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: command } } }).overwrite?.CommandLine).toContain("KATA_TRANSCRIPT_AGENT=antigravity");
  }
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "declare -x KATA_AUTHOR=mallory; kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
}));

test("shares known refs with a child conversation guard", () => isolatedData(root => {
  writeFileSync(path.join(root, "lead.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }], refs: { wire: "demo#ab3d" }, children: {} }));
  expect(handle({ conversationId: "lead", hookEventName: "PreInvocation" })).toMatchObject({ injectSteps: expect.any(Array) });
  expect(handle({ conversationId: "child", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'fix demo#ab3d'" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "child", hookEventName: "PreToolUse", cwd: root, workspacePaths: [root], toolCall: { name: "write_file", args: { Path: "notes.md", Content: "demo#ab3d" } } })).toMatchObject({ decision: "deny" });
}));

test("commits task mirrors only after a successful PostToolUse", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '{\"issue\":{\"status\":\"closed\"}}'\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "finished", status: "open", ref: "demo#ab3d" }], refs: { finished: "demo#ab3d" }, children: {} }));
  const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] finished" } } };
  expect(handle(event)).toMatchObject({ decision: "ask" });
  expect(handle({ ...event, hookEventName: "PostToolUse", error: "write failed" })).toMatchObject({ decision: "ask" });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks[0].status).toBe("open");
  expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks).toEqual([{ phase: "Plan", content: "finished", status: "done", ref: "demo#ab3d" }]);
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("uses the explicit PostToolUse error field instead of result text", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '{\"issue\":{\"status\":\"closed\"}}'\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "finished", status: "open", ref: "demo#ab3d" }], refs: { finished: "demo#ab3d" }, children: {} }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] finished" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
    expect(handle({ ...event, hookEventName: "PostToolUse", result: "The file contains the word error." })).toMatchObject({ decision: "ask" });
    expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks[0].status).toBe("done");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("rejects a completed item closed without proof", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '{\"issue\":{\"status\":\"closed\",\"closed_reason\":\"wontfix\"}}'\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "finished", status: "open", ref: "demo#ab3d" }], refs: { finished: "demo#ab3d" }, children: {} }));
    const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] finished" } } });
    expect(result).toMatchObject({ decision: "deny" });
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("rechecks evidence when a completed item adopts a different ref", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '{\"issue\":{\"status\":\"open\"}}'\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "finished", status: "done", ref: "demo#old1" }], refs: {}, children: {} }));
    expect(handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] demo#new1: finished" } } })).toMatchObject({ decision: "deny" });
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("denies a structured create response without a project ref", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\ncase \"$1\" in create) printf '{\"issue\":{\"short_id\":\"abcd1234\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] missing project" } } };
    expect(handle({ ...event, hookEventName: "PreToolUse" })).toMatchObject({ decision: "ask" });
    const result = handle({ ...event, hookEventName: "PostToolUse" });
    expect(result).toMatchObject({ decision: "deny" });
    expect(result.reason).toContain("no issue ref");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("refuses an unverified completed item and clears failed subagent state", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] sneaky" } } };
  expect(handle(event)).toMatchObject({ decision: "deny" });
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }], refs: { "wire hook": "demo#ab3d" }, children: {} }));
  const spawn = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook" } } });
  expect(spawn).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", error: "spawn failed", toolCall: { id: "spawn-1", name: "invoke_subagent" } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children).toEqual({});
  rmSync(artifact, { recursive: true, force: true });
}));

test("injects a changed plan once and matches delegate roles", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Build", content: "wire hook", status: "open", ref: "demo#ab3d" }], refs: { "wire hook": "demo#ab3d" }, children: {} }));
  const first = handle({ conversationId: "conversation", hookEventName: "PreInvocation" });
  expect(first).toMatchObject({ injectSteps: [{ systemMessage: { systemMessage: expect.stringContaining("demo#ab3d") } }] });
  expect(handle({ conversationId: "conversation", hookEventName: "PreInvocation" })).toMatchObject({ decision: "ask" });
  const delegate = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook", Role: "worker" } } });
  expect(delegate).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("assigned");
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "invoke_subagent", args: { Prompt: "wire hook" } } })).toMatchObject({ decision: "ask" });
}));

test("adopting a prefixed ref does not settle the existing task first", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$KATA_LOG\"\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"open\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
      refs: { "wire hook": "demo#ab3d" }, children: {}
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#ab3d: wire hook" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.tasks).toEqual([{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }]);
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("close demo#ab3d");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("settles the old ref when a task adopts a different prefix", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in
  show) printf '{"issue":{"status":"open"}}' ;;
  close) exit 0 ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#old1" }],
      refs: {}, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#new1: wire hook" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).toContain("close demo#old1 --wontfix");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("does not settle an explicitly adopted ref when the item is removed", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in show) printf '{"issue":{"status":"open"}}';; esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "adopted", status: "open", ref: "demo#adopt" }], refs: { adopted: "demo#adopt" }, children: {} }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#adopt: adopted" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    const remove = { ...event, toolCall: { ...event.toolCall, args: { Path: "task.md", Content: "" } } };
    expect(handle(remove)).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).not.toContain("close demo#adopt");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("does not bind blocked or held plan items to subagents", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [
    { phase: "Plan", content: "blocked", status: "blocked", ref: "demo#block" },
    { phase: "Plan", content: "held", status: "held", ref: "demo#held" },
  ], refs: { blocked: "demo#block", held: "demo#held" }, children: {} }));
  const result = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-blocked", name: "invoke_subagent", args: { Subagents: [{ Prompt: "blocked" }, { Prompt: "held" }] } } });
  expect(result).toMatchObject({ decision: "ask" });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children).toEqual({});
}));

test("reopens a ref that this hook settled before accepting it again", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$KATA_LOG\"\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"closed\"}}';; reopen) exit 0;; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
      refs: { "wire hook": "demo#ab3d" }, children: {}, settled: { "demo#ab3d": "wontfix" }
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] wire hook" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(readFileSync(log, "utf8")).toContain("show demo#ab3d --json");
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).toContain("reopen demo#ab3d --json");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("refuses a completed item whose ref this hook already settled", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$KATA_LOG\"\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"closed\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }], refs: { "wire hook": "demo#ab3d" }, children: {}, settled: { "demo#ab3d": "wontfix" } }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [x] wire hook" } } };
    expect(handle(event)).toMatchObject({ decision: "deny" });
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("close demo#ab3d");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG; else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("does not reopen a closed replayed create", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$KATA_LOG\"\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"closed\"}}';; create) printf '{\"issue\":{\"qualified_id\":\"demo#repl1\"},\"original_event\":{}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] replayed" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "deny", reason: expect.stringContaining("replayed closed ref") });
    expect(readFileSync(log, "utf8")).not.toContain("reopen demo#repl1");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG; else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("accepts an open replay after chaining past a closed replay", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const count = path.join(root, "create-count");
  writeFileSync(fakeKata, "#!/bin/sh\ncase \"$1\" in create) n=$(cat \"$KATA_COUNT\" 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' \"$n\" > \"$KATA_COUNT\"; if [ \"$n\" -eq 1 ]; then printf '{\"issue\":{\"qualified_id\":\"demo#closed1\",\"status\":\"closed\"},\"original_event\":{}}'; else printf '{\"issue\":{\"qualified_id\":\"demo#open2\",\"status\":\"open\"},\"original_event\":{}}'; fi;; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousCount = process.env.KATA_COUNT;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_COUNT = count;
  try {
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] replayed" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks[0].ref).toBe("demo#open2");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    if (previousCount === undefined) delete process.env.KATA_COUNT; else process.env.KATA_COUNT = previousCount;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("leaves an evidence-closed ref closed while another task remains open", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$KATA_LOG\"\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"closed\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "already verified", status: "working", ref: "demo#done1" }],
      refs: { "already verified": "demo#done1" }, children: {}
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [/] already verified" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(() => readFileSync(log, "utf8")).toThrow();
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("settles a removed open ref only after the task write succeeds", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in
  show) printf '{"issue":{"status":"open"}}' ;;
  close) exit 0 ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "removed", status: "open", ref: "demo#gone1" }],
      refs: { removed: "demo#gone1" }, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").toContain("close demo#gone1");
    expect(handle({ ...event, hookEventName: "PostToolUse", error: "write failed" })).toMatchObject({ decision: "ask" });
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").toContain("close demo#gone1");
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    const close = readFileSync(log, "utf8").split("\n").find(line => line.startsWith("close demo#gone1"));
    expect(close).toBeDefined();
    expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).settled).toEqual({ "demo#gone1": "wontfix" });
    const message = close!.match(/--message (.*)$/)?.[1] ?? "";
    expect(message.length).toBeGreaterThanOrEqual(60);
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("diffs successive pending writes against the committed plan", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in
  show) printf '{"issue":{"status":"open"}}' ;;
  close) exit 0 ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "remove me", status: "open", ref: "demo#remove" }],
      refs: {}, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).toContain("close demo#remove --wontfix");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("retains refs created before a denied mirror for later cleanup", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const counter = path.join(root, "counter");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in
  create)
    n=$(cat "$KATA_COUNTER" 2>/dev/null || echo 0); n=$((n + 1)); printf '%s' "$n" > "$KATA_COUNTER"
    case "$n" in 1) printf '{"issue":{"short_id":"first1"},"event":{"project_name":"demo"}}' ;; 2) exit 1 ;; *) printf '{"issue":{"short_id":"later1"},"event":{"project_name":"demo"}}' ;; esac ;;
  show) printf '{"issue":{"status":"open"}}' ;;
  close) exit 0 ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousCounter = process.env.KATA_COUNTER;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_COUNTER = counter;
  process.env.KATA_LOG = log;
  try {
    const first = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] first\n- [ ] second" } } };
    expect(handle(first)).toMatchObject({ decision: "ask" });
    expect(handle({ ...first, hookEventName: "PostToolUse" })).toMatchObject({ decision: "deny" });
    const later = { ...first, toolCall: { ...first.toolCall, args: { Path: "task.md", Content: "- [ ] later" } } };
    expect(handle(later)).toMatchObject({ decision: "ask" });
    expect(handle({ ...later, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).toContain("close demo#first1 --wontfix");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    if (previousCounter === undefined) delete process.env.KATA_COUNTER; else process.env.KATA_COUNTER = previousCounter;
    if (previousLog === undefined) delete process.env.KATA_LOG; else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("does not settle a removed ref that Kata already closed", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  const log = path.join(root, "kata.log");
  writeFileSync(fakeKata, `#!/bin/sh
printf '%s\\n' "$*" >> "$KATA_LOG"
case "$1" in
  show) printf '{"issue":{"status":"closed"}}' ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousLog = process.env.KATA_LOG;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_LOG = log;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Plan", content: "removed", status: "open", ref: "demo#gone2" }],
      refs: { removed: "demo#gone2" }, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    expect(existsSync(log) ? readFileSync(log, "utf8") : "").toContain("show demo#gone2 --json");
    expect(handle({ ...event, hookEventName: "PostToolUse" })).toMatchObject({ decision: "ask" });
    expect(readFileSync(log, "utf8")).toContain("show demo#gone2 --json");
    expect(readFileSync(log, "utf8")).not.toContain("close demo#gone2");
    expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).settled ?? {}).toEqual({});
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("preserves a unique task ref when its heading changes", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\nexit 1\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [{ phase: "Build", content: "wire hook", status: "open", ref: "demo#wire1" }],
      refs: {}, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "# Docs\n- [ ] wire hook" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.tasks).toEqual([{ phase: "Docs", content: "wire hook", status: "open", ref: "demo#wire1" }]);
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("does not let a heading fallback steal an exact duplicate match", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  try {
    writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
      tasks: [
        { phase: "Build", content: "Run tests", status: "open", ref: "demo#build1" },
        { phase: "Docs", content: "Run tests", status: "open", ref: "demo#docs1" },
      ],
      refs: {}, children: {},
    }));
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "# Build\n- [ ] Run tests\n# Renamed Docs\n- [ ] Run tests" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.tasks.map((item: any) => item.ref)).toEqual(["demo#build1", "demo#docs1"]);
    expect(state.pending?.settle ?? []).toEqual([]);
  } finally {
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("renders blocked and held markers in the injected plan", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [
    { phase: "Plan", content: "blocked", status: "blocked", ref: "demo#ab3d" },
    { phase: "Plan", content: "held", status: "held" }
  ], refs: { blocked: "demo#ab3d" }, children: {} }));
  const result = handle({ conversationId: "conversation", hookEventName: "PreInvocation" });
  expect(result.injectSteps[0].systemMessage.systemMessage).toContain("[!] demo#ab3d: blocked");
  expect(result.injectSteps[0].systemMessage.systemMessage).toContain("[~] held");
}));

test("allows unmatched subagents and supports documented Path payloads", () => isolatedData(root => {
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"open\"}}';; create) printf '{\"issue\":{\"short_id\":\"ab3d\"},\"event\":{\"project_name\":\"demo\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  try {
    const unmatched = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "invoke_subagent", args: { Prompt: "explore freely" } } });
  expect(unmatched).toMatchObject({ decision: "ask" });
  const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] explore" } } });
  handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PostToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] explore" } } });
  expect(result).toMatchObject({ decision: "ask" });
  const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
  expect(state.tasks[0]).toMatchObject({ content: "explore", ref: "demo#ab3d" });
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("rejects a second subagent for an assigned task", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }], refs: { "wire hook": "demo#ab3d" }, children: { "spawn-1": { content: "wire hook", ref: "demo#ab3d", status: "assigned" } } }));
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-2", name: "invoke_subagent", args: { Prompt: "wire hook" } } })).toMatchObject({ decision: "deny" });
}));

test("keeps duplicate task text in separate phases on separate Kata refs", () => isolatedData(root => {
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  const fakeKata = path.join(artifact, "fake-kata");
  const counter = path.join(artifact, "counter");
  writeFileSync(fakeKata, `#!/bin/sh
n=$(cat "$KATA_COUNTER" 2>/dev/null || echo 0)
n=$((n + 1))
printf '%s' "$n" > "$KATA_COUNTER"
case "$n" in
  1) printf '{"issue":{"short_id":"build1"},"event":{"project_name":"demo"}}' ;;
  *) printf '{"issue":{"short_id":"docs1"},"event":{"project_name":"demo"}}' ;;
esac
`);
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  const previousCounter = process.env.KATA_COUNTER;
  process.env.KATA_EXECUTABLE = fakeKata;
  process.env.KATA_COUNTER = counter;
  try {
    const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "# Build\n- [ ] Run tests\n# Docs\n- [ ] Run tests" } } };
    expect(handle(event)).toMatchObject({ decision: "ask" });
  handle({ ...event, hookEventName: "PostToolUse" });
    const pending = JSON.parse(readFileSync(path.join(process.env.PLUGIN_DATA!, "conversation.json"), "utf8"));
    expect(pending.tasks.map((item: any) => item.ref)).toEqual(["demo#build1", "demo#docs1"]);
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousCounter === undefined) delete process.env.KATA_COUNTER;
    else process.env.KATA_COUNTER = previousCounter;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("rejects a subagent prompt that names multiple plan tasks", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [
    { phase: "Plan", content: "Build alpha", status: "open", ref: "demo#alfa" },
    { phase: "Plan", content: "Build beta", status: "open", ref: "demo#beta" },
  ], refs: { "Build alpha": "demo#alfa", "Build beta": "demo#beta" }, children: {} }));
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-many", name: "invoke_subagent", args: { Prompt: 'Build "Build alpha", then "Build beta"' } } })).toMatchObject({ decision: "deny", reason: expect.stringMatching(/more than one/i) });
}));

test("releases stale delegates at an idle Stop and continues only for open tasks", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
    refs: { "wire hook": "demo#ab3d" },
    children: { "spawn-1": { content: "wire hook", ref: "demo#ab3d", status: "assigned" } },
  }));
  expect(handle({ conversationId: "conversation", hookEventName: "Stop", fullyIdle: true })).toMatchObject({ decision: "continue" });
  const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
  expect(state.children["spawn-1"].status).toBe("done");
  const second = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-2", name: "invoke_subagent", args: { Prompt: "wire hook" } } });
  expect(second).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
  expect(handle({ conversationId: "conversation", hookEventName: "Stop", fullyIdle: true, terminationReason: "USER_CANCELED" })).toMatchObject({ decision: "ask" });
  expect(handle({ conversationId: "conversation", hookEventName: "Stop", fullyIdle: true, continuationActive: true })).toMatchObject({ decision: "ask" });
}));

test("tracks a child conversation and releases its assignment on child messages before the lead is idle", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
    refs: { "wire hook": "demo#ab3d" }, children: {},
  }));
  const spawn = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook" } } };
  expect(handle(spawn)).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent" }, result: { conversationId: "child-1" } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"]).toMatchObject({ status: "assigned", conversationId: "child-1" });
  handle({ conversationId: "child-1", hookEventName: "PreToolUse", toolCall: { name: "send_message", args: { Recipient: "conversation", message: "done" } } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("done");
  expect(handle({ ...spawn, toolCall: { ...spawn.toolCall, id: "spawn-2" } })).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
}));

test("releases an untracked child assignment after invoke_subagent so the lead can retry", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
    refs: { "wire hook": "demo#ab3d" }, children: {},
  }));
  const spawn = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook" } } };
  handle(spawn);
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent" }, result: {} });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("done");
  expect(handle({ ...spawn, toolCall: { ...spawn.toolCall, id: "spawn-2" } })).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
}));

test("parses the native textual subagent result and verifies send_message routing", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
    refs: { "wire hook": "demo#ab3d" }, children: {},
  }));
  const spawn = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook" } } };
  handle(spawn);
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent" }, result: "Created the following subagent: child-text" });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"]).toMatchObject({ status: "assigned", conversationId: "child-text" });
  handle({ conversationId: "child-text", hookEventName: "PreToolUse", toolCall: { name: "send_message", args: { Recipient: "other-lead", message: "done" } } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("assigned");
  handle({ conversationId: "child-text", hookEventName: "PreToolUse", toolCall: { name: "send_message", args: { RootConversationId: "conversation", message: "done" } } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("done");
}));

test("parses a JSON conversation id embedded in the native textual result", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }],
    refs: { "wire hook": "demo#ab3d" }, children: {},
  }));
  const spawn = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-json", name: "invoke_subagent", args: { Prompt: "wire hook" } } };
  handle(spawn);
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-json", name: "invoke_subagent" }, result: 'Created the following subagent: {"conversationId":"child-json"}' });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-json"]).toMatchObject({ status: "assigned", conversationId: "child-json" });
}));

test("pairs parallel child ids by the encoded subagent entry index", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({
    tasks: [
      { phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" },
      { phase: "Plan", content: "write docs", status: "open", ref: "demo#docs1" },
    ], refs: { "wire hook": "demo#ab3d", "write docs": "demo#docs1" }, children: {},
  }));
  const spawn = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Subagents: [{ Prompt: "unmatched" }, { Prompt: "write docs" }] } } };
  handle(spawn);
  handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent" }, result: [{ conversationId: "child-zero" }, { conversationId: "child-one" }] });
  const children = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children;
  expect(children["spawn-1:1"]).toMatchObject({ status: "assigned", conversationId: "child-one" });
}));

test("adopts verified plan refs and binds each subagent entry", () => isolatedData(root => {
  const fakeKata = path.join(root, "fake-kata");
  writeFileSync(fakeKata, "#!/bin/sh\ncase \"$1\" in show) printf '{\"issue\":{\"status\":\"open\"}}';; create) printf '{\"issue\":{\"short_id\":\"new1\"},\"event\":{\"project_name\":\"demo\"}}';; esac\n");
  chmodSync(fakeKata, 0o755);
  const previousKata = process.env.KATA_EXECUTABLE;
  process.env.KATA_EXECUTABLE = fakeKata;
  const artifact = mkdtempSync(path.join(os.tmpdir(), "agy-artifact-"));
  try {
    handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#ab3d: wire hook\n- [ ] write docs" } } });
    handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PostToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#ab3d: wire hook\n- [ ] write docs" } } });
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.tasks[0]).toMatchObject({ content: "wire hook", ref: "demo#ab3d" });
    handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PostToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] demo#ab3d: wire hook\n- [ ] write docs" } } });
    const result = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Subagents: [{ Prompt: "wire hook" }, { prompt: "write docs" }, { Prompt: "unmatched" }] } } });
    expect(result.overwrite.Subagents[0].Prompt).toContain("demo#ab3d");
    expect(result.overwrite.Subagents[1].prompt).toContain("demo#new1");
    expect(result.overwrite.Subagents[2]).toEqual({ Prompt: "unmatched" });
    handle({ conversationId: "conversation", hookEventName: "PostToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent" } });
    const settled = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(Object.values(settled.children).every((child: any) => child.status === "done")).toBe(true);
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    rmSync(artifact, { recursive: true, force: true });
  }
}));
