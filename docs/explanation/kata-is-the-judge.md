---
type: Explanation
title: Why Kata, not the transcript, decides completion
description: Why the plugins decide completion from Kata's current children and accepted close events rather than from the agent's transcript.
generated: { by: human:Dangerboi, at: "2026-11-02T12:11:32Z" }
---

# Kata is the judge

A transcript records what an agent said and which commands it attempted. It does not establish that the issue owner accepted completion, that the evidence is valid, or that the latest child state is still closed.

Automatic-parent completion therefore reads Kata's current children and accepted close events. Revision and membership checks protect the final close from stale reads. This includes work completed by people or other tools, and avoids treating a process exit as success. Explicitly bound parents remain under their owner's control.

Shell-command proof parsing was dropped from automatic-parent closure and the OMP delegate path. Quoting, compound commands, stale HEAD reads, later writes, and missing tool events make a second verdict unreliable. The parent preserves the evidence Kata accepted, including non-shell evidence. A refused close remains visible as open work for review.

The plugins do keep one record of their own, and use it only to advise. Each actor, the lead and every delegate, has its own bounded, in-memory list of the simple commands the plugin saw succeed in a way the command's own exit proves (the last of a chain, or followed only by `&&`; never one behind `;`, `||` or a pipe, never a `kata` command), and of the files the write tools wrote. When a done close cites `test:<command>` (`--test`, `--evidence test:`, or the MCP `test` evidence) that is not among the actor's recorded commands, the actor gets a `Kata:` note that names the command and the ones it did run, and, for work that wrote only prose, data or media, points to `external:<where the work was done>` and `--reviewed <path>` first. The close is never refused or held for it: Kata accepts the evidence, and the note is the plugin saying what it could not see. The record speaks only while it is complete: after a restart, a resume of the session, or when it dropped old commands to make room, it is unknown what the actor ran, and the plugin says nothing; so it does when nothing was recorded for the actor. A shell close is noted once it succeeded; an MCP close is checked before it runs, so its note does not say the close stands. A shell command that may write files makes the actor's writes unknown, which drops the docs-only hint. Codex and Antigravity run each hook in its own process and keep no record, so they give neither note; OpenCode, dsh and Codex subagents get none either: their hosts drop the subagent's shell results or offer no channel for it.
