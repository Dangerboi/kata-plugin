---
type: Guide
title: Track Claude Code Workflow agents
description: How Claude Code Workflow agents are tracked in a plan, the item each gets from its label by default, how to name one yourself, how to leave an agent out, and what the plugin tells the lead about refused agents while the lead's own tasks wait on a run.
generated: { by: omp/claude-opus-5-6, at: "2026-12-31T11:40:00Z" }
---

# Track Workflow agents in a plan

On Claude Code a `Workflow` script starts agents of its own. Each agent is tracked like a subagent: it works the plan item its prompt names, and a prompt that names none gets an item of its own from its label (see [Agents that name nothing](#agents-that-name-nothing)). This guide shows how to name items yourself, and how to leave an agent out.

## Name one item per agent

Plan the work first with `todo init`, one item per agent, then quote each item's exact title in the prompt of the agent that works it. A prompt can also name its item with `task: <ref>`. An agent's label and name never claim an item: only its prompt does.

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

- A tracked agent closes its plan item when it finishes, and leaves a ticket open for you to close ([closing rules](../reference/closing-rules.md)). Write `leave the Kata issue open` in the prompt of a stage that a later stage finishes, as the build stage does here.
- The shared `CONTEXT` block cites two refs. Each tracked prompt marks its one task (a quoted title, or `task: example#ef56`), so the other refs are context only.
- The reviewer has a plan item of its own, quoted in its prompt, so it is tracked and the agents each work an item of their own.
- Pass one agent's result to the next without naming items: an embedded report that names an item's title or ref makes the spawn name two targets, and it is refused. Have the agent write its report to a file and tell the next agent the path.
- A reviewer that has no item of its own gets one from its label, if its prompt names nothing of the plan: no item title and no plan ref. A prompt that names exactly one unmarked ref, or one item's title, binds to it as its task.
- The launch result of a `Workflow` call says whether the run is tracked. The plugin does not read the script's prompts: an agent is judged when it spawns.
- After the run, the agents that were left out of tracking are told together (`3 agents of Workflow run wf_x ran untracked (...)`), one line per run for those that ended since the last result, where each agent would otherwise have told its own.

## Agents that name nothing

An agent whose prompt names no plan item, ticket or `Kata task:` line gets a plan item of its own when it spawns (it does not wait for it: the item is made while it runs; an agent whose prompt marks the plan parent as its task, or names a ticket or an item, still waits for its assignment), unless the `workflowItems` option (or `KATA_CLAUDE_WORKFLOW_ITEMS`) is off. Naming the plan parent only gives context, so it does not count as naming an item.

- The title is the agent's label (`label` in the script), else its description, else `Workflow agent <n>`. The phase is `Workflow: <meta.name>`. The item goes under the plan parent, or under the automatic parent made at the first agent when the plan has none.
- The item is the agent's own, whatever its label says: two agents with one label, or the run launched again, make an item each. A title that matches an item already in the plan binds nothing.
- The agent is told nothing of the issue and has no `todo` list under it: it closes nothing and reports in its reply. When it finishes, the plugin posts its answer as a report on the item and closes the item as done, under the agent's teammate, with `external:Workflow agent <name>, run <run>` as evidence (an agent with no label is named `Workflow agent <n>`, the item's title, and the evidence reads `external:Workflow agent <n>, run <run>`): the plugin cannot verify the work, so the evidence says where it was done. An agent that answered nothing and left no comment (one that returns a schema, say: the plugin is not handed that output) has its item closed the same way, and the close message says no report or comment was found. Check the report before you rely on it.
- An agent that fails or is stopped after it ran a tool leaves its item blocked and flagged `stuck`, with the reason, and its report on it. An agent that ran no tool and said nothing has its item closed as wontfix; so does one another hook denied, if its item was already being made (otherwise none is made).
- Write `leave the Kata issue open` in the prompt to keep the quiet hand back: the plugin posts the report and leaves the item open for you.
- A claim made while the run is going (`kata claim <ref>`) adopts that issue as the plan parent; the run's items move under it.
- With Kata's close throttle on, many agents ending together can delay the closes by minutes; the plugin retries them.

To leave one agent out, put `Kata: untracked` on a line of its own in its prompt: it runs untracked and its report goes on the plan parent. `workflowItems: false` does that for every agent that names nothing.

## Make the item at spawn

When the work has no item yet, a line of the agent's prompt that reads `Kata task: <title>` makes one (a title naming a ticket of a listed project, or a project no longer listed, is refused and the agent runs untracked): the plugin creates the item as a child of the plan parent, in a phase named `Workflow: <meta.name>` (an `Agent` call's item goes in the last phase that is not a Workflow phase, and so does a lead's `todo append` with no phase), and binds the agent to it. The line is `Kata task:` at the start of its own line, then the title.

```js
await agent(`Kata task: Port module alpha\nPort the alpha module to the new API.`, { label: 'alpha', phase: 'Build' })
```

- One item per run and title: the same title spawned again in the run reuses the item and makes no second one. A title equal to an open item's title (ignoring case) binds that item and makes none. A blocked item stays blocked and the agent runs untracked, reporting on it; an item held by another session is context only, and so is one held by an agent that is not of this run. An item held by an agent of this run is shared (see below).
- A title that matches an item already closed or removed makes nothing: the agent runs untracked with that item as context, and the lead is told once. For a closed item the line says to reopen it (`kata reopen <ref>`) if the work is to be done again; a removed item stays removed, and the line says to append it again.
- A run makes at most 250 items this way, items from labels included; its later agents run untracked, and the lead is told once.
- With no plan parent yet, the plugin sets one before the agent starts, and the item goes under it: an issue the lead claimed that did not bind ([Bind work to an issue](bind-work-to-an-issue.md)), else a new automatic parent. The line makes nothing while the plan is local (Kata was unreachable when it was made) or while the plugin has not yet been able to read the session's plan from Kata: the agent runs untracked and the lead is told.
- The lead's next `todo` result says once how many items a run added since the last result, or which item a lone agent added. The item is made before the agent starts, so a spawn that is then denied may leave a pending item (an item made from a label is closed as wontfix instead).

## Refs that are only context

A script often puts refs in a shared context block. A ref in a prompt that is not marked as the task is context, and the agent does not take its issue. To name the one task an agent works, write `task: <ref>` next to it (every other title and ref in the prompt is then context), or quote the title of a plan item (the other refs are then context). When a prompt cites several refs and marks none, Kata refuses it as ambiguous. A prompt that names exactly one unmarked ref binds to it.

Reviewers of one item cite it as context. Only the agent that works the item names it as its task, because an item has one worker at a time.

## Agents that share an item

The first agent of a run whose prompt names an open item (by quoted title, `task: <ref>` or a `Kata task:` line) is bound to it. Each further agent of the same run that names that item gets a child issue of its own under it and is bound to that, so its work and findings land on the item's tree. The child is made when the agent's delegate starts, before the engine accepts the spawn: an agent another hook then denies, or that ends before it runs a tool, has its child closed as wontfix, and a resumed agent whose child was dropped goes on untracked. If the agent that held the item was denied or handed it back before a later agent is decided, that agent takes the item itself. A blocked item takes no child: its agents run untracked and report on it. The item stays the first agent's: the other agents are told it is context only and not to close it.

- A ticket item works the same way: further agents get children of the ticket, and the other open items that name the ticket do not refuse them. They close those children themselves. The first agent leaves the ticket open for you, unless its prompt says "don't leave the Kata issue open".
- Kata closes an item only after its children, so a `kata close` of the item is refused while a child is open. When that is the first agent's own close, or the lead's `todo done`, the plugin holds it and retries it at each drain once the children close, whole (message, comment and evidence as given). The agent is told its close is held (the call is denied, not run); its exit raises no flag or hand-back for it, and the lead is told once. If an agent ends without closing its child, every agent of the run has ended and no agent of this session still holds one of the open children, the held close would wait for good: the item's line in `todo view` and the Stop reminder then name the children still open, even while another Workflow has the item waiting, and so does the line for the run's end when the last agent had settled by then. Close the child and the held close runs, or block the item to take it up. The lead's `todo done` result says so. An agent's held close is recorded under that agent's teammate, though the plugin runs it later. An agent's close is held before it runs, decided from the plugin's own records alone (no Kata call): when they show open child issues made for agents of the run, the call is denied with a line naming them and the plugin runs the close as written at a drain once Kata reports the children closed. A close that fails then for another reason (a bad evidence form, a bad `--docbank` selector) is flagged for review with Kata's message after three drains. An item with no such open child gets its close untouched. The close held is a `kata close … --done` that is the whole command, with its flags as written (`--docbank <path>` and `--docbank=<path>` included, sent without the revision guard and key Kata refuses beside it, and a trailing `2>&1`), or Kata's MCP `close`. A `--dry` close, a close in a chain with other commands, one with another redirection or a pipe, and one whose message is a `$(…)` substitution or heredoc are not held. The plugin does not start the held item again or send it back to pending. A held close belongs to the agent that made it (or to the lead): only that agent's own exit is quiet, and any other agent's exit on the item raises the usual note, `needs-review` flag and hand-back. The hold is dropped at once, and the lead told once, when another agent takes the item up; the lead's own block or start of the item drops it at once with no line, once its status write has landed (a refused block or start keeps it). An agent's hold stands on the item as its assignment left it (in progress, its teammate, its name and place in the run): the item changing in Kata by other means since that assignment (a person edits it) drops the hold at the next drain, with a line. Kata refuses a `drop` of an item with open children, so a drop fails naming them and the hold stays; block the item to cancel the hold.
- The lead's next `todo` result says it once per run and item, for the children made since its last result (`2 agents of Workflow run wf_x work <ref> through child issues of their own`; `1 agent of Workflow run wf_x works <ref> through a child issue of its own`). Children made later are told again in a later result. `todo view` does not list the children.
- An agent's held close waits only for the children made for agents of the run (the plugin knows them from its records, or from the run's `claude.workflow_run` on the child issue in Kata, so a restart keeps them). If Kata shows another open child (a ticket's own sub-issue, say), the next drain after the holder hands the item back drops the hold, flags the item `needs-review` with a note naming the held close and those children, and tells the lead each time. A holder that is cut off (a restart, an abort) keeps its hold; one that fails drops it. The lead's held done waits for every open child, as Kata requires, and the lead can see them in Kata.
- Children made count toward the 250 plan items and child issues a run may make (`LIMITS.workflowItemsPerRun` in core/limits.ts); later agents run untracked and the lead is told once. A child still waiting to be made counts for nothing.

## When Kata refuses an agent

An agent whose prompt names an item that is already delegated to an agent of another run, or to an `Agent` call, is refused: it does not run, and its `agent.spawn` is denied with the reason, which says to wait for the holder, name another open item, or give the work its own item with a `Kata task:` line (a pi child gets the first two only: its `Kata task:` line makes no item). An agent of the holder's own run shares the item instead (above). A `Kata task:` line that names a held item (from another run, or in an `Agent` call) is no refusal: the agent runs untracked with the item as context, and the lead is told once. A ticket outside the plan that another agent holds is refused the same way. The lead's next `todo` result or prompt carries one line per run and reason (`2 agents of Workflow run wf_x were refused and did not run (...)`).

Claude Code's types say that a deny is the error the script's `agent()` call throws. What a `parallel()` or `pipeline()` does with that error is not stated there, so catch it in the script if the rest of the run should go on.

Change the refused agent's prompt and run it again.

## The lead waits on its run

When the lead launches a Workflow while it has tasks in progress, those tasks wait on the run. `todo view` marks each `— waiting on Workflow <name>`, and the Stop reminder leaves them out. A task whose held close waits on a child that an ended agent left open is named with that child instead of being asked for a mark. A Stop does not remind at all while a Workflow, a subagent or a shell is running or pending. A monitor alone does not hold the reminder back, since it can outlive every piece of work.

The wait ends when the run's completion notification arrives, or at a Stop that lists no Workflow in flight. The lead is then told to review the result and mark each waiting task done with evidence, block it or drop it; a ticket action is named by its ticket and row text. A task whose close is held is not asked for a mark: when the run failed, the line still says to review the failure. A task another run still waits on is not named yet, unless the run that ended failed (its notification's status is not `completed`): then the line says so and names the run the task still waits on. Kata's state is not touched: the plugin never marks a waited task done or blocked for the lead.
