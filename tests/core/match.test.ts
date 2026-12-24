import { expect, test } from "bun:test";
import { endsInQuestion, type Task } from "../../core/model";
import { asksList, isRefValue, itemPrefix, projectOf, readItem, shellRef, ticketAction, itemTicket, type ListCheck, type Names } from "../../core/refs";
import { type Status } from "../../core/status";
import { markerClosedLine, TODO_WORDING } from "../../core/wording";
import { codexSpawnText } from "../../plugins/codex/src/codex-runtime";
import { projectOfToml } from "../../core/kata-toml";
import { citesIssue, qualifiedRefs } from "../../core/refs";
import { CONTEXT_PART, namedTargets, namedTasks, PART, Refusal, resolveSpawn, taskPosition, type Held } from "../../core/spawn-match";

const task = (ref: string, content: string, status: Status = "pending", extra: Partial<Task> = {}): Task => ({ ref, content, phase: "Tasks", status, ...extra });
const NONE: ReadonlySet<string> = new Set();
const FREE: Held = new Map();
// What a text works in a plan of these tasks: the ref resolve() decides, or nothing when it names nothing or is refused.
function pick(tasks: Task[], text: string, unavailable: string[] = [], parent?: string) {
  try { return resolveSpawn(text, { tasks, parent }, new Map<string, string | undefined>(unavailable.map(ref => [ref, undefined])), NONE, "The task", TODO_WORDING).ref; }
  catch (error) { if (error instanceof Refusal) return undefined; throw error; }
}

// Spawn texts that describe a plan task without naming it.
const omp = [
  task("e#53ab", "Implement word_count and top_words in textstats", "in_progress"),
  task("e#3ke1", "Write unittest suite covering word_count, top_words, and empty input"),
  task("e#run1", "Run the test suite with python3 -m unittest"),
  task("e#cmt1", "Commit the work"),
];

test("a spawn that only describes a task binds nothing, whatever its words or name", () => {
  expect(pick(omp, "WriteTests\nWrite the textstats unittest suite in tests/ per the contract above")).toBeUndefined();
  expect(pick(omp, "Write the textstats unittest suite, then run python3 -m unittest.\nWriteTests")).toBeUndefined();
  expect(pick(omp, "Complete the current task and commit it.")).toBeUndefined();
  expect(pick(omp, "Reply with exactly: SUBAGENT-OK")).toBeUndefined();
});

test("exact titles, qualified refs and bare short ids bind directly", () => {
  expect(pick(omp, `Do "${omp[3].content}" now`)).toBe("e#cmt1");
  expect(pick(omp, "Work on e#run1")).toBe("e#run1");
  expect(pick([...omp, task("p#7x3g", "Write tests for textstats")], "read issue 7x3g and write tests/test_textstats.py")).toBe("p#7x3g");
});

test("a short title inside a longer one does not count as naming it", () => {
  const plan = [task("m#t1ab", "Write tests"), task("m#t2ab", "Write tests for parser edge cases"), task("m#t3ab", "Implement parser", "in_progress")];
  expect(pick(plan, 'Complete "Write tests for parser edge cases"')).toBe("m#t2ab");
  expect(pick(plan, 'Do "Write tests" now')).toBe("m#t1ab");
});

test("a named task that is taken binds nothing else", () => {
  const plan = [task("x#aa11", "Write widget tests", "in_progress", { delegated: true }), task("x#bb22", "Write widget test docs")];
  expect(namedTasks(plan, 'Complete "Write widget tests"').map(t => t.ref)).toEqual(["x#aa11"]);
  expect(pick(plan, 'Complete "Write widget tests"')).toBeUndefined();
  expect(pick(plan, "continue task aa11 and write the widget test docs")).toBeUndefined();
  expect(pick([task("y#cc33", "Write gadget tests"), task("y#dd44", "Write gadget test docs")], 'Complete "Write gadget tests"', ["y#cc33"])).toBeUndefined();
});

test("a ticket item's ticket is worked when the item is named by title or by the ticket's ref, not as the plan parent, and not once the ticket is taken", () => {
  const epic = task("item:epic", "k#epc1: full suite, deep-review rounds until clean", "pending", { ticket: "k#epc1" });
  expect(resolveSpawn(`Work "${epic.content}"`, { tasks: [epic] }, FREE, NONE, "The task", TODO_WORDING)).toEqual({ ref: "k#epc1", ticket: true, title: "full suite, deep-review rounds until clean" });
  expect(pick([epic], "Work k#epc1 in the background")).toBe("k#epc1");
  expect(pick([epic], "Review the diff; the plan parent is k#epc1.", [], "k#epc1")).toBeUndefined();
  expect(pick([epic], `Work "${epic.content}"`, ["k#epc1"])).toBeUndefined();
});

test("an item named only by a ref hides no other named item", () => {
  const plain = task("p#pa11", "write the parser"), docs = task("item:doc", "p#abcd: write the parser docs", "pending", { ticket: "p#abcd" });
  expect(namedTasks([plain, docs], "Write the parser. See p#abcd for the API.").map(t => t.ref).sort()).toEqual(["item:doc", "p#pa11"]);
  const short = task("item:fix", "p#abcd: fix parser", "pending", { ticket: "p#abcd" }), long = task("item:fxt", "p#abcd: fix parser tests", "pending", { ticket: "p#abcd" });
  expect(() => resolveSpawn("Handle p#abcd", { tasks: [short, long] }, FREE, NONE, "The task", TODO_WORDING)).toThrow(/other open plan items name it/);
});

