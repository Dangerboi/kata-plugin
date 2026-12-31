# Changelog

All notable changes to `@dangerboi/kata-pi` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `pi-v<version>`. Up to 1.12.0, pi and omp released together under one kata-plugin `v<version>` tag, with pi's version; those commits carry `pi-v` tags too.

## [Unreleased]

**The lead now closes tickets.** When a child finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that children used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on` keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, `todo` changes to the ticket are refused and the agent is told once to claim it again.
  - A close that was still pending is dropped. After a new claim the agent asks for it again.
  - Plan tasks under the ticket that the session's actor owns go on, and a child's report is still posted on the ticket.
  - Your `/todo takeover <task>` or `/todo ref <ref>` also claims the ticket again while nobody else owns it.

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on in a table, highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin, then rerun `kata agent-hook install pi` if you use Kata's hook; an older Kata is refused with the upgrade message.
  - kata-pi 4.6.0 is the last version for an older Kata. To stay on it: `pi install npm:@dangerboi/kata-pi@4.6.0`.

#### Delegates

- A child that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the child closed it. A child on a plan task still closes that itself.
  - Write "don't leave the Kata issue open" in the child's prompt to let it close its ticket.
  - A close the child tries on an issue it must leave open is refused, in Bash (the whole command) and through Kata's MCP `kata_close`. This includes a plan task whose prompt says "leave the Kata issue open".
  - When the child exits, the ticket gets the `needs-review` label and the lead's inbox a request, with no `needs-human` flag.
- A child's Kata MCP claim, close and other issue writes carry its teammate once the plugin has bound the child. Before, they went as written until the plugin had read Kata's version. A tool that pi lists without a `teammate` field is still left alone.

### Fixed

#### Plans

- A child that puts the ticket it was given in its own `todo` list can start, finish and drop that item; the ticket stays open unless the child was told it may close it. Before, it was told that the ticket was delegated, to itself.
- A `todo` op that names an item which left the plan because its ticket was deleted says so. Before, it answered "No todo plan yet" or that there is no such task.
- After a plan made while Kata was unreachable is copied into Kata, a task of a later phase is blocked by an earlier task that was completed in the meantime and still needs its evidence, so `kata ready` lists it only once that one is closed. Before, the link came with the next change to the plan. Reported by @salmonumbrella ([#911](https://github.com/Dangerboi/kata-plugin/issues/911)).

#### Status

- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [4.6.0] - 2026-12-27

### Added

#### Plans

- `kata next --claim` (Kata 0.29.0) counts as a claim: with `--agent` or `--json`, the issue it took becomes the plan parent, as after `kata claim`. Plain output does not say whether the claim is held, so it binds nothing. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
- The plan shows the Kata checklist of its items (`kata checklist`, Kata 0.29.0): `steps 1/3` below each open item, and the open steps below the item in progress that the session works itself. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).
  - `todo done` that closes an issue with open steps still closes it, and names them.
  - A subagent's `kata_checklist` call gets its teammate, as its other Kata writes do.
- `todo` has two new ops for the checklist inside an item: `step` adds steps and `tick` marks them done (Kata 0.29.0). Without `task` they mean the item in progress. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).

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

- A subagent's report whose post failed after Kata had taken it (a timeout, say) is no longer posted a second time after the subagent goes on.
- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- With pi-subagents 0.91.0, the children of a `subagent_workflow` are tracked as on 0.90.0.
  - One that runs in the lead's own process (`async: false`) gets its item and teammate. Before, it ran as a second lead. In a lead run with `--no-session` it still does.
  - A subagent's own workflow children stay under its issue. Before, their items stayed open and they reported on the lead's plan parent.
- With pi-subagents 0.91.0, a `subagent` call with several `tasks` is refused as a whole when two name one item or one names an item another run holds, and the report a child left is recorded at `subagent_wait` and `subagent_status` too. Before, both children started, and the report waited for a later prompt or launch.
- A pi-subagents subagent now keeps the model and thinking level it is started with: the model is the call's or its agent's own before the lead's. Before, the plugin switched it to the lead's model and thinking level.
- While a subagent is being started on an item, the lead's `done`, `drop`, `block`, `unblock` and `rm` on it are refused, and `start` changes nothing and says so. Before, they acted on it.

#### Inbox and attention

- With `KATA_PI_ATTENTION` on, `kata meta set <ref> work.attention ok` on a ticket the lead was told to claim starts session attention also while Kata answers. Before, it did only after an outage.
- With `KATA_PI_ATTENTION` on, a `/reload` or `/fork` right after a `kata claim` no longer leaves the claimed ticket without attention, and one before the session has finished starting no longer marks its ticket as ended, as long as Kata's answers to the work still queued fit in the ten seconds the plugin waits ([#870](https://github.com/Dangerboi/kata-plugin/issues/870)).
- With `KATA_PI_ATTENTION` on, session attention that failed to start because Kata did not answer is tried again at the next prompt or todo call, also after `/reload` or `/fork`, for as long as the outage lasts. Tries are at least 30 seconds apart, and it is given up only after Kata has answered three times without taking the start.
- `/new` while Kata is slow no longer lets the old session remove the new session's attention marker.
- Quitting after `/reload` or `/fork` no longer ends a ticket's attention before a start still in flight has landed.

## [4.5.0] - 2026-12-24

### Added

#### Plans

- A blocked task can wait for several pull requests (`pr:` evidence may repeat, up to 10) and closes once all of them are merged. Thanks to @salmonumbrella ([#507](https://github.com/Dangerboi/kata-plugin/issues/507)).
- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for a plan parent titled by `init`'s `message`. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329)).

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
- Todo ops act on a task only by its whole title or its ref: part of a title is refused with the closest titles. A call that names its task in another argument (`items`, `ref`, `content`) is refused, a `phase` limits the match, and a block with only a phase needs exactly one task in progress there. Thanks to @salmonumbrella ([#705](https://github.com/Dangerboi/kata-plugin/issues/705), [#710](https://github.com/Dangerboi/kata-plugin/issues/710), [#559](https://github.com/Dangerboi/kata-plugin/issues/559), [#578](https://github.com/Dangerboi/kata-plugin/issues/578)).
- `/todo block <task>` blocks the task it names; a reason goes after `--`. Thanks to @salmonumbrella ([#718](https://github.com/Dangerboi/kata-plugin/issues/718)).
- Inserting, reordering or removing phases rebuilds the blockers the plugin put between them, in the order the plan was submitted. Blockers you add stay, and one you remove during the session is not put back. Thanks to @salmonumbrella ([#610](https://github.com/Dangerboi/kata-plugin/issues/610)).
- The reminder tells ticket steps apart and says to leave their ticket open for its review. Thanks to @salmonumbrella ([#533](https://github.com/Dangerboi/kata-plugin/issues/533)).
- `init` with a `ref` while items of the current plan are open is refused and names them; `replace: true` closes them as replaced. Thanks to @salmonumbrella ([#707](https://github.com/Dangerboi/kata-plugin/issues/707)).
- A session that is resumed or forked after its plan was finished goes on under the same parent: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#761](https://github.com/Dangerboi/kata-plugin/issues/761), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- A merged pull request closes a task only while the task still waits on it: not after another pull request, a block of another kind or a person's note took its place, and not while the task has an open blocker or child. The agent is told once why. Thanks to @salmonumbrella ([#549](https://github.com/Dangerboi/kata-plugin/issues/549), [#554](https://github.com/Dangerboi/kata-plugin/issues/554), [#803](https://github.com/Dangerboi/kata-plugin/issues/803), [#556](https://github.com/Dangerboi/kata-plugin/issues/556)).
- Replacing the plan leaves a task that waits on a pull request open instead of closing it as wontfix, and names it. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A `done` for a whole phase is refused when it covers a task that waits on an open pull request; a `drop` or `rm` of a phase passes over such tasks and names them. Thanks to @salmonumbrella ([#560](https://github.com/Dangerboi/kata-plugin/issues/560)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A task closed again with a Docbank document cites the document's current version. Thanks to @salmonumbrella ([#519](https://github.com/Dangerboi/kata-plugin/issues/519)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- `init` on a parent no longer stops at another session's task that waits on a merge, and a refused takeover changes nothing. Thanks to @salmonumbrella ([#546](https://github.com/Dangerboi/kata-plugin/issues/546), [#573](https://github.com/Dangerboi/kata-plugin/issues/573)).
- An automatic parent two sessions share is closed by the one that ends last. Thanks to @salmonumbrella ([#577](https://github.com/Dangerboi/kata-plugin/issues/577)).
- A question that ends in a closing quote, bracket or Markdown mark, or in a question mark of another script, is not followed by a reminder to go on working. Thanks to @salmonumbrella ([#607](https://github.com/Dangerboi/kata-plugin/issues/607)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- A block's `message` is kept as its reason. Thanks to @salmonumbrella ([#767](https://github.com/Dangerboi/kata-plugin/issues/767)).
- `docbank:` evidence is described as a path inside Docbank, and an error for a path Docbank does not have says so. Thanks to @salmonumbrella ([#518](https://github.com/Dangerboi/kata-plugin/issues/518)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- The note that a cited test never succeeded is right for tests run in a subshell, quoted or continued over lines, and silent when the plugin could not keep a long command. A run in one folder no longer stands for a test cited in another. Thanks to @salmonumbrella ([#567](https://github.com/Dangerboi/kata-plugin/issues/567), [#684](https://github.com/Dangerboi/kata-plugin/issues/684), [#765](https://github.com/Dangerboi/kata-plugin/issues/765)).
- A `done` that cites a test the plugin never saw succeed says so, as a `kata close` in the shell does. Thanks to @salmonumbrella ([#568](https://github.com/Dangerboi/kata-plugin/issues/568)).
- `init` and `done` start a task by themselves only when it can start: not one that is marked someday, scheduled for later or blocked by an open task. The result says what the next task waits on. Thanks to @salmonumbrella ([#562](https://github.com/Dangerboi/kata-plugin/issues/562), [#744](https://github.com/Dangerboi/kata-plugin/issues/744)).
- A `done` that changes nothing starts nothing, and an automatic start that Kata refuses no longer makes the `done` look failed. Thanks to @salmonumbrella ([#582](https://github.com/Dangerboi/kata-plugin/issues/582), [#744](https://github.com/Dangerboi/kata-plugin/issues/744)).
- A refused `start` leaves the task in progress as it was. Thanks to @salmonumbrella ([#581](https://github.com/Dangerboi/kata-plugin/issues/581)).
- Replacing a plan, or finishing, dropping or removing several tasks at once, checks ownership and open sub-issues before it changes anything. Thanks to @salmonumbrella ([#615](https://github.com/Dangerboi/kata-plugin/issues/615)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- Finishing an item of a ticket that has an open sub-issue outside the plan says that the ticket stays open, and which sub-issue holds it. Thanks to @salmonumbrella ([#754](https://github.com/Dangerboi/kata-plugin/issues/754)).
- The comment of a `done` that closes a ticket is written with the close, so a refused close leaves none; an item started again posts a new comment. Thanks to @salmonumbrella ([#603](https://github.com/Dangerboi/kata-plugin/issues/603), [#604](https://github.com/Dangerboi/kata-plugin/issues/604)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- An automatic plan parent with somebody's open question stays open, and one the plugin closes no longer asks for a person. Thanks to @salmonumbrella ([#570](https://github.com/Dangerboi/kata-plugin/issues/570), [#751](https://github.com/Dangerboi/kata-plugin/issues/751)).
- A task that waited on a pull request keeps no mark of it once it is dropped or closed. Thanks to @salmonumbrella ([#509](https://github.com/Dangerboi/kata-plugin/issues/509)).
- A new step on a ticket whose status reads completed sets it back to pending. Thanks to @salmonumbrella ([#528](https://github.com/Dangerboi/kata-plugin/issues/528)).
- The reminder to go on working leaves out items that wait for a person's answer. Thanks to @salmonumbrella ([#522](https://github.com/Dangerboi/kata-plugin/issues/522)).
- Sending a ticket step back to pending no longer claims a ticket nobody holds. Thanks to @salmonumbrella ([#540](https://github.com/Dangerboi/kata-plugin/issues/540)).
- The result of `kata claim --ttl` says when the plugin removes the expiry. Thanks to @salmonumbrella ([#543](https://github.com/Dangerboi/kata-plugin/issues/543)).
- The agent is told once when a pull request a task waits on was closed without merging, whether GitHub or Kata's `work.pr_state` says so, and when `work.pr_state` records one as merged. Thanks to @salmonumbrella ([#532](https://github.com/Dangerboi/kata-plugin/issues/532), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).
- Every pull request that tasks wait on is checked over successive session starts, not only the first ten. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553)).
- Replacing or removing `work.pr_url` updates what the task says it waits for. Thanks to @salmonumbrella ([#524](https://github.com/Dangerboi/kata-plugin/issues/524)).
- When two steps of one ticket wait for different pull requests, finishing one leaves the ticket waiting for the other. Thanks to @salmonumbrella ([#555](https://github.com/Dangerboi/kata-plugin/issues/555)).
- When Kata does not answer, `todo view` says so instead of reporting that there is no plan yet. Thanks to @salmonumbrella ([#505](https://github.com/Dangerboi/kata-plugin/issues/505)).
- A first plan made after Kata went away is kept in the session and written once Kata answers. Thanks to @salmonumbrella ([#797](https://github.com/Dangerboi/kata-plugin/issues/797)).
- The `body` of an `init` made while Kata is unreachable is kept and written to the plan parent once Kata answers.
- A folder linked to a Kata project during the session is noticed. Thanks to @salmonumbrella ([#579](https://github.com/Dangerboi/kata-plugin/issues/579)).
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A `kata claim` that does not become the plan parent, such as a piped one, is named in the next `todo` result, with the reason. Thanks to @salmonumbrella ([#783](https://github.com/Dangerboi/kata-plugin/issues/783)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A `workspace` that is quoted, starts with `~` or does not exist is read as meant or refused, instead of falling back to the current project. Thanks to @salmonumbrella ([#811](https://github.com/Dangerboi/kata-plugin/issues/811)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- A `done`, `drop` or `unblock` that names an item it cannot act on says so, and how a closed one was closed, instead of losing the message and evidence without a word. Thanks to @salmonumbrella ([#855](https://github.com/Dangerboi/kata-plugin/issues/855)).
- An `init` or `append` with both `list` and `items` is refused, instead of dropping one of them. Thanks to @salmonumbrella ([#858](https://github.com/Dangerboi/kata-plugin/issues/858)).
- A finished item that cites a `docbank:` file beside evidence its close would refuse (`no-change-audit:`, for one) is refused before the file is linked. Thanks to @salmonumbrella ([#847](https://github.com/Dangerboi/kata-plugin/issues/847)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- A plan parent a child process makes for its lead is titled from the lead's session name, not from the child's prompt.
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).

#### Delegates

- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose prompt is exactly an item's title or ref works that item, however short the title. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
- A spawn that names two items whose titles overlap, each quoted on its own, is refused as naming two instead of taking the longer one. Thanks to @salmonumbrella ([#696](https://github.com/Dangerboi/kata-plugin/issues/696)).
- A subagent's agent type or `label` no longer counts as naming a plan item.
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- A subagent that closes its issue citing a test it did not run gets the note about it, as the lead does. Thanks to @salmonumbrella ([#764](https://github.com/Dangerboi/kata-plugin/issues/764)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- "Leave every (or any, or all) Kata issue open" in a subagent's task keeps its issue open, as "leave the Kata issue open" does. A condition ("if you leave the Kata issue open") or a question no longer does. Thanks to @salmonumbrella ([#551](https://github.com/Dangerboi/kata-plugin/issues/551)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- A subagent launch that was blocked or aborted before it ran no longer leaves its item "already delegated". Thanks to @salmonumbrella ([#648](https://github.com/Dangerboi/kata-plugin/issues/648)).
- A child whose prompt mentions `--model` after `--` keeps the lead's model. Thanks to @salmonumbrella ([#652](https://github.com/Dangerboi/kata-plugin/issues/652)).
- A subagent that ends while Kata is unreachable has its report posted and its item handed back once Kata answers. Thanks to @salmonumbrella ([#806](https://github.com/Dangerboi/kata-plugin/issues/806)).
- A subagent started while Kata was unreachable can run shell commands, and joins its item once Kata answers. Thanks to @salmonumbrella ([#807](https://github.com/Dangerboi/kata-plugin/issues/807)).
- Two background subagents cannot both start on one item, and the report of a refused one is kept. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Two tasks of one call for the same item are refused as that, not with "wait for the agent that holds it". Thanks to @salmonumbrella ([#735](https://github.com/Dangerboi/kata-plugin/issues/735)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.

#### Inbox and attention

- A second teammate's request on the same issue in the same words is delivered. Thanks to @salmonumbrella ([#620](https://github.com/Dangerboi/kata-plugin/issues/620)).
- An inbox read that failed, or an address Kata has not named yet, is not reported as an emptied inbox. Thanks to @salmonumbrella ([#687](https://github.com/Dangerboi/kata-plugin/issues/687)).
- A reread that failed after a reset, a deletion or a restore is tried again, and an update that arrived earlier no longer overwrites a newer read. Thanks to @salmonumbrella ([#611](https://github.com/Dangerboi/kata-plugin/issues/611), [#658](https://github.com/Dangerboi/kata-plugin/issues/658)).
- A session resumed from another folder reads the replies sent to its own address. Thanks to @salmonumbrella ([#777](https://github.com/Dangerboi/kata-plugin/issues/777)).
- The suggested `kata notify` command works when the user name has a space. Thanks to @salmonumbrella ([#804](https://github.com/Dangerboi/kata-plugin/issues/804)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, block, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- `/reload` and `/fork` no longer mark the tickets of the session as ended. Thanks to @salmonumbrella ([#781](https://github.com/Dangerboi/kata-plugin/issues/781)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Display

- The `#` menu keeps matching while a word with a hyphen or a dot is typed. Thanks to @salmonumbrella ([#723](https://github.com/Dangerboi/kata-plugin/issues/723)).

