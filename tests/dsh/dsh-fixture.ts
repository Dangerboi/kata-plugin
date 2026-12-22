import { afterEach, beforeEach, expect } from "bun:test";
import path from "node:path";
import { EVIDENCE, MESSAGE, realKata, unique } from "../support/kata-fixture";
import { kataWrapper } from "../support/kata-wrapper";
import { dshHost, type DshHost } from "./dsh-host";
import * as dsh from "../../plugins/dsh/src/kata";

// The store, the recording Kata wrapper, the hooks and the helpers the tests/dsh/dsh*.test.ts files share.
export const PROJECT = "dshtest";
export const AUTHOR = "dsh-builder";
export const todos = (...items: [string, string][]) => ({ todos: items.map(([content, status]) => ({ content, status })) });

/** Call it once at the top of a test file: it registers that file's hooks, so every file gets its own store. */
export function dshFixture() {
	const store = realKata({ prefix: "dsh", author: AUTHOR, project: PROJECT, adopt: true });
	const { cwd, show, kata, sessionParents, commentsOf, binary, qref, sh } = store;

	// The adapter's executable: the real binary, behind a wrapper that records every call.
	const kataBehind = kataWrapper(store.scratch, { target: binary, name: "dsh-kata" });
	const { kataCalls } = kataBehind, wrapper = kataBehind.path;

	// What the plugin writes for the person goes to stderr; the tests read it and keep the run's own output clean.
	const stderr: string[] = [];
	const realError = console.error;
	beforeEach(() => { stderr.length = 0; console.error = (...parts: unknown[]) => { stderr.push(parts.join(" ")); }; });

	const hosts: DshHost[] = [];
	// Every test also watches the process for a rejection nobody handled: dsh treats one as a fatal load failure and exits, so a plugin
	// that leaks one ends the user's turn. The fake host records what the process reports; a leak lands in the test that raised it.
	afterEach(async () => {
		// The teardown is part of what must not leak: errors are read after it ran.
		const all = hosts.splice(0);
		await Promise.all(all.map(host => host.shutdown()));
		const leaked = all.flatMap(host => host.errors);
		console.error = realError;
		kataBehind.reset();
		expect(leaked).toEqual([]);
	});

	async function startLead(config: Record<string, unknown> = {}, storage?: Map<string, Map<string, unknown>>) {
		const host = dshHost({ cwd, config: { executable: wrapper, debugFile: path.join(store.scratch, "dsh-debug.log"), ...config }, storage });
		hosts.push(host);
		await host.start(dsh);
		const id = `session-${unique()}`;
		await host.createLead(id);
		return { host, id };
	}
	// Shuts a host down inside its test, so what the teardown wrote or leaked is read there.
	async function finish(host: DshHost) {
		await host.shutdown();
		hosts.splice(hosts.indexOf(host), 1);
		expect(host.errors).toEqual([]);
	}

	async function planOf(id: string) {
		const [parent] = await sessionParents("dsh", id, true);
		const children = [...(await show(qref(parent))).children ?? []].sort((a: any, b: any) => Date.parse(a.created_at) - Date.parse(b.created_at));
		return { parent, children };
	}
	const close = (ref: string) => kata(["close", ref, "--done", "--message", MESSAGE, "--evidence", EVIDENCE[0], "--json"]);

	return { store, cwd, show, kata, sessionParents, commentsOf, binary, qref, sh, kataBehind, kataCalls, wrapper, stderr, hosts, startLead, finish, planOf, close };
}