test("a short id only counts as a whole word after a marker", () => {
  const plan = [task("m#resh", "Implement cache"), task("m#erjg", "Write cache tests")];
  expect(namedTasks(plan, "refresh the cache")).toEqual([]);
  expect(namedTasks(plan, "see other#erjg first")).toEqual([]);
  expect(namedTasks(plan, "this is kata issue erjg").map(t => t.ref)).toEqual(["m#erjg"]);
  expect(namedTasks(plan, "work on #erjg").map(t => t.ref)).toEqual(["m#erjg"]);
});

test("qualified refs are found as whole tokens, distinct and in order", () => {
  expect(qualifiedRefs("see kata-plugin#bc7q, then (v2.test#ce9x). Again kata-plugin#bc7q!")).toEqual(["kata-plugin#bc7q", "v2.test#ce9x"]);
  expect(qualifiedRefs("kata-plugin#bc7q: write the script")).toEqual(["kata-plugin#bc7q"]);
});

test("only a project name with a valid short id is a qualified ref", () => {
  expect(qualifiedRefs("bc7q and #bc7q and kata#abc kata#abcu kata#ABCD")).toEqual([]);
  expect(qualifiedRefs("kata#abcde1x extra")).toEqual(["kata#abcde1x"]);
  expect(qualifiedRefs(`kata#${"a".repeat(27)}`)).toEqual([]);
  expect(qualifiedRefs("kata#bc7q-2 and kata#bc7qX")).toEqual([]);
});

test("a ref boundary is a Unicode letter or digit, not only an ASCII word character", () => {
  expect(qualifiedRefs("Research ükata#abcd", new Set(["kata"]))).toEqual([]);
  expect(qualifiedRefs("see ükata#abcd", new Set(["kata", "ükata"]))).toEqual(["ükata#abcd"]);
  expect(qualifiedRefs("café#bc7q done")).toEqual(["café#bc7q"]);
  expect(citesIssue("see café#bc7q", "café#bc7q")).toBe(true);
});

test("a ref beside CJK text is still found; a combining mark joins the word", () => {
  expect(qualifiedRefs("修复kata#abcd的问题", new Set(["kata"]))).toEqual(["kata#abcd"]);
  expect(citesIssue("修复kata#abcd的问题", "kata#abcd")).toBe(true);
  expect(qualifiedRefs("see u\u0308kata#abcd", new Set(["kata"]))).toEqual([]);
});

test("a ref right after a Thai, Devanagari or NFD kana word that ends in a combining mark is found", () => {
  for (const text of ["ที่kata#abcd", "इसेkata#abcd", "か\u3099kata#abcd"]) expect(qualifiedRefs(text, new Set(["kata"]))).toEqual(["kata#abcd"]);
});

test(".kata.toml's project name is read as written, any printable text", () => {
  for (const name of ["项目", "my proj", "ükata", "plain-name.1"]) expect(projectOfToml(`version = 1\n[project]\nname = "${name}"\n`)).toBe(name);
  expect(projectOfToml("version = 1\n[project]\nname = 'single'\n")).toBe("single");
  expect(projectOfToml('[project]\nname = "no-version"\n')).toBeUndefined();
});

test("a long run of combining marks around a ref is scanned to its answer", () => {
  const kata = new Set(["kata"]), marks = "\u0308".repeat(40_000);
  expect(qualifiedRefs(`${marks}kata#abcd`, kata)).toEqual(["kata#abcd"]);
  expect(qualifiedRefs(`a${marks}`, kata)).toEqual([]);
  expect(qualifiedRefs(`kata#abcd${marks}`, kata)).toEqual([]);
});

test(".kata.toml's project name is trimmed, and a basic string's escapes are decoded", () => {
  const read = (value: string) => projectOfToml(`version = 1\n[project]\nname = ${value}\n`);
  expect(read('" kata "')).toBe("kata");
  expect(read('"caf\\u00e9"')).toBe("café");
  expect(read('"a\\"c\\\\"')).toBe('a"c\\');
  expect(read('"caf\\xe9"')).toBe("café");
  for (const bad of ['"a\\tb"', '"a\\u200bb"', '"a\\u00a0b"', '"a\\x00b"', '"a\\ue000b"']) expect(read(bad)).toBeUndefined();
  expect(read("'caf\\u00e9'")).toBe("caf\\u00e9");
  expect(read('"bad\\q"')).toBeUndefined();
  expect(read('"   "')).toBeUndefined();
  // Kata trims with Go's TrimSpace before it checks the name, so edge whitespace of any kind is dropped, and U+FEFF (no space to Go) is refused.
  for (const edged of ['"kata\\t"', '"\\u00a0kata"', '"kata\\n"', '"kata\\u2003"', '"\\u0085kata"']) expect(read(edged)).toBe("kata");
  expect(read('"\\ufeffkata"')).toBeUndefined();
});

