import { CallRefused, type Seam } from "./seam";

// A session that cannot be read is let through, like every lookup that fails.
export function install(seam: Seam): void {
	seam.before(async event => {
		const role = await seam.roleOf(event.sessionID);
		if (role.kind === "other") return;
		const { lead } = role;
		const reason = await lead.core.tools.refGuard(lead.contextOf(event.sessionID), { tool: event.tool, input: event.input });
		if (reason) throw new CallRefused(reason);
	});
}
