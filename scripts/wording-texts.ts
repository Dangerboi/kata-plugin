// The text the plugins send agents, built from each host's committed copy of the core (the files a release publishes) with fixed
// fixtures. `measure-wording.ts` weighs it by a fixed session; `required-rules.ts` checks that the rules an agent needs are in it.

import type { HostId } from "../core/settings";
import type { Plan, Task } from "../core/model";
import type { ToolWording } from "../core/wording";
import type { Status } from "../core/status";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { HOST_IDS, PLUGINS } from "./plugins";

export type Host = HostId;

const load = <T>(host: Host, file: string): Promise<T> => import(`../plugins/${PLUGINS[host].folder}/${file}`);
type Copy = { tool: typeof import("../core/todo-tool"); wording: typeof import("../core/wording"); delegate: typeof import("../core/delegate-context") };
const copies = Object.fromEntries(await Promise.all(HOST_IDS.map(async host => [host, {
	tool: await load(host, "core/todo-tool"), wording: await load(host, "core/wording"), delegate: await load(host, "core/delegate-context"),
}]))) as Record<Host, Copy>;
const { planMessage } = await load<typeof import("../plugins/oh-my-pi/src/prompt-replay")>("omp", "src/prompt-replay");
const { DESCRIPTION: OC_DESCRIPTION, SCHEMA: OC_SCHEMA } = await load<typeof import("../plugins/opencode/src/todowrite")>("opencode", "src/todowrite");

// A host with a `src/host-wording.ts` words its own tool there; omp's native tool is worded in the core, and a host with neither uses the core's `TODO_WORDING`.
const ownWording = (host: Host) => existsSync(fileURLToPath(new URL(`../plugins/${PLUGINS[host].folder}/src/host-wording.ts`, import.meta.url)));
const wordings = Object.fromEntries(await Promise.all(HOST_IDS.map(async host => [host,
	ownWording(host) ? (await load<{ WORDING: ToolWording }>(host, "src/host-wording")).WORDING : host === "omp" ? copies.omp.wording.NATIVE_WORDING : copies[host].wording.TODO_WORDING,
]))) as Record<Host, ToolWording>;
const toolWording = (host: Host) => wordings[host];

const PROJECT = "demo";
const ref = (id: string) => `${PROJECT}#${id}`;
const PARENT = ref("k3x9");
export const DELEGATES = ["Fixer", "Tester", "Writer"] as const;
const TICKET = ref("m9n0");
const ITEMS: Omit<Task, "status">[] = [
	{ ref: ref("a1b2"), phase: "Investigate", content: "Read the config loader" },
	{ ref: ref("c3d4"), phase: "Investigate", content: "Reproduce the timeout" },
	{ ref: ref("e5f6"), phase: "Fix", content: "Patch the retry loop", delegated: true },
	{ ref: ref("g7h8"), phase: "Fix", content: `${TICKET}: Add a regression test`, ticket: TICKET },
	{ ref: ref("p1q2"), phase: "Fix", content: "Update the changelog" },
];

export function plan(statuses: Status[], blocker?: string): Plan {
	return {
		parent: PARENT,
		workspace: "/home/user/project",
		tasks: ITEMS.map((item, i) => ({ ...item, status: statuses[i], ...(blocker && statuses[i] === "blocked" ? { blocker } : {}) })),
	};
}

const isDelegated = (t: Task) => !!t.delegated && t.status !== "completed" && t.status !== "abandoned";

const delegation = (host: Host) => (t: Task) => t.delegated && t.status !== "completed" && t.status !== "abandoned" ? copies[host].wording.delegatedMark(DELEGATES[0]) : "";

const adviceOf = (host: Host) => ({ ...copies[host].wording.TODO_ADVICE, ...toolWording(host).advice });

export const todoResult = (host: Exclude<Host, "antigravity" | "hermes">, p: Plan) => copies[host].wording.render(p, toolWording(host), delegation(host), isDelegated);

// The plan section a prompt carries after a compaction; omp sends its plan as a hidden message.
export const planSection = (host: Host, p: Plan) =>
	host === "omp" ? planMessage(copies.omp.wording.nativePlanText(p, toolWording(host), delegation(host), isDelegated)) : host === "codex" || host === "antigravity" || host === "hermes" ? copies[host].wording.nativePlanText(p, toolWording(host), delegation(host), isDelegated) : copies[host].wording.todoSectionText(p, toolWording(host), delegation(host), isDelegated);

// The end-of-turn reminder: plain on Claude Code (its transcript escapes markup), tagged on pi.
export const reminder = (host: "claude" | "pi" | "codex" | "dsh" | "antigravity" | "hermes", p: Plan, count: number) =>
	copies[host].wording.reminderText(p.parent, count, p.tasks.filter(t => (t.status === "pending" || t.status === "in_progress") && !t.delegated), host === "claude", adviceOf(host));

