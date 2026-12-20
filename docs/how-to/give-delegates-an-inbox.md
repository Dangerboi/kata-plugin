---
type: Guide
title: Give plugin delegates their own Kata inbox
description: How to run the lead with a session inbox address so each delegate reads its own Kata inbox, and what the lead and each kind of delegate receives on oh-my-pi, pi, Claude Code, OpenCode and Antigravity.
generated: { by: claude-code/claude-sonnet-5-5, at: "2026-12-04T12:00:00Z" }
---

# Give delegates an inbox

A delegate has an inbox of its own, `<actor>/<its teammate>`, so a request written for it reaches it while it works. Delegates read an inbox only when the lead has one. With `KATA_INBOX_USER` unset and the host's session-inbox switch on, a main session whose actor Kata's daemon names (`kata whoami`) gets its own address, `<actor>/<prefix>-<folder>-<id6>` (`<prefix>` is `cc`, `omp` or `pi`; `<id6>` is six hex digits of a hash of the session id), or `<actor>/<KATA_TEAMMATE>` when that is set. A lead with no address (the switch off, an actor Kata does not confirm, or a bare `<actor>` in `KATA_INBOX_USER`, a personal inbox) leaves a fleet with no delegate inbox. Versions: see [compatibility](install.md#compatibility).

## Set it up

The address is derived for you (above); `/kata status` shows it. To choose it yourself, export these where the lead runs:

```sh
export KATA_INBOX_USER=<actor>/<name>
export KATA_TEAMMATE=<name>   # optional; replies to the lead's comments go to <actor>/<teammate>
```

`<actor>` is the lead's Kata actor (`kata whoami`). On omp and pi the lead's teammate is fixed at its bind and is the name its derived address has, so replies to the comments the plugin writes reach the lead's inbox; a `kata comment` run from the lead's shell carries it only when `KATA_TEAMMATE` is exported, and on the other hosts replies reach the lead's inbox only when `KATA_TEAMMATE` is exported. Send a delegate a request with `kata notify <issue> --to <actor>/<teammate> --message …`; the delegate's prompt names its own address and the command that clears a request.

## What each host does

| Host | The lead | A delegate |
| --- | --- | --- |
| oh-my-pi | Follows the stream live; its prompt carries the inbox | Reads at its prompt and on its tool results ([oh-my-pi](../reference/oh-my-pi.md#inbox-on-tool-results)) |
| pi | Follows the stream live in an interactive session | A child pi process reads at its prompt and on its tool results every `KATA_INBOX_POLL_SECONDS` ([pi](../reference/pi.md)) |
| Claude Code | Follows the stream live and carries the inbox in each prompt, whatever the `contract` option says | Reads at spawn, then on its tool results (not `todo`) ([Claude Code](../reference/claude-code.md#live-inbox)) |
| OpenCode | Kata's hook supplies the lead's inbox | None: the plugin gives a delegate no inbox |
| Antigravity | The plugin injects the inbox at each model invocation ([Antigravity](../reference/antigravity.md#prompts-and-stops)) | Its assignment and inbox are injected the same way, at its own invocations |

## When a delegate reads

- At its first prompt, or at spawn on Claude Code.
- On a tool result, when the lead's live stream names the delegate's address.
- Otherwise every 2 minutes while the lead's stream runs: it covers requests on issues outside the stream's project.
- Without a live stream, every `KATA_INBOX_POLL_SECONDS` (15 seconds by default, `0` for every result).

Only a change since the delegate last saw its inbox is sent, as a `<kata_inbox>` block, and only requests from the lead's own actor are shown.

See also: [Use with Kata agent hooks](use-with-kata-agent-hooks.md#inbox-rules).
