import { beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { closeSync, constants, mkdtempSync, openSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { join, posix } from "node:path";
import { LIMITS } from "../../core/limits";
import { nodePlatform } from "../../core/node-host";
import { offendingRefs, type GuardCall, type GuardChange, type RefGuardCall } from "../../core/ref-guard";
import { assertIsolated } from "../support/isolation";
import { growth, nonLinear } from "./scaling";
assertIsolated();

// Which known refs a tool call would put into files under /work; `files` holds what those files contain, and starts empty in every test.
const refs = new Set(["demo#ab3d", "demo#k9m2"]);
let files: Record<string, string> = {};
beforeEach(() => { files = {}; });
const locate = async (file: string) => { const at = posix.resolve("/work", file); return at === "/work" || at.startsWith("/work/") ? at : undefined; };
const read = async (file: string) => { const name = posix.resolve("/work", file).replace(/^\/work\//, ""); if (name in files) return files[name]; throw new Error("no such file"); };

// The hosts map their own calls to the core's one call shape (each in its `guard-call.ts`, with a test of its own); the cases below spell the calls of
// every host at once, and this stands for those mappings.
function asCall(tool: string, input: any): GuardCall {
  const text = (value: unknown) => typeof value === "string" ? value : undefined;
  const records = (value: unknown): any[] => Array.isArray(value) ? value : [];
  if (tool === "bash" || tool === "shell") return { shell: { command: input.command, cwd: text(input.cwd) || text(input.workdir) } };
  const file = text(input.path) ?? text(input.file_path) ?? text(input.notebook_path), changes: GuardChange[] = [];
  const whole = (value: unknown) => { if (typeof value === "string") changes.push({ file, text: value }); };
  if (tool === "ast_edit") {
    const paths = (Array.isArray(input.paths) ? input.paths : [input.paths ?? input.path]).filter((place: unknown): place is string => typeof place === "string");
    return { changes: records(input.ops).flatMap(op => typeof op.out === "string" ? [{ file: paths.length ? paths : ["."], text: op.out, below: true as const }] : []) };
  }
  for (const patch of tool === "apply_patch" || tool === "patch" ? [input.input, input.patchText, input.patch] : tool === "edit" || tool === "Edit" ? [input.input] : []) if (typeof patch === "string") changes.push({ patch });
  if (["write", "Write"].includes(tool)) whole(input.content);
  if (tool === "str_replace_editor") { whole(input.file_text); whole(input.insert_text); }
  if (tool === "NotebookEdit") whole(input.new_source);
  for (const edit of [input, ...records(input.edits)]) {
    const added = text(edit.newText) ?? text(edit.new_string) ?? text(edit.newString) ?? text(edit.new_text) ?? text(edit.new_str);
    if (added !== undefined) changes.push({ file, text: added, old: text(edit.oldText) ?? text(edit.old_string) ?? text(edit.oldString) ?? text(edit.old_text) ?? text(edit.old_str) });
    const diff = text(edit.diff);
    if (diff !== undefined) changes.push(edit.op === "create" ? { file, text: diff } : { file, diff });
  }
  return { changes };
}
const ask = ({ tool, input, ...rest }: { tool: string; input: unknown } & Omit<RefGuardCall, "call">) => offendingRefs({ ...rest, call: asCall(tool, input) });
const check = (tool: string, input: unknown) => ask({ tool, input, known: async () => refs, locate, read, message: read });

test("each way of adding text to a file flags a known ref", async () => {
  const text = "// see demo#ab3d for why";
  const cases: [string, unknown][] = [
    ["write", { path: "src/a.ts", content: text }],
    ["Write", { file_path: "/work/a.ts", content: text }],
    ["edit", { input: `[src/a.ts#1a2b]\nPUT 3.=4:\n+${text}\n+more` }],
    ["edit", { path: "src/a.ts", old_string: "x", new_string: text }],
    ["edit", { path: "src/a.ts", edits: [{ oldText: "x", newText: text }] }],
    ["edit", { path: "src/a.ts", oldText: "x", newText: text }],
    ["edit", { path: "src/a.ts", oldString: "x", newString: text }],
    ["Edit", { file_path: "/work/a.ts", old_string: "x", new_string: text }],
    ["str_replace_editor", { path: "src/a.ts", file_text: text }],
    ["str_replace_editor", { path: "src/a.ts", insert_text: text }],
    ["str_replace_editor", { path: "src/a.ts", old_str: "x", new_str: text }],
    ["NotebookEdit", { notebook_path: "/work/n.ipynb", new_source: text }],
    ["apply_patch", { input: `*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+${text}\n*** End Patch` }],
    ["patch", { patchText: `*** Begin Patch\n*** Add File: src/new.ts\n+${text}\n*** End Patch` }],
    ["ast_edit", { ops: [{ pat: "foo($A)", out: `bar($A) ${text}` }], paths: ["src/"] }],
    ["bash", { command: `git commit -m "fix: close demo#ab3d"` }],
    ["shell", { command: `git add -A && git commit --message='wip demo#ab3d'` }],
    ["bash", { command: `git commit -am "demo#ab3d"` }],
  ];
  for (const [tool, input] of cases) expect(await check(tool, input), `${tool} ${JSON.stringify(input)}`).toEqual(["demo#ab3d"]);
});

test("a short id counts only when the session knows it, on its own", async () => {
  expect(await check("write", { path: "src/a.ts", content: "fixes ab3d now" })).toEqual(["ab3d"]);
  expect(await check("write", { path: "src/a.ts", content: "fixes zz9z now" })).toEqual([]);
  expect(await check("write", { path: "src/a.ts", content: "const xab3d = 1; ab3d-more; ./ab3d" })).toEqual([]);
});

test("an all-digit #id is left to GitHub", async () => {
  const input = { path: "src/a.md", content: "Fixes #1234" };
  expect(await ask({ tool: "write", input, known: async () => new Set(["demo#1234"]), locate, read, message: read })).toEqual([]);
});

test("look-alikes of unknown projects and unknown ids pass", async () => {
  expect(await check("write", { path: "src/a.md", content: "see other#ab3d, #zz9z and https://x.test/#ab3d" })).toEqual([]);
  expect(await check("write", { path: "src/a.md", content: "see (#ab3d)" })).toEqual(["ab3d"]);
  expect(await check("write", { path: "src/a.md", content: "demo#zz9z is another ticket" })).toEqual(["demo#zz9z"]);
  expect(await check("write", { path: "src/a.md", content: "a token abcd here" })).toEqual([]);
});

test("a hashline header tag is not flagged, only the added rows", async () => {
  const known = new Set(["a.md#1234"]);
  const input = { input: "[a.md#1234]\nPUT 1:\n+plain text" };
  expect(await ask({ tool: "edit", input, known: async () => known, locate, read, message: read })).toEqual([]);
  expect(await check("edit", { input: "[src/a.md#1234]\nPUT 1:\n+plain" })).toEqual([]);
  expect(await check("edit", { input: "[src/a.md#1234]\nCUT 2=3\nPUT 1:\n+plain" })).toEqual([]);
});

test("removed and context lines of a patch are not added text", async () => {
  files["src/a.ts"] = "demo#ab3d old\ncontext demo#ab3d\n";
  const input = { input: "*** Update File: src/a.ts\n-demo#ab3d old\n context demo#ab3d\n+clean" };
  expect(await check("apply_patch", input)).toEqual([]);
});

test("kata's own command bodies are not checked", async () => {
  expect(await check("bash", { command: `kata comment demo#ab3d -m "done, see demo#k9m2"` })).toEqual([]);
  expect(await check("bash", { command: `kata close demo#ab3d --done --message "fixed demo#ab3d in the parser" --test "bun test"` })).toEqual([]);
  expect(await check("bash", { command: `git commit -m "fix" && kata comment demo#ab3d -m "ok"` })).toEqual([]);
});

test("a commit message in a heredoc is checked when git reads it from stdin", async () => {
  const body = "subject\n\nCloses demo#k9m2\n";
  expect(await check("bash", { command: `git commit -F - <<'EOF'\n${body}EOF` })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: `git commit --file - <<EOF\n${body}EOF\n` })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: `git commit -m "$(cat <<'EOF'\n${body}EOF\n)"` })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: `cat > notes.txt <<'EOF'\n${body}EOF` })).toEqual([]);
  expect(await check("bash", { command: `git -C /work commit -m "demo#ab3d"` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git log --grep demo#ab3d` })).toEqual([]);
});

test("files outside the workspace and internal URLs are not repository content", async () => {
  const text = "demo#ab3d";
  expect(await check("write", { path: "/tmp/scratch.md", content: text })).toEqual([]);
  expect(await check("write", { path: "local://notes.md", content: text })).toEqual([]);
  expect(await check("write", { path: "agent://1/out", content: text })).toEqual([]);
  expect(await check("ast_edit", { ops: [{ pat: "a", out: text }], paths: ["/tmp/x"] })).toEqual([]);
  expect(await check("edit", { input: `[/tmp/a.md#1a2b]\nPUT 1:\n+${text}` })).toEqual([]);
});

test("a session that knows no refs refuses nothing", async () => {
  expect(await ask({ tool: "write", input: { path: "src/a.ts", content: "demo#ab3d" }, known: async () => new Set(), locate, read, message: read })).toEqual([]);
});

test("a ref the file or the replaced text already holds is not added, whatever the kind of edit", async () => {
  files["src/held.md"] = "see demo#ab3d for details\n";
  files["src/h2.md"] = "demo#k9m2 sits elsewhere\nline two\n";
  files["src/gone.md"] = "old demo#k9m2\n";
  expect(await check("write", { path: "src/held.md", content: "see demo#ab3d for more details\n" })).toEqual([]);
  expect(await check("write", { path: "src/held.md", content: "see demo#ab3d and demo#k9m2\n" })).toEqual(["demo#k9m2"]);
  expect(await check("edit", { path: "src/held.md", old_string: "see demo#ab3d for", new_string: "read demo#ab3d for" })).toEqual([]);
  expect(await check("edit", { path: "src/held.md", edits: [{ oldText: "demo#ab3d", newText: "demo#ab3d and demo#k9m2" }] })).toEqual(["demo#k9m2"]);
  expect(await check("edit", { path: "src/held.md", oldString: "ab3d", newString: "ab3d ab3d" })).toEqual([]);
  expect(await check("edit", { input: "[src/held.md#1a2b]\nPUT 1.=1:\n+see demo#ab3d for more\n" })).toEqual([]);
  expect(await check("apply_patch", { input: "*** Update File: src/held.md\n-see demo#ab3d for details\n+see demo#ab3d for more\n" })).toEqual([]);
  expect(await check("edit", { path: "src/held.md", old_string: "details", new_string: "demo#ab3d details" })).toEqual([]);
  expect(await check("edit", { path: "src/h2.md", old_string: "line two", new_string: "line two demo#k9m2" })).toEqual([]);
  expect(await check("edit", { path: "src/h2.md", edits: [{ oldText: "line two", newText: "demo#k9m2" }] })).toEqual([]);
  expect(await check("edit", { path: "src/h2.md", oldText: "line two", newText: "demo#k9m2" })).toEqual([]);
  expect(await check("edit", { input: "[src/h2.md#1a2b]\nPUT 2.=2:\n+demo#k9m2 two" })).toEqual([]);
  expect(await check("apply_patch", { input: "*** Update File: src/h2.md\n+demo#k9m2\n" })).toEqual([]);
  expect(await check("apply_patch", { input: "*** Update File: src/gone.md\n*** Move to: src/moved.md\n+demo#k9m2 kept\n" })).toEqual([]);
  expect(await check("edit", { path: "src/h2.md", old_string: "line two", new_string: "demo#ab3d" })).toEqual(["demo#ab3d"]);
});

test("a created file's patch body is checked whole, an updated file's only by its + rows", async () => {
  expect(await check("edit", { path: "src/new.ts", edits: [{ op: "create", diff: "// demo#ab3d\nplain\n" }] })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { path: "src/a.ts", edits: [{ op: "update", diff: " demo#ab3d context\n-demo#k9m2 gone\n+plain" }] })).toEqual([]);
  expect(await check("edit", { path: "src/a.ts", edits: [{ op: "update", diff: "+demo#k9m2 added" }] })).toEqual(["demo#k9m2"]);
});

