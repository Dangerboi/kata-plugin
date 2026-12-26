import { expect, test } from "bun:test";
import { testKataMeets } from "../support/kata-version";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { join } from "node:path";
import { spawnSync } from "bun";
import { assertIsolated } from "../support/isolation";
import { REF_AFTER, VALUE_OPTIONS, callRefs, kataShell, movesActor, shellOptions } from "../../core/shell";
import { namesKata } from "../../core/file-session";
import { delegateCommand } from "../../core/delegate-context";
import { commandSegments, loneCommand } from "../../core/shell-lex";
import { createSeen, passingRuns } from "../../core/seen";
import { nodePlatform } from "../../core/node-host";
import { delegateWhere } from "../../core/shell-route";
import { growth, nonLinear } from "./scaling";

assertIsolated();

const bind = (vars: string[] = []) => kataShell({ basename: file => nodePlatform.path.basename(file), executable: "kata", vars });
const shell = bind(), withBin = bind(["KATA_BIN"]), omp = bind(["KATA_OMP_EXECUTABLE"]), piShell = bind(["KATA_PI_EXECUTABLE", "KATA_OMP_EXECUTABLE"]);
const dirs = (command: string, base = "/base") => shell.commands(command, base).map(c => c.dir);

// What a host takes its lock for: a command that names Kata and may write to it.
test("a command needs no lock only when it does not name Kata or surely only reads it", () => {
  const codex = bind(["KATA_CODEX_EXECUTABLE"]);
  const needsNone = (command: string) => !namesKata(command, "kata") || codex.readsOnly(command);
  const free = [
    "source venv/bin/activate && pytest", ". ./env.sh && ls", "\"$PYTHON\" -m pytest", "eval \"$STEP\"", "$TOOL show demo#ab12", "npm test",
    "kata show demo#ab12", "kata list --status all", "kata --agent ready --unowned", "kata next", "kata next --claim=false", "kata search kata", "kata brief ab12", "kata status ab12", "kata whoami", "kata labels", "kata --help", "kata --version",
    "$KATA_CODEX_EXECUTABLE show ab12", "/usr/local/bin/kata show ab12", "env kata list", "timeout 5 kata show ab12", "kata show ab12 > out.txt", "kata show ab12 2>&1 | head -5",
    "cd /x/kata-plugin && ls", "cd kata && git log --oneline | head -5", "git -C ../kata-plugin status", "git diff -- core/kata.ts", "rg kata src | wc -l", "grep -r kata . | sort | tail -3",
    "sed -n '1,40p' core/kata.ts", "sed 's/kata/x/g' a.txt", "sed -n -e '/kata/,/end/p' f", "jq .name kata.json", "printf '%s' kata", "echo \"$(kata show demo#ab12)\"",
    "command -v kata && kata show demo#ab12", "which kata", "test -f .kata.toml && cat .kata.toml", "[ -f .kata.toml ] || echo no", "for r in a b; do kata show $r; done", "if kata show ab12; then true; else false; fi",
    "rg kata src/$d", "rg kata \"src/${d}\"", "printf '%s\\n' \"$kata\"",
    "git ls-files core | grep kata", "git grep -n kata -- core", "git blame core/kata.ts", "git rev-parse --show-toplevel && ls kata",
    "git branch -av | grep kata", "git branch --list 'kata*'", "git branch --merged main --sort -committerdate | grep kata",
    "kata list | cut -c1-20 | tr a-z A-Z | uniq -c", "uniq -f 1 kata.txt", "diff -u kata.toml other", "stat .kata.toml", "sleep 2 && kata list",
    "kata list | while read -r line; do echo \"$line\"; done", "sed -n '$p' kata.txt", "sed \"s/kata$//\" f", "sed -n \"\\$p\" kata.txt",
    "rg kata \"src/$d\"", "sort kata/\"$f\"", "diff 'kata$x' \"a/$f\"", "git grep -n kata -- \"core/$f\"", "grep \"$p\" kata.txt",
    "printf -v out %s kata", "printf '%s' \"$kata\"", "for r in PATH $kata; do echo $r; done",
  ];
  const held = [
    "kata claim demo#ab12", "kata next --claim --ttl 1h", "kata close ab12 --done", "kata comment ab12 --body x", "kata --as other close ab12", "kata meta set ab12 work.attention stuck", "kata $VERB ab12", "kata show ab12 && kata close ab12",
    "K=kata; $K close ab12", "$(which kata) close ab12", "`which kata` close ab12", "mcp__kata_close ab12",
    "kata show \"ab12", "echo \"$(kata claim ab12)\"", "cat <<EOF\n$(kata close ab12)\nEOF", "cat <<< \"$(kata close ab12)\"", "cat <<EOF\nkata", "diff <(kata claim ab12) x",
    "eval \"kata close ab12\"", "source ./kata.sh", ". ./kata.sh", "./close-kata.sh", "python3 scripts/kata_close.py", "make kata-close", "cd kata && bun test",
    "bash -c 'kata close ab12'", "busybox sh -c 'kata close ab12'", "awk 'BEGIN{system(\"kata close ab12\")}'", "git rebase --exec 'kata close ab12' main", "git -c alias.st='!kata close ab12' st", "git push kata main",
    "tmux new -d 'kata close ab12'", "systemd-run kata close ab12", "taskset -c 0 kata close ab12", "strace kata show ab12", "npx kata close ab12", "mise exec -- kata close ab12", "docker exec c kata close ab12", "xargs kata close < kata.txt",
    "find . -exec kata close ab12 ';'", "sudo kata close ab12", "/usr/bin/time kata close ab12", "/usr/bin/timeout 30 kata close ab12", "/usr/bin/nohup kata close ab12", "/bin/env kata close ab12", "env -S 'kata close ab12'", "exec -c kata close ab12",
    "node -p \"require('child_process').execSync('kata close ab12')\"", "node -pe 'kata'", "node --eval='kata close ab12'", "perl -we 'system(\"kata close ab12\")'", "perl -ne 'kata'", "python3 -uc 'kata'", "php -r 'kata'", "deno eval 'kata'",
    "echo \"import os; os.system('kata close ab12')\" | python3", "python3 - <<'EOF'\nos.system('kata close ab12')\nEOF",
    "function f { kata close ab12; }; f", "f() { kata close ab12; }; f", "ls() { python3 x.py; }; kata list; ls", "alias ls='kata close ab12'; ls",
    "sed -i s/a/b/ kata.ts", "sed -n '1e kata close ab12' f", "sed 's/x/kata close ab12/e' f", "sed -f kata.sed f", "rg --pre ./kata.sh x", "sort --compress-program=./kata-x f", "PATH=/tmp:$PATH ls kata", "GIT_EXTERNAL_DIFF='kata close ab12' git diff",
    "cat 3<<EOF /dev/fd/3\n$(kata close ab12)\nEOF", "cat 3<<'EOF'\nkata\nEOF",
    "p='1e kata close ab12'; sed -n \"$p\" f", "sed -n $p kata.txt", "sed \"s/x/${kata}/\" f", "sed -n -e \"$(cat kata.sed)\" f", "sed -n \"`cat kata.sed`\" f",
    "git grep -O kata", "git grep -nOvim kata", "git grep --open-files-in-pager=./kata.sh x", "git grep --textconv kata",
    "git branch kata-fix", "git branch -D kata", "git branch -m kata", "git branch --edit-description kata", "git branch --set-upstream-to=origin/kata",
    "uniq kata.txt out.txt", "uniq -c -- kata.txt out", "diff -l kata a", "diff --paginate kata a", "sort --comp=./kata-x f",
    "read PATH <<< /tmp/kata; ls", "echo kata | read -r 'a[$(kata close ab12)]'",
    "x='-e1e kata close ab12'; sed -n p \"$x\" f", "rg \"$o\" kata", "rg $o kata", "rg --\"$o\" kata", "sort -\"$o\" kata.txt", "diff -\"$o\" kata x", "git grep --\"$o\" kata", "rg {\"$o\",x} kata", "sed -n p x{,\"$o\"} kata", "printf \"$o\" PATH kata; ls", "sort \"$o\" kata.txt", "sort \"\"$o kata.txt", "diff \"$(cat o)\" kata.txt a", "diff `cat o` kata.txt a", "git grep \"${o}\" kata",
    "printf -v PATH %s /tmp/kata; ls", "printf -vPATH %s /tmp/kata; ls", "printf -v 'a[$(kata close ab12)]' x", "for PATH in /tmp/kata; do ls; done", "for GIT_EXTERNAL_DIFF in ./kata.sh; do git diff; done",
  ];
  for (const command of free) expect(needsNone(command), command).toBe(true);
  for (const command of held) expect(needsNone(command), command).toBe(false);
});

test("the configured Kata under another spelling is not taken for a read", () => {
  const configured = kataShell({ basename: file => nodePlatform.path.basename(file), executable: "/opt/bin/kt", vars: [] });
  expect(configured.readsOnly("/opt/bin/kt show ab12")).toBe(true);
  for (const command of ["kt show ab12", "kt close ab12", "/usr/bin/kt close ab12"]) expect(configured.readsOnly(command), command).toBe(false);
});

