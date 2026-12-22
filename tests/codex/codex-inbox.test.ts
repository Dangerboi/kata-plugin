import { expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { E, inboxRequest, writeInbox, POLLED, hook, planFixture, hookEnv } from "./codex-host";

// The inbox poll, its delivery per recipient, and the ref guard.

const EMPTIED = "Kata inbox: empty now; the earlier requests need no action.";

test("Codex polls the inbox across hook processes and delivers only changes", () => {
  const f = planFixture("poll-lead", false);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const out = (result: { status: number | null; stdout: string }) => { expect(result.status).toBe(0); return result.stdout; };
    const plan = E.planPost({ tool_input: { plan: [] } });
    const stop = E.stop({ last_assistant_message: "Done." });
    writeInbox(f.root, inboxRequest("First request"));
    const context = JSON.parse(out(f.idle(E.prompt({ prompt: "Continue" })))).hookSpecificOutput.additionalContext;
    expect(context).toContain("First request");
    expect(context).toContain("Kata inbox for");
    for (const wording of ["todo drop", "todo append", "/todo", "<kata_contract>"]) expect(context).not.toContain(wording);
    // A hook that is not due does not read the inbox.
    writeInbox(f.root, inboxRequest("Changed request"));
    expect(out(f.idle(POLLED))).not.toContain("Changed request");
    writeInbox(f.root, inboxRequest("First request"));
    for (const event of [POLLED, plan, stop]) expect(out(f.due(event))).not.toContain("First request");
    writeInbox(f.root, inboxRequest("Changed request"));
    expect(out(f.due(POLLED))).toContain("Changed request");
    expect(out(f.due(plan))).not.toContain("Changed request");
    writeInbox(f.root, inboxRequest("Plan request"));
    expect(out(f.due(plan))).toContain("Plan request");
    // A Stop that does not block carries nothing; the next tool result does.
    writeInbox(f.root, inboxRequest("Stop request"));
    expect(out(f.due(stop))).toBe("");
    expect(out(f.due(POLLED))).toContain("Stop request");
  } finally { f.close(); }
});

test("Codex announces an emptied inbox once, on a poll, whether a prompt or a question Stop came between", () => {
  const f = planFixture("empty-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    const item = inboxRequest("Pending request");
    const prompt = E.prompt({ prompt: "Continue" });
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    writeInbox(f.root);
    expect(JSON.parse(f.due(POLLED).stdout).hookSpecificOutput.additionalContext).toContain(EMPTIED);
    expect(f.due(POLLED).stdout).toBe("");
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    // A prompt that finds the inbox empty says nothing of it: the announcement waits for a poll.
    writeInbox(f.root);
    expect(f.idle(prompt).stdout).not.toContain("empty now");
    expect(f.due(POLLED).stdout).toContain(EMPTIED);
    expect(f.due(POLLED).stdout).toBe("");
    // A Stop that asks a question blocks nothing and announces nothing.
    writeInbox(f.root, item);
    expect(f.idle(prompt).stdout).toContain("Pending request");
    writeInbox(f.root);
    f.due(E.stop({ last_assistant_message: "Should I wait?" }));
    expect(JSON.parse(f.due(POLLED).stdout).hookSpecificOutput.additionalContext).toContain(EMPTIED);
  } finally { f.close(); }
});

test("Codex keeps the delivered inbox when a due poll fails to read it", () => {
  const f = planFixture("failed-inbox-lead");
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    writeInbox(f.root, inboxRequest("Pending request"));
    expect(f.idle(E.prompt({ prompt: "Continue" })).stdout).toContain("Pending request");
    writeFileSync(path.join(f.root, "fail-inbox"), "");
    const failed = f.due(POLLED);
    expect(failed.status).toBe(0);
    expect(failed.stdout).not.toContain("empty now");
    // What was delivered is still remembered, so the next read that finds the inbox empty announces it.
    rmSync(path.join(f.root, "fail-inbox"));
    writeInbox(f.root);
    expect(f.due(POLLED).stdout).toContain(EMPTIED);
  } finally { f.close(); }
});

test("Codex polls and deduplicates inboxes per recipient", () => {
  const f = planFixture("recipients-lead", false);
  try {
    f.env.KATA_AUTHOR = "codex-builder";
    f.env.KATA_INBOX_USER = "codex-builder/lead";
    f.run(E.subStart({ agent_id: "child" }));
    writeInbox(f.root, inboxRequest("Lead request"));
    expect(f.idle(E.prompt()).stdout).toContain("Lead request");
    writeInbox(f.root, inboxRequest("Child request"));
    expect(f.due({ ...POLLED, agent_id: "child" }).stdout).toContain("Child request");
    writeInbox(f.root, inboxRequest("Lead request"));
    expect(f.due(POLLED).stdout).not.toContain("Lead request");
  } finally { f.close(); }
});

test("Codex delivers its session inbox and rewrites Bash with the derived address", () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-derived-"));
  const fake = path.join(root, "kata");
  writeFileSync(fake, `#!/bin/sh
case "$1" in
  whoami) printf '%s\\n' '{"kata_api_version":1,"actor":"codex-builder","source":"daemon"}' ;;
  inbox) printf '%s\\n' '{"kata_api_version":1,"requests":[{"ref":"demo#one","title":"Inbox item","from":"codex-builder","message":"Derived inbox request"}]}' ;;
  version) printf '%s\\n' '{"kata_api_version":1,"version":"0.25.0"}' ;;
  status) printf '%s\\n' '{"actor":"codex-builder"}' ;;
  list) printf '%s\\n' '{"issues":[]}' ;;
  *) printf '%s\\n' '{}' ;;
esac
`);
  chmodSync(fake, 0o755);
  writeFileSync(path.join(root, ".kata.toml"), 'version = 1\n[project]\nname = "demo"\n');
  const env: NodeJS.ProcessEnv = { ...hookEnv(), PLUGIN_DATA: root, KATA_CODEX_EXECUTABLE: fake, KATA_HOME: path.join(root, "home"), KATA_TEAMMATE: "codex-test-session" };
  delete env.KATA_INBOX_USER;
  try {
    const lead = { session_id: "derived-lead", cwd: root };
    const prompt = hook(root, env, E.prompt(lead));
    expect(prompt.status).toBe(0);
    expect(JSON.parse(prompt.stdout).hookSpecificOutput.additionalContext).toContain("Derived inbox request");
    const shell = hook(root, env, E.bashPre({ ...lead, tool_input: { command: "kata inbox" } }));
    expect(shell.status).toBe(0);
    expect(JSON.parse(shell.stdout).hookSpecificOutput.updatedInput.command).toContain("KATA_INBOX_USER='codex-builder/codex-test-session'");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("Codex hook subprocess performs an actual ref denial", () => {
  const f = planFixture("ref-denial");
  try {
    const result = f.run(E.patchPre({ tool_input: { command: "*** Begin Patch\n*** Add File: note.txt\n+demo#par1\n*** End Patch" } }));
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).hookSpecificOutput).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("demo#par1") });
  } finally { f.close(); }
});
