import { expect, test } from "bun:test";
import { jsonBlocks, mcpBlocks, mcpOutcome, mcpVerb } from "../core/mcp";
import { kataShell } from "../core/shell";

const shell = kataShell({ basename: file => file.split("/").pop()!, executable: "kata", vars: [] });
const issue = { qualified_ref: "demo#8nch", ref: "8nch", status: "open" };
const claimed = { changed: true, issue, project: { name: "demo" }, event: { type: "issue.assigned" } };

test("a tool is a Kata verb by the kata_<verb> ending of its name, whatever the host and server", () => {
	const named: [string, string | undefined][] = [
		["mcp__kata__kata_claim", "claim"], ["mcp__kata-mcp__kata_close", "close"], ["mcp__tracker__kata_create", "create"],
		["kata_kata_show", "show"], ["tracker_kata_next", "next"], ["mcp__kata_search", "search"], ["mcp__kata_mcp_kata_list", "list"], ["mcp__kata_comment", "comment"],
		["mcp__kata__kata_load_issue_lifecycle", undefined], ["mcp__kata__kata_delete", undefined], ["mcp__kata__katas_claim", undefined], ["bash", undefined], ["claim", undefined],
	];
	for (const [tool, verb] of named) expect(mcpVerb(tool), tool).toBe(verb as any);
});

test("a result counts only with the shape of its verb: a look-alike tool is ignored", () => {
	expect(mcpOutcome("claim", { structuredContent: claimed })?.issue).toBe("demo#8nch");
	expect(mcpOutcome("claim", { structuredContent: { ok: true } })).toBeUndefined();
	expect(mcpOutcome("claim", { structuredContent: { issue: { qualified_ref: "README.md#tasks", ref: "other" }, project: { name: "demo" } } })).toBeUndefined();
	expect(mcpOutcome("claim", { structuredContent: { issue } })).toBeUndefined();
	expect(mcpOutcome("next", { structuredContent: { issue } })?.projects).toEqual(["demo"]);
	expect(mcpOutcome("list", { structuredContent: { issues: [issue, { qualified_ref: "other#9nch", ref: "9nch" }], project: { name: "demo" } } })?.issues).toEqual(["demo#8nch", "other#9nch"]);
	expect(mcpOutcome("search", { structuredContent: { results: [{ issue }], project: { name: "demo" } } })?.issues).toEqual(["demo#8nch"]);
	expect(mcpOutcome("comment", { structuredContent: { comment: { uid: "c" }, issue } })?.issue).toBe("demo#8nch");
	expect(mcpOutcome("show", { structuredContent: { comment: {}, issue } })).toBeUndefined();
});

test("a result is found where each host puts it: structured content, a result object, details or JSON in the text", () => {
	const text = JSON.stringify(claimed);
	for (const source of [
		{ structuredContent: claimed }, { result: claimed }, { result: { structuredContent: claimed } }, { details: claimed },
		{ content: [{ type: "text", text }] }, { content: text }, { result: text }, { result: { content: [{ type: "text", text }] } },
		{ content: [{ type: "text", text: `\`\`\`json\n${text}\n\`\`\`` }] },
	]) expect(mcpOutcome("claim", source)?.issue, JSON.stringify(source)).toBe("demo#8nch");
	expect(mcpOutcome("claim", { content: [{ type: "text", text: "404 issue_not_found: issue not found" }] })).toBeUndefined();
});

test("a repeated close reports no change", () => {
	expect(mcpOutcome("close", { structuredContent: { changed: false, issue, project: { name: "demo" } } })?.changed).toBe(false);
	expect(mcpOutcome("close", { structuredContent: { changed: true, issue, project: { name: "demo" }, event: {} } })?.changed).toBe(true);
});

test("omp's bash output holds one fenced block per successful call", () => {
	const block = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
	expect(jsonBlocks(`${block(claimed)}\n${block({ a: 1 })}`)).toHaveLength(2);
	expect(mcpBlocks("claim", `${block({ a: 1 })}\n${block(claimed)}`)).toHaveLength(1);
});

test("omp's builtin is lexed from a command that starts with it: operand, --ref, -j JSON, @file", () => {
	const words = (command: string) => shell.mcpCommands(command).map(call => [call.verb, call.words, call.proven]);
	expect(words("mcp__kata_claim 8nch --ttl-seconds 600")).toEqual([["claim", ["8nch", "600"], true]]);
	expect(words("mcp__kata_claim --ref demo#8nch")[0][1]).toEqual(["demo#8nch"]);
	expect(words(`mcp__kata_claim -j '{"ref":"8nch"}'`)[0][1]).toContain("8nch");
	expect(words("mcp__kata_close @/tmp/close.json")).toEqual([["close", [], true]]);
	expect(words("mcp__kata_show 8nch && mcp__kata_claim 8nch")).toHaveLength(2);
	expect(words("mcp__kata_claim 8nch && true")[0][2]).toBe(true);
	expect(words("mcp__kata_claim 8nch; true")[0][2]).toBe(false);
	expect(words("false | mcp__kata_claim 8nch")[0][2]).toBe(false);
});

test("a builtin behind an assignment, a prefix or a script is no call", () => {
	for (const command of ["FOO=1 mcp__kata_claim 8nch", "env FOO=1 mcp__kata_claim 8nch", "echo mcp__kata_claim 8nch", "./run.sh mcp__kata_claim", "bun mcp__kata_claim.ts", "kata claim 8nch"]) expect(shell.mcpCommands(command), command).toEqual([]);
});