test("a commit behind env, command, time, if or ! is checked", async () => {
  for (const command of [`env GIT_X=1 git commit -m "demo#ab3d"`, `command git commit -m "demo#ab3d"`, `time git commit -m "demo#ab3d"`, `if git commit -m "demo#ab3d"; then echo ok; fi`, `! git commit -m "demo#ab3d"`])
    expect(await check("bash", { command }), command).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: "command -v git commit -m demo#ab3d" })).toEqual([]);
});

test("a heredoc body belongs to the command whose line holds its <<", async () => {
  expect(await check("bash", { command: "git commit -F - <<'EOF' && git push\nCloses demo#k9m2\nEOF" })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: "git push && cat <<'EOF' | git commit -F -\nCloses demo#k9m2\nEOF" })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: "git commit -m fix && cat <<'EOF'\nCloses demo#k9m2\nEOF" })).toEqual([]);
});

test("commit messages and trailers are checked in a workspace repo", async () => {
  expect(await check("bash", { command: `git commit --author "ab3d <a@b.c>" --trailer "Ref: demo#k9m2" -m "fix" ab3d.ts` })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: `git commit -m "fix" -- ab3d.ts` })).toEqual([]);
  expect(await check("bash", { command: `git commit -m fix -- --trailer demo#ab3d` })).toEqual([]);
  expect(await check("bash", { command: `git commit --message=demo#ab3d` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git commit --trailer=Ref:demo#ab3d -m fix` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git -C /tmp/elsewhere commit -m "demo#ab3d"` })).toEqual([]);
  expect(await check("bash", { command: `git -C /work commit -m "demo#ab3d"` })).toEqual(["demo#ab3d"]);
});

test("git message options and stdin are checked for commits, merges, tags and notes", async () => {
  const commands = [
    `git merge -m "merge demo#ab3d"`,
    `git merge -F/dev/stdin <<< "demo#ab3d"`,
    `git tag -am "demo#ab3d" v1`,
    `git tag -m release --trailer "Ref: demo#ab3d" v1`,
    `git notes add -m "demo#ab3d"`,
    `git notes append --message=demo#ab3d`,
    `git notes --ref=reviews add -m "demo#ab3d"`,
    `git notes --ref reviews append -F - <<< "demo#ab3d"`,
    `git commit --file=/dev/stdin <<< "demo#ab3d"`,
    `git commit -F /dev/stdin <<< "demo#ab3d"`,
    `git tag -F - v1 <<EOF\ndemo#ab3d\nEOF`,
  ];
  for (const command of commands) expect(await check("bash", { command }), command).toEqual(["demo#ab3d"]);
});

test("message-free git commands do not ask for known refs", async () => {
  let calls = 0;
  const inspect = (command: string) => ask({ tool: "bash", input: { command }, locate, read, message: read, known: async () => { calls++; return refs; } });
  expect(await inspect(`git commit`)).toEqual([]);
  expect(calls).toBe(0);
  expect(await inspect(`git merge -m demo#ab3d`)).toEqual(["demo#ab3d"]);
  expect(calls).toBe(1);
});

test("git non-message arguments pass", async () => {
  for (const command of [
    `git commit --author '--trailer=Ref:demo#ab3d <a@b>' -m fix`,
    `git log -m demo#ab3d`,
    // Synthetic attached values probe whether each value-taking flag consumes the rest of its cluster.
    `git merge -sm" demo#ab3d" feature`, `git tag -um" demo#ab3d" v1`,
    `git merge --no-commit --no-ff -Sm" demo#ab3d" feature`,
  ]) expect(await check("bash", { command }), command).toEqual([]);
});

test("omp's sloppy edit mode is checked: the replacement text, not the find side", async () => {
  files["src/s.ts"] = "const a = 1;\n";
  const patch = (body: string) => ({ input: `*** Edit File: src/s.ts\n${body}` });
  expect(await check("edit", patch("*** Find\nconst a = 1;\n*** Replace\nconst a = 2; // demo#ab3d\n"))).toEqual(["demo#ab3d"]);
  expect(await check("edit", patch("*** Find\nconst a = 1;\n*** Insert After\n// demo#k9m2\n"))).toEqual(["demo#k9m2"]);
  expect(await check("edit", patch("*** Replace Block: function f() {\n  return 1; // demo#k9m2\n}\n"))).toEqual(["demo#k9m2"]);
  expect(await check("edit", patch("*** Find\nconst a = 1;\n*** Cut\n"))).toEqual([]);
  expect(await check("edit", { input: "*** Edit File: /tmp/out.ts\n*** Find\na\n*** Replace\ndemo#ab3d\n" })).toEqual([]);
});

test("a commit runs where the bash call's cwd is, and -C is relative to it", async () => {
  const commit = `git commit -m "demo#ab3d"`;
  expect(await check("bash", { command: commit, cwd: "/tmp/elsewhere" })).toEqual([]);
  expect(await check("bash", { command: commit, cwd: "/work/sub" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git -C ../x commit -m "demo#ab3d"`, cwd: "/tmp/elsewhere" })).toEqual([]);
  expect(await check("bash", { command: `git -C sub commit -m "demo#ab3d"`, cwd: "/work" })).toEqual(["demo#ab3d"]);
});

test("a commit message attached to its flag, or given as a here-string, is checked", async () => {
  for (const command of [`git commit -m"fix demo#ab3d"`, `git commit -am"fix demo#ab3d"`, `git commit -a -m'demo#ab3d'`, `git commit -F - <<< "fix demo#ab3d"`, `git commit --file=- <<<'demo#ab3d'`])
    expect(await check("bash", { command }), command).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git commit -m"fix" -- ab3d.ts` })).toEqual([]);
  expect(await check("bash", { command: `git commit -F msg.txt <<< "demo#ab3d"` })).toEqual([]);
});

test("a commit message file named by -F or --file is read", async () => {
  files["msg.txt"] = "fix\n\nCloses demo#ab3d\n"; files["clean.txt"] = "fix the thing\n"; files["sub/msg.txt"] = "demo#k9m2";
  for (const command of [`git commit -F msg.txt`, `git commit --file msg.txt`, `git commit --file=msg.txt`, `git commit --fil msg.txt`, `git commit --fil=msg.txt`, `git commit -Fmsg.txt`, `git commit -a -F /work/msg.txt`, `git commit -F ./msg.txt`, `git commit -F clean.txt -F msg.txt`])
    expect(await check("bash", { command, cwd: "/work" }), command).toEqual(["demo#ab3d"]);
  for (const command of [`git commit -F clean.txt`, `git commit --file=clean.txt`, `git commit -F missing.txt`, `git commit -F msg.txt -F clean.txt`, `git commit --fi msg.txt`, `git commit -- -F msg.txt`])
    expect(await check("bash", { command, cwd: "/work" }), command).toEqual([]);
  expect(await check("bash", { command: `git -C sub commit -F msg.txt`, cwd: "/work" })).toEqual(["demo#k9m2"]);
  expect(await check("bash", { command: `cd sub && git commit -F msg.txt`, cwd: "/work" })).toEqual(["demo#k9m2"]);
});

test("merge, tag and notes read their -F file too; commit and tag take the last, merge and notes join every one", async () => {
  files["msg.txt"] = "Closes demo#ab3d"; files["clean.txt"] = "fine"; files["other.txt"] = "demo#k9m2";
  for (const command of [`git merge -F msg.txt topic`, `git merge --file=msg.txt topic`, `git tag -F msg.txt v1`, `git notes add -F msg.txt`, `git notes --ref reviews append -F msg.txt`])
    expect(await check("bash", { command, cwd: "/work" }), command).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git tag -F msg.txt -F clean.txt v1`, cwd: "/work" })).toEqual([]);
  expect(await check("bash", { command: `git notes add -F msg.txt -F clean.txt`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git merge -F msg.txt -F clean.txt topic`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git notes add -F clean.txt -F other.txt`, cwd: "/work" })).toEqual(["demo#k9m2"]);
});

test("a message file the same call writes is not checked, as no shell file write is", async () => {
  files["stale.txt"] = "old demo#ab3d"; files["clean.txt"] = "fine";
  const run = (command: string) => check("bash", { command, cwd: "/work" });
  for (const command of [
    `printf 'fix demo#k9m2' > clean.txt && git commit -F clean.txt`, `printf 'fix' > stale.txt && git commit -F stale.txt`,
    `cat > stale.txt <<'EOF'\nCloses demo#k9m2\nEOF\ngit commit -F stale.txt`, `echo 'demo#k9m2' | tee clean.txt; git commit -F clean.txt`,
    `echo more | tee -a stale.txt; git commit -F stale.txt`, `echo more | tee --append stale.txt; git commit -F stale.txt`, `printf x >> stale.txt && git commit -F stale.txt`,
    `printf x >| stale.txt && git commit -F stale.txt`, `printf x 2> stale.txt; git commit -F ./stale.txt`, `printf x > /work/stale.txt; git commit -F stale.txt`,
    `printf 'demo#k9m2' > "/tmp/m" && git commit -F /tmp/m`, `echo x | tee -- stale.txt; git commit -F stale.txt`,
  ]) expect(await run(command), command).toEqual([]);
  // Another file, a folder change, or a write after the commit leaves the file to be read as it is.
  for (const command of [`printf 'x' > clean.txt && git commit -F stale.txt`, `cd sub && printf 'x' > stale.txt; cd .. && git commit -F stale.txt`, `git commit -F stale.txt; printf 'fine' > stale.txt`, `printf x 2>&1; git commit -F stale.txt`])
    expect(await run(command), command).toEqual(["demo#ab3d"]);
  // With no folder named by the call, a write and a read of the same file match once both are set against the session's folder.
  const inFolder = (command: string) => ask({ tool: "bash", input: { command }, folder: "/work", known: async () => refs, locate, read, message: read });
  expect(await inFolder(`printf x > /work/stale.txt; git commit -F stale.txt`)).toEqual([]);
  expect(await inFolder(`printf x > stale.txt; git commit -F /work/stale.txt`)).toEqual([]);
  expect(await inFolder(`git commit -F stale.txt`)).toEqual(["demo#ab3d"]);
});

