# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

### Fixed

#### Delegates

- Decode `project_shortid` only in Codex `task_name` matching, bind raced children by their real `agent_path` in either event order, and ignore exit-like fields found only in Bash output JSON.

- Decode encoded task-name refs without changing underscore project names, preserve spawn instructions alongside task names, and report Codex-specific update-plan wording and unknown Bash outcomes accurately.

## [0.1.0] - 2026-12-04

### Added

- Add the native Codex command-hook adapter for Kata plans, delegates, ref guards and session lifecycle.
- Bind subagents only through identifiers returned by Codex and preserve each delegate's workspace project when routing Kata commands.
- Bound hook locking within the Codex timeout and removed the unused compaction state.
- Preserve raced Codex child lifecycles without FIFO binding when v2 spawn results lack a stable child identifier.
- Deny guarded tool calls when the hook state lock times out, and leave the contract to Kata's `agent-hook install codex` hook while adding plan, delegate and inbox context.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...HEAD
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
