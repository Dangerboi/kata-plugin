import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "bun";
import { assertIsolated } from "./isolation";
import { kataCommands } from "../plugins/oh-my-pi/kata";
import { delegateCommand, delegateRouted, kataCommands as coreCommands, transcriptCommand } from "../core/shell";
import { nodePlatform } from "../core/node-host";

assertIsolated();

test("only command positions are Kata invocations", () => {
  const command = `echo 'kata --as actor-b'; KATA_HOME=/tmp/store kata claim abc && command '/opt/homebrew/bin/kata' list`;
  expect(kataCommands(command).map(c => c.words.map(w => w.value))).toEqual([["claim", "abc"], ["list"]]);
});
test("quoted heredoc text is never a Kata command", () => {
  const command = "cat <<'DOC'\nkata --as fake claim xyz\nDOC\nkata list";
  expect(kataCommands(command).map(c => c.words.map(w => w.value))).toEqual([["list"]]);
});
test("the configured executable variable is recognized without evaluating shell code", () => {
  expect(kataCommands('"$KATA_OMP_EXECUTABLE" list')).toHaveLength(1);
  expect(kataCommands('"${KATA_OMP_EXECUTABLE}" list')).toHaveLength(1);
});
test("each adapter recognizes only its own executable variables", () => {
  const pi = ["KATA_PI_EXECUTABLE", "KATA_OMP_EXECUTABLE"];
  expect(kataCommands('"$KATA_PI_EXECUTABLE" list')).toHaveLength(0);
  expect(kataCommands('"${KATA_PI_EXECUTABLE}" list')).toHaveLength(0);
  expect(coreCommands(nodePlatform.path, '"$KATA_PI_EXECUTABLE" list', "kata", pi)).toHaveLength(1);
  expect(coreCommands(nodePlatform.path, '"${KATA_PI_EXECUTABLE}" list', "kata", pi)).toHaveLength(1);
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
const own = { env: { get: () => undefined }, agent: "omp", id: "child-uuid" };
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
    expect(coreCommands(nodePlatform.path, input).map(c => c.words.map(w => w.value)), input).toEqual([["claim", "abcd"]]);
  }
  for (const input of ["command -v kata", "command -V kata", "command -pv kata", "command -pV kata", "env -S echo kata claim abcd", "env -Secho kata claim abcd", "env -iSecho kata claim abcd", "env --split-string=echo kata claim abcd", "env -P /some/bin kata claim abcd", "env -Pkata kata claim abcd", "env -iP/some/bin kata claim abcd", "exec -c kata close ab12", "exec -cl kata close ab12"]) {
    expect(coreCommands(nodePlatform.path, input), input).toEqual([]);
  }
  expect(coreCommands(nodePlatform.path, "env -C /work -C /outside kata claim abcd")[0].directories).toEqual(["/outside"]);
  expect(coreCommands(nodePlatform.path, "env -iC /work kata claim abcd")[0].directories).toEqual(["/work"]);
  expect(() => delegateCommand(nodePlatform.path, "nohup kata --as boss comment abcd -m hi", "kata", [], "dev-1")).toThrow("--as is not permitted");
});

test("a delegate may not assign the variables that set its identity, behind env or in a way that outlives the call", () => {
  const delegate = (command: string) => delegateCommand(nodePlatform.path, command, "kata", [], "tm-1");
  const refused = ["KATA_AUTHOR", "KATA_TEAMMATE", "KATA_INBOX_USER"].flatMap(name => [`${name}=x kata close abc`, `env ${name}=x kata comment abc -m hi`, `env -u FOO ${name}=x kata inbox`, `env FOO=1 ${name}=x kata list`, `env -i ${name}=x kata list`, `FOO=1 ${name}=x env kata list`, `${name}=x; kata list`, `${name}=x\nkata list`, `export ${name}=x`, `declare -x ${name}=x`, `typeset -x ${name}=x`, `readonly ${name}=x`, `local ${name}=x`, `export FOO=1 ${name}`, `if true; then ${name}=x; fi`, `echo hi && ${name}=x`]);
  for (const command of refused) expect(() => delegate(command), command).toThrow("the plugin sets your identity");
  for (const command of ["FOO=1 kata close abc", "env -u KATA_AUTHOR kata close abc", "env -i kata list", "KATA_AUTHOR=x bun test", "env KATA_AUTHOR=x bun test", "export FOO=1", "echo KATA_AUTHOR=x", "kata comment abc -m KATA_AUTHOR=x", "env -u KATA_AUTHOR KATA_TEAMMATE=x bun test"]) {
    expect(() => delegate(command), command).not.toThrow();
  }
  // The lead is never rewritten or refused.
  for (const command of ["KATA_AUTHOR=boss kata show abc", "env KATA_TEAMMATE=other kata show abc", "export KATA_AUTHOR=x"]) {
    expect(transcriptCommand(nodePlatform.path, command, "kata", [], { env: { get: () => undefined }, agent: "omp", id: undefined }), command).toBe(command);
  }
});

