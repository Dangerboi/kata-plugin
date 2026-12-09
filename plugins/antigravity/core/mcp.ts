// Generated from core/mcp.ts; edit there.
import { isRecord } from "./model";
import { projectOf, QUALIFIED_REF_ONLY } from "./refs";

// Kata's MCP tools as a host reports them: the tool name ends in `kata_<verb>` whatever the server is called (Claude Code and pi
// `mcp__<server>__kata_<verb>`, OpenCode `<server>_kata_<verb>`, omp `mcp__kata_<verb>`), and the result has the shape Kata gives
// that verb. The name alone is not enough: a tool of another server may end the same way, and only its result tells.

export const MCP_VERBS = ["claim", "close", "create", "show", "search", "list", "next", "comment", "notify"] as const;
export type McpVerb = (typeof MCP_VERBS)[number];

const VERB_NAME = /(?:^|[^a-z0-9])kata_([a-z]+)$/i;
// The same rule as a tool-name pattern for a host that matches hooks by regular expression: the name's ending in `kata_<verb>` for a verb of Kata's.
export const MCP_TOOL_PATTERN = VERB_NAME.source.replace("([a-z]+)", `(?:${MCP_VERBS.join("|")})`);
// A tool name's server prefix (what comes before `kata_<verb>`: `mcp__kata__`, `kata_`, `mcp__`) and its verb, or undefined when it does not end in a Kata verb.
function kataTool(tool: string): { prefix: string; verb: McpVerb } | undefined {
	const match = VERB_NAME.exec(tool), word = match?.[1].toLowerCase();
	const verb = MCP_VERBS.find(known => known === word);
	return match && verb ? { prefix: tool.slice(0, tool.length - match[1].length - "kata_".length), verb } : undefined;
}
export const mcpVerb = (tool: string): McpVerb | undefined => kataTool(tool)?.verb;
export const mcpPrefix = (tool: string): string | undefined => kataTool(tool)?.prefix;

// What a host has seen of the servers whose tools end in `kata_create` or `kata_comment` (a `kata_notify` is judged by them, never teaches), by prefix: `kata` the ones that returned a result of Kata's shape,
// `foreign` the ones that returned another shape. A prefix is in at most one: a Kata-shaped result makes it Kata's for good, so a second Kata server is never foreign.
export type McpServers = { kata: Set<string>; foreign: Set<string> };
export const mcpServers = (): McpServers => ({ kata: new Set(), foreign: new Set() });

// Whether a result reports a failure: the host's flag, or MCP's `isError` on the result record.
const failed = (source: McpSource): boolean => !!source.isError || (isRecord(source.result) && source.result.isError === true);
// Whether a result delivers anything at all: structure, a result or text.
const delivered = (source: McpSource): boolean => source.structuredContent !== undefined || source.result !== undefined || source.details !== undefined || !!textOfContent(source.content).trim();
// What a failed create or comment says, for the one thing it can tell of its server: that it takes no `teammate`.
const REFUSES_TEAMMATE = /teammate/i, UNEXPECTED = /unexpected|unknown|additional propert/i;
function refusesTeammate(source: McpSource): boolean {
	const result = source.result;
	const text = [textOfContent(source.content), typeof result === "string" ? result : isRecord(result) ? textOfContent(result.content) : ""].join("\n");
	return REFUSES_TEAMMATE.test(text) && UNEXPECTED.test(text);
}

// Learns from the result of `tool`. Only the calls that get the teammate teach, `kata_create` and `kata_comment`, which Kata always answers with an issue and a
// project or comment: other verbs may answer with nothing (an empty `kata_next` is `{}`), so they say nothing of the server. A prefix is Kata's when the result has
// the call's shape, foreign when it has another. A result that delivers nothing teaches nothing. A failed call teaches nothing either, except when its error says
// `teammate` is an unexpected property: Kata declares it, so another server said so. A prefix known to be Kata's is not read again.
export function mcpLearn(servers: McpServers, tool: string, source: McpSource): void {
	const found = kataTool(tool);
	if (!found || (found.verb !== "create" && found.verb !== "comment") || servers.kata.has(found.prefix)) return;
	if (failed(source)) { if (refusesTeammate(source)) servers.foreign.add(found.prefix); return; }
	if (!delivered(source)) return;
	if (mcpOutcome(found.verb, source)) { servers.kata.add(found.prefix); servers.foreign.delete(found.prefix); }
	else servers.foreign.add(found.prefix);
}

