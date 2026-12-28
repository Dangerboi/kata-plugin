import { expect, test } from "bun:test";
import path from "node:path";
import { codexReal, createdRef, E, hook, contextOf } from "./codex-host";

// Codex runs every hook in a process of its own: that the claim is timed is known to the next one only from the saved state.

const real = codexReal();

test("with claims keeping their expiry, a later hook process still knows the claim was timed and does not take the swept ticket back", { timeout: 120000 }, async () => {
  const session = "claim-expiry", root = real.cwd, data = path.join(real.scratch, `plugin-${session}`);
  const env = { ...real.env, PLUGIN_DATA: data, KATA_KEEP_CLAIM_EXPIRY: "1" };
  const run = (event: Record<string, unknown>) => hook(root, env, { ...event, session_id: session, cwd: root });
  const kata = (args: string[]) => real.run(args, root, undefined, real.env);
  const ref = createdRef(await kata(["create", "Timed ticket of a Codex session", "--agent", "--idempotency-key", `${session}-ticket`]));
  const shown = async () => JSON.parse((await kata(["show", ref, "--json"])).stdout).issue;
  run(E.start());
  const call = { tool_use_id: "exec-claim", tool_input: { command: `kata claim ${ref} --ttl 1h` } };
  run(E.bashPre(call));
  const claimed = await kata(["claim", ref, "--ttl", "1h"]);
  expect(claimed.code, claimed.stderr).toBe(0);
  run(E.bashPost({ ...call, tool_response: claimed.stdout }));
  const plan = (id: string, status: string) => {
    const update = { tool_input: { plan: [{ step: `${ref}: review the change`, status }] }, tool_use_id: id };
    run(E.planPre(update));
    return contextOf(run(E.planPost(update)).stdout);
  };
  plan("first", "pending");
  expect((await shown()).assignment_expires_on).toBeTruthy();
  expect((await kata(["unassign", ref])).code).toBe(0);
  expect(plan("second", "in_progress")).toContain(`kata claim ${ref} --ttl 1h`);
  expect((await shown()).owner ?? "").toBe("");
});
