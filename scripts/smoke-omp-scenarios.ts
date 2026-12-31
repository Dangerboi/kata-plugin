// Scenarios for the real-omp smoke test (scripts/smoke-omp.ts). A scenario is
// data: scripted turns per agent plus assertions over the throwaway Kata store.
// omp runs its own native `todo` tool; the plugin mirrors that list into Kata through
// the `kata` todo backend (the driver selects it for every run) and refuses `todo`
// calls Kata's rules forbid, through the backend's `apply` (omp asks it at execute time). Scripts send native params only, and they close
// a plan task with a `kata close` bash call before `todo done`. Assertions read the
// store, or the tool results a request carried, never a todo result's details.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownComment } from "../core/delegates";
import { REPORT_HEADING } from "../core/delegate-text";
import { META } from "../core/model";
import { parseAssignment } from "../core/delegate-text";
import { shortIdOf } from "../core/refs";
import { closeCount, closeEvent, closeEvidence, closeTranscript, closingTeammate, delegateKeys, eventsOf, labelled, NOTIFY_PREFIX, waitFor, type Check, type Issue } from "./smoke-checks";
import type { Request, SmokeBlock, SmokeContext, SmokeTurn } from "./smoke-provider";
import { SMOKE_ENV } from "./smoke-records";

const OMP = delegateKeys("omp");

type TurnContext = SmokeContext & {
	prompts(): Prompt[];
};
type Turn = SmokeTurn<TurnContext>;

export type Prompt = { agent: string; system: string; mainThread: boolean };
export type ToolUse = { agent: string; tool: string; op?: string; isError: boolean; mainThread: boolean };
export type Store = {
	requests(): Request[];
	/** Every agent prompt, oldest first (live runs too). */
	prompts(): Prompt[];
	/** Every finished tool call, oldest first (live runs too). */
	tools(): ToolUse[];
	live: boolean;
	issues(): Promise<Issue[]>;
};

/** What an interactive scenario can do to a running omp session, beside reading the store. */
export type Session = Store & {
	prompt(text: string): Promise<void>;
	/** Forks the conversation (RPC `fork`): the process moves onto a new session with the same transcript. */
	fork(): Promise<void>;
	/** Waits until the persisted session file contains `saved`, SIGKILLs omp (no shutdown hook runs) and resumes that same session in a new process (`--resume <file>`). Needs `persist`. */
	restart(saved: string): Promise<void>;
	kata(args: string[], env?: NodeJS.ProcessEnv): string;
	/** The folder omp and its subagents run in. */
	work: string;
};

export const REMOTE_COMMIT = "0123456789abcdef0123456789abcdef01234567";
export type Scenario = {
	name: string;
	/** One-shot scenarios: user prompt for the main agent; it must contain the main script's marker. */
	prompt?: string;
	/** Prompt for --live, where a real model has to do the same work unscripted (given the setup's ticket ids). Scenarios without one are scripted-only. */
	livePrompt?: (vars: Record<string, string>) => string;
	/** Interactive scenarios: drive one long-lived omp session (RPC) prompt by prompt. Runs before `check`. */
	drive?(session: Session): Promise<Check[]>;
	/** Runs inside a `/reload`, after the old extension instances stopped listening and before the plugin's new one loads: the smoke provider is loaded ahead of the plugin and awaits it in its factory. */
	reloadGap?(events: { on(channel: string, handler: (payload: any) => void): unknown }): Promise<void>;
	/** Keeps the session file on disk (omp's `--no-session` is dropped); RPC `fork` needs one. */
	persist?: boolean;
	/** omp settings for this run, in config.yml form, appended to the driver's own `todo.backend: kata` in the `--config` overlay. */
	ompConfig?: string;
	env?: Record<string, string>;
	/** Runs omp with its own HOME and XDG directories, and without the other agents' config variables: the scenario installs a plugin into them. */
	isolated?: boolean;
	/** Installs the plugin under test and returns the extension file omp loads, with checks about the installation. It may change `host.env`. */
	install?(host: { omp(...args: string[]): Promise<string>; root: string; work: string; home: string; env: NodeJS.ProcessEnv }): Promise<{ extension: string; checks?: Check[] }>;
	/** Scripted turns keyed by a marker that appears in the agent's first user message. */
	scripts: Record<string, Turn[]>;
	/** Gives the lead a `smoke_remote` tool: it starts an agent that stands for a job on another host, whose work lands as `REMOTE_COMMIT`. */
	remoteTool?: boolean;
	/** Creates tickets before omp starts; the returned short ids reach the scripts as KATA_SMOKE_VARS (JSON) and `check`. */
	setup?(create: (title: string) => string): Record<string, string>;
	check?(store: Store, vars: Record<string, string>): Promise<Check[]>;
};

const SAME = "[smoke:same]";
const MAIN = "[smoke:main]";
const SUB = "[smoke:sub]";
const SCOUT = "[smoke:scout]";
const REMIND = "[smoke:remind]";
const WORKER = "[smoke:worker]";
const CUT = "[smoke:cut]";
const IDLE = "[smoke:idle]";
const SLOW = "[smoke:slow]";
// The `reload` scenario's plan: the first two delegates outlive the reload, the third ends inside it. Each waits in bash for its gate file.
const RELOAD = [
	{ item: "Reload survivor one", agent: "ReloadOne", gate: "gate-one" },
	{ item: "Reload survivor two", agent: "ReloadTwo", gate: "gate-two" },
	{ item: "Reload gap finisher", agent: "ReloadGap", gate: "gate-gap" },
];
const reloadReport = (item: string) => `${item}: finished after its slow step.`;
const reloadTaskOf = (ctx: TurnContext) => RELOAD.find(task => ctx.texts.some(text => text.includes(task.item)))!;
// Written inside the reload gap: the third delegate's end status, empty when it never ended.
const GAP_SEEN = "gap-seen";
const RESUMED = "[smoke:resumed] Welcome back; look at the plan.";
const RESUME_HAND_BACK = "Resume hand back item";
const RESUME_ROLL_BACK = "Resume roll back item";
// omp runs a subagent on a worker thread once nine or more run at once (its docs say four); fourteen puts several on a
// worker.
const PORTS = ["lexer", "parser", "printer", "checker", "linker", "loader", "emitter", "resolver", "formatter", "bundler", "planner", "scheduler", "tracer", "profiler"].map(part => `Port ${part} module`);
const ROLES = ["close", "handBack", "rollback"] as const;
// Delegates on a worker thread take the roles in turn, in the order they started, so any three of them cover every role
// wherever omp places them; main-thread delegates go by number.
const workerRole = (n: number, prompts: Prompt[]) => {
	const onWorker = [...new Set(prompts.filter(p => /^Port\d+$/.test(p.agent) && !p.mainThread).map(p => p.agent))];
	const turn = onWorker.indexOf(`Port${n}`);
	return ROLES[(turn >= 0 ? turn : n) % ROLES.length];
};
const vars = (): Record<string, string> => JSON.parse(process.env[SMOKE_ENV.vars] ?? "{}");
const lastRef = (ctx: TurnContext, pattern: RegExp) => ctx.texts.join("\n").match(pattern)?.[0];
const notified = (i?: Issue) => Object.keys(i?.metadata ?? {}).some(key => key.startsWith(NOTIFY_PREFIX));
// Old inbox copies remain in the transcript; only the newest inbox update is current.
const latestInbox = (request?: Request) => (request?.messages ?? []).filter(m => m.role === "developer" && (m.text.includes("<kata_inbox>") || m.text.includes("Kata inbox is now empty"))).at(-1)?.text ?? "";
const returnedToLead = (i?: Issue) => !!i?.metadata[OMP.session] && i.metadata[OMP.status] === "completed" && !i.metadata[OMP.subagent];

const TEST = "bun smoke scenario ran";
const evidence = `test:${TEST}`;
const hasRecorded = (e: { type?: string; command?: string }) => e.type === "test" && e.command === TEST;
const message = "Verified the smoke scenario by running it end to end against a real omp and a real Kata daemon.";

