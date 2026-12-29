// Generated from core/kata-command.ts; edit there.
import { sessionIdOf } from "./host-types";
import { answerKataCommand, completions, KATA_DESCRIPTION, KATA_SUBCOMMAND_HELP, type Completion, type KataAnswer } from "./session-status";

// What `/kata` shows the person: the answer as a notice, at the level its outcome says. The error of a `/kata` Kata could not answer goes to `debug`.
export function replyOf(answer: KataAnswer, debug: (error: unknown) => void): { text: string; markdown?: string; level: "info" | "warning" } {
	if (answer.error !== undefined) debug(answer.error);
	return { text: answer.text, markdown: answer.markdown, level: answer.failed ? "warning" : "info" };
}

type CommandHost = { registerCommand?(name: string, options: { description: string; getArgumentCompletions(prefix: string): Completion[] | null; handler(args: string, ctx: any): Promise<void> }): void };

// Registers `/kata` on a host that takes a command and answers it as a notice (pi, omp): sendMessage would hand the text to the model as a user message.
// `card` draws an answer that has Markdown in the transcript, for the person only, and says whether it could; the notice shows it otherwise, and when
// omp changed sessions while Kata answered, as the transcript is then another session's (pi refuses the old context itself).
// `enter` runs before the answer, for a host that reads the latest context from its events.
export function registerKataCommand(host: CommandHost, options: { answer(args: string, ctx: any): Promise<KataAnswer>; enter?(ctx: any): Promise<void>; card?(markdown: string, ctx: any): boolean; debug(error: unknown): void }): void {
	host.registerCommand?.("kata", {
		description: KATA_DESCRIPTION,
		getArgumentCompletions: prefix => completions(KATA_SUBCOMMAND_HELP, prefix),
		async handler(args, ctx) {
			const session = sessionIdOf(ctx);
			await options.enter?.(ctx);
			const { text, markdown, level } = replyOf(await answerKataCommand(() => options.answer(args, ctx)), options.debug);
			if (markdown && sessionIdOf(ctx) === session && options.card?.(markdown, ctx)) return;
			ctx?.ui?.notify?.(text, level);
		},
	});
}
