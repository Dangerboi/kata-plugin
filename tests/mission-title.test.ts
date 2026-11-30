import { expect, test } from "bun:test";
import { missionTitle } from "../core/delegates";
import { TITLE_MAX } from "../core/model";

const rows: [string, string, string, string][] = [
  ["a one-word heading is skipped", "Head", "# Target\nSurvey the core modules.", "Subagent Head: Survey the core modules."],
  ["a heading with content gives its text", "Content", "# Fix the crash\nSecond line.", "Subagent Content: Fix the crash"],
  ["#Target has no space after the hash, so it is a title", "NoSpace", "#Target\nSurvey the plugins.", "Subagent NoSpace: #Target"],
  ["#abc1 fix is a title", "Hash", "#abc1 fix", "Subagent Hash: #abc1 fix"],
  ["a setext heading is a label and its underline is skipped", "Setext", "Target\n=====\nRead the traces.", "Subagent Setext: Read the traces."],
  ["a rule line is skipped", "Rule", "---\nTrace the parser.", "Subagent Rule: Trace the parser."],
  ["a closed code block is skipped whole", "Closed", "```ts\nconst a = 1;\n```\nRead the closed block.", "Subagent Closed: Read the closed block."],
  ["a tilde block is skipped whole", "Fence", "~~~ts\nTrace\n~~~\nTrace the lexer.", "Subagent Fence: Trace the lexer."],
  ["an unclosed code block skips to the end", "Open", "```\nconst a = 1;", "Subagent Open"],
  ["bold labels, a bare label and a tag line are skipped and the list marker dropped", "Bold", "**Context**\n**Context:**\nTask:\n<task>\n1. Read the docs.", "Subagent Bold: Read the docs."],
  ["a checkbox marker is dropped", "Check", "- [ ] Fix the box.", "Subagent Check: Fix the box."],
  ["a bare relative path line is skipped", "RelPath", "docs/spec.md\nFix the bug.", "Subagent RelPath: Fix the bug."],
  ["a URL line is skipped", "Url", "https://github.com/x/y/pull/3\nReview this PR.", "Subagent Url: Review this PR."],
  ["a backticked path line is skipped", "Code", "`core/x.ts`\nRead it.", "Subagent Code: Read it."],
  ["Windows path lines are skipped", "Winpath", "Brief: C:\\tmp\\s2.md. Checkout: C:\\repo\nC:\\Users\\me\\brief.md\nFix the winner.", "Subagent Winpath: Fix the winner."],
  ["pointer lines are skipped", "Brief", "Brief: /tmp/x.md. Checkout: /home/me/repo\n/tmp/x.md\nTrace the settle path.", "Subagent Brief: Trace the settle path."],
  ["prose after sentence-ending pointers is the title", "Prose", "Brief: /tmp/b.md. Checkout: /home/x/r. Fix the three findings.", "Subagent Prose: Fix the three findings."],
  ["a bold pointer label is skipped", "Bolded", "**Brief:** /tmp/x.md\nRead the guides.", "Subagent Bolded: Read the guides."],
  ["a backticked pointer line is skipped", "Tick", "`Brief: /tmp/y.md`\nRead the notes.", "Subagent Tick: Read the notes."],
  ["a label and path followed by prose stays whole", "Bug", "Bug: /api/x returns 401\nSecond line.", "Subagent Bug: Bug: /api/x returns 401"],
  ["a labelled path with a clause stays whole", "Plan", "Plan: /api/users returns 500, fix the handler", "Subagent Plan: Plan: /api/users returns 500, fix the handler"],
  ["a labelled path with a parenthesis stays whole", "Branch", "Checkout: /home/u/x (branch fix/x)\nRead the code.", "Subagent Branch: Checkout: /home/u/x (branch fix/x)"],
  ["emphasis inside words stays", "Ident", "Fix the __init__ import and 2**10", "Subagent Ident: Fix the __init__ import and 2**10"],
  ["prose after a pointer keeps its identifiers", "Idents", "Brief: /tmp/b.md. Fix the __init__ import and *args with `_x_`.", "Subagent Idents: Fix the __init__ import and *args with `_x_`."],
  ["a label outside the list is prose", "Fix", "Fix: plugins/pi/children.ts\nThe exit hook races.", "Subagent Fix: Fix: plugins/pi/children.ts"],
  ["a ticket and a checkout pointer are skipped", "Ticket", "Ticket demo#abcd. Checkout: /home/u/kp\nImplement the fix.", "Subagent Ticket: Implement the fix."],
  ["a labelled ref line is skipped", "Ref", "Ticket: demo#abcd\nImplement the fix.", "Subagent Ref: Implement the fix."],
  ["a bold label with the colon outside is a label", "BoldLabel", "**Brief**: /tmp/x.md\nRead the bold.", "Subagent BoldLabel: Read the bold."],
  ["an italic label with the colon outside is a label", "ItalLabel", "_Brief_: /tmp/x.md\nRead the italic.", "Subagent ItalLabel: Read the italic."],
  ["a list item with a bold label is a pointer line", "ListLabel", "- **Brief**: /tmp/x.md\nRead the list.", "Subagent ListLabel: Read the list."],
  ["a table row is skipped", "Table", "| File | Change |\nRead the table.", "Subagent Table: Read the table."],
  ["closing hashes of a heading are dropped", "Closing", "## Fix the crash ##", "Subagent Closing: Fix the crash"],
  ["CRLF lines", "Crlf", "# Target\r\nRead the logs.\r\n", "Subagent Crlf: Read the logs."],
  ["a CJK heading of more than four characters is used", "Cjk", "# 修复登录崩溃问题", "Subagent Cjk: 修复登录崩溃问题"],
  ["a short CJK heading is skipped", "CjkShort", "# 目标\nRead the CJK docs.", "Subagent CjkShort: Read the CJK docs."],
  ["a heading-only task has the bare name", "Bare", "## Items", "Subagent Bare"],
  ["omp's allocated id is filtered from a repeated name line", "R9Fix-2", "## Items\nR9Fix", "Subagent R9Fix-2"],
  ["a nested id is filtered by its own name", "Parent.Name", "## Items\nName", "Subagent Parent.Name"],
  ["the description follows a heading-only task", "Described", "## Items\nDescribed\nAudit the mirror", "Subagent Described: Audit the mirror"],
];

for (const [label, name, task, title] of rows) test(`mission title: ${label}`, () => expect(missionTitle(name, task)).toBe(title));

test("mission title: a long line is cut on a word boundary near the limit", () => {
  const title = missionTitle("Long", `${"alpha ".repeat(30)}omega`);
  expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
  expect(title.endsWith("alpha")).toBe(true);
});

test("mission title: with no space in the back half the line is cut at the limit", () => {
  const title = missionTitle("Early", `Investigate ${"x".repeat(200)}`);
  expect(title.length).toBe(TITLE_MAX);
  expect(title).toContain("xxxxx");
});

test("mission title: a cut never splits a surrogate pair", () => {
  const head = "Subagent Emoji: ";
  const title = missionTitle("Emoji", `${"y".repeat(TITLE_MAX - head.length - 1)}\u{1F600}tail`);
  expect(title).not.toMatch(/[\ud800-\udbff]$/);
  expect(title.length).toBeLessThanOrEqual(TITLE_MAX);
});
