# Changelog

## [Unreleased]

**The lead now closes tickets.** When a child finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that children used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on`, in the environment Hermes runs in, keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, a `todo_list` write changes nothing on the ticket and the agent is told once to claim it again.
  - A close the plugin still owed is dropped. After a new claim the agent closes the ticket again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on, highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin, then rerun `kata agent-hook install hermes` if you use Kata's hook; an older Kata is refused with the upgrade message.
  - kata-hermes 0.8.0 is the last version for an older Kata. To stay on it, install its commit: `hermes plugins install Dangerboi/kata-plugin#plugins/hermes --enable --ref 645db640abcf1ba1430dbfdbcd613195446905ce`, with `--force` over an installed version.

#### Delegates

- A `delegate_task` child that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the child closed it. A child on a plan task still closes that itself.
  - Write "don't leave the Kata issue open" in the task to let the child close its ticket.
  - A close the child tries on an issue it must leave open is refused, in `terminal` (the whole command) and through Kata's MCP `close`. This includes a plan task whose text says "leave the Kata issue open".
  - The child can mark every `todo_list` item that names its ticket `completed` while the ticket is open, unless its task lets it close the ticket. Before, the last open one was refused until the ticket was closed.
  - When the child has finished, the ticket gets the `needs-review` label and the lead's inbox a request, with no `needs-human` flag. The lead is told once, with the `kata close` command.
- A subagent's Kata MCP claim, close and other issue writes carry its teammate from its first call. Before, they went as written until the plugin had read Kata's version. A server that refused the field on one of them is left alone for 10 minutes.

### Fixed

#### Plans

- After a plan made while Kata was unreachable is copied into Kata, a task of a later phase is blocked by an earlier task that was completed in the meantime and still needs its evidence, so `kata ready` lists it only once that one is closed. Before, the link came with the next change to the plan. Reported by @salmonumbrella ([#911](https://github.com/Dangerboi/kata-plugin/issues/911)).

#### Delegates

- A `kata mcp` server that refuses `teammate` on a subagent's claim, close or other issue write (one older than your `kata`) is left alone for 10 minutes after its first refusal: those writes then go as the subagent wrote them. Before, the plugin added the field again each time, so every one of them failed.
- A failed Kata MCP create or comment no longer makes the plugin take the server for another's and leave the teammate off its calls until a later create or comment succeeds. Only a refusal of `teammate` does.

#### Status

- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [0.8.0] - 2026-12-27

### Added

#### Plans

- `kata next --claim` (Kata 0.29.0) counts as a claim: with `--agent` or `--json`, the issue it took becomes the plan parent, as after `kata claim`. Plain output does not say whether the claim is held, so it binds nothing. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
- The plan shows the Kata checklist of its items (`kata checklist`, Kata 0.29.0): `steps 1/3` below each open item, and the open steps below the item in progress that the session works itself. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).
  - A subagent's `kata_checklist` call gets its teammate, as its other Kata writes do.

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
- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.

#### Delegates

- A subagent's report is no longer posted twice: when the subagent takes up work again while the report is being posted, or goes on after a post that failed although Kata had taken it (a timeout, say).
- A subagent that takes up work again while its previous end is still being settled now waits for that and gets its item back. Before, the item could be handed back under the new run, and a comment could read `undefined`.
- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- A failed subagent that gave no answer has its reason posted also when it had commented on its issue itself.
- A subagent's earlier question no longer stays up while it works again after Kata was slow or failing.
- While a subagent is being started on an item, a `todo_list` write that completes or cancels it is refused; before, a cancel closed it and a ticket item's completion went through. A write that starts it writes nothing to it; a later one does if no subagent took the item.

#### Inbox and attention

- `kata meta set <ref> work.attention ok` on a ticket the lead was told to claim starts session attention also while Kata answers. Before, it did only after an outage.
- Session attention that failed to start because Kata did not answer is tried again at the next prompt or `todo_list` call, for as long as the outage lasts. Tries are at least 30 seconds apart, and it is given up only after Kata has answered three times without taking the start.

## [0.7.0] - 2026-12-24

### Added

#### Plans

- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).
- When a session starts or is resumed, the plugin asks `gh` about the pull requests its finished items wait on, at most ten a start, and the next start goes on with the rest. The agent is told once which were merged, so that it closes those items' issues, and which were closed without merging. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).

