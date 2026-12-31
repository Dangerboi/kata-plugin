---
type: Reference
title: kata-plugin glossary
description: The terms kata-plugin uses for sessions and delegates, plans, closing, repository content and the inbox, each with the words to avoid.
generated: { by: omp/claude-opus-5-6, at: "2026-12-31T11:40:00Z" }
---

# kata-plugin

Plugins that keep an agent session's todo list in the Kata issue tracker, so planned work, delegated work and completion evidence live in Kata rather than in the transcript.

## Sessions and delegates

**Lead**:
The main agent session: it holds the plan and starts delegates.
_Avoid_: main agent, coordinator, parent session

**Delegate**:
An agent the lead starts to do part of the work: an omp `task` subagent, a pi child process, an OpenCode subagent session, a Claude Code `Agent`, Workflow agent or teammate, a Codex subagent, a dsh subagent, an Antigravity `invoke_subagent` child, or a Hermes `delegate_task` child.
_Avoid_: subagent, child, worker

**Remote delegate**:
(omp only) A delegate that omp-supervisor runs on another host, whose Kata is not the lead's. It closes nothing: the plugin on the lead's side settles its issue by how its job ended and where its work went.
_Avoid_: remote job (that is omp-supervisor's run, which the delegate stands for), offloaded agent

**Assignment**:
The issue a delegate works and the teammate it works it as.
_Avoid_: binding, worker binding (`Binding` is the stored plan parent and workspace pair, not the assignment)

**Context ref**:
A qualified ref a delegate's task text cites without working it, because the text marks another item or ticket as the work (its title quoted, its ref after `task` or `plan item` with a `:` or `=`, or a `Kata task:` line). The delegate's assignment lists it under "Context only": read it, do not claim, edit or close it.
_Avoid_: secondary target, related issue

**Task marker**:
A line `Kata task: <title>` in a delegate's task text, which makes a plan item of that title (unless an open item has it) and binds the delegate to it.
_Avoid_: spawn item

**Untracked delegate**:
(On Claude Code a Workflow agent is tracked by default through an item made from its label, even when it names only the plan parent, unless it says `Kata: untracked` or `workflowItems` is off.) A delegate with no assignment, because its task named no plan task it could take and no ticket, or (a pi child) the plugin refused its assignment; the lead tracks its work. When it exits with a report, the plugin posts the report as a comment on the plan parent, with no issue and no close of its own (when its task named a blocked item, which it is not assigned, the report goes on that item's issue instead, the ticket for a ticket item); a refused pi child's report is not posted there, and goes on the tickets or plan items it named when it named several, or on the one another agent already had. When its task text named nothing (naming the plan parent counts as naming something), the lead is told so, on Claude Code in the spawn's own result and elsewhere in its next todo result after the exit, and the line names the open plan item the text most resembles when the match is strong, as advice only.

**Lead notice**:
A one-time `Kata:` line the plugin queues for the lead's next todo result, on every host, keyed so each is told once per session. A todo `view` carries and uses them up like any result (omp's native `view` too, without waiting for the mirror); the user's `/todo` does not, and a delegate never sees one. Lines a host builds itself from the plan stay that host's.
_Avoid_: lead message, alert

**Ledger**:
What the core remembers of what a session's model already holds: the prompt sections each recipient was given (a section is sent again only when its text changes or the recipient's context was reset), the inbox request text it last saw, and the stop reminders given since the person's last prompt. A host saves it with its session, and every host tells the core when the person spoke (`session.input()`).
_Avoid_: told state, sent record, told ledger

**Hand back**:
Returning an exited delegate's still-open issue to the lead, marked for review (the `needs-review` label, a `needs-human` flag and a `kata notify`). A delegate that finished on a ticket leaves it open for the lead to close: the same marks without the flag. One that finished on a plan task whose task text said "leave the Kata issue open" (or "every", "any" or "all" for "the", singular or plural) leaves only its comment. A `needs-human` or `stuck` flag the delegate or a person set keeps its value and message. OpenCode and dsh start a handed-back item again only once the list has sent it `pending`, then `in_progress`. A question the delegate left is then kept in a comment.
_Avoid_: settle-back; release (a lead session giving up its own tasks)

**Return**:
Giving a closed issue a delegate still marks back to the lead, with no review: the lead's teammate, the final plan status, the delegate's keys removed.
_Avoid_: retire; release (a lead session giving up its own tasks)

