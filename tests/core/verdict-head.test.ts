import { expect, test } from "bun:test";
import { projectHead } from "../../core/inbox";
import { delegatesFixture } from "./delegates-fixture";

// A file of its own, so its store's extra events do not slow the verdict reads of the other delegate tests.
const { kata } = delegatesFixture();

// Kata answers at most 1000 events a page, whatever `--limit` asks: a log longer than one page is where a head read by "a short page is the last" stops early.
const KATA_PAGE = 1000;

test("the head of a log longer than one Kata page is its newest event, so a new session's verdict cursor starts there", async () => {
	const events: number[] = [];
	// With the project's own creation event, KATA_PAGE issues are one event more than a page.
	for (let made = 0; made < KATA_PAGE; made += 100) events.push(...await Promise.all(Array.from({ length: 100 }, async (_, i) => (await kata(["create", `Page filler ${made + i}`, "--json"])).event.id as number)));
	const newest = Math.max(...events);
	expect(newest).toBeGreaterThan(KATA_PAGE);
	expect(await projectHead(async args => JSON.stringify(await kata(["events", "--json", ...args.slice(1), "--all"])))).toBe(newest);
}, 120_000);
