import { expect, test } from "bun:test";
import { applyWrite, headingsOf, phasesOf, renamesOf, titlesOf, type HermesItem, replacedBy } from "../../plugins/hermes/src/todo";
import { itemTicket } from "../../plugins/hermes/core/refs";
import { fixture, hermesTodo } from "./hermes-fixtures";

// The todo_list calls Hermes 1.0.2 made in the capture, in order: each call's args and the list its result returned.
const calls = [0, 1, 2, 3, 4, 5, 6, 7].map(i => fixture("todo", "transform_tool_result", i, {}, kw => kw.tool_name === "todo_list"));
const listAt = (i: number) => (JSON.parse(calls[i].result as string) as { todos: HermesItem[] }).todos;

test("each captured write, applied to the list before it, gives the list Hermes returned: reordered, coerced and settled as Hermes does", () => {
	let list: HermesItem[] = [];
	for (const [i, call] of calls.entries()) {
		const next = applyWrite(list, call.args as Record<string, unknown>);
		if (next === undefined) { expect(i).toBe(4); continue; }
		expect(next).toEqual(listAt(i));
		list = next;
	}
	let modelled: HermesItem[] = [];
	for (const [i, call] of calls.slice(0, 4).entries()) expect(modelled = hermesTodo(modelled, call.args as never) as HermesItem[]).toEqual(listAt(i));
	expect(applyWrite(list, { todos: [{ id: "x", content: " " }] })).toBeUndefined();
	expect(applyWrite(listAt(3), { todos: [{ id: "1", status: "nonsense" }], merge: true })?.[0].status).toBe("completed");
});

test("a heading is a phase, repeated content gets its id, cancelled is abandoned", () => {
	const first = listAt(0), titles = titlesOf(first);
	expect(titles).toEqual({ 1: "Write alpha", h: "Docs", 2: "Write the guide", 3: "Write alpha (3)" });
	expect(phasesOf(first, titles)).toEqual([
		{ name: "Plan", unnamed: true, tasks: [{ content: "Write alpha", status: "pending" }, { content: "Write alpha (3)", status: "pending" }] },
		{ name: "Docs", tasks: [{ content: "Write the guide", status: "pending" }] },
	]);
	// An item under no heading is under no named phase, in a list with headings or without.
	expect(phasesOf([first[0]!], titles)).toEqual([{ name: "Plan", unnamed: true, tasks: [{ content: "Write alpha", status: "pending" }] }]);
	const last = listAt(3);
	expect(phasesOf(last, titlesOf(last))[1]).toEqual({ name: "Docs", tasks: [{ content: "Write the user guide", status: "abandoned" }] });
});

test("a title keeps to its id and a rename by id is one rename", () => {
	const merged = listAt(1), renamed = listAt(2);
	const before = titlesOf(merged), after = titlesOf(renamed, merged, before);
	expect(renamesOf(before, after, true, new Map())).toEqual([{ id: "2", from: "Write the guide", to: "Write the user guide" }]);
	// The first of two items with one content keeps the bare title even when the second comes first later.
	const swapped = [merged[3], merged[0], merged[1], merged[2]];
	expect(titlesOf(swapped, merged, before)).toEqual(before);
	const phases = (items: HermesItem[]) => phasesOf(items, titlesOf(items));
	// A merge that gives an item a subtask turns it into a heading: its task leaves the plan, which the core's list refusal reads as a task left out.
	const nested = applyWrite(listAt(1), { todos: [{ id: "1a", content: "Alpha part", parent: "1" }], merge: true })!;
	const titles = (items: HermesItem[]) => phases(items).flatMap(phase => phase.tasks.map(task => task.content));
	const heading = listAt(1).find(item => item.id === "1")!.content;
	expect(titles(listAt(1))).toContain(heading);
	expect(titles(nested)).not.toContain(heading);
});