**Tidy**:
Clearing what the plugin wrote on an issue it finds closed, right after its own close or later: the final plan status from the close reason, its stuck or hand-back flag and message, a hand-back's `kata notify`. The lead tidies only issues that are its own (its actor and teammate); a delegate tidies its own issue, its own plan's tasks and the tickets of its own ticket items (when they are its own, with no other delegate's keys). A Return tidies the issue too, and also removes the delegate's keys.
_Avoid_: retire, clean up

**Holder**:
The lead session that started or blocked an open plan task (`todo.session`), which is then a held task for every other session; other lead sessions are refused on the task until it releases it, a fork that replaces it inherits it, or one takes it over.
_Avoid_: owner (Kata's owner is an actor)

**Somebody else's item**:
An open item whose issue another actor owns, or another teammate of this actor that this session may not take over from: the plan shows its owner, the lead does not work, close or drop it, and may leave it out of a list.
_Avoid_: held item (that is another session's, see Holder)

**Release**:
A lead session giving up the plan tasks it holds when it ends: it shuts down, or switches to another session. A reload does not end it, and a fork that replaces it in the same process inherits its tasks instead. A task whose close is still pending is not released.

**Take over**:
A lead session making itself the holder of a plan task another session holds, on explicit request, with a comment naming both sessions.
_Avoid_: steal, reclaim

**Lapsed claim**:
With `KATA_KEEP_CLAIM_EXPIRY` on, a claim with a deadline that the session held and has lost without releasing it: the deadline passed, or the open issue has another owner or none. The plugin writes nothing to the issue but a delegate's report until it is claimed again.
_Avoid_: stale claim, dead claim

**Report**:
A delegate's final word on its work: the text of its last assistant message that has any, or what it yielded. The plugin posts it on the delegate's issue when the delegate left no comment of its own, on the plan parent when it was untracked (on the issue of the blocked item it named, when it named one), or on the targets a refused pi child named. A delegate whose assignment failed leaves it on its item, or on the plan parent when it was never bound to one.
_Avoid_: summary, result

**Finding**:
The comment on a delegate's issue (on the plan parent for an untracked one, or on the blocked item's issue when its task named one) that holds its latest word: its own last comment, or the report the plugin posted for it, which a follow-up's report replaces. The lead's next todo result names it by its handle, once.
_Avoid_: result, verdict

**Handle**:
A comment's short name as Kata prints it (`c:<suffix>`, valid only on that comment's own issue) and as the plugin tells it to the lead: `<issue>:<suffix>`, or `<project>#<issue>:<suffix>` for a qualified ref, valid from any issue.
_Avoid_: comment id, uid

## Plans

**Plan**:
A session's todo list, made of plan tasks and ticket items grouped in phases.
_Avoid_: todo plan, task list

**Plan parent**:
The issue a plan's plan tasks are children of: Kata's parent, either an automatic parent or an explicit parent.
_Avoid_: binding

**Automatic parent**:
A plan parent the plugin created for one session; it closes itself once its children are closed with evidence, or, once the session ends, as wontfix with no child at all when it holds an untracked delegate's report comment. A resume or a fork binds the one the plugin closed (Kata's close event says so), and the next plan task reopens it. One somebody else closed stays closed: the next plan task or untracked delegate's report starts a new one.
_Avoid_: auto parent, session parent, session issue

**Explicit parent**:
A plan parent the user or agent chose (`KATA_REF`, an init `ref`, `/todo ref`, a claimed ticket, or an adopted issue); it never closes itself.
_Avoid_: bound parent, claimed parent

**Plan task**:
A plan item that is a child issue of the plan parent.
_Avoid_: todo issue, child task

**Ticket item**:
A plan item that works an existing issue named at its start (`<project>#<short_id>: <action>`; `PR#1234:`, `issue#…`, `GH#…` count only when a project has that name). A step naming a project that Kata listed earlier and no longer lists is refused, unless the name is a tracker word. Kata calls it an issue; "ticket" only distinguishes an issue the plan names from one the plugin creates.
_Avoid_: named ticket, named item

**Local plan**:
A plan kept only in the session while Kata is unreachable, replayed into Kata when it returns.
_Avoid_: offline plan, session-local plan

**List refusal**:
The text that refuses a change of a host's own todo list (omp's `todo`, Codex's `update_plan`, Antigravity's `task.md`, Hermes's `todo_list`, dsh's `todo_write`) that Kata's rules forbid, from the list before the change and the list after it; one entry in the core for a lead and for a delegate.
_Avoid_: guard, todo gate, apply refusal

**Mirror**:
A host whose own todo list is the view of the plan (omp's `todo`, Codex's `update_plan`, Antigravity's `task.md`, Hermes's `todo_list`). The core follows that list, sends each change to Kata as the plan operations it stands for, and keeps what it last mirrored with the session branch; the host sets `mirror`, and the core derives everything else mirroring means (see `CoreOptions`).
_Avoid_: native host, native list

## Closing

**Pending close**:
A close Kata refused for now (throttled, or a ticket's close waiting on its open plan items) that the plugin retries. It counts as delayed, neither refused nor done.
_Avoid_: deferred close, retry

**Held close**:
A plan item's done close that Kata refused, or would refuse, while the item has open children: the plugin keeps it whole and makes it once they close, unless another agent takes the item up first or its title or body changes.
_Avoid_: blocked close, parked close

**Settlement**:
The closes the plugin still owes for a session: its pending closes, its held closes and its automatic parent's close.
_Avoid_: reconcile, close queue

**Ended session**:
A lead session deleted or archived while it still owes closes or delegate cleanups; it is finished once that work is done, by the instance that holds it or else by the next plugin setup, and its saved state is then forgotten.
_Avoid_: pending end, ended mark

## Repository content

**Ref guard**:
The check that refuses a write, or a `git commit`, `merge`, `tag` or `notes` message, adding a Kata ref the session works, so the model describes the behaviour instead; refs already in the file never count.
_Avoid_: ref filter, ref blocker, ticket-id check

## Inbox

**Session inbox**:
An inbox addressed to `<actor>/<name>`; its requests steer the session that reads it. A delegate has its own, `<actor>/<teammate>`.

**Personal inbox**:
An inbox addressed to a bare `<actor>`, holding requests for a person; no session reads it.
_Avoid_: person's inbox, user inbox

**Verdict**:
A reply (confirm, refute, supersede, or a plain reply from someone other than the comment's author and the lead) to a comment one of the lead's delegates left. The lead is told of it by a lead notice, read from Kata's event stream rather than the delegate's inbox slot, which Kata hides once the verifier closes its issue.
_Avoid_: review result, refutation notice

**Trusted request**:
An inbox request whose sender is the session's own actor; only these reach the agent.
