// The text the plugins send agents, built from each host's committed copy of the core (the files a release publishes) with fixed
// fixtures. `measure-wording.ts` weighs it by a fixed session; `required-rules.ts` checks that the rules an agent needs are in it.

import * as cc from "../plugins/claude-code/core/kata-core";
import * as ccWording from "../plugins/claude-code/core/wording";
import * as ccDelegate from "../plugins/claude-code/core/delegate-context";
import * as pi from "../plugins/pi/core/kata-core";
import * as piWording from "../plugins/pi/core/wording";
import * as piDelegate from "../plugins/pi/core/delegate-context";
import * as omp from "../plugins/oh-my-pi/core/kata-core";
import * as ompWording from "../plugins/oh-my-pi/core/wording";
import * as ompDelegate from "../plugins/oh-my-pi/core/delegate-context";
import { planMessage } from "../plugins/oh-my-pi/src/prompt-replay";
import * as oc from "../plugins/opencode/core/kata-core";
import * as ocWording from "../plugins/opencode/core/wording";
import * as ocDelegate from "../plugins/opencode/core/delegate-context";
import { DESCRIPTION as OC_DESCRIPTION, SCHEMA as OC_SCHEMA } from "../plugins/opencode/src/todowrite";
import { WORDING as OC_WORDING } from "../plugins/opencode/src/host-wording";
import * as cx from "../plugins/codex/core/kata-core";
import * as cxWording from "../plugins/codex/core/wording";
import * as cxDelegate from "../plugins/codex/core/delegate-context";
import { todoRules as CX_TODO_RULES, WORDING as CX_WORDING } from "../plugins/codex/src/codex-wording";
import * as dshCore from "../plugins/dsh/core/kata-core";
import * as dshWording from "../plugins/dsh/core/wording";
import * as dshDelegate from "../plugins/dsh/core/delegate-context";
import { WORDING as DSH_WORDING, todoRules as dshTodoRules } from "../plugins/dsh/src/dsh-wording";
import * as agy from "../plugins/antigravity/core/kata-core";
import * as agyCoreWording from "../plugins/antigravity/core/wording";
import * as agyDelegate from "../plugins/antigravity/core/delegate-context";
import { todoRules as AGY_TODO_RULES, WORDING as AGY_WORDING } from "../plugins/antigravity/src/agy-wording";
import * as hermes from "../plugins/hermes/core/kata-core";
import * as hermesCoreWording from "../plugins/hermes/core/wording";
import * as hermesDelegate from "../plugins/hermes/core/delegate-context";
import { todoRules as HERMES_TODO_RULES, WORDING as HERMES_WORDING } from "../plugins/hermes/src/hermes-wording";
import type { Plan, Status, Task } from "../core/model";

export const HOSTS = ["claude-code", "pi", "omp", "opencode", "codex", "dsh", "antigravity", "hermes"] as const;
export type Host = typeof HOSTS[number];

const copies = {
	"claude-code": { core: cc, wording: ccWording, delegate: ccDelegate },
	pi: { core: pi, wording: piWording, delegate: piDelegate },
	omp: { core: omp, wording: ompWording, delegate: ompDelegate },
	opencode: { core: oc, wording: ocWording, delegate: ocDelegate },
	codex: { core: cx, wording: cxWording, delegate: cxDelegate },
	dsh: { core: dshCore, wording: dshWording, delegate: dshDelegate },
	antigravity: { core: agy, wording: agyCoreWording, delegate: agyDelegate },
	hermes: { core: hermes, wording: hermesCoreWording, delegate: hermesDelegate },
};

// The tool wording each host's plan text is rendered with.
const toolWording = (host: Host) => host === "omp" ? copies.omp.wording.NATIVE_WORDING : host === "opencode" ? OC_WORDING : host === "codex" ? CX_WORDING : host === "dsh" ? DSH_WORDING : host === "antigravity" ? AGY_WORDING : host === "hermes" ? HERMES_WORDING : copies[host].wording.TODO_WORDING;

// The fixed plan: 5 items in two phases, one a ticket item and one left to a delegate.
const PROJECT = "demo";
const ref = (id: string) => `${PROJECT}#${id}`;
export const PARENT = ref("k3x9");
export const DELEGATES = ["Fixer", "Tester", "Writer"] as const;
const TICKET = ref("m9n0");
const ITEMS: Omit<Task, "status">[] = [
	{ ref: ref("a1b2"), phase: "Investigate", content: "Read the config loader" },
	{ ref: ref("c3d4"), phase: "Investigate", content: "Reproduce the timeout" },
	{ ref: ref("e5f6"), phase: "Fix", content: "Patch the retry loop", delegated: true },
	{ ref: ref("g7h8"), phase: "Fix", content: `${TICKET}: Add a regression test`, ticket: TICKET },
	{ ref: ref("p1q2"), phase: "Fix", content: "Update the changelog" },
];

// The plan with each item's status; a blocked item gets `blocker`.
export function plan(statuses: Status[], blocker?: string): Plan {
	return {
		parent: PARENT,
		workspace: "/home/user/project",
		tasks: ITEMS.map((item, i) => ({ ...item, status: statuses[i], ...(blocker && statuses[i] === "blocked" ? { blocker } : {}) })),
	};
}

const delegation = (host: Host) => (t: Task) => t.delegated && t.status !== "completed" && t.status !== "abandoned" ? copies[host].core.delegatedMark(DELEGATES[0]) : "";

