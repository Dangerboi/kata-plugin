# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

### Fixed

#### Delegates

- Bind subagents only through identifiers returned by Codex and preserve each delegate's workspace project when routing Kata commands.

#### Development

- Bound hook locking within the Codex timeout and removed the unused compaction state.

## [0.1.0] - 2026-12-02

### Added

- Add the native Codex command-hook adapter for Kata plans, delegates, ref guards and session lifecycle.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...HEAD
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
