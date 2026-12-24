import { expect, test } from "bun:test";
import { guardCall, shellFolder } from "../../plugins/dsh/src/guard-call";

test("dsh's bash, write, edit and str_replace_editor calls map to the core's call shape, and other tools to none", () => {
  expect(guardCall("bash", { command: "git commit -m x" }, "/work")).toEqual({ shell: { command: "git commit -m x", cwd: "/work" } });
  expect(guardCall("write", { path: "a.ts", content: "text" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "text" }] });
  expect(guardCall("edit", { path: "a.ts", old_string: "x", new_string: "y" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("str_replace_editor", { path: "a.ts", file_text: "a", insert_text: "b", old_str: "x", new_str: "y" }, "/lead")).toEqual({ changes: [{ file: "a.ts", text: "a" }, { file: "a.ts", text: "b" }, { file: "a.ts", text: "y", old: "x" }] });
  expect(guardCall("read", { path: "a.ts" }, "/lead")).toBeUndefined();
});

test("a bash call's folder is its workdir, set against the folder dsh has the session in now, and named only when it differs from the first one", () => {
  expect(shellFolder({ workdir: "/work" }, "/lead", "/lead")).toBe("/work");
  expect(shellFolder({ workdir: "../b" }, "/trees/a", "/lead")).toBe("/trees/b");
  expect(shellFolder({ workdir: "" }, "/trees/a", "/lead")).toBe("/trees/a");
  expect(shellFolder({}, "/trees/a", "/lead")).toBe("/trees/a");
  expect(shellFolder({}, "/lead", "/lead")).toBeUndefined();
});
