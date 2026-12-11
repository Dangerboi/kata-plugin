# Changelog

## [Unreleased]

### Added

- A Kata plugin for Hermes Agent 1.0.2 and later: a Python shim that forwards Hermes's plugin hooks to a Node sidecar running the shared Kata core, one sidecar per profile. Turn it on per profile with `plugins.enabled`; `tracking` (or `KATA_HERMES_TRACKING`) turns it off.
- Each lead session's prompt carries Kata's contract (unless Kata's own `pre_llm_call` hook supplies it), the plan and the inbox, each only when it changed since it was last given, and everything again after a context compression. An inbox request that arrives mid-turn is added after the next tool result.
- A turn's end settles the session's Kata work; a reminder of open items waits for the next prompt, at most three per session. A session's end (CLI exit, `/new`, gateway reset, the exit of a `hermes -z` run, a cron run's end) closes its automatic plan parent.
- `delegate_task` children get Kata's untracked-delegate assignment, and their reports and exits reach the lead's record.
- `/kata`, `/kata inbox` and `/kata refresh` in the lead session; `/kata status` names where each setting, `tracking` and `node` included, came from.
- When Node is missing or the sidecar keeps exiting, the lead's next prompt says why once, and `/kata` says it too.