test(".kata.toml's legacy identity names the project when the name is missing or blank", () => {
  const read = (lines: string) => projectOfToml(`version = 1\n[project]\n${lines}\n`);
  expect(read('identity = "github.com/x/kata"')).toBe("kata");
  expect(read('identity = "git@github.com:kata"')).toBe("kata");
  expect(read('identity = "kata"')).toBe("kata");
  expect(read("identity = 'github.com/x/kata'")).toBe("kata");
  expect(read('name = ""\nidentity = "github.com/x/kata"')).toBe("kata");
  expect(read('name = "  "\nidentity = "github.com/x/kata"')).toBe("kata");
  expect(read('name = "own"\nidentity = "github.com/x/kata"')).toBe("own");
  expect(read('identity = " github.com/x/kata\\t"')).toBe("kata");
  expect(read('identity = "github.com/x/ kata"')).toBe(" kata");
  // The last separator wins, whichever kind it is.
  expect(read('identity = "host/a:kata"')).toBe("kata");
  expect(read('identity = "host:a/kata"')).toBe("kata");
  // A raw U+2028 or U+2029 in a string is a space Kata trims (Go's TrimSpace), not the end of the line.
  expect(read('name = "own\u2028"')).toBe("own");
  expect(read('identity = "github.com/x/kata\u2029"')).toBe("kata");
  expect(read('name = "own"\nidentity = "github.com/x/kata\u2028"')).toBe("own");
  expect(read('name = "own"\nidentity = """github.com/x/kata"""')).toBe("own");
  expect(read("name = \"own\"\nidentity = '''github.com/x/kata'''")).toBe("own");
  expect(read('identity = "github.com/x/kata/"')).toBeUndefined();
  expect(read('name = "bad\\q"\nidentity = "github.com/x/kata"')).toBeUndefined();
  expect(read('name = kata\nidentity = "github.com/x/kata"')).toBeUndefined();
  expect(read('name = "own"\nidentity = github.com')).toBeUndefined();
  expect(projectOfToml('[project]\nidentity = "github.com/x/kata"\n')).toBeUndefined();
});

test("a task marker does not read a ref inside a longer non-ASCII project name", () => {
  expect(taskPosition("task: ükata#abcd", "kata#abcd")).toBe(false);
  expect(taskPosition("task: ükata#abcd", "ükata#abcd")).toBe(true);
});

test("qualifiedRefs counts only refs of the given registered projects", () => {
  const projects = new Set(["kata-plugin", "other.proj"]);
  expect(qualifiedRefs("Fix README.md#tasks and CHANGELOG.md#added", projects)).toEqual([]);
  expect(qualifiedRefs("see kata-plugin#bc7q and README.md#tasks and other.proj#ce9x", projects)).toEqual(["kata-plugin#bc7q", "other.proj#ce9x"]);
});

test("a ref binds even when the text also describes another task", () => {
  const plan = [task("w#aa11", "Write widget tests"), task("w#bb22", "Write widget docs")];
  expect(pick(plan, "Write the widget tests (w#bb22 covers it)")).toBe("w#bb22");
  expect(pick(plan, "Please write the widget tests for the parser: w#bb22.")).toBe("w#bb22");
});

test("a text naming several plan tasks binds none", () => {
  const plan = [task("w#aa11", "Write widget tests"), task("w#bb22", "Write widget docs"), task("w#cc33", "Write widget tests for parser edge cases")];
  expect(pick(plan, "Write widget tests for w#bb22 and w#aa11")).toBeUndefined();
  expect(pick(plan, "Write widget tests and then Write widget docs")).toBeUndefined();
  expect(pick(plan, 'Do "Write widget tests" and "Write widget docs"')).toBeUndefined();
});

test("tickets outside the plan are named targets, and the plan parent is not", () => {
  const plan = [task("w#aa11", "Write widget tests")];
  const all = new Set(["w", "other"]);
  expect(namedTargets(plan, "work on other#zz99 now", all, "w#pa4e")).toEqual({ tasks: [], tickets: ["other#zz99"] });
  expect(namedTargets(plan, "w#aa11 and other#zz99", all, "w#pa4e")).toMatchObject({ tickets: ["other#zz99"], tasks: [{ ref: "w#aa11" }] });
  expect(namedTargets(plan, "inside w#pa4e do w#aa11", all, "w#pa4e")).toMatchObject({ tickets: [], tasks: [{ ref: "w#aa11" }] });
  expect(namedTargets(plan, "Reply with exactly: OK", all).tickets).toEqual([]);
});

test("a plan task binds by title or ref only while it is pending or in progress", () => {
  for (const [status, bound] of [["pending", true], ["in_progress", true], ["blocked", false], ["completed", false], ["abandoned", false]] as const) {
    const plan = [task("r#t0aa", "Build the alpha widget", status), task("r#t1aa", "Build the beta widget")];
    expect(pick(plan, '"Build the alpha widget"'), status).toBe(bound ? "r#t0aa" : undefined);
    expect(pick(plan, "Work on r#t0aa"), status).toBe(bound ? "r#t0aa" : undefined);
  }
});

test("an item names a ticket only with a qualified ref prefix and a colon", () => {
  expect(itemTicket("kata-plugin#bc7q: write the smoke script")).toEqual({ ref: "kata-plugin#bc7q", action: "write the smoke script" });
  expect(itemTicket("  other.proj#ce9x:   fetch inbox\neach turn")).toEqual({ ref: "other.proj#ce9x", action: "fetch inbox\neach turn" });
  for (const text of ["bc7q: write the script", "write the script for kata-plugin#bc7q", "see kata-plugin#bc7q: write", "kata-plugin#bc7q write the script",
    "kata-plugin#bc7q:", "kata-plugin#bc7q:write", "kata-plugin#abl6: write", "update CHANGELOG", "#bc7q: write"]) expect(itemTicket(text)).toBeUndefined();
});

