---
type: Reference
title: Infinitary task mirror
description: Set up and run the program that mirrors Infinitary tasks into Kata, and how it picks projects, links, claims and closes the issues.
generated: { by: codex/gpt-6, at: "2026-12-23T05:54:39Z" }
---

# Infinitary

`plugins/infinitary/mirror.mjs` reads Infinitary's task board through its `infinitary-axi` command and keeps one Kata issue per task. This program was run against the real `infinitary-axi` and Infinitary's core at c6e78e76, with Kata 0.27.0, no app window and no crewmate; merged pull requests as evidence, replaced tasks, `KATA_DEFAULT_PROJECT` and an issue someone else owns were not part of that run. What it cannot do is in [limits](../explanation/limits.md#infinitary).

## Set up and run

1. In Infinitary, open Settings → Integrations and turn on the Infinitary command.
2. Put `infinitary-axi` on `PATH`, along with `kata` (0.24.0 or later) and Node 22 or later.
3. From a checkout of this repository, run `node plugins/infinitary/mirror.mjs` in your own terminal. The mirror takes no options. Infinitary refuses the command to programs it started, so a crewmate cannot run the mirror.

It runs until you stop it, printing a line for each issue it creates, claims, closes or marks for review. It reads the whole board at the start, on a task change and at least about once a minute; changes that come during a read or the second after it are read together. When Infinitary is closed, its command is off or Kata does not answer, it prints the reason once and tries again every minute. When creating, linking, claiming, reading or trying to close one task fails, it prints the task's key or ID and the reason, goes on with the others and tries that task again on the next read. While the reason stays the same it is not printed again. It keeps no file of its own: each issue's `infinitary.task` metadata names its task, so a restart continues with the same issues.

Two mirrors running at once need the same `KATA_DEFAULT_PROJECT`, or a task can get an issue in two projects.

## Which tasks

Every work task on the board except reviews, the first mate's own tasks included. The board holds open and active tasks, those closed in the last 7 days, the parents of both, and pinned tasks, so a first run also brings in recently finished work. Work that closed and left the board while the mirror was stopped gets no issue, but an issue it already had still closes. If issue creation fails and the task leaves the board before the mirror can retry successfully, it gets no issue and its parent does not wait for it. Questions, decisions and operations get no issue.

## Which project

1. The Kata project bound to the folder of the task's repository, or of the Infinitary project's first repository when the task has none.
2. Without a folder on this computer or a binding, the project `KATA_DEFAULT_PROJECT` names, with the Infinitary project's name as a label: `project-other-app` for "Other App".
3. Without that variable, a Kata project with the Infinitary project's name, `#` replaced by `-`, created if missing.

## What each issue gets

- **Creation:** the task's title, its goal as the body, and the `infinitary` label. The issue's title follows the task's, so one you edit in Kata is replaced. If you delete the issue while its task is on the board, the mirror prints Kata's refusal and files it again once 7 days have passed since the issue was created.
- **Links:** the parent, and a `blocked_by` for each task it waits on. Between two issues whose tasks are on the board, the board decides: the mirror adds the links it has and removes any other, yours included. Links to your other issues stay, and a parent you set there is kept over the task's. If a task leaves the board, waits on its issue and parent links to it stay too.
- **Claim:** once the task has a crewmate, an unowned issue is claimed under your Kata actor, with a teammate name made from Infinitary's name for it and the task: `crewmate 3` becomes `crewmate-3-949ddb`. The teammate name follows a new crewmate, also one who started and finished the task while the mirror was stopped. The mirror keeps a name you set and claims an unowned issue under it. If the name ends in the task’s generated six-character suffix, including the preceding hyphen (such as `-949ddb`), the mirror treats it as its own and may replace it. An issue another Kata actor owns is not claimed, and stays open for review when its task ends.

## How issues close

| Task in Infinitary | Issue in Kata |
| --- | --- |
| Done, with merged pull requests | Closes with each one as `pr:` evidence |
| Done, with a result only | Closes with `external:Infinitary task <key>` as evidence and the result in the message |
| Done, with neither, or carried on by another task with no merged pull request | Stays open for review |
| Dropped, other than failed | Closes as wontfix with the recorded reason, note and replacement |
| Failed | Stays open for review |

The result is the crewmate's report, else the closing note of a finished first mate's task or of a finished parent that had no crewmate. The mirror cuts results and drop reasons longer than 8,000 characters and marks the cut in the close message. Children close before their parent. If the links form a loop, Kata’s links take precedence within it. If a child fails to sync, is itself waiting or has an issue and is still open or active, the parent stays open without a review label and is tried again on the next read, unless you moved the child's issue under one of your other issues. This includes a dropped parent whose part keeps running. A close Kata refuses, such as a parent's with a child still open, also leaves the issue open for review. After a sibling throttle, an edit made meanwhile or an outage, the mirror stops closing and tries again within about a minute. A task deleted in Infinitary is reported, and its issue stays open. Its parent does not wait for it, so where the deleted task's issue is still under the parent's, Kata refuses the parent's close and the parent is left for review.

An issue left for review gets one comment with the reason and the `needs-review` label. The mirror does not try its close again until you remove the label.
