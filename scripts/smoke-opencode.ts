// Smoke test: run a real, headless OpenCode against a real Kata daemon and check what lands in a throwaway Kata store.
//
//   bun run smoke:opencode [--scenario <name>] [--verbose]
//
// Each run gets a fresh Git folder, a throwaway KATA_HOME, HOME and XDG_* directories, and an opencode.json that registers
// the repo's plugins/opencode folder directly and a scripted OpenAI-compatible provider (scripts/smoke-chat-provider.ts,
// started in this process). No credentials or network are needed.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import path from "node:path";
import { MODEL, PROVIDER, type Request, type SmokeBlock } from "./smoke-provider";
import { META } from "../core/model";
import { parseAssignment } from "../core/delegate-text";
import { closeCount, closeEvent, closeEvidence, closeTranscript, commentsOn, eventsOf, labelled, parseRefusal, waitFor, type Check, type Issue } from "./smoke-checks";
import { attempt, cleanEnv, defer, FOREIGN_AGENT_ENV, kataProject, lastLines, pickScenarios, report, reportChecks, runSmoke, runToEnd, sandbox, scratchRoot, startChild } from "./smoke-lib";
import { startProvider, type Turn } from "./smoke-chat-provider";
import { SUBAGENT_PREFIX } from "../plugins/opencode/src/subagents";

type Store = {
	requests(): Request[];
	events(): any[];
	issues(): Promise<Issue[]>;
	children(ref: string): string[];
};
type Scenario = PlainScenario | CustomScenario;
type CustomScenario = { name: string; run(): Promise<void> };
type PlainScenario = {
	name: string;
	/** User prompt for the lead; it must contain the lead script's marker. */
	prompt: string;
	/** Scripted turns keyed by a marker that appears in the agent's first user message (the lead's prompt; a subagent's prompt). */
	scripts: Record<string, Turn[]>;
	/** Prompts sent to the lead's session after its first run, in order (`opencode run --session`). `compactFirst` compacts the session first (`session.compact` through `opencode api`; `opencode run` sends `/compact` as plain text): that call only queues the compaction, to run before the session's next model call, which is this prompt's. */
	laterSteps?: { prompt: string; compactFirst?: true }[];
	/** Installs Kata's own OpenCode hook (`kata agent-hook install opencode`, user scope, under the run's synthetic HOME and XDG folders) before OpenCode starts. */
	nativeHook?: true;
	/** The plugin's options in opencode.json. */
	options?: Record<string, unknown>;
	/** An issue created before OpenCode starts, set as KATA_REF; the check gets its ref. */
	refTitle?: string;
	check?(store: Store, ref?: string): Promise<Check[]>;
};

const SCENARIOS: Scenario[] = [];