test("a task another session started is never matched to a delegate", () => {
  const tasks = [task("s#held", "Write the parser tests", "in_progress", { holder: "session-a" }), task("s#free", "Write the parser docs")];
  expect(pick(tasks, "Write the parser tests")).toBeUndefined();
  expect(pick(tasks, "Write the parser docs")).toBe("s#free");
});

// A brief that works one item and cites other tickets for background.
const P: ReadonlySet<string> = new Set(["p"]);
const spawn = (tasks: Task[], text: string, parent?: string, local?: boolean) => resolveSpawn(text, { tasks, parent, local }, FREE, P, "The task", TODO_WORDING);
const refusal = (run: () => unknown): Refusal => { try { run(); } catch (error) { if (error instanceof Refusal) return error; throw error; } throw new Error("not refused"); };

test("a plan item named by its quoted title keeps other cited refs as context, not targets", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs")];
  expect(spawn(tasks, 'Work "Triage the inbox" (p#aaaa). Background: see p#bbbb and p#cccc.')).toEqual({ ref: "p#aaaa", title: "Triage the inbox", context: ["p#bbbb", "p#cccc"] });
});

test("a ref right after task or plan item marks the target; the rest are context", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs")];
  for (const marker of ["task: p#aaaa", "task=p#aaaa", "plan item: p#aaaa", "Task: p#aaaa"])
    expect(spawn(tasks, `${marker}. Context: p#cccc p#bbbb`)).toMatchObject({ ref: "p#aaaa", context: ["p#cccc", "p#bbbb"] });
});

test("markdown emphasis or code marks around the marker or the ref do not stop it marking the target", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs")];
  for (const marker of ["task: `p#aaaa`", "**task:** p#aaaa", "**Task**: p#aaaa", "`task:` p#aaaa", "_plan item_: **p#aaaa**", "**Task:** `p#aaaa`"])
    expect(spawn(tasks, `${marker}. Context: p#cccc`)).toMatchObject({ ref: "p#aaaa", context: ["p#cccc"] });
});

test("a ref cited as ref: does not mark the cited issue as the work", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  expect(() => spawn(tasks, "Work p#aaaa. Prior audit (ref: p#bbbb)")).toThrow(/more than one ticket or plan item/);
  expect(() => spawn(tasks, "Work p#aaaa. Prior audit ref=p#bbbb")).toThrow(/more than one ticket or plan item/);
});

test("the target cited by its full id beside the mark is not its own context", () => {
  const full = `p#${"0".repeat(22)}aaaa`;
  const tasks = [task("p#aaaa", "Triage the inbox")];
  expect(spawn(tasks, `task: p#aaaa (the same issue as ${full}). See p#bbbb`).context).toEqual(["p#bbbb"]);
});

test("a marker word without a colon or = does not mark the ref as the target", () => {
  const tasks = [task("p#aaaa", "Triage")];
  expect(() => spawn(tasks, "Fix the regression in p#aaaa introduced by task p#bbbb")).toThrow(/more than one ticket or plan item/);
});

test("a ticket item's ticket cited by ref is context beside an explicit target", () => {
  const tasks = [task("item:x", "p#aaaa: write the parser", "pending", { ticket: "p#aaaa" }), task("item:y", "p#bbbb: review it", "pending", { ticket: "p#bbbb" })];
  expect(spawn(tasks, 'Do "p#aaaa: write the parser". See also p#bbbb.')).toMatchObject({ ref: "p#aaaa", ticket: true, context: ["p#bbbb"] });
});

test("quoting a ticket item's visible title (its action) marks it as the work", () => {
  const tasks = [task("item:x", "p#aaaa: write the parser", "pending", { ticket: "p#aaaa" })];
  expect(spawn(tasks, 'p#aaaa: do "write the parser". See also p#bbbb.')).toMatchObject({ ref: "p#aaaa", ticket: true, context: ["p#bbbb"] });
});

test("a marked outside ticket is the target, other refs are context", () => {
  expect(spawn([task("p#aaaa", "Triage")], "task: p#cccc, see p#bbbb")).toEqual({ ref: "p#cccc", ticket: true, context: ["p#bbbb"] });
});

test("a plan parent cited next to the target is context", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  expect(spawn(tasks, 'Work "Triage the inbox". Parent p#par1.', "p#par1")).toMatchObject({ ref: "p#aaaa", context: ["p#par1"] });
});

test("a completed plan item cited by ref is context beside the target, not a target", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#d7n3", "Review the docs", "completed")];
  expect(spawn(tasks, 'Work "Triage the inbox". Earlier: p#d7n3.')).toEqual({ ref: "p#aaaa", title: "Triage the inbox", context: ["p#d7n3"] });
  expect(spawn(tasks, "task: p#aaaa. Earlier: p#d7n3.")).toMatchObject({ ref: "p#aaaa", context: ["p#d7n3"] });
});

test("a plan parent marked with task: or plan item: is no target, only a plan parent the session knows", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  for (const text of ["task: p#par1", "plan item: p#par1", "**Task:** `p#par1`"]) expect(spawn(tasks, text, "p#par1")).toEqual({});
  expect(spawn(tasks, 'task: p#par1. Work "Triage the inbox".', "p#par1")).toMatchObject({ ref: "p#aaaa", title: "Triage the inbox" });
  expect(spawn(tasks, "task: p#par1")).toEqual({ ref: "p#par1", ticket: true });
});