#### Status

- The status warns about a teammate name Kata refuses and an inbox poll interval that is not a number. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

### Changed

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

- A path setting that starts with `~/` (the Kata executable, the debug file, the Node path) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Contract

- After a compaction the contract is sent again, also when Kata could not give it the first time. Thanks to @salmonumbrella ([#613](https://github.com/Dangerboi/kata-plugin/issues/613)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- When the list leaves out a finished item that waits on its pull request, the agent is told that its issue stays open. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A step Kata refused to create is told to the agent, tried again with the next list, and cannot be marked completed while it has no issue. Thanks to @salmonumbrella ([#498](https://github.com/Dangerboi/kata-plugin/issues/498), [#499](https://github.com/Dangerboi/kata-plugin/issues/499)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- A reply that ends in a question to the user is no longer followed by a reminder to go on working, also when the question ends in a closing quote, bracket or Markdown mark, or in a question mark of another script. Thanks to @salmonumbrella ([#607](https://github.com/Dangerboi/kata-plugin/issues/607)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- The note that a cited test never succeeded is right for tests run in a subshell, quoted or continued over lines, and silent when the plugin could not keep a long command. A run in one folder no longer stands for a test cited in another. Thanks to @salmonumbrella ([#567](https://github.com/Dangerboi/kata-plugin/issues/567), [#684](https://github.com/Dangerboi/kata-plugin/issues/684), [#765](https://github.com/Dangerboi/kata-plugin/issues/765)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- The plan rules and the refusal of a completed item say how to finish one that waits only for its pull request. Thanks to @salmonumbrella ([#740](https://github.com/Dangerboi/kata-plugin/issues/740)).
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
- An item finished while Kata was away is named once when Kata is back, with what is left to do. Thanks to @salmonumbrella ([#739](https://github.com/Dangerboi/kata-plugin/issues/739)).
- A first plan made after Kata went away is kept in the session and written once Kata answers. Thanks to @salmonumbrella ([#797](https://github.com/Dangerboi/kata-plugin/issues/797)).
- A folder linked to a Kata project during the session is noticed. Thanks to @salmonumbrella ([#579](https://github.com/Dangerboi/kata-plugin/issues/579)).
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A new todo list numbered from 1 no longer renames open items into other work, and an item that keeps its ticket stays the same item when it is reworded. Thanks to @salmonumbrella ([#711](https://github.com/Dangerboi/kata-plugin/issues/711), [#731](https://github.com/Dangerboi/kata-plugin/issues/731)).
- The reminder of open items comes only after a turn that used a tool, and shows the plan as Kata has it at that moment. Thanks to @salmonumbrella ([#732](https://github.com/Dangerboi/kata-plugin/issues/732), [#733](https://github.com/Dangerboi/kata-plugin/issues/733)).
- A finished item sent again with a changed or annotated title is not to be added again as new work. Thanks to @salmonumbrella ([#734](https://github.com/Dangerboi/kata-plugin/issues/734)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A step whose issue was renamed or moved in Kata stays that step: it can be finished, dropped and reworded, and it is not ticked while its issue is open. Thanks to @salmonumbrella ([#741](https://github.com/Dangerboi/kata-plugin/issues/741), [#742](https://github.com/Dangerboi/kata-plugin/issues/742)).
- Cancelling or removing an item a subagent works on is refused with the subagent's name, instead of being ignored, and rewording it under its id renames its issue instead of making a second one. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- When a finished or dropped item is reopened in Kata while the list still shows it ticked or dropped, the agent is told once, with the ref and what to do. Thanks to @salmonumbrella ([#838](https://github.com/Dangerboi/kata-plugin/issues/838)).
- Renaming a phase in the list renames it in Kata too, so its items stay together and a new one waits only on the phase before it. A dropped item set back to open after that keeps its issue. Thanks to @salmonumbrella ([#843](https://github.com/Dangerboi/kata-plugin/issues/843)).
- When the list leaves out an item somebody else owns, the agent is told once that its issue stays open and how to drop it later. Thanks to @salmonumbrella ([#846](https://github.com/Dangerboi/kata-plugin/issues/846)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).
- A plan too long for one prompt is cut to fit, open items first, and says how many items are left out, instead of going over the size at which Hermes moves the context to a file. Thanks to @salmonumbrella ([#853](https://github.com/Dangerboi/kata-plugin/issues/853)).
- The refusal of an item another session holds names the command that frees it when that session is gone, `kata meta unset <ref> todo.session`. Thanks to @salmonumbrella ([#839](https://github.com/Dangerboi/kata-plugin/issues/839)).
- A step that names a ticket somebody else holds, or one that is missing or closed, is no longer answered with advice to close an issue. Thanks to @salmonumbrella ([#848](https://github.com/Dangerboi/kata-plugin/issues/848)).
- A plan another host gave phases keeps them when a list without headings takes it over, and a new item goes in its last phase.
- A phase heading stays a heading when the list no longer holds any item under it, instead of getting an issue of its own.

#### Delegates

- A subagent that goes on while its earlier end is still being settled in Kata takes its issue up again once that is done, and the report of the run that goes on is no longer lost.
- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose goal is exactly an item's title or ref works that item, however short the title. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
- A spawn that names two items whose titles overlap, each quoted on its own, is refused as naming two instead of taking the longer one. Thanks to @salmonumbrella ([#696](https://github.com/Dangerboi/kata-plugin/issues/696)).
- The goal of a subagent decides which item it works; its `context` counts only when the goal names nothing, and then only a `task:` or `Kata task:` line in it. Thanks to @salmonumbrella ([#704](https://github.com/Dangerboi/kata-plugin/issues/704)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- "Leave every (or any, or all) Kata issue open" in a subagent's task keeps its issue open, as "leave the Kata issue open" does. A condition ("if you leave the Kata issue open") or a question no longer does. Thanks to @salmonumbrella ([#551](https://github.com/Dangerboi/kata-plugin/issues/551)).
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- A report on an item that waits is told as reported on, not as finished. Thanks to @salmonumbrella ([#558](https://github.com/Dangerboi/kata-plugin/issues/558)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- After a restart of Hermes, an item whose subagent went away with it is free again. Thanks to @salmonumbrella ([#775](https://github.com/Dangerboi/kata-plugin/issues/775)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Two tasks of one call for the same item are refused as that, not with "wait for the agent that holds it". Thanks to @salmonumbrella ([#735](https://github.com/Dangerboi/kata-plugin/issues/735)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.

#### Inbox and attention

- An inbox read that failed, or an address Kata has not named yet, is not reported as an emptied inbox. Thanks to @salmonumbrella ([#687](https://github.com/Dangerboi/kata-plugin/issues/687)).
- A withdrawn request is announced once. Thanks to @salmonumbrella ([#644](https://github.com/Dangerboi/kata-plugin/issues/644)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).
- A one-time notice that did not fit into a prompt waits for the next one. Thanks to @salmonumbrella ([#688](https://github.com/Dangerboi/kata-plugin/issues/688)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Status

- The status gives Kata's own reason when its hook settings could not be read, instead of the first 80 characters of an error. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).
- `/kata inbox` says why the session has no inbox address of its own. Thanks to @salmonumbrella ([#778](https://github.com/Dangerboi/kata-plugin/issues/778)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).

## [0.6.0] - 2026-12-20

### Added

#### Plans

- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `hermes-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label hermes-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `hermes session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).
- A done on a blocked task or ticket item no longer shows its closed issue with `work.attention` still `needs-human`: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- The todo rules tell a lead that new work goes in the list first, the plugin making and claiming its issue, and that a hand-made issue is only for a ticket or the issue the plan serves. Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan-parent rule names the shape the plugin really reads for `kata claim`: last in its chain, or with only `&&` commands after it, with commands before it fine, instead of "alone". Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan section of a prompt and the stop reminder list the steps in the order of Hermes's last `todo_list`, within each phase, so a reorder or an insertion between two steps no longer shows the old order; steps the list does not name keep their places.
- A `kata claim` that failed no longer adopts its issue as the plan parent or drops an existing assignment expiry. When Hermes's terminal result is not JSON and so carries no exit code, the plugin takes a claim as made only when Kata's own success line for that issue (`OK claim <id>`, `<id> assigned to <actor>`, `<id> already assigned to <actor> (no-op)`, or the `--json` issue) is in the output; an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) leaves the assignment, its expiry and the plan binding alone, and one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `todo_list` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- A Hermes session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the closing session or subagent run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. A subagent's Kata MCP close is checked before it runs, against the subagent's own runs. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A delegate that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a delegate that was assigned an issue is posted on that issue once, before the issue is handed back as before. A delegate that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).
- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [0.5.0] - 2026-12-16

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

## [0.4.0] - 2026-12-15

### Fixed

#### Plans

- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; `/kata status` retries at once and shows the plan parent as held.
- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.

#### Delegates

- A child started while the lead is unbound now binds the lead first, so it can get the lead's stored plan parent instead of none.
- A subagent that names no plan item and stops after the sidecar restarted now has its final report posted on the plan parent by its own stop, when the lead's session binds within the stop's wait.
  - A bind that fails leaves the report for the lead's next event; one that runs past the wait goes on in the sidecar and posts the report when it ends.
- An untracked subagent's report still waiting for the lead's plan parent is now posted when the lead's session ends, where it waited for a lead event that might never come.
  - A subagent that stops while or after its lead's session ends has its exit recorded and its report posted the same way; the session stays ended. Before, its stop was dropped.

## [0.3.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A child's Kata MCP claim, close and other issue writes now go under its teammate on Kata 0.27.0 and later; on an older Kata they run as written; a server that refuses the field on them (a `kata mcp` older than the CLI) is left alone for those writes for 10 minutes, then tried again, so a server restarted on a newer Kata gets it back (one still old refuses the writes sent before its refusal is learned again); its create, comment and notify keep it throughout.

#### Plans

- A `todo_list` item that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A child rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own claim budget plus 3 s), up from 5 s; one cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The line saying Kata did not take a change to the plan names the hub and says whether the next change tries again. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [0.2.0] - 2026-12-12

### Added

#### Settings

- A key of `plugins.entries.kata.settings` the sidecar does not read shows as a warning in `/kata status` (`X is not an option; did you mean Y?`), where it was ignored without a word.

### Changed

#### Settings

- A bare `kata` in the `terminal` commands is no longer rewritten to the configured executable, as in the other hosts: the setting names the Kata the plugin itself runs.

#### Contract

- The first prompt after an update sends the contract, rules and plan once more: the record of what the model holds is kept in a new shape.

#### Plans

- A plan that becomes empty sends the lead one line saying so, once; before, the lead kept the last plan it was shown.
- `completed` on the last open item that names a ticket is accepted while the ticket is open, as on oh-my-pi: the ticket stays open until the agent closes it once its work is reviewed and merged. It was refused until the ticket was closed.

#### Delegates

- The `work.attention_msg` a `delegate_task` child's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

#### Display

- A warning the core raises for the user is told to the lead once, and at most ten are kept, so one raised again at every event is no longer repeated; before, every one was queued.

#### Saved state

- The plugin data folder no longer keeps every session: an ended session's file and routes are deleted once nothing has written them for 7 days, any session's after 30. A subagent's start appends its route to `routes.jsonl` instead of rewriting `routes.json`.
- A session file that cannot be parsed is moved aside (`<id>.json.corrupt-<time>`, removed after 30 days) and the session starts again; before, the sidecar logged it and overwrote the file.

### Fixed

#### Plans

- The notice shown when Kata is unreachable and the plan stays local names `todo_list`, this host's own tool, where it said `todo`.
- Each prompt starts the stop-reminder count again. It was never reset, so after three reminders a session was never reminded again; a reminder still waits for the session to do some work, or a prompt of yours, since the last one.
- A prompt or a todo_list result is dropped as late by the wait the shim sends with the request, where the sidecar assumed 9 seconds against the shim's 10.
- A close the plugin itself runs (a dropped item's `wontfix`, a hand-back close) records the Hermes session, as a close the model makes does.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A session's attention end on an issue with more than 1 MiB of comments (long delegate reports) now runs: the ownership check before it could not read the issue.
- A Kata call may print up to 256 MiB, where it was 64 MiB, so a plan parent whose delegate reports outgrow that is still read.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.
- A subagent's `kata_create`, `kata_comment` or `kata_notify` on another server that only has Kata's tool names no longer gets a `teammate` added: a server is Kata's by the shape of the results it gave, as in the other hosts.

#### Inbox and attention

- The lead's own `kata inbox` in a `terminal` command reads the inbox address its session derived, as in the other hosts.

#### Status

- `/kata` answers `Kata could not answer /kata: <reason>` when it fails, where Hermes showed "Kata did not answer /kata in time".

## [0.1.0] - 2026-12-11

### Added

- A Kata plugin for Hermes Agent 1.0.2 and later: a Python shim that forwards Hermes's plugin hooks to a Node sidecar running the shared Kata core, one sidecar per profile. Turn it on per profile with `plugins.enabled`; `tracking` (or `KATA_HERMES_TRACKING`) turns it off.
- Each lead session's prompt carries Kata's contract (unless Kata's own `pre_llm_call` hook supplies it), the plan and the inbox, each only when it changed since it was last given, and everything again after a context compression. An inbox request that arrives mid-turn is added after the next tool result.
- A turn's end settles the session's Kata work; a reminder of open items waits for the next prompt, at most three per session. A session's end (CLI exit, `/new`, gateway reset, the exit of a `hermes -z` run, a cron run's end) closes its automatic plan parent.
- `delegate_task` children get Kata's untracked-delegate assignment, and their reports and exits reach the lead's record.
- The lead's `todo_list` is mirrored into Kata: each item is an issue under one plan parent, and an item others name as their parent is a phase heading.
- Completing an item whose issue is open, or leaving an open item out, is refused with what to do; `cancelled` closes the issue as wontfix.
- An item whose content changes under its id renames its issue, and two items with the same content are two issues.
- A lead's `delegate_task` binds each child to the plan item its goal names (in quotes, or by ref); the child's `kata` commands and Kata MCP calls run under its own teammate, its own `todo_list` is checked against its assignment, and its summary and status settle its record when its batch ends.
- A lead's `kata close` records the Hermes session for its transcript; a `terminal`, `write_file` or `patch` call that would put a Kata ref into the repository is refused.
- A lead session starts Kata attention on the issue it works when Kata's hermes harness supports it, and ends it with the session; with Kata's own attention hooks approved, the plugin leaves `KATA_REF`'s attention to them, except in cron and one-shot runs, which Kata's hooks never end. `/kata status` says who writes it, or why nobody does.
- With Kata's own hermes hooks installed, the plugin still gives the contract when Hermes runs outside a Kata workspace: Kata's hook gives none there, and Hermes 1.0.2 runs CLI and one-shot sessions in a gateway started in its own folder.
- `cron`, `gateway` or `kanban` set to false (or `KATA_HERMES_CRON`, `KATA_HERMES_GATEWAY`, `KATA_HERMES_KANBAN` set to `0`) leaves that kind of session and its subagents untracked; a kanban worker without `KATA_REF` keeps its own `todo_list` and subagents out of Kata.
- `/kata`, `/kata inbox` and `/kata refresh` in the lead session; `/kata status` names where each setting, `tracking` and `node` included, came from.
- When Node is missing or the sidecar keeps exiting, the lead's next prompt says why once, and `/kata` says it too.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.8.0...HEAD
[0.8.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.7.0...hermes-v0.8.0
[0.7.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.6.0...hermes-v0.7.0
[0.6.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.5.0...hermes-v0.6.0
[0.5.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.4.0...hermes-v0.5.0
[0.4.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.3.0...hermes-v0.4.0
[0.3.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.2.0...hermes-v0.3.0
[0.2.0]: https://github.com/Dangerboi/kata-plugin/compare/hermes-v0.1.0...hermes-v0.2.0
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/hermes-v0.1.0
