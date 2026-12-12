import { expect, test } from "bun:test";
import { LIMITS } from "../../core/limits";
import { createSeen, passingRuns } from "../../core/seen";

// The lead's shell record at its own seam: no Kata, no host.
const test1 = (value: string) => ({ kind: "test" as const, value });

test("the record keeps the newest runs only, and a refusal names at most the shown number of tests and commits, each command once", () => {
  const seen = createSeen();
  seen.start("task");
  const total = LIMITS.seenItemsMax + 20, newest = total - 1;
  for (let i = 0; i < total; i++) seen.record([test1(`bun test ${i}`)]);
  const line = seen.line("task")!;
  const named = [...line.matchAll(/test:bun test (\d+) \(exit 0\)/g)].map(m => Number(m[1]));
  expect(named).toEqual(Array.from({ length: LIMITS.seenShown }, (_, k) => newest - k));
  seen.record([test1(`bun test ${newest}`)]);
  expect(seen.line("task")!.match(new RegExp(`test:bun test ${newest} `, "g"))).toHaveLength(1);
  // The oldest runs were dropped: a task whose window opened before them still lists only what is kept.
  const late = createSeen();
  const commits = LIMITS.seenItemsMax + 5;
  for (let i = 0; i < commits; i++) late.record([{ kind: "commit", value: `c${i}` }]);
  expect(late.line("never started")).toContain(`commit:c${commits - 1}`);
});

test("a test command longer than the limit is skipped, never cut", () => {
  const long = `bun test ${"a".repeat(LIMITS.seenTextMax)}`;
  expect(passingRuns(long, "")).toEqual([]);
  const fits = `bun test ${"a".repeat(LIMITS.seenTextMax - "bun test ".length)}`;
  expect(passingRuns(fits, "")).toEqual([{ kind: "test", value: fits }]);
});

test("a task that appears after the bind starts at its appearance; one present at the bind starts at the bind; a rebind keeps the record and moves the bind", () => {
  const seen = createSeen();
  seen.record([test1("before bind")]);
  seen.rebind();
  seen.record([test1("after bind")]);
  seen.appear(["early"]);
  seen.record([test1("mid")]);
  seen.appear(["early", "late"]);
  seen.record([test1("end")]);
  expect(seen.line("early")).toContain("test:end (exit 0), test:mid (exit 0), test:after bind (exit 0)");
  expect(seen.line("late")).toMatch(/^Kata: .*test:end \(exit 0\)\./);
  expect(seen.line("late")).not.toContain("test:mid");
  expect(seen.line("never seen")).toContain("test:after bind");
});

test("a task carried to a new key keeps its window, also over a start the new key had", () => {
  const seen = createSeen();
  seen.record([test1("one")]);
  seen.start("local");
  seen.record([test1("two")]);
  seen.start("remote");
  seen.carry("local", "remote");
  expect(seen.line("remote")).toContain("test:two");
  expect(seen.line("remote")).not.toContain("test:one");
  seen.carry("unknown", "other");
  expect(seen.line("other")).toContain("test:two");
});

test("a cherry-pick followed by an amend records only the surviving commit", () => {
  const out = "[main aaaaaaa] picked\n Date: x\n[main bbbbbbb] picked, amended\n Date: x\n";
  expect(passingRuns("git cherry-pick abc && git commit --amend --no-edit", out)).toEqual([{ kind: "commit", value: "bbbbbbb" }]);
  expect(passingRuns("git commit -m a && git commit -m b", out)).toEqual([{ kind: "commit", value: "aaaaaaa" }, { kind: "commit", value: "bbbbbbb" }]);
});

test("commands that only build or list tests are not recorded as passing tests", () => {
  for (const command of ["cargo test --no-run", "go test -c ./...", "jest --listTests", "pytest --collect-only"])
    expect(passingRuns(command, "")).toEqual([]);
  expect(passingRuns("pytest -c pytest.ini", "")).toEqual([{ kind: "test", value: "pytest -c pytest.ini" }]);
});

test("list and help forms of test commands are not recorded as passing tests", () => {
  for (const command of ["go test -list .", "go test -list=Test ./...", "cargo nextest list", "vitest list", "pytest --help", "jest --help", "cargo test -- --list", "cargo nextest self update", "vitest bench", "go test -bench . -run ^$", "go test -bench=. -run=^$ ./..."])
    expect(passingRuns(command, "")).toEqual([]);
  expect(passingRuns("cargo nextest run", "")).toEqual([{ kind: "test", value: "cargo nextest run" }]);
});

