import { expect } from "bun:test";
import { missingRules } from "../../scripts/required-rules";

// Asserts that `text` carries each named rule of scripts/required-rules.ts, whatever its wording.
export function expectRules(text: string, ...ids: string[]): void {
	expect(missingRules(text, ids)).toEqual([]);
}
