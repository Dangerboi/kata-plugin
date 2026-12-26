import { expect, test } from "bun:test";
import { createMcpRoute, mcpBlocks, mcpOutcome, mcpVerb } from "../../core/mcp";
import { kataShell } from "../../core/shell";
import { ownCloses } from "../../core/workflow-runs";
import { citedTests } from "../../core/cited-tests";
import { LIMITS } from "../../core/limits";

const shell = kataShell({ basename: file => file.split("/").pop()!, executable: "kata", vars: [] });

const route = (teammate: string, version?: string, now?: () => number) => createMcpRoute({ agent: () => ({ teammate }), assignment: () => undefined, teammateOf: () => teammate } as any, { release: () => version === undefined ? undefined : { version }, now });
// What a host's `mcp.route` makes of a delegate's call: the input to use, or undefined when the call goes as it is. `schema`: what the host lists for the tool.
const mcpDelegateInput = (tool: string, input: Record<string, unknown>, teammate: string, evidence: { schema?: unknown; version?: string } = {}) => {
	const routed = route(teammate, evidence.version).route({}, tool, input, { delegate: "agent", ...evidence.schema !== undefined ? { schema: () => evidence.schema } : {} });
	return routed && "input" in routed ? routed.input : undefined;
};
// A route that results taught which servers answer in Kata's shape; `carries`: whether it gives a delegate's call to `tool` a teammate.
const learner = () => {
	const mcp = route("ana");
	const carries = (tool: string, input: Record<string, unknown> = { title: "T", idempotency_key: "k" }) => {
		const routed = mcp.route({}, tool, input, { delegate: "agent" });
		return !!routed && "input" in routed;
	};
	return { learn: mcp.learn, carries };
};
const doneClose = (tool: string, input: unknown) => ownCloses(shell, { mcp: { tool, input } }, "/work")[0];
const issue = { qualified_ref: "demo#8nch", ref: "8nch", status: "open" };
const claimed = { changed: true, issue, project: { name: "demo" }, event: { type: "issue.assigned" } };