const PLAN = ["Write the parser", "Wire the parser into the CLI", "Document the parser"];
const PLAN_MSG = (what: string) => `${what}: implemented and verified by running the parser tests, all green.`;
const refusedList = (texts: string[]) => parseRefusal([...texts].reverse().find(t => t.includes("Refused: this list disagrees"))!);
SCENARIOS.push({
	name: "plan",
	prompt: "[smoke:plan] Plan and do the parser work.",
	scripts: {
		"[smoke:plan]": [
			[{ tool: "todowrite", args: { todos: [{ content: PLAN[0], status: "in_progress" }, { content: PLAN[1], status: "pending" }, { content: PLAN[2], status: "pending" }] } }],
			[{ tool: "todowrite", args: { todos: [{ content: PLAN[0], status: "completed" }, { content: PLAN[1], status: "pending" }, { content: PLAN[2], status: "pending" }] } }],
			ctx => {
				const list = refusedList(ctx.texts);
				return [{ tool: "todowrite", args: { todos: list.map((t: any) => t.content === PLAN[0]
					? { ...t, status: "completed", message: PLAN_MSG("Parser written"), evidence: ["test:bun test parser"] }
					: t.content === PLAN[1] ? { ...t, status: "in_progress" } : t) } }];
			},
			[{ tool: "todowrite", args: { todos: [
				{ content: PLAN[0], status: "completed" },
				{ content: PLAN[1], status: "completed", message: PLAN_MSG("Parser wired into the CLI"), evidence: ["test:bun test cli"] },
				{ content: PLAN[2], status: "cancelled", reason: "The docs are generated elsewhere, nothing to write here." },
			] } }],
			["plan done"],
		],
	},
	async check(store) {
		const issues = await store.issues();
		const requests = store.requests().filter(r => r.agent === "[smoke:plan]");
		const sessionID = store.events().find(e => e.sessionID)?.sessionID;
		const byTitle = (title: string) => issues.find(i => i.title.includes(title));
		const [one, two, three] = PLAN.map(byTitle);
		const children = issues.filter(i => i.ref !== one?.ref && i.ref !== two?.ref && i.ref !== three?.ref);
		const parent = children.find(i => store.children(i.ref).length === 3);
		const kids = parent ? store.children(parent.ref) : [];
		const refusal = requests[2]?.results[1]?.text ?? "";
		let carried: any[] = [];
		try { carried = refusedList(requests[2]?.results.map(r => r.text) ?? []); } catch {}
		const hasTest = (i: Issue | undefined, command: string) => closeEvidence(i).some(e => e.type === "test" && e.command === command);
		const tool = requests[0]?.tools.includes("todowrite");
		return [
			{ name: "the lead's todowrite tool was offered with the plugin's schema", ok: !!tool && requests.every(r => r.tools.includes("todowrite")), detail: JSON.stringify(requests.map(r => r.tools)) },
			{ name: "the lead made all four calls and ended with text", ok: requests.length === 5, detail: `${requests.length} requests` },
			{ name: "the refusal reached the model carrying the current list", ok: refusal.includes("Refused") && carried.length === 3 && carried.every((t: any, n: number) => t.content === PLAN[n]) && carried[0].status === "in_progress", detail: refusal },
			{ name: "an automatic parent has the three items as children", ok: !!parent && !!one && !!two && !!three && [one, two, three].every(i => kids.includes(i!.ref)), detail: JSON.stringify(issues.map(i => [i.ref, i.title, i.status])) },
			{ name: "the parent is still open", ok: parent?.status === "open", detail: parent?.status },
			{ name: "item 1 closed done with its evidence", ok: one?.status === "closed" && closeEvent(one)?.reason === "done" && hasTest(one, "bun test parser"), detail: JSON.stringify(closeEvent(one)) },
			{ name: "item 2 closed done with its evidence", ok: two?.status === "closed" && closeEvent(two)?.reason === "done" && hasTest(two, "bun test cli"), detail: JSON.stringify(closeEvent(two)) },
			{ name: "item 3 closed wontfix", ok: three?.status === "closed" && closeEvent(three)?.reason === "wontfix", detail: JSON.stringify(closeEvent(three)) },
			{ name: "closes carry a transcript of agent opencode and the lead's session", ok: !!sessionID && [one, two].every(i => closeTranscript(i)?.agent === "opencode" && closeTranscript(i)?.session_id === sessionID), detail: JSON.stringify([sessionID, closeTranscript(one), closeTranscript(two)]) },
			{ name: "the refused call changed nothing", ok: closeCount(one) === 1 && closeCount(two) === 1 && closeCount(three) === 1 && String(closeEvent(one)?.message).includes("Parser written") && hasTest(one, "bun test parser"), detail: JSON.stringify([one, two, three].map(i => i?.events.map(e => e.type))) },
			{ name: "the plan section stays out of the system prompt once the history holds a todowrite result", ok: requests.every(r => !r.system.includes("Current plan:")), detail: JSON.stringify(requests.map(r => r.system.includes("Current plan:"))) },
		];
	},
});

