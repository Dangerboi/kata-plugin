---
type: Reference
title: Antigravity CLI Kata plugin
description: The Antigravity command-hook adapter's task mirroring, delegate binding, guards and lifecycle.
generated: { by: codex, at: "2026-12-04T00:00:00Z" }
---

# Antigravity CLI

`kata-antigravity` is a native command-hook plugin for Antigravity CLI. It requires Node 22.6 or newer because its hook runs with `--experimental-strip-types`. Install it with `agy plugin install plugins/antigravity`, and install Kata's contract separately with `kata agent-hook install antigravity`.

The plugin mirrors checklist lines in the conversation artifact `task.md` into Kata issues. `[ ]` creates or keeps an open issue, `[/]` records work in progress, `[!]` blocks continuation, `[~]` holds for later, and `[x]` is refused until `kata show <ref> --json` reports a top-level issue status of `closed`. A leading `<project>#<short_id>:` adopts an existing issue after verification. `PreInvocation` injects the current refs and `Stop` continues while open or working tasks remain. `invoke_subagent` calls that explicitly name an open plan item receive its assignment, while unmatched calls run untracked.

Hook state is stored per conversation below `PLUGIN_DATA`. The hook also adds transcript identity to closes, refuses known Kata refs in shell commands, and leaves the Kata contract, inbox, and attention lifecycle to `kata agent-hook install antigravity`. Host compatibility was live-validated against Antigravity 1.5.20 with `agy plugin validate --strict`; the install guide records the tested Kata version.

