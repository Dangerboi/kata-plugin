---
type: Reference
title: Codex plugin reference
description: Configure and use Kata's native Codex adapter for plans, delegates and command hooks.
generated: { by: codex/gpt-6.2-sol, at: "2026-12-04T23:50:24Z" }
---

# Codex reference

The `kata-codex` plugin stores Codex plans and delegate state in `PLUGIN_DATA/session/<session_id>.json`. Install it from the repository marketplace, enable Codex's plan tool, and install Kata's native hooks.

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Set `[tools.update_plan] enabled = true` in Codex's configuration and trust the plugin in `/hooks`.

## Plan

The plugin observes the whole `update_plan` list on every call. It mirrors new and changed steps into Kata and adds the current Kata plan, including refs, to `PostToolUse` and prompt context. A step marked `completed` is refused while its Kata issue is open. Close the issue with evidence first. Codex has no cancelled status, so removing an open step is refused until the issue is closed as wontfix or the step is sent back in the list.

## Delegates

`spawn_agent`, `Agent` and `collaborationspawn_agent` calls are matched against the plan using the readable `task_name`. Put the Kata ref or task name in `task_name`, not the encrypted `message`. If a host disallows `#`, encode a ref as `project_shortid`; matching decodes it only for a registered project, preserving underscores in project names and accepting the dash-normalized spelling used by hosts that rewrite them. A matching delegate receives its issue, teammate, and assignment instructions at `SubagentStart`; the child rollout's `agent_path` identifies the call. Delegate shell calls run Kata under that teammate. `SubagentStop` records the final assistant message and ended state, and unfinished work is settled by the shared core on the lead's next stop or session end. A child without a readable rollout path remains untracked.

## Shell and ref guard

A delegate's `kata` commands receive its assignment workspace, project, teammate, and Codex transcript identity. The plugin refuses `--as` and identity-variable overrides in delegate Kata commands. `Bash` and `apply_patch` calls pass through the shared Kata ref guard, which refuses putting a known Kata ref into repository content or a Git message.

Codex's native `kata agent-hook install codex` hook supplies the contract and session attention. The plugin adds plan, delegate and inbox context.

## Status

Run the bundled status script from the installed plugin directory:

```sh
bun /path/to/kata-codex/scripts/status.ts
```

It prints the plugin version (`kata-codex 0.1.0`) followed by the Codex agent-hook status reported by Kata.
