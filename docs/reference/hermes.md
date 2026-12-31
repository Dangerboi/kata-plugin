---
type: Reference
title: Hermes Agent Kata plugin
description: Install and configure the Kata plugin for Hermes Agent, and what it mirrors into Kata from todo_list plans, delegate_task children, shell commands and session ends.
generated: { by: omp/claude-opus-5-6, at: "2026-12-31T11:40:00Z" }
---

# Hermes Agent

`kata-hermes` is a directory plugin for Hermes Agent 1.0.2 or later. A Python shim (`__init__.py`, `client.py`) forwards Hermes's plugin hooks to a Node sidecar (`sidecar.mjs`, bundled from `src/` and the shared core), one sidecar per Hermes process. The sidecar keeps each lead session's state in the profile's plugin data folder (`plugin-data/kata`): one file per lead session, `routes.json` and `routes.jsonl` (the changes since the last sweep), which map each subagent's ids and each compacted session's new id to its lead, and `sidecar.log`, which holds the sidecar's stderr. A sidecar that starts again, or a Hermes that restarts, takes each session back from those files. The file of a session that ended, and its routes, are deleted once nothing has written them for 7 days, and the file of any session after 30 days; the sidecar sweeps when it starts and at most once a day after.

## Install

Run this in each Hermes profile that should track work. Hermes keeps plugins and the list of enabled ones per profile (per `HERMES_HOME`), so a profile you skip is left as it is:

```sh
hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable
```

Hermes clones the repository and installs the `plugins/hermes` folder as the plugin `kata`. Its install scan rates the plugin `caution` (it parses shell commands and starts a Node process) and asks you to confirm; a script without a terminal passes `--force` instead. `--enable` adds `kata` to the profile's `plugins.enabled`; without it, Hermes asks, and `hermes plugins enable kata` turns it on later. Hermes refuses to load the plugin on a release below 1.0.2 (`requires_hermes` in `plugin.yaml`). The plugin needs Kata 0.28.0 or later (see [Compatibility](../how-to/install.md#compatibility)).

The sidecar needs Node 22 or later. The shim runs the first of: the `node` setting, the Node Hermes installed for itself, `node` on `PATH`. With no Node, the plugin is off for that Hermes process: the lead's next prompt says so once (`Kata plugin is off in this Hermes process: Node.js was not found: …`) and `/kata` answers with the same reason. A sidecar that exits is started again by the next hook; after three starts it stays off until that Hermes process restarts.

### Kata's hook

Kata's hook is optional. Without it, the plugin supplies the contract and writes session attention itself. With it, Kata supplies the contract when Hermes runs in a Kata workspace (Hermes 1.0.2 and 1.1.2 run CLI sessions in a gateway started in Hermes's own folder, usually in none), and the attention of a `KATA_REF` that names its project; the plugin covers the rest:

```sh
kata agent-hook install hermes
```

Kata writes its hooks into the user's Hermes config, `~/.hermes/config.yaml` (`kata agent-hook status hermes --json` shows the path it uses); for another profile, name that profile's file with `--config <profile home>/config.yaml`. Hermes runs a shell hook only once it is approved. Start an interactive `hermes` once and approve Kata's hooks when Hermes asks (it records the approval in its allowlist), or set `hooks_auto_accept: true` in the profile's `config.yaml` (`--accept-hooks` and `HERMES_ACCEPT_HOOKS=1` do the same for one launch). The messaging gateway and cron have no terminal to ask in, so there a hook nobody approved is skipped with a warning.

When the sidecar starts, the plugin reads whether Kata's contract hook (`pre_llm_call`) and both attention hooks (`on_session_start` and `on_session_finalize`) are configured and approved. A hook installed or approved later counts once the Hermes process running the session starts again. Kata's contract hook reads its workspace from the folder of the Hermes process that runs it, not from the session's, and gives the contract only inside a Kata workspace. Hermes 1.0.2 and 1.1.2 run CLI and one-shot sessions in a gateway process started in Hermes's own folder, usually in none, so there the plugin gives the contract itself. The attention hooks resolve a `KATA_REF` that names its project (`<project>#<id>`) from any folder, a bare id only inside a workspace, so the plugin writes a bare `KATA_REF`'s attention itself when Hermes runs outside one. Rerun `kata agent-hook install hermes` after upgrading Kata.

### Update and remove

```sh
hermes plugins update kata
hermes plugins remove kata
kata agent-hook uninstall hermes
```

Hermes runs a session's plugins in the process that runs the session: for CLI and `hermes -z` sessions, a gateway it starts, which exits after `gateway.unmanaged_idle_exit_seconds` idle (600 by default); a running one keeps the sidecar it started, so an update takes effect once that process starts again.

