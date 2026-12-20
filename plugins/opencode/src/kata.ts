import type { CommandEditor, HostContext, HostEventType } from "./host-api";
import { launchChecker } from "./launch-check";
import { LIMITS } from "../core/limits";
import { meetsMinimum } from "../core/kata-cli";
import { waitAtMost } from "../core/platform";
import { nodePlatform } from "../core/node-host";
import { createSeam, EXECUTION_TYPES, SESSION_ENDED, type Module } from "./seam";
import type { Lead } from "./lead";
import { hostSettings } from "../core/settings";
import { NAMESPACE } from "./seam";
import { answerKataCommand, KATA_DESCRIPTION, kataCommand, MAIN_ONLY } from "../core/session-status";
import { replyOf } from "../core/kata-command";
import { install as installShellRoute } from "./shell-route";
import { install as installWriteGuard } from "./write-guard";
import { install as installSubagents } from "./subagents";
import { install as installTodowrite } from "./todowrite";
import { KATA_RPC } from "./tui-rpc";
import { WORDING } from "./host-wording";
import { adapterHook } from "./native-adapter";
import { supplierOf, supplierText } from "../core/agent-hook";
import { tagged } from "../core/wording";

// Kata plans for OpenCode: `todowrite` backed by Kata, one core per lead session, state saved in `ctx.storage`.
// The Kata contract and inbox reach the agent through `kata agent-hook install opencode`, or, with the `contract` option on, through this plugin wherever Kata's adapter does not supply them.

const MODULES: Module[] = [
	installWriteGuard,
	installTodowrite,
	installSubagents,
	installShellRoute,
];

// The `context` hook's messages are the request window OpenCode sends the model (`@opencode/ai` messages), each tool result in a `role: "tool"` message.
// After a compaction the window is OpenCode's choice: a summary checkpoint, the provider's compacted window, or older history.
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

// The server's KATA_REF, or the qualified parent the core kept for a short one (the `ref` option is a different setting and never replaces it).
const keptRef = (attended: string | undefined, env = ""): string => attended && !env.includes("#") && attended.endsWith(`#${env}`) ? attended : env;

