import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { diffTodoList as diffList, listOf, type ListItem, type ListOp, type ListStatus } from "../../core/list-diff";
import { diffNativeList, type NativeItem, type NativeStatus, type NativeStep } from "../../core/native-mirror";
import type { PlanItem } from "../../core/plan-copies";
import { proofMessage, proofProblem, type Task } from "../../core/model";

const diffTodoList = (plan: PlanItem[], accepted: ReadonlySet<string>, incoming: readonly ListItem[]) => diffList(plan, accepted, incoming, { tool: "todowrite" });

const LONG = "Changed the parser and verified it with the unit tests";
const refusedWith = (problems: string[], ...phrases: string[]) => { expect(problems).toHaveLength(1); for (const phrase of phrases) expect(problems[0]).toContain(phrase); };
const none = new Set<string>();
const ops = (plan: PlanItem[], incoming: ListItem[], accepted = none) => {
	const result = diffTodoList(plan, accepted, incoming);
	if (!("ops" in result)) throw new Error(result.refusal);
	return result.ops;
};
const refusal = (plan: PlanItem[], incoming: ListItem[], accepted = none) => {
	const result = diffTodoList(plan, accepted, incoming);
	if ("ops" in result) throw new Error(`expected refusal, got ${JSON.stringify(result.ops)}`);
	return result;
};

describe("listOf", () => {
	test("maps Kata statuses to list statuses", () => {
		expect(listOf([
			{ content: "a", status: "pending" }, { content: "b", status: "in_progress" },
			{ content: "c", status: "blocked", blocker: "waiting" }, { content: "d", status: "completed" }, { content: "e", status: "abandoned" },
		])).toEqual([
			{ content: "a", status: "pending" }, { content: "b", status: "in_progress" },
			{ content: "c", status: "in_progress", blocker: "waiting" }, { content: "d", status: "completed" }, { content: "e", status: "cancelled" },
		]);
	});
});

