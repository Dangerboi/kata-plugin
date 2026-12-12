// What the plugin keeps in `$.state` (it survives a hot reload; /clear, /resume and /branch reset it, and the next bind refills it).
// Self-contained, as the engine requires of a contract: `Plan` is the core's `PlanView` (core/kata-core.ts), restated.
declare module "claude-code" {
	interface KataPlan {
		parent?: string;
		workspace?: string;
		label?: string;
		local?: true;
		// The plan could not be read: the line the band shows instead of the plan.
		error?: string;
		phases: {
			name: string;
			tasks: { content: string; status: "pending" | "in_progress" | "blocked" | "completed" | "abandoned"; ref: string; blocker?: string }[];
		}[];
	}
	interface KataTodoCard {
		text: string;
		// What the result said before the plan: a close Kata deferred, a deleted parent.
		notice?: string;
		view?: KataPlan;
	}
	interface PluginState {
		"kata-cc": {
			// The lead's plan as the core last pushed it to its widget; the band above the prompt draws from it.
			plan: KataPlan | null;
			// The checklist card of one `todo` call, by tool_use_id: the plan as that call left it. null: evicted.
			cards: StateFamily<KataTodoCard | null>;
			// The ids of the newest cards, oldest first.
			cardIds: string[];
			// What the model holds of each prompt section: the core ledger's record (`Ledger.exportTold`), by recipient and section name, a hash of the text its last prompt or `todo` result carried.
			sent: Record<string, Record<string, string>>;
			// The id of the session that last bound a plan. Written with `lasts: "transcript"`: a resume or a fork of the session starts
			// with it, which is how `claude --resume <id> --fork-session` finds its source.
			origin: string;
		};
	}
}