test("a title already taken by another item gets the id, and a renumbered list renames nothing", () => {
	const items: HermesItem[] = [{ id: "a", content: "X (2)", status: "pending" }, { id: "2", content: "X", status: "pending" }, { id: "3", content: "X", status: "pending" }];
	expect(new Set(Object.values(titlesOf(items))).size).toBe(3);
	const before: HermesItem[] = [{ id: "1", content: "First", status: "pending" }, { id: "2", content: "Second", status: "pending" }];
	const after: HermesItem[] = [{ id: "1", content: "New", status: "pending" }, { id: "2", content: "First", status: "pending" }, { id: "3", content: "Second", status: "pending" }];
	const old = titlesOf(before);
	expect(renamesOf(old, titlesOf(after, before, old), false, new Map())).toEqual([]);
	// A title a rename left behind is not taken by a new item: Kata would hand it the renamed issue.
	expect(titlesOf([{ id: "9", content: "First", status: "pending" }], [], {}, { First: "1" })).toEqual({ 9: "First (9)" });
	// The id that left it does not take it back either: a new create under it would replay the renamed issue.
	expect(titlesOf([{ id: "1", content: "First", status: "pending" }], [], {}, { First: "1" })).toEqual({ 1: "First (1)" });
	// Text that is no JSON array is one item, left as text: Hermes's store makes an invalid item of it.
	expect(applyWrite([], { todos: JSON.stringify({ id: "1", content: "Fix bug" }) })).toEqual([{ id: "?", content: "(invalid item)", status: "pending" }]);
	// Ids and contents that name Object's own members are plain text.
	expect(titlesOf([{ id: "constructor", content: "toString", status: "pending" }])).toEqual({ constructor: "toString" });
	// A merge with an element that is no object is an error in Hermes, which keeps what the elements before it changed.
	expect(applyWrite([{ id: "1", content: "A", status: "pending" }], { todos: [{ id: "1", status: "completed" }, "x", { id: "2", content: "B" }], merge: true }))
		.toEqual([{ id: "1", content: "A", status: "completed" }]);
	expect(renamesOf({}, { constructor: "Item" }, false, new Map())).toEqual([]);
	// Any value Python counts as true merges.
	expect(applyWrite([{ id: "1", content: "Kept", status: "pending" }], { todos: [{ id: "1", status: "completed" }], merge: 1 })).toEqual([{ id: "1", content: "Kept", status: "completed" }]);
	// An object where Hermes wants a list is a one-item list, as Hermes's coercion makes it.
	expect(applyWrite([], { todos: { id: "3", content: "Lone" } })).toEqual([{ id: "3", content: "Lone", status: "pending" }]);
});

test("a heading that lost its last child is still a heading", () => {
	const heading: HermesItem = { id: "h", content: "Docs", status: "pending" };
	const before = headingsOf([heading, { id: "c", content: "Write the guide", status: "pending", parent: "h" }]);
	const after = headingsOf([heading], before);
	expect(phasesOf([heading], titlesOf([heading]), after)).toEqual([]);
	// Another item under the same id is a task.
	expect(headingsOf([{ ...heading, content: "Ship" }], before)).toEqual({});
});

const ticketsOf = (...titles: string[]) => new Map(titles.flatMap(title => { const item = itemTicket(title); return item ? [[title, item.ref] as const] : []; }));

test.each([
	["a word added", "Write the guide", "Write the user guide", false, true],
	["half the words kept, though the work may differ", "Write parser tests", "Write lexer tests", false, true],
	["synonyms in a replacement", "Fix login", "Repair authentication", false, false],
	["synonyms in a merge", "Fix login", "Repair authentication", true, true],
	["a merge that reuses the id for other work", "Fix login", "Rotate the signing keys", true, true],
	["one word shared with a long title", "Fix bug", "Investigate flaky bug in the scheduler under load", false, false],
	["no word long enough to compare", "Do QA", "Do UX", false, false],
	["words in another script", "Исправить вход пользователя", "Исправить вход админа", false, true],
	["one ticket, another action", "demo#ab12: Fix the login", "demo#ab12: Repair authentication", false, true],
	["another ticket", "demo#ab12: Fix login", "demo#cd34: Fix login", true, false],
	["a ticket added to a plain item", "Fix login", "demo#ab12: Fix login", true, false],
	["a ticket taken off an item", "demo#ab12: Fix login", "Fix login", true, false],
])("a changed title under a kept id, %s: renamed or not", (_, from, to, merge, renamed) => {
	expect(renamesOf({ 1: from }, { 1: to }, merge, ticketsOf(from, to)).length).toBe(renamed ? 1 : 0);
});

test("a list numbered from 1 again leaves every plain title it dropped, a merge or a plain removal none", () => {
	const old = { 1: "Draft the release notes", 2: "demo#ab12: Fix login", 3: "Tag the build" };
	expect(replacedBy(old, { 1: "Investigate the flaky test" }, [], ticketsOf(...Object.values(old)))).toEqual(["Draft the release notes", "Tag the build"]);
	expect(replacedBy(old, { 3: "Tag the build" }, [], ticketsOf(...Object.values(old)))).toEqual([]);
});

test("a ticket item whose written ref reads as another ticket ref now is still renamed, not replaced", () => {
	const from = "old#ab12: Fix login", to = "old#ab12: Repair authentication";
	expect(renamesOf({ 1: from }, { 1: to }, false, new Map([[from, "new#ab12"], [to, "old#ab12"]])).length).toBe(1);
});