describe("diffTodoList", () => {
	test("an unchanged list yields no ops", () => {
		const plan: PlanItem[] = [{ content: "a", status: "pending" }, { content: "b", status: "blocked", blocker: "x" }, { content: "c", status: "completed" }];
		expect(ops(plan, listOf(plan))).toEqual([]);
	});

	test("blank and duplicate content are refused", () => {
		const r = refusal([], [{ content: "  ", status: "pending" }, { content: "a", status: "pending" }, { content: "a", status: "pending" }]);
		expect(r.problems).toHaveLength(2);
		expect(r.problems[0]).toContain("blank");
		expect(r.problems[1]).toContain("\"a\"");
		expect(r.problems[1]).toContain("more than once");
	});

	test("new items become one append, then start, done or block", () => {
		const plan: PlanItem[] = [];
		expect(ops(plan, [{ content: "a", status: "pending" }, { content: "b", status: "in_progress" }])).toEqual([
			{ op: "append", items: ["a", "b"] }, { op: "start", task: "b" },
		]);
		expect(ops(plan, [{ content: "a", status: "completed", message: LONG, evidence: ["test:bun test"] }])).toEqual([
			{ op: "append", items: ["a"] }, { op: "done", task: "a", message: LONG, evidence: ["test:bun test"] },
		]);
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker: "needs review" }])).toEqual([
			{ op: "append", items: ["a"] }, { op: "block", task: "a", reason: "needs review" },
		]);
	});

	test("a new item sent as cancelled is refused", () => {
		expect(refusal([], [{ content: "a", status: "cancelled", reason: "no" }]).problems[0]).toContain("leave it out instead");
	});

	test("a new completed item still needs its proof", () => {
		expect(refusal([], [{ content: "a", status: "completed" }]).problems[0]).toContain("without a message");
	});

	test("closed items accept only their closed status and ignore extra fields", () => {
		const plan: PlanItem[] = [{ content: "a", status: "completed" }, { content: "b", status: "abandoned" }];
		expect(ops(plan, [{ content: "a", status: "completed", message: "x", evidence: [] , blocker: "b" }, { content: "b", status: "cancelled", reason: "r" }])).toEqual([]);
		const [a, b] = refusal(plan, [{ content: "a", status: "pending" }, { content: "b", status: "completed", message: LONG, evidence: ["e"] }]).problems;
		expect(a).toContain("\"a\" is already completed in Kata and cannot be sent as pending");
		expect(b).toContain("\"b\" is already cancelled in Kata and cannot be sent as completed");
	});

	test("a finished step sent back as pending is refused with both ways to do it again; a ticket item only with a new title", () => {
		const plan: PlanItem[] = [{ content: "a", status: "completed", ref: "p#abcd" }, { content: "t#wxyz: ship", status: "completed", ref: "t#wxyz", ticket: true }];
		const [plain, ticket] = refusal(plan, [{ content: "a", status: "pending" }, { content: "t#wxyz: ship", status: "pending" }]).problems;
		expect(plain).toContain("kata reopen p#abcd");
		expect(plain).toContain("new title");
		expect(ticket).not.toContain("kata reopen");
		expect(ticket).toContain("new title");
	});

	test("a reopened task sent completed is refused, not closed with the resent proof; sent in_progress it starts", () => {
		const plan: PlanItem[] = [{ content: "a", status: "pending", ref: "p#abcd", reopened: "completed" }];
		refusedWith(refusal(plan, [{ content: "a", status: "completed", message: LONG, evidence: ["test:bun test"] }]).problems, "\"a\"", "reopened", "in_progress");
		expect(ops(plan, [{ content: "a", status: "in_progress" }])).toEqual([{ op: "start", task: "a" }]);
		expect(ops(plan, [{ content: "a", status: "pending" }])).toEqual([]);
		expect(ops(plan, [{ content: "a", status: "cancelled", reason: "no longer wanted" }])).toEqual([{ op: "drop", task: "a", message: "no longer wanted" }]);
	});

	test("a task reopened after it was dropped is not dropped again by a resent cancelled, and can still be completed", () => {
		const plan: PlanItem[] = [{ content: "a", status: "pending", ref: "p#abcd", reopened: "abandoned" }];
		refusedWith(refusal(plan, [{ content: "a", status: "cancelled", reason: "the old reason" }]).problems, "\"a\"", "reopened", "in_progress");
		expect(ops(plan, [{ content: "a", status: "completed", message: LONG, evidence: ["test:bun test"] }])).toEqual([{ op: "done", task: "a", message: LONG, evidence: ["test:bun test"] }]);
		expect(ops(plan, [{ content: "a", status: "in_progress" }])).toEqual([{ op: "start", task: "a" }]);
	});

	test("completing an open item needs evidence and a message; a short message passes the gate and is extended by the core", () => {
		const plan: PlanItem[] = [{ content: "a", status: "in_progress" }];
		expect(ops(plan, [{ content: "a", status: "completed", message: LONG, evidence: ["commit:abc"] }])).toEqual([
			{ op: "done", task: "a", message: LONG, evidence: ["commit:abc"] },
		]);
		expect(ops(plan, [{ content: "a", status: "completed", message: "short", evidence: ["commit:abc"] }])).toEqual([
			{ op: "done", task: "a", message: "short", evidence: ["commit:abc"] },
		]);
		refusedWith(refusal(plan, [{ content: "a", status: "completed", evidence: ["e"] }]).problems, "\"a\"", "without a message");
		refusedWith(refusal(plan, [{ content: "a", status: "completed", message: `   ${" ".repeat(60)}`, evidence: ["e"] }]).problems, "without a message");
		refusedWith(refusal(plan, [{ content: "a", status: "completed", message: "short", evidence: [] }]).problems, "\"a\"", "without evidence");
		refusedWith(refusal(plan, [{ content: "a", status: "completed", message: LONG, evidence: [] }]).problems, "\"a\"", "without evidence");
	});

	test("a refusal for missing evidence carries what the seen callback names for the item; a message alone does not", () => {
		const plan: PlanItem[] = [{ content: "a", status: "in_progress" }];
		const line = "Kata: seen since this task started: test:bun test (exit 0). Pass one as evidence if it proves the work.";
		const seen = (item: ListItem) => (item.content === "a" ? line : undefined);
		const problems = (incoming: ListItem[]) => { const r = diffList(plan, none, incoming, { tool: "todowrite" }, seen); if ("ops" in r) throw new Error("expected refusal"); return r.problems; };
		refusedWith(problems([{ content: "a", status: "completed", message: LONG, evidence: [] }]), "\"a\"", "without evidence", `\n  ${line}`);
		refusedWith(problems([{ content: "a", status: "completed", message: " ", evidence: [] }]), "\"a\"", "without a message", "and evidence", `\n  ${line}`);
		const bare = problems([{ content: "a", status: "completed", evidence: ["e"] }]);
		refusedWith(bare, "\"a\"", "without a message");
		expect(bare[0]).not.toContain("seen since");
	});

	test("cancelling an open item needs a reason and becomes drop", () => {
		const plan: PlanItem[] = [{ content: "a", status: "pending" }];
		expect(ops(plan, [{ content: "a", status: "cancelled", reason: "not needed" }])).toEqual([{ op: "drop", task: "a", message: "not needed" }]);
		refusedWith(refusal(plan, [{ content: "a", status: "cancelled", reason: " " }]).problems, "\"a\"", "without a reason");
	});

	test("open item transitions", () => {
		const pending: PlanItem[] = [{ content: "a", status: "pending" }];
		expect(ops(pending, [{ content: "a", status: "in_progress" }])).toEqual([{ op: "start", task: "a" }]);
		expect(ops(pending, [{ content: "a", status: "pending", blocker: "w" }])).toEqual([{ op: "block", task: "a", reason: "w" }]);
		expect(ops(pending, [{ content: "a", status: "in_progress", blocker: "w" }])).toEqual([{ op: "block", task: "a", reason: "w" }]);
		const started: PlanItem[] = [{ content: "a", status: "in_progress" }];
		expect(ops(started, [{ content: "a", status: "in_progress", blocker: "w" }])).toEqual([{ op: "block", task: "a", reason: "w" }]);
		refusedWith(refusal(started, [{ content: "a", status: "pending" }]).problems, "keep it in_progress", "set blocker");
	});

	test("blocked item transitions", () => {
		const plan: PlanItem[] = [{ content: "a", status: "blocked", blocker: "old" }];
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker: "new text" }])).toEqual([{ op: "block", task: "a", reason: "new text" }]);
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker: "old" }])).toEqual([]);
		expect(ops(plan, [{ content: "a", status: "in_progress" }])).toEqual([{ op: "unblock", task: "a" }, { op: "start", task: "a" }]);
		expect(ops(plan, [{ content: "a", status: "pending" }])).toEqual([{ op: "unblock", task: "a" }]);
		expect(ops(plan, [{ content: "a", status: "pending", blocker: "w" }])).toEqual([{ op: "block", task: "a", reason: "w" }]);
	});

	test("a missing open item is refused by who added it", () => {
		const plan: PlanItem[] = [{ content: "mine", status: "pending" }, { content: "theirs", status: "pending" }, { content: "old", status: "completed" }];
		const r = refusal(plan, [], new Set(["mine"]));
		expect(r.problems).toEqual([
			"\"mine\" is missing from the list: keep it, or mark it cancelled with a reason",
			"\"theirs\" was added to the Kata plan outside this session and is requested work: send it back unchanged",
		]);
		expect(r.problems.join()).not.toContain("old");
	});

	test("a missing item waiting on a PR is no problem: it may be left out", () => {
		const plan: PlanItem[] = [{ content: "reviewed", status: "blocked", blocker: "Waiting on review", pr: "https://github.com/o/r/pull/9", waits: true }, { content: "kept", status: "pending" }];
		expect(ops(plan, [{ content: "kept", status: "pending" }], new Set(["reviewed", "kept"]))).toEqual([]);
	});

	test("refusal text lists every problem and the current plan", () => {
		const plan: PlanItem[] = [{ content: "a", status: "blocked", blocker: "w" }, { content: "b", status: "pending" }];
		const r = refusal(plan, [{ content: "a", status: "completed" }, { content: "c", status: "cancelled" }]);
		const lines = r.refusal.split("\n");
		expect(r.problems).toHaveLength(3);
		expect(lines[0]).toStartWith("Refused");
		expect(lines.slice(1, 1 + r.problems.length)).toEqual(r.problems.map(p => `- ${p}`));
		// The last line is the one a model sends back: the plan as a list.
		expect(JSON.parse(lines.at(-1)!)).toEqual({ todos: [{ content: "a", status: "in_progress", blocker: "w" }, { content: "b", status: "pending" }] });
	});

	test("ops run append, close, unblock, block, start", () => {
		const plan: PlanItem[] = [
			{ content: "s", status: "pending" }, { content: "bl", status: "pending" }, { content: "u", status: "blocked", blocker: "x" }, { content: "d", status: "in_progress" },
		];
		const result = ops(plan, [
			{ content: "s", status: "in_progress" }, { content: "bl", status: "pending", blocker: "w" }, { content: "u", status: "pending" },
			{ content: "d", status: "completed", message: LONG, evidence: ["e"] }, { content: "n", status: "pending" },
		]);
		expect(result.map(o => o.op)).toEqual(["append", "done", "unblock", "block", "start"]);
	});
});

