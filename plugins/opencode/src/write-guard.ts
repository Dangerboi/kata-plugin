import { guardCall } from "./guard-call";
import { CallRefused, type Seam } from "./seam";

// A session that cannot be read is let through, like every lookup that fails.
export function install(seam: Seam): void {
	seam.before(async event => {
		const call = guardCall(event.tool, event.input);
		if (!call) return;
		const role = await seam.roleOf(event.sessionID);
		if (role.kind === "other") return;
		const { lead } = role;
		const reason = await lead.core.tools.refGuard(lead.contextOf(event.sessionID), call);
		if (reason) throw new CallRefused(reason);
	});
}
