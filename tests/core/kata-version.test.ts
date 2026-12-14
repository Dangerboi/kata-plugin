import { expect, test } from "bun:test";
import { claimPending, daemonUnavailable, federationOffline } from "../support/kata-errors";
import { createKata, meetsMinimum, MINIMUM_VERSION, NO_JOB } from "../../core/kata-cli";
import type { Exec } from "../../core/platform";
import { nodePlatform } from "../../core/node-host";

function client(exec: Exec) {
  return createKata({ path: nodePlatform.path, exec, executable: "/fixture/kata", teammate: () => "lead", ctx: () => "event", session: () => "session", debug() {} });
}
const reply = (version: string) => ({ code: 0, stdout: JSON.stringify({ kata_api_version: 1, name: "kata", version }) });

async function checkVersion(version: string, supported: boolean, guidance = "Upgrade Kata") {
  const calls: string[][] = [];
  const kata = client(async (_file, args) => { calls.push(args); return args[0] === "version" ? reply(version) : { code: 0, stdout: "ok" }; });
  if (supported) expect(await kata.run(NO_JOB, ["create", "fixture"], "/fixture")).toBe("ok");
  else {
    const error = await kata.run(NO_JOB, ["create", "must not write"], "/fixture").then(() => undefined, error => error);
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe("unsupported_version");
    expect(error.unusable).toBe(false);
    expect(error.message).toContain(guidance);
    expect(error.message).toContain(`requires Kata >=${MINIMUM_VERSION}`);
    expect(calls).toHaveLength(1);
  }
}

// Every release below is written relative to the minimum, so a bump of the minimum moves the table with it.
const MIN = MINIMUM_VERSION.split(".").map(Number) as [number, number, number];
const [major, minor] = MIN;
const lowest = (() => { const parts = [...MIN]; const at = parts.findLastIndex(part => part > 0); parts[at]--; for (let i = at + 1; i < parts.length; i++) parts[i] = 9; return parts.join("."); })();
const next = `${major}.${minor + 1}.1`;

for (const [version, supported] of [
  [lowest, false], [`v${lowest}-40-gabcdef0`, false],
  [`${MINIMUM_VERSION}-rc.1`, false], [`v${MINIMUM_VERSION}-rc.1-5-gabcdef0`, false],
  [MINIMUM_VERSION, true], [`v${MINIMUM_VERSION}`, true], [`v${MINIMUM_VERSION}+build.1`, true],
  [`v${MINIMUM_VERSION}-dirty`, true], [`v${MINIMUM_VERSION}-4-g4aea65239`, true],
  [`v${MINIMUM_VERSION}-4-g4aea65239-dirty`, true], [`v${next}-2-gabcdef0`, true],
  [`v${MINIMUM_VERSION}-1-g5586`, true], [`v${MINIMUM_VERSION}-1-g5586-dirty`, true],
  [`${major}.${minor + 1}.0-rc.1+build.1`, true], [`${major + 1}.0.0-0`, true],
] as const) test(`version boundary ${version}: ${supported ? "accepted" : "refused"}`, () => checkVersion(version, supported));

for (const version of ["dev", "g4aea652", `${major}.${minor}`, ""]) {
  test(`unprovable version ${JSON.stringify(version)} gives installation guidance`, () => checkVersion(version, false, "Install a versioned release"));
}

for (const identity of [
  { kata_api_version: 2, version: `v${MINIMUM_VERSION}` },
  { kata_api_version: "1", version: `v${MINIMUM_VERSION}` },
  { version: `v${MINIMUM_VERSION}` },
]) test(`rejects unknown version schema ${JSON.stringify(identity)}`, async () => {
  const calls: string[][] = [];
  const kata = client(async (_file, args) => { calls.push(args); return { code: 0, stdout: JSON.stringify(identity) }; });
  await expect(kata.run(NO_JOB, ["create", "must not write"], "/fixture")).rejects.toThrow("Install a versioned release");
  expect(calls).toHaveLength(1);
});

test("a host's own minimum decides the refusal, its message and the release the client reports", async () => {
  const kata = createKata({ path: nodePlatform.path, exec: async (_file, args) => args[0] === "version" ? reply("0.26.0") : { code: 0, stdout: "ok" }, executable: "/fixture/kata", teammate: () => "lead", ctx: () => "event", session: () => "session", debug() {}, minimum: "0.27.0" });
  const error = await kata.run(NO_JOB, ["list"], "/fixture").then(() => undefined, error => error);
  expect(error.code).toBe("unsupported_version");
  expect(error.message).toContain("requires Kata >=0.27.0 (found 0.26.0)");
  expect(kata.release()).toEqual({ version: "0.26.0", meets: false, minimum: "0.27.0" });
  expect(kata.minimum).toBe("0.27.0");
  expect(client(async (_file, args) => args[0] === "version" ? reply("0.26.0") : { code: 0, stdout: "ok" }).minimum).toBe(MINIMUM_VERSION);
});

