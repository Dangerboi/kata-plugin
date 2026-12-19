---
type: Reference
title: Codex plugin reference
description: Configure and use Kata's native Codex adapter for plans, delegates and command hooks.
generated: { by: codex/gpt-6.2-sol, at: "2026-12-04T23:50:24Z" }
---

# Codex reference

The `kata-codex` plugin stores Codex plans and delegate state in `PLUGIN_DATA/session/<session_id>.json`. It runs as Codex command hooks, which need Bun 1.4 or later. Install the plugin from the repository marketplace, enable Codex's plan tool, and install Kata's native hooks.

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Set `[tools.update_plan] enabled = true` in Codex's `config.toml` and trust the plugin's hooks in `/hooks`. Plugin hooks run with no `[features]` entry in `config.toml` (Codex 0.174.0). Rerun `kata agent-hook install codex` after upgrading Kata (Kata 0.26.0 changed the SessionEnd timeout to 3 s).

Every hook starts through `src/run.sh`, which tries each Bun in turn (the PATH Codex gives hooks, then `$BUN_INSTALL/bin`, `~/.bun/bin`, `/opt/homebrew/bin` and `/usr/local/bin`) and runs the first that is 1.4 or later, so an old Bun on the PATH does not hide a newer one in an install folder. When no Bun 1.4 or later is found, SessionStart says so in a `systemMessage`, and `Bash`, `apply_patch` and `update_plan` calls, and a subagent's Kata MCP writes (`kata_create`, `kata_comment`, `kata_notify`, `kata_close`, `kata_claim`), are denied until Bun is installed (the Kata guards cannot run without it); every other hook prints nothing. A GUI-launched Codex or a Bun under an unusual folder is the usual cause: put Bun on the PATH Codex starts with.

## Settings

The plugin has no settings file. Its variables must be in the environment Codex starts its hooks with; a change takes effect at the next hook, and a session that is already running keeps reading what it started with only where noted. Codex has no `/kata status`: a `KATA_CODEX_DELEGATES` or `KATA_REF_GUARD` value the plugin cannot read counts as on. Both read `off`, `0`, `false` or `no` as off. `KATA_CODEX_CONTRACT` reads `1`, `true`, `on` or `yes` as on, and any other value as off.

