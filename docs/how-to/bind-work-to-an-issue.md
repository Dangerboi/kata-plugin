---
type: Guide
title: Bind a session to an existing Kata issue
description: How to make an existing open Kata issue a session's plan parent with KATA_REF, /todo ref, a kata claim from the lead's shell or the OpenCode ref option.
generated: { by: omp/claude-opus-5-5, at: "2026-12-12T04:40:00Z" }
---

# Bind work to an issue

The main ways to bind an existing open issue to a session:

- Set `KATA_REF=example#abcd` before launching the harness (on OpenCode only with `opencode --standalone`; otherwise use the plugin's `ref` option). Use a qualified ref when projects could be ambiguous. This is an explicit parent: the plugin never closes it automatically.
- On oh-my-pi, pi and Claude Code, type `/todo ref example#abcd`: the issue becomes the plan parent at once and its open children load. It sets the parent of the session's first plan only, and `KATA_REF` wins.
- On oh-my-pi, pi and Claude Code, run `kata claim example#abcd` from the lead session's shell. The plugin binds it only when the command's success proves the claim:
  - `cd repo && kata claim example#abcd` and `make && kata claim example#abcd` bind.
  - `kata claim example#abcd; next` binds nothing, because the command's exit status is `next`'s, not the claim's; `make; kata claim example#abcd` binds.
  - `kata claim example#abcd | tee log` binds nothing.

  OpenCode does not watch the shell for a claim: use the plugin's `ref` option or `todowrite`'s top-level `ref`; or name the ticket in the plan (`<project>#<short_id>: <action>`).

  A claim that did not bind is not lost. When the lead has no plan yet and starts an untracked delegate, the plugin looks at the claims it saw (piped, chained with `;`, or that timed out or hit a daemon error) and adopts the newest one that Kata shows open and owned by the session's actor and teammate as the plan parent, instead of making an automatic parent. It does not when `KATA_REF` is set or the plan already has items. On Claude Code the lead is also told once, on the `Bash` result of the claim, that it did not bind, with the fix: `todo init` with `ref`, or the bare `kata claim`. Elsewhere that line comes in the next `todo` result.

A delegate's task binds the plan item or ticket it names by its exact title in quotes or its qualified ref; for work with no item yet, a line `Kata task: <title>` makes the item and binds it (see [Track Workflow agents](track-workflow-agents.md)). To cite other issues for reading, mark the one it works: write `task: <project>#<id>` (or quote its exact title); the other refs are then context only. See [Work a ready queue](work-a-ready-queue.md).

A delegate whose task names a blocked plan item or ticket item is not bound to it: the item stays as it is, and the delegate's report is posted on the item's issue. Unblock the item first to bind a delegate to it.

A claim binds only the session's first plan, and `KATA_REF` takes precedence. Which shell shapes bind, what a claim does to attention and expiry, and what happens without an explicit parent: see [Claim detection](../reference/oh-my-pi.md#claim-detection).

The exception is a ticket another name owned that the plugin's refusal told the lead to claim (Kata 0.27.0 page assignment): the lead's `kata claim` of it is kept as the lead's own work, not taken as the plan parent. For a hinted claim the plugin writes the lead's teammate itself; the `kata meta set <ref> teammate <t>` advice is for a lead with a teammate that owns a ticket with none that the plugin did not see claimed after a hint. A claim that did not prove itself (piped, or its outcome unknown) is kept the same way, with its expiry dropped and attention started only when Kata shows the lead as the owner.