## Settings

Settings live in each profile's `config.yaml`, under `plugins.entries.kata.settings`:

```yaml
plugins:
  enabled: [kata]
  entries:
    kata:
      settings:
        node: /usr/local/bin/node
        gateway: false
```

A `KATA_HERMES_*` variable in the environment Hermes starts with overrides the profile's option for that launch (Order `variable`). The switches read `0`, `false`, `off` or `no` as off. The shim reads `tracking` at the first hook and `node` when it starts the sidecar; the sidecar reads the rest once, when it starts, so a change takes effect once the Hermes process running the session starts again (for CLI sessions, the gateway Hermes starts for them). `/kata status` names where each setting came from and lists the values it could not read.

| Setting | Scope | Default | Variable | Order | Effect |
| --- | --- | --- | --- | --- | --- |
|  | shared | none | `KATA_REF` | — | Plan parent that wins over the session's own. |
|  | shared | none | `KATA_TEAMMATE` | — | Optional lead teammate. |
|  | shared | none | `KATA_AUTHOR` | — | Existing actor. |
|  | shared | none | `KATA_DEFAULT_PROJECT` | — | Existing Kata project that collects the plans of folders without a project. |
|  | shared | none | `KATA_CONTRACT_SOURCE` | — | A file whose text replaces the Kata contract the plugin supplies. Empty: Kata's built-in contract, which is also used, and reported by `/kata status`, when the file does not exist. Read only when the plugin gives the contract: without Kata's contract hook, when Hermes runs outside a Kata workspace, or after a context compression. |
|  | shared | on | `KATA_REF_GUARD` | — | `off`, `0`, `false` or `no` stops the refusal of writes and Git messages that name a Kata ref; `block`, `1`, `true`, `on` and `yes` keep it. |
|  | shared | on | `KATA_AGENTSVIEW_LABELS` | — | No effect on Hermes: the plugin puts no labels on its AgentsView sessions. |
|  | shared | off | `KATA_KEEP_CLAIM_EXPIRY` | — | `on`, `1`, `true` or `yes` keeps the deadline of a claim made with `kata claim --ttl`. Once it has passed, the plugin writes nothing to the ticket but a subagent's report until the ticket is claimed again ([how it works](../how-to/work-a-ready-queue.md#keep-the-deadline-of-a-timed-claim)). Off, the plugin removes the deadline. |
|  | shared | none | `KATA_INBOX_USER` | — | The session's inbox address, `<actor>/<name>`; derived when unset. A bare `<actor>` is a personal inbox: the session reads none and says so once. |
|  | shared | `15` | `KATA_INBOX_POLL_SECONDS` | — | Seconds between inbox checks on tool results; `0` checks on every result. |
|  | shared | none | `KATA_CLOSE_TRANSCRIPT_ENABLED` | — | Never set by the plugin. A value in the environment that launches Hermes overrides Kata's `[close.transcript]` config (`false` stops closes recording the session); unset or empty, Kata's config decides. |
|  | shared | none | `KATA_HTTP_TIMEOUT` | — | Kata's own per-request wait for a slow daemon (`30s`, `2m`); Kata waits at least 11 s for a remote request and 15 s for a claim. |
| `executable` | host | `kata` | `KATA_HERMES_EXECUTABLE` | variable | The Kata executable the sidecar runs. The `terminal` tool's commands are not rewritten to use it. |
| `debugFile` | host | none | `KATA_HERMES_DEBUG` | variable | File the sidecar appends the errors it survives to. |
| `tracking` | host | on | `KATA_HERMES_TRACKING` | variable | Off leaves every session of the profile untracked: no sidecar starts, and `/kata` says tracking is off. |
| `node` | host | none | — | — | The Node 22+ executable that runs the sidecar. Unset: the Node Hermes installed, else `node` on `PATH`. |
| `cron` | host | on | `KATA_HERMES_CRON` | variable | Off leaves cron runs and their subagents untracked. |
| `gateway` | host | on | `KATA_HERMES_GATEWAY` | variable | Off leaves messaging gateway sessions and their subagents untracked. |
| `kanban` | host | on | `KATA_HERMES_KANBAN` | variable | Off leaves kanban worker sessions and their subagents untracked. |

A leading `~/` in a path setting (the executable, the debug file, the contract source, `node`) is the home folder, whether an option or a variable sets it. An error Kata gives because of a configured ref, default project or teammate (`KATA_REF`, `KATA_DEFAULT_PROJECT`, `KATA_TEAMMATE`) ends with `check` and the name it was set under, with its value; `/kata status` warns about a `KATA_TEAMMATE` Kata would refuse and a `KATA_INBOX_POLL_SECONDS` that is no number.

