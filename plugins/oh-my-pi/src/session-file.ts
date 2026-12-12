import { closeSync, openSync, readSync, realpathSync } from "node:fs";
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
