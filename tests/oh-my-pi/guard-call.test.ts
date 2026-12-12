import { expect, test } from "bun:test";
import { guardCall } from "../../plugins/oh-my-pi/src/guard-call";

test("omp's shell, write and edit calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("bash", { command: "git commit -m x", cwd: "/work" })).toEqual({ shell: { command: "git commit -m x", cwd: "/work" } });
  expect(guardCall("write", { path: "a.ts", content: "text" })).toEqual({ changes: [{ file: "a.ts", text: "text" }] });
  expect(guardCall("edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] })).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("edit", { input: "[a.ts#1a2b]\nPUT 1:\n+y" })).toEqual({ changes: [{ patch: "[a.ts#1a2b]\nPUT 1:\n+y" }] });
  expect(guardCall("apply_patch", { input: "*** Update File: a.ts\n+y" })).toEqual({ changes: [{ patch: "*** Update File: a.ts\n+y" }] });
  expect(guardCall("read", { path: "a.ts" })).toBeUndefined();
});

test("omp's patch-mode diffs: a created file's diff is all added text, any other diff only its + rows", () => {
  expect(guardCall("edit", { path: "n.ts", edits: [{ op: "create", diff: "body" }] })).toEqual({ changes: [{ file: "n.ts", text: "body" }] });
  expect(guardCall("edit", { path: "a.ts", edits: [{ op: "update", diff: "-gone\n+added" }] })).toEqual({ changes: [{ file: "a.ts", diff: "-gone\n+added" }] });
});

test("omp's ast_edit replacements reach below their paths, or below the folder when none is named", () => {
  expect(guardCall("ast_edit", { paths: ["src/"], ops: [{ pat: "a", out: "b" }] })).toEqual({ changes: [{ file: ["src/"], text: "b", below: true }] });
  expect(guardCall("ast_edit", { ops: [{ pat: "a", out: "b" }] })).toEqual({ changes: [{ file: ["."], text: "b", below: true }] });
});