const CONTENTS = ["a", "b", "c", "d", "e", "f", "g"];
// Contents may repeat: a plan made elsewhere can carry one title in two phases. Each task has its own ref.
const planArb = fc.array(fc.constantFrom(...CONTENTS), { maxLength: 6 }).chain(names =>
	fc.tuple(...names.map((content, index) => fc.constantFrom<PlanItem["status"]>("pending", "in_progress", "blocked", "completed", "abandoned").map(status => ({ content, ref: `p#${index}`, status, ...(status === "blocked" ? { blocker: "w" } : {}) } as PlanItem)))),
);
const itemArb = (content: string) => fc.record({
	content: fc.constant(content),
	status: fc.constantFrom<ListStatus>("pending", "in_progress", "completed", "cancelled"),
	message: fc.option(fc.constantFrom("short", LONG), { nil: undefined }),
	evidence: fc.option(fc.constantFrom([], ["test:x"]), { nil: undefined }),
	reason: fc.option(fc.constantFrom("", "why"), { nil: undefined }),
	blocker: fc.option(fc.constantFrom("", "w"), { nil: undefined }),
}) as fc.Arbitrary<ListItem>;
const incomingArb = fc.uniqueArray(fc.constantFrom(...CONTENTS), { maxLength: 6 }).chain(names => fc.tuple(...names.map(itemArb)));
const acceptedArb = fc.subarray(CONTENTS).map(list => new Set(list));

// The meaning of each op (the status its task ends in), applied to the plan the way the core names tasks: by ref, else by a content only one task has.
const STATUS_OF: Record<ListOp["op"], PlanItem["status"]> = { append: "pending", start: "in_progress", done: "completed", drop: "abandoned", block: "blocked", unblock: "pending", park: "pending" };
const applyOps = (plan: PlanItem[], list: readonly ListOp[]): PlanItem[] => {
	const next = plan.map(t => ({ ...t }));
	for (const o of list) {
		if (o.op === "append") { for (const content of o.items) next.push({ content, ref: `n#${next.length}`, status: "pending" }); continue; }
		// Resolves a name like core: an exact ref, else a content that matches one task, else an error.
		const byRef = next.filter(t => t.ref === o.task);
		const byContent = next.filter(t => t.content === o.task);
		if (!byRef.length && byContent.length !== 1) throw new Error(`Ambiguous or unknown task: ${o.task}`);
		const task = byRef[0] ?? byContent[0];
		task.status = STATUS_OF[o.op];
		task.blocker = o.op === "block" ? o.reason : undefined;
	}
	return next;
};

