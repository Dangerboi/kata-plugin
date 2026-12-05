import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { applyEdit, handle, parseTask, refGuard, taskFile } from "../plugins/antigravity/hook";

test("the packaged hook command starts under plain Node", () => {
  const hooks = JSON.parse(readFileSync(path.join(import.meta.dir, "../plugins/antigravity/hooks.json"), "utf8"));
  const command = hooks.SessionStart.SessionStart[0].command as string;
  expect(command).toBe("node ./hook.mjs");
  const [executable, ...args] = command.split(" ");
  const result = spawnSync(executable, args, {
    cwd: path.join(import.meta.dir, "../plugins/antigravity"),
    input: JSON.stringify({ hookEventName: "SessionStart", conversationId: "node-smoke" }),
    encoding: "utf8",
  });
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual({});
});

test("the shipped hook.mjs preserves the TypeScript hook behavior", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [], refs: { task: "demo#ab3d" }, children: {} }));
  const event = { conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "cd /tmp && kata close demo#ab3d --done" } } };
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
  expect(applyEdit("old", { CodeContent: "whole file" })).toBe("whole file");
  expect(applyEdit("old\none\n", { TargetContent: "old", ReplacementContent: "new" })).toBe("new\none\n");
  expect(applyEdit("old\none\n", { Replacements: [{ TargetContent: "old", ReplacementContent: "new" }, { TargetContent: "one", ReplacementContent: "two" }] })).toBe("new\ntwo\n");
  expect(applyEdit("old\none\n", { TargetContent: ["old", "one"], ReplacementContent: ["new", "two"] })).toBe("new\ntwo\n");
});

test("accepts Antigravity native file tool names and payloads", () => {
  expect(applyEdit("native write", { TargetContent: "native write", ReplacementContent: "native replace" })).toBe("native replace");
  expect(applyEdit("native replace", { Replacements: [{ TargetContent: "native replace", ReplacementContent: "native multi" }] })).toBe("native multi");
  const hooks = JSON.parse(readFileSync(path.join(import.meta.dir, "../plugins/antigravity/hooks.json"), "utf8"));
  expect(hooks.PreToolUse.PreToolUse[0].matcher).toContain("write_to_file");
  expect(hooks.PreToolUse.PreToolUse[0].matcher).toContain("multi_replace_file_content");
});

