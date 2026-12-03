// Generated from core/delegate-context.ts; edit there.
import { assignmentText, HANDLE_REPLY, LEAVE_OPEN, PROOF_MIN, type Binding } from "./model";
import { projectOf } from "./refs";
import { quote } from "./shell-lex";

// What a delegate is told when it starts: the Kata command it runs, how to report, close and reach its inbox.

// The kata command a bound delegate runs, pinned to its workspace, project and teammate.
export const delegateCommand = (executable: string, teammate: string, binding: Binding) =>
	`${quote(executable)} --workspace ${quote(binding.workspace)} --project ${quote(projectOf(binding.parent))} --teammate ${quote(teammate)}`;

export function delegateContext(executable: string, name: string, ref: string, teammate: string, binding: Binding, options: { inbox?: string; citesHandle?: boolean } = {}): string {
	const command = delegateCommand(executable, teammate, binding);
	return `You are subagent ${name}. ${assignmentText(ref, teammate)} It is already claimed for you: do not run kata claim. Not an inherited KATA_REF; no --as or KATA_AUTHOR. Run Kata as: ${command} <command>\nBefore you finish, whatever the outcome, comment what changed, how verified, what remains (others may continue): comment ${quote(ref)} --body-stdin <<'EOF'\n<report>\nEOF\nWhen verified, close it: close ${quote(ref)} --done --message '<${PROOF_MIN}+ characters>' --evidence '<kind>:<value>' (commit:, test:, pr: merged, reviewed-paths:, external:). Set work.attention (meta set ${quote(ref)} work.attention <value>) to needs-human or stuck when you need someone. Leave it open if unfinished, waits on an unmerged PR (record it: meta set ${quote(ref)} work.pr_url <url>) or your task says "${LEAVE_OPEN}".${options.citesHandle ? ` ${HANDLE_REPLY}` : ""}${inboxLine(options.inbox)}`;
}

const inboxLine = (address?: string) => address ? ` Your Kata inbox is ${address}; requests sent there reach you.` : "";

// A delegate that matched no plan item and named no ticket has no issue. Its
// context says so instead of sending it to one: the lead tracks the work.
export function untrackedDelegateContext(name: string, options: { inbox?: string } = {}): string {
	return `You are subagent ${name}. The lead session tracks this work and you have no Kata issue. Do not create, claim, close, comment on or edit Kata issues, including one named by an inherited KATA_REF. Reading Kata is fine. Report your results in your reply.${inboxLine(options.inbox)}`;
}
