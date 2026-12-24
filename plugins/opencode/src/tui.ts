import type { TuiContext } from "./host-api";
import { answerKataCommand, KATA_DESCRIPTION } from "../core/session-status";
import { LIMITS } from "../core/limits";
import { clip } from "../core/model";
import { messageOf } from "../core/platform";
import { installFailed, KATA_RPC, type CheckAnswer, type InstallAnswer, type StatusAnswer } from "./tui-rpc";

// The TUI part of the plugin (`exports["./tui"]`; OpenCode loads it beside the server part). It runs no Kata: it asks the server
// part through RPC, which has the plugin's options and the machine the sessions run on, and shows the answer in a dialog only the
// person sees (the server's `/kata` posts into the session's transcript).

const TITLE = "Kata status";
const NEEDS_SESSION = "Open a session: /kata:status answers for the current session.";
const NO_FOLDER = "Kata status: OpenCode did not say which folder this session is in, so it cannot ask the server about it.";
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
// Pauses before the first retries of a refused call, as multiples of `LIMITS.tuiRetryMs`; the last repeats.
const RETRY_STEPS = [1, 3, 6] as const;

export function tuiPlugin() {
	// Every piece of work the plugin starts and nobody awaits (the command's run, the launch check, the diagnostics report), so `idle` can wait for it.
	const pending = new Set<Promise<unknown>>();
	const track = <T>(work: Promise<T>): Promise<T | void> => {
		const settled = work.catch(() => {});
		pending.add(settled);
		void settled.then(() => pending.delete(settled));
		return settled;
	};

	// The server answers `rpc.unavailable` while a location's plugins are still loading: only that is retried, until `signal` fires.
	async function call<T>(attempt: () => Promise<T>, signal: AbortSignal): Promise<T> {
		for (let n = 0; ; n++) {
			try { return await attempt(); }
			catch (error) {
				if ((error as { type?: unknown } | undefined)?.type !== "rpc.unavailable" || signal.aborted) throw error;
			}
			await sleep(LIMITS.tuiRetryMs * RETRY_STEPS[Math.min(n, RETRY_STEPS.length - 1)]!);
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
		const signal = AbortSignal.timeout(LIMITS.tuiStatusMs);
		// `answerKataCommand` turns any failure, including the RPC's `{ type, message }` rejection, into one text.
		const { text } = await answerKataCommand(async () =>
			({ text: ((await call(() => client.status({ sessionID: route.sessionID }, { location, signal }), signal)) as StatusAnswer).text, failed: false }));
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
		const report = (message: string) => void track(client.report({ message: clip(message.replace(/\s+/g, " "), 2000) }, { location }));
		const signal = AbortSignal.timeout(LIMITS.tuiCheckMs);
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
		const installing = AbortSignal.timeout(LIMITS.tuiInstallMs);
		let message: string;
		try {
			const answer = await call(() => client.installHook({}, { location, signal: installing }), installing) as InstallAnswer;
			message = answer.text;
		} catch (error) {
			message = installFailed(messageOf(error));
			report(message);
		}
		await context.ui.dialog.alert({ title: "Kata", message });
	}

	return {
		id: "kata",
		// Resolves once everything the plugin started has finished; for tests, which would otherwise wait a while and assert that nothing happened.
		async idle(): Promise<void> {
			while (pending.size) await Promise.all(pending);
		},
		setup(context: TuiContext) {
			context.keymap.layer(() => ({
				mode: "global",
				commands: [{ id: "kata.status", title: "Kata status", description: KATA_DESCRIPTION, group: "Kata", palette: true, slash: { name: "kata:status" }, run: () => void track(showStatus(context)) }],
			}));
			void track(launchCheck(context));
		},
	};
}

export default tuiPlugin();