test("stdin is the command's own heredoc, here-string or fd 0 file, or a piped heredoc; other descriptors are never read", async () => {
  files["msg.txt"] = "Closes demo#ab3d"; files["clean.txt"] = "fine";
  for (const command of [`git commit -F /dev/fd/0 <<EOF\nCloses demo#ab3d\nEOF`, `git commit -F /proc/self/fd/0 <<< "demo#ab3d"`, `git commit -F - < msg.txt`, `git commit -F /dev/stdin 0< ./msg.txt`, `cat <<EOF | git commit -F -\nCloses demo#ab3d\nEOF`])
    expect(await check("bash", { command, cwd: "/work" }), command).toEqual(["demo#ab3d"]);
  const everything = (command: string) => ask({ tool: "bash", input: { command, cwd: "/work" }, known: async () => refs, locate, read, message: async () => "demo#ab3d" });
  for (const command of [`git commit -F - < clean.txt`, `git commit -F /dev/fd/3`, `git commit -F /proc/self/fd/3`, `git commit -F /proc/1234/fd/3`, `git commit -F - 3< msg.txt`, `cat <<EOF\ndemo#ab3d\nEOF\ngit commit -F -`, `cat <<EOF; git commit -F -\ndemo#ab3d\nEOF`])
    expect(await check("bash", { command, cwd: "/work" }), command).toEqual([]);
  expect(await everything(`git commit -F /dev/fd/3`)).toEqual([]);
  expect(await everything(`git commit -F /proc/self/fd/3`)).toEqual([]);
  expect(await everything(`git commit -F /proc/99/fd/3`)).toEqual([]);
  expect(await everything(`git commit -F msg.txt`)).toEqual(["demo#ab3d"]);
});

