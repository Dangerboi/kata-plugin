import { expect, test } from "bun:test";
import type { HostContext, HostEvent } from "../../plugins/opencode/src/host-api";
import { createSeam } from "../../plugins/opencode/src/seam";

const EVENT = "session.execution.succeeded";

// The seam reads only these members of the host context and the `sessionID` of an event's data: the one cast at the boundary.
const host = (ctx: ReturnType<typeof fakeCtx>) => ctx as unknown as HostContext;
const eventOf = (data: Record<string, unknown>) => ({ type: EVENT, data }) as unknown as HostEvent;

function fakeCtx() {
	const rows = new Map<string, unknown>();
	return {
		location: { directory: "/tmp/opencode-seam-test" },
		storage: {
			get: async (key: string) => rows.get(key),
			set: async (key: string, value: unknown) => void rows.set(key, value),
			remove: async (key: string) => void rows.delete(key),
			scan: async () => ({ entries: [] as { key: string; value: unknown }[] }),
		},
		session: { get: async () => ({}) },
	};
}

test("events still queued when the cleanup gives up are dropped, and the handler already running finishes", async () => {
	const registry = createSeam(host(fakeCtx()), {} as any);
	const gate = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	const handled: string[] = [];
	registry.seam.events([EVENT], async event => {
		const label = event.data.label as string;
		if (label === "running") { entered.resolve(); await gate.promise; }
		handled.push(label);
	});
	for (const label of ["running", "late"]) registry.dispatchEvent(eventOf({ sessionID: "oc-1", label }));
	await entered.promise;
	registry.abandon();
	gate.resolve();
	await registry.eventsHandled();
	expect(handled).toEqual(["running"]);
});

test("without an abandon every dispatched event is handled", async () => {
	const registry = createSeam(host(fakeCtx()), {} as any);
	const handled: string[] = [];
	registry.seam.events([EVENT], event => void handled.push(event.data.label as string));
	for (const label of ["a", "b"]) registry.dispatchEvent(eventOf({ sessionID: "oc-1", label }));
	await registry.eventsHandled();
	expect(handled).toEqual(["a", "b"]);
});

test("every before handler sees the input the agent wrote, whichever replaced it, and the replacement reaches the host after the last", async () => {
	const registry = createSeam(host(fakeCtx()), {} as any);
	const seen: unknown[] = [];
	registry.seam.before(event => { event.input = { command: "rewritten" }; });
	registry.seam.before(event => void seen.push(event.input));
	const event = { tool: "shell", sessionID: "oc-1", input: { command: "written" } };
	await registry.hooks.before(event as never);
	expect(seen).toEqual([{ command: "written" }]);
	expect(event.input).toEqual({ command: "rewritten" });
});