test("an amend in the same command keeps every commit that survives it", () => {
  const out = "[main aaaaaaa] a\n[main bbbbbbb] b\n";
  expect(passingRuns("git commit --amend --no-edit && git commit -m b", out).map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb"]);
  expect(passingRuns("git commit -m a && git commit --amend --no-edit", out).map(run => run.value)).toEqual(["bbbbbbb"]);
});

test("an amend in a later command drops the newest recorded commit it replaced", () => {
  const seen = createSeen();
  seen.start("task");
  seen.record(passingRuns("git commit -m a", "[main aaaaaaa] a\n"));
  seen.record(passingRuns("git commit -m b", "[main bbbbbbb] b\n"));
  seen.record(passingRuns("git commit --amend --no-edit", "[main ccccccc] b\n"));
  const line = seen.line("task")!;
  expect(line).toContain("commit:ccccccc, commit:aaaaaaa");
  expect(line).not.toContain("bbbbbbb");
});

test("an amend that the output cannot be paired with leaves the record alone and keeps every printed sha", () => {
  // A quiet commit prints nothing: the one line is not the amend's, so the earlier command's commit must survive.
  const seen = createSeen();
  seen.start("task");
  seen.record(passingRuns("git commit -m a", "[main aaaaaaa] a\n"));
  seen.record(passingRuns("git commit -q -m b && git commit --amend --no-edit", "[main ccccccc] b\n"));
  expect(seen.line("task")).toContain("commit:ccccccc, commit:aaaaaaa");
  // An amend whose success is not proven may still have printed a line.
  expect(passingRuns("git commit --amend --no-edit; git commit -m b", "[main aaaaaaa] a\n[main bbbbbbb] b\n").map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb"]);
  // A cherry-pick range prints several lines: no pairing, nothing dropped.
  const out = "[main aaaaaaa] x\n[main bbbbbbb] y\n[main ccccccc] y\n";
  expect(passingRuns("git cherry-pick a..b && git commit --amend --no-edit", out).every(run => !("amends" in run))).toBe(true);
  expect(passingRuns("git cherry-pick a..b && git commit --amend --no-edit", out)).toHaveLength(3);
});

test("an amend pairs with the line before it only when the output can be read that way", () => {
  // A cherry-pick of two commits prints two lines and a quiet commit none: the count matches the commands but the lines do not.
  const out = "[main aaaaaaa] x\n[main bbbbbbb] y\n[main ccccccc] z\n";
  const picked = passingRuns("git cherry-pick a b && git commit -q -m c && git commit --amend --no-edit", out);
  expect(picked.map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb", "ccccccc"]);
  expect(picked.some(run => "amends" in run)).toBe(false);
  // The amend's line is the second repository's own commit, not the one before it in another repository.
  const two = "[main aaaaaaa] a\n[main bbbbbbb] b\n";
  expect(passingRuns("git -C ../other commit -m a && git commit --amend --no-edit", two).map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb"]);
  expect(passingRuns("git -C ../other commit -m a && git -C ../other commit --amend --no-edit", two).map(run => run.value)).toEqual(["bbbbbbb"]);
  for (const command of ["git commit --dry-run && git commit --amend --no-edit", "git cherry-pick -n a && git commit --amend --no-edit", "git revert a b && git commit --amend --no-edit"])
    expect(passingRuns(command, two).map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb"]);
});

test("a command whose only commits come from a cherry-pick or revert lists no sha, but one beside a commit still prints its line", () => {
  expect(passingRuns("git cherry-pick abc", "[main aaaaaaa] x\n")).toEqual([]);
  expect(passingRuns("git revert HEAD --no-edit", "[main aaaaaaa] Revert x\n")).toEqual([]);
  expect(passingRuns("git revert HEAD --no-edit && git commit -m b", "[main aaaaaaa] Revert x\n[main bbbbbbb] b\n").map(run => run.value)).toEqual(["aaaaaaa", "bbbbbbb"]);
});

test("go test that runs only benchmarks through a run pattern that matches no test is not a passing test", () => {
  for (const command of ["go test -run=XXX -bench=.", "go test -run XXX -bench .", "go test -run '^$' -bench .", "go test -run=NONE -bench=. ./...", "go test -run \"none\" -bench .", "go test -run nothing -bench .", "go test -run - -bench ."])
    expect(passingRuns(command, "")).toEqual([]);
  expect(passingRuns("go test -run XXX ./...", "")).toHaveLength(1);
});
