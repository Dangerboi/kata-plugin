import { readFileSync } from "node:fs";
import path from "node:path";

// What Hermes 1.0.2 passed its plugin hooks, as scripts/hermes-capture.ts recorded it (tests/fixtures/hermes/README.md).
const DIR = path.join(import.meta.dir, "fixtures/hermes/1.0.2");
type Call = { hook: string; kwargs: Record<string, unknown> };
const cache = new Map<string, Call[]>();
const calls = (scenario: string): Call[] => {
	let known = cache.get(scenario);
	if (!known) cache.set(scenario, known = readFileSync(path.join(DIR, `${scenario}.jsonl`), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)));
	return known;
};

/** The kwargs of the `index`th `hook` call of `scenario` (counting only calls `where` accepts), with `overrides` merged in. */
export function fixture(scenario: string, hook: string, index = 0, overrides: Record<string, unknown> = {}, where: (kwargs: Record<string, unknown>) => boolean = () => true): Record<string, unknown> {
	const found = calls(scenario).filter(call => call.hook === hook && where(call.kwargs))[index];
	if (!found) throw new Error(`${scenario} has no ${hook} call #${index}`);
	return { ...structuredClone(found.kwargs), ...overrides };
}
