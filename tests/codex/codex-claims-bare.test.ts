import { expect, test } from "bun:test";
import { codexReal, E, contextOf, claimedTwice } from "./codex-host";

// A second claim by bare id that Kata answers too slowly to qualify at once.

const real = codexReal();

test("Codex tells a kept claim of a bare id once, under its qualified ref, from a later hook (not the claim's), after keeping it, when Kata answers the pin slowly", { timeout: 120000 }, async () => {
  const s = await claimedTwice(real, "slow-bare", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  const expiry = async () => JSON.parse((await real.run(["show", s.second, "--json"], real.cwd, undefined, real.env)).stdout).issue.assignment_expires_on ?? null;
  // The pin of the bare id outlasts the claim hook's wait: the hook ends with the claim unqualified, saved, and its keep step (expiry dropped) not run.
  s.slowed.slow(3200, ["show"]);
  const claimHook = await s.claim(s.second, undefined, true, true);
  expect(claimHook).not.toContain("still adds");
  expect(await expiry()).not.toBeNull();
  // The next hook's Kata is slow too, but inside the pin wait; the claim hook's own 250 ms bound would not have waited for it.
  s.slowed.slow(400, ["show"]);
  const call = { tool_use_id: "exec-later", tool_input: { command: "echo done" } };
  s.run(E.bashPre(call));
  const later = contextOf(s.run(E.bashPost({ ...call, tool_response: "done\n" })).stdout);
  s.slowed.slow(undefined);
  expect(later).toContain("still adds");
  expect(later).toContain(s.second);
  expect(await expiry()).toBeNull();
  expect(await s.claim(s.second)).not.toContain("still adds");
});

test("Codex keeps a saved bare-id claim, and its tell, for a later hook when the hook that qualified it ran out of time keeping it", { timeout: 120000 }, async () => {
  const s = await claimedTwice(real, "keep-exhausted", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  const expiry = async () => JSON.parse((await real.run(["show", s.second, "--json"], real.cwd, undefined, real.env)).stdout).issue.assignment_expires_on ?? null;
  s.slowed.slow(3200, ["show"]);
  await s.claim(s.second, undefined, true, true);
  // Qualifying the claim fits in this hook; keeping it (several reads and writes) does not.
  s.slowed.slow(4000, ["assign"]);
  const call = { tool_use_id: "exec-slow", tool_input: { command: "echo slow" } };
  s.run(E.bashPre(call));
  const slowHook = contextOf(s.run(E.bashPost({ ...call, tool_response: "slow\n" })).stdout);
  s.slowed.slow(undefined);
  expect(slowHook).not.toContain("still adds");
  expect(await expiry()).not.toBeNull();
  // The next hook finds the claim and the tell still owed.
  const again = { tool_use_id: "exec-fast", tool_input: { command: "echo fast" } };
  s.run(E.bashPre(again));
  const fastHook = contextOf(s.run(E.bashPost({ ...again, tool_response: "fast\n" })).stdout);
  expect(fastHook).toContain("still adds");
  expect(fastHook).toContain(s.second);
  expect(await expiry()).toBeNull();
});

test("Codex drops a saved bare-id claim whose issue Kata no longer has, instead of asking again in every hook", { timeout: 120000 }, async () => {
  const s = await claimedTwice(real, "gone-bare", { wrapped: true });
  await s.claim(s.first);
  s.plan("Step under first");
  s.slowed.slow(3200, ["show"]);
  await s.claim(s.second, undefined, true);
  s.slowed.slow(undefined);
  expect((await real.run(["delete", s.second, "--force", "--confirm", `DELETE ${s.second}`, "--json"], real.cwd, undefined, real.env)).code).toBe(0);
  const shortId = s.second.split("#")[1]!, shows = () => s.slowed.kataCalls().filter(call => call.startsWith("show") && call.includes(shortId)).length;
  const hookOnce = (id: string) => { const call = { tool_use_id: id, tool_input: { command: "echo done" } }; s.run(E.bashPre(call)); s.run(E.bashPost({ ...call, tool_response: "done\n" })); };
  hookOnce("exec-gone-1");
  const afterFirst = shows();
  hookOnce("exec-gone-2");
  hookOnce("exec-gone-3");
  expect(shows()).toBe(afterFirst);
});
