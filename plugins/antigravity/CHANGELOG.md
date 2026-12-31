# Changelog

## [Unreleased]

**The lead now closes tickets.** When a subagent finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that subagents used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on`, in the environment agy starts its hooks with, keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, a `task.md` edit changes nothing on the ticket and the agent is told once to claim it again.
  - A close the plugin still owed is dropped. After a new claim the agent closes the ticket again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.25.0). Upgrade Kata before you update the plugin, then rerun `kata agent-hook install antigravity`; an older Kata is refused with the upgrade message.
  - kata-antigravity 0.10.0 is the last version for an older Kata. To stay on it, check out the tag `antigravity-v0.10.0` and run `agy plugin install /path/to/kata-plugin/plugins/antigravity`.

#### Delegates

- A subagent that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan task still closes that itself.
  - Write "don't leave the Kata issue open" in the subagent's `Prompt` to let it close its ticket.
  - A `kata close` the subagent runs in `run_command` on an issue it must leave open is refused, and nothing else in that command runs. This includes a plan task whose prompt says "leave the Kata issue open".
  - When the subagent has ended, the ticket gets the `needs-review` label and an inbox request, with no `needs-human` flag. The lead is told once, with the `kata close` command.
  - The session reads that request only when `KATA_INBOX_USER` is a session address (`<actor>/<name>`).

### Fixed

#### Plans

- After a plan made while Kata was unreachable is copied into Kata, a task of a later phase is blocked by an earlier task that was completed in the meantime and still needs its evidence, so `kata ready` lists it only once that one is closed. Before, the link came with the next change to the plan. Reported by @salmonumbrella ([#911](https://github.com/Dangerboi/kata-plugin/issues/911)).

## [0.10.0] - 2026-12-27

### Added

#### Plans

- `kata next --claim` (Kata 0.29.0) counts as a claim: with `--agent` or `--json`, the issue it took becomes the plan parent, as after `kata claim`. Plain output does not say whether the claim is held, so it binds nothing. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
- The plan shows the Kata checklist of its items (`kata checklist`, Kata 0.29.0): `steps 1/3` below each open item, and the open steps below the item in progress that the session works itself. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).

### Changed

#### Plans

- Plan tasks and the automatic parent have an owner from the moment they are made, not only once they start, so `kata next --claim` (Kata 0.29.0) and `kata ready --unowned` offer them to nobody else. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
  - A plan task made by an earlier version gets its owner when it starts.
  - A session of another actor cannot start a pending task, just as it cannot take a started one. Sessions and subagents of the same actor still can, once no other session holds it.
  - If you share a plan under different actors, run `kata claim <ref> --force` before you start a task another actor owns.
  - `kata ready --owner <actor>` also lists the pending tasks of the actor's other sessions.

### Fixed

#### Plans

- The stop reminder no longer lists a pending task that waits on an open one, such as a later phase's task while the earlier phase is open, and none is sent when nothing else is left. A task in progress is still listed. Thanks to @salmonumbrella ([#891](https://github.com/Dangerboi/kata-plugin/issues/891)).
- A step closed since is no longer reopened, or made a second time, after a `task.md` write whose hook was cut off or killed. Ticking such a step `[x]` is no longer refused as a new finished item.
- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.

#### Delegates

- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- A subagent's report whose post failed after Kata had taken it (a timeout, say) is no longer posted a second time after the subagent goes on.
- A subagent's earlier question no longer stays up while it works again after Kata was slow or failing.
- While a subagent is being started on an item, a `task.md` edit that completes it or leaves it out is refused and told to try again; before, the refusal asked for a close, and a ticket item's completion went through. An edit that starts it is let through and writes nothing to it until a later edit finds that no subagent took the item. The reservation lasts at most a minute.

## [0.9.0] - 2026-12-24

### Added

#### Plans

- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).
- When a conversation starts, or goes on after ten idle minutes, the plugin asks `gh` about the pull requests its ticked items wait on, at most ten a time, and the next check goes on with the rest. The agent is told once which were merged, so that it closes those items' issues, and which were closed without merging. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).

### Changed

#### Install and update

- The install steps say that the hooks need Node 22 or later. Thanks to @salmonumbrella ([#822](https://github.com/Dangerboi/kata-plugin/issues/822)).

#### Contract

- A subagent is told how to clear a handled inbox request, and to write its Kata command out instead of keeping it in a variable. Thanks to @salmonumbrella ([#508](https://github.com/Dangerboi/kata-plugin/issues/508), [#800](https://github.com/Dangerboi/kata-plugin/issues/800)).

#### Plans

- A project name from `.kata.toml` is used exactly as written, spaces included (unless it starts with a dash). Open plans left in the project an earlier version named (`My-Project` for `My Project`) are told once, with the `kata move` commands. Under `KATA_DEFAULT_PROJECT`, a folder or repository name that would lose letters in its label, or has none, gets a short digest (`café` was `caf`, now `caf-1a2b3c4d`), so a filter on the old label misses new plans. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- A plan that repeats a finished step (`Run the tests`) gets a new issue for it; the finished one stays closed with its proof. A step that was dropped is still reopened. Thanks to @salmonumbrella ([#706](https://github.com/Dangerboi/kata-plugin/issues/706), [#571](https://github.com/Dangerboi/kata-plugin/issues/571)).
- Claiming another issue once the plan is finished moves the plan there, in the same session. While something is open, waits on a pull request or runs in a subagent, the plan stays and the agent is told what keeps it. Thanks to @salmonumbrella ([#758](https://github.com/Dangerboi/kata-plugin/issues/758), [#759](https://github.com/Dangerboi/kata-plugin/issues/759), [#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- An item that somebody else owns stays in the plan with its owner's name, out of the reminders and automatic starts. The agent can start others, may leave it out of its list, and is not told to close it. The plan's parent stays open until it is closed, and such an item does not keep the plan from moving on. Thanks to @salmonumbrella ([#743](https://github.com/Dangerboi/kata-plugin/issues/743), [#812](https://github.com/Dangerboi/kata-plugin/issues/812)).
- Inserting, reordering or removing phases rebuilds the blockers the plugin put between them, in the order the plan was submitted. Blockers you add stay, and one you remove during the session is not put back. Thanks to @salmonumbrella ([#610](https://github.com/Dangerboi/kata-plugin/issues/610)).
- The reminder tells ticket steps apart and says to leave their ticket open for its review. Thanks to @salmonumbrella ([#533](https://github.com/Dangerboi/kata-plugin/issues/533)).
- A session that is resumed after its plan was finished goes on under the same parent: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#761](https://github.com/Dangerboi/kata-plugin/issues/761), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Plans

- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- When the list leaves out a ticked item that waits on its pull request, the agent is told that its issue stays open. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A step Kata refused to create is told to the agent, tried again with the next list, and cannot be marked completed while it has no issue. Thanks to @salmonumbrella ([#498](https://github.com/Dangerboi/kata-plugin/issues/498), [#499](https://github.com/Dangerboi/kata-plugin/issues/499)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- A question that ends in a closing quote, bracket or Markdown mark, or in a question mark of another script, is not followed by a reminder to go on working. Thanks to @salmonumbrella ([#607](https://github.com/Dangerboi/kata-plugin/issues/607)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- A numbered checklist in `task.md` is mirrored like a bulleted one. Thanks to @salmonumbrella ([#736](https://github.com/Dangerboi/kata-plugin/issues/736)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- The plan rules and the refusal of a ticked item say how to finish one that waits only for its pull request. Thanks to @salmonumbrella ([#740](https://github.com/Dangerboi/kata-plugin/issues/740)).
- An automatic plan parent with somebody's open question stays open, and one the plugin closes no longer asks for a person. Thanks to @salmonumbrella ([#570](https://github.com/Dangerboi/kata-plugin/issues/570), [#751](https://github.com/Dangerboi/kata-plugin/issues/751)).
- A task that waited on a pull request keeps no mark of it once it is dropped or closed. Thanks to @salmonumbrella ([#509](https://github.com/Dangerboi/kata-plugin/issues/509)).
- A new step on a ticket whose status reads completed sets it back to pending. Thanks to @salmonumbrella ([#528](https://github.com/Dangerboi/kata-plugin/issues/528)).
- The reminder to go on working leaves out items that wait for a person's answer. Thanks to @salmonumbrella ([#522](https://github.com/Dangerboi/kata-plugin/issues/522)).
- Sending a ticket step back to pending no longer claims a ticket nobody holds. Thanks to @salmonumbrella ([#540](https://github.com/Dangerboi/kata-plugin/issues/540)).
- Dropping a ticket step says that the ticket's status is now pending and whether it stays claimed. Thanks to @salmonumbrella ([#534](https://github.com/Dangerboi/kata-plugin/issues/534)).
- The result of `kata claim --ttl` says when the plugin removes the expiry. Thanks to @salmonumbrella ([#543](https://github.com/Dangerboi/kata-plugin/issues/543)).
- The plan no longer says "waiting on merge" when Kata's `work.pr_state` records the pull request as merged or closed, and the agent is told once. Thanks to @salmonumbrella ([#532](https://github.com/Dangerboi/kata-plugin/issues/532)).
- Replacing or removing `work.pr_url` updates what the task says it waits for. Thanks to @salmonumbrella ([#524](https://github.com/Dangerboi/kata-plugin/issues/524)).
- While Kata is unreachable, the result of a changed list says that not all of it is recorded; an unchanged, recorded list stays quiet. Thanks to @salmonumbrella ([#511](https://github.com/Dangerboi/kata-plugin/issues/511)).
- A `task.md` that cannot be read after an edit changes nothing in Kata, instead of counting as an empty plan. Thanks to @salmonumbrella ([#594](https://github.com/Dangerboi/kata-plugin/issues/594)).
- An item finished while Kata was away is named once when Kata is back, with what is left to do. Thanks to @salmonumbrella ([#739](https://github.com/Dangerboi/kata-plugin/issues/739)).
- A first plan made after Kata went away is kept in the session and written once Kata answers. Thanks to @salmonumbrella ([#797](https://github.com/Dangerboi/kata-plugin/issues/797)).
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A finished item sent again with a changed or annotated title is not to be added again as new work. Thanks to @salmonumbrella ([#734](https://github.com/Dangerboi/kata-plugin/issues/734)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A step whose issue was renamed or moved in Kata stays that step: it can be finished, dropped and reworded, and it is not ticked while its issue is open. Thanks to @salmonumbrella ([#741](https://github.com/Dangerboi/kata-plugin/issues/741), [#742](https://github.com/Dangerboi/kata-plugin/issues/742)).
- Removing or renaming an item a subagent works on is refused with the reason, instead of being ignored. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A shell command that has nothing to do with Kata makes no Kata call, and a claim or plan update makes fewer. Thanks to @salmonumbrella ([#747](https://github.com/Dangerboi/kata-plugin/issues/747)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- When a finished item is reopened in Kata while the list still shows it ticked, the agent is told once, with the ref and what to do. Thanks to @salmonumbrella ([#838](https://github.com/Dangerboi/kata-plugin/issues/838)).
- Renaming a phase in the list renames it in Kata too, so its items stay together and a new one waits only on the phase before it. A dropped item set back to open after that keeps its issue. Thanks to @salmonumbrella ([#843](https://github.com/Dangerboi/kata-plugin/issues/843)).
- When the list leaves out an item somebody else owns, the agent is told once that its issue stays open and how to drop it later. Thanks to @salmonumbrella ([#846](https://github.com/Dangerboi/kata-plugin/issues/846)).
- The refusal of an item another session holds names the command that frees it when that session is gone, `kata meta unset <ref> todo.session`. Thanks to @salmonumbrella ([#839](https://github.com/Dangerboi/kata-plugin/issues/839)).
- A step that names a ticket somebody else holds, or one that is missing or closed, is no longer answered with advice to close an issue. Thanks to @salmonumbrella ([#848](https://github.com/Dangerboi/kata-plugin/issues/848)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).
- A plan another host gave phases keeps them when a list without headings takes it over, and a new item goes in its last phase.

#### Delegates

- A subagent that goes on while its earlier end is still being settled in Kata takes its issue up again once that is done, and the report of the run that goes on is no longer lost.
- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose prompt is exactly an item's title or ref works that item, however short the title. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
- A spawn that names two items whose titles overlap, each quoted on its own, is refused as naming two instead of taking the longer one. Thanks to @salmonumbrella ([#696](https://github.com/Dangerboi/kata-plugin/issues/696)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- An item stops asking for attention while its subagent works on it again. Thanks to @salmonumbrella ([#786](https://github.com/Dangerboi/kata-plugin/issues/786)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- "Leave every (or any, or all) Kata issue open" in a subagent's task keeps its issue open, as "leave the Kata issue open" does. A condition ("if you leave the Kata issue open") or a question no longer does. Thanks to @salmonumbrella ([#551](https://github.com/Dangerboi/kata-plugin/issues/551)).
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- A report on an item that waits is told as reported on, not as finished. Thanks to @salmonumbrella ([#558](https://github.com/Dangerboi/kata-plugin/issues/558)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- The item of a subagent whose Antigravity process is gone is free again, or back for review when it had started work, once the session is used again. A session that is still open in another window keeps its items. Thanks to @salmonumbrella ([#775](https://github.com/Dangerboi/kata-plugin/issues/775)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.

#### Inbox and attention

- A withdrawn request is announced once. Thanks to @salmonumbrella ([#644](https://github.com/Dangerboi/kata-plugin/issues/644)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, done, drop and resume. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Status

- The startup notice no longer points to `/kata status`, which Antigravity does not have. Thanks to @salmonumbrella ([#772](https://github.com/Dangerboi/kata-plugin/issues/772)).

#### Saved state

- Pruning old sessions keeps a file that was saved again meanwhile. Thanks to @salmonumbrella ([#657](https://github.com/Dangerboi/kata-plugin/issues/657)).

## [0.8.0] - 2026-12-20

### Added

#### Settings

- `KATA_ANTIGRAVITY_CONTRACT`, off by default, has the plugin inject the Kata contract and start the session attention of `KATA_REF` wherever Kata's Antigravity hook does not, so the hook becomes optional. Thanks to @salmonumbrella ([#449](https://github.com/Dangerboi/kata-plugin/issues/449)).
  - The lead's SessionStart of a new conversation reads `kata agent-hook status antigravity` and decides each feature on its own: Kata's hook keeps what it supplies, the plugin supplies what it does not (the contract also next to a hook installed with `--contract=false`), and where Kata's answer is unknown or the hook is outdated nobody does and the first plan step says so.
  - The contract goes in once per conversation. The plugin never ends attention: the Kata launcher's `EXIT` trap does, and on a `--conversation` resume, which fires no SessionStart, the launcher also starts it. The plugin supplies neither to a subagent's conversation, bound or not, nor to a SessionStart that carries no `rootConversationId` (a rootless subagent cannot be told apart); its first plan step says so only where Kata's hook is missing, as with the switch off.

#### Plans

- A `kata claim` of another issue after the plan has had `task.md` items now tells the lead, at its next invocation, that the session still adds items under the plan parent: it names both refs and says that a fresh session which claims the new issue before its first `task.md` puts new items there. The line comes once per claimed issue; a repeat claim of the parent and a failed claim stay quiet, and the items already in the plan stay where they are. With `KATA_REF` set, a claim of another issue gets one line saying `KATA_REF` fixes the plan parent and to set it to the new issue in a new session. Thanks to @salmonumbrella ([#459](https://github.com/Dangerboi/kata-plugin/issues/459)).
- A claim of a short ID that the plan does not move to is now told even when Kata took longer than the claiming hook could wait to give its project-qualified ref: the claim is kept in the session's state file, and the next tool hook of the session qualifies it, keeps the claim as the lead's own (owner checked, assignment expiry dropped, attention started) and tells it, once, at the lead's next invocation. A claim that cannot be qualified is dropped after a few hooks, or at once when its issue or folder is gone.
- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Changed

#### Status

- A Kata hook installed with `--contract=false` is reported at the first plan step as `attention only (user) — set KATA_ANTIGRAVITY_CONTRACT=on, or run kata agent-hook install antigravity` (or `(project)`).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `antigravity-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label antigravity-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request (Antigravity hands the plugin no request text, so there it falls through to the last step), then `antigravity session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- Antigravity sends no session-end event, so a parent whose session stopped is not marked when it ends: it keeps its open tasks and `work.attention` as they were. List such parents with `kata list --label antigravity-session --status open`. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. The hint is remembered in the session's state file, so a claim in a later hook is kept too. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).
- A done on a blocked task or ticket item no longer shows its closed issue with `work.attention` still `needs-human`: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- The todo rules tell a lead that new work goes in the list first, the plugin making and claiming its issue, and that a hand-made issue is only for a ticket or the issue the plan serves. Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan-parent rule names the shape the plugin really reads for `kata claim`: last in its chain, or with only `&&` commands after it, with commands before it fine, instead of "alone". Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan section of a prompt and the stop reminder list the steps in the order of `task.md`, within each phase, so a reorder or an insertion between two steps no longer shows the old order; steps the list does not name keep their places.
- A `kata claim` that failed no longer adopts its issue as the plan parent or drops an existing assignment expiry. When Antigravity's result carries no exit code, the plugin takes a claim as made only when Kata's own success line for that issue (`OK claim <id>`, `<id> assigned to <actor>`, `<id> already assigned to <actor> (no-op)`, or the `--json` issue) is in the output; an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) leaves the assignment, its expiry and the plan binding alone, and one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `task.md` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- An Antigravity conversation resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A subagent's brief says to leave its issue open for the lead when its report lists work that remains. Antigravity runs each hook in a process of its own, so it keeps no record of what a session ran or wrote and gives no note about a cited test and no docs-only evidence hint. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).
- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.
#### Status
- A Kata attention hook that has only an end entry no longer reads as installed: Antigravity's hook counts as complete with its SessionStart entry alone, since the launcher's `EXIT` trap writes the end. Thanks to @salmonumbrella ([#468](https://github.com/Dangerboi/kata-plugin/issues/468)).

## [0.7.0] - 2026-12-16

### Changed

#### Requirements

- The fix named for a refused Kata build says to check out a release tag before `make install`: Kata 0.27.0 treats a build past a tag as a development build. Thanks to @salmonumbrella ([#440](https://github.com/Dangerboi/kata-plugin/issues/440)).

### Fixed

#### Plans

- An automatic parent's `external` account for a child's `confirmed` evidence (a claim another teammate or author confirmed on an issue that sets `verify.required`) now names the claim's comment as well as the child; Kata takes a confirmed citation only on the claim's own issue, so the parent cannot cite it directly. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- An automatic parent held open because a child was closed done without evidence (as Kata 0.27.0's web page and Board allow) now gets one comment naming that child and who closed it, so the `needs-review` label explains itself. Thanks to @salmonumbrella ([#441](https://github.com/Dangerboi/kata-plugin/issues/441)).
- An automatic parent cites a child's Kata 0.27.0 `file` evidence as an external account naming the file and the hash the child recorded (an audit parent names it in its close message), where it called it evidence of an unknown type.

#### Delegates

- The line for a delegate that works in another project's folder says to create the issue without `--parent` also when Kata 0.27.0 refuses the link with `link_server_mismatch` or `relay_link_unsupported`, where it named only `federated_read_only`. Thanks to @salmonumbrella ([#436](https://github.com/Dangerboi/kata-plugin/issues/436)).
- On Kata 0.27.0 and later, refusing to delegate or plan a ticket another name owns now names the owner and says that, if it was assigned to you on its Kata page (a local Kata only), `kata claim <ref>` (for a session with a teammate, `kata claim <ref> && kata meta set <ref> teammate <teammate>`) lets you take it. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

## [0.6.0] - 2026-12-15

### Added

#### Development

- `bun run smoke:antigravity` runs the working tree's plugin in a real headless `agy -p` against a throwaway Kata store and checks the plan, delegate and refusal records its nine scenarios leave. It needs `agy` signed in, uses your own login, counts against the account and does not run in CI.

### Changed

#### Requirements

- Tested with agy 1.5.31 (was 1.5.29). The minimum stays 1.5.23.

### Fixed

#### Plans

- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.

#### Delegates

- A child started while the lead is unbound now binds the lead first, so it can get the lead's stored plan parent instead of none.
- A subagent that names no plan item now has its final report posted on the plan parent without waiting for a lead event that may never come (agy sends none at the end of a conversation).
  - Its Stop binds the lead's session; when that bind fails or runs out of the Stop's wait, a detached process of at most 30 seconds binds the lead and posts the report, once.
  - That process holds the conversation's lock for at most 10 seconds at a time, with a pause between holds, and steps aside while a waiting lead event keeps polling for it, so a lead event still gets the lock within its 16-second wait.
  - With Kata down throughout, the report waits for the lead's next event, as before.

## [0.5.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.

#### Plans

- A `task.md` item that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A subagent rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own claim budget plus 3 s), up from 5 s; one cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The line saying Kata did not take a change to the plan names the hub and says whether the next change tries again. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [0.4.0] - 2026-12-12

### Added

#### Settings

- `KATA_ANTIGRAVITY_DEBUG` names a file the hook appends the errors it survives to, one line each; `off`, `0`, `false` or `no` is no file. Without it those errors are dropped, as before.

### Changed

#### Contract

- `rules/AGENTS.md` and the `kata-run` skill are built from the plugin's own wording, so they say what the hook injects, and the close-as-wontfix command is spelled one way: `kata close <ref> --wontfix --message '…'`.
- The record of what the model was given is kept in a new shape, so each conversation's first model invocation after an update injects the inbox, rules and plan once more.

#### Plans

- A plan that becomes empty sends the lead one line saying so, once; before, the lead kept the last plan it was shown.
- Ticking `[x]` the last open item that names a ticket is accepted while the ticket is open, as on oh-my-pi: the ticket stays open until you close it once its work is reviewed and merged. It was refused until the ticket was closed.

#### Delegates

- The `work.attention_msg` a subagent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

#### Display

- A warning the core raises for the user is told to the lead once, and at most ten are kept, so one raised again at every event is no longer repeated; before, every one was queued.

#### Saved state

- Files of conversations untouched for 30 days (and the root file of each child they started) are removed at a lead's SessionStart; the plugin never removed them before. The cross-process lock is the one Codex uses, which closes a race in which one event could remove another's lock.

### Fixed

#### Settings

- `KATA_EXECUTABLE` is read like every other host's executable setting: surrounding spaces are cut and a blank value means `kata`.

#### Plans

- The notice shown when Kata is unreachable and the plan stays local names `task.md`, this host's own tool, where it said `todo`.
- The stop-reminder count starts again at the first model invocation after a turn that ended with no reminder owed. It was never reset, so after three reminders a conversation was never reminded again; agy sends no event for your prompt, so a turn's end is where the count restarts.
- A stop reminder waits for the lead to make progress since the last one: a tool call agy runs this plugin's hooks for (file writes and edits, shell commands, subagent calls and messages; not file reads) or a prompt of yours. The lead no longer gets all three in a row for turns of text alone.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A Kata call may print up to 256 MiB, where it was 64 MiB, so a plan parent whose delegate reports outgrow that is still read.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Status

- The lead is told once, at its first event of a conversation (and again after it sat idle), when Kata cannot be run, is below the minimum version, or is unreachable. The missing-contract-hook line takes the wording the other hosts use, and a resumed conversation does not repeat a notice it already gave.

#### Saved state

- A conversation whose saved state cannot be parsed is moved aside (`<id>.json.corrupt-<time>`) and starts again, with a line on stderr. Every event of it was answered `ask` for good before.

## [0.3.0] - 2026-12-11

### Changed

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).
- `todo done` is accepted on a plan task whose Kata issue has an `https` `work.pr_url`: the issue stays open, marked completed and waiting on the merge (`work.attention=needs-human`, with one comment naming the PR), and closes with `kata close --pr <url>` after the merge.

#### Delegates

- A report the plugin posts for a delegate is posted whole, no longer cut at 4000 characters: one over 8,000 characters reaches Kata on stdin, and only a report past 160,000 characters (near Kata's 1 MiB request limit) is cut.

### Fixed

#### Plans

- A folder whose `.kata.toml` names its project only by the legacy `identity` key, with a missing or blank `[project] name`, now counts as that project, as it does for Kata: the identity's last `/`- or `:`-separated segment.
- A ref inside a word of a non-ASCII project name (`ükata#abcd` when a project `kata` exists) is no longer read as a `kata` ref.