test("an item named by an unquoted short id (after a marker) beside an explicit target is still a second target", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs")];
  expect(refusal(() => spawn(tasks, 'Work "Triage the inbox"; see issue cccc')).targets).toEqual(["p#aaaa", "p#cccc"]);
  for (const text of ["task: p#aaaa. Also kata issue cccc", "task: p#aaaa and #cccc", "task: p#aaaa. Mind the cccc style."])
    expect(spawn(tasks, text)).toMatchObject({ ref: "p#aaaa" });
});

test("the target written twice, or by title and ref, is not its own context", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  expect(spawn(tasks, 'Work "Triage the inbox" p#aaaa, task: p#aaaa').context).toBeUndefined();
});

test("two explicit targets, or several refs with none marked, are refused and the advice says how to mark one", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs")];
  for (const text of ['"Triage the inbox" and "Review the docs"', "task: p#aaaa task: p#cccc", "p#aaaa and p#cccc", "p#aaaa and p#bbbb"]) {
    const refused = refusal(() => spawn(tasks, text));
    expect(refused.message).toContain("names more than one ticket or plan item");
    expect(refused.message).toContain("one ticket per task");
    expect(refused.message).toContain('"task: <ref>"');
  }
});

test("one marker decides: titles and refs beside it neither bind nor block, held or closed", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs"), task("p#dddd", "Ship it", "completed")];
  const taken: Held = new Map([["p#aaaa", undefined]]);
  const resolve = (text: string) => resolveSpawn(text, { tasks }, taken, P, "The task", TODO_WORDING);
  for (const text of ['task: p#cccc. Do not touch "Triage the inbox", p#aaaa or "Ship it".', 'Kata task: Review the docs\nDo not touch "Triage the inbox".', "Kata task: p#cccc\nSee p#aaaa."])
    expect(resolve(text)).toMatchObject({ ref: "p#cccc" });
  // A new title and a closed item's are decided by the marker too: nothing is bound, so the line makes or reports its own item.
  for (const text of ['Kata task: Second review\nReview "Triage the inbox" (p#aaaa).', 'Kata task: Ship it\nUnlike "Review the docs".', 'task: p#dddd. Unlike "Review the docs".'])
    expect(resolve(text).ref).toBeUndefined();
});

test("the refusal of a held item is lifted by following it: a Kata task line with a new title", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  const taken: Held = new Map([["p#aaaa", undefined]]);
  const resolve = (text: string) => resolveSpawn(text, { tasks }, taken, P, "The task", TODO_WORDING);
  expect(refusal(() => resolve("Review p#aaaa")).message).toContain('"Kata task: <title>"');
  expect(refusal(() => resolve('Review "Triage the inbox"')).message).toContain('"Kata task: <title>"');
  expect(refusal(() => resolve("Review p#aaaa")).message).toContain("no issue ref");
  // The new item's agent is told that the issue it cites is another's.
  expect(resolve("Review p#aaaa\nKata task: Review of the triage")).toEqual({ context: ["p#aaaa"] });
});

test("a part of the spawn that is exactly a title or ref binds it, however short, and the task's own fields outrank its context", () => {
  const tasks = [task("p#aaaa", "Parser"), task("p#cccc", "Review the docs"), task("p#eeee", "Lexer")];
  for (const parts of [["Parser"], ["Look around the code.", "parser"], ["Look around the code.", "p#aaaa"]])
    expect(spawn(tasks, parts.join(PART))).toMatchObject({ ref: "p#aaaa" });
  expect(spawn(tasks, `Parser${CONTEXT_PART}Leave "Review the docs" alone.`)).toMatchObject({ ref: "p#aaaa" });
  expect(spawn(tasks, `Work "Parser" first${CONTEXT_PART}Lexer`)).toMatchObject({ ref: "p#aaaa" });
  expect(refusal(() => spawn(tasks, ["Parser", "Lexer"].join(PART))).targets).toEqual(["p#aaaa", "p#eeee"]);
  expect(spawn(tasks, ["Look at the parser.", "Survey"].join(PART))).toEqual({});
});

test("a goal decides with everything it has, and its context binds only by a marker when the goal names nothing", () => {
  const tasks = [task("p#aaaa", "Write docs"), task("p#cccc", "Fix logout")];
  const goal = (own: string, context: string) => spawn(tasks, `${own}${CONTEXT_PART}${context}`);
  for (const own of ["Write docs.", "Read the code; write docs, then stop"])
    expect(goal(own, 'Leave "Fix logout" alone.')).toMatchObject({ ref: "p#aaaa" });
  for (const context of ["task: p#cccc", "Kata task: Fix logout", "Parent task: p#epic"])
    expect(goal("Write docs", context)).toMatchObject({ ref: "p#aaaa" });
  for (const context of ['Leave "Fix logout" alone.', "p#cccc", "Fix logout"])
    expect(goal("Do the Write docs item", context)).toEqual({});
  expect(goal("Look around.", "task: p#cccc")).toMatchObject({ ref: "p#cccc" });
  // Without a context field, two words inside a longer text name nothing.
  expect(spawn(tasks, "Read the code, write docs, then stop")).toEqual({});
});

test("an exact description or name is refused when the prompt names another item", () => {
  const tasks = [task("p#aaaa", "Review"), task("p#cccc", "Write the parser")];
  for (const prompt of ['Check "Write the parser"', "Check p#cccc"])
    expect(refusal(() => spawn(tasks, [prompt, "Review"].join(PART))).targets?.sort()).toEqual(["p#aaaa", "p#cccc"]);
  expect(spawn(tasks, ['Check "Review"', "review"].join(PART))).toMatchObject({ ref: "p#aaaa" });
});