test("checks the version once for a burst of concurrent calls and not again afterwards", async () => {
  const calls: string[][] = [];
  const kata = client(async (_file, args) => { calls.push(args); return args[0] === "version" ? reply(MINIMUM_VERSION) : { code: 0, stdout: "ok" }; });
  await Promise.all([kata.run(NO_JOB, ["list"], "/fixture"), kata.run(NO_JOB, ["show", "demo#abcd"], "/fixture")]);
  await kata.run(NO_JOB, ["list"], "/fixture");
  expect(calls.filter(args => args[0] === "version")).toHaveLength(1);
  expect(calls.filter(args => args[0] !== "version")).toHaveLength(3);
});

test("an upgrade after a refused Kata takes effect on the next call", async () => {
  let version = lowest, checks = 0;
  const kata = client(async (_file, args) => args[0] === "version" ? (checks++, reply(version)) : { code: 0, stdout: "upgraded" });
  await expect(kata.run(NO_JOB, ["list"], "/fixture")).rejects.toMatchObject({ code: "unsupported_version" });
  version = MINIMUM_VERSION;
  expect(await kata.run(NO_JOB, ["list"], "/fixture")).toBe("upgraded");
  expect(checks).toBe(2);
});

for (const [name, failure, code, message] of [
  ["kata is missing", () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); }, undefined, "could not run"],
  ["the daemon is down", daemonUnavailable, "daemon_unavailable", "selected daemon is unavailable"],
  ["the probe times out", () => ({ code: 1, stdout: "", killed: true }), undefined, "timed out"],
] as const) test(`unavailable version probe retries on recovery when ${name}`, async () => {
  let down = true;
  const kata = client(async (_file, args) => down ? failure() : args[0] === "version" ? reply(MINIMUM_VERSION) : { code: 0, stdout: "recovered" });
  await expect(kata.run(NO_JOB, ["list"], "/fixture")).rejects.toMatchObject({ code, unusable: true, message: expect.stringContaining(message) });
  down = false;
  expect(await kata.run(NO_JOB, ["list"], "/fixture")).toBe("recovered");
});

// Kata 0.27 exits 7 for these; 0.24-0.26 exited 1 for federation_offline, which stays a plain failure.
for (const [name, failure, expected] of [
  ["federation_offline on 0.27", federationOffline, { code: "federation_offline", unusable: true, pending: false }],
  ["claim_pending", claimPending, { code: "claim_pending", unusable: true, pending: true }],
  ["federation_offline before 0.27", () => ({ ...federationOffline(), code: 1 }), { code: "federation_offline", unusable: false, pending: false }],
] as const) test(`${name} is classified by its exit code and envelope`, async () => {
  const kata = client(async (_file, args) => args[0] === "version" ? reply(MINIMUM_VERSION) : failure());
  await expect(kata.run(NO_JOB, ["claim", "x"], "/fixture")).rejects.toMatchObject(expected);
});

test("raw execution errors retain the executable diagnostic", async () => {
  const error = Object.assign(new Error("permission denied: /fixture/kata"), { code: "EACCES" });
  const kata = client(async () => { throw error; });
  await expect(kata.run(NO_JOB, ["list"], "/fixture")).rejects.toBe(error);
});

test("malformed version JSON remains unprovable", async () => {
  const kata = client(async () => ({ code: 0, stdout: "{" }));
  await expect(kata.run(NO_JOB, ["list"], "/fixture")).rejects.toThrow("Install a versioned release");
});

test("a failed version call is unprovable, not an outage", async () => {
  const kata = client(async () => ({ code: 1, stdout: "", stderr: 'unknown command "version"' }));
  await expect(kata.run(NO_JOB, ["list"], "/fixture")).rejects.toThrow("Install a versioned release");
});

for (const [version, minimum, expected] of [
  ["2.1.0", "2.2.7", false], ["2.2.6", "2.2.7", false], ["2.2.7", "2.2.7", true], ["2.4.5", "2.2.7", true], ["3.0.0", "2.2.7", true], ["local", "2.2.7", undefined],
] as const) test(`meetsMinimum(${version}, ${minimum}) is ${expected}`, () => expect(meetsMinimum(version, minimum)).toBe(expected));
