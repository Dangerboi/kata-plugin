# Changelog

## [Unreleased]

### Added

#### Plans

- Mirror task plans into verified Kata issues and surface create failures.
- Defer removed-task settlement and reopening until the task file write succeeds, while keeping duplicate task text in distinct phase identities.

#### Delegates

- Bind each Antigravity subagent entry independently and release stale assignments when the lead turn stops fully idle.
- Release stale assigned delegates on an idle stop so open plans can continue.
- Refuse `KATA_INBOX_USER` identity overrides in Kata commands, alongside the other hook-controlled identity variables.

#### Development

- Align documentation and tests with the supported Antigravity payload shape.
- Parse Kata create responses, avoid duplicate post-write mirroring, and make the entry-point check symlink-safe.
- Preserve literal edit replacement text across supported payload aliases and keep the shipped hook bundle in parity with the TypeScript source.
