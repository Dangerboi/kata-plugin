import { closeSync, fstatSync, openSync, readSync, realpathSync } from "node:fs";
import path from "node:path";
import { canonicalPathSync } from "../core/canonical-path";
import { TRANSCRIPT_ENV } from "../core/platform";

// omp's session files, which only omp's adapter reads: omp keys a delegate by its session file and exposes no API for another session's header.

// A session file's identity: resolved against `cwd` with symlinks resolved, a file that does not exist yet through its folder.
// Synchronous, since the records are keyed by it.
export const sessionKey = (file: string, cwd: string): string => canonicalPathSync({ path, realpath: realpathSync }, file, cwd);

// The pair `exportTranscript` put in this process's environment.
export function exportedTranscript(): { agent: string; id: string } | undefined {
	const [agent, id] = TRANSCRIPT_ENV.map(name => process.env[name]);
	return agent && id ? { agent, id } : undefined;
}

// The header line of a session file, or undefined while the file is not readable or flushed.
export function headerOf(file: string, debug: (error: unknown) => void): Record<string, unknown> | undefined {
	try {
		const fd = openSync(file, "r"), buffer = Buffer.alloc(4096);
		let length: number;
		try { length = readSync(fd, buffer, 0, buffer.length, 0); } finally { closeSync(fd); }
		for (const line of buffer.toString("utf8", 0, length).split("\n")) if (line.startsWith('{"type":"session"')) return JSON.parse(line);
	} catch (error) {
		// The file may not be flushed yet; try again on the next close.
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error);
	}
	return undefined;
}

// How much of a session file's end is read for a delegate's last report: well past the longest report the core posts.
const TAIL_BYTES = 1 << 20;
// The messages of a session file's end, newest first, each with the time it was written (ms) where the file says. A file that cannot be read has none.
export function* lastMessages(file: string, debug: (error: unknown) => void): Generator<{ role?: unknown; content?: unknown; stopReason?: unknown; at?: number }> {
	let text: string;
	try {
		const fd = openSync(file, "r");
		try {
			const size = fstatSync(fd).size, buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
			text = buffer.toString("utf8", 0, readSync(fd, buffer, 0, buffer.length, size - buffer.length));
		} finally { closeSync(fd); }
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") debug(error);
		return;
	}
	const lines = text.split("\n");
	for (let index = lines.length - 1; index >= 0; index--) {
		// The first line of a cut tail is a fragment, and so is a last one still being written.
		let entry: any;
		try { entry = JSON.parse(lines[index]!); } catch { continue; }
		if (entry?.type !== "message" || !entry.message) continue;
		const { role, content, stopReason, timestamp } = entry.message, at = typeof timestamp === "number" ? timestamp : Date.parse(entry.timestamp);
		yield { role, content, stopReason, ...(Number.isFinite(at) ? { at } : {}) };
	}
}
