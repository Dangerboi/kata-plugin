# Changelog

All notable changes to `@dangerboi/kata-dsh` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `dsh-v<version>`.

## [Unreleased]

**The lead now closes tickets.** When a subagent finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that subagents used to close now wait for that; see Delegates under Changed.

### Added

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on, highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Delegates

- A subagent that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan task still closes that itself.
  - Write "don't leave the Kata issue open" in the `subagent` prompt to let it close its ticket.
  - A `kata close` the subagent runs in `bash` on an issue it must leave open is refused, and nothing else in that command runs. This includes a plan task whose prompt says "leave the Kata issue open".
  - Its `todo_write` takes a ticket's item as `completed` once the work is done, and the ticket stays open, unless its prompt lets it close the ticket.
  - When the subagent has finished, the ticket gets the `needs-review` label and the lead's inbox a request, with no `needs-human` flag. The next `todo_write` result names the ticket with its `kata close` command.

### Fixed

#### Status

- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [0.10.0] - 2026-12-28

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on` keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, a `todo_write` changes nothing on the ticket and the agent is told once to claim it again.
  - A close the plugin still owed is dropped. After a new claim the agent closes the ticket again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin; an older Kata is refused with the upgrade message.
  - kata-dsh 0.9.0 is the last version for an older Kata. To stay on it: `dsh plugin --profile <profile> add @dangerboi/kata-dsh@0.9.0`.
- dsh 0.4 can install and load the plugin: the accepted range is now `>=0.2.3-alpha.3 <0.5.0-0`. Before, dsh refused the plugin from 0.4.0's first alpha on.

#### Development

- `bun run smoke:dsh` uses a scripted model by default and needs no API key. `--live` runs it on a real DeepSeek model with `DEEPSEEK_API_KEY`, as before.

### Fixed

#### Plans

- A ticket item whose ticket was closed while it waited on a pull request no longer waits on that pull request again when it is reopened and blocked for another reason.

## [0.9.0] - 2026-12-27

### Added

#### Plans

- `kata next --claim` (Kata 0.29.0) counts as a claim: with `--agent` or `--json`, the issue it took becomes the plan parent, as after `kata claim`. Plain output does not say whether the claim is held, so it binds nothing. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
- The plan shows the Kata checklist of its items (`kata checklist`, Kata 0.29.0): `steps 1/3` below each open item, and the open steps below the item in progress that the session works itself. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).
  - Completing an item in `todo_write` that closes an issue with open steps still closes it, and names them.

### Changed

#### Plans

- Plan tasks and the automatic parent have an owner from the moment they are made, not only once they start, so `kata next --claim` (Kata 0.29.0) and `kata ready --unowned` offer them to nobody else. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
  - A plan task made by an earlier version gets its owner when it starts.
  - A session of another actor cannot start a pending task, just as it cannot take a started one. Sessions and subagents of the same actor still can, once no other session holds it.
  - If you share a plan under different actors, run `kata claim <ref> --force` before you start a task another actor owns.
  - `kata ready --owner <actor>` also lists the pending tasks of the actor's other sessions.

### Fixed

#### Plans

- The stop reminder no longer lists a pending task that waits on an open one, such as one linked with `kata edit --blocked-by`, and none is sent when nothing else is left. A task in progress is still listed. Thanks to @salmonumbrella ([#891](https://github.com/Dangerboi/kata-plugin/issues/891)).
- A session whose preset offers neither `todo_write` nor `run_code`, such as dsh 0.3's Chat mode, no longer gets the plan or the reminder to go on with it.
- A session that takes another's place after a rewind, and a fork made by an older dsh, get the contract, a plan of their own and the `todo_write` check like any other session, instead of being taken for a subagent.
- The line about a plan parent nobody owns names the `kata claim` that makes it yours.
- A `bash` call on this machine is judged in the folder it runs in: its `workdir`, or the folder dsh moved the session to. This holds for a commit, a `kata claim`, a subagent's Kata command, and a test run: a close that cites one with another folder (`cd <folder> && …`) is told so. Under a parent the plugin made, a call whose `workdir` is in another Kata project's folder now brings the line that says so, once per project.
- The refusal of Kata refs in files and commit messages also covers the folder dsh moved the session to.
- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.
- With dsh's persistent shell (`dsh-tool-bash-persistent`), a `kata claim`, `kata close` or test run that succeeds counts: every call of that shell was taken as failed. A bare id there is looked up in the folder the shell was opened in.

#### Delegates

- A subagent's report is no longer posted twice: when the subagent takes up work again while the report is being posted, or goes on after a post that failed although Kata had taken it (a timeout, say).
- A subagent that takes up work again while its previous end is still being settled now waits for that and gets its item back. Before, the item could be handed back under the new run, and a comment could read `undefined`.
- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- A failed subagent that gave no answer has its reason posted also when it had commented on its issue itself.
- A subagent's earlier question no longer stays up while it works again after Kata was slow or failing.
- While a subagent is being started on an item, a `todo_write` that completes it or leaves it out is refused. Before, it closed the item or was refused in words that asked for a close.

#### Inbox and attention

- `kata meta set <ref> work.attention ok` on a ticket the lead was told to claim starts session attention also while Kata answers. Before, it did only after an outage.
- Session attention that failed to start because Kata did not answer is tried again at the next prompt or `todo_write` call, for as long as the outage lasts. Tries are at least 30 seconds apart, and it is given up only after Kata has answered three times without taking the start.
- Ending one of several sessions of a dsh process no longer removes the `KATA_ATTENTION_HOST` marker of the rest: it goes back to the latest session still running, so a `pi` with Kata's hook started from that session's `bash` leaves its attention alone.

## [0.8.0] - 2026-12-24

### Added

#### Plans

- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).
- When a session starts or is resumed, the plugin asks `gh` about the pull requests its finished items wait on, at most ten a start, and the next start goes on with the rest. The agent is told once which were merged, so that it closes those items' issues, and which were closed without merging. It is also told when Kata's `work.pr_state` says so. Thanks to @salmonumbrella ([#532](https://github.com/Dangerboi/kata-plugin/issues/532), [#553](https://github.com/Dangerboi/kata-plugin/issues/553), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).

#### Status

- The status warns about a teammate name Kata refuses and an inbox poll interval that is not a number. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

### Changed

#### Requirements

- dsh 0.3 is supported, npm's `latest` included: dsh refused to install or load earlier versions of the plugin there.

#### Contract

- A subagent is told to write its Kata command out instead of keeping it in a variable. Thanks to @salmonumbrella ([#508](https://github.com/Dangerboi/kata-plugin/issues/508)).

#### Plans

- A project name from `.kata.toml` is used exactly as written, spaces included (unless it starts with a dash). Open plans left in the project an earlier version named (`My-Project` for `My Project`) are told once, with the `kata move` commands. Under `KATA_DEFAULT_PROJECT`, a folder or repository name that would lose letters in its label, or has none, gets a short digest (`café` was `caf`, now `caf-1a2b3c4d`), so a filter on the old label misses new plans. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- Claiming another issue once the plan is finished moves the plan there, in the same session. While something is open, waits on a pull request or runs in a subagent, the plan stays and the agent is told what keeps it. Thanks to @salmonumbrella ([#758](https://github.com/Dangerboi/kata-plugin/issues/758), [#759](https://github.com/Dangerboi/kata-plugin/issues/759), [#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- An item that somebody else owns stays in the plan with its owner's name, out of the reminders and automatic starts. The agent can start others, may leave it out of its list, and is not told to close it. The plan's parent stays open until it is closed, and such an item does not keep the plan from moving on. Thanks to @salmonumbrella ([#743](https://github.com/Dangerboi/kata-plugin/issues/743), [#812](https://github.com/Dangerboi/kata-plugin/issues/812)).
- The reminder tells ticket steps apart and says to leave their ticket open for its review. Thanks to @salmonumbrella ([#533](https://github.com/Dangerboi/kata-plugin/issues/533)).
- A session that is resumed after its plan was finished goes on under the same parent, an issue it claimed included: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#761](https://github.com/Dangerboi/kata-plugin/issues/761), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable or option to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Contract

- A subagent no longer gets the lead's Kata contract, which told it to claim and create issues. Thanks to @salmonumbrella ([#726](https://github.com/Dangerboi/kata-plugin/issues/726)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- A merged pull request closes a task only while the task still waits on it: not after another pull request, a block of another kind or a person's note took its place, and not while the task has an open blocker or child. The agent is told once why. Thanks to @salmonumbrella ([#549](https://github.com/Dangerboi/kata-plugin/issues/549), [#554](https://github.com/Dangerboi/kata-plugin/issues/554), [#803](https://github.com/Dangerboi/kata-plugin/issues/803), [#556](https://github.com/Dangerboi/kata-plugin/issues/556)).
- A list may leave out a task that waits on a pull request: it stays open instead of being closed as wontfix, and the result names it. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A list that still sends a finished or dropped task as `completed` after somebody reopened it is refused with that reason and what to send (`in_progress` first), instead of only with the command to close it. A finished step sent back as open is refused with both ways to do it again. Thanks to @salmonumbrella ([#798](https://github.com/Dangerboi/kata-plugin/issues/798), [#729](https://github.com/Dangerboi/kata-plugin/issues/729), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- A reply that ends in a question to the user is no longer followed by a reminder to go on working, also when the question ends in a closing quote, bracket or Markdown mark, or in a question mark of another script. Thanks to @salmonumbrella ([#607](https://github.com/Dangerboi/kata-plugin/issues/607)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- The note that a cited test never succeeded is right for tests run in a subshell, quoted or continued over lines, and silent when the plugin could not keep a long command. A run in one folder no longer stands for a test cited in another. Thanks to @salmonumbrella ([#567](https://github.com/Dangerboi/kata-plugin/issues/567), [#684](https://github.com/Dangerboi/kata-plugin/issues/684), [#765](https://github.com/Dangerboi/kata-plugin/issues/765)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- A list is checked as a whole before anything is written, and a list refused on its first change says that nothing changed. Thanks to @salmonumbrella ([#663](https://github.com/Dangerboi/kata-plugin/issues/663), [#730](https://github.com/Dangerboi/kata-plugin/issues/730)).
- An item a subagent handed back starts again only once the list has sent it as pending and then in progress, also after a restart. Thanks to @salmonumbrella ([#591](https://github.com/Dangerboi/kata-plugin/issues/591), [#727](https://github.com/Dangerboi/kata-plugin/issues/727)).
- A ticket that cannot be used is named with the reason, and the other items of the list are written. Thanks to @salmonumbrella ([#785](https://github.com/Dangerboi/kata-plugin/issues/785)).
- An item whose pull request is not merged yet can be sent as completed and then waits for the merge. Thanks to @salmonumbrella ([#740](https://github.com/Dangerboi/kata-plugin/issues/740)).
- An automatic plan parent with somebody's open question stays open, and one the plugin closes no longer asks for a person. Thanks to @salmonumbrella ([#570](https://github.com/Dangerboi/kata-plugin/issues/570), [#751](https://github.com/Dangerboi/kata-plugin/issues/751)).
- A task that waited on a pull request keeps no mark of it once it is dropped or closed. Thanks to @salmonumbrella ([#509](https://github.com/Dangerboi/kata-plugin/issues/509)).
- A new step on a ticket whose status reads completed sets it back to pending. Thanks to @salmonumbrella ([#528](https://github.com/Dangerboi/kata-plugin/issues/528)).
- The reminder to go on working leaves out items that wait for a person's answer. Thanks to @salmonumbrella ([#522](https://github.com/Dangerboi/kata-plugin/issues/522)).
- Sending a ticket step back to pending no longer claims a ticket nobody holds. Thanks to @salmonumbrella ([#540](https://github.com/Dangerboi/kata-plugin/issues/540)).
- The result of `kata claim --ttl` says when the plugin removes the expiry. Thanks to @salmonumbrella ([#543](https://github.com/Dangerboi/kata-plugin/issues/543)).
- Replacing or removing `work.pr_url` updates what the task says it waits for. Thanks to @salmonumbrella ([#524](https://github.com/Dangerboi/kata-plugin/issues/524)).
- A first plan made after Kata went away is kept in the session and written once Kata answers. Thanks to @salmonumbrella ([#797](https://github.com/Dangerboi/kata-plugin/issues/797)).
- A folder linked to a Kata project during the session is noticed. Thanks to @salmonumbrella ([#579](https://github.com/Dangerboi/kata-plugin/issues/579)).
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A finished item sent again with a changed or annotated title is not to be added again as new work. Thanks to @salmonumbrella ([#734](https://github.com/Dangerboi/kata-plugin/issues/734)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A `kata claim` that does not become the plan parent, such as a piped one, is named in the next `todo_write` result, with the reason. Thanks to @salmonumbrella ([#783](https://github.com/Dangerboi/kata-plugin/issues/783)).
- A list that leaves out or renames an item a subagent works on is refused with the subagent's name and told to keep the item, instead of being told how to close its issue. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- The refusal of an item another session holds names the command that frees it when that session is gone, `kata meta unset <ref> todo.session`. Thanks to @salmonumbrella ([#839](https://github.com/Dangerboi/kata-plugin/issues/839)).
- A step that names a ticket somebody else holds, or one that is missing or closed, is no longer answered with advice to close an issue. Thanks to @salmonumbrella ([#848](https://github.com/Dangerboi/kata-plugin/issues/848)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).

#### Delegates

- A subagent with an assigned issue that ends just before the plugin reloads (a config edit) no longer loses its report when an earlier reload had taken it up, or when the lead had just continued it: for the second the plugin waits up to 2 s before it unloads. The first also holds when dsh exits.
- A subagent the lead continues while its earlier end is still being settled in Kata no longer loses its follow-up's report, also when the plugin reloads meanwhile.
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
- A subagent that ends while Kata is unreachable has its report posted and its item handed back once Kata answers. Thanks to @salmonumbrella ([#806](https://github.com/Dangerboi/kata-plugin/issues/806)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.

#### Inbox and attention

- A second teammate's request on the same issue in the same words is delivered. Thanks to @salmonumbrella ([#620](https://github.com/Dangerboi/kata-plugin/issues/620)).
- A withdrawn request is announced once. Thanks to @salmonumbrella ([#644](https://github.com/Dangerboi/kata-plugin/issues/644)).
- A reread that failed after a reset, a deletion or a restore is tried again, and an update that arrived earlier no longer overwrites a newer read. Thanks to @salmonumbrella ([#611](https://github.com/Dangerboi/kata-plugin/issues/611), [#658](https://github.com/Dangerboi/kata-plugin/issues/658)).
- With the live inbox off, a request enters the conversation once instead of at every step, also after a resume, and its withdrawal is told once. Thanks to @salmonumbrella ([#728](https://github.com/Dangerboi/kata-plugin/issues/728)).
- The suggested `kata notify` command works when the user name has a space. Thanks to @salmonumbrella ([#804](https://github.com/Dangerboi/kata-plugin/issues/804)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Status

- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).
- `/kata inbox` says why the session has no inbox address of its own. Thanks to @salmonumbrella ([#778](https://github.com/Dangerboi/kata-plugin/issues/778)).
- A request whose title is not known is listed without one instead of with an empty title. Thanks to @salmonumbrella ([#722](https://github.com/Dangerboi/kata-plugin/issues/722)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).

## [0.7.0] - 2026-12-20

### Added

#### Plans

- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `dsh-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label dsh-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request (dsh hands the plugin no request text, so there it falls through to the last step), then `dsh session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim the plan does not move to (one made after the plan had a task or ticket item, or while `KATA_REF` fixes the parent) is told to the lead with the claim's own result, once, with the advice to start a fresh session and claim the issue first, instead of only with the next todo result after the write has landed.
- A `kata claim` run in the shell is now read as a claim, as on omp and pi: it becomes the parent of the session's first plan. A lead's shell `kata close` now runs the same follow-ups as on omp and pi (the review label, the tidy of what the plugin wrote on the issue), and the stop reminders follow the shell's progress.
- A parked task whose merged PR the start-of-session sweep could not close because Kata wants a confirmed claim (`verify.required`) no longer retries silently at every start: the lead is told once that the PR is merged and how to close it (`kata close` in the shell with `--pr <url>` and `--confirmed c:<claim>`, then the list sent again, since dsh's list carries no evidence), the task stays parked, and the sweep tries it again only after the task's title, status, PR, block reason or, for a plan task, its own `verify.required` changes. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- A task or ticket item blocked on its PR no longer shows its closed issue with `work.attention` still `needs-human` when the merge sweep or a done closes it: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- The todo rules tell a lead that new work goes in the list first, the plugin making and claiming its issue, and that a hand-made issue is only for a ticket or the issue the plan serves. Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- A `kata claim` whose output holds an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) no longer adopts its issue as the plan parent or drops an existing assignment expiry, also in a piped command that exited 0; one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `todo_write` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- A dsh session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the lead's session run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. A subagent on dsh is told nothing of a cited test: the plugin learns only the lead's shell results. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A delegate that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a delegate that was assigned an issue is posted on that issue once, before the issue is handed back as before. A delegate that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).
- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [0.6.0] - 2026-12-16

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

## [0.5.0] - 2026-12-15

### Added

#### Development

- `bun run smoke:dsh` runs the working tree's plugin in a real headless dsh on a DeepSeek model against a throwaway Kata store and checks what its plan, subagent, inbox and start-line scenarios leave. It needs `DEEPSEEK_API_KEY`, is paid and does not run in CI.

### Fixed

#### Plans

- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.
- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; `/kata status` retries at once and shows the plan parent as held.

#### Delegates

- A subagent that ran untracked and exited with its report not yet posted (the lead had no plan parent at that moment) is kept when the session ends, so a resumed session posts the report instead of losing it.

## [0.4.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.

#### Plans

- A `todo_write` item that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A subagent rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own 15 s claim budget, or that value, plus 3 s for its ref resolve and the process), up from 5 s. The wait is bounded so a slow hub does not hold the lead's settle queue longer; Kata may still be answering when it ends, and a re-time cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The todo tool does not retry: its result says Kata could not be reached (or may not have applied the list) and that the next todo_write reconciles it. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [0.3.0] - 2026-12-12

### Changed

#### Contract

- The plan rules and the refusals spell the close-as-wontfix command one way (`kata close <ref> --wontfix --message '…'`), and the rules say there is no blocked status, as the other hosts' do.

#### Plans

- A list that starts an item another session holds is refused with the task's holder, before anything is written to Kata, as on the other hosts.
- The refusal of a list that disagrees with the plan, and the note that an item stays pending while a subagent holds it or before it starts, use the other hosts' sentences.

#### Delegates

- A subagent's shell command that assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER` is refused even when it runs no Kata command, as in the other hosts.
- The `work.attention_msg` a subagent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

