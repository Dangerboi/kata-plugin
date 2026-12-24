---
type: Reference
title: Antigravity CLI Kata plugin
description: The Antigravity command-hook adapter's task.md mirroring, delegate binding, shell and ref guards, prompt injection and stop reminders.
generated: { by: omp/claude-sonnet-5-6, at: "2026-12-24T02:26:42Z" }
---

# Antigravity CLI

`kata-antigravity` is a command-hook plugin for the Antigravity CLI (`agy`). Its hook, `hook.mjs`, is bundled from `src/hook.ts` and the shared core, and agy runs it with `node`: Node 22 or later must be on the `PATH` agy starts its hooks with. Install it with `agy plugin install plugins/antigravity`. Kata's own hook (`kata agent-hook install antigravity`, Kata 0.25.0 or later) supplies the Kata contract and starts session attention; the plugin injects neither unless `KATA_ANTIGRAVITY_CONTRACT` is on ([Attention and resume](#attention-and-resume)). On the lead's first event of a conversation the plugin reads whether that hook is installed; when it is not (and the switch is off), the first step it injects ends with `Kata's contract hook for Antigravity is missing: <what to run>.`, once per conversation: a recheck shows it again only when its line differs from the last one shown (for example after Kata's hook state changed). The same first event says once, in that step, when Kata cannot be run, is below the minimum version or is unreachable; the check runs again at the first event after an idle gap of 10 minutes (agy sends no SessionStart for a resume), and a conversation does not repeat a notice it already gave. Each section of an injected step (rules, plan, inbox, a subagent's assignment) is injected again only when it changed, so the plan rules go in once per conversation.

agy runs the hook once per event, as its own process. Each run loads what the core saved for the root conversation (`rootConversationId`) from `PLUGIN_DATA`, or `${XDG_STATE_HOME:-~/.local/state}/kata-antigravity` when unavailable, runs the core for the event, and saves it again. A lead and its subagents share one saved state; their events take turns on a lock. Files of conversations untouched for 30 days are removed at a lead's SessionStart, the current conversation's never. The core owns the plan, its parent issue, delegate binding and settlement, the inbox and the ref guard, as on the other hosts; the hook reads agy's payloads and shapes its answers. The payload fields and tool names it reads are those agy 1.5.23 sends; the hook was run live (nine scenarios passed with Kata 0.27.0).

## Answers