const DELEGATE_PLAN = ["Build the parser", "Document the parser"];
const planOf = (items: string[]) => [{ tool: "todowrite", args: { todos: items.map((content, n) => ({ content, status: n ? "pending" : "in_progress" })) } }];
// OpenCode 2.4.2 runs every subagent in the background: the call returns at once and the child's report wakes the lead in a later
// request. 2.2.7 held the call until the child ended. `waits` is true while the lead's last message is the immediate return, so a
// lead that must act on the child's end ends its turn then, and acts on the next request (the wake) or, on 2.2.7, at once.
const waits = (texts: string[]) => (texts.at(-1) ?? "").includes("working in the background");
const woken = (texts: string[]) => (texts.at(-1) ?? "").includes("background-result");
const childOf = (texts: string[]) => texts.map(t => /ses_[A-Za-z0-9]+/.exec(t.slice(t.indexOf("sessionID")))?.[0] ?? /sessionID[^A-Za-z0-9]+(ses_[A-Za-z0-9]+)/.exec(t)?.[1]).find(Boolean);
function delegateChecks(store: Store, issues: Issue[], marker: string, report: string): Check[] {
	const one = issues.find(i => i.title.includes(DELEGATE_PLAN[0]));
	const two = issues.find(i => i.title.includes(DELEGATE_PLAN[1]));
	const child = store.requests().filter(r => r.agent === marker);
	const assignment = parseAssignment(child[0]?.system ?? "");
	const events = (i?: Issue) => i?.events.map(e => e.type) ?? [];
	return [
		{ name: "the delegate's system prompt carries the assignment naming item 1 and its teammate", ok: !!assignment && !!one && assignment.ref.endsWith(`#${one.ref}`), detail: JSON.stringify([assignment, one?.ref, child[0]?.system.slice(-600)]) },
		{ name: "the delegate ran a tool and ended with text", ok: child.length === 2 && child[0].tools.includes("read"), detail: `${child.length} child requests` },
		{ name: "item 1 was assigned to the delegate's teammate while it ran", ok: !!assignment && JSON.stringify(one?.events ?? []).includes(assignment.teammate), detail: JSON.stringify(one?.events) },
		{ name: "item 1 is open again and not owned by the delegate", ok: one?.status === "open" && !!assignment && one.metadata[META.teammate] !== assignment.teammate, detail: JSON.stringify([one?.status, one?.metadata]) },
		{ name: "item 1 carries needs-review", ok: labelled(one), detail: JSON.stringify(events(one)) },
		{ name: "the delegate's report is a comment on item 1", ok: commentsOn(one).some(c => c.includes(report)), detail: JSON.stringify(commentsOn(one)) },
		{ name: "item 2 was left alone", ok: two?.status === "open" && !commentsOn(two).length, detail: JSON.stringify([two?.status, events(two)]) },
	];
}
const delegateChild = (report: string): Turn[] => [
	[{ tool: "read", args: { path: "." } }],
	[report],
];
SCENARIOS.push({
	name: "delegate-foreground",
	prompt: "[smoke:fg-lead] Plan the parser work and hand the first item to a subagent.",
	scripts: {
		"[smoke:fg-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", prompt: `[smoke:fg-child] Work on "${DELEGATE_PLAN[0]}" and report back.` } }],
			["lead done"],
			["the report arrived"],
		],
		"[smoke:fg-child]": delegateChild("FG-REPORT parser built, not closed."),
	},
	async check(store) {
		const issues = await store.issues();
		const lead = store.requests().filter(r => r.agent === "[smoke:fg-lead]");
		return [
			{ name: "the lead planned, called subagent and ended with text", ok: lead.length >= 3, detail: `${lead.length} lead requests` },
			{ name: "the child's first message is the subagent preamble and the prompt", ok: store.requests().find(r => r.agent === "[smoke:fg-child]")?.users[0]?.startsWith(SUBAGENT_PREFIX) === true, detail: JSON.stringify(store.requests().find(r => r.agent === "[smoke:fg-child]")?.users) },
			...delegateChecks(store, issues, "[smoke:fg-child]", "FG-REPORT"),
		];
	},
});
SCENARIOS.push({
	name: "delegate-native",
	nativeHook: true,
	prompt: "[smoke:nt-lead] Plan the parser work and hand the first item to a subagent.",
	scripts: {
		"[smoke:nt-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", prompt: `[smoke:nt-child] Work on "${DELEGATE_PLAN[0]}" and report back.` } }],
			["lead done"],
			["the report arrived"],
		],
		"[smoke:nt-child]": delegateChild("NT-REPORT parser built, not closed."),
	},
	async check(store) {
		const lead = store.requests().filter(r => r.agent === "[smoke:nt-lead]");
		const child = store.requests().filter(r => r.agent === "[smoke:nt-child]");
		return [
			{ name: "Kata's hook gave the lead its contract", ok: lead[0]?.system.includes("<kata_contract>") === true, detail: lead[0]?.system.slice(0, 600) },
			{ name: "the child's system prompt carries neither Kata's contract nor its inbox", ok: child.length > 0 && child.every(r => !r.system.includes("<kata_contract>") && !r.system.includes("<kata_inbox>")), detail: child[0]?.system.slice(0, 600) },
			{ name: "the child still carries its assignment", ok: !!parseAssignment(child[0]?.system ?? ""), detail: child[0]?.system.slice(-600) },
		];
	},
});
SCENARIOS.push({
	name: "delegate-plugin-contract",
	options: { contract: true },
	refTitle: "Smoke lead attended by the plugin",
	prompt: "[smoke:pc-lead] Plan the parser work and hand the first item to a subagent.",
	scripts: {
		"[smoke:pc-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", prompt: `[smoke:pc-child] Work on "${DELEGATE_PLAN[0]}" and report back.` } }],
			["lead done"],
			["the report arrived"],
		],
		"[smoke:pc-child]": delegateChild("PC-REPORT parser built, not closed."),
	},
	async check(store, ref) {
		const lead = store.requests().filter(r => r.agent === "[smoke:pc-lead]");
		const child = store.requests().filter(r => r.agent === "[smoke:pc-child]");
		const attended = (await store.issues()).find(i => i.ref === ref);
		return [
			{ name: "with no Kata hook, the plugin gave every lead request the contract", ok: lead.length > 0 && lead.every(r => r.system.includes("<kata_contract>")), detail: lead[0]?.system.slice(0, 600) },
			{ name: "the child's system prompt carries neither the contract nor the lead's inbox", ok: child.length > 0 && child.every(r => !r.system.includes("<kata_contract>") && !r.system.includes("<kata_inbox>")), detail: child[0]?.system.slice(0, 600) },
			{ name: "the plugin started KATA_REF's attention, and nothing ended it", ok: attended?.metadata["work.attention"] === "ok", detail: JSON.stringify(attended?.metadata) },
		];
	},
});
SCENARIOS.push({
	name: "delegate-background",
	prompt: "[smoke:bg-lead] Plan the parser work and start the first item in the background.",
	scripts: {
		"[smoke:bg-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", background: true, prompt: `[smoke:bg-child] Work on "${DELEGATE_PLAN[0]}" and report back.` } }],
			["started it in the background"],
		],
		"[smoke:bg-child]": delegateChild("BG-REPORT parser built, not closed."),
	},
	async check(store) {
		const issues = await store.issues();
		const lead = store.requests().filter(r => r.agent === "[smoke:bg-lead]");
		return [
			{ name: "the lead planned, called subagent and ended with text", ok: lead.length >= 3, detail: `${lead.length} lead requests` },
			{ name: "the call returned at once, the child still running", ok: (lead[2]?.results.at(-1)?.text ?? "").includes("in the background"), detail: lead[2]?.results.at(-1)?.text },
			...delegateChecks(store, issues, "[smoke:bg-child]", "BG-REPORT"),
		];
	},
});
// Two calls in one turn with one prompt: only the title OpenCode gives each child session, its call's description, says which
// child is which call's. The n-th result names the child of the n-th call.
const twin = (description: string): SmokeBlock => ({ tool: "subagent", args: { agent: "general", description, background: true, prompt: "[smoke:tw-child] Look at your assigned item and report back." } });
SCENARIOS.push({
	name: "delegate-same-prompt",
	prompt: "[smoke:tw-lead] Plan the parser work and start both items in the background.",
	scripts: {
		"[smoke:tw-lead]": [
			planOf(DELEGATE_PLAN),
			DELEGATE_PLAN.map(twin),
			["started both in the background"],
		],
		"[smoke:tw-child]": delegateChild("TW-REPORT looked at it, not closed."),
	},
	async check(store) {
		const issues = await store.issues();
		const results = store.requests().filter(r => r.agent === "[smoke:tw-lead]").map(r => r.results.filter(result => result.tool === "subagent")).find(found => found.length === 2) ?? [];
		const sessions = results.map(result => childOf([result.text]));
		return [
			{ name: "both calls of the turn returned a child session", ok: !!sessions[0] && !!sessions[1] && sessions[0] !== sessions[1], detail: JSON.stringify(results) },
			...DELEGATE_PLAN.flatMap((title, n) => {
				const item = issues.find(i => i.title.includes(title));
				return [
					{ name: `the child of the call described "${title}" worked that item`, ok: !!sessions[n] && JSON.stringify(item?.events ?? []).includes(sessions[n]!), detail: JSON.stringify([sessions, item?.events]) },
					{ name: `a report is a comment on "${title}"`, ok: commentsOn(item).some(c => c.includes("TW-REPORT")), detail: JSON.stringify(commentsOn(item)) },
				];
			}),
		];
	},
});
// The lead's turns after a subagent call, for an action that needs the child's end: on 2.4.2 the lead says `wait` and acts on the wake;
// on 2.2.7 it acts at once. The last turn ends the lead.
const afterChildEnds = (wait: string, act: (texts: string[]) => SmokeBlock[]): Turn[] => [
	ctx => waits(ctx.texts) ? [wait] : act(ctx.texts),
	ctx => woken(ctx.texts) ? act(ctx.texts) : ["lead done"],
	["lead done"],
];
const followUp = (texts: string[]): SmokeBlock[] => [{ tool: "subagent", args: { agent: "general", description: "Build parser", sessionID: childOf(texts), prompt: "[smoke:fu-more] Also add a changelog line." } }];
SCENARIOS.push({
	name: "delegate-followup",
	prompt: "[smoke:fu-lead] Plan the parser work, hand the first item to a subagent, then send it a follow-up.",
	scripts: {
		"[smoke:fu-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", prompt: `[smoke:fu-child] Work on "${DELEGATE_PLAN[0]}" and report back.` } }],
			// The follow-up goes out once the first run has ended: on 2.4.2 the lead waits for the wake, a follow-up to a running child joins its run.
			...afterChildEnds("waiting for the first report", followUp),
		],
		"[smoke:fu-child]": [
			[{ tool: "read", args: { path: "." } }],
			["FU-FIRST parser built, not closed."],
			// The follow-up also runs a tool: a woken delegate that ran none is rolled back and posts no report.
			[{ tool: "read", args: { path: "." } }],
			["FU-SECOND changelog line added."],
		],
	},
	async check(store) {
		const issues = await store.issues();
		const lead = store.requests().filter(r => r.agent === "[smoke:fu-lead]");
		const one = issues.find(i => i.title.includes(DELEGATE_PLAN[0]));
		const comments = commentsOn(one);
		const parents = issues.filter(i => store.children(i.ref).length > 0);
		return [
			{ name: "the lead made all calls and ended with text", ok: lead.length >= 4, detail: `${lead.length} lead requests` },
			{ name: "the lead named the child's session in the follow-up", ok: !!childOf(lead[2]?.results.map(r => r.text) ?? []) && lead.some(r => r.results.some(({ text: t }) => t.includes("working in the background") || t.includes("FU-FIRST"))), detail: JSON.stringify(lead[2]?.results.map(r => r.text)) },
			{ name: "the plan's two items and their parent are the only issues", ok: issues.length === 3 && parents.length === 1, detail: JSON.stringify(issues.map(i => [i.ref, i.title, i.status])) },
			{ name: "the first report landed on item 1", ok: comments.some(c => c.includes("FU-FIRST")), detail: JSON.stringify(comments) },
			{ name: "the follow-up's report landed on the same issue", ok: comments.some(c => c.includes("FU-SECOND")), detail: JSON.stringify(comments) },
			{ name: "item 1 is open with needs-review and back with the lead", ok: one?.status === "open" && labelled(one), detail: JSON.stringify([one?.status, one?.metadata]) },
		];
	},
});
// The child runs the commands its assignment hands it, through the `shell` tool: plain `kata` stands for the quoted executable.
const ASSIGNED = /Run Kata as: ('kata' --workspace .*? --teammate '[^']*') <command>[^\n]*\n.*?: comment ('[^']*') --body-stdin /s;
const assigned = (ctx: { system: string }) => {
	const m = ASSIGNED.exec(ctx.system);
	return { prefix: m ? m[1].replace(/^'kata'/, "kata") : "kata", ref: m?.[2] ?? "''" };
};
const DC_MESSAGE = "Parser built and verified by running the parser tests, all green.";
const resendPlan: SmokeBlock[] = [{ tool: "todowrite", args: { todos: [{ content: DELEGATE_PLAN[0], status: "completed" }, { content: DELEGATE_PLAN[1], status: "in_progress" }] } }];
SCENARIOS.push({
	name: "delegate-close",
	prompt: "[smoke:dc-lead] Plan the parser work, hand the first item to a subagent, then settle the plan.",
	scripts: {
		"[smoke:dc-lead]": [
			planOf(DELEGATE_PLAN),
			[{ tool: "subagent", args: { agent: "general", description: "Build parser", prompt: `[smoke:dc-child] Work on "${DELEGATE_PLAN[0]}", close it and report back.` } }],
			// Kata closed item 1 already: completed without message or evidence must be accepted.
			// On 2.4.2 the lead waits for the child's end first: the call returned at once, the close is not in yet.
			...afterChildEnds("waiting for the close", () => resendPlan),
		],
		"[smoke:dc-child]": [
			ctx => [{ tool: "shell", args: { command: `${assigned(ctx).prefix} --as someone comment ${assigned(ctx).ref} --body-stdin <<'EOF'\nDC-AS impersonated\nEOF`, description: "Comment as someone else" } }],
			ctx => [{ tool: "shell", args: { command: `${assigned(ctx).prefix} comment ${assigned(ctx).ref} --body-stdin <<'EOF'\nDC-REPORT parser built and tested.\nEOF`, description: "Comment on the issue" } }],
			ctx => [{ tool: "shell", args: { command: `${assigned(ctx).prefix} close ${assigned(ctx).ref} --done --message '${DC_MESSAGE}' --evidence 'test:bun test parser'`, description: "Close the issue" } }],
			["DC-DONE parser built and closed."],
		],
	},
	async check(store) {
		const issues = await store.issues();
		const requests = store.requests();
		const lead = requests.filter(r => r.agent === "[smoke:dc-lead]");
		const child = requests.filter(r => r.agent === "[smoke:dc-child]");
		const one = issues.find(i => i.title.includes(DELEGATE_PLAN[0]));
		const two = issues.find(i => i.title.includes(DELEGATE_PLAN[1]));
		const assignment = parseAssignment(child[0]?.system ?? "");
		const leadSession = store.events().find(e => e.sessionID)?.sessionID;
		const childSession = childOf(lead[2]?.results.map(r => r.text) ?? []);
		const closed = closeEvent(one);
		const all = JSON.stringify(issues.map(i => i.events));
		const resend = [...lead].reverse().find(r => r.roles.at(-1) === "tool")?.results.at(-1)?.text ?? "";
		const asResult = child[1]?.results[0]?.text ?? "";
		return [
			{ name: "the scripted delegate could read its assignment (ASSIGNED still fits the wording)", ok: ASSIGNED.test(child[0]?.system ?? ""), detail: child[0] ? child[0].system.slice(Math.max(0, child[0].system.indexOf("You are subagent"))).slice(0, 600) : "no delegate request" },
			{ name: "the lead made all calls and the delegate ran three shell calls and ended with text", ok: lead.length >= 4 && child.length === 4 && child[0].tools.includes("shell"), detail: `${lead.length} lead, ${child.length} child requests, ${JSON.stringify(child[0]?.tools)}` },
			{ name: "the --as call ended as an error and ran nothing", ok: /--as is not permitted/.test(asResult) && !all.includes("DC-AS"), detail: asResult },
			{ name: "item 1 closed done with the delegate's message and evidence", ok: one?.status === "closed" && closed?.reason === "done" && String(closed?.message).includes(DC_MESSAGE) && closeEvidence(one).some(e => e.type === "test" && e.command === "bun test parser"), detail: JSON.stringify(closed) },
			{ name: "the close carries agent opencode and the child's session, not the lead's", ok: !!childSession && childSession !== leadSession && closeTranscript(one)?.agent === "opencode" && closeTranscript(one)?.session_id === childSession, detail: JSON.stringify([leadSession, childSession, closeTranscript(one)]) },
			{ name: "the close and the comment are the delegate's teammate's", ok: !!assignment && JSON.stringify([...eventsOf(one, "issue.closed"), ...eventsOf(one, "issue.commented")]).includes(assignment.teammate) && !!one?.events.some(e => e.type === "issue.commented" && String(e.payload?.body).includes("DC-REPORT")), detail: JSON.stringify([assignment, one?.events]) },
			{ name: "the lead's resend with item 1 completed and no fields was accepted", ok: resend !== "" && !resend.includes("Refused"), detail: resend },
			{ name: "item 2 is in progress", ok: two?.status === "open" && two.metadata[META.status] === "in_progress", detail: JSON.stringify([two?.status, two?.owner, two?.metadata]) },
			{ name: "item 1 has no needs-review", ok: !labelled(one), detail: JSON.stringify(one?.events.map(e => e.type)) },
		];
	},
});

