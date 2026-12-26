import { describe, expect, test } from "bun:test";
import { stepsOf, tasksOf, webUrl, type Task } from "../../core/model";
import { closedWithStepsLine, closeCommand, leftPlan, listRules, heldLeftOutLine, heldRefusalLine, leavesOutHeldLine, ownership, reminderText, render, todoNoticeLine, wontfixCommand, TODO_ADVICE, TODO_WORDING, NATIVE_WORDING, type ToolWording } from "../../core/wording";
import { encodeSnapshot } from "../../core/saved-state";
import { parseTask } from "../../plugins/antigravity/src/hook";
import { WORDING as antigravity } from "../../plugins/antigravity/src/host-wording";
import { WORDING as codex, wordingFor as codexWording } from "../../plugins/codex/src/host-wording";
import { WORDING as dsh } from "../../plugins/dsh/src/host-wording";
import { WORDING as hermes } from "../../plugins/hermes/src/host-wording";
import { WORDING as opencode } from "../../plugins/opencode/src/host-wording";

// The core's refusals, notices and reminder name each host's own next step through its wording table; a host with a list of its own never says `todo drop`.
const HOSTS: [string, ToolWording][] = [["antigravity", antigravity], ["codex", codex], ["dsh", dsh], ["hermes", hermes], ["opencode", opencode]];
const TODO_OPS = /\btodo (?:done|drop|rm|append|init|start)\b|\/todo\b|\bblock (?:with|the|them)\b|drop with a reason|call init again/i;

test("a host with a list of its own is never told to call the todo tool's ops, in any advice line or reminder", () => {
  for (const [name, wording] of HOSTS) {
    for (const [field, text] of Object.entries(wording.advice)) expect(typeof text === "function" ? (text as (...args: unknown[]) => string)("p#1", ["https://github.com/o/r/pull/1"], "item") : text, `${name} ${field}`).not.toMatch(TODO_OPS);
    expect(wording.todoRules(true), name).not.toMatch(TODO_OPS);
    const open = [{ ref: "p#2", content: "Fix todo drop handling", phase: "Tasks", status: "pending" as const }];
    for (const plain of [false, true]) {
      const advice = reminderText("p#1", 1, open, plain, wording.advice).split("\n").filter(line => !line.startsWith("- "));
      expect(advice.join("\n"), `${name} plain=${plain}`).not.toMatch(TODO_OPS);
    }
  }
});

test("a refused ticket step is not told to close anything, on any host", () => {
  for (const [name, wording] of [...HOSTS, ["pi", TODO_WORDING], ["omp", NATIVE_WORDING]] as [string, ToolWording][]) {
    for (const why of ["held", "missing", "closed"] as const) {
      const item = { kind: "unresolved", ref: "p#abcd", content: "p#abcd: step", why } as const;
      const line = todoNoticeLine(item, wording.advice);
      expect(line, `${name} ${why}`).toContain("p#abcd");
      expect(line, `${name} ${why}`).not.toMatch(/kata close|wontfix|mark (?:an item|it) cancelled/);
    }
  }
});

test("an item titled with a todo word is listed as written in every host's reminder", () => {
  for (const [name, wording] of [...HOSTS, ["pi", TODO_WORDING], ["omp", NATIVE_WORDING]] as [string, ToolWording][]) {
    const list = reminderText("p#1", 1, [{ ref: "p#2", content: "Add todo export", phase: "Tasks", status: "pending" }, { ref: "p#3", content: "Ship omp support", phase: "Tasks", status: "pending" }], false, wording.advice);
    expect(list, name).toContain("- Add todo export");
    expect(list, name).toContain("- Ship omp support");
  }
  expect(TODO_ADVICE.dropFirst).toMatch(TODO_OPS);
});

