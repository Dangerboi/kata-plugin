---
type: Reference
title: Kata metadata keys and labels the plugins write
description: The Kata metadata keys and labels the plugins write to describe observed execution and plan state, and what each one means.
generated: { by: claude-code/claude-fable-5-2, at: "2026-12-04T07:40:38Z" }
---

# Metadata and labels

These keys describe observed execution and plan state. `work.*` belongs to the current writer; closed issues do not receive `work.*` updates.

| Keys | Purpose |
| --- | --- |
| `omp.auto_parent`, `pi.auto_parent`, `opencode.auto_parent`, `claude.auto_parent`, `codex.auto_parent`, `antigravity.auto_parent` | Typed boolean granting automatic-parent authority. Naming an explicit parent revokes that authority locally. |
| `omp.session_id`, `pi.session_id`, `opencode.session_id`, `claude.session_id`, `codex.session_id`, `antigravity.session_id` | Session identity for recovery and idempotency. On a delegated issue it holds the lead session, not the delegate's. |
| `omp.delegate_session_id`, `pi.delegate_session_id`, `opencode.delegate_session_id`, `claude.delegate_session_id`, `antigravity.delegate_session_id` | On a delegated issue, the id AgentsView lists the delegate's own session under: `omp:<id>` (the id in the delegate's session file header), `pi:<id>`, `opencode:<id>`, or `agent-<agentId>` for a Claude Code subagent. Written once the id is known, left on the issue after the delegate hands back or closes it, and removed only when an assignment is rolled back. Claude Code teammates and delegates that hold no issue get none. `kata list --meta omp.delegate_session_id=<id>` finds the issue a delegate worked. |
| `omp.workspace`, `pi.workspace`, `opencode.workspace`, `claude.workspace`, `codex.workspace`, `antigravity.workspace` | Pinned original workspace. |
| `omp.moved_to`, `pi.moved_to`, `opencode.moved_to`, `claude.moved_to`, `codex.moved_to`, `antigravity.moved_to` | On an automatic parent a plan left for another repo's project ([Work in another repo](oh-my-pi.md#work-in-another-repo)): the new parent's ref. Once every child is closed and none closed with work, the audit closes it as wontfix naming that parent instead of flagging it for review. |
| `pi.subagent_id`, `opencode.subagent_id`, `claude.subagent_id`, `codex.subagent_id`, `antigravity.subagent_id` | Child session identity and task reservation. |
| `claude.subagent_name`, `opencode.subagent_name`, `pi.subagent_name` | The name or description the lead gave the agent, set when it takes the issue. Unset when it had none (a pi child always has a name). |
| `claude.workflow_run`, `claude.workflow_agent`, `claude.workflow_name` | The Workflow run id, the agent's index in it and the script's `meta.name` (unset when the plugin did not read one), for a Workflow agent. Unset for any other delegate. |
| `codex.parent_agent`, `codex.status` | A Codex delegate's parent agent and its observed run state: `running` at assignment, then its exit outcome. |
| `omp.subagent_id`, `omp.parent_agent_id`, `omp.status` | OMP delegation identity and outcome. |
| `teammate` | The teammate that holds the issue, written on every claim and every delegate assignment. With the actor it is the ownership rule: another teammate's issue is refused, and a delegate's is handed back to the lead's teammate. A delegate's Kata MCP calls run as the MCP server's actor (the lead's), and an MCP claim writes no delegate teammate to this key; its MCP `kata_create`, `kata_comment` and request-sending `kata_notify` (on Kata releases after 0.24.0), and on Kata 0.27.0 and later its claim, close and other issue writes, carry the teammate in the call ([Limits](../explanation/limits.md)). |
| `omp.mission`, `pi.mission`, `opencode.mission`, `claude.mission` | The string `"true"` on a legacy mission issue: a closed issue an earlier version made to record an untracked delegate's run. The plugin reads it (the automatic parent's audit takes no evidence from it) and no longer writes it; new runs are comments on the plan parent. Such an issue also carries `<namespace>.mission_subagent_id` and, when the host said, `<namespace>.mission_agent`. |
| `todo.phase`, `todo.status`, `todo.removed` | Phase and plan state: pending, in_progress, blocked, completed, or abandoned. `todo.removed` is a separate boolean. |
| `todo.session` | The lead session that created the plan task, then the one that last started or blocked it (its holder). While the task is open and in progress or blocked, only that session (or a fork of it) may change it, until it releases the task, a fork that replaces it in the same process inherits it, or another lead takes it over. |
| (none) | An item naming a ticket (`<project>#<short_id>: <action>`) writes only `todo.status`, `work.attention` and `work.attention_msg` on that ticket, never `todo.phase`. The item-to-ticket record is kept in the session snapshot, not in Kata. |
| `work.attention`, `work.attention_msg`, `work.attention_session` | Guarded attention state where the adapter owns that transition. A block that cites a PR sets `needs-human` and `Waiting on review of <url>`. |
| `work.pr_url` | The PR a task is parked on, written by a block with `pr:<url>` on pi, Claude Code and OpenCode (on a ticket item, on its ticket). It stays after an unblock or a close. A task counts as parked on it only while it is blocked with `work.attention=needs-human`; omp's agent writes it with `kata meta set` itself, and a plan task with an `https` one may be marked done in omp's list while its issue stays open (`todo.status=completed`, `work.attention=needs-human`, `Waiting on merge of <url>`). |

Labels `omp-session`, `pi-session`, `opencode-session`, `claude-session` and `antigravity-session` identify automatic parents. `kata-plan` marks every plan task the plugin creates (a ticket item's ticket and the automatic parent never get it), so `kata ready --unowned --no-label kata-plan` leaves plan tasks out of a ready queue; a task an earlier version made gets it when the plugin creates it again. A plan task of a later phase is blocked (`kata create --blocked-by`, no metadata key) by every open plain task of the nearest earlier phase that has one, so `kata ready` lists it once that phase is closed or dropped; a task in the first phase, a flat plan and a ticket item have no such links, and the links are written when the task is created only. `needs-review` marks unverified work or rejected automatic closure. The automatic marker must be boolean `true`, not the string `"true"`. A legacy mission issue's marker is the string `"true"`.

A status report is not a close. Kata issue status and accepted close-event evidence determine completion. Qualified refs and original project/workspace routing are retained separately from display text.
