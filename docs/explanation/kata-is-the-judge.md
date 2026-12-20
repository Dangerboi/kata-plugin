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

The plugins do keep one record of their own, and use it only to advise. Each actor, the lead and every delegate, has its own bounded, in-memory list of the shell commands the plugin saw succeed, and of the paths it wrote. When a done close cites `test:<command>` (`--test`, `--evidence test:`, or the MCP `test` evidence) and that command is not among the actor's recorded runs, nor an earlier link of the same command line, the actor gets a `Kata:` note that names the command and the ones it did run, and, for work that wrote only prose, data or media, points to `external:<where the work was done>` and `--reviewed <path>` first. The close is never refused or held for it: Kata accepts the evidence, and the note is the plugin saying what it could not see. An actor with nothing recorded, such as after a restart or on a host that reports no shell results, is told nothing, because an incomplete record says nothing about what ran. The note goes to the lead with its next todo result, and to a delegate with a later tool result on hosts that attach notices to a delegate's results. OpenCode, dsh and Codex subagents get no such note: their hosts drop the subagent's shell results or offer no channel for it.