export default {
	id: "kata",
	async setup(ctx: HostContext) {
		// OpenCode's settings come from the plugin options (`ctx.options`, from opencode.json globally or per project) first, then the server's environment. A shell variable reaches the plugin only when the
		// server was started from that shell (`opencode --standalone`): put a setting in opencode.json to make it hold for every server.
		const settings = hostSettings(NAMESPACE, { options: ctx.options, variable: name => process.env[name] });
		const registry = createSeam(ctx, settings);
		const { seam } = registry;
		// The lead sessions whose attention the plugin started in this process (see the context hook).
		const attending = new Set<string>();
		const hostVersion: string | undefined = typeof ctx.app?.version === "string" ? ctx.app.version : undefined;
		const hostBelow = hostVersion !== undefined && meetsMinimum(hostVersion, OPENCODE_MINIMUM) === false ? OPENCODE_MINIMUM : undefined;
		if (hostBelow) seam.debug(`kata-opencode needs OpenCode ${OPENCODE_MINIMUM} or later; this is ${hostVersion}. The plugin still loads.`);

		// A lead's core is created at its first context hook or tool call, or for a session with saved state at the setup's resume or its first event; never at `session.created` (not delivered).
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
			// A changed system prompt breaks the provider's cache for the whole history after it, and the plan section changes with almost every plan change: while the window holds a `todowrite` result no section is built.
			// A request whose window ends with the person's message starts a turn of theirs.
			if (event.messages.at(-1)?.role === "user") lead.core.session.input();
			const held = holdsPlan(event.messages, WORDING.tool);
			const sessionCtx = lead.contextOf(lead.id);
			// With the `contract` option on, the plugin supplies what no loaded Kata adapter supplies here: the contract with the lead's inbox, and the start of KATA_REF's attention, once per
			// session in this process, at a request that starts the person's turn as Kata's adapter starts it at a prompt: on the server's KATA_REF (the qualified parent a short one was kept on, which is the issue the Kata launcher resolves it to in its own folder and ends), and
			// again at the person's next message when the start failed. A registry it cannot read leaves both to nobody (the launch check says so).
			const supplies = settings.on("contract") ? supplierOf(adapterHook(sessionCtx.cwd, "contract"), "contract") === "plugin" : false;
			if (settings.on("contract") && event.messages.at(-1)?.role === "user" && !attending.has(lead.id) && supplierOf(adapterHook(sessionCtx.cwd, "attention"), "attention") === "plugin") {
				// Awaited, as Kata's adapter awaits it in its prompt hook; marked first, so a request of the same session that runs meanwhile does not start it twice.
				attending.add(lead.id);
				if (await lead.core.session.nativeAttention(sessionCtx, "start", { harness: NAMESPACE, session: lead.id, hostPid: process.pid, ref: keptRef(lead.core.session.attendedRef(sessionCtx), process.env.KATA_REF) }).then(result => result === "failed" || result === "refused")) attending.delete(lead.id);
			}
			const { sections } = await lead.core.session.beforePrompt(sessionCtx, { contract: supplies, inbox: supplies, plan: !held });
			if (supplies && sections.contract) event.system.push({ type: "text", text: tagged("contract", sections.contract) });
			if (supplies && sections.inbox) event.system.push({ type: "text", text: tagged("inbox", sections.inbox) });
			if (sections.todo && !held) event.system.push({ type: "text", text: sections.todo });
			// The shell's result cannot be changed after it ran: a claim the plan keeps its parent against is told with the request that follows the claim, before the next plan write.
			const kept = await lead.core.tools.keptClaim(sessionCtx);
			if (kept) event.system.push({ type: "text", text: kept });
		});
		const onLead = (types: readonly HostEventType[], act: (lead: Lead, type: string) => Promise<unknown>) => seam.events(types, async (event, role) => {
			if (role.kind === "lead") await act(role.lead, event.type);
		});
		onLead(EXECUTION_TYPES, lead => lead.settle());
		onLead(SESSION_ENDED, (lead, type) => lead.end(type !== "session.deleted"));
		onLead(["session.unarchived"], lead => lead.revive("alive"));
		for (const install of MODULES) await install(seam);

		// What `/kata status` says for one session; the error Kata could not answer with goes to the debug file.
		const statusFor = async (sessionID: string, args: string) => replyOf(await answerKataCommand(async () => {
			const role = await seam.roleOf(sessionID);
			if (role.kind !== "lead") return { text: MAIN_ONLY, failed: false };
			await role.lead.ready();
			// Kata's adapter supplies the contract and the inbox, unless the `contract` option has the plugin supply what no loaded adapter does. A loaded adapter counts whatever file it came from.
			const sessionCtx = role.lead.contextOf(role.lead.id);
			const contract = adapterHook(sessionCtx.cwd, "contract");
			const own = settings.on("contract") && supplierOf(contract, "contract") === "plugin";
			const attentionRow = settings.on("contract") ? `${supplierText(adapterHook(sessionCtx.cwd, "attention"), "attention", NAMESPACE)}; the Kata launcher ends it` : undefined;
			// With the option on, a registry it cannot read is the answer, not Kata's offline status, which would name a fix the option already made.
			const hook = settings.on("contract") && contract.kind === "unknown" ? contract : undefined;
			return kataCommand(role.lead.core.session, sessionCtx, args, { context: own, nativeInbox: !own, harness: NAMESPACE, adapterLoaded: contract.kind === "loaded", attentionRow, hook, host: hostVersion ? `opencode ${hostVersion}` : undefined, hostBelow });
		}), seam.debug).text;

		// /kata answers as a synthetic message of the session, the one way a plugin command reaches the person; `resume: false` keeps it from waking the model, which reads it with the next prompt.
		// An OpenCode without commands has no /kata; in the TUI the same answer opens in a dialog through the RPC below (tui.ts).
		await ctx.command?.transform?.((editor: CommandEditor) => editor.add({
			name: "kata",
			description: KATA_DESCRIPTION,
			async execute({ sessionID, prompt }) {
				const text = await statusFor(sessionID, prompt.text ?? "");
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
				return { text: await statusFor((input as { sessionID: string }).sessionID, "") };
			},
			async check() { return launch.check(ctx.location.directory); },
			async report(input) { seam.debug(`kata-opencode TUI: ${(input as { message: string }).message}`); return {}; },
			async installHook() { return launch.installHook(ctx.location.directory); },
		})).catch(seam.debug);

		const stream = new AbortController();
		const types = registry.eventTypes();
		// A failed or ended subscription would stop every lead's settle, end and unarchive handling for the life of the
		// instance, so it is reported and taken again.
		void (async () => {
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
				await pause(LIMITS.resubscribeMs, stream.signal);
			}
		})();
		// Saved work resumes in the background: a slow or unreachable Kata never holds OpenCode's boot of the location.
		registry.resumeSaved();

		// Location eviction or server exit: the session may resume later, so nothing is closed or released. `eventsHandled` settles once the events dispatched so far are handled and `idle` once the work they queued is done too (OpenCode never waits for either, a test host does).
		// OpenCode puts no limit on a plugin's cleanup, so one deadline bounds the drain: past it unhandled events are dropped, a running handler stops before its next one and no Kata call starts (a running one may still land), leaving the rest saved. The consumer is not awaited: a host iterator may ignore the abort.
		return Object.assign(async () => {
			stream.abort();
			const drained = (async () => { await registry.eventsHandled(); await registry.suspendAll(); })().then(() => true, error => { seam.debug(error); return true; });
			if (await waitAtMost(drained, LIMITS.cleanupMs, seam.debug, nodePlatform)) return;
			seam.debug(`kata opencode cleanup: not finished within ${LIMITS.cleanupMs} ms; returning, the leads finish saving in the background`);
			registry.abandon();
			void registry.suspendAll();
		}, { eventsHandled: registry.eventsHandled, idle: registry.idle });
	},
};
