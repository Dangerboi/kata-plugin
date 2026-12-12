import { expect, test } from "bun:test";
import { projectHead } from "../../core/inbox";
import { delegatesFixture } from "./delegates-fixture";

// A file of its own, so its store's 1100 extra events do not slow the verdict reads of the other delegate tests.
const { kata } = delegatesFixture();

// Kata answers at most 1000 events a page, whatever `--limit` asks: a log longer than one page is where a head read by "a short page is the last" stops early.
test("the head of a log longer than one Kata page is its newest event, so a new session's verdict cursor starts there", async () => {
	for (let made = 0; made < 1100; made += 100) await Promise.all(Array.from({ length: 100 }, (_, i) => kata(["create", `Page filler ${made + i}`, "--json"])));
	const readAll = async (args: string[]) => JSON.stringify(await kata(["events", "--json", ...args.slice(1), "--all"]));
	let newest = 0;
	for (let after = 0;;) {
		const page = JSON.parse(await readAll(["events", "--after", String(after), "--limit", "1000"]));
		if (!page.events.length) break;
		after = newest = page.next_after_id;
	}
	expect(newest).toBeGreaterThan(1000);
	expect(await projectHead(readAll)).toBe(newest);
}, 120_000);
