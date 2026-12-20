import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { settleEnds } from "../../plugins/codex/src/attention-record";

// A dropped end is gone from its record the moment it is saved, so what the user is told of it must not wait for the rest of the sweep.
test("a dropped end is said when it is saved, even when a later end of the sweep throws", async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "kata-codex-record-"));
  try {
    mkdirSync(path.join(root, "attention"), { recursive: true });
    const entry = (ref: string, ending: { at: number; attempts: number }) => ({ ref, cwd: root, generation: `codex-${ref}`, startedAt: 1, ending });
    writeFileSync(path.join(root, "attention", "one.json"), JSON.stringify({ version: 1, session: "one", entries: [entry("demo#old1", { at: Date.now() - 8 * 86_400_000, attempts: 1 }), entry("demo#new1", { at: Date.now(), attempts: 0 })] }));
    const said: string[] = [];
    await expect(settleEnds({ root, harness: "codex", limit: 2, polite: true, room: () => 5_000, say: text => { said.push(text); }, end: async () => { throw new Error("hook cut off"); } })).rejects.toThrow("hook cut off");
    expect(said).toHaveLength(1);
    expect(said[0]).toContain("demo#old1");
    expect(said[0]).toContain("KATA_SESSION_ID='codex-demo#old1'");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
