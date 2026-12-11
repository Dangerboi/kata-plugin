import { expect, test } from "bun:test";
import { applyWrite, opsOf, phasesOf, renamesOf, resultList, titlesOf, type HermesItem } from "../plugins/hermes/sidecar/todo";
import { fixture } from "./hermes-fixtures";

// The todo_list calls Hermes 1.0.2 made in the capture, in order: each call's args and the list its result returned.
const calls = [0, 1, 2, 3, 4].map(i => fixture("todo", "transform_tool_result", i, {}, kw => kw.tool_name === "todo_list"));
const listAt = (i: number) => resultList(calls[i].result)!.items;

test("each captured write, applied to the list before it, gives the list Hermes returned", () => {
	let list: HermesItem[] = [];
	for (const [i, call] of calls.entries()) {
		const next = applyWrite(list, call.args as Record<string, unknown>);
		if (next === undefined) { expect(i).toBe(4); continue; }
		expect(next).toEqual(listAt(i));
		list = next;
	}
	expect(applyWrite(list, { todos: [{ id: "x", content: " " }] })).toBeUndefined();
	expect(applyWrite(list, { todos: [{ id: "1", status: "nonsense" }], merge: true })?.[0].status).toBe("completed");
});

test("a heading is a phase, repeated content gets its id, cancelled is abandoned", () => {
	const first = listAt(0), titles = titlesOf(first);
	expect(titles).toEqual({ 1: "Write alpha", h: "Docs", 2: "Write the guide", 3: "Write alpha (3)" });
	expect(phasesOf(first, titles)).toEqual([
		{ name: "Plan", tasks: [{ content: "Write alpha", status: "pending" }, { content: "Write alpha (3)", status: "pending" }] },
		{ name: "Docs", tasks: [{ content: "Write the guide", status: "pending" }] },
	]);
	const last = listAt(3);
	expect(phasesOf(last, titlesOf(last))[1]).toEqual({ name: "Docs", tasks: [{ content: "Write the user guide", status: "abandoned" }] });
});

test("a title keeps to its id, a rename by id is one rename, and the ops a write makes", () => {
	const merged = listAt(1), renamed = listAt(2);
	const before = titlesOf(merged), after = titlesOf(renamed, merged, before);
	expect(renamesOf(before, after)).toEqual([{ from: "Write the guide", to: "Write the user guide" }]);
	// The first of two items with one content keeps the bare title even when the second comes first later.
	const swapped = [merged[3], merged[0], merged[1], merged[2]];
	expect(titlesOf(swapped, merged, before)).toEqual(before);
	const phases = (items: HermesItem[]) => phasesOf(items, titlesOf(items));
	expect(opsOf(phases(listAt(0)), phases(listAt(1)), false)).toEqual(["start"]);
	expect(opsOf(phases(listAt(2)), phases(listAt(3)), true)).toEqual(["init", "done", "drop"]);
	expect(opsOf([], phases(listAt(0)), true)).toEqual([]);
});