export const PROJECT = "omp-smoke";
const qual = (id: string) => `${PROJECT}#${id}`;
const closeCommand = (ref: string, proof = `--evidence '${evidence}'`) => `kata close ${ref} --done --message '${message}' ${proof}`;
const withAssignment = (turn: (ref: string, ctx: TurnContext) => SmokeBlock[]): Turn => ctx => {
	const ref = parseAssignment(ctx.system)?.ref;
	return ref ? turn(ref, ctx) : ["No Kata binding in system prompt."];
};
const closeAssigned = withAssignment(ref => [{ tool: "bash", args: { command: closeCommand(ref) } }]);
const pollScript = (attempts: number, step: number, body: string, after: string) => `bun -e '${[
	'const { execFileSync: x } = require("node:child_process");',
	'const kata = (...a) => x("kata", a, { encoding: "utf8" });',
	`for (let n = 0; n < ${attempts}; n++) {`,
	'	const issues = JSON.parse(kata("list", "--status", "all", "--limit", "0", "--json")).issues;',
	body,
	`	Bun.sleepSync(${step});`,
	"}",
	after,
].join("\n")}'`;
// A plan task is mirrored into Kata after omp's own todo call returns, and that mirror needs the omp process's event loop,
// so a scripted turn never waits for it itself. It hands omp's bash tool a bun script instead: the script polls `kata list`
// until the plan task's child issue exists, then runs `run` with `ref` (qualified) and `kata(...)` in scope.
const onChild = (title: string, run: string) => pollScript(150, 200,
	`	const hit = issues.find(i => i.title === ${JSON.stringify(title)} && i.metadata?.[${JSON.stringify(META.phase)}]);\n	if (hit) { const ref = "${PROJECT}#" + hit.short_id; ${run} process.exit(0); }`,
	"process.exit(1);");
const closeChild = (title: string, test: string) => onChild(title, `kata("close", ref, "--done", "--message", ${JSON.stringify(message)}, "--test", ${JSON.stringify(test)}); console.log("closed " + ref);`);
const waitHandedBack = (id: string) => pollScript(150, 200, `	const ticket = issues.find(i => i.short_id === "${id}");\n	if (ticket && !ticket.metadata?.[${JSON.stringify(OMP.subagent)}] && ticket.metadata?.[${JSON.stringify(META.handedBack)}]) break;`, 'console.log("handed back");');
const ticketState = (ref: string) => `bun -e 'const { execFileSync: x } = require("node:child_process"); const s = JSON.parse(x("kata", ["show", "${ref}", "--json"], { encoding: "utf8" })); console.log("ticket-state ${ref} " + s.issue.status + " todo.status=" + (s.issue.metadata?.["${META.status}"] ?? "none") + " labels=" + s.labels.map(l => l.label).join(","));'`;
const showChild = (title: string) => onChild(title, `console.log("child-state " + ref + " " + JSON.parse(kata("show", ref, "--json")).issue.status);`);
// Waits in omp's bash tool (not in the provider) until the resumed lead has settled both cut delegates.
const waitSettled = (handBack: string, rollBack: string) => pollScript(160, 250,
	`	const hand = issues.find(i => i.title === ${JSON.stringify(handBack)}), roll = issues.find(i => i.title === ${JSON.stringify(rollBack)});\n	if (hand?.metadata?.[${JSON.stringify(OMP.status)}] === "aborted" && roll && !roll.metadata?.[${JSON.stringify(OMP.subagent)}]) break;`,
	'console.log("settled");');

export const SCENARIOS: Scenario[] = [{
	name: "default",
	setup: create => ({ bashClosed: create("Close from the main agent's bash") }),
	prompt: `${MAIN} Plan the parser work, delegate the first item, close the second, then stop.`,
	livePrompt: () => `Use the todo tool to plan two items, 'Implement parser module' and 'Write parser tests'. Delegate 'Implement parser module' to a task subagent (name it ImplementParser) and tell it to close its Kata issue with evidence ${evidence} and a 40+ character message. Then finish 'Write parser tests': the todo tool refuses 'done' while its Kata issue is open, so close that issue first with kata close <ref> --done --message '<40+ characters>' --test 'bun smoke scenario ran' (its ref is in the Kata todo section of your prompt, or in kata list), then mark it done through the todo tool. Change no files. Stop when both are closed.`,
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Parser", items: ["Implement parser module", "Write parser tests"] }] } }],
			[{ tool: "task", args: { name: "ImplementParser", agent: "task", task: `${SUB} Implement parser module`, solutionSpace: "one fix: nothing to change, just close the issue" } }],
			[{ tool: "todo", args: { op: "done", task: "Write parser tests" } }],
			[{ tool: "bash", args: { command: showChild("Write parser tests") } }],
			[{ tool: "bash", args: { command: closeChild("Write parser tests", TEST) } }],
			[{ tool: "todo", args: { op: "done", task: "Write parser tests" } }],
			[{ tool: "bash", args: { command: closeCommand(vars().bashClosed) } }],
			["All parser work is finished."],
		],
		[SUB]: [
			closeAssigned,
			["Parser module done."],
		],
	},
	async check(store, ids) {
		const issues = await store.issues();
		const bashClosed = issues.find(i => i.ref.endsWith(ids.bashClosed));
		const children = issues.filter(i => i.metadata[META.phase]);
		const parent = issues.find(i => i.metadata[OMP.auto] === true);
		const parser = children.find(i => i.title === "Implement parser module");
		const tests = children.find(i => i.title === "Write parser tests");
		const commentPayloads = (i?: Issue) => eventsOf(i, "issue.commented").map(e => e.payload);
		const comments = (i?: Issue) => commentPayloads(i).map(p => JSON.stringify(p));
		// Only a real model follows the assignment's instruction; the scripted delegate just closes. Once the delegate exits,
		// its closed issue goes back to the lead's teammate, so its own comments are those under the teammate the issue
		// carried when it closed; the plugin's report and the lead's notes do not count.
		const delegateNote = store.live ? [{ name: "the delegate commented what it did on its own task", ok: commentPayloads(parser).some(p => ownComment(p, closingTeammate(parser))), detail: comments(parser).join(" | ") }] : [];
		const results = store.requests().filter(r => r.agent === MAIN).flatMap(r => r.results.map(x => x.text));
		const scripted = store.live ? [] : [
			{ name: "after the refusal the plan task's Kata child was still open", ok: !!tests && results.some(t => t.includes(`child-state ${PROJECT}#${tests.ref} open`)), detail: results.filter(t => t.includes("child-state")).join(" | ") },
		];
		return [
			...delegateNote,
			...scripted,
			{ name: "todo done on a task whose Kata child is open is refused, with a reason naming the child's ref", ok: !!tests && results.some(t => t.includes("is open in Kata as") && t.includes(tests.ref)), detail: results.filter(t => t.includes("open in Kata")).join(" | ") || `${results.length} tool results, none refusing` },
			{ name: "todo done went through once the child was closed", ok: store.tools().some(t => t.tool === "todo" && t.op === "done" && !t.isError), detail: JSON.stringify(store.tools().filter(t => t.tool === "todo").map(t => [t.op, t.isError])) },
			{ name: "the first todo init mirrors into an automatic parent", ok: !!parent, detail: parent?.title },
			{ name: "the mirror creates both plan tasks", ok: children.length === 2 && !!parser && !!tests, detail: children.map(c => c.title).join(", ") },
			{ name: "task delegation binds to its plan task and, closed, returns it to the lead (omp.session_id, omp.status completed, no omp.subagent_id)", ok: returnedToLead(parser), detail: JSON.stringify(parser?.metadata) },
			{ name: "no stray issue was created for the delegation", ok: issues.length === 4, detail: `${issues.length} issues` },
			{ name: "the main agent's kata close of the plan task records the evidence", ok: tests?.status === "closed" && closeEvidence(tests).some(hasRecorded), detail: `${tests?.status} ${JSON.stringify(closeEvidence(tests))}` },
			{ name: "delegate closed its own task with evidence", ok: parser?.status === "closed" && closeEvidence(parser).some(hasRecorded), detail: `${parser?.status} ${JSON.stringify(closeEvidence(parser))}` },
			{ name: "the main agent's kata close of the plan task records the omp session", ok: closeTranscript(tests)?.agent === "omp" && !!closeTranscript(tests)?.session_id, detail: JSON.stringify(closeTranscript(tests)) },
			{ name: "the automatic parent's close records the same omp session as the plan task's kata close", ok: closeTranscript(parent)?.agent === "omp" && closeTranscript(parent)?.session_id === closeTranscript(tests)?.session_id, detail: JSON.stringify(closeTranscript(parent)) },
			{ name: "the main agent's bash close inherits the omp session", ok: bashClosed?.status === "closed" && closeTranscript(bashClosed)?.agent === "omp" && closeTranscript(bashClosed)?.session_id === closeTranscript(tests)?.session_id, detail: `${bashClosed?.status} ${JSON.stringify(closeTranscript(bashClosed))}` },
			{ name: "the delegate's bash close records the omp session of the delegate, not the lead's", ok: closeTranscript(parser)?.agent === "omp" && !!closeTranscript(parser)?.session_id && closeTranscript(parser)?.session_id !== closeTranscript(tests)?.session_id, detail: JSON.stringify(closeTranscript(parser)) },
			{ name: "session shutdown closed the automatic parent", ok: parent?.status === "closed", detail: parent?.status },
		];
	},
}, {
	name: "same-message",
	// The todo backend's apply runs at execute time, after the close earlier in the same assistant message has finished, so no guard refuses the done.
	prompt: `${SAME} Plan one task, then close it and mark it done in a single message.`,
	livePrompt: () => "Use the todo tool to plan one item, 'Write parser tests'. Find its Kata ref (the Kata todo section of your prompt, or kata list). Then, in ONE message with two tool calls, send kata close <ref> --done --message '<40+ characters>' --test 'bun smoke scenario ran' and the todo tool's done for 'Write parser tests'. Do not send them in separate messages. Change no files. Stop when it is done.",
	scripts: {
		[SAME]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Parser", items: ["Write parser tests"] }] } }],
			[{ tool: "bash", args: { command: showChild("Write parser tests") } }],
			[{ tool: "bash", args: { command: closeChild("Write parser tests", TEST) } }, { tool: "todo", args: { op: "done", task: "Write parser tests" } }],
			["The parser tests task is finished."],
		],
	},
	async check(store) {
		const tests = (await store.issues()).find(i => i.title === "Write parser tests");
		const dones = store.tools().filter(t => t.tool === "todo" && t.op === "done");
		return [
			{ name: "the todo done sent in the same message as the close was not an error", ok: dones.length > 0 && !dones[0].isError, detail: JSON.stringify(dones.map(t => t.isError)) },
			{ name: "the plan task's Kata child is closed with the recorded evidence", ok: tests?.status === "closed" && closeEvidence(tests).some(hasRecorded), detail: `${tests?.status} ${JSON.stringify(closeEvidence(tests))}` },
		];
	},
}, {
	name: "inbox",
	// The notify sender and the session share this actor, so the trust rule accepts the requests.
	env: { KATA_INBOX_USER: "smoke-user/lead", KATA_AUTHOR: "smoke-user" },
	scripts: { [MAIN]: [(ctx: TurnContext) => ctx.texts.at(-1)?.includes("slow-work") ? [{ tool: "bash", args: { command: "sleep 4" } }] : ["noted"]] },
	async drive(session) {
		const checks: Check[] = [];
		const target = JSON.parse(session.kata(["create", "Inbox target", "--json"])).issue.short_id;
		const main = () => session.requests().filter(r => r.agent === MAIN);
		const carrying = (mark: string) => main().filter(r => r.users.some(u => u.includes(mark)));
		const shows = (mark: string) => latestInbox(main().at(-1)).includes("<kata_inbox>") && latestInbox(main().at(-1)).includes(mark);
		const notify = (message: string) => session.kata(["notify", target, "--to", "smoke-user/lead", "--message", message]);
		const clear = () => session.kata(["notify", target, "--to", "smoke-user/lead", "--clear"]);
		await session.prompt(`${MAIN} start`);
		checks.push({ name: "no inbox section before any notify", ok: !shows("smoke-") });

		notify("smoke-idle-marker");
		const idle = await waitFor(() => carrying("smoke-idle-marker").length > 0, 20_000);
		checks.push({ name: "a notify to an idle agent starts a turn carrying it", ok: idle, detail: "no request carried the message" });
		const text = carrying("smoke-idle-marker")[0]?.users.find(u => u.includes("smoke-idle-marker")) ?? "";
		checks.push({ name: "the delivered message names the sender, the issue and how to clear it", ok: text.includes("smoke-user") && text.includes(qual(target)) && text.includes(`kata notify ${qual(target)} --to smoke-user/lead --clear`), detail: text });
		await sleep(1500);
		await session.prompt("after the idle delivery");
		checks.push({ name: "the next prompt's inbox section does not repeat the delivered request", ok: !shows("smoke-idle-marker"), detail: JSON.stringify(main().at(-1)?.messages) });
		// Later requests keep the delivered message in their history, so a second delivery shows as a second copy there.
		const copies = (mark: string) => main().at(-1)?.users.filter(u => u.includes(mark)).length ?? 0;
		checks.push({ name: "the idle request was delivered once", ok: copies("smoke-idle-marker") === 1, detail: `${copies("smoke-idle-marker")} copies` });

		clear();
		await sleep(1500);
		const afterClear = main().length;
		await session.prompt("after the clear");
		checks.push({ name: "clearing delivers nothing", ok: main().length === afterClear + 1, detail: `${main().length - afterClear} requests after the clear` });
		checks.push({ name: "the cleared request leaves the section", ok: !shows("smoke-idle-marker") });

		const before = main().length;
		session.kata(["notify", target, "--to", "smoke-user/lead", "--message", "smoke-forged-marker"], { KATA_AUTHOR: "mallory" });
		await sleep(2500);
		checks.push({ name: "a request from another actor starts no turn", ok: main().length === before, detail: `${main().length - before} new requests` });
		await session.prompt("after the forged request");
		const everywhere = session.requests().filter(r => r.system.includes("smoke-forged-marker") || r.messages.some(m => m.text.includes("smoke-forged-marker")));
		checks.push({ name: "its marker is absent from model context", ok: everywhere.length === 0, detail: `${everywhere.length} requests` });
		session.kata(["notify", target, "--to", "smoke-user/lead", "--clear"], { KATA_AUTHOR: "mallory" });

		const running = session.prompt("slow-work please");
		running.catch(() => {});
		// The provider records the request before it returns the scripted `sleep 4` bash call, so the notify goes out once the model has the prompt, while omp runs that step.
		const started = await waitFor(() => carrying("slow-work please").length > 0, 20_000);
		checks.push({ name: "the model got the slow-work prompt before the notify", ok: started, detail: "no request carried the slow-work prompt within 20 s" });
		notify("smoke-working-marker");
		await running;
		const working = carrying("smoke-working-marker");
		checks.push({ name: "a notify to a working agent arrives within the same run, once", ok: working.length > 0 && copies("smoke-working-marker") === 1, detail: `${working.length} requests carried it, ${copies("smoke-working-marker")} copies` });
		const roles = working[0]?.roles ?? [];
		checks.push({ name: "it arrives after the slow tool step finished, not by interrupting it", ok: roles.slice(-3).join() === "assistant,toolResult,user", detail: roles.join() });
		clear();
		return checks;
	},
}, {
	name: "inbox-per-turn",
	// KATA_OMP_LIVE_INBOX=0 is what tern-kata sets for the agents it starts: it delivers there itself.
	env: { KATA_INBOX_USER: "smoke-user/lead", KATA_AUTHOR: "smoke-user", KATA_OMP_LIVE_INBOX: "0" },
	scripts: { [MAIN]: [["noted"]] },
	async drive(session) {
		const MARK = "smoke-inbox-marker";
		const target = JSON.parse(session.kata(["create", "Inbox target", "--json"])).issue.short_id;
		const latest = () => latestInbox(session.requests().filter(r => r.agent === MAIN).at(-1));
		const seen = () => latest().includes("<kata_inbox>") && latest().includes(MARK);
		// A read slower than the hook's budget lands on the following turn, so allow two.
		const within = async (limit: number, want: boolean) => {
			for (let n = 1; n <= limit; n++) { await session.prompt(`turn ${n}`); if (seen() === want) return n; }
			return 0;
		};
		const checks: Check[] = [];
		await session.prompt(`${MAIN} start`);
		checks.push({ name: "no inbox section before any notify", ok: !seen() });
		session.kata(["notify", target, "--to", "smoke-user/lead", "--message", MARK]);
		await sleep(2000);
		checks.push({ name: "with live delivery off, a notify starts no turn", ok: !session.requests().some(r => r.users.some(u => u.includes(MARK))) && session.requests().length === 1, detail: `${session.requests().length} requests` });
		const shown = await within(2, true);
		checks.push({ name: "notify sent mid-session reaches the model within two turns", ok: shown > 0, detail: "never appeared" });
		session.kata(["notify", target, "--to", "smoke-user/lead", "--clear"]);
		const cleared = await within(2, false);
		checks.push({ name: "clearing the request removes the section within two turns", ok: cleared > 0, detail: "still present" });
		await session.prompt("one more turn");
		checks.push({ name: "the cleared request stays gone", ok: !seen() });
		checks.push({ name: "no message was delivered live at any point", ok: !session.requests().some(r => r.users.some(u => u.includes(MARK))) });
		return checks;
	},
}, {
	name: "fork",
	persist: true,
	// Which turn runs is chosen by what the agent was last told rather than by its position, so a wake-up cannot shift the script.
	// The prompt is one of the last two texts: the plugin's hidden `kata-prompt` message can follow it.
	scripts: { [MAIN]: [
		[{ tool: "todo", args: { op: "init", items: ["Shared plan item one", "Shared plan item two"] } }],
		(ctx: TurnContext) => ctx.texts.slice(-2).some(text => text.includes("extend the plan"))
			? [{ tool: "todo", args: { op: "append", items: ["Added after the fork"] } }] : ["Noted."],
	] },
	async drive(session) {
		await session.prompt(`${MAIN} plan the work`);
		await session.fork();
		await session.prompt("extend the plan");
		// A plain append is mirrored after omp saves the list, and the turn's result does not wait for it.
		let parents: any[] = [];
		let children: any[] = [];
		await waitFor(() => {
			const issues: any[] = JSON.parse(session.kata(["list", "--status", "all", "--json"])).issues;
			parents = issues.filter(i => i.metadata?.[OMP.auto] === true);
			children = parents.length === 1 ? JSON.parse(session.kata(["show", parents[0].short_id, "--json"])).children : [];
			return children.length >= 3;
		}, 10_000, 200);
		return [
			{ name: "a forked session creates no second automatic parent", ok: parents.length === 1, detail: `${parents.length} parents` },
			{ name: "the fork's new item joins the source plan", ok: children.map(c => c.title).sort().join("|") === "Added after the fork|Shared plan item one|Shared plan item two", detail: children.map(c => c.title).join(", ") },
		];
	},
}, {
	name: "tickets",
	prompt: `${MAIN} Work the existing tickets through the todo plan, then stop.`,
	livePrompt: ({ a, b, c }) => [
		`Kata tickets ${qual(a)}, ${qual(b)} and ${qual(c)} already exist. Change no files; use the todo tool and one task subagent, in this order. The todo tool lets you mark a ticket's last open item done while the ticket is still open; it leaves the ticket open, so close it afterwards yourself (kata close <ref> --done --message '<40+ characters>' --test '<command>').`,
		`1. init a plan with phase Alpha items '${qual(a)}: write the parser' and '${qual(a)}: bump the docs', and phase Beta item '${qual(b)}: fetch the inbox data'.`,
		`2. Mark '${qual(a)}: write the parser' done. Then mark '${qual(a)}: bump the docs' done, which goes through with the ticket still open. Read ${qual(a)}'s state with kata show ${qual(a)} --json (its status, metadata and labels), and only then close ${qual(a)} with --test 'bun smoke scenario second'.`,
		`3. Append '${qual("zzzz")}: ghost work' to phase Beta. It names no ticket, so nothing is created for it; do not retry it.`,
		`4. Drop '${qual(b)}: fetch the inbox data'.`,
		`5. Append '${qual(c)}: write the widget parser' to phase Gamma and delegate exactly that item to a task subagent named WidgetParser, which reports and leaves the ticket open. Once it is done, close ${qual(c)} yourself with evidence ${evidence} and a 40+ character message.`,
		`6. Append 'update CHANGELOG' to phase Gamma, close its Kata issue (kata close <ref> --done --message '<40+ characters>' --test '${evidence}'; find the ref with kata list) and mark it done.`,
	].join("\n"),
	setup: create => ({ a: create("Ticket alpha"), b: create("Ticket beta"), c: create("Ticket gamma") }),
	scripts: {
		[MAIN]: [
			() => {
				const { a, b } = vars();
				return [{ tool: "todo", args: { op: "init", list: [
					{ phase: "Alpha", items: [`${qual(a)}: write the parser`, `${qual(a)}: bump the docs`] },
					{ phase: "Beta", items: [`${qual(b)}: fetch the inbox data`] },
				] } }];
			},
			() => [{ tool: "todo", args: { op: "done", task: `${qual(vars().a)}: write the parser` } }],
			() => [{ tool: "todo", args: { op: "done", task: `${qual(vars().a)}: bump the docs` } }],
			() => [{ tool: "bash", args: { command: ticketState(qual(vars().a)) } }],
			() => [{ tool: "bash", args: { command: closeCommand(qual(vars().a), "--test 'bun smoke scenario second'") } }],
			// omp's native list accepts the ghost; the mirror finds no ticket for it and creates nothing.
			() => [{ tool: "todo", args: { op: "append", items: [`${qual("zzzz")}: ghost work`], phase: "Beta" } }],
			() => [{ tool: "todo", args: { op: "drop", task: `${qual(vars().b)}: fetch the inbox data` } }],
			() => [{ tool: "todo", args: { op: "append", items: [`${qual(vars().c)}: write the widget parser`], phase: "Gamma" } }],
			() => [{ tool: "task", args: { name: "WidgetParser", agent: "task", task: `${SUB} Write the widget parser (${qual(vars().c)}).`, solutionSpace: "one fix: nothing to change" } }],
			() => [{ tool: "bash", args: { command: waitHandedBack(vars().c) } }],
			[{ tool: "todo", args: { op: "append", items: ["update CHANGELOG"], phase: "Gamma" } }],
			() => [{ tool: "bash", args: { command: closeCommand(qual(vars().c), "--test 'bun smoke scenario widget'") } }],
			[{ tool: "bash", args: { command: closeChild("update CHANGELOG", TEST) } }],
			[{ tool: "todo", args: { op: "done", task: "update CHANGELOG" } }],
			["The tickets are worked."],
		],
		[SUB]: [
			closeAssigned,
			["Widget parser done."],
		],
	},
	async check(store, { a, b, c }) {
		const issues = await store.issues();
		const byId = (id: string) => issues.find(i => i.ref === id);
		const [alpha, beta, gamma] = [byId(a), byId(b), byId(c)];
		const comments = (i?: Issue) => eventsOf(i, "issue.commented");
		const closed = eventsOf(alpha, "issue.closed");
		const parents = issues.filter(i => i.metadata[OMP.auto] === true);
		const changelog = issues.find(i => i.title === "update CHANGELOG");
		const results = store.requests().filter(r => r.agent === MAIN).flatMap(r => r.results.map(x => x.text));
		const stayed = results.filter(t => t.includes("stays open") && t.includes(a));
		const state = results.find(t => t.includes(`ticket-state ${qual(a)} `));
		return [
			{ name: "items naming tickets create no issue; only the plain item and its parent are new", ok: issues.length === 5 && parents.length === 1 && !!changelog, detail: issues.map(i => i.title).join(", ") },
			{ name: "the plain item is a child of the automatic parent", ok: !!changelog?.metadata[META.phase] && parents.length === 1, detail: JSON.stringify(changelog?.metadata) },
			{ name: "named tickets never join a plan (no todo.phase)", ok: [alpha, beta, gamma].every(i => !i?.metadata[META.phase]), detail: JSON.stringify([alpha, beta, gamma].map(i => i?.metadata)) },
			{ name: "todo done on the ticket's last open item was not refused", ok: stayed.length > 0 && !results.some(t => t.includes("is open in Kata as") && t.includes(a)), detail: results.filter(t => t.includes(a)).join(" | ") || `${results.length} tool results, none naming the ticket` },
			{ name: "that todo result says the ticket stays open and names it", ok: stayed.some(t => t.includes("kata close") && t.includes("bump the docs")), detail: stayed.join(" | ") || "no result said the ticket stays open" },
			{ name: "before its close the ticket was open, todo.status completed, with no needs-review label", ok: !!state && state.includes(`ticket-state ${qual(a)} open todo.status=completed`) && !/labels=.*needs-review/.test(state), detail: state ?? "no ticket-state output" },
			{ name: "the ticket's own kata close is its only close, with that evidence", ok: alpha?.status === "closed" && closed.length === 1 && JSON.stringify(closed[0].payload.evidence) === JSON.stringify([{ type: "test", command: "bun smoke scenario second" }]), detail: JSON.stringify(closed) },
			{ name: "completing the first item left a comment on the ticket", ok: comments(alpha).length >= 1, detail: `${comments(alpha).length} comments` },
			// Dropping a ticket item is not specified by the mirror's rules beyond "not closed", so its comment count is not asserted.
			{ name: "dropping a ticket item leaves the ticket open", ok: beta?.status === "open" && closeCount(beta) === 0, detail: `${beta?.status} ${comments(beta).length} comments` },
			{ name: "an unresolvable ref created nothing", ok: !issues.some(i => /ghost/.test(i.title)) },
			{ name: "a delegate bound the ticket its item names and returned it to the lead, who closed it", ok: returnedToLead(gamma) && gamma?.status === "closed" && closeCount(gamma) === 1 && !issues.some(i => i.title.startsWith("Subagent")), detail: `${gamma?.status} ${JSON.stringify(gamma?.metadata)}` },
			{ name: "the lead was told once that the delegate left the ticket open, with the command that closes it", ok: new Set(results.filter(t => t.includes("left it open for you") && t.includes(`kata close ${qual(c)}`))).size === 1, detail: results.filter(t => t.includes(c)).join(" | ") },
			...store.live ? [] : [{ name: "the delegate's own close of the ticket was refused", ok: store.requests().some(r => r.agent === SUB && r.results.some(x => x.text.includes("is the lead's to close"))) }],
			{ name: "the plain item closed through kata close", ok: changelog?.status === "closed" && closeEvidence(changelog).some(e => e.type === "test"), detail: `${changelog?.status} ${JSON.stringify(closeEvidence(changelog))}` },
		];
	},
}, {
	name: "remote",
	// Two agents omp-supervisor would run on another host, started through omp's own `startAgent` with the events that plugin emits (see `remoteTool`): omp's frames and their order are real.
	prompt: `${MAIN} Send a plan task and a ticket to another host, then stop.`,
	remoteTool: true,
	// The agent's report is read from its transcript, which omp writes beside a saved session's file.
	persist: true,
	setup: create => ({ t: create("Remote ticket") }),
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Port", items: ["Port the parser", "Write the notes"] }] } }],
			[{ tool: "smoke_remote", args: { name: "Porter", task: 'Finish "Port the parser".' } }],
			() => [{ tool: "smoke_remote", args: { name: "Ticketer", task: `task: ${qual(vars().t)}` } }],
			[{ tool: "bash", args: { command: closeChild("Write the notes", TEST) } }],
			[{ tool: "todo", args: { op: "done", task: "Write the notes" } }],
			["The work is sent."],
		],
	},
	async check(store, { t }) {
		const issues = await store.issues(), ported = issues.find(i => i.title === "Port the parser"), ticket = issues.find(i => i.ref === t);
		const results = store.requests().filter(r => r.agent === MAIN).flatMap(r => r.results.map(x => x.text));
		const commented = (issue: Issue | undefined, text: string) => eventsOf(issue, "issue.commented").some(e => String(e.payload?.body).includes(text));
		return [
			{ name: "the plan task was closed with the commit the job landed", ok: ported?.status === "closed" && closeCount(ported) === 1 && JSON.stringify(closeEvidence(ported)).includes(REMOTE_COMMIT), detail: `${ported?.status} ${JSON.stringify(closeEvidence(ported))}` },
			{ name: "its report is on it", ok: commented(ported, "Done on the other host."), detail: JSON.stringify(eventsOf(ported, "issue.commented").map(e => e.payload)) },
			{ name: "the ticket stays open for the lead, with the commit in a comment", ok: ticket?.status === "open" && labelled(ticket) && commented(ticket, REMOTE_COMMIT), detail: `${ticket?.status} ${JSON.stringify(ticket?.metadata)}` },
			{ name: "the lead was told to close it", ok: results.some(text => text.includes("left it open for you") && text.includes(t)), detail: results.join(" | ") },
		];
	},
}, {
	name: "claimed",
	prompt: `${MAIN} Claim the ticket, plan it through the todo tool, then stop.`,
	livePrompt: ({ t }) => [
		`Kata ticket ${qual(t)} already exists. Change no files. As Kata's contract says, claim it first with bash (kata claim ${qual(t)}); that makes it the plan's parent. The todo tool refuses 'done' on a task whose Kata issue is open, so close issues first with kata close <ref> --done --message '<40+ characters>' --test '<command>' (refs: kata list). Use the todo tool in this order:`,
		`1. init a plan with the items '${qual(t)}: write the greeting' and 'Add the ignore file'.`,
		`2. Close 'Add the ignore file' (kata close with --test '${evidence}'), then close ${qual(t)} itself with --test 'bun smoke scenario ticket item'.`,
		`3. Mark both items done through the todo tool.`,
	].join("\n"),
	setup: create => ({ t: create("Ticket claimed first") }),
	scripts: {
		[MAIN]: [
			() => [{ tool: "bash", args: { command: `kata claim ${qual(vars().t)}` } }],
			() => [{ tool: "todo", args: { op: "init", items: [`${qual(vars().t)}: write the greeting`, "Add the ignore file"] } }],
			// The ticket cannot close while its plan child is open, so the child closes first.
			[{ tool: "bash", args: { command: closeChild("Add the ignore file", TEST) } }],
			() => [{ tool: "bash", args: { command: closeCommand(qual(vars().t), "--test 'bun smoke scenario ticket item'") } }],
			() => [{ tool: "todo", args: { op: "done", task: `${qual(vars().t)}: write the greeting` } }],
			[{ tool: "todo", args: { op: "done", task: "Add the ignore file" } }],
			["The ticket is worked."],
		],
	},
	async check(store, { t }) {
		const issues = await store.issues();
		const ticket = issues.find(i => i.ref === t);
		const closed = eventsOf(ticket, "issue.closed");
		return [
			{ name: "the claimed ticket is the plan parent: the plain item is its child", ok: issues.some(i => i.title === "Add the ignore file" && i.status === "closed"), detail: issues.map(i => `${i.title}:${i.status}`).join(", ") },
			{ name: "the ticket closed once, through the agent's kata close with the ticket item's evidence", ok: ticket?.status === "closed" && closed.length === 1 && JSON.stringify(closed[0].payload.evidence) === JSON.stringify([{ type: "test", command: "bun smoke scenario ticket item" }]), detail: `${ticket?.status} ${JSON.stringify(closed)}` },
		];
	},
}, {
	name: "untracked",
	prompt: `${MAIN} Plan the docs work, send a scout to survey the repo, close both items, then stop.`,
	livePrompt: () => `Use the todo tool to plan two items, 'Write migration guide' and 'Refresh release notes'. Then use the task tool to send one subagent with agent "scout" to list the top-level directories of this repository and report them. After it reports, close each item's Kata issue (kata close <ref> --done --message '<40+ characters>' --test '${evidence}'; refs: kata list) and mark it done through the todo tool; the todo tool refuses 'done' while the issue is open. Change no files. Stop when both are closed.`,
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Docs", items: ["Write migration guide", "Refresh release notes"] }] } }],
			// No bash for this agent, and nothing in the prompt matches a plan item or names a ticket.
			[{ tool: "task", args: { name: "Survey", agent: "scout", task: `${SCOUT} Survey the repository layout and report the top-level directories.`, solutionSpace: "one answer: a plain text report" } }],
			[{ tool: "bash", args: { command: closeChild("Write migration guide", "bun smoke scenario first") } }],
			[{ tool: "todo", args: { op: "done", task: "Write migration guide" } }],
			[{ tool: "bash", args: { command: closeChild("Refresh release notes", "bun smoke scenario second") } }],
			[{ tool: "todo", args: { op: "done", task: "Refresh release notes" } }],
			["All docs work is finished."],
		],
		[SCOUT]: [["The repository has no interesting layout."]],
	},
	async check(store) {
		const issues = await store.issues();
		const children = issues.filter(i => i.metadata[META.phase]);
		const parent = issues.find(i => i.metadata[OMP.session] && !i.metadata[META.phase]);
		const requests = issues.filter(notified).map(i => i.ref);
		const review = issues.filter(labelled);
		const reports = eventsOf(parent, "issue.commented").filter(e => String(e.payload?.body).startsWith(REPORT_HEADING));
		return [
			{ name: "only the parent and the two plan items exist: the scout's run made no issue", ok: issues.length === 3 && children.length === 2 && !!parent, detail: issues.map(i => i.title).join(", ") },
			{ name: "the parent holds the scout's report under its teammate", ok: reports.length === 1 && String(reports[0].payload.body).includes("no interesting layout") && !!reports[0].payload.teammate, detail: JSON.stringify(reports.map(e => e.payload)) },
			{ name: "no issue carries needs-review", ok: review.length === 0, detail: review.map(i => i.ref).join(", ") },
			{ name: "the lead got no inbox request", ok: requests.length === 0, detail: requests.join(", ") },
			{ name: "session shutdown closed the automatic parent as done, from the plan items' evidence", ok: parent?.status === "closed" && closeEvent(parent)?.reason === "done" && ["bun smoke scenario first", "bun smoke scenario second"].every(c => closeEvidence(parent).some(e => e.type === "test" && e.command === c)) && !closeEvidence(parent).some(e => e.type === "external"), detail: `${parent?.status} ${JSON.stringify(closeEvidence(parent))}` },
		];
	},
}, {
	name: "reminder",
	// The scripted agent plans two items and stops with both open: omp's stop-time reminder continues the run, and the request that carries the reminder must also carry the Kata refs of the open items.
	scripts: {
		[REMIND]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Docs", items: ["Write migration guide", "Refresh release notes"] }] } }],
			["Stopping with the items open."],
		],
	},
	async drive(session) {
		await session.prompt(`${REMIND} Plan two items and stop with them open.`);
		const continued = () => session.requests().filter(r => r.agent === REMIND && r.messages.some(m => m.text.includes("You stopped with")));
		const reminded = await waitFor(() => continued().length > 0, 15_000, 200);
		const children = JSON.parse(session.kata(["list", "--status", "all", "--json"])).issues.filter((i: any) => i.metadata?.[META.phase]);
		const refs = continued().flatMap(r => r.messages.filter(m => m.text.includes("Kata refs of the open todo items")).map(m => m.text));
		return [
			{ name: "omp's stop-time reminder continued the run", ok: reminded, detail: `${session.requests().length} requests` },
			{ name: "the request that carries the reminder also carries the Kata ref of each open item", ok: reminded && children.length === 2 && children.every((c: any) => refs.some(t => t.includes(`${PROJECT}#${c.short_id}`))), detail: refs.join(" | ") || "no refs message in the continued request" },
		];
	},
}, {
	name: "workers",
	// omp strips its todo tool from subagents unless prewalk is armed for their agent; a prewalk target lets delegates
	// call todo. It hands off at a delegate's first edit; the target is a subscription model, and must differ from the
	// --model of a live run in model or thinking level, or omp skips prewalk. Scripted runs skip it: no login.
	ompConfig: "task:\n  agentPrewalk:\n    task: anthropic/claude-haiku-5-5:low\n",
	prompt: `${MAIN} Plan the ports, delegate all of them at once, then stop.`,
	livePrompt: () => [
		`Use the todo tool to plan these items in one phase: ${PORTS.map(p => `'${p}'`).join(", ")}.`,
		`Then delegate all of them in ONE task call with exactly ${PORTS.length} tasks, named Port1 to Port${PORTS.length} in that order, task N working item N. Copy each task's instructions exactly, with <item> replaced by its item:`,
		`- Port1, Port3, Port5 and every other odd-numbered task: "Work '<item>'. Change no files. First call the todo tool with op init and items ['Verify <item>']. Then close that step's Kata issue: kata close <ref> --done --message '<40+ characters>' --test '${evidence}' (its ref is in the Kata todo section of your prompt, or in kata list); the todo tool refuses done while it is open. Then call the todo tool with op done and task 'Verify <item>'. Then close your own Kata issue with the kata close command your Kata binding gives, with evidence '${evidence}'. Do nothing else: no exploring, no tests, no other todo items or files. If a step fails twice, report the error and stop."`,
		`- Port2, Port4, Port6 and every other even-numbered task: "Work '<item>'. Change no files. Run the bash command ls exactly once, then stop. Do nothing else: do not close or change your Kata issue, do not call the todo tool, do not run tests."`,
		`After the task call, do not close, change or re-plan any task yourself; just stop.`,
	].join("\n"),
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Ports", items: PORTS }] } }],
			[{ tool: "task", args: { context: "Smoke port work: nothing to change, just close your Kata issue.", tasks: PORTS.map((port, i) => ({ name: `Port${i + 1}`, agent: "task", task: `${WORKER} ${port}`, solutionSpace: "one fix: nothing to change, just close the issue" })) } }],
			// omp wakes the lead as background delegates report back; each wake only acknowledges, and the run ends after the hand backs and rollbacks are written.
			["The ports are delegated."],
		],
		[WORKER]: [
			withAssignment((ref, ctx) => {
				const role = workerRole(PORTS.findIndex(port => ctx.texts.some(text => text.includes(port))) + 1, ctx.prompts());
				if (role === "rollback") return ["Nothing to change for this port."];
				if (role === "handBack") return [{ tool: "bash", args: { command: "ls" } }];
				return [{ tool: "bash", args: { command: closeCommand(ref) } }];
			}),
			["Port done."],
		],
	},
	async check(store) {
		const issues = await store.issues();
		const children = issues.filter(i => i.metadata[META.phase]);
		const parent = issues.find(i => i.metadata[OMP.session] && !i.metadata[META.phase]);
		const first = new Map<string, Prompt>();
		for (const prompt of store.prompts()) if (/^Port\d+$/.test(prompt.agent) && !first.has(prompt.agent)) first.set(prompt.agent, prompt);
		const taskOf = (n: number) => children.find(c => c.title === PORTS[n - 1]);
		const wrong = PORTS.map((_, i) => {
			const assignment = parseAssignment(first.get(`Port${i + 1}`)?.system ?? ""), ref = assignment && shortIdOf(assignment.ref);
			const task = taskOf(i + 1);
			return !task || ref !== task.ref ? `Port${i + 1}: ${ref ?? "none"} for ${task?.ref ?? "no task"}` : undefined;
		}).filter(Boolean);
		const onWorker = [...first.values()].filter(p => !p.mainThread).map(p => p.agent);
		const checks: Check[] = [
			{ name: "omp ran at least one delegate on a worker thread", ok: onWorker.length > 0, detail: `${onWorker.length} of ${first.size} delegates off the main thread` },
			{ name: "every delegate, on a worker or not, saw its own plan task in its system prompt", ok: first.size === PORTS.length && wrong.length === 0, detail: wrong.join(", ") || `${first.size} delegates prompted` },
		];
		const numbers = PORTS.map((_, i) => i + 1);
		const tools = store.tools();
		// Hand back: a delegate that ran a tool and left its task open; one whose tool use never reached the lead is rolled back instead, unlabelled.
		const handedBack = (n: number) => {
			const task = taskOf(n);
			return labelled(task) && task?.metadata[META.attention] === "needs-human" && notified(task) && tools.some(t => t.agent === `Port${n}` && t.tool === "bash");
		};
		const rolledBack = (n: number) => {
			const task = taskOf(n);
			return task?.status === "open" && !task.metadata[OMP.subagent] && !labelled(task) && !notified(task);
		};
		// A delegate that ran init twice has two steps of that title; the one it finished is the one closed as done.
		const doneClose = (i: Issue) => eventsOf(i, "issue.closed").some(e => e.payload?.reason === "done");
		const stepOf = (n: number) => {
			const steps = issues.filter(i => i.title === `Verify ${PORTS[n - 1]}`);
			return steps.find(doneClose) ?? steps[0];
		};
		const describe = (ns: number[], ok: (n: number) => boolean) => ns.filter(n => !ok(n)).map(n => `Port${n}${onWorker.includes(`Port${n}`) ? " (worker)" : ""}: ${taskOf(n)?.status}, step ${stepOf(n)?.status ?? "none"}, tools ${JSON.stringify(tools.filter(t => t.agent === `Port${n}`).map(t => `${t.tool}${t.op ? `:${t.op}` : ""}${t.isError ? "!" : ""}`))}`).join("; ");
		const onWorkerOf = (ns: number[]) => ns.filter(n => onWorker.includes(`Port${n}`));
		if (!store.live) {
			const outcome = { close: (n: number) => taskOf(n)?.status === "closed" && !labelled(taskOf(n)), handBack: handedBack, rollback: rolledBack };
			const prompts = store.prompts(), roleOf = (n: number) => workerRole(n, prompts);
			const asScripted = (n: number) => outcome[roleOf(n)](n);
			const uncovered = ROLES.filter(role => onWorkerOf(numbers.filter(n => roleOf(n) === role)).length === 0);
			return [...checks,
				{ name: "every role (close, hand back, rollback) has a delegate on a worker thread", ok: uncovered.length === 0, detail: `missing ${uncovered.join(", ")}; worker delegates ${onWorker.join(", ")}` },
				{ name: "every delegate's task ended as its script directs: closed, handed back or rolled back", ok: numbers.every(asScripted), detail: describe(numbers, asScripted) },
				{ name: "no stray issue", ok: issues.length === PORTS.length + 1, detail: `${issues.length} issues` },
			];
		}
		const closers = numbers.filter(n => n % 2 === 1), leavers = numbers.filter(n => n % 2 === 0);
		const used = (n: number, op: string) => tools.some(t => t.agent === `Port${n}` && t.tool === "todo" && t.op === op && !t.isError);
		const workedThroughTodo = (n: number) => used(n, "init") && used(n, "done") && stepOf(n)?.status === "closed" && taskOf(n)?.status === "closed";
		const sessionOf = (i?: Issue) => closeTranscript(i)?.session_id;
		// The todo close and the bash close of one delegate both carry that delegate's own session; a delegate whose session is unknown records none.
		const ownSession = (n: number) => !!sessionOf(stepOf(n)) && sessionOf(stepOf(n)) === sessionOf(taskOf(n)) && sessionOf(taskOf(n)) !== parent?.metadata[OMP.session];
		return [...checks,
			{ name: "a delegate on a worker thread planned, finished and closed through its own todo and kata close", ok: onWorkerOf(closers).length > 0 && onWorkerOf(closers).every(workedThroughTodo), detail: `worker delegates ${onWorker.join(", ")}; ${describe(onWorkerOf(closers), workedThroughTodo)}` },
			{ name: "a worker delegate's todo close and kata close record its own omp session, not the lead's", ok: onWorkerOf(closers).length > 0 && onWorkerOf(closers).every(ownSession), detail: onWorkerOf(closers).filter(n => !ownSession(n)).map(n => `Port${n}: step ${sessionOf(stepOf(n)) ?? "none"}, issue ${sessionOf(taskOf(n)) ?? "none"}, lead ${String(parent?.metadata[OMP.session])}`).join("; ") },
			{ name: "a delegate on a worker thread that ran a tool and left its task open was handed back", ok: onWorkerOf(leavers).length > 0 && onWorkerOf(leavers).every(handedBack), detail: `worker delegates ${onWorker.join(", ")}; ${describe(onWorkerOf(leavers), handedBack)}` },
		];
	},
}, {
	// Run 1 is cut with SIGKILL while two delegates are still running, so no cleanup runs: one has run a tool and holds a
	// second, long bash call; the other is waiting on its first model call. Run 2 resumes the same session file; the lead's
	// snapshot carries both records, and the resumed lead settles them in the background.
	name: "resume",
	persist: true,
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Resume", items: [RESUME_HAND_BACK, RESUME_ROLL_BACK] }] } }],
			[{ tool: "task", args: { context: "Smoke resume work: nothing to change.", tasks: [
				{ name: "ResumeOne", agent: "task", task: `${CUT} ${RESUME_HAND_BACK}`, solutionSpace: "one fix: nothing to change" },
				{ name: "ResumeTwo", agent: "task", task: `${IDLE} ${RESUME_ROLL_BACK}`, solutionSpace: "one fix: nothing to change" },
			] } }],
			// Delegate wake-ups re-prompt the lead, and the resumed run continues this script after the first run's assistant
			// messages, so a turn chooses by what it was last told rather than by its position. The resumed lead's turn waits in
			// omp's bash tool until the background settle has written the hand back and the rollback: a native `todo view` does
			// not pass through the plugin, so it cannot be used to wait for the settle.
			(ctx: TurnContext) => ctx.texts.at(-1)?.includes(RESUMED) ? [{ tool: "bash", args: { command: waitSettled(RESUME_HAND_BACK, RESUME_ROLL_BACK) } }] : ["Noted."],
		],
		// ResumeOne: one finished tool, then a bash call that outlives the process. ResumeTwo: its model call never answers,
		// because the plugin counts a delegate's tool call (not its result) as a tool run, which would hand it back.
		[CUT]: [[{ tool: "bash", args: { command: "ls" } }], [{ tool: "bash", args: { command: "sleep 45" } }]],
		[IDLE]: [[{ hang: true }]],
	},
	async drive(session) {
		const tasks = async () => (await session.issues()).filter(i => [RESUME_HAND_BACK, RESUME_ROLL_BACK].includes(i.title));
		await session.prompt(`${MAIN} plan the work and delegate it`);
		const bothHeld = (h: Issue[]) => h.length === 2 && h.every(i => i.metadata[OMP.subagent] && i.metadata[OMP.status] === "running");
		let held: Issue[] = [];
		const holding = await waitFor(async () => bothHeld(held = await tasks()), 30_000, 250);
		// The tool use reaches the snapshot at the call, the tool record at its result: wait for both before the cut.
		await waitFor(() => session.tools().some(t => t.agent === "ResumeOne" && t.tool === "bash"), 30_000);
		await session.restart('"ranTool":true');
		await session.prompt(RESUMED);
		return [{ name: "before the resume, both delegates' issues are still held by a delegate that never finished (omp.subagent_id set, omp.status running)", ok: holding, detail: JSON.stringify(held.map(i => [i.title, i.metadata?.[OMP.subagent], i.metadata?.[OMP.status]])) }];
	},
	async check(store) {
		const issues = await store.issues();
		const handBack = issues.find(i => i.title === RESUME_HAND_BACK), rollBack = issues.find(i => i.title === RESUME_ROLL_BACK);
		const tools = store.tools();
		return [
			{ name: "the cut delegates ran as scripted: ResumeOne finished a bash call, ResumeTwo none", ok: tools.some(t => t.agent === "ResumeOne" && t.tool === "bash") && !tools.some(t => t.agent === "ResumeTwo"), detail: JSON.stringify(tools.filter(t => /^Resume(One|Two)$/.test(t.agent)).map(t => [t.agent, t.tool])) },
			{ name: "the delegate that ran a tool was handed back after the resume: needs-review, needs-human, an inbox request, omp.status aborted", ok: labelled(handBack) && handBack?.metadata[META.attention] === "needs-human" && notified(handBack) && handBack?.metadata[OMP.status] === "aborted", detail: JSON.stringify({ labelled: labelled(handBack), attention: handBack?.metadata[META.attention], notified: notified(handBack), status: handBack?.metadata[OMP.status] }) },
			{ name: "the delegate that ran no tool was rolled back after the resume: open, no needs-review, no omp.subagent_id", ok: rollBack?.status === "open" && !labelled(rollBack) && !rollBack.metadata[OMP.subagent] && !notified(rollBack), detail: JSON.stringify({ status: rollBack?.status, labelled: labelled(rollBack), subagent: rollBack?.metadata[OMP.subagent], notified: notified(rollBack) }) },
			{ name: "no stray issue", ok: issues.length === 3, detail: `${issues.length} issues: ${issues.map(i => i.title).join(", ")}` },
		];
	},
}];

