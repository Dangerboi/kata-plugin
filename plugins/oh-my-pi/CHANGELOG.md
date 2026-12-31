# Changelog

All notable changes to `@dangerboi/kata-omp` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `omp-v<version>`. Up to 2.12.0, omp and pi released together under one kata-plugin `v<version>` tag, with pi's version (omp 2.12.0 is `v1.12.0`); those commits carry `omp-v` tags too.

## [Unreleased]

### Added

#### Delegates

- Subagents that omp-supervisor runs on another host are bound to the plan item or ticket their task text names, and the plugin settles that issue by how the job ended. It needs an omp-supervisor that sends the `supervisor:job` event, which the 0.13.0 release does not.
  - When the job ends `done` and its work landed, a plan task is closed with the landed commit as evidence. A ticket stays open, and the lead is told the commit.
  - Work that was applied uncommitted, waits on a branch or changed no files leaves the issue open, with a comment saying where the work is.
  - Any other end hands the issue back flagged for review, except that a job whose agent never ran gives it back as it was. When work turns out to have landed or to wait after the subagent had ended, as after a late cancel, a comment says so, and a line for the lead unless someone else holds the issue by then.
  - In the session on the other host the plugin adds no contract and no list rules, mirrors no `todo` list and refuses Kata writes. Reads run.

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on in a table (plain text while the agent works), highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Delegates

- A subagent that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan task still closes that itself.
  - Write "don't leave the Kata issue open" in the task text to let a local subagent close its ticket.
  - A close the subagent tries on an issue it must leave open is refused, in `bash` (the whole command) and through Kata's MCP `close`. This includes a plan task whose task text says "leave the Kata issue open".
  - Its `todo done` on an item of that ticket goes through while the ticket is open, unless its task text lets it close the ticket. Before, the ticket's last open item was refused until the ticket was closed.
  - When the subagent has finished, the ticket gets the `needs-review` label and your inbox a request, with no `needs-human` flag. The next `todo` result names the ticket with its `kata close` command.
- Upgrade from 7.0.0 or earlier while no subagents are running. A `/reload` into this version takes over nothing from the old one, so subagents running at that moment count as aborted once, and their issues can be handed back flagged while they still work.

### Fixed

#### Plans

