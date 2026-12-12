import { describe, expect, test } from "bun:test";
import { guardedCall, nativeChange, nativeTargets } from "../../plugins/oh-my-pi/src/todo-call";
import type { NativePhase } from "../../core/native-mirror";

describe("nativeTargets", () => {
	const known = new Set(["Fix parser", "Write tests", "a, b", "x"]);

	test("nothing names no target", () => {
		expect(nativeTargets(known, undefined)).toEqual([]);
		expect(nativeTargets(known, "")).toEqual([]);
	});

	test("a verbatim task name is one target even when it holds a delimiter", () => {
		expect(nativeTargets(known, "a, b")).toEqual(["a, b"]);
		expect(nativeTargets(known, "Fix parser")).toEqual(["Fix parser"]);
	});

	test("a delimiter splits when every part names a task", () => {
		expect(nativeTargets(known, "Fix parser;Write tests")).toEqual(["Fix parser", "Write tests"]);
		expect(nativeTargets(known, "Fix parser\nWrite tests")).toEqual(["Fix parser", "Write tests"]);
		expect(nativeTargets(known, "Fix parser, Write tests")).toEqual(["Fix parser", "Write tests"]);
	});

	test("whitespace splits only when every part names a task", () => {
		const words = new Set(["x", "y"]);
		expect(nativeTargets(words, "x y")).toEqual(["x", "y"]);
		expect(nativeTargets(words, "x z")).toEqual(["x z"]);
	});

	test("quotes around a part are stripped", () => {
		expect(nativeTargets(known, `"Fix parser", 'Write tests'`)).toEqual(["Fix parser", "Write tests"]);
		expect(nativeTargets(known, "`Fix parser`;Write tests")).toEqual(["Fix parser", "Write tests"]);
	});

	test("a string naming no task stays one target", () => {
		expect(nativeTargets(known, "nothing here; or here")).toEqual(["nothing here; or here"]);
	});

	test("an array is split per entry", () => {
		expect(nativeTargets(known, ["x", "Fix parser;Write tests"])).toEqual(["x", "Fix parser", "Write tests"]);
	});
});

describe("nativeChange", () => {
	const previous: NativePhase[] = [{ name: "Build", tasks: [{ content: "Fix parser", status: "in_progress" }, { content: "Write tests", status: "pending" }] }, { name: "Ship", tasks: [{ content: "Release", status: "pending" }] }];
	const names = (phases: NativePhase[]) => phases.flatMap(phase => phase.tasks.map(task => `${task.content}:${task.status}`));

	test("done, drop and start set the status of the tasks they name, in the phases omp holds", () => {
		expect(names(nativeChange(previous, [], { op: "done", task: "Fix parser" })!.next)).toEqual(["Fix parser:completed", "Write tests:pending", "Release:pending"]);
		expect(names(nativeChange(previous, [], { op: "drop", task: "Fix parser;Write tests" })!.next)).toEqual(["Fix parser:abandoned", "Write tests:abandoned", "Release:pending"]);
		expect(names(nativeChange(previous, [], { op: "start", task: "Write tests" })!.next)).toEqual(["Fix parser:in_progress", "Write tests:in_progress", "Release:pending"]);
	});

	test("a phase names all its tasks, and rm takes them out of the list", () => {
		expect(names(nativeChange(previous, [], { op: "done", phase: "Build" })!.next)).toEqual(["Fix parser:completed", "Write tests:completed", "Release:pending"]);
		expect(names(nativeChange(previous, [], { op: "rm", task: "Release" })!.next)).toEqual(["Fix parser:in_progress", "Write tests:pending"]);
	});

	test("a task only Kata's plan holds can be named: it counts as pending before the call and as the call leaves it after", () => {
		const change = nativeChange(previous, ["Kata only"], { op: "done", task: "Kata only" })!;
		expect(names(change.previous)).toContain("Kata only:pending");
		expect(names(change.next)).toContain("Kata only:completed");
	});

	test("an init keeps the status of a task the list already held and starts the others pending", () => {
		const change = nativeChange(previous, [], { list: [{ phase: "Plan", items: ["Fix parser", "Brand new"] }] })!;
		expect(change.op).toBe("init");
		expect(names(change.next)).toEqual(["Fix parser:in_progress", "Brand new:pending"]);
		expect(nativeChange(previous, [], { op: "init" })).toBeUndefined();
	});

	test("the op omp would infer decides what is checked: items with a phase append, items alone init while the list has no phases", () => {
		expect(nativeChange(previous, [], { items: ["x"], phase: "Build" })).toBeUndefined();
		expect(guardedCall({ items: ["x"] })).toBe(true);
		expect(nativeChange(previous, [], { items: ["x"] })).toBeUndefined();
		expect(nativeChange([], [], { items: ["x"] })!.op).toBe("init");
		expect(guardedCall({ op: "view" })).toBe(false);
		expect(guardedCall(null)).toBe(false);
	});
});
