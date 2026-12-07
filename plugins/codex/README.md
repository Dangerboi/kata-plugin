# Kata Codex plugin

The plugin turns Codex `update_plan` steps into Kata plan items and tracks
the subagents a lead spawns for them. Install it from the repository marketplace, enable
`[tools.update_plan] enabled = true`, and trust the hooks in `/hooks`:

```sh
codex plugin marketplace add Dangerboi/kata-plugin
codex plugin add kata-codex@kata-plugin
kata agent-hook install codex
```

Hook state is stored below `PLUGIN_DATA/session/<session_id>.json`, so a
resume continues with the same plan and pending settlement work. The command
hooks require Bun 1.4 or later at runtime because Codex invokes `bun` directly.
Run `scripts/status.ts` to inspect Kata's Codex agent-hook state when a status view is needed.
