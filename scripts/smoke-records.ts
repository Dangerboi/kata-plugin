// The part of the smoke runners that omp loads into its own process through the scripted provider: it imports nothing
// and runs nothing at load. The runner puts these variables into omp's environment and the provider reads them there.
import { existsSync, readFileSync } from "node:fs";

export const SMOKE_ENV = {
	scenario: "KATA_SMOKE_SCENARIO",
	record: "KATA_SMOKE_RECORD",
	prompts: "KATA_SMOKE_PROMPTS",
	tools: "KATA_SMOKE_TOOLS",
	vars: "KATA_SMOKE_VARS",
} as const;

/** The records of a JSONL file the smoke run writes; none while it does not exist yet. */
export function linesIn<T>(file: string | undefined): T[] {
	return file && existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) : [];
}

/** The plan a `todowrite` refusal ends with, from the tool result as the host hands it back: plain text, or a thrown error wrapped as {"error":{"message":...}} (OpenCode). */
export function parseRefusal(text: string): { content: string; status: string; [key: string]: unknown }[] {
	let message = text;
	try { message = JSON.parse(text).error.message; } catch {}
	return JSON.parse(message.slice(message.lastIndexOf('{"todos"'))).todos;
}
