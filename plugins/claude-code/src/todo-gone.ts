import type { EngineInterface } from "claude-code";
import { TODO_TOOL_NAME } from "./context";
import { planUi, type CardQueue } from "./plan";

export const TODO_GONE_BAND = "Kata: todo is unavailable in this session; use the kata CLI";
export const TODO_GONE_HINT = "The todo tool is unavailable in this session (Claude Code refused it). Finish the plan with the kata CLI instead: kata create, kata comment, kata close.";

// Claude Code's refusal of a tool its list still names; the group is the tool's name.
const REFUSED = /No such tool available: ([\w-]+)\. \1 is still listed/;

const KEPT_ROWS = 400;

async function newestRow($: EngineInterface): Promise<string | undefined> {
	const rows = await $.session.messages({ last: 1 });
	return Array.isArray(rows) ? rows.findLast(row => row.uuid !== undefined)?.uuid : undefined;
}

// What a turn end finds of `todo` refusals in the rows written since the last scan (the newest 200 without a cursor): whether
// Claude Code's refusal of `todo` is among them with no `todo` call that reached the tool after it, and the newest row, where
// the next scan resumes. Any `todo` result that is not the refusal, an error included, shows the tool is there.
// A cursor row that is gone (a compaction) is read as the newest 200 rows: every clear leaves a `todo` result row after the refusal it clears, so the
// reverse walk meets that row first and an old refusal is not brought back.
// Rows whose uuid is in `known` were read by an earlier scan or the attach: after the cursor row is gone they are not looked at again.
async function findRefusal($: EngineInterface, seen: string | undefined, known: ReadonlySet<string>): Promise<{ newest?: string; refused: boolean; ids: string[] }> {
	let rows = await $.session.messages(seen === undefined ? { last: 200 } : { after: seen });
	if (!Array.isArray(rows) && seen !== undefined) {
		rows = await $.session.messages({ last: 200 });
		if (Array.isArray(rows)) rows = rows.filter(row => row.uuid === undefined || !known.has(row.uuid));
	}
	if (!Array.isArray(rows)) return { newest: seen === undefined ? undefined : await newestRow($).catch(() => undefined), refused: false, ids: [] };
	const ids = rows.flatMap(row => (row.uuid === undefined ? [] : [row.uuid]));
	const newest = rows.findLast(row => row.uuid !== undefined)?.uuid ?? seen;
	const refusal = (text: string | undefined) => REFUSED.exec(text ?? "")?.[1] === TODO_TOOL_NAME;
	const todoCalls = new Set(rows.flatMap(row => row.toolUses.filter(use => use.tool === TODO_TOOL_NAME).map(use => use.tool_use_id)));
	for (const row of rows.toReversed()) {
		for (const result of (row.toolResults ?? []).toReversed()) {
			if (refusal(result.text)) return { newest, refused: true, ids };
			if (todoCalls.has(result.tool_use_id)) return { newest, refused: false, ids };
		}
		for (const use of row.toolUses.toReversed()) {
			if (use.tool !== TODO_TOOL_NAME || use.text === undefined) continue;
			return { newest, refused: refusal(use.text), ids };
		}
	}
	return { newest, refused: false, ids };
}

// Claude Code refused a `todo` call as "No such tool available": the plan runs through the kata CLI until a `todo` call works
// again. The mark is set by `scan` at a turn end, cleared by any `todo` call that reaches the plugin, and starts over for each
// session. The model is told once per mark, with the next prompt.
export function createTodoGone($: EngineInterface, debug: (error: unknown) => void, writes: CardQueue) {
	let refused = false;
	let untold = false;
	// The newest message row a scan read: the next scan reads what follows it, so a refusal is found once however many rows its turn wrote.
	let row: string | undefined;
	// The newest rows the scans and the attach read: when the cursor row is gone, the surviving rows carrying one of these are not new.
	let ids = new Set<string>();
	// How many times the mark was cleared: a scan that read rows before such a clear must not mark from what it read.
	let clears = 0;

	// The band is drawn from `refused`, which no `$.state` write announces: ask for a redraw.
	function redraw(what: "tool.list" | "ui.render") {
		try {
			$.ui.invalidate(what);
		} catch (error) {
			debug(error);
		}
	}

	function clear() {
		clears++;
		if (!refused) return;
		refused = false;
		untold = false;
		redraw("ui.render");
	}

	function mark() {
		if (refused) return;
		refused = true;
		untold = true;
		planUi($, debug, writes).notify(TODO_GONE_BAND);
		redraw("tool.list");
		redraw("ui.render");
	}

	return {
		get refused() {
			return refused;
		},
		// A call that reached a `todo` hook, even one the core answered with an error, proves the tool is provided.
		clear,
		// A session of another transcript (/clear, /resume, /branch) starts with `todo` provided and its own rows unscanned.
		reset() {
			row = undefined;
			ids = new Set();
			clear();
		},
		// Only rows written after the session attached to this process count for the refusal scan: a resumed transcript's older rows are another process's.
		async seed() {
			const rows = await $.session.messages({ last: 200 }).catch(debug);
			const seeded = Array.isArray(rows) ? rows.flatMap(r => (r.uuid === undefined ? [] : [r.uuid])) : [];
			row = seeded.at(-1);
			ids = new Set(seeded);
		},
		// One turn end of session `id`: read the rows written since the last scan and mark when they hold a refusal.
		async scan(id: string) {
			const before = clears;
			const found = await findRefusal($, row, ids);
			// A /clear or /resume during the reads: the rows are another session's, and the new one has not attached yet.
			// A `todo` call that ran meanwhile cleared the mark: the scan's refusal is the older one.
			if ((await $.session.id()) !== id || clears !== before) return;
			row = found.newest;
			for (const seen of found.ids) ids.add(seen);
			while (ids.size > KEPT_ROWS) ids.delete(ids.values().next().value!);
			if (found.refused) mark();
		},
		// The next prompt's line, while the model has not been told; `told` records that the prompt carrying it went through.
		hint: () => (refused && untold ? TODO_GONE_HINT : undefined),
		told() {
			untold = false;
		}
	};
}

export type TodoGone = ReturnType<typeof createTodoGone>;