## Sessions

A lead is a session no other session started. The plugin tells a lead's surface from its first event: `cron` for a session id that starts with `cron_`, `kanban` for a worker that owns a kanban task, `gateway` for a messaging chat, and `local` for the CLI, TUI, desktop, ACP and one-shot runs. A subagent keeps its lead's surface.

- **Prompts.** Each lead turn's `pre_llm_call` context carries the notices owed to the lead, the contract (unless Kata's hook supplies it), the `todo_list` rules, the inbox and the plan, each only when it changed since it was last given (a plan or an inbox that becomes empty sends one line saying so). The context holds at most 9,000 characters, under the 10,000 at which Hermes moves a context to a file; a part that does not fit goes with a later prompt. A plan longer than that on its own is cut at whole lines: its open items are kept before the finished ones, and the last line says how many items are left out; it is not sent again until it changes. The contract is never cut, so one of more than 9,000 characters (a long `KATA_CONTRACT_SOURCE` file) goes whole. After a context compression everything is given again, the contract included even when Kata's hook supplies it; the contract stays due until Kata's own text has been given, not the line that says it could not be read. A one-time notice that did not fit, or whose prompt came too late, goes with a later one. Each prompt reads the plan from Kata again.
- **Inbox.** A request that arrives mid-turn is added to the next tool result that is text. A result that is a JSON object keeps its shape: the line goes under a `kata` key.
- **Turn end.** Each `on_session_end` settles the session's Kata work. When a turn in which a tool ran completed, plan items are still open and the reply (read at `post_llm_call`) does not end in a question, a reminder is due: the next prompt carries it, naming the items Kata then has open. A pending task that waits on an open issue is not named, and with only such tasks left no reminder is due ([closing rules](closing-rules.md)). A turn with no tool call brings none.
- **Session end.** CLI exit, `/new`, a gateway reset, the exit of the gateway process that ran a `hermes -z` session and the end of a cron run's turn settle the session's work and close its automatic plan parent. A later prompt in the same session takes it up again.

## The plan

The lead's `todo_list` is its plan. Each item is a plan task under one plan parent, except an item other items name as their `parent`: that one is a phase heading, not an issue, and its children are the phase's tasks. A heading stays one after its last child is gone, while its content is unchanged. New items with no heading go under the phase `Plan` (see [a step changed in Kata](closing-rules.md) for a plan another host made). An item whose content starts with `<project>#<id>: ` works that existing ticket. The plan parent is `KATA_REF`, a ticket the lead claims with `kata claim <ref>` before its first `todo_list`, or else an automatic parent.