#### Status

- The status gives Kata's own reason when its hook settings could not be read, instead of the first 80 characters of an error. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).
- `/kata inbox` says why the session has no inbox address of its own. Thanks to @salmonumbrella ([#778](https://github.com/Dangerboi/kata-plugin/issues/778)).
- A request whose title is not known is listed without one instead of with an empty title. Thanks to @salmonumbrella ([#722](https://github.com/Dangerboi/kata-plugin/issues/722)).
- A `kata close` with another command behind it labels the session in AgentsView when its output, or the session Kata recorded with it, shows that it worked. Thanks to @salmonumbrella ([#805](https://github.com/Dangerboi/kata-plugin/issues/805)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).

## [4.4.0] - 2026-12-20

### Added

#### Settings

- A main session with `KATA_TEAMMATE` unset now writes as a teammate of its own, so Kata no longer reads two pi sessions of one actor as one writer: `pi-<folder>-<six hex digits>` with the session inbox on, `pi` with it off, fixed when the session binds and kept across a resume or fork. The plan parent is made and claimed without one, so sessions can share a `KATA_REF`. An item another session holds stays refused; one it released is taken over. The lead's own shell `kata comment --reply` is not read back as a verdict; a user's reply is. An explicit `KATA_TEAMMATE` still wins. Thanks to @salmonumbrella ([#487](https://github.com/Dangerboi/kata-plugin/issues/487)).
- `KATA_PI_ATTENTION`, off by default, has the plugin write session attention wherever no loaded Kata pi adapter does, so the contract, the inbox and attention all work without Kata's hook. Thanks to @salmonumbrella ([#449](https://github.com/Dangerboi/kata-plugin/issues/449)).
  - With no adapter attending the folder, the plugin attends `KATA_REF` from session start to shutdown and the tickets it claims, names with `/todo ref` or restores as a parent, as on omp; with one, the adapter keeps `KATA_REF` and the plugin attends only the other tickets.
  - An adapter loaded from any file counts. A registry the plugin cannot read leaves attention to nobody, with a warning.
  - `/kata status` shows an `attention` line naming who writes it.

#### Plans

- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated; the pi widget shows the count too. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `pi-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label pi-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `pi session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim the plan does not move to (one made after the plan had a task or ticket item, or while `KATA_REF` fixes the parent) is told to the lead with the claim's own result, once, with the advice to start a fresh session and claim the issue first, instead of only with the next todo result after the write has landed.
- A parked task whose merged PR the start-of-session sweep could not close because Kata wants a confirmed claim (`verify.required`) no longer retries silently at every start: the lead is told once that the PR is merged and how to close it (`todo done`, keeping `pr:<url>` and adding `confirmed:c:<claim>`), the task stays parked, and the sweep tries it again only after the task's title, status, PR, block reason or, for a plan task, its own `verify.required` changes. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- A task or ticket item blocked on its PR no longer shows its closed issue with `work.attention` still `needs-human` when the merge sweep or a done closes it: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- A `kata claim` whose output holds an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) no longer adopts its issue as the plan parent or drops an existing assignment expiry, also in a piped command that exited 0; one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `todo` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- A pi session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the closing session or child run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. A child pi process is judged by its own runs, and its note rides its tool results. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).

- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [4.3.0] - 2026-12-16

### Changed

#### Requirements

- The fix named for a refused Kata build says to check out a release tag before `make install`: Kata 0.27.0 treats a build past a tag as a development build. Thanks to @salmonumbrella ([#440](https://github.com/Dangerboi/kata-plugin/issues/440)).

### Fixed

#### Plans

- A ticket item or task on an issue that sets `verify.required` can be closed through `todo`: Kata's refusal now says to post a claim, have another teammate or author confirm it and cite `confirmed:c:<claim>`, and the retry that cites it reaches the close instead of stopping at its done comment with `idempotency_mismatch`. The automatic parent cites a child's confirmed claim as an `external` account, since Kata takes a confirmed citation only on the claim's own issue. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- An automatic parent held open because a child was closed done without evidence (as Kata 0.27.0's web page and Board allow) now gets one comment naming that child and who closed it, so the `needs-review` label explains itself. Thanks to @salmonumbrella ([#441](https://github.com/Dangerboi/kata-plugin/issues/441)).
- An automatic parent cites a child's Kata 0.27.0 `file` evidence as an external account naming the file and the hash the child recorded (an audit parent names it in its close message), where it called it evidence of an unknown type.

#### Delegates

- The line for a delegate that works in another project's folder says to create the issue without `--parent` also when Kata 0.27.0 refuses the link with `link_server_mismatch` or `relay_link_unsupported`, where it named only `federated_read_only`. Thanks to @salmonumbrella ([#436](https://github.com/Dangerboi/kata-plugin/issues/436)).
- On Kata 0.27.0 and later, refusing to delegate or plan a ticket another name owns now names the owner and says that, if it was assigned to you on its Kata page (a local Kata only), `kata claim <ref>` (for a session with a teammate, `kata claim <ref> && kata meta set <ref> teammate <teammate>`) lets you take it. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

## [4.2.0] - 2026-12-15

### Fixed

#### Plans

- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; a todo view, `/todo` and `/kata status` retry at once, and `/kata status` shows the plan parent as held.
- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.

#### Delegates

- A pi command that starts no agent no longer counts as a child launch: `pi install`, `remove`, `uninstall`, `update`, `list`, `config`, `auth` and `mcp`, and a pi command with `--version`, `-v`, `--help`, `-h`, `--list-models` or `--export` among its arguments before any `--`.
- A pi lead whose bind has not settled and that either has a stored plan parent or could not read its saved state refuses its first agent launch of the session ("retry the launch") and binds again first, so the retried launch gets the stored parent instead of an automatic one.
- A subagent that ran untracked and exited with its report not yet posted (the lead had no plan parent at that moment) is kept when the session ends, so a resumed session posts the report instead of losing it.

## [4.1.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A child's Kata MCP claim, close and other issue writes now carry its teammate on Kata 0.27.0 and later when the tool declares `teammate`; a child with no delegate record yet is refused them, as for create.

#### Plans

- A todo item or `todo start` that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead, where it advised reopening the ticket. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A delegate rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own 15 s claim budget, or that value, plus 3 s for its ref resolve and the process), up from 5 s. The wait is bounded so a slow hub does not hold the lead's settle queue longer; Kata may still be answering when it ends, and a re-time cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The todo tool does not retry: the call that hit it says Kata's hub is unreachable and may not have gone through, so call it again once the hub answers. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [4.0.0] - 2026-12-12

### Added

#### Plans

- `/todo ref <issue>` and `/todo workspace <folder>` set the plan's parent or project, as they do in omp; the completions list them.

#### Status

- `/kata refresh` reloads the session's plan from Kata, as it does in dsh and Hermes; the usage line and the completions list it, and a plan that could not be reloaded shows as a warning.

### Changed

#### Install and update

- **Breaking:** the extension's entry is `src/kata.ts`, so a run that names `…/plugins/pi/kata.ts`, as the 3.8.0 reference did, names `plugins/pi/src/kata.ts` instead. Naming the folder (`pi -ne -e …/plugins/pi`), an npm install and a git install need no change.

#### Settings

- A bare `kata` in the model's commands is no longer rewritten to the configured executable, as in the other hosts: the setting names the Kata the plugin itself runs.

#### Plans

- A stop reminder is given again after each prompt of yours, even when the model made no tool call since the last reminder; before, a prompt that left the model idle after a reminder got none.
- `/new` or a switch to another session starts the plugin's memory afresh: a one-time `Kata:` line the previous session was given is given again in the new one when it applies.
- A `todo` call with a missing or unknown `op` is refused with the schema's own words (`op is required.`, `op must be one of ...`) and says nothing changed, where it said `todo needs op: one of ...`.

#### Delegates

- A session saved in the shapes older versions used is no longer converted, so a verdict or a subagent report such a version recorded may be told or posted once more after the update.
- The `work.attention_msg` a child's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

### Fixed

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A command that runs pi behind `timeout` (`timeout 60 pi -p ...`) now counts as a child launch, so the child binds to the lead's plan as one started with `env` or `nohup` already did.
- In a pi-subagents child running in its lead's process, and in a background runner, a Kata call may print up to 256 MiB, where it was 64 MiB, so a plan parent whose delegate reports outgrow that is still read there.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Inbox and attention

- After a compaction, an unchanged inbox section is given to the model again on the next tool result that carries it, as the live inbox's delivered requests already were.

## [3.8.0] - 2026-12-11

### Added

#### Display

- `/todo` and `/kata` complete their subcommands in the editor, and `/todo`'s description lists `takeover`. Thanks to @salmonumbrella ([#352](https://github.com/Dangerboi/kata-plugin/issues/352)).

#### Status

- `/kata status` names where each setting that differs from its default came from (`live inbox off (KATA_PI_LIVE_INBOX)`, `executable=/opt/kata (KATA_PI_EXECUTABLE)`) and adds a `warnings` row when a value is neither on nor off or when another host's variable is set while this host's own is not. Thanks to @salmonumbrella ([#323](https://github.com/Dangerboi/kata-plugin/issues/323)).
- `/kata status` puts the fix beside each failing row (Kata that cannot be started, unreachable, below the minimum or unproven) and ends with `Next: <fix>` instead of `More: kata doctor` when a row failed. Thanks to @salmonumbrella ([#318](https://github.com/Dangerboi/kata-plugin/issues/318)).
- A session's start shows one notice when Kata cannot be started, is below the minimum or does not prove its release, or is unreachable, naming the fix. Thanks to @salmonumbrella ([#348](https://github.com/Dangerboi/kata-plugin/issues/348)).

### Changed

#### Settings

- `KATA_REF_GUARD=block` reads as on, and a switch value that is neither on nor off is skipped and named in `/kata status`. The executable and debug-file variables are trimmed of surrounding spaces. Thanks to @salmonumbrella ([#328](https://github.com/Dangerboi/kata-plugin/issues/328)).
- The reference lists every variable with its default and order in one table. Thanks to @salmonumbrella ([#351](https://github.com/Dangerboi/kata-plugin/issues/351)).

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).

#### Delegates

- A report the plugin posts for a child is posted whole, no longer cut at 4000 characters: one over 8,000 characters reaches Kata on stdin, and only a report past 160,000 characters (near Kata's 1 MiB request limit) is cut.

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

#### Status

- A Kata executable that is missing or cannot be started is reported as that (and the plan stays local), not as a Kata that "does not prove its release".

## [3.7.0] - 2026-12-09

### Changed

#### Contract

- The docs describe `kata agent-hook install pi --contract=false` (Kata 0.26.0 or later) for Kata's session attention with the plugin's contract and actor-filtered inbox; Kata then adds neither to a subagent's prompt, whichever extension loads first.

#### Repository content

- The ref guard also checks `str_replace_editor` writes in `file_text`, `insert_text` and `new_str`. Thanks to @salmonumbrella ([#205](https://github.com/Dangerboi/kata-plugin/pull/205)).

## [3.6.0] - 2026-12-08

### Added

#### Inbox

- With `KATA_INBOX_USER` unset, a main session derives its own inbox address, `<actor>/pi-<folder>-<six hex digits of a hash of the session id>` (`<actor>/<KATA_TEAMMATE>` when that is set), once Kata's daemon has named the actor. Its delegates reach it through their hand-backs and requests. Thanks to @salmonumbrella ([#307](https://github.com/Dangerboi/kata-plugin/issues/307)).
  - `/kata status` shows the address, and the session's first plan result says it once. An explicit `KATA_INBOX_USER` is used as it is.
  - `KATA_PI_SESSION_INBOX` set to `0`, `false`, `off` or `no` turns it off; the children a pi lead starts are handed the address.

### Changed

#### Delegates

- A child's issue now records `pi.subagent_name`, the name the child runs under. Thanks to @salmonumbrella ([#302](https://github.com/Dangerboi/kata-plugin/issues/302)).
- An untracked child is no longer offered `todo`, which it could only be refused: its model does not pay for the tool's description or try it. Thanks to @salmonumbrella ([#349](https://github.com/Dangerboi/kata-plugin/issues/349)).
- A child refused because its item or ticket is already delegated now gets advice: wait for the holder or name another open item (a pi child's `Kata task:` line makes no item). Thanks to @salmonumbrella ([#313](https://github.com/Dangerboi/kata-plugin/issues/313)).

### Fixed

#### Delegates

- A child's prompt may cite a ref Kata has no issue for, such as a GitHub issue in a project of the same name: unless the text marks it as the task (`task: <ref>`, or as the first line's ticket prefix), it is read as text and no longer makes the child untracked; a missing ref beside the work the text quotes or marks with `task:` stays in the context it is given to read. For a pi-subagents `subagent` call, the lead's next `todo` result says so once per ref. Thanks to @salmonumbrella ([#304](https://github.com/Dangerboi/kata-plugin/issues/304)).
  - A ref marked as the task that Kata has no issue for is still refused, and the refusal says to fix the ref or drop the mark.

#### Plans

- A plan item whose text cites a Kata ticket (not the plan's parent nor another plan item) is created with a related link to it, and the next `todo` result says, in one line for the call, that each such item got its own issue and how to work the ticket itself as a ticket item. A cited ref Kata has no issue for gets neither. Thanks to @salmonumbrella ([#303](https://github.com/Dangerboi/kata-plugin/issues/303)).
- A claim of the plan's own parent no longer leaves a note saying the claimed issue is not the plan parent, and a `todo init` with a `ref` that binds a different parent drops the notes of claims seen before it. Thanks to @salmonumbrella ([#306](https://github.com/Dangerboi/kata-plugin/issues/306)).

#### Display

- The plan widget follows changes made outside the lead's own `todo` call: a delegate closing its item shows at the lead's next prompt, any other change in Kata at the next `todo` call or stop. A failed read at a prompt or stop leaves it on the last plan shown. Thanks to @salmonumbrella ([#310](https://github.com/Dangerboi/kata-plugin/issues/310)).

## [3.5.0] - 2026-12-07

### Changed

#### Delegates

- The plugin's saved state keeps a finished child's record in its own session entry instead of in every copy of the state.
  - An earlier version of the plugin that resumes a session saved this way does not see that record: a later run of the child is tracked as a new one.
- A child's prompt may cite other issues once it marks the one plan item or ticket it works; the other refs are then context only. Before, a prompt that named more than one ticket or plan item made the child untracked. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).
  - To mark it, quote the item's exact title, or write its qualified ref after `task` or `plan item` with a `:` or `=` between (`task: <project>#<id>`), with bold, italics or backticks around the marker or the ref if you like. A ticket item's action, as the todo list shows it, counts as its title. A ref after `ref:` marks nothing, so it can cite a prior issue.
  - Another item the prompt names by its title or short id still counts as a second one.
  - A pi-subagents `subagent` call refused for naming more than one says how to mark the one to work.

#### Plans

- A `todo` call reads Kata fewer times. Thanks to @salmonumbrella ([#292](https://github.com/Dangerboi/kata-plugin/issues/292)).
  - The owner check of an open plan task uses the plan's own read of it, and the tickets of ticket items are read together.
  - An `rm` no longer reads the plan again afterwards: a change another writer made meanwhile shows at the next read.
  - The automatic parent is checked for its close only after a call that closes a task or ticket. A last task closed elsewhere is found at the next such call, the next settle or the session's end.

#### Contract

- A child's assignment lists the refs its prompt cites only as context, `Context only: <refs>. Read them; do not claim, edit or close them.`, and a resumed child is told them again. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).

### Fixed

#### Delegates

- A hand back no longer replaces a request someone else left the lead on that issue, on Kata releases after 0.24.0 (CLI and daemon both have `kata notify --no-replace`); the issue still gets `needs-review`. Thanks to @salmonumbrella ([#267](https://github.com/Dangerboi/kata-plugin/issues/267)).
- Clearing a hand back's request to the lead (once the issue is closed, or the child takes it back) leaves a request another actor has put there since, on Kata releases after 0.24.0 (`kata notify --clear --if-from`). Before, the clear removed it. Thanks to @salmonumbrella ([#290](https://github.com/Dangerboi/kata-plugin/issues/290)).
  - A request the lead or another of its children put there is still cleared: Kata compares the sender's actor only.
  - A Kata CLI without `--if-from` clears the request whoever sent it, as before.
- On Kata releases after 0.24.0 (the MCP `kata_notify` tool), a child's Kata MCP `kata_notify` that sends a request, direct or nested in Code Mode, goes out under its teammate, as `kata_create` and `kata_comment` do, overwriting another teammate (an empty one included). A clear is left alone. Thanks to @salmonumbrella ([#291](https://github.com/Dangerboi/kata-plugin/issues/291)).

#### Inbox and attention

- The live inbox starts on Kata releases after 0.24.0, which answer a read past the newest event with a reset instead of an empty page. Before, it could fail to start once Kata held 1000 or more events.
- On Kata releases after 0.24.0, a request sent after the Kata daemon is restored from an older database reaches the lead even when the lead's stream saw an earlier request on that issue before the restore. Before, the live inbox dropped it. Thanks to @salmonumbrella ([#268](https://github.com/Dangerboi/kata-plugin/issues/268)).
- In Kata's token identity mode, a session with no plan yet trusts inbox requests from the actor `kata whoami` names (Kata releases after 0.24.0), and `/kata status` shows that actor as confirmed. Before, it trusted `KATA_AUTHOR` or `USER`, which the daemon ignores in that mode. Thanks to @salmonumbrella ([#289](https://github.com/Dangerboi/kata-plugin/issues/289)).
  - `kata whoami` waits 1.5 s, longer when `KATA_HTTP_TIMEOUT` is longer, up to 10 s.
- The live inbox's `kata events --tail` process stops when pi exits without ending the session first (on an error, say). Before, it kept running. A signal that kills pi outright still leaves it running.

#### Repository content

- The ref guard learns the issue a shell `kata notify` names after `--if-from <actor>`, not the actor.

## [3.4.0] - 2026-12-05

### Added

#### Plans

- `todo init` takes `workspace: <folder>` for work in another repo whose `.kata.toml` names another Kata project: the plan gets a new automatic parent in that project. A plan with open tasks needs `replace: true`, which closes them in the old project as replaced. Thanks to @salmonumbrella ([#270](https://github.com/Dangerboi/kata-plugin/issues/270)).
- When the lead writes in a folder whose `.kata.toml` names another project than the plan's, its next `todo` result says so once per project, with how to plan there.

#### Delegates

- Children started by pi-subagents bind themselves to Kata. The plugin registers itself as a required child extension, hands each child the lead's parent marker through the call's extension bindings, and reserves the `subagent` call's tasks, refusing one that names an item another run holds. A child, foreground or background, gets its own issue, assignment, report and hand-back, and keeps its identity in its own instance, so children sharing a process no longer share a teammate; each of its shell commands starts with that identity, so scripts it runs act as the child too. The plugin warns when pi-subagents cannot take the registration. Thanks to @salmonumbrella ([#266](https://github.com/Dangerboi/kata-plugin/issues/266)).

### Fixed

#### Plans

- An automatic parent closes when a purge in a child's project hides that child's close event from `kata events`: the child is cited by ref with the evidence types `kata audit closes` lists, and the parent's close message names it. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#260](https://github.com/Dangerboi/kata-plugin/issues/260)).
- A task close Kata's sibling throttle deferred still lands when the plugin's own link writes move the task's revision, as Kata releases after 0.24 do: removing a task frees its dependants, and a task appended behind it blocks on it. Before, the deferred close was dropped. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- An automatic parent closes when a child's close event carries an evidence type the plugin does not know, such as one a newer Kata adds: the evidence is cited as `external:<type> evidence on <child-ref>`, or named in the close message of a parent that closes as an audit. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#269](https://github.com/Dangerboi/kata-plugin/issues/269)).

#### Delegates

- A child that takes back an issue it handed back clears the hand-back's flag and message when removing `needs-review` moves the issue's revision, as Kata releases after 0.24 do. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- A child's Bash `kata` commands run as the lead's actor: each carries `KATA_AUTHOR` set to the actor Kata reports for the lead, so `USER=` or `env -u KATA_AUTHOR` in the command no longer moves them to another actor. Thanks to @salmonumbrella ([#261](https://github.com/Dangerboi/kata-plugin/issues/261)).
- A subagent's prompt no longer carries Kata's own contract and the lead's inbox from Kata's pi adapter when the plugin's handler runs after it (a package install); the subagent keeps its assignment and its own inbox. With the plugin loaded first (a settings `extensions` entry or `-e`), Kata's adapter still adds both. Thanks to @salmonumbrella ([#259](https://github.com/Dangerboi/kata-plugin/issues/259)).

## [3.3.0] - 2026-12-04

### Changed

#### Contract

- The `todo` tool's description, a delegate's assignment and the `Kata:` lines say the same rules in fewer words: about 12% fewer tokens over a typical session, with every rule the agent needs still in place. Thanks to @salmonumbrella ([#221](https://github.com/Dangerboi/kata-plugin/issues/221)).

## [3.2.0] - 2026-12-04

### Added

#### Plans

- `todo` takes an optional `body`: the automatic parent's body on `init` without `ref`, or the body of a single appended task. It is refused with `init` and `ref`, with an `init` that creates no automatic parent (the plan already has a parent, or every item is a ticket item), with an `append` of several items or of a ticket item, and on any op other than `init` or `append`. While Kata is down (a local plan) `body` is not kept, and the replay uses the default text. Thanks to @salmonumbrella ([#231](https://github.com/Dangerboi/kata-plugin/issues/231)).
- An automatic parent a pi child makes for a session that only delegates lists each child by name in its body; unless a session name titled it, it is titled by the first line of the first child's prompt and retitled once when a second child joins (to the words the two share, else the first with `(2 delegates)`). A parent `todo init` titled, one with plan tasks, and one a person retitled keep their title. Reports stay one full comment each. ([#234](https://github.com/Dangerboi/kata-plugin/issues/234))

### Changed

#### Plans

- Todo-created child issue bodies link the parent issue and title, while retaining the task phase.
- `start` of a second item says which item went back to pending, and that a delegate spawned on an item starts it.
- The `Kata parent <ref>: no tasks.` line for an automatic parent says how to move the plan to another issue. The `todo` tool's `ref` parameter says a ref from an earlier `kata create` or `kata claim` goes there. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- A prompt that names the plan parent by its ref or its quoted title is no longer told it "named no plan item or ticket", and gets no guess: the delegate stays untracked and its report goes on the parent. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).
- The "looks like" guess for an untracked delegate needs two thirds of an item's title words, not half, so a long prompt that shares a couple of words with a short title gets no guess. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).

### Fixed

#### Plans

- A `kata claim` the lead's shell ran that did not bind (piped, chained with `;`, or that timed out or hit a daemon error after Kata may have applied it) is adopted as the plan parent when the first untracked child needs one, if Kata shows the issue open and owned by the session's actor and teammate (it is refused when `KATA_TEAMMATE` is set and the claim carried none), so the child's report lands on it instead of on a second automatic parent. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- A child whose prompt names a blocked plan item or ticket item still takes nothing (the item stays blocked, unclaimed and unstarted), but its report goes on that item's issue, the ticket for a ticket item, instead of the plan parent. A later run of the same child reports on the same issue. Thanks to @salmonumbrella ([#238](https://github.com/Dangerboi/kata-plugin/issues/238)).

## [3.1.0] - 2026-12-03

### Added

#### Status

- `/kata status` shows Kata's error code when the inbox read fails (`read failed: project_not_initialized`). Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).

### Changed

#### Contract

- The `todo` description is shorter: it says `init and done start the next pending plain task.`, and no longer says "never alone", "(one item each)" or that a task is named by its "exact" text; the rule that names the plan's Kata issue is unchanged.
- The text a delegate reads about its issue says the issue is already claimed for it and not to run `kata claim`, so a delegate that follows Kata's own "claim before you work" step is told not to run a `kata claim --if-unowned` that would be refused. Thanks to @salmonumbrella ([#194](https://github.com/Dangerboi/kata-plugin/issues/194)).
- The same text no longer lists `ok` among the `work.attention` values to set, so a delegate stops writing `ok` after it closes. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

#### Plans

- Auto-start runs on `init` and `done` only, and never starts a ticket item: only an explicit `start` claims a ticket. Thanks to @salmonumbrella ([#197](https://github.com/Dangerboi/kata-plugin/issues/197)).
  - `append`, `unblock`, `block`, `drop` and `rm` start nothing; the `todo` description says `init and done start the next pending plain task.`
  - A block that parks a task on its PR no longer names a started task.
- The notice for a `kata claim` that did not become the plan parent is shorter: it says which issue stays the parent and how to work the claimed one (`add an item`), and drops the examples of command shapes. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Delegates

- A child's report is never posted on a closed issue. A resumed child's next run after its issue closed no longer adds a `Report from subagent … (after a follow-up)` comment, where it used to post one; the issue stays closed and the report is not recorded. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- The line that tells the lead a subagent marked a ticket done is shorter: it names the subagent and the ticket, says the ticket stays open, and gives `kata close` with the message and `--test` flags. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).
  - The other evidence flags stay in the `todo` description and in Kata's own refusal.

#### Inbox and attention

- The notice on a tool result that an inbox which had requests is now empty is shorter: `Kata inbox: empty now; the earlier requests need no action.` Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Repository content

- The refusal for a call that puts a Kata ref into the repository reads `Refused: this <tool> call puts <ref> into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.` and no longer mentions `KATA_REF_GUARD`; the setting is unchanged and still shown by `/kata status`. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Status

- `/kata status` words the note on an actor Kata has not reported `(not confirmed by Kata yet)`, in place of the long fallback explanation. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

### Fixed

#### Plans

- A task named `<ref>: <text>`, the way a ticket item is written, is found by its ref and text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
  - A name copied from an earlier result with its ref after it (`<text> (<ref>)`) is found too.
- The refusal for an unknown task lists each task as the plan shows it, `"<text>" (<ref>)`, so the ref is there to copy. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A ticket item's ref is printed once in the plan, not again after its text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A `todo` `init` with `replace: true` that would remove tasks a child holds is refused whole with `init refused: <n> tasks are delegated (<refs>). Wait for them, or append instead.` Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- A task that is completed or abandoned no longer reads `delegated` in the plan. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The line for a drop or removal (`Kata: closed as wontfix. …`) comes before every other line of the result, including the line that says the plan has no open task left. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- `takeover` of a task of a crashed session's automatic parent takes the parent too: it closes with its last task like the session's own, and the result no longer tells the model to close it by hand. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The plan section sent with the next prompt is read from Kata first when a task is open and delegated, so a task a child pi process closed shows as done, not `delegated`. Thanks to @salmonumbrella ([#186](https://github.com/Dangerboi/kata-plugin/issues/186)).
  - A read that fails or runs out sends no plan section, rather than one from memory that may still show the task as delegated.
- A child's `todo` `done`, `drop` or `block` that names its own assigned issue, by ref or by title, is refused with the Kata command that closes it (and the one that flags it for a person). The refusal comes before a looser match, so a sub-task whose title only contains the issue's title never takes the call; a sub-task with exactly that name does. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- A pending plain task a child handed back shows `— handed back by <name>: review its report` in the plan and in the stop reminder, until the lead starts it or another child takes it; a ticket item gets no mark. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Delegates

- A delegate's rollback no longer waits on the hub before it releases the issue: the delegate's keys clear first, and giving the lead's claim its deadline back has its own bounded wait (5 s, longer when `KATA_HTTP_TIMEOUT` is), so a slow spoke does not hold the lead's queue or leave the issue marked as delegated. A re-time that fails is tried again at the next settle. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).

#### Inbox and attention

- The live inbox works in a folder with no `.kata.toml`: it follows the stream and reads the inbox with a project Kata can resolve, so requests arrive there as they do in a Kata workspace. Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).
  - Once a plan exists the reads and the stream name its project, and the stream restarts when the plan appears; before one exists they read every project (`kata inbox --for <address> --all`).
- A request the live inbox delivers as a message is no longer repeated in the next prompt's `<kata_inbox>` section, and its clear needs no notice of its own. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
  - The request leaves the section only once its message is on the session branch at a later prompt; until then it is kept out. One sent while the agent worked that is not on the branch by the next prompt (pi clears its queues on Esc) goes back into the section, and so do the ones still waiting at a session start, a compaction or a `/tree`.
  - `/kata inbox` still lists every request waiting, and after a compaction or a `/tree` the section carries the delivered requests again.
- A request the live inbox streams keeps its qualified ref (`demo#c4fz`) and gets its title from the next inbox read, in place of an empty title. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
- A process that talks to two daemons for one federated project (a spoke and its hub, or a workspace whose `[server]` URL changed) no longer starts the live inbox's stream at the other daemon's event id, which left it silent. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- `kata daemon locate`, which the live inbox uses to tell daemons apart, waits as long as Kata's own `KATA_HTTP_TIMEOUT` when that is longer than its 1.5 s, up to 10 s. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- A child's hand-back notice goes to the lead's session inbox: `KATA_INBOX_USER` when it is `<actor>/<name>`, which the lead's `KATA_PI_PARENT` marker carries to the child as `inbox`. Without one it goes to `<actor>/<teammate>` when the lead has a `KATA_TEAMMATE`, else to the bare actor's personal inbox as before. A session reads its session inbox, not a person's. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Repository content

- A `bash` call running `git commit`, `git merge`, `git tag` or `git notes add` with `-F <file>`, `--file <file>`, `--file=<file>` or `-F<file>` (or `-F -` with stdin redirected from a file, for `git commit`, `git tag` and `git notes add`) is refused when that message file names a Kata ref the session works. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).
  - A relative file is read from the folder the Git command runs in; only a regular file of up to 1 MiB is read, so a device, a pipe, and a missing, unreadable or larger-than-1 MiB file are let through.
  - Text a shell command writes to a file is not checked: a message file the same call writes first with `>`, `>>` or `tee` is not read.
- A heredoc or here-string for another descriptor (`git commit -F - 3<<EOF`) and one given to `git merge -F -` (which names a file called `-`) are no longer refused, since Git does not read them as the message. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).

#### Status

- `/kata status` shows ` (project <name>)` on the workspace row whenever the folder resolves to a project, a bound folder with no plan yet included. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).
- `/kata status` drops the actor's note once a Kata call has returned the actor. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

## [3.0.0] - 2026-12-03

### Added

#### Settings

- `KATA_AGENTSVIEW_LABELS` set to `off`, `0`, `false` or `no` stops the AgentsView session labels (see Delegates); the default is on. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).

#### Plans

- A claim, close, create or lookup the agent makes through Kata's MCP tools counts like the same shell `kata` command: an MCP claim becomes the plan parent and drops its TTL, an MCP close tidies the issue, and an issue it only looked at is a ref the ref guard refuses in the repository. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
  - The tools are `mcp__<server>__kata_claim`, `kata_close`, `kata_create`, `kata_show`, `kata_search`, `kata_list`, `kata_next` and `kata_comment`, on any server name, also nested in Code Mode.
  - A failed call, a delegate's call and a tool whose result is not Kata's change nothing.
- A child's `kata_create` and `kata_comment` MCP calls, direct or nested in Code Mode, carry its teammate (`teammate` is set in the call's input, overwriting another; a look-alike whose listed schema has no `teammate` is left alone); with no child record yet the call is refused as a shell command is. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
  - `kata_claim` and `kata_close` have no teammate field and run as written; a delegate's MCP create is not pinned to the plan's project.
- `todo` `block` with `evidence: ["pr:<url>"]` parks a task on an open PR: the plugin writes `work.pr_url`, sets `work.attention=needs-human` and the message `Waiting on review of <url>` (then the reason), and no longer leaves the `kata meta set` to the agent.
  - At the start of a resumed session, a new process on the same session or a fork, the plugin asks `gh pr view <url> --json state` about each parked task's PR, at most 10 different PRs, in the background without holding the prompt. `/tree` and a new session do not sweep.
  - It closes a task whose PR `gh` reports merged, citing `pr:<url>`, and the lead's next `todo` result says so. A `gh` that is missing, not logged in, offline or slow leaves the task parked, and the next start asks again.
  - A task another session holds, or one a delegate holds, is left alone.
  - A `pr:` that is not one `https` URL, or two of them, refuses the `block` and changes nothing; a `block` without `pr:` is as before.
  - A `done` on a blocked task now also clears its attention.
  - A ticket item parked on a PR writes the PR on its ticket, and its sweep close can close the ticket when it was the last open item. The plugin still adds no `needs-review` label.
- While any task is parked on a PR, auto-start never claims a pending ticket item, whichever `todo` op reaches it; a pending plain task still starts. Thanks to @salmonumbrella ([#197](https://github.com/Dangerboi/kata-plugin/issues/197)).
- A new plan task `todo` makes whose title looks like an open issue outside the plan is still created, and the next `todo` result, a `view` included, names up to three such issues in a `Kata:` line, suggesting a ticket item (`<ref>: <action>`) if it is the same work. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - The plan's own tasks, its parent, the tickets its items name, closed issues, other plans' tasks and automatic parents raise none, and nothing is blocked.
  - Kata's look-alike check used to be switched off for plan tasks.
- Every plan task `todo` makes carries the label `kata-plan`, so `kata ready --unowned --no-label kata-plan` leaves a lead's plan tasks out of the ready queue, where a pending plan task used to be listed as free work.
  - A task an earlier version made gets the label the next time the plugin creates it again. Ticket items (real tickets) and the automatic parent get no `kata-plan` label.
  - The work-a-ready-queue guide uses the flag; a plain `kata ready --unowned` still lists plan tasks.
- `todo` `drop` and `rm` close a task as superseded or duplicate when `evidence` holds `superseded-by:<ref>` or `duplicate-of:<ref>` (a ref or a plan item's text), instead of wontfix. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - A superseded or duplicate task shows as abandoned.
  - A ticket item is refused with these forms: its `drop` or `rm` only comments on the ticket, so the ticket is closed with `kata close`.
- `todo` `done` with `no-change-audit:<rationale>` evidence closes the task as an audit that found nothing to change. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
- The evidence forms the tool names include `external:<where the work was done>`, for work whose result lives outside the repo. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
- A `todo` result says what to do with a plan parent the plugin did not make, in a `Kata:` line after the list. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The first result under a parent nobody owns says it has no owner and that `kata claim <ref>` owns it: the plugin claims only the issues it makes.
  - The result of the call that leaves the plan with no open task says the parent stays open for the agent to close.
  - A `/todo` command's result does not say them: the model's next result does.
- A `todo` `done` refused for missing evidence lists, in a `Kata:` line, the passing test commands and the commits the session's shell ran since the task started, which the model may cite as evidence if they prove the work. Thanks to @salmonumbrella ([#149](https://github.com/Dangerboi/kata-plugin/issues/149)).
  - The test commands are `bun test`, `npm test`, `pytest`, `go test`, `cargo test` and the like; commits are read as `[branch sha]` from git's own output. A refusal with nothing seen reads as before.
- `todo` `done` accepts `docbank:<node-id|/absolute/path>` in `evidence` and cites the Docbank file as an attachment. Thanks to @salmonumbrella ([#172](https://github.com/Dangerboi/kata-plugin/issues/172)).
  - Kata's `close --docbank` refuses the revision guard and idempotency key every close here carries, so the plugin links the file to the closing issue first (the ticket, when the item's done closes it) and closes with `attachment:<id>`.
  - A failed link refuses the `done` with Kata's error code; a close that fails after a link names the attachment, and a retry reuses it.

#### Delegates

- A pi child's issue carries `pi.delegate_session_id`, the id AgentsView lists the child's own session under (`pi:` and its session id). `pi.session_id` stays the lead's. `kata list --meta pi.delegate_session_id=<id>` finds the issue the child worked. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - It stays on the issue after the delegate hands back or closes it, and goes only when an assignment is rolled back.
- With [AgentsView](https://github.com/kenn-io/agentsview) on `PATH`, sessions carry the issues they work as a `kata` label (`agentsview session label <id> kata=<project>#<id>`), so `agentsview session list --label kata=<project>#<id>` finds the sessions that worked an issue. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - A pi child's own session (`pi:<its session id>`) is labelled with its issue at its first tool use; a delegate that ran no tool, or holds no issue, is not.
  - The lead's session (`pi:<id>`) is labelled with its plan parent, and with the issues it closes itself: `todo done` of a ticket item or a `kata close` in its `bash` tool. Plan tasks, delegates' closes and the plugin's own closes at settlement are not labelled.
  - The label runs in the background with a 5 s limit and never delays a tool result, a prompt or a turn end; a run that fails or is killed is asked for again, only a succeeded one is kept (at most 64 per session in the process), and a missing `agentsview` is tried once per process.
- A child whose task text names a comment (`c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`) is told to answer it with `kata comment <its issue> --confirm|--refute <handle> --body-stdin` (or `--supersede`) instead of a plain comment, so Kata links the reply and sends the verdict notice.
  - A bare `c:<suffix>` is to be qualified with its issue. Children whose text names none get nothing extra.

#### Status

- `/kata status` adds a note to the inbox line when the address is `<actor>/<name>` and `KATA_TEAMMATE` is unset or differs from `<name>`: Kata sends replies to a comment's `<actor>/<teammate>`, so the lead needs `KATA_TEAMMATE=<name>` to receive them.
- `/kata status` has a `versions` row with the plugin's, Kata's (as `<version> (below <minimum>)` or `unproven` when its check fails) and pi's versions, and the reply ends with `More: kata doctor`. Under Kata's native adapter the contract and inbox lines read `kata agent-hook status pi --json` and show `kata hook (user)` or `kata hook (project)` (a project-scope install) as Kata reports it, else `kata adapter (loaded)`. Where Kata's adapter does not cover the folder, the plugin supplies the contract and inbox and shows no hook line. Thanks to @salmonumbrella ([#163](https://github.com/Dangerboi/kata-plugin/issues/163)).

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.24.0, the release every plugin was tested with. Upgrade Kata to 0.24.0 or later; an older Kata now gets the upgrade message (`unsupported_version`). The install guide holds one table of the host and Kata versions.

#### Settings

- **Breaking:** Close transcripts follow Kata's `[close.transcript]` config instead of being forced on. Thanks to @salmonumbrella ([#156](https://github.com/Dangerboi/kata-plugin/issues/156)).
  - The plugin no longer sets `KATA_CLOSE_TRANSCRIPT_ENABLED=true`, so `enabled = false` in Kata's config, global or per project, stops it recording a session on a close.
  - It still passes the session's agent and id, and passes `KATA_CLOSE_TRANSCRIPT_ENABLED` on only when the environment that launches pi sets it.
  - Users who never configured transcripts stop getting them: set `enabled = "auto"` under `[close.transcript]` in Kata's config to keep them ([Record agent sessions on closes](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/record-session-transcripts.md)).

#### Contract

- A child pi process no longer gets the contract section: its `kata_binding` section has the issue, the comment command and the close command, and Kata's own hook gives a subagent no contract. Thanks to @salmonumbrella ([#152](https://github.com/Dangerboi/kata-plugin/issues/152)).

#### Plans

- After a `todo` `block`, the result says which task auto-start began (`Started "<task>" next.`). Thanks to @salmonumbrella ([#197](https://github.com/Dangerboi/kata-plugin/issues/197)).
- `todo` `done` with a message under 40 characters keeps the message and gains the evidence (`; verified by <evidence>`) and the task title, instead of being refused.
  - The text Kata receives must still reach 40 characters; a blank message or missing evidence is still refused.
  - This applies to a ticket item's note and close, a retried close and a local plan replayed after an outage.
- Plan tasks and the automatic plan parent take Kata's default priority (`[create].default_priority`) instead of none, so `kata next` ranks them with the user's other tickets. A `[create]` section Kata rejects now fails the create and `todo` reports Kata's message, where it used to pass unnoticed.
  - Plan tasks made by an earlier version stay unprioritized; replaying them still finds the same issue.
- A `todo` plan marks a task delegated to a subagent with its name (`— delegated to <name>`), a ticket item its subagent holds included. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The end-of-turn reminder lists only tasks the lead can act on, and is not sent when every open task is delegated or held by another session. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The `kata_todo` section is not handed to pi again for a plan the model's own `todo` call just returned, so pi adds no plan message for it. A plan changed some other way (a delegate, Kata) and the plan after a compaction are handed over as before. Thanks to @salmonumbrella ([#151](https://github.com/Dangerboi/kata-plugin/issues/151)).
- A plain `/todo` shows the plan through `ctx.ui.notify`, so the model no longer receives it; a refused or failed `/todo` answers the same way. Thanks to @salmonumbrella ([#151](https://github.com/Dangerboi/kata-plugin/issues/151)).
  - A `/todo` that changes the plan still sends its message, and that message counts as delivery of the plan section, so the next prompt does not repeat it.
- The `todo` tool's description is about 295 words, down from about 870: it is sent with every request, so it keeps task identity, evidence, blocking, ticket items and delegate assignments. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The rarer rules (`replace: true`, `takeover: true`, the claims the plugin holds, hand-backs, the local plan) are said by the refusal or result line a call meets, and are in the reference.
  - For a plan item the description rules out the manual `kata create`, `kata claim` and `kata close` of the Kata contract, and points at the contract for the rest of Kata.
- A close Kata's sibling throttle refused is retried with `--dry` first, so a refused retry writes no `close.throttled` event, and the plugin sends the real close only when the dry run passes. Thanks to @salmonumbrella ([#168](https://github.com/Dangerboi/kata-plugin/issues/168)).
  - The wait before each retry starts at 60 seconds, doubles after every refusal up to 15 minutes, and survives a restart; a close due sooner is not held up by a longer wait.
  - A drain stops retrying a parent's other tasks after the first refusal under that parent.
  - This covers task closes, held ticket closes and the automatic parent's close.
  - The `todo` result says the close is deferred under Kata's sibling throttle and the plugin retries until the throttle window clears, instead of naming 60 seconds.
- A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, written when `todo` creates it, so `kata ready` and `kata next` no longer list the second phase's tasks as ready beside the first's. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - A one-phase plan, a ticket item and a task appended to the first phase get no links; `rm` frees a task's dependants even when Kata defers its close.

#### Delegates

- A `todo` view carries the one-time look-alike line a pi lead can be owed and counts it as told; the next result does not repeat it, and the user's `/todo` uses up none. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).
  - A pi lead keeps no delegate records, so it gets no finding, untracked or verdict line.
- A bound delegate's assignment states the `kata` command prefix once, then the comment, close and leave-open rules, and names the evidence kinds, says not to change the actor (no `--as` or `KATA_AUTHOR`) and how to set attention. Thanks to @salmonumbrella ([#164](https://github.com/Dangerboi/kata-plugin/issues/164)).
  - It is held in the delegate's context for its whole run. The open-PR rule is a short clause that names the `work.pr_url` command.
- A child's follow-up report, and the note that it exited without closing its issue, are posted as replies to its earlier report, so `kata show --thread` reads them as one conversation. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Kata refusing a reply (its target is gone, an equal reply is already there, the issue is closed) posts the same text as a plain comment; an outage is retried as before.

#### Inbox and attention

- A reply notice says who confirmed, refuted or superseded which of the session's comments, or replied to it, in the steered message and in the `<kata_inbox>` row. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - It reads `fleet/verifier-1 refuted your comment c:qnb1mp on demo#xvfk (reply cq8s:52q392 on demo#cq8s)`, then `Read it: kata show demo#xvfk --thread c:qnb1mp`.
  - The plugin reads the notice's issue once to find the comment; a failed read keeps the old text and adds `Read it: kata show <issue> --thread <reply uid>`.
  - Handles are Kata's own, six characters or longer: Kata lengthens a comment's suffix until it is unique in the project. The notice prints the handle `kata show` gives the comment it reads.
  - The sender's teammate shows in the notice's header.

### Removed

#### Delegates

- The plugin no longer makes an issue for a pi child run that has no plan item or ticket: the closed `<namespace>.mission` issue it made as `done` with `external:subagent-run` evidence. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - Sessions saved by an earlier version keep theirs, and the plugin still reads them.

### Fixed

#### Plans

- A `/fork` into a new pi instance, from a session whose automatic parent is already closed, leaves that parent closed and starts a new automatic parent, as a resume does, instead of binding the closed one.
- An automatic parent whose children include one closed as duplicate or superseded, or as an audit that found nothing to change, closes. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Duplicate and superseded children count as closed without proof, like wontfix ones, and the parent no longer carries their evidence kinds, which Kata rejects under `done`.
  - A parent whose children are all audits closes as an audit, with their reviewed paths.
- An automatic parent carries a child's attachment evidence into its own close instead of staying open for review. Thanks to @salmonumbrella ([#170](https://github.com/Dangerboi/kata-plugin/issues/170)).
  - It copies the child's recorded attachment to the parent and cites it; for a child in another project it cites the attachment by child issue, id and name.
- An automatic parent whose only closed children are tasks closed without proof and legacy mission issues closes as `wontfix` at the session end, with a message that it held no proven work, not as `done`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - A legacy mission issue is one an earlier version made for an untracked run; an open one is closed as `wontfix`.

#### Delegates

- A delegate that plans under its own issue with `todo` and finishes the plan is told in the result that the issue stays open and that it closes it itself, unless its lead told it to leave the issue open; the plan tool never closes it, and the delegate used to finish with the issue open and no word of it.
- A pi child's `kata` call keeps the plan's `--workspace` and `--project` only when it targets the plan. Thanks to @salmonumbrella ([#169](https://github.com/Dangerboi/kata-plugin/issues/169)).
  - `kata init` and `kata doctor`, a call with `--daemon` or a `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` assignment, and a call run in a folder whose `.kata.toml` names another project are left as written, so a delegate's `kata init` in a scratch repository no longer binds the lead's workspace.
  - A folder is told by the call's `cd` and `--workspace`; a leading `~` is the home folder.
  - A call after a `kata init` in the same command and folder is left as written too.
  - A delegate bound to a ticket of another project keeps the pin in the lead's workspace.
  - `--teammate` is still added to every call.
- A pi child that runs without a plan item or ticket has its report posted as a comment on the plan parent, headed `Report from subagent <name>`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - The plugin makes no completion claim for a run it cannot vouch for.
  - A plan with no parent still gets its automatic parent for the comment, which closes as `wontfix` at the session end if no plan task was added under it.

#### Inbox and attention

- The live inbox asks for the session's actor again with each read and each event, instead of keeping the first answer for the whole session. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).
  - A daemon that takes the actor from the token no longer makes the session drop every request once a plan exists.
- `/kata status` marks the actor as the local fallback (`KATA_AUTHOR`, `USER` or git) when no plan exists yet, because Kata has not reported it. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).

## [2.1.1] - 2026-12-01

### Fixed

#### Delegates

- A delegate's first prompt waits up to 24 s (was 15 s) for its Kata issue.
  - A pi child makes its own assignment, one Kata call after another in its own process, so a large batch matters less than on omp. pi puts no time budget on the hook, so 24 s is this plugin's own bound, shared with omp.
  - A child whose assignment takes longer starts without its issue and runs untracked.
- A delegate whose task text says "leave the Kata issues open" (plural) is handed back quietly, as with "leave the Kata issue open", instead of getting the full hand-back with `needs-human` and `needs-review`. A refusal such as "do not leave the Kata issues open" still wins.

## [2.1.0] - 2026-12-01

### Changed

#### Plans

- A `kata claim` makes its issue the plan parent only of the session's first plan, so a claim made once the plan has had a task or ticket item no longer replaces the parent and strands the plan's tasks under the old one.
  - The plan keeps its parent, whether an `init` `ref`, `KATA_REF`, an earlier claim or the one the plugin made for the session, and the claimed issue is still kept for the session: its claim expiry is dropped.
  - A parent the plugin made when a `pi` child was launched, with no plan under it, is still replaced by a claim made before the first plan.
  - Removing every task does not reopen the plan to a claim.
  - A plan that holds no ticket items starts over when its parent was deleted or the session started on a closed automatic parent, and is open to a claim again from the plugin's next read of the plan.

#### Delegates

- The mission issue of an untracked pi delegate (child pi process) closes as `done`, not `audit-no-change`.
  - The evidence is `external:subagent-run`, and the message says the mission records the delegate's run and that any change it made is the lead's to verify, so one close is true of research and implementation runs alike.
  - An automatic parent whose children are only missions closes the same way.

### Fixed

#### Plans

- The shell reader reads `$$'…'` as the process id followed by an ordinary quote, so a claim, a delegate's (child pi process) `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader leaves redirections (`>log`, `2>/dev/null`, `> log`, `{fd}>file`, `0<<<word`, `< <(cmd)`) and their targets out of a `kata` or `git` call's arguments wherever they sit, and keeps an empty argument written next to one (`''>log`), so a claim, a delegate's (child pi process) `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader reads `$'…'` and `$"…"` words as the text the shell makes of them (`\n`, `\t`, `\xHH`), so a `cd` into such a folder, a delegate's (child pi process) `--as` refusal and the ref guard's `git commit` message check act on what the command runs.
- An issue the plugin worked that is closed outside the mirror (a person, a delegate, your `kata close`) and that is still yours (its owner and teammate unchanged) ends with `todo.status` set from its close reason (pi finds your `kata close` in the lead's shell at once; the `todo` call or the end of a turn finds the rest; the ticket of an item that is no longer open is read once more and then at the next session start).
- An `append` or `init` made only of ticket items no longer reopens the plan's closed automatic parent.
  - The parent's audit no longer closes it again right after.
  - An item that creates a plan task still reopens it.
- A session that starts on a closed automatic parent (a resume, a restart or a reload) no longer puts new work under it.
  - The next plan task, a `pi` launch or a pi child's mission starts a new automatic parent, and the closed one stays closed as you left it.
  - `append` after a resume starts the new parent as `init` does, where it used to put the item under the closed parent and reopen it.
  - A fork still shares its source's parent, and a plan task in it reopens the parent.

#### Delegates

- The mission issue of an untracked pi delegate (child pi process) is titled from the first line of its task that says something.
  - Fenced code blocks, lines of only markdown markers, table rows written with a pipe at each end, `<tag>` lines, one- or two-word headings, emphasised or colon-ended labels of one or two words (`# Target`, `**Context:**`), lines that hold only pointers (a token with a slash or backslash, a URL or a Kata ref, or a label such as `Brief:`, `Checkout:` or `Ticket:`) and the delegate's name are skipped.
  - A heading with content (`# Fix the crash`) gives its text; a list marker and emphasis that wraps the whole line are dropped, and the text after pointers that end a sentence or clause is the title.
  - A long title is cut on a word boundary when one is near the limit.
- A delegate (a child pi process) whose task text says "leave the Kata issue open" and that exits normally with its issue open is handed back quietly: its report comment stays, and the issue gets no `needs-human`, no `needs-review` label and no request to the lead.
  - The request survives a resume of the lead. A delegate that failed or was aborted still gets the full hand-back, and so does one whose text refuses the phrase, that is a negation directly before it such as "do not leave the Kata issue open" (a refusal wins over a request). A later run keeps the request unless its new text says the phrase or refuses it.
- A closed issue a delegate left marked, with no unfinished delegate of the session holding it, is returned to the lead at the next plan read.

#### Inbox and attention

- A `needs-human` or `stuck` flag the plugin wrote on an issue that is then closed outside the mirror and is still yours (a hand-back's, or a blocked item's) is set back to `ok` without its message, and the hand-back's request to the lead is cleared.

#### Repository content

- The ref guard lets writes and edits inside a `.git/` directory below the folder the session works in through, a nested repository's included, since git never commits anything there.

## [2.0.0] - 2026-11-29

### Added

#### Inbox and attention

- `KATA_CONTRACT_SOURCE` names a file whose text replaces the Kata contract. Thanks to @salmonumbrella ([#101](https://github.com/Dangerboi/kata-plugin/pull/101)).
  - A relative path is read from the session folder and must stay inside it, and a path starting with `~/` from the home folder; use an absolute path otherwise.
  - A file that does not exist gets one warning and the built-in contract. In a folder with a `.kata.toml`, a file Kata refuses (a folder, an unreadable or non-UTF-8 file) gets one warning naming the file and Kata's reason; without one it gets none.
  - The session keeps the contract it first gets: start a new session after editing the file or correcting its path.
  - No effect where Kata's native pi adapter covers the folder.
- An interactive or RPC main session gets each new inbox request from its own actor as it arrives, even while idle or mid-run, as on omp. Thanks to @salmonumbrella ([#103](https://github.com/Dangerboi/kata-plugin/pull/103), [#112](https://github.com/Dangerboi/kata-plugin/pull/112)).
  - It shows nothing until its first read of the pending requests succeeds, retrying a malformed first read, so requests that existed at session start are not missed.
  - It is on by default: a request that reaches an idle session starts a turn that can run tools with nobody watching.
  - Set `KATA_PI_LIVE_INBOX` to `0`, `false`, `off` or `no` to turn it off and read the inbox before each prompt instead; `1`, `true`, `on` and `yes` turn it on. Case and surrounding spaces are ignored, and a value the plugin cannot read leaves it on.
  - Print and JSON runs (`pi -p`), delegates (child pi processes) and sessions under Kata's native pi adapter still read the inbox before each prompt or leave it to Kata.
  - A child pi process that falls back to main mode, because Kata does not answer from the lead's workspace, reads no inbox at all, also after a session switch.
- `/kata inbox` shows the trusted inbox as the next prompt would carry it, as a reply only the person sees. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - It delivers nothing and changes no prompt. It answers in the main session only, in interactive and RPC sessions; print and JSON runs (`pi -p`) show nothing.

#### Display

- `/kata status` shows this session's Kata state as a reply only the person sees: workspace, actor, teammate, inbox address, refs, contract and settings. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - The workspace line says Kata is unavailable when a call made at that moment fails. The contract line gives the reason when its fetch failed, and the custom source when one is set.
  - It also shows trusted and foreign request counts and the settings that change behaviour, the contract source among them.
  - Another word prints the usage line. It answers in the main session only, in interactive and RPC sessions (print and JSON runs show nothing), and draws nothing between commands.
  - While Kata's native pi adapter supplies the contract and the inbox, it says so instead of showing this plugin's counts.

### Changed

#### Requirements

- **Breaking:** the plugin requires pi 1.2.0 or later; its peer dependency on `@earendil-works/pi-coding-agent` is now `>=1.2.0` instead of any version. Thanks to @salmonumbrella ([#103](https://github.com/Dangerboi/kata-plugin/pull/103)).
  - The live inbox, on by default, starts runs with `pi.sendMessage(…, { triggerTurn: true })`, and only pi 1.2 gives those runs Kata's prompt sections.
  - Upgrade pi, or set `KATA_PI_LIVE_INBOX=0` to keep reading the inbox before each prompt on an older pi; a package manager warns about the peer either way.
- Tested with Kata 0.24.0. The minimum stays 0.23.0.
  - Kata 0.24.0 upgrades its SQLite schemas 51 through 55 in place, and older binaries cannot open schema 54. Back up `~/.kata` first if you may need to go back to an older Kata.
  - A 0.23 `kata` refuses a 0.24 daemon. Remove stale `kata` binaries from your `PATH`, and update a `KATA_PI_EXECUTABLE` (or `KATA_OMP_EXECUTABLE`) that points at an old copy.
  - Restart the Kata daemon after upgrading.

#### Plans

- The `todo` tool's description, the `evidence` parameter, the refusal for a `done` without proof and a delegate's assignment say `pr:<url>` is evidence only for a merged PR.
  - For an open PR the agent keeps the task open (or blocks it) and runs `kata meta set <ref> work.pr_url <url>` itself; the bookkeeping rule no longer reads as forbidding that write.
- The `todo` tool's description says which claims the plugin holds.
  - The plugin drops the TTL of a ticket when its item starts and of the plan parent when it adopts it, if the session holds it. A `kata claim` the agent runs on either drops it again.
  - A parent named through an init `ref` or `KATA_REF` that nobody owns stays unowned until the agent runs `kata claim <ref>`, which also recovers a parent whose claim expired.

#### Delegates

- The `todo` tool's description tells the lead to delegate by putting the work in the plan, not by creating child issues itself (`kata create`) for delegates to claim. Thanks to @salmonumbrella ([#105](https://github.com/Dangerboi/kata-plugin/pull/105)).
  - It says the plugin claims and assigns the issue and a delegate never runs `kata claim`.
- A delegate's prompt tells it to write its closing report as a quoted heredoc (`kata comment <ref> --body-stdin <<'EOF'`), so an apostrophe, backtick or `$` in the text stays literal in the comment.

#### Inbox and attention

- Sessions that read their inbox before each prompt also check it on tool results while they work, so a request sent mid-run arrives on a later tool result. Thanks to @salmonumbrella ([#102](https://github.com/Dangerboi/kata-plugin/pull/102)).
  - This covers delegates (child pi processes), print and JSON runs, and an interactive or RPC main session with `KATA_PI_LIVE_INBOX` off.
  - A child that fell back to main mode is not checked: its tool results carry no block.
  - A new or changed inbox is appended to the first tool result after the read has answered as a `<kata_inbox>` text part, under the same own-actor filter and escaping as the prompt's section, and the result keeps its `structuredContent`.
  - A request already shown is not repeated, and an inbox that clears is announced once.
  - At most one `kata inbox` read every 15 seconds, set with `KATA_INBOX_POLL_SECONDS` (`0` for every result). The read never holds up the result; a failed read sends nothing.
  - A main session whose live follower runs is never checked: it gets each request from the stream. Nested script calls carry no block. Under Kata's native pi adapter, which delivers the inbox itself, tool results carry no block.

#### Repository content

- The ref guard knows more refs. A `<project>#<id>` of the workspace project (from a version 1 `.kata.toml` as `kata init` writes it, else the plan parent's) counts before any of its issues is known. Thanks to @salmonumbrella ([#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
  - Each `kata` command in a lead's `bash` call teaches, before it runs, every argument that is a whole qualified ref, the bare id it takes as an issue and the project it runs under, so `kata comment q7x2 -m done && git commit -am "fix q7x2"` is refused.
  - A `kata show`, `create`, `next` or `claim` the lead runs alone teaches only the issue it prints as a ref.
  - Every other ref in its output (linked issues, children, the parent, refs in the text) and every ref `kata list` or `kata search` prints teaches only its project, so such a bare id stays an ordinary word.
  - A failed command and the output of a chained command teach nothing.

### Fixed

#### Plans

- A session's automatic parent whose automatic-parent mark was never written (Kata failed or the session stopped before it landed) is closed from its children's evidence once the work settles, as it already counts as the session's parent when the session starts again; it no longer stays open.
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
  - The plugin removes the TTL when it adopts the plan parent (`kata claim`, `KATA_REF` or an init ref), starts an item on a ticket, or assigns a delegate to an issue the lead already owns. An issue without a TTL gets no extra write.
  - The plugin leaves a claim due within 15 s to lapse, so the `assign` that drops the TTL has time to land. That holds while the daemon clock is no more than 15 s ahead of the host.
  - A parent left to lapse is recovered by the agent's own `kata claim` of it.
  - Before it drops a TTL, the plugin reads the issue again and leaves the claim alone if someone else now owns the issue.
  - If it is dropping the TTL to change an item's status or to assign a delegate, it also writes nothing to that issue when its status or metadata changed since it read the issue for that step.
  - A change that lands after that last read is caught only after the plugin's own write, and that step stops there.
  - When a delegate exits having done nothing, its rollback gives the lead's claim the time left to its old deadline, at least 1 minute and at most 24 hours, if the lead still owns the issue and the claim is untimed.
  - A renewal made during the delegate's run, or while it was being assigned, becomes that deadline.
  - A `kata claim --ttl` the agent runs on the plan parent (the `KATA_REF` one too) or on a ticket in the plan loses its TTL again.
  - A claim the sweep already took back leaves the issue `needs-human` with "claim expired without hand-off". When the plugin claims it again or the agent runs `kata claim` on it, it sets `ok` and removes that message, as Kata's own attention start does.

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
- A `kata` call inside a command substitution in a double-quoted string, such as `echo "$t: $(kata show $t)"` or `REF="$(kata create …)"`, is read like one outside quotes: a child pi process's call there gets its teammate, and `--as` or an identity assignment there is refused.
- A `kata` command behind `nohup`, `exec`, `timeout`, `env`, `command` or `time` (with their common options) is handled like a bare one. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
  - A child pi's command gets its `--teammate`, `--workspace` and `--project` and refuses `--as`, and a claim is recorded.
- A child pi process's `bash` call is refused when it assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER`, because the plugin sets a delegate's identity. Thanks to @salmonumbrella ([#98](https://github.com/Dangerboi/kata-plugin/issues/98)).
  - Refused: a `kata` command that assigns one as a prefix (also behind `env`), and a call that sets one in a way that outlives it (a bare assignment, `export`, `declare`, `typeset`, `readonly`, `local`).
  - `env -u` and a prefix on another command are allowed.

#### Inbox and attention

- A failed Kata contract fetch is no longer silent. Thanks to @salmonumbrella ([#107](https://github.com/Dangerboi/kata-plugin/pull/107)).
  - Until a fetch succeeds, `<kata_contract>` names the reason and tells the model to run `kata quickstart --format contract` (with the configured Kata executable in place of `kata`), and the main session shows one warning with the reason, once per session. Each prompt retries the fetch.
  - A folder without a `.kata.toml` (empty contract), an incompatible Kata and an unreachable or timed-out Kata stay quiet, as before, and so does a custom source Kata refuses in a folder without a `.kata.toml`. Under Kata's native pi adapter, which inserts the contract itself, nothing changes.
  - When `KATA_CONTRACT_SOURCE` is set, the warning names the source and Kata's reason, and the section tells the model to read that source instead of running `kata quickstart --format contract`.
  - The contract fetch now waits up to 10 seconds instead of 1, so a slow Kata still delivers one in the background; the main prompt still waits 250 ms, and a delegate's prompt up to 1 second, on the contract.

#### Repository content

- The ref guard also reads more `git` messages, so a Kata ref the session works is refused there too. Thanks to @salmonumbrella ([#104](https://github.com/Dangerboi/kata-plugin/pull/104)).
  - It reads `git commit` and `git tag` `--trailer` values, the messages of `git merge`, `git tag` and `git notes add` or `append`, and a heredoc or here-string message read with `-F -`, `-F /dev/stdin` or `--file=/dev/stdin`.
- The ref guard also checks a `bash` `git commit` behind `nohup`, `exec`, `timeout`, `env`, `command` or `time`. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
- `KATA_REF_GUARD` turns the ref guard off when it is `false` or `no`, as it does for `off` and `0`; before, those two values left the guard on.

## [1.13.0] - 2026-11-26

### Added

#### Repository content

- A `write`, `edit` or `bash` `git commit` call that adds a Kata ref the session works to a file under the project folder or to a commit message is refused, and the reason tells the model to describe the behaviour instead. Kata refs only resolve in the local tracker.
  - Set `KATA_REF_GUARD=off` (or `0`) to turn it off.

### Changed

#### Inbox and attention

- A child's assignment or `<kata_binding>` note names its inbox address, `<actor>/<teammate>`, when `KATA_INBOX_USER` is a session address.

### Fixed

#### Requirements

- The plugin works with pi 1.2 and later, whose `before_agent_start` also fires for runs that start from a custom message.

#### Delegates

- A child pi whose first run starts from a custom message joins the plan item that message's text names.

#### Inbox and attention

- A request's text can no longer close the `<kata_inbox>` section or open a tag: `&`, `<` and `>` are written as `&amp;`, `&lt;` and `&gt;` in the section, when the plugin reads the inbox (not under Kata's native pi adapter, which inserts it).

## [1.12.2] - 2026-11-23

### Fixed

#### Plans

- Restarting a closed task you own with `todo` reopens it, instead of failing with "no longer owned" when Kata cleared the owner on close.

## [1.12.1] - 2026-11-18

### Fixed

#### Plans

- A plan item named as the plan view lists it, `<content> (<ticket or ref>)`, is that item for every op.
  - `init` and `append` drop that suffix, and a ticket item's own ref repeated after its action, so an item copied from the view keeps its content and shows its ticket once.
  - The stop reminder lists open items the same way, followed by their status.

#### Inbox and attention

- A request sent while an earlier inbox read was still answering shows in that turn's `<kata_inbox>` section, not only on the next turn.

## [1.12.0] - 2026-11-16

### Changed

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
- `view` retries a held ticket close in a plan of ticket items alone, as every other op does.
- An automatic parent's title made from a long message or session name is cut to 120 characters.

#### Delegates

- A child resumed after its run ended posts its next report on its issue or mission instead of dropping it.
- A delegate whose assignment failed on an issue another teammate owns no longer comments on, labels or notifies that issue when it exits.
- A mission whose close Kata throttled is saved at once, so a lead that ends or is killed before the retry still closes it when resumed.
- A delegate that starts without a checked `task` call follows the same rules as the check.
  - A spawn that names a blocked ticket item runs untracked, as one naming a blocked plan task does.
  - One that names a ticket it cannot take (closed, or another teammate's) is untracked and leaves a mission, instead of failing with its report lost.
  - A ticket Kata could not be read for is no such refusal: the assignment is retried on the delegate's next use, and a delegate that exits before it was decided leaves its report as a mission.
- A delegate's `kata close` in the shell carries `KATA_CLOSE_TRANSCRIPT_ENABLED` with its transcript pair.

#### Inbox and attention

- Once a plan has a parent, the session inbox trusts Kata's effective actor rather than the author setting read before the plan was bound.

#### Development

- `bun run test` no longer fails its default-store check when a real session writes to `~/.kata` during the run with text that names a test fixture, such as a sub-agent task mentioning "fixture". The check counts only events from test actors or in test projects, and its lists gain the test actors and projects they were missing.
- A pull request fails when a vendored copy in any plugin folder, `plugins/opencode` included, is stale or missing. CI checks the committed copies before the tests instead of regenerating them.

## [1.11.0] - 2026-11-15

### Added

#### Plans

- An automatic parent whose only children besides retired tasks are missions closes as `audit-no-change` instead of staying open for review.
  - A mission adds no evidence to a parent that closes as done, so it never leaves that parent `needs-review`.
  - A mission left open because the plugin could not close it (a pi child's close was throttled or cut off by its shutdown budget, a kill) is closed by the parent's audit once nothing else under the parent is open.

#### Delegates

- An untracked delegate (an omp `task` subagent, a pi child or an OpenCode subagent whose task names no plan item or ticket) that exits with a report leaves a mission: a closed child issue of the plan parent with its task, its agent and its report.
  - The plugin makes and closes the mission itself, as `audit-no-change`, so a delegate without `bash` such as omp's `scout` gets one too. Any change the run made is the lead's to verify.
  - With no plan parent, the plugin creates the automatic parent for it; it never creates one beside an explicit parent.
- A child whose task names two or more tickets or plan items gets its report posted on each of them, and none is closed.
  - A child refused because its task is already delegated or held still records nothing.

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

## [1.10.0] - 2026-11-13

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

## [1.9.2] - 2026-11-10

### Fixed

#### Requirements

- Both omp and Pi now check for Kata >=0.23.0 before using the CLI and show an upgrade error for older or unrecognized versions. Missing executables and unreachable Kata still use the local plan fallback. Thanks to @salmonumbrella ([#37](https://github.com/Dangerboi/kata-plugin/pull/37)).

#### Development

- Pull requests run the full test suite, the typecheck and the vendored-copy drift check against the public Kata 0.23.0 release (`.github/workflows/compatibility.yml`). Thanks to @salmonumbrella ([#37](https://github.com/Dangerboi/kata-plugin/pull/37)).
- Pull requests that touch the plugins also run a smoke test against real omp 18.18.1 and 18.18.6 (`.github/workflows/omp-attention.yml`): an omp lead and a Pi lead each start a native Pi from their bash tool, and the lead's attention must not change. Thanks to @salmonumbrella ([#38](https://github.com/Dangerboi/kata-plugin/pull/38)).

## [1.9.1] - 2026-11-10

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

## [1.9.0] - 2026-11-09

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

## [1.8.0] - 2026-11-09

### Added

#### Plans

- `todo done` on a plan task also comments its message and evidence on the issue, so the work shows in the issue's comments and not only as its close reason.

#### Delegates

- Each delegate bound to an issue (an omp subagent or a child pi) is told to comment what it did, how it verified it and what remains before it finishes, closed or not.
  - An issue several delegates worked has one comment per delegate, beside the plugin's own hand-back note.
- A delegate that exits without commenting gets its final report posted on its issue for it, under its own teammate: its last assistant text, or what it yielded, cut at 4000 characters.

### Changed

#### Delegates

- A child pi is named by its `--name`, else by the task or ticket it works, else by the end of its session id, instead of by its session UUID.
  - Its teammate follows (`wordcounter-0c2d7b` instead of `pi-01a1bfd6-…`), and so do its instructions, report heading, hand-back comment, notify message and attention message.
  - A child resumed from an earlier version keeps its old teammate.

#### Development

- Pushing a release tag publishes the pi package from GitHub Actions through npm trusted publishing, so a release no longer needs an npm login or a one-time code; see [development](docs/development.md#releases).

## [1.7.2] - 2026-11-08

### Fixed

#### Display

- The `#` ticket menu lists each ticket once after `/new` or `/resume`.
  - omp keeps every autocomplete provider for the life of the process, and each session switch added another, so every switch repeated each ticket one more time. Now only the newest one offers tickets.

## [1.7.1] - 2026-11-08

### Changed

#### Install and update

- The npm package is `@dangerboi/kata-pi`; install it with `pi install npm:@dangerboi/kata-pi`.
  - npm refused the name `kata-pi` as too close to an existing package, so 1.7.0 never reached npm.

## [1.7.0] - 2026-11-08

### Added

#### Install and update

- The pi package is ready for npm and the [Pi package gallery](https://pi.dev/packages).
  - The package carries the license and this changelog, so pi shows the new entries after an update.
  - Its manifest points the gallery at a preview image and a short silent video in `docs/media/`.

### Changed

#### Install and update

- Release headings follow Keep a Changelog, `## [1.6.1] - 2026-11-08`, with the plugin versions on the line below. pi still reads the version from the heading.

#### Plans

- The `todo` tool description says the tool does the Kata bookkeeping for its tasks and ticket items: it claims them, keeps their `work.attention` and closes them.
  - It tells the model not to run `kata claim`, `kata meta set … work.attention` or `kata close` for them, and not to plan that bookkeeping as items. Kata's agent contract asks agents to claim and set attention, so models did both by hand.

#### Delegates

- The `todo` tool description tells the lead that a delegate bound to a plan item or ticket closes that issue itself once its work is verified, so the item shows done without the lead's `done`.
  - Leads used to report the delegate's close as unexpected.

#### Development

- Releases add an `npm publish` from `plugins/pi`; see [development](docs/development.md#releases).

### Fixed

#### Display

- The `#` ticket menu shows the whole title and lists Kata tickets first.
  - A row shows the qualified ref, which accepting inserts, with the title beside it. Both hosts cut the first column at 32 characters, so titles used to stop mid-word.
  - On omp, prompt actions such as "Copy whole prompt" came first, so Tab copied the prompt instead of inserting the ticket.

## [1.6.1] - 2026-11-08

### Fixed

#### Delegates

- A delegate whose issue was deleted while it ran is let go instead of retried at every cleanup pass (omp and pi).

## [1.6.0] - 2026-11-08

### Added

#### Development

- Every test runner and `smoke:omp` refuse to start while a vendored copy in `plugins/*` differs from `core/`; run `bun run build:plugins` after a `core/` edit.

### Changed

#### Install and update

- Each plugin folder gains `model.ts`, `kata-cli.ts`, `shell.ts` and `autocomplete.ts`; copy the folder whole when installing by hand.
  - The shared core is split by job, and the oh-my-pi adapter's source lives in `plugins/oh-my-pi/kata.ts` instead of a generated copy of a root file.

#### Plans

- Both hosts show the same `todo` parameter descriptions.
- A task completed while Kata was unreachable replays blocked unless its message has 40 characters after runs of whitespace are collapsed, the same rule `done` applies.

#### Inbox and attention

- **Breaking:** The plugin no longer pre-fills Kata's native attention record or clears `KATA_REF` in the main session. If you have not run `kata agent-hook install pi --attention` since upgrading Kata to 0.21 or later, run it and restart pi. Thanks to @salmonumbrella ([#15](https://github.com/Dangerboi/kata-plugin/pull/15)).
  - Kata 0.21's pi hook keeps child sessions off the lead's attention itself. A hook generated by an older Kata lacks that guard, so a pi child that does not load this plugin takes over the lead's attention and marks the lead's issue `needs-human` when it quits.
  - Commands the main session's `bash` tool starts now inherit its `KATA_REF`. A child that loads the plugin still drops the inherited `KATA_REF` and works its own issue.

### Fixed

#### Delegates

- Large delegations on a busy machine keep their issues.
  - A delegate's first prompt waits up to 15 s (was 3 s) for its Kata issue, and stops waiting as soon as the issue is assigned.
  - The lead assigns delegates one at a time, about fifteen Kata calls each, so the later subagents of a large `task` call used to start with no issue in their prompt and no tracked close: about half of a fourteen-delegate call on a loaded machine.

## [1.5.1] - 2026-11-07

### Added

#### Install and update

- The omp marketplace catalog also lists `kata-pi` (source `plugins/pi`), so tools that read the catalog, such as Skillshare, can install the pi build from the Git URL. Under omp its entry exits without loading. Thanks to @salmonumbrella ([#10](https://github.com/Dangerboi/kata-plugin/pull/10)).

#### Plans

- Close transcripts record omp and pi sessions once `[close.transcript] enabled = true` is in Kata's `config.toml`.
  - The plugin's own closes and the agent's `kata close` calls record `omp <id>` or `pi <id>`; `session_id_env` is no longer needed for omp or pi.
  - omp delegates record their own session on every close they run: a `kata close` in `bash`, and their own `todo` `done`, `drop` and `rm`.
  - Another harness launched from omp's or pi's `bash` tool inherits the pair, so its closes link the launching session.

#### Development

- Run the suite against the installed Kata with `KATA_TEST_EXECUTABLE="$(readlink -f "$(command -v kata)")" bun run test`. Error fixtures are re-captured from Kata 0.21.0.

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
- A child that matches no plan task and names no ticket is untracked, like an omp `task` that matches nothing.
  - It no longer creates a `Subagent <id>` issue, gets the untracked context, and its `kata` calls are rewritten with its teammate.
  - An assigned child's `todo` plans under its own issue, and its assignment is saved in its session, so a resumed child keeps it.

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

#### Inbox and attention

- The pre-filled attention baseline is marked as not started, so Kata 0.21's pi hook sends no `attention-native … end` when a session without `KATA_REF` quits.

#### Development

- The pi close-transcript test reads every event in its store, not only the first 500.

## [1.4.0] - 2026-11-03

No changes to pi; kata-plugin 1.4.0 released it with omp 2.4.0.

## [1.3.0] - 2026-11-03

### Added

#### Plans

- Todo items can work existing tickets: an item that starts with `<project>#<short_id>: ` works that ticket instead of creating an issue.
  - `start` claims it and marks it in progress, `done` comments on it, and the last open item naming it closes it with that item's evidence. `drop` and `rm` only comment.
  - If Kata refuses that close because the ticket's children are still open and they are all tasks of this plan, the plugin closes it once they close; children outside the plan leave it open for you.
  - A plan whose items all name tickets creates no parent issue. An unresolvable or closed ref is an error and creates nothing.

#### Display

- Type `#` to pick a ticket: in an interactive omp or pi session, `#` plus part of a short id or title word offers open Kata issues next to the host's own items, and inserts the qualified ref. A digits-only `#1234` stays GitHub's.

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

## [1.2.0] - 2026-10-31

Every change in this release is by @salmonumbrella ([#4](https://github.com/Dangerboi/kata-plugin/pull/4), [#5](https://github.com/Dangerboi/kata-plugin/pull/5)).

### Changed

#### Plans

- A folder with no Kata project plans in `KATA_DEFAULT_PROJECT` (issues labeled with the repo), or in its inferred project, registered with `kata projects create`; no `kata init`, no files in the repo. `project_not_initialized` no longer produces a session-local plan.
- If Kata is unusable (missing executable, unreachable daemon), the plan is session-local with one warning per session, and it replays into Kata when Kata returns.
- The automatic session parent is created on the first todo mutation, so a session that never plans leaves no issue.
  - The pi adapter shares the project resolution, lazy parent and replay changes.

### Fixed

#### Plans

- Retries and refused updates no longer drop a promised close or act on a stale plan: todo changes are tied to the current actor, teammate and plan revision.
  - An automatic parent closes only when every child has accepted evidence.
  - An interrupted parent setup recovers with its original session identity.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.6.0...HEAD
[4.6.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.5.0...pi-v4.6.0
[4.5.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.4.0...pi-v4.5.0
[4.4.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.3.0...pi-v4.4.0
[4.3.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.2.0...pi-v4.3.0
[4.2.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.1.0...pi-v4.2.0
[4.1.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v4.0.0...pi-v4.1.0
[4.0.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.8.0...pi-v4.0.0
[3.8.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.7.0...pi-v3.8.0
[3.7.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.6.0...pi-v3.7.0
[3.6.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.5.0...pi-v3.6.0
[3.5.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.4.0...pi-v3.5.0
[3.4.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.3.0...pi-v3.4.0
[3.3.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.2.0...pi-v3.3.0
[3.2.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.1.0...pi-v3.2.0
[3.1.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v3.0.0...pi-v3.1.0
[3.0.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v2.1.1...pi-v3.0.0
[2.1.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v2.1.0...pi-v2.1.1
[2.1.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v2.0.0...pi-v2.1.0
[2.0.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.13.0...pi-v2.0.0
[1.13.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.12.2...pi-v1.13.0
[1.12.2]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.12.1...pi-v1.12.2
[1.12.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.12.0...pi-v1.12.1
[1.12.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.11.0...pi-v1.12.0
[1.11.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.10.0...pi-v1.11.0
[1.10.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.9.2...pi-v1.10.0
[1.9.2]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.9.1...pi-v1.9.2
[1.9.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.9.0...pi-v1.9.1
[1.9.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.8.0...pi-v1.9.0
[1.8.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.7.2...pi-v1.8.0
[1.7.2]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.7.1...pi-v1.7.2
[1.7.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.7.0...pi-v1.7.1
[1.7.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.6.1...pi-v1.7.0
[1.6.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.6.0...pi-v1.6.1
[1.6.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.5.1...pi-v1.6.0
[1.5.1]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.4.0...pi-v1.5.1
[1.4.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.3.0...pi-v1.4.0
[1.3.0]: https://github.com/Dangerboi/kata-plugin/compare/pi-v1.2.0...pi-v1.3.0
[1.2.0]: https://github.com/Dangerboi/kata-plugin/compare/v1.1.1...pi-v1.2.0
