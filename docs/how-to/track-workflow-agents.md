---
type: Guide
title: Track Claude Code Workflow agents
description: How to write a Claude Code Workflow script so each agent works one plan item, what the plugin tells the lead about untracked and refused agents, and how the lead's own tasks wait while a run is in flight.
generated: { by: omp/claude-opus-5-5, at: "2026-12-07T20:44:55Z" }
---

# Track Workflow agents in a plan

On Claude Code a `Workflow` script starts agents of its own. Each agent is tracked like a subagent: it works the plan item its prompt names, and a prompt that names none runs untracked. This guide shows how to write a script whose agents are tracked.

## Name one item per agent

Plan the work first with `todo init`, one item per agent, then quote each item's exact title in the prompt of the agent that works it. A prompt can also name its item with `task: <ref>`.

```js
export const meta = {
  name: 'parser-work',
  description: 'Build and document the parser, review it, then fix what the review found',
  phases: [{ title: 'Build' }, { title: 'Review' }, { title: 'Fix' }],
}
// The plan: todo init with "Implement parser module", "Review the parser module" and the ticket item "example#ef56: document the parser output".
const CONTEXT = 'Background: example#ab12 (the parser design) and example#cd34 (the old lexer).'
await parallel([
  () => agent(`Work on "Implement parser module". Leave the Kata issue open: the fix stage finishes it.\n${CONTEXT}`, { label: 'build', phase: 'Build' }),
  () => agent(`task: example#ef56\nDocument the parser output.\n${CONTEXT}`, { label: 'docs', phase: 'Build' }),
])
await agent(`Work on "Review the parser module": review the parser change and write what to fix to review.md. Change nothing else.`, { label: 'review', phase: 'Review' })
await agent(`Work on "Implement parser module": fix what review.md lists.\n${CONTEXT}`, { label: 'fix', phase: 'Fix' })
```

- A tracked agent closes its issue when it finishes. Write `leave the Kata issue open` in the prompt of a stage that a later stage finishes, as the build stage does here.
- The shared `CONTEXT` block cites two refs. Each tracked prompt marks its one task (a quoted title, or `task: example#ef56`), so the other refs are context only.
- The reviewer has a plan item of its own, quoted in its prompt, so it is tracked and no two agents work one item.
- Pass one agent's result to the next without naming items: an embedded report that names an item's title or ref makes the spawn name two targets, and it is refused. Have the agent write its report to a file and tell the next agent the path.
- A reviewer that has no item of its own must name nothing of the plan: no item title and no plan ref. A prompt that names exactly one unmarked ref, or one item's title, binds to it as its task.
- When the plan has an open item and the lead launches a Workflow whose script names none, and no string in its `args` names one either (each read as a whole prompt), the launch result says the agents run untracked. The check reads the script as written, so a prompt the script builds at run time can be judged either way; the per-run line after the agents end lists those that named nothing and ran untracked. A script the plugin cannot read gets a line saying so.
- After the run, the untracked agents of one run are told together (`3 agents of Workflow run wf_x ran untracked (...)`), one line per run for those that ended since the last result, where each agent would otherwise have told its own.

## Make the item at spawn

When the work has no item yet, a line of the agent's prompt that reads `Kata task: <title>` makes one: the plugin creates the item as a child of the plan parent, in a phase named `Workflow: <meta.name>` (an `Agent` call's item goes in the last phase that is not a Workflow phase, and so does a lead's `todo append` with no phase), and binds the agent to it. The line is `Kata task:` at the start of its own line, then the title.

```js
await agent(`Kata task: Port module alpha\nPort the alpha module to the new API.`, { label: 'alpha', phase: 'Build' })
```

- One item per run and title: the same title spawned again in the run reuses the item and makes no second one. A title equal to an open item's title (ignoring case) binds that item and makes none. A blocked item stays blocked and the agent runs untracked, reporting on it; an item already delegated or held by another session is context only.
- A title that matches an item already closed or removed makes nothing: the agent runs untracked with that item as context, and the lead is told once. For a closed item the line says to reopen it (`kata reopen <ref>`) if the work is to be done again; a removed item stays removed, and the line says to append it again.
- A run makes at most 250 items this way; its later agents run untracked, and the lead is told once.
- With no plan parent yet, nothing is made and the agent runs untracked; run `todo init` first.
- The lead's next `todo` result says once how many items a run added since the last result, or which item a lone agent added. The item is made before the agent starts, so a spawn that is then denied may leave a pending item. A Workflow script that contains a `Kata task:` line gets no untracked-run advice at launch.

## Refs that are only context

A script often puts refs in a shared context block. A ref in a prompt that is not marked as the task is context, and the agent does not take its issue. To name the one task an agent works, write `task: <ref>` next to it, or quote the title of a plan item. When a prompt cites several refs and marks none, Kata refuses it as ambiguous. A prompt that names exactly one unmarked ref binds to it.

Reviewers of one item cite it as context. Only the agent that works the item names it as its task, because an item has one worker at a time.

## When Kata refuses an agent

An agent whose prompt names an item that is already delegated to another agent is refused: it does not run, and its `agent.spawn` is denied with the reason. The lead's next `todo` result or prompt carries one line per run and reason (`2 agents of Workflow run wf_x were refused and did not run (...)`).

Claude Code's types say that a deny is the error the script's `agent()` call throws. What a `parallel()` or `pipeline()` does with that error is not stated there, so catch it in the script if the rest of the run should go on.

Change the refused agent's prompt and run it again.

## The lead waits on its run

When the lead launches a Workflow while it has tasks in progress, those tasks wait on the run. `todo view` marks each `— waiting on Workflow <name>`, and the Stop reminder leaves them out. A Stop does not remind at all while a Workflow, a subagent or a shell is running or pending. A monitor alone does not hold the reminder back, since it can outlive every piece of work.

The wait ends when the run's completion notification arrives, or at a Stop that lists no Workflow in flight. The lead is then told to review the result and mark each waiting task done with evidence, block it or drop it. Kata's state is not touched: the plugin never marks a waited task done or blocked for the lead.