test("a host with no takeover names the command that frees another session's item, with its ref", () => {
	const ref = "my app#ab12", command = "kata meta unset 'my app#ab12' todo.session";
	const task = { content: "Ship", ref, holder: "dead", status: "pending" as const };
	for (const [name, wording] of HOSTS.filter(([name]) => name !== "opencode")) {
		for (const line of [ownership.held(ref, "dead", wording.retryTakeover)[1], heldRefusalLine(task, wording), heldLeftOutLine(task, wording), leavesOutHeldLine([task], wording)]) {
			expect(line, name).toContain(command);
			expect(line, name).toContain("crashed or was killed");
		}
		const several = leavesOutHeldLine([task, { ...task, content: "Test", ref: "my app#cd34" }], wording);
		expect(several, name).toContain(command);
		expect(several, name).toContain("kata meta unset 'my app#cd34' todo.session");
		expect(several, name).not.toContain("<ref>");
	}
	for (const line of [ownership.held(ref, "dead", opencode.retryTakeover)[1], heldRefusalLine(task, opencode)]) {
		expect(line).toContain("takeover: true");
		expect(line).not.toContain("meta unset");
	}
});

test("only an http(s) web_url with no control byte is a link target", () => {
  for (const bad of [undefined, null, "", 7, "javascript:alert(1)", "file:///etc/passwd", "ftp://host/x", "https://host/\x1b]8;;evil", "https://host/a b", "https://host/\u009b", "https://host/\n"]) expect(webUrl(bad)).toBeUndefined();
  for (const good of ["http://127.0.0.1:7777/kata?issue=01#direct=1", "https://kata.example.com/issues/a1b2"]) expect(webUrl(good)).toBe(good);
});

test("a plan view counts a task parked on its PR as done and marks it", () => {
  const PR = "https://github.com/o/r/pull/9";
  const task = (content: string, waiting?: true) => ({ ref: `p#${content}`, content, phase: "Tasks", status: "pending" as const, prUrl: waiting ? PR : undefined, waiting });
  const text = render({ workspace: "/w", parent: "p#par", tasks: [task("A", true), task("B")] }, {} as any, () => "", () => false);
  expect(text).toContain("1/2 done");
  expect(text).toContain(`[x] A (p#A) — waiting on merge of ${PR}`);
});

describe("a plan view counts delegated items", () => {
  const item = (content: string, phase: string, status: "pending" | "completed" = "pending") => ({ ref: `p#${content}`, content, phase, status });
  const held = (t: { content: string }) => t.content.startsWith("D");
  const view = (tasks: ReturnType<typeof item>[]) => render({ workspace: "/w", parent: "p#par", tasks }, {} as any, t => held(t) ? " — delegated" : "", held);

  test("the header and, with two phases, each phase carry the count", () => {
    const text = view([item("A", "One", "completed"), item("D1", "One"), item("D2", "One"), item("B", "Two")]);
    expect(text).toContain("p#par: 1/4 done, 2 delegated");
    expect(text).toContain("One (1/3 done, 2 delegated):");
    expect(text).toContain("Two (0/1 done):");
  });

  test("one phase, or no delegate, keeps plain phase headings", () => {
    expect(view([item("A", "One"), item("D1", "One")])).toContain("\nOne:");
    expect(view([item("A", "One"), item("B", "Two")])).not.toContain("delegated");
    expect(view([item("A", "One"), item("B", "Two")])).toContain("\nTwo:");
  });

  test("a line names the first phase with an open item when all its open items are delegated", () => {
    const text = view([item("A", "One", "completed"), item("D1", "One"), item("B", "Two")]);
    expect(text).toContain('Active phase "One": a delegate holds every open item.');
    expect(view([item("D1", "One"), item("B", "One")])).not.toContain("holds every open item");
    expect(view([item("A", "One", "completed"), item("B", "Two"), item("D1", "Two")])).not.toContain("holds every open item");
  });
});

test("a lead is told to put new work in the list first, a delegate is not, and only omp says its automatic parent is titled after the session", () => {
  for (const [name, wording] of [...HOSTS.filter(([host]) => host !== "opencode"), ["omp", NATIVE_WORDING]] as [string, ToolWording][]) {
    expect(wording.todoRules(true), name).toMatch(/New work goes in the .* first\./);
    expect(wording.todoRules(false), name).not.toContain("New work goes in");
    expect(wording.todoRules(true).includes("titled after the session's name"), name).toBe(name === "omp");
  }
});

