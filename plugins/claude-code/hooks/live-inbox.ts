import type { EngineInterface } from "claude-code";
import type { InboxStream, LiveInbox } from "../core/inbox";

// The main session follows `kata events --tail` and each request addressed to it reaches the model without waiting for a
// prompt. The core decides what is a request; this module is the host's two halves, the stream child and the delivery.

// Kata as a child of the host (`events --tail --json`): no shell. The child lives while the loop below reads it; `kill` ends
// the loop, which ends the child. Pieces are text as it came, so a line can span two of them. stderr is dropped.
// The stream is the child's only handle: `$.process.spawn` documents `return()` on it as the kill, with a pull pending (the
// loop always has one), and `next.signal` or the module unloading as the other ends. The mod has no process id to signal.
function spawnEvents($: EngineInterface, argv: string[], cwd: string): InboxStream {
	const stream = $.process.spawn({ argv, cwd });
	const pieces = stream[Symbol.asyncIterator]();
	let ended!: () => void;
	const exited = new Promise<void>(resolve => {
		ended = resolve;
	});
	async function* lines(): AsyncGenerator<string> {
		let pending = "";
		try {
			for (;;) {
				const step = await pieces.next();
				if (step.done) {
					if (pending.trim()) yield pending;
					return;
				}
				const piece = step.value;
				if (piece.stream !== "stdout") continue;
				const parts = (pending + piece.text).split("\n");
				pending = parts.pop() ?? "";
				for (const line of parts) if (line.trim()) yield line;
			}
		} finally {
			ended();
		}
	}
	return {
		lines: lines(),
		exited,
		kill: () => {
			void pieces.return?.(undefined as never).catch(() => undefined);
			ended();
		}
	};
}

// A refusal (the person pressed Stop and has not typed since) is thrown so the core's debug log names it.
async function deliverTo($: EngineInterface, busy: boolean, text: string): Promise<void> {
	if (busy) {
		const done = await $.session.append({ message: { type: "user", content: [{ type: "text", text }] } });
		if (done.deny) throw new Error(`inbox request not appended: ${done.deny}`);
		return;
	}
	const sent = await $.prompt.submit({ text });
	if ("drop" in sent && sent.drop) throw new Error(`inbox request not submitted: ${sent.drop}`);
}

export function liveInboxOf($: EngineInterface, busy: () => boolean): LiveInbox {
	return { spawn: (argv, cwd) => spawnEvents($, argv, cwd), deliver: text => deliverTo($, busy(), text) };
}
