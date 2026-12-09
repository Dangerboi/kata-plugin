# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

### Added

#### Requirements

- Start every hook through `scripts/run.sh`, which finds Bun 1.4 or later on the PATH Codex gives hooks and in the usual install folders. Without one, SessionStart says so and `Bash`, `apply_patch` and `update_plan` calls are denied until Bun is installed, instead of every hook failing unseen.

#### Install and update

- Document the plugin's install, update and removal with the Codex 0.174.0 commands, what the install writes, and the real installed path of the status script. Rerun `kata agent-hook install codex` after upgrading Kata.
- Remove session files older than 30 days, and stale lock folders, when a lead session starts.

#### Settings

- Add `KATA_CODEX_DELEGATES=off` to leave spawns that name no plan item untracked. The reference lists every variable the plugin reads.

#### Plans

- Send the `update_plan` rules and the plan once, and again only when they change or after a context reset (a SessionStart from `resume`, `clear` or `compact`). The plan after an accepted `update_plan` is the rendered plan with refs, not JSON.

#### Delegates

- Track a spawn whose `task_name` names no plan item: it gets a plan item of that name in the phase "Codex subagents", and a second spawn of the same name reuses the open item.
- Handle Kata's MCP tools (`mcp__<server>__kata_<verb>`): a delegate's `kata_create`, `kata_comment` and `kata_notify` go under its teammate, the lead's `kata_claim` and `kata_close` are seen like their shell forms, and a server that answers with another shape than Kata's is not taught as Kata's.

#### Display

- Say Kata's warnings (Kata unreachable, a todo change Kata did not take or refused, an unreadable contract, a personal inbox address) once, in a `systemMessage` of the lead's next hook.

#### Status

- Print one row per check in the status script, with the fix beside a failing one: Bun, Kata version, contract and attention hooks, `update_plan`, the state folder, undelivered warnings and the last hook that ran. Tell the lead once per session when `[tools.update_plan]` is not enabled.

#### Development

- Run the hook tests from payloads recorded from Codex 0.174.0, and check every hook output against Codex's generated output schemas.

## [0.1.0] - 2026-12-04

### Added

- Add the Codex command-hook adapter: `update_plan` lists become Kata plan items, and the ref guard covers `Bash` and `apply_patch`.
- Track the subagents a lead spawns with Codex 0.174.0's `collaborationspawn_agent`. A spawn names the plan item it works by the item's ref in `task_name` (`kata_plugin_ab12` for `kata-plugin#ab12`), since Codex encrypts the spawn's message. Each child is bound to its spawn by the exact `agent_path` in its rollout, whether it starts before or after the spawn's result; a child whose rollout can't be read stays untracked.
- Leave the contract and session attention to Kata's `agent-hook install codex` hook, and add plan, delegate and inbox context.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...HEAD
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