// What a host knows that tells Kata's tool from a look-alike: the tool's input schema (`undefined`: the host gives none), and the servers it has seen
// results from. A tool whose schema does not require the call's fields and declare `teammate`, as Kata's create and comment do, is another server's
// look-alike; so is a tool under a prefix that has answered with another shape.
export type McpEvidence = { schema?: unknown; servers?: McpServers };

// Whether a call is a `kata_create`, `kata_comment` or message-carrying `kata_notify` a delegate's teammate goes on. The call has no result yet, so the name's ending and the
// input's fit stand in for the result shape: create takes `title` and `idempotency_key`, comment `ref`, `body` and `idempotency_key`. Kata's claim
// and close take no teammate. Evidence only takes a look-alike out: a server nothing is known of keeps the rule, so a miss never takes the teammate off Kata's own create.
export function mcpCarriesTeammate(tool: string, input: unknown, evidence: McpEvidence = {}): boolean {
	const verb = mcpVerb(tool);
	// `fits`: what the input must hold; `required`: what Kata's schema for the verb requires (notify requires only `ref`).
	const fits = verb === "create" ? ["title", "idempotency_key"] : verb === "comment" ? ["ref", "body", "idempotency_key"] : verb === "notify" ? ["ref", "message"] : undefined;
	const required = verb === "notify" ? ["ref"] : fits;
	if (!fits || !required || !isRecord(input) || !fits.every(field => typeof input[field] === "string")) return false;
	// A notify that carries is a send: to an address or a broadcast, never a clear (Kata's clear reads no `teammate`).
	if (verb === "notify" && (input.clear === true || !(typeof input.to === "string" || input.broadcast === true))) return false;
	if (evidence.servers?.foreign.size && evidence.servers.foreign.has(mcpPrefix(tool)!)) return false;
	const { schema } = evidence;
	if (schema === undefined) return true;
	const requires = isRecord(schema) && Array.isArray(schema.required) ? schema.required : [], properties = isRecord(schema) && isRecord(schema.properties) ? schema.properties : {};
	return "teammate" in properties && required.every(field => requires.includes(field));
}

// A delegate's `kata_create`, `kata_comment` or `kata_notify` input under its teammate (every other field as the agent set it), or undefined when the call
// is neither or already carries it.
export function mcpDelegateInput<T extends object>(tool: string, input: T, teammate: string, evidence?: McpEvidence): (T & { teammate: string }) | undefined {
	return mcpCarriesTeammate(tool, input, evidence) && (input as { teammate?: unknown }).teammate !== teammate ? { ...input, teammate } : undefined;
}

// The field of each evidence type of Kata's `kata_close` that holds its value.
const EVIDENCE_FIELDS: Record<string, string> = { attachment: "attachment_id", commit: "sha", pr: "url", test: "command", "reviewed-paths": "paths", external: "account", "no-change-audit": "rationale", "duplicate-of": "issue_ref", "superseded-by": "issue_ref" };

// A delegate's `kata_close` input that is a done (`done` or `audit-no-change`, no dry run), as the `kata close` argv that makes it, or undefined for any other close and for one whose evidence is not
// of a type this knows. Only a call the plugin could repeat word for word is returned.
export function mcpDoneClose(tool: string, input: unknown): { ref: string; args: string[] } | undefined {
	if (mcpVerb(tool) !== "close" || !isRecord(input) || typeof input.ref !== "string" || !input.ref || typeof input.message !== "string" || input.dry_run === true) return undefined;
	if (input.reason !== "done" && input.reason !== "audit-no-change") return undefined;
	const args = ["close", input.ref, "--reason", input.reason, "--message", input.message];
	for (const item of Array.isArray(input.evidence) ? input.evidence : []) {
		const field = isRecord(item) && typeof item.type === "string" ? EVIDENCE_FIELDS[item.type] : undefined, value = field && isRecord(item) ? item[field] : undefined;
		const values = Array.isArray(value) ? value : [value];
		if (!field || !values.length || values.some(one => typeof one !== "string" || !one)) return undefined;
		for (const one of values) args.push("--evidence", `${(item as { type: string }).type}:${one}`);
	}
	return { ref: input.ref, args };
}

// What a recognised result tells: the issue it names (`issue`, qualified), every issue it lists, the projects it names, and
// whether the call changed anything (a repeated close or claim reports `changed: false`).
export type McpOutcome = { verb: McpVerb; issue: string | undefined; issues: string[]; projects: string[]; changed: boolean };