| Setting | Scope | Default | Variable | Order | Effect |
| --- | --- | --- | --- | --- | --- |
|  | shared | none | `KATA_REF` | — | Plan parent that wins over the session's own. |
|  | shared | none | `KATA_TEAMMATE` | — | Optional lead teammate. |
|  | shared | none | `KATA_AUTHOR` | — | Existing actor. |
|  | shared | none | `KATA_DEFAULT_PROJECT` | — | Existing Kata project that collects the plans of folders without a project. |
|  | shared | on | `KATA_REF_GUARD` | — | `off`, `0`, `false` or `no` stops the refusal of writes and Git messages that name a Kata ref; `block`, `1`, `true`, `on` and `yes` keep it. Case and surrounding spaces are ignored. |
|  | shared | on | `KATA_AGENTSVIEW_LABELS` | — | `off` (also `0`, `false`, `no`) stops the labels the plugin puts on AgentsView sessions. |
|  | shared | none | `KATA_INBOX_USER` | — | The session's inbox address, `<actor>/<name>`; derived when unset. A bare `<actor>` is a personal inbox: the session reads none and says so once. |
|  | shared | `15` | `KATA_INBOX_POLL_SECONDS` | — | Seconds between inbox checks on tool results; `0` checks on every result. |
|  | shared | none | `KATA_CLOSE_TRANSCRIPT_ENABLED` | — | Never set by the plugin. A value in the environment that launches the host overrides Kata's `[close.transcript]` config (`false` stops closes recording the session); unset or empty, Kata's config decides. |
|  | shared | none | `KATA_HTTP_TIMEOUT` | — | Kata's own per-request wait for a slow daemon (`30s`, `2m`); Kata 0.27 waits at least 11 s for a remote request and 15 s for a claim. |
|  | host | `kata` | `KATA_CODEX_EXECUTABLE` | — | The Kata executable the hooks and `status.ts` run. |
|  | host | none | `KATA_CODEX_DEBUG` | — | A file the plugin appends the errors it survives to, one line each; `off`, `0`, `false` or `no` is no file. Without it those errors are dropped. |
|  | host | on | `KATA_CODEX_DELEGATES` | — | `off` leaves a spawn whose `task_name` names no plan item untracked ([Delegates](#delegates)). |
|  | host | off | `KATA_CODEX_CONTRACT` | — | On, the plugin supplies the contract and the session attention of `KATA_REF` where Kata's hook does not ([Kata's hook](#katas-hook)). Off, both are left to Kata's hook. |

These are not settings of the plugin: variables it reads from the environment, or reads and ignores:

| Variable | Default | Effect |
| --- | --- | --- |
| `KATA_CONTRACT_SOURCE` | none | A file whose text replaces the contract the plugin supplies; it has no effect while Kata's hook supplies the contract, which is always the case with `KATA_CODEX_CONTRACT` off. |
| `KATA_CODEX_HOOK_BUDGET_MS` | none | Milliseconds a hook plans to run, when that is less than its default (8 s; 2.5 s for SessionEnd). Never raises the budget, and Codex's own timeouts are unchanged; it exists so a test can reach a hook's deadline quickly. Below about 4000 the hook's fixed reserves leave it no time to work. |
| `PLUGIN_DATA` | set by Codex | Where session state is written. When unset, `$XDG_STATE_HOME/kata-codex`, else `~/.local/state/kata-codex`. |
| `XDG_STATE_HOME` | `~/.local/state` | Base of the fallback state folder above. |
| `CODEX_HOME` | `~/.codex` | Where `status.ts` and the update_plan notice look for `config.toml` and the plugin's data folder. |
| `BUN_INSTALL` | | One of the folders `run.sh` searches for Bun. |

## Plan

The plugin observes the whole `update_plan` list on every call. After Codex returns `Plan updated`, it mirrors new and changed steps into Kata and sends the rendered Kata plan, refs included, in `PostToolUse`. Within each phase the plan shows the steps the last list names in that list's order, so a reorder changes it with no write to Kata; steps the list does not name (a subagent's, an earlier closed one) keep their places. Duplicate step text is refused, and so is a new step sent as `completed`: send it `pending` first. A step marked `completed` is refused while its Kata issue is open. Close the issue with evidence first. A regular step with a `work.pr_url` saved (`kata meta set <ref> work.pr_url <url>`) is the first exception: it is accepted and shown as waiting on the merge, its issue stays open, and Stop no longer lists it; a step with a PR URL that is not yet completed is listed with a hint to do this. A step that names a ticket is the second exception: its last open step is accepted while the ticket is open, and the ticket stays open until you close it (a subagent must close its own assigned ticket first). A ticket another name owns refuses the step; on Kata 0.27.0+ a lead is also told the `kata claim` command (plus the teammate's `meta set` for a session with a teammate) if the ticket was assigned to it on a local Kata's page. Codex has no cancelled status, so removing an open step is refused until the issue is closed as wontfix or the step is sent back in the list.

What the model already holds is not sent again. Codex keeps every `additionalContext` of SessionStart, UserPromptSubmit and PostToolUse as a message of its own, so the plugin sends the `update_plan` rules and the plan once and again only when they differ: the first prompt after SessionStart carries nothing new, a prompt after an accepted `update_plan` carries no plan, and a close made in Kata (a `kata close` the lead ran, or a delegate's) makes the next prompt send the plan again. A plan that becomes empty sends one line saying so. A SessionStart whose `source` is `resume`, `clear` or `compact` sends the rules and plan again, since the model's context was reset, and so does the PostCompact hook, which Codex runs after every compaction (`manual` or `auto`): it prints nothing and only forgets what was sent. No compaction happened in the live run, so neither `compact` nor PostCompact is live-confirmed. The hooks that carry context (SessionStart, UserPromptSubmit, PostToolUse and SubagentStart) set `additionalContextLimit` to 6000 tokens, up from Codex's default of about 2500, so a long plan is not cut to a preview. The lines the core owes the lead once (a delegate's finding, one that failed or ran untracked, a plan item a spawn made) come with the lead's next prompt and a blocking Stop reason, as well as after an `update_plan`; each is told once, and a subagent's hooks never carry them. A delegate gets its assignment at `SubagentStart` and again only at a later `SubagentStart` of the same agent.

## Delegates

Tracked delegation needs the spawn tool that takes a `task_name`, which Codex offers with `multi_agent_v2` (`codex --enable multi_agent_v2`, or `[features] multi_agent_v2 = true`; `codex features list` shows its state). Whether it is on by default depends on the Codex version. Without it the spawn tool (`multi_agent_v1`) has no `task_name`: the spawn call reaches no hook, the delegate gets no issue and the lead keeps the item. Codex still returns the delegate's answer to the lead, and the plugin posts the delegate's report as a comment on the lead's plan parent (or on an automatic parent made for delegates when the plan has none); the lead's instruction says so. With it, Codex's spawn tool requires `task_name` and asks to be lowercase letters, digits and underscores. To delegate a plan item, set `task_name` to the item's ref with every other character written as `_`: `kata-plugin#ab12` becomes `kata_plugin_ab12`, and the entire encoded ref must match. Any other `task_name` makes a new plan item of that name, in the phase "Codex subagents" under the plan parent, when the child starts: a spawn named `reader_one` gets an item titled `reader_one`, and a second spawn of the same name reuses the item once the first child has handed it back; while the first child still holds it, the second child gets no item of its own and is told the lead tracks the work. If Kata cannot give the plan at the spawn, the spawn makes no item and runs untracked. In a session with no plan parent the core makes the item the way it does for a `Kata task:` line. There is no per-run cap on these items.

`KATA_CODEX_DELEGATES=off` leaves such a spawn untracked: no item, no assignment, and its Kata commands still run under its own teammate. Spawns through the older `multi_agent_v1` runtime (`spawn_agent`) are not tracked; delegation is tracked only through `collaborationspawn_agent`. A delegate’s own `update_plan` is refused because its plan is the lead’s. This is where Codex differs from the other hosts: the plugin reads no item title, no ticket outside the plan, and no "leave the Kata issue open" line in the message.

The spawn tool that takes a `task_name` is `collaborationspawn_agent`, which comes with `multi_agent_v2`; on Codex 0.179.0 with it off, the spawn tool has no `task_name`. A lead's spawn gives its child the path `/root/<task_name>`. At `SubagentStart` the plugin reads that path from the first line of the child's rollout and binds the child to the spawn with that exact path, and a new spawn of the same `task_name` replaces a spawn whose child never started (one Codex rejected, for example). A spawn that names an item another spawn still waiting for its child reserved is refused until that child starts or a minute has passed. A spawn that names an item another subagent holds is refused with a line to wait or name another open item. A child whose rollout can't be read, and a spawn made by a subagent, are untracked. A bound child receives its issue, teammate and assignment instructions at `SubagentStart`, and its shell calls run Kata under that teammate. `SubagentStop` records the final assistant message; Codex reports no outcome, so the run is recorded as ended. The stop of an untracked child whose report goes on the plan parent then binds the lead's session and posts the report within the hook's time; when that bind fails or runs out of time, the report waits for the lead's next event. A lead's spawn with a `task_name` is a guarded call: when the hook cannot reserve the item (the session lock stays held for the hook's whole wait, or the hook runs out of time or fails first) it denies the spawn with `Kata could not reserve the item` and the reason, and the lead retries; one cut off after the item was reserved says the hook could not finish and to retry the spawn. A spawn whose input cannot be read is denied too. With `KATA_CODEX_DELEGATES=off` a name that does not end in a Kata short id reserves nothing and is never denied. The launcher's Bun-missing fallback (`run.sh`) lets a spawn through unreserved, like a hook that never ran: without Bun there is no plugin. A child whose `SubagentStart` found the lock held is bound at its next event instead (a tool call, its stop): the hook reads the first line of the child's rollout, which must name the child (`id`), this session (`parent_thread_id`) and a path of exactly `/root/<task_name>`, and takes the item from the spawn's reservation when one survives (a minute at most), else from the `task_name` as the spawn would have. A child whose rollout shows none of that is recorded as untracked, its report goes on the plan parent, and the lead is told in its next hook's system message. A `SubagentStop` that cannot get the lock (an empty report too, so its exit still lands) writes its report, with the stop's `turn_id`, to `<session>.missed/<agent>-<turn>.json` beside the session's state file, without the lock. It is taken in only by a hook that guards nothing: the lead's `UserPromptSubmit`, `Stop` and `SessionStart`, and a subagent's `SubagentStart`, `SubagentStop` or unguarded event; never the `PreToolUse` of a guarded tool (`Bash`, `apply_patch`, `update_plan`, a spawn), a fast `PostToolUse` or `SessionEnd`, so another child's settlement never costs a guarded tool its answer. A `SubagentStop` cut off at its deadline after it got the lock leaves its report the same way. Spilled and live stops go through one rule, over the last 32 turns the session saved for each agent (the starts and the stops): a stop for a turn already taken in changes nothing; one for a turn that began before the latest is that run's own report, held and posted ahead of the run going on, or, when the record has finished, posted where its reports go without resuming it (a start never moves back to an older turn); one for a finished child with a turn not seen before starts it over as its next start would; any other ends the run. The hook marks the file taken in the saved state once the stop was applied, and deletes it after the save, so a hook cut off in between posts nothing twice; a half-written file (not ending in `.json`) is left alone. A stop of an earlier turn that reaches the hook after the next turn's start posts its report ahead of that turn's and does not end it. A late stop of an older turn after a later turn finished is posted where the agent's reports go (its item, or else the lead's plan parent) without resuming the agent; with no plan parent yet it is kept like a stop that missed the lock, and the next hook that takes spilled stops posts it. A kept stop whose post failed five times, or that waited 24 hours, is dropped by the lead's next hook, which tells the lead which subagent's report was lost; waiting for the plan parent is not a failed try. A finished child whose next turn's `SubagentStart` was missed is resumed (or, with nothing to resume, started over) at its next event, or when its spilled stop is taken in, before that stop is applied; a child whose start ran out of time before its item was decided is decided again at its next event from its rollout. A `SubagentStart` of an agent id the plugin already knows goes on with that record: a finished one that has something to resume (an issue it was assigned, or a plan-parent comment its report went on) runs again under the same teammate and parent, and its next report is posted as a follow-up; one with nothing to resume starts over as a new run. The last `turn_id` of each agent's start and stop is saved in the session's state, and a start or stop that repeats it (Codex delivering the same hook twice) changes nothing. Unfinished work is settled by the shared core on the lead's next stop or session end.

