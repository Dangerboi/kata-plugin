import type { TuiContext } from "./host-api";
import { answerKataCommand, KATA_DESCRIPTION } from "../core/session-status";
import { LIMITS } from "../core/limits";
import { KATA_RPC, RPC_RETRY_MS, type CheckAnswer, type InstallAnswer, type StatusAnswer } from "./tui-rpc";

// The TUI part of the plugin (`exports["./tui"]`; OpenCode loads it beside the server part). It runs no Kata: it asks the server
// part through RPC, which has the plugin's options and the machine the sessions run on, and shows the answer in a dialog only the
// person sees (the server's `/kata` posts into the session's transcript).

const TITLE = "Kata status";
const NEEDS_SESSION = "Open a session: /kata:status answers for the current session.";
const NO_FOLDER = "Kata status: OpenCode did not say which folder this session is in, so it cannot ask the server about it.";
// The launch check on the server runs, one after another, the version probe, the `list` probe and the two hook reads of the contract
// (3 + 15 + 3 + 3 = 24 s at worst); the call adds slack for the server still loading its plugins, whose `rpc.unavailable` answers it retries.
const CHECK_MS = LIMITS.versionProbeMs + LIMITS.probeMs + 2 * LIMITS.agentHookMs + 6000;
// The same wait for a status the person asked for, and for an install (which has its own 15 s limit on the server).
const STATUS_MS = 25_000;
const INSTALL_MS = 25_000;

export interface Timing {
	retryMs: readonly number[];
	checkMs: number;
	statusMs?: number;
	installMs?: number;
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const messageOf = (error: unknown): string => (error as { message?: unknown } | undefined)?.message?.toString() ?? String(error);

export function tuiPlugin(timing: Timing = { retryMs: RPC_RETRY_MS, checkMs: CHECK_MS }) {
	// The server answers `rpc.unavailable` while a location's plugins are still loading: only that is retried, until `signal` fires.
	async function call<T>(attempt: () => Promise<T>, signal: AbortSignal): Promise<T> {
		for (let n = 0; ; n++) {
			try { return await attempt(); }
			catch (error) {
				if ((error as { type?: unknown } | undefined)?.type !== "rpc.unavailable" || signal.aborted) throw error;
			}
			await sleep(timing.retryMs[Math.min(n, timing.retryMs.length - 1)] ?? 0);
		}
	}

	// A call names its location: one without it goes to the server's working directory, which may be another folder. A session is
	// served in its own location, which is not always the one the TUI was started in.
	const rpcOf = (context: TuiContext, location: { directory: string }) => ({ client: context.client.rpc(KATA_RPC), location: { directory: location.directory } });

	async function showStatus(context: TuiContext) {
		const route = context.ui.router.current();
		if (route.type !== "session") return context.ui.dialog.alert({ title: TITLE, message: NEEDS_SESSION });
		const location = context.data.session.get(route.sessionID)?.location ?? context.location;
		if (!location) return context.ui.dialog.alert({ title: TITLE, message: NO_FOLDER });
		const { client } = rpcOf(context, location);
		const signal = AbortSignal.timeout(timing.statusMs ?? STATUS_MS);
		// `answerKataCommand` turns any failure, including the RPC's `{ type, message }` rejection, into one text.
		const { text } = await answerKataCommand(async () =>
			((await call(() => client.status({ sessionID: route.sessionID }, { location, signal }), signal)) as StatusAnswer).text);
		await context.ui.dialog.alert({ title: TITLE, message: text });
	}

	// One check when the TUI starts, if Kata cannot serve this folder: any problem is named once per launch; a hook that is missing
	// (or writes attention only) is offered, and a "Not now" is kept, so the same hook state is not offered again.
	async function launchCheck(context: TuiContext) {
		const [seen, mark] = context.storage.memory("launch", { initial: { checked: false } });
		if (seen.checked || !context.location) return;
		mark(draft => { draft.checked = true; });
		const [saved, save] = context.storage.store("launch", { initial: { declined: "" } });
		const { client, location } = rpcOf(context, context.location);
		// Best effort and never waited for: a diagnostics line must not hold up a dialog. One line, bounded (the server refuses a longer one).
		const report = (message: string) => void client.report({ message: message.replace(/\s+/g, " ").slice(0, 2000) }, { location }).catch(() => {});
		const signal = AbortSignal.timeout(timing.checkMs);
		let found: CheckAnswer;
		try { found = await call(() => client.check({}, { location, signal }), signal) as CheckAnswer; }
		catch (error) { return report(`launch check failed: ${messageOf(error)}`); }
		// An unreadable hook state says nothing about the hook: the decline stands.
		if (!found.problem) { if (found.hook !== "unknown" && saved.declined) await save(draft => { draft.declined = ""; }); return; }
		if (found.problem !== "hook") return context.ui.dialog.alert({ title: "Kata", message: `${found.text} /kata:status for more.` });
		if (saved.declined === found.hook) return;
		const yes = await context.ui.dialog.confirm({
			title: "Kata",
			message: `${found.text}\n\nInstall Kata's hook for OpenCode now? This runs \`kata agent-hook install opencode\` and edits your user OpenCode config.`,
			label: { confirm: "Install", cancel: "Not now" },
		});
		if (yes !== true) return save(draft => { draft.declined = found.hook ?? "none"; });
		const installing = AbortSignal.timeout(timing.installMs ?? INSTALL_MS);
		let message: string;
		try {
			const answer = await call(() => client.installHook({}, { location, signal: installing }), installing) as InstallAnswer;
			message = answer.text;
		} catch (error) {
			message = `Could not install the hook: ${messageOf(error)}`;
			report(message);
		}
		await context.ui.dialog.alert({ title: "Kata", message });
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
