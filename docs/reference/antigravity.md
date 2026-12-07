---
type: Reference
title: Antigravity CLI Kata plugin
description: The Antigravity command-hook adapter's task mirroring, delegate binding, guards and lifecycle.
generated: { by: codex/gpt-6.2-sol, at: "2026-12-04T00:00:00Z" }
---

# Antigravity CLI

`kata-antigravity` is a native command-hook plugin for Antigravity CLI. It requires Node 22.6 or newer for its bundled hook. Install it with `agy plugin install plugins/antigravity`, and install Kata's contract separately with `kata agent-hook install antigravity`.

The plugin mirrors checklist lines in the conversation artifact `task.md` into Kata issues. `[ ]` creates or keeps an open issue, `[/]` records work in progress, `[!]` blocks continuation, `[~]` holds for later, and `[x]` requires the issue to be closed with evidence. Wontfix, duplicate and superseded closes do not satisfy that requirement. A leading `<project>#<short_id>:` adopts an existing issue after verification. `PreInvocation` injects the current refs and `Stop` continues while open or working tasks remain. `invoke_subagent` calls that explicitly name an open plan item receive its assignment, while unmatched calls run untracked.

Hook state is stored per conversation below `PLUGIN_DATA`. The hook adds transcript identity to closes and refuses known refs in git commit, merge, tag, notes, and repository file-write commands. It leaves the Kata contract, inbox, and attention lifecycle to `kata agent-hook install antigravity`. The plugin manifest passes the static `agy plugin validate --strict` check. The install guide lists the minimum host and Kata versions.

The command hook returns Antigravity's `ask` pass-through decision for operations it does not need to rewrite. Task edits accept native `Edits` payloads and apply every chunk against the original file before committing the mirror. New Kata issues are created only after the corresponding task write reports success. Delegate assignments remain active until the child conversation reports a `send_message` addressed to the lead/root or the child emits `Stop`. The `invoke_subagent` result is expected to include its child `conversationId` (including the native `Created the following subagent: …` text); launches that do not return an id are treated as untracked immediately so the lead can retry before becoming idle.
