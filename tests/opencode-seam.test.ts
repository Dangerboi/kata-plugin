import { expect, test } from "bun:test";
import { createSeam } from "../plugins/opencode/seam";

const EVENT = "session.execution.succeeded";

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
	const registry = createSeam(fakeCtx(), {} as any);
	const gate = Promise.withResolvers<void>();
	const handled: string[] = [];
	registry.seam.events([EVENT], async event => {
		const label = (event as any).data.label as string;
		if (label === "running") await gate.promise;
		handled.push(label);
	});
	for (const label of ["running", "late"]) registry.dispatchEvent({ type: EVENT, data: { sessionID: "oc-1", label } });
	await Bun.sleep(50);
	registry.abandon();
	gate.resolve();
	await registry.eventsHandled();
	expect(handled).toEqual(["running"]);
});

test("without an abandon every dispatched event is handled", async () => {
	const registry = createSeam(fakeCtx(), {} as any);
	const handled: string[] = [];
	registry.seam.events([EVENT], event => void handled.push((event as any).data.label));
	for (const label of ["a", "b"]) registry.dispatchEvent({ type: EVENT, data: { sessionID: "oc-1", label } });
	await registry.eventsHandled();
	expect(handled).toEqual(["a", "b"]);
});
