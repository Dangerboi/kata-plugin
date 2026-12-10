// Generated from core/delegate-context.ts; edit there.
import { assignmentText, HANDLE_REPLY, LEAVE_OPEN, PROOF_MIN, type Binding } from "./model";
import { projectOf } from "./refs";
import { quote } from "./shell-lex";

// What a delegate is told when it starts: the Kata command it runs, how to report, close and reach its inbox.

// The kata command a bound delegate runs, pinned to its workspace, project and teammate.
export const delegateCommand = (executable: string, teammate: string, binding: Binding) =>
	`${quote(executable)} --workspace ${quote(binding.workspace)} --project ${quote(projectOf(binding.parent))} --teammate ${quote(teammate)}`;

export function delegateContext(executable: string, name: string, ref: string, teammate: string, binding: Binding, options: { inbox?: string; citesHandle?: boolean; context?: readonly string[]; parent?: string } = {}): string {
	const command = delegateCommand(executable, teammate, binding);
	return `You are subagent ${name}. ${assignmentText(ref, teammate)} It is claimed for you: do not run kata claim. Not an inherited KATA_REF; no --as or KATA_AUTHOR. Run Kata as: ${command} <command>\nBefore you finish, whatever the outcome, comment what changed, how verified, what remains: comment ${quote(ref)} --body-stdin <<'EOF'\n<report>\nEOF\nWhen verified, close it: close ${quote(ref)} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>' (commit:, test:, pr: merged, reviewed-paths:, external:). When you need someone: meta set ${quote(ref)} work.attention needs-human (or stuck). Leave it open if unfinished, on an unmerged PR (meta set ${quote(ref)} work.pr_url <url>) or if your task says "${LEAVE_OPEN}".${options.context?.length ? ` Context only: ${options.context.join(", ")}. Read them; do not claim, edit or close them.` : ""}${options.parent ? ` ${planParentLine(options.parent)}` : ""}${options.citesHandle ? ` ${HANDLE_REPLY}` : ""}${inboxLine(options.inbox)}`;
}

const planParentLine = (ref: string) => `${ref} is the lead's plan parent: read it, don't close it; the lead closes it.`;
const inboxLine = (address?: string) => address ? ` Your Kata inbox is ${address}; requests sent there reach you.` : "";

// A delegate that matched no plan item and named no ticket has no issue. Its
// context says so instead of sending it to one: the lead tracks the work.
export function untrackedDelegateContext(name: string, options: { inbox?: string; parent?: string } = {}): string {
	const issue = options.parent ? planParentLine(options.parent) : "you have no Kata issue.";
	return `You are subagent ${name}. The lead tracks this work; ${issue} Do not create, claim, close, comment on or edit Kata issues, even one an inherited KATA_REF names. Reading Kata is fine. Report your results in your reply.${inboxLine(options.inbox)}`;
}
