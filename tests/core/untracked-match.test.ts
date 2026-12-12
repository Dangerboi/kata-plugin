import { expect, test } from "bun:test";
import { resemblanceOpen, resemblingItem } from "../../core/spawn-match";
import type { Task } from "../../core/model";

const task = (ref: string, content: string, extra: Partial<Task> = {}): Task => ({ ref, content, phase: "", status: "pending", ...extra });
const pick = (text: string, ...tasks: Task[]) => resemblingItem(tasks, text);

test("an item whose title words the text has is the match, by ref", () => {
  expect(pick("Please build the sigma widget layout", task("k#1", "Build the sigma widget"), task("k#2", "Lead step"))).toEqual({ title: "Build the sigma widget", ref: "k#1" });
});
test("a tie, one shared word and a thin overlap match nothing", () => {
  expect(pick("fix the parser", task("k#1", "Fix parser tests"), task("k#2", "Fix parser docs"))).toBeUndefined();
  expect(pick("look at widget", task("k#1", "Tidy a widget"))).toBeUndefined();
  expect(pick("alpha beta", task("k#1", "alpha beta gamma delta epsilon"))).toBeUndefined();
});
test("a long text that shares half of a title's words by chance gets no guess", () => {
  expect(pick("research how the parser handles unicode, then report on the build system", task("k#1", "Document the parser output"))).toBeUndefined();
  expect(pick("research how the parser handles unicode, then document its output", task("k#1", "Document the parser output"))).toEqual({ title: "Document the parser output", ref: "k#1" });
});
test("the best score wins over a runner-up with fewer words", () => {
  expect(pick("fix the parser tests today", task("k#1", "Fix parser tests"), task("k#2", "Fix parser docs"))).toEqual({ title: "Fix parser tests", ref: "k#1" });
});
test("a ticket item matches on its action and names the ticket; a local plan names the title alone; skipped and closed items never match", () => {
  const item = task("demo#ab12", "demo#cd34: Build the sigma widget", { ticket: "demo#cd34" });
  expect(pick("build the sigma widget", item)).toEqual({ title: "Build the sigma widget", ref: "demo#cd34" });
  expect(resemblingItem([task("local-1", "Build the sigma widget")], "build the sigma widget", { local: true })).toEqual({ title: "Build the sigma widget" });
  expect(resemblingItem([task("k#1", "Build the sigma widget")], "build the sigma widget", { skip: () => true })).toBeUndefined();
  expect(pick("build the sigma widget", task("k#1", "Build the sigma widget", { status: "completed" }))).toBeUndefined();
  expect(resemblanceOpen([task("k#1", "Build the sigma widget", { status: "completed" })], { title: "Build the sigma widget", ref: "k#1" })).toBe(false);
});
