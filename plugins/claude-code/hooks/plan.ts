import type { PlanView } from "../core/kata-core";
import type { EngineInterface, KataPlan, KataTodoCard } from "claude-code";

// The plugin's name in `$.state`. Also written, and not importable from here, in .claude-plugin/plugin.json (`name`) and
// types/index.d.ts (the `PluginState` key). Claude Code's module check reads each `$.state` reference's `plugin` as a
// string literal, so the three references below restate it instead of using `PLUGIN`.
export const PLUGIN = "kata-cc";

const plan = { plugin: "kata-cc", key: "plan" } as const;
const cards = { plugin: "kata-cc", key: "cards" } as const;
const cardIds = { plugin: "kata-cc", key: "cardIds" } as const;
const forkSource = { plugin: "kata-cc", key: "forkSource" } as const;

export type ForkSource = { sessionId: string; parent?: string; workspace?: string };

const transcriptOptionsCache = new WeakMap<object, Promise<{ lasts: "transcript" } | undefined>>();

const transcriptStateOptions = ($: EngineInterface): Promise<{ lasts: "transcript" } | undefined> => {
	let found = transcriptOptionsCache.get($);
	if (!found) {
		found = (async () => {
			try {
				const match = /^(\d+)\.(\d+)\.(\d+)/.exec((await $.session.version()).version);
				if (!match) return undefined;
				const current = match.slice(1).map(Number), minimum = [2, 1, 333];
				const newer = current[0]! > minimum[0]! || (current[0] === minimum[0] && (current[1]! > minimum[1]! || (current[1] === minimum[1] && current[2]! >= minimum[2]!)));
				return newer ? { lasts: "transcript" } : undefined;
			} catch {
				return undefined;
			}
		})();
		transcriptOptionsCache.set($, found);
	}
	return found;
};

export async function forkSourceOf($: EngineInterface): Promise<ForkSource | undefined> {
	const id = await $.session.id();
	const value = (await $.state.get(forkSource)).value;
	if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
	const candidate = value as unknown as Record<string, unknown>;
	if (typeof candidate.sessionId !== "string" || !candidate.sessionId || candidate.sessionId === id) return undefined;
	if (candidate.parent !== undefined && typeof candidate.parent !== "string") return undefined;
	if (candidate.workspace !== undefined && typeof candidate.workspace !== "string") return undefined;
	return {
		sessionId: candidate.sessionId,
		...(candidate.parent === undefined ? {} : { parent: candidate.parent }),
		...(candidate.workspace === undefined ? {} : { workspace: candidate.workspace })
	};
}

export async function rememberForkSource($: EngineInterface, source: ForkSource): Promise<void> {
	await $.state.set(forkSource, source, await transcriptStateOptions($));
}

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

// The context's `ui` for the core: `setWidget` takes each plan change, `notify` its warnings. Nothing here may fail the call
// that caused it; what fails goes to `debug`.
export function planUi($: EngineInterface, debug: (error: unknown) => void) {
	let lastForkSource: string | undefined;
	return {
		setWidget(_key: string, content: unknown) {
			const shown = (content === undefined ? null : Array.isArray(content) ? { phases: [], error: String(content[0] ?? "") } : content) as PlanView | null;
			void (async () => {
				await $.state.set(plan, shown);
				const sessionId = await $.session.id();
				const next = shown?.parent ? { sessionId, parent: shown.parent, workspace: shown.workspace } : undefined;
				const encoded = JSON.stringify(next);
				if (encoded === lastForkSource) return;
				lastForkSource = encoded;
				await $.state.set(forkSource, next, await transcriptStateOptions($));
			})().catch(debug);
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