// A todo result: the plan as the call left it.
// The core's advice for the host's own todo tool: the todo tool's words, with the host's over them.
const adviceOf = (host: Host) => ({ ...copies[host].wording.TODO_ADVICE, ...toolWording(host).advice });

export const todoResult = (host: Exclude<Host, "antigravity" | "hermes">, p: Plan) => copies[host].core.render(p, toolWording(host), delegation(host));

// The plan section a prompt carries after a compaction; omp sends its plan as a hidden message.
export const planSection = (host: Host, p: Plan) =>
	host === "omp" ? planMessage(copies.omp.core.nativePlanText(p, toolWording(host), delegation(host))) : host === "codex" || host === "antigravity" || host === "hermes" ? copies[host].core.nativePlanText(p, toolWording(host), delegation(host)) : copies[host].core.todoSectionText(p, toolWording(host), delegation(host));

// The end-of-turn reminder: plain on Claude Code (its transcript escapes markup), tagged on pi.
export const reminder = (host: "claude-code" | "pi" | "codex" | "dsh" | "antigravity" | "hermes", p: Plan, count: number) =>
	copies[host].core.reminderText(p.parent, count, p.tasks.filter(t => (t.status === "pending" || t.status === "in_progress") && !t.delegated), host === "claude-code", adviceOf(host));

// The todo tool's description and schema, as the host lists the tool. omp lists its own tool and carries the rules in its prompt instead.
// dsh's `todo_write` is dsh's own: the plugin adds no tool, only the rules its system-prompt section carries (`dshRules`).
export function toolText(host: Exclude<Host, "omp" | "codex" | "dsh" | "antigravity" | "hermes">): string {
	if (host === "opencode") return `${OC_DESCRIPTION}\n${JSON.stringify(OC_SCHEMA)}`;
	return `${copies[host].wording.DESCRIPTION}\n${JSON.stringify(copies[host].core.TODO_SCHEMA)}`;
}

export const ompRules = (lead: boolean) => copies.omp.wording.nativeTodoRules(lead);
export const codexRules = (lead: boolean) => CX_TODO_RULES(lead);
export const dshRules = (lead: boolean) => dshTodoRules(lead);
export const antigravityRules = () => AGY_TODO_RULES();
export const hermesRules = () => HERMES_TODO_RULES();

// A bound delegate's context, and an untracked delegate's.
export const binding = (host: Host, name: string) =>
	copies[host].delegate.delegateContext("kata", name, ITEMS[2].ref, `${name.toLowerCase()}-teammate`, { parent: PARENT, workspace: "/home/user/project" });
export const untracked = (host: Host, name: string, parent?: string) => copies[host].delegate.untrackedDelegateContext(name, parent ? { parent } : {});

// The `Kata:` lines a session meets: each delegate's finding, and every other kind once.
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
		line({ kind: "parent-unowned", ref: PARENT, claim: toolWording(host).feedsClaims }),
		line({ kind: "parent-open", ref: PARENT }),
		line({ kind: "delegate-failed", name: DELEGATES[2], reason: "the model refused the task" }),
		line({ kind: "untracked", name: DELEGATES[2], title: ITEMS[4].content, ref: ITEMS[4].ref, now: true }),
		// The lead's line for a spawn that marks the plan parent: one wording for every host, so it is measured once.
		...(host === "claude-code" ? [
			line({ kind: "untracked", name: DELEGATES[2], parent: { ref: PARENT, auto: true } }),
			line({ kind: "untracked", name: DELEGATES[2], run: "wf_1", parent: { ref: PARENT, auto: false, item: true } }),
		] : []),
		line({ kind: "claim", ref: ref("z9y8"), parent: PARENT, why: "kept" }),
		w.lookalikeLine({ ref: ITEMS[4].ref, content: ITEMS[4].content }, [{ ref: ref("x7w6"), title: "Changelog for the retry fix" }]),
		w.WONTFIX_OPTION,
		...(host === "omp" ? [w.REFS_PENDING] : []),
	];
}

// The texts that must carry the rules an agent needs, by name.
export function ruleTexts(): Record<string, string> {
	const p = plan(["completed", "in_progress", "in_progress", "pending", "pending"]);
	return {
		"todo (claude-code)": toolText("claude-code"),
		"todo (pi)": toolText("pi"),
		"todowrite (opencode)": toolText("opencode"),
		"omp lead rules": ompRules(true),
		"omp delegate rules": ompRules(false),
		"codex lead rules": codexRules(true),
		"dsh lead rules": dshRules(true),
		"dsh delegate rules": dshRules(false),
		"antigravity lead rules": antigravityRules(),
		"hermes lead rules": hermesRules(),
		...Object.fromEntries(HOSTS.map(host => [`binding (${host})`, binding(host, DELEGATES[0])])),
		...Object.fromEntries(HOSTS.map(host => [`untracked (${host})`, untracked(host, DELEGATES[2])])),
		...Object.fromEntries(HOSTS.map(host => [`untracked parent (${host})`, untracked(host, DELEGATES[2], PARENT)])),
		"reminder (claude-code)": reminder("claude-code", p, 1),
		"reminder (pi)": reminder("pi", p, 1),
		"reminder (dsh)": reminder("dsh", p, 1),
		"reminder (codex)": reminder("codex", p, 1),
		"reminder (antigravity)": reminder("antigravity", p, 1),
		"reminder (hermes)": reminder("hermes", p, 1),
	};
}
