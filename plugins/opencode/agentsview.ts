// Generated from core/agentsview.ts; edit there.
// AgentsView keeps archive IDs namespaced for imported agent sessions.
export function archiveIdFor(agent: string, sessionId: string): string {
	return agent === "claude" ? sessionId : `${agent}:${sessionId}`;
}

export function labelArgs(archiveId: string, label: string): string[] {
	return ["session", "label", archiveId, label];
}

// Hosts call this from their detached-process hook. A missing binary or a
// rejected label is deliberately ignored: AgentsView is an optional index.
export function shouldLabel(env: (name: string) => string | undefined): boolean {
	const off = env("KATA_AGENTSVIEW_LABELS") ?? env("KATA_AGENTSVIEW");
	return !["0", "false", "off", "no"].includes((off ?? "").trim().toLowerCase());
}
