import { afterEach, beforeEach, expect, test as bunTest } from "bun:test";
import { mkdtempSync } from "node:fs";
import path from "node:path";
import { throwawayHome } from "../support/isolation";
import { kataWrapper } from "../support/kata-wrapper";
import { assignmentOf, EVIDENCE, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { quote } from "../../core/shell-lex";
import { openCodeHost, type FakeSession, type OpenCodePlugin, type OpenCodeInstance } from "./opencode-host";
import opencode from "../../plugins/opencode/src/kata";
import { meetsMinimum } from "../../core/kata-cli";
import { OPENCODE_KATA_MINIMUM } from "../../plugins/opencode/src/minimum";

// The plugin refuses a Kata older than OPENCODE_KATA_MINIMUM, so a test that starts it runs only against a Kata that meets it (the compatibility job runs the oldest release the other hosts support).
const kataVersion = (() => { try { return JSON.parse(new TextDecoder().decode(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "version", "--json"]).stdout)).version as string; } catch { return ""; } })();
export const kataServes = meetsMinimum(kataVersion, OPENCODE_KATA_MINIMUM) === true;
const skipped = Object.assign((...args: Parameters<typeof bunTest.skip>) => bunTest.skip(...args), { skipIf: () => (...args: Parameters<typeof bunTest.skip>) => bunTest.skip(...args) });
export const test = (kataServes ? bunTest : skipped) as typeof bunTest;

export const PROJECT = "opencodetest";
const AUTHOR = "opencode-builder";

// `--contract=false` (attention hooks only) arrived in Kata 0.26.0; older Kata in the compatibility job skips what needs it.
export const attentionOnly = new TextDecoder().decode(Bun.spawnSync([process.env.KATA_TEST_EXECUTABLE!, "agent-hook", "install", "--help"]).stdout).includes("attention only");

// Kata reads its hook configuration from HOME: a throwaway one, with Kata's OpenCode hook installed in it when asked (its attention hooks only for "attention").
export async function withHome<T>(hook: boolean | "attention", body: () => Promise<T>): Promise<T> {
	const env = throwawayHome(mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, "opencode-home-")));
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
export const statusOf = (child: any) => (child.status === "closed" ? `closed:${child.closed_reason}` : child.metadata?.["todo.status"]);

/**
 * A real Kata for OpenCode adapter tests (`realKata`, adopted, one project) and the pieces they share. The adapter's
 * executable is a recording wrapper (`kataWrapper`) whose switches reset before each test: `throttleCloses` makes `kata close`
 * fail with the sibling throttle, as Kata does after a burst of closes; `kataDown` makes every call fail as when Kata's daemon
 * is unavailable; `holdCalls` makes the calls of one verb (or all) wait until `releaseCalls`, and `landedCalls` lists the held
 * ones that have finished since. `docbank attachments link` is answered by the wrapper (the store has no Docbank); everything
 * else goes to the real binary. Hosts a test starts are shut down after it.
 */
export function openCodeKata(prefix: string) {
	const store = realKata({ prefix, author: AUTHOR, project: PROJECT, adopt: true });
	const { binary, scratch, cwd, qref, sh } = store;

	const wrapper = kataWrapper(scratch, { target: binary, docbank: true });
	const { kataCalls, landedCalls, forgetCalls, throttleCloses, kataDown, holdCalls, releaseCalls } = wrapper;

	const hosts: OpenCodeInstance[] = [];
	beforeEach(() => wrapper.reset());
	afterEach(async () => {
		// A shutdown waits for what a held call blocks.
		releaseCalls();
		await Promise.all(hosts.splice(0).map(host => host.shutdown()));
	});

	async function startHost({ executable = wrapper.path, plugin = opencode, ignoreAbort, version, ...options }: { executable?: string; plugin?: OpenCodePlugin; version?: string | null; [option: string]: unknown } = {}) {
		const host = await openCodeHost({ plugin, directory: cwd, ...(version !== undefined ? { version } : {}), ...(ignoreAbort ? { ignoreAbort: true as const } : {}), options: { executable, author: AUTHOR, ...options } });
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

	async function parentOf(id: string): Promise<any> {
		const list = await store.sessionParents("opencode", id, true);
		expect(list).toHaveLength(1);
		return list[0];
	}
	async function childrenOf(ref: string): Promise<any[]> {
		return [...await store.children(ref)].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
	}
	const itemsOf = async (id: string) => childrenOf(qref(await parentOf(id)));
	const closeEvents = async () => (await store.events()).filter(event => event.type === "issue.closed");

	/** The close command the delegate's prompt hands it, with the message and the evidence filled in. */
	async function closeAs(system: string) {
		const { close } = assignmentOf(system);
		if (!close) throw new Error(`The delegate's prompt holds no close command:\n${system}`);
		const out = await sh(`${close} --message ${quote(MESSAGE)} --evidence ${quote(EVIDENCE[0])}`);
		if (out.code) throw new Error(out.stderr);
	}

	/**
	 * Whether the next setup has work to resume for session `id`: the plugin restarts on the same storage, as after a server
	 * restart, and is shut down once its setup's background work has finished; saved work shows as Kata calls or a read of the
	 * session. Finishing what is saved is part of that restart.
	 */
	async function resumes(host: OpenCodeInstance, id: string) {
		forgetCalls();
		const restarted = await restart(host);
		await restarted.shutdown();
		return kataCalls().length > 0 || restarted.gets.includes(id);
	}

	return {
		...store, wrapper: wrapper.path, kataCalls, landedCalls, forgetCalls, throttleCloses, kataDown, holdCalls, releaseCalls,
		startHost, startLead, newSession, restart,
		parentOf, childrenOf, itemsOf, closeEvents, closeAs, resumes,
	};
}