// What each item state asks for when the list sends each status: the ops, or `null` for a refused list.
describe("diffTodoList over item state and sent status", () => {
	const proof = { message: LONG, evidence: ["test:bun test"] };
	const sent: Record<ListStatus, ListItem> = { pending: { content: "a", status: "pending" }, in_progress: { content: "a", status: "in_progress" }, completed: { content: "a", status: "completed", ...proof }, cancelled: { content: "a", status: "cancelled", reason: "not needed" } };
	const append: ListOp = { op: "append", items: ["a"] }, start: ListOp = { op: "start", task: "a" }, unblock: ListOp = { op: "unblock", task: "a" };
	const done: ListOp = { op: "done", task: "a", ...proof }, drop: ListOp = { op: "drop", task: "a", message: "not needed" };
	const states: [string, PlanItem[], Record<ListStatus, ListOp[] | null>][] = [
		["new", [], { pending: [append], in_progress: [append, start], completed: [append, done], cancelled: null }],
		["pending", [{ content: "a", status: "pending" }], { pending: [], in_progress: [start], completed: [done], cancelled: [drop] }],
		["handed back", [{ content: "a", status: "pending", handedBack: true }], { pending: [], in_progress: [start], completed: [done], cancelled: [drop] }],
		["in progress", [{ content: "a", status: "in_progress" }], { pending: null, in_progress: [], completed: [done], cancelled: [drop] }],
		["blocked", [{ content: "a", status: "blocked", blocker: "w" }], { pending: [unblock], in_progress: [unblock, start], completed: [done], cancelled: [drop] }],
		["completed", [{ content: "a", status: "completed" }], { pending: null, in_progress: null, completed: [], cancelled: null }],
		["cancelled", [{ content: "a", status: "abandoned" }], { pending: null, in_progress: null, completed: null, cancelled: [] }],
	];
	for (const [state, plan, expected] of states) for (const status of Object.keys(sent) as ListStatus[]) {
		test(`${state} sent ${status}`, () => {
			const result = diffTodoList(plan, none, [sent[status]]);
			expect("ops" in result ? result.ops : null).toEqual(expected[status]);
		});
	}

	const URL = "https://github.com/o/r/pull/9", OTHER = "https://github.com/o/r/pull/3", rendered = `Waiting on review of ${URL}: r1`;
	const plain: PlanItem = { content: "a", status: "blocked", blocker: "r1" }, held: PlanItem = { content: "a", status: "blocked", blocker: rendered, pr: URL };
	const block = (reason: string, evidence?: string[], task = "a"): ListOp => ({ op: "block", task, reason, ...(evidence ? { evidence } : {}) });
	const blockers: [string, PlanItem[], string, string[] | undefined, ListOp[]][] = [
		["the same reason", [plain], "r1", undefined, []],
		["the placeholder a reasonless block reads as", [{ content: "a", status: "blocked" }], "blocked", undefined, []],
		["a changed reason", [plain], "r2", undefined, [block("r2")]],
		["the rendered text of a PR hold", [held], rendered, undefined, []],
		["the bare reason of a PR hold", [held], "r1", undefined, []],
		["a changed reason of a PR hold, which keeps the PR", [held], "r2", undefined, [block("r2", [`pr:${URL}`])]],
		["a changed reason behind the rendered prefix", [held], `Waiting on review of ${URL}: r2`, undefined, [block("r2", [`pr:${URL}`])]],
		["the echo with another PR", [{ ...held, blocker: `Waiting on review of ${OTHER}: r1`, pr: OTHER }], `Waiting on review of ${OTHER}: r1`, [`pr:${URL}`], [block("r1", [`pr:${URL}`])]],
		["the echo of a PR hold one open copy lacks", [{ ...held, ref: "p#1" }, { content: "a", status: "pending", ref: "p#2" }], rendered, [`pr:${URL}`], [block("r1", [`pr:${URL}`], "p#2")]],
		["a new PR over a copy that is pending", [{ ...plain, ref: "p#1" }, { content: "a", status: "pending", ref: "p#2" }], "r1", [`pr:${URL}`], [block("r1", [`pr:${URL}`], "p#1"), block("r1", [`pr:${URL}`], "p#2")]],
	];
	blockers.push(["a blocker over a started copy, which reaches the blocked copy too", [{ ...plain, ref: "p#1" }, { content: "a", status: "in_progress", ref: "p#2" }], "r2", undefined, [block("r2", undefined, "p#1"), block("r2", undefined, "p#2")]]);
	test.each(blockers)("%s", (_name, plan, blocker, evidence, expected) => {
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker, ...(evidence ? { evidence } : {}) }])).toEqual(expected);
	});

	test("a malformed pr: refuses the whole list before any op, naming the item; two PRs block on both", () => {
		for (const evidence of [["pr:not-a-url"], [`pr:${URL}`, "pr:x"]]) {
			const result = refusal([{ content: "a", status: "pending" }], [{ content: "a", status: "cancelled", reason: "not needed" }, { content: "b", status: "in_progress", blocker: "review", evidence }]);
			refusedWith(result.problems, '"b"', "pr:<https URL>");
		}
		expect(ops([{ content: "a", status: "pending" }], [{ content: "a", status: "in_progress", blocker: "review", evidence: [`pr:${URL}`, `pr:${OTHER}`] }])).toEqual([{ op: "block", task: "a", reason: "review", evidence: [`pr:${URL}`, `pr:${OTHER}`] }]);
	});

	test("an item marked to wait on its PR is parked, also without proof", () => {
		expect(ops([{ content: "a", status: "pending", prUrl: URL }], [{ content: "a", status: "completed", onPr: true }])).toEqual([{ op: "park", task: "a" }]);
	});
});

describe("what the plan already shows is refused before the first write", () => {
	test("a change of a task a subagent holds", () => {
		const plan: PlanItem[] = [{ content: "a", status: "in_progress", ref: "p#a", delegated: true }];
		for (const item of [{ content: "a", status: "completed", message: LONG, evidence: ["e"] }, { content: "a", status: "cancelled", reason: "why" }, { content: "a", status: "in_progress", blocker: "w" }] satisfies ListItem[])
			refusedWith(refusal(plan, [item, { content: "new", status: "pending" }]).problems, "delegated as p#a");
		expect(ops(plan, [{ content: "a", status: "in_progress" }])).toEqual([]);
	});
	test("a ticket item cancelled with a close reason", () => {
		const content = "p#abcd: ship it";
		refusedWith(refusal([{ content, status: "pending", ref: "p#abcd", ticket: true }], [{ content, status: "cancelled", reason: "why", evidence: ["superseded-by:p#efgh"] }]).problems, content, "p#abcd");
	});
});

describe("a content that appears in several plan tasks", () => {
	const twice = (a: PlanItem["status"], b: PlanItem["status"]): PlanItem[] => [{ content: "t", ref: "p#1", status: a }, { content: "t", ref: "p#2", status: b }];

	test("is one list item and its own list is a no-op", () => {
		const plan = twice("pending", "in_progress");
		expect(listOf(plan)).toEqual([{ content: "t", status: "in_progress" }]);
		expect(ops(plan, listOf(plan))).toEqual([]);
	});

	test("an op names each open copy by ref and skips closed ones", () => {
		const plan = [...twice("pending", "pending"), { content: "t", ref: "p#3", status: "completed" } as PlanItem];
		expect(ops(plan, [{ content: "t", status: "in_progress" }])).toEqual([{ op: "start", task: "p#1" }, { op: "start", task: "p#2" }]);
		expect(ops(twice("in_progress", "pending"), [{ content: "t", status: "completed", message: LONG, evidence: ["e"] }]).map(o => (o as { task: string }).task)).toEqual(["p#1", "p#2"]);
		expect(ops(twice("pending", "pending"), [{ content: "t", status: "cancelled", reason: "r" }])).toEqual([{ op: "drop", task: "p#1", message: "r" }, { op: "drop", task: "p#2", message: "r" }]);
	});

	test("a copy that is missing from the list is reported once", () => {
		refusedWith(refusal(twice("pending", "pending"), []).problems, "\"t\"", "send it back unchanged");
	});

	test("an op names the open copy by ref when another copy is closed", () => {
		const done = [{ content: "t", ref: "p#1", status: "completed" } as PlanItem, { content: "t", ref: "p#2", status: "pending" } as PlanItem];
		expect(ops(done, [{ content: "t", status: "completed", message: LONG, evidence: ["e"] }])).toEqual([{ op: "done", task: "p#2", message: LONG, evidence: ["e"] }]);
		expect(ops(done, [{ content: "t", status: "cancelled", reason: "r" }])).toEqual([{ op: "drop", task: "p#2", message: "r" }]);
		const abandoned = [{ content: "t", ref: "p#1", status: "abandoned" } as PlanItem, { content: "t", ref: "p#2", status: "in_progress" } as PlanItem];
		expect(ops(abandoned, [{ content: "t", status: "completed", message: LONG, evidence: ["e"] }]).map(o => (o as { task: string }).task)).toEqual(["p#2"]);
	});

	test("copies that share one ref are refused when an op is needed, and a no-op resend passes", () => {
		const shared = [{ content: "t", ref: "k#1", status: "pending" } as PlanItem, { content: "t", ref: "k#1", status: "pending" } as PlanItem];
		const sent: ListItem[][] = [
			[{ content: "t", status: "in_progress" }],
			[{ content: "t", status: "in_progress", blocker: "w" }],
			[{ content: "t", status: "cancelled", reason: "r" }],
			[{ content: "t", status: "completed", message: LONG, evidence: ["e"] }],
		];
		for (const list of sent) {
			const problems = refusal(shared, list).problems;
			expect(problems).toHaveLength(1);
			expect(problems[0]).toContain(`"t" appears in more than one phase`);
			expect(problems[0]).toContain("ask the user to remove the duplicate");
		}
		const blocked = shared.map(t => ({ ...t, status: "blocked", blocker: "w" }) as PlanItem);
		expect(refusal(blocked, [{ content: "t", status: "in_progress" }]).problems).toHaveLength(1);
		// Nothing to apply: every op the model could send for them is refused, so no op ever names an ambiguous task.
		expect(ops(shared, listOf(shared))).toEqual([]);
	});
});