test("a short id marks a ticket item and a closed item as a qualified ref does, and a ref of no registered project starts a title", () => {
  const tasks = [task("item:x", "p#tttt: ship it", "pending", { ticket: "p#tttt" }), task("p#cccc", "Review the docs"), task("p#dddd", "Ship it", "completed")];
  expect(spawn(tasks, 'task: #tttt. Unlike "Review the docs".')).toMatchObject({ ref: "p#tttt", ticket: true });
  expect(spawn(tasks, 'task: #dddd. Unlike "Review the docs".')).toEqual({});
  expect(spawn(tasks, 'Kata task: acme#1234 crash\nUnlike "Review the docs".').ref).toBeUndefined();
});

test("a shorter overlapping title named by its own ref is a second target", () => {
  const tasks = [task("p#aaaa", "Write tests"), task("p#cccc", "Write tests for parser edge cases")];
  expect(refusal(() => spawn(tasks, "p#aaaa and Write tests for parser edge cases")).targets).toEqual(["p#aaaa", "p#cccc"]);
});

test("CJK and guillemet quotes name a title", () => {
  const tasks = [task("p#aaaa", "Parser")];
  for (const text of ["「Parser」を直す", "『Parser』", "Corrige « Parser » stp", "Behebe »Parser« bitte", "修复《Parser》"])
    expect(spawn(tasks, text)).toMatchObject({ ref: "p#aaaa" });
});

test("two overlapping titles each quoted or marked on their own are refused", () => {
  const tasks = [task("p#aaaa", "Write tests"), task("p#cccc", "Write tests for parser edge cases")];
  for (const text of ['Do "Write tests" and "Write tests for parser edge cases"', "Kata task: Write tests\nKata task: Write tests for parser edge cases", "task: p#aaaa\nKata task: Write tests for parser edge cases"])
    expect(refusal(() => spawn(tasks, text)).targets).toEqual(["p#aaaa", "p#cccc"]);
  expect(spawn(tasks, 'Do "Write tests for parser edge cases"')).toMatchObject({ ref: "p#cccc" });
});

test("a Codex task_name's marked ref is its own project's ticket item, not another project's item with the same short id", () => {
  const tasks = [task("item:x", "p#aaaa: write the parser", "pending", { ticket: "p#aaaa" }), task("other#aaaa", "Review the docs")];
  expect(resolveSpawn(codexSpawnText(["p#aaaa"]), { tasks }, FREE, new Set(["p", "other"]), "The task", TODO_WORDING)).toEqual({ ref: "p#aaaa", ticket: true, title: "write the parser" });
});

test("the line for a role name whose item is closed names the task_name that works it after a reopen", () => {
  const line = markerClosedLine("reader", "reviewer", "kata-plugin#ab12");
  expect(line).toContain("kata reopen kata-plugin#ab12");
  expect(line).toContain("`kata_plugin_ab12`");
});

test("an item named by unquoted title beside an explicit target is still a second target", () => {
  const tasks = [task("p#aaaa", "Triage the inbox"), task("p#cccc", "Review the docs again")];
  expect(refusal(() => spawn(tasks, 'Work "Triage the inbox", then Review the docs again')).targets).toEqual(["p#aaaa", "p#cccc"]);
});

test("a lookalike ref of an unregistered project is neither target nor context", () => {
  expect(spawn([task("p#aaaa", "Triage the inbox")], 'Work "Triage the inbox"; notes in README.md#tasks and zz#abcd')).toEqual({ ref: "p#aaaa", title: "Triage the inbox" });
});

test("a local plan task named beside a mentioned outside ticket waits instead of reserving the mention", () => {
  expect(spawn([task("local:1", "Triage the inbox")], 'Work "Triage the inbox"; see p#bbbb', undefined, true)).toEqual({ wait: true, context: ["p#bbbb"] });
});

test("a quoted exact action of a ticket item names it, and the ticket ref beside it is context", () => {
  expect(spawn([task("item:a", "p#aaaa: write the parser", "pending", { ticket: "p#aaaa" })], 'Do "write the parser". See p#bbbb')).toEqual({ ref: "p#aaaa", ticket: true, title: "write the parser", context: ["p#bbbb"] });
});

test("a ticket written with its full id beside its short ref lists neither as context", () => {
  const full = "p#01arz3ndektsv4rrffq69g5fax", short = "p#rrffq69g5fax";
  expect(spawn([task("p#aaaa", "Triage the inbox")], `task: ${full}; also ${short}`)).toEqual({ ref: full, ticket: true });
});

test("quoting the action or the whole text of a ticket item whose ticket is the plan parent does not delegate the parent", () => {
  const tasks = [task("item:p", "p#pppp: verify the release", "pending", { ticket: "p#pppp" })];
  expect(spawn(tasks, 'Do "verify the release"', "p#pppp").ref).toBeUndefined();
  expect(spawn(tasks, 'Do "p#pppp: verify the release"', "p#pppp").ref).toBeUndefined();
});

test("a plan task cited by its full id is that task, not an outside ticket", () => {
  const full = `p#${"0".repeat(22)}aaaa`;
  const tasks = [task("p#aaaa", "Triage the inbox")];
  expect(namedTargets(tasks, `task: ${full}; see p#bbbb`, P)).toMatchObject({ tasks: [{ ref: "p#aaaa" }], tickets: ["p#bbbb"] });
  expect(spawn(tasks, `task: ${full}; see p#bbbb`)).toMatchObject({ ref: "p#aaaa", context: ["p#bbbb"] });
});

