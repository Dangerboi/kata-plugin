import { expect, test } from "bun:test";
import { isolatedKata, kataStore, type KataLaunch } from "../support/kata-fixture";

const result = (stderr = "") => ({ stdout: "", stderr, code: 0, killed: false });
const settle = () => new Promise<void>(resolve => setTimeout(resolve, 10));

/** A launcher whose calls the test finishes by hand; `daemon stop` calls are recorded apart. */
function fakeLaunch() {
  const calls: { args: string[]; finish: () => void }[] = [];
  const launch: KataLaunch = args => new Promise(resolve => { calls.push({ args, finish: () => resolve(result()) }); });
  const named = (name: string) => calls.filter(call => call.args[0] === name);
  return { launch, calls, named, stops: () => calls.filter(call => call.args[0] === "daemon") };
}
const store = (launch: KataLaunch) => isolatedKata("kata", process.env, process.cwd(), launch);

test("a failed call throws Kata's stderr with the exit status, or the signal that ended it", async () => {
  const shell = isolatedKata("sh", process.env, process.cwd());
  const failing = (script: string) => kataStore("failed-call", "tester", {}, undefined, () => shell(["-c", script])).text(["init"]);
  await expect(failing("echo refused >&2; exit 3")).rejects.toThrow(/kata init: exit 3: refused/);
  await expect(failing("echo stopped >&2; kill -TERM $$")).rejects.toThrow(/kata init: signal SIGTERM: stopped/);
});

test("end waits for a call in flight before it stops the daemon", async () => {
  const fake = fakeLaunch(), run = store(fake.launch);
  const inFlight = run(["list"]);
  const ended = run.end();
  await settle();
  expect(fake.stops()).toHaveLength(0);
  fake.named("list")[0].finish(); await inFlight;
  await settle();
  expect(fake.stops()).toHaveLength(1);
  fake.stops()[0].finish(); await ended;
});

test("end stops the daemon again when a call started and finished during the stop", async () => {
  const fake = fakeLaunch(), run = store(fake.launch);
  const ended = run.end();
  await settle();
  expect(fake.stops()).toHaveLength(1);
  // Started and finished while the stop runs: nothing is left in flight to notice it.
  const late = run(["comment", "x"]);
  fake.named("comment")[0].finish(); await late;
  fake.stops()[0].finish();
  await settle();
  expect(fake.stops()).toHaveLength(2);
  fake.stops()[1].finish(); await ended;
});

test("end without a stop waits for calls in flight, launches no daemon stop, then refuses new calls", async () => {
  const fake = fakeLaunch(), run = store(fake.launch);
  const inFlight = run(["list"]);
  let drained = false;
  const ended = run.end({ stop: false }).then(() => { drained = true; });
  await settle();
  expect(drained).toBe(false);
  fake.named("list")[0].finish(); await inFlight; await ended;
  expect(fake.stops()).toHaveLength(0);
  const refused = await run(["close", "abc#1"]);
  expect(refused.code).toBe(1);
  expect(fake.calls).toHaveLength(1);
});

test("calls after end are refused without a process, and the refusal names the call", async () => {
  const fake = fakeLaunch(), run = store(fake.launch);
  const ended = run.end();
  await settle();
  fake.stops()[0].finish(); await ended;
  const before = fake.calls.length;
  const refused = await run(["close", "abc#1"]);
  expect(refused.code).toBe(1);
  expect(refused.stderr).toContain("close abc#1");
  expect(fake.calls).toHaveLength(before);
});