describe("diffTodoList properties", () => {
	test("the plan's own list yields no ops", () => {
		fc.assert(fc.property(planArb, acceptedArb, (plan, accepted) => {
			expect(diffTodoList(plan, accepted, listOf(plan))).toEqual({ ops: [] });
		}));
	});

	// A list a model could send for `plan` and have accepted: per content, the plan's own item or a change of it the diff
	// allows, a closed item also left out, and new items added.
	const proof = { message: LONG, evidence: ["test:x"] };
	const changesOf = (plan: PlanItem[], item: ListItem): (ListItem | undefined)[] => {
		const { content } = item, statuses = plan.filter(t => t.content === content).map(t => t.status);
		if (item.status === "completed" || item.status === "cancelled") {
			return statuses.includes("completed") && statuses.includes("abandoned") ? [{ content, status: "completed" }, { content, status: "cancelled" }, undefined] : [item, undefined];
		}
		return [item, { content, status: "in_progress" }, { content, status: "in_progress", blocker: "waiting" }, { content, status: "completed", ...proof }, { content, status: "cancelled", reason: "why" },
			// An item in progress cannot go back to pending; a paused one can.
			...(item.status === "pending" || item.blocker ? [{ content, status: "pending" } as ListItem] : [])];
	};
	const added = (content: string) => fc.constantFrom<ListItem>({ content, status: "pending" }, { content, status: "in_progress" }, { content, status: "in_progress", blocker: "waiting" }, { content, status: "completed", ...proof });
	// Three contents over up to six tasks make repeated titles in mixed statuses common.
	const planAndList = fc.array(fc.tuple(fc.constantFrom("a", "b", "c"), fc.constantFrom<PlanItem["status"]>("pending", "in_progress", "blocked", "completed", "abandoned")), { maxLength: 6 })
		.map(rows => rows.map(([content, status], index) => ({ content, ref: `p#${index}`, status, ...(status === "blocked" ? { blocker: "w" } : {}) }) as PlanItem))
		.chain(plan => fc.tuple(fc.constant(plan), fc.tuple(...listOf(plan).map(item => fc.constantFrom(...changesOf(plan, item)))), fc.subarray(["x", "y"]).chain(names => fc.tuple(...names.map(added)))));

	// Every run reaches the round trip: `ops` throws on a refusal. The seed pins the run.
	test("an accepted list's ops, once applied, make the same list a no-op", () => {
		fc.assert(fc.property(planAndList, acceptedArb, ([plan, kept, fresh], accepted) => {
			const incoming = [...kept.filter(item => item !== undefined), ...fresh];
			expect(diffTodoList(applyOps(plan, ops(plan, incoming, accepted)), accepted, incoming)).toEqual({ ops: [] });
		}), { seed: 11, numRuns: 3000 });
	});

	test("a repeated title with one completed and one open copy: cancelling it leaves a list that stays accepted", () => {
		const plan: PlanItem[] = [{ content: "t", ref: "p#1", status: "completed" }, { content: "t", ref: "p#2", status: "pending" }];
		const cancelled: ListItem[] = [{ content: "t", status: "cancelled", reason: "why" }];
		const result = diffTodoList(plan, none, cancelled);
		if (!("ops" in result)) throw new Error(result.refusal);
		const after = applyOps(plan, result.ops);
		expect(after.map(t => t.status)).toEqual(["completed", "abandoned"]);
		expect(diffTodoList(after, none, cancelled)).toEqual({ ops: [] });
		expect(diffTodoList(after, none, [{ content: "t", status: "completed" }])).toEqual({ ops: [] });
		expect(diffTodoList(after, none, [{ content: "t", status: "pending" }])).toHaveProperty("refusal");
	});

	test("the list inside a refusal is accepted when sent back", () => {
		fc.assert(fc.property(planArb, acceptedArb, incomingArb, (plan, accepted, incoming) => {
			const result = diffTodoList(plan, accepted, incoming);
			if (!("refusal" in result)) return;
			const todos = JSON.parse(result.refusal.split("\n").pop()!).todos;
			expect(diffTodoList(plan, accepted, todos)).toEqual({ ops: [] });
		}));
	});
});

