---
type: Guide
title: Bind a session to an existing Kata issue
description: How to make an existing open Kata issue a session's plan parent with KATA_REF, /todo ref, a kata claim from the lead's shell or the OpenCode ref option.
generated: { by: omp/claude-opus-5-6, at: "2026-12-31T11:40:00Z" }
---

# Bind work to an issue

The main ways to bind an existing open issue to a session:

- Set `KATA_REF=example#abcd` before launching the harness (on OpenCode only with `opencode --standalone`; otherwise use the plugin's `ref` option, which dsh has too). Use a qualified ref when projects could be ambiguous. This is an explicit parent: the plugin never closes it automatically.
- On oh-my-pi, pi and Claude Code, type `/todo ref example#abcd`: the issue becomes the plan parent at once and the plan items under it load. Its other open sub-issues (made by hand, say) are not loaded: the agent's next `todo` result names up to three of them, and it works one by naming it as a ticket item (`<ref>: <action>`). A new item that looks like an open issue outside the plan is still made, linked to it as `related`, and named in the same way. It sets the parent of the session's first plan only, and `KATA_REF` wins.
- On every host, run `kata claim example#abcd` from the lead session's shell. The plugin binds it only when the command's success proves the claim:
  - `cd repo && kata claim example#abcd` and `make && kata claim example#abcd` bind.
  - `kata claim example#abcd; next` binds nothing, because the command's exit status is `next`'s, not the claim's; `make; kata claim example#abcd` binds.
  - `kata claim example#abcd | tee log` binds nothing.
  - `kata claim "$ref"` takes the ticket from Kata's success line, under the same shapes. When the command's output shows no such line, more than one could be it, the command also prints comments or bodies (`kata show`, `brief`, `events`), or a bare short id names no ticket of yours in the claim's folder, the next `todo` result says once that the plan did not move.
  - `kata next --claim --ttl 1h --agent` (Kata 0.29.0) binds the issue Kata picked, under the same shapes, when the output says the claim is held. Use `--agent` or `--json`: plain output does not say it. With `--project "$P"` or another value the shell expands, `--json` binds in any project; `--agent` binds only when that is the folder's project, so otherwise use `--json` or pass the project's name.

  You can also use the plugin's `ref` option or `todowrite`'s top-level `ref` (OpenCode), or name the ticket in the plan (`<project>#<short_id>: <action>`).

  A claim that did not bind is not lost. When the lead has no plan yet and starts an untracked delegate, the plugin looks at the claims it saw (piped, chained with `;`, or that timed out or hit a daemon error; for a `kata next --claim` that says held, also one followed by a command that failed in any way) and adopts the newest one that Kata shows open and owned by the session's actor and teammate as the plan parent, instead of making an automatic parent. It does not when `KATA_REF` is set or the plan already has items. On Claude Code the lead is also told once, on the `Bash` result of the claim, that it did not bind, with the fix: `todo init` with `ref`, or the bare `kata claim`. Elsewhere that line comes in the next `todo` result (`todowrite` on OpenCode, `todo_write` on dsh, `update_plan` on Codex, `todo_list` on Hermes). A claim of a ticket the plugin's own refusal told the lead to claim (assigned to it on its Kata page) is never adopted this way, and gets no line saying it did not bind: the lead keeps it as its own work.

A delegate's task binds the plan item or ticket it names by its exact title in quotes or its qualified ref; for work with no item yet, a line `Kata task: <title>` makes the item and binds it (see [Track Workflow agents](track-workflow-agents.md)). To cite other issues for reading, mark the one it works: write `task: <project>#<id>` as the only marker; every other title and ref is then context only. See [Work a ready queue](work-a-ready-queue.md).

A delegate closes the plan item it works, and leaves a ticket open for the lead to close. Either can be changed in its task text ([closing rules](../reference/closing-rules.md)).

A delegate whose task names a blocked plan item or ticket item is not bound to it: the item stays as it is, and the delegate's report is posted on the item's issue. Unblock the item first to bind a delegate to it.

A claim binds the session's first plan, and a later claim moves the plan once it has nothing open ([Claim detection](../reference/oh-my-pi.md#claim-detection)); `KATA_REF` takes precedence. The plugin removes the deadline of a claim it keeps, unless `KATA_KEEP_CLAIM_EXPIRY` is on ([Keep the deadline of a timed claim](work-a-ready-queue.md#keep-the-deadline-of-a-timed-claim)). Which shell shapes bind, what a claim does to attention and expiry, and what happens without an explicit parent: see [Claim detection](../reference/oh-my-pi.md#claim-detection).