SCENARIOS.push({
	name: "reload",
	scripts: {
		[MAIN]: [
			[{ tool: "todo", args: { op: "init", list: [{ phase: "Reload", items: RELOAD.map(t => t.item) }] } }],
			[{ tool: "task", args: { context: "Smoke reload work: nothing to change.", tasks: RELOAD.map(t => ({ name: t.agent, agent: "task", task: `${SLOW} ${t.item}`, solutionSpace: "one fix: nothing to change" })) } }],
			["The work is delegated."],
		],
		[SLOW]: [
			ctx => [{ tool: "bash", args: { command: `for i in $(seq 600); do [ -e ${reloadTaskOf(ctx).gate} ] && exit 0; sleep 0.2; done; exit 1` } }],
			closeAssigned,
			// The delegate's report. It is also what the last turn answers to omp's reminders to yield.
			ctx => [reloadReport(reloadTaskOf(ctx).item)],
		],
	},
	async reloadGap(events) {
		// The second reload has no gap of its own to fill.
		if (existsSync(GAP_SEEN)) return;
		const ended = Promise.withResolvers<string>();
		events.on("task:subagent:lifecycle", payload => {
			if (payload?.id === RELOAD[2].agent && payload.status !== "started") ended.resolve(payload.status);
		});
		writeFileSync(RELOAD[2].gate, "");
		const status = await Promise.race([ended.promise, sleep(60_000, "")]);
		// omp settles the delegate's async job right after this event; the plugin's new instance reads that job.
		await sleep(2000);
		writeFileSync(GAP_SEEN, status);
	},
	async drive(session) {
		const [one, two, gap] = RELOAD;
		const find = (issues: Issue[], title: string) => issues.find(i => i.title === title);
		const reports = (i: Issue | undefined, item: string) => eventsOf(i, "issue.commented").filter(e => String(e.payload?.body).includes(reloadReport(item))).length;
		await session.prompt(`${MAIN} plan the work and delegate it`);
		const held = await waitFor(async () => {
			const issues = await session.issues();
			return RELOAD.every(t => find(issues, t.item)?.metadata[OMP.subagent] === t.agent)
				// Each delegate's model answered with its slow step.
				&& session.requests().filter(r => r.agent === SLOW).length >= RELOAD.length;
		}, 30_000, 250);
		await sleep(1000);
		await session.prompt("/reload");
		const seen = path.join(session.work, GAP_SEEN);
		await waitFor(() => existsSync(seen), 70_000);
		await waitFor(async () => reports(find(await session.issues(), gap.item), gap.item) > 0, 15_000, 250);
		await session.prompt("/reload keep");
		// What a new instance settles in the background is written by now.
		await sleep(3000);
		const after = await session.issues();
		const parent = after.find(i => i.metadata[OMP.auto] === true);
		const survivors = [one, two].map(t => ({ ...t, issue: find(after, t.item) }));
		for (const t of [one, two]) writeFileSync(path.join(session.work, t.gate), "");
		await waitFor(async () => {
			const issues = await session.issues();
			return [one, two].every(t => find(issues, t.item)?.status === "closed" && reports(find(issues, t.item), t.item) > 0);
		}, 30_000, 250);
		// Time for a second copy of a report to show.
		await sleep(2000);
		const done = await session.issues();
		const gapStatus = existsSync(seen) ? readFileSync(seen, "utf8") : "no /reload ran";
		const flagged = [...survivors.map(t => t.issue), find(after, gap.item), parent].filter(i => !i || i.metadata[META.attention] === "needs-human" || labelled(i));
		return [
			{ name: "before the /reload all three delegates held their tasks, each inside its slow step", ok: held, detail: `${session.requests().filter(r => r.agent === SLOW).length} delegate requests` },
			{ name: "the third delegate ended inside the reload, while no instance of the plugin listened", ok: gapStatus === "completed", detail: gapStatus },
			{ name: "after a /reload and a /reload keep both running delegates' tasks are still theirs and in progress, not aborted", ok: survivors.every(t => t.issue?.status === "open" && t.issue.metadata[META.status] === "in_progress" && t.issue.metadata[OMP.subagent] === t.agent && t.issue.metadata[OMP.status] === "running"), detail: JSON.stringify(survivors.map(t => [t.item, t.issue?.status, t.issue?.metadata])) },
			{ name: "neither reload flagged a task nor the plan parent (no needs-human, no needs-review)", ok: !!parent && flagged.length === 0, detail: JSON.stringify(flagged.map(i => [i?.title, i?.metadata])) },
			{ name: "each delegate's report is on its task exactly once", ok: RELOAD.every(t => reports(find(done, t.item), t.item) === 1), detail: JSON.stringify(RELOAD.map(t => [t.item, reports(find(done, t.item), t.item), eventsOf(find(done, t.item), "issue.commented").map(e => e.payload?.body)])) },
		];
	},
	async check(store) {
		const issues = await store.issues();
		const parent = issues.find(i => i.metadata[OMP.auto] === true);
		return [
			{ name: "every delegate's task is closed with its evidence", ok: RELOAD.every(t => { const i = issues.find(x => x.title === t.item); return i?.status === "closed" && closeEvidence(i).some(hasRecorded); }), detail: issues.map(i => `${i.title}:${i.status}`).join(", ") },
			{ name: "session shutdown closed the automatic parent", ok: parent?.status === "closed", detail: `${parent?.status} ${JSON.stringify(parent?.metadata)}` },
			{ name: "no stray issue", ok: issues.length === RELOAD.length + 1, detail: `${issues.length} issues` },
		];
	},
});