const task = (ref: string, content: string, status: Task["status"], extra: Partial<Task> = {}): Task => ({ ref, content, phase: "P", status, ...extra });
const item = (content: string, status: NativeStatus): NativeItem => ({ phase: "P", content, status });
const prevOf = (entries: Record<string, NativeStatus>) => new Map(Object.entries(entries));
const led = () => true;
const steps = (list: NativeStep[]) => list.map(s => s.step === "append" ? `append:${s.content}${s.start ? "+start" : ""}` : `${s.step}:${s.task.ref}`);

describe("diffNativeList", () => {
	test("a dropped step put back in the same plan keeps its issue though the list renamed its phase", () => {
		const dropped = task("p#1", "a", "abandoned", { phase: "Build" });
		const out = diffNativeList([dropped], new Map([["a", "abandoned"]]), [{ phase: "Implementation", content: "a", status: "pending" }], led);
		expect(out).toMatchObject([{ step: "append", content: "a", reopen: dropped }]);
	});

	test("a new plan's step is an earlier plan's dropped one only under the same phase, or when the list names no phase", () => {
		const dropped = task("p#1", "a", "abandoned", { phase: "Build" });
		const sent = (item: Partial<NativeItem> & { phase: string }) => diffNativeList([dropped], new Map([["a", "abandoned"]]), [{ content: "a", status: "pending", ...item }], led, undefined, undefined, new Set(["a"]));
		expect(sent({ phase: "Polish" })).toEqual([{ step: "append", phase: "Polish", content: "a", start: false }]);
		expect(sent({ phase: "Build" })).toEqual([{ step: "append", phase: "Build", content: "a", reopen: dropped }]);
		expect(sent({ phase: "Tasks", unnamed: true })).toEqual([{ step: "append", phase: "Tasks", content: "a", reopen: dropped }]);
	});

	const ticketPair = [task("t#1", "x", "pending", { ticket: "k#1" }), task("t#2", "y", "pending", { ticket: "k#1" })];

	test("a ticket item omp never listed still counts as open for the last-of-ticket flag", () => {
		const out = diffNativeList(ticketPair, prevOf({ x: "pending" }), [item("x", "completed")], led);
		expect(out).toEqual([{ step: "flag", task: ticketPair[0], lastOfTicket: false }]);
	});

	test("a ticket sibling omp listed and then removed does not keep the ticket open", () => {
		const out = diffNativeList(ticketPair, prevOf({ x: "pending", y: "pending" }), [item("x", "completed")], led);
		expect(steps(out)).toEqual(["rm:t#2", "flag:t#1"]);
		expect(out[1]).toMatchObject({ lastOfTicket: true });
	});

	test("a ticket sibling this session does not lead keeps the ticket open", () => {
		const out = diffNativeList(ticketPair, prevOf({ x: "pending", y: "pending" }), [item("x", "completed")], t => t.ref !== "t#2");
		expect(out).toEqual([{ step: "flag", task: ticketPair[0], lastOfTicket: false }]);
	});

	test("a ticket sibling omp has completed or abandoned counts as closed; when both complete in one list only the later flag is last", () => {
		const completed = diffNativeList(ticketPair, prevOf({ x: "pending", y: "pending" }), [item("x", "completed"), item("y", "completed")], led);
		expect(completed.filter(s => s.step === "flag")).toMatchObject([{ task: ticketPair[0], lastOfTicket: false }, { task: ticketPair[1], lastOfTicket: true }]);
		const abandoned = diffNativeList(ticketPair, prevOf({ x: "pending", y: "pending" }), [item("x", "completed"), item("y", "abandoned")], led);
		expect(abandoned.find(s => s.step === "flag")).toMatchObject({ task: ticketPair[0], lastOfTicket: true });
	});

	test("a ticket that is the plan parent is kept open by its plain children", () => {
		const parentItem = task("t#1", "x", "pending", { ticket: "k#1" });
		const child = task("t#2", "y", "pending");
		expect(diffNativeList([parentItem, child], prevOf({ x: "pending", y: "pending" }), [item("x", "completed"), item("y", "pending")], led, ticket => ticket === "k#1")).toEqual([{ step: "flag", task: parentItem, lastOfTicket: false }]);
		expect(diffNativeList([parentItem, child], prevOf({ x: "pending", y: "pending" }), [item("x", "completed"), item("y", "completed")], led, ticket => ticket === "k#1")[0]).toMatchObject({ step: "flag", task: parentItem, lastOfTicket: true });
	});

	test("an item without a ticket is never the last of a ticket", () => {
		const plain = task("t#1", "x", "pending");
		expect(diffNativeList([plain], prevOf({ x: "pending" }), [item("x", "completed")], led)).toEqual([{ step: "flag", task: plain, lastOfTicket: false }]);
	});

	describe("one content in several plan tasks", () => {
		const copies = (status: Task["status"]) => [task("p#1", "a", status, { phase: "One" }), task("p#2", "a", status, { phase: "Two" })];

		test("drop reaches every open copy", () => {
			expect(steps(diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "abandoned")], led))).toEqual(["drop:p#1", "drop:p#2"]);
		});

		test("flag reaches every open copy", () => {
			expect(steps(diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "completed")], led))).toEqual(["flag:p#1", "flag:p#2"]);
		});

		test("start reaches every pending copy", () => {
			expect(steps(diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "in_progress")], led))).toEqual(["start:p#1", "start:p#2"]);
		});

		test("a copy this session does not lead is left alone", () => {
			const out = diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "abandoned")], t => t.ref === "p#1");
			expect(steps(out)).toEqual(["drop:p#1"]);
		});

		test("a led copy still gets its step when the first copy is not led", () => {
			const out = diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "abandoned")], t => t.ref === "p#2");
			expect(steps(out)).toEqual(["drop:p#2"]);
			expect(steps(diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "completed")], t => t.ref === "p#2"))).toEqual(["flag:p#2"]);
			expect(steps(diffNativeList(copies("pending"), prevOf({ a: "pending" }), [item("a", "in_progress")], t => t.ref === "p#2"))).toEqual(["start:p#2"]);
		});

		test("an already closed copy is not dropped again", () => {
			const mixed = [task("p#1", "a", "completed"), task("p#2", "a", "pending")];
			expect(steps(diffNativeList(mixed, prevOf({ a: "pending" }), [item("a", "abandoned")], led))).toEqual(["drop:p#2"]);
		});
	});

	test("an unchanged status gives no step, so a Kata-side close stands", () => {
		const closed = [task("t#1", "a", "completed"), task("t#2", "b", "abandoned")];
		const out = diffNativeList(closed, prevOf({ a: "pending", b: "in_progress" }), [item("a", "pending"), item("b", "in_progress")], led);
		expect(out).toEqual([]);
	});

	test("a pause happens only from a previous in_progress", () => {
		const running = [task("t#1", "a", "in_progress")];
		expect(steps(diffNativeList(running, prevOf({ a: "in_progress" }), [item("a", "pending")], led))).toEqual(["pause:t#1"]);
		expect(diffNativeList(running, prevOf({ a: "completed" }), [item("a", "pending")], led)).toEqual([]);
		expect(diffNativeList(running, prevOf({}), [item("a", "pending")], led)).toEqual([]);
	});

	test("a pause skips a copy that Kata does not have in progress", () => {
		const copies = [task("p#1", "a", "in_progress"), task("p#2", "a", "pending")];
		expect(steps(diffNativeList(copies, prevOf({ a: "in_progress" }), [item("a", "pending")], led))).toEqual(["pause:p#1"]);
	});

	test("a closed task is not reopened when omp had it open", () => {
		const closed = [task("t#1", "a", "completed")];
		expect(diffNativeList(closed, prevOf({ a: "pending" }), [item("a", "in_progress")], led)).toEqual([]);
		expect(diffNativeList(closed, prevOf({ a: "in_progress" }), [item("a", "pending")], led)).toEqual([]);
	});

	test("a closed task is reopened when omp had it finished or never listed it", () => {
		const closed = [task("t#1", "a", "completed")];
		expect(steps(diffNativeList(closed, prevOf({ a: "completed" }), [item("a", "in_progress")], led))).toEqual(["start:t#1"]);
		expect(steps(diffNativeList(closed, prevOf({}), [item("a", "in_progress")], led))).toEqual(["start:t#1"]);
		expect(steps(diffNativeList(closed, prevOf({ a: "completed" }), [item("a", "pending")], led))).toEqual(["append:a"]);
	});

	test("an unseen item creates a task only when omp lists it open", () => {
		expect(diffNativeList([], prevOf({}), [item("a", "completed")], led)).toEqual([]);
		expect(diffNativeList([], prevOf({}), [item("a", "abandoned")], led)).toEqual([]);
		expect(steps(diffNativeList([], prevOf({}), [item("a", "pending"), item("b", "in_progress")], led))).toEqual(["append:a", "append:b+start"]);
	});

	test("a task is removed only when it is in the previous list, open and led", () => {
		const open = [task("t#1", "a", "pending")];
		expect(steps(diffNativeList(open, prevOf({ a: "pending" }), [], led))).toEqual(["rm:t#1"]);
		expect(diffNativeList(open, prevOf({}), [], led)).toEqual([]);
		expect(diffNativeList(open, prevOf({ a: "pending" }), [], () => false)).toEqual([]);
		expect(diffNativeList([task("t#1", "a", "completed")], prevOf({ a: "pending" }), [], led)).toEqual([]);
	});

	test("removals and settlements come before appends and starts", () => {
		const plan = [task("t#1", "gone", "pending"), task("t#2", "done", "pending"), task("t#3", "next", "pending")];
		const out = diffNativeList(plan, prevOf({ gone: "pending", done: "pending", next: "pending" }), [item("done", "completed"), item("next", "in_progress"), item("new", "pending")], led);
		expect(steps(out)).toEqual(["rm:t#1", "flag:t#2", "append:new", "start:t#3"]);
	});
});