// OpenCode's compaction asks the model for a summary in a fixed template and replaces the history with it. The lead's first user
// message is then the summary checkpoint, so the agent after the compaction is keyed by that checkpoint, not by the prompt marker.
const SUMMARY = ["Objective", "Requirements", "Decisions", "Work State", "Next Move", "Relevant Files", "Important Context"].map(h => `## ${h}\n- (none)`).join("\n");
const CHECKPOINT = "<conversation-checkpoint>";
SCENARIOS.push({
	name: "compaction",
	prompt: "[smoke:compact] Plan the parser work.",
	laterSteps: [{ prompt: "Carry on.", compactFirst: true }],
	scripts: {
		"[smoke:compact]": [
			[{ tool: "todowrite", args: { todos: PLAN.slice(0, 2).map((content, n) => ({ content, status: n ? "pending" : "in_progress" })) } }],
			["planned"],
			[SUMMARY],
		],
		// A todowrite OpenCode rejects for invalid input (an error result, not a plan) leaves the window without a plan too.
		[CHECKPOINT]: [
			[{ tool: "todowrite", args: { todos: "not a list" } }],
			["done for now"],
		],
	},
	async check(store) {
		const all = store.requests();
		const lead = all.filter(r => r.agent === "[smoke:compact]");
		const after = all.filter(r => r.agent === CHECKPOINT);
		const plan = (r: Request | undefined) => r?.system.includes("Current plan:") ?? false;
		const summarising = lead.find(r => r.users.at(-1)?.includes("You MUST summarize the conversation above"));
		return [
			{ name: "the lead planned with todowrite and the history held that result", ok: lead.length >= 3 && lead[1]!.results.some(r => r.tool === "todowrite" && !r.error && r.text.startsWith("Kata parent")), detail: JSON.stringify(lead.map(r => r.roles)) },
			{ name: "OpenCode asked for a summary of the history", ok: !!summarising && summarising.results.some(r => r.tool === "todowrite" && !r.error && r.text.startsWith("Kata parent")), detail: JSON.stringify(lead.map(r => r.users.at(-1)?.slice(0, 60))) },
			{ name: "no request before the compaction carried the plan section", ok: lead.every(r => !plan(r)), detail: JSON.stringify(lead.map(plan)) },
			{ name: "the first request after the compaction held the summary and no todowrite result", ok: after.length >= 1 && after[0]!.results.length === 0 && after[0]!.users[0]!.includes(SUMMARY.slice(0, 40)), detail: JSON.stringify(after.map(r => [r.roles, r.results])) },
			{ name: "the first request after the compaction carried the plan section", ok: plan(after[0]), detail: after[0]?.system.slice(-400) },
			{ name: "a request whose window holds only a todowrite error still carried the plan section", ok: after.length >= 2 && after[1]!.results.length === 1 && after[1]!.results[0]!.tool === "todowrite" && after[1]!.results[0]!.error && plan(after[1]), detail: JSON.stringify(after.map(r => [plan(r), r.results])) },
		];
	},
});

