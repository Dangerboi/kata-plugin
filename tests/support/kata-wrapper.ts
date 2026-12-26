import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { attachmentDescriptor } from "./kata-fixture";
import { daemonUnavailable, siblingThrottle } from "./kata-errors";

const sq = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** For a `stopsParent` wrapper: the variable naming the one process its calls stop. */
export const STOP_PARENT = "KATA_WRAPPER_STOP_PARENT";

/**
 * The executable a host under test is given in place of Kata: a script that records every call and then runs `target` (the
 * real binary, or a fake) unless a switch says otherwise. The switches are files the test toggles while the host runs, all
 * cleared by `reset()`; the errors they answer with are Kata's own envelopes (`kata-errors.ts`).
 *
 * - `kataDown`: every call fails as when the daemon is unavailable. `throttleCloses`: `kata close` fails with the sibling throttle.
 * - `holdCalls(verb)`: the calls of `verb` (all, by default) wait until `releaseCalls()`, which lets them through; `landedCalls()` lists the held ones that have since finished.
 * - `refuse(glob, error)`: calls whose argv text (joined by spaces) matches the shell glob answer `error`; `refuse(undefined)` ends it.
 * - `answer(glob, stdout)`: calls whose argv text matches `glob` print `stdout` and succeed without reaching Kata; `answer(glob, undefined)` ends it.
 * - `slow(ms, only)`: each call (those of the verbs in `only`, when given) first waits `ms`, ending the moment the process that started it is gone, so a slow call never outlives its test.
 * - `options.docbank`: `docbank attachments link`, which the isolated store cannot run (no Docbank), is answered as `docbankLink` does:
 *   an attachment id derived from the selector, recorded on the issue through `target`'s `meta set`.
 * - `options.stopsParent`: a call with `STOP_PARENT` in its environment sends the process it names SIGSTOP before the call is recorded, so a recorded call means it is stopped.
 *   When that process is not the caller itself, nothing is signalled and the call fails unrecorded.
 */
