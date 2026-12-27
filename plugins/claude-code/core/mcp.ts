// Generated from core/mcp.ts; edit there.
import { isRecord } from "./status";
import type { Delegates } from "./delegates";
import { isStructuredRef, projectOf } from "./refs";
import { meetsMinimum } from "./kata-cli";
import { LIMITS } from "./limits";
import { META } from "./model";

// Kata's MCP tools as a host reports them: the tool name ends in `kata_<verb>` whatever the server is called (Claude Code and pi
// `mcp__<server>__kata_<verb>`, OpenCode `<server>_kata_<verb>`, omp `mcp__kata_<verb>`), and the result has the shape Kata gives
// that verb. The name alone is not enough: a tool of another server may end the same way, and only its result tells.

// Kata takes `teammate` on create, comment and notify; from 0.27.0 (`TEAMMATE_SINCE`) on every other issue write too.
export const MCP_VERBS = ["claim", "close", "create", "show", "search", "list", "next", "comment", "notify", "checklist",
	"edit", "edit_comment", "move", "set_deadline", "set_label", "set_metadata", "set_schedule", "delete", "reopen", "restore", "assign", "unassign"] as const;
export type McpVerb = (typeof MCP_VERBS)[number];
const TEAMMATE_SINCE = "0.27.0";
export const SINCE_VERBS: readonly McpVerb[] = MCP_VERBS.filter(verb => !["create", "comment", "notify", "show", "search", "list", "next"].includes(verb));
export const releaseTakesTeammate = (version: string | undefined): boolean => version !== undefined && meetsMinimum(version, TEAMMATE_SINCE) === true;

// Whether a delegate's call of `verb` gets a teammate on a Kata of `version` (an issue write that takes one there).
export const mcpTakesTeammate = (verb: McpVerb | undefined, version: string | undefined): boolean => verb !== undefined && FITS[verb] !== undefined && (!SINCE_VERBS.includes(verb) || releaseTakesTeammate(version));

// Built from the verb list, so `kata_set_label` matches whole and `kata_kata_create` is still a create (the name ends in one `kata_<verb>`).
const VERBS_ALTERNATION = MCP_VERBS.join("|");
const VERB_NAME = new RegExp(`(?:^|[^a-z0-9])kata_(${VERBS_ALTERNATION})$`, "i");
export const MCP_TOOL_PATTERN = `(?:^|[^a-z0-9])kata_(?:${VERBS_ALTERNATION})$`;
function kataTool(tool: string): { prefix: string; verb: McpVerb } | undefined {
	const match = VERB_NAME.exec(tool), word = match?.[1].toLowerCase();
	const verb = MCP_VERBS.find(known => known === word);
	return match && verb ? { prefix: tool.slice(0, tool.length - match[1].length - "kata_".length), verb } : undefined;
}
export const mcpVerb = (tool: string): McpVerb | undefined => kataTool(tool)?.verb;
const mcpPrefix = (tool: string): string | undefined => kataTool(tool)?.prefix;

// A `kata_notify` is judged by what `kata_create` and `kata_comment` showed, never teaches.
// `noExtended`: servers that refused a `teammate` on a write besides create, comment and notify (a `kata mcp` older than the CLI the plugin probes), with when
// they last refused it; their create, comment and notify still carry it. A refusal holds for `LIMITS.mcpRefusalMs`, then the next such write carries it again,
// so a server restarted on a newer Kata is noticed: no call carries the field while the refusal holds, so nothing else could show the upgrade. A server still
// old fails the writes sent before its new refusal is learned. A refusal time ahead of the clock (the clock was set back) counts as expired, so it cannot hold longer;
// an expired refusal is dropped when a call finds it, so a clock set back later cannot bring it back.
type McpServers = { kata: Set<string>; foreign: Set<string>; noExtended: Map<string, number> };
const mcpServers = (): McpServers => ({ kata: new Set(), foreign: new Set(), noExtended: new Map() });

