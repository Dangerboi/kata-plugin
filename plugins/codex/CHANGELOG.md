# Changelog

`kata-codex` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and releases on `codex-v<version>` tags. Versions use semantic versioning.

## [Unreleased]

**The lead now closes tickets.** When a subagent finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it. Tickets that subagents used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on`, in the environment Codex starts its hooks with, keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - Codex renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, an `update_plan` changes nothing on the ticket and Codex is told once to claim it again.
  - A close the plugin still owed is dropped. After a new claim Codex closes the ticket again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.24.0). Upgrade Kata before you update the plugin, then rerun `kata agent-hook install codex`; an older Kata is refused with the upgrade message.
  - kata-codex 0.10.0 is the last version for an older Kata. To stay on it, run `codex plugin marketplace remove kata-plugin` if you have the marketplace, then `codex plugin marketplace add Dangerboi/kata-plugin --ref codex-v0.10.0` and `codex plugin add kata-codex@kata-plugin`.

#### Delegates

- A subagent that works a ticket step reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan task still closes that itself.
  - A close the subagent tries on the ticket is refused, in `Bash` (the whole command) and through Kata's MCP `kata_close`.
  - When the subagent has ended, the ticket gets the `needs-review` label and the lead's inbox a request, with no `needs-human` flag. The lead is told once, with the `kata close` command.
- A subagent's Kata MCP claim, close and other issue writes carry its teammate from its first call. Before, they went as written until the plugin had read Kata's version. A server that refused the field on one of them is still left alone for 10 minutes.

## [0.10.0] - 2026-12-27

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

- The stop reminder no longer lists a pending task that waits on an open one, such as one linked with `kata edit --blocked-by`, and none is sent when nothing else is left. A task in progress is still listed. Thanks to @salmonumbrella ([#891](https://github.com/Dangerboi/kata-plugin/issues/891)).
- After an `update_plan` whose hook was cut off before it saved what it had made, a finished step stays finished. Before, a step of a session's first plan that was closed since got a second issue, and a new plan that repeats a finished step reopened the finished issue instead of making its own.
- A step whose issue was never created because an `update_plan` hook was cut off now gets one, also when the list has it completed by then. Before, it could be stored as done with no issue and no word of it.
- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.
- A resume, clear or compaction, or a subagent's thread restart, whose hook never gets the session's lock, or is cut off before it saves, is no longer lost: the lead is sent what it was told again with its next prompt, and a subagent its assignment and inbox with its next start or prompt. Before, they still counted as sent.

#### Delegates

- An earlier answer of a subagent that could not be posted is now a comment of its own, posted ahead of the next report, also when that run commented for itself or the issue has closed. Before, it was joined to the next report, and lost when that one was not posted.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- A subagent's report whose post failed after Kata had taken it (a timeout, say) is no longer posted a second time after the subagent goes on.
- While a subagent is being started on an item, an `update_plan` that completes it or leaves it out is refused and told to try again; before, the refusal asked for a close, and a ticket item's completion went through. One that starts it is let through and writes nothing to it until a later list finds that no subagent took the item.

## [0.9.0] - 2026-12-24

### Added

#### Plans

- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).
- When a session starts or is resumed, the plugin asks `gh` about the pull requests its finished steps wait on, at most ten a start, and the next start goes on with the rest. The agent is told once which were merged, so that it closes those steps, and which were closed without merging. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).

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
- The reminder tells ticket steps apart and says to leave their ticket open for its review. Thanks to @salmonumbrella ([#533](https://github.com/Dangerboi/kata-plugin/issues/533)).
- A session that is resumed or forked after its plan was finished goes on under the same parent: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Contract

- With `KATA_CODEX_DELEGATES=off` the lead is no longer told that any spawn name becomes a plan item. Thanks to @salmonumbrella ([#780](https://github.com/Dangerboi/kata-plugin/issues/780)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- When the list leaves out a finished step that waits on its pull request, the agent is told that its issue stays open. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A step Kata refused to create is told to the agent, tried again with the next list, and cannot be marked completed while it has no issue. Thanks to @salmonumbrella ([#498](https://github.com/Dangerboi/kata-plugin/issues/498), [#499](https://github.com/Dangerboi/kata-plugin/issues/499)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- A forked session (`codex fork`) goes on with the plan of the session it was forked from, instead of starting a second plan with copies of every step. Thanks to @salmonumbrella ([#761](https://github.com/Dangerboi/kata-plugin/issues/761)).
- A question that ends in a closing quote, bracket or Markdown mark, or in a question mark of another script, is not followed by a reminder to go on working. Thanks to @salmonumbrella ([#607](https://github.com/Dangerboi/kata-plugin/issues/607)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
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
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A finished item sent again with a changed or annotated title is not to be added again as new work. Thanks to @salmonumbrella ([#734](https://github.com/Dangerboi/kata-plugin/issues/734)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A step whose issue was renamed or moved in Kata stays that step: it can be finished, dropped and reworded, and it is not ticked while its issue is open. Thanks to @salmonumbrella ([#741](https://github.com/Dangerboi/kata-plugin/issues/741), [#742](https://github.com/Dangerboi/kata-plugin/issues/742)).
- Removing or renaming a step a subagent works on is refused with the reason, instead of being ignored. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A shell command that has nothing to do with Kata makes no Kata call unless a check of the session inbox is due, and a claim or plan update makes fewer. Thanks to @salmonumbrella ([#747](https://github.com/Dangerboi/kata-plugin/issues/747)).
- An accepted `update_plan` whose hook ran out of time waiting for the session is kept and written to Kata by a later hook. Thanks to @salmonumbrella ([#501](https://github.com/Dangerboi/kata-plugin/issues/501)).
- A step whose create was cut off or got no answer is not made a second time when its issue was closed meanwhile.
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- When a finished step is reopened in Kata while the list still shows it completed, the agent is told once, with the ref and what to do. Thanks to @salmonumbrella ([#838](https://github.com/Dangerboi/kata-plugin/issues/838)).
- When the list leaves out a step somebody else owns, the agent is told once that its issue stays open and how to drop it later. Thanks to @salmonumbrella ([#846](https://github.com/Dangerboi/kata-plugin/issues/846)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- The refusal of an item another session holds names the command that frees it when that session is gone, `kata meta unset <ref> todo.session`. Thanks to @salmonumbrella ([#839](https://github.com/Dangerboi/kata-plugin/issues/839)).
- A step that names a ticket somebody else holds, or one that is missing or closed, is no longer answered with advice to close an issue. Thanks to @salmonumbrella ([#848](https://github.com/Dangerboi/kata-plugin/issues/848)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).
- A plan another host gave phases keeps them when `update_plan` takes it over, and a new step goes in its last phase.

#### Delegates

- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- A `task_name` made from a ticket's ref works that ticket, and never an item of another project with the same short id. A subagent whose role name is a closed item's title still runs untracked; the agent is now told every time, with the `task_name` to use after reopening it. Thanks to @salmonumbrella ([#699](https://github.com/Dangerboi/kata-plugin/issues/699), [#757](https://github.com/Dangerboi/kata-plugin/issues/757)).
- A question a subagent leaves in `work.attention` (`needs-human` or `stuck`, with its message) stays when the subagent ends, until it works again; the hand-back still adds its comment, label and notice. Thanks to @salmonumbrella ([#809](https://github.com/Dangerboi/kata-plugin/issues/809)).
- Asking a finished subagent something leaves its item alone when the item is blocked or is done but for its pull request: the answer is a comment, and the item keeps waiting. Thanks to @salmonumbrella ([#808](https://github.com/Dangerboi/kata-plugin/issues/808)).
- A finished subagent's review mark goes only once the subagent works again (its first tool call), not when it is asked a question. Thanks to @salmonumbrella ([#717](https://github.com/Dangerboi/kata-plugin/issues/717)).
- The `needs-review` label of a handed-back item goes when the lead starts the item or another subagent takes it up, not only when it is closed.
- When a subagent's only report was a question and it then closes its item without a comment, its last report is added. Thanks to @salmonumbrella ([#737](https://github.com/Dangerboi/kata-plugin/issues/737)).
- A subagent's `kata inbox` reads its own address, and its reads with `--all` or `--project-id` run without an added `--project` or `--workspace`. Thanks to @salmonumbrella ([#799](https://github.com/Dangerboi/kata-plugin/issues/799), [#813](https://github.com/Dangerboi/kata-plugin/issues/813)).
- A report on an item that waits is told as reported on, not as finished. Thanks to @salmonumbrella ([#558](https://github.com/Dangerboi/kata-plugin/issues/558)).
- A second subagent on an item can finish the sub-issues the first one left open. Thanks to @salmonumbrella ([#753](https://github.com/Dangerboi/kata-plugin/issues/753)).
- A temporary read error no longer deletes a subagent's saved report. Thanks to @salmonumbrella ([#671](https://github.com/Dangerboi/kata-plugin/issues/671)).
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- The item of a subagent whose Codex process is gone is free again, or back for review when it had started work, once the session is used again. A session that is still open in another window keeps its items. Thanks to @salmonumbrella ([#775](https://github.com/Dangerboi/kata-plugin/issues/775)).
- The final report of a subagent that ends while the session does is posted instead of lost.
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.
- The lines about an item made for a subagent say it comes from the spawn's `task_name`, not from a `Kata task:` line. Thanks to @salmonumbrella ([#850](https://github.com/Dangerboi/kata-plugin/issues/850)).

#### Inbox and attention

- While Kata has not named the session's inbox address yet, the inbox is not reported as emptied. Thanks to @salmonumbrella ([#687](https://github.com/Dangerboi/kata-plugin/issues/687)).
- A withdrawn request is announced once. Thanks to @salmonumbrella ([#644](https://github.com/Dangerboi/kata-plugin/issues/644)).
- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Display

- `/hooks` names what each Kata hook does, and Codex shows the same words while one runs. Codex asks you to trust the changed hooks again. Thanks to @salmonumbrella ([#714](https://github.com/Dangerboi/kata-plugin/issues/714)).

#### Status

- The status gives Kata's own reason when its hook settings could not be read, instead of the first 80 characters of an error. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- The status script says when the `kata` program is not found, and which variable names it. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- The status says that Kata's built-in contract is in use when the configured contract file does not exist. Thanks to @salmonumbrella ([#779](https://github.com/Dangerboi/kata-plugin/issues/779)).

#### Saved state

- Pruning old sessions keeps a file that was saved again meanwhile. Thanks to @salmonumbrella ([#657](https://github.com/Dangerboi/kata-plugin/issues/657)).
- A command that does not name Kata, a patch or a Kata read (`bun test`, `kata show`) is no longer refused because another hook of the session holds its lock: it is judged from the saved state and runs. Claims, closes, spawns, plan updates and the first call of a subagent the plugin has not recorded yet still wait, and a refusal says for how long. Thanks to @salmonumbrella ([#503](https://github.com/Dangerboi/kata-plugin/issues/503)).

## [0.8.0] - 2026-12-20

### Added

#### Settings

- `KATA_CODEX_CONTRACT`, off by default, has the plugin supply the Kata contract and the session attention of `KATA_REF` wherever Kata's Codex hook does not, so the hook becomes optional. Thanks to @salmonumbrella ([#449](https://github.com/Dangerboi/kata-plugin/issues/449)).
  - The lead's SessionStart reads `kata agent-hook status codex` and decides each feature on its own: Kata's hook keeps what it supplies, the plugin supplies what it does not (the contract also next to a hook installed with `--contract=false`), and where Kata's answer is unknown or the hook is outdated nobody does and SessionStart's message says so.
  - The contract goes with the lead's SessionStart context and again after a compaction, resume or clear; attention starts at the lead's SessionStart and ends at its SessionEnd. A subagent gets neither.
  - The status script, run with the variable set, shows `contract`, `attention` and `inbox` rows naming who supplies each.

#### Plans

- A `kata claim` (shell or MCP) of another issue after the plan has had steps now tells the lead, in the claim's own result (for a bare id, when Kata qualifies the id in time), that the session still adds steps under the plan parent: it names both refs and says that a fresh session which claims the new issue before its first `update_plan` puts new steps there. The line comes once per claimed issue; a repeat claim of the parent, a failed claim and the steps already in the plan stay as they are. With `KATA_REF` set, a claim of another issue gets one line saying `KATA_REF` fixes the plan parent and to set it to the new issue in a new session. Thanks to @salmonumbrella ([#459](https://github.com/Dangerboi/kata-plugin/issues/459)).
- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Changed

#### Delegates

- The lead is told to set `task_name` only when its spawn tool has one; otherwise it keeps the issue, still gets the delegate's answer, and the delegate's report is also posted on the plan parent. The README and the Codex reference explain both cases and the `multi_agent_v2` switch (`--enable multi_agent_v2`, or `[features] multi_agent_v2 = true`) that gives the spawn tool a `task_name`. Thanks to @salmonumbrella ([#472](https://github.com/Dangerboi/kata-plugin/issues/472)).
- A lead's `collaborationspawn_agent` with a `task_name` is refused with `Kata could not reserve the item` and its reason (the session lock stayed held, or the hook ran out of time or failed) when the hook cannot reserve the item, so no child starts unreserved; the lead retries. A spawn whose input cannot be read is refused too, and with `KATA_CODEX_DELEGATES=off` a name that does not end in a Kata short id is never refused. Thanks to @salmonumbrella ([#470](https://github.com/Dangerboi/kata-plugin/issues/470)).

#### Status

- A Kata hook installed with `--contract=false` reads `attention only (user) — set KATA_CODEX_CONTRACT=on, or run kata agent-hook install codex` (or `(project)`), on the status script's `contract hook` row and in the startup line.

### Fixed

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `codex-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label codex-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `codex session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. The hint is remembered in the session's state file, so a claim in a later hook is kept too. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim of a short ID that the plan does not move to is now told even when Kata took longer than the claiming hook could wait to give its project-qualified ref: the claim is kept in the session's state file, and the next `Bash`, `apply_patch` or Kata MCP hook of the session qualifies it and tells it, once, with the advice to start a fresh session and claim the issue first. That hook also keeps the claim as the lead's own (owner checked, assignment expiry dropped, attention started) before it tells it, and a claim that cannot be qualified is dropped after a few hooks, or at once when its issue or folder is gone.
- A done on a blocked task or ticket item no longer shows its closed issue with `work.attention` still `needs-human`: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- The todo rules tell a lead that new work goes in the list first, the plugin making and claiming its issue, and that a hand-made issue is only for a ticket or the issue the plan serves. Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan-parent rule names the shape the plugin really reads for `kata claim`: last in its chain, or with only `&&` commands after it, with commands before it fine, instead of "alone". Thanks to @salmonumbrella ([#484](https://github.com/Dangerboi/kata-plugin/issues/484)).
- The plan the lead is shown, in a prompt, after a resume, in an `update_plan` result and in the Stop reminder, now lists the steps in the order of the last accepted `update_plan`, so a reorder or an insertion between two steps no longer shows the old order. Thanks to @salmonumbrella ([#463](https://github.com/Dangerboi/kata-plugin/issues/463)).
  - Within each phase the steps the list names take the places its steps had, in the list's order; steps it does not name (a subagent's, an earlier closed one) keep theirs. A reorder writes nothing to Kata.
- An `update_plan` that Codex accepted but whose hook ran out of time before Kata took every step is now finished on the lead's next prompt or resume, and the next whole list no longer reopens a step that was closed in the meantime. Thanks to @salmonumbrella ([#461](https://github.com/Dangerboi/kata-plugin/issues/461), [#462](https://github.com/Dangerboi/kata-plugin/issues/462)).
  - The hook keeps the accepted list and the steps Kata already took in the session's state file, outside what a deadline puts back. A later list is compared with those steps too, so a step that landed and was closed stays closed: only a list that moves a step from completed back to pending reopens it.
  - The record names the plan parent by its issue uid as well as its ref, so it follows the parent through a `kata move` and a step that landed and was closed before the move still counts as made; a record for another project's parent that happens to share the short id is not taken for the plan's.
  - The next lead prompt, or a resume, sends the accepted list through the mirror again and shows the new refs in the plan it sends. Steps still without an issue after that are named once (five titles, then a count), and not while Kata is unreachable.
- A hook starts no Kata write once its final save has begun, whether it ends normally, fails with an error or is cut off at its deadline, even while a replay of a kept plan still runs. No issue lands in Kata without being in the saved record of the interrupted update, so a later list never reopens it, and the steps left stay unmirrored for the next replay. A write already running when the save begins is still recorded.
- A regular step that waits only on review or merge no longer keeps Stop blocking in each turn. The prompt now says to save the PR URL (`kata meta set <ref> work.pr_url <url>`) first and then send the step completed, with its issue left open until the PR merges, and the refusal of a completed step whose issue is still open names that exception. A step that has a PR URL but is not completed yet is still listed by the Stop reminder, now with a hint to do so. Thanks to @salmonumbrella ([#455](https://github.com/Dangerboi/kata-plugin/issues/455)).
- The startup check of the `update_plan` setting no longer reads text inside a multiline string (`"""` or `'''`) or a multiline array of `config.toml` as settings, so a config example in developer instructions cannot turn the reading to `no` (or trust a project) when the real setting says otherwise. Thanks to @salmonumbrella ([#457](https://github.com/Dangerboi/kata-plugin/issues/457)).
- A `kata claim` that failed no longer adopts its issue as the plan parent or drops an existing assignment expiry. Codex reports a Bash result as its output text with no exit code, so the plugin now takes a claim as made only when Kata's own success line for that issue (`OK claim <id>`, `<id> assigned to <actor>`, `<id> already assigned to <actor> (no-op)`, or the `--json` issue) is in the output; an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) leaves the assignment, its expiry and the plan binding alone, and one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `update_plan` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- A Codex session resumed with `--cd` into another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A subagent's brief says to leave its issue open for the lead when its report lists work that remains. Codex runs each hook in a process of its own and reports no shell exit code, so it gets no note about a cited test and no docs-only evidence hint. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A child whose `SubagentStart` found the session lock held is bound at its next event, from its own rollout, instead of losing its assignment and report.
  - The rollout's first line must name the child, this session and a path of exactly `/root/<task_name>`. The item comes from the spawn's reservation when one survives, else from the `task_name`.
  - A child that cannot be proved this way runs untracked, its report goes on the plan parent, and the lead is told in its next hook's system message.
- A subagent's report is no longer lost when its `SubagentStop` cannot get the session lock or is cut off at its deadline: it is kept in a file beside the session's state and posted by a later hook.
  - Only a hook that guards nothing takes it in: the lead's prompt, stop and session start, or a subagent's start, stop or unguarded event.
  - A stop of an earlier turn that arrives after the next turn started posts its report ahead of that turn's and does not end it.
  - A late report that cannot be posted is retried; after 5 failed tries or 24 hours it is dropped and the lead is told.
- A finished child whose next `SubagentStart` was missed is resumed at its next event, and a child whose start ran out of time before its item was decided is decided again from its rollout at its next event.
- A subagent that starts again under the same agent id after it ended (a follow-up turn) now has its new report posted: a finished child with an issue or a plan-parent comment to resume runs again under its teammate and parent, and one with nothing to resume starts over, where its start was skipped and the second report lost. Thanks to @salmonumbrella ([#456](https://github.com/Dangerboi/kata-plugin/issues/456)).
  - The last turn of each agent's start and stop is saved, so a start or stop that Codex delivers again for the same turn changes nothing.
- A subagent's finding, failure or untracked-run line, the line for a plan item its `Kata task:` line made, and the line for a ticket a subagent marked done and left open, that an accepted `update_plan` result took stay owed until the answer that carries them is set. A hook that ran out of time before then no longer marks them told, so the next prompt delivers them once. Thanks to @salmonumbrella ([#464](https://github.com/Dangerboi/kata-plugin/issues/464)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).
- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

#### Inbox and attention

- With `KATA_CODEX_CONTRACT` on, an attention end that failed (Kata unreachable, or the hook cut off) is no longer forgotten, and the end uses the ref, folder and generation the start had, not the environment of the SessionEnd. Thanks to @salmonumbrella ([#469](https://github.com/Dangerboi/kata-plugin/issues/469)).
  - The plugin saves the ref, folder, session and generation in `PLUGIN_DATA/attention/<session_id>.json` before the start, and marks the end as owed at SessionEnd before it takes the session's lock. An end Kata took, or refused, is forgotten; a refusal is told once by the next lead's SessionStart with the command that ends it by hand. One Kata could not be asked stays owed, also when another hook holds the record while SessionEnd runs.
  - An owed end is tried again by a replayed SessionEnd and by any later lead's SessionStart (at most two per start, only while the hook has time), three attempts in all or seven days.
  - A start for the same issue and generation takes over a pending end. A SessionStart ends its own session's owed ends only before its start call; one that did not fit waits for the session's next SessionStart or its SessionEnd.
  - An end call gets no more than the hook has left; a call that runs out counts as Kata unreachable and is tried again.
- With `KATA_CODEX_CONTRACT` on, the attention of a Codex session that exits without a SessionEnd (killed, crashed, terminal closed) is now ended: a lead's SessionStart ends an entry whose session ran no hook for 72 hours, and the status script's `pending end` row shows it meanwhile. It was shown active in Kata until its record was deleted after 30 days.
  - A SessionStart reads the records without a lock and locks only those that owe an end, at most five per start, the oldest first, so crashed sessions no longer hold up its locking. It tells of at most three ends it gave up; the command for each later one is kept and told by the next start.

#### Repository content

- A guarded tool (`Bash`, `apply_patch`, `update_plan`, a subagent's Kata MCP write) that a hook refuses because it could not finish now says why. A hook that waited out the session's lock says another Kata hook held that lock and for how many milliseconds since the wait began; one that ran out of time or failed names the step it was in and how long it had run, so the two are told apart without a debug log. The answer never carries a command, path or error text; the error's own text stays on stderr. The lock wait is unchanged. Thanks to @salmonumbrella ([#452](https://github.com/Dangerboi/kata-plugin/issues/452)).

#### Status

- A Kata attention hook with only SessionStart or only SessionEnd installed no longer reads as a working hook. Start and end are read per scope and joined across user and project scope, so a start at one scope and an end at the other is complete; a half install reads `kata hook (user), end missing — run kata agent-hook install codex, then trust it in /hooks` (`start missing`, `--scope project` when the present half is at project scope) on the `attention hook` row, and the plugin supplies neither half. A SessionEnd entry Kata no longer counts reads as outdated. Thanks to @salmonumbrella ([#468](https://github.com/Dangerboi/kata-plugin/issues/468)).
  - With `KATA_CODEX_CONTRACT` on, the lead's SessionStart says so in its `systemMessage`; with it off the status row is the only report.
- The status script lists each attention end still owed as a `pending end` row with the command that ends it by hand. Thanks to @salmonumbrella ([#469](https://github.com/Dangerboi/kata-plugin/issues/469)).
- The SessionStart warning (Kata cannot be started, is below the minimum, is unreachable, or has no contract hook) names a status command that works in Codex, `sh '<plugin folder>/src/run.sh' status --data '<data folder>'` for the plugin that is running and the data folder its hooks use, instead of `/kata status`, which Codex does not have. The status example in the reference no longer names a fixed version folder. Thanks to @salmonumbrella ([#466](https://github.com/Dangerboi/kata-plugin/issues/466)).
- The status script keeps showing the folder's newest readable session, its undelivered warnings and its local plan, when another session file is corrupt. An `unreadable` row names each session file it could not read, without quoting it; a file that disappears during the scan is skipped without a word. Thanks to @salmonumbrella ([#465](https://github.com/Dangerboi/kata-plugin/issues/465)).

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

#### Status

- A Codex hook installed before Kata 0.27.0, whose matchers miss forked sessions, reads as `kata hook (user), outdated — run kata agent-hook install codex` (or `(project)`) for both the contract and the attention hook, where it read as "attention only" with the contract and as installed with attention; the startup notice says Kata no longer counts the hook as configured instead of saying the model gets no contract. Thanks to @salmonumbrella ([#434](https://github.com/Dangerboi/kata-plugin/issues/434)).

## [0.6.0] - 2026-12-15

### Fixed

#### Plans

- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.

#### Delegates

- A subagent that names no plan item now has its final report posted on the plan parent by its own stop, when the lead's session binds within the stop's wait; if that bind fails or runs out of the wait, the report waits for the lead's next event, as before.

## [0.5.0] - 2026-12-15

### Changed

#### Delegates

- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A subagent's Kata MCP claim, close and other issue writes now go under its teammate on Kata 0.27.0 and later; the hook keeps the Kata version it saw in the session state, and on an older or unknown Kata they run as written; a server that refuses the field on them (a `kata mcp` older than the CLI) is left alone for those writes for 10 minutes (kept in the session state), then tried again, so a server restarted on a newer Kata gets it back (one still old refuses the writes sent before its refusal is learned again); its create, comment and notify keep it throughout. A subagent's calls of these tools are also refused while Bun is missing, like create and comment.

#### Plans

- An `update_plan` step that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A subagent rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own claim budget plus 3 s), up from 5 s, as far as the hook's own time allows; one cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The line saying Kata did not take a change to the plan names the hub and says whether the next change tries again. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [0.4.0] - 2026-12-12

### Added

#### Settings

- `KATA_CODEX_DEBUG` names a file the hooks append the errors they survive to, one line each; `off`, `0`, `false` or `no` is no file. Without it those errors are dropped, as before.

### Changed

#### Install and update

- The hook launcher is `src/run.sh`, no longer `scripts/run.sh`: `hooks/hooks.json` runs it from there, and the documented status check is `sh …/src/run.sh status`. Codex may ask you to trust the changed hooks again in `/hooks`.

#### Contract

- Each session's first hook after an update sends the `update_plan` rules and the plan once more: the record of what the model holds is kept in a new shape.
- The plan rules and the refusals spell the close-as-wontfix command one way: `kata close <ref> --wontfix --message '…'`.

#### Plans

- A plan that becomes empty sends the lead one line saying so, once; before, the lead kept the last plan it was shown.
- A step that is new in `update_plan` and arrives as `completed` is refused: send it `pending` first, then close its issue before completing it. It had no issue to close, so it was never tracked.
- A stop reminder is given again after each prompt of yours, even when the model made no tool call since the last reminder; before, a prompt that left the model idle after a reminder got none.

#### Delegates

- A spawn that names an item another spawn still waiting for its child reserved is refused until that child starts or a minute has passed; before, the later spawn replaced the waiting one. A spawn Codex rejected is replaced by the next spawn of the same `task_name`.
- The refusal of a spawn that names an item another subagent already holds no longer offers a `Kata task:` line, which a Codex spawn cannot carry (its message is encrypted); it says to wait or name another open item.
- The `work.attention_msg` a subagent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

#### Status

- `status.ts` words a Kata that is too old or not a release as `/kata status` does in the other hosts, and runs the Kata that `KATA_CODEX_EXECUTABLE` names the way the hooks do.

### Fixed

#### Settings

- `KATA_CODEX_EXECUTABLE` is read like every other host's executable setting: surrounding spaces are cut and a blank value means `kata`.

#### Plans

- The notice shown when Kata is unreachable and the plan stays local names `update_plan`, this host's own tool, where it said `todo`.
- A close the plugin itself runs (a dropped item's `wontfix`, a hand-back close) records the Codex session, as a close the model makes does.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A Kata call may print up to 256 MiB, where it was 64 MiB, so a plan parent whose delegate reports outgrow that is still read.
- A subagent's parent-agent metadata is written under `codex.parent_agent_id`, the key the other hosts and the plugin's own reads use, not `codex.parent_agent`.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.

#### Status

- A session that starts while Kata cannot be run, is below the minimum version, is unreachable, or has no contract hook installed now tells the user so once, in the hook's system message, as the other hosts do.

## [0.3.0] - 2026-12-11

### Changed

#### Settings

- `KATA_CODEX_DELEGATES` also reads `0`, `false` and `no` as off. Thanks to @salmonumbrella ([#328](https://github.com/Dangerboi/kata-plugin/issues/328)).

#### Plans

- A plan task's Kata issue has no body unless the item gives one; its parent and phase are in the issue's links and `todo.phase`. Thanks to @salmonumbrella ([#383](https://github.com/Dangerboi/kata-plugin/issues/383)).
- `todo done` is accepted on a plan task whose Kata issue has an `https` `work.pr_url`: the issue stays open, marked completed and waiting on the merge (`work.attention=needs-human`, with one comment naming the PR), and closes with `kata close --pr <url>` after the merge.

#### Delegates

- A report the plugin posts for a subagent is posted whole, no longer cut at 4000 characters: one over 8,000 characters reaches Kata on stdin, and only a report past 160,000 characters (near Kata's 1 MiB request limit) is cut.

### Fixed

#### Plans

- A folder whose `.kata.toml` names its project only by the legacy `identity` key, with a missing or blank `[project] name`, now counts as that project, as it does for Kata: the identity's last `/`- or `:`-separated segment.
- A ref inside a word of a non-ASCII project name (`ükata#abcd` when a project `kata` exists) is no longer read as a `kata` ref.

#### Delegates

- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

## [0.2.0] - 2026-12-09

### Changed

#### Status

- With Kata 0.26.0's attention-only hook (`kata agent-hook install codex --contract=false`), the status script's contract row says `attention only (user)` or `attention only (project)` and names the fix, `run kata agent-hook install codex`.

## [0.1.0] - 2026-12-09

First release, contributed by @salmonumbrella ([#204](https://github.com/Dangerboi/kata-plugin/pull/204)).

### Added

#### Requirements

- Start every hook through `scripts/run.sh`, which runs the first Bun 1.4 or later it finds, on the PATH Codex gives hooks and then in the usual install folders. Without one, SessionStart says so and `Bash`, `apply_patch` and `update_plan` calls are denied until Bun is installed, instead of every hook failing unseen.

#### Inbox and attention

- Leave the contract and session attention to Kata's `agent-hook install codex` hook, and add plan, delegate and inbox context.
- Tell the lead the one-time lines it is owed (a delegate's finding, one that failed or ran untracked, a plan item a spawn made) in its next prompt and in a blocking Stop reason, not only after an `update_plan`; a subagent's hooks never carry them.

#### Install and update

- Document the plugin's install, update and removal with the Codex 0.174.0 commands, what the install writes, and the real installed path of the status script. Rerun `kata agent-hook install codex` after upgrading Kata.
- Remove session files older than 30 days, and stale lock folders, when a lead session starts.

#### Settings

- Add `KATA_CODEX_DELEGATES=off` to leave spawns that name no plan item untracked. The reference lists every variable the plugin reads.

#### Plans

- Add the Codex command-hook adapter: `update_plan` lists become Kata plan items, and the ref guard covers `Bash` and `apply_patch`.
- Send the `update_plan` rules and the plan once, and again only when they change or after a context reset (a SessionStart from `resume`, `clear` or `compact`). The plan after an accepted `update_plan` is the rendered plan with refs, not JSON.

#### Delegates

- Track the subagents a lead spawns with Codex 0.174.0's `collaborationspawn_agent`. A spawn names the plan item it works by the item's ref in `task_name` (`kata_plugin_ab12` for `kata-plugin#ab12`), since Codex encrypts the spawn's message. Each child is bound to its spawn by the exact `agent_path` in its rollout, whether it starts before or after the spawn's result; a child whose rollout can't be read stays untracked.
- Track a spawn whose `task_name` names no plan item: its child gets a plan item of that name in the phase "Codex subagents". A second spawn of the same name reuses the item once the first child has handed it back; while the first child holds it, the second child gets no item of its own and is told the lead tracks the work.
- Handle Kata's MCP tools (`mcp__<server>__kata_<verb>`): a delegate's `kata_create`, `kata_comment` and `kata_notify` go under its teammate, the lead's `kata_claim` and `kata_close` are seen like their shell forms, and a server that answers with another shape than Kata's is not taught as Kata's.

#### Hooks

- Keep each hook inside Codex's time limit with one deadline: its answer starts as the safe one (a guarded tool refused, anything else none), the work only replaces it, and at the deadline the hook tries to save what it had decided, gives up the lock, prints what stands and ends, so a slow or hung Kata, state file or lock never lets a guarded tool through unchecked or keeps the process running. Waiting for the session's state lock uses the same budget, and a hook that cannot get the lock says what it skipped. Writes of the state file go through one queue and land only while the hook holds the lock.
- Wait for a lead's Kata claim or close, through the shell or MCP, to be adopted before the hook saves, so a claim binds the plan parent even when Kata is slow.
- Guard the session lock under contention: it is created with its owner in one step, a stale lock is reaped by renaming it away, a lock older than any hook runs is reaped even when its process id is alive, and a file-system error is reported as itself. A saved state that cannot be parsed is moved aside, and one that cannot be read or moved is an error.
- Refuse a subagent's Kata MCP write (`kata_create`, `kata_comment`, `kata_notify`, `kata_close`, `kata_claim`) when the hook fails or Bun is missing, as `Bash` is, so it never runs without its teammate.
- Register the PostCompact hook, so the rules, plan and assignment go out again after a compaction even when no SessionStart reports one. The hooks that carry context set Codex's `additionalContextLimit` to 6000 tokens (Codex's default is about 2500); its effect is not live-measured.
- Keep a spawn's reservation for a minute, so a child whose start waits for the lock still binds.
- Run a spawn untracked, with no item made for it, when Kata could not give the plan.

#### Display

- Say Kata's warnings (Kata unreachable, a todo change Kata did not take or refused, a personal inbox address) once, in a `systemMessage` of the lead's next hook.

#### Status

- Read the user's `config.toml` and each `.codex/config.toml` whose layer Codex trusts (from the repository root down to the folder; trust is by exact path: the layer's folder, the project root or a linked worktree's main repository) when deciding whether `update_plan` is enabled; the nearest layer that sets it wins, and the notice and status name the file that decided. Count a session's Stop reminders from the user's last prompt, whatever progress lies between them.
- Print one row per check in the status script, with the fix beside a failing one: Bun, Kata version, contract and attention hooks, `update_plan`, the state folder, undelivered warnings and the last hook that ran. Tell the lead once per session when `[tools.update_plan]` is not enabled.

#### Development

- Run the hook tests from payloads recorded from Codex 0.174.0, and check every hook output against Codex's generated output schemas.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.10.0...HEAD
[0.10.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.9.0...codex-v0.10.0
[0.9.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.8.0...codex-v0.9.0
[0.8.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.7.0...codex-v0.8.0
[0.7.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.6.0...codex-v0.7.0
[0.6.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.5.0...codex-v0.6.0
[0.5.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.4.0...codex-v0.5.0
[0.4.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.3.0...codex-v0.4.0
[0.3.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.2.0...codex-v0.3.0
[0.2.0]: https://github.com/Dangerboi/kata-plugin/compare/codex-v0.1.0...codex-v0.2.0
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/codex-v0.1.0