agy denies a tool when a `PreToolUse` answer has no `decision`. The hook answers `{"decision": "ask"}` to every call it lets through, `{"decision": "ask", "overwrite": {…}}` to one it rewrites, and `{"decision": "deny", "reason": "…"}` to one it refuses. A hook that fails answers `ask`, so the call runs untracked. A PreToolUse hook that prints `{}` makes agy 1.5.25 deny the tool ("tool call denied by pre-tool hook"); one that prints nothing does not. agy abandons a hook that runs past about 30 seconds and runs the tool, so the `kata show` that checks a ticket item before it is ticked is cut off at 10 seconds (for a `kata` that is one process; a wrapper script whose child keeps the output open runs to the event's 20-second budget) and the tick is answered `ask`.

## The plan

The lead's `<artifactDirectoryPath>/task.md` is its plan. Checklist lines, bare or after a bullet (`-`, `*`, `+`) or a number (`1.`, `1)`), become plan items: `[ ]` pending, `[/]` in progress, `[x]` done; a heading names the phase of the lines below it. An item that starts with `<project>#<short_id>:` works that existing ticket.

- `PreToolUse` of `write_file` or `edit_file` on `task.md` works out the file the call leaves (`Content`, `Target`/`Replacement`, or `Edits: [{Target, Replacement}]`) and refuses `[x]` on an item whose issue is still open, `[x]` on an item the list did not hold before, a title listed twice, or a list that leaves out an item still open in Kata (one [somebody else holds](closing-rules.md) may be left out). An item that names a ticket may be ticked while the ticket is open; the ticket stays open. A step that only waits for review or merge of its PR may be ticked once `kata meta set <ref> work.pr_url <url>` records the PR; its issue stays open until the merge. A ticket another name owns refuses the tick; on Kata 0.27.0+ a lead is also told the `kata claim` command (plus the teammate's `meta set` for a session with a teammate) if the ticket was assigned to it on a local Kata's page. It creates nothing.
- `PostToolUse` of that call, without an `error`, mirrors the file as it now is: new items become issues under the plan's parent, removed or changed ones follow. The mirror reads the file on disk, so a write that did not happen creates nothing.
- A `task.md` that cannot be read after an edit mirrors nothing, and the agent is told to save it again.
- A subagent's own `task.md` is not mirrored.

## Subagents

- `PreToolUse` of the lead's `invoke_subagent` matches `Prompt` against the plan. A prompt that quotes an item's exact title or names its ref works that item ([naming rules](../how-to/work-a-ready-queue.md)); a call the core refuses (an item another session holds) is denied with the reason; any other subagent runs untracked.
- `PostToolUse` reads the child's `conversationId` from `result` (`Created the following subagent:` followed by JSON) and binds that conversation to the item. A `result` that does not parse leaves the child untracked.
- A child's events carry its own `conversationId` and may carry the lead's as `rootConversationId`; when that field is absent, the hook uses the association recorded at binding. Its prompt gets its assignment, its `kata` commands run under its own teammate, its `send_message` to the lead is its report (a question it sends for guidance counts too, until the child runs again), and its `Stop` ends it. A child that runs again after its `Stop` (the lead answered its question) resumes its item: its first tool call takes off the hand-back's marks, and the report it sends then follows the question on the issue. The lead's next stop hands its work back.
- An untracked child's `Stop` binds the lead's conversation so its report can go on the plan parent. When that bind fails or runs out of the event's wait, the hook starts `hook.mjs --drain <root>` detached: for at most 30 seconds it binds the lead and posts the report, holding the conversation's lock for at most 10 seconds at a time, with a pause between holds, and stepping aside while a waiting lead event keeps polling for it, so a lead event still gets the lock within its 16-second wait. With Kata down throughout, the report waits for the lead's next event.

## Shell and repository writes

- A tool call that writes no `task.md`, starts no subagent and runs no command naming `kata` or the configured executable asks Kata nothing: the hook restores the saved session, so the ref guard, the folder notes and the command route work from what was last saved, and deferred closes and parent checks wait for the next prompt, plan write, Kata command or `Stop`. The first event of a conversation and the first after an idle gap still ask, as does a saved claim still to qualify or a plan a claim moved, and a subagent that is unknown, restarted or not yet assigned. A plan moved in Kata since the last event that asked is not known to the ref guard until one asks again. The `kata version` check is kept for 10 minutes for the executable's path, size and modification time, so a version-manager shim whose Kata changed keeps the earlier release that long.
- `run_command`: a `kata close` gets the conversation's transcript pair (`KATA_TRANSCRIPT_AGENT=antigravity`); a child's Kata commands are pinned to its teammate. `PostToolUse` reads the exit code from the `Command exited with code N.` line of `result` (agy leaves `error` empty when a command fails); without that line the result proves nothing.
- A Git commit, merge, tag or notes message, or a `write_file`/`edit_file` into the workspace, that names a Kata ref the session knows is refused.

## Prompts and stops

- `PreInvocation` injects, as `injectSteps: [{systemMessage: {systemMessage: …}}]`, the plan rules, the plan with its refs, the inbox, and a child's assignment, when they changed since the conversation's last injection. With `KATA_ANTIGRAVITY_CONTRACT` on, the lead's first injection also carries the contract the plugin supplies, when SessionStart did not. A plan or an inbox that becomes empty sends one line saying so.
- The lead's `Stop` hands back finished subagents. When the turn ended fully idle (`fullyIdle` not `false`, not cancelled, no continuation) and open items remain, it answers `{"decision": "continue", "reason": …}`, at most three times in a row. A reminder waits for the lead to make progress (a tool call) before the next one, and the count starts again at the first model invocation after a turn that ended with no reminder owed, since agy sends no event for the person's prompt.

## Attention and resume

- Kata's attention starts at SessionStart. It ends only through a launcher `EXIT` trap that runs `kata attention-hook end`: agy has no session-end hook, so Kata's `status` shows `attention_end` as not configured for Antigravity.
- agy has no session-end event, so the plugin does not mark an automatic parent when a conversation stops: one with open tasks keeps its `work.attention` and labels, and an empty one stays open. `kata list --label antigravity-session --status open` lists them. The plugin gets no request text either, so a parent is titled from the plan's first task, else `antigravity session <short id>`.
- SessionStart does not fire when a conversation is resumed with `--conversation`. The plugin does not depend on it: its state is keyed by the conversation, and Kata's hook is read again at the first lead event after the conversation sat idle for 10 minutes, which is how a resume looks to the plugin. A status Kata could not give is never reported as a missing hook; it is tried again at most once a minute.
- Rerun `kata agent-hook install antigravity` after upgrading Kata.
- `kata agent-hook install antigravity --contract=false` (Kata 0.26.0 or later) installs attention only. With `KATA_ANTIGRAVITY_CONTRACT` off the plugin supplies no contract in its place, so the first plan step reports the hook missing: `attention only (user) — set KATA_ANTIGRAVITY_CONTRACT=on, or run kata agent-hook install antigravity`.
- With `KATA_ANTIGRAVITY_CONTRACT` on, the lead's SessionStart of a new conversation reads `kata agent-hook status antigravity` and decides each feature on its own ([the rule](../how-to/use-with-kata-agent-hooks.md#plugin-opt-in-for-what-katas-hook-leaves-out)). Where Kata's hook supplies no contract, or attention only, the plugin injects the contract at that SessionStart (`injectSteps`), once per conversation. Where it supplies no attention, the plugin starts the attention of `KATA_REF` there (`kata agent-hook attention-native antigravity start`, generation an inherited `KATA_SESSION_ID`, else `antigravity-<conversation>`) and never ends it: the launcher's `EXIT` trap does, as for Kata's hook. A `--conversation` resume fires no SessionStart, so there the launcher starts attention. Where Kata could not report the hook, or reports it `outdated`, the plugin supplies nothing for that feature and the first plan step says so. The plugin supplies neither to a subagent's conversation, bound or not (Kata's own hook may still supply its contract). agy names the lead's SessionStart by a `rootConversationId` equal to its own `conversationId`; a payload that carries no `rootConversationId` cannot be told from a subagent's, so the plugin supplies neither for it, and its first plan step says so only where Kata's hook is missing, as with the switch off; a rootless subagent cannot be told apart and sees the same line (plan binding and routing of subagents are unchanged). The switch drops the missing-hook line, except for a payload without `rootConversationId`.

## Settings

The plugin has no settings file. Its variables must be in the environment agy starts its hooks with; each hook is a process of its own, so a change takes effect at the next event. The registry is the core's (`core/settings.ts`); a variable it cannot read counts as unset, with its default.

| Setting | Scope | Default | Variable | Order | Effect |
| --- | --- | --- | --- | --- | --- |
|  | shared | none | `KATA_REF` | — | Plan parent that wins over the session's own. |
|  | shared | none | `KATA_TEAMMATE` | — | Optional lead teammate. |
|  | shared | none | `KATA_AUTHOR` | — | Existing actor. |
|  | shared | none | `KATA_DEFAULT_PROJECT` | — | Existing Kata project that collects the plans of folders without a project. |
|  | shared | none | `KATA_CONTRACT_SOURCE` | — | A file whose text replaces the contract the plugin supplies; no effect while Kata's hook supplies the contract, which is always the case with `KATA_ANTIGRAVITY_CONTRACT` off. |
|  | shared | on | `KATA_REF_GUARD` | — | `off`, `0`, `false` or `no` stops the refusal of writes and Git messages that name a Kata ref; `block`, `1`, `true`, `on` and `yes` keep it. Case and surrounding spaces are ignored. |
|  | shared | on | `KATA_AGENTSVIEW_LABELS` | — | No effect on Antigravity: the plugin puts no labels on its AgentsView sessions. |
|  | shared | none | `KATA_INBOX_USER` | — | The session's inbox address, `<actor>/<name>`. None is derived on Antigravity: unset, neither the lead nor its subagents read an inbox. A bare `<actor>` is a personal inbox: the session reads none and says so once. |
|  | shared | `15` | `KATA_INBOX_POLL_SECONDS` | — | Seconds between inbox checks. |
|  | shared | none | `KATA_CLOSE_TRANSCRIPT_ENABLED` | — | Never set by the plugin. A value in the environment that launches the host overrides Kata's `[close.transcript]` config (`false` stops closes recording the session); unset or empty, Kata's config decides. |
|  | shared | none | `KATA_HTTP_TIMEOUT` | — | Kata's own per-request wait for a slow daemon (`30s`, `2m`); Kata 0.27 waits at least 11 s for a remote request and 15 s for a claim. |
|  | host | `kata` | `KATA_EXECUTABLE` | — | The Kata executable the hook runs. |
|  | host | none | `KATA_ANTIGRAVITY_DEBUG` | — | A file the hook appends the errors it survives to, one line each; `off`, `0`, `false` or `no` is no file. Without it those errors are dropped. |
|  | host | off | `KATA_ANTIGRAVITY_CONTRACT` | — | `1`, `true`, `on` or `yes`: the plugin supplies the contract and starts the session attention of `KATA_REF` where Kata's hook does not ([Attention and resume](#attention-and-resume)). Off, both are left to Kata's hook. |

A leading `~/` in a path setting (the executable, the debug file, the contract source) that a variable sets is the home folder. An error Kata gives because of a configured ref, default project or teammate (`KATA_REF`, `KATA_DEFAULT_PROJECT`, `KATA_TEAMMATE`) ends with `check` and the name it was set under, with its value.

## Limits

- agy sends no `Append` argument on `write_file` or `edit_file` (seen live: `Path`, `Content`, `Overwrite`, `Target`, `Replacement`, `ArtifactMetadata`); `Content` is the whole file. `{}` to every event other than `PreToolUse` had no effect on the run. `injectSteps` and the `Stop` answer `{"decision": "continue", "reason": …}` are the shapes [agy's hook docs](https://antigravity.google/docs/hooks/) give, not yet seen in a run.
- The capture has no subagent of a subagent and no child `Stop` with `fullyIdle: false`. The hook runs a child's own subagents untracked and does not end a child that stops with `fullyIdle: false`; neither is observed.
- A `task.md` changed by `run_command` (`sed -i`, `rm`, say) is not mirrored then: the next `write_file` or `edit_file` of it is gated against the list the plugin last mirrored (the file on disk before the first mirror), and mirrors the file it leaves.
- An event gets 20 seconds in all, under agy's limit of about 30: past it the hook answers as if it had no objection (`ask` for a `PreToolUse`, `{}` otherwise) and ends, whatever Kata is still doing, and the event saves nothing: its changes to the saved state are lost. An event whose own work has returned before the budget ends is waited for through its save, which is bounded. The work Kata's calls queue for an event is waited for within that budget only.
- An event that waits more than 16 seconds for another event of the same conversation is let through untracked: a `PreToolUse` answers `ask`, and a `PostToolUse` mirrors or binds nothing.
- A child's `Stop` is recorded as a normal end; the capture shows no failed child.
- The plugin knows only the hooks `kata agent-hook status antigravity` reports. A Kata hook agy loads from a file that status does not see is invisible to it, so with `KATA_ANTIGRAVITY_CONTRACT` on the session gets that feature twice: remove that hook, or leave the switch off.
