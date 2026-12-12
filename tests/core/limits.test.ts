import { expect, test } from "bun:test";
import { goDurationMs, kataWait, LIMITS } from "../../core/limits";

test("a Go duration is read as Kata's CLI reads it: units, fractions and sums; anything else is no duration", () => {
	expect(goDurationMs("30s")).toBe(30_000);
	expect(goDurationMs("2m")).toBe(120_000);
	expect(goDurationMs("1m30s")).toBe(90_000);
	expect(goDurationMs("1.5s")).toBe(1500);
	expect(goDurationMs("250ms")).toBe(250);
	expect(goDurationMs("1h")).toBe(3_600_000);
	for (const bad of [undefined, "", "30", "s", "-5s", "5 s", "0s", "abc", "1d"]) expect(goDurationMs(bad)).toBeUndefined();
});

test("a fixed wait is its limit, or Kata's own timeout when that is longer, never past what the host's shutdown allows", () => {
	expect(kataWait(1500, undefined)).toBe(1500);
	expect(kataWait(1500, "bogus")).toBe(1500);
	expect(kataWait(3000, "2s")).toBe(3000);
	expect(kataWait(1500, "2s")).toBe(2000);
	expect(kataWait(1500, "2m")).toBe(LIMITS.httpWaitCapMs);
});