#### Status

- The line dsh shows at start when Kata cannot be run, is too old or does not answer is the wording the other hosts use, naming the `executable` option and `KATA_DSH_EXECUTABLE` and the fix. When Kata does not answer and its release is also too old, the line names the outage first, as the other hosts do.

### Removed

#### Settings

- The `todoTool` and `subagentTool` options are gone: the plugin's wording and its parsing of the list name dsh's `todo_write` and `subagent`, so another name never worked. A profile that sets either now gets the unknown-key warning at start.

### Fixed

#### Plans

- The notice shown when Kata is unreachable and the plan stays local names `todo_write`, this host's own tool, where it said `todo`.
- Each turn of yours starts the stop-reminder count again. It was never reset, so after three reminders a session was never reminded again; a reminder still waits for the lead to make progress or a prompt of yours since the last one.
- `todo_write` keeps an item pending after its ticket's delegate lets go, until the list sends it pending and then in_progress again, as OpenCode's `todowrite` does, so a resent in_progress no longer clears the hand-back before the lead reviews it. A list that fails part-way also reports the `Kata:` lines of the changes that ran.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- The refusal that gives a subagent the exact Kata command to run says that the plugin sets `KATA_AUTHOR`, the transcript variables, `--teammate`, `--workspace` and `--project` as needed, so a subagent no longer reports typing them as breaking its assignment's "no --as or KATA_AUTHOR".
- A subagent the lead continues after a resume gets its Kata assignment again; before, its first step could run before the lead's delegate records were back, and it went on untracked.
- A session's attention end on an issue with more than 1 MiB of comments (long delegate reports) now runs: the ownership check before it could not read the issue.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Inbox and attention