test("a tool is a Kata verb by the kata_<verb> ending of its name, whatever the host and server", () => {
	const named: [string, string | undefined][] = [
		["mcp__kata__kata_claim", "claim"], ["mcp__kata-mcp__kata_close", "close"], ["mcp__tracker__kata_create", "create"],
		["kata_kata_show", "show"], ["tracker_kata_next", "next"], ["mcp__kata_search", "search"], ["mcp__kata_mcp_kata_list", "list"], ["mcp__kata_comment", "comment"], ["mcp__kata_notify", "notify"], ["mcp__kata__kata_wait", undefined], ["mcp__kata__kata_inbox", undefined], ["kata.notify", undefined],
		["mcp__kata__kata_load_issue_lifecycle", undefined], ["mcp__kata__kata_delete", "delete"], ["mcp__kata__kata_checklist", "checklist"], ["mcp__kata__kata_set_label", "set_label"], ["kata_kata_edit_comment", "edit_comment"], ["mcp__kata_set_metadata", "set_metadata"], ["opencode_kata_kata_create", "create"], ["mcp__kata__kata_label", undefined], ["mcp__kata__kata_bridge_bind", undefined], ["mcp__kata__katas_claim", undefined], ["bash", undefined], ["claim", undefined],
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

test("omp's bash output holds one fenced block per successful call, and each is read", () => {
	const block = (value: unknown) => `\`\`\`json\n${JSON.stringify(value)}\n\`\`\``;
	expect(mcpOutcome("claim", { content: `${block({ a: 1 })}\n${block(claimed)}` })?.issue).toBe("demo#8nch");
	expect(mcpBlocks("claim", `${block({ a: 1 })}\n${block(claimed)}\n${block(claimed)}`)).toHaveLength(2);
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

test("a builtin behind an assignment, `!`, `time`, `command` or a reserved word is a call; behind a program prefix or in a script it is none", () => {
	const words = (command: string) => shell.mcpCommands(command).map(call => [call.verb, call.words]);
	for (const command of ["FOO=1 mcp__kata_claim 8nch", "! mcp__kata_claim 8nch", "time mcp__kata_claim 8nch", "command mcp__kata_claim 8nch", "if mcp__kata_claim 8nch; then echo ok; fi", "{ mcp__kata_claim 8nch; }", "( mcp__kata_claim 8nch )", "for i in 1; do mcp__kata_claim 8nch; done"]) expect(words(command), command).toEqual([["claim", ["8nch"]]]);
	for (const command of ["env FOO=1 mcp__kata_claim 8nch", "nohup mcp__kata_claim 8nch", "timeout 5 mcp__kata_claim 8nch", "exec mcp__kata_claim 8nch", "echo mcp__kata_claim 8nch", "./run.sh mcp__kata_claim", "bun mcp__kata_claim.ts", "kata claim 8nch"]) expect(shell.mcpCommands(command), command).toEqual([]);
});

test("a create's title, `-j` JSON and a next's operands name no issue, so the result's block is not matched against them", () => {
	const words = (command: string) => shell.mcpCommands(command).map(call => [call.verb, call.words]);
	expect(words(`mcp__kata_create -j '{"title":"T","idempotency_key":"k"}'`)).toEqual([["create", []]]);
	expect(words(`mcp__kata_create "My title" --idempotency-key k`)).toEqual([["create", []]]);
	expect(words("mcp__kata_next --project demo")).toEqual([["next", []]]);
});

const created = { title: "Found a bug", idempotency_key: "k1" };
const commented = { ref: "8nch", body: "progress", idempotency_key: "k2" };

test("a delegate's create and comment input gets its teammate, whatever the host names the tool; another teammate in it is overwritten", () => {
	for (const tool of ["mcp__kata__kata_create", "kata_kata_create", "mcp__kata_create", "mcp__tracker__kata_create"]) expect(mcpDelegateInput(tool, created, "ana"), tool).toEqual({ ...created, teammate: "ana" });
	expect(mcpDelegateInput("kata_kata_comment", { ...commented, reply_to: "c:1", kind: "note" }, "ana")).toEqual({ ...commented, reply_to: "c:1", kind: "note", teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata__kata_create", { ...created, teammate: "boss", project: "omptest" }, "ana")).toEqual({ ...created, teammate: "ana", project: "omptest" });
	expect(mcpDelegateInput("mcp__kata__kata_create", { ...created, teammate: "ana" }, "ana")).toBeUndefined();
});

test("a delegate's reads take no teammate, and a look-alike tool whose input does not fit Kata's is left alone", () => {
	for (const tool of ["mcp__kata__kata_show", "mcp__kata__kata_search", "bash", "mcp__kata__kata_load_issue_mutation"]) expect(mcpDelegateInput(tool, { ...created, ...commented }, "ana", { version: "0.27.0" }), tool).toBeUndefined();
	expect(mcpDelegateInput("x_kata_create", { name: "widget" }, "ana")).toBeUndefined();
	expect(mcpDelegateInput("x_kata_create", { title: "t" }, "ana")).toBeUndefined();
	expect(mcpDelegateInput("x_kata_comment", { ref: "8nch", body: "b" }, "ana")).toBeUndefined();
	expect(mcpDelegateInput("x_kata_comment", { ref: 1, body: "b", idempotency_key: "k" }, "ana")).toBeUndefined();
});

// What each issue write needs to fit Kata's input, and the call that has it.
const writes: [string, Record<string, unknown>][] = [
	["checklist", { ref: "8nch", action: "add", text: "Add a test" }],
	["claim", { ref: "8nch" }], ["close", { ref: "8nch", reason: "done", message: "m", evidence: [] }], ["edit", { ref: "8nch", title: "T" }],
	["edit_comment", { ref: "8nch", comment_ref: "c:1", body: "b" }], ["move", { ref: "8nch", to_project: "other" }], ["set_deadline", { ref: "8nch", deadline: "2026-12-31" }],
	["set_label", { ref: "8nch", label: "bug", present: true }], ["set_metadata", { ref: "8nch", patch: { a: 1 } }], ["set_schedule", { ref: "8nch", schedule: "2026-12-31" }],
	["delete", { ref: "8nch", confirm: "8nch" }], ["reopen", { ref: "8nch" }], ["restore", { ref: "8nch" }], ["assign", { ref: "8nch", owner: "boss" }], ["unassign", { ref: "8nch" }],
];

test("from Kata 0.27.0 a delegate's claim, close and every other issue write gets its teammate, whatever the host names the tool", () => {
	for (const version of ["0.27.0", "v0.27.1", "0.27.0-4-gabc1234", "0.28.0"]) for (const [verb, input] of writes) {
		for (const tool of [`mcp__kata__kata_${verb}`, `kata_kata_${verb}`, `mcp__kata_${verb}`]) expect(mcpDelegateInput(tool, input, "ana", { version }), `${version} ${tool}`).toEqual({ ...input, teammate: "ana" });
		expect(mcpDelegateInput(`mcp__kata__kata_${verb}`, { ...input, teammate: "boss" }, "ana", { version }), `${version} ${verb} overwrites`).toEqual({ ...input, teammate: "ana" });
	}
});

test("on Kata below 0.27.0, a prerelease of it or an unknown version, the writes besides create, comment and notify are left alone", () => {
	for (const version of ["0.26.0", "0.24.0", "0.27.0-rc.1", "dev", undefined]) {
		for (const [verb, input] of writes) expect(mcpDelegateInput(`mcp__kata__kata_${verb}`, input, "ana", { version }), `${version} ${verb}`).toBeUndefined();
		expect(mcpDelegateInput("mcp__kata__kata_create", created, "ana", { version })).toEqual({ ...created, teammate: "ana" });
		expect(mcpDelegateInput("mcp__kata__kata_comment", commented, "ana", { version })).toEqual({ ...commented, teammate: "ana" });
		expect(mcpDelegateInput("mcp__kata__kata_notify", notified, "ana", { version })).toEqual({ ...notified, teammate: "ana" });
	}
});

test("an issue write whose input does not fit Kata's is left alone even on Kata 0.27.0, and the schema decides for a host that lists it", () => {
	const version = "0.27.0";
	for (const [tool, input] of [["x_kata_close", { ref: "8nch" }], ["x_kata_assign", { ref: "8nch" }], ["x_kata_set_label", { ref: 1, label: "l" }], ["x_kata_claim", {}]] as const) expect(mcpDelegateInput(tool, input, "ana", { version }), tool).toBeUndefined();
	const claim = { type: "object", required: ["ref"], properties: { ref: {}, teammate: {} } };
	expect(mcpDelegateInput("mcp__kata_claim", { ref: "8nch" }, "ana", { version, schema: claim })).toEqual({ ref: "8nch", teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata_claim", { ref: "8nch" }, "ana", { version, schema: { ...claim, properties: { ref: {} } } })).toBeUndefined();
	// The schema cannot lift the version gate: a tool that declares a teammate on an older Kata is still not given one.
	expect(mcpDelegateInput("mcp__kata_claim", { ref: "8nch" }, "ana", { version: "0.26.0", schema: claim })).toBeUndefined();
});

test("a refusal of a teammate on an issue write teaches nothing, so Kata's own create still carries it", () => {
	const server = learner();
	for (const [verb] of writes) server.learn(`mcp__kata__kata_${verb}`, { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	expect(server.carries("mcp__kata__kata_create")).toBe(true);
	expect(route("ana").known.foreign.size).toBe(0);
});

test("a server that refuses a teammate on an extended write is left alone for those writes only, and only that server, until the refusal expires", () => {
	let clock = 1_000_000;
	const mcp = route("ana", "0.27.0", () => clock);
	const carries = (tool: string, input: Record<string, unknown>) => { const routed = mcp.route({}, tool, input, { delegate: "agent" }); return !!routed && "input" in routed; };
	const close = { ref: "8nch", reason: "done", message: "m", evidence: [] };
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	// A call that succeeded or failed for another reason teaches nothing.
	mcp.learn("mcp__old__kata_close", { isError: true, content: [{ type: "text", text: "database is locked" }] });
	mcp.learn("mcp__old__kata_claim", { structuredContent: claimed });
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	mcp.learn("mcp__old__kata_close", { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	expect(carries("mcp__old__kata_close", close)).toBe(false);
	expect(carries("mcp__old__kata_claim", { ref: "8nch" })).toBe(false);
	expect(carries("mcp__old__kata_create", created)).toBe(true);
	expect(carries("mcp__old__kata_comment", commented)).toBe(true);
	expect(carries("mcp__old__kata_notify", notified)).toBe(true);
	expect(mcp.known.foreign.size).toBe(0);
	expect(carries("mcp__kata__kata_close", close)).toBe(true);
	// A server restarted on a newer Kata is tried again once the refusal is old; a server that refuses again is left alone for another window.
	clock += LIMITS.mcpRefusalMs - 1;
	expect(carries("mcp__old__kata_close", close)).toBe(false);
	clock += 1;
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	expect(carries("mcp__old__kata_claim", { ref: "8nch" })).toBe(true);
	mcp.learn("mcp__old__kata_claim", { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	expect(carries("mcp__old__kata_close", close)).toBe(false);
	clock += LIMITS.mcpRefusalMs;
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	// A clock set back behind the refusal does not stretch it.
	mcp.learn("mcp__old__kata_close", { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	expect(carries("mcp__old__kata_close", close)).toBe(false);
	clock -= 60_000;
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	// An expired refusal is gone, so a clock set back into its old window does not bring it back.
	mcp.learn("mcp__old__kata_close", { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	clock += LIMITS.mcpRefusalMs + 120_000;
	expect(carries("mcp__old__kata_close", close)).toBe(true);
	expect(mcp.known.noExtended.size).toBe(0);
	clock -= 300_000;
	expect(carries("mcp__old__kata_close", close)).toBe(true);
});

test("the route's version is the probe's, else the one a host put back", () => {
	const delegates = { agent: () => undefined, assignment: () => undefined, teammateOf: () => "ana" } as any;
	const remembered = createMcpRoute(delegates);
	expect(remembered.version()).toBeUndefined();
	remembered.remember("0.27.0");
	expect(remembered.route({}, "mcp__kata__kata_claim", { ref: "8nch" }, { delegate: "a" })).toEqual({ input: { ref: "8nch", teammate: "ana" } });
	const probed = createMcpRoute(delegates, { release: () => ({ version: "0.26.1" }) });
	probed.remember("0.27.0");
	expect(probed.version()).toBe("0.26.1");
	expect(probed.route({}, "mcp__kata__kata_claim", { ref: "8nch" }, { delegate: "a" })).toBeUndefined();
});

const notified = { ref: "8nch", to: "boss", message: "done" };

test("a delegate's notify that sends gets its teammate; a clear, a fragment and a look-alike do not", () => {
	for (const tool of ["mcp__kata__kata_notify", "kata_kata_notify", "mcp__kata_notify", "mcp__tracker__kata_notify"]) expect(mcpDelegateInput(tool, notified, "ana"), tool).toEqual({ ...notified, teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata_notify", { ...notified, re: "c:1", teammate: "boss" }, "ana")).toEqual({ ...notified, re: "c:1", teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata_notify", { ...notified, teammate: "" }, "ana")).toEqual({ ...notified, teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata_notify", { ...notified, teammate: "ana" }, "ana")).toBeUndefined();
	// A broadcast sends too, and `teammates` stays as set.
	const broadcast = { ref: "8nch", broadcast: true, message: "m", teammates: true };
	expect(mcpDelegateInput("mcp__kata_notify", broadcast, "ana")).toEqual({ ...broadcast, teammate: "ana" });
	// A clear reads no teammate, whether or not it carries a message.
	expect(mcpDelegateInput("mcp__kata_notify", { ref: "8nch", to: "boss", clear: true }, "ana")).toBeUndefined();
	expect(mcpDelegateInput("mcp__kata_notify", { ...notified, clear: true }, "ana")).toBeUndefined();
	expect(mcpDelegateInput("mcp__kata_notify", { ...notified, clear: false }, "ana")).toEqual({ ...notified, clear: false, teammate: "ana" });
	// Fits no Kata notify: no address, a broadcast that is not `true`, a non-string field.
	for (const input of [{ ref: "8nch", message: "m" }, { ref: "8nch", broadcast: false, message: "m" }, { ref: "8nch", to: 1, message: "m" }, { ref: "8nch", to: "boss", message: 1 }, { ref: "8nch", to: "boss" }, { to: "boss", message: "m" }])
		expect(mcpDelegateInput("x_kata_notify", input, "ana"), JSON.stringify(input)).toBeUndefined();
});

// Kata's own create and comment schemas: the fields the call needs, required, and a `teammate` the tool declares.
const kataCreate = { type: "object", required: ["title", "idempotency_key"], properties: { title: {}, idempotency_key: {}, teammate: {}, project: {} } };
const kataComment = { type: "object", required: ["ref", "body", "idempotency_key"], properties: { ref: {}, body: {}, idempotency_key: {}, teammate: {} } };

// Kata's notify requires only `ref`.
const kataNotify = { type: "object", required: ["ref"], properties: { ref: {}, to: {}, message: {}, clear: {}, re: {}, broadcast: {}, teammates: {}, teammate: {} } };

test("notify's schema needs only `ref` required and a `teammate` property", () => {
	expect(mcpDelegateInput("mcp__kata_notify", notified, "ana", { schema: kataNotify })).toEqual({ ...notified, teammate: "ana" });
	const { teammate, ...without } = kataNotify.properties;
	expect(mcpDelegateInput("mcp__other__kata_notify", notified, "ana", { schema: { ...kataNotify, properties: without } })).toBeUndefined();
	expect(mcpDelegateInput("mcp__other__kata_notify", notified, "ana", { schema: { ...kataNotify, required: [] } })).toBeUndefined();
	expect(mcpDelegateInput("mcp__other__kata_notify", notified, "ana", { schema: kataCreate })).toBeUndefined();
});

test("notify's result is no shape, so it teaches nothing and a foreign prefix still keeps it off", () => {
	expect(mcpOutcome("notify", { structuredContent: { issue, project: { name: "demo" }, recipients: ["boss"] } })).toBeUndefined();
	const server = learner();
	server.learn("mcp__other__kata_notify", { structuredContent: { issue, project: { name: "demo" }, recipients: ["boss"] } });
	server.learn("mcp__other__kata_notify", { result: { ok: true } });
	expect(server.carries("mcp__other__kata_notify", notified)).toBe(true);
	server.learn("mcp__other__kata_create", { result: { ok: true } });
	expect(server.carries("mcp__other__kata_notify", notified)).toBe(false);
	expect(server.carries("mcp__kata__kata_notify", notified)).toBe(true);
});

test("with the tool's schema in hand, only a tool that declares Kata's fields and a teammate gets one; a look-alike with the same input fields is left alone", () => {
	expect(mcpDelegateInput("mcp__kata_create", created, "ana", { schema: kataCreate })).toEqual({ ...created, teammate: "ana" });
	expect(mcpDelegateInput("mcp__kata_comment", commented, "ana", { schema: kataComment })).toEqual({ ...commented, teammate: "ana" });
	const widget = { type: "object", required: ["title", "idempotency_key"], properties: { title: {}, idempotency_key: {} } };
	expect(mcpDelegateInput("mcp__other__kata_create", created, "ana", { schema: widget })).toBeUndefined();
	expect(mcpDelegateInput("mcp__other__kata_create", created, "ana", { schema: { ...kataCreate, required: ["title"] } })).toBeUndefined();
	expect(mcpDelegateInput("mcp__other__kata_comment", commented, "ana", { schema: kataCreate })).toBeUndefined();
	expect(mcpDelegateInput("mcp__other__kata_create", created, "ana", { schema: null })).toBeUndefined();
});

test("omp's bash form of a delegate's create or comment carries exactly one --teammate; claim, close, prefixed commands and other programs stay as written", () => {
	expect(shell.mcpDelegate("mcp__kata_comment 8nch --body hi", "ana")).toBe("mcp__kata_comment --teammate 'ana' 8nch --body hi");
	const squeezed = (command: string) => shell.mcpDelegate(command, "ana").trim().replace(/\s+/g, " ");
	expect(squeezed("mcp__kata_create 'T' --idempotency-key k --teammate boss")).toBe("mcp__kata_create --teammate 'ana' 'T' --idempotency-key k");
	expect(squeezed("mcp__kata_create --teammate=boss 'T'")).toBe("mcp__kata_create --teammate 'ana' 'T'");
	const own = "mcp__kata_comment --teammate 'ana' 8nch --body hi";
	expect(shell.mcpDelegate(own, "ana")).toBe(own);
	expect(shell.mcpDelegate("mcp__kata_create -j '{\"title\":\"T\"}' && mcp__kata_comment 8nch --body b", "ana")).toBe("mcp__kata_create --teammate 'ana' -j '{\"title\":\"T\"}' && mcp__kata_comment --teammate 'ana' 8nch --body b");
	expect(shell.mcpDelegate("KATA_TEAMMATE=x mcp__kata_create 'T'", "ana")).toBe("KATA_TEAMMATE=x mcp__kata_create --teammate 'ana' 'T'");
	expect(squeezed("mcp__kata_notify 8nch --to boss --message m --teammate boss")).toBe("mcp__kata_notify --teammate 'ana' 8nch --to boss --message m");
	expect(shell.mcpCommands("mcp__kata_notify 8nch --to boss --message m").map(call => [call.verb, call.words])).toEqual([["notify", ["8nch"]]]);
	for (const command of ["mcp__kata_claim 8nch", "mcp__kata_close 8nch --reason x", "mcp__kata_show 8nch", "env KATA_TEAMMATE=x mcp__kata_create 'T'", "echo mcp__kata_create", "kata comment 8nch --body b", "other_kata_create T"]) expect(shell.mcpDelegate(command, "ana"), command).toBe(command);
});

test("omp's bash form of a delegate's other issue writes carries --teammate only from Kata 0.27.0 and for a tool whose listed schema declares it; reads and prefixed commands never", () => {
	const listed = (tool: string) => ({ type: "object", properties: { ref: {}, teammate: {} } });
	const withoutTeammate = () => ({ type: "object", properties: { ref: {} } });
	for (const version of ["0.27.0", "0.27.0-3-gabc1234"]) {
		expect(shell.mcpDelegate("mcp__kata_claim 8nch", "ana", version, listed)).toBe("mcp__kata_claim --teammate 'ana' 8nch");
		expect(shell.mcpDelegate("mcp__kata_set_label 8nch bug && mcp__kata_show 8nch", "ana", version, listed)).toBe("mcp__kata_set_label --teammate 'ana' 8nch bug && mcp__kata_show 8nch");
		expect(shell.mcpDelegate("mcp__kata_close 8nch --teammate boss --reason done", "ana", version, listed).trim().replace(/\s+/g, " ")).toBe("mcp__kata_close --teammate 'ana' 8nch --reason done");
		expect(shell.mcpDelegate("env X=1 mcp__kata_claim 8nch", "ana", version, listed)).toBe("env X=1 mcp__kata_claim 8nch");
		// A tool listed without `teammate`, one listed without a schema and an unlisted one are left as written; create still carries it.
		for (const schema of [withoutTeammate, () => null, () => undefined, undefined]) {
			expect(shell.mcpDelegate("mcp__kata_close 8nch --reason done", "ana", version, schema)).toBe("mcp__kata_close 8nch --reason done");
			expect(shell.mcpDelegate("mcp__kata_create 'T'", "ana", version, schema)).toBe("mcp__kata_create --teammate 'ana' 'T'");
		}
	}
	for (const version of ["0.26.9", "0.27.0-rc.1", undefined]) {
		for (const command of ["mcp__kata_claim 8nch", "mcp__kata_close 8nch --reason done", "mcp__kata_edit 8nch --title T"]) expect(shell.mcpDelegate(command, "ana", version, listed), `${version} ${command}`).toBe(command);
		expect(shell.mcpDelegate("mcp__kata_comment 8nch --body hi", "ana", version)).toBe("mcp__kata_comment --teammate 'ana' 8nch --body hi");
	}
});

test("a create or comment prefix that answers in another shape stops carrying the teammate; one that answers in Kata's shape never does; other verbs and failures teach nothing", () => {
	const made = { issue: { ref: "ab12", qualified_ref: "demo#ab12" }, project: { name: "demo" } };
	// No evidence: an empty `kata_next` (`{}`) or list, a failed call, an error result, nothing. The prefix stays unjudged, and is not pinned as Kata's either.
	for (const [tool, source] of [
		["mcp__kata__kata_next", { structuredContent: {}, content: [] }],
		["mcp__kata__kata_list", { structuredContent: { issues: [] } }],
		["mcp__other__kata_create", { result: { ok: true }, isError: true }],
		["mcp__other__kata_create", { result: { content: [{ type: "text", text: "404 issue_not_found" }], isError: true } }],
		["mcp__other__kata_create", {}],
	] as const) {
		const server = learner(), create = tool.replace(/kata_[a-z]+$/, "kata_create");
		server.learn(tool, source);
		expect(server.carries(create), tool).toBe(true);
		server.learn(create, { result: { ok: true } });
		expect(server.carries(create), `${tool}: not pinned as Kata's`).toBe(false);
	}
	// A failure that says `teammate` is an unexpected property is another server's; one that does not, and a success shaped `{data, error: null}`, are not the same.
	const server = learner();
	server.learn("mcp__strict__kata_create", { isError: true, content: [{ type: "text", text: 'validating "arguments": unexpected additional properties ["teammate"]' }] });
	server.learn("mcp__unknown__kata_comment", { result: { isError: true, content: [{ type: "text", text: "Unknown field: teammate" }] } });
	server.learn("mcp__fails__kata_create", { isError: true, content: [{ type: "text", text: "unexpected additional properties [\"title\"]" }] });
	server.learn("mcp__envelope__kata_create", { structuredContent: { data: { id: 1 }, error: null } });
	expect(["mcp__strict__", "mcp__envelope__", "mcp__fails__"].map(prefix => server.carries(`${prefix}kata_create`))).toEqual([false, false, true]);
	expect(server.carries("mcp__unknown__kata_comment", commented)).toBe(false);
	// Tools no result has judged carry it; a prefix whose create or comment answered in another shape does not, and Kata's shape clears it for good.
	const mixed = learner();
	expect(mixed.carries("mcp__kata__kata_create") && mixed.carries("mcp__other__kata_create")).toBe(true);
	mixed.learn("mcp__other__kata_create", { result: { ok: true } });
	mixed.learn("mcp__second__kata_comment", { result: { ok: true } });
	expect(mixed.carries("mcp__other__kata_create")).toBe(false);
	expect(mixed.carries("mcp__kata__kata_create")).toBe(true);
	mixed.learn("mcp__second__kata_create", { structuredContent: made });
	expect(mixed.carries("mcp__second__kata_create")).toBe(true);
	expect(mixed.carries("mcp__other__kata_create")).toBe(false);
	mixed.learn("mcp__second__kata_create", { result: { ok: true } });
	expect(mixed.carries("mcp__second__kata_create")).toBe(true);
});

test("a tool's prefix is what stands before its kata_<verb> ending, whatever the case of that ending", () => {
	for (const [tool, sibling] of [["mcp__kata__kata_create", "mcp__kata__kata_comment"], ["kata_kata_create", "kata_kata_comment"], ["mcp__kata_create", "mcp__kata_comment"], ["kata_create", "kata_comment"], ["mcp__KATA_create", "mcp__kata_comment"], ["X_Kata_create", "X_kata_comment"]]) {
		const server = learner();
		server.learn(tool, { result: { ok: true } });
		expect(server.carries(sibling, commented), `${tool} judges its server's other tools`).toBe(false);
		expect(server.carries("zz__kata_create"), `${tool} leaves another prefix alone`).toBe(true);
	}
});

test("a server covering several projects answers with a qualified ref, and a ref of another project is not its own", () => {
	const scoped = { qualified_ref: "demo#8nch", ref: "demo#8nch" };
	expect(mcpOutcome("claim", { structuredContent: { issue: scoped, project: { name: "demo" } } })?.issue).toBe("demo#8nch");
	expect(mcpOutcome("list", { structuredContent: { issues: [scoped], project: { name: "demo" } } })?.issues).toEqual(["demo#8nch"]);
	const several = { issues: [scoped, { qualified_ref: "other#9nch", ref: "other#9nch" }], projects: [{ name: "demo" }, { name: "other" }] };
	expect(mcpOutcome("list", { structuredContent: several })?.projects).toEqual(["demo", "other"]);
	expect(mcpOutcome("search", { structuredContent: { results: [{ issue: scoped }], projects: [{ name: "demo" }, { name: "other" }] } })?.issues).toEqual(["demo#8nch"]);
	expect(mcpOutcome("claim", { structuredContent: { issue: { qualified_ref: "demo#8nch", ref: "other#8nch" }, project: { name: "demo" } } })).toBeUndefined();
});

test("a --dry-run close cites no test and is no close to hold", () => {
	for (const flag of ["--dry-run", "--dry"]) {
		const call = { shell: { command: `kata close 8nch --done ${flag} --test 'bun test'` } };
		expect(citedTests(shell, call), flag).toEqual([]);
		expect(ownCloses(shell, call, "/work"), flag).toEqual([]);
	}
	for (const off of ["--dry-run=false", "--dry-run=0", "--dry=F"]) {
		const real = { shell: { command: `kata close 8nch --done ${off} --test 'bun test'` } };
		expect(citedTests(shell, real), off).toEqual([{ ref: "8nch", tests: ["bun test"] }]);
		// The held close drops the flag: its throttled retry adds `--dry`.
		expect(ownCloses(shell, real, "/work")[0]?.args, off).toEqual(["close", "8nch", "--done", "--test", "bun test"]);
	}
});

test("a delegate's done close is held as written: every flag stays, and a dry run, a chained command and another reason are not a close to hold", () => {
	const closes = (command: string) => ownCloses(shell, { shell: { command } }, "/work");
	expect(closes("kata close 8nch --done -m 'Fixed it, tests pass.' --comment c --test 'bun test' --commit abc123 --docbank node1 --if-match 4 --idempotency-key k --teammate boss --workspace /w --json"))
		.toEqual([{ ref: "8nch", args: ["close", "8nch", "--done", "-m", "Fixed it, tests pass.", "--comment", "c", "--test", "bun test", "--commit", "abc123", "--docbank", "node1"] }]);
	expect(closes("kata close --message=m --reason done 8nch")).toEqual([{ ref: "8nch", args: ["close", "8nch", "--message=m", "--reason", "done"] }]);
	expect(closes("kata close 8nch --audit-no-change -m m")[0]?.args).toEqual(["close", "8nch", "--audit-no-change", "-m", "m"]);
	expect(closes("kata close 8nch --audit-no-change -m m --evidence 'no-change-audit:read it' --file docs:a.md --reviewed a.ts")).toHaveLength(1);
	expect(closes("kata close 8nch --reason done --confirmed c:ok --file docs:a.md")).toHaveLength(1);
	for (const command of ["kata close 8nch --audit-no-change -m m --confirmed c:ok", "kata close 8nch --audit-no-change -m m --test 'bun test'", "kata close 8nch --done -m m --refuted c:no", "kata close 8nch --done -m m --evidence=no-change-audit:x"]) expect(closes(command), command).toEqual([]);
	// A cited file or Docbank node is held or refused by the reason's table, whichever way the flag is written.
	expect(closes("kata close x --reason audit-no-change -m m --evidence no-change-audit:r --file d:a.md")).toHaveLength(1);
	expect(closes("kata close x --reason audit-no-change -m m --evidence no-change-audit:r --file=d:a.md")).toHaveLength(1);
	expect(closes("kata close x --reason audit-no-change -m m --evidence no-change-audit:r --docbank node1")).toEqual([]);
	for (const command of ["kata close 8nch --done -m m --dry", "kata close 8nch --done --dry=true", "bun test && kata close 8nch --done -m m", "kata close 8nch --done -m m; echo ok", "kata close 8nch --done -m m | tee out", "kata close 8nch --wontfix -m m", "kata close 8nch --reason wontfix", "kata comment 8nch --body b"]) expect(closes(command), command).toEqual([]);
	expect(closes("kata close 8nch --done --dry=false")).toHaveLength(1);
	expect(closes("kata close 8nch --done -m m 2>&1")).toEqual([{ ref: "8nch", args: ["close", "8nch", "--done", "-m", "m"] }]);
	for (const command of ["kata close 8nch --done -m m > out 2>&1", "kata close 8nch --done -m m 2>&1 | tee out", "kata close 8nch --done -m \"$(cat <<EOF\nmessage\nEOF\n)\" 2>&1"]) expect(closes(command), command).toEqual([]);
});

test("Kata's MCP done close is the kata close that repeats it, and any other close, a dry run or evidence of an unknown type is none", () => {
	const input = { ref: "demo#8nch", reason: "done", message: "Fixed it, tests pass.", evidence: [{ type: "test", command: "bun test" }, { type: "commit", sha: "abc123" }, { type: "reviewed-paths", paths: ["a.ts", "b.ts"] }] };
	expect(doneClose("mcp__kata__kata_close", input)).toEqual({ ref: "demo#8nch", args: ["close", "demo#8nch", "--reason", "done", "--message", "Fixed it, tests pass.", "--evidence", "test:bun test", "--evidence", "commit:abc123", "--evidence", "reviewed-paths:a.ts", "--evidence", "reviewed-paths:b.ts"] });
	for (const [tool, changed] of [["mcp__kata__kata_close", { dry_run: true }], ["mcp__kata__kata_close", { reason: "wontfix" }], ["mcp__kata__kata_close", { evidence: [{ type: "novel", x: "y" }] }], ["mcp__kata__kata_comment", {}]] as const) expect(doneClose(tool, { ...input, ...changed }), `${tool} ${JSON.stringify(changed)}`).toBeUndefined();
});

test("an MCP done close citing a file or a confirmed claim is the kata close that repeats it; a refuted claim, or a file or claim missing its parts, leaves it unheld", () => {
	const input = { ref: "demo#8nch", reason: "done", message: "Fixed it, tests pass." };
	const args = (evidence: string[]) => ["close", "demo#8nch", "--reason", "done", "--message", "Fixed it, tests pass.", ...evidence.flatMap(e => ["--evidence", e])];
	expect(doneClose("mcp__kata__kata_close", { ...input, evidence: [{ type: "file", file: { source: "docs", path: "restore.md" } }] })).toEqual({ ref: "demo#8nch", args: args(["file:docs:restore.md"]) });
	expect(doneClose("mcp__kata__kata_close", { ...input, evidence: [{ type: "confirmed", comment: "c:the runbook restores" }, { type: "test", command: "bun test" }] })).toEqual({ ref: "demo#8nch", args: args(["confirmed:c:the runbook restores", "test:bun test"]) });
	const audit = { ...input, reason: "audit-no-change" }, rationale = { type: "no-change-audit", rationale: "read it, nothing to change" };
	expect(doneClose("mcp__kata__kata_close", { ...audit, evidence: [rationale, { type: "file", file: { source: "docs", path: "a.md" } }] })?.args).toEqual(["close", "demo#8nch", "--reason", "audit-no-change", "--message", "Fixed it, tests pass.", "--evidence", "no-change-audit:read it, nothing to change", "--evidence", "file:docs:a.md"]);
	for (const evidence of [[rationale, { type: "confirmed", comment: "c:ok" }], [rationale, { type: "test", command: "bun test" }]]) expect(doneClose("mcp__kata__kata_close", { ...audit, evidence }), JSON.stringify(evidence)).toBeUndefined();
	expect(doneClose("mcp__kata__kata_close", { ...input, evidence: [rationale] }), "no-change-audit is no done evidence").toBeUndefined();
	for (const evidence of [{ type: "refuted", comment: "c:wrong" }, { type: "file", file: { source: "docs" } }, { type: "file", file: { path: "a.md" } }, { type: "file" }, { type: "confirmed" }, { type: "confirmed", comment: "" }]) expect(doneClose("mcp__kata__kata_close", { ...input, evidence: [evidence] }), JSON.stringify(evidence)).toBeUndefined();
});

test("mcp.route attributes a delegate's call by its agent view, then its assignment, then the derived teammate, refuses an unbound child and gives the lead its configured teammate only when the call names none", () => {
	const created = { title: "T", idempotency_key: "k" };
	const make = (agent?: string, assignment?: string) => createMcpRoute({ agent: () => agent ? { teammate: agent } : undefined, assignment: () => assignment ? { teammate: assignment } : undefined, teammateOf: (_id: string, lead?: string) => `derived-${lead}` } as any);
	const input = (routed: ReturnType<ReturnType<typeof make>["route"]>) => routed && "input" in routed ? routed.input.teammate : routed;
	expect(input(make("view", "assigned").route({}, "mcp__kata__kata_create", created, { delegate: "a", lead: "L" }))).toBe("view");
	expect(input(make(undefined, "assigned").route({}, "mcp__kata__kata_create", created, { delegate: "a", lead: "L" }))).toBe("assigned");
	expect(input(make().route({}, "mcp__kata__kata_create", created, { delegate: "a", lead: "L" }))).toBe("derived-L");
	expect(make().route({}, "mcp__kata__kata_create", created, { delegate: null })).toEqual({ refused: expect.stringContaining("binding is unavailable") });
	expect(make().route({}, "mcp__kata__kata_claim", { ref: "x" }, { delegate: null })).toBeUndefined();
	const since = (delegate: string | null | undefined, teammate?: string) => createMcpRoute({ agent: () => undefined, assignment: () => undefined, teammateOf: () => "derived" } as any, { release: () => ({ version: "0.27.0" }) })
		.route({}, "mcp__kata__kata_close", { ref: "x", reason: "done", message: "m" }, { ...delegate === undefined ? {} : { delegate }, ...teammate ? { teammate } : {} });
	expect(since(null)).toEqual({ refused: expect.stringContaining("binding is unavailable") });
	expect(since("a")).toEqual({ input: { ref: "x", reason: "done", message: "m", teammate: "derived" } });
	expect(since(undefined, "boss")).toEqual({ input: { ref: "x", reason: "done", message: "m", teammate: "boss" } });
	expect(input(make().route({}, "mcp__kata__kata_create", created, { teammate: "boss" }))).toBe("boss");
	expect(make().route({}, "mcp__kata__kata_create", { ...created, teammate: "own" }, { teammate: "boss" })).toBeUndefined();
	expect(make().route({}, "mcp__kata__kata_create", created, {})).toBeUndefined();
	// A server that refused `teammate` is learned once, by the core, and never given one again.
	const route = make("view");
	route.learn("mcp__other__kata_create", { isError: true, content: [{ type: "text", text: "unexpected additional properties [\"teammate\"]" }] });
	expect(route.route({}, "mcp__other__kata_create", created, { delegate: "a" })).toBeUndefined();
	expect(input(route.route({}, "mcp__kata__kata_create", created, { delegate: "a" }))).toBe("view");
});

test("a checklist call without its action is not Kata's, so it gets no teammate", () => {
	expect(mcpDelegateInput("mcp__kata__kata_checklist", { ref: "8nch" }, "ana", { version: "0.29.0" })).toBeUndefined();
});