## Shell and ref guard

A delegate's `kata` commands receive its assignment workspace, project, teammate, and Codex transcript identity. Codex reports a `Bash` result as its output text only, so the plugin passes the core no exit code for it. The plugin refuses `--as` and identity-variable overrides in delegate Kata commands. `Bash` and `apply_patch` calls pass through the shared Kata ref guard, which refuses putting a known Kata ref into repository content or a Git message.

A tool reply that is plain text (an error, for one) is read as text and nothing more: it shows nothing of the server's shape, so that server is not taken for another's, and it binds nothing. A plain-text refusal that says `teammate` is not a property still marks the server as another's: on a create or comment the server is no longer Kata's for the session and all its calls go as written, while on a claim, close or other extended write the refusal only stops the extended writes (they run as written for the session) and the server's create, comment and notify keep the teammate. Kata's MCP tools reach the hooks as `mcp__<server>__kata_<verb>` (Codex 0.174.0), for the lead and for a delegate, with the result as `{content, structuredContent}`. The hooks match any tool whose name ends in `kata_<verb>` for one of Kata's verbs, whatever the server is called. A delegate's `kata_create`, `kata_comment` and `kata_notify` calls, and on Kata 0.27.0 and later its `kata_claim`, `kata_close` and the other issue writes (`kata_edit`, `kata_edit_comment`, `kata_move`, `kata_set_deadline`, `kata_set_label`, `kata_set_metadata`, `kata_set_schedule`, `kata_delete`, `kata_reopen`, `kata_restore`, `kata_assign`, `kata_unassign`), get the delegate's `teammate` through `updatedInput`; Codex 0.174.0 applies `updatedInput` to an MCP call as it does for `Bash` (seen live: a delegate's `kata_comment` sent without `teammate` reached Kata with the delegate's teammate). The lead's MCP `kata_claim` adopts the plan parent and its `kata_close` is seen, like their shell forms. A server whose `kata_create` or `kata_comment` answers with another shape than Kata's is learned as not Kata's, and its tools get no teammate; what the plugin learned, and the Kata version it last saw, is kept in the session's state file, so it holds across hooks. Without a known version of 0.27.0 or later, a delegate's claim, close and other issue writes are left as written; without Bun the launcher refuses them for a subagent like the rest.

