import { createInterface } from "node:readline";
import { createSidecar, type Extra, type Init, type Sidecar } from "./sidecar";
import { PLUGIN_VERSION } from "./version";

// The sidecar's process: one NDJSON request per stdin line, `{id, type, data, cwd, surface}`, one reply per stdout line, `{id, value}` or
// `{id, error}`, written when its request settles (so replies may come out of order: the id pairs them). The first request is `hello`,
// which creates the sidecar. stdin closing means Hermes is gone: the sidecar drains and exits.
type Request = { id: number; type: string; data: Record<string, unknown>; cwd: string; surface: Extra["surface"]; oneshot?: boolean };

let sidecar: Sidecar | undefined;
const reply = (message: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(message)}\n`);
const pending = new Set<Promise<unknown>>();
// Hermes gone, a reply has no reader: the write fails (EPIPE) and the drain still runs.
process.stdout.on("error", () => {});
// The terminal's Ctrl+C reaches every process of its group, this one too on Windows (which has no new session for it): Hermes
// decides what an interrupt means, and the sidecar ends when Hermes closes its stdin.
process.on("SIGINT", () => {});

async function answer(request: Request): Promise<unknown> {
	if (request.type === "hello") {
		sidecar ??= createSidecar(request.data as Init);
		return { version: PLUGIN_VERSION };
	}
	if (!sidecar) throw new Error("hello must come first");
	return sidecar.handle(request.type, request.data ?? {}, { cwd: request.cwd || process.cwd(), surface: request.surface ?? "local", oneshot: request.oneshot === true });
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", line => {
	if (!line.trim()) return;
	let request: Request;
	try { request = JSON.parse(line); } catch { return; }
	const work = answer(request).then(value => reply({ id: request.id, value: value ?? null }), error => reply({ id: request.id, error: error instanceof Error ? error.message : String(error) }));
	pending.add(work);
	void work.finally(() => pending.delete(work));
});
lines.on("close", () => {
	void Promise.all(pending).then(() => sidecar?.drain()).finally(() => process.exit(0));
});