const failed = (source: McpSource): boolean => !!source.isError || (isRecord(source.result) && source.result.isError === true);
const delivered = (source: McpSource): boolean => source.structuredContent !== undefined || source.result !== undefined || source.details !== undefined || !!textOfContent(source.content).trim();
// A server that takes no `teammate` says so in its error.
const REFUSES_TEAMMATE = /teammate/i, UNEXPECTED = /unexpected|unknown|additional propert/i;
function refusesTeammate(source: McpSource): boolean {
	const result = source.result;
	const text = [textOfContent(source.content), typeof result === "string" ? result : isRecord(result) ? textOfContent(result.content) : ""].join("\n");
	return REFUSES_TEAMMATE.test(text) && UNEXPECTED.test(text);
}

// Only `kata_create` and `kata_comment` teach: Kata always answers them with an issue and a project or comment, while other verbs may answer with nothing
// (an empty `kata_next` is `{}`). A failed call teaches only when its error says `teammate` is an unexpected property: Kata declares it, so another server said so.
function mcpLearn(servers: McpServers, tool: string, source: McpSource, now: number): void {
	const found = kataTool(tool);
	if (found && SINCE_VERBS.includes(found.verb)) { if (failed(source) && refusesTeammate(source)) servers.noExtended.set(found.prefix, now); return; }
	if (!found || (found.verb !== "create" && found.verb !== "comment") || servers.kata.has(found.prefix)) return;
	if (failed(source)) { if (refusesTeammate(source)) servers.foreign.add(found.prefix); return; }
	if (!delivered(source)) return;
	if (mcpOutcome(found.verb, source)) { servers.kata.add(found.prefix); servers.foreign.delete(found.prefix); }
	else servers.foreign.add(found.prefix);
}

// Kata's create and comment require the call's fields and declare `teammate`; a tool whose schema does not is another server's look-alike.
type McpEvidence = { schema?: unknown; servers?: McpServers; since?: boolean; now?: number };

// The string fields a call of each verb that takes a teammate has: all of them are Kata's required fields (`close`'s `evidence` list is required too, but not a string).
// Every verb is named, the reads with none, so a new one does not compile until it says which it is.
const FITS: Record<McpVerb, string[] | undefined> = {
	show: undefined, search: undefined, list: undefined, next: undefined,
	create: ["title", "idempotency_key"], comment: ["ref", "body", "idempotency_key"], notify: ["ref", "message"],
	claim: ["ref"], close: ["ref", "reason", "message"], checklist: ["ref", "action"], edit: ["ref"], edit_comment: ["ref", "comment_ref", "body"], move: ["ref", "to_project"],
	set_deadline: ["ref"], set_label: ["ref", "label"], set_metadata: ["ref"], set_schedule: ["ref"], delete: ["ref", "confirm"], reopen: ["ref"], restore: ["ref"],
	assign: ["ref", "owner"], unassign: ["ref"],
};
// The writes: the verbs that take a teammate. Codex's matchers and `run.sh` are generated from these lists (`scripts/codex-tool-names.ts`).
export const MCP_WRITES: readonly string[] = MCP_VERBS.filter(verb => FITS[verb]);

// Whether a tool's listed input schema declares `teammate`: the host's own proof that its Kata takes the field.
export const schemaDeclaresTeammate = (schema: unknown): boolean => isRecord(schema) && isRecord(schema.properties) && "teammate" in schema.properties;

// The call has no result yet, so the name's ending and the input's fit stand in for the result shape. `since`: the Kata release takes `teammate` on the writes besides create, comment and notify.
function mcpCarriesTeammate(tool: string, input: unknown, evidence: McpEvidence = {}): boolean {
	const verb = mcpVerb(tool);
	const fits = verb && FITS[verb];
	// Kata's notify schema requires only `ref`.
	const required = verb === "notify" ? ["ref"] : fits;
	if (!verb || !fits || !required || !isRecord(input) || !fits.every(field => typeof input[field] === "string")) return false;
	const refusedAt = evidence.servers?.noExtended.get(mcpPrefix(tool)!);
	const refusedFor = refusedAt === undefined ? undefined : (evidence.now ?? 0) - refusedAt;
	const refused = refusedFor !== undefined && refusedFor >= 0 && refusedFor < LIMITS.mcpRefusalMs;
	if (refusedAt !== undefined && !refused) evidence.servers!.noExtended.delete(mcpPrefix(tool)!);
	if (SINCE_VERBS.includes(verb) && (!evidence.since || refused)) return false;
	// A notify that carries is a send: to an address or a broadcast, never a clear (Kata's clear reads no `teammate`).
	if (verb === "notify" && (input.clear === true || !(typeof input.to === "string" || input.broadcast === true))) return false;
	if (evidence.servers?.foreign.size && evidence.servers.foreign.has(mcpPrefix(tool)!)) return false;
	const { schema } = evidence;
	if (schema === undefined) return true;
	const requires = isRecord(schema) && Array.isArray(schema.required) ? schema.required : [];
	return schemaDeclaresTeammate(schema) && required.every(field => requires.includes(field));
}