describe("proofMessage and proofProblem", () => {
	const wrapped = (change: { message?: string; evidence?: string[] }, tail: string) => proofProblem(change, tail);

	test("a message of 40 characters or more is recorded as written; a shorter one gains its evidence in order, whitespace collapsed", () => {
		expect(proofMessage({ message: LONG, evidence: ["commit:abc"] })).toBe(LONG);
		expect(proofMessage({ message: "Fixed   link", evidence: ["commit:abc", "test:bun\ttest\nall", "  "] })).toBe("Fixed link; verified by commit:abc, test:bun test all");
	});

	test("with the task wrapper the message as sent must reach 40 characters, and the evidence is never required to be the long part", () => {
		expect(wrapped({ message: "ok", evidence: ["e:1"] }, "(task: x; a#1)")).toContain("reaches 40 characters");
		expect(wrapped({ message: "ok", evidence: ["commit:abc"] }, "(task: Update README link; kata#abcd)")).toBeUndefined();
		expect(wrapped({ message: "ok", evidence: [] }, "(task: Update README link; kata#abcd)")).toBe("evidence");
		expect(wrapped({ message: "  ", evidence: ["commit:abc"] }, "(task: Update README link; kata#abcd)")).toContain("a message saying");
		expect(wrapped({ message: undefined, evidence: [] }, "(task: Update README link; kata#abcd)")).toContain("and evidence");
	});

	test("characters count as UTF-16 units, never more loosely than Kata's bytes", () => {
		const emoji = "😀".repeat(9);
		expect(emoji.length).toBe(18);
		expect(wrapped({ message: emoji, evidence: ["e"] }, "(t)")).toBeDefined();
	});
});

