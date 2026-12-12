import type { CommandEditor, HostContext, HostEventType } from "./host-api";
import { launchChecker } from "./launch-check";
import { LIMITS } from "../core/limits";
import { meetsMinimum } from "../core/kata-cli";
import { waitAtMost } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { createSeam, EXECUTION_TYPES, SESSION_ENDED, type Module } from "./seam";
import type { Lead } from "./lead";
import { resolveSettings, NAMESPACE } from "./settings";
import { answerKataCommand, KATA_DESCRIPTION, kataCommand, MAIN_ONLY } from "../core/session-status";
import { install as installShellRoute } from "./shell-route";
import { install as installWriteGuard } from "./write-guard";
import { install as installSubagents } from "./subagents";
import { install as installTodowrite } from "./todowrite";
import { KATA_RPC } from "./tui-rpc";

// Kata plans for OpenCode: `todowrite` backed by Kata, one core per lead session, state saved in `ctx.storage`.
// Plugin options (opencode.json) and their environment fallbacks are listed in settings.ts and in the core's settings table (core/platform.ts).
// The Kata contract and inbox reach the agent through `kata agent-hook install opencode`, not through this plugin.

// The order matters: handlers run in registration order, and the write guard must see a shell command as the agent wrote it,
// before shell-route rewrites `event.input` (see shell-route.ts). Every other module is independent of the rest.
const MODULES: Module[] = [
	installWriteGuard,
	installTodowrite,
	installSubagents,
	installShellRoute,
];

// The version `/kata status` reports; the package manifest's, which tests/tooling/packaging.test.ts keeps equal.
const PLUGIN_VERSION = "2.8.0";

const RESUBSCRIBE_MS = 1000;

// The `context` hook's messages are the request window OpenCode sends the model (`@opencode/ai` messages), with each tool call's
// result in a `role: "tool"` message. What the window holds after a compaction is OpenCode's choice: a summary checkpoint, the
// provider's own compacted window, or older history when the current model cannot replay that one.
type Part = { type?: string; name?: string; result?: { type?: string } };
type Message = { role?: string; content?: Part[] };