- After a plan made while Kata was unreachable is copied into Kata, a task of a later phase is blocked by an earlier task that was completed in the meantime and still needs its evidence, so `kata ready` lists it only once that one is closed. Before, the link came with the next change to the plan. Reported by @salmonumbrella ([#911](https://github.com/Dangerboi/kata-plugin/issues/911)).

#### Status

- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [7.0.0] - 2026-12-28

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on` keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. It is a variable only, with no plugin setting. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, the plugin changes nothing on the ticket and the agent is told once to claim it again.
  - A close the plugin still owed is dropped. After a new claim the agent closes the ticket again.
  - Plan tasks under the ticket that the session's actor owns go on, and a `task` subagent's report is still posted on the ticket.
  - Your `/todo takeover <task>` or `/todo ref <ref>` also claims the ticket again while nobody else owns it.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin; an older Kata is refused with the upgrade message.
  - kata-omp 6.6.0 is the last version for an older Kata. To stay on it, install it from npm: `omp plugin install @dangerboi/kata-omp@6.6.0`. The marketplace installs from `main`, so uninstall a marketplace install first.

#### Delegates

- A subagent's Kata MCP claim, close and other issue writes carry its teammate from its first call. Before, they went as written until the plugin had read Kata's version. A tool that omp lists without a `teammate` field is still left alone.

### Fixed

#### Plans

- A `/todo` command that names an item which left the plan because its ticket was deleted says so. Before, it answered "No todo plan yet" or that there is no such task.

#### Delegates

- A `/reload` (omp 19.8.15 or later) keeps the plan, the running subagents and the session's attention as they are. Before, it marked a running subagent's task aborted, flagged the plan parent `needs-human` and never posted the subagent's report. A subagent that starts, is woken, reports or finishes while the plugin is being replaced is caught up from omp's jobs and its session file. The first `/reload` that upgrades from an earlier version still behaves as before ([limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md#oh-my-pi)). Thanks to @Ribelio ([#901](https://github.com/Dangerboi/kata-plugin/issues/901)).

## [6.6.0] - 2026-12-27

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

- The Kata refs the plugin adds to omp's stop reminder leave out a pending item that waits on an open task, such as a later phase's item while the earlier phase is open; omp's own reminder text still names it. Thanks to @salmonumbrella ([#891](https://github.com/Dangerboi/kata-plugin/issues/891)).
- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.

#### Delegates

- A subagent's report is no longer posted twice: when the subagent takes up work again while the report is being posted, or goes on after a post that failed although Kata had taken it (a timeout, say).
- A subagent that takes up work again while its previous end is still being settled now waits for that and gets its item back. Before, the item could be handed back under the new run, and a comment could read `undefined`.
- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- While a subagent is being started on an item, the lead's `todo` `done`, `drop` and `rm` on it are refused; before, `drop` and `rm` closed it and a ticket item's `done` went through. A `todo` `start` of it writes nothing and says nothing; the next list change writes it if no subagent took the item.
- A `task` call that another extension or the approval prompt refused no longer keeps its item reserved.

#### Inbox and attention

- `kata meta set <ref> work.attention ok` on a ticket the lead was told to claim starts session attention also while Kata answers. Before, it did only after an outage.
- Session attention that failed to start because Kata did not answer is tried again at the next prompt or todo call, for as long as the outage lasts. Tries are at least 30 seconds apart, and it is given up only after Kata has answered three times without taking the start.

## [6.5.0] - 2026-12-24

### Added

#### Plans

- When a session starts or is resumed, the plugin asks `gh` about the pull requests its finished tasks wait on, at most ten a start, and the next start goes on with the rest. The agent is told once which were merged, so that it closes those tasks, and which were closed without merging. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).
- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).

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
- A session that is resumed or forked after its plan was finished goes on under the same parent: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#761](https://github.com/Dangerboi/kata-plugin/issues/761), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable or option to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Contract

- The Kata contract is given also when another prompt section opens with the same words. Thanks to @salmonumbrella ([#776](https://github.com/Dangerboi/kata-plugin/issues/776)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- When the list leaves out a finished task that waits on its pull request, the agent is told that its issue stays open. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A step Kata refused to create is told to the agent, tried again with the next list, and cannot be marked completed while it has no issue. Thanks to @salmonumbrella ([#498](https://github.com/Dangerboi/kata-plugin/issues/498), [#499](https://github.com/Dangerboi/kata-plugin/issues/499)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- An automatic parent two sessions share is closed by the one that ends last. Thanks to @salmonumbrella ([#577](https://github.com/Dangerboi/kata-plugin/issues/577)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- The note that a cited test never succeeded is right for tests run in a subshell, quoted or continued over lines, and silent when the plugin could not keep a long command. A run in one folder no longer stands for a test cited in another. Thanks to @salmonumbrella ([#567](https://github.com/Dangerboi/kata-plugin/issues/567), [#684](https://github.com/Dangerboi/kata-plugin/issues/684), [#765](https://github.com/Dangerboi/kata-plugin/issues/765)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- An automatic plan parent with somebody's open question stays open, and one the plugin closes no longer asks for a person. Thanks to @salmonumbrella ([#570](https://github.com/Dangerboi/kata-plugin/issues/570), [#751](https://github.com/Dangerboi/kata-plugin/issues/751)).
- A task that waited on a pull request keeps no mark of it once it is dropped or closed. Thanks to @salmonumbrella ([#509](https://github.com/Dangerboi/kata-plugin/issues/509)).
- A new step on a ticket whose status reads completed sets it back to pending. Thanks to @salmonumbrella ([#528](https://github.com/Dangerboi/kata-plugin/issues/528)).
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
- A late todo result of an earlier session no longer uses up the next session's notice about a closed ticket. Thanks to @salmonumbrella ([#645](https://github.com/Dangerboi/kata-plugin/issues/645)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A step whose issue was renamed or moved in Kata stays that step: it can be finished, dropped and reworded, and it is not ticked while its issue is open. Thanks to @salmonumbrella ([#741](https://github.com/Dangerboi/kata-plugin/issues/741), [#742](https://github.com/Dangerboi/kata-plugin/issues/742)).
- Cancelling, removing or renaming an item a subagent works on is refused with the reason, instead of being ignored. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A `workspace` that is quoted, starts with `~` or does not exist is read as meant or refused, instead of falling back to the current project. Thanks to @salmonumbrella ([#811](https://github.com/Dangerboi/kata-plugin/issues/811)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- When a finished or dropped item is reopened in Kata while the list still shows it ticked or dropped, the agent is told once, with the ref and what to do. Thanks to @salmonumbrella ([#838](https://github.com/Dangerboi/kata-plugin/issues/838)).
- Renaming a phase in the list renames it in Kata too, so its items stay together and a new one waits only on the phase before it. A dropped item set back to open after that keeps its issue. Thanks to @salmonumbrella ([#843](https://github.com/Dangerboi/kata-plugin/issues/843)).
- When the list deletes or drops an item that a subagent, another person or another session works, the agent is told once that its issue stays open and how to drop it later. Thanks to @salmonumbrella ([#846](https://github.com/Dangerboi/kata-plugin/issues/846)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).

#### Delegates

- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose prompt, description or name is exactly an item's title or ref works that item, however short the title; when they name different items, the spawn is refused. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
- A spawn that names two items whose titles overlap, each quoted on its own, is refused as naming two instead of taking the longer one. Thanks to @salmonumbrella ([#696](https://github.com/Dangerboi/kata-plugin/issues/696)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- "Leave every (or any, or all) Kata issue open" in a subagent's task keeps its issue open, as "leave the Kata issue open" does. A condition ("if you leave the Kata issue open") or a question no longer does. Thanks to @salmonumbrella ([#551](https://github.com/Dangerboi/kata-plugin/issues/551)).
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- A report on an item that waits is told as reported on, not as finished. Thanks to @salmonumbrella ([#558](https://github.com/Dangerboi/kata-plugin/issues/558)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Two tasks of one call for the same item are refused as that, not with "wait for the agent that holds it". Thanks to @salmonumbrella ([#735](https://github.com/Dangerboi/kata-plugin/issues/735)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.

#### Inbox and attention

- Once the last inbox request delivered as a message of its own is cleared, the model is told that none stands. Thanks to @salmonumbrella ([#625](https://github.com/Dangerboi/kata-plugin/issues/625)).
- A second teammate's request on the same issue in the same words is delivered. Thanks to @salmonumbrella ([#620](https://github.com/Dangerboi/kata-plugin/issues/620)).
- An inbox read that failed, or an address Kata has not named yet, is not reported as an emptied inbox. Thanks to @salmonumbrella ([#687](https://github.com/Dangerboi/kata-plugin/issues/687)).
- A reread that failed after a reset, a deletion or a restore is tried again, and an update that arrived earlier no longer overwrites a newer read. Thanks to @salmonumbrella ([#611](https://github.com/Dangerboi/kata-plugin/issues/611), [#658](https://github.com/Dangerboi/kata-plugin/issues/658)).
- A session resumed from another folder reads the replies sent to its own address. Thanks to @salmonumbrella ([#777](https://github.com/Dangerboi/kata-plugin/issues/777)).
- The suggested `kata notify` command works when the user name has a space. Thanks to @salmonumbrella ([#804](https://github.com/Dangerboi/kata-plugin/issues/804)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).
- Two Kata calls of one kind in one command each teach the plugin their own ref. Thanks to @salmonumbrella ([#669](https://github.com/Dangerboi/kata-plugin/issues/669)).

#### Display

- The `#` menu keeps matching while a word with a hyphen or a dot is typed. Thanks to @salmonumbrella ([#723](https://github.com/Dangerboi/kata-plugin/issues/723)).

#### Status

- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).
- `/kata inbox` says why the session has no inbox address of its own. Thanks to @salmonumbrella ([#778](https://github.com/Dangerboi/kata-plugin/issues/778)).
- A request whose title is not known is listed without one instead of with an empty title. Thanks to @salmonumbrella ([#722](https://github.com/Dangerboi/kata-plugin/issues/722)).
- A `kata close` with another command behind it labels the session in AgentsView when its output, or the session Kata recorded with it, shows that it worked. Thanks to @salmonumbrella ([#805](https://github.com/Dangerboi/kata-plugin/issues/805)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).
- `/kata status` shows omp's todo backend and how to pick Kata when another is selected, and marks an omp below the minimum version. Thanks to @salmonumbrella ([#840](https://github.com/Dangerboi/kata-plugin/issues/840)).

#### Saved state

- Pruning old sessions keeps a file that was saved again meanwhile. Thanks to @salmonumbrella ([#657](https://github.com/Dangerboi/kata-plugin/issues/657)).

## [6.4.0] - 2026-12-20

### Added

#### Delegates

- A `task` result ends with one `Kata:` line per spawn naming the subagent's id, the plan item or ticket it works (or `untracked`), its model and its effort, with the effort requested until omp reports the resolved level; the lead's next `todo` result says once what a background spawn resolved to. Thanks to @salmonumbrella ([#482](https://github.com/Dangerboi/kata-plugin/issues/482)).
- The `delegateEffort` setting (`lo`, `med`, `hi` or `off`, default `off`; `KATA_OMP_DELEGATE_EFFORT`) gives each `task` spawn that works a plan item or ticket (or has a `Kata task:` line that will make one) the effort you pick (`lo` can lower it), unless the call set one. It needs omp's Per-Task Effort setting (`task.enableEffort`); without it the lead is told once that no effort was set. Thanks to @salmonumbrella ([#482](https://github.com/Dangerboi/kata-plugin/issues/482)).
- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. The lead rules tell it to run `todo done` on an item once its delegate has closed the issue. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

#### Inbox and attention

- A main session with `KATA_TEAMMATE` unset now writes as a teammate of its own, so Kata no longer reads two omp sessions of one actor as one writer: `omp-<folder>-<six hex digits>` with the session inbox on, `omp` with it off, fixed when the session binds and kept across a resume or fork. The plan parent is made and claimed without one, so sessions can share a `KATA_REF`. An item another session holds stays refused; one it released is taken over. The lead's own shell `kata comment --reply` is not read back as a verdict; a user's reply is. An explicit `KATA_TEAMMATE` still wins. Thanks to @salmonumbrella ([#487](https://github.com/Dangerboi/kata-plugin/issues/487)).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `omp-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label omp-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `omp session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim the plan does not move to (one made after the plan had a task or ticket item, or while `KATA_REF` fixes the parent) is told to the lead with the claim's own result, once, with the advice to start a fresh session and claim the issue first, instead of only with the next todo result after the write has landed.
- A done on a blocked task or ticket item no longer shows its closed issue with `work.attention` still `needs-human`: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- The todo rules tell a lead that new work goes in the list first, the plugin making and claiming its issue, and that a hand-made issue is only for a ticket or the issue the plan serves; they also say the automatic parent is titled after the session's name. Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan-parent rule names the shape the plugin really reads for `kata claim`: last in its chain, or with only `&&` commands after it, with commands before it fine, instead of "alone". Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan section of a prompt and the stop reminder list the steps in the order of omp's last `todo` list, within each phase, so a reorder or an insertion between two steps no longer shows the old order; steps the list does not name keep their places.
- A `kata claim` whose output holds an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) no longer adopts its issue as the plan parent or drops an existing assignment expiry, also in a piped command that exited 0; one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `todo` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- An omp session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the closing session or subagent run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. The lead's MCP close is checked before it runs, so its note does not say the close stands. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).

- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [6.3.0] - 2026-12-16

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

## [6.2.0] - 2026-12-15

### Fixed

#### Plans

- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; a todo view, `/todo` and `/kata status` retry at once, and `/kata status` shows the plan parent as held.
- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.

#### Delegates

- A subagent that ran untracked and exited with its report not yet posted (the lead had no plan parent at that moment) is now saved with the lead, so a resumed session posts the report instead of losing it.
- A finished async job now ends only subagents of the session whose task call started it (told apart by job id and start time), so it no longer ends an older session's subagent of the same name. Jobs not tied to a task call (wakes, revivals, workpool, agent runs, or from before a restart) end subagents as before.
- A subagent restored on resume is ended once by its async job rows: a settled row that stays listed no longer ends an idle teammate again on every later sync, and two rows naming the subagent no longer exit it twice.
- The jobs omp cancels when you leave a session (`/new`, resume, an entry fork or branch, `/btw`) no longer end its still-running subagents as aborted, even when the switch does not go through or a subagent's session reads the job. A job that started after the session became live again and is then cancelled still ends its subagent.
- A delegate whose follow-up lost the race to an IRC wake is now ended by its async job even when its own exit was missed. The wake's own job does not end it, nor does a first run's job that settles after a revival has started.
- A subagent's session now ends a delegate whose async job finished the same way the lead's own session does: a job that is no longer running ends a delegate of the live session even when it was cancelled or has no end time (before, only a job with an end time that was not cancelled did).
- A `/new` or resume that another extension cancels, or that omp rejects, no longer leaves the session marked as being left: its Kata entries stop copying and scanning the session branch each time from the next turn on (an entry written before it, such as a background delegate finishing while idle, still copies it).
- Two subagents without a session file that share an id no longer stay unfinished until shutdown: their exits, or ended async jobs, are held until as many have come as subagents are running with that id, then all end (`ended` if the outcomes differ). A held exit is dropped when one of them revives or ends another way.

## [6.1.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A subagent's Kata MCP claim, close and other issue writes, direct or in bash (`--teammate`), now carry its teammate on Kata 0.27.0 and later when omp lists the tool with a `teammate` property (when omp lists no tool of that name, the direct tool still carries it and the bash form is left as written); on an older Kata they run as written.

#### Plans

- A todo item or `todo start` that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead, where it advised reopening the ticket. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The todo tool does not retry: the call that hit it says Kata's hub is unreachable and may not have gone through, so call it again once the hub answers. The list mirror's line names the hub and says whether the next change tries again. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

#### Delegates

- A subagent's tool use, its retry of a failed assignment and its exit now land on its own record after the lead's `/new` or switch to another session, and take effect when the lead returns to that session. A subagent that ran a tool and later failed is no longer rolled back as one that did nothing.
- If omp quits before the lead returns to that session, its subagent records are kept in `left/<session id>.json` in the plugin's data folder and taken back when the session resumes, in this or a later omp, so a subagent that ran a tool and failed is handed back for review. The file is ignored when the session has saved since, and removed at its first save after the resume or after 30 days.
- After the lead's `/new` or switch to another session, a subagent's report, archive id, later turns and missed async-job end land on its own record. An event whose id two sessions' running subagents share is dropped rather than applied to the wrong one.
- A revived subagent is no longer ended early by its earlier run's completed job, which omp keeps listed for up to 5 minutes.
- A delegate rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own 15 s claim budget, or that value, plus 3 s for its ref resolve and the process), up from 5 s. The wait is bounded so a slow hub does not hold the lead's settle queue longer; Kata may still be answering when it ends, and a re-time cut off before Kata answers is retried by the next settle, which re-reads first.

## [6.0.0] - 2026-12-12

### Added

#### Settings

- A stored setting the plugin does not read shows as a warning in `/kata status` (`X is not an option; did you mean Y?`), where it was ignored without a word.

#### Status

- `/kata refresh` reloads the session's plan from Kata, as it does in dsh and Hermes; the usage line and the completions list it, and a plan that could not be reloaded shows as a warning.

### Changed

#### Install and update

- **Breaking:** the plugin's entry is `src/kata.ts`, so a checkout run that names `…/plugins/oh-my-pi/kata.ts`, as the 5.8.0 install guide showed, names `plugins/oh-my-pi/src/kata.ts` instead. Marketplace and npm installs need no change.

#### Plans

- `/new` or a switch to another session starts the plugin's memory afresh: a one-time `Kata:` line the previous session was given is given again in the new one when it applies. A fork keeps the tickets its source completed.
- A stop reminder is given again after each prompt of yours, even when the model made no tool call since the last reminder; before, a prompt that left the model idle after a reminder got none.

#### Delegates

- A session saved in the shapes older versions used is no longer converted, so a verdict or a subagent report such a version recorded may be told or posted once more after the update.
- The `work.attention_msg` a subagent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

### Fixed

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A subagent's first rewritten Kata command gets a note that the plugin sets `KATA_AUTHOR`, the transcript variables, `--teammate`, `--workspace` and `--project` as needed, so a subagent seeing them in its call no longer reports setting `KATA_AUTHOR` or making up a session id.
- A ticket a subagent running on a worker thread marks done without being assigned it reaches the lead once, whether the two sides spell its ref short or qualified, and never as the subagent's own item.
- A session's attention end on an issue with more than 1 MiB of comments (long delegate reports) now runs: the ownership check before it could not read the issue.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Inbox and attention

- After a compaction, an unchanged inbox section is given to the model again on the next tool result that carries it, as the live inbox's delivered requests already were.

## [5.8.0] - 2026-12-11

### Added

#### Display

- `/kata` completes `status` and `inbox` in the editor. Thanks to @salmonumbrella ([#352](https://github.com/Dangerboi/kata-plugin/issues/352)).

#### Status

- `/kata status` names where each setting that differs from its default came from (`live inbox off (KATA_OMP_LIVE_INBOX)`, `executable=/opt/kata (KATA_OMP_EXECUTABLE)`) and adds a `warnings` row when a value is neither on nor off, when an option and a variable disagree, or when another host's variable is set while this host's own is not. Thanks to @salmonumbrella ([#323](https://github.com/Dangerboi/kata-plugin/issues/323)).
- `/kata status` puts the fix beside each failing row (Kata that cannot be started, unreachable, below the minimum or unproven) and ends with `Next: <fix>` instead of `More: kata doctor` when a row failed. Thanks to @salmonumbrella ([#318](https://github.com/Dangerboi/kata-plugin/issues/318)).
- A session's start shows one notice when Kata cannot be started, is below the minimum or does not prove its release, or is unreachable, naming the fix. Thanks to @salmonumbrella ([#348](https://github.com/Dangerboi/kata-plugin/issues/348)).

### Changed

#### Settings

- `KATA_REF_GUARD=block` reads as on, and a switch value that is neither on nor off is skipped and named in `/kata status`. A stored `defaultProject` or `contractSource`, and the executable and debug-file variables, are trimmed of surrounding spaces. Thanks to @salmonumbrella ([#328](https://github.com/Dangerboi/kata-plugin/issues/328)).

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).
- `todo done` is accepted on a plan task whose Kata issue has an `https` `work.pr_url`: the issue stays open, marked completed and waiting on the merge (`work.attention=needs-human`, with one comment naming the PR), and closes with `kata close --pr <url>` after the merge.

#### Delegates

- A report the plugin posts for a subagent is posted whole, no longer cut at 4000 characters: one over 8,000 characters reaches Kata on stdin, and only a report past 160,000 characters (near Kata's 1 MiB request limit) is cut.

#### Status

- `/kata status` leaves out the `contract source` segment when the plugin supplies no contract.

### Fixed

#### Settings

- `off`, `0`, `false` or `no` as the debug file turns diagnostics off instead of writing to a file of that name. Thanks to @salmonumbrella ([#342](https://github.com/Dangerboi/kata-plugin/issues/342)).

#### Plans

- A folder whose `.kata.toml` names its project only by the legacy `identity` key, with a missing or blank `[project] name`, now counts as that project, as it does for Kata: the identity's last `/`- or `:`-separated segment.
- A ref inside a word of a non-ASCII project name (`ükata#abcd` when a project `kata` exists) is no longer read as a `kata` ref.

#### Delegates

- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

## [5.7.0] - 2026-12-09

### Changed

#### Repository content

- The ref guard also checks `str_replace_editor` writes in `file_text`, `insert_text` and `new_str`. Thanks to @salmonumbrella ([#205](https://github.com/Dangerboi/kata-plugin/pull/205)).

## [5.6.0] - 2026-12-08

### Added

#### Delegates

- A line `Kata task: <title>` in a `task` subagent's text makes a plan item with that title under the lead's plan and binds the delegate to it, so work with no item yet is tracked without a `todo` call first. A title matching a closed item runs untracked with it as context, and the lead's next result says once what was added since the last one. Thanks to @salmonumbrella ([#301](https://github.com/Dangerboi/kata-plugin/issues/301)).

#### Inbox

- With `KATA_INBOX_USER` unset, a main session derives its own inbox address, `<actor>/omp-<folder>-<six hex digits of a hash of the session id>` (`<actor>/<KATA_TEAMMATE>` when that is set), once Kata's daemon has named the actor. Its delegates reach it through their hand-backs and requests. Thanks to @salmonumbrella ([#307](https://github.com/Dangerboi/kata-plugin/issues/307)).
  - `/kata status` shows the address, and the session's first plan result says it once. An explicit `KATA_INBOX_USER` is used as it is.
  - `KATA_OMP_SESSION_INBOX` (`0`, `false`, `off` or `no`) or the `sessionInbox` setting turns it off; when both are set, the variable wins.

### Changed

#### Delegates

- A `task` subagent refused because its item or ticket is already delegated now gets advice: wait for the holder, name another open item, or give the work its own item with a `Kata task:` line. Thanks to @salmonumbrella ([#313](https://github.com/Dangerboi/kata-plugin/issues/313)).

### Fixed

#### Delegates

- A `task` subagent's text may cite a ref Kata has no issue for, such as a GitHub issue in a project of the same name: unless the text marks it as the task (`task: <ref>`, or as the first line's ticket prefix), it is read as text and, while Kata answers, the call is no longer refused for it, and the lead's next todo result says so once per ref. A missing ref beside the work the text quotes or marks with `task:` stays in the context it is given to read. Thanks to @salmonumbrella ([#304](https://github.com/Dangerboi/kata-plugin/issues/304)).
  - A ref marked as the task that Kata has no issue for is still refused, and the refusal says to fix the ref or drop the mark.

#### Plans

- A plan item whose text cites a Kata ticket (not the plan's parent nor another plan item) is created with a related link to it, and the next todo result says, in one line for the call, that each such item got its own issue and how to work the ticket itself as a ticket item. A cited ref Kata has no issue for gets neither. Thanks to @salmonumbrella ([#303](https://github.com/Dangerboi/kata-plugin/issues/303)).
- A claim of the plan's own parent no longer leaves a note saying the claimed issue is not the plan parent, and a `todo init` with a `ref` that binds a different parent drops the notes of claims seen before it. Thanks to @salmonumbrella ([#306](https://github.com/Dangerboi/kata-plugin/issues/306)).

## [5.5.0] - 2026-12-07

### Changed

#### Delegates

- A `task` subagent's text may cite other issues once it marks the one plan item or ticket it works; the other refs are then context only. Before, a text that named more than one ticket or plan item was refused. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).
  - To mark it, quote the item's exact title, or write its qualified ref after `task` or `plan item` with a `:` or `=` between (`task: <project>#<id>`), with bold, italics or backticks around the marker or the ref if you like. A ticket item's action, as the todo list shows it, counts as its title. A ref after `ref:` marks nothing, so it can cite a prior issue.
  - Another item the text names by its title or short id still refuses the call.
  - The refusal for naming more than one says how to mark the one to work.

#### Plans

- A todo change reads Kata fewer times. Thanks to @salmonumbrella ([#292](https://github.com/Dangerboi/kata-plugin/issues/292)).
  - The owner check of an open plan task uses the plan's own read of it, and the tickets of ticket items are read together.
  - An `rm` no longer reads the plan again afterwards: a change another writer made meanwhile shows at the next read.
  - The automatic parent is checked for its close only after a change that closes a task or ticket. A last task closed elsewhere is found at the next such change, the next settle or the session's end.

#### Contract

- A delegate's assignment lists the refs its text cites only as context, `Context only: <refs>. Read them; do not claim, edit or close them.`, and a follow-up run is told them again. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).

### Fixed

#### Delegates

- A hand back no longer replaces a request someone else left the lead on that issue, on Kata releases after 0.24.0 (CLI and daemon both have `kata notify --no-replace`); the issue still gets `needs-review`. Thanks to @salmonumbrella ([#267](https://github.com/Dangerboi/kata-plugin/issues/267)).
- A lead that runs many `task` subagents no longer makes its session file and omp's memory grow with the square of their number.
  - Before, each saved state the plugin appended held every finished subagent the lead could still continue: with 93 subagents it was 54 KB, and the file kept every copy.
  - Each finished subagent is now saved once in its own entry, and again only when its own record changes or after a `/tree` back to before that entry.
  - Sessions saved by earlier versions resume as before.
  - An earlier version of the plugin that resumes a session saved this way does not see its finished subagents: a later run of one is tracked as a new spawn.
- Clearing a hand back's request to the lead (once the issue is closed, or the delegate takes it back) leaves a request another actor has put there since, on Kata releases after 0.24.0 (`kata notify --clear --if-from`). Before, the clear removed it. Thanks to @salmonumbrella ([#290](https://github.com/Dangerboi/kata-plugin/issues/290)).
  - A request the lead or another of its delegates put there is still cleared: Kata compares the sender's actor only.
  - A Kata CLI without `--if-from` clears the request whoever sent it, as before.
- On Kata releases after 0.24.0 (the MCP `kata_notify` tool), a delegate's `mcp__kata_notify` that sends a request goes out under its teammate, as `mcp__kata_create` and `mcp__kata_comment` do. Thanks to @salmonumbrella ([#291](https://github.com/Dangerboi/kata-plugin/issues/291)).
  - The direct tool's input gets `teammate`, overwriting another (an empty one included), and the bash form gets `--teammate <name>`.
  - A direct clear is left alone; a bash-form clear gets the flag, which it ignores.

#### Inbox and attention

- The live inbox and a lead's verdict lines start on Kata releases after 0.24.0, which answer a read past the newest event with a reset instead of an empty page. Before, they could fail to start once Kata held 1000 or more events.
- A lead's verdict lines go on after its Kata daemon is restored from an older database, on Kata releases after 0.24.0. Before, they stopped until Kata had recorded as many events again as the restore took away.
  - An earlier version of the plugin that resumes a lead this version saved can tell a verdict line it told before once more.
- On Kata releases after 0.24.0, a request sent after the Kata daemon is restored from an older database reaches the lead even when the lead's stream saw an earlier request on that issue before the restore. Before, the live inbox dropped it. Thanks to @salmonumbrella ([#268](https://github.com/Dangerboi/kata-plugin/issues/268)).
- In Kata's token identity mode, a session with no plan yet trusts inbox requests from the actor `kata whoami` names (Kata releases after 0.24.0), and `/kata status` shows that actor as confirmed. Before, it trusted `KATA_AUTHOR` or `USER`, which the daemon ignores in that mode. Thanks to @salmonumbrella ([#289](https://github.com/Dangerboi/kata-plugin/issues/289)).
  - A delegate started before the plan has a parent runs its `kata` commands as that actor and reads its inbox under it.
  - `kata whoami` waits 1.5 s, longer when `KATA_HTTP_TIMEOUT` is longer, up to 10 s.
- The live inbox's `kata events --tail` process stops when omp exits without ending the session first (on an error, say). Before, it kept running. A signal that kills omp outright still leaves it running.

#### Repository content

- The ref guard learns the issue a shell `kata notify` names after `--if-from <actor>`, not the actor.

## [5.4.0] - 2026-12-05

### Added

#### Plans

- `/todo workspace <folder>` makes the session's first plan in the Kata project the folder's `.kata.toml` names, for work in another repo. Thanks to @salmonumbrella ([#270](https://github.com/Dangerboi/kata-plugin/issues/270)).
- When the lead or a `task` subagent writes in a folder whose `.kata.toml` names another project than the plan's, the lead's next `todo` result says so once per project, with how to plan there.

### Changed

#### Inbox and attention

- While the live inbox runs, a delegate reads its inbox on tool results when the lead's event stream names its address, and otherwise every 2 minutes instead of every `KATA_INBOX_POLL_SECONDS`; without the live inbox the interval is unchanged. Thanks to @salmonumbrella ([#265](https://github.com/Dangerboi/kata-plugin/issues/265)).

### Fixed

#### Plans

- An automatic parent closes when a purge in a child's project hides that child's close event from `kata events`: the child is cited by ref with the evidence types `kata audit closes` lists, and the parent's close message names it. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#260](https://github.com/Dangerboi/kata-plugin/issues/260)).
- A task close Kata's sibling throttle deferred still lands when the plugin's own link writes move the task's revision, as Kata releases after 0.24 do: removing a task frees its dependants, and a task appended behind it blocks on it. Before, the deferred close was dropped. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- An automatic parent closes when a child's close event carries an evidence type the plugin does not know, such as one a newer Kata adds: the evidence is cited as `external:<type> evidence on <child-ref>`, or named in the close message of a parent that closes as an audit. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#269](https://github.com/Dangerboi/kata-plugin/issues/269)).

#### Delegates

- A delegate that takes back an issue it handed back clears the hand-back's flag and message when removing `needs-review` moves the issue's revision, as Kata releases after 0.24 do. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- A delegate's bash `kata` commands run as the lead's actor: each carries `KATA_AUTHOR` set to the actor Kata reports for the lead, so `USER=` or `env -u KATA_AUTHOR` in the command no longer moves them to another actor. Thanks to @salmonumbrella ([#261](https://github.com/Dangerboi/kata-plugin/issues/261)).

## [5.3.0] - 2026-12-04

### Changed

#### Contract

- The todo rules in the system prompt, a delegate's assignment, the `Kata:` lines and the plan message say the same rules in fewer words: about 12% fewer tokens over a typical session, with every rule the agent needs still in place. Thanks to @salmonumbrella ([#221](https://github.com/Dangerboi/kata-plugin/issues/221)).

## [5.2.0] - 2026-12-04

### Added

#### Plans

- An automatic parent made for a session that only delegates has one line per subagent in its body; unless a session name titled it, it is titled by the first subagent's `description` and retitled once when a second subagent spawns (to the words the two share, else the first with `(2 delegates)`). A parent `todo init` titled, one with plan tasks, and one a person retitled keep their title. Reports stay one full comment each. ([#234](https://github.com/Dangerboi/kata-plugin/issues/234))

### Changed

#### Plans

- Todo-created child issue bodies link the parent issue and title, while retaining the task phase.
- The `Kata parent <ref>: no tasks.` line for an automatic parent says how to move the plan to another issue. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- A prompt that names the plan parent by its ref or its quoted title is no longer told it "named no plan item or ticket", and gets no guess: the delegate stays untracked and its report goes on the parent. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).
- The "looks like" guess for an untracked delegate needs two thirds of an item's title words, not half, so a long prompt that shares a couple of words with a short title gets no guess. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).

### Fixed

#### Plans

- A `kata claim` the lead's shell ran that did not bind (piped, chained with `;`, or that timed out or hit a daemon error after Kata may have applied it) is adopted as the plan parent when the first untracked subagent needs one, if Kata shows the issue open and owned by the session's actor and teammate (it is refused when `KATA_TEAMMATE` is set and the claim carried none), so the subagent's report lands on it instead of on a second automatic parent. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- A `task` subagent whose text names a blocked plan item or ticket item still takes nothing (the item stays blocked, unclaimed and unstarted), but its report goes on that item's issue, the ticket for a ticket item, instead of the plan parent, and the next `todo` result names it. A later run of the same subagent reports on the same issue. Thanks to @salmonumbrella ([#238](https://github.com/Dangerboi/kata-plugin/issues/238)).

## [5.1.0] - 2026-12-03

### Added

#### Plans

- A `todo` call that adds a task still waiting for Kata ends with `Kata: refs not assigned yet; they come with the next prompt.` Thanks to @salmonumbrella ([#188](https://github.com/Dangerboi/kata-plugin/issues/188)).
- omp's stop-time reminder is followed by a hidden message with the Kata ref of each open item, so the model closes the issue by ref without searching Kata. Thanks to @salmonumbrella ([#188](https://github.com/Dangerboi/kata-plugin/issues/188)).
  - A ticket item is marked done once its work is done here; a task a subagent holds, and one Kata already closed, is not listed.

#### Status

- `/kata status` shows Kata's error code when the inbox read fails (`read failed: project_not_initialized`). Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).

### Changed

#### Contract

- The text a delegate reads about its issue says the issue is already claimed for it and not to run `kata claim`, so a delegate that follows Kata's own "claim before you work" step is told not to run a `kata claim --if-unowned` that would be refused. Thanks to @salmonumbrella ([#194](https://github.com/Dangerboi/kata-plugin/issues/194)).
  - A subagent's `<todo>` rules no longer tell it to run `kata claim` for the plan parent; that rule is the main session's.
- The same text no longer lists `ok` among the `work.attention` values to set, so a delegate stops writing `ok` after it closes. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

#### Plans

- The notice for a `kata claim` that did not become the plan parent is shorter: it says which issue stays the parent and how to work the claimed one (`add an item`), and drops the examples of command shapes. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Delegates

- A delegate's report is never posted on a closed issue. A delegate's follow-up run after its issue closed no longer adds a `Report from subagent … (after a follow-up)` comment, where it used to post one; the issue stays closed and the report is not recorded. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- The line that tells the lead a subagent marked a ticket done is shorter: it names the subagent and the ticket, says the ticket stays open, and gives `kata close` with the message and `--test` flags. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).
  - The other evidence flags stay in the `<todo>` rules of the prompt and in Kata's own refusal.

#### Inbox and attention

- The notice on a tool result that an inbox which had requests is now empty is shorter: `Kata inbox: empty now; the earlier requests need no action.` Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Repository content

- The refusal for a call that puts a Kata ref into the repository reads `Refused: this <tool> call puts <ref> into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.` and no longer mentions `KATA_REF_GUARD`; the setting is unchanged and still shown by `/kata status`. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Status

- `/kata status` words the note on an actor Kata has not reported `(not confirmed by Kata yet)`, in place of the long fallback explanation. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

### Fixed

#### Plans

- `/new` and `/resume` to another session now end the session they leave the way quitting does: an automatic parent that holds only untracked delegates' reports closes as wontfix instead of staying open, and the close records the leaving session.
  - A switch to the session's own fork leaves it open, and so does a delegate still running when the session is left.
  - When the session is still busy (posting reports, handing back a delegate's issue, saving its todo list) and the end-of-session closes cannot start within 2 seconds, they are skipped and the parent stays open until the session is resumed and quit, as quitting does under omp's 2-second shutdown cut.
- A ticket item's ref is printed once in the plan, not again after its text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A task that is completed or abandoned no longer reads `delegated` in the plan. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The `Kata:` line for a dropped or removed task comes before every other line of the result. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- `/todo takeover` of a task of a crashed session's automatic parent takes the parent too: it closes with its last task like the session's own, and the result no longer tells the model to close it by hand. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- A ticket item the mirror leaves out of Kata ends the `todo` result of the call that added it with one `Kata:` line, once. Thanks to @salmonumbrella ([#191](https://github.com/Dangerboi/kata-plugin/issues/191)).
  - The line names every such item, with the reason (the ticket is not found, is closed, or is held by another) and the way out.
- A delegate's `todo` `done`, `drop` or `block` that names its own assigned issue, by ref or by title, is refused with the Kata command that closes it (and the one that flags it for a person). The refusal comes before a looser match, so a sub-task whose title only contains the issue's title never takes the call; a sub-task with exactly that name does. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- A pending plain task a delegate handed back shows `— handed back by <name>: review its report` in the plan and in the stop reminder, until the lead starts it or another delegate takes it; a ticket item gets no mark. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Delegates

- A delegate's rollback no longer waits on the hub before it releases the issue: the delegate's keys clear first, and giving the lead's claim its deadline back has its own bounded wait (5 s, longer when `KATA_HTTP_TIMEOUT` is), so a slow spoke does not hold the lead's queue or leave the issue marked as delegated. A re-time that fails is tried again at the next settle. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).

#### Inbox and attention

- The live inbox works in a folder with no `.kata.toml`: it follows the stream and reads the inbox with a project Kata can resolve, so requests arrive there as they do in a Kata workspace. Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).
  - Once a plan exists the reads and the stream name its project, and the stream restarts when the plan appears; before one exists they read every project (`kata inbox --for <address> --all`).
- A request the live inbox delivers as an aside is no longer repeated in the next prompt's `<kata_inbox>` section, and its clear needs no notice of its own. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
  - The request leaves the section only once its aside is on the session branch; until then it is kept out. One sent while the agent worked that is not on the branch by the next turn start, one omp rejects as dropped, and the ones still waiting at a session change, a compaction or a `/clear` go back into the section.
  - `/kata inbox` still lists every request waiting, and after a compaction, a `/clear`, a `/tree` or a branch move the section carries the delivered requests again.
  - When the section empties only because its requests were delivered or cleared, the prompt says the delivered requests still stand, not that the inbox is empty.
- A request the live inbox streams keeps its qualified ref (`demo#c4fz`) and gets its title from the next inbox read, in place of an empty title. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
- A process that talks to two daemons for one federated project (a spoke and its hub, or a workspace whose `[server]` URL changed) no longer starts the live inbox's stream at the other daemon's event id, which left it silent. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- The attention start hook, the attention end hook, the ownership read before it and `kata daemon locate` wait as long as Kata's own `KATA_HTTP_TIMEOUT` when that is longer than their 3 s and 1.5 s, up to 10 s, so a slow or remote daemon no longer cuts session attention off. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- A delegate's hand-back notice goes to the lead's session inbox (`KATA_INBOX_USER` when it is `<actor>/<name>`); without one it goes to `<actor>/<teammate>` when the lead has a `KATA_TEAMMATE`, else to the bare actor's personal inbox as before. A session reads its session inbox, not a person's. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Repository content

- A `bash` call running `git commit`, `git merge`, `git tag` or `git notes add` with `-F <file>`, `--file <file>`, `--file=<file>` or `-F<file>` (or `-F -` with stdin redirected from a file, for `git commit`, `git tag` and `git notes add`) is refused when that message file names a Kata ref the session works. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).
  - A relative file is read from the folder the Git command runs in; only a regular file of up to 1 MiB is read, so a device, a pipe, and a missing, unreadable or larger-than-1 MiB file are let through.
  - Text a shell command writes to a file is not checked: a message file the same call writes first with `>`, `>>` or `tee` is not read.
- A heredoc or here-string for another descriptor (`git commit -F - 3<<EOF`) and one given to `git merge -F -` (which names a file called `-`) are no longer refused, since Git does not read them as the message. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).

#### Status

- `/kata status` shows ` (project <name>)` on the workspace row whenever the folder resolves to a project, a bound folder with no plan yet included. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).
- `/kata status` drops the actor's note once a Kata call has returned the actor. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

## [5.0.0] - 2026-12-03

### Added

#### Settings

- `KATA_AGENTSVIEW_LABELS` set to `off`, `0`, `false` or `no` stops the AgentsView session labels (see Delegates); the default is on. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).

#### Plans

- A claim, close, create or lookup the agent makes through Kata's MCP tools counts like the same shell `kata` command: an MCP claim becomes the plan parent and drops its TTL, an MCP close tidies the issue, and an issue it only looked at is a ref the ref guard refuses in the repository. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
  - It covers the direct tools (`mcp__kata_claim`, `mcp__kata_close`, `mcp__kata_create`, `mcp__kata_show`, `mcp__kata_search`, `mcp__kata_list`, `mcp__kata_next`, `mcp__kata_comment`) and omp's bash form (`mcp__kata_claim <ref> --ttl-seconds 600`, `-j '{...}'`, `@FILE`).
  - A failed call (an error, or a nonzero exit code), a delegate's call and a tool whose result is not Kata's change nothing.
- A delegate's `mcp__kata_create` and `mcp__kata_comment` carry its teammate: the direct tool's input gets `teammate` (overwriting another), and the bash form gets `--teammate <name>` once. `mcp__kata_claim` and `mcp__kata_close` have no teammate field and run as written; a delegate's MCP create is not pinned to the plan's project. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
- A new plan task `todo` makes whose title looks like an open issue outside the plan is still created, and the next `todo` result names up to three such issues in a `Kata:` line, suggesting a ticket item (`<ref>: <action>`) if it is the same work. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - The plan's own tasks, its parent, the tickets its items name, closed issues, other plans' tasks and automatic parents raise none, and nothing is blocked.
  - Kata's look-alike check used to be switched off for plan tasks.
- Every plan task `todo` makes carries the label `kata-plan`, so `kata ready --unowned --no-label kata-plan` leaves a lead's plan tasks out of the ready queue, where a pending plan task used to be listed as free work.
  - A task an earlier version made gets the label the next time the plugin creates it again. Ticket items (real tickets) and the automatic parent get no `kata-plan` label.
  - The work-a-ready-queue guide uses the flag; a plain `kata ready --unowned` still lists plan tasks.
- A `todo` result says what to do with a plan parent the plugin did not make, in a `Kata:` line after the list. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The first result under a parent nobody owns says it has no owner and that `kata claim <ref>` owns it: the plugin claims only the issues it makes.
  - The result of the call that leaves the plan with no open task says the parent stays open for the agent to close.
  - A `/todo` command's result does not say them: the model's next result does.
- omp's native `todo` `view` carries the one-time `Kata:` lines the lead is owed (a delegate's finding, an untracked delegate, a verdict, a look-alike) without waiting for the mirror pass, and counts them as told. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).
  - The next result does not repeat them; the user's `/todo` shows and uses up none.

#### Delegates

- The lead's next `todo` result, a `view` included, says when a delegate that exited ran untracked and names the open plan item its task text most resembles. It is told once and only advises: nothing is bound to the item.
  - The line reads `Kata: subagent <name> ran untracked: its task text named no plan item or ticket. It looks like "<title>" (<ref>); name a plan item by its exact title or ref to track it.`
  - Without one clear best match (at least two shared title words, at least half the title, strictly more than any other item) it says to name an item by its exact title or ref.
- The lead's next `todo` result, a `view` included, names each delegate that settled, with the handle of the comment that holds its finding: `Kata: <name> finished <issue>; its finding is <issue>:<suffix>`.
  - The handle is the delegate's own last comment, or the report the plugin posted for it, and works from any issue, so the lead can pass it on to a verifier.
  - A delegate that failed or was aborted reads `<name> failed <issue>` or `<name> was aborted on <issue>`; a qualified ref gives `<project>#<issue>:<suffix>`.
  - An untracked delegate's line names the plan parent its report went on.
  - Each distinct handle is told once, also after a resume; a follow-up's new report is told again. A lead that never calls `todo` again sees nothing else.
  - Settling reads the issue once more after posting a report; when that read fails there is no line.
- A delegate's issue carries `omp.delegate_session_id`, the id AgentsView lists the delegate's own session under (`omp:` and the id in its session file's header), written as soon as the header is readable and at the latest when the delegate settles. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - `omp.session_id` stays the lead's. `kata list --meta omp.delegate_session_id=<id>` finds the issue the delegate worked.
  - It stays on the issue after the delegate hands back or closes it, and goes only when an assignment is rolled back.
- With [AgentsView](https://github.com/kenn-io/agentsview) on `PATH`, sessions carry the issues they work as a `kata` label (`agentsview session label <id> kata=<project>#<id>`), so `agentsview session list --label kata=<project>#<id>` finds the sessions that worked an issue. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - An omp delegate's own session (`omp:<its session id>`) is labelled with its issue at its first tool use; a delegate that ran no tool, or holds no issue, is not.
  - The lead's session (`omp:<id>`) is labelled with its plan parent, and with the issues it closes itself: `todo done` of a ticket item or a `kata close` in its `bash` tool. Plan tasks, delegates' closes and the plugin's own closes at settlement are not labelled.
  - The label runs in the background with a 5 s limit and never delays a tool result, a prompt or a turn end; a run that fails or is killed is asked for again, only a succeeded one is kept (at most 64 per session in the process), and a missing `agentsview` is tried once per process.
- A subagent whose task text, or the `context` its batch shares, names a comment (`c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`) is told to answer it with `kata comment <its issue> --confirm|--refute <handle> --body-stdin` (or `--supersede`), not a plain comment, so Kata links the reply and sends the verdict notice.
  - A bare `c:<suffix>` is to be qualified with its issue. Subagents whose text names none get nothing extra.
  - It is added when the delegate starts, or on a later run whose text names one, and stays with the delegate after that.

#### Inbox and attention

- A `todo` result tells the lead when someone replies to a comment one of its delegates left: a confirm, a refute or a supersede, or a plain reply from anyone but that delegate and the lead.
  - The `Kata:` line names the delegate, the replier and the comment, quotes the reply as untrusted data and gives the `kata show … --thread` command that reads it.
  - It comes from Kata's event stream, so a verdict still arrives after the verifier closed its own issue, when Kata no longer lists the notice.
  - With the live inbox on, the verdict is also delivered to the main session as an aside as soon as it happens.
  - Without it, the plugin reads the stream when a prompt or a tool result finds a check due (15 seconds after the last one, `KATA_INBOX_POLL_SECONDS`), and only while the lead has delegates.
  - It reads the events of every project and keeps the replies to comments on its delegates' issues, so a delegate in another project is covered; it also arrives under Kata's own inbox adapter. A lead forked from another session reads none of its source's.

#### Status

- `/kata status` adds a note to the inbox line when the address is `<actor>/<name>` and `KATA_TEAMMATE` is unset or differs from `<name>`: Kata sends replies to a comment's `<actor>/<teammate>`, so the lead needs `KATA_TEAMMATE=<name>` to receive them. Shown under Kata's own adapter too.
- `/kata status` has a `versions` row with the plugin's, Kata's (as `<version> (below <minimum>)` or `unproven` when its check fails) and omp's versions, and the reply ends with `More: kata doctor`. Thanks to @salmonumbrella ([#163](https://github.com/Dangerboi/kata-plugin/issues/163)).

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.24.0, the release every plugin was tested with. Upgrade Kata to 0.24.0 or later; an older Kata now gets the upgrade message (`unsupported_version`). The install guide holds one table of the host and Kata versions.

#### Settings

- **Breaking:** Close transcripts follow Kata's `[close.transcript]` config instead of being forced on. Thanks to @salmonumbrella ([#156](https://github.com/Dangerboi/kata-plugin/issues/156)).
  - The plugin no longer sets `KATA_CLOSE_TRANSCRIPT_ENABLED=true`, so `enabled = false` in Kata's config, global or per project, stops it recording a session on a close.
  - It still passes the session's agent and id, and passes `KATA_CLOSE_TRANSCRIPT_ENABLED` on only when the environment that launches omp sets it.
  - Users who never configured transcripts stop getting them: set `enabled = "auto"` under `[close.transcript]` in Kata's config to keep them ([Record agent sessions on closes](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/record-session-transcripts.md)).

#### Contract

- Subagents no longer get the contract in their system prompt: a subagent bound to an issue gets its issue, the comment command and the close command in its `<kata_binding>`, one bound to none gets a note that the lead tracks the work, and Kata's own hook gives a subagent no contract. Thanks to @salmonumbrella ([#152](https://github.com/Dangerboi/kata-plugin/issues/152)).

#### Plans

- The lead's `todo` result carries the plan section, with each task's Kata ref, once Kata has applied that list or a newer one, and the next prompt does not send it again unless the plan changed. Thanks to @salmonumbrella ([#151](https://github.com/Dangerboi/kata-plugin/issues/151)).
  - A compaction, a reset, a branch move away from that result or a session change sends the plan again on the next prompt.
  - The result waits for the mirror at most the 9 seconds a drop already waited, and not at all when a mirror pass already covers its list (a call that leaves the list unchanged sends omp's backend nothing); past the limit, or when Kata fails or refuses the list, it carries no plan and the next prompt sends it.
  - The section is left out when it is the text the model last read, in an earlier result or the last plan prompt.
  - A result that waited and ran out spares the next result its own wait; a result that did not wait never extends it.
  - Without a plan (a local plan, Kata not selected, an unread plan) the result carries none. The `Kata:` lines still end the result.
- Plan tasks and the automatic plan parent take Kata's default priority (`[create].default_priority`) instead of none, so `kata next` ranks them with the user's other tickets. A `[create]` section Kata rejects now fails the create, and the `todo` mirror shows Kata's message, where it used to pass unnoticed.
  - Plan tasks made by an earlier version stay unprioritized; replaying them still finds the same issue.
- A `todo` plan marks a task delegated to a subagent with its name (`— delegated to <name>`), a ticket item its subagent holds included. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The todo rules in the system prompt are about 375 words, down from about 845: they keep close before done, the open-PR rule, the plan parent, ticket items, subagent assignments and how to record a wait. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The rarer rules (an init that leaves a task out, a claim that is not the parent, a task another session holds, the claims the plugin holds) are said by the refusal or `Kata:` line a call meets, and are in the reference.
  - The rules leave `kata create` and `kata claim` for a task to the plugin, and the rest of Kata to the contract.
- A close Kata's sibling throttle refused is retried with `--dry` first, so a refused retry writes no `close.throttled` event, and the plugin sends the real close only when the dry run passes. Thanks to @salmonumbrella ([#168](https://github.com/Dangerboi/kata-plugin/issues/168)).
  - The wait before each retry starts at 60 seconds, doubles after every refusal up to 15 minutes, and survives a restart; a close due sooner is not held up by a longer wait.
  - A drain stops retrying a parent's other tasks after the first refusal under that parent.
  - This covers task closes, held ticket closes and the automatic parent's close.
  - The `todo` result says the close is deferred under Kata's sibling throttle and the plugin retries until the throttle window clears, instead of naming 60 seconds.
- A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, written when the task is created from omp's list, so `kata ready` and `kata next` no longer list the second phase's tasks as ready beside the first's. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - A one-phase list, a ticket item and a task added to the first phase get no links; removing a task frees its dependants even when Kata defers its close.

#### Delegates

- A bound delegate's assignment states the `kata` command prefix once, then the comment, close and leave-open rules, and names the evidence kinds, says not to change the actor (no `--as` or `KATA_AUTHOR`) and how to set attention. Thanks to @salmonumbrella ([#164](https://github.com/Dangerboi/kata-plugin/issues/164)).
  - It is held in the delegate's context for its whole run. The open-PR rule is a short clause that names the `work.pr_url` command.
- A delegate's follow-up report, and the note that it exited without closing its issue, are posted as replies to its earlier report, so `kata show --thread` reads them as one conversation. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Kata refusing a reply (its target is gone, an equal reply is already there, the issue is closed) posts the same text as a plain comment; an outage is retried as before.

#### Inbox and attention

- A reply notice says who confirmed, refuted or superseded which of the session's comments, or replied to it, in the aside and in the `<kata_inbox>` row. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - It reads `fleet/verifier-1 refuted your comment c:qnb1mp on demo#xvfk (reply cq8s:52q392 on demo#cq8s)`, then `Read it: kata show demo#xvfk --thread c:qnb1mp`.
  - The plugin reads the notice's issue once to find the comment; a failed read keeps the old text and adds `Read it: kata show <issue> --thread <reply uid>`.
  - Handles are Kata's own, six characters or longer: Kata lengthens a comment's suffix until it is unique in the project. The notice prints the handle `kata show` gives the comment it reads; a verdict prints that handle for the comment it answers, and its own reply by the handle that lookup read, else by the last six characters of the uid.
  - The sender's teammate shows in the notice's header.

### Removed

#### Delegates

- The plugin no longer makes an issue for a subagent run that has no plan item or ticket: the closed `<namespace>.mission` issue it made as `done` with `external:subagent-run` evidence. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - Sessions saved by an earlier version keep theirs, and the plugin still reads them.

### Fixed

#### Plans

- A fork started in a new omp process, from a session whose automatic parent is already closed, leaves that parent closed and starts a new automatic parent, as a resume does, instead of binding the closed one.
- An automatic parent whose children include one closed as duplicate or superseded, or as an audit that found nothing to change, closes. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Duplicate and superseded children count as closed without proof, like wontfix ones, and the parent no longer carries their evidence kinds, which Kata rejects under `done`.
  - A parent whose children are all audits closes as an audit, with their reviewed paths.
- An automatic parent carries a child's attachment evidence into its own close instead of staying open for review. Thanks to @salmonumbrella ([#170](https://github.com/Dangerboi/kata-plugin/issues/170)).
  - It copies the child's recorded attachment to the parent and cites it; for a child in another project it cites the attachment by child issue, id and name.
- An automatic parent whose only closed children are tasks closed without proof and legacy mission issues closes as `wontfix` at the session end, with a message that it held no proven work, not as `done`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - A legacy mission issue is one an earlier version made for an untracked run; an open one is closed as `wontfix`.

#### Delegates

- A `task` subagent that plans under its own issue with `todo` and finishes the plan is told in the result that the issue stays open and that it closes it itself, unless its lead told it to leave the issue open; the plan tool never closes it, and the subagent used to finish with the issue open and no word of it.
- A `task` subagent's `kata` call keeps the plan's `--workspace` and `--project` only when it targets the plan. Thanks to @salmonumbrella ([#169](https://github.com/Dangerboi/kata-plugin/issues/169)).
  - `kata init` and `kata doctor`, a call with `--daemon` or a `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` assignment, and a call run in a folder whose `.kata.toml` names another project are left as written, so a delegate's `kata init` in a scratch repository no longer binds the lead's workspace.
  - A folder is told by the call's `cd` and `--workspace` (a leading `~` is the home folder).
  - A call after a `kata init` in the same command and folder is left as written too.
  - A delegate bound to a ticket of another project keeps the pin in the lead's workspace.
  - `--teammate` is still added to every call.
- A `task` subagent that runs without a plan item or ticket has its report posted as a comment on the plan parent, headed `Report from subagent <name>`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - The plugin makes no completion claim for a run it cannot vouch for.
  - A plan with no parent still gets its automatic parent for the comment, which closes as `wontfix` at the session end if no plan task was added under it.

#### Inbox and attention

- The live inbox asks for the session's actor again with each read and each event, instead of keeping the first answer for the whole session. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).
  - A daemon that takes the actor from the token no longer makes the session drop every request once a plan exists.
- `/kata status` marks the actor as the local fallback (`KATA_AUTHOR`, `USER` or git) when no plan exists yet, because Kata has not reported it. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).

## [4.1.1] - 2026-12-01

### Fixed

#### Plans

- When Kata stops answering after a ticket's last item was marked done, with the done comment already on the ticket, the warning says the ticket's `todo.status` was not written and the next change tries again; it no longer says Kata did not take the change.
- The same holds for an item appended and started in omp's list whose start failed (the warning says it was added but not started) and a task marked completed whose review label failed after the flag comment landed (the warning names the label). The next change tries both again after an outage.
- A ticket item that is completed or dropped, that omp's list no longer holds and whose ticket is closed leaves the plan, so a finished plan no longer shows (and counts as done) in the view or in the plans that follow it.
- A todo item that names a ticket this session's own delegate holds or has closed joins the plan instead of being refused with "belongs to a delegate".
  - While the delegate holds the ticket, the lead writes nothing to it and does not start it, and `todo done` stays refused; after the hand-back the item stays as it is, with the hand-back's `needs-human` flag, for the lead to review.
  - The item ends completed once the delegate closes the ticket, also when the delegate closed it before the item was listed.
  - A ticket another session's delegate holds is still refused.

#### Delegates

- A subagent that marks done a todo item naming a ticket it was not assigned is told to leave the close to the lead and say so in its report. The lead's next todo result names the subagent and the ticket, with the `kata close` command, unless it was closed since; also for a subagent on a worker thread.
- A delegate's first prompt waits up to 24 s (was 15 s) for its Kata issue.
  - The lead assigns delegates one at a time, so in a fourteen-delegate `task` call on a loaded machine the last ones still started before their assignment landed, with no issue in their prompt.
  - The wait leaves room, inside omp's fixed 30 s budget for the hook, for the contract and inbox reads that follow it and for the rest of the handler. A delegate whose assignment lands after 24 s with a slow Kata and a large batch still starts without its issue and runs untracked.
- A delegate whose task text says "leave the Kata issues open" (plural) is handed back quietly, as with "leave the Kata issue open", instead of getting the full hand-back with `needs-human` and `needs-review`. A refusal such as "do not leave the Kata issues open" still wins.

## [4.1.0] - 2026-12-01

### Added

#### Display

- With Kata as the todo backend and `extensionRenderers.transcriptPresenters` on, omp 19.4.0 or later draws the stop-time todo reminder card with the plan parent and each open item's Kata ref; an older omp, and a reminder with no Kata ref in it, keep omp's own card.

### Changed

#### Requirements

- Tested with oh-my-pi 19.4.0. The minimum stays 19.3.0; the reminder card needs 19.4.0.

#### Plans

- `todo done` on an item that names a ticket goes through whether or not the ticket is closed, so the plan shows progress while the ticket waits for review or a merge, and it never closes the ticket.
  - On the ticket's last open item, while the ticket is open, the plugin sets `todo.status=completed` on it and comments once; the ticket's attention and the claim the session has stay as they are, and no `needs-review` label is set.
  - The todo result of the call that completed the item ends with a line saying the ticket stays open and which `kata close` to run once its work is reviewed and merged into the base branch; the line comes from omp's list, so it is told even when the result's bounded wait for the mirror runs out, and no later result repeats it.
  - A ticket item the user completes through `/todo` takes the same path, without the line.
  - An item that starts or is set back to pending again takes the whole path at its next `done`, and sets the ticket's `todo.status` back.
  - A ticket that is also the plan parent is not marked completed while a plain plan task under it is open, and two items of one ticket done in one call give one line and one `todo.status` write, which leaves the ticket's attention as it is; the pass that finds no plain task under it open any more marks it, and a pass in which a plain task is open again sets it back to pending.
  - `done` is refused on a plan task whose issue is open, on an item of a delegated ticket, and on the last item of a ticket another actor or teammate claimed or a delegate holds, before anything is written; a delegate's `done` on the last item of the ticket it was assigned is refused until it closes the ticket.
- A `kata claim` makes its issue the plan parent only of the session's first plan, so a claim made once the plan has had a task or ticket item no longer replaces the parent and strands the plan's tasks under the old one.
  - The plan keeps its parent, whether `/todo ref`, `KATA_REF`, an earlier claim or the one the plugin made for the session, and the claimed issue is still kept for the session: its claim expiry is dropped.
  - A parent the plugin made for a subagent's run, with no plan under it, is still replaced by a claim made before the first plan.
  - Removing every task does not reopen the plan to a claim or `/todo ref`.
  - A plan that holds no ticket items starts over when its parent was deleted or the session started on a closed automatic parent, and is open to a claim or `/todo ref` again from the plugin's next read of the plan.
- `/todo ref` sets the plan parent only of the session's first plan, and replaces the empty automatic parent the plugin made (a subagent's run, or an `init` whose tasks Kata never created), which it retires as superseded; before, it refused any other parent.

#### Delegates

- The mission issue of an untracked `task` delegate closes as `done`, not `audit-no-change`.
  - The evidence is `external:subagent-run`, and the message says the mission records the delegate's run and that any change it made is the lead's to verify, so one close is true of research and implementation runs alike.
  - An automatic parent whose children are only missions closes the same way.

### Fixed

#### Plans

- The shell reader reads `$$'…'` as the process id followed by an ordinary quote, so a claim, a delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader leaves redirections (`>log`, `2>/dev/null`, `> log`, `{fd}>file`, `0<<<word`, `< <(cmd)`) and their targets out of a `kata` or `git` call's arguments wherever they sit, and keeps an empty argument written next to one (`''>log`), so a claim, a delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader reads `$'…'` and `$"…"` words as the text the shell makes of them (`\n`, `\t`, `\xHH`), so a `cd` into such a folder, a delegate's `--as` refusal and the ref guard's `git commit` message check act on what the command runs.
- An issue the plugin worked that is closed outside the mirror (a person, a delegate, your `kata close`) and that is still yours (its owner and teammate unchanged) ends with `todo.status` set from its close reason (omp finds your `kata close` in the lead's shell at once; the `todo` call or the end of a turn finds the rest; the ticket of an item that is no longer open is read once more and then at the next session start).
- An `append` or `init` made only of ticket items no longer reopens the plan's closed automatic parent.
  - The parent's audit no longer closes it again right after.
  - An item that creates a plan task still reopens it.
- A session that starts on a closed automatic parent (a resume, a restart or a reload) no longer puts new work under it.
  - The next plan task or mission starts a new automatic parent, and the closed one stays closed as you left it.
  - `append` after a resume starts the new parent as `init` does, where it used to put the item under the closed parent and reopen it.
  - A fork made in the same process as a session that left the closed parent closed leaves it closed too, and its next plan task starts or shares the session's new parent; a fork from another process still shares the parent and a plan task in it reopens it.
- A `todo` call that drops or removes tasks ends with a `Kata:` line for each Kata issue it handled, so the result no longer hides a close.
  - A plan task closed as wontfix names the issue and the command to reopen it; an item that names a ticket says the ticket stays open.
  - A close still running when the call returns, one Kata delayed by its close limit, one that landed before a later write of its step failed, and one Kata refused (with the reason and the `kata close` command) are each told as what they are.
  - While Kata is unreachable the line says the plugin retries the close on the next `todo` call, once rather than on every call.
  - A delegate's `todo` result carries the same lines, right after its list and before its inbox notice, and waits at most nine seconds for them.
- The `todo` result that leaves a plan under an automatic parent with no open task says the plugin closes that parent itself once delegated work settles, so Kata's `parent_ready` hint can be ignored.
  - The line appears only when the plugin will close the parent: a parent whose tasks were all dropped stays open for review and gets no line.
- A `kata claim` that does not become the plan parent adds a `Kata:` line to the next `todo` result, the `init` included, naming the parent the plan keeps.
  - It covers a claim the plugin did not read as proven, one made in a folder it could not follow, one made after the plan had a task or ticket item, one the plugin could not adopt because Kata refused it or could not be reached (the line gives the reason), and one made while `KATA_REF` fixes the parent.
  - A claimed bare id from another folder is named as given, not as an issue of the plan's project.
- The system prompt says a parent claim runs alone, or last in a chain with only `&&` after it, and sets the parent only of the session's first plan.

#### Delegates

- The mission issue of an untracked `task` delegate is titled from the first line of its task that says something.
  - Fenced code blocks, lines of only markdown markers, table rows written with a pipe at each end, `<tag>` lines, one- or two-word headings, emphasised or colon-ended labels of one or two words (`# Target`, `**Context:**`), lines that hold only pointers (a token with a slash or backslash, a URL or a Kata ref, or a label such as `Brief:`, `Checkout:` or `Ticket:`) and the delegate's name are skipped.
  - A heading with content (`# Fix the crash`) gives its text; a list marker and emphasis that wraps the whole line are dropped, and the text after pointers that end a sentence or clause is the title.
  - A long title is cut on a word boundary when one is near the limit.
- A delegate started with the `task` tool whose task text (the task, its description and name, and the batch's shared `context`) says "leave the Kata issue open" and that exits normally with its issue open is handed back quietly: its report comment stays, and the issue gets no `needs-human`, no `needs-review` label and no request to the lead.
  - The request survives a resume of the lead. A delegate that failed or was aborted still gets the full hand-back, and so does one whose text refuses the phrase, that is a negation directly before it such as "do not leave the Kata issue open" (a refusal wins over a request, also between the task and the batch `context`). A later run keeps the request unless its new text says the phrase or refuses it.
- A closed issue a delegate left marked, with no unfinished delegate of the session holding it, is returned to the lead at the next plan read.

#### Inbox and attention

- A ticket the lead claimed mid-session is left as it is when the session ends or switches after someone else took it. Thanks to @salmonumbrella ([#127](https://github.com/Dangerboi/kata-plugin/issues/127)).
  - Another actor, another teammate of the same actor, or no owner at all counts as someone else.
  - A ticket the lead still owns, or handed to one of its own delegates, still becomes `needs-human`.
- A `needs-human` or `stuck` flag the plugin wrote on an issue that is then closed outside the mirror and is still yours (a hand-back's, or a blocked item's) is set back to `ok` without its message, and the hand-back's request to the lead is cleared.

#### Repository content

- The ref guard lets writes and edits inside a `.git/` directory below the folder the session works in through, a nested repository's included, since git never commits anything there.

## [4.0.0] - 2026-11-29

### Added

#### Settings

- `defaultProject`, `liveInbox`, `contractSource` and `refGuard` (`block` or `off`) are omp plugin settings of `@dangerboi/kata-omp`. Thanks to @salmonumbrella ([#108](https://github.com/Dangerboi/kata-plugin/pull/108)).
  - Set them with `omp plugin config set @dangerboi/kata-omp <key> <value>` or omp's plugins panel, or per project in `.omp/plugin-overrides.json`; `omp plugin config list` shows them. They are read when a session starts, switches, forks or branches. `KATA_OMP_EXECUTABLE` and `KATA_OMP_DEBUG` stay variables only.
  - `KATA_DEFAULT_PROJECT`, `KATA_OMP_LIVE_INBOX`, `KATA_CONTRACT_SOURCE` and `KATA_REF_GUARD` still win when set to a value the plugin can read; one it cannot read is skipped for the setting, then the default.

#### Inbox and attention

- `KATA_CONTRACT_SOURCE` (or the `contractSource` setting) names a file whose text replaces the Kata contract. Thanks to @salmonumbrella ([#101](https://github.com/Dangerboi/kata-plugin/pull/101)).
  - A relative path is read from the session folder and must stay inside it, and a path starting with `~/` from the home folder; use an absolute path otherwise.
  - A file that does not exist gets one warning and the built-in contract. In a folder with a `.kata.toml`, a file Kata refuses (a folder, an unreadable or non-UTF-8 file) gets one warning naming the file and Kata's reason; without one it gets none.
  - The session keeps the contract it first gets: start a new session after editing the file or correcting its path.
- `/kata inbox` shows the trusted inbox as the next prompt would carry it, as a reply only the person sees. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - It delivers nothing and changes no prompt. It answers in the main session only.

#### Display

- `/kata status` shows this session's Kata state as a reply only the person sees: workspace, actor, teammate, inbox address, refs, contract and settings. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - The workspace line says Kata is unavailable when a call made at that moment fails. The contract line gives the reason when its fetch failed, and the custom source when one is set.
  - It also shows trusted and foreign request counts and the settings that change behaviour, the contract source and the omp plugin settings among them.
  - Another word prints the usage line. It answers in the main session only and draws nothing between commands.

### Changed

#### Requirements

- **Breaking:** the plugin requires oh-my-pi 19.3.0 or later (was 19.1.1), the release whose todo backends can refuse a `todo` call before it commits and which no longer crashes when it resumes a session holding a refused `task` delegation. Tested with oh-my-pi 19.3.0.
  - Upgrade omp. On an older omp the plugin shows a notice once per session, and only the main session's `todo` calls go unchecked; the delegate guard, the ref guard and the `task` reservation still refuse.
- Tested with Kata 0.24.0. The minimum stays 0.23.0.
  - Kata 0.24.0 upgrades its SQLite schemas 51 through 55 in place, and older binaries cannot open schema 54. Back up `~/.kata` first if you may need to go back to an older Kata.
  - A 0.23 `kata` refuses a 0.24 daemon. Remove stale `kata` binaries from your `PATH`, and update a `KATA_OMP_EXECUTABLE` that points at an old copy.
  - Restart the Kata daemon after upgrading.

#### Plans

- The main session's `todo` calls the plugin refuses are refused by the `kata` backend's `apply`, before omp commits the call, with the same refusal texts as before: a `done` on a task still open in Kata, an `init` that leaves open tasks out, and any op on a task another session holds.
  - A refused call leaves omp's list unchanged. A `todo` call made in the same message as another tool, and one made from an eval cell, is refused the same way.
  - A `kata close` and a `todo done` in the same assistant message now pass, because omp asks when the call commits and the close has run by then.
  - When Kata does not answer in time the call is accepted, as before.
  - Delegates keep the `tool_call` guard, because omp asks `apply` only in the main session. `/todo` edits and RPC `set_todos` are mirrored, never refused.
- The todo rules in omp's system prompt and a delegate's assignment say `pr:<url>` is evidence only for a merged PR.
  - For an open PR the agent leaves the task and its issue open and runs `kata meta set <ref> work.pr_url <url>` itself.
- Inbox and plan updates no longer change the system prompt, so they no longer make omp's prompt cache miss for the whole conversation. Thanks to @salmonumbrella ([#112](https://github.com/Dangerboi/kata-plugin/pull/112)).
  - The inbox and the current plan go out as a hidden `kata-prompt` message, only when they changed since the last one on the current branch; the system prompt keeps the contract, delegate assignment and todo rules.
  - Each copy says it replaces earlier ones; an inbox or plan that was sent and is now empty gets one notice that it was cleared.
  - After a compaction or `/clear` the inbox and plan are sent again.
  - When Kata comes back after a session that started without it, the plan goes out once Kata has been read: on a reload, a save or a resume.
- The todo rules in omp's system prompt say which claims the plugin holds.
  - The plugin drops the TTL of a ticket when its item starts and of the plan parent when it adopts it, if the session holds it. A `kata claim` the agent runs on either drops it again.
  - A parent named through `/todo ref` or `KATA_REF` that nobody owns stays unowned until the agent runs `kata claim <ref>`, which also recovers a parent whose claim expired.

#### Delegates

- The plan section of the system prompt tells the lead to delegate by putting the work in the plan, not by creating child issues itself (`kata create`) for delegates to claim. Thanks to @salmonumbrella ([#105](https://github.com/Dangerboi/kata-plugin/pull/105)).
  - It says the plugin claims and assigns the issue and a delegate never runs `kata claim`.
- A delegate's prompt tells it to write its closing report as a quoted heredoc (`kata comment <ref> --body-stdin <<'EOF'`), so an apostrophe, backtick or `$` in the text stays literal in the comment.
  - The system prompt tells the lead to record a wait the same way.

#### Inbox and attention

- `KATA_OMP_LIVE_INBOX` also reads `false`, `off` or `no` as off and `1`, `true`, `on` or `yes` as on; before, only `0` turned live delivery off. Thanks to @salmonumbrella ([#108](https://github.com/Dangerboi/kata-plugin/pull/108)).
- A delegate checks its session inbox on tool results while it works, so a request sent mid-run arrives on a later tool result without waiting for a new prompt. Thanks to @salmonumbrella ([#102](https://github.com/Dangerboi/kata-plugin/pull/102)).
  - It also reaches a revived delegate that keeps running tools.
  - A new or changed inbox is appended to the first tool result after the read has answered as a `<kata_inbox>` text part, under the same own-actor filter and escaping as the prompt's section.
  - A request already shown, on a tool result or in a `kata-prompt` message, is not repeated, and an inbox that clears is announced once, by whichever came first.
  - At most one `kata inbox` read every 15 seconds, set with `KATA_INBOX_POLL_SECONDS` (`0` for every result). The read never holds up the result; a failed read sends nothing.
  - `task` results and nested script calls carry no block. The main session is unchanged, with live delivery on or off: it gets its requests from the host.

#### Repository content

- `KATA_REF_GUARD` reads `block`, `1`, `true`, `on` or `yes` as on and `off`, `0`, `false` or `no` as off. Thanks to @salmonumbrella ([#108](https://github.com/Dangerboi/kata-plugin/pull/108)).
  - Any other value is skipped for the stored `refGuard`, then `block`.
- The ref guard knows more refs. A `<project>#<id>` of the workspace project (from a version 1 `.kata.toml` as `kata init` writes it, else the plan parent's) counts before any of its issues is known. Thanks to @salmonumbrella ([#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
  - Each `kata` command in a lead's `bash` call teaches, before it runs, every argument that is a whole qualified ref, the bare id it takes as an issue and the project it runs under, so `kata comment q7x2 -m done && git commit -am "fix q7x2"` is refused.
  - A `kata show`, `create`, `next` or `claim` the lead runs alone teaches only the issue it prints as a ref.
  - Every other ref in its output (linked issues, children, the parent, refs in the text) and every ref `kata list` or `kata search` prints teaches only its project, so such a bare id stays an ordinary word.
  - A failed command and the output of a chained command teach nothing.

### Fixed

#### Plans

- A session's automatic parent whose automatic-parent mark was never written (Kata failed or the session stopped before it landed) is closed from its children's evidence once the work settles, as it already counts as the session's parent when the session starts again; it no longer stays open.
- The `kata close` command that the system prompt and the `todo done` refusal show ends with `(or --commit, --reviewed, or --pr for a merged PR only)`, Kata's flags, not `--reviewed-paths`, which `kata close` rejects as an unknown flag.
- `kata claim --ttl 2h <ref>` and the other `kata` options that take a value are read as option values, so the ref is the issue a claim adopts as the plan parent (not `2h`), and a delegate's `kata` call in `bash` is rewritten around them. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106), [#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
- A `kata claim <ref>` (or `kata meta set <ref> work.attention ok`) the lead runs inside a compound shell command is adopted as the plan parent only when the command's success proves it ran. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106)).
  - A proven claim is at the top level, not right after `||`, in no pipeline, block or background job, and followed only by `&&` up to the last command.
  - `make && kata claim <ref>` and `make; kata claim <ref>` are adopted; `kata claim <ref>; kata show <ref>`, `kata claim <ref> || true` and `nohup kata claim <ref> &` record the claim without adopting it.
  - Several proven claims are adopted in order, and a claimed item that is already in the plan stays an item instead of becoming the parent. A ref the shell expands (`$ID`) is never adopted.
  - A claim after a `cd` or `env -C` earlier in the same shell is adopted in that folder. A `cd` leaves the folder unknown when it is `cd -`, a bare `cd`, `pushd` or `popd`, when its target has a `$`, a backtick or a glob, or when it comes before `||` and a branch can continue (`cd a || exit 1` keeps `a`); after a `cd` that follows `&&` and a command other than a `cd` the folder is unknown once the list ends, or at a `||` (`cd repo && cd sub` ends in `repo/sub`, and a `cd` inside a `{ }` group in the chain keeps its folder until the group's list ends or a `||` follows).
  - A `cd` in a list or `{ }` group that runs in the background or in a pipeline does not move later calls. With the folder unknown a call teaches no project and adopts no claim; a qualified claim is still listed by `/kata status`.
- The shell reader keeps arithmetic, redirections and nested substitutions in one command, so a `kata` call in them is found or ignored correctly. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106)).
  - It keeps arithmetic (`(( ))`, `$(( ))`), redirections (`2>&1`, `&>`, `>|`), line continuations, ANSI-C quoting and nested `$( )` and backtick substitutions, and a newline ends the command before it after a closing `)` or backtick.
  - A `kata claim` before a heredoc that never ends is not adopted.
- A claim with a TTL (`kata claim --ttl`) on an issue the session holds no longer expires under it.
  - The plugin removes the TTL when it adopts the plan parent (`kata claim`, `/todo ref`, `KATA_REF` or an init ref), starts an item on a ticket, or assigns a delegate to an issue the lead already owns. An issue without a TTL gets no extra write.
  - The plugin leaves a claim due within 15 s to lapse, so the `assign` that drops the TTL has time to land. That holds while the daemon clock is no more than 15 s ahead of the host.
  - A parent left to lapse is recovered by the agent's own `kata claim` of it.
  - Before it drops a TTL, the plugin reads the issue again and leaves the claim alone if someone else now owns the issue.
  - If it is dropping the TTL to change an item's status or to assign a delegate, it also writes nothing to that issue when its status or metadata changed since it read the issue for that step.
  - A change that lands after that last read is caught only after the plugin's own write, and that step stops there.
  - When a delegate exits having done nothing, its rollback gives the lead's claim the time left to its old deadline, at least 1 minute and at most 24 hours, if the lead still owns the issue and the claim is untimed.
  - A renewal made during the delegate's run, or while it was being assigned, becomes that deadline.
  - A `kata claim --ttl` the agent runs on the plan parent (the `KATA_REF` one too) or on a ticket in the plan loses its TTL again.
  - A claim the sweep already took back leaves the issue `needs-human` with "claim expired without hand-off". When the plugin claims it again or the agent runs `kata claim` on it, it sets `ok` and removes that message, as Kata's own attention start does.
  - An adopted parent whose claim the sweep took back no longer stops attention from starting.

#### Delegates

- A delegate's rollback no longer stalls when the issue's saved `work.attention` is a value Kata 0.24 refuses (one an older Kata stored, such as `waiting`).
  - It restores the attention as unset and goes on with the task status, teammate, unassign and delegate keys. Only `ok`, `needs-human` and `stuck` are restored as saved.
- A delegate whose claim the expiry sweep took back (unowned, `needs-human` with the sweep's message) settles: its rollback or hand back claims the issue again first.
  - The rollback puts back the task status and teammate whenever the teammate is still the delegate's, and drops only the actor's own claim.
  - An issue a person unassigned, one Kata 0.23 freed without that mark, or one another actor holds is left alone: the settle skips the delegate's attention writes and clears the delegate's keys.
- A delegate's assignment clears the sweep's "claim expired without hand-off" message along with `needs-human`, and its rollback puts the message back.
  - A restore point saved by an earlier version holds no message, and the rollback leaves the issue's message as it is.
- A `kata` command after a `<<-` heredoc whose closing line is indented with tabs, as Kata's comment example writes it, is read again instead of being dropped with the rest of the command, so a delegate's `kata close` after such a comment gets its teammate.
  - The reference guard checks a `git commit -F - <<-EOF` message written that way.
- A `kata` call inside a command substitution in a double-quoted string, such as `echo "$t: $(kata show $t)"` or `REF="$(kata create …)"`, is read like one outside quotes: a `task` delegate's call there gets its teammate and close transcript, and `--as` or an identity assignment there is refused.
- A `kata` command behind `nohup`, `exec`, `timeout`, `env`, `command` or `time` (with their common options) is handled like a bare one. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
  - A `task` delegate's command gets its `--teammate`, `--workspace`, `--project` and close transcript and refuses `--as`, and a claim is recorded.
- A `task` delegate's `bash` call is refused when it assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER`, because the plugin sets a delegate's identity. Thanks to @salmonumbrella ([#98](https://github.com/Dangerboi/kata-plugin/issues/98)).
  - Refused: a `kata` command that assigns one as a prefix (also behind `env`), and a call that sets one in a way that outlives it (a bare assignment, `export`, `declare`, `typeset`, `readonly`, `local`).
  - `env -u` and a prefix on another command are allowed.

#### Inbox and attention

- Quitting omp flags the session's attended issues `needs-human` even when closes and hand backs outlast omp's 2 s shutdown budget. Thanks to @salmonumbrella ([#110](https://github.com/Dangerboi/kata-plugin/pull/110)).
  - The attention ends now run as detached processes before that work.
  - The `KATA_REF` issue's end still checks its owner and teammate first, outside the budget, and ends nothing if they changed or the check fails.
  - An issue whose attention start is still running keeps its end behind that start; every other issue's end goes at once.
- The live inbox shows nothing until its first read of the pending requests succeeds, and it retries a malformed first read until it lands. Thanks to @salmonumbrella ([#112](https://github.com/Dangerboi/kata-plugin/pull/112)).
  - Requests that existed at session start are no longer missed, and an empty or partial inbox is no longer shown first.
- A failed Kata contract fetch is no longer silent. Thanks to @salmonumbrella ([#107](https://github.com/Dangerboi/kata-plugin/pull/107)).
  - Until a fetch succeeds, `<kata_contract>` names the reason and tells the model to run `kata quickstart --format contract` (with the configured Kata executable in place of `kata`), and the main session shows one warning with the reason, once per session. Each prompt retries the fetch.
  - A folder without a `.kata.toml` (empty contract), an incompatible Kata and an unreachable or timed-out Kata stay quiet, as before, and so does a custom source Kata refuses in a folder without a `.kata.toml`.
  - When the system prompt already carries a `<kata_contract>`, a failed fetch adds no stub.
  - When `KATA_CONTRACT_SOURCE` (or the `contractSource` setting) is set, the warning names the source and Kata's reason, and the section tells the model to read that source instead of running `kata quickstart --format contract`.
  - The contract fetch now waits up to 10 seconds instead of 1, so a slow Kata still delivers one in the background; the main prompt still waits 250 ms, and a delegate's prompt up to 1 second, on the contract.

#### Repository content

- The ref guard also reads more `git` messages, so a Kata ref the session works is refused there too. Thanks to @salmonumbrella ([#104](https://github.com/Dangerboi/kata-plugin/pull/104)).
  - It reads `git commit` and `git tag` `--trailer` values, the messages of `git merge`, `git tag` and `git notes add` or `append`, and a heredoc or here-string message read with `-F -`, `-F /dev/stdin` or `--file=/dev/stdin`.
- The ref guard also checks a `bash` `git commit` behind `nohup`, `exec`, `timeout`, `env`, `command` or `time`. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).

## [3.1.0] - 2026-11-26

### Added

#### Inbox and attention

- Session attention also covers each ticket the lead claims with `kata claim` (or marks with `kata meta set ... work.attention ok`) and each issue it names with `/todo ref`, not only `KATA_REF`.
  - A ticket keeps attention until the session ends or switches, also after another ticket becomes the plan parent. Kata then flags an open ticket still on `ok` as `needs-human`; a ticket closed first is left alone.
  - A ticket flagged `stuck` or `needs-human` keeps its flag and gets no start, including the flag Kata wrote when an earlier session ended, after a quit and `/resume`. `kata meta set <ref> work.attention ok` run by the lead in its shell clears it and starts attention; run elsewhere it only clears the flag until the lead next claims or names the ticket. Kata leaves the old hand-off message in place.
  - A fork restarts attention for the parent it keeps; a resume in a new process does so only while the issue is still `ok` (after a crash), not after a quit.

#### Repository content

- A `write`, `edit`, `ast_edit` or `bash` `git commit` call that adds a Kata ref the session works to a file under the project folder or to a commit message is refused, for the lead and its delegates, and the reason tells the model to describe the behaviour instead. Kata refs only resolve in the local tracker.
  - Set `KATA_REF_GUARD=off` (or `0`) to turn it off.

### Fixed

#### Inbox and attention

- A subagent reads its own session inbox, `<actor>/<teammate>`, instead of the lead's, so a request can be sent to one subagent.
  - Subagents read an inbox only when `KATA_INBOX_USER` is a session address, and their assignment note names it. A subagent the plugin could not record reads none, and omp's advisor no longer shows the lead's requests.
- A request's text can no longer close the `<kata_inbox>` section or open a tag: `&`, `<` and `>` are written as `&amp;`, `&lt;` and `&gt;` in the section and in a live delivery.

## [3.0.0] - 2026-11-23

### Added

#### Plans

- `/todo ref <ref>` makes an issue the plan parent at once and loads its open children.
  - Naming the current automatic parent makes it explicit, so it no longer closes itself.
  - A plan that already has another parent keeps it, and with `KATA_REF` set the ref is not used.

### Changed

#### Requirements

- **Breaking:** the plugin requires oh-my-pi 19.1.1 or later, and Kata tracks omp's todo list only once you pick Kata as omp's todo backend.
  - Upgrade omp, then open `/settings` → Tools → Todos → Todo Backend and pick Kata (`todo.backend: kata` in omp's config). The plugin never sets it.
  - Until then todos stay omp's own: nothing reaches Kata, no `todo` call is refused, and each session shows one notice naming the setting. Kata 0.23.0 is still required.

#### Plans

- omp's own `todo` tool, `/todo`, HUD, reminders and nudges run, and the plugin's `kata` todo backend mirrors the list into Kata after omp saves each change.
  - An added task creates a child issue, starting it claims it, and dropping or removing it closes it as wontfix.
  - Changes made in Kata stand: the mirror follows what changed in omp's list, so an agent's `kata close`, a delegate's close or a hand back is not undone (except when Kata answers slower than omp's 30 s backend timeout across a `/tree` or fork; see limits).
  - A task the user marks completed through `/todo` or RPC `set_todos` while its issue is open stays open, labeled `needs-review` with one comment.
  - A task that was never in omp's list (from an adopted parent, `KATA_REF` or a claimed ticket) is never removed. Tasks are matched by text, and moving one to another phase is not mirrored.
  - While Kata is unreachable the plan is kept in the session and replays when Kata returns; omp's list is never held up by Kata.
- omp shows a warning when the mirror cannot reach Kata or Kata refuses a change.
  - "Kata did not take…" means Kata was unreachable; the next change to the list sends the whole list again.
  - "Kata refused…" names the refused tasks, if any, and comes once per distinct error and task until a change goes through. A refused removal leaves the task open in Kata.
- `todo done` on a task whose Kata issue is still open is refused, naming the issue and the `kata close <ref> --done --message '<40+ characters>' --test '<command>'` command (or `--commit`, `--pr`, `--reviewed-paths`). The agent closes the issue in its shell, then calls `done` again.
  - A ticket item's `done` that is not the ticket's last open item goes through with a plain comment on the ticket. The last open item is refused until the ticket is closed.
  - `done` on a delegated task is refused: its delegate closes it.
  - A `kata close` and a `todo done` sent in one message get the `done` refused, because omp checks every call of a message before running any; the agent retries `done` on its next turn.
- An `init` whose list leaves out open tasks is refused and lists them, also an empty list (`list: []`) and an `init` with `op` left out.
  - Tasks omp's list held: drop them first with `todo drop`, which closes them as wontfix, then `init`.
  - Tasks omp's list never held (from an adopted parent, `KATA_REF` or a claimed ticket): keep them in the list, or `append` them and then drop them.
- The plan parent comes from `KATA_REF`, a ticket the session claimed with `kata claim <ref>`, the user's `/todo ref <ref>`, or the session's existing parent; otherwise the plugin makes an automatic parent.
- An op on a task another session holds is refused and tells the model to ask the user, who runs `/todo takeover <task>`.

#### Development

- `smoke:omp` selects the `kata` todo backend for every run, scripts omp's own `todo` params, closes each plan task with `kata close` before its `done`, and checks the refusals the model is sent.

### Removed

#### Plans

- The plugin's own `todo` tool, and with it the `message`, `evidence`, `ref`, `replace` and `takeover` params; evidence goes on the agent's `kata close`.
- `block` and `unblock`: omp has had no `blocked` status since 18.20.0. Record a wait with `kata comment`; omp's own stop reminder still fires while tasks are open.
- The plugin's own stop reminder, and its handling of `/todo` subcommands other than `takeover` and `ref`; omp's own `/todo` handles them. The stop hook stays and settles the turn.

#### Display

- The plugin's Tern todo card, dock pill and progress widget. omp draws its own list.

### Fixed

#### Plans

- Restarting a closed task you own reopens it, instead of failing with "no longer owned" when Kata cleared the owner on close.

## [2.12.1] - 2026-11-18

### Fixed

#### Plans

- A plan item named as the plan view lists it, `<content> (<ticket or ref>)`, is that item for every op.
  - `init` and `append` drop that suffix, and a ticket item's own ref repeated after its action, so an item copied from the view keeps its content and shows its ticket once.
  - The stop reminder lists open items the same way, followed by their status.

#### Delegates

- A `task` call that names a ticket goes ahead while Kata cannot be reached, and its delegate's assignment is retried on its next use, instead of the call being refused with Kata's error.

#### Inbox and attention

- A request sent while an earlier inbox read was still answering shows in that turn's `<kata_inbox>` section, not only on the next turn.

## [2.12.0] - 2026-11-16

### Added

#### Install and update

- The plugin is on npm as `@dangerboi/kata-omp`, listed on [omp packages](https://omppackages.com), and installs with `omp plugin install @dangerboi/kata-omp`. Use it or the marketplace, not both.

### Changed

#### Install and update

- A marketplace install registers as `@dangerboi/kata-omp` instead of `kata-omp`, the npm package's name, so omp loads the plugin once whichever way it was installed.
  - Upgrading the marketplace install moves it to the new name. Do that, or uninstall it, before installing from npm: an install still named `kata-omp` and the npm package load the plugin twice.

#### Plans

- A failed `/todo` refreshes the plan, as the tool does.
- `init` with `takeover: true` is refused and changes nothing; `takeover` applies to ops that name a task.

#### Development

- `bun run test:todo` is now `bun run test:files`. `bun run test` stops at once without an absolute `KATA_TEST_EXECUTABLE`, ignores the developer's own Kata and plugin settings, and removes its throwaway folder after a passing run (the next run removes those of runs that died).
- `bun run typecheck` covers `scripts/`. The omp smoke provider picks an agent's script by the longest marker in its first message, as the OpenCode provider does, and interrupting `smoke:omp` or `smoke:omp-attention` stops the host and the Kata daemon and removes the throwaway folder.
- The tests and smoke runs clear one list of variables, so `smoke:omp` and `smoke:opencode` no longer run under the developer's Kata identity or executable settings. `smoke:opencode` drops `--no-plugin` and its `noop` scenario.
- Vendored plugin copies start with a line naming their core file; `build:plugins` removes a copy whose core file is gone, and `check:plugins` rejects one.
- The publish workflow pins its actions and publishes only after a verify job (`check:plugins` and `npm pack --dry-run` for every package) passes.

### Fixed

#### Plans

- A task whose session ended normally is held again by the session that next starts it; before, any other session could change it without a takeover.
- A session that ends while Kata has deferred a close keeps that task's hold, so the retry still closes it. Before, the release voided the close.
- Switching to a session whose plan parent cannot be read still releases the previous session's tasks and ends its attention.
- Two tasks with the same title dropped for the same reason get distinct close messages, which Kata's close throttle no longer refuses.
- `/todo takeover` of a blocked task takes it over without reporting an error; the task stays blocked.
- `todo done` whose evidence is blank is refused with the plugin's guidance instead of Kata's error, and blank entries beside real evidence are left out of the close.
- A lead's todo call keeps its session mark and holder checks when a subagent's session start reaches the lead mid-call.
- `view` retries a held ticket close in a plan of ticket items alone, as every other op does.
- An automatic parent's title made from a long message or session name is cut to 120 characters.

#### Delegates

- A later turn of a subagent (a revival, or its answer to a message) reports on the issue or mission of its first run, instead of creating a second mission or repeating its report.
- A background `task` whose subagent starts after the call returned still gets the plan item or ticket it named, and a second call naming it meanwhile is refused.
- A delegate whose assignment failed on an issue another teammate owns no longer comments on, labels or notifies that issue when it exits.
- A mission whose close Kata throttled is saved at once, so a lead that ends or is killed before the retry still closes it when resumed.
- A delegate that starts without a checked `task` call follows the same rules as the check.
  - A spawn that names a blocked ticket item runs untracked, as one naming a blocked plan task does.
  - One that names a ticket it cannot take (closed, or another teammate's) is untracked and leaves a mission, instead of failing with its report lost.
  - A ticket Kata could not be read for is no such refusal: the assignment is retried on the delegate's next use, and a delegate that exits before it was decided leaves its report as a mission.
- A delegate's close made before its own session is known, from its bash or its own todo plan, records no transcript instead of the lead's session. A delegate with no record runs Kata under the same teammate its record would have.
- A subagent whose task lifecycle reports `cancelled` is settled as aborted.
- A delegate's `kata close` in the shell carries `KATA_CLOSE_TRANSCRIPT_ENABLED` with its transcript pair.

#### Inbox and attention

- Once a plan has a parent, the session inbox trusts Kata's effective actor rather than the author setting read before the plan was bound.

#### Development

- `bun run test` no longer fails its default-store check when a real session writes to `~/.kata` during the run with text that names a test fixture, such as a sub-agent task mentioning "fixture". The check counts only events from test actors or in test projects, and its lists gain the test actors and projects they were missing.
- A pull request fails when a vendored copy in any plugin folder, `plugins/opencode` included, is stale or missing. CI checks the committed copies before the tests instead of regenerating them.

## [2.11.0] - 2026-11-15

### Added

#### Plans

- An automatic parent whose only children besides retired tasks are missions closes as `audit-no-change` instead of staying open for review.
  - A mission adds no evidence to a parent that closes as done, so it never leaves that parent `needs-review`.
  - A mission left open because the plugin could not close it (a pi child's close was throttled or cut off by its shutdown budget, a kill) is closed by the parent's audit once nothing else under the parent is open.

#### Delegates

- An untracked delegate (an omp `task` subagent, a pi child or an OpenCode subagent whose task names no plan item or ticket) that exits with a report leaves a mission: a closed child issue of the plan parent with its task, its agent and its report.
  - The plugin makes and closes the mission itself, as `audit-no-change`, so a delegate without `bash` such as omp's `scout` gets one too. Any change the run made is the lead's to verify.
  - With no plan parent, the plugin creates the automatic parent for it; it never creates one beside an explicit parent.

### Changed

#### Plans

- A todo call, a session start and a turn end make 11–14% fewer Kata calls, which matters most with a Kata daemon over the network.
  - An issue read twice in one call is read once, until anything in the same process writes to Kata. Changes made elsewhere show from the next call on, as before.
  - The effective actor is read once per session and project instead of before every task change, and session start checks that Kata answers once.

#### Delegates

- A delegate is bound to a plan item only when its task text names the item: its title (quoted, as the whole text, or three or more words), its ref, its short id after `issue`, `kata`, `ref`, `task` or `#`, or for a ticket item its ticket's ref.
  - Word overlap, the item marked for delegation and the "current task" handoff no longer bind anything.
  - A spawn that only describes an item's work, such as a reviewer or scout, runs untracked and no longer claims or closes that item; the lead finishes it with `todo done`.
  - A ticket item whose ticket is the plan parent is not named by that ref, so a delegate's task text may cite the parent.

#### Development

- `bun run test` runs the test files in a pool of `bun test` processes instead of one, the slowest files first: 8 workers, or fewer on a machine with fewer CPUs.
  - `KATA_TEST_JOBS=<n>` sets the pool size; `KATA_TEST_JOBS=1` runs everything in one process for debugging.
- The pull-request test check runs the test files in two parallel jobs, half the files each (`.github/workflows/compatibility.yml`).
  - `KATA_TEST_SHARD=<i>/<n>` keeps slice i of n of the test files in a full run, locally too.

### Fixed

#### Delegates

- A delegation call with several spawns that name no plan item is no longer refused with "Ticket … is already delegated" when the plan has an open ticket item.
  - A ticket item whose ticket another spawn or delegate has already reserved is not matched again.
- A delegate leaves its issue open when its task text says not to close issues or to leave the issue open; it is handed back (`needs-review`) and the lead closes it after its own checks.

## [2.10.0] - 2026-11-13

### Added

#### Plans

- `todo` takes a task over from a lead session that crashed: `takeover: true` on `start`, `done`, `drop`, `rm`, `block` or `unblock` naming the task, or `/todo takeover <task>`.
  - The takeover comments both sessions on the issue, then makes this session the task's holder.

### Fixed

#### Plans

- Two lead sessions on the same plan parent no longer change each other's started tasks, even with the same actor and no `KATA_TEAMMATE`.
  - Plan tasks record the lead session that created them, then the one that started or blocked them (`todo.session`).
  - Another lead is refused on a task in progress or blocked under a different session, including `init` with `replace: true`. Delegates are not matched to it.
  - The plan text marks such a task, and `done`, `drop` or `block` without a task name no longer guesses while one is in progress.
  - A fork counts as the session it was forked from, and a resumed session as itself.
  - A lead that shuts down or switches to another session releases the tasks it started, so the next session continues them. A pi reload keeps them. A fork that replaces its source in the same process (pi `/fork` into a saved session, an omp switch to a fork) inherits them when it works the same plan; a fork from before the plan releases them.
  - Pending and closed tasks, ticket items and tasks created by earlier versions keep the actor and teammate check alone.

## [2.9.2] - 2026-11-10

### Fixed

#### Requirements

- Both omp and Pi now check for Kata >=0.23.0 before using the CLI and show an upgrade error for older or unrecognized versions. Missing executables and unreachable Kata still use the local plan fallback. Thanks to @salmonumbrella ([#37](https://github.com/Dangerboi/kata-plugin/pull/37)).

#### Inbox and attention

- A native Pi started from the lead's bash tool with the lead's `KATA_REF` no longer takes over the lead's attention session. Thanks to @salmonumbrella ([#38](https://github.com/Dangerboi/kata-plugin/pull/38)).
  - With `KATA_REF` set, the lead publishes Kata's `KATA_ATTENTION_HOST` marker before session start or switch returns, and removes it at session end if it is still its own.
  - Session start or switch with `KATA_REF` now waits up to 10 s, not 250 ms, for the plan binding, attention and the marker.

#### Development

- Pull requests run the full test suite, the typecheck and the vendored-copy drift check against the public Kata 0.23.0 release (`.github/workflows/compatibility.yml`). Thanks to @salmonumbrella ([#37](https://github.com/Dangerboi/kata-plugin/pull/37)).
- Pull requests that touch the plugins also run a smoke test against real omp 18.18.1 and 18.18.6 (`.github/workflows/omp-attention.yml`): an omp lead and a Pi lead each start a native Pi from their bash tool, and the lead's attention must not change. Thanks to @salmonumbrella ([#38](https://github.com/Dangerboi/kata-plugin/pull/38)).

## [2.9.1] - 2026-11-10

### Fixed

#### Delegates

- A plan item a delegate closed no longer blocks the lead's next `todo init` with "belongs to a delegate".
  - When the delegate exits, its closed issue returns to the lead's teammate with `todo.status` completed (abandoned when closed as wontfix) and no subagent key; on omp, `omp.status` is set to its outcome.
  - A closed item still marked by a delegate that no unfinished delegate of the session holds (left by an earlier version, a pi child killed after closing, a lead never resumed, or another session) is returned to the lead the next time the plan touches it, as long as the lead's actor owns it.
  - A returned item can be reopened with `todo start` or by appending it again, as an item the lead closed can.

#### Development

- An interrupted test run no longer leaves Kata daemons running.
  - Ctrl-C or SIGTERM now stops the tests and the daemons in the run's throwaway root before the runner exits.
  - A run killed outright leaves them behind; the next run stops them when it starts.

## [2.9.0] - 2026-11-09

### Added

#### Development

- `bun run test:changed [ref]` runs only the test files whose imports reach a file git reports as changed, for a faster edit loop. `bun run test` is still the check before a commit; see [development](docs/development.md) for what it misses.

### Changed

#### Requirements

- **Breaking:** Requires Kata 0.23.0. On older Kata every todo create fails; upgrade Kata first.
  - Kata 0.23.0 upgrades its SQLite store in place (index-only). Back up `~/.kata` first if you may need to go back to an older Kata.
  - Restart the Kata daemon after upgrading.
  - Rerun `kata init` in a repo with a `.kata.toml` to add Kata's agent header to it.
  - If you use Kata's own pi hook, rerun `kata agent-hook install pi --attention` so it passes the session folder.
- With Kata 0.23.0, a session gets the Kata contract only in a folder with a `.kata.toml`, and the contract is Kata's shorter single-agent version.
  - Plans and assignments work in other folders as before. Running `kata init --project <name>` in a folder adds a `.kata.toml`, and that folder's new plans then go to that project instead of `KATA_DEFAULT_PROJECT`.

#### Plans

- Closes record the session transcript with no Kata config: omp and pi turn close transcripts on for their own sessions.
  - Launch omp or pi with `KATA_CLOSE_TRANSCRIPT_ENABLED=false` to turn them off; `[close.transcript] enabled = false` in Kata's config does not stop them.
  - Harnesses started from the `bash` tool, such as `claude -p`, inherit the setting and record too.
  - If you set `[close.transcript] enabled = true` only for omp and pi, you can remove it; closes from a plain terminal then stop warning about a missing session.

### Fixed

#### Plans

- Re-adding a removed item and resuming a session keep working after `[create].default_priority` changes in Kata's config; plan tasks and automatic parents no longer take the default priority.
  - Plan tasks and automatic parents made by an earlier version keep replaying too, also after their priority was edited.

## [2.8.0] - 2026-11-09

### Added

#### Plans

- `todo done` on a plan task also comments its message and evidence on the issue, so the work shows in the issue's comments and not only as its close reason.

#### Delegates

- Each delegate bound to an issue (an omp subagent or a child pi) is told to comment what it did, how it verified it and what remains before it finishes, closed or not.
  - An issue several delegates worked has one comment per delegate, beside the plugin's own hand-back note.
- A delegate that exits without commenting gets its final report posted on its issue for it, under its own teammate: its last assistant text, or what it yielded, cut at 4000 characters.

## [2.7.1] - 2026-11-08

### Fixed

#### Display

- The `#` ticket menu lists each ticket once after `/new` or `/resume`.
  - omp keeps every autocomplete provider for the life of the process, and each session switch added another, so every switch repeated each ticket one more time. Now only the newest one offers tickets.

## [2.7.0] - 2026-11-08

### Added

#### Plans

- `todo` results give each task its `ref` in `details.kata.phases`, add `local` for a session-local plan, and add `notice` for text the result shows before the plan (an error, a close Kata deferred, a deleted parent).

#### Display

- In Tern, the plan looks like omp's own todo.
  - Each `todo` result is a checklist card: `Todo 1/4` with the parent ref, and each task with its Kata ref.
  - The progress line above the input is now the dock pill, with the plan in its popover. It replaces the text line, which Tern drew under its context meter.
  - Other terminals, and omp's RPC and print modes, keep the text result and the one-line progress widget.

### Changed

#### Install and update

- Release headings follow Keep a Changelog, `## [1.6.1] - 2026-11-08`, with the plugin versions on the line below. pi still reads the version from the heading.

#### Plans

- The `todo` tool description says the tool does the Kata bookkeeping for its tasks and ticket items: it claims them, keeps their `work.attention` and closes them.
  - It tells the model not to run `kata claim`, `kata meta set … work.attention` or `kata close` for them, and not to plan that bookkeeping as items. Kata's agent contract asks agents to claim and set attention, so models did both by hand.

#### Delegates

- The `todo` tool description tells the lead that a delegate bound to a plan item or ticket closes that issue itself once its work is verified, so the item shows done without the lead's `done`.
  - Leads used to report the delegate's close as unexpected.
- A `task` that would delegate a ticket is refused while another open plan item names the same ticket.
  - The delegate closes the whole ticket, so the lead's other items on it could no longer be marked done and the plan stayed unfinished.
  - Delegate the ticket once it is the last open item for it, or plan the work as child issues (`todo init` with the ticket as `ref`) and delegate one of those.

### Fixed

#### Plans

- A turn end right after one you interrupted with Esc gives the open-task reminder again.
  - When the earlier turn's delegate hand back finished during the first 250 ms of the next turn end, that turn end returned no reminder.

#### Display

- The `#` ticket menu shows the whole title and lists Kata tickets first.
  - A row shows the qualified ref, which accepting inserts, with the title beside it. Both hosts cut the first column at 32 characters, so titles used to stop mid-word.
  - On omp, prompt actions such as "Copy whole prompt" came first, so Tab copied the prompt instead of inserting the ticket.

## [2.6.1] - 2026-11-08

### Added

#### Delegates

- Resuming a lead session finishes the delegate cleanups it never finished.
  - The lead's saved state keeps each delegate not yet handed back or rolled back, and whether it ran a tool. Resuming hands its issue back for review, or rolls it back if the delegate did nothing, in the background.
  - `/exit`, Ctrl+C, a crash or a slow shutdown no longer leaves the issue on the delegate's teammate for good. A session you never resume still does.
  - A delegate the saved state shows still running counts as aborted, so resume a lead session only after the omp that had it open has exited.
  - A forked session leaves them to the session it was forked from.

#### Development

- The scripted `resume` smoke scenario kills omp (SIGKILL) while two delegates run, resumes the lead with `--resume`, and checks that the delegate that ran a tool is handed back and the other is rolled back.

### Changed

#### Requirements

- Tested with oh-my-pi 18.18.1. Kata 0.21.0 is still required (0.22.0 tested).

#### Development

- The scripted `workers` scenario no longer reads the plan after each delegate report to wait for cleanups; it relies on the end-of-turn wait.

### Fixed

#### Delegates

- Delegate hand backs and rollbacks survive a busy turn end.
  - When a lead turn ends while exited delegates are not yet handed back or rolled back, the plugin waits up to 15 s (was 0.25 s) for those cleanups. A turn with nothing to clean up still ends within 0.25 s.
  - With many delegates, omp's 2 s shutdown limit used to cut off cleanups still queued at exit: the issue kept the delegate's teammate and `omp.status running`, with no `needs-review` and no inbox request.
  - `/exit` or Ctrl+C while delegates run is still cut off after 2 s; see [Limits](docs/explanation/limits.md) (Shutdown budget).
- A delegate whose issue was deleted while it ran is let go instead of retried at every cleanup pass (omp and pi).

## [2.6.0] - 2026-11-08

### Added

#### Development

- Every test runner and `smoke:omp` refuse to start while a vendored copy in `plugins/*` differs from `core/`; run `bun run build:plugins` after a `core/` edit.
- The `workers-slow-kata` smoke scenario reruns `workers` with every plugin Kata call 25 ms late (`scripts/smoke-slow-kata.sh`), so the delegate wait is checked on a slow Kata.
- The scripted `workers` scenario follows every delegate, those on worker threads included, to the end of its task: some close their issue, some run a tool and are handed back, some answer without a tool and are rolled back.

### Changed

#### Requirements

- Tested with oh-my-pi 18.18.0, which fixed scripted worker delegates failing at their first model call. Kata 0.21.0 is still required (0.22.0 tested).
  - Known limit: omp gives an extension's shutdown 2 s, so delegate hand backs, pending closes and the automatic parent's close still queued when omp exits can be cut off. See [Limits](docs/explanation/limits.md) (Shutdown budget).

#### Install and update

- Each plugin folder gains `model.ts`, `kata-cli.ts`, `shell.ts` and `autocomplete.ts`; copy the folder whole when installing by hand.
  - The shared core is split by job, and the oh-my-pi adapter's source lives in `plugins/oh-my-pi/kata.ts` instead of a generated copy of a root file.

#### Plans

- Both hosts show the same `todo` parameter descriptions.
- A task completed while Kata was unreachable replays blocked unless its message has 40 characters after runs of whitespace are collapsed, the same rule `done` applies.

### Fixed

#### Delegates

- Large delegations on a busy machine keep their issues.
  - A delegate's first prompt waits up to 15 s (was 3 s) for its Kata issue, and stops waiting as soon as the issue is assigned.
  - The lead assigns delegates one at a time, about fifteen Kata calls each, so the later subagents of a large `task` call used to start with no issue in their prompt and no tracked close: about half of a fourteen-delegate call on a loaded machine.
- A delegate's own `todo` close records the delegate's session even when an event from another agent identity reaches its handlers while the close runs.
  - The close used to take the identity of the latest event, so it could record no session, or that identity's.

## [2.5.1] - 2026-11-07

### Added

#### Plans

- Close transcripts record omp and pi sessions once `[close.transcript] enabled = true` is in Kata's `config.toml`.
  - The plugin's own closes and the agent's `kata close` calls record `omp <id>` or `pi <id>`; `session_id_env` is no longer needed for omp or pi.
  - omp delegates record their own session on every close they run: a `kata close` in `bash`, and their own `todo` `done`, `drop` and `rm`.
  - Another harness launched from omp's or pi's `bash` tool inherits the pair, so its closes link the launching session.

#### Delegates

- Delegates on worker threads are tracked.
  - omp 18.17 runs a subagent on a worker thread, with its own copy of the plugin, once nine or more run at once. That copy asks the lead's copy on the main thread for its assignment.
  - The delegate sees its issue in its prompt, its `todo` works under that issue, its `kata` commands carry its teammate, and its tool use reaches the lead's rollback and hand back.

#### Inbox and attention

- A `kata notify` reaches the agent right away. The main session follows `kata events --tail` and delivers each new trusted request as an aside.
  - An idle agent starts a turn on it; a working agent gets it at its next step boundary without its tool batch being interrupted (a pending approval or `ask` stays pending).
  - The message is cut at 1024 bytes like the inbox section's, and marked as untrusted data, not instructions.
  - The `<kata_inbox>` section is kept current from the same stream, so a prompt no longer starts a `kata inbox` read. A failed first read is retried with backoff (1 s to 30 s), and a stream that keeps dropping backs off instead of restarting every second.
  - A later session start in the same process, in any workspace of the same project, reads the event log on from the position it already knew.
  - `KATA_OMP_LIVE_INBOX=0` keeps the per-turn read; tern-kata sets it for agents that load its own delivery extension. Delegates and pi still read their inbox every turn.

#### Development

- Run the suite against the installed Kata with `KATA_TEST_EXECUTABLE="$(readlink -f "$(command -v kata)")" bun run test`. Error fixtures are re-captured from Kata 0.21.0.
- The default `smoke:omp` scenario turns transcripts on and checks that the plugin's close and a delegate's close record omp sessions.
- The `workers` scenario delegates fourteen plan tasks at once and checks that every delegate, those on worker threads included, sees its own task. With `--live`, it checks that worker delegates plan and close through their own `todo` and `kata close`, and are handed back after using a tool.

### Changed

#### Requirements

- **Breaking:** requires Kata 0.21.0 (was 0.19; 0.20 and 0.22.0 tested). The CLI and the daemon both need 0.21.0. Tested with oh-my-pi 18.17.0.
  - Kata 0.21.0's schema 43 and 0.22.0's schema 46 are one-way: older binaries can't open an upgraded store, and rolling back needs the pre-upgrade backup plus its matching binary.
  - Re-run `kata agent-hook install pi` so the installed pi hook includes the child-session guard.
  - Session transcripts for agents other than Claude Code and Codex need daemon API 0.34.0. An older daemon warns and closes without the transcript.

#### Plans

- Session shutdown waits up to 10 s (was 250 ms) for the automatic parent to close, so a slow Kata no longer leaves it open when omp or pi exits.
- A close that keeps failing for a reason other than Kata's sibling throttle is retried on up to three settlement passes, then dropped and labelled `needs-review` with a comment naming Kata's error code.
  - It used to be retried for the rest of the session. Passes while Kata is unreachable don't count, so an outage never drops a close.
- An unregistered folder takes the project name to register from Kata's structured `project_not_initialized` data (project, then alias), then the folder name. No code path reads Kata's message wording.

#### Delegates

- A delegate that exits without having run a tool has its assignment rolled back (omp and pi): claim, teammate, status, attention and subagent key are restored, and nothing is labelled `needs-review`.
  - One that ran a tool and left its issue open is commented, set to `work.attention needs-human` and handed back.
  - A failed assignment is retried on the delegate's next prompt or `todo` call.

#### Inbox and attention

- Only an `<actor>/<name>` address in `KATA_INBOX_USER` is read as a session inbox.
  - A bare `<actor>`, as set for tern-kata's Attention Page or `kata inbox`, is that person's inbox, holding requests agents wrote for them; omp and pi sessions used to put it into every system prompt. It is now skipped with a one-line notice per session.
  - To steer a plain omp session through its inbox, start it with `KATA_INBOX_USER=<actor>/<name>` and notify that address.
- Only your own requests steer a session: the inbox section shows only requests whose sender is the session's own actor.
  - On a daemon without authentication the sender is self-declared, so this stops other people's requests, not impersonation (see [Limits](docs/explanation/limits.md)).
  - The section is capped like `kata inbox --context` (8 KB, with an `[N request(s) omitted…]` line), and a reply row for a comment reads as Kata prints it.
  - Under Kata's native pi adapter (`kata agent-hook install pi --attention`), which inserts the inbox itself, this filter does not apply.

### Fixed

#### Plans

- A deleted automatic parent no longer locks up the `todo` tool. Kata 0.22's TUI deletes an issue with `X`.
  - Every `todo` call, `view` and `init` included, used to fail with `issue not found`, a resumed session failed the same way, and a pi lead could not launch a pi child; only `kata restore` helped.
  - Now the plan goes with the parent, together with its pending closes. Every `todo` result and `/todo` says the parent was deleted until a new plan starts, and its tasks stay in Kata as they were.
  - `append` with no plan left asks for an `init`, and `init`, or a pi lead launching a child, creates a new parent under a key derived from the deleted one's.
  - A deleted explicit parent (`KATA_REF`, an init `ref`, an adopted issue) is still an error.
- After `kata move`, new plan tasks, delegated work and ticket items follow the issue to its current project instead of landing in the old one.
- A child closed with Kata 0.21 `attachment` evidence no longer leaves the automatic parent `needs-review`; the parent closes with the children's other evidence and stays open for review only if none remains.
- Appending a ticket item that is already open in the plan does nothing. It used to create a stray child issue under the parent, or throw in a plan of only ticket items.
- A Kata error that follows a warning line, as Kata 0.21 prints when close transcripts are on and no session is set, is still read by its code, so a throttled or refused close is handled as such.
- An automatic parent its audit labelled `needs-review` is checked again only when its revision or its children change, instead of being audited and labelled on every turn.
- A close of an automatic parent that Kata throttles is retried without labelling the parent `needs-review`.
- In a plan of only ticket items, a `todo` target shaped like an issue id that names no issue reports Kata's error instead of a Node `TypeError`.

#### Delegates

- A delegate whose assignment failed is handed back when it exits, like a delegate that left its issue open: `needs-review`, an inbox request to the lead, and the task back on the lead's teammate.
  - It used to keep the delegate's teammate, refuse the lead's `todo done`, and keep the automatic parent open for good.

#### Inbox and attention

- After a `kata purge`, a session start no longer replays old inbox requests. The live follower used to take the purge marker for the newest event.

## [2.4.0] - 2026-11-03

### Added

#### Development

- The `untracked` smoke scenario sends a `scout` that matches no plan item and checks that it leaves no issue, `needs-review` label or inbox request, and that the parent closes from the plan's own items (scripted and `--live`).

### Changed

#### Delegates

- A `task` that matches no plan item and names no ticket gets no Kata issue.
  - It used to get a `Subagent` issue that an agent without `bash` (the `scout`) could not close: an open issue, a `needs-review` label, a `kata notify` and a parent that never closed.
  - Such a subagent gets a short note instead of a binding, and its `todo` uses omp's own list (an error on an omp without `ctx.invokeTool`).
  - A delegation no longer creates the automatic parent, which closes from the plan's own items. pi is unchanged.

## [2.3.0] - 2026-11-03

### Added

#### Plans

- Todo items can work existing tickets: an item that starts with `<project>#<short_id>: ` works that ticket instead of creating an issue.
  - `start` claims it and marks it in progress, `done` comments on it, and the last open item naming it closes it with that item's evidence. `drop` and `rm` only comment.
  - If Kata refuses that close because the ticket's children are still open and they are all tasks of this plan, the plugin closes it once they close; children outside the plan leave it open for you.
  - A plan whose items all name tickets creates no parent issue. An unresolvable or closed ref is an error and creates nothing.

#### Delegates

- A `task` whose prompt names exactly one ticket gives the subagent that ticket, with no `Subagent` issue. A prompt naming several tickets or plan items is refused: name one per task.

#### Display

- Type `#` to pick a ticket: in an interactive omp or pi session, `#` plus part of a short id or title word offers open Kata issues next to the host's own items, and inserts the qualified ref. A digits-only `#1234` stays GitHub's.

#### Development

- `bun run smoke:omp` runs the omp plugin in a real headless omp with a scripted model (default, inbox, tickets, fork and claimed scenarios).
  - `--live --model <provider/model>` runs them with a real model through an API-key login only; OAuth logins are never copied.

### Changed

#### Requirements

- Tested with oh-my-pi 18.16.0, scripted and live, and installed through the marketplace; and with pi 1.5.0, installed with `pi install`.

#### Install and update

- The repository moved to [Dangerboi/kata-plugin](https://github.com/Dangerboi/kata-plugin).

#### Plans

- **Breaking:** an `init` whose new list leaves out open tasks changes nothing and names them; pass `replace: true` to replace them. Callers that re-`init` to drop open tasks must add it.
  - A list that keeps every open task goes through. omp's `todo.eager` reminder (first prompt, and after every compaction) could otherwise make the model re-`init` and close real tasks.
- The plugin passes `--json` and branches on Kata's error and exit codes (`daemon_unavailable`, `project_not_initialized`, `sibling_throttle`), not on message wording.

#### Delegates

- A delegate's first prompt waits up to 3 s (was 250 ms) for its issue binding, so a slow Kata no longer leaves it without its issue.

#### Inbox and attention

- The inbox is read every turn, so a `kata notify` sent mid-session reaches the agent on that turn or the next. The contract is still fetched once per session.

### Fixed

#### Plans

- A forked session keeps its source's plan instead of starting an empty parent. It does not take over the source's pending close retries or offline plan, and the shared parent still closes only when every task is closed.
- `todo` in a `/tan` side conversation uses omp's own session-only list and leaves Kata alone, instead of failing with a binding error.
- The close retry timer runs on omp's session timer, so shutdown clears it.

#### Delegates

- A `revive` of a parked subagent does no Kata work.

## [2.2.0] - 2026-10-31

Every change in this release is by @salmonumbrella ([#4](https://github.com/Dangerboi/kata-plugin/pull/4), [#5](https://github.com/Dangerboi/kata-plugin/pull/5)).

### Changed

#### Install and update

- Installing the oh-my-pi plugin is the whole setup: Kata becomes the only todo system, in every folder. The `todo.enabled: false` step is gone, and the setting keeps working.

#### Plans

- **Breaking:** The plugin's `todo` replaces the built-in one, and its results carry the plan under `details.kata` instead of `details.phases`, so omp's own reminders, mid-run nudge and HUD have nothing to track. Scripts reading `details.phases` must read `details.kata.phases`.
- A folder with no Kata project plans in `KATA_DEFAULT_PROJECT` (issues labeled with the repo), or in its inferred project, registered with `kata projects create`; no `kata init`, no files in the repo. `project_not_initialized` no longer produces a session-local plan.
- If Kata is unusable (missing executable, unreachable daemon), the plan is session-local with one warning per session, and it replays into Kata when Kata returns.
- The automatic session parent is created on the first todo mutation, so a session that never plans leaves no issue.
  - The pi adapter shares the project resolution, lazy parent and replay changes.

### Fixed

#### Plans

- Retries and refused updates no longer drop a promised close or act on a stale plan: todo changes are tied to the current actor, teammate and plan revision.
  - An automatic parent closes only when every child has accepted evidence.
  - An interrupted parent setup recovers with its original session identity.

#### Inbox and attention

- The plugin skips its Kata contract when the system prompt already carries it.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/omp-v7.0.0...HEAD
[7.0.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.6.0...omp-v7.0.0
[6.6.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.5.0...omp-v6.6.0
[6.5.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.4.0...omp-v6.5.0
[6.4.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.3.0...omp-v6.4.0
[6.3.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.2.0...omp-v6.3.0
[6.2.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.1.0...omp-v6.2.0
[6.1.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v6.0.0...omp-v6.1.0
[6.0.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.8.0...omp-v6.0.0
[5.8.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.7.0...omp-v5.8.0
[5.7.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.6.0...omp-v5.7.0
[5.6.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.5.0...omp-v5.6.0
[5.5.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.4.0...omp-v5.5.0
[5.4.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.3.0...omp-v5.4.0
[5.3.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.2.0...omp-v5.3.0
[5.2.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.1.0...omp-v5.2.0
[5.1.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v5.0.0...omp-v5.1.0
[5.0.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v4.1.1...omp-v5.0.0
[4.1.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v4.1.0...omp-v4.1.1
[4.1.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v4.0.0...omp-v4.1.0
[4.0.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v3.1.0...omp-v4.0.0
[3.1.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v3.0.0...omp-v3.1.0
[3.0.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.12.1...omp-v3.0.0
[2.12.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.12.0...omp-v2.12.1
[2.12.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.11.0...omp-v2.12.0
[2.11.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.10.0...omp-v2.11.0
[2.10.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.9.2...omp-v2.10.0
[2.9.2]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.9.1...omp-v2.9.2
[2.9.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.9.0...omp-v2.9.1
[2.9.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.8.0...omp-v2.9.0
[2.8.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.7.1...omp-v2.8.0
[2.7.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.7.0...omp-v2.7.1
[2.7.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.6.1...omp-v2.7.0
[2.6.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.6.0...omp-v2.6.1
[2.6.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.5.1...omp-v2.6.0
[2.5.1]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.4.0...omp-v2.5.1
[2.4.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.3.0...omp-v2.4.0
[2.3.0]: https://github.com/Dangerboi/kata-plugin/compare/omp-v2.2.0...omp-v2.3.0
[2.2.0]: https://github.com/Dangerboi/kata-plugin/compare/v1.1.1...omp-v2.2.0