const SHARED = "shared-server";
const root = path.resolve(import.meta.dirname, "..");
const pluginDir = path.join(root, "plugins/opencode");

const PROJECT = "opencode-smoke";
const TIMEOUT_MS = 120_000;
const base = cleanEnv(FOREIGN_AGENT_ENV);
const tmp = scratchRoot("opencode-kata-smoke-");

const openCodeSandbox = (name: string, extra: NodeJS.ProcessEnv = {}) => sandbox(path.join(tmp, name), { env: base, isolatedHome: true, extra: { ...extra, PWD: path.join(tmp, name, "repo") } });

function writeConfig(work: string, providerUrl: string, options: Record<string, unknown> = {}) {
	const config = {
		// The folder itself is the plugin (package.json `exports`); a file path is refused with "configured plugin path must be a directory".
		plugins: [{ package: pluginDir, options }],
		providers: { [PROVIDER]: { package: "@opencode/ai/providers/openai-compatible", name: "Kata smoke", settings: { baseURL: providerUrl, apiKey: "unused" }, models: { [MODEL]: { name: "Scripted" } } } },
	};
	writeFileSync(path.join(work, "opencode.json"), JSON.stringify(config, null, 2));
}

async function opencodeRun(env: NodeJS.ProcessEnv, cwd: string, mode: string[], prompt: string) {
	const { code, output } = await runToEnd("opencode", ["run", ...mode, "--auto", "--archived", "--format", "json", "-m", `${PROVIDER}/${MODEL}`, prompt], { env, cwd, timeout: TIMEOUT_MS });
	const events = output.split("\n").filter(l => l.startsWith("{")).flatMap(l => { try { return [JSON.parse(l)]; } catch { return []; } });
	return { code, output, events };
}