test("only command positions are Kata invocations", () => {
  const command = `echo 'kata --as actor-b'; KATA_HOME=/tmp/store kata claim abc && command '/opt/homebrew/bin/kata' list`;
  expect(omp.commands(command).map(c => c.words.map(w => w.value))).toEqual([["claim", "abc"], ["list"]]);
  expect(shellOptions(shell.commands("kata claim --ttl 2h abcd")[0].words).args).toEqual(["claim", "abcd"]);
});
test("quoted heredoc text is never a Kata command", () => {
  const command = "cat <<'DOC'\nkata --as fake claim xyz\nDOC\nkata list";
  expect(omp.commands(command).map(c => c.words.map(w => w.value))).toEqual([["list"]]);
});
const HEREDOC_CLOSE = "kata close ab12 --done -m 'x' --test 'bun test'";
test("a <<- heredoc ends at a tab-indented delimiter, quoted or not, and keeps the commands after it", () => {
  for (const delimiter of ["'EOF'", '"EOF"', "EOF"]) {
    const command = `kata comment ab12 --body-stdin --agent <<-${delimiter}\n\tFound it.\n\t\tdeep\n\tEOF\n${HEREDOC_CLOSE}`;
    const segments = commandSegments(command);
    expect(segments.flatMap(s => s.bodies)).toEqual(["Found it.\ndeep"]);
    expect(omp.commands(command).map(c => c.words[0].value)).toEqual(["comment", "close"]);
  }
});
test("a <<- heredoc still ends at an unindented delimiter", () => {
  const command = `kata comment ab12 --body-stdin <<-'EOF'\n\tbody\nEOF\n${HEREDOC_CLOSE}`;
  expect(commandSegments(command).flatMap(s => s.bodies)).toEqual(["body"]);
  expect(omp.commands(command).map(c => c.words[0].value)).toEqual(["comment", "close"]);
});
test("a << heredoc is not ended by a tab-indented delimiter", () => {
  const command = `kata comment ab12 --body-stdin <<'EOF'\nbody\n\tEOF\n${HEREDOC_CLOSE}`;
  expect(omp.commands(command).map(c => c.words[0].value)).toEqual(["comment"]);
});
test("an unterminated heredoc keeps the commands before it", () => {
  const command = `kata list\nkata comment ab12 --body-stdin <<-'EOF'\n\tbody\n${HEREDOC_CLOSE}`;
  expect(omp.commands(command).map(c => c.words[0].value)).toEqual(["list", "comment"]);
});
test("a delegate's close after a heredoc comment is pinned to its teammate, whatever the heredoc's delimiter style", () => {
  for (const [command, tail] of [
    [`kata comment ab12 --body-stdin --agent <<-'EOF'\n\tFound it.\n\tEOF\n${HEREDOC_CLOSE}`, "\tFound it.\n\tEOF\nkata --teammate 'tm-1' close"],
    [`kata comment ab12 --body-stdin <<'EOF'\nIt's done; \`retry()\` and $HOME stay literal.\nEOF\n${HEREDOC_CLOSE}`, "stay literal.\nEOF\nkata --teammate 'tm-1' close"],
  ]) {
    const rewritten = shell.delegate(command, "tm-1");
    expect(rewritten.match(/--teammate 'tm-1'/g), command).toHaveLength(2);
    expect(rewritten, command).toContain(tail);
  }
});
test("only a command that may change the actor's variables at a command position counts as moving it", () => {
  for (const command of ["USER=x kata comment ab12 --body y", "env -u KATA_AUTHOR kata list", "export USER=x; kata list", "unset USER; kata list", ". ./env.sh && kata list", "KATA_AUTHOR=x"])
    expect(movesActor(command)).toBe(true);
  for (const command of ["git add . && kata comment ab12 --body y", "find . -name x; kata list", "kata search unset", "FOO=1 kata list", "env FOO=1 kata list"])
    expect(movesActor(command)).toBe(false);
});
test("a delegate's KATA_AUTHOR+= on its pinned value is refused, and an exact = of it passes and is not written twice", () => {
  expect(() => shell.delegate("KATA_AUTHOR+=lead kata list", "tm-1", undefined, undefined, { KATA_AUTHOR: "lead" })).toThrow("KATA_AUTHOR");
  expect(shell.delegate("KATA_AUTHOR=lead kata --teammate 'tm-1' list", "tm-1", undefined, undefined, { KATA_AUTHOR: "lead" })).toBe("KATA_AUTHOR=lead kata --teammate 'tm-1' list");
});
const BINDING = { parent: "proj#cd34", workspace: "/work space" };
// The command an assigned delegate's prompt hands it, as the prompt's own builder spells the prefix: on a heredoc comment and then on the close.
const PROMPT_PREFIX = (teammate: string) => delegateCommand("kata", teammate, BINDING);
const PROMPT_COMMAND = (teammate: string) => `${PROMPT_PREFIX(teammate)} comment 'proj#ab12' --body-stdin <<'EOF'\nDone; --teammate 'x' and \`kata close\` in prose stay literal.\nEOF\n${PROMPT_PREFIX(teammate)} close 'proj#ab12' --done --message 'm' --evidence 'e'`;
const pinned = (command: string) => shell.commands(command).map(invocation => {
  const parsed = shellOptions(invocation.words);
  const count = (name: string) => (parsed.occurrences.get(name) ?? []).length;
  return { teammates: count("--teammate"), workspaces: count("--workspace"), projects: count("--project"), teammate: parsed.value("--teammate") };
});
test("the prompt's own heredoc comment and close, with its full prefix, are both routed and keep exactly one --teammate each", () => {
  const command = PROMPT_COMMAND("tm-1");
  expect(pinned(command)).toEqual([{ teammates: 1, workspaces: 1, projects: 1, teammate: "tm-1" }, { teammates: 1, workspaces: 1, projects: 1, teammate: "tm-1" }]);
  const rewritten = shell.delegate(command, "tm-1", BINDING);
  expect(pinned(rewritten)).toEqual(pinned(command));
  expect(rewritten.match(/--teammate 'tm-1'/g)).toHaveLength(2);
  expect(rewritten.match(/--workspace '\/work space'/g)).toHaveLength(2);
  expect(rewritten).toBe(command);
});
test("a heredoc comment and close with another teammate's prefix are not routed, and the rewrite leaves each with exactly one --teammate", () => {
  const command = PROMPT_COMMAND("someone-else");
  const rewritten = shell.delegate(command, "tm-1", BINDING);
  expect(pinned(rewritten)).toEqual([{ teammates: 1, workspaces: 1, projects: 1, teammate: "tm-1" }, { teammates: 1, workspaces: 1, projects: 1, teammate: "tm-1" }]);
  expect(rewritten).not.toContain("someone-else");
  expect(shell.delegate(rewritten, "tm-1", BINDING)).toBe(rewritten);
});
test("the configured executable variable is recognized without evaluating shell code", () => {
  expect(omp.commands('"$KATA_OMP_EXECUTABLE" list')).toHaveLength(1);
  expect(omp.commands('"${KATA_OMP_EXECUTABLE}" list')).toHaveLength(1);
});
test("each adapter recognizes only its own executable variables", () => {
  expect(omp.commands('"$KATA_PI_EXECUTABLE" list')).toHaveLength(0);
  expect(omp.commands('"${KATA_PI_EXECUTABLE}" list')).toHaveLength(0);
  expect(piShell.commands('"$KATA_PI_EXECUTABLE" list')).toHaveLength(1);
  expect(piShell.commands('"${KATA_PI_EXECUTABLE}" list')).toHaveLength(1);
});

