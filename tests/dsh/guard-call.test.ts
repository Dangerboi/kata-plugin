import { expect, test } from "bun:test";
import { guardCall } from "../../plugins/dsh/src/guard-call";

test("dsh's bash, write, edit and str_replace_editor calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("bash", { command: "git commit -m x", workdir: "/work" }, "/lead")).toEqual({ shell: { command: "git commit -m x", cwd: "/work" } });
  expect(guardCall("bash", { command: "git commit -m x", workdir: "../other" }, "/lead")).toEqual({ shell: { command: "git commit -m x", cwd: "/other" } });
  expect(guardCall("bash", { command: "git commit -m x" }, "/lead")).toEqual({ shell: { command: "git commit -m x", cwd: undefined } });
  expect(guardCall("write", { path: "a.ts", content: "text" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "text" }] });
  expect(guardCall("edit", { path: "a.ts", old_string: "x", new_string: "y" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("str_replace_editor", { path: "a.ts", file_text: "a", insert_text: "b", old_str: "x", new_str: "y" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "a" }, { file: "a.ts", text: "b" }, { file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("read", { path: "a.ts" }, "/lead")).toBeUndefined();
});
