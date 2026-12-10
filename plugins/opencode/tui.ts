import type { TuiContext } from "./host-api";
import { answerKataCommand, KATA_DESCRIPTION } from "./session-status";
import { KATA_RPC, RPC_RETRY_MS, type CheckAnswer, type InstallAnswer, type StatusAnswer } from "./tui-rpc";

// The TUI part of the plugin (`exports["./tui"]`; OpenCode loads it beside the server part). It runs no Kata: it asks the server
// part through RPC, which has the plugin's options and the machine the sessions run on, and shows the answer in a dialog only the
// person sees (the server's `/kata` posts into the session's transcript).

const TITLE = "Kata status";
const NEEDS_SESSION = "Open a session: /kata:status answers for the current session.";
// The launch check runs the version check, `list` and two hook reads on the server, 3 s each at most, and the call retries while the server loads.
const CHECK_MS = 15_000;
const INSTALL_QUESTION = "Install Kata's hook for OpenCode? This runs `kata agent-hook install opencode` and edits your user OpenCode config.";

export interface Timing {
	retryMs: readonly number[];
	checkMs: number;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export function tuiPlugin(timing: Timing = { retryMs: RPC_RETRY_MS, checkMs: CHECK_MS }) {
	// The server answers `rpc.unavailable` while a location's plugins are still loading: only that is retried.
	async function call<T>(attempt: () => Promise<T>): Promise<T> {
		for (const delay of timing.retryMs) {
			try { return await attempt(); }
			catch (error) { if ((error as { type?: unknown } | undefined)?.type !== "rpc.unavailable") throw error; }
			await sleep(delay);
		}
		return attempt();
	}

	// Every call names its location: one without it goes to the server's working directory, which may be another folder.
	const rpcOf = (context: TuiContext) => ({ client: context.client.rpc(KATA_RPC), location: { directory: context.location!.directory } });

	async function showStatus(context: TuiContext) {
		const route = context.ui.router.current();
		if (route.type !== "session") return context.ui.dialog.alert({ title: TITLE, message: NEEDS_SESSION });
		// `answerKataCommand` turns any failure, including the RPC's `{ type, message }` rejection, into one text.
		const { text } = await answerKataCommand(async () => {
			const { client, location } = rpcOf(context);
			return ((await call(() => client.status({ sessionID: route.sessionID }, { location }))) as StatusAnswer).text;
		});
		await context.ui.dialog.alert({ title: TITLE, message: text });
	}

	// One notice when the TUI starts, if Kata cannot serve this folder: a missing hook is offered, any other problem named.
	async function launchCheck(context: TuiContext) {
		const [seen, mark] = context.storage.memory("launch", { initial: { checked: false } });
		if (seen.checked || !context.location) return;
		mark(draft => { draft.checked = true; });
		const { client, location } = rpcOf(context);
		let found: CheckAnswer;
		try { found = await call(() => client.check({}, { location, signal: AbortSignal.timeout(timing.checkMs) })) as CheckAnswer; }
		catch { return; }
		if (!found.problem) return;
		if (found.problem !== "hook") return context.ui.dialog.alert({ title: "Kata", message: `${found.text} /kata:status for more.` });
		const yes = await context.ui.dialog.confirm({ title: "Kata", message: INSTALL_QUESTION, label: { confirm: "Install", cancel: "Not now" } });
		if (yes !== true) return;
		const { text } = await answerKataCommand(async () => ((await call(() => client.installHook({}, { location }))) as InstallAnswer).text);
		await context.ui.dialog.alert({ title: "Kata", message: text });
	}

	return {
		id: "kata",
		setup(context: TuiContext) {
			context.keymap.layer(() => ({
				mode: "global",
				commands: [{ id: "kata.status", title: "Kata status", description: KATA_DESCRIPTION, group: "Kata", palette: true, slash: { name: "kata:status" }, run: () => void showStatus(context).catch(() => {}) }],
			}));
			void launchCheck(context).catch(() => {});
		},
	};
}

export default tuiPlugin();
