// How the test files are dealt to CI's slices (tests/support/timings.ts).
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { dealSlice, parseTimings } from "../support/timings";

const REPO = path.resolve(import.meta.dir, "../..");
const allTests = (readdirSync(path.join(REPO, "tests"), { recursive: true }) as string[]).map(file => file.split(path.sep).join("/"))
  .filter(file => file.endsWith(".test.ts") && !/(^|\/)(support|fixtures)\//.test(file)).sort().map(file => "./tests/" + file);
const timings = parseTimings(readFileSync(path.join(REPO, "tests/timings.json"), "utf8"), allTests);

test("every test file lands in exactly one slice of each Kata release's matrix", () => {
  const workflow = readFileSync(path.join(REPO, ".github/workflows/compatibility.yml"), "utf8");
  const matrix = new Map<string, string[]>();
  for (const [, kata, shard] of workflow.matchAll(/\{kata: "([^"]+)", shard: "([^"]+)"\}/g)) matrix.set(kata!, [...matrix.get(kata!) ?? [], shard!]);
  expect([...matrix.values()].map(shards => shards.length)).toEqual([6, 6]);
  for (const shards of matrix.values()) {
    expect(shards).toEqual(shards.map((_, i) => `${i + 1}/${shards.length}`));
    const dealt = shards.flatMap((_, i) => dealSlice(allTests, timings, i + 1, shards.length));
    expect(dealt.sort()).toEqual([...allTests].sort());
  }
});

test("slices are dealt by recorded seconds, a file without a time counting as the median", () => {
  const files = ["a", "b", "c", "d", "e", "x"].map(name => `./tests/${name}.test.ts`);
  const times = parseTimings(JSON.stringify({ "tests/a.test.ts": 100, "tests/b.test.ts": 60, "tests/c.test.ts": 50, "tests/d.test.ts": 50, "tests/e.test.ts": 10 }), files);
  expect(times.secondsOf("./tests/x.test.ts")).toBe(50);
  const slices = [1, 2].map(shard => dealSlice(files, times, shard, 2).map(file => path.basename(file, ".test.ts")));
  expect(slices).toEqual([["a", "d", "e"], ["b", "c", "x"]]);
});