// Where a Kata MCP call comes from, as a host knows it. `delegate`: the agent's id (null: a delegate whose binding the host has not got yet, which no call may be
// attributed for); `lead`: the lead session it works for; `teammate`: the lead's own configured teammate; `schema`: the tool's input schema as the host lists it
// (undefined when it lists none), asked only for a call that would carry a teammate.
type McpCaller = { delegate?: string | null; lead?: string; teammate?: string; schema?(): unknown };
type McpRouted = { input: Record<string, unknown> } | { refused: string };
export const CHILD_UNBOUND = "Kata child binding is unavailable; retry after parent startup.";

// The one rule for a Kata MCP create, comment or message-carrying notify: a delegate's call goes under the delegate's teammate (its agent view's, else its assignment's, else
// the one derived for an agent the lead does not track); a lead's carries the lead's configured teammate when it names none. Undefined: the call goes as it is. A tool is
// Kata's by what its result showed (`learn`) and, for a host that lists its tools, by its input schema; a look-alike server's call is never given a teammate.
// `release`: what the plugin's Kata probe last learned of the release; the other writes carry a teammate only when it is 0.27.0 or later (unknown: they do not).
type McpRelease = { release?(): { version?: string } | undefined; now?(): number };
export function createMcpRoute(delegates: Pick<Delegates, "agent" | "assignment" | "teammateOf" | "noteFlagSet">, options: McpRelease = {}) {
	const known = mcpServers();
	// A host that runs a process per event (Codex) keeps the version beside the learned servers and puts it back here.
	let remembered: string | undefined;
	const version = (): string | undefined => options.release?.()?.version ?? remembered;
	const since = (): boolean => releaseTakesTeammate(version());
	const now = options.now ?? Date.now;
	return {
		known,
		version,
		remember(value: string | undefined) { remembered = value; },
		// A call's result. `flagger`: the subagent whose call it was. A flag it set is noted only from a successful result of Kata's shape,
		// so a failed call and another server's look-alike are not.
		learn(tool: string, source: McpSource, flagger?: { ctx: unknown; delegate: string }) {
			mcpLearn(known, tool, source, now());
			const { input } = source;
			if (!flagger || mcpVerb(tool) !== "set_metadata" || !isRecord(input) || typeof input.ref !== "string" || !isRecord(input.patch) || failed(source) || !mcpOutcome("show", source)) return;
			for (const [key, name] of [["attention", META.attention], ["message", META.attentionMsg]] as const) {
				const value = input.patch[name];
				// JSON null removes the key.
				if (typeof value === "string" || value === null) delegates.noteFlagSet(flagger.ctx, flagger.delegate, { ref: input.ref, key, value: value ?? "" });
			}
		},
		route(ctx: unknown, tool: string, input: unknown, caller: McpCaller = {}): McpRouted | undefined {
			const evidence = { servers: known, since: since(), now: now() };
			if (!isRecord(input) || !mcpCarriesTeammate(tool, input, evidence)) return undefined;
			if (caller.schema) {
				const schema = caller.schema();
				if (!mcpCarriesTeammate(tool, input, { ...evidence, schema })) return undefined;
			}
			if (caller.delegate === null) return { refused: CHILD_UNBOUND };
			const teammate = caller.delegate !== undefined
				? delegates.agent(caller.delegate)?.teammate || delegates.assignment(ctx)?.teammate || delegates.teammateOf(caller.delegate, caller.lead)
				: input.teammate === undefined ? caller.teammate : undefined;
			return teammate && input.teammate !== teammate ? { input: { ...input, teammate } } : undefined;
		},
	};
}
export type McpRoute = ReturnType<typeof createMcpRoute>;

