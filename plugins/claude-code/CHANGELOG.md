# Changelog

All notable changes to the `kata-cc` Claude Code plugin are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `claude-code-v<version>`. It is a new plugin: an earlier Claude Code adapter (0.2.0) was removed in kata-plugin 1.3.0 in favour of `kata agent-hook install claude`.

## [Unreleased]

**The lead now closes tickets.** When a subagent finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that subagents used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on` keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - Claude renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, `todo` changes to the ticket are refused and Claude is told once to claim it again.
  - A close that was still pending is dropped. After a new claim Claude asks for it again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.
  - Your `/todo takeover <task>` or `/todo ref <ref>` also claims the ticket again while nobody else owns it.

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on in a table, highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin; an older Kata is refused with the upgrade message.
  - kata-cc 3.14.0 is the last version for an older Kata. The marketplace installs only the newest release: an installed 3.14.0 stays until the plugin is updated. To run 3.14.0 later, start each session with `claude --plugin-dir /path/to/kata-plugin/plugins/claude-code` on a checkout of the tag `claude-code-v3.14.0`.

#### Delegates

- A subagent that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan task still closes that itself, and so does a Workflow agent that got a child issue of its own.
  - Write "don't leave the Kata issue open" in the agent's prompt to let it close its ticket.
  - A close the subagent tries on an issue it must leave open is refused, in `Bash` (the whole command) and through Kata's MCP `close`. This includes a plan task whose prompt says "leave the Kata issue open".
  - `todo done` on the ticket's last item in its own list no longer closes the ticket, unless its prompt lets it: the message and evidence go on the ticket as a comment.
  - When the subagent has finished, the ticket gets the `needs-review` label and your inbox a request, with no `needs-human` flag. The next `todo` result names the ticket with its `kata close` command.
- A subagent's Kata MCP claim, close and other issue writes carry its teammate from its first call. Before, they went as written until the plugin had read Kata's version. A server that refused the field on one of them is still left alone for 10 minutes.

### Fixed

#### Plans

- A `todo` op that names an item which left the plan because its ticket was deleted says so. Before, it answered "No todo plan yet" or that there is no such task.
- After a plan made while Kata was unreachable is copied into Kata, a task of a later phase is blocked by an earlier task that was completed in the meantime and still needs its evidence, so `kata ready` lists it only once that one is closed. Before, the link came with the next change to the plan. Reported by @salmonumbrella ([#911](https://github.com/Dangerboi/kata-plugin/issues/911)).

#### Status

- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [3.14.0] - 2026-12-27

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

- A subagent's or teammate's report is no longer posted twice: when it takes up work again, or ends its next turn, while the report is being posted, or goes on after a post that failed although Kata had taken it (a timeout, say).
- A subagent that takes up work again while its previous end is still being settled now waits for that and gets its item back. Before, the item could be handed back under the new run, and a comment could read `undefined`.
- Another plugin's slow hook at the end of a subagent's turn no longer gets the subagent's task handed back while its next turn is running.
- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- A subagent's turn that fails or is stopped no longer costs a report:
  - A turn that fails right after a turn the subagent went on from has its reason posted behind that turn's answer. Before, only the answer was posted.
  - An answer is no longer lost when the next turn is stopped before it says anything. Before, the answer of a subagent that had used no tool was not posted, and a Workflow agent's item was dropped.
  - A failed subagent that gave no answer has its reason posted also when it had commented on its issue itself.
- A subagent's question on its issue follows what the subagent does also through Kata outages:
  - An earlier question no longer stays up while the subagent works again after Kata was slow or failing.
  - A question asked while it waited between turns stays up, and an earlier one goes once the subagent has really ended and starts again.
- While a subagent is being started on an item, the lead's `done`, `drop`, `block`, `unblock` and `rm` on it are refused, and `start` changes nothing and says so. Before, they acted on it.

#### Inbox and attention

- `kata meta set <ref> work.attention ok` on a ticket the lead was told to claim starts session attention also while Kata answers. Before, it did only after an outage.
- Session attention that failed to start because Kata did not answer is tried again at the next prompt or todo call, for as long as the outage lasts. Tries are at least 30 seconds apart, and it is given up only after Kata has answered three times without taking the start.

## [3.13.0] - 2026-12-24

### Added

#### Plans

- A blocked task can wait for several pull requests (`pr:` evidence may repeat, up to 10) and closes once all of them are merged. Thanks to @salmonumbrella ([#507](https://github.com/Dangerboi/kata-plugin/issues/507)).
- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent and for a plan parent titled by `init`'s `message`. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).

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

#### Workflow

- Workflow agents started together no longer wait for one another's plan items: each starts at once, and its item is made while it runs, in one write to Kata instead of several. Thanks to @salmonumbrella ([#746](https://github.com/Dangerboi/kata-plugin/issues/746)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Contract

- A refused subagent command that kept Kata in a variable is answered with the exact command to run. Thanks to @salmonumbrella ([#508](https://github.com/Dangerboi/kata-plugin/issues/508)).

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
- A fork that calls `todo` is told that the lead updates the plan and to report to it. Thanks to @salmonumbrella ([#510](https://github.com/Dangerboi/kata-plugin/issues/510)).
- When auto mode refuses the session's `kata close` as an error, the agent gets the exact command to run. Thanks to @salmonumbrella ([#548](https://github.com/Dangerboi/kata-plugin/issues/548)).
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
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A `workspace` that is quoted, starts with `~` or does not exist is read as meant or refused, instead of falling back to the current project. Thanks to @salmonumbrella ([#811](https://github.com/Dangerboi/kata-plugin/issues/811)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- A `done`, `drop` or `unblock` that names an item it cannot act on says so, and how a closed one was closed, instead of losing the message and evidence without a word. Thanks to @salmonumbrella ([#855](https://github.com/Dangerboi/kata-plugin/issues/855)).
- An `init` or `append` with both `list` and `items` is refused, instead of dropping one of them. Thanks to @salmonumbrella ([#858](https://github.com/Dangerboi/kata-plugin/issues/858)).
- A finished item that cites a `docbank:` file beside evidence its close would refuse (`no-change-audit:`, for one) is refused before the file is linked. Thanks to @salmonumbrella ([#847](https://github.com/Dangerboi/kata-plugin/issues/847)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).
- While Claude Code has lost the `todo` tool, the Stop reminder and the plan section name `kata close` and `kata comment` instead of `todo` operations. Thanks to @salmonumbrella ([#852](https://github.com/Dangerboi/kata-plugin/issues/852)).

#### Workflow

- A close that waits for another Workflow agent's issue no longer waits without a word once that agent has ended: the plan, the Stop reminder and the line at the run's end name the issue still open. Thanks to @salmonumbrella ([#849](https://github.com/Dangerboi/kata-plugin/issues/849)).
- A Workflow agent's label no longer claims a plan item or ticket: only its prompt does. Thanks to @salmonumbrella ([#745](https://github.com/Dangerboi/kata-plugin/issues/745)).
- A Workflow run that failed is told to the lead also while another run still holds its tasks, with the run they still wait on. Thanks to @salmonumbrella ([#635](https://github.com/Dangerboi/kata-plugin/issues/635)).
- The line at a Workflow run's end names a ticket step that waited on it by its ticket and text, not by an internal id. Thanks to @salmonumbrella ([#637](https://github.com/Dangerboi/kata-plugin/issues/637)).
- A Workflow item closes with "its report is on this issue" only when there is one. Thanks to @salmonumbrella ([#719](https://github.com/Dangerboi/kata-plugin/issues/719)).
- The close of a Workflow agent's item is recorded under the agent's name, also when it was held back. Thanks to @salmonumbrella ([#773](https://github.com/Dangerboi/kata-plugin/issues/773)).

#### Delegates

- A teammate or subagent woken while its earlier end is still being settled in Kata takes its issue up again once that is done, and the report of the run that goes on is no longer lost.
- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose prompt, description or name is exactly an item's title or ref works that item, however short the title; when they name different items, the spawn is refused. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
- A spawn that names two items whose titles overlap, each quoted on its own, is refused as naming two instead of taking the longer one. Thanks to @salmonumbrella ([#696](https://github.com/Dangerboi/kata-plugin/issues/696)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- A background subagent that ends after `/clear` or `/resume` reports to the plan it was started from, and its item is settled there at once (a Workflow agent's when that session is resumed). Thanks to @salmonumbrella ([#787](https://github.com/Dangerboi/kata-plugin/issues/787)).
- A subagent gets the note about a test it did not run, and the lead hears when a subagent works in another project. Thanks to @salmonumbrella ([#764](https://github.com/Dangerboi/kata-plugin/issues/764)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- "Leave every (or any, or all) Kata issue open" in a subagent's task keeps its issue open, as "leave the Kata issue open" does. A condition ("if you leave the Kata issue open") or a question no longer does. Thanks to @salmonumbrella ([#551](https://github.com/Dangerboi/kata-plugin/issues/551)).
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- A report on an item that waits is told as reported on, not as finished. Thanks to @salmonumbrella ([#558](https://github.com/Dangerboi/kata-plugin/issues/558)).
- The line that a subagent runs untracked comes with the `Agent` call's result, also when that result is ready before the spawn is. Thanks to @salmonumbrella ([#521](https://github.com/Dangerboi/kata-plugin/issues/521)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.

#### Inbox and attention

- A second teammate's request on the same issue in the same words is delivered. Thanks to @salmonumbrella ([#620](https://github.com/Dangerboi/kata-plugin/issues/620)).
- An inbox read that failed, or an address Kata has not named yet, is not reported as an emptied inbox. Thanks to @salmonumbrella ([#687](https://github.com/Dangerboi/kata-plugin/issues/687)).
- A withdrawn request is announced once. Thanks to @salmonumbrella ([#644](https://github.com/Dangerboi/kata-plugin/issues/644)).
- A reread that failed after a reset, a deletion or a restore is tried again, and an update that arrived earlier no longer overwrites a newer read. Thanks to @salmonumbrella ([#611](https://github.com/Dangerboi/kata-plugin/issues/611), [#658](https://github.com/Dangerboi/kata-plugin/issues/658)).
- The suggested `kata notify` command works when the user name has a space. Thanks to @salmonumbrella ([#804](https://github.com/Dangerboi/kata-plugin/issues/804)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, block, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Display

- The `#` menu keeps matching while a word with a hyphen or a dot is typed. Thanks to @salmonumbrella ([#723](https://github.com/Dangerboi/kata-plugin/issues/723)).
- The plan band goes away once every item is done or dropped. Thanks to @salmonumbrella ([#574](https://github.com/Dangerboi/kata-plugin/issues/574)).

#### Status

- The status gives Kata's own reason when its hook settings could not be read, instead of the first 80 characters of an error. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).
- `/kata inbox` says why the session has no inbox address of its own. Thanks to @salmonumbrella ([#778](https://github.com/Dangerboi/kata-plugin/issues/778)).
- A request whose title is not known is listed without one instead of with an empty title. Thanks to @salmonumbrella ([#722](https://github.com/Dangerboi/kata-plugin/issues/722)).
- A `kata close` with another command behind it labels the session in AgentsView when its output, or the session Kata recorded with it, shows that it worked. Thanks to @salmonumbrella ([#805](https://github.com/Dangerboi/kata-plugin/issues/805)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).

#### Saved state

- Returning to a session right after leaving it no longer loses what is saved then.

## [3.12.0] - 2026-12-20

### Added

#### Plans

- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `claude-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label claude-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `claude session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)). A `/clear` or `/resume` audits the session it leaves in the same way.
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim the plan does not move to (one made after the plan had a task or ticket item, or while `KATA_REF` fixes the parent) is told to the lead with the claim's own result, once, with the advice to start a fresh session and claim the issue first, instead of only with the next todo result after the write has landed.
- A parked task whose merged PR the start-of-session sweep could not close because Kata wants a confirmed claim (`verify.required`) no longer retries silently at every start: the lead is told once that the PR is merged and how to close it (`todo done`, keeping `pr:<url>` and adding `confirmed:c:<claim>`), the task stays parked, and the sweep tries it again only after the task's title, status, PR, block reason or, for a plan task, its own `verify.required` changes. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- A task or ticket item blocked on its PR no longer shows its closed issue with `work.attention` still `needs-human` when the merge sweep or a done closes it: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- A `kata claim` whose output holds an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) no longer adopts its issue as the plan parent or drops an existing assignment expiry, also in a piped command that exited 0; one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `TodoWrite` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- A piped `kata claim` that the plugin cannot bind is warned about once: when the background lookup later replaces the short ID with the project-qualified ref, an unrelated result no longer repeats the warning, and a claim of the same short ID in another project is still warned about. Thanks to @salmonumbrella ([#454](https://github.com/Dangerboi/kata-plugin/issues/454)).
- A Claude Code session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the closing session or subagent run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. A subagent's shell results reach the plugin for this. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).

- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [3.11.0] - 2026-12-16

### Changed

#### Requirements

- The fix named for a refused Kata build says to check out a release tag before `make install`: Kata 0.27.0 treats a build past a tag as a development build. Thanks to @salmonumbrella ([#440](https://github.com/Dangerboi/kata-plugin/issues/440)).

### Fixed

#### Plans

- A ticket item or task on an issue that sets `verify.required` can be closed through `todo`: Kata's refusal now says to post a claim, have another teammate or author confirm it and cite `confirmed:c:<claim>`, and the retry that cites it reaches the close instead of stopping at its done comment with `idempotency_mismatch`. The automatic parent cites a child's confirmed claim as an `external` account, since Kata takes a confirmed citation only on the claim's own issue. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- An automatic parent held open because a child was closed done without evidence (as Kata 0.27.0's web page and Board allow) now gets one comment naming that child and who closed it, so the `needs-review` label explains itself. Thanks to @salmonumbrella ([#441](https://github.com/Dangerboi/kata-plugin/issues/441)).
- An automatic parent cites a child's Kata 0.27.0 `file` evidence as an external account naming the file and the hash the child recorded (an audit parent names it in its close message), where it called it evidence of an unknown type.

#### Workflow

- A Workflow agent's Kata MCP close that cites Kata 0.27.0's `file` evidence, or `confirmed` on a done close, is held while sibling children are open, and runs with that citation once they close; it went to Kata as written and was refused. A close citing evidence Kata refuses for its reason is left unheld on both the MCP and the shell path. Thanks to @salmonumbrella ([#437](https://github.com/Dangerboi/kata-plugin/issues/437)).

#### Delegates

- The line for a delegate that works in another project's folder says to create the issue without `--parent` also when Kata 0.27.0 refuses the link with `link_server_mismatch` or `relay_link_unsupported`, where it named only `federated_read_only`. Thanks to @salmonumbrella ([#436](https://github.com/Dangerboi/kata-plugin/issues/436)).
- On Kata 0.27.0 and later, refusing to delegate or plan a ticket another name owns now names the owner and says that, if it was assigned to you on its Kata page (a local Kata only), `kata claim <ref>` (for a session with a teammate, `kata claim <ref> && kata meta set <ref> teammate <teammate>`) lets you take it. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

## [3.10.0] - 2026-12-15

### Fixed

#### Plans

- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.
- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; a `todo` view, `/todo` and `/kata status` retry at once, and `/kata status` shows the plan parent as held.

#### Delegates

- A child started while the lead is unbound now binds the lead first, so it can get the lead's stored plan parent instead of none.
- A subagent that ran untracked and exited with its report not yet posted (the lead had no plan parent at that moment) is kept when the session ends, so a resumed session posts the report instead of losing it.
- A background command that Claude Code ends with the subagent's final response (a synchronous subagent's) no longer holds the subagent's issue: with nothing else outstanding, its turn end is an exit, with its report and, if it left its issue open, the hand-back. Any other background command still holds it.

## [3.9.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A subagent's Kata MCP claim, close and other issue writes (`kata_edit`, `kata_set_label`, `kata_assign` and the rest) now go under its teammate on Kata 0.27.0 and later; on an older Kata they run as written; a server that refuses the field on them (a `kata mcp` older than the CLI) is left alone for those writes for 10 minutes, then tried again, so a server restarted on a newer Kata gets it back (one still old refuses the writes sent before its refusal is learned again); its create, comment and notify keep it throughout.

#### Plans

- A todo item or `todo start` that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead, where it advised reopening the ticket. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A subagent rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own 15 s claim budget, or that value, plus 3 s for its ref resolve and the process), up from 5 s. The wait is bounded so a slow hub does not hold the lead's settle queue longer; Kata may still be answering when it ends, and a re-time cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The todo tool does not retry: the call that hit it says Kata's hub is unreachable and may not have gone through, so call it again once the hub answers. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [3.8.0] - 2026-12-12

### Added

#### Settings

- A plugin option that the plugin does not read shows as a warning in `/kata status` (`X is not an option; did you mean Y?`), where it was ignored without a word.

#### Plans

- `/todo ref <issue>` and `/todo workspace <folder>` set the plan's parent or project, as they do in omp; the command's hint lists them.

#### Status

- `/kata refresh` reloads the session's plan from Kata, as it does in dsh and Hermes; the usage line lists it.

### Changed

#### Contract

- The record of which prompt sections the model already holds is kept in a new shape, so the first prompt after an update sends the contract, inbox and plan sections once more. A Workflow run restored from a session an older version saved may tell the model once more that its agents share an item through child issues.

#### Plans

- The stop reminder's plain text carries the same two instruction lines as the other hosts' reminders (continue or update the plan, and what to do when the user asked to stop), where it had a shorter copy of them.
- A stop reminder is given again after each prompt of yours, even when the model made no tool call since the last reminder; before, a prompt that left the model idle after a reminder got none.
- `/clear` or a switch to another session starts the plugin's memory afresh: a one-time `Kata:` line the previous session was given is given again in the new one when it applies. A `/branch` keeps the tickets its source completed.
- A `todo` call with a missing or unknown `op` is refused with the schema's own words (`op is required.`, `op must be one of ...`) and says nothing changed, where it said `todo needs op: one of ...`.

#### Delegates

- What the plugin learns of an MCP server from its `kata_create` and `kata_comment` results (Kata's, or a look-alike that gets no `teammate`) is kept for the whole Claude Code process, where each session learned it again.
- A session saved in the shapes older versions used is no longer converted, so a verdict or a subagent report such a version recorded may be told or posted once more after the update.
- The `work.attention_msg` an agent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

### Fixed

#### Workflow

- The names the plugin keeps of the Workflow scripts a session launched are dropped when the session ends or another one takes over, where they stayed for the life of the process.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to an agent or closed over its head.
- Under auto mode, the refusal that gives a subagent a Kata command to run again says that the plugin sets `KATA_AUTHOR`, the transcript variables, `--teammate`, `--workspace` and `--project` as needed, so a subagent no longer reports typing them as breaking its assignment's "no --as or KATA_AUTHOR".
- An agent whose plan item the plugin made from its label is no longer offered the `todo` tool only to be refused when it calls it: the tool is hidden from it, as the other hosts do.
- A plan parent holding long delegate reports no longer breaks every read of the plan: a Kata read whose output passes the 4 MiB Claude Code keeps of a command runs again in a way that keeps all of it.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Inbox and attention

- After a compaction, an unchanged inbox section is given to the model again on the next tool result that carries it, as the live inbox's delivered requests already were.

## [3.7.0] - 2026-12-11

### Added

#### Install and update

- `/plugin` shows the plugin's homepage, repository and keywords before and after install. Thanks to @salmonumbrella ([#325](https://github.com/Dangerboi/kata-plugin/issues/325)).

#### Status

- `/kata status` names where each setting that differs from its default came from (`live inbox off (KATA_CLAUDE_LIVE_INBOX)`, `executable=… (option)`) and adds a `warnings` row when a value is neither on nor off or when an option and a variable disagree. Thanks to @salmonumbrella ([#323](https://github.com/Dangerboi/kata-plugin/issues/323)).
- `/kata status` puts the fix beside each failing row (Kata that cannot be started, unreachable, below the minimum or unproven, or Kata's hook missing) and ends with `Next: <fix>` instead of `More: kata doctor` when a row failed. Thanks to @salmonumbrella ([#318](https://github.com/Dangerboi/kata-plugin/issues/318)).
- A session's start shows one notice when Kata cannot be started, is below the minimum or does not prove its release, or is unreachable, naming the fix (and, with the `contract` option off, when Kata's contract hook is missing). Thanks to @salmonumbrella ([#320](https://github.com/Dangerboi/kata-plugin/issues/320)).

### Changed

#### Install and update

- The marketplace installs kata-cc from the `release/claude-code` branch, which gets a plugin-only commit of each stable release; a fresh install no longer gets unreleased changes from `main`. A marketplace added from a local folder installs that branch too: run a checkout with `claude --plugin-dir`. Fetching it needs git 2.25 or later. Thanks to @salmonumbrella ([#319](https://github.com/Dangerboi/kata-plugin/issues/319)).

#### Settings

- `KATA_REF_GUARD=block` reads as on, and a switch value that is neither on nor off is skipped and named in `/kata status`. An option holding an unreadable value no longer hides a readable variable, and an option that spells on no longer beats `KATA_REF_GUARD=off`. The executable and debug-file variables are trimmed of surrounding spaces, as the options are. Thanks to @salmonumbrella ([#328](https://github.com/Dangerboi/kata-plugin/issues/328)).

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).

#### Delegates

- Workflow agents are tracked by default: an agent whose prompt names no item gets one from its label under `Workflow: <name>`, closed with its report when it finishes. `workflowItems: false` or `KATA_CLAUDE_WORKFLOW_ITEMS=off` turns this off; a `Kata: untracked` line leaves one agent out. Thanks to @salmonumbrella ([#324](https://github.com/Dangerboi/kata-plugin/issues/324)).
  - The agent is told no issue and closes nothing: the plugin posts its answer as a report on the item and closes the item as done with `external:` evidence, or hands it back blocked and flagged stuck, with the reason, when the agent failed or was stopped after working. An agent that ran no tool and said nothing has its item closed as wontfix.
  - A close Kata refuses for open child issues or its close throttle is held and lands when it can, and the lead is told once; an agent that waited on a background command and then finished is settled the same way. A claim made while a run is going moves the run's items off an explicit parent too.
  - An item is the agent's own whatever its label: two agents with one label, or a run launched again, make an item each. The item carries `claude.workflow_name` with the run and agent keys.
  - The launch result always says whether the run is tracked. A claim made while a run is going adopts the claimed issue and moves the run's items to it; items of a Workflow phase no longer count as the plan having started, and a `todo init` leaves them alone.
- A report the plugin posts for an agent is posted whole, no longer cut at 4000 characters: one over 8,000 characters reaches Kata on stdin, and only a report past 160,000 characters (near Kata's 1 MiB request limit) is cut.

#### Status

- `/kata status` leaves out the `contract source` segment when the plugin supplies no contract.

### Fixed

#### Settings

- `off`, `0`, `false` or `no` as the debug file turns diagnostics off instead of writing to a file of that name. Thanks to @salmonumbrella ([#342](https://github.com/Dangerboi/kata-plugin/issues/342)).

#### Plans

- A folder whose `.kata.toml` names its project only by the legacy `identity` key, with a missing or blank `[project] name`, now counts as that project, as it does for Kata: the identity's last `/`- or `:`-separated segment.
- A ref inside a word of a non-ASCII project name (`ükata#abcd` when a project `kata` exists) is no longer read as a `kata` ref.

#### Delegates

- A Workflow agent whose child issue was created in Kata while the plugin lost the answer no longer leaves that child open, blocking its item's close.
- A subagent that ends its turn while a background command runs is no longer handed back for review when the command was started with `run_in_background` as the text `"true"`, or was moved to the background by Claude Code from a foreground call.
- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

#### Inbox and attention

- With Kata's attention-only hook installed, the plugin writes session attention again for the issues it starts attention on (a claimed ticket, a `/todo ref` parent, a restored parent), and leaves `KATA_REF` to Kata's hook; `/kata status` shows both writers. With `KATA_REF` set, a claim, `/todo ref` or `work.attention ok` mark starts no attention, with or without the hook.

#### Display

- The plan band updates as each Agent or Workflow agent exits, so a waiting lead sees items close; an agent's shell close shows when its turn ends. Thanks to @salmonumbrella ([#310](https://github.com/Dangerboi/kata-plugin/issues/310)).

## [3.6.0] - 2026-12-09

### Changed

#### Contract

- With the `contract` option on, the docs offer `kata agent-hook install claude --contract=false` (Kata 0.26.0 or later): Kata writes session attention and the plugin supplies the contract.
  - `kata agent setup --check claude` and `kata doctor` then report the hooks as ok.
  - Kata's hook writes attention only for the `KATA_REF` issue, so any ticket other than `KATA_REF`, such as claimed tickets, keeps session attention only without it.

#### Repository content

- The ref guard also checks `str_replace_editor` writes in `file_text`, `insert_text` and `new_str`. Thanks to @salmonumbrella ([#205](https://github.com/Dangerboi/kata-plugin/pull/205)).

#### Status

- `/kata status` recognises Kata's hook installed without the contract: the contract line shows `attention only (user)` or `attention only (project)` with its fix.
  - The fix reads `turn on the plugin's contract option, or run kata agent-hook install claude`.
  - The `none` text names `kata agent-hook install claude` too, instead of `kata agent setup claude`, which does not add the contract back once it was turned off.

## [3.5.0] - 2026-12-08

### Added

#### Inbox

- With `KATA_INBOX_USER` unset, a main session derives its own inbox address, `<actor>/cc-<folder>-<six hex digits of a hash of the session id>` (`<actor>/<KATA_TEAMMATE>` when that is set), once Kata's daemon has named the actor. Its delegates reach it through their hand-backs and requests. Thanks to @salmonumbrella ([#307](https://github.com/Dangerboi/kata-plugin/issues/307)).
  - A bare `kata inbox` the lead runs in Bash carries the derived address, so it reads the session's inbox.
  - `/kata status` shows the address, and the session's first plan result says it once. An explicit `KATA_INBOX_USER` is used as it is.
  - `KATA_CLAUDE_SESSION_INBOX` or the `sessionInbox` plugin option set off turns it off.

#### Workflow

- A `Workflow` launch tells the lead when none of its script's agent prompts names an open plan item, so its agents will run untracked; a script the plugin cannot read gets a line saying so. The untracked agents of one run are told together, one line per run for those that ended since the last result, not one line each. See [Track Workflow agents](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/track-workflow-agents.md). Thanks to @salmonumbrella ([#299](https://github.com/Dangerboi/kata-plugin/issues/299)).
- A Workflow agent Kata refuses is denied with a message that says it did not run, and the lead's next result or prompt tells it once per run and reason. Thanks to @salmonumbrella ([#300](https://github.com/Dangerboi/kata-plugin/issues/300)).
- Tasks the lead has in progress when it launches a Workflow wait on it: `todo view` shows `waiting on Workflow <name>`, and the Stop reminder leaves them out. A Stop does not remind while a Workflow, a subagent or a shell is running or pending; a monitor alone does not hold the reminder back. The wait ends with the run's notification or a Stop that lists no Workflow, and the lead is told to review the result. Thanks to @salmonumbrella ([#305](https://github.com/Dangerboi/kata-plugin/issues/305)).

#### Agent marker

- A line `Kata task: <title>` in the prompt of an `Agent` call or a Workflow agent makes a plan item with that title and binds the agent to it, so work with no item yet is tracked without a `todo` call first. The item goes under the phase `Workflow: <name>` for a Workflow agent, else in the last phase that is not a Workflow phase (a lead's `todo append` with no phase skips Workflow phases too); the same title in one run makes one item, a title matching a closed or removed item runs untracked with it as context, and a run makes at most 250. The lead's next result says once what was added since the last one. See [Track Workflow agents](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/track-workflow-agents.md). Thanks to @salmonumbrella ([#301](https://github.com/Dangerboi/kata-plugin/issues/301)).

### Changed

#### Delegates

- A delegate's issue now records `claude.subagent_name` and, for a Workflow agent, `claude.workflow_run` and `claude.workflow_agent`, and a named delegate's teammate reads `<name>-<6 hex>` instead of an id-derived one. Thanks to @salmonumbrella ([#302](https://github.com/Dangerboi/kata-plugin/issues/302)).

### Fixed

#### Delegates

- A subagent's prompt (an `Agent` call or a Workflow agent) may cite a ref Kata has no issue for, such as a GitHub issue in a project of the same name: unless the text marks it as the task (`task: <ref>`, or as the first line's ticket prefix), it is read as text and, while Kata answers, the spawn is no longer refused for it (a Workflow agent no longer fails to start), and the lead's next `todo` result says so once per ref. A missing ref beside the work the text quotes or marks with `task:` stays in the context it is given to read. Thanks to @salmonumbrella ([#304](https://github.com/Dangerboi/kata-plugin/issues/304)).
  - A ref marked as the task that Kata has no issue for is still refused, and the refusal says to fix the ref or drop the mark.
- A Workflow agent that names an item another agent of its run holds is no longer refused: it works a child issue of its own under the item, and the item's close is held until the children close. Another run's agent and a plain `Agent` call are still refused, now with what to do. Thanks to @salmonumbrella ([#313](https://github.com/Dangerboi/kata-plugin/issues/313)).

#### Plans

- A plan item whose text cites a Kata ticket (not the plan's parent nor another plan item) is created with a related link to it, and the next `todo` result says, in one line for the call, that each such item got its own issue and how to work the ticket itself as a ticket item. A cited ref Kata has no issue for gets neither. Thanks to @salmonumbrella ([#303](https://github.com/Dangerboi/kata-plugin/issues/303)).
- A claim of the plan's own parent no longer leaves a note saying the claimed issue is not the plan parent, and a `todo init` with a `ref` that binds a different parent drops the notes of claims seen before it. Thanks to @salmonumbrella ([#306](https://github.com/Dangerboi/kata-plugin/issues/306)).

#### Display

- The plan band follows changes made outside the lead's own `todo` call: a delegate closing its item shows at the lead's next prompt, any other change in Kata at the next `todo` call or stop. A failed read at a prompt or stop leaves it on the last plan shown. Thanks to @salmonumbrella ([#310](https://github.com/Dangerboi/kata-plugin/issues/310)).

## [3.4.0] - 2026-12-07

### Added

#### Delegates

- When a tracked subagent's folder (the `cwd` its spawn set, or its worktree) is in another Kata project than its issue and than the plan parent, the lead's next `todo` result says so once per plan parent and project ([#277](https://github.com/Dangerboi/kata-plugin/issues/277)).
  - The line gives the `kata create` command for an issue in that project under the plan parent, and the ticket item to delegate it as. The plugin moves nothing.

#### Display

- Each task's ref in the todo card links to its Kata issue's web page, where Kata gives one. Thanks to @salmonumbrella ([#293](https://github.com/Dangerboi/kata-plugin/issues/293)).
  - Kata prints a `web_url` only while its web UI is served. Only the terminal UI links: Claude Code draws a terminal hyperlink, or the ref followed by the URL where the terminal has none.
  - The `refLinks` option, or `KATA_CLAUDE_REF_LINKS` set to `off`, `0`, `false` or `no`, turns it off.
- When Claude Code refuses `todo` as `No such tool available: todo`, the band says `Kata: todo is unavailable in this session; use the kata CLI` until a `todo` call reaches the plugin again or the session changes (`/clear`, `/resume`). A refusal is found however many rows the turn wrote after it. Thanks to @salmonumbrella ([#294](https://github.com/Dangerboi/kata-plugin/issues/294)).
  - A notice says the same once, and the next prompt tells the model to finish the plan with the `kata` CLI.

### Changed

#### Delegates

- Each finished `Agent` subagent is saved in its own entry of the lead's saved record.
  - An earlier version of the plugin that resumes a lead this version saved does not see the lead's finished subagents: a later run of one is tracked as a new spawn.
- An `Agent` prompt may cite other issues once it marks the one plan item or ticket it works; the other refs are then context only. Before, a prompt that named more than one ticket or plan item was refused. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).
  - To mark it, quote the item's exact title, or write its qualified ref after `task` or `plan item` with a `:` or `=` between (`task: <project>#<id>`), with bold, italics or backticks around the marker or the ref if you like. A ticket item's action, as the todo list shows it, counts as its title. A ref after `ref:` marks nothing, so it can cite a prior issue.
  - Another item the prompt names by its title or short id still refuses the spawn.
  - The refusal for naming more than one says how to mark the one to work.

#### Plans

- A `todo` call reads Kata fewer times. Thanks to @salmonumbrella ([#292](https://github.com/Dangerboi/kata-plugin/issues/292)).
  - The owner check of an open plan task uses the plan's own read of it, and the tickets of ticket items are read together.
  - An `rm` no longer reads the plan again afterwards: a change another writer made meanwhile shows at the next read.
  - The automatic parent is checked for its close only after a call that closes a task or ticket. A last task closed elsewhere is found at the next such call, the next settle or the session's end.

#### Contract

- A subagent's assignment lists the refs its prompt cites only as context, `Context only: <refs>. Read them; do not claim, edit or close them.`. A resumed agent's prompt cannot be rewritten, so it is not told them again. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).

#### Display

- A ticket item's row in the todo card shows its ref once, where the item's text names it, instead of again at the end ([#293](https://github.com/Dangerboi/kata-plugin/issues/293)).

### Fixed

#### Delegates

- A hand back no longer replaces a request someone else left the lead on that issue, on Kata releases after 0.24.0 (CLI and daemon both have `kata notify --no-replace`); the issue still gets `needs-review`. Thanks to @salmonumbrella ([#267](https://github.com/Dangerboi/kata-plugin/issues/267)).
- Clearing a hand back's request to the lead (once the issue is closed, or the subagent takes it back) leaves a request another actor has put there since, on Kata releases after 0.24.0 (`kata notify --clear --if-from`). Before, the clear removed it. Thanks to @salmonumbrella ([#290](https://github.com/Dangerboi/kata-plugin/issues/290)).
  - A request the lead or another of its subagents put there is still cleared: Kata compares the sender's actor only.
  - A Kata CLI without `--if-from` clears the request whoever sent it, as before.
- On Kata releases after 0.24.0 (the MCP `kata_notify` tool), a subagent's Kata MCP `kata_notify` that sends a request goes out under its teammate, as `kata_create` and `kata_comment` do, overwriting another teammate (an empty one included); under auto mode the call is refused with the call to make. A clear is left alone. Thanks to @salmonumbrella ([#291](https://github.com/Dangerboi/kata-plugin/issues/291)).

#### Inbox and attention

- The live inbox and a lead's verdict lines start on Kata releases after 0.24.0, which answer a read past the newest event with a reset instead of an empty page. Before, they could fail to start once Kata held 1000 or more events.
- A lead's verdict lines go on after its Kata daemon is restored from an older database, on Kata releases after 0.24.0. Before, they stopped until Kata had recorded as many events again as the restore took away.
  - An earlier version of the plugin that resumes a lead this version saved can tell a verdict line it told before once more.
- On Kata releases after 0.24.0, a request sent after the Kata daemon is restored from an older database reaches the lead even when the lead's stream saw an earlier request on that issue before the restore. Before, the live inbox dropped it. Thanks to @salmonumbrella ([#268](https://github.com/Dangerboi/kata-plugin/issues/268)).
- In Kata's token identity mode, a session with no plan yet trusts inbox requests from the actor `kata whoami` names (Kata releases after 0.24.0), and `/kata status` shows that actor as confirmed. Before, it trusted `KATA_AUTHOR` or `USER`, which the daemon ignores in that mode. Thanks to @salmonumbrella ([#289](https://github.com/Dangerboi/kata-plugin/issues/289)).
  - `kata whoami` waits 1.5 s, longer when `KATA_HTTP_TIMEOUT` is longer, up to 10 s.

#### Repository content

- The ref guard learns the issue a shell `kata notify` names after `--if-from <actor>`, not the actor.

## [3.3.0] - 2026-12-05

### Added

#### Plans

- `todo init` takes `workspace: <folder>` for work in another repo whose `.kata.toml` names another Kata project: the plan gets a new automatic parent in that project. A plan with open tasks needs `replace: true`, which closes them in the old project as replaced. Thanks to @salmonumbrella ([#270](https://github.com/Dangerboi/kata-plugin/issues/270)).
- When the lead or a subagent writes in a folder whose `.kata.toml` names another project than the plan's, the lead's next `todo` result says so once per project, with how to plan there.

#### Inbox and attention

- A subagent reads its own inbox, `<actor>/<its teammate>`, when the lead runs with `KATA_INBOX_USER=<actor>/<name>`. Its prompt names the address and carries the requests waiting at spawn, and a later tool result (not `todo`) carries what changed since it last saw them. Thanks to @salmonumbrella ([#265](https://github.com/Dangerboi/kata-plugin/issues/265)).
  - While the lead's live inbox runs, the lead's event stream tells the subagent when to read, and a read otherwise runs every 2 minutes; without the live inbox it runs every `KATA_INBOX_POLL_SECONDS` (15 seconds by default).
  - A lead with no session address gives its subagents no inbox.

### Changed

#### Inbox and attention

- The inbox section is always the plugin's: with the `contract` option off, each prompt still carries the session's inbox and the live inbox still delivers requests, and Kata's agent hook is no longer relied on for the inbox. Thanks to @salmonumbrella ([#258](https://github.com/Dangerboi/kata-plugin/issues/258)).

#### Status

- `/kata inbox` and the inbox row of `/kata status` name the plugin's delivery, `per prompt` or `live`, with the `contract` option on or off; they no longer say Kata's hook supplies the inbox. Thanks to @salmonumbrella ([#258](https://github.com/Dangerboi/kata-plugin/issues/258)).

### Fixed

#### Plans

- An automatic parent closes when a purge in a child's project hides that child's close event from `kata events`: the child is cited by ref with the evidence types `kata audit closes` lists, and the parent's close message names it. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#260](https://github.com/Dangerboi/kata-plugin/issues/260)).
- A task close Kata's sibling throttle deferred still lands when the plugin's own link writes move the task's revision, as Kata releases after 0.24 do: removing a task frees its dependants, and a task appended behind it blocks on it. Before, the deferred close was dropped. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- An automatic parent closes when a child's close event carries an evidence type the plugin does not know, such as one a newer Kata adds: the evidence is cited as `external:<type> evidence on <child-ref>`, or named in the close message of a parent that closes as an audit. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#269](https://github.com/Dangerboi/kata-plugin/issues/269)).

#### Delegates

- A subagent that takes back an issue it handed back clears the hand-back's flag and message when removing `needs-review` moves the issue's revision, as Kata releases after 0.24 do. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- A subagent's Bash `kata` command that assigns `USER` or `KATA_AUTHOR`, clears variables (`env -u`, `env -i`, `unset`) or sources a file runs as the lead's actor: it carries `KATA_AUTHOR` set to the actor Kata reports for the lead. A command that does none of these runs as written, so auto mode does not refuse the command a subagent's assignment gives. Thanks to @salmonumbrella ([#261](https://github.com/Dangerboi/kata-plugin/issues/261)).

## [3.2.0] - 2026-12-04

### Changed

#### Contract

- The `todo` tool's description, a subagent's assignment and the `Kata:` lines say the same rules in fewer words: about 12% fewer tokens over a typical session, with every rule the agent needs still in place. Thanks to @salmonumbrella ([#221](https://github.com/Dangerboi/kata-plugin/issues/221)).

## [3.1.0] - 2026-12-04

### Added

#### Plans

- `todo` takes an optional `body`: the automatic parent's body on `init` without `ref`, or the body of a single appended task. It is refused with `init` and `ref`, with an `init` that creates no automatic parent (the plan already has a parent, or every item is a ticket item), with an `append` of several items or of a ticket item, and on any op other than `init` or `append`. While Kata is down (a local plan) `body` is not kept, and the replay uses the default text. Thanks to @salmonumbrella ([#231](https://github.com/Dangerboi/kata-plugin/issues/231)).
- An automatic parent made for a session that only delegates has one line per subagent in its body; unless a session name titled it, it is titled by the first subagent's `description` and retitled once when a second subagent spawns (to the words the two share, else the first with `(2 delegates)`). A parent `todo init` titled, one with plan tasks, and one a person retitled keep their title. Reports stay one full comment each. ([#234](https://github.com/Dangerboi/kata-plugin/issues/234))

### Changed

#### Sessions

- With the `contract` option on and no Kata attention hook (user or project scope, from the same `kata agent-hook status claude --json` read that decides the contract), the plugin writes session attention itself: `kata agent-hook attention-native` for a `KATA_REF` session's start and end and for a ticket the lead claims. With Kata's attention hook configured, with `contract` off, or when the status cannot be read, the plugin writes none. `/kata status` has an `attention` row: `kata hook (user)`, `kata hook (project)`, `plugin`, `none — run kata agent setup claude`, or `unknown — …; the plugin writes none` when the status could not be read; with `contract` on the row shows what the session start decided. The attention hooks the plugin runs work in Claude Code, where the process id Kata asks for is unavailable, and the plugin ends its attention at shutdown before the plan's audit. ([#248](https://github.com/Dangerboi/kata-plugin/issues/248))

#### Plans

- Todo-created child issue bodies link the parent issue and title, while retaining the task phase.
- `start` of a second item says which item went back to pending, and that a delegate spawned on an item starts it.
- The `Kata parent <ref>: no tasks.` line for an automatic parent says how to move the plan to another issue. The `todo` tool's `ref` parameter says a ref from an earlier `kata create` or `kata claim` goes there. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- A subagent that fails before it runs a tool and answers nothing leaves no comment: its issue is rolled back and the lead's next `todo` result says why in one line, with no finding to open. Before, an untracked subagent, or one on a follow-up run, posted `Failed: error` on the plan parent and the lead was told that comment was its finding; a tracked subagent's first run was rolled back with nothing said. Thanks to @salmonumbrella ([#235](https://github.com/Dangerboi/kata-plugin/issues/235)).
- A spawn whose prompt names no plan item or ticket is now told to the lead in the `Agent` call's own result, while there is still time to relaunch it with a name, and the exit does not repeat it. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).
- A prompt that names the plan parent by its ref or its quoted title is no longer told it "named no plan item or ticket", and gets no guess: the delegate stays untracked and its report goes on the parent. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).
- The "looks like" guess for an untracked delegate needs two thirds of an item's title words, not half, so a long prompt that shares a couple of words with a short title gets no guess. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).

### Fixed

#### Plans

- A `kata claim` the lead's shell ran that did not bind (piped, chained with `;`, or that timed out or hit a daemon error after Kata may have applied it) is adopted as the plan parent when the first untracked `Agent` needs one, if Kata shows the issue open and owned by the session's actor and teammate (it is refused when `KATA_TEAMMATE` is set and the claim carried none), so the agent's report lands on it instead of on a second automatic parent. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).
- The `Bash` result of a claim that did not bind carries a hidden `Kata:` line saying so once, with the ref, why and the fix (`todo init` with `ref`, or the bare `kata claim`), so a lead that never calls `todo` still hears it. Thanks to @salmonumbrella ([#233](https://github.com/Dangerboi/kata-plugin/issues/233)).

#### Delegates

- An `Agent` call or teammate whose prompt names a blocked plan item or ticket item still takes nothing (the item stays blocked, unclaimed and unstarted), but its report goes on that item's issue, the ticket for a ticket item, instead of the plan parent, and the next `todo` result names it. A later run of the same agent reports on the same issue. Thanks to @salmonumbrella ([#238](https://github.com/Dangerboi/kata-plugin/issues/238)).
- A subagent that fails with no answer reports the failure's own words (`Failed: There's an issue with the selected model …`) when Claude Code gives them, instead of the code `error`. Thanks to @salmonumbrella ([#235](https://github.com/Dangerboi/kata-plugin/issues/235)).

## [3.0.0] - 2026-12-03

### Added

#### Status

- `/kata status` shows Kata's error code when the inbox read fails (`read failed: project_not_initialized`). Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).

### Changed

#### Requirements

- **Breaking:** the minimum Claude Code is 2.1.334. The plugin switches sessions through `session.load`, which an older Claude Code may not have: 2.1.332 refuses to load the plugin. Update Claude Code. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).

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

- A delegate's report is never posted on a closed issue. A subagent's or teammate's follow-up run after its issue closed no longer adds a `Report from subagent … (after a follow-up)` comment, where it used to post one; the issue stays closed and the report is not recorded. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- The line that tells the lead a subagent marked a ticket done is shorter: it names the subagent and the ticket, says the ticket stays open, and gives `kata close` with the message and `--test` flags. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).
  - The other evidence flags stay in the `todo` description and in Kata's own refusal.

#### Repository content

- The refusal for a call that puts a Kata ref into the repository reads `Refused: this <tool> call puts <ref> into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.` and no longer mentions `KATA_REF_GUARD`; the setting is unchanged and still shown by `/kata status`. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Status

- `/kata status` words the note on an actor Kata has not reported `(not confirmed by Kata yet)`, in place of the long fallback explanation. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

### Fixed

#### Plans

- Under a managed-settings guard (a machine with managed settings or `managed-mcp.json`, or a Team or Enterprise login) a `/branch` shares its source's plan, as it does elsewhere. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).
  - `/clear`, `/resume` and `/branch` switch the plan as soon as Claude Code has bound the new session (its `session.load`), not at the next hook.
- A task named `<ref>: <text>`, the way a ticket item is written, is found by its ref and text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
  - A name copied from an earlier result with its ref after it (`<text> (<ref>)`) is found too.
- The refusal for an unknown task lists each task as the plan shows it, `"<text>" (<ref>)`, so the ref is there to copy. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A ticket item's ref is printed once in the plan, not again after its text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A `todo` `init` with `replace: true` that would remove tasks a subagent holds is refused whole with `init refused: <n> tasks are delegated (<refs>). Wait for them, or append instead.` Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- A task that is completed or abandoned no longer reads `delegated` in the plan. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The line for a drop or removal (`Kata: closed as wontfix. …`) comes before every other line of the result, including the line that says the plan has no open task left. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- `takeover` of a task of a crashed session's automatic parent takes the parent too: it closes with its last task like the session's own, and the result no longer tells the model to close it by hand. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The plan section sent with the next prompt is read from Kata first when a task is open and delegated, so a task a subagent closed shows as done, not `delegated`. Thanks to @salmonumbrella ([#186](https://github.com/Dangerboi/kata-plugin/issues/186)).
  - A read that fails or runs out sends no plan section, rather than one from memory that may still show the task as delegated.
- A delegate's `todo` `done`, `drop` or `block` that names its own assigned issue, by ref or by title, is refused with the Kata command that closes it (and the one that flags it for a person). The refusal comes before a looser match, so a sub-task whose title only contains the issue's title never takes the call; a sub-task with exactly that name does. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- A pending plain task a subagent handed back shows `— handed back by <name>: review its report` in the plan and in the stop reminder, until the lead starts it or another delegate takes it; a ticket item gets no mark. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).
- `/rewind` keeps the record of which plan sections the model holds in step with the conversation: a rewind to before the plan was sent sends it again with the next prompt. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).

#### Delegates

- A subagent's Kata MCP `kata_create` or `kata_comment` call no longer gets a teammate on another MCP server's tool that only looks like it: once that server's `kata_create` or `kata_comment` returns a result that is not Kata's, the plugin leaves its calls alone for the session.
  - A server that has not answered yet, and any server that answers in Kata's shape, keeps the teammate. A failed call changes nothing, unless its error says `teammate` is an unexpected property; another Kata tool such as `kata_show` changes nothing.
- A subagent that runs Kata through a variable set in more spellings is refused with the message to write the call out in full, not Claude Code's bare denial. The plugin reads the variable's value for the program it starts with, inside substitutions and defaults too; a variable set to another program (`K=$(which git)`) stays untouched.
  - A default inside the value: `K="${KATA:-kata} --teammate t"`, and a nested one, `${K:-${J:-kata}}`.
  - A substitution inside the value: `K="$(which kata) --teammate t"`, `K=$(realpath $(which kata))`.
  - A lookup with a fallback or a filter: `K=$(command -v kata || echo kata)`, `K=$(which kata | head -1)`.
- A subagent's rollback no longer waits on the hub before it releases the issue: the subagent's keys clear first, and giving the lead's claim its deadline back has its own bounded wait (5 s, longer when `KATA_HTTP_TIMEOUT` is), so a slow spoke does not hold the lead's queue or leave the issue marked as delegated. A re-time that fails is tried again at the next settle. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- A teammate's turn-end report is posted only when the turn left no comment of its own since its last report and the issue is still open: its own comment and its close are not followed by the same words as a `Report from subagent` comment, and nothing is posted on a closed issue, a teammate's first turn that closes it included, nor for the follow-up run of any delegate. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- A subagent whose turn ends while its own background `Bash` command (`run_in_background`) still runs is treated like a teammate's idle: its report is posted and it keeps its issue, with no `needs-review`, `needs-human` or notice; the turn that ends its run settles it as usual, without a second report. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).
  - Claude Code 2.1.334 shows no row for a waiting agent in its agent list, so the hold comes from the agent's `Bash` call; another turn end is read from the list a moment later, where only `waiting` counts. A next turn or tool call in that moment, or a resume spawn, cancels the decision; a session end, `/clear` or `/resume` decides it at once.
- An `Agent` call with `isolation: "remote"`, and a non-Workflow agent the engine's list does not show once it is spawned (an agent type that sets `isolation: remote` itself), is untracked: it gets no plan task, so no task stays in progress under an agent that never ends, and it does not keep the automatic parent from closing. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).
- A delegate's `kata` commands are read in the folder its spawn set (`cwd`, `~` expanded), or the worktree the engine lists for it, instead of the lead's folder, so a delegate in another repository is not pinned to the lead's project. Thanks to @salmonumbrella ([#180](https://github.com/Dangerboi/kata-plugin/issues/180)).

#### Inbox and attention

- The live inbox works in a folder with no `.kata.toml`: it follows the stream and reads the inbox with a project Kata can resolve, so requests arrive there as they do in a Kata workspace. Thanks to @salmonumbrella ([#196](https://github.com/Dangerboi/kata-plugin/issues/196)).
  - Once a plan exists the reads and the stream name its project, and the stream restarts when the plan appears; before one exists they read every project (`kata inbox --for <address> --all`).
- A request the live inbox delivers into the session is no longer repeated in the next prompt's inbox section the `contract` option adds, and its clear needs no notice of its own. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
  - The request leaves the section only once the host has taken it; one the host refuses stays in the section.
  - `/kata inbox` still lists every request waiting, and after a compaction the section carries the delivered requests again.
- A request the live inbox streams keeps its qualified ref (`demo#c4fz`) and gets its title from the next inbox read, in place of an empty title. Thanks to @salmonumbrella ([#190](https://github.com/Dangerboi/kata-plugin/issues/190)).
- A process that talks to two daemons for one federated project (a spoke and its hub, or a workspace whose `[server]` URL changed) no longer starts the live inbox's stream at the other daemon's event id, which left it silent. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- `kata daemon locate`, which the live inbox uses to tell daemons apart, waits as long as Kata's own `KATA_HTTP_TIMEOUT` when that is longer than its 1.5 s, up to 10 s. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).
- A subagent's hand-back notice goes to the lead's session inbox (`KATA_INBOX_USER` when it is `<actor>/<name>`); without one it goes to `<actor>/<teammate>` when the lead has a `KATA_TEAMMATE`, else to the bare actor's personal inbox as before. A session reads its session inbox, not a person's. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Repository content

- A `Bash` call running `git commit`, `git merge`, `git tag` or `git notes add` with `-F <file>`, `--file <file>`, `--file=<file>` or `-F<file>` (or `-F -` with stdin redirected from a file, for `git commit`, `git tag` and `git notes add`) is refused when that message file names a Kata ref the session works. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).
  - A relative file is read from the folder the Git command runs in; only a regular file of up to 1 MiB is read, so a device, a pipe, and a missing, unreadable or larger-than-1 MiB file are let through.
  - Text a shell command writes to a file is not checked: a message file the same call writes first with `>`, `>>` or `tee` is not read.
- A heredoc or here-string for another descriptor (`git commit -F - 3<<EOF`) and one given to `git merge -F -` (which names a file called `-`) are no longer refused, since Git does not read them as the message. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).

#### Display

- The `todo` card counts done tasks only, like the band, the result and Kata: a dropped task no longer counts as done. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).

#### Status

- `/kata status` shows ` (project <name>)` on the workspace row whenever the folder resolves to a project, a bound folder with no plan yet included. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).
- `/kata status` drops the actor's note once a Kata call has returned the actor. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

## [2.0.0] - 2026-12-03

### Added

#### Settings

- `KATA_AGENTSVIEW_LABELS` set to `off`, `0`, `false` or `no` stops the AgentsView session labels (see Delegates); the default is on. It is a variable only, with no plugin option, read from Claude Code's environment when the mod starts. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).

#### Plans

- A claim, close, create or lookup the agent makes through Kata's MCP tools counts like the same shell `kata` command: an MCP claim becomes the plan parent and drops its TTL, an MCP close tidies the issue, and an issue it only looked at is a ref the ref guard refuses in the repository. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
  - The tools are `mcp__<server>__kata_claim`, `kata_close`, `kata_create`, `kata_show`, `kata_search`, `kata_list`, `kata_next` and `kata_comment`, on any server name, also inside Code Mode.
  - A failed call, a delegate's call and a tool whose result is not Kata's change nothing; a claim by a lead with `KATA_TEAMMATE` set stays unadopted, as in the shell.
  - Kata's `kata mcp serve` is the only server this was run against.
- A subagent's `kata_create` and `kata_comment` MCP calls carry its teammate: the call is rewritten with `teammate` set (overwriting another), and under auto mode refused with the call to make. `kata_claim` and `kata_close` have no teammate field and run as written; a delegate's MCP create is not pinned to the plan's project. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
- `todo` `block` with `evidence: ["pr:<url>"]` parks a task on an open PR: the plugin writes `work.pr_url`, sets `work.attention=needs-human` and the message `Waiting on review of <url>` (then the reason), and no longer leaves the `kata meta set` to the agent.
  - At the start of a resumed session or a fork (also `--fork-session`) the plugin asks `gh pr view <url> --json state` about each parked task's PR, at most 10 different PRs, in the background without holding the prompt. A new session does not sweep.
  - It closes a task whose PR `gh` reports merged, citing `pr:<url>`, and the lead's next `todo` result says so. A `gh` that is missing, not logged in, offline or slow leaves the task parked, and the next start asks again.
  - A task another session holds, or one a subagent holds, is left alone.
  - A `pr:` that is not one `https` URL, or two of them, refuses the `block` and changes nothing; a `block` without `pr:` is as before.
  - A `done` on a blocked task now also clears its attention.
  - A ticket item parked on a PR writes the PR on its ticket, and its sweep close can close the ticket when it was the last open item. The plugin still adds no `needs-review` label.
- While any task is parked on a PR, auto-start never claims a pending ticket item, whichever `todo` op reaches it; a pending plain task still starts. Thanks to @salmonumbrella ([#197](https://github.com/Dangerboi/kata-plugin/issues/197)).
- A new plan task `todo` makes whose title looks like an open issue outside the plan is still created, and the next `todo` result names up to three such issues in a `Kata:` line, suggesting a ticket item (`<ref>: <action>`) if it is the same work. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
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
- A `todo` `done` refused for missing evidence lists, in a `Kata:` line, the passing test commands and the commits the session's Bash calls ran since the task started, which the model may cite as evidence if they prove the work. Thanks to @salmonumbrella ([#149](https://github.com/Dangerboi/kata-plugin/issues/149)).
  - The test commands are `bun test`, `npm test`, `pytest`, `go test`, `cargo test` and the like. A background Bash call is not listed, so a refusal with nothing seen reads as before.
- `todo` `done` accepts `docbank:<node-id|/absolute/path>` in `evidence` and cites the Docbank file as an attachment. Thanks to @salmonumbrella ([#172](https://github.com/Dangerboi/kata-plugin/issues/172)).
  - Kata's `close --docbank` refuses the revision guard and idempotency key every close here carries, so the plugin links the file to the closing issue first (the ticket, when the item's done closes it) and closes with `attachment:<id>`.
  - A failed link refuses the `done` with Kata's error code; a close that fails after a link names the attachment, and a retry reuses it.

#### Delegates

- The lead's next `todo` result, a `view` included, says when a subagent that exited ran untracked and names the open plan item its prompt most resembles. It is told once and only advises: nothing is bound to the item.
  - The line reads `Kata: subagent <name> ran untracked: its task text named no plan item or ticket. It looks like "<title>" (<ref>); name a plan item by its exact title or ref to track it.`
  - Without one clear best match (at least two shared title words, at least half the title, strictly more than any other item) it says to name an item by its exact title or ref.
- The lead's next `todo` result, a `view` included, names each subagent or teammate turn that settled, with the handle of the comment that holds its finding: `Kata: <name> finished <issue>; its finding is <issue>:<suffix>`.
  - The handle is the agent's own last comment, or the report the plugin posted for it, and works from any issue, so the lead can pass it on to a verifier.
  - An agent that failed or was aborted reads `<name> failed <issue>` or `<name> was aborted on <issue>`; a qualified ref gives `<project>#<issue>:<suffix>`.
  - An untracked agent's line names the plan parent its report went on.
  - Each distinct handle is told once, also after a resume; a teammate's later turn with a new report is told again. A lead that never calls `todo` again sees nothing else.
  - Settling reads the issue once more after posting a report; when that read fails there is no line.
- A subagent's issue carries `claude.delegate_session_id`, the id AgentsView lists the subagent's own session under (`agent-` and the engine's agent id), written once the spawn returns. A teammate's issue gets none. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - `claude.session_id` stays the lead's. `kata list --meta claude.delegate_session_id=<id>` finds the issue the subagent worked.
  - It stays on the issue after the delegate hands back or closes it, and goes only when an assignment is rolled back.
- With [AgentsView](https://github.com/kenn-io/agentsview) on `PATH`, sessions carry the issues they work as a `kata` label (`agentsview session label <id> kata=<project>#<id>`), so `agentsview session list --label kata=<project>#<id>` finds the sessions that worked an issue. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - A subagent's own session (`agent-<agent id>`) is labelled with its issue at its first tool use; a delegate that ran no tool, or holds no issue, is not.
  - The lead's session (its session id) is labelled with its plan parent, and with the issues it closes itself: a ticket item marked completed or a `kata close` in its `Bash` tool. Plan tasks, delegates' closes and the plugin's own closes at settlement are not labelled.
  - A Claude Code teammate has no known AgentsView id and is not labelled.
  - The label runs in the background with a 5 s limit and never delays a tool result, a prompt or a turn end; a run that fails or is killed is asked for again, only a succeeded one is kept (at most 64 per session in the process), and a missing `agentsview` is tried once per process.
- A subagent whose spawn prompt names a comment (`c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`) is told to answer it with `kata comment <its issue> --confirm|--refute <handle> --body-stdin` (or `--supersede`) instead of a plain comment, so Kata links the reply and sends the verdict notice.
  - A bare `c:<suffix>` is to be qualified with its issue. Subagents whose prompt names none get nothing extra.
  - A resumed run's prompt cannot be rewritten, so a handle named only in a resume prompt is not told to it.

#### Inbox and attention

- A `todo` result tells the lead when someone replies to a comment one of its subagents left: a confirm, a refute or a supersede, or a plain reply from anyone but that subagent and the lead.
  - The `Kata:` line names the subagent, the replier and the comment, quotes the reply as untrusted data and gives the `kata show … --thread` command that reads it.
  - It comes from Kata's event stream, so a verdict still arrives after the verifier closed its own issue, when Kata no longer lists the notice.
  - With live inbox delivery on, the verdict is also appended to the conversation as soon as it happens, like an inbox request.
  - Without it, the plugin reads the stream when a prompt or a tool result finds a check due (15 seconds after the last one, `KATA_INBOX_POLL_SECONDS`), and only while the lead has subagents.
  - It reads the events of every project and keeps the replies to comments on its delegates' issues, so a delegate in another project is covered; it also arrives under Kata's own inbox adapter. A lead forked from another session reads none of its source's.

#### Status

- `/kata status` adds a note to the inbox line when the address is `<actor>/<name>` and `KATA_TEAMMATE` is unset or differs from `<name>`: Kata sends replies to a comment's `<actor>/<teammate>`, so the lead needs `KATA_TEAMMATE=<name>` to receive them. Shown under Kata's own hook too.
- `/kata status` says what Kata's hook supplies instead of assuming it. With the contract left to Kata (the `contract` option off, or on with Kata's hook found), the contract line, and the inbox line when the live inbox is off, read `kata agent-hook status claude --json` and show `kata hook (user)`, `kata hook (project)`, `none — run kata agent setup claude` or `unknown — <reason>`. A `versions` row shows the plugin's, Claude Code's and Kata's versions, and the reply ends with `More: kata doctor`. Thanks to @salmonumbrella ([#163](https://github.com/Dangerboi/kata-plugin/issues/163)).

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.24.0, the release every plugin was tested with. Upgrade Kata to 0.24.0 or later; an older Kata now gets the upgrade message (`unsupported_version`). The install guide holds one table of the host and Kata versions.

#### Settings

- **Breaking:** Close transcripts follow Kata's `[close.transcript]` config instead of being forced on. Thanks to @salmonumbrella ([#156](https://github.com/Dangerboi/kata-plugin/issues/156)).
  - The plugin no longer sets `KATA_CLOSE_TRANSCRIPT_ENABLED=true`, so `enabled = false` in Kata's config, global or per project, stops it recording a session on a close.
  - It still passes the session's agent and id, and passes `KATA_CLOSE_TRANSCRIPT_ENABLED` on only when the environment that launches Claude Code sets it.
  - Users who never configured transcripts stop getting them: set `enabled = "auto"` under `[close.transcript]` in Kata's config to keep them ([Record agent sessions on closes](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/record-session-transcripts.md)).

#### Contract

- With the `contract` option on, the mod reads `kata agent-hook status claude --json` once when a session starts and behaves as if the option were off when Kata's contract hook is configured for the user or the session's project, so the contract is read once. A read that fails keeps the option's behaviour. Thanks to @salmonumbrella ([#152](https://github.com/Dangerboi/kata-plugin/issues/152)).
- A delegate's spawn prompt no longer carries the contract: its assignment already names its issue, the comment command and the close command (or says it has no Kata issue), and Kata's own hook gives a subagent no contract. Thanks to @salmonumbrella ([#152](https://github.com/Dangerboi/kata-plugin/issues/152)).

#### Plans

- After a `todo` `block`, the result says which task auto-start began (`Started "<task>" next.`). Thanks to @salmonumbrella ([#197](https://github.com/Dangerboi/kata-plugin/issues/197)).
- `todo` `done` with a message under 40 characters keeps the message and gains the evidence (`; verified by <evidence>`) and the task title, instead of being refused.
  - The text Kata receives must still reach 40 characters; a blank message or missing evidence is still refused.
  - This applies to a ticket item's note and close, a retried close and a local plan replayed after an outage.
- Plan tasks and the automatic plan parent take Kata's default priority (`[create].default_priority`) instead of none, so `kata next` ranks them with the user's other tickets. A `[create]` section Kata rejects now fails the create and `todo` reports Kata's message, where it used to pass unnoticed.
  - Plan tasks made by an earlier version stay unprioritized; replaying them still finds the same issue.
- A `todo` plan marks a task delegated to an `Agent` with the delegate's name (`— delegated to <name>`), a ticket item it holds included. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The end-of-turn reminder lists only tasks the lead can act on, and is not sent when every open task is delegated or held by another session. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The Stop reminder is plain text without `<system-reminder>` tags, which Claude Code escapes: the list of open tasks and one line of instruction. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The plan section no longer follows every `todo` call, and no longer comes again after a plugin reload or a subagent's compaction. Thanks to @salmonumbrella ([#151](https://github.com/Dangerboi/kata-plugin/issues/151), [#152](https://github.com/Dangerboi/kata-plugin/issues/152)).
  - A `todo` result already holds the whole plan, so the next prompt carries a plan section only when the plan changed some other way: a delegate closed or handed back its task, the person used `/todo`, or Kata changed.
  - What the model holds is kept in the session's state, so a plugin reload or update sends neither the plan nor the contract again.
  - A compaction of the main conversation that lands while a prompt or a `todo` call is being sent, or a `todo` call the person interrupts, does not mark the plan or the contract as held, so the next prompt sends what the model never saw.
  - Only a compaction of the main conversation sends them again; a subagent's or fork's compaction, and one computed ahead of time that installs nothing, leave them alone.
- An `Agent` the lead does not track is no longer shown the `todo` tool: the lead, a delegate with an assignment and one whose assignment is still undecided keep it. The tool could only be refused to the others, and its description was sent with each of their requests. Thanks to @salmonumbrella ([#160](https://github.com/Dangerboi/kata-plugin/issues/160)).
- The `todo` tool's description is about 295 words, down from about 870: it is sent with every request, so it keeps task identity, evidence, blocking, ticket items and the issue an `Agent` is assigned. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The rarer rules (`replace: true`, `takeover: true`, the claims the plugin holds, hand-backs, the local plan) are said by the refusal or result line a call meets, and are in the reference.
  - For a plan item the description rules out the manual `kata create`, `kata claim` and `kata close` of the Kata contract, which `kata agent setup claude` or the `contract` option puts in the prompt, and points at the contract for the rest of Kata.
- A close Kata's sibling throttle refused is retried with `--dry` first, so a refused retry writes no `close.throttled` event, and the plugin sends the real close only when the dry run passes. Thanks to @salmonumbrella ([#168](https://github.com/Dangerboi/kata-plugin/issues/168)).
  - The wait before each retry starts at 60 seconds, doubles after every refusal up to 15 minutes, and survives a restart; a close due sooner is not held up by a longer wait.
  - A drain stops retrying a parent's other tasks after the first refusal under that parent.
  - This covers task closes, held ticket closes and the automatic parent's close.
  - The `todo` result says the close is deferred under Kata's sibling throttle and the plugin retries until the throttle window clears, instead of naming 60 seconds.
- A plan task of a later phase is blocked in Kata by the open plain tasks of the nearest earlier phase, written when `todo` creates it, so `kata ready` and `kata next` no longer list the second phase's tasks as ready beside the first's. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - A one-phase plan, a ticket item and a task appended to the first phase get no links; `rm` frees a task's dependants even when Kata defers its close.

#### Delegates

- A `todo` view carries the one-time `Kata:` lines the lead is owed (a delegate's finding, an untracked delegate, a verdict, a look-alike) and counts them as told, so the next result does not repeat them. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).
  - The user's `/todo` shows and uses up none.
- A bound delegate's assignment states the `kata` command prefix once, then the comment, close and leave-open rules, and names the evidence kinds, says not to change the actor (no `--as` or `KATA_AUTHOR`) and how to set attention. Thanks to @salmonumbrella ([#164](https://github.com/Dangerboi/kata-plugin/issues/164)).
  - It is held in the delegate's context for its whole run. The open-PR rule is a short clause that names the `work.pr_url` command.
- A subagent's follow-up report, and the note that it exited without closing its issue, are posted as replies to its earlier report, so `kata show --thread` reads them as one conversation. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Kata refusing a reply (its target is gone, an equal reply is already there, the issue is closed) posts the same text as a plain comment; an outage is retried as before.

#### Inbox and attention

- A reply notice says who confirmed, refuted or superseded which of the session's comments, or replied to it, in the turn it starts and in the `<kata_inbox>` row. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - It reads `fleet/verifier-1 refuted your comment c:qnb1mp on demo#xvfk (reply cq8s:52q392 on demo#cq8s)`, then `Read it: kata show demo#xvfk --thread c:qnb1mp`.
  - The plugin reads the notice's issue once to find the comment; a failed read keeps the old text and adds `Read it: kata show <issue> --thread <reply uid>`.
  - Handles are Kata's own, six characters or longer: Kata lengthens a comment's suffix until it is unique in the project. The notice prints the handle `kata show` gives the comment it reads; a verdict prints that handle for the comment it answers, and its own reply by the handle that lookup read, else by the last six characters of the uid.
  - The sender's teammate shows in the notice's header.

### Removed

#### Delegates

- The plugin no longer makes an issue for an `Agent` run that has no plan item or ticket: the closed `<namespace>.mission` issue it made as `done` with `external:subagent-run` evidence. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - Sessions saved by an earlier version keep theirs, and the plugin still reads them.

### Fixed

#### Plans

- A `todo` call whose input breaks the tool's schema (for example `items` as `[["a"], ["b"]]`) is refused with the field named and nothing changed, instead of failing with `content.trim is not a function` and leaving the plan unavailable for the session.
- A `claude --resume <id> --fork-session` fork shares its source's plan: it binds as a fork of the session its transcript names, with the same plan parent and tasks, instead of starting a plan of its own. Thanks to @salmonumbrella ([#155](https://github.com/Dangerboi/kata-plugin/issues/155)).
  - This needs Claude Code 2.1.333 or later, the source's saved record and a source that completed a turn; older versions and a missing record start a plan of their own as before.
  - Claude Code's `classic.SessionStart` of source `fork` in a new process waits for the hook that binds first.
- A `/branch` in a running process shares its source's plan: the fork's own id, named in `session_id` of its `classic.SessionStart`, binds as a fork of the source once a hook shows it. Thanks to @salmonumbrella ([#193](https://github.com/Dangerboi/kata-plugin/issues/193)).
  - That hook still reports the source's session id. A `/clear` before any hook shows the fork starts fresh; a `/resume` or a second `/branch` binds the fork first, then goes on from the session it names.
- A fork that starts a process on a source's automatic parent that is already closed leaves it closed and starts a new automatic parent, as a resume does, instead of binding the closed one.
- An automatic parent whose children include one closed as duplicate or superseded, or as an audit that found nothing to change, closes. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Duplicate and superseded children count as closed without proof, like wontfix ones, and the parent no longer carries their evidence kinds, which Kata rejects under `done`.
  - A parent whose children are all audits closes as an audit, with their reviewed paths.
- An automatic parent carries a child's attachment evidence into its own close instead of staying open for review. Thanks to @salmonumbrella ([#170](https://github.com/Dangerboi/kata-plugin/issues/170)).
  - It copies the child's recorded attachment to the parent and cites it; for a child in another project it cites the attachment by child issue, id and name.
- An automatic parent whose only closed children are tasks closed without proof and legacy mission issues closes as `wontfix` at the session end, with a message that it held no proven work, not as `done`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - A legacy mission issue is one an earlier version made for an untracked run; an open one is closed as `wontfix`.

#### Delegates

- A delegate that plans under its own issue with `todo` and finishes the plan is told in the result that the issue stays open and that it closes it itself, unless its lead told it to leave the issue open; the plan tool never closes it, and the delegate used to finish with the issue open and no word of it.
- A subagent that runs Kata through a variable (`K="kata …"; $K …`, `K=$(command -v kata)`, `K=(kata …); "${K[@]}"`, `${K:-kata}`) is refused with a message to write the call out in full.
  - Claude Code matched no `Bash(kata *)` rule against it and denied it with a bare "permission denied", after which the subagent gave up with its issue open.
- An `Agent` delegate's `kata` call keeps the plan's `--workspace` and `--project` only when it targets the plan. Thanks to @salmonumbrella ([#169](https://github.com/Dangerboi/kata-plugin/issues/169)).
  - `kata init` and `kata doctor`, a call with `--daemon` or a `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` assignment, and a call run in a folder whose `.kata.toml` names another project are left as written, so a delegate's `kata init` in a scratch repository no longer binds the lead's workspace.
  - A folder is told by the call's `cd` and `--workspace`; a leading `~` is the home folder.
  - A call after a `kata init` in the same command and folder is left as written too.
  - A delegate bound to a ticket of another project keeps the pin in the lead's workspace.
  - `--teammate` is still added to every call.
- A teammate that goes idle between turns keeps its issue. Thanks to @salmonumbrella ([#157](https://github.com/Dangerboi/kata-plugin/issues/157)).
  - Its turn end posts the turn's report but no longer raises the "exited without closing" comment, `needs-review` or `needs-human`, and the issue stays assigned to it until it is stopped, the session ends or the issue closes.
  - A delegate whose issue was handed back or settled and that then starts a turn or calls a tool is taken up again the way a resume does: its issue is re-assigned unless it closed meanwhile (the report then goes on it as a comment), the hand-back's `needs-review` label, flag and notice are cleared, its `todo` works again, and its next turn end is reported.
- An `Agent` delegate that runs without a plan item or ticket has its report posted as a comment on the plan parent, headed `Report from subagent <name>`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - The plugin makes no completion claim for a run it cannot vouch for.
  - A plan with no parent still gets its automatic parent for the comment, which closes as `wontfix` at the session end if no plan task was added under it.

#### Inbox and attention

- The live inbox asks for the session's actor again with each read and each event, instead of keeping the first answer for the whole session. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).
  - A daemon that takes the actor from the token no longer makes the session drop every request once a plan exists.
- `/kata status` marks the actor as the local fallback (`KATA_AUTHOR`, `USER` or git) when no plan exists yet, because Kata has not reported it. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).

## [1.4.1] - 2026-12-01

### Fixed

#### Plans

- A todo item that names a ticket this session's own `Agent` delegate holds or has closed joins the plan instead of being refused with "belongs to a delegate".
  - While the delegate holds the ticket, the lead writes nothing to it and does not start it, and `todo done` stays refused.
  - The item ends completed once the delegate closes the ticket, also when the delegate closed it before the item was listed.
  - A ticket another session's delegate holds is still refused.

#### Delegates

- An `Agent` delegate whose task text says "leave the Kata issues open" (plural) is handed back quietly, as with "leave the Kata issue open", instead of getting the full hand-back with `needs-human` and `needs-review`. A refusal such as "do not leave the Kata issues open" still wins.

## [1.4.0] - 2026-12-01

### Changed

#### Plans

- A `kata claim` makes its issue the plan parent only of the session's first plan, so a claim made once the plan has had a task or ticket item no longer replaces the parent and strands the plan's tasks under the old one.
  - The plan keeps its parent, whether `KATA_REF`, an earlier claim or the one the plugin made for the session, and the claimed issue is still kept for the session: its claim expiry is dropped.
  - A parent the plugin made for an `Agent`'s run, with no plan under it, is still replaced by a claim made before the first plan.
  - Removing every task does not reopen the plan to a claim.
  - A plan that holds no ticket items starts over when its parent was deleted or the session started on a closed automatic parent, and is open to a claim again from the plugin's next read of the plan.

#### Delegates

- The mission issue of an untracked `Agent` delegate closes as `done`, not `audit-no-change`.
  - The evidence is `external:subagent-run`, and the message says the mission records the delegate's run and that any change it made is the lead's to verify, so one close is true of research and implementation runs alike.
  - An automatic parent whose children are only missions closes the same way.

### Fixed

#### Plans

- The shell reader reads `$$'…'` as the process id followed by an ordinary quote, so a claim, an `Agent` delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader leaves redirections (`>log`, `2>/dev/null`, `> log`, `{fd}>file`, `0<<<word`, `< <(cmd)`) and their targets out of a `kata` or `git` call's arguments wherever they sit, and keeps an empty argument written next to one (`''>log`), so a claim, an `Agent` delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader reads `$'…'` and `$"…"` words as the text the shell makes of them (`\n`, `\t`, `\xHH`), so a `cd` into such a folder, an `Agent` delegate's `--as` refusal and the ref guard's `git commit` message check act on what the command runs.
- An issue the plugin worked that is closed outside the mirror (a person, a delegate, your `kata close`) and that is still yours (its owner and teammate unchanged) ends with `todo.status` set from its close reason (the next `todo` call or end of a turn finds it; Claude Code does not clear it as your `kata close` runs; the ticket of an item that is no longer open is read once more and then at the next session start).
- An `append` or `init` made only of ticket items no longer reopens the plan's closed automatic parent.
  - The parent's audit no longer closes it again right after.
  - An item that creates a plan task still reopens it.
- A session that starts on a closed automatic parent (`claude --resume` or `/reload-plugins`) no longer puts new work under it.
  - The next plan task, mission or `Agent` spawn starts a new automatic parent, and the closed one stays closed as you left it.
  - A `/branch` after a `claude --resume` or `/reload-plugins` on a closed parent leaves it closed too, instead of reopening it for a plan task.
  - After a resume the next `init` starts the new parent; `append` still says there is no plan yet, as in a fresh session.

#### Delegates

- The mission issue of an untracked `Agent` delegate is titled from the first line of its task that says something.
  - Fenced code blocks, lines of only markdown markers, table rows written with a pipe at each end, `<tag>` lines, one- or two-word headings, emphasised or colon-ended labels of one or two words (`# Target`, `**Context:**`), lines that hold only pointers (a token with a slash or backslash, a URL or a Kata ref, or a label such as `Brief:`, `Checkout:` or `Ticket:`) and the delegate's name are skipped.
  - A heading with content (`# Fix the crash`) gives its text; a list marker and emphasis that wraps the whole line are dropped, and the text after pointers that end a sentence or clause is the title.
  - A long title is cut on a word boundary when one is near the limit.
- A delegate started with the `Agent` tool whose task text says "leave the Kata issue open" and that exits normally with its issue open is handed back quietly: its report comment stays, and the issue gets no `needs-human`, no `needs-review` label and no request to the lead.
  - The request survives a resume of the lead. A delegate that failed or was aborted still gets the full hand-back, and so does one whose text refuses the phrase, that is a negation directly before it such as "do not leave the Kata issue open" (a refusal wins over a request). A later run keeps the request unless its new text says the phrase or refuses it.
- A closed issue a delegate left marked, with no unfinished delegate of the session holding it, is returned to the lead at the next plan read.

#### Inbox and attention

- A `needs-human` or `stuck` flag the plugin wrote on an issue that is then closed outside the mirror and is still yours (a hand-back's, or a blocked item's) is set back to `ok` without its message, and the hand-back's request to the lead is cleared.

#### Repository content

- The ref guard lets writes and edits inside a `.git/` directory below the folder the session works in through, a nested repository's included, since git never commits anything there.

## [1.3.0] - 2026-11-29

### Added

#### Inbox and attention

- `KATA_CONTRACT_SOURCE` (or the `contractSource` option) names a file whose text replaces the Kata contract the mod adds with `contract` on. Thanks to @salmonumbrella ([#101](https://github.com/Dangerboi/kata-plugin/pull/101)).
  - A relative path is read from the session folder and must stay inside it, and a path starting with `~/` from the home folder; use an absolute path otherwise.
  - A file that does not exist gets one warning and the built-in contract. In a folder with a `.kata.toml`, a file Kata refuses (a folder, an unreadable or non-UTF-8 file) gets one warning naming the file and Kata's reason; without one it gets none.
  - The session keeps the contract it first gets: start a new session after editing the file or correcting its path.
- `/kata inbox` shows the trusted inbox as the next prompt would carry it, as display-only text. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - It delivers nothing and changes no prompt. It answers in the main session only.
  - With `contract` and `liveInbox` both off, the inbox line says Kata's agent hook supplies it.

#### Display

- `/kata status` shows this session's Kata state as display-only text: workspace, actor, teammate, inbox address, refs, contract and settings. Thanks to @salmonumbrella ([#111](https://github.com/Dangerboi/kata-plugin/pull/111)).
  - The workspace line says Kata is unavailable when a call made at that moment fails. The contract line gives the reason when its fetch failed, and the custom source when one is set.
  - It also shows trusted and foreign request counts and the settings that change behaviour, the contract source among them.
  - Another word prints the usage line. It answers in the main session only and draws nothing between commands.

### Changed

#### Requirements

- Tested with Kata 0.24.0. The minimum stays 0.23.0.
  - Kata 0.24.0 upgrades its SQLite schemas 51 through 55 in place, and older binaries cannot open schema 54. Back up `~/.kata` first if you may need to go back to an older Kata.
  - A 0.23 `kata` refuses a 0.24 daemon. Remove stale `kata` binaries from your `PATH`, and update a `kataExecutable` that points at an old copy.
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

#### Repository content

- The ref guard knows more refs. A `<project>#<id>` of the workspace project (from a version 1 `.kata.toml` as `kata init` writes it, else the plan parent's) counts before any of its issues is known. Thanks to @salmonumbrella ([#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
  - Each `kata` command in a lead's `Bash` call teaches, before it runs, every argument that is a whole qualified ref, the bare id it takes as an issue and the project it runs under, so `kata comment q7x2 -m done && git commit -am "fix q7x2"` is refused.
  - A `kata show`, `create`, `next` or `claim` the lead runs alone teaches only the issue it prints as a ref.
  - Every other ref in its output (linked issues, children, the parent, refs in the text) and every ref `kata list` or `kata search` prints teaches only its project, so such a bare id stays an ordinary word.
  - A failed command and the output of a chained command teach nothing. The mod now reads the `Bash` result's `stdout` for this.

### Fixed

#### Settings

- An empty `KATA_CLOSE_TRANSCRIPT_ENABLED` in Claude Code's environment is passed to Kata as empty, so Kata's config decides whether a close records the session, per-project entries included. It was read as unset, so the plugin sent `true`.

#### Plans

- A session's automatic parent whose automatic-parent mark was never written (Kata failed or the session stopped before it landed) is closed from its children's evidence once the work settles, as it already counts as the session's parent when the session starts again; it no longer stays open.
- `kata claim --ttl 2h <ref>` and the other `kata` options that take a value are read as option values, so the ref is the issue a claim adopts as the plan parent (not `2h`), and a delegate's `kata` call in `Bash` is rewritten around them. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106), [#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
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
- A `kata` call inside a command substitution in a double-quoted string, such as `echo "$t: $(kata show $t)"` or `REF="$(kata create …)"`, is read like one outside quotes: an `Agent` delegate's call there gets its teammate, `--as` or an identity assignment there is refused, and the lead's `kata close` there gets its transcript.
- A `kata` command behind `nohup`, `exec`, `timeout`, `env`, `command` or `time` (with their common options) is handled like a bare one. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
  - An `Agent` delegate's command gets its `--teammate`, `--workspace`, `--project` and close transcript and refuses `--as`, and the lead's close gets its transcript.
- An `Agent` delegate's `Bash` call is refused when it assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER`, because the mod sets a delegate's identity. Thanks to @salmonumbrella ([#98](https://github.com/Dangerboi/kata-plugin/issues/98)).
  - Refused: a `kata` command that assigns one as a prefix (also behind `env`), and a call that sets one in a way that outlives it (a bare assignment, `export`, `declare`, `typeset`, `readonly`, `local`).
  - `env -u` and a prefix on another command are allowed.

#### Inbox and attention

- `KATA_CLAUDE_LIVE_INBOX` turns live delivery off when it is `off`, `false` or `no`, as it does for `0`; before, only `0` did.
- The live inbox shows nothing until its first read of the pending requests succeeds, and it retries a malformed first read until it lands. Thanks to @salmonumbrella ([#112](https://github.com/Dangerboi/kata-plugin/pull/112)).
  - Requests that existed at session start are no longer missed, and an empty or partial inbox is no longer shown first.
- With the `contract` option on, a failed Kata contract fetch is no longer silent. Thanks to @salmonumbrella ([#107](https://github.com/Dangerboi/kata-plugin/pull/107)).
  - Until a fetch succeeds, `<kata_contract>` names the reason and tells the model to run `kata quickstart --format contract` (with the configured Kata executable in place of `kata`), and the main session shows one warning toast with the reason, once per session. Each prompt retries the fetch.
  - A folder without a `.kata.toml` (empty contract), an incompatible Kata and an unreachable or timed-out Kata stay quiet, as before, and so does a custom source Kata refuses in a folder without a `.kata.toml`.
  - When `KATA_CONTRACT_SOURCE` (or the `contractSource` option) is set, the warning names the source and Kata's reason, and the section tells the model to read that source instead of running `kata quickstart --format contract`.
  - The contract fetch now waits up to 10 seconds instead of 1, so a slow Kata still delivers one in the background; the main prompt still waits 250 ms, and a delegate's prompt up to 1 second, on the contract.

#### Repository content

- A `kata` command after a `<<-` heredoc whose closing line is indented with tabs, as Kata's comment example writes it, is read again instead of being dropped with the rest of the command, and the heredoc's tabs are stripped from its text.
  - The transcript pair is added to a `kata close` that follows such a heredoc.
  - The reference guard checks a `git commit -F - <<-EOF` message written that way.
- The ref guard also reads more `git` messages, so a Kata ref the session works is denied there too. Thanks to @salmonumbrella ([#104](https://github.com/Dangerboi/kata-plugin/pull/104)).
  - It reads `git commit` and `git tag` `--trailer` values, the messages of `git merge`, `git tag` and `git notes add` or `append`, and a heredoc or here-string message read with `-F -`, `-F /dev/stdin` or `--file=/dev/stdin`.
- The ref guard also checks a `Bash` `git commit` behind `nohup`, `exec`, `timeout`, `env`, `command` or `time`. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
- The ref guard also checks `MultiEdit` calls.
- `KATA_REF_GUARD` turns the ref guard off when it is `false` or `no`, as it does for `off` and `0`; before, those two values left the guard on.

#### Display

- A plan band or toast that fails to update now leaves a line in the debug file.

## [1.2.0] - 2026-11-26

### Added

#### Repository content

- A `Write`, `Edit`, `NotebookEdit` or `Bash` `git commit` call that adds a Kata ref the session works to a file under the project folder or to a commit message is denied, for the lead and its delegates, and the reason tells the model to describe the behaviour instead. Kata refs only resolve in the local tracker.
  - Turn it off with the `refGuard` option or `KATA_REF_GUARD=off` (or `0`).
  - The mod reads `HOME` to resolve a leading `~` in a path the guard checks.

### Fixed

#### Inbox and attention

- A request's text can no longer close the `<kata_inbox>` section or open a tag: `&`, `<` and `>` are written as `&amp;`, `&lt;` and `&gt;` in the mod's section (with the `contract` option on) and in a live delivery.

## [1.1.0] - 2026-11-23

### Added

#### Install and update

- The plugin folder has a listing icon and a README that lists what the mod runs, changes, sends and stores, for Anthropic's plugin directory.

### Fixed

#### Plans

- Restarting a closed task you own with `todo` reopens it, instead of failing with "no longer owned" when Kata cleared the owner on close.

## [1.0.0] - 2026-11-18

### Added

#### Requirements

- Tested with Claude Code 2.1.326 and Kata 0.23.0. The mod API is early access, so a later Claude Code release can need a plugin update.

#### Install and update

- The `kata-cc` plugin installs from the repository's marketplace with `/plugin install kata-cc --marketplace Dangerboi/kata-plugin`, or `claude plugin install kata-cc@kata-plugin` from a shell. It has no npm package: updates come from `claude plugin marketplace update kata-plugin` and `claude plugin update kata-cc@kata-plugin`, and reach an installed copy when the plugin's version moves.
  - To replace the earlier Claude Code adapter, `kata@kata-plugin` 0.2.0, run `claude plugin uninstall kata@kata-plugin`, then `claude plugin marketplace update kata-plugin` and `claude plugin install kata-cc@kata-plugin`. With both installed, a delegate's work is recorded twice.
- The options `liveInbox`, `contract`, `kataExecutable` and `debugFile` are declared by the plugin and set with `/plugin configure` or `--config KEY=VALUE`, each with an environment variable where there is one (`KATA_CLAUDE_LIVE_INBOX`, `KATA_CLAUDE_EXECUTABLE`, `KATA_CLAUDE_DEBUG`). Claude Code prints `4 userConfig options not yet set` after an install; nothing has to be set.

#### Plans

- A Kata-backed `todo` tool replaces `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate` and `TodoWrite`, with the same ops, ticket items and closing rules as omp. Each prompt carries the plan, and every close records the lead's session.
  - A `kata close` the lead or a delegate runs in `Bash` records it too, and keeps the permission an allow rule such as `Bash(kata *)` gives the command the model wrote.
  - A session's plan survives `/resume`, `/clear` and `/branch`, and what a session left owing is finished when it is resumed. The session end has 1.5 s, so work that does not fit waits for the resume.
  - A session that ends with a task still open keeps its saved plan for `claude --resume`, whether its parent is automatic or explicit, its items are tickets or the plan is session-local. A fork made in the session starts with its source's plan; `claude --resume <id> --fork-session` names no source to the plugin and starts from a plan of its own.
  - Kata's contract, inbox and session attention come from `kata agent-hook install claude`; the plugin adds the contract only with `contract` on.

#### Delegates

- `Agent` subagents, Workflow agents and teammates take the plan item or ticket their task names as their assignment, and their `kata` commands in `Bash` run under their own teammate. Under auto permission mode the plugin denies such a command with the exact command to run, because Claude Code refuses a rewrite there.
  - Code Review workflows and a Workflow agent's stall retries are untracked.
  - The waits for an assignment share the spawn hook's 10 s, so a slow Kata starts the agent without its assignment instead of overrunning the hook.

#### Inbox and attention

- The main session follows the session inbox live and delivers each request without waiting for a prompt; one that arrives in a turn's final step rides the next turn. Either `liveInbox` off or `KATA_CLAUDE_LIVE_INBOX=0` turns it off.

#### Display

- The plan band above the prompt, a checklist card under each of the lead's `todo` calls, `#` ticket completion and `/todo` show the plan in the terminal UI.
  - The card shows the result's notice (a deleted parent, a close Kata deferred). A session-local plan draws no band and no card.
  - A loaded ticket list answers `#` completion at once; only the first fill waits, 400 ms at most.

#### Development

- `bun run validate:claude` and `bun run test:claude` run `claude plugin validate` and `claude plugin test`, and `bun run smoke:claude` runs a real headless `claude -p` on haiku against a throwaway Kata store. The smoke run needs a Claude Code login and is paid; none of them runs in CI.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.14.0...HEAD
[3.14.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.13.0...claude-code-v3.14.0
[3.13.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.12.0...claude-code-v3.13.0
[3.12.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.11.0...claude-code-v3.12.0
[3.11.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.10.0...claude-code-v3.11.0
[3.10.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.9.0...claude-code-v3.10.0
[3.9.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.8.0...claude-code-v3.9.0
[3.8.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.7.0...claude-code-v3.8.0
[3.7.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.6.0...claude-code-v3.7.0
[3.6.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.5.0...claude-code-v3.6.0
[3.5.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.4.0...claude-code-v3.5.0
[3.4.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.3.0...claude-code-v3.4.0
[3.3.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.2.0...claude-code-v3.3.0
[3.2.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.1.0...claude-code-v3.2.0
[3.1.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v3.0.0...claude-code-v3.1.0
[3.0.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v2.0.0...claude-code-v3.0.0
[2.0.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.4.1...claude-code-v2.0.0
[1.4.1]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.4.0...claude-code-v1.4.1
[1.4.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.3.0...claude-code-v1.4.0
[1.3.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.2.0...claude-code-v1.3.0
[1.2.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.1.0...claude-code-v1.2.0
[1.1.0]: https://github.com/Dangerboi/kata-plugin/compare/claude-code-v1.0.0...claude-code-v1.1.0
[1.0.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/claude-code-v1.0.0