// Delegates are assigned one after another, so with slow Kata calls the last one's first prompt waits for all fourteen assignments.
const workers = SCENARIOS.find(s => s.name === "workers")!;
SCENARIOS.push({ ...workers, name: "workers-slow-kata", livePrompt: undefined,
	env: { KATA_OMP_EXECUTABLE: fileURLToPath(new URL("./smoke-slow-kata.sh", import.meta.url)) } });

// The ref guard setting reaches the plugin through omp's own plugin install and config commands.
const MARKETPLACE_ID = "kata@kata-plugin";
const pluginName = (root: string): string => JSON.parse(readFileSync(path.join(root, "plugins/oh-my-pi/package.json"), "utf8")).name;
type Host = Parameters<NonNullable<Scenario["install"]>>[0];
const linked = async ({ omp, root, home }: Host) => {
	await omp("plugin", "link", path.join(root, "plugins/oh-my-pi"));
	return path.join(home, ".omp", "plugins", "node_modules", pluginName(root), "src", "kata.ts");
};
const marketplace = async ({ omp, root }: Host) => {
	await omp("plugin", "marketplace", "add", root);
	await omp("plugin", "install", MARKETPLACE_ID);
	const list = JSON.parse(await omp("plugin", "list", "--json"));
	return path.join(list.marketplace.find((item: any) => item.id === MARKETPLACE_ID).entries[0].installPath, "src", "kata.ts");
};
const guardOff = async ({ omp, root }: Host) => void await omp("plugin", "config", "set", pluginName(root), "refGuard", "off");
const guardListed = async ({ omp, root }: Host): Promise<Check[]> => {
	const list = await omp("plugin", "config", "list", pluginName(root));
	return [{ name: "config list shows refGuard off and its variable", ok: /refGuard:\s*off/.test(list) && list.includes("KATA_REF_GUARD"), detail: list }];
};
const SETTINGS: [string, boolean, NonNullable<Scenario["install"]>][] = [
	["settings-package", false, async host => {
		const extension = await linked(host);
		await guardOff(host);
		return { extension, checks: await guardListed(host) };
	}],
	["settings-marketplace", false, async host => {
		const extension = await marketplace(host);
		await guardOff(host);
		return { extension, checks: await guardListed(host) };
	}],
	["settings-project", true, async host => {
		const extension = await linked(host);
		await guardOff(host);
		mkdirSync(path.join(host.work, ".omp"), { recursive: true });
		writeFileSync(path.join(host.work, ".omp/plugin-overrides.json"), JSON.stringify({ settings: { [pluginName(host.root)]: { refGuard: "block" } } }));
		return { extension };
	}],
	["settings-env", true, async host => {
		const extension = await linked(host);
		await guardOff(host);
		host.env.KATA_REF_GUARD = "block";
		return { extension };
	}],
];
for (const [name, blocked, install] of SETTINGS) {
	SCENARIOS.push({
		name, isolated: true, install, prompt: `${MAIN} Exercise the configured ref guard.`,
		scripts: { [MAIN]: [
			[{ tool: "todo", args: { op: "init", items: ["Settings guard smoke"] } }],
			[{ tool: "bash", args: { command: showChild("Settings guard smoke") } }],
			ctx => {
				const ref = lastRef(ctx, new RegExp(`child-state (${PROJECT}#[a-z0-9]+)`))?.split(" ")[1];
				return ref ? [{ tool: "write", args: { path: "settings-guard.txt", content: ref } }] : ["Missing plan ref."];
			},
			["Settings smoke finished."],
		] },
		async check(store) {
			const results = store.requests().flatMap(request => request.results.map(x => x.text));
			const evidence = blocked ? /Refused: this write call puts/ : /Successfully wrote .*settings-guard\.txt/;
			return [{ name: `configured ref guard ${blocked ? "blocks" : "permits"} a known ref`, ok: results.some(result => evidence.test(result)), detail: JSON.stringify(results) }];
		},
	});
}
