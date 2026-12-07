---
type: Guide
title: Track Workflow agents in a plan
description: How to write a Claude Code Workflow script so each agent works one plan item, what the plugin tells the lead about untracked and refused agents, and how the lead's own tasks wait while a run is in flight.
---

# Track Workflow agents in a plan

On Claude Code a `Workflow` script starts agents of its own. Each agent is tracked like a subagent: it works the plan item its prompt names, and a prompt that names none runs untracked. This guide shows how to write a script whose agents are tracked.

## Name one item per agent

Plan the work first with `todo init`, one item per agent, then quote each item's exact title in the prompt of the agent that works it. A prompt can also name its item with `task: <ref>`.

```js
export const meta = { name: "parser-work" };

// todo init: "Implement parser module", "Document the parser output", "Review the parser module"
export default async function run({ parallel, agent }) {
  const [built, documented] = await parallel([
    () => agent({ prompt: 'Work on "Implement parser module". Leave the Kata issue open: the review stage finishes it.' }),
    () => agent({ prompt: 'Work on "Document the parser output".' }),
  ]);
  await agent({ prompt: `Work on "Review the parser module". Context: ${built}` });
}
```

- A tracked agent closes its issue when it finishes. Write `leave the Kata issue open` in the prompt of a stage that a later stage finishes.
- When the lead has a task in progress and launches a Workflow whose script names no open item, the launch result says the agents run untracked. A script the plugin cannot read gets a line saying so.
- After the run, one line per run lists its untracked agents (`3 agents of Workflow run wf_x ran untracked (...)`), where each agent would otherwise have told its own.

## Refs that are only context

A script often puts refs in a shared context block. A ref in a prompt that is not marked as the task is context, and the agent does not take its issue. To name the one task an agent works, write `task: <ref>` next to it, or quote the title of a plan item. When a prompt cites several refs and marks none, Kata refuses it as ambiguous.

Reviewers of one item cite it as context. Only the agent that works the item names it as its task, because an item has one worker at a time.

## When Kata refuses an agent

An agent whose prompt names an item that is already delegated to another agent is refused: it does not run, and its `agent.spawn` is denied with the reason. The lead's next `todo` result or prompt carries one line per run and reason (`2 agents of Workflow run wf_x were refused and did not run (...)`).

What the script sees depends on where the refused agent runs:

- Inside `parallel()` and `pipeline()` the refused agent returns `null`, and the rest of the run goes on.
- Outside them the refusal fails the run.

Change the refused agent's prompt and run it again.

## The lead waits on its run

When the lead launches a Workflow while it has tasks in progress, those tasks wait on the run. `todo view` marks each `— waiting on Workflow <name>`, and the Stop reminder leaves them out. A Stop does not remind at all while a Workflow, a subagent or a shell is still in flight.

The wait ends when the run's completion notification arrives, or at a Stop that lists no Workflow in flight. The lead is then told to review the result and mark each waiting task done with evidence, block it or drop it. Kata's state is not touched: the plugin never marks a waited task done or blocked for the lead.