test("a full id marked as the work names its item in a project the ref grammar cannot read", () => {
  const full = `\u00e91#${"0".repeat(22)}aaaa`;
  const tasks = [task("\u00e91#aaaa", "Triage the inbox"), task("\u00e91#bbbb", "Review the docs")];
  expect(spawn(tasks, `task: ${full}. Read \u00e91#bbbb for background.`)).toMatchObject({ ref: "\u00e91#aaaa" });
});

test("a ticket item's ticket written with its full id is that one target, not also an outside ticket", () => {
  const tasks = [task("item:x", "p#tttt: ship it", "pending", { ticket: "p#tttt" })];
  const text = `task: p#${"0".repeat(22)}tttt`;
  expect(namedTargets(tasks, text, P)).toMatchObject({ tasks: [{ ref: "item:x" }], tickets: [] });
  expect(spawn(tasks, text)).toMatchObject({ ref: "p#tttt", ticket: true });
});
test("the plan parent written with its full id is no target", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  const full = `p#${"0".repeat(22)}pppp`;
  expect(namedTargets(tasks, `task: ${full}`, P, "p#pppp")).toEqual({ tasks: [], tickets: [] });
  expect(namedTargets(tasks, `task: p#pppp`, P, "p#pppp")).toEqual({ tasks: [], tickets: [] });
});
test("citing the ticket of an abandoned or completed item still names that ticket", () => {
  for (const status of ["abandoned", "completed"] as const) {
    const tasks = [task("item:i", "p#tttt: ship it", status, { ticket: "p#tttt" })];
    expect(spawn(tasks, "Fix the regression in p#tttt")).toEqual({ ref: "p#tttt", ticket: true });
  }
});

test("an ignored ref is neither a target nor context", () => {
  const tasks = [task("p#aaaa", "Triage the inbox")];
  const text = 'Work "Triage the inbox". See p#bbbb and p#cccc.';
  expect(resolveSpawn(text, { tasks }, FREE, P, "The task", TODO_WORDING, new Set(["p#bbbb"]))).toEqual({ ref: "p#aaaa", title: "Triage the inbox", context: ["p#cccc"] });
  expect(resolveSpawn("Compare p#bbbb with p#cccc", { tasks: [] }, FREE, P, "The task", TODO_WORDING, new Set(["p#bbbb", "p#cccc"]))).toEqual({});
});

test("a ref is in task position when marked, or when it prefixes the first line", () => {
  expect(taskPosition("task: p#bbbb", "p#bbbb")).toBe(true);
  expect(taskPosition("\n  p#bbbb: fix the parser\nsee p#cccc", "p#bbbb")).toBe(true);
  expect(taskPosition("p#bbbb: fix the parser\nsee p#cccc", "p#cccc")).toBe(false);
  expect(taskPosition('Summarise {"pr":"p#bbbb"}', "p#bbbb")).toBe(false);
});

// An item an agent of the spawn's own Workflow run holds is shared through a child issue, unless it is blocked.
test("a blocked item that the run's agent holds takes no child: the spawn is untracked and reports on it", () => {
  const held = (key: string): Held => new Map<string, string | undefined>([[key, "wf_1"]]);
  const plain = task("p#aaaa", "Triage the inbox", "blocked");
  expect(resolveSpawn("Work p#aaaa", { tasks: [plain], parent: "p#par" }, held("p#aaaa"), P, "The task", TODO_WORDING, new Set(), ref => ref === "p#aaaa")).toEqual({ blocked: { ref: "p#aaaa" } });
  expect(resolveSpawn("Work p#aaaa", { tasks: [{ ...plain, status: "pending" }], parent: "p#par" }, held("p#aaaa"), P, "The task", TODO_WORDING, new Set(), ref => ref === "p#aaaa")).toMatchObject({ shares: "p#aaaa" });
  const item = task("item:fix", "p#bbbb: Fix the lexer", "blocked", { ticket: "p#bbbb" });
  expect(resolveSpawn('Work "Fix the lexer"', { tasks: [item] }, held("p#bbbb"), P, "The task", TODO_WORDING, new Set(), ref => ref === "p#bbbb")).toEqual({ blocked: { ref: "p#bbbb" } });
});

test("the refusal of a held item offers a Kata task line only where a delegate's line makes an item", () => {
  const held: Held = new Map([["p#aaaa", undefined]]);
  const tasks = [task("p#aaaa", "Triage the inbox")];
  const message = (wording: typeof TODO_WORDING) => refusal(() => resolveSpawn("Work p#aaaa", { tasks }, held, P, "The task", wording)).message;
  expect(message(TODO_WORDING)).toContain('"Kata task: <title>"');
  expect(message({ ...TODO_WORDING, ownItem: undefined })).toBe("Plan task p#aaaa is already delegated. Wait for the agent that holds it, or name another open item.");
});

// What a core knows: the list as read, and the names it listed earlier or its plan holds.
const known = (listed: string[], earlier: string[] = []): Names => ({ listed: new Set(listed), earlier: new Set([...listed, ...earlier]) });
// The ticket's ref, `refused <ref>`, `unread <ref>`, or nothing for a plain step.
const read = (text: string, names: Names, check?: ListCheck) => { const found = readItem(text, names, check); return found && `${found.refused ? "refused " : found.unread ? "unread " : ""}${found.ref}`; };