`pre_tool_call` checks a write against Kata before Hermes runs it, and refuses (Hermes's `block`, whose message the model reads as the result):

- `completed` on an item whose issue is still open: close it with `kata close` first, or, when only review or merge of its PR remains, record the PR with `kata meta set <ref> work.pr_url <url>` and mark the item completed (the issue stays open until the merge);
- a write that leaves out an item still open in Kata (one [somebody else holds](closing-rules.md), or one that waits on a PR, may be left out and stays open): keep it, or mark it `cancelled`, which closes its issue as wontfix (a ticket item only gets a comment);
- a write that cancels or leaves out an item a subagent works: keep it until the subagent finishes;
- subtasks under an open task, which would turn it into a heading and close its issue;
- an item added as `completed`.

`completed` on an item that names a ticket goes through while the ticket is open, as on [omp](oh-my-pi.md#ticket-items): the ticket stays open until the agent closes it.

After the call, the plugin mirrors the list Hermes returns. An item whose content changes under the same id renames its issue (`kata edit --title`), also while a subagent works it; content that Kata already holds as the title renames nothing when both contents name the same ticket or neither names one and, unless the write is a merge, they share at least half of their significant words (3 or more letters or digits). An item that keeps its ticket is always the same item: nothing is written for its new wording. So is a content the item had before under that id, as when an older list is restored. Any other change of content under an id leaves the old item out, so the write is refused while that item's issue is open; if Kata cannot be read then, the plugin closes none of the issues of the items the write left out. To add a ticket to a plain item, mark the item `cancelled` and add the ticket item under a new id. Two items with the same content are two issues: the later one is titled `<content> (<id>)`. The result carries what the mirror did and the plan with its refs.

A kanban worker without `KATA_REF` plans nothing: its `todo_list` and `delegate_task` calls are left to Hermes, and its subagents run untracked. Its contract, inbox and shell attribution stay.

## Subagents

- A lead's `delegate_task` spawn is matched against the plan, task by task (the `goal` with its `context`) by the [naming rules](../how-to/work-a-ready-queue.md): a task that quotes an item's content or names its ref works that item, and the `goal` decides first: by a marker, its exact title, a mention, or a one- or two-word title that is a whole sentence or clause of it. Only when the goal names nothing does a marker in the `context` (`task: <ref>` or a `Kata task:` line) bind; a title or ref only quoted there never does. A spawn of an item another session holds, or one with two tasks for one item, is refused with the reason.
- `subagent_start` binds each child (`sa-<index>-…`) to its task's item. A child whose task names no item runs untracked, with Kata's untracked-delegate assignment.
- A child's prompt carries its assignment and its inbox. Its `kata` commands in `terminal` and its Kata MCP calls run under its own teammate, and its own `todo_list` is checked against its assignment.
- `subagent_stop` posts the child's summary as its report and ends its record: `completed` as completed, `interrupted` as aborted, any other status as failed. An untracked child's report goes on the lead's plan parent; when the sidecar has not seen the lead since it started, or the lead's session has ended, the stop binds the lead's session first (an ended session stays ended). A bind that fails leaves the report for the lead's next event, and the lead's session end posts a report still waiting. A Hermes restart takes its subagents with it: the next sidecar exits their unfinished records as aborted, which frees their items. Each sidecar writes the time to a `runner-<id>.beat` file in the data folder every 30 seconds and removes it as Hermes exits. After a Hermes process is killed, its records are freed at a lead's prompt once that file is 5 minutes old and the sidecar asking has refreshed its own since it first saw it so; a sidecar that cannot write its own file frees nothing. Files older than a day are removed. Records saved by an earlier release name no process: they are freed once no other process has written the session's file for 5 minutes.
- A child closes the plan item it works, and leaves a ticket open for the lead to close: its `kata close` of the ticket in `terminal`, or through Kata's MCP tools, is refused. When it completes, the ticket gets `needs-review` and an inbox request, and the lead is told once with the `kata close` command. The phrases in a task that change who closes are in the [closing rules](closing-rules.md).
- A child's own subagents run untracked.

## Shell, writes and Kata MCP

- A lead's `kata close` in `terminal` records the Hermes session for its transcript. The exit code comes from the `exit_code` of the `terminal` result.
- The ref guard refuses a `terminal` command, `write_file` or `patch` (a V4A body or one `old_string`/`new_string` replacement) that would put a Kata ref the session knows into the repository or a Git message.
- Kata's MCP tools are any tool whose name ends in `kata_<verb>`. The lead's `kata_claim` and `kata_close` count like their shell forms; a child's create, comment and notify calls get its `teammate`, and so do its claim, close and other issue writes.

## Attention

The plugin writes session attention for the lead. When Kata's own attention hooks are installed and approved, `KATA_REF`'s attention is theirs (a bare id only when Hermes runs in a Kata workspace), except in cron and one-shot runs: Kata ends attention at `on_session_finalize`, which those runs never fire. A kanban worker's attention is its board's. `/kata status` says who writes it, or why nobody does.

## /kata

In the lead session: `/kata` (or `/kata status`) shows the session's Kata actor, inbox, refs and contract, who writes attention, and where each setting came from; while Kata's hub does not answer for the plan parent, it retries at once and its workspace line ends `plan parent <ref> held; Kata's hub is unreachable, retrying` (other calls retry after 15 seconds, doubling to 5 minutes); `/kata inbox` shows the inbox; `/kata ready` lists the project's unowned tickets that are ready to work on, highest priority first (ten, and a count of the rest), and `/kata ready --label <label>` only those with that label, `--priority P2` only P0 to P2, without the tickets that have no priority (the two combine); `/kata refresh` reads the plan from Kata again. A subagent gets a line saying the command runs in the main session only.

## Limits

These gaps are described in [Limits](../explanation/limits.md#hermes):

- `execute_code` runs Kata commands unchecked.
- A remote terminal backend (`docker`, `modal`, `ssh` and the like) runs the model's `kata` commands outside the host.
- Repeated item content gets an `(<id>)` suffix in its title.
- Another plugin's `transform_tool_result` string can replace what the plugin adds to a result.
- A `hermes -z` session ends when the gateway process that ran it exits.
- Kata's contract hook gives nothing when Hermes's process runs outside a Kata workspace, which is where Hermes 1.0.2 and 1.1.2 run CLI sessions; the plugin gives the contract then.
- A `pre_tool_call` check that runs past 15 seconds lets the tool run.