// A repeated close or claim reports `changed: false`.
export type McpOutcome = { verb: McpVerb; issue: string | undefined; issues: string[]; projects: string[]; changed: boolean };

// Kata's `qualified_ref` is `<project>#<ref>` of the issue's own `ref`. A server that covers several projects gives `ref` qualified too (Kata 0.28.0).
const issueRef = (value: unknown): string | undefined => isRecord(value) && typeof value.qualified_ref === "string" && typeof value.ref === "string" && isStructuredRef(value.qualified_ref) && (value.ref === value.qualified_ref || value.qualified_ref.endsWith(`#${value.ref}`)) ? value.qualified_ref : undefined;
const projectName = (value: unknown): string | undefined => isRecord(value) && typeof value.name === "string" && value.name ? value.name : undefined;

// The result of `verb` if `value` has its shape: create, claim, close and show `{issue, project}`; next `{issue}`; list `{issues[], project}`;
// search `{results[].issue, project}` (`projects[]` for several); comment `{comment, issue}`; notify none (it is no evidence of work or of a server).
function mcpShape(verb: McpVerb, value: unknown): McpOutcome | undefined {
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
		default: return undefined; // the other writes name an issue the session already knows
		case "list": case "search": {
			const rows = verb === "list" ? value.issues : value.results;
			// A server that covers several projects names them in `projects` instead of `project`.
			const projects = project ? [project] : Array.isArray(value.projects) ? value.projects.map(projectName).filter((name): name is string => !!name) : [];
			if (!Array.isArray(rows) || !projects.length) return undefined;
			const issues = rows.map(row => issueRef(verb === "list" ? row : isRecord(row) ? row.issue : undefined)).filter((ref): ref is string => !!ref);
			return { verb, issue: undefined, issues, projects, changed };
		}
	}
}

// The JSON a text holds: the whole text, else each fenced ```json block (omp's bash form prints its result as one).
function jsonBlocks(text: string): unknown[] {
	const parse = (part: string) => { try { return [JSON.parse(part)]; } catch { return []; } };
	const whole = parse(text.trim());
	if (whole.length) return whole;
	return [...text.matchAll(/```(?:json)?\s*\n([\s\S]*?)\n\s*```/g)].flatMap(match => parse(match[1]));
}

const textOfContent = (content: unknown): string => typeof content === "string" ? content : Array.isArray(content) ? content.map(part => isRecord(part) && typeof part.text === "string" ? part.text : "").join("\n") : "";

type McpSource = { input?: unknown; structuredContent?: unknown; result?: unknown; details?: unknown; content?: unknown; isError?: boolean };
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

// omp's bash builtin prints one json block per call.
export function mcpBlocks(verb: McpVerb, text: string): McpOutcome[] {
	return jsonBlocks(text).flatMap(block => { const outcome = mcpShape(verb, block); return outcome ? [outcome] : []; });
}

// Whether a claim's MCP input sets an expiry.
export const asksTtl = (input: unknown): boolean => isRecord(input) && input.ttl_seconds != null;

// The Kata calls omp's bash tool reports it ran (`details.toolCommands`: `{ tool, mode, exitCode, args? }` per builtin call, `args` the parsed
// input): each executed call that succeeded, with the issue it named (`ref`) when it names one. Undefined when the result carries no record, so the
// caller falls back to reading the command text. Help calls and failed calls print no result.
export function mcpToolCommands(details: unknown): { verb: McpVerb; ref: string | undefined; ttl: boolean }[] | undefined {
	const record = isRecord(details) ? details.toolCommands : undefined;
	if (!Array.isArray(record)) return undefined;
	return record.flatMap(entry => {
		const verb = isRecord(entry) && entry.mode === "execute" && entry.exitCode === 0 && typeof entry.tool === "string" && /^mcp__/.test(entry.tool) ? mcpVerb(entry.tool) : undefined;
		const ref = verb && isRecord(entry) && isRecord(entry.args) && typeof entry.args.ref === "string" && entry.args.ref ? entry.args.ref : undefined;
		return verb ? [{ verb, ref, ttl: isRecord(entry) && asksTtl(entry.args) }] : [];
	});
}