async function run(scenario: PlainScenario) {
	console.log(`\n# scenario ${scenario.name}`);
	const { work, env } = openCodeSandbox(scenario.name);
	const provider = await startProvider(scenario.scripts);
	const stopProvider = defer(provider.stop);
	const project = kataProject(env, work, PROJECT);
	try {
		project.init();
		writeConfig(work, provider.url, scenario.options);
		const ref = scenario.refTitle ? project.create(scenario.refTitle) : undefined;
		if (ref) env.KATA_REF = `${PROJECT}#${ref}`;
		if (scenario.nativeHook) {
			const installed = spawnSync("kata", ["agent-hook", "install", "opencode"], { env, cwd: work, encoding: "utf8" });
			report("Kata's OpenCode hook installed", installed.status === 0, `exit ${installed.status}\n${installed.stdout}${installed.stderr}`);
		}
		const { code, output, events } = await opencodeRun(env, work, ["--standalone"], scenario.prompt);
		report("opencode exited cleanly", code === 0, `exit ${code}\n${lastLines(output)}`);
		const steps = scenario.laterSteps ?? [];
		const sessionID = events.find(e => e.sessionID)?.sessionID;
		if (steps.length) report("the first run printed a session id", !!sessionID, lastLines(output));
		if (sessionID) for (const step of steps) {
			if (step.compactFirst) {
				const queued = await runToEnd("opencode", ["api", "--standalone", "session.compact", "--param", `sessionID=${sessionID}`, "-d", "{}"], { env, cwd: work, timeout: TIMEOUT_MS });
				report("the compaction was queued", queued.code === 0, `exit ${queued.code}\n${lastLines(queued.output)}`);
			}
			const next = await opencodeRun(env, work, ["--standalone", "--session", sessionID], step.prompt);
			report("the later prompt ended cleanly", next.code === 0, `exit ${next.code}\n${lastLines(next.output)}`);
			events.push(...next.events);
		}
		report("the provider saw a request", provider.requests.length > 0, "no model request reached the scripted provider");
		const store: Store = { requests: () => provider.requests, events: () => events, children: project.children, issues: project.issues };
		await reportChecks(() => scenario.check?.(store, ref) ?? []);
	} finally {
		project.stopDaemon();
		stopProvider();
	}
}