test("recognizes only the artifact task file", () => {
  expect(taskFile({ artifactDirectoryPath: "/tmp/brain/a", toolCall: { args: { path: "task.md" } } })).toBe("/tmp/brain/a/task.md");
  expect(taskFile({ artifactDirectoryPath: "/tmp/brain/a", toolCall: { args: { path: "../task.md" } } })).toBeUndefined();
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
  const commit = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "git commit -m 'fix demo#ab3d'" } } });
  expect(commit).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "KATA_AUTHOR=mallory kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "env KATA_TRANSCRIPT_SESSION_ID=other kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "run_command", args: { CommandLine: "export KATA_AUTHOR=mallory && kata close demo#ab3d --done" } } })).toMatchObject({ decision: "deny" });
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
  const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { TargetFile: "task.md", Content: "- [x] finished" } } };
  expect(handle(event)).toEqual({});
  expect(handle({ conversationId: "conversation", hookEventName: "PreInvocation" })).toMatchObject({ injectSteps: [{ systemMessage: { systemMessage: expect.stringContaining("finished") } }] });
  expect(handle({ ...event, hookEventName: "PostToolUse", error: "write failed" })).toEqual({});
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks[0].status).toBe("open");
  expect(handle(event)).toEqual({});
  expect(handle({ ...event, hookEventName: "PostToolUse" })).toEqual({});
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).tasks).toEqual([{ phase: "Plan", content: "finished", status: "done", ref: "demo#ab3d" }]);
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
    const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { TargetFile: "task.md", Content: "- [x] finished" } } });
    expect(result).toMatchObject({ decision: "deny" });
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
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
    const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] missing project" } } });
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
  const event = { conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { TargetFile: "task.md", Content: "- [x] sneaky" } } };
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
  expect(handle({ conversationId: "conversation", hookEventName: "PreInvocation" })).toEqual({});
  const delegate = handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-1", name: "invoke_subagent", args: { Prompt: "wire hook", Role: "worker" } } });
  expect(delegate).toMatchObject({ overwrite: { Prompt: expect.stringContaining("demo#ab3d") } });
  expect(JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8")).children["spawn-1"].status).toBe("assigned");
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { name: "invoke_subagent", args: { Prompt: "wire hook" } } })).toEqual({});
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
    expect(handle(event)).toEqual({});
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.pending.tasks).toEqual([{ phase: "Plan", content: "wire hook", status: "open", ref: "demo#ab3d" }]);
    expect(readFileSync(log, "utf8")).not.toContain("close demo#ab3d");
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
    expect(handle(event)).toEqual({});
    const remove = { ...event, toolCall: { ...event.toolCall, args: { Path: "task.md", Content: "" } } };
    expect(handle(remove)).toEqual({});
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
  expect(result).toEqual({});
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
    expect(handle(event)).toEqual({});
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
    expect(readFileSync(log, "utf8")).not.toContain("close demo#ab3d");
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
    expect(handle(event)).toMatchObject({ decision: "deny" });
    expect(readFileSync(log, "utf8")).not.toContain("reopen demo#repl1");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE; else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG; else process.env.KATA_LOG = previousLog;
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
    expect(handle(event)).toEqual({});
    expect(readFileSync(log, "utf8")).not.toContain("reopen demo#done1");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
    rmSync(artifact, { recursive: true, force: true });
  }
}));

test("settles a removed open ref with a Kata-valid wontfix message", () => isolatedData(root => {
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
    expect(handle(event)).toEqual({});
    const close = readFileSync(log, "utf8").split("\n").find(line => line.startsWith("close demo#gone1"));
    expect(close).toBeDefined();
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
    expect(handle(event)).toEqual({});
    expect(readFileSync(log, "utf8")).toContain("show demo#gone2 --json");
    expect(readFileSync(log, "utf8")).not.toContain("close demo#gone2");
  } finally {
    if (previousKata === undefined) delete process.env.KATA_EXECUTABLE;
    else process.env.KATA_EXECUTABLE = previousKata;
    if (previousLog === undefined) delete process.env.KATA_LOG;
    else process.env.KATA_LOG = previousLog;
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
  expect(unmatched).toEqual({});
  const result = handle({ conversationId: "conversation", artifactDirectoryPath: artifact, hookEventName: "PreToolUse", toolCall: { name: "write_file", args: { Path: "task.md", Content: "- [ ] explore" } } });
  expect(result).toEqual({});
  const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
  expect(state.pending.tasks[0]).toMatchObject({ content: "explore", ref: "demo#ab3d" });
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

test("rejects a subagent prompt that names multiple plan tasks", () => isolatedData(root => {
  writeFileSync(path.join(root, "conversation.json"), JSON.stringify({ tasks: [
    { phase: "Plan", content: "Build alpha", status: "open", ref: "demo#alfa" },
    { phase: "Plan", content: "Build beta", status: "open", ref: "demo#beta" },
  ], refs: { "Build alpha": "demo#alfa", "Build beta": "demo#beta" }, children: {} }));
  expect(handle({ conversationId: "conversation", hookEventName: "PreToolUse", toolCall: { id: "spawn-many", name: "invoke_subagent", args: { Prompt: 'Build "Build alpha", then "Build beta"' } } })).toMatchObject({ decision: "deny", reason: expect.stringMatching(/more than one/i) });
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
    const state = JSON.parse(readFileSync(path.join(root, "conversation.json"), "utf8"));
    expect(state.pending.tasks[0]).toMatchObject({ content: "wire hook", ref: "demo#ab3d" });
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