A subagent's Kata MCP write is refused, like its `Bash`, when the hook itself fails, since it could not be put under the subagent's teammate; the lead's call goes through.

An allow from a hook does not lift Codex's sandbox: a rewritten command still runs inside it.

When `KATA_INBOX_USER` is unset and Kata confirms the actor, the shared core derives a session inbox; the plugin passes that address to bare `kata inbox` commands and delegates. An explicit `KATA_INBOX_USER` takes precedence.

## Kata's hook

Codex's native `kata agent-hook install codex` hook supplies the contract and session attention. The plugin adds plan, delegate and inbox context. With `KATA_CODEX_CONTRACT` off it never adds the contract: `kata agent-hook install codex --contract=false` (Kata 0.26.0 or later) installs attention only and leaves Codex with no contract.

With `KATA_CODEX_CONTRACT` on, the lead's SessionStart reads `kata agent-hook status codex` and decides each feature on its own ([the rule](../how-to/use-with-kata-agent-hooks.md#plugin-opt-in-for-what-katas-hook-leaves-out)):

- **Contract.** Where Kata's hook supplies none, or supplies attention only, the plugin sends the contract with the lead's SessionStart context, and again after a compaction or a SessionStart whose `source` is `resume` or `clear`.
- **Attention.** Where Kata's hook supplies none, the plugin starts the attention of `KATA_REF` at each lead SessionStart and ends it at the lead's SessionEnd, with `kata agent-hook attention-native codex start|end --session <session_id>`. The generation is an inherited `KATA_SESSION_ID`, else `codex-<session_id>`, so the start and the end, two hook processes, have one owner. Without `KATA_REF` nothing is called.
- **Unclear.** Where Kata could not report the hook, reports it `outdated`, or reports attention in part (only SessionStart or only SessionEnd configured across the user and project scopes; the `attention` row and the warning name the missing direction and the repair), the plugin supplies nothing for that feature and the SessionStart `systemMessage` says so.