const SHARED_PROJECT = "opencode-smoke-default";
const sharedPlan = (tag: string) => [`${tag} one`, `${tag} two`];
const sharedLead = (tag: string): Turn[] => {
	const [one, two] = sharedPlan(tag);
	return [
		[{ tool: "todowrite", args: { todos: [{ content: one, status: "in_progress" }, { content: two, status: "pending" }] } }],
		[{ tool: "todowrite", args: { todos: [{ content: one, status: "completed", message: `${one}: implemented and verified by running its tests, all green.`, evidence: [`test:bun test ${tag}`] }, { content: two, status: "in_progress" }] } }],
		[{ tool: "todowrite", args: { todos: [{ content: one, status: "completed" }, { content: two, status: "completed", message: `${two}: implemented and verified by running its tests, all green.`, evidence: [`test:bun test ${tag} two`] }] } }],
		[`${tag} done`],
	];
};
const freePort = () => new Promise<number>(resolve => {
	const probe = createServer().listen(0, "127.0.0.1", () => {
		const { port } = probe.address() as AddressInfo;
		probe.close(() => resolve(port));
	});
});

/**
 * The TUI's `/kata:status` asks the server plugin over RPC (plugins/opencode/src/tui-rpc.ts). Route, Basic login (user `opencode`, the
 * server's password) and `{ input }` / `{ output }` bodies as OpenCode 2.4.5 serves them; a location is always named.
 */
