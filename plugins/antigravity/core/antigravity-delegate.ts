// Generated from core/antigravity-delegate.ts; edit there.
// Shared, erasable delegate matching used by command-hook hosts.
export type DelegateTask = { content: string; ref?: string; status: "open" | "working" | "blocked" | "held" | "done" };

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Match one prompt to the first eligible plan item, using the host-neutral ref/title rules. */
export function matchDelegateTask(tasks: readonly DelegateTask[], prompt: string): DelegateTask | undefined {
	const eligible = tasks.filter(task => task.status === "open" || task.status === "working");
	for (const task of eligible) {
		if (prompt.trim().toLowerCase() === task.content.trim().toLowerCase()) return task;
		if (task.ref && new RegExp(`(?<![\\w#-])${escaped(task.ref)}(?![\\w-])`, "i").test(prompt)) return task;
		if (["\"", "'", "`"].some(quote => new RegExp(`${quote}${escaped(task.content)}${quote}`, "i").test(prompt))) return task;
	}
	return undefined;
}
