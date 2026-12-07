# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

### Fixed

#### Delegates

- Match Codex 0.174.0's `collaborationspawn_agent` tool, and bind each child to its spawn by the exact `agent_path` in the child's rollout, whether the child starts before or after the spawn's result. A child whose rollout can't be read stays untracked.
- Name the plan item a subagent works by its ref in the spawn's `task_name` (`kata_plugin_ab12` for `kata-plugin#ab12`), since Codex encrypts the spawn's message.
- Record `SubagentStop` as an ended run, pass no exit code for Codex `Bash` results, and deliver the plugin's inbox to the lead.

## [0.1.0] - 2026-12-04

### Added

- Add the native Codex command-hook adapter for Kata plans, delegates, ref guards and session lifecycle.
- Bind subagents only through identifiers returned by Codex and preserve each delegate's workspace project when routing Kata commands.
- Bound hook locking within the Codex timeout and removed the unused compaction state.
- Deny guarded tool calls when the hook state lock times out, and leave the contract to Kata's `agent-hook install codex` hook while adding plan, delegate and inbox context.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...HEAD
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