async function rpcOf(url: string, directory: string, password: string, method: string, input: object): Promise<{ output?: { text?: string }; type?: string; message?: string }> {
	const response = await fetch(`${url}/api/rpc/kata/${method}?${new URLSearchParams({ "location[directory]": directory })}`, {
		method: "POST",
		headers: { "content-type": "application/json", authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}` },
		body: JSON.stringify({ input }),
	});
	return response.json() as Promise<{ output?: { text?: string }; type?: string; message?: string }>;
}

/** Two concurrent leads on one `opencode serve`; the project comes from the plugin option alone (no KATA_DEFAULT_PROJECT anywhere). */
async function runShared() {
	console.log(`\n# scenario ${SHARED}`);
	// `opencode serve` insists on a password, and its clients must present the same one.
	const { dir, work, env } = openCodeSandbox(SHARED, { OPENCODE_PASSWORD: "smoke-password" });
	const projectDir = path.join(dir, "project");
	mkdirSync(projectDir);
	const tags = ["alpha", "bravo"];
	const provider = await startProvider(Object.fromEntries(tags.map(t => [`[smoke:${t}]`, sharedLead(t)])));
	const stopProvider = defer(provider.stop);
	const project = kataProject(env, projectDir, SHARED_PROJECT);
	let stopServer = () => {};
	try {
		project.init();
		// The lead's folder has no Kata project, so only the plugin option can route its plans.
		spawnSync("git", ["init", "-q", "."], { cwd: work });
		writeConfig(work, provider.url, { defaultProject: SHARED_PROJECT });

		const port = await freePort(), url = `http://127.0.0.1:${port}`;
		// Started before any lead, so a teardown kills the leads first.
		const server = startChild("opencode", ["serve", "--hostname", "127.0.0.1", "--port", String(port)], { env, cwd: work });
		stopServer = () => void server.proc.kill("SIGKILL");
		const up = () => waitFor(() => fetch(url).then(() => true, () => false), 30_000, 200);
		report("opencode serve is reachable", await up(), lastLines(server.output.text, 10));

		const runs = await Promise.all(tags.map(tag => opencodeRun(env, work, ["--server", url], `[smoke:${tag}] Plan and do the ${tag} work.`)));
		runs.forEach((r, n) => report(`lead ${tags[n]} exited cleanly`, r.code === 0, `exit ${r.code}\n${lastLines(r.output)}`));
		const sessions = runs.map(r => r.events.find(x => x.sessionID)?.sessionID as string | undefined);
		const status = await rpcOf(url, work, "smoke-password", "status", { sessionID: sessions[0] }).catch((error): Awaited<ReturnType<typeof rpcOf>> => ({ message: String(error) }));

		const issues = await project.issues();
		const byTitle = (t: string) => issues.find(i => i.title.includes(t));
		const parents = issues.filter(i => project.children(i.ref).length);
		const checks: Check[] = [
			{ name: "the two leads have distinct sessions", ok: !!sessions[0] && !!sessions[1] && sessions[0] !== sessions[1], detail: JSON.stringify(sessions) },
			{ name: "the TUI's status RPC answers for the first lead", ok: (status.output?.text ?? "").startsWith("workspace "), detail: JSON.stringify(status) },
			{ name: "every plan item landed in the defaultProject project", ok: tags.every(t => sharedPlan(t).every(c => byTitle(c))), detail: JSON.stringify(issues.map(i => [i.ref, i.title])) },
			{ name: "exactly two automatic parents exist", ok: parents.length === 2, detail: JSON.stringify(parents.map(p => [p.ref, p.title])) },
		];
		// Each `children` call runs `kata show`, so find every lead's parent once.
		const parentOf = tags.map(t => parents.find(p => project.children(p.ref).includes(byTitle(sharedPlan(t)[0])?.ref ?? "")));
		tags.forEach((tag, n) => {
			const items = sharedPlan(tag).map(byTitle);
			const parent = parentOf[n];
			const kids = parent ? project.children(parent.ref) : [];
			checks.push(
				{ name: `${tag}: its parent has exactly its own two items`, ok: !!parent && kids.length === 2 && items.every(i => !!i && kids.includes(i.ref)), detail: JSON.stringify([parent?.ref, kids, items.map(i => i?.ref)]) },
				{ name: `${tag}: both items closed done under its own session id`, ok: items.every(i => i?.status === "closed" && closeEvent(i)?.reason === "done" && closeTranscript(i)?.agent === "opencode" && closeTranscript(i)?.session_id === sessions[n]), detail: JSON.stringify(items.map(i => [i?.status, closeTranscript(i)])) },
			);
		});
		const [a, b] = parentOf;
		checks.push({ name: "the two leads have different parents", ok: !!a && !!b && a.ref !== b.ref, detail: JSON.stringify([a?.ref, b?.ref]) });
		await reportChecks(() => checks);
	} finally {
		stopServer();
		project.stopDaemon();
		stopProvider();
	}
}

SCENARIOS.push({ name: SHARED, run: runShared });
// A mistyped `--scenario` ends here, before runSmoke starts a scratch daemon.
const picked = pickScenarios(SCENARIOS);
await runSmoke(async () => {
	for (const scenario of picked) await attempt(() => "run" in scenario ? scenario.run() : run(scenario));
});