export function kataWrapper(dir: string, options: { target: string; name?: string; docbank?: boolean; stopsParent?: boolean }) {
  const name = options.name ?? "kata-wrapper", file = path.join(dir, `${name}.sh`), state = path.join(dir, `${name}.d`);
  mkdirSync(path.join(state, "answer"), { recursive: true });
  const at = (leaf: string) => path.join(state, leaf);
  const [calls, hold, gate, down, throttle, refused, slowed, landed] = ["calls", "hold", "gate", "down", "throttle", "refuse", "slow", "landed"].map(at) as [string, string, string, string, string, string, string, string];
  if (!existsSync(gate) && Bun.spawnSync(["mkfifo", gate]).exitCode !== 0) throw new Error("mkfifo failed");
  const link = options.docbank ? `
if [ "$1 $2 $3" = "docbank attachments link" ]; then
	id="$(printf '%s' "$5" | sha256sum | cut -c1-32)"
	${sq(options.target)} meta set "$4" "attachment.$id" ${sq(JSON.stringify(attachmentDescriptor))} --json-value --json > /dev/null || exit 1
	printf '{"attachment_id":"%s","attachment":%s}\\n' "$id" ${sq(JSON.stringify(attachmentDescriptor))}
	exit 0
fi` : "";
  const stop = options.stopsParent ? `
if [ -n "\${${STOP_PARENT}:-}" ]; then [ "$PPID" = "$${STOP_PARENT}" ] && kill -STOP "$PPID" || exit 1; fi` : "";
  const unavailable = daemonUnavailable(), throttled = siblingThrottle();
  // A held call blocks reading `gate`, a fifo `releaseCalls` writes to. The 1 s timeout only covers a release that lands between the hold check and the read.
  writeFileSync(file, `#!/bin/bash${stop}
echo "$@" >> ${sq(calls)}
held=
while [ -e ${sq(hold)} ] && { [ "$(cat ${sq(hold)})" = "*" ] || [ "$(cat ${sq(hold)})" = "$1" ]; }; do held=1; read -r -t 1 _ <> ${sq(gate)} || true; done
[ -z "$held" ] || trap 'echo "$*" >> ${sq(landed)}' EXIT
if [ -e ${sq(slowed)} ]; then
	{ read -r ms; read -r only; } < ${sq(slowed)}
	if [ -z "$only" ] || [[ " $only " == *" $1 "* ]]; then
		n=0; while [ $n -lt $(( (ms + 199) / 200 )) ]; do kill -0 $PPID 2>/dev/null || exit 1; sleep 0.2; n=$((n+1)); done
	fi
fi
if [ -e ${sq(down)} ]; then
	printf '%s\\n' ${sq(unavailable.stderr.trim())} >&2
	exit ${unavailable.code}
fi
if [ -e ${sq(refused)} ]; then
	{ read -r glob; read -r code; } < ${sq(refused)}
	if [[ "$*" == $glob ]]; then tail -n +3 ${sq(refused)} >&2; exit "$code"; fi
fi
if [ "$1" = close ] && [ -e ${sq(throttle)} ]; then
	printf '%s\\n' ${sq(throttled.stderr.trim())} >&2
	exit ${throttled.code}
fi
for answered in ${sq(path.join(state, "answer"))}/*; do
	[ -e "$answered" ] || continue
	{ read -r glob; } < "$answered"
	if [[ "$*" == $glob ]]; then tail -n +2 "$answered"; exit 0; fi
done${link}
if [ -n "$held" ]; then ${sq(options.target)} "$@"; exit $?; fi
exec ${sq(options.target)} "$@"
`);
  chmodSync(file, 0o755);

  const kataCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);
  const landedCalls = () => (existsSync(landed) ? readFileSync(landed, "utf8").split("\n").filter(Boolean) : []);
  const toggle = (flag: string, on: boolean) => (on ? writeFileSync(flag, "") : rmSync(flag, { force: true }));
  const releaseCalls = () => {
    if (!existsSync(hold)) return;
    rmSync(hold, { force: true });
    writeFileSync(gate, "\n".repeat(64), { flag: "r+" });
  };
  const wrapper = {
    path: file,
    kataCalls,
    landedCalls,
    forgetCalls: () => { rmSync(calls, { force: true }); rmSync(landed, { force: true }); },
    throttleCloses: (on = true) => toggle(throttle, on),
    kataDown: (on = true) => toggle(down, on),
    holdCalls: (verb = "*") => writeFileSync(hold, verb),
    releaseCalls,
    /** Calls whose argv text matches `glob` fail with `error` (Kata's daemon-unavailable envelope by default). */
    refuse: (glob: string | undefined, error: { code: number; stderr: string } = unavailable) => {
      if (glob === undefined) return rmSync(refused, { force: true });
      writeFileSync(refused, `${glob}\n${error.code}\n${error.stderr}`);
    },
    answer: (glob: string, stdout: string | undefined) => {
      const answered = path.join(state, "answer", createHash("sha1").update(glob).digest("hex"));
      if (stdout === undefined) return rmSync(answered, { force: true });
      writeFileSync(answered, `${glob}\n${stdout}`);
    },
    slow: (ms: number | undefined, only?: string[]) => {
      if (ms === undefined) return rmSync(slowed, { force: true });
      writeFileSync(slowed, `${ms}\n${only?.join(" ") ?? ""}\n`);
    },
    /** Every switch off, the calls forgotten and the held calls released. */
    reset() {
      releaseCalls();
      for (const flag of [throttle, down, refused, slowed]) rmSync(flag, { force: true });
      rmSync(path.join(state, "answer"), { recursive: true, force: true });
      mkdirSync(path.join(state, "answer"), { recursive: true });
      wrapper.forgetCalls();
    },
  };
  return wrapper;
}
