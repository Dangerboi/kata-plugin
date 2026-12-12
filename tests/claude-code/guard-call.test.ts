import { expect, test } from "bun:test";
import { guardCall } from "../../plugins/claude-code/src/guard-call";

test("Claude Code's Bash, Write, Edit, MultiEdit and NotebookEdit calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("Bash", { command: "git commit -m x" })).toEqual({ shell: { command: "git commit -m x" } });
  expect(guardCall("Write", { file_path: "/work/a.ts", content: "text" })).toEqual({ changes: [{ file: "/work/a.ts", text: "text" }] });
  expect(guardCall("Edit", { file_path: "/work/a.ts", old_string: "x", new_string: "y" })).toEqual({ changes: [{ file: "/work/a.ts", text: "y", old: "x" }] });
  expect(guardCall("MultiEdit", { file_path: "/work/a.ts", edits: [{ old_string: "x", new_string: "y" }, { old_string: "z" }] })).toEqual({ changes: [{ file: "/work/a.ts", text: "y", old: "x" }] });
  expect(guardCall("NotebookEdit", { notebook_path: "/work/n.ipynb", new_source: "s" })).toEqual({ changes: [{ file: "/work/n.ipynb", text: "s" }] });
  expect(guardCall("Read", { file_path: "/work/a.ts" })).toBeUndefined();
});