A subagent gets neither the contract nor an attention call. The switch also drops the startup line about a missing contract hook. A Kata hook that Codex loads from a file `kata agent-hook status codex` does not report is invisible to the plugin, so with the switch on the session gets that feature twice ([limits](../explanation/limits.md#codex)).

## Time and the session lock

Codex gives a hook 10 s (SessionEnd 3 s). Each hook plans for 8 s (SessionEnd 2.5 s) and has one deadline: before any work starts its answer is already decided as the safe one (a guarded tool (`Bash`, `apply_patch`, `update_plan`, a subagent's Kata MCP write) refused, anything else no answer), the work only replaces it, and at the deadline the hook tries to save what it had decided, gives up the lock, prints whatever answer stands, says on stderr that it ran out of time, and ends. While it waits on Kata, the state file or the lock, a guarded tool is never let through unchecked, and so is one whose hook dies on an uncaught error, or whose input cannot be read as JSON but still shows a `tool_name` and an event of a guarded PreToolUse (input with no readable `tool_name` prints nothing); a hook whose process is blocked outright (a hung mount in a synchronous call, say) cannot be covered. Waiting for the session's state lock uses the same budget, and a hook that could not get the lock at all prints one stderr line naming what it skipped (a guarded tool is denied instead). The denial of a guarded tool says why and where, in a fixed sentence with no command, path or error text: a hook that waited out the lock says another Kata hook held the session's lock for that many milliseconds (counted from when the wait began), and one cut off at the deadline or failed after it got the lock says it ran out of time or failed and which step it was in (`lock`, `load`, `session start`, `inbox`, `hook`, `ref guard`, `shell route`, `plan guard`, `spawn reserve`, `bind` or `save`) and how many milliseconds it had run; the error's own text goes to stderr only. A retry once the other hook is done goes through. Every write of the state file goes through one queue and lands only while the hook still holds the lock. A lead's Kata claim or close, through the shell or MCP, is waited for until it has been adopted before the hook saves. The lock is a folder created with its owner in it and moved into place; one whose owner has gone, or that is older than 30 s, is reaped. A saved state that cannot be parsed is moved to `<file>.corrupt-<time>` and the session starts again; one that cannot be read is an error. The Stop reminder counts the session's reminders since the user's last prompt, so a second one after the model made progress reads 2/3.

An accepted `update_plan` that Kata did not finish in that time is kept in the state file (`interrupted`: the list, the steps Kata took, the issues a create was started for), outside the entries a deadline puts back. A later list is compared with those steps as well as with the last saved ones, so a step that landed and was closed since is never reopened by the replay of the list that made it; a list that moves a step from completed back to pending still reopens it. The lead's next prompt or SessionStart (startup, resume, clear or compaction) sends the kept list through the mirror again before it renders the plan, within what that hook has left. If steps still have no issue, the answer names them once per set of titles (five, then `and N more`); while Kata is unreachable it says nothing of them, and the record stays for the next prompt. The record is cleared only by the hook whose own pass took every step, after that hook saved it; a hook that finds the record in the file replays it and never clears it unreplayed. The Stop reminder lists the open steps in the same list order as the plan.

## Warnings

Kata's warnings for the user (Kata unreachable with the plan kept locally, a todo change Kata did not take or refused, `KATA_INBOX_USER` naming a personal inbox) are kept in the session's state file and said once, in the `systemMessage` of the lead's next hook. Codex's output schemas take a `systemMessage` on every event that takes output. A delegate's hooks never carry the lead's warnings. A session that starts while Kata cannot be run, is below the minimum version, is unreachable, or has no contract hook installed (with `KATA_CODEX_CONTRACT` off) says so in the SessionStart `systemMessage`, at each SessionStart (startup, resume or clear) while the problem lasts. The warning names the command `For more, run sh '<plugin folder>/src/run.sh' status --data '<data folder>'` (both folders shell-quoted; the data folder is the one this hook writes) in place of a slash command; other warnings can follow it in the same message.

## Status

Run the status script through the launcher. The plugin Codex installs is a copy at `$CODEX_HOME/plugins/cache/<marketplace>/kata-codex/<version>`, and its data folder is `$CODEX_HOME/plugins/data/kata-codex-<marketplace>` (marketplace `kata-plugin` when installed as above):

```sh
sh ~/.codex/plugins/cache/kata-plugin/kata-codex/<version>/src/run.sh status
```

The startup warning ([Warnings](#warnings)) names this command, filled in with the folder of the running plugin; copy it from there.

It prints one row per check, with the fix beside a failing one:

| Row | Shows |
| --- | --- |
| `kata-codex` | The plugin version. |
| `bun` | The running Bun, against 1.4. |
| `kata` | The Kata version, against the minimum the plugin needs. |
| `contract hook`, `attention hook` | With `KATA_CODEX_CONTRACT` off: whether Kata's hook supplies each (`kata hook (user)` or `(project)`), `attention only (user)` or `(project)` with `— set KATA_CODEX_CONTRACT=on, or run kata agent-hook install codex` on the contract row when Kata's hook was installed with `--contract=false`, `kata hook (user), outdated` or `kata hook (project), outdated`, each followed by `— run kata agent-hook install codex`, when Kata no longer counts the hook's entries as configured (ones written before Kata 0.27.0 skip forked sessions), or `none — run kata agent-hook install codex`. |
| `contract`, `attention`, `inbox` | With `KATA_CODEX_CONTRACT` on, in place of the two rows above: who supplies each. `plugin`; Kata's hook as above (`kata hook (user)`, say); or, where Kata's answer is unclear, that answer followed by `; the plugin supplies none` (`unknown — the plugin supplies none` when Kata gave none). The inbox is always `plugin`. The script reads the switch from its own environment, so set it there too. |
| `update_plan` | `yes`, `no` with the line to set, or `unknown` when a `config.toml` can't be read or a profile may set it, each with the file that decided it (the user's `config.toml` when nothing sets it). It reads the user's `config.toml` and, for each folder, from the repository root down to the current one, whose `.codex` layer Codex trusts, each `.codex/config.toml`. Codex decides trust per layer by exact paths only: the first of the layer's own folder, the project root and, in a linked worktree, the main repository's root that the user config has a `[projects."<path>"]` entry for decides (`trust_level = "trusted"` loads the layer, anything else skips it), so a trusted parent folder does not trust a project (a `.git` folder without a `HEAD` is no project root, and a linked worktree is proven to belong to its main repository, whose `.git` may be a folder or a `gitdir:` file, before its trust counts; links are refused). Trust from a `-c` override, from system or managed configuration layers, and a changed `project_root_markers` are not read, so the status may then say `no` or `unknown`; the nearest layer that sets `enabled` wins (a project's `false` beats the user's `true`), and a `-c` on the command line is not seen. |
| `state` | The data folder in use and how many session files it holds. |
| `warnings`, `local plan` | The newest session of the current folder: its undelivered warnings, and whether its plan is local and waits to replay into Kata. |
| `last hook` | The last hook that ran and its age, or `hooks never ran — trust them in /hooks and check that bun is on PATH`. |

The script finds the data folder from `PLUGIN_DATA`, else the newest `kata-codex-*` folder under `$CODEX_HOME/plugins/data`; `--data <folder>` names it. When `update_plan` is not enabled, the lead's SessionStart context carries one line saying so, once per session: `Kata: update_plan is not enabled in <path>; plans are not mirrored. Set [tools.update_plan] enabled = true and restart.` A delegate is never told.

## What the install writes

| What | Where |
| --- | --- |
| The plugin, a copy Codex manages | `$CODEX_HOME/plugins/cache/<marketplace>/kata-codex/<version>` |
| Session state (one file per session) and its lock folder while a hook runs | `PLUGIN_DATA/session/<session_id>.json` and `.json.lock` |
| The last hook that ran | `PLUGIN_DATA/last-hook.json` |
| Kata's contract and attention hooks | Codex's hook configuration, from `kata agent-hook install codex` |
| The plan tool | The `[tools.update_plan]` lines you add to `config.toml` |

Session files older than 30 days, and stale lock folders, are removed when a lead session starts; the current session's file is never removed.

## Update

Codex installs a copy of the plugin, so refresh the marketplace and install again, then rerun Kata's hook installer:

```sh
codex plugin marketplace upgrade kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

`upgrade` refreshes Git marketplaces only. A marketplace added from a local folder is that folder itself: update the folder, then run `codex plugin add` again. Restart Codex, and trust the changed hooks in `/hooks` if it asks.

## Remove

```sh
codex plugin remove kata-codex@kata-plugin
kata agent-hook uninstall codex
```

`codex plugin remove` deletes the plugin's cache and leaves the data folder; delete `$CODEX_HOME/plugins/data/kata-codex-<marketplace>` for the state files. Drop the `[tools.update_plan]` lines from `config.toml` if you no longer want the plan tool, and `codex plugin marketplace remove kata-plugin` to forget the marketplace.
