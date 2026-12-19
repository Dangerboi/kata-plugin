# Kata Codex plugin

The plugin turns Codex `update_plan` steps into Kata plan items and tracks
the subagents a lead spawns for them. Install it from the repository marketplace, enable
`[tools.update_plan] enabled = true`, and trust the hooks in `/hooks`:

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Tracked delegation needs a spawn tool with a `task_name`. Check `codex features list`: with `multi_agent_v2` on (`codex --enable multi_agent_v2`, or `[features] multi_agent_v2 = true` in `config.toml`) the spawn tool takes `task_name`, and the lead names the delegate's plan item with it. Without it (`multi_agent_v1`, where that flag is off) the spawn has no `task_name`: the delegate gets no Kata issue and the lead keeps the issue. Codex still returns the delegate's answer to the lead, and the plugin posts the delegate's report as a comment on the lead's plan parent.

Kata's hook supplies the contract and session attention. With `KATA_CODEX_CONTRACT=on` in the environment Codex starts its hooks with, the plugin supplies whichever of them that hook does not (see [Use with Kata agent hooks](../../docs/how-to/use-with-kata-agent-hooks.md#codex)).

Hook state is stored below `PLUGIN_DATA/session/<session_id>.json`, so a
resume continues with the same plan and pending settlement work. The command
hooks require Bun 1.4 or later. Codex starts each hook through `src/run.sh`, which tries each Bun in turn (the PATH Codex gives hooks, then `$BUN_INSTALL/bin`, `~/.bun/bin`, `/opt/homebrew/bin` and `/usr/local/bin`) and runs the first that is 1.4 or later, so an old Bun on the PATH does not hide a newer one in an install folder. Without a usable Bun, SessionStart tells you so, and Bash, `apply_patch` and `update_plan` calls and a subagent's Kata MCP writes are denied until Bun is installed (the Kata guards cannot run without it).
Run `sh <plugin folder>/src/run.sh status` to check the install: Bun, Kata, Kata's hooks, `update_plan`, the state folder and the last hook that ran (the Codex reference in the repository's docs has the installed path).
