# Changelog

## [Unreleased]

### Changed

- The plugin data folder no longer keeps every session: an ended session's file and routes are deleted once nothing has written them for 7 days, any session's after 30. A subagent's start appends its route to `routes.jsonl` instead of rewriting `routes.json`.

### Fixed

- A session's attention end on an issue with more than 1 MiB of comments (long delegate reports) now runs: the ownership check before it could not read the issue.

## [0.1.0] - 2026-12-11

### Added

- A Kata plugin for Hermes Agent 1.0.2 and later: a Python shim that forwards Hermes's plugin hooks to a Node sidecar running the shared Kata core, one sidecar per profile. Turn it on per profile with `plugins.enabled`; `tracking` (or `KATA_HERMES_TRACKING`) turns it off.
- Each lead session's prompt carries Kata's contract (unless Kata's own `pre_llm_call` hook supplies it), the plan and the inbox, each only when it changed since it was last given, and everything again after a context compression. An inbox request that arrives mid-turn is added after the next tool result.
- A turn's end settles the session's Kata work; a reminder of open items waits for the next prompt, at most three per session. A session's end (CLI exit, `/new`, gateway reset, the exit of a `hermes -z` run, a cron run's end) closes its automatic plan parent.
- `delegate_task` children get Kata's untracked-delegate assignment, and their reports and exits reach the lead's record.
- The lead's `todo_list` is mirrored into Kata: each item is an issue under one plan parent, and an item others name as their parent is a phase heading.
- Completing an item whose issue is open, or leaving an open item out, is refused with what to do; `cancelled` closes the issue as wontfix.
- An item whose content changes under its id renames its issue, and two items with the same content are two issues.
- A lead's `delegate_task` binds each child to the plan item its goal names (in quotes, or by ref); the child's `kata` commands and Kata MCP calls run under its own teammate, its own `todo_list` is checked against its assignment, and its summary and status settle its record when its batch ends.
- A lead's `kata close` records the Hermes session for its transcript; a `terminal`, `write_file` or `patch` call that would put a Kata ref into the repository is refused.
- A lead session starts Kata attention on the issue it works when Kata's hermes harness supports it, and ends it with the session; with Kata's own attention hooks approved, the plugin leaves `KATA_REF`'s attention to them, except in cron and one-shot runs, which Kata's hooks never end. `/kata status` says who writes it, or why nobody does.
- With Kata's own hermes hooks installed, the plugin still gives the contract when Hermes runs outside a Kata workspace: Kata's hook gives none there, and Hermes 1.0.2 runs CLI and one-shot sessions in a gateway started in its own folder.
- `cron`, `gateway` or `kanban` set to false (or `KATA_HERMES_CRON`, `KATA_HERMES_GATEWAY`, `KATA_HERMES_KANBAN` set to `0`) leaves that kind of session and its subagents untracked; a kanban worker without `KATA_REF` keeps its own `todo_list` and subagents out of Kata.
- `/kata`, `/kata inbox` and `/kata refresh` in the lead session; `/kata status` names where each setting, `tracking` and `node` included, came from.
- When Node is missing or the sidecar keeps exiting, the lead's next prompt says why once, and `/kata` says it too.
