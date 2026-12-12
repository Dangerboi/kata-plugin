import { expect, test } from "bun:test";
import { guardCall } from "../../plugins/pi/src/guard-call";

test("pi's shell, write and edit calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("bash", { command: "git commit -m x" })).toEqual({ shell: { command: "git commit -m x", cwd: undefined } });
  expect(guardCall("write", { path: "a.ts", content: "text" })).toEqual({ changes: [{ file: "a.ts", text: "text" }] });
  expect(guardCall("edit", { path: "a.ts", edits: [{ oldText: "x", newText: "y" }] })).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("edit", { path: "a.ts", oldText: "x", newText: "y" })).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("read", { path: "a.ts" })).toBeUndefined();
});
