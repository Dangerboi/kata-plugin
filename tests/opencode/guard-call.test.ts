import { expect, test } from "bun:test";
import { guardCall } from "../../plugins/opencode/src/guard-call";

test("OpenCode's shell, write, edit and patch calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("shell", { command: "git commit -m x", workdir: "/work" })).toEqual({ shell: { command: "git commit -m x", cwd: "/work" } });
  expect(guardCall("write", { filePath: "a.ts", content: "text" })).toEqual({ changes: [{ file: "a.ts", text: "text" }] });
  expect(guardCall("edit", { filePath: "a.ts", oldString: "x", newString: "y" })).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("patch", { patchText: "*** Begin Patch\n*** End Patch" })).toEqual({ changes: [{ patch: "*** Begin Patch\n*** End Patch" }] });
  expect(guardCall("read", { filePath: "a.ts" })).toBeUndefined();
});
