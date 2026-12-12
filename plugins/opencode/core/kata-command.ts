// Generated from core/kata-command.ts; edit there.
import { answerKataCommand, completions, KATA_DESCRIPTION, KATA_SUBCOMMAND_HELP, type Completion } from "./session-status";

// What `/kata` shows the person: the answer, as a notice of the level its outcome says. An error (Kata could not answer) goes to `debug`.
export async function kataReply(answer: () => Promise<string>, debug: (error: unknown) => void): Promise<{ text: string; level: "info" | "warning" }> {
	const { text, error } = await answerKataCommand(answer);
	if (error !== undefined) debug(error);
	return { text, level: error === undefined ? "info" : "warning" };
}

type CommandHost = { registerCommand?(name: string, options: { description: string; getArgumentCompletions(prefix: string): Completion[] | null; handler(args: string, ctx: any): Promise<void> }): void };

// Registers `/kata` on a host that takes a command and answers it as a notice (pi, omp): sendMessage would hand the text to the model as a user message.
// `enter` runs before the answer, for a host that reads the latest context from its events.
export function registerKataCommand(host: CommandHost, options: { answer(args: string, ctx: any): Promise<string>; enter?(ctx: any): Promise<void>; debug(error: unknown): void }): void {
	host.registerCommand?.("kata", {
		description: KATA_DESCRIPTION,
		getArgumentCompletions: prefix => completions(KATA_SUBCOMMAND_HELP, prefix),
		async handler(args, ctx) {
			await options.enter?.(ctx);
			const { text, level } = await kataReply(() => options.answer(args, ctx), options.debug);
			ctx?.ui?.notify?.(text, level);
		},
	});
}