- After a compaction, an unchanged inbox section is given to the model again on the next tool result that carries it, as the live inbox's delivered requests already were.
- After a compaction, the requests the live inbox delivered before it are carried again in the inbox section, as on the other hosts; they stayed marked as told.

## [0.2.0] - 2026-12-11

### Added

#### Install and update

- kata-dsh is on npm as `@dangerboi/kata-dsh`: `dsh plugin --profile <profile> add @dangerboi/kata-dsh` installs it with its bundle layer, no checkout or build needed. The package holds the built plugin only. A checkout still installs as before.

#### Status

- `/kata status` names where each setting that differs from its default came from (`live inbox off (KATA_DSH_LIVE_INBOX)`, `executable=… (option)`) and adds a `warnings` row when a value is neither on nor off, when an option and a variable disagree, or when another host's variable is set while this host's own is not. Thanks to @salmonumbrella ([#323](https://github.com/Dangerboi/kata-plugin/issues/323)).
- `/kata status` puts the fix beside each failing row (Kata that cannot be started, unreachable, below the minimum or unproven) and ends with `Next: <fix>` instead of `More: kata doctor` when a row failed. Thanks to @salmonumbrella ([#318](https://github.com/Dangerboi/kata-plugin/issues/318)).

### Changed

#### Settings

- `KATA_REF_GUARD=block` reads as on, and a switch value that is neither on nor off is skipped and named in `/kata status`. An option holding an unreadable value no longer hides a readable variable, and an option that spells on no longer beats `KATA_REF_GUARD=off`. Thanks to @salmonumbrella ([#328](https://github.com/Dangerboi/kata-plugin/issues/328)).

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).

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
- A `todo_write` list reaches Kata only after dsh's tool stored it: a call the user denies, a guard refuses or the tool rejects no longer leaves tasks or a parent issue in Kata.

#### Delegates

- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

## [0.1.0] - 2026-12-09

First release, contributed by @salmonumbrella ([#205](https://github.com/Dangerboi/kata-plugin/pull/205)).

### Added

#### Requirements

- dsh 0.2.3-alpha.3 or later below every 0.3.0 release (dsh refuses a plugin whose `engines.dsh` range excludes it), and Kata 0.24.0 or later.

#### Install and update

- The Kata plugin for the DeepSeek Harness (dsh), built on the shared Kata core. dsh loads the built `lib/kata.js`; the package declares its bundle layer, so `dsh plugin --profile <profile> add <path to plugins/dsh>` installs it from a checkout (build it first with `bun run build`; there is no npm package).

#### Settings

- An option the plugin does not know, or a value of the wrong kind, is reported at start and in a `warnings` row of `/kata status`; the `contract` option takes `off`, `0` and `no` as well as `false`.

#### Contract

- The Kata contract as a system-prompt section, and the plan as a message at the start of a turn (again after a compaction that succeeded).

#### Plans

- dsh's own `todo_write` is checked against the Kata plan before it runs, and an allowed list makes its changes in Kata: new items become issues under the session's automatic parent or the `ref` setting, and started items are claimed. An item is sent `completed` only after its issue is closed in Kata, because dsh items carry no evidence; a list that disagrees with the plan is refused with the Kata command to run instead.
- Plan state, accepted lists and delegates are kept in dsh's storage domain `kata_dsh`, so a resumed session carries on. A stored record the plugin cannot read is skipped and left in storage, counted in one line at start; it does not stop the plugin.
- After a lead's context is compacted (dsh's `compaction/end`), its next step carries the plan again; a subagent that holds an issue gets its assignment again. A compaction that failed changes nothing.
- A session whose end dsh's exit cuts short is finished by the next start, whether or not work is owed. A plugin that loads again while sessions are live leaves them running and takes them up, with their running subagents; a subagent that ended meanwhile is settled as aborted, as for any resumed lead; a child that is still running is not settled.
- The stop reminder and the advice in refusals name what `todo_write` can do: close an item with `kata close` and evidence, close it as wontfix with a reason, record a wait with `kata comment`, or keep it in the list. They no longer tell the model to block or drop an item, which the tool cannot do.

#### Delegates

- The lead's `subagent` calls bind to the plan item or ticket they name, through the child dsh names in its `subagent/catalog` event. The subagent gets its assignment at its first step, its hand-back comes from its `send_message` to the lead or its last answer, and the lead's turn end settles it as on the other hosts.
- A subagent's Kata command without its teammate and assignment is refused with the exact command to run, since dsh does not let a plugin change a tool's arguments. Identity assignments and `--as` are refused.
- A subagent's last `send_message` to the lead is its report only when no tool call of its own and no claim of an inbox message came after it. A child the lead already tracks and continues later binds at once, and the exit its earlier run recorded is taken back.

#### Inbox and attention

- The inbox at each step, and session attention (written under Kata's `pi` harness name).

#### Repository content

- The ref guard refuses writes, edits and Git messages that put a Kata ref the session works into the repository.

#### Status

- `/kata status` and `/kata inbox`. The plugin says what it cannot do on dsh's stderr, in `[kata]` lines: the first lead writes one line at start (the first problem with its fix, or `ready`), and a step that fails writes one line per kind of step. `debugFile` still gets every error.

#### Development

- The plugin is typechecked against the `@deepseek-ai` packages at exactly dsh 0.2.3-alpha.4, the dsh it was tested on; its built `lib/kata.js` imports none of them.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.10.0...HEAD
[0.10.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.9.0...dsh-v0.10.0
[0.9.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.8.0...dsh-v0.9.0
[0.8.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.7.0...dsh-v0.8.0
[0.7.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.6.0...dsh-v0.7.0
[0.6.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.5.0...dsh-v0.6.0
[0.5.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.4.0...dsh-v0.5.0
[0.4.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.3.0...dsh-v0.4.0
[0.3.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.2.0...dsh-v0.3.0
[0.2.0]: https://github.com/Dangerboi/kata-plugin/compare/dsh-v0.1.0...dsh-v0.2.0
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/dsh-v0.1.0
