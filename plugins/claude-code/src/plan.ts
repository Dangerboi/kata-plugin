import type { PlanView } from "../core/core-api";
import type { EngineInterface, KataPlan, KataTodoCard } from "claude-code";

// The plugin's name in `$.state` is also written in .claude-plugin/plugin.json (`name`) and types/index.d.ts (the `PluginState`
// key). Claude Code's module check reads each `$.state` reference's `plugin` as a string literal, so every reference restates it.

const plan = { plugin: "kata-cc", key: "plan" } as const;
const cards = { plugin: "kata-cc", key: "cards" } as const;
const cardIds = { plugin: "kata-cc", key: "cardIds" } as const;

// The contract in types/index.d.ts must be self-contained, so it restates the core's `PlanView`: this fails to compile when the two differ.
type Agree<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const planViewsAgree: Agree<KataPlan, PlanView> = true;
void planViewsAgree;

const KEPT_CARDS = 40;

export function planOf($: EngineInterface) {
	return $.state.get(plan);
}

export function cardOf($: EngineInterface, id: string) {
	return $.state.get({ ...cards, id });
}

// The core hands `setWidget` what the host's `widget` option returns for a plan, `undefined` for no plan, and the lines of its own
// error text when the plan could not be read: the plan is tagged so that only the core's error shape is read as an error.
const SHOWN = Symbol("plan");
type Shown = { [SHOWN]: PlanView };
export const planWidget = (view: PlanView): Shown => ({ [SHOWN]: view });

// The context's `ui` for the core: `setWidget` takes each plan change, `notify` its warnings. Nothing here may fail the call
// that caused it; what fails goes to `debug`.
export function planUi($: EngineInterface, debug: (error: unknown) => void, queue: { tail: Promise<unknown> }) {
	return {
		setWidget(_key: string, content: unknown) {
			const shown = content === undefined ? null : typeof content === "object" && content !== null && SHOWN in content ? (content as Shown)[SHOWN] : { phases: [], error: String(Array.isArray(content) ? content[0] ?? "" : content) };
			queue.tail = queue.tail.then(() => $.state.set(plan, shown)).then(() => undefined, debug);
		},
		notify(message: string) {
			try {
				$.ui.toast(message);
			} catch (error) {
				// A session with no surface has nobody to tell.
				debug(error);
			}
		}
	};
}

// Card updates run one at a time: each reads the id list, changes it and writes it back, so two calls finishing together
// would lose an id (and leave its card behind for good).
export interface CardQueue {
	tail: Promise<unknown>;
}
export const cardQueue = (): CardQueue => ({ tail: Promise.resolve() });

export function rememberCard($: EngineInterface, queue: CardQueue, id: string, text: string, kata: Partial<PlanView> & { notice?: string }) {
	const run = queue.tail.then(() => write($, id, text, kata));
	queue.tail = run.catch(() => undefined);
	return run;
}

async function write($: EngineInterface, id: string, text: string, { notice, ...plan }: Partial<PlanView> & { notice?: string }) {
	const card: KataTodoCard = { text, ...(notice ? { notice } : {}), ...(plan.phases?.some(p => p.tasks.length) ? { view: plan as PlanView } : {}) };
	await $.state.set({ ...cards, id }, card);
	const ids = [...((await $.state.get(cardIds)).value ?? []).filter(known => known !== id), id];
	for (const old of ids.splice(0, Math.max(0, ids.length - KEPT_CARDS))) await $.state.set({ ...cards, id: old }, null);
	await $.state.set(cardIds, ids);
}