// The todo tool's description and schema, as the host lists the tool. omp lists its own tool and carries the rules in its prompt instead.
// dsh's `todo_write` is dsh's own: the plugin adds no tool, only the rules its system-prompt section carries (`dshRules`).
export function toolText(host: Exclude<Host, "omp" | "codex" | "dsh" | "antigravity" | "hermes">): string {
	if (host === "opencode") return `${OC_DESCRIPTION}\n${JSON.stringify(OC_SCHEMA)}`;
	return `${copies[host].wording.DESCRIPTION}\n${JSON.stringify(copies[host].tool.TODO_SCHEMA)}`;
}

export const ompRules = (lead: boolean) => toolWording("omp").todoRules(lead);
export const codexRules = (lead: boolean) => toolWording("codex").todoRules(lead);
export const dshRules = (lead: boolean) => toolWording("dsh").todoRules(lead);
export const antigravityRules = () => toolWording("antigravity").todoRules(true);
export const hermesRules = () => toolWording("hermes").todoRules(true);

export const binding = (host: Host, name: string) =>
	copies[host].delegate.delegateContext("kata", name, ITEMS[2].ref, `${name.toLowerCase()}-teammate`, { parent: PARENT, workspace: "/home/user/project" });
export const untracked = (host: Host, name: string, parent?: string) => copies[host].delegate.untrackedDelegateContext(name, "kata", `${name.toLowerCase()}-teammate`, parent ? { parent } : {});

export function notices(host: Host): string[] {
	const w = copies[host].wording;
	const line = (n: Parameters<typeof w.todoNoticeLine>[0]) => w.todoNoticeLine(n, adviceOf(host));
	const named = { ref: ITEMS[1].ref, content: ITEMS[1].content };
	const ticket = { ref: TICKET, content: ITEMS[3].content };
	return [
		...DELEGATES.map((name, i) => line({ kind: "finding", name, ref: ITEMS[2].ref, handle: `${ITEMS[2].ref}:c${i + 1}`, outcome: "completed" })),
		line({ kind: "auto-parent", ref: PARENT, closed: false }),
		line({ kind: "auto-parent", ref: PARENT, closed: true }),
		line({ kind: "closed", ...named }),
		line({ kind: "ticket-open", ...ticket }),
		line({ kind: "ticket-done", ...ticket }),
		line({ kind: "ticket-done", ...ticket, by: DELEGATES[1] }),
		line({ kind: "ticket-leave", ...ticket }),
		line({ kind: "closing", ...named, ticket: false }),
		line({ kind: "waiting", ...named, ticket: false }),
		line({ kind: "delayed", ...named }),
		line({ kind: "failed", ...named, ticket: false, reason: "Kata refused the close" }),
		line({ kind: "unresolved", ...ticket, why: "missing" }),
		line({ kind: "unresolved", ...ticket, why: "closed", successor: { ref: PARENT, reason: "duplicate", open: true } }),
		line({ kind: "parent-unowned", ref: PARENT, claim: toolWording(host).feedsClaims }),
		line({ kind: "parent-open", ref: PARENT }),
		line({ kind: "delegate-failed", name: DELEGATES[2], reason: "the model refused the task" }),
		line({ kind: "untracked", name: DELEGATES[2], title: ITEMS[4].content, ref: ITEMS[4].ref, now: true }),
		// The lead's line for a spawn that marks the plan parent: one wording for every host, so it is measured once.
		...(host === "claude" ? [
			line({ kind: "untracked", name: DELEGATES[2], parent: { ref: PARENT, auto: true } }),
		] : []),
		line({ kind: "claim", ref: ref("z9y8"), parent: PARENT, why: "kept" }),
		w.lookalikeLine({ ref: ITEMS[4].ref, content: ITEMS[4].content }, [{ ref: ref("x7w6"), title: "Changelog for the retry fix", status: "open" }]),
		w.WONTFIX_OPTION,
		...(host === "omp" ? [w.REFS_PENDING] : []),
	];
}

export function ruleTexts(): Record<string, string> {
	const p = plan(["completed", "in_progress", "in_progress", "pending", "pending"]);
	return {
		"todo (claude)": toolText("claude"),
		"todo (pi)": toolText("pi"),
		"todowrite (opencode)": toolText("opencode"),
		"omp lead rules": ompRules(true),
		"omp delegate rules": ompRules(false),
		"codex lead rules": codexRules(true),
		"dsh lead rules": dshRules(true),
		"dsh delegate rules": dshRules(false),
		"antigravity lead rules": antigravityRules(),
		"hermes lead rules": hermesRules(),
		...Object.fromEntries(HOST_IDS.map(host => [`binding (${host})`, binding(host, DELEGATES[0])])),
		...Object.fromEntries(HOST_IDS.map(host => [`untracked (${host})`, untracked(host, DELEGATES[2])])),
		...Object.fromEntries(HOST_IDS.map(host => [`untracked parent (${host})`, untracked(host, DELEGATES[2], PARENT)])),
		"reminder (claude)": reminder("claude", p, 1),
		"reminder (pi)": reminder("pi", p, 1),
		"reminder (dsh)": reminder("dsh", p, 1),
		"reminder (codex)": reminder("codex", p, 1),
		"reminder (antigravity)": reminder("antigravity", p, 1),
		"reminder (hermes)": reminder("hermes", p, 1),
	};
}