// Whether the model's context already holds a plan: a completed `todowrite` result in the request window. No error result
// counts: the hook cannot tell a refusal, which carries the list, from a call that failed before Kata answered.
function holdsPlan(window: readonly unknown[] | undefined, tool: string): boolean {
	return ((window ?? []) as readonly Message[]).some(message => message?.role === "tool" && Array.isArray(message.content)
		&& message.content.some(part => part?.type === "tool-result" && part.name === tool && part.result?.type !== "error"));
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>(resolve => {
	if (signal.aborted) return resolve();
	const stop = () => { clearTimeout(timer); resolve(); };
	const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
	signal.addEventListener("abort", stop, { once: true });
});

// The oldest OpenCode the plugin is tested against; an older one still loads it.
const OPENCODE_MINIMUM = "2.2.7";

export default {
	id: "kata",
	async setup(ctx: HostContext) {
		const settings = resolveSettings(ctx.options);
		const registry = createSeam(ctx, settings);
		const { seam } = registry;
		const hostVersion: string | undefined = typeof ctx.app?.version === "string" ? ctx.app.version : undefined;
		const hostBelow = hostVersion !== undefined && meetsMinimum(hostVersion, OPENCODE_MINIMUM) === false ? OPENCODE_MINIMUM : undefined;
		if (hostBelow) seam.debug(`kata-opencode needs OpenCode ${OPENCODE_MINIMUM} or later; this is ${hostVersion}. The plugin still loads.`);

		// A lead's core is created at the lead's first context hook or tool call, or for a session with saved state at the setup's
		// resume or its first event; never at its `session.created` (not delivered).
		// A lead that runs a hook or tool is alive: it is no longer an ended session. A delegate's tool call says nothing of its lead.
		seam.before(async event => {
			const role = await seam.roleOf(event.sessionID);
			if (role.kind === "lead") await role.lead.revive("alive");
		});
		seam.context(async event => {
			const role = await seam.roleOf(event.sessionID);
			if (role.kind !== "lead") return;
			await role.lead.revive("alive");
			await role.lead.ready();
			const { lead } = role;
			// The plan section changes with almost every plan change, and a changed system prompt breaks the provider's cache for the
			// whole history after it. While the request window holds a `todowrite` result the model has the plan already, so no section is built and Kata is not read for it.
			const held = holdsPlan(event.messages, "todowrite");
			const { sections } = await lead.core.session.beforePrompt(lead.contextOf(lead.id), { contract: false, inbox: false, plan: !held });
			if (sections.todo && !held) event.system.push({ type: "text", text: sections.todo });
		});
		const onLead = (types: readonly HostEventType[], act: (lead: Lead, type: string) => Promise<unknown>) => seam.events(types, async (event, role) => {
			if (role.kind === "lead") await act(role.lead, event.type);
		});
		onLead(EXECUTION_TYPES, lead => lead.settle());
		onLead(SESSION_ENDED, (lead, type) => lead.end(type !== "session.deleted"));
		onLead(["session.unarchived"], lead => lead.revive("alive"));
		for (const install of MODULES) await install(seam);

		// What `/kata status` says for one session: the text, and the error to debug when Kata could not answer.
		const statusFor = (sessionID: string, args: string) => answerKataCommand(async () => {
			const role = await seam.roleOf(sessionID);
			if (role.kind !== "lead") return MAIN_ONLY;
			await role.lead.ready();
			// OpenCode runs this plugin with `context: false`: Kata's hook supplies the contract and the inbox.
			return kataCommand(role.lead.core.session, role.lead.contextOf(role.lead.id), args, { context: false, nativeInbox: true, harness: NAMESPACE, plugin: PLUGIN_VERSION, host: hostVersion ? `opencode ${hostVersion}` : undefined, hostBelow });
		});

		// /kata answers as a synthetic message of the session, the one way a plugin command reaches the person; `resume: false` keeps it
		// from waking the model, which reads it with the next prompt. An OpenCode without commands has no /kata. In the TUI the
		// same answer opens in a dialog through the RPC below (tui.ts).
		await ctx.command?.transform?.((editor: CommandEditor) => editor.add({
			name: "kata",
			description: KATA_DESCRIPTION,
			async execute({ sessionID, prompt }) {
				const { text, error } = await statusFor(sessionID, prompt.text ?? "");
				if (error !== undefined) seam.debug(error);
				await ctx.session.synthetic({ sessionID, text, resume: false });
			},
		}));

		await ctx.tool.hook("execute.before", registry.hooks.before);
		await ctx.tool.hook("execute.after", registry.hooks.after);
		await ctx.session.hook("context", registry.hooks.context);

		// The TUI part's calls, registered after the hooks and not awaited: a registration that hangs or fails costs the plugin only its TUI dialog.
		const launch = launchChecker(settings, seam.debug);
		void Promise.resolve().then(() => ctx.rpc.register(KATA_RPC, {
			async status(input) {
				const { text, error } = await statusFor((input as { sessionID: string }).sessionID, "");
				if (error !== undefined) seam.debug(error);
				return { text };
			},
			async check() { return launch.check(ctx.location.directory); },
			async report(input) { seam.debug(`kata-opencode TUI: ${(input as { message: string }).message}`); return {}; },
			async installHook() { return launch.installHook(ctx.location.directory); },
		})).catch(seam.debug);

		const stream = new AbortController();
		const types = registry.eventTypes();
		// A failed or ended subscription would stop every lead's settle, end and unarchive handling for the life of the
		// instance, so it is reported and taken again.
		const consumer = (async () => {
			while (!stream.signal.aborted) {
				try {
					// A host iterator that ignores the abort may still deliver: nothing is dispatched once the cleanup has begun.
					for await (const event of ctx.event.subscribe({ types, signal: stream.signal })) {
						if (stream.signal.aborted) break;
						registry.dispatchEvent(event);
					}
				} catch (error) {
					if (!stream.signal.aborted) seam.debug(error);
				}
				await pause(RESUBSCRIBE_MS, stream.signal);
			}
		})();
		// Saved work resumes in the background: a slow or unreachable Kata never holds OpenCode's boot of the location.
		registry.resumeSaved();

		// Location eviction or server exit: the session may resume later, so nothing is closed or released. `eventsHandled`
		// settles once the events dispatched so far are handled: OpenCode itself never waits for them, a test host does.
		// OpenCode puts no limit on a plugin's cleanup, so one overall deadline bounds the drain. Past it the cleanup returns;
		// events not yet handled are dropped and a running event handler stops before its next handler, and the leads' saves start no Kata call, those already waiting included (one
		// already running may still land), so whatever is left stays saved for the next start. The consumer is not awaited: a host iterator may ignore the abort.
		return Object.assign(async () => {
			stream.abort();
			const drained = (async () => { await registry.eventsHandled(); await registry.suspendAll(); })().then(() => true, error => { seam.debug(error); return true; });
			if (await waitAtMost(drained, LIMITS.cleanupMs, seam.debug, nodePlatform)) return;
			seam.debug(`kata opencode cleanup: not finished within ${LIMITS.cleanupMs} ms; returning, the leads finish saving in the background`);
			registry.abandon();
			void registry.suspendAll();
		}, { eventsHandled: registry.eventsHandled });
	},
};
