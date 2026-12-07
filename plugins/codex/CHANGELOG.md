# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

## [0.1.0] - 2026-12-04

### Added

- Add the Codex command-hook adapter: `update_plan` lists become Kata plan items, and the ref guard covers `Bash` and `apply_patch`.
- Track the subagents a lead spawns with Codex 0.174.0's `collaborationspawn_agent`. A spawn names the plan item it works by the item's ref in `task_name` (`kata_plugin_ab12` for `kata-plugin#ab12`), since Codex encrypts the spawn's message. Each child is bound to its spawn by the exact `agent_path` in its rollout, whether it starts before or after the spawn's result; a child whose rollout can't be read stays untracked.
- Leave the contract and session attention to Kata's `agent-hook install codex` hook, and add plan, delegate and inbox context.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...HEAD
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