describe("a blocker with a pr: evidence", () => {
	const PR = "pr:https://github.com/o/r/pull/9";
	test("carries the evidence on the block op, for a started item, a pending one and a new one", () => {
		const plan: PlanItem[] = [{ content: "a", status: "in_progress" }, { content: "b", status: "pending" }];
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker: "review", evidence: [PR, " "] }, { content: "b", status: "pending", blocker: "review", evidence: [PR] }, { content: "n", status: "in_progress", blocker: "review", evidence: [PR] }]))
			.toEqual([{ op: "append", items: ["n"] }, { op: "block", task: "a", reason: "review", evidence: [PR] }, { op: "block", task: "b", reason: "review", evidence: [PR] }, { op: "block", task: "n", reason: "review", evidence: [PR] }]);
	});
	test("a blocker without evidence is the block it was", () => {
		expect(ops([{ content: "a", status: "in_progress" }], [{ content: "a", status: "in_progress", blocker: "w", evidence: [] }])).toEqual([{ op: "block", task: "a", reason: "w" }]);
	});
	test("evidence on an item with no blocker is ignored", () => {
		expect(ops([{ content: "a", status: "in_progress" }], [{ content: "a", status: "in_progress", evidence: [PR] }])).toEqual([]);
	});
	test("a blocked item sent back every turn with the same evidence gives no op", () => {
		const plan: PlanItem[] = [{ content: "a", status: "blocked", blocker: "Waiting on review of https://github.com/o/r/pull/9: review", pr: "https://github.com/o/r/pull/9" }];
		expect(ops(plan, [{ content: "a", status: "in_progress", blocker: "Waiting on review of https://github.com/o/r/pull/9: review", evidence: [PR] }])).toEqual([]);
	});
	test("a blocked item sent with a PR it is not parked on is blocked again with it, and one parked on another PR moves to the new one", () => {
		const blocker = "review";
		expect(ops([{ content: "a", status: "blocked", blocker: "waiting" }], [{ content: "a", status: "in_progress", blocker, evidence: [PR] }])).toEqual([{ op: "block", task: "a", reason: blocker, evidence: [PR] }]);
		expect(ops([{ content: "a", status: "blocked", blocker, pr: "https://github.com/o/r/pull/3" }], [{ content: "a", status: "in_progress", blocker, evidence: [PR] }])).toEqual([{ op: "block", task: "a", reason: blocker, evidence: [PR] }]);
		expect(ops([{ content: "a", status: "blocked", blocker: "waiting" }], [{ content: "a", status: "in_progress", blocker: "waiting" }])).toEqual([]);
	});
	test("a blocked item sent with the PR it is parked on, written with a space after pr:, gives no op", () => {
		const blocker = "review";
		expect(ops([{ content: "a", status: "blocked", blocker, pr: PR.slice(3) }], [{ content: "a", status: "in_progress", blocker, evidence: [`pr: ${PR.slice(3)}`] }])).toEqual([]);
	});
});

describe("diffTodoList with an item somebody else holds", () => {
	const plan: PlanItem[] = [{ content: "theirs", status: "pending", ref: "p#bbbb", owner: "bob" }, { content: "mine", status: "pending", ref: "p#aaaa" }];
	const mine: ListItem = { content: "mine", status: "pending" };

	test("completing or cancelling it is refused, naming the owner", () => {
		for (const theirs of [{ content: "theirs", status: "completed", message: LONG, evidence: ["test:bun test"] }, { content: "theirs", status: "cancelled", reason: "no longer needed" }] satisfies ListItem[])
			refusedWith(refusal(plan, [theirs, mine]).problems, "owned by bob");
	});

	test("leaving it out, or sending it as it was, asks for nothing", () => {
		expect(ops(plan, [mine])).toEqual([]);
		expect(ops(plan, [{ content: "theirs", status: "pending" }, mine])).toEqual([]);
	});

	test("sending it in progress asks for the start, which Kata refuses", () => {
		expect(ops(plan, [{ content: "theirs", status: "in_progress" }, mine])).toEqual([{ op: "start", task: "theirs" }]);
	});
});

describe("after the plan moved to another parent", () => {
	const listed = (content: string, status: NativeStatus): NativeItem => ({ phase: "P", content, status });

	test("a step a new plan repeats gets a step of its own, also when the list says of it what it said before", () => {
		const append: NativeStep[] = [{ step: "append", phase: "P", content: "b", start: false }];
		expect(diffNativeList([], new Map([["b", "pending"]]), [listed("b", "pending")], () => true, undefined, undefined, new Set(["b"]))).toEqual(append);
		expect(diffNativeList([], new Map([["b", "pending"]]), [listed("b", "pending")], () => true)).toEqual([]);
	});

	test("a title left open at the old parent is ignored while repeated as pending, this session's own once started, and not completed without an issue", () => {
		const past = new Map([["Run tests", true]]);
		const sent = (status: ListStatus) => diffList([], none, [{ content: "Run tests", status, message: LONG, evidence: ["test:bun test"] }], { tool: "todowrite" }, undefined, past);
		expect(sent("pending")).toEqual({ ops: [] });
		expect(sent("in_progress")).toEqual({ ops: [{ op: "append", items: ["Run tests"] }, { op: "start", task: "Run tests" }] });
		const completed = sent("completed");
		expect("problems" in completed && completed.problems[0]).toContain("has no Kata issue here");
	});
});

describe("diffTodoList with a Docbank file", () => {
	test("completing with an audit and a docbank file is refused, naming both", () => {
		const r = refusal([{ content: "a", status: "in_progress" }], [{ content: "a", status: "completed", message: LONG, evidence: ["no-change-audit:already set", "docbank:/a.pdf"] }]);
		refusedWith(r.problems, '"a"', "no-change-audit", "docbank:");
	});
});

describe("diffTodoList with an issue that left the plan", () => {
	const tracked = (incoming: ListItem[], accepted: ReadonlySet<string>) => diffList([], accepted, incoming, { tool: "todowrite" }, undefined, new Map(), true);

	for (const status of ["pending", "in_progress", "completed"] as const) {
		test(`an accepted item resent ${status} is not made again`, () => {
			expect(tracked([{ content: "a", status, message: LONG, evidence: ["test:bun test"] }], new Set(["a"]))).toEqual({ ops: [], gone: ["a"] });
		});
	}

	test("the same text added anew is appended", () => {
		expect(tracked([{ content: "a", status: "pending" }], none)).toEqual({ ops: [{ op: "append", items: ["a"] }] });
	});

	for (const [name, incoming] of [["cancelled", [{ content: "a", status: "cancelled", reason: "not needed" }]], ["left out", []]] as const) {
		test(`an item a subagent works is refused when ${name}`, () => {
			const result = refusal([{ content: "a", status: "in_progress", ref: "demo#a", delegate: "alpha" }], [...incoming]);
			refusedWith(result.problems, "subagent alpha");
		});
	}
});