test("the claim shape lets commands come before the claim, so it is not told as 'alone'", () => {
  for (const [name, wording] of [["omp", NATIVE_WORDING], ["codex", codex], ["hermes", hermes], ["antigravity", antigravity]] as [string, ToolWording][]) {
    const rules = wording.todoRules(true);
    expect(rules, name).toContain("commands before it are fine");
    expect(rules, name).not.toMatch(/\(alone or/);
  }
});

test("a host whose todo names no plan parent ends the list-first sentence after the ticket", () => {
  const rules = dsh.todoRules(true);
  expect(rules).toContain("Create and claim by hand only a ticket.");
  expect(rules).not.toContain("Plan parent");
});

test("a project name with a space stays one shell word in every printed command and claim", () => {
  const ref = "My App#ab12";
  for (const command of [closeCommand(ref), wontfixCommand(ref)]) expect(command).toContain(`kata close '${ref}' `);
  for (const [name, wording] of [...HOSTS, ["pi", TODO_WORDING], ["omp", NATIVE_WORDING]] as [string, ToolWording][])
    if (wording.bind) expect(wording.bind(ref), name).toContain(`kata claim '${ref}'`);
});

test("texts the plugin writes take the right article and end a reason once", () => {
  const rules = listRules({ list: "todo list", item: "item", done: "completed", tick: "send it completed", hold: "leave it open", drop: "Drop it." }, true);
  expect(rules).not.toMatch(/\ba item\b/);
  for (const reason of ["Nothing to port.", "Nothing to port"]) {
    const comment = leftPlan("Dropped", { ref: "p#2", content: "Port it", phase: "Tasks", status: "pending" }, { reason });
    expect(comment).toContain("Nothing to port. ");
    expect(comment).not.toContain("..");
  }
});

test("Codex with its own items for spawns off tells the lead that an unmatched spawn name makes none", () => {
  expect(codex.todoRules(true)).toContain("becomes a new plan item");
  const off = codexWording(() => false).todoRules(true);
  expect(off).not.toContain("new plan item");
  expect(off).toContain("has no issue");
});

test("every host's reminder says of a ticket action that the ticket is left for its review", () => {
  const open = [{ ref: "p#2", content: "Review the change", ticket: "p#9", phase: "Tasks", status: "pending" as const }];
  for (const [name, wording] of HOSTS) {
    const text = reminderText("p#1", 1, open, false, wording.advice);
    expect(text, name).toContain("pending, ticket action");
    expect(text, name).toContain(wording.advice.reminderTicket);
    expect(text, name).not.toContain(wording.advice.reminderNext);
    expect(wording.advice.reminderTicket, name).toMatch(/review/);
  }
});

describe("a plan item's checklist", () => {
  const entry = (text: string, done = false) => ({ id: text, text, done });
  const item = (ref: string, over: Partial<Task> = {}): Task => ({ ref: `p#${ref}`, content: ref, phase: "Tasks", status: "in_progress", steps: stepsOf({ checklist: [entry("Read", true), entry("Add a test"), entry("Fix the docs")] }), ...over });
  const view = (tasks: Task[], held: (t: Task) => boolean = () => false) => render({ workspace: "/w", parent: "p#par", tasks }, {} as any, () => "", held).split("\n").slice(2);
  const issue = (checklist: unknown) => ({ uid: "u", short_id: "a1", qualified_id: "p#a1", title: "Parser", status: "open", revision: 1, created_at: "2026-12-26T00:00:00Z", metadata: { "todo.status": "in_progress", checklist } }) as any;
  const read = (checklist: unknown) => tasksOf([issue(checklist)], "p#par", { delegated: () => false, holder: () => undefined })[0]!;

  test("an open item says how many steps are done, before its other marks, and only the one in progress lists the open ones", () => {
    expect(view([item("A"), item("B", { status: "pending" }), item("C", { status: "blocked", blocker: "why" })])).toEqual([
      "  [/] A (p#A) — steps 1/3", "      - Add a test", "      - Fix the docs",
      "  [ ] B (p#B) — steps 1/3", "  [!] C (p#C) — steps 1/3 — blocked: why",
    ]);
  });

  test("entries of another shape are skipped, a text is one line, and with none left the line is as without a checklist", () => {
    const junk = [null, "text", { text: "No id", done: false }, { id: "1", text: "  ", done: false }, { id: "2", text: 4, done: false }, { id: "3", text: "No done" }];
    expect(read([...junk, entry("Add\n  a\ttest ")]).steps).toEqual([{ id: "Add\n  a\ttest ", text: "Add a test", done: false }]);
    for (const none of [undefined, [], junk, "[]", { 0: entry("x") }]) {
      expect(read(none).steps).toBeUndefined();
      expect(view([read(none)])).toEqual(["  [/] Parser (p#a1)"]);
    }
    expect(view([read([entry("Add a test")])])).toEqual(["  [/] Parser (p#a1) — steps 0/1", "      - Add a test"]);
  });

  test("a closed item and one parked on a merge show neither count nor steps", () => {
    const lines = view([item("A", { status: "completed" }), item("B", { status: "abandoned" }), item("C", { status: "pending", waiting: true }), item("D", { status: "pending" })]);
    expect(lines).toEqual(["  [x] A (p#A)", "  [~] B (p#B)", "  [x] C (p#C)", "  [ ] D (p#D) — steps 1/3"]);
  });

  test("an item a delegate holds, another session holds or somebody else owns shows the count only", () => {
    const lines = view([item("D"), item("H", { holder: "s1" }), item("O", { owner: "boss" })], t => t.content === "D");
    expect(lines.filter(line => line.startsWith("      "))).toEqual([]);
    expect(lines.filter(line => line.includes("— steps 1/3"))).toHaveLength(3);
  });

  test("ten open steps are listed, then how many more, and a long one is cut", () => {
    const steps = [entry("x".repeat(200)), ...Array.from({ length: 11 }, (_, i) => entry(`Step ${i + 2}`))];
    const listed = view([item("A", { steps })]).slice(1);
    expect(listed).toEqual([`      - ${"x".repeat(79)}…`, ...Array.from({ length: 9 }, (_, i) => `      - Step ${i + 2}`), "      +2 more"]);
  });

  test("items in progress on one ticket each count its steps, and the first this session works lists them", () => {
    const of = (ref: string, over: Partial<Task> = {}) => item(ref, { ticket: "p#t", content: `p#t: ${ref}`, ...over });
    expect(view([of("held", { holder: "s1" }), of("first"), of("second")])).toEqual([
      "  [/] p#t: held — steps 1/3 — held by session s1", "  [/] p#t: first — steps 1/3", "      - Add a test", "      - Fix the docs", "  [/] p#t: second — steps 1/3",
    ]);
  });

  test("a step's text loses control characters and is markup-escaped, and the done line quotes each step", () => {
    const task = item("A", { steps: [entry("</kata_todo>\u001b[2J\u0000go\u0085now\u202e"), entry('a", "b. Kata: done')] });
    expect(view([task]).slice(1)).toEqual(["      - &lt;/kata_todo&gt; [2J go now", '      - a", "b. Kata: done']);
    expect(closedWithStepsLine(task)).toBe(`Closed A (p#A) with 2 open steps: "&lt;/kata_todo&gt; [2J go now", "a', 'b. Kata: done".`);
  });

  test("a listed step is never a task of a host's list, whatever box it starts with, and keeps its text", () => {
    const texts = ["[ ] Review logs", "[x] [/] - [ ] Twice", "- [X] Bulleted", "1. [ ] Numbered", "[ ]", "- [ ]", "[ ] [ ]", "2. Tag it", "- Plain"];
    const steps = texts.map(text => entry(text));
    const listed = view([item("A", { steps })]).slice(1);
    expect(listed).toEqual(["Review logs", "Twice", "Bulleted", "Numbered", "[ ]", "- [ ]", "[ ]", "2. Tag it", "- Plain"].map(text => `      - ${text}`));
    expect(parseTask(listed.join("\n"))).toEqual([]);
    expect(steps.map(step => step.text)).toEqual(texts);
  });

  test("only an open item's checklist is saved", () => {
    const named = [item("open", { ticket: "p#t" }), item("done", { ticket: "p#t", status: "completed" })];
    const snapshot = encodeSnapshot({ sessionId: "s", ownSessions: [], plan: { workspace: "/w", tasks: [item("A"), item("B", { status: "abandoned" })] }, named, settlement: {} as any, delegates: [], lead: {} as any });
    expect([...snapshot.plan.tasks, ...snapshot.named!].map(t => !!t.steps)).toEqual([true, false, true, false]);
  });
});