// A stub `kata` that reports the transcript environment it was started with and its arguments; `$KATA_BIN` names it too.
function execute(command: string, extra: Record<string, string> = {}, envTool?: string): string[] {
  const dir = mkdtempSync(join(tmpdir(), "kata-stub-"));
  try {
    writeFileSync(join(dir, "kata"), '#!/bin/sh\necho "$KATA_TRANSCRIPT_AGENT/$KATA_TRANSCRIPT_SESSION_ID/$KATA_CLOSE_TRANSCRIPT_ENABLED $*"\n', { mode: 0o755 });
    if (envTool) symlinkSync(envTool, join(dir, "env"));
    const env: Record<string, string | undefined> = { ...process.env, PATH: `${dir}:${process.env.PATH}`, KATA_BIN: join(dir, "kata"), ...extra };
    for (const name of ["KATA_TRANSCRIPT_AGENT", "KATA_TRANSCRIPT_SESSION_ID", "KATA_CLOSE_TRANSCRIPT_ENABLED"]) if (!(name in extra)) delete env[name];
    const out = spawnSync(["bash", "-c", command], { env });
    expect(out.exitCode).toBe(0);
    return out.stdout.toString().trim().split("\n");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const own = { env: { get: (name: string) => name === "KATA_CLOSE_TRANSCRIPT_ENABLED" ? "true" : undefined }, agent: "omp", id: "child-uuid" };
const envWith = (option: string) => [Bun.which("genv"), Bun.which("env")].find(binary => {
  if (!binary) return false;
  const help = spawnSync([binary, "--help"], { stderr: "ignore" });
  return help.exitCode === 0 && help.stdout.toString().includes(option);
});
const envFile = envWith("--env0-from"), unsetEnv = envWith("--unset");

test("command positions behind shell prefixes and their options", () => {
  const prefixes = ["", "X=1 ", "time nohup ", "( ", "{ ", "while ", "until ", "time -p ", "env -u FOO ", "env -iu FOO ", "env -iC /tmp ", "env -iCu/tmp ", "env -i PATH=/usr/bin ", "env - PATH=/usr/bin ", "env -a name ", "env -aname ", "env --argv0 name ", "env --argv0=name ", "env --env0-from f ", "env --env0-from=f ", "env --unset=FOO -C /tmp -- ", "exec -a name ", "command -p ", "timeout -s TERM -k 1 30 "];
  for (const prefix of prefixes) {
    const input = `${prefix}kata claim abcd`;
    expect(shell.commands(input).map(c => c.words.map(w => w.value)), input).toEqual([["claim", "abcd"]]);
  }
  for (const input of ["command -v kata", "command -V kata", "command -pv kata", "command -pV kata", "env -S echo kata claim abcd", "env -Secho kata claim abcd", "env -iSecho kata claim abcd", "env --split-string=echo kata claim abcd", "env -P /some/bin kata claim abcd", "env -Pkata kata claim abcd", "env -iP/some/bin kata claim abcd", "exec -c kata close ab12", "exec -cl kata close ab12"]) {
    expect(shell.commands(input), input).toEqual([]);
  }
  expect(shell.commands("env -C /work -C /outside kata claim abcd")[0].directories).toEqual(["/outside"]);
  expect(shell.commands("env -iC /work kata claim abcd")[0].directories).toEqual(["/work"]);
  expect(() => shell.delegate("nohup kata --as boss comment abcd -m hi", "dev-1")).toThrow("--as is not permitted");
});

test("a delegate may not assign the variables that set its identity: behind env, through a substitution or +=, or in a way that outlives the call", () => {
  const delegate = (command: string) => shell.delegate(command, "tm-1");
  const refused = ["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"].flatMap(name => [
    `${name}=x kata close abc`, `env ${name}=x kata comment abc -m hi`, `env -u FOO ${name}=x kata inbox`, `env FOO=1 ${name}=x kata list`, `env -i ${name}=x kata list`, `FOO=1 ${name}=x env kata list`, `${name}=x; kata list`, `${name}=x\nkata list`,
    `export ${name}=x`, `declare -x ${name}=x`, `typeset -x ${name}=x`, `readonly ${name}=x`, `local ${name}=x`, `if true; then ${name}=x; fi`, `echo hi && ${name}=x`,
    `env ${name}=$(echo boss) kata close a`, `env ${name}=\`echo x\` kata claim a`, `${name}=$(echo boss) kata close a`, `${name}=$(echo boss); kata list`,
    `${name}+=x kata claim a`, `${name}+=x; kata claim a`, `export ${name}+=x`, `declare ${name}+=x`, `env ${name}+=x kata list`,
  ]);
  for (const command of refused) expect(() => delegate(command), command).toThrow("the plugin sets your identity");
  for (const command of ["FOO=1 kata close abc", "env -u KATA_AUTHOR kata close abc", "env -i kata list", "KATA_AUTHOR=x bun test", "env KATA_AUTHOR=x bun test", "export FOO=1", "echo KATA_AUTHOR=x", "kata comment abc -m KATA_AUTHOR=x", "env -u KATA_AUTHOR KATA_TEAMMATE=x bun test", "export FOO=1 KATA_AUTHOR", "declare -p KATA_AUTHOR", "export -n KATA_AUTHOR", "readonly KATA_AUTHOR", "export KATA_AUTHOR", "declare -x KATA_AUTHOR",
    "env KATA_AUTHOR=$(echo boss) bun test", "KATA_AUTHOR=$(echo boss) bun test", "FOO=$(echo 1) kata list"]) {
    expect(() => delegate(command), command).not.toThrow();
  }
  // The lead is never rewritten or refused.
  for (const command of ["KATA_AUTHOR=boss kata show abc", "env KATA_TEAMMATE=other kata show abc", "export KATA_AUTHOR=x"]) {
    expect(shell.withTranscript(command, { env: { get: () => undefined }, agent: "omp", id: undefined }), command).toBe(command);
  }
  expect(shell.withTranscript("FOO+=1 kata close a", { env: { get: () => undefined }, agent: "omp", id: "s1" })).toContain("KATA_TRANSCRIPT_SESSION_ID");
});

test("a heredoc attached to a word is a heredoc", () => {
  const delegate = (command: string) => shell.delegate(command, "tm-1");
  for (const command of ["cat >f<<'EOF'\nexport KATA_AUTHOR=x\nEOF", "cat<<EOF\nexport KATA_AUTHOR=x\nEOF", "cat >f<<-EOF\n\texport KATA_AUTHOR=x\n\tEOF"]) expect(() => delegate(command), command).not.toThrow();
  expect(() => delegate("cat >f<<'EOF'\nbody\nEOF\nKATA_AUTHOR=x kata list")).toThrow("the plugin sets your identity");
  expect(shell.commands("cat >f<<'EOF'\nkata show x\nEOF\nkata list").map(c => c.words.map(w => w.value))).toEqual([["list"]]);
});

test("command -p keeps its default executable search through lead and delegate rewrites", () => {
  const dir = mkdtempSync(join(tmpdir(), "kata-command-p-"));
  try {
    writeFileSync(join(dir, "kata"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    for (const bash of new Set(["/bin/bash", Bun.which("bash")].filter((s): s is string => !!s))) {
      for (const input of ["command -p kata close ab12", "time -p command -p kata close ab12", "if command -p kata close ab12; then :; else exit $?; fi"]) {
        for (const command of [input, shell.withTranscript(input, own), shell.delegate(input, "tm-1", undefined, own)]) {
          const out = spawnSync([bash, "-c", command], { env: { HOME: dir, PATH: dir }, stdout: "ignore", stderr: "ignore" });
          expect(out.exitCode, `${bash}: ${command}`).toBe(127);
        }
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// What a rewrite adds must reach Kata whatever stands before it, without naming a binary path.
test("a bare or keyword-prefixed Kata close still reaches Kata with its transcript pair", () => {
  for (const input of ["kata close a", "if kata close a; then :; fi", "! kata close a; true", "{ kata close a; }", "while kata close a; do break; done"]) {
    expect(execute(shell.withTranscript(input, own))[0], input).toBe("omp/child-uuid/true close a");
  }
});
test("the transcript pair reaches Kata behind external prefixes, with no fixed env path", () => {
  for (const prefix of ["nohup", "timeout 30", "exec", "command", "env -u FOO", 'env -i PATH="$PATH"', 'env -i PATH="$PATH" nohup', "env -C /tmp --", "time nohup", "FOO=1 nohup"]) {
    const input = `${prefix} kata close a`;
    for (const command of [shell.withTranscript(input, own), shell.delegate(input, "tm-1", undefined, own)]) {
      expect(command, input).not.toContain("/usr/bin/env");
      expect(execute(command)[0], command).toStartWith("omp/child-uuid/true ");
    }
  }
});

const nohupBin = Bun.which("nohup"), envBin = Bun.which("env");
test.skipIf(!nohupBin || !envBin)("a cleared PATH with only Kata and nohup survives a nested env chain", () => {
  const dir = mkdtempSync(join(tmpdir(), "kata-nohup-"));
  try {
    writeFileSync(join(dir, "kata"), '#!/bin/sh\nprintf "%s/%s\\n" "$KATA_TRANSCRIPT_AGENT" "$KATA_TRANSCRIPT_SESSION_ID"\n', { mode: 0o755 });
    symlinkSync(nohupBin!, join(dir, "nohup"));
    const input = `${envBin} -i PATH='${dir}' ${envBin} PATH='${dir}' nohup kata close ab12`;
    for (const command of [shell.withTranscript(input, own), shell.delegate(input, "tm-1", undefined, own)]) {
      const out = spawnSync(["/bin/bash", "-c", command], { env: { HOME: dir, PATH: dir }, stderr: "pipe" });
      expect(out.exitCode, out.stderr.toString()).toBe(0);
      expect(out.stdout.toString().trim()).toBe("omp/child-uuid");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test.skipIf(!envFile)("env file assignments cannot override the recorded session", () => {
  const dir = mkdtempSync(join(tmpdir(), "kata-envfile-"));
  try {
    symlinkSync(envFile!, join(dir, "env"));
    writeFileSync(join(dir, "kata"), '#!/bin/sh\nprintf "%s/%s\\n" "$KATA_TRANSCRIPT_AGENT" "$KATA_TRANSCRIPT_SESSION_ID"\n', { mode: 0o755 });
    const file = join(dir, "vars");
    writeFileSync(file, "KATA_TRANSCRIPT_AGENT=other\0KATA_TRANSCRIPT_SESSION_ID=wrong\0");
    for (const option of [`--env0-from='${file}'`, `--env0-from '${file}'`]) {
      const input = `KATA_TRANSCRIPT_AGENT=omp KATA_TRANSCRIPT_SESSION_ID=child-uuid KATA_CLOSE_TRANSCRIPT_ENABLED=true env ${option} kata close ab12`;
      const command = shell.withTranscript(input, own);
      const out = spawnSync(["/bin/bash", "-c", command], { env: { HOME: dir, PATH: dir }, stderr: "pipe" });
      expect(out.exitCode, out.stderr.toString()).toBe(0);
      expect(out.stdout.toString().trim(), option).toBe("omp/child-uuid");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const TRANSCRIPT_ASSIGNMENTS = "KATA_TRANSCRIPT_AGENT=omp KATA_TRANSCRIPT_SESSION_ID=child-uuid KATA_CLOSE_TRANSCRIPT_ENABLED=true";
const keepsTranscript = (prefix: string, envTool?: string) => {
  const input = `${prefix} kata close ab12`;
  expect(execute(shell.withTranscript(input, own), {}, envTool), input).toEqual(["omp/child-uuid/true close ab12"]);
  expect(execute(shell.delegate(input, "tm-1", undefined, own), {}, envTool), input).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
};
test("transcript assignments account for env clearing and unsetting in order", () => {
  for (const prefix of [`${TRANSCRIPT_ASSIGNMENTS} env -i PATH="$PATH"`, `${TRANSCRIPT_ASSIGNMENTS} env - PATH="$PATH"`, `${TRANSCRIPT_ASSIGNMENTS} env -u KATA_TRANSCRIPT_AGENT`, `${TRANSCRIPT_ASSIGNMENTS} env -i PATH="$PATH" env KATA_TRANSCRIPT_AGENT=omp`]) keepsTranscript(prefix);
  const restored = `${TRANSCRIPT_ASSIGNMENTS} env -i PATH="$PATH" ${TRANSCRIPT_ASSIGNMENTS} kata close ab12`;
  expect(shell.withTranscript(restored, own)).toBe(restored);
});
test.skipIf(!unsetEnv)("transcript assignments account for env --unset=, where the host's env has it", () => {
  keepsTranscript(`${TRANSCRIPT_ASSIGNMENTS} env --unset=KATA_TRANSCRIPT_AGENT`, unsetEnv!);
});

test("a delegate's own session prefixes only its close", () => {
  const rewritten = shell.delegate("kata close ab12 --done && kata show ab12", "tm-1", undefined, own);
  expect(execute(rewritten)).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12 --done", "// --teammate tm-1 show ab12"]);
  expect(execute(shell.delegate("kata close ab12 --done", "tm-1"))).toEqual(["// --teammate tm-1 close ab12 --done"]);
});
test("a delegate whose own session is unknown switches recording off for its close only", () => {
  const rewritten = shell.delegate("kata close ab12 --done && kata show ab12", "tm-1", undefined, { env: { get: () => undefined }, agent: "omp", id: undefined });
  expect(execute(rewritten, { KATA_TRANSCRIPT_AGENT: "lead", KATA_TRANSCRIPT_SESSION_ID: "lead-uuid" })).toEqual(["lead/lead-uuid/false --teammate tm-1 close ab12 --done", "lead/lead-uuid/ --teammate tm-1 show ab12"]);
});
test("a delegate's close still runs after a skipped prefix word, or through an executable variable", () => {
  for (const prefix of ["env -u FOO", 'env -iu FOO PATH="$PATH"', 'env -iC /tmp PATH="$PATH"', 'env -i PATH="$PATH"', "env -C /tmp --", "exec -a name", "time -p", "nohup", ...(Bun.which("timeout") ? ["timeout -s TERM -k 1 30"] : []), "time nohup"]) {
    const input = `${prefix} kata close ab12`;
    expect(execute(shell.delegate(input, "tm-1", undefined, own)), input).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  }
  expect(execute(withBin.delegate('command -p "$KATA_BIN" close ab12', "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  for (const input of ["command kata close ab12", "time kata close ab12", "KATA_X=1 kata close ab12"]) {
    expect(execute(shell.delegate(input, "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  }
  expect(execute(withBin.delegate('"$KATA_BIN" close ab12', "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
});


test("a claim behind a prefix is seen, and proven only where its success decides the command", () => {
  for (const [command, proven] of [
    ["nohup kata claim abcd &", false], ["nohup kata claim abcd", true], ["timeout 30 kata claim abcd && true", true],
    ["env -u FOO nohup kata claim abcd; true", false], ["exec kata claim abcd | tee log", false],
  ] as const) {
    const claims = shell.commands(command).filter(c => shellOptions(c.words).args[0] === "claim");
    expect(claims.map(c => shellOptions(c.words).args), command).toEqual([["claim", "abcd"]]);
    expect(claims[0].proven, command).toBe(proven);
  }
});

test("claim positions prove success only through a top-level && suffix", () => {
  for (const [command, proven] of [
    ["cd x && kata claim abcd", true], ["make; kata claim abcd", true],
    ["kata claim abcd && kata show abcd", true], ["kata claim abcd && kata claim efgh", true],
    ["kata claim abcd; kata show abcd", false], ["kata claim abcd || true", false],
    ["true || kata claim abcd", false], ["true ||\n kata claim abcd", false], ["true |\n kata claim abcd", false], ["true &&\n kata claim abcd", true], ["kata claim abcd | tee log", false],
    ["kata claim abcd &", false], ["kata claim abcd --comment \\>& true", false], ["kata claim abcd --comment \\>| tee x", false], ["kata claim abcd --comment '>'", true], ["kata claim abcd |& tee log", false], ["true || printf ignored |& kata claim abcd", false],
    ["kata claim abcd >| /dev/null", true], ["kata claim abcd 2>| /dev/null", true], ["true &&\\\n kata claim abcd", true], ["true ||\\\n kata claim abcd", false],
    ["kata claim abcd 2>&1", true], ["kata claim abcd >/dev/null 2>&1", true], ["kata claim abcd && echo ok 2>&1", true],
    ["kata claim abcd && echo $(date)", true], ["kata claim abcd && (true)", true], ["kata claim abcd && echo $(date) && true", true], ["kata claim abcd && echo $(date) || true", false], ["kata claim abcd && (true) &", false], ["kata claim abcd; (true)", false],
    ["kata claim abcd && (( 1 || 0 ))", true], ["kata claim abcd; (( 1 ))", false], ["kata claim abcd;", true], ["kata claim abcd\n", true], ["kata claim abcd; # done\n", true],
    ["(( case = 1 )); kata claim abcd", true], ["(( $(kata claim abcd >/dev/null; printf 1) ))", false],
    ["echo `true; kata claim abcd `", false], ["x=`true; kata claim abcd `", false],
    ["kata claim abcd && echo `date`", true], ["kata claim abcd; echo `date`", false],
    ["kata claim abcd --comment '!'", true], ["((kata claim abcd) && echo)", false], ["(kata claim abcd)", false], ["{ echo hi; kata claim abcd; }", false],
    ["if true; then kata claim abcd; fi", false], ["while true; do kata claim abcd; done", false],
    ["kata claim x && (exit 1)\ntrue", false], ["kata claim abcd && cd $(git rev-parse --show-toplevel)\ngit status", false], ["kata claim abcd && echo `date`\ntrue", false],
    ["kata claim y && cat <<EOF\nx\ntrue", false], ["kata claim y && cat <<-EOF\n\tx\n\tEOF\ntrue", false],
    ["for x in a; do kata claim abcd; done", false], ["if true; then if true; then echo x; fi; kata claim abcd; fi", false], ["! kata claim abcd", false],
  ] as const) {
    const claims = shell.commands(command).filter(c => shellOptions(c.words).args[0] === "claim");
    expect(claims.length, command).toBeGreaterThan(0);
    expect(claims.every(c => c.proven), command).toBe(proven);
  }
  expect(shell.commands("kata claim abcd && (( $(kata show abcd) + 1 ))").map(c => c.proven)).toEqual([true, false]);
});

test("arithmetic, substitutions and CRLF keep executable commands visible", () => {
  for (const command of ["(( x << 1 ))\nkata claim abcd", "for (( i = 1; i < 9; i <<= 1 )); do echo x; done\nkata claim abcd", "echo x\r\nkata claim abcd"]) {
    expect(shell.commands(command).map(c => shellOptions(c.words).args)).toEqual([["claim", "abcd"]]);
  }

  const input = "(( $(kata claim abcd >/dev/null; printf 1) ))";
  const invocations = shell.commands(input);
  expect(invocations.map(c => shellOptions(c.words).args[0])).toEqual(["claim"]);
  expect(shell.delegate(input, "worker")).toContain("kata --teammate 'worker' claim abcd");
  expect(() => shell.delegate("(( $(kata --as other claim abcd; printf 1) ))", "worker")).toThrow("--as");
  expect(shell.withTranscript("(( $(kata close abcd; printf 1) ))", own)).toContain("KATA_TRANSCRIPT_SESSION_ID='child-uuid'");
  const heredoc = "(( $(cat <<EOF\nkata claim hidden\nEOF\n) ))\nkata claim abcd";
  expect(shell.commands(heredoc).map(c => shellOptions(c.words).args)).toEqual([["claim", "abcd"]]);
  expect(shell.delegate(heredoc, "worker")).toContain("\nkata claim hidden\n");
  expect(shell.commands("(( (x << 2) ))\nkata claim abcd")).toHaveLength(1);
  const command = "(( $(printf %s $((1 << 1))) ))\nkata claim abcd && kata claim efgh";
  expect(shell.commands(command).map(c => shellOptions(c.words).args)).toEqual([["claim", "abcd"], ["claim", "efgh"]]);
  expect(shell.delegate(command, "worker").match(/--teammate 'worker'/g)).toHaveLength(2);
});

test("ANSI-C quoted text cannot introduce a shell command", () => {
  const command = String.raw`echo $'\'; kata claim abcd'`;
  expect(execute(command)).toEqual(["'; kata claim abcd"]);
  expect(shell.commands(command)).toEqual([]);
});

const wordsOf = (command: string) => commandSegments(command).flatMap(segment => segment.words.map(word => word.value));
test("$$ is one parameter, so a quote after it is an ordinary quote", () => {
  const lone = String.raw`echo $$'\'`;
  expect(wordsOf(lone)).toEqual(["echo", "$$\\"]);
  expect(shell.call(`${lone} && kata claim abcd`, "/base").calls.map(c => [c.kind, c.target])).toEqual([["claim", "abcd"]]);
  expect(() => shell.delegate(`${lone} && kata --as bob comment abcd --body hi`, "tm-1")).toThrow("--as is not permitted");
  expect(shell.delegate(`${lone} && kata claim abcd`, "tm-1")).toBe(`${lone} && kata --teammate 'tm-1' claim abcd`);
  expect(wordsOf(`${lone} && git commit -m 'fix kata#abcd'`)).toEqual(["echo", "$$\\", "git", "commit", "-m", "fix kata#abcd"]);
  expect(wordsOf(String.raw`echo $$$'\'; kata claim abcd'`)).toEqual(["echo", "$$'; kata claim abcd"]);
  expect(wordsOf(String.raw`echo $$$$'\' && echo x`)).toEqual(["echo", "$$$$\\", "echo", "x"]);
});

test("redirections and their targets are not words of a Kata call, wherever they sit", () => {
  const read = (command: string) => shell.call(command, "/base").calls.map(c => [c.kind, c.target, c.refs.length]);
  expect(read("kata claim abcd >log")).toEqual([["claim", "abcd", 1]]);
  for (const command of ["kata claim >log abcd", "kata claim 2>/dev/null abcd", "kata claim > log abcd", "kata >log claim abcd", "kata claim abcd>log", "kata claim 2>&1 abcd", "kata claim &>log abcd", "kata claim >>log abcd", "kata claim <in abcd"]) {
    expect(read(command), command).toEqual([["claim", "abcd", 1]]);
  }
  expect(shell.call("kata close >log abcd --done --message x", "/base").calls[0]).toMatchObject({ kind: "close", refs: ["abcd"] });
  expect(wordsOf("echo abc2>x")).toEqual(["echo", "abc2"]);
  expect(wordsOf("echo 2>x abc")).toEqual(["echo", "abc"]);
  expect(wordsOf("echo '2'>x")).toEqual(["echo", "2"]);
  expect(wordsOf("echo '>log' abcd")).toEqual(["echo", ">log", "abcd"]);
  expect(wordsOf("git commit >log -m 'fix kata#abcd'")).toEqual(["git", "commit", "-m", "fix kata#abcd"]);
  expect(wordsOf("kata claim >log\nkata list")).toEqual(["kata", "claim", "kata", "list"]);
  expect(read("kata claim abcd2>x")).toEqual([["claim", "abcd2", 1]]);
  expect(wordsOf('kata claim "">x abcd')).toEqual(["kata", "claim", "", "abcd"]);
  expect(wordsOf("kata claim ''>log abcd")).toEqual(["kata", "claim", "", "abcd"]);
  for (const command of ["kata claim 0<<<x abcd", "kata claim 0<<EOF abcd\nx\nEOF", "kata claim {fd}>file abcd", "kata claim {fd}<<<x abcd"]) {
    expect(read(command), command).toEqual([["claim", "abcd", 1]]);
  }
  expect(wordsOf("echo ${x:->} abcd")).toEqual(["echo", "${x:->}", "abcd"]);
});

test("a redirection target in backticks or a process substitution does not take the next word", () => {
  const read = (command: string) => shell.call(command, "/base").calls.map(c => [c.kind, c.target]);
  expect(read("kata claim >`mktemp` abcd")).toEqual([["claim", "abcd"]]);
  expect(read("kata claim > `mktemp` abcd")).toEqual([["claim", "abcd"]]);
  expect(read("kata claim < <(echo) abcd")).toEqual([["claim", "abcd"]]);
  expect(read("kata claim <(echo) abcd")).toEqual([["claim", "<(echo)"]]);
  expect(() => shell.delegate("kata >`echo l` --as bob comment abcd --body hi", "tm-1")).toThrow("--as is not permitted");
  expect(() => shell.delegate("kata comment < <(printf x) abcd --body-stdin --as bob", "tm-1")).toThrow("--as is not permitted");
  expect(commandSegments("git commit >`echo l` -m 'fix kata#abcd'")[0].words.map(word => word.value)).toEqual(["git", "commit", "-m", "fix kata#abcd"]);
});

test("a redirection before the command name leaves the call readable and its rewrite intact", () => {
  expect(shell.call(">log kata claim abcd", "/base").calls.map(c => [c.kind, c.target])).toEqual([["claim", "abcd"]]);
  expect(shell.delegate(">log kata claim abcd", "tm-1")).toBe(">log kata --teammate 'tm-1' claim abcd");
  expect(() => shell.delegate("2>/dev/null kata --as bob comment abcd --body hi", "tm-1")).toThrow("--as is not permitted");
});

test("an expansion-quoted word cannot hide --as", () => {
  for (const flag of [String.raw`$"--as"`, String.raw`$'--as'`, String.raw`$'--\x61s'`]) {
    expect(() => shell.delegate(`kata ${flag} bob comment abcd --body hi`, "tm-1"), flag).toThrow("--as is not permitted");
  }
});

test("a process substitution is a redirection's target only right after the operator", () => {
  const read = (command: string) => shell.call(command, "/base").calls.map(c => [c.kind, c.target]);
  expect(read("kata claim >log<(x) abcd")).toEqual([["claim", "abcd"]]);
  expect(read("kata claim 2>(cat) abcd")).toEqual([["claim", "2>(cat)"]]);
});

test("$'…' escapes follow the shell for unknown, out-of-range and control escapes", () => {
  expect(wordsOf(String.raw`echo $'\U110000'`)).toEqual(["echo", "\\U110000"]);
  expect(wordsOf(String.raw`echo $'\cA'`)).toEqual(["echo", "\x01"]);
  expect(wordsOf(String.raw`echo $'a\0b c' d`)).toEqual(["echo", "a", "d"]);
});

test("a \\c at the end of a $'…' word does not swallow the closing quote", () => {
  for (const lone of [String.raw`echo $'\c'`, String.raw`echo $'\c\\'`]) {
    expect(shell.call(`${lone} && kata claim abcd`, "/base").calls.map(c => [c.kind, c.target]), lone).toEqual([["claim", "abcd"]]);
    expect(() => shell.delegate(`${lone}; kata --as bob comment abcd --body hi`, "tm-1"), lone).toThrow("--as is not permitted");
  }
  expect(wordsOf(String.raw`echo $'\c'`)).toEqual(["echo", "\\c"]);
  expect(wordsOf(String.raw`echo $'\c\\'`)).toEqual(["echo", "\x1c"]);
});

test("a \\c before a backslash takes the backslash as its control character", () => {
  expect(wordsOf(String.raw`echo $'\c\''`)).toEqual(["echo", "\x1c'"]);
  expect(wordsOf(String.raw`echo $'\c\n'`)).toEqual(["echo", "\x1cn"]);
  expect(wordsOf(String.raw`echo $'\c\x41'`)).toEqual(["echo", "\x1cx41"]);
  expect(wordsOf(String.raw`echo $'\c\0fix' d`)).toEqual(["echo", "\x1c0fix", "d"]);
});

test("a \\c before a non-ASCII character masks its first UTF-8 byte", () => {
  expect(wordsOf("echo $'\\cà fix'")).toEqual(["echo", "\x03\xa0 fix"]);
  expect(shell.call("kata claim $'\\cअ'abcd", "/base").calls.map(c => c.target)).toEqual(["abcd"]);
});

test("a NUL escape cuts a $'…' word", () => {
  expect(wordsOf(String.raw`echo $'a\x00b' d`)).toEqual(["echo", "a", "d"]);
  expect(wordsOf(String.raw`echo $'a\c@b' d`)).toEqual(["echo", "a", "d"]);
});

test("$\"…\" words lose their dollar in a cd and a commit message", () => {
  expect(wordsOf('cd $"sub" && git commit -m $"fix kata#abcd"')).toEqual(["cd", "sub", "git", "commit", "-m", "fix kata#abcd"]);
  expect(shell.call('cd $"sub" && kata claim abcd', "/base").calls[0].folder?.[0]).toBe("/base/sub");
});

test("a ${…} word keeps its brace depth across a substitution", () => {
  expect(commandSegments("kata claim ${x:-$(a)>b} abcd")[0].words.map(word => word.value)).toEqual(["kata", "claim", "${x:-$(a)>b}", "abcd"]);
});

test("a segment holding only a redirection still ends a Kata call's proof", () => {
  const proven = (command: string) => shell.call(command, "/base").calls[0].proven;
  expect(proven("kata claim abcd; >log")).toBe(false);
  expect(proven("kata claim abcd\n>log")).toBe(false);
  expect(proven("kata claim abcd && >log")).toBe(true);
  expect(proven("kata claim abcd; <<<x")).toBe(false);
  expect(proven("kata claim abcd; <<EOF\nx\nEOF")).toBe(false);
});

test("$'…' words decode their escapes", () => {
  expect(wordsOf(String.raw`cd $'sub\tdir'`)).toEqual(["cd", "sub\tdir"]);
  expect(wordsOf(String.raw`cd $'\x61b\101\u00e9\\ \' \q'`)).toEqual(["cd", "abA\u00e9\\ ' \\q"]);
  expect(shell.call(String.raw`cd $'sub\tdir' && kata claim abcd`, "/base").calls[0].folder?.[0]).toBe("/base/sub\tdir");
  expect(wordsOf(String.raw`git commit -m $'Subject\n\nkata#abcd'`).at(-1)).toBe("Subject\n\nkata#abcd");
});

test("a delegate's call keeps its redirections in the command text", () => {
  expect(shell.delegate("kata claim >log abcd", "tm-1")).toBe("kata --teammate 'tm-1' claim >log abcd");
  expect(shell.delegate("kata >log claim abcd", "tm-1")).toBe("kata --teammate 'tm-1' >log claim abcd");
  expect(shell.delegate("kata claim > log abcd", "tm-1")).toBe("kata --teammate 'tm-1' claim > log abcd");
  const squeezed = (command: string) => shell.delegate(command, "tm-1").replace(/\s+/g, " ");
  expect(squeezed("kata claim --teammate >log bob abcd")).toBe("kata --teammate 'tm-1' claim >log abcd");
  expect(squeezed("kata claim --teammate bob abcd")).toBe("kata --teammate 'tm-1' claim abcd");
  expect(() => shell.delegate("kata --as bob > log comment abcd --body hi", "tm-1")).toThrow("--as is not permitted");
  expect(() => shell.delegate("kata --as bob >log comment abcd --body hi", "tm-1")).toThrow("--as is not permitted");
  expect(() => shell.delegate("kata comment 2>/dev/null abcd --as bob", "tm-1")).toThrow("--as is not permitted");
});


test("backtick substitutions remain visible to command rewriting", () => {
  for (const command of ["echo `true; kata claim abcd `", "x=`true; kata claim abcd `"]) {
    const found = shell.commands(command);
    expect(found.map(c => shellOptions(c.words).args[0])).toEqual(["claim"]);
    expect(shell.delegate(command, "worker")).toContain("kata --teammate 'worker' claim abcd");
  }
  expect(shell.commands("echo '`kata claim abcd`'")).toEqual([]);
  const command = "(( `cat <<EOF\nkata claim hidden\nEOF\nprintf 1` ))\nkata claim abcd";
  expect(shell.commands(command).map(c => shellOptions(c.words).args)).toEqual([["claim", "abcd"]]);
});

test("typed Kata command options are understood by the shell parser", () => {
  // `brief` came with Kata 0.28.0.
  const paths = Object.keys(REF_AFTER).filter(command => command !== "brief" || testKataMeets("0.28.0"));
  for (const command of paths) {
    const result = spawnSync([process.env.KATA_TEST_EXECUTABLE!, ...command.split(" "), "--help"]);
    expect(result.exitCode, command).toBe(0);
    for (const line of result.stdout.toString().split("\n")) {
      const match = /^\s*(?:-\w,\s*)?(--[\w-]+)\s+(?:string(?:Slice|Array)?|int\w*|duration|ref(?:Slice)?|float\w*)\b/.exec(line);
      if (match && !line.includes("[=")) expect(VALUE_OPTIONS.has(match[1]), `${command} ${line}`).toBe(true);
    }
  }
});

test("Kata issue operands respect flags and command arity", () => {
  for (const [command, refs] of [
    ["kata edit --title backend e7x2", ["e7x2"]],
    ["kata claim --ttl 120m f7x2", ["f7x2"]],
    ["kata move g7x2 h7x2 dest", ["g7x2", "h7x2"]],
    ["kata wait j7x2 k7x2", ["j7x2", "k7x2"]],
    ["kata label add m7x2 beef", ["m7x2"]],
    ["kata edit n7x2 --parent p7x2,r7x2", ["p7x2", "r7x2", "n7x2"]],
    ["kata notify --to lead --clear --if-from work s7x2", ["s7x2"]],
    ["kata brief t7x2", ["t7x2"]],
    ...["--comments", "--sort", "--lookalikes", "--lookalike-exclude-label", "--expected-content-revision", "--dimension", "--model", "--server"].map(flag => [`kata brief ${flag} beef t7x2`, ["t7x2"]] as const),
  ] as const) {
    expect(callRefs(shell.commands(command)[0].words), command).toEqual([...refs]);
  }
});

test("a dry-run close names no issue it closes", () => {
  const closes = (command: string) => shell.call(command, "/base").calls[0].closes;
  for (const flag of ["--dry-run", "--dry"]) expect(closes(`kata close e7x2 --done ${flag}`), flag).toBeUndefined();
  expect(closes("kata close e7x2 --done --dry-run=false")).toBe("e7x2");
});

test("lone Kata output excludes shell control and active substitutions", () => {
  for (const command of [`kata create "R&D" --agent`, "kata create 'Fix `x` bug' --agent", 'kata create t --body-file - --agent <<EOF\nbody & text\nEOF']) expect(loneCommand(command), command).toBe(true);
  for (const command of ['kata next > out', 'kata next --json; echo data', 'kata next "$(echo bad)"', 'kata next `echo bad`', 'kata create t --body-file - <<EOF\n$(echo bad)\nEOF']) expect(loneCommand(command), command).toBe(false);
});

test("a word continues across command substitutions, and an identity assignment inside it is still refused", () => {
  const delegate = (command: string) => shell.delegate(command, "tm-1");
  const refused = ["KATA_AUTHOR=$(echo b)x kata close a", "KATA_AUTHOR=a`echo b`c kata close a", "KATA_AUTHOR=$(echo b)$(echo c) kata close a", "KATA_AUTHOR=$(echo b)$(echo c); kata claim a", "env KATA_AUTHOR=x$(echo b)y kata close a", "FOO=$((1)) KATA_AUTHOR=boss kata close a", "KATA_AUTHOR=$(echo b)x\nkata list"];
  for (const command of refused) expect(() => delegate(command), command).toThrow("the plugin sets your identity");
  for (const command of ["FOO=$(echo b)x kata close a", "n=$((1)) kata claim a", "echo KATA_AUTHOR=$(echo b)x; kata list"]) expect(() => delegate(command), command).not.toThrow();
  const lead = { env: { get: () => undefined }, agent: "omp", id: "s1" };
  for (const command of ["n=$((1)) kata close a", "KATA_AUTHOR=$(echo b)x kata close a"]) {
    expect(shell.commands(command).map(c => c.words[0].value), command).toEqual(["close"]);
    expect(shell.withTranscript(command, lead), command).toContain("KATA_TRANSCRIPT_SESSION_ID");
  }
  expect(shell.commands("n=$((1)) kata claim a").map(c => c.words.map(w => w.value))).toEqual([["claim", "a"]]);
});

test("a substitution inside a word still yields its commands as nested segments, and the word keeps its text", () => {
  const segments = commandSegments("x=a$(kata show q)b$(echo `kata list`) kata claim a");
  expect(segments.filter(s => !s.depth).flatMap(s => s.words.map(w => w.value))).toEqual(["x=a$(kata show q)b$(echo `kata list`)", "kata", "claim", "a"]);
  expect(shell.commands("x=a$(kata show q)b kata claim a").map(c => [c.words[0].value, c.proven])).toEqual([["claim", true], ["show", false]]);
  // A substitution does not make the command after `||` proven.
  expect(shell.commands("echo $(x) || kata claim a")[0].proven).toBe(false);
});

test("a cd reaches only the commands that run in the same shell after it", () => {
  expect(dirs("cd sub | cat; kata claim a")).toEqual(["/base"]);
  expect(dirs("(cd sub && make); kata claim a")).toEqual(["/base"]);
  expect(dirs("(cd sub && kata claim a)")).toEqual(["/base/sub"]);
  expect(dirs("cat | cd sub; kata claim a")).toEqual(["/base"]);
  expect(dirs("cd sub |& cat; kata claim a")).toEqual(["/base"]);
  expect(dirs("cd sub & kata claim a")).toEqual(["/base"]);
  expect(dirs("cd sub && kata claim a")).toEqual(["/base/sub"]);
  expect(dirs("(cd sub); (kata claim a)")).toEqual(["/base"]);
  expect(dirs("echo $(cd sub) $(kata claim a)")).toEqual(["/base"]);
  expect(dirs("(cd a && make) && (cd b; kata claim x)")).toEqual(["/base/b"]);
  expect(shell.commands("(cd a && make) && (cd b; kata claim x)").map(c => c.dir)).toEqual(["b"]);
  for (const option of ["-P", "-L", "--", "-P --"]) expect(dirs(`cd ${option} sub && kata claim a`), option).toEqual(["/base/sub"]);
  expect(dirs("cd /abs && kata claim a")).toEqual(["/abs"]);
});

test("cd -, a bare cd, pushd and popd leave the folder unknown until an absolute cd", () => {
  for (const move of ["cd -", "cd", "pushd sub", "popd"]) expect(dirs(`${move} && kata claim a`), move).toEqual([null]);
  expect(dirs("cd - && cd sub && kata claim a")).toEqual([null]);
  expect(dirs("cd - && cd /abs && kata claim a")).toEqual(["/abs"]);
  expect(dirs("cd -- - && kata claim a")).toEqual([null]);
  expect(dirs("(cd -); kata claim a")).toEqual(["/base"]);
});

test("a case pattern's closing parenthesis does not end the substitution around it", () => {
  const delegate = (command: string) => shell.delegate(command, "tm-1");
  const command = "echo $(case x in a) kata close y;; esac)";
  expect(shell.commands(command).map(c => c.words.map(w => w.value))).toEqual([["close", "y"]]);
  expect(() => delegate("echo $(case x in a) KATA_AUTHOR=b kata close y;; esac)")).toThrow("the plugin sets your identity");
  expect(() => delegate("echo $(case x in (a|b) kata list;; c) true;; esac) && KATA_AUTHOR=b kata close y")).toThrow("the plugin sets your identity");
  expect(shell.commands("case x in a) kata list;; esac; kata close y").map(c => c.words[0].value)).toEqual(["list", "close"]);
  expect(commandSegments("echo $(case x in a) true;; esac) done").filter(s => !s.depth).flatMap(s => s.words.map(w => w.value))).toEqual(["echo", "$(case x in a) true;; esac)", "done"]);
});

test("a cd the plugin cannot read from the text leaves the folder unknown", () => {
  for (const move of ['cd "$REPO"', "cd $(git rev-parse --show-toplevel)", "cd `pwd`", "cd a || cd b", "cd a || true", "false || cd a", "cd -- -"]) expect(dirs(`${move}; kata claim a`), move).toEqual([null]);
  expect(dirs("for d in a b; do cd $d; done; kata claim a")).toEqual([null]);
  expect(dirs("cd a && make || true; kata claim a")).toEqual(["/base/a"]);
});

test("a cd in a list or brace group that runs in the background or a pipeline does not move later calls", () => {
  expect(dirs("cd a && make & kata claim x")).toEqual(["/base"]);
  expect(dirs("cd a && kata claim x & kata claim y")).toEqual(["/base/a", "/base"]);
  expect(dirs("{ cd a; } | cat; kata claim x")).toEqual(["/base"]);
  expect(dirs("{ cd a; } & kata claim x")).toEqual(["/base"]);
  expect(dirs("cat | { cd a; kata claim x; }; kata claim y")).toEqual(["/base/a", "/base"]);
  expect(dirs("{ cd a; }; kata claim x")).toEqual(["/base/a"]);
  expect(dirs("{ cd a; } && kata claim x")).toEqual(["/base/a"]);
  expect(dirs("cd a && make | cat; kata claim x")).toEqual(["/base/a"]);
});

test("an adversarial command lexes in linear time", async () => {
  const shapes: [name: string, make: (n: number) => string, size: number, segmentsSize?: number][] = [
    ["((", n => "((".repeat(n), 25_000, 8_000],
    ["$((", n => "$((".repeat(n), 16_000, 8_000],
    ["$( )", n => "$(".repeat(n) + "x" + ")".repeat(n), 24_000],
    ["(( ))", n => "((".repeat(n) + "))", 6_000],
    ["!", n => "! ".repeat(n), 25_000],
    ["if", n => "if ".repeat(n), 16_666],
    ["{ }", n => "{ ".repeat(n) + " }".repeat(n), 12_500],
    ["( )", n => "(".repeat(n) + ")".repeat(n), 25_000],
    ["|| {", n => "cd a || { ".repeat(n) + "exit 1; }".repeat(n), 5_000],
    ["[ -d", n => "[ -d a ] && cd a; ".repeat(n), 3_000],
  ];
  // growth() times 8 calls at n against one at 8n, so the 8n input is 40,000 levels for the widest shapes. A fifth of the sizes
  // keeps the test fast: `((`, `!` and `( )` are 25,000, `$( )` 24,000 (a fifth is 4,800 levels), the others 3,000 to 16,666.
  // The segments of `((` and `$((` have a size of their own: their cost per level steps up about 1.5x between 12,800 and 25,600 levels and is
  // flat on both sides, up to 204,800. With n below that step and 8n above it they read 1.16 to 1.27 idle and passed 1.3 on a CI runner; at 8,000
  // both are below it. Injecting n^2/50 extra steps
  // (a 1 ns loop, n the input's length in characters) read 1.45 to 1.9 on every shape here, the lowest being `(( )) commands`
  // and `$(( commands`, and 1.52 to 1.53 on `$( )` (linear reads 0.95 to 1.26, best of 3 medians, on a machine at load 25). The shapes
  // costing the most per character (`|| {`, `[ -d`) read 1.7 to 1.9. The heavier rescans a real regression adds read about 2.
  const SHRINK = 5;
  const cases = shapes.flatMap(([name, make, size, segmentsSize = size]): [string, () => Promise<number>][] => [
    [`${name} segments`, () => growth(n => commandSegments(make(n)), Math.round(segmentsSize / SHRINK))],
    [`${name} commands`, () => growth(n => shell.commands(`${make(n)}\nkata claim x`), Math.round(size / SHRINK))],
  ]);
  expect(await nonLinear(cases)).toEqual([]);
}, 60_000);

test("a variable set to kata is read through defaults, newlines and backticks, and not through text that only looks like it", () => {
  const named = (command: string) => withBin.variableCommand(command) !== undefined;
  for (const command of [
    'K="${KATA:-kata --teammate t}"; $K x', "K=${X:-${KATA_BIN}}; $K x", "${K:-${KATA_BIN}} x",
    "K=$(which kata\n); $K x", "K=`which kata\n`; $K x", "K=$(which kata | head -1\n); $K x",
    "K=`realpath $(which kata)`; $K x", "K=`echo $(which kata)`; $K x",
  ]) expect([command, named(command)]).toEqual([command, true]);
  for (const command of [
    "K=$(echo -- kata); $K x", "K=$(echo kata)-wrapper; $K x", "K=${KATA:-kata}x; $K x",
    'K=$(echo "kata)"); $K x', 'J=${K:-"kata}"}; $J x', "K=${X:-${HOME}}; $K x",
    "K=$(which kata)`x`; $K y", "K=${KATA:-kata}`x`; $K y", 'K="${A:-kata}"`x`; $K y', 'K="${A:-kata};x"; $K y', 'K="${A:-kata}|x"; $K y', 'K="${A:-kata})"; $K y',
    'K="${A:-kata}&"; $K y', '${A:-kata}")" y', "K=${A:-kata}\\'; $K y", 'K="$(which kata);x"; $K y', 'K="$(which kata)|x"; $K y', 'K="$(which kata)>x"; $K y',
    "K=kata; ${K:-x}y z",
  ]) expect([command, named(command)]).toEqual([command, false]);
  for (const command of ['K=kata; ${K:-"}"} y', "K=kata; ${K:-$(echo })} y", 'K=kata; "${K:-x}" y']) expect([command, named(command)]).toEqual([command, true]);
});

test("a variable set from nested forms is read in linear time", async () => {
  const shapes: [string, (n: number) => string, number][] = [
    ["K=$(K=$(", n => "K=$(".repeat(n) + "which kata" + ")".repeat(n), 8_000],
    ["$(echo ", n => "K=" + "$(echo ".repeat(n) + "kata" + ")".repeat(n) + "; $K x", 4_000],
    ["$(realpath ", n => "K=" + "$(realpath ".repeat(n) + "$(which kata)" + ")".repeat(n) + "; $K x", 4_000],
    ["${K:-", n => "${K:-".repeat(n) + "kata" + "}".repeat(n) + " x", 8_000],
    ["${K:-$(", n => "K=" + "${K:-".repeat(n) + "$(which kata)" + "}".repeat(n) + "; $K x", 8_000],
    ["| head", n => "K=$(which kata" + " | head -1".repeat(n) + "); $K x", 8_000],
    ["|| echo", n => "K=$(command -v kata" + " || echo kata".repeat(n) + "); $K x", 8_000],
    ["A=$(x) ×", n => "A=$(x) ".repeat(n) + "; $A y", 8_000],
    ["K=$(which git) ×", n => "K=$(which git); ".repeat(n) + "$K x", 8_000],
  ];
  // Each shape is measured at the size below, not at its full size in the table, which the wall-clock check still builds once. Injecting
  // n^2/50 extra steps (a 1 ns loop, n the input's length in characters) read 1.53 to 1.92 at these sizes. Linear reads 0.8 to 1.2.
  // `K=$(K=$(` has the largest size, since a Set lookup that hashes the nested text at every level costs little per character: with one it
  // read 1.49 to 1.52 at 8,000 levels and 1.27 to 1.42 at 2,000. Without one it reads 1.08 to 1.22 at 8,000, also at a load of 41 on 12 CPUs.
  // `$(realpath ` has the smallest: from 1,000 on it read up to 1.27 idle, and at 500 it stays under 1 and reads 1.73 with the extra steps.
  const grown: Record<string, number> = {
    "K=$(K=$(": 8_000, "$(echo ": 3_000, "$(realpath ": 500, "${K:-": 2_000, "${K:-$(": 2_000,
    "| head": 1_500, "|| echo": 1_500, "A=$(x) ×": 2_000, "K=$(which git) ×": 1_500,
  };
  const measured = (shape: (typeof shapes)[number]): [string, () => Promise<number>] =>
    [shape[0], () => growth(n => shell.variableCommand(shape[1](n)), grown[shape[0]])];
  // This one reads 1.30 to 1.32 on CI runners and 1.15 idle though its CPU time is linear: its cost per nesting level stays flat up to
  // 64,000 levels. Quadratic work reads about 2.
  const loose = ["$(echo "];
  expect(await nonLinear(shapes.filter(shape => !loose.includes(shape[0])).map(measured))).toEqual([]);
  const slow: string[] = [];
  for (const shape of shapes.filter(shape => loose.includes(shape[0]))) {
    const reading = await measured(shape)[1]();
    if (reading >= 1.5) slow.push(`${shape[0]} ${reading.toFixed(3)}`);
  }
  expect(slow).toEqual([]);
  // The shapes at their full size still lex without a stack overflow.
  for (const [name, make, size] of shapes) expect(() => shell.variableCommand(make(size)), name).not.toThrow();
}, 60_000);

test("a substitution in a case pattern is a command, and esac in pattern position closes the case", () => {
  const verbs = (command: string) => shell.commands(command).map(c => c.words.map(w => w.value));
  expect(verbs("case x in $(kata close y)) ;; esac")).toEqual([["close", "y"]]);
  expect(verbs("case x in (a|$(kata close y))) ;; esac")).toEqual([["close", "y"]]);
  expect(verbs("case x in esac; echo $(kata close y)")).toEqual([["close", "y"]]);
});

test("a brace group inside a backgrounded and-or list does not move the folder", () => {
  expect(dirs("{ cd a; } && make & kata claim x")).toEqual(["/base"]);
  expect(dirs("cd a && { make; } & kata claim x")).toEqual(["/base"]);
  expect(dirs("{ cd a; } && true & kata claim x")).toEqual(["/base"]);
  expect(dirs("{ cd a; } && kata claim x")).toEqual(["/base/a"]);
});

test("a cd whose failure ends the shell keeps its folder", () => {
  expect(dirs("cd a || exit 1; kata claim x")).toEqual(["/base/a"]);
  expect(dirs("cd a || return 1\nkata claim x")).toEqual(["/base/a"]);
  expect(dirs("cd a || { echo no >&2; exit 1; }; kata claim x")).toEqual(["/base/a"]);
  expect(dirs("cd a || exit 1 || exit 2; kata claim x")).toEqual(["/base/a"]);
  for (const tail of ["echo no", "exit 1 | cat", "(exit 1)", "{ echo no; }", "exit 1 || true"]) expect(dirs(`cd a || ${tail}; kata claim x`), tail).toEqual([null]);
});

test("a cd after && or || is not certain once its list ends", () => {
  expect(dirs("[ -d a ] && cd a; kata claim y")).toEqual([null]);
  expect(dirs("test -d x && cd x\nkata claim y")).toEqual([null]);
  expect(dirs("[ -d a ] && cd a && kata claim y")).toEqual(["/base/a"]);
  expect(dirs("[ -d a ] && cd a && kata claim y; kata claim z")).toEqual(["/base/a", null]);
  expect(dirs("[ -d a ] && { cd a; }; kata claim y")).toEqual([null]);
  expect(dirs("[ -d a ] && { make; }; kata claim y")).toEqual(["/base"]);
  expect(dirs("[ -d a ] && cd a & kata claim y")).toEqual(["/base"]);
  expect(dirs("cd a && cd b; kata claim y")).toEqual(["/base/a/b"]);
});

test("a cd operand with a glob character leaves the folder unknown", () => {
  for (const operand of ["a*", "a?", "a[0-9]", "*"]) expect(dirs(`cd ${operand}; kata claim x`), operand).toEqual([null]);
});

test("a cd inside a brace group chained after && keeps its folder until the group's list ends", () => {
  expect(dirs("x && { cd a; kata claim kp#abcd; }")).toEqual(["/base/a"]);
  expect(dirs("x && {\n cd a\n kata claim kp#abcd\n}")).toEqual(["/base/a"]);
  expect(dirs("test -d a && { cd a; kata claim kp#abcd; kata comment kp#abcd -m hi; }")).toEqual(["/base/a", "/base/a"]);
  expect(dirs("true && { cd a; } && kata claim kp#abcd")).toEqual(["/base/a"]);
  expect(dirs("true && {\n cd a\n} && kata claim kp#abcd")).toEqual(["/base/a"]);
  expect(dirs("make && cd a && { make; kata claim kp#abcd; }")).toEqual(["/base/a"]);
  expect(dirs("x && { cd a; }; kata claim kp#abcd")).toEqual([null]);
  expect(dirs("x && { cd a; } || kata claim kp#abcd")).toEqual([null]);
});

test("a brace group is not a cd for the && rule, and a group's cd stays conditional once its list ends", () => {
  expect(dirs("cd a && { make; } && cd b; kata claim kp#abcd")).toEqual([null]);
  expect(dirs("test -d a && { cd a; make; }; kata claim kp#abcd")).toEqual([null]);
});

test("a piped brace group ending in & keeps the call folder, and a || after a pending conditional cd leaves the folder unknown", () => {
  expect(dirs("cd a && make | { cat; } & kata claim kp#abcd")).toEqual(["/base"]);
  expect(dirs("make && cd a && make || kata claim kp#abcd")).toEqual([null]);
  expect(dirs("make && { cd a; } && make || kata claim kp#abcd")).toEqual([null]);
  expect(dirs("make && cd a && kata claim kp#abcd")).toEqual(["/base/a"]);
});

test("a substitution inside a double-quoted string is lexed like an unquoted one", () => {
  const args = (command: string) => shell.commands(command).map(c => shellOptions(c.words).args);
  expect(args('echo "$(kata close x)"')).toEqual([["close", "x"]]);
  expect(args('REF="$(kata create t --json | jq -r .issue.short_id)"')).toEqual([["create", "t"]]);
  expect(args('echo "$t: $(kata show $t --agent | head -1) done"')).toEqual([["show", "$t"]]);
  expect(args('kata inbox --for "$(kata whoami | head -1)" --all')).toEqual([["inbox"], ["whoami"]]);
  expect(args('echo "`kata close x`"')).toEqual([["close", "x"]]);
  expect(args('echo "$(kata show a) and `kata show b` and $(kata show c)"')).toEqual([["show", "a"], ["show", "b"], ["show", "c"]]);
  expect(args('echo "a $(echo "b $(kata close x) c") d"')).toEqual([["close", "x"]]);
  expect(args('echo "$(( $(kata list | wc -l) + 1 ))"')).toEqual([["list"]]);
  // Escaped and single-quoted text stays literal.
  for (const command of [String.raw`echo "\$(kata close x)"`, String.raw`echo "\`kata close x\`"`, `echo '"$(kata close x)"'`, `echo "'"'$(kata close x)'`]) expect(args(command), command).toEqual([]);

  // The quoted word keeps its text, and the calls outside the substitution keep their proof and folder.
  const outer = 'kata comment a --body "x; $(date) | y" && kata claim b';
  expect(commandSegments(outer).filter(s => !s.depth).flatMap(s => s.words.map(w => w.value))).toEqual(["kata", "comment", "a", "--body", "x; $(date) | y", "kata", "claim", "b"]);
  expect(shell.commands(outer).map(c => [c.words[0].value, c.proven])).toEqual([["comment", true], ["claim", true]]);
  expect(shell.commands('echo "$(kata claim a)" && true')[0].proven).toBe(false);
  expect(shell.commands('echo "$(cd sub)"; kata claim a', "/base").map(c => c.dir)).toEqual(["/base"]);

  // A delegate's call there is pinned to its teammate and refused like any other; a lead's close gets its pair.
  const delegate = (command: string) => shell.delegate(command, "tm-1");
  expect(delegate('echo "$(kata close x)"')).toBe(`echo "$(kata --teammate 'tm-1' close x)"`);
  expect(delegate('REF="$(kata create t --json | jq -r .issue.short_id)"')).toBe(`REF="$(kata --teammate 'tm-1' create t --json | jq -r .issue.short_id)"`);
  expect(delegate('kata inbox --for "$(kata whoami)"')).toBe(`kata --teammate 'tm-1' inbox --for "$(kata --teammate 'tm-1' whoami)"`);
  expect(execute(delegate('echo "got: $(kata close x)"'))).toEqual(["got: // --teammate tm-1 close x"]);
  expect(execute(delegate('echo "got: `kata close x`"'))).toEqual(["got: // --teammate tm-1 close x"]);
  expect(() => delegate('echo "$(kata show x --as boss)"')).toThrow("--as");
  expect(() => delegate('echo "$(KATA_AUTHOR=boss kata close x)"')).toThrow("the plugin sets your identity");
  expect(execute(shell.withTranscript('out="$(kata close x)"; echo "$out"', own))).toEqual(["omp/child-uuid/true close x"]);

  // A quoted here-string runs its substitution too, and is the command's input once it is whole.
  expect(args('read -r ref <<< "$(kata create t --json | jq -r .issue.short_id)"')).toEqual([["create", "t"]]);
  expect(execute(delegate('read -r r <<< "got: $(kata show x)"; echo "$r"'))).toEqual(["got: // --teammate tm-1 show x"]);
  expect(() => delegate('jq . <<< "$(kata show x --as boss)"')).toThrow("--as");
  expect(commandSegments('git commit -F - <<< "fix $(date) demo#ab3d" && kata list').filter(s => !s.depth).map(s => s.bodies)).toEqual([["fix $(date) demo#ab3d"], []]);
  // A Kata call inside a removed --teammate value goes with it, so the command stays valid.
  for (const command of ['kata close x --teammate "$(kata whoami)"', "kata close x --teammate $(kata whoami)"]) {
    expect(execute(delegate(command)), command).toEqual(["// --teammate tm-1 close x"]);
  }
});

// A delegate's calls keep the plan's --workspace and --project only when they target the plan.
const PLAN_FLAGS = ` --workspace '/work space' --project 'proj'`;
const projects = (map: Record<string, string>) => (folder: string[]) => map[join(...folder)];
test("a delegate's kata init, doctor, --daemon and own-store calls keep their own target", () => {
  const where = { cwd: "/work space", projectAt: projects({}), resolve: (f: string[]) => join(...f), within: () => false };
  for (const command of ["kata init --project scratch", "kata doctor", "kata --daemon x list", "KATA_HOME=/tmp/h kata list", "env KATA_SERVER=http://x kata list", "KATA_DSN=d kata list", "KATA_DB=/tmp/d.db kata list", "KATA_DAEMON=x kata list", "KATA_AUTH_TOKEN=t kata list"]) {
    const routed = shell.delegate(command, "tm-1", BINDING, undefined, {}, where);
    expect(routed, command).not.toContain("--workspace");
    expect(routed, command).not.toContain("--project 'proj'");
    expect(routed, command).toContain("--teammate 'tm-1'");
  }
});
test("a delegate's call in a folder of another project is not pinned; the plan's own project, a worktree or no .kata.toml keeps the pin", () => {
  const where = { cwd: "/work space", projectAt: projects({ "/other": "scratch", "/work space-wt": "proj" }), resolve: (f: string[]) => join(...f), within: () => false };
  expect(shell.delegate("cd /other && kata list", "tm-1", BINDING, undefined, {}, where)).toBe("cd /other && kata --teammate 'tm-1' list");
  expect(shell.delegate("cd /work\\ space-wt && kata list", "tm-1", BINDING, undefined, {}, where)).toBe(`cd /work\\ space-wt && kata --teammate 'tm-1'${PLAN_FLAGS} list`);
  expect(shell.delegate("cd /empty && kata list", "tm-1", BINDING, undefined, {}, where)).toBe(`cd /empty && kata --teammate 'tm-1'${PLAN_FLAGS} list`);
  expect(shell.delegate("kata list", "tm-1", BINDING, undefined, {}, where)).toBe(`kata --teammate 'tm-1'${PLAN_FLAGS} list`);
});

test("a delegate's read across projects or by project id gets no plan pin; wait --all, which spans no project, keeps it", () => {
  for (const command of ["kata list --all", "kata ready --all=true", "kata events --project-id 3", "kata digest --since 24h --project-id=3"]) {
    expect(shell.delegate(command, "tm-1", BINDING), command).toBe(command.replace("kata", "kata --teammate 'tm-1'"));
  }
  for (const command of ["kata wait ab12 --all", "kata cron export --all", "kata list --all=false"]) expect(shell.delegate(command, "tm-1", BINDING), command).toContain(PLAN_FLAGS);
});

test("the plan's pins a delegate typed itself are cut from a read across projects or by project id, and another value stays", () => {
  for (const rest of ["list --all", "inbox --all", "events --project-id 3"]) {
    const routed = shell.delegate(`${PROMPT_PREFIX("tm-1")} ${rest}`, "tm-1", BINDING);
    expect(routed, rest).not.toContain("--workspace");
    expect(routed, rest).not.toContain("--project '");
    expect(routed, rest).toContain("--teammate 'tm-1'");
    expect(routed, rest).toEndWith(rest);
  }
  expect(shell.delegate("kata --project=proj list --all", "tm-1", BINDING)).not.toContain("--project");
  for (const own of ["kata --project other list --all", "kata --workspace /elsewhere list --all"]) expect(shell.delegate(own, "tm-1", BINDING)).toBe(own.replace("kata", "kata --teammate 'tm-1'"));
  expect(shell.delegate("kata --project proj list", "tm-1", BINDING)).toContain("--project proj");
});

// The folders the pin decision reads, as real `.kata.toml` files under a throwaway home.
async function withFolders(run: (home: string, where: (command: string, binding?: { parent: string; workspace: string }) => Promise<{ command: string; routed: string }>) => Promise<void>) {
  const home = mkdtempSync(join(tmpdir(), "shell-where-"));
  try {
    const toml = (project: string) => `version = 1\n[project]\nname = "${project}"\n`;
    for (const [folder, project] of [["other", "scratch"], ["lead", "proj"]]) { mkdirSync(join(home, folder)); writeFileSync(join(home, folder, ".kata.toml"), toml(project)); }
    const host = { path: nodePlatform.path, readFile: (file: string) => readFile(file, "utf8"), realpath: (file: string) => realpath(file), home };
    await run(home, async (command, binding = { parent: "proj#cd34", workspace: join(home, "lead") }) => {
      const where = await delegateWhere(host, shell, command, join(home, "lead"), binding.workspace);
      return { command, routed: shell.delegate(command, "tm-1", binding, undefined, {}, where) };
    });
  } finally { rmSync(home, { recursive: true, force: true }); }
}
test("a delegate's call in a folder another project owns is not pinned when the folder is spelled with ~", async () => {
  await withFolders(async (_home, route) => {
    for (const command of ["cd ~/other && kata create x", "kata --workspace ~/other create x"]) {
      const { routed } = await route(command);
      expect(routed, command).not.toContain("--project");
      expect(routed, command).not.toContain("--workspace '");
    }
  });
});
test("a call after a kata init in the same command and folder is not pinned to the plan", async () => {
  await withFolders(async home => {
    const host = { path: nodePlatform.path, readFile: async () => { throw new Error("none"); }, realpath: async () => { throw new Error("none"); }, home };
    const command = "mkdir /tmp/s && cd /tmp/s && kata init --project s && kata create x";
    const where = await delegateWhere(host, shell, command, "/work space", BINDING.workspace);
    const routed = shell.delegate(command, "tm-1", BINDING, undefined, {}, where);
    expect(routed).not.toContain("--project 'proj'");
    expect(routed).toContain("kata --teammate 'tm-1' create x");
    // A folder under the one an init made is its own project too.
    const nested = "mkdir -p /tmp/s/sub && cd /tmp/s && kata init --project s && cd sub && kata create x";
    expect(shell.delegate(nested, "tm-1", BINDING, undefined, {}, await delegateWhere(host, shell, nested, "/work space", BINDING.workspace))).not.toContain("--project 'proj'");
    // A folder outside the one an init made keeps the pin, however it is spelled.
    for (const outside of ["cd .. && kata create x", "cd ../other && kata create x", "kata --workspace /tmp/other create x", "env -C /tmp/other kata create x"]) {
      const command = `mkdir /tmp/s && cd /tmp/s && kata init --project s && ${outside}`;
      expect(shell.delegate(command, "tm-1", BINDING, undefined, {}, await delegateWhere(host, shell, command, "/work space", BINDING.workspace)), outside).toContain("--project 'proj'");
    }
    // A folder no init touched keeps the pin.
    expect(shell.delegate("cd /tmp/t && kata create x", "tm-1", BINDING, undefined, {}, await delegateWhere(host, shell, "cd /tmp/t && kata create x", "/work space", BINDING.workspace))).toContain("--project 'proj'");
  });
});
test("a delegate bound to a ticket of another project keeps the pin in the lead's workspace and drops it in a third project's folder", async () => {
  await withFolders(async (home, route) => {
    const ticket = { parent: "elsewhere#12", workspace: join(home, "lead") };
    expect((await route("kata create x", ticket)).routed).toContain("--project 'elsewhere'");
    expect((await route(`cd ${join(home, "other")} && kata create x`, ticket)).routed).not.toContain("--project");
  });
});

test("a folder counts as under an init folder by the host's own path rules, Windows separators included", async () => {
  const host = { path: path.win32, readFile: async () => { throw new Error("none"); }, realpath: async () => { throw new Error("none"); }, home: "C:\\Users\\me" };
  const where = await delegateWhere(host, shell, "kata list", "C:\\a", undefined);
  expect(where.within("C:\\a\\b", "C:\\a")).toBe(true);
  expect(where.within("C:\\a", "C:\\a")).toBe(true);
  expect(where.within("C:\\ab", "C:\\a")).toBe(false);
  expect(where.within("C:\\", "C:\\a")).toBe(false);
  expect(where.within("D:\\a\\b", "C:\\a")).toBe(false);
});

const tests = (command: string, output = "") => passingRuns(command, output).filter(run => run.kind === "test").map(run => run.value);

test("each test command of the allowlist is a passing run; builds, linters and make targets are not", () => {
  for (const command of ["bun test", "npm test", "pnpm test", "yarn test", "bun run test", "npm run test", "pnpm run test", "yarn run test", "pytest -q", "python -m pytest", "python3 -m pytest x", "go test ./...", "cargo test", "cargo nextest run", "vitest run", "jest --ci"]) {
    expect(tests(command), command).toEqual([command]);
  }
  for (const command of ["tsc", "bun run typecheck", "eslint .", "make test", "bun run build", "echo bun test", "git status"]) expect(tests(command), command).toEqual([]);
});

test("a test counts only when the command's success proves it, by the rule the claim flag uses", () => {
  for (const command of ["bun test; true", "bun test | tee log", "bun test || true", "! bun test", "(bun test) || true"]) expect(tests(command), command).toEqual([]);
  expect(tests("cd pkg && bun test")).toEqual(["bun test"]);
  expect(tests("bun test && echo ok")).toEqual(["bun test"]);
  expect(tests("make; bun test")).toEqual(["bun test"]);
});

test("the recorded text is the segment without its env prefix, with whitespace collapsed, and a long one is skipped", () => {
  expect(tests("CI=1 bun test")).toEqual(["bun test"]);
  expect(tests("KATA_TEST_EXECUTABLE=/x/kata bun  run\ttest")).toEqual(["bun run test"]);
  expect(tests(`bun test ${"x".repeat(200)}`)).toEqual([]);
});

test("a commit's sha is taken from git's bracket line in each shape, and nothing else is a sha", () => {
  const commits = (command: string, output: string) => passingRuns(command, output).filter(run => run.kind === "commit").map(run => run.value);
  expect(commits("git commit -m x", "[main abc1234] x\n 1 file changed")).toEqual(["abc1234"]);
  expect(commits("git commit -m x", "[main (root-commit) abc1234] x")).toEqual(["abc1234"]);
  expect(commits("git commit -m x", "[detached HEAD abc1234] x")).toEqual(["abc1234"]);
  expect(commits("git -C repo commit -m x", "[feature/x abc1234] x")).toEqual(["abc1234"]);
  expect(commits("git commit -m x", "[INFO] running hooks\n[main] x")).toEqual([]);
  expect(commits("git commit --quiet -m x", "")).toEqual([]);
  expect(commits("git log", "[main abc1234] x")).toEqual([]);
  expect(commits("git commit -m x; true", "[main abc1234] x")).toEqual([]);
});

test("the line names the newest 3 tests and 3 commits since the window opened, each once", () => {
  const seen = createSeen();
  seen.appear(["a"]);
  seen.record(passingRuns("bun test", ""));
  seen.start("a");
  for (const command of ["bun test", "npm test", "bun test", "pnpm test", "yarn test"]) seen.record(passingRuns(command, ""));
  for (const sha of ["1111111", "2222222", "3333333", "4444444"]) seen.record(passingRuns("git commit -m x", `[main ${sha}] x`));
  const line = seen.line("a") ?? "";
  expect(line.startsWith("Kata: ")).toBe(true);
  expect(line).toContain("test:yarn test (exit 0), test:pnpm test (exit 0), test:bun test (exit 0), commit:4444444, commit:3333333, commit:2222222.");
  expect(createSeen().line("a")).toBeUndefined();
});

test("next --claim is a claim whose issue only the output names; a plain next is a read", () => {
  const claiming = shell.call("kata next --claim --ttl 1h --agent", "/w").calls[0];
  expect(claiming).toMatchObject({ kind: "claim", takesNext: true, ttl: true, proven: true });
  expect(claiming.target).toBeUndefined();
  for (const command of ["kata next", "kata next --claim=false"]) {
    const [read] = shell.call(command, "/w").calls;
    expect(read.kind).toBe("next");
    expect(read.takesNext).toBeUndefined();
  }
});
