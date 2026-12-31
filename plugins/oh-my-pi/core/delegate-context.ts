// Generated from core/delegate-context.ts; edit there.
import { PROOF_MIN, type Binding } from "./model";
import { assignmentText, HANDLE_REPLY, LEAVE_OPEN, REMAINING_LEAVES_OPEN } from "./delegate-text";
import { projectOf } from "./refs";
import { quote, quoteIfNeeded } from "./shell-lex";

// What a delegate is told when it starts: the Kata command it runs, how to report, close and reach its inbox.

export const delegateCommand = (executable: string, teammate: string, binding: Binding) =>
	`${quote(executable)} --workspace ${quote(binding.workspace)} --project ${quote(projectOf(binding.parent))} --teammate ${quote(teammate)}`;

export function delegateContext(executable: string, name: string, ref: string, teammate: string, binding: Binding, options: { inbox?: string; citesHandle?: boolean; context?: readonly string[]; leaveOpen?: boolean } = {}): string {
	const command = delegateCommand(executable, teammate, binding);
	const attention = `When you need someone: meta set ${quote(ref)} work.attention needs-human (or stuck).`;
	// The phrase stays in the closing form: Codex encrypts a spawn's message, so there only the subagent can read that its task says it.
	const close = options.leaveOpen
		? `Do not close it, also when your work is done: the lead closes it. Name the commit and the tests in that comment. ${attention}`
		: `When verified, close it: close ${quote(ref)} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>' (commit:, test:, pr: merged, reviewed-paths:, external:). ${attention} Leave it open if unfinished, on an unmerged PR (meta set ${quote(ref)} work.pr_url <url>) or if your task says "${LEAVE_OPEN}". ${REMAINING_LEAVES_OPEN}`;
	return `You are subagent ${name}. ${assignmentText(ref, teammate)} It is claimed for you: do not run kata claim. Not an inherited KATA_REF; no --as or KATA_AUTHOR. Run Kata as: ${command} <command>, written out each time, not from a variable.\nBefore you finish, whatever the outcome, comment what changed, how verified, what remains: comment ${quote(ref)} --body-stdin <<'EOF'\n<report>\nEOF\n${close}${options.context?.length ? ` Context only: ${options.context.join(", ")}. Read them; do not claim, edit or close them.` : ""}${options.citesHandle ? ` ${HANDLE_REPLY}` : ""}${inboxLine(options.inbox)}`;
}

const planParentLine = (ref: string) => `${ref} is the lead's plan parent: read it, don't close it; the lead closes it.`;
// `run` is what stands in front of `notify`: nothing under an assignment's "Run Kata as", else the Kata command with the teammate.
const inboxLine = (address: string | undefined, run = "") => address ? ` Your Kata inbox is ${address}; requests sent there reach you. Clear a handled one: ${run}notify <issue> --to ${quoteIfNeeded(address, /^[\w.@\/:-]+$/)} --clear` : "";

export function waitingDelegateContext(name: string, ref: string, executable: string, teammate: string, inbox?: string): string {
	return `You are subagent ${name}. Kata issue ${ref} is not this run's to change (it is blocked or waits on a PR, or the session that assigned it was left): do not claim, close or edit it${inbox ? " (clearing a request in your inbox is allowed)" : ""}. Reading Kata is fine. Answer in your reply; it is added to the issue as a comment.${inboxLine(inbox, `${quote(executable)} --teammate ${quote(teammate)} `)}`;
}

export function untrackedDelegateContext(name: string, executable: string, teammate: string, options: { inbox?: string; parent?: string } = {}): string {
	const issue = options.parent ? planParentLine(options.parent) : "you have no Kata issue.";
	return `You are subagent ${name}. The lead tracks this work; ${issue} Do not create, claim, close, comment on or edit Kata issues, even one an inherited KATA_REF names${options.inbox ? "; clearing a request in your inbox is allowed" : ""}. Reading Kata is fine. Report your results in your reply.${inboxLine(options.inbox, `${quote(executable)} --teammate ${quote(teammate)} `)}`;
}
