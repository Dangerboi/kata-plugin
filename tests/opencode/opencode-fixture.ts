import { afterEach, beforeEach, expect } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { daemonUnavailable, siblingThrottle } from "../support/kata-errors";
import { assignmentOf, attachmentDescriptor, EVIDENCE, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { quote } from "../../core/shell-lex";
import { parseRefusal } from "../../scripts/smoke-records";
import { openCodeHost, type FakeSession, type OpenCodePlugin, type OpenCodeInstance } from "./opencode-host";
import opencode from "../../plugins/opencode/src/kata";

export const PROJECT = "opencodetest";
const AUTHOR = "opencode-builder";

/** The end of the storage keys a session's saved parts live under, named once for `savedOf` and for tests that gate a read of one. */
export const SAVED = { entries: "/entries", ended: "/ended" };

// Kata reads its hook configuration from HOME: a throwaway one, with Kata's OpenCode hook installed in it when asked (its attention hooks only for "attention").
export async function withHome<T>(hook: boolean | "attention", body: () => Promise<T>): Promise<T> {
	const home = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "opencode-home-"));
	// Kata finds user-scope files through HOME and the XDG directories, which a CI run points elsewhere: all are the throwaway's.
	const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data") };
	const saved = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
	Object.assign(process.env, env);
	try {
		if (hook) expect(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", "install", "opencode", "--api", "v2", hook === "attention" ? "--contract=false" : "--contract-only"], { env: { ...process.env } }).exitCode).toBe(0);
		return await body();
	} finally {
		for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
}

export const todos = (...items: ([string, string] | Record<string, unknown>)[]) => ({
	todos: items.map(item => (Array.isArray(item) ? { content: item[0], status: item[1] } : item)),
});
export const write = (host: OpenCodeInstance, id: string, input: unknown) => host.callTool(id, "todowrite", input);
export const qref = (issue: any): string => issue.qualified_id ?? `${PROJECT}#${issue.short_id}`;
export const statusOf = (child: any) => (child.status === "closed" ? `closed:${child.closed_reason}` : child.metadata?.["todo.status"]);
/** The list a refused todowrite ends with, to send back. */
export const currentList = parseRefusal;

/**
 * A real Kata for OpenCode adapter tests (`realKata`, adopted, one project) and the pieces they share. The adapter's
 * executable is a wrapper that records every call, and the files below switch its behaviour (all removed before each test):
 * `docbank attachments link` is answered here, as the docbank test wrapper does (the store has no Docbank); `throttleCloses` makes `kata close` fail with the sibling throttle, as Kata does after a burst of closes; `kataDown`
 * makes every call fail as when Kata's daemon is unavailable; `holdCalls`
 * makes the calls of one verb (or all) wait until `releaseCalls`. Everything else goes to the real binary. Hosts a test
 * starts are shut down after it.
 */
export function openCodeKata(prefix: string) {
	const store = realKata({ prefix, author: AUTHOR, project: PROJECT, adopt: true });
	const { binary, scratch, cwd, env, show } = store;

	const wrapper = path.join(scratch, "kata-wrapper.sh");
	const calls = path.join(scratch, "calls.log"), throttle = path.join(scratch, "throttle"), hold = path.join(scratch, "hold"), down = path.join(scratch, "down"), gate = path.join(scratch, "gate");
	if (Bun.spawnSync(["mkfifo", gate]).exitCode !== 0) throw new Error("mkfifo failed");
	// A held call blocks reading `gate`, a fifo `releaseCalls` writes to. The 1 s timeout only covers a release that lands between the hold check and the read.
	writeFileSync(wrapper, `#!/bin/bash
echo "$@" >> "${calls}"
while [ -e "${hold}" ] && { [ "$(cat "${hold}")" = "*" ] || [ "$(cat "${hold}")" = "$1" ]; }; do read -r -t 1 _ <> "${gate}" || true; done
if [ -e "${down}" ]; then
	printf '%s\\n' '${daemonUnavailable().stderr.trim()}' >&2
	exit ${daemonUnavailable().code}
fi
if [ "$1" = close ] && [ -e "${throttle}" ]; then
	printf '%s\\n' '${siblingThrottle().stderr.trim()}' >&2
	exit 1
fi
if [ "$1 $2 $3" = "docbank attachments link" ]; then
	id="$(printf '%s' "$5" | sha256sum | cut -c1-32)"
	"${binary}" meta set "$4" "attachment.$id" '${JSON.stringify(attachmentDescriptor)}' --json-value --json > /dev/null || exit 1
	printf '{"attachment_id":"%s","attachment":%s}\\n' "$id" '${JSON.stringify(attachmentDescriptor)}'
	exit 0
fi
exec "${binary}" "$@"
`);
	chmodSync(wrapper, 0o755);
	const kataCalls = () => (existsSync(calls) ? readFileSync(calls, "utf8").split("\n").filter(Boolean) : []);
	const forgetCalls = () => rmSync(calls, { force: true });
	const throttleCloses = (on = true) => (on ? writeFileSync(throttle, "") : rmSync(throttle, { force: true }));
	const kataDown = (on = true) => (on ? writeFileSync(down, "") : rmSync(down, { force: true }));
	const holdCalls = (verb = "*") => writeFileSync(hold, verb);
	const releaseCalls = () => {
		if (!existsSync(hold)) return;
		rmSync(hold, { force: true });
		writeFileSync(gate, "\n".repeat(64), { flag: "r+" });
	};

	const hosts: OpenCodeInstance[] = [];
	beforeEach(() => { forgetCalls(); throttleCloses(false); kataDown(false); releaseCalls(); });
	afterEach(async () => {
		// A shutdown waits for what a held call blocks.
		releaseCalls();
		await Promise.all(hosts.splice(0).map(host => host.shutdown()));
	});

	async function startHost({ executable = wrapper, plugin = opencode, nativeContext, ignoreAbort, version, ...options }: { executable?: string; plugin?: OpenCodePlugin; version?: string | null; [option: string]: unknown } = {}) {
		const host = await openCodeHost({ plugin, directory: cwd, ...(version !== undefined ? { version } : {}), ...(nativeContext ? { nativeContext: true as const } : {}), ...(ignoreAbort ? { ignoreAbort: true as const } : {}), options: { executable, author: AUTHOR, ...options } });
		hosts.push(host);
		return host;
	}
	const newSession = (host: OpenCodeInstance): FakeSession => host.createSession({ id: `oc-${unique()}` });
	async function startLead(options: Parameters<typeof startHost>[0] = {}) {
		const host = await startHost(options);
		const session = newSession(host);
		return { host, id: session.id, session };
	}
	async function restart(host: OpenCodeInstance) {
		const restarted = await host.restart();
		hosts.push(restarted);
		return restarted;
	}

	const ticketRef = async (title: string, body: string) => `${PROJECT}#${await store.issue(title, { body, project: PROJECT })}`;
	async function parentOf(id: string): Promise<any> {
		const list = await store.sessionParents("opencode", id, true);
		expect(list).toHaveLength(1);
		return list[0];
	}
	async function childrenOf(ref: string): Promise<any[]> {
		return [...(await show(ref)).children ?? []].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
	}
	const itemsOf = async (id: string) => childrenOf(qref(await parentOf(id)));
	const closeEvents = async () => (await store.events()).filter(event => event.type === "issue.closed");
	const labelsOf = async (issue: any): Promise<string[]> => ((await show(qref(issue))).labels ?? []).map((label: any) => label.label);

	/** Runs a shell command as a delegate's shell would, against this store: the `kata` on PATH is the adopted binary. `without` names variables the command's environment must not hold. */
	async function sh(command: string, without: string[] = []) {
		const commandEnv: NodeJS.ProcessEnv = { ...env, PATH: process.env.PATH };
		for (const key of without) delete commandEnv[key];
		const proc = Bun.spawn(["bash", "-c", command], { cwd, env: commandEnv, stdout: "pipe", stderr: "pipe" });
		const [stdout, stderr] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
		return { code: await proc.exited, stdout, stderr };
	}
	/** The close command the delegate's prompt hands it, with the message and the evidence filled in. */
	async function closeAs(system: string) {
		const { close } = assignmentOf(system);
		if (!close) throw new Error(`The delegate's prompt holds no close command:\n${system}`);
		const out = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
		if (out.code) throw new Error(out.stderr);
	}

	/**
	 * What the fake host's storage holds for a session, named once: whether it has saved entries (a pending close, a delegate)
	 * and whether it is flagged as an ended session. `any`: it holds anything at all, so false is a forgotten session.
	 */
	function savedOf(host: OpenCodeInstance, id: string) {
		const keys = [...host.shared.kv.keys()].filter(key => key.includes(`/${id}/`));
		return { any: keys.length > 0, entries: keys.some(key => key.endsWith(SAVED.entries)), ended: keys.some(key => key.endsWith(SAVED.ended)) };
	}
	const forgotten = (host: OpenCodeInstance, id: string) => !savedOf(host, id).any;

	return {
		...store, wrapper, kataCalls, forgetCalls, throttleCloses, kataDown, holdCalls, releaseCalls,
		startHost, startLead, newSession, restart,
		parentOf, ticketRef, childrenOf, itemsOf, closeEvents, labelsOf, sh, closeAs, savedOf, forgotten,
	};
}
