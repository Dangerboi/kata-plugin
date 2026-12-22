---
type: Reference
title: Infinitary task mirror
description: Set up and run the program that mirrors Infinitary tasks into Kata, and how it picks projects, links, claims and closes the issues.
generated: { by: claude-code/claude-opus-5-6, at: "2026-12-22T15:25:00Z" }
---

# Infinitary

`plugins/infinitary/mirror.mjs` reads Infinitary's task board through its `infinitary-axi` command and keeps one Kata issue per task. It was read against the Infinitary source at c6e78e76 and has not been run against the app. What it cannot do is in [limits](../explanation/limits.md#infinitary).

## Set up and run

1. In Infinitary, open Settings → Integrations and turn on the Infinitary command.
2. Put `infinitary-axi` on `PATH`, along with `kata` (0.24.0 or later) and Node 22 or later.
3. From a checkout of this repository, run `node plugins/infinitary/mirror.mjs` in your own terminal. Infinitary refuses the command to programs it started, so a crewmate cannot run the mirror.

It runs until you stop it, printing a line for each issue it creates, claims, closes or marks for review. It reads the whole board at the start, after each task change and at least about once a minute. When Infinitary is closed, its command is off or Kata does not answer, it prints the reason once and tries again every minute. It keeps no file of its own: each issue's `infinitary.task` and `infinitary.links` metadata name its task and the links the mirror made, so a restart continues with the same issues.

## Which tasks

Every work task on the board except reviews, the first mate's own tasks included. The board holds open and active tasks, those closed in the last 7 days, the parents of both, and pinned tasks, so a first run also brings in recently finished work. Questions, decisions and operations get no issue.

## Which project

1. The Kata project bound to the folder of the task's repository, or of the Infinitary project's first repository when the task has none.
2. Without a folder on this computer or a binding, the project `KATA_DEFAULT_PROJECT` names, with the Infinitary project's name (lowercase, dashes for spaces) as a label.
3. Without that variable, a Kata project with the Infinitary project's name, created if missing.

## What each issue gets

- **Creation:** the task's title, its goal as the body, and the `infinitary` label.
- **Links:** the parent, and a `blocked_by` for each task it waits on. A link the mirror made is removed when Infinitary drops it; links you add yourself stay.
- **Claim:** once the task has a crewmate, an unowned issue is claimed under your Kata actor, with a teammate name made from the crewmate's. An issue someone else owns is left alone.

## How issues close

| Task in Infinitary | Issue in Kata |
| --- | --- |
| Done, with merged pull requests | Closes with each one as `pr:` evidence |
| Done, with a result only | Closes with `external:Infinitary task <key>` as evidence and the result in the message |
| Done, with neither | Stays open for review |
| Dropped, other than failed | Closes as wontfix with the recorded reason, note and replacement |
| Failed | Stays open for review |

The result is the crewmate's report, else the recorded closing facts, else, for a finished parent that had no crewmate, its closing note. Children close before their parent. A close Kata refuses also leaves the issue open for review; a sibling throttle, an open child or an outage is tried again instead.

An issue left for review gets one comment with the reason and the `needs-review` label. The mirror does not try its close again until you remove the label.