// An issue of Kata's: `qualified_ref` is `<project>#<ref>` of its own `ref`.
const issueRef = (value: unknown): string | undefined => isRecord(value) && typeof value.qualified_ref === "string" && typeof value.ref === "string" && QUALIFIED_REF_ONLY.test(value.qualified_ref) && value.qualified_ref.endsWith(`#${value.ref}`) ? value.qualified_ref : undefined;
const projectName = (value: unknown): string | undefined => isRecord(value) && typeof value.name === "string" && value.name ? value.name : undefined;

// The result of `verb` if `value` has its shape: create, claim, close and show `{issue, project}`; next `{issue}`; list `{issues[], project}`;
// search `{results[].issue, project}`; comment `{comment, issue}`; notify none (it is no evidence of work or of a server).
export function mcpShape(verb: McpVerb, value: unknown): McpOutcome | undefined {
	if (!isRecord(value)) return undefined;
	const issue = issueRef(value.issue), project = projectName(value.project), changed = value.changed !== false;
	switch (verb) {
		case "create": case "claim": case "close": case "show":
			return issue && project ? { verb, issue, issues: [issue], projects: [project], changed } : undefined;
		case "next":
			return issue ? { verb, issue, issues: [issue], projects: [projectOf(issue)], changed } : undefined;
		case "comment":
			return issue && isRecord(value.comment) ? { verb, issue, issues: [issue], projects: [projectOf(issue)], changed } : undefined;
		case "notify": return undefined; // a notified issue is not the session's work
		case "list": case "search": {
			const rows = verb === "list" ? value.issues : value.results;
			if (!Array.isArray(rows) || !project) return undefined;
			const issues = rows.map(row => issueRef(verb === "list" ? row : isRecord(row) ? row.issue : undefined)).filter((ref): ref is string => !!ref);
			return { verb, issue: undefined, issues, projects: [project], changed };
		}
	}
}

// The JSON a text holds: the whole text, else each fenced ```json block (omp's bash form prints its result as one).
export function jsonBlocks(text: string): unknown[] {
	const parse = (part: string) => { try { return [JSON.parse(part)]; } catch { return []; } };
	const whole = parse(text.trim());
	if (whole.length) return whole;
	return [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/g)].flatMap(match => parse(match[1]));
}

const textOfContent = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => isRecord(part) && typeof part.text === "string" ? part.text : "").join("\n") : "";

// Where a host may carry a result's structure: `structuredContent` on the event, a `result` object, `details`, or JSON in the text.
export type McpSource = { structuredContent?: unknown; result?: unknown; details?: unknown; content?: unknown; isError?: boolean };
function* candidates(source: McpSource): Generator<unknown> {
	const holders = [source.structuredContent, source.result, source.details];
	for (const holder of holders) {
		if (holder === undefined) continue;
		yield holder;
		if (isRecord(holder)) { yield holder.structuredContent; yield* jsonBlocks([holder.text, holder.stdout, textOfContent(holder.content)].filter((part): part is string => typeof part === "string").join("\n")); }
		else if (typeof holder === "string") yield* jsonBlocks(holder);
	}
	yield* jsonBlocks(textOfContent(source.content));
}

export function mcpOutcome(verb: McpVerb, source: McpSource): McpOutcome | undefined {
	for (const candidate of candidates(source)) {
		const outcome = mcpShape(verb, candidate);
		if (outcome) return outcome;
	}
	return undefined;
}

// Every result of `verb` in a bash command's output, in order (the builtin prints one json block per call).
export function mcpBlocks(verb: McpVerb, text: string): McpOutcome[] {
	return jsonBlocks(text).flatMap(block => { const outcome = mcpShape(verb, block); return outcome ? [outcome] : []; });
}

// The Kata calls omp's bash tool reports it ran (`details.toolCommands`: `{ tool, mode, exitCode, args? }` per builtin call, `args` the parsed
// input): each executed call that succeeded, with the issue it named (`ref`) when it names one. Undefined when the result carries no record, so the
// caller falls back to reading the command text. Help calls and failed calls print no result.
export function mcpToolCommands(details: unknown): { verb: McpVerb; ref: string | undefined }[] | undefined {
	const record = isRecord(details) ? details.toolCommands : undefined;
	if (!Array.isArray(record)) return undefined;
	return record.flatMap(entry => {
		const verb = isRecord(entry) && entry.mode === "execute" && entry.exitCode === 0 && typeof entry.tool === "string" && /^mcp__/.test(entry.tool) ? mcpVerb(entry.tool) : undefined;
		const ref = verb && isRecord(entry) && isRecord(entry.args) && typeof entry.args.ref === "string" && entry.args.ref ? entry.args.ref : undefined;
		return verb ? [{ verb, ref }] : [];
	});
}