test("a message file is read as the host reads a regular file: not a pipe, not past the cap, not a missing one", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ref-guard-read-"));
  try {
    writeFileSync(join(dir, "small.txt"), "Closes demo#ab3d"); writeFileSync(join(dir, "big.txt"), "x".repeat(LIMITS.messageFileBytes + 1)); writeFileSync(join(dir, "edge.txt"), "y".repeat(LIMITS.messageFileBytes));
    execFileSync("mkfifo", [join(dir, "pipe")]);
    const read = (name: string) => nodePlatform.readRegularFile(join(dir, name), LIMITS.messageFileBytes);
    expect(await read("small.txt")).toBe("Closes demo#ab3d");
    expect((await read("edge.txt")).length).toBe(LIMITS.messageFileBytes);
    expect(await read("big.txt")).toBe("");
    expect(await read("pipe")).toBe("");
    expect(await nodePlatform.readRegularFile(dir, LIMITS.messageFileBytes)).toBe("");
    await expect(read("missing.txt")).rejects.toThrow();
    const call = (name: string) => ask({ tool: "bash", input: { command: `git commit -F ${join(dir, name)}` }, known: async () => refs, locate: async file => file, read, message: file => nodePlatform.readRegularFile(file, LIMITS.messageFileBytes) });
    expect(await call("small.txt")).toEqual(["demo#ab3d"]);
    for (const name of ["big.txt", "pipe", "missing.txt"]) expect(await call(name), name).toEqual([]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("looking at a named pipe never reads it, so what a writer put there is still there", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ref-guard-fifo-"));
  try {
    const fifo = join(dir, "pipe");
    execFileSync("mkfifo", [fifo]);
    // A non-blocking reader makes a non-blocking writer's open succeed at once, so the test needs no helper process.
    const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    const writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      writeSync(writer, "pending");
      expect(await nodePlatform.readRegularFile(fifo, LIMITS.messageFileBytes)).toBe("");
      const buffer = Buffer.alloc(16);
      expect(buffer.toString("utf8", 0, readSync(reader, buffer))).toBe("pending");
    } finally { closeSync(writer); closeSync(reader); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("~ is home at the start of a word or an attached redirection target, and a folder name when quoted or attached to an option", async () => {
  const seen: string[] = [];
  // Which file a read asked for: the home file (the host expands `~/`), a folder named `~` under the call's folder, or the name as written.
  const message = async (file: string) => { seen.push(file.startsWith("~/") ? "home" : file.endsWith("/~/m") ? "folder" : file); return ""; };
  const run = (command: string) => ask({ tool: "bash", input: { command, cwd: "/work" }, known: async () => refs, locate, read, message });
  for (const command of [`git commit -F "~/m"`, `git commit -F ~/m`, `git commit -F 'C:\\tmp\\m'`, `git commit --file=~/m`, `git commit -F~/m`, `git commit -F ~/m --file ~/n`, `git commit -F \\~/m`]) await run(command);
  expect(seen).toEqual(["folder", "home", "C:\\tmp\\m", "folder", "folder", "home", "folder"]);
  seen.length = 0;
  // A write to the home file silences the read of it, however the target is attached; a write to a folder named ~ does not.
  for (const command of [`printf x > ~/m; git commit -F ~/m`, `printf x >~/m; git commit -F ~/m`, `printf x 2>~/m; git commit -F ~/m`, `printf x >"~/m"; git commit -F ~/m`, `printf x > "~/m"; git commit -F ~/m`]) await run(command);
  expect(seen).toEqual(["home", "home"]);
  // `<~/m` reads the home file.
  const home = (command: string) => ask({ tool: "bash", input: { command, cwd: "/work" }, known: async () => refs, locate, read, message: async file => file === "~/m" ? "Closes demo#ab3d" : "" });
  expect(await home(`git commit -F - <~/m`)).toEqual(["demo#ab3d"]);
  expect(await home(`git commit -F - < ~/m`)).toEqual(["demo#ab3d"]);
  expect(await home(`git commit -F - <"~/m"`)).toEqual([]);
  // A backslash before a newline continues the line: it makes the word neither quoted nor literal.
  expect(await home("git commit -F - <\\\n~/m")).toEqual(["demo#ab3d"]);
});

test("a relative call folder is set against the session folder", async () => {
  files["sub/m"] = "Closes demo#ab3d";
  const run = (input: Record<string, unknown>) => ask({ tool: "bash", input, folder: "/work", known: async () => refs, locate, read, message: read });
  expect(await run({ command: "git commit -F m", cwd: "sub" })).toEqual(["demo#ab3d"]);
  expect(await run({ command: "git commit -F m", workdir: "sub" })).toEqual(["demo#ab3d"]);
  expect(await run({ command: "printf x > /work/sub/m; git commit -F m", cwd: "sub" })).toEqual([]);
  expect(await run({ command: "git commit -F m", cwd: "" })).toEqual([]);
  // An empty `cwd` leaves the `workdir`, as the hosts map it.
  expect(await run({ command: "git commit -F m", cwd: "", workdir: "sub" })).toEqual(["demo#ab3d"]);
});

test("a call folder is set against the session folder by the host's path rules, a Windows drive path included", async () => {
  const win = (input: Record<string, unknown>) => ask({ tool: "bash", input, folder: "C:\\work", resolve: path.win32.resolve, known: async () => refs, locate: async file => file.startsWith("C:\\work") ? file : undefined, read, message: read });
  const commit = `git commit -m "demo#ab3d"`;
  expect(await win({ command: commit, workdir: "C:\\other" })).toEqual([]);
  expect(await win({ command: commit, cwd: "\\\\server\\share" })).toEqual([]);
  expect(await win({ command: commit, workdir: "sub" })).toEqual(["demo#ab3d"]);
  expect(await win({ command: commit })).toEqual(["demo#ab3d"]);
  // A home path stays as written: outside the session's folder, so no repository content.
  expect(await ask({ tool: "bash", input: { command: commit, cwd: "~/x" }, folder: "/work", known: async () => refs, locate: async file => file.startsWith("~") ? undefined : locate(file), read, message: read })).toEqual([]);
});

test("a heredoc for another descriptor is no stdin, /proc/thread-self/fd/0 is, and git merge -F - names a file called -", async () => {
  files["-"] = "Closes demo#ab3d"; files["sub/-"] = "demo#k9m2";
  const run = (command: string) => check("bash", { command, cwd: "/work" });
  // A here-string keeps its fd across a substitution inside it.
  expect(await run(`git commit -F - <<<"a $(true 3<<<x) demo#ab3d"`)).toEqual(["demo#ab3d"]);
  expect(await run(`git commit -F - 3<<<"a $(true <<<x) demo#ab3d"`)).toEqual([]);
  for (const command of [`git commit -F - 3<<<"demo#ab3d"`, `git commit -F - 3<<EOF\ndemo#ab3d\nEOF`, `git commit -F - 4<<<"demo#ab3d"`]) expect(await run(command), command).toEqual([]);
  for (const command of [`git commit -F - 0<<<"demo#ab3d"`, `git commit -F /proc/thread-self/fd/0 <<< "demo#ab3d"`, `git tag -F - v1 <<< "demo#ab3d"`, `git notes add -F - <<< "demo#ab3d"`])
    expect(await run(command), command).toEqual(["demo#ab3d"]);
  expect(await run(`git merge -F - topic <<< "demo#k9m2"`)).toEqual(["demo#ab3d"]);
  expect(await run(`cd sub && git merge -F - topic`)).toEqual(["demo#k9m2"]);
});

test("each patch format is read with its own grammar", async () => {
  files["src/s.ts"] = "x\n";
  // In a sloppy replacement a row that looks like a hashline header is text.
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n*** Find\nx\n*** Replace\n[demo#ab3d]\n" })).toEqual(["demo#ab3d"]);
  // Omp matches the header loosely: case, leading space, a trailing ` all`, a JSON-quoted path.
  for (const header of ["*** edit file: src/s.ts", "  *** Edit File: src/s.ts all", '*** Edit File: "src/s.ts"'])
    expect(await check("edit", { input: `${header}\n*** Find\nx\n*** Replace\ndemo#ab3d\n` }), header).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: '*** Edit File: "/tmp/s.ts"\n*** Find\nx\n*** Replace\ndemo#ab3d\n' })).toEqual([]);
  // A sloppy patch's `+` row is not special; an apply_patch's raw row is not text.
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n*** Replace\n+demo#ab3d\n" })).toEqual(["demo#ab3d"]);
});

test("git -C values fold in order, and a cd moves the folder of later commands", async () => {
  const msg = `-m "demo#ab3d"`;
  expect(await check("bash", { command: `git -C /tmp/x -C /work commit ${msg}` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `git -C /work -C /tmp/x commit ${msg}` })).toEqual([]);
  expect(await check("bash", { command: `git -C /work -C sub commit ${msg}` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd /tmp/x && git commit ${msg}` })).toEqual([]);
  expect(await check("bash", { command: `cd /tmp/x; cd /work; git commit ${msg}` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `(cd /tmp/x && ls); git commit ${msg}` })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `(cd /tmp/x); (cd /tmp/y); git commit ${msg}`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd /tmp/x | cat; git commit ${msg}`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `{ cd /tmp; } | cat; git commit ${msg}`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `[ -d /tmp ] && cd /tmp; git commit ${msg}`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  // A folder the guard cannot tell is checked, not let through.
  expect(await check("bash", { command: `cd - && git commit ${msg}`, cwd: "/tmp/x" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd "$REPO" && git commit ${msg}`, cwd: "/tmp/x" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd /tmp/x && make & git commit ${msg}`, cwd: "/work" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd sub && git commit ${msg}`, cwd: "/tmp/x" })).toEqual([]);
  expect(await check("bash", { command: `cd .. && git -C work commit ${msg}`, cwd: "/work/sub" })).toEqual(["demo#ab3d"]);
  expect(await check("bash", { command: `cd ../.. && git commit ${msg}`, cwd: "/work/sub" })).toEqual([]);
  expect(await check("bash", { command: `git -C ../../tmp commit ${msg}`, cwd: "/work/sub" })).toEqual([]);
  for (const [cwd, command, expected] of [
    ["/outside", "env -C /work git commit -m demo#ab3d", ["demo#ab3d"]],
    ["/work", "env -C /outside git commit -m demo#ab3d", []],
    ["/outside", "env --chdir=/work env -C src git -C .. commit -m demo#ab3d", ["demo#ab3d"]],
  ] as const) expect(await check("bash", { cwd, command }), command).toEqual([...expected]);
});

test("a sloppy opener without a path continues the current file", async () => {
  files["src/s2.ts"] = "demo#k9m2 is here\n";
  const reps = (ref: string) => `*** Find\nx\n*** Replace\n${ref}\n`;
  // `all` alone is the flag, not a file; an empty path keeps the file too.
  expect(await check("edit", { input: `*** Edit File: src/s.ts\n*** Find\ny\n*** Edit File: all\n${reps("demo#ab3d")}` })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: `*** Edit File: src/s.ts\n*** Find\ny\n*** Edit File: \n${reps("demo#ab3d")}` })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: `*** Edit File: /tmp/o.ts\n${reps("demo#k9m2")}*** Edit File: all\n${reps("demo#ab3d")}` })).toEqual([]);
  expect(await check("edit", { input: `*** Edit File: src/s2.ts\n*** Find\ny\n*** Edit File:\n${reps("demo#k9m2")}` })).toEqual([]);
  expect(await check("edit", { input: `*** Edit File: src/s2.ts all\n${reps("demo#ab3d")}` })).toEqual(["demo#ab3d"]);
});

test("a sloppy action line is read as loosely as its opener", async () => {
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n  *** Find\nx\n\t*** REPLACE\ndemo#ab3d\n" })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n *** insert after\ndemo#k9m2\n" })).toEqual(["demo#k9m2"]);
  // Action rows hold no refs.
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n *** Find\nx\n*** Cut\n*** Paste After\n" })).toEqual([]);
});

test("a sloppy patch with CRLF line ends is read, and only omp's own action names are headers", async () => {
  const crlf = "*** Edit File: src/s.ts\r\n*** Find\r\nx\r\n*** Replace\r\n// demo#ab3d\r\n";
  expect(await check("edit", { input: crlf })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: "*** Edit File: src/s.ts\r\n  *** Replace Block: function f() {\r\n  return 1; // demo#k9m2\r\n" })).toEqual(["demo#k9m2"]);
  // Any other `***` row inside a replacement is text, so the rows after it still count.
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n*** Find\nx\n*** Replace\n*** Note\n  *** see below\n// demo#ab3d\n" })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: "*** Edit File: src/s.ts\n*** Find\nx\n*** Replace\n*** Note: demo#ab3d\n" })).toEqual(["demo#ab3d"]);
});

test("a patch's every row but its target headers is candidate text, whatever omp calls the action", async () => {
  files["src/s.ts"] = "const a = 1; // demo#k9m2\n";
  const sloppy = (body: string, opener = "*** Edit File: src/s.ts") => ({ input: `${opener}\n${body}` });
  for (const action of ["*** Replace:", "*** Insert Before:", "*** Insert After", "*** Replace Block:function f() {", "*** replace block: function f() {"])
    expect(await check("edit", sloppy(`*** Find\nconst a\n${action}\n// demo#ab3d\n`)), action).toEqual(["demo#ab3d"]);
  // Envelope rows inside an Insert body are text; the ref after them still counts.
  expect(await check("edit", sloppy("*** Find\nx\n*** Insert After\n*** Begin Patch\n*** End Patch\n// demo#ab3d\n"))).toEqual(["demo#ab3d"]);
  // omp applies a sloppy patch opened with `*** Update File:` too.
  expect(await check("edit", sloppy("*** Find\nx\n*** Replace\n// demo#ab3d\n", "*** Update File: src/s.ts"))).toEqual(["demo#ab3d"]);
  // Search text, context and removed rows come from the file, whose refs are held.
  expect(await check("edit", sloppy("*** Find\nconst a = 1; // demo#k9m2\n*** Replace\nconst a = 2;\n"))).toEqual([]);
  expect(await check("apply_patch", { input: "*** Update File: src/s.ts\n-const a = 1; // demo#k9m2\n+const a = 2;\n" })).toEqual([]);
});

test("only the chosen patch format's own headers name a target", async () => {
  files["src/s.ts"] = "x\n";
  const sloppy = (body: string) => ({ input: `*** Edit File: src/s.ts\n*** Find\nx\n${body}` });
  // In a sloppy body these rows are text, not new targets.
  expect(await check("edit", sloppy("*** Replace\n*** Move to: demo#ab3d\n"))).toEqual(["demo#ab3d"]);
  expect(await check("edit", sloppy("*** Insert After\n*** Update File: /tmp/x\n// demo#ab3d\n"))).toEqual(["demo#ab3d"]);
  expect(await check("edit", sloppy("*** Replace\n*** Add File: /tmp/x\n*** Delete File: /tmp/y\n// demo#ab3d\n"))).toEqual(["demo#ab3d"]);
  // Hashline rows are the only headers there; sloppy-looking rows are text.
  expect(await check("edit", { input: "[src/s.ts#1a2b]\nPUT 1:\n+plain\n *** Find\n*** Edit File: /tmp/x\n+// demo#ab3d" })).toEqual(["demo#ab3d"]);
  expect(await check("edit", { input: "[src/s.ts#1a2b]\n *** Find\nPUT 1:\n+// demo#ab3d" })).toEqual(["demo#ab3d"]);
  // apply_patch headers need their colon and a word boundary.
  expect(await check("apply_patch", { input: "*** Update File: src/s.ts\n+plain\n*** Edit Files demo#ab3d\n*** Update Filed demo#k9m2" })).toEqual(["demo#ab3d", "demo#k9m2"]);
  expect(await check("apply_patch", { input: "*** Add File: /tmp/new.ts\n+demo#ab3d\n*** Delete File: src/s.ts\n*** Update File: /tmp/m.ts\n*** Move to: /tmp/n.ts\n+demo#k9m2" })).toEqual([]);
  expect(await check("apply_patch", { input: "*** Add File: src/new.ts\n+demo#ab3d" })).toEqual(["demo#ab3d"]);
});

test("the patch format is chosen as omp chooses it", async () => {
  files["src/s.ts"] = "const a = 1;\n";
  files["src/m.md"] = "# notes\n*** Find\nx\n";
  const edit = (input: string) => check("edit", { input });
  // An envelope or a BOM before the first row changes nothing (omp itself rejects a BOM before an Update File sloppy patch; flagging it is harmless).
  expect(await edit("*** Begin Patch\n[src/s.ts#1a2b]\nPUT 1.=1:\n+// demo#ab3d\n*** End Patch\n")).toEqual(["demo#ab3d"]);
  expect(await edit("\uFEFF[src/s.ts#1a2b]\nPUT 1.=1:\n+// demo#ab3d\n")).toEqual(["demo#ab3d"]);
  expect(await edit("*** Begin Patch\n\n*** Update File: src/s.ts\n*** Find\nconst a = 1;\n*** Replace\n// demo#ab3d\n*** End Patch\n")).toEqual(["demo#ab3d"]);
  expect(await edit("\uFEFF*** Update File: src/s.ts\n*** Find\nconst a = 1;\n*** Replace\n// demo#ab3d\n")).toEqual(["demo#ab3d"]);
  // An indented ` *** Find` is a context row of an apply_patch, not a sloppy action.
  const patch = "*** Begin Patch\n*** Update File: src/m.md\n@@\n *** Find\n-x\n+// demo#ab3d\n*** End Patch\n";
  expect(await check("apply_patch", { input: patch })).toEqual(["demo#ab3d"]);
  expect(await edit(patch)).toEqual(["demo#ab3d"]);
  expect(await edit("*** Begin Patch\n*** Update File: src/m.md\n@@\n *** Find\n x\n*** Add File: src/n.ts\n+// demo#ab3d\n*** End Patch\n")).toEqual(["demo#ab3d"]);
  // `*** Edit Filed` and `*** Edit Files` are text.
  expect(await edit("*** Edit File: src/s.ts\n*** Find\nconst a = 1;\n*** Replace\n*** Edit Filed demo#ab3d\n")).toEqual(["demo#ab3d"]);
  expect(await edit("*** Edit File: src/s.ts\n*** Find\nconst a = 1;\n*** Insert After\n*** Edit Files /tmp/x\n// demo#ab3d\n")).toEqual(["demo#ab3d"]);
});

test("a spaced Edit File header, indented sloppy actions after Update File, and repeated Begin Patch rows are read", async () => {
  files["src/s.ts"] = "const a = 1;\n";
  files["src/h.ts"] = "const h = 1;\n";
  const edit = (input: string) => check("edit", { input });
  expect(await edit("*** Edit File src/s.ts\n*** Find\nconst a = 1;\n*** Replace\n// demo#ab3d\n")).toEqual(["demo#ab3d"]);
  expect(await edit("*** Edit File\t/tmp/o.ts\n*** Find\nx\n*** Replace\n// demo#ab3d\n")).toEqual([]);
  // Indentation does not decide an Update File patch: a trimmed action row and no `@@` hunk does.
  files["src/h.ts"] = "const h = 1; // demo#k9m2\n";
  expect(await edit("*** Update File: src/h.ts\n *** Find\nconst h = 1;\n *** Replace\nconst h = 2;\n*** Edit File: src/t.ts\n *** Find\nconst t = 1;\n *** Replace\n// demo#k9m2\n")).toEqual(["demo#k9m2"]);
  // With an `@@` hunk it is apply_patch: the ` *** Find` row is context, and the Add File row names an outside target.
  files["src/m.md"] = "x\n";
  expect(await edit("*** Begin Patch\n*** Update File: src/m.md\n@@\n *** Find\n x\n+y\n*** Add File: /tmp/n.ts\n+// demo#ab3d\n*** End Patch\n")).toEqual([]);
  expect(await edit("*** Begin Patch\n*** Begin Patch\n[src/s.ts#1a2b]\nPUT 1.=1:\n+// demo#ab3d\n")).toEqual(["demo#ab3d"]);
});

test("a workspace project guards qualified refs before any issue is known", async () => {
  const known = async () => new Set<string>();
  const projects = async () => ['demo'];
  expect(await ask({ tool: 'write', input: { path: 'a.ts', content: 'demo#q7x2' }, known, projects, locate, read, message: read } as any)).toEqual(['demo#q7x2']);
  expect(await ask({ tool: 'write', input: { path: 'a.ts', content: 'q7x2' }, known, projects, locate, read, message: read } as any)).toEqual([]);
});

test("a heredoc reaches the commit through a substitution in the piped command", async () => {
  const body = "Closes demo#k9m2\nEOF";
  expect(await check("bash", { command: `cat $(echo /dev/stdin) <<EOF | git commit -F -\n${body}` })).toEqual(["demo#k9m2"]);
});

test("a command substitution in a case pattern is checked", async () => {
  expect(await check("bash", { command: `case x in $(git commit -m "demo#ab3d")) ;; esac`, cwd: "/work" })).toEqual(["demo#ab3d"]);
});

test("a deeply nested command checks in linear time", async () => {
  const shapes: [string, (n: number) => string, number][] = [
    ["parens", n => "(".repeat(n) + ")".repeat(n), 25_000],
    ["groups", n => "(git commit -m x; ".repeat(n) + ")".repeat(n), 5_000],
  ];
  // A fifth of the sizes: growth() already times 8 calls at n against one at 8n. Injecting n^2/50 extra steps (a 1 ns loop, n the input's
  // length in characters) reads 1.65 to 1.77 there against 1.09 to 1.20 for the real code, and heavier rescans read about 2.
  expect(await nonLinear(shapes.map(([name, make, size]): [string, () => Promise<number>] => [name, () => growth(n => check("bash", { command: make(n) }), Math.round(size / 5))]))).toEqual([]);
}, 60_000);