test("an item reads as its ticket, as plain text or as refused, by what the list said and whether it could be read", () => {
  const listed = known(["My App", "日本 アプリ", "issue", "C# App"]);
  const gone = known(["w"], ["My App", "PR"]);
  const rows: [string, Names, ListCheck, string | undefined][] = [
    ["My App#bc7q: fix it", listed, "read", "My App#bc7q"],
    ["日本 アプリ#bc7q: fix it", listed, "read", "日本 アプリ#bc7q"],
    ["C# App#bc7q: fix it", listed, "read", "C# App#bc7q"],
    ["issue#4567: fix it", listed, "read", "issue#4567"],
    ["prod#1234: review", known([]), "read", "prod#1234"],
    // Not listed, and never was: prose.
    ["Other App#bc7q: fix it", listed, "read", undefined],
    ["PR#1234: review", listed, "read", undefined],
    ["GH#1234: review", listed, "read", undefined],
    ["MR#1234: review", listed, "read", undefined],
    // Renamed or deleted since it was listed, or held by the plan.
    ["My App#bc7q: fix it", gone, "read", "refused My App#bc7q"],
    ["PR#1234: review", gone, "read", undefined],
    // Listed late: the next read of the list makes it a ticket.
    ["Late App#bc7q: fix it", known([]), "read", undefined],
    ["Late App#bc7q: fix it", known(["Late App"]), "read", "Late App#bc7q"],
    // The list could not be read while Kata answers.
    ["Other App#bc7q: fix it", known([]), "failed", "refused Other App#bc7q"],
    ["My App#bc7q: fix it", gone, "failed", "refused My App#bc7q"],
    ["PR#1234: review", known([]), "failed", undefined],
    ["PR#1234: review", gone, "failed", "refused PR#1234"],
    // A name that was listed is refused however it looks.
    ["Acme (EU)#bc7q: fix it", known([], ["Acme (EU)"]), "read", "refused Acme (EU)#bc7q"],
    ["Acme (EU)#bc7q: fix it", known([], ["Acme (EU)"]), "failed", "refused Acme (EU)#bc7q"],
    ["Acme (EU)#bc7q: fix it", known([]), "failed", undefined],
    // Never listed, an all-digit id is prose when the list cannot be read; another id is not.
    ["Fix PR#1234: tests", known([]), "failed", undefined],
    ["Follow up on PR#1234: x", known([]), "failed", undefined],
    ["Fix bug#1234: tests", known([]), "failed", undefined],
    ["Support PR#ab12: fix it", known([]), "failed", "refused Support PR#ab12"],
    ["Fix PR#1234: tests", known([], ["Fix PR"]), "failed", "refused Fix PR#1234"],
    // Kata down: nothing unchecked is refused, and only a local plan may take it.
    ["Other App#bc7q: fix it", known([]), "down", "unread Other App#bc7q"],
    ["My App#bc7q: fix it", gone, "down", "unread My App#bc7q"],
    ["Acme (EU)#bc7q: fix it", known([]), "down", "unread Acme (EU)#bc7q"],
    ["See issue #4567: tests", known([]), "down", "unread See issue #4567"],
    // Prose with refs in it is refused while Kata answers.
    ...(["read", "failed"] as const).flatMap(check => ["See issue #4567: tests", "Fix the parser in PR#1234: tests", "Follow up (My App#bc7q: the fix)", "Read notes. Then My App#bc7q: fix", "Check w, then My App#bc7q: fix"]
      .map((text): [string, Names, ListCheck, undefined] => [text, gone, check, undefined])),
  ];
  for (const [text, names, check, expected] of rows) expect(read(text, names, check), `${check}: ${text}`).toBe(expected);
  expect(itemTicket("My App#bc7q: fix it")).toBeUndefined();
  expect(itemTicket("My App#bc7q: fix it", gone)).toBeUndefined();
  const asked = ["My App#bc7q: a", "See issue #4567: b", "PR#1234: c", "prod#1234: d"].flatMap(text => { const ref = itemPrefix(text); return ref && asksList(projectOf(ref)) ? [projectOf(ref)] : []; });
  expect(asked).toEqual(["My App", "PR"]);
  expect(ticketAction("Renamed App#bc7q: fix it")).toBe("fix it");
  expect(qualifiedRefs("read My App#bc7q, then w#aa11", new Set(["My App", "w"]))).toEqual(["My App#bc7q", "w#aa11"]);
  expect(["My App#bc7q", "w#aa11", "Other App#bc7q", "My App#bc7q and more"].map(value => isRefValue(value, ["My App"]))).toEqual([true, true, false, false]);
  expect(isRefValue("My App#bc7q")).toBe(false);
});

test("a ref in a printed command is one shell word", () => {
  for (const [ref, word] of [["w#aa11", "w#aa11"], ["café#aa11", "café#aa11"], ["<ref>", "<ref>"], ["My App#aa11", "'My App#aa11'"], ["it's#aa11", "'it'\\''s#aa11'"], ["#aa11", "'#aa11'"]] as const)
    expect(shellRef(ref)).toBe(word);
});

test("a turn ends in a question whatever the script or the marks that close it", () => {
  for (const text of ["Continue?", "继续吗？", "هل أتابع؟", "**Should I continue?**", "`Run it?`", "(Which one?)", "「続けますか？」", "Fertig?“", "Να συνεχίσω;", "Συνεχίζω\u037e  "])
    expect(endsInQuestion(text), text).toBe(true);
  for (const text of ["Done.", "Why? Because.", "const x = 1;", "See `a?.b`", "", "**Done**"]) expect(endsInQuestion(text), text).toBe(false);
});
