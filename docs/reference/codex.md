---
type: Reference
title: Codex plugin reference
description: Configure and use Kata's native Codex adapter for plans, delegates and command hooks.
generated: { by: codex/gpt-6.2-sol, at: "2026-12-04T23:50:24Z" }
---

# Codex reference

The `kata-codex` plugin stores Codex plans and delegate state in `PLUGIN_DATA/session/<session_id>.json`. Install Bun, which runs the hooks, and install the plugin from the repository marketplace, enable Codex's plan tool, and install Kata's native hooks.

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Set `[tools.update_plan] enabled = true` in Codex's configuration and trust the plugin in `/hooks`.

To select the Kata executable (default `kata`), set `KATA_CODEX_EXECUTABLE` in the environment where Codex runs its hooks.

## Plan

The plugin observes the whole `update_plan` list on every call. After Codex returns `Plan updated`, it mirrors new and changed steps into Kata and adds the current Kata plan, including refs, to `PostToolUse` and prompt context. Duplicate step text is refused. A step marked `completed` is refused while its Kata issue is open. Close the issue with evidence first. Codex has no cancelled status, so removing an open step is refused until the issue is closed as wontfix or the step is sent back in the list.

## Delegates

Codex encrypts a spawn's `message`, so the plugin reads only its `task_name`, which Codex's spawn tool asks to be lowercase letters, digits and underscores. To delegate a plan item, set `task_name` to the item's ref with every other character written as `_`: `kata-plugin#ab12` becomes `kata_plugin_ab12`, and the entire encoded ref must match. Any other spawn is untracked. Spawns through the older `multi_agent` runtime (`spawn_agent`) are not tracked; delegation is tracked only through `collaborationspawn_agent`. A delegate’s own `update_plan` is refused because its plan is the lead’s. This is where Codex differs from the other hosts: the plugin reads no item title, no ticket outside the plan, and no "leave the Kata issue open" line in the message.

Codex 0.174.0 calls the spawn tool `collaborationspawn_agent`. A lead's spawn gives its child the path `/root/<task_name>`. At `SubagentStart` the plugin reads that path from the first line of the child's rollout and binds the child to the spawn with that exact path, and a new spawn of the same item replaces a spawn whose child never started. A child whose rollout can't be read, and a spawn made by a subagent, are untracked. A bound child receives its issue, teammate and assignment instructions at `SubagentStart`, and its shell calls run Kata under that teammate. `SubagentStop` records the final assistant message; Codex reports no outcome, so the run is recorded as ended. Unfinished work is settled by the shared core on the lead's next stop or session end.

## Shell and ref guard

A delegate's `kata` commands receive its assignment workspace, project, teammate, and Codex transcript identity. Codex reports a `Bash` result as its output text only, so the plugin passes the core no exit code for it. The plugin refuses `--as` and identity-variable overrides in delegate Kata commands. `Bash` and `apply_patch` calls pass through the shared Kata ref guard, which refuses putting a known Kata ref into repository content or a Git message.

Codex's native `kata agent-hook install codex` hook supplies the contract and session attention. The plugin adds plan, delegate and inbox context. When `KATA_INBOX_USER` is unset and Kata confirms the actor, the shared core derives a session inbox; the plugin passes that address to bare `kata inbox` commands and delegates. An explicit `KATA_INBOX_USER` takes precedence.

## Status

Run the bundled status script from the installed plugin directory:

```sh
bun /path/to/kata-codex/scripts/status.ts
```

It prints the plugin version (`kata-codex 0.1.0`) followed by the Codex agent-hook status reported by Kata.