test("command -p keeps its default executable search through lead and delegate rewrites", () => {
  const dir = mkdtempSync(join(tmpdir(), "kata-command-p-"));
  try {
    writeFileSync(join(dir, "kata"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    for (const shell of [...new Set(["/bin/bash", Bun.which("bash")].filter((s): s is string => !!s))]) {
      for (const input of ["command -p kata close ab12", "time -p command -p kata close ab12", "if command -p kata close ab12; then :; else exit $?; fi"]) {
        for (const command of [input, transcriptCommand(nodePlatform.path, input, "kata", [], own), delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own)]) {
          const out = spawnSync([shell, "-c", command], { env: { HOME: dir, PATH: dir }, stdout: "ignore", stderr: "ignore" });
          expect(out.exitCode, `${shell}: ${command}`).toBe(127);
        }
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// What a rewrite adds must reach Kata whatever stands before it, without naming a binary path.
const TRANSCRIPT = "KATA_TRANSCRIPT_AGENT='omp' KATA_TRANSCRIPT_SESSION_ID='child-uuid' KATA_CLOSE_TRANSCRIPT_ENABLED='true'";
test("a bare or keyword-prefixed Kata close gets `env NAME=value` right before it", () => {
  for (const [input, expected] of [
    ["kata close a", `env ${TRANSCRIPT} kata close a`],
    ["if kata close a; then :; fi", `if env ${TRANSCRIPT} kata close a; then :; fi`],
    ["! kata close a", `! env ${TRANSCRIPT} kata close a`],
    ["{ kata close a; }", `{ env ${TRANSCRIPT} kata close a; }`],
    ["while kata close a; do :; done", `while env ${TRANSCRIPT} kata close a; do :; done`],
  ]) expect(transcriptCommand(nodePlatform.path, input, "kata", [], own), input).toBe(expected);
  expect(delegateCommand(nodePlatform.path, "kata close a", "kata", [], "tm-1", undefined, own)).toBe(`env ${TRANSCRIPT} kata --teammate 'tm-1' close a`);
});
test("the transcript pair reaches Kata behind external prefixes, with no fixed env path", () => {
  for (const prefix of ["nohup", "timeout 30", "exec", "command", "env -u FOO", 'env -i PATH="$PATH"', 'env -i PATH="$PATH" nohup', "env -C /tmp --", "time nohup", "FOO=1 nohup"]) {
    const input = `${prefix} kata close a`;
    for (const command of [transcriptCommand(nodePlatform.path, input, "kata", [], own), delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own)]) {
      expect(command, input).not.toContain("/usr/bin/env");
      expect(execute(command)[0], command).toStartWith("omp/child-uuid/true ");
    }
  }
  // Behind `env -i` the variables sit after its options, so the clearing does not drop them.
  expect(transcriptCommand(nodePlatform.path, "env -i PATH=/x nohup kata close a", "kata", [], own)).toBe(`env -i PATH=/x ${TRANSCRIPT} nohup kata close a`);
  expect(transcriptCommand(nodePlatform.path, "nohup kata close a", "kata", [], own)).toBe(`${TRANSCRIPT} nohup kata close a`);
  expect(transcriptCommand(nodePlatform.path, "exec kata close a", "kata", [], own)).toBe(`${TRANSCRIPT} exec kata close a`);
});

test("a cleared PATH with only Kata and nohup survives a nested env chain", () => {
  const dir = mkdtempSync(join(tmpdir(), "kata-nohup-"));
  try {
    writeFileSync(join(dir, "kata"), '#!/bin/sh\nprintf "%s/%s\\n" "$KATA_TRANSCRIPT_AGENT" "$KATA_TRANSCRIPT_SESSION_ID"\n', { mode: 0o755 });
    symlinkSync("/usr/bin/nohup", join(dir, "nohup"));
    const input = `/usr/bin/env -i PATH='${dir}' /usr/bin/env PATH='${dir}' nohup kata close ab12`;
    for (const command of [transcriptCommand(nodePlatform.path, input, "kata", [], own), delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own)]) {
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
      const command = transcriptCommand(nodePlatform.path, input, "kata", [], own);
      const out = spawnSync(["/bin/bash", "-c", command], { env: { HOME: dir, PATH: dir }, stderr: "pipe" });
      expect(out.exitCode, out.stderr.toString()).toBe(0);
      expect(out.stdout.toString().trim(), option).toBe("omp/child-uuid");
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("transcript assignments account for env clearing and unsetting in order", () => {
  const assignments = "KATA_TRANSCRIPT_AGENT=omp KATA_TRANSCRIPT_SESSION_ID=child-uuid KATA_CLOSE_TRANSCRIPT_ENABLED=true";
  for (const prefix of [`${assignments} env -i PATH="$PATH"`, `${assignments} env - PATH="$PATH"`, `${assignments} env -u KATA_TRANSCRIPT_AGENT`, `${assignments} env --unset=KATA_TRANSCRIPT_AGENT`, `${assignments} env -i PATH="$PATH" env KATA_TRANSCRIPT_AGENT=omp`]) {
    const envTool = prefix.includes("--unset=") ? unsetEnv ?? undefined : undefined;
    if (prefix.includes("--unset=") && !envTool) continue;
    const input = `${prefix} kata close ab12`;
    expect(execute(transcriptCommand(nodePlatform.path, input, "kata", [], own), {}, envTool), input).toEqual(["omp/child-uuid/true close ab12"]);
    expect(execute(delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own), {}, envTool), input).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  }
  const restored = `${assignments} env -i PATH="$PATH" ${assignments} kata close ab12`;
  expect(transcriptCommand(nodePlatform.path, restored, "kata", [], own)).toBe(restored);
});

test("a delegate's own session prefixes only its close", () => {
  const rewritten = delegateCommand(nodePlatform.path, "kata close ab12 --done && kata show ab12", "kata", [], "tm-1", undefined, own);
  expect(execute(rewritten)).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12 --done", "// --teammate tm-1 show ab12"]);
  expect(execute(delegateCommand(nodePlatform.path, "kata close ab12 --done", "kata", [], "tm-1"))).toEqual(["// --teammate tm-1 close ab12 --done"]);
});
test("a delegate whose own session is unknown switches recording off for its close only", () => {
  const rewritten = delegateCommand(nodePlatform.path, "kata close ab12 --done && kata show ab12", "kata", [], "tm-1", undefined, { env: { get: () => undefined }, agent: "omp", id: undefined });
  expect(execute(rewritten, { KATA_TRANSCRIPT_AGENT: "lead", KATA_TRANSCRIPT_SESSION_ID: "lead-uuid" })).toEqual(["lead/lead-uuid/false --teammate tm-1 close ab12 --done", "lead/lead-uuid/ --teammate tm-1 show ab12"]);
});
test("a delegate's close still runs after a skipped prefix word, or through an executable variable", () => {
  for (const prefix of ["env -u FOO", 'env -iu FOO PATH="$PATH"', 'env -iC /tmp PATH="$PATH"', 'env -i PATH="$PATH"', "env -C /tmp --", "exec -a name", "time -p", "nohup", ...(Bun.which("timeout") ? ["timeout -s TERM -k 1 30"] : []), "time nohup"]) {
    const input = `${prefix} kata close ab12`;
    expect(execute(delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own)), input).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  }
  expect(execute(delegateCommand(nodePlatform.path, 'command -p "$KATA_BIN" close ab12', "kata", ["KATA_BIN"], "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  for (const input of ["command kata close ab12", "time kata close ab12", "KATA_X=1 kata close ab12"]) {
    expect(execute(delegateCommand(nodePlatform.path, input, "kata", [], "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
  }
  expect(execute(delegateCommand(nodePlatform.path, '"$KATA_BIN" close ab12', "kata", ["KATA_BIN"], "tm-1", undefined, own))).toEqual(["omp/child-uuid/true --teammate tm-1 close ab12"]);
});