#### Delegates

- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

## [0.2.0] - 2026-12-09

### Changed

#### Contract

- With Kata 0.26.0's attention-only hook (`kata agent-hook install antigravity --contract=false`), the missing-hook notice says `attention only (user)` or `attention only (project)` and names the fix, `run kata agent-hook install antigravity`.

## [0.1.0] - 2026-12-09

First release, contributed by @salmonumbrella ([#178](https://github.com/Dangerboi/kata-plugin/pull/178)).

### Added

#### Plans

- Mirror the lead's `task.md` checklist into Kata issues under one parent, once agy reports the write. `[x]` is refused until the item's issue is closed with evidence, and an item that starts with `<project>#<short_id>:` works that ticket.

#### Delegates

- Bind an `invoke_subagent` child to the plan item its prompt names, by the conversation id its spawn result gives. Its report and its stop hand the work back; any other subagent runs untracked.

#### Prompts and guards

- Inject the plan rules, the plan, the inbox and a subagent's assignment at model invocations, and remind the lead of open items when it stops idle.
- Say, in the last line of the first step the plugin injects, when Kata's contract hook for Antigravity is missing (Kata 0.25.0 or later supplies it), and read Kata's hook again when a conversation resumes after 10 idle minutes (the line is shown again only when it differs from the last one shown). Inject each prompt section only when it changed, and answer within 20 seconds, because agy abandons a hook after about 30: a `kata show` of a ticket item that does not answer in 10 seconds (a single-process `kata`; a wrapper that keeps its output open runs to the 20-second budget) leaves the tick to `ask`.
- Refuse Kata refs in Git messages and repository writes, record the conversation on `kata close`, and read a shell command's exit code from its result.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.10.0...HEAD
[0.10.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.9.0...antigravity-v0.10.0
[0.9.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.8.0...antigravity-v0.9.0
[0.8.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.7.0...antigravity-v0.8.0
[0.7.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.6.0...antigravity-v0.7.0
[0.6.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.5.0...antigravity-v0.6.0
[0.5.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.4.0...antigravity-v0.5.0
[0.4.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.3.0...antigravity-v0.4.0
[0.3.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.2.0...antigravity-v0.3.0
[0.2.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.1.0...antigravity-v0.2.0
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/antigravity-v0.1.0
