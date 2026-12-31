# Changelog

All notable changes to `@dangerboi/kata-opencode` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `opencode-v<version>`.

## [Unreleased]

**The lead now closes tickets.** When a subagent finishes a ticket it was given, the ticket stays open until the work is reviewed and merged, and the lead closes it, unless its task let it close the ticket. Tickets that subagents used to close now wait for that; see Delegates under Changed.

### Added

#### Settings

- `KATA_KEEP_CLAIM_EXPIRY=on` in the server's environment keeps the deadline of a claim made with `kata claim --ttl` (or, from Kata 0.29.0, `kata next --claim --ttl`), so the ticket of a session that crashed returns to the queue by itself. It is off by default: the plugin then removes the deadline, as before. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#887](https://github.com/Dangerboi/kata-plugin/issues/887)).
  - The agent renews the claim itself, with `kata claim <ref> --ttl <time>`.
  - After the deadline, or once another actor owns the ticket, `todowrite` changes to the ticket are refused and the agent is told once to claim it again.
  - A close that was still pending is dropped. After a new claim the agent asks for it again.
  - Plan tasks under the ticket that the session's actor owns go on, and a subagent's report is still posted on the ticket.

#### Status

- `/kata ready` lists the project's unowned tickets that are ready to work on, highest priority first: ten of them and a count of the rest. `--label <label>` lists only those with that label, and `--priority P2` only those at P2 and up, without tickets that have no priority.

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.28.0 (was 0.27.0). Upgrade Kata before you update the plugin, then rerun `kata agent-hook install opencode` with your original flags and restart OpenCode; an older Kata is refused with the upgrade message.
  - kata-opencode 3.5.0 is the last version for an older Kata. To stay on it, write the package in `opencode.json` as `@dangerboi/kata-opencode@3.5.0`, in place of the entry you have.

#### Delegates

- A subagent that works a ticket reports and leaves the ticket open, and the lead closes it once the work is reviewed and merged. Before, the subagent closed it. A subagent on a plan item still closes that itself.
  - Write "don't leave the Kata issue open" in the `subagent` prompt to let it close its ticket.
  - A close the subagent tries on an issue it must leave open is refused, in `shell` (the whole command) and through Kata's MCP `close`. This includes a plan item whose prompt says "leave the Kata issue open".
  - Completing the ticket's last item in its own `todowrite` list no longer closes the ticket, unless its prompt lets it: the message and evidence go on the ticket as a comment.
  - When the subagent has finished, the ticket gets the `needs-review` label and an inbox request, with no `needs-human` flag. The next `todowrite` result names the ticket with its `kata close` command.
  - The session reads that request only when `KATA_INBOX_USER` is a session address (`<actor>/<name>`).
- A subagent's Kata MCP claim, close and other issue writes, and the lead's own with the `teammate` setting, carry the teammate from the first call. Before, they went as written until the plugin had read Kata's version. A server that refused the field on one of them is still left alone for 10 minutes.

### Fixed

#### Plans

- A ticket item whose ticket was closed while it waited on a pull request no longer waits on that pull request again when it is reopened and blocked for another reason.

#### Status

- The reply to `/kata` shows in OpenCode's terminal UI. Before, its row there was blank.
- In a folder without a git remote, `/kata status` names the project another session gave the folder with its first plan, and follows a rename of that project. Before, it kept to what the session had found first: "a project chosen at the first plan", or the old name.

## [3.5.0] - 2026-12-27

### Added

#### Plans

- `kata next --claim` (Kata 0.29.0) counts as a claim: with `--agent` or `--json`, the issue it took becomes the plan parent, as after `kata claim`. Plain output does not say whether the claim is held, so it binds nothing. Thanks to @salmonumbrella ([#876](https://github.com/Dangerboi/kata-plugin/issues/876)).
- The plan shows the Kata checklist of its items (`kata checklist`, Kata 0.29.0): `steps 1/3` below each open item, and the open steps below the item in progress that the session works itself. Thanks to @salmonumbrella ([#875](https://github.com/Dangerboi/kata-plugin/issues/875)).
  - Completing an item in `todowrite` that closes an issue with open steps still closes it, and names them.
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

- In one command that claims an issue twice, a piped `kata claim` no longer hides the line that says the plan keeps its parent.

#### Delegates

- A subagent's report is no longer posted twice: when the subagent takes up work again while the report is being posted, or goes on after a post that failed although Kata had taken it (a timeout, say).
- A subagent that takes up work again, in a new call or in a turn it starts itself (such as after its own background command ends), no longer disturbs a report or hand-back that is under way. Before, a comment could read `undefined`, and the note and flag on the issue `undefined without closing`.
  - One used again by a new call gets its item back afterwards.
- An earlier answer of a subagent that could not be posted, during a Kata outage or before the plan had a parent, is kept and posted as a comment of its own, ahead of the next report or at a later settle, also when that run commented for itself or the issue has closed. Before, it was lost, or joined to the next report and lost with it.
  - One that Kata refuses for good is no longer tried at every settle, where it could hold back the next report and hand-back: the lead is told, with the answer's first words.
- While a subagent is being started on an item, a `todowrite` that completes or cancels it is refused. Before, it closed the item under the starting subagent.

## [3.4.0] - 2026-12-24

### Added

#### Plans

- A blocked task can wait for several pull requests (`pr:` evidence may repeat, up to 10) and closes once all of them are merged. Thanks to @salmonumbrella ([#507](https://github.com/Dangerboi/kata-plugin/issues/507)).
- A new item that Kata finds alike an open issue is linked to it as related, and the agent is told which. A closed issue of the same title is named too, but not linked. This also holds for items made for a subagent. Thanks to @salmonumbrella ([#329](https://github.com/Dangerboi/kata-plugin/issues/329), [#330](https://github.com/Dangerboi/kata-plugin/issues/330)).

#### Status

- The status warns about a teammate name Kata refuses and an inbox poll interval that is not a number. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

### Changed

#### Contract

- A subagent is told to write its Kata command out instead of keeping it in a variable. Thanks to @salmonumbrella ([#508](https://github.com/Dangerboi/kata-plugin/issues/508)).

#### Plans

- A project name from `.kata.toml` is used exactly as written, spaces included (unless it starts with a dash). Open plans left in the project an earlier version named (`My-Project` for `My Project`) are told once, with the `kata move` commands. Under `KATA_DEFAULT_PROJECT`, a folder or repository name that would lose letters in its label, or has none, gets a short digest (`café` was `caf`, now `caf-1a2b3c4d`), so a filter on the old label misses new plans. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- Claiming another issue once the plan is finished moves the plan there, in the same session. While something is open, waits on a pull request or runs in a subagent, the plan stays and the agent is told what keeps it. Thanks to @salmonumbrella ([#758](https://github.com/Dangerboi/kata-plugin/issues/758), [#759](https://github.com/Dangerboi/kata-plugin/issues/759), [#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- An item that somebody else owns stays in the plan with its owner's name, out of the reminders and automatic starts. The agent can start others, may leave it out of its list, and is not told to close it. The plan's parent stays open until it is closed, and such an item does not keep the plan from moving on. Thanks to @salmonumbrella ([#743](https://github.com/Dangerboi/kata-plugin/issues/743), [#812](https://github.com/Dangerboi/kata-plugin/issues/812)).
- A forked session goes on with the plan of the session it was forked from, instead of starting a plan of its own.
- A session that is resumed or forked after its plan was finished goes on under the same parent: the automatic parent the plugin closed is opened again for new work. One a person closed stays closed. Thanks to @salmonumbrella ([#756](https://github.com/Dangerboi/kata-plugin/issues/756), [#761](https://github.com/Dangerboi/kata-plugin/issues/761), [#762](https://github.com/Dangerboi/kata-plugin/issues/762), [#802](https://github.com/Dangerboi/kata-plugin/issues/802), [#814](https://github.com/Dangerboi/kata-plugin/issues/814)).

### Fixed

#### Settings

- A path setting that starts with `~/` (the Kata executable, the debug file) is read as a path in the home folder. Thanks to @salmonumbrella ([#724](https://github.com/Dangerboi/kata-plugin/issues/724)).
- An error Kata gives over a configured ref, default project or teammate names the variable or option to check. Thanks to @salmonumbrella ([#725](https://github.com/Dangerboi/kata-plugin/issues/725)).

#### Plans

- A claim, close or create made through a Kata MCP server that covers several projects counts again: since Kata 0.28.0 such a server gives an issue's ref with its project (`project#ab12`), and the plugin dropped the result.
- `kata close --dry-run`, the name Kata 0.28.0 gives `--dry`, is no longer read as a real close.
- `kata brief <ref>` counts as naming that issue, and the values of the options Kata 0.28.0 added are no longer taken for refs.
- With Kata 0.28.0, folders without a git remote that share a name, or whose name has no Latin letters, get a project each, by the names `kata init` tries (a folder name a ref cannot carry is made readable), instead of sharing one. The plugin marks the project with the folder, so the folder keeps it when the project is renamed (a folder that is moved gets a new project). Of folders already mixed in one project, the first to plan keeps it and each other one gets its own; `kata init --project <name>` binds a folder to the project the plugin made. Thanks to @salmonumbrella ([#792](https://github.com/Dangerboi/kata-plugin/issues/792)).
- A merged pull request closes a task only while the task still waits on it: not after another pull request, a block of another kind or a person's note took its place, and not while the task has an open blocker or child. The agent is told once why. Thanks to @salmonumbrella ([#549](https://github.com/Dangerboi/kata-plugin/issues/549), [#554](https://github.com/Dangerboi/kata-plugin/issues/554), [#803](https://github.com/Dangerboi/kata-plugin/issues/803), [#556](https://github.com/Dangerboi/kata-plugin/issues/556)).
- A list may leave out a task that waits on a pull request: it stays open instead of being closed as wontfix, and the result names it. Thanks to @salmonumbrella ([#760](https://github.com/Dangerboi/kata-plugin/issues/760)).
- A task reopened after its pull request merged is open work again, not done and waiting. Thanks to @salmonumbrella ([#763](https://github.com/Dangerboi/kata-plugin/issues/763)).
- A finished task that somebody reopened is not closed again with its old proof: set it `in_progress`, then complete it with new proof. A finished step sent back as open is refused with both ways to do it again. Thanks to @salmonumbrella ([#798](https://github.com/Dangerboi/kata-plugin/issues/798), [#729](https://github.com/Dangerboi/kata-plugin/issues/729)).
- A plan step opens again when its ticket is reopened. Thanks to @salmonumbrella ([#820](https://github.com/Dangerboi/kata-plugin/issues/820)).
- A task closed again with a Docbank document cites the document's current version. Thanks to @salmonumbrella ([#519](https://github.com/Dangerboi/kata-plugin/issues/519)).
- A plan cannot hold both a task and a ticket item for one issue: finishing either finished both. Thanks to @salmonumbrella ([#597](https://github.com/Dangerboi/kata-plugin/issues/597)).
- A list that leaves out another session's item is told to keep it in the list, instead of only to take it over. Thanks to @salmonumbrella ([#752](https://github.com/Dangerboi/kata-plugin/issues/752)).
- An automatic parent two sessions share is closed by the one that ends last. Thanks to @salmonumbrella ([#577](https://github.com/Dangerboi/kata-plugin/issues/577)).
- A step or claim that names a ticket of a project with a space or non-Latin letters in its name works that ticket, also when the project was made during the session. Thanks to @salmonumbrella ([#794](https://github.com/Dangerboi/kata-plugin/issues/794)).
- A step that starts with `PR#1234:`, `issue#1234:` or `GH#1234:` is a plain step, unless a Kata project has that name. Thanks to @salmonumbrella ([#818](https://github.com/Dangerboi/kata-plugin/issues/818)).
- The `kata` commands the plugin prints quote a ref whose project name has a space. Thanks to @salmonumbrella ([#796](https://github.com/Dangerboi/kata-plugin/issues/796)).
- `docbank:` evidence is described as a path inside Docbank, and an error for a path Docbank does not have says so. Thanks to @salmonumbrella ([#518](https://github.com/Dangerboi/kata-plugin/issues/518)).
- The reason of a dropped item no longer ends in two full stops in the texts the plugin writes. Thanks to @salmonumbrella ([#791](https://github.com/Dangerboi/kata-plugin/issues/791)).
- The note that a cited test never succeeded is right for tests run in a subshell, quoted or continued over lines, and silent when the plugin could not keep a long command. A run in one folder no longer stands for a test cited in another. Thanks to @salmonumbrella ([#567](https://github.com/Dangerboi/kata-plugin/issues/567), [#684](https://github.com/Dangerboi/kata-plugin/issues/684), [#765](https://github.com/Dangerboi/kata-plugin/issues/765)).
- A `completed` that cites a test the plugin never saw succeed says so, as a `kata close` in the shell does. Thanks to @salmonumbrella ([#568](https://github.com/Dangerboi/kata-plugin/issues/568)).
- With Kata's close throttle on, a delayed close no longer stops the closes after it, and is reported as delayed instead of refused or left out. Thanks to @salmonumbrella ([#768](https://github.com/Dangerboi/kata-plugin/issues/768), [#769](https://github.com/Dangerboi/kata-plugin/issues/769)).
- Finishing an item of a ticket that has an open sub-issue outside the plan says that the ticket stays open, and which sub-issue holds it. Thanks to @salmonumbrella ([#754](https://github.com/Dangerboi/kata-plugin/issues/754)).
- The comment of a `completed` that closes a ticket is written with the close, so a refused close leaves none. Thanks to @salmonumbrella ([#603](https://github.com/Dangerboi/kata-plugin/issues/603), [#604](https://github.com/Dangerboi/kata-plugin/issues/604)).
- A close that was put off is dropped when the issue's title or description has changed since, the agent is told of every close that is dropped, and the count of failed attempts survives a restart. Thanks to @salmonumbrella ([#542](https://github.com/Dangerboi/kata-plugin/issues/542), [#683](https://github.com/Dangerboi/kata-plugin/issues/683), [#774](https://github.com/Dangerboi/kata-plugin/issues/774)).
- A list is checked as a whole before anything is written, `pr:` evidence included, and a list refused on its first change says that nothing changed. Thanks to @salmonumbrella ([#663](https://github.com/Dangerboi/kata-plugin/issues/663), [#730](https://github.com/Dangerboi/kata-plugin/issues/730)).
- A changed blocker reason reaches Kata, and a pull request to wait on applies to every open copy of the item. Thanks to @salmonumbrella ([#585](https://github.com/Dangerboi/kata-plugin/issues/585), [#662](https://github.com/Dangerboi/kata-plugin/issues/662)).
- An item a subagent handed back starts again only once the list has sent it as pending and then in progress, also after a restart. Thanks to @salmonumbrella ([#591](https://github.com/Dangerboi/kata-plugin/issues/591), [#727](https://github.com/Dangerboi/kata-plugin/issues/727)).
- A ticket that cannot be used is named with the reason, and the other items of the list are written. Thanks to @salmonumbrella ([#785](https://github.com/Dangerboi/kata-plugin/issues/785)).
- An automatic plan parent with somebody's open question stays open, and one the plugin closes no longer asks for a person. Thanks to @salmonumbrella ([#570](https://github.com/Dangerboi/kata-plugin/issues/570), [#751](https://github.com/Dangerboi/kata-plugin/issues/751)).
- A task that waited on a pull request keeps no mark of it once it is dropped or closed. Thanks to @salmonumbrella ([#509](https://github.com/Dangerboi/kata-plugin/issues/509)).
- A new step on a ticket whose status reads completed sets it back to pending. Thanks to @salmonumbrella ([#528](https://github.com/Dangerboi/kata-plugin/issues/528)).
- Sending a ticket step back to pending no longer claims a ticket nobody holds. Thanks to @salmonumbrella ([#540](https://github.com/Dangerboi/kata-plugin/issues/540)).
- The result of `kata claim --ttl` says when the plugin removes the expiry. Thanks to @salmonumbrella ([#543](https://github.com/Dangerboi/kata-plugin/issues/543)).
- The agent is told once when a pull request a task waits on was closed without merging, whether GitHub or Kata's `work.pr_state` says so, and when `work.pr_state` records one as merged. Thanks to @salmonumbrella ([#532](https://github.com/Dangerboi/kata-plugin/issues/532), [#605](https://github.com/Dangerboi/kata-plugin/issues/605)).
- Every pull request that tasks wait on is checked over successive session starts, not only the first ten. Thanks to @salmonumbrella ([#553](https://github.com/Dangerboi/kata-plugin/issues/553)).
- Replacing or removing `work.pr_url` updates what the task says it waits for. Thanks to @salmonumbrella ([#524](https://github.com/Dangerboi/kata-plugin/issues/524)).
- When two steps of one ticket wait for different pull requests, finishing one leaves the ticket waiting for the other. Thanks to @salmonumbrella ([#555](https://github.com/Dangerboi/kata-plugin/issues/555)).
- A first plan made after Kata went away is kept in the session and written once Kata answers. Thanks to @salmonumbrella ([#797](https://github.com/Dangerboi/kata-plugin/issues/797)).
- A folder linked to a Kata project during the session is noticed. Thanks to @salmonumbrella ([#579](https://github.com/Dangerboi/kata-plugin/issues/579)).
- A claim Kata refused is no longer taken as made when the same command prints the issue afterwards. Thanks to @salmonumbrella ([#639](https://github.com/Dangerboi/kata-plugin/issues/639)).
- A `kata claim` whose ref is in a shell variable becomes the plan parent when its output shows which issue it claimed; otherwise the agent is told how to claim it. Thanks to @salmonumbrella ([#738](https://github.com/Dangerboi/kata-plugin/issues/738)).
- A `kata claim` that does not become the plan parent, such as a piped one, is named in the next `todowrite` result, with the reason. Thanks to @salmonumbrella ([#783](https://github.com/Dangerboi/kata-plugin/issues/783)).
- Cancelling, removing or renaming an item a subagent works on is refused with the reason, instead of being ignored. Thanks to @salmonumbrella ([#749](https://github.com/Dangerboi/kata-plugin/issues/749)).
- Taking an epic with open sub-issues as the plan parent names them once, so that they are not made again. Thanks to @salmonumbrella ([#755](https://github.com/Dangerboi/kata-plugin/issues/755)).
- A `ref` on a later `todowrite`, which cannot move the plan, is answered with a line that says so instead of being ignored. Thanks to @salmonumbrella ([#766](https://github.com/Dangerboi/kata-plugin/issues/766)).
- An item whose issue was deleted in Kata leaves the plan with one line. Thanks to @salmonumbrella ([#770](https://github.com/Dangerboi/kata-plugin/issues/770)).
- A plan goes on working after its Kata project was renamed. Thanks to @salmonumbrella ([#771](https://github.com/Dangerboi/kata-plugin/issues/771)).
- A `workspace` that is quoted, starts with `~` or does not exist is read as meant or refused, instead of falling back to the current project. Thanks to @salmonumbrella ([#811](https://github.com/Dangerboi/kata-plugin/issues/811)).
- A removed task that somebody reopens in Kata is in the plan again, and a task that was dropped, reopened and then finished reads as done at once. Thanks to @salmonumbrella ([#833](https://github.com/Dangerboi/kata-plugin/issues/833), [#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- Sending the old list again no longer drops a task that somebody reopened after it was dropped: the item is refused, with what to send. Thanks to @salmonumbrella ([#844](https://github.com/Dangerboi/kata-plugin/issues/844)).
- A finished item that cites a `docbank:` file beside evidence its close would refuse (`no-change-audit:`, for one) is refused before the file is linked. Thanks to @salmonumbrella ([#847](https://github.com/Dangerboi/kata-plugin/issues/847)).
- A plan parent named after the first request skips code fences and rules, and leaves out heading, list, task and quote marks and emphasis around the whole line. Thanks to @salmonumbrella ([#851](https://github.com/Dangerboi/kata-plugin/issues/851)).
- A long title, name or report no longer ends in a broken character when the cut falls on an emoji. Thanks to @salmonumbrella ([#859](https://github.com/Dangerboi/kata-plugin/issues/859)).

#### Delegates

- The report of an untracked subagent that ran again before the plan parent could take it survives a restart of the lead.
- The line for a subagent that worked no item says it reported on the plan's parent, not that it finished it. Thanks to @salmonumbrella ([#496](https://github.com/Dangerboi/kata-plugin/issues/496)).
- One marker decides what a subagent works on: with a `task: <ref>` or `Kata task: <title>` line, every other title and ref in its text is context, also when that item is held. Thanks to @salmonumbrella ([#721](https://github.com/Dangerboi/kata-plugin/issues/721), [#563](https://github.com/Dangerboi/kata-plugin/issues/563)).
- A subagent whose prompt or description is exactly an item's title or ref works that item, however short the title; when the two name different items, the spawn is refused. Quotes of other scripts («…», 「…」) count as quotes. Thanks to @salmonumbrella ([#720](https://github.com/Dangerboi/kata-plugin/issues/720)).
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
- A follow-up that says nothing no longer reports the previous run's answer again. Thanks to @salmonumbrella ([#649](https://github.com/Dangerboi/kata-plugin/issues/649)).
- A follow-up sent before the plugin has handled the end of the subagent's earlier run no longer loses that run's answer.
- A subagent whose assignment failed, or whose item somebody else had, leaves its report on the item or the plan parent instead of losing it. Thanks to @salmonumbrella ([#810](https://github.com/Dangerboi/kata-plugin/issues/810)).
- Under `KATA_DEFAULT_PROJECT`, the items a subagent plans for itself carry the repository's label. Thanks to @salmonumbrella ([#827](https://github.com/Dangerboi/kata-plugin/issues/827)).
- Two `subagent` calls with the same prompt no longer get each other's item: they are told apart by their description, and where nothing tells them apart the subagent runs untracked and the lead is told. Thanks to @salmonumbrella ([#856](https://github.com/Dangerboi/kata-plugin/issues/856)).
- A subagent's report that holds a NUL byte is posted without it, instead of being lost. Thanks to @salmonumbrella ([#857](https://github.com/Dangerboi/kata-plugin/issues/857)).
- A question a subagent asks again from the shell while its earlier one is being cleared stays, and so does one it asks while Kata is slow to take it up again.
- With a slow Kata, a subagent that is asked again keeps its item when the end of an earlier run is recorded late, and one that ends before Kata has taken it up again is handed back with its report.
- A flag a subagent sets through Kata's MCP tools counts as its own once Kata accepted it, as one set in the shell does.

#### Inbox and attention

- A `needs-human` or `stuck` mark that a person or another tool set or edited stays through start, block, done, drop, resume and the session's end. The agent is told that the question stands. Thanks to @salmonumbrella ([#529](https://github.com/Dangerboi/kata-plugin/issues/529), [#564](https://github.com/Dangerboi/kata-plugin/issues/564)).
- The first new verdict is delivered also when the first lookup of the event log failed. Thanks to @salmonumbrella ([#627](https://github.com/Dangerboi/kata-plugin/issues/627)).

#### Repository content

- A known issue written as `#id` is kept out of commits and files too; a number such as `#1234` is left to GitHub. Thanks to @salmonumbrella ([#750](https://github.com/Dangerboi/kata-plugin/issues/750)).

#### Status

- The status gives Kata's own reason when its hook settings could not be read, instead of the first 80 characters of an error. Thanks to @salmonumbrella ([#748](https://github.com/Dangerboi/kata-plugin/issues/748)).
- A `kata close` with another command behind it labels the session in AgentsView when its output, or the session Kata recorded with it, shows that it worked. Thanks to @salmonumbrella ([#805](https://github.com/Dangerboi/kata-plugin/issues/805)).
- `/kata refresh` says when a ticket could not be read, and which. Thanks to @salmonumbrella ([#697](https://github.com/Dangerboi/kata-plugin/issues/697)).

#### Saved state

- A storage error while a session is archived or suspended no longer loses its saved plan. Thanks to @salmonumbrella ([#690](https://github.com/Dangerboi/kata-plugin/issues/690)).

## [3.3.0] - 2026-12-20

### Added

#### Settings

- The `contract` option (or `KATA_OPENCODE_CONTRACT`), off by default, has the plugin supply the Kata contract, the lead's inbox and the start of session attention wherever no loaded Kata adapter does, so Kata's hook becomes optional. Thanks to @salmonumbrella ([#449](https://github.com/Dangerboi/kata-plugin/issues/449)).
  - The lead's system prompt gets `<kata_contract>` and `<kata_inbox>` where no loaded adapter supplies the contract, an adapter installed with `--contract=false` included. A subagent gets neither.
  - The attention of the server's `KATA_REF` starts at the lead's first prompt (again at the next request that ends with a user message (normally the person's next message) when Kata could not take it), once per lead session in each server process, with the owner Kata's adapter uses; the Kata launcher's `EXIT` trap ends it, never the plugin.
  - A registry of loaded adapters the plugin cannot read leaves both to nobody, and the TUI's launch check says so. `/kata status` shows who supplies the contract, the inbox and attention.

#### Plans

- The plan block says how many items are delegated: `1/7 done, 4 delegated` in the header, and per phase once the plan has two phases and a delegated item; a line names the active phase (the first with an open item) when every open item of it is delegated. Thanks to @salmonumbrella ([#483](https://github.com/Dangerboi/kata-plugin/issues/483)).

### Changed

#### Status

- A Kata hook installed with `--contract=false` reads `attention only (user) — turn on the plugin's contract option, or run kata agent-hook install opencode` (or `(project)`).

### Fixed

#### Install and update

- A Kata adapter that OpenCode loads from another file, such as one a skills manager installed under its own name, now counts as Kata's: the TUI no longer offers to install the hook, and `/kata status` shows `kata adapter (loaded)`. Thanks to @salmonumbrella ([#449](https://github.com/Dangerboi/kata-plugin/issues/449)).

#### Plans

- Every automatic plan parent now also carries the `kata-session-parent` label, whatever the host, so `kata list` and `kata search --no-label kata-session-parent` can set them aside; the `opencode-session` label stays. A live session that touches a parent an older version made adds the label; `kata list --label opencode-session --status open` finds the rest. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- An automatic plan parent is titled from the first of: the plan's message, the host's session name, the first plan task (`Todo plan: <task>`), the first line of the session's first request, then `opencode session <short id>`. It is no longer titled `Todo plan: tasks`, and a live session that touches a parent still carrying that title retitles it. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- When a session ends, an automatic parent that never got a task closes as wontfix ("session ended before it planned any task"). One with open tasks gets the `needs-review` label, `work.attention` `needs-human` and one comment naming those tasks, even while delegates still run. That session takes those marks back at its next prompt after the end (or its next plan edit), and leaves a label or attention someone else set. Thanks to @salmonumbrella ([#486](https://github.com/Dangerboi/kata-plugin/issues/486)).
- A folder with no Kata project whose git remote ends in a name another repository's project already holds now plans in the project Kata 0.27.0's `kata init` would link it to (`work-co-api` for `work-co/api` when `api` is taken by a project with an alias, then `github.com-work-co-api`), instead of joining the other repository's project. A Kata before 0.27.0 still gets the last part of the remote. Thanks to @salmonumbrella ([#439](https://github.com/Dangerboi/kata-plugin/issues/439)).

- A `kata claim` of a ticket the lead was told to claim (its Kata page assigned it to the lead, Kata 0.27.0 and later) is kept as the lead's own work: it is no longer adopted as the plan parent when the plan has none, so the delegate it was meant to unblock keeps its tracking, and it no longer draws the "not the plan parent" or fresh-session lines. A claim that failed after Kata applied it is kept the same way, and one Kata refused leaves the ticket as it was. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

- A claim the plan does not move to (one made after the plan had a task or ticket item, or while `KATA_REF` fixes the parent) is told to the lead once, with the next todo result, with the advice to start a fresh session and claim the issue first. It is not put in a request's system text, which would break the provider's prompt cache.
- A `kata claim` run in the shell is now read as a claim, as on omp and pi: it becomes the parent of the session's first plan. A lead's shell `kata close` now runs the same follow-ups as on omp and pi (the review label, the tidy of what the plugin wrote on the issue).
- A parked task whose merged PR the start-of-session sweep could not close because Kata wants a confirmed claim (`verify.required`) no longer retries silently at every start: the lead is told once that the PR is merged and how to close it (the item sent completed with `todowrite`, with `pr:<url>` and `confirmed:c:<claim>` evidence), the task stays parked, and the sweep tries it again only after the task's title, status, PR, block reason or, for a plan task, its own `verify.required` changes. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- A task or ticket item blocked on its PR no longer shows its closed issue with `work.attention` still `needs-human` when the merge sweep or a done closes it: the flag is cleared just before each close attempt, and put back if the attempt does not close the issue (Kata refuses it, or it is deferred by the close limit or held for children) while its attention is still as the clear left it, so a parked issue stays visibly parked until it closes and a later retry clears it again, exactly what the first attempt cleared (a review park's `needs-human` or a block's `stuck`) and only while the issue still holds it, or the half-cleared form of it; another writer's attention is left when the retry's close is sent.
- A `kata claim` that failed no longer adopts its issue as the plan parent or drops an existing assignment expiry. When the shell tool's result comes back as a plain string with no exit code, the plugin takes a claim as made only when Kata's own success line for that issue (`OK claim <id>`, `<id> assigned to <actor>`, `<id> already assigned to <actor> (no-op)`, or the `--json` issue) is in the output; an `ERR claim` line (a conflict, an invalid TTL, an unavailable daemon) leaves the assignment, its expiry and the plan binding alone, and one refused claim in a command no longer hides another claim in it that succeeded. Thanks to @salmonumbrella ([#460](https://github.com/Dangerboi/kata-plugin/issues/460)).
- A plan whose parent was named explicitly (`KATA_REF`, a claim, or an init `ref`) and is closed refuses new plain tasks from `todowrite` instead of writing them under it. The refusal says to reopen the parent (`kata reopen <ref>`) if the work belongs there, or to start a new session and claim the new issue first; the closed parent stays closed. Thanks to @salmonumbrella ([#453](https://github.com/Dangerboi/kata-plugin/issues/453)).
- An OpenCode session resumed in another folder keeps the plan's qualified parent when `KATA_REF` is still the short id it was started with, instead of looking that id up in the new folder's project and losing the plan. Thanks to @salmonumbrella ([#467](https://github.com/Dangerboi/kata-plugin/issues/467)).
  - The lead is told which qualified parent the session kept and to set `KATA_REF` to it, and, where the plugin writes the session attention, the attention and the `/todo ref` check name that parent too; a resume in another folder of the same project, a ref that names another issue, or a qualified one, still works as before.

#### Delegates

- A done close that cites a test command the plugin never saw the lead's session run is told so in a `Kata:` note, never a refusal, that names the commands it did run; only a command that passed counts, and the plugin says nothing after a restart or a resume. Work that only touched docs or data is pointed to `external:` and `--reviewed` evidence first, and a subagent's brief says to leave its issue open when its report lists work that remains. A subagent on OpenCode is told nothing of a cited test: the host drops the subagent's shell results before the plugin sees them. Thanks to @salmonumbrella ([#485](https://github.com/Dangerboi/kata-plugin/issues/485)).
- A subagent that ran no tool the host reports to the plugin, such as one that only read an image, no longer loses its answer: the first report of a subagent that was assigned an issue is posted on that issue once, before the issue is handed back as before. A subagent that returned nothing, only the host's own wording for a stop (its failure or interrupt text), or a delegate a restarted lead restored as aborted, still leaves no comment. Thanks to @salmonumbrella ([#471](https://github.com/Dangerboi/kata-plugin/issues/471)).

- A delegate that runs again while its untracked report still waits for the plan parent keeps that report, which is posted with the new run's, instead of losing it.
- A held report of an earlier turn that stopped normally is posted even when the run that follows it is restored as a never-ended abort; only that run's own mid-run text stays unposted.

## [3.2.0] - 2026-12-16

### Changed

#### Requirements

- The fix named for a refused Kata build says to check out a release tag before `make install`: Kata 0.27.0 treats a build past a tag as a development build. Thanks to @salmonumbrella ([#440](https://github.com/Dangerboi/kata-plugin/issues/440)).

### Fixed

#### Plans

- A ticket item or task on an issue that sets `verify.required` can be closed through `todowrite`: Kata's refusal now says to post a claim, have another teammate or author confirm it and cite `confirmed:c:<claim>`, and the retry that cites it reaches the close instead of stopping at its done comment with `idempotency_mismatch`. The automatic parent cites a child's confirmed claim as an `external` account, since Kata takes a confirmed citation only on the claim's own issue. Thanks to @salmonumbrella ([#435](https://github.com/Dangerboi/kata-plugin/issues/435)).
- An automatic parent held open because a child was closed done without evidence (as Kata 0.27.0's web page and Board allow) now gets one comment naming that child and who closed it, so the `needs-review` label explains itself. Thanks to @salmonumbrella ([#441](https://github.com/Dangerboi/kata-plugin/issues/441)).
- An automatic parent cites a child's Kata 0.27.0 `file` evidence as an external account naming the file and the hash the child recorded (an audit parent names it in its close message), where it called it evidence of an unknown type.

#### Delegates

- The line for a delegate that works in another project's folder says to create the issue without `--parent` also when Kata 0.27.0 refuses the link with `link_server_mismatch` or `relay_link_unsupported`, where it named only `federated_read_only`. Thanks to @salmonumbrella ([#436](https://github.com/Dangerboi/kata-plugin/issues/436)).
- On Kata 0.27.0 and later, refusing to delegate or plan a ticket another name owns now names the owner and says that, if it was assigned to you on its Kata page (a local Kata only), `kata claim <ref>` (for a session with a teammate, `kata claim <ref> && kata meta set <ref> teammate <teammate>`) lets you take it. Thanks to @salmonumbrella ([#438](https://github.com/Dangerboi/kata-plugin/issues/438)).

## [3.1.0] - 2026-12-15

### Fixed

#### Plans

- A session that starts while Kata is unreachable no longer saves an empty plan over its saved one: the lead keeps its saved plan parent and tasks while the plugin retries reading that parent from Kata, and a subagent's report waits for that read instead of making a second plan parent.
- While Kata's hub is unreachable, the plugin retries reading the held plan parent after 15 seconds, doubling up to 5 minutes, instead of on every call; `/kata status` retries at once and shows the plan parent as held.

#### Delegates

- A subagent that ran untracked and exited with its report not yet posted (the lead had no plan parent at that moment) is kept when the session ends, so a resumed session posts the report instead of losing it.

## [3.0.0] - 2026-12-15

### Changed

#### Install and update

- **Breaking:** the plugin needs Kata 0.27.0 or later. An older Kata is refused as other hosts refuse one below their minimum: `/kata status` shows `kata 0.26.0 (below 0.27.0)` with `Upgrade Kata and retry.`, the TUI names it at launch, and plan tools fail until Kata is upgraded. After upgrading, rerun `kata agent-hook install opencode` with your original flags and restart OpenCode.

#### Delegates

- Kata's OpenCode hook from 0.27.0 keeps the contract and the lead's inbox off a delegate's system prompt. A hook installed by an older Kata still adds them to every session and Kata 0.27 reports it `ok`, so the plugin still removes them from a delegate (which holds only when Kata's hook runs first); rerunning `kata agent-hook install opencode` replaces it with the 0.27 hook.
- A reply or verdict notice names its author as `actor/teammate` and, when Kata 0.27 reports that the reply was written as a different teammate, adds ` (as <teammate>)`, so the lead can tell which delegate or verifier replied. Without that report, the text is unchanged.
- A subagent's Kata MCP claim, close and other issue writes, and the lead's own with the teammate setting, now carry the teammate on Kata 0.27.0 and later; on an older Kata they run as written; a server that refuses the field on them (a `kata mcp` older than the CLI) is left alone for those writes for 10 minutes, then tried again, so a server restarted on a newer Kata gets it back (one still old refuses the writes sent before its refusal is learned again); its create, comment and notify keep it throughout.

#### Plans

- A todo item or `todo start` that names a ticket closed as a duplicate or as superseded now says which ticket replaced it ("already closed as duplicate of `<ref>`", "superseded by `<ref>`") and to name that one instead, where it advised reopening the ticket. It needs Kata 0.27 or later; any other close, and an older Kata, keep the earlier text.

### Fixed

#### Delegates

- A subagent rollback's claim re-time waits the larger of 18 s and `KATA_HTTP_TIMEOUT` + 3 s (Kata's own 15 s claim budget, or that value, plus 3 s for its ref resolve and the process), up from 5 s. The wait is bounded so a slow hub does not hold the lead's settle queue longer; Kata may still be answering when it ends, and a re-time cut off before Kata answers is retried by the next settle, which re-reads first.

#### Plans

- A hub that cannot be reached (`federation_offline`, exit 7 since Kata 0.27) no longer turns the plan session-local while the local daemon answers. The todo tool does not retry: the call that hit it says Kata's hub is unreachable and may not have gone through, so call it again once the hub answers. Kata 0.24-0.26 return it with exit 1, which stays a plain failure.
- Kata 0.27's `kata close … --confirmed <claim>`, `--refuted <claim>` and `--file <source>:<path>`, and `kata notify … --follow-up <date>`, are read with their values, so the value is no longer taken for the issue the command names.

## [2.9.0] - 2026-12-12

### Added

#### Settings

- A plugin option the plugin does not read shows as a warning in `/kata status` (`X is not an option; did you mean Y?`), where it was ignored without a word.

#### Status

- `/kata refresh` reloads the session's plan from Kata, as it does in dsh and Hermes; the usage line lists it.

### Changed

#### Install and update

- The plugin's entry is `src/kata.ts` and the TUI part `src/tui.ts`, no longer `kata.ts` and `tui.ts`. An npm install, or a local directory in `plugins`, needs no change: the package's `exports` points at the new paths.

#### Plans

- A `todowrite` list with a malformed item is refused with the schema's own words (`todos[0].status is required`), where it named the allowed statuses (`status must be one of ...`).
- The stop-time reminder and the notices that tell the model what to do next name `todowrite`'s own steps (send the list again, cancel an item with a reason), no longer the `todo` tool's ops.
- A stop reminder is given again after each prompt of yours, even when the model made no tool call since the last reminder; before, a prompt that left the model idle after a reminder got none.

#### Delegates

- A subagent's shell command that assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER` is refused even when it runs no Kata command, as in the other hosts.
- What the plugin learns of an MCP server from its `kata_create` and `kata_comment` results (Kata's, or a look-alike that gets no `teammate`) is kept per lead session and its subagents, where every session of the plugin shared it.
- A session saved in the shapes older versions used is no longer converted, so a verdict or a subagent report such a version recorded may be told or posted once more after the update.
- The `work.attention_msg` a subagent's hand-back leaves on its issue is cut at 400 characters, as the plugin's other attention messages are.

### Fixed

#### Plans

- The notice shown when Kata is unreachable and the plan stays local names `todowrite`, this host's own tool, where it said `todo`.

#### Delegates

- An issue a subagent of any host holds counts as held, so a plan task or ticket another host's subagent works is no longer offered to a delegate or closed over its head.
- A subagent's shell and file-write calls that reach the lead's core (the write guard, the shell route) no longer count as the lead's own.
- A shell command that sets `KATA_DB`, `KATA_AUTH_TOKEN` or `KATA_DAEMON` for its own Kata call is no longer rewritten to the plan's project, as one that sets `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` already was.
- A Kata call may print up to 256 MiB, where it was 64 MiB, so a plan parent whose delegate reports outgrow that is still read.

#### Repository content

- A `write` or `edit` call is checked against the file OpenCode names in `filePath`. The guard read `path`, which OpenCode does not send, so every write was checked as if it went anywhere.

## [2.8.0] - 2026-12-11

### Added

#### Install and update

- At each TUI start, one check on the server names a Kata that cannot be started, is unreachable or is below the minimum, with its fix, and offers to install Kata's hook for OpenCode when it is missing or writes attention only (`kata agent-hook install opencode`, after you confirm). A "Not now" is remembered until the hook state changes. Headless `opencode run` shows no notice. Thanks to @salmonumbrella ([#341](https://github.com/Dangerboi/kata-plugin/issues/341)).
- The install guide and README cover `opencode plugin add`, `check`, `update` and `remove`, and say that an entry with a bare package name stays on its installed version. Thanks to @salmonumbrella ([#346](https://github.com/Dangerboi/kata-plugin/issues/346)).

#### Status

- In the TUI, `/kata:status` (also in the command palette) opens the status in a dialog only you see, instead of posting it into the session. Thanks to @salmonumbrella ([#340](https://github.com/Dangerboi/kata-plugin/issues/340)).

- `/kata status` names where each setting that differs from its default came from (`executable=… (option)`, `ref guard off (KATA_REF_GUARD)`) and adds a `warnings` row when a value is neither on nor off, when an option and a variable disagree, or when another host's variable is set while this host's own is not. Thanks to @salmonumbrella ([#323](https://github.com/Dangerboi/kata-plugin/issues/323)).
- `/kata status` puts the fix beside each failing row (Kata that cannot be started, unreachable, below the minimum or unproven, or Kata's hook missing) and ends with `Next: <fix>` instead of `More: kata doctor` when a row failed. Thanks to @salmonumbrella ([#318](https://github.com/Dangerboi/kata-plugin/issues/318)).
- `/kata status` marks an OpenCode older than 2.2.7 (`opencode 2.1.0 (below 2.2.7)`), and the plugin logs it once at setup. Thanks to @salmonumbrella ([#345](https://github.com/Dangerboi/kata-plugin/issues/345)).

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

#### Delegates

- A spawn whose text marks the session's plan parent as its task (`task: <parent>`) no longer runs untracked without a word: the lead is told the parent can't be delegated, and the delegate is told it is the lead's plan parent, to read and not close. Thanks to @salmonumbrella ([#384](https://github.com/Dangerboi/kata-plugin/issues/384)).

## [2.7.0] - 2026-12-09

### Changed

#### Repository content

- The ref guard also checks `str_replace_editor` writes in `file_text`, `insert_text` and `new_str`. Thanks to @salmonumbrella ([#205](https://github.com/Dangerboi/kata-plugin/pull/205)).

#### Status

- `/kata status` recognises Kata's hook installed without the contract (`kata agent-hook install opencode --contract=false`), which leaves OpenCode with no contract and no inbox: the contract line shows `attention only (user)` or `attention only (project)` with the fix, `run kata agent-hook install opencode`.
  - The requests line shows the same text, and `/kata inbox` says Kata is not supplying the inbox, with the same fix.

## [2.6.0] - 2026-12-08

### Added

#### Delegates

- A line `Kata task: <title>` in a `subagent` call's prompt makes a plan item with that title under the lead's plan and binds the delegate to it, so work with no item yet is tracked without a `todo` call first. A title matching a closed item runs untracked with it as context, and the lead's next result says once what was added since the last one. Thanks to @salmonumbrella ([#301](https://github.com/Dangerboi/kata-plugin/issues/301)).

### Changed

#### Delegates

- A subagent's issue now records `opencode.subagent_name`, the `subagent` call's description, and its teammate reads `<description>-<6 hex>` instead of one made from its session id. A resumed subagent keeps the teammate it had. Thanks to @salmonumbrella ([#302](https://github.com/Dangerboi/kata-plugin/issues/302)).
- A `subagent` call refused because its item or ticket is already delegated now gets advice: wait for the holder, name another open item, or give the work its own item with a `Kata task:` line. Thanks to @salmonumbrella ([#313](https://github.com/Dangerboi/kata-plugin/issues/313)).

### Fixed

#### Delegates

- A `subagent` call's prompt may cite a ref Kata has no issue for, such as a GitHub issue in a project of the same name: unless the text marks it as the task (`task: <ref>`, or as the first line's ticket prefix), it is read as text and, while Kata answers, the call is no longer refused for it, and the lead's next `todowrite` result says so once per ref. A missing ref beside the work the text quotes or marks with `task:` stays in the context it is given to read. Thanks to @salmonumbrella ([#304](https://github.com/Dangerboi/kata-plugin/issues/304)).
  - A ref marked as the task that Kata has no issue for is still refused, and the refusal says to fix the ref or drop the mark.

#### Plans

- A stuck Kata call no longer holds OpenCode's shutdown or a location's eviction: the plugin's cleanup now returns within 15 s, saves what is unfinished and leaves it to the next start. Thanks to @salmonumbrella ([#343](https://github.com/Dangerboi/kata-plugin/issues/343)).
- A plan item whose text cites a Kata ticket (not the plan's parent nor another plan item) is created with a related link to it, and the next `todowrite` result says, in one line for the call, that each such item got its own issue and how to work the ticket itself as a ticket item. A cited ref Kata has no issue for gets neither. Thanks to @salmonumbrella ([#303](https://github.com/Dangerboi/kata-plugin/issues/303)).
- A claim of the plan's own parent no longer leaves a note saying the claimed issue is not the plan parent, and a `todo init` with a `ref` that binds a different parent drops the notes of claims seen before it. Thanks to @salmonumbrella ([#306](https://github.com/Dangerboi/kata-plugin/issues/306)).

## [2.5.0] - 2026-12-07

### Changed

#### Delegates

- Each finished subagent is saved in its own entry of the lead's saved state.
  - An earlier version of the plugin that resumes a lead this version saved does not see the lead's finished subagents: a later run of one is tracked as a new spawn.
- A `subagent` call's prompt may cite other issues once it marks the one plan item or ticket it works; the other refs are then context only. Before, a prompt that named more than one ticket or plan item was refused. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).
  - To mark it, quote the item's exact title, or write its qualified ref after `task` or `plan item` with a `:` or `=` between (`task: <project>#<id>`), with bold, italics or backticks around the marker or the ref if you like. A ticket item's action, as the todo list shows it, counts as its title. A ref after `ref:` marks nothing, so it can cite a prior issue.
  - Another item the prompt names by its title or short id still refuses the call.
  - The refusal for naming more than one says how to mark the one to work.

#### Plans

- A `todowrite` reads Kata fewer times. Thanks to @salmonumbrella ([#292](https://github.com/Dangerboi/kata-plugin/issues/292)).
  - The owner check of an open plan task uses the plan's own read of it, and the tickets of ticket items are read together.
  - Removing a task no longer reads the plan again afterwards: a change another writer made meanwhile shows at the next read.

#### Contract

- A subagent's assignment lists the refs its prompt cites only as context, `Context only: <refs>. Read them; do not claim, edit or close them.`, and a follow-up call is told them again. Thanks to @salmonumbrella ([#288](https://github.com/Dangerboi/kata-plugin/issues/288)).

### Fixed

#### Delegates

- A hand back no longer replaces a request someone else left the lead on that issue, on Kata releases after 0.24.0 (CLI and daemon both have `kata notify --no-replace`); the issue still gets `needs-review`. Thanks to @salmonumbrella ([#267](https://github.com/Dangerboi/kata-plugin/issues/267)).
- A lead's verdict lines in its `todowrite` result go on after its Kata daemon is restored from an older database, on Kata releases after 0.24.0. Before, they stopped until Kata had recorded as many events again as the restore took away.
  - An earlier version of the plugin that resumes a lead this version saved can tell a verdict line it told before once more.
- A lead's verdict lines in its `todowrite` result start on Kata releases after 0.24.0, which answer a read past the newest event with a reset instead of an empty page. Before, they could fail to start once Kata held 1000 or more events.
- An archived or deleted lead that still owes work asks OpenCode whether its session ended once per burst of changes its subagents make, such as a run settling, instead of once per saved entry and again after each end of its own.
  - When OpenCode cannot answer, a change saved while it was asked, or any later one, asks again; a question left unanswered for 10 seconds counts as not answered.
  - A server shutdown waits for a question still out, up to those 10 seconds.
- Clearing a hand back's request to the lead (once the issue is closed, or the subagent takes it back) leaves a request another actor has put there since, on Kata releases after 0.24.0 (`kata notify --clear --if-from`). Before, the clear removed it. Thanks to @salmonumbrella ([#290](https://github.com/Dangerboi/kata-plugin/issues/290)).
  - A request the lead or another of its subagents put there is still cleared: Kata compares the sender's actor only.
  - A Kata CLI without `--if-from` clears the request whoever sent it, as before.
- On Kata releases after 0.24.0 (the MCP `kata_notify` tool), a subagent's Kata MCP `kata_notify` that sends a request, direct or in Code Mode, goes out under its teammate, as `kata_create` and `kata_comment` do, overwriting another teammate (an empty one included). The lead's gets the `teammate` setting when it names none. A clear is left alone. Thanks to @salmonumbrella ([#291](https://github.com/Dangerboi/kata-plugin/issues/291)).

#### Status

- In Kata's token identity mode, `/kata status` in a session with no plan yet shows the actor `kata whoami` names as confirmed (Kata releases after 0.24.0). Before, it showed `KATA_AUTHOR` or `USER`, which the daemon ignores in that mode. Thanks to @salmonumbrella ([#289](https://github.com/Dangerboi/kata-plugin/issues/289)).
  - A subagent started before the plan has a parent runs its `kata` commands as that actor.
  - `kata whoami` waits 1.5 s, longer when `KATA_HTTP_TIMEOUT` is longer, up to 10 s.

#### Repository content

- The ref guard learns the issue a shell `kata notify` names after `--if-from <actor>`, not the actor.

## [2.4.0] - 2026-12-05

### Added

#### Plans

- The first `todowrite` takes `workspace: <folder>` for work in another repo whose `.kata.toml` names another Kata project: the plan is made in that project. Thanks to @salmonumbrella ([#270](https://github.com/Dangerboi/kata-plugin/issues/270)).
- When the lead or a delegate writes in a folder whose `.kata.toml` names another project than the plan's, the lead's next `todowrite` result says so once per project, with how to plan there.

### Fixed

#### Plans

- An automatic parent closes when a purge in a child's project hides that child's close event from `kata events`: the child is cited by ref with the evidence types `kata audit closes` lists, and the parent's close message names it. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#260](https://github.com/Dangerboi/kata-plugin/issues/260)).
- A task close Kata's sibling throttle deferred still lands when the plugin's own link writes move the task's revision, as Kata releases after 0.24 do: removing a task frees its dependants, and a task appended behind it blocks on it. Before, the deferred close was dropped. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- An automatic parent closes when a child's close event carries an evidence type the plugin does not know, such as one a newer Kata adds: the evidence is cited as `external:<type> evidence on <child-ref>`, or named in the close message of a parent that closes as an audit. Before, the parent stayed open with `needs-review`. Thanks to @salmonumbrella ([#269](https://github.com/Dangerboi/kata-plugin/issues/269)).

#### Delegates

- A delegate that takes back an issue it handed back clears the hand-back's flag and message when removing `needs-review` moves the issue's revision, as Kata releases after 0.24 do. Thanks to @salmonumbrella ([#257](https://github.com/Dangerboi/kata-plugin/issues/257)).
- A delegate's `shell` `kata` commands run as the lead's actor: each carries `KATA_AUTHOR` set to the actor Kata reports for the lead (before, only a configured author was set), so `USER=` or `env -u KATA_AUTHOR` in the command no longer moves them to another actor. Thanks to @salmonumbrella ([#261](https://github.com/Dangerboi/kata-plugin/issues/261)).
- A subagent's system prompt no longer carries Kata's own contract and the lead's inbox block from Kata's OpenCode hook; it keeps its assignment. This holds when Kata's hook runs before the plugin's. Thanks to @salmonumbrella ([#259](https://github.com/Dangerboi/kata-plugin/issues/259)).

#### Inbox and attention

- The README says Kata's OpenCode hook starts session attention at the first prompt of a root session and never ends it, that a launcher ends it with `kata attention-hook end`, and that the plugin writes no attention end. Thanks to @salmonumbrella ([#264](https://github.com/Dangerboi/kata-plugin/issues/264)).

## [2.3.0] - 2026-12-04

### Changed

#### Contract

- The `todowrite` description, a delegate's assignment and the `Kata:` lines say the same rules in fewer words: about 12% fewer tokens over a typical session, with every rule the agent needs still in place. Thanks to @salmonumbrella ([#221](https://github.com/Dangerboi/kata-plugin/issues/221)).

## [2.2.0] - 2026-12-04

### Added

#### Plans

- An automatic parent made for a session that only delegates has one line per subagent in its body; unless a session name titled it, it is titled by the first subagent's `description` and retitled once when a second subagent spawns (to the words the two share, else the first with `(2 delegates)`). A parent `todo init` titled, one with plan tasks, and one a person retitled keep their title. Reports stay one full comment each. ([#234](https://github.com/Dangerboi/kata-plugin/issues/234))

### Changed

#### Plans

- Todo-created child issue bodies link the parent issue and title, while retaining the task phase.

#### Delegates

- A prompt that names the plan parent by its ref or its quoted title is no longer told it "named no plan item or ticket", and gets no guess: the delegate stays untracked and its report goes on the parent. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).
- The "looks like" guess for an untracked delegate needs two thirds of an item's title words, not half, so a long prompt that shares a couple of words with a short title gets no guess. Thanks to @salmonumbrella ([#237](https://github.com/Dangerboi/kata-plugin/issues/237)).

### Fixed

#### Delegates

- A `subagent` call whose prompt names a blocked plan item or ticket item still takes nothing (the item stays blocked, unclaimed and unstarted), but its report goes on that item's issue, the ticket for a ticket item, instead of the plan parent, and the next `todowrite` result names it. A later run of the same subagent reports on the same issue. Thanks to @salmonumbrella ([#238](https://github.com/Dangerboi/kata-plugin/issues/238)).

## [2.1.0] - 2026-12-03

### Changed

#### Contract

- The text a delegate reads about its issue says the issue is already claimed for it and not to run `kata claim`, so a delegate that follows Kata's own "claim before you work" step is told not to run a `kata claim --if-unowned` that would be refused. Thanks to @salmonumbrella ([#194](https://github.com/Dangerboi/kata-plugin/issues/194)).
- The same text no longer lists `ok` among the `work.attention` values to set, so a delegate stops writing `ok` after it closes. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

#### Plans

- The notice for a `kata claim` that did not become the plan parent is shorter: it says which issue stays the parent and how to work the claimed one (`add an item`), and drops the examples of command shapes. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Delegates

- A subagent's report is never posted on a closed issue. A `subagent` follow-up (`sessionID`) after its issue closed no longer adds a `Report from subagent … (after a follow-up)` comment, where it used to post one; the issue stays closed and the report is not recorded. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- The line that tells the lead a subagent marked a ticket done is shorter: it names the subagent and the ticket, says the ticket stays open, and gives `kata close` with the message and `--test` flags. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).
  - The other evidence flags stay in the `todowrite` description and in Kata's own refusal.

#### Repository content

- The refusal for a call that puts a Kata ref into the repository reads `Refused: this <tool> call puts <ref> into the repository, where Kata refs do not resolve. Describe the behaviour instead and retry.` and no longer mentions `KATA_REF_GUARD`; the setting is unchanged and still shown by `/kata status`. Thanks to @salmonumbrella ([#179](https://github.com/Dangerboi/kata-plugin/issues/179)).

#### Status

- `/kata status` words the note on an actor Kata has not reported `(not confirmed by Kata yet)`, in place of the long fallback explanation. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

### Fixed

#### Plans

- A ticket item's ref is printed once in the plan, not again after its text. Thanks to @salmonumbrella ([#187](https://github.com/Dangerboi/kata-plugin/issues/187)).
- A task that is completed or abandoned no longer reads `delegated` in the plan. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The line for a drop or removal (`Kata: closed as wontfix. …`) comes before every other line of the result, including the line that says the plan has no open task left. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- A `todowrite` `takeover: true` of an item of a crashed session's automatic parent takes the parent too: it closes with its last item when that session ends, like the session's own. Thanks to @salmonumbrella ([#199](https://github.com/Dangerboi/kata-plugin/issues/199)).
- The plan section sent with the next request is read from Kata first when a task is open and delegated, so a task a subagent closed shows as done, not `delegated`. Thanks to @salmonumbrella ([#186](https://github.com/Dangerboi/kata-plugin/issues/186)).
  - A read that fails or runs out sends no plan section, rather than one from memory that may still show the task as delegated.
  - OpenCode reads Kata only when the section is sent: not while the request holds a `todowrite` result.
- A delegate's `todowrite` `done`, `drop` or `block` that names its own assigned issue, by ref or by title, is refused with the Kata command that closes it (and the one that flags it for a person). The refusal comes before a looser match, so a sub-task whose title only contains the issue's title never takes the call; a sub-task with exactly that name does. Thanks to @salmonumbrella ([#198](https://github.com/Dangerboi/kata-plugin/issues/198)).
- A pending plain task a subagent handed back shows `— handed back by <name>: review its report` in the plan and in the stop reminder, until the lead starts it or another delegate takes it; a ticket item gets no mark. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Delegates

- A subagent's or the lead's Kata MCP `kata_create` or `kata_comment` call no longer gets a teammate on another MCP server's tool that only looks like it: once that server's `kata_create` or `kata_comment` returns a result that is not Kata's, the plugin leaves its calls alone until the plugin reloads.
  - A server that has not answered yet, and any server that answers in Kata's shape, keeps the teammate. A failed call changes nothing, unless its error says `teammate` is an unexpected property; another Kata tool such as `kata_show` changes nothing.
- A subagent's rollback no longer waits on the hub before it releases the issue: the subagent's keys clear first, and giving the lead's claim its deadline back has its own bounded wait (5 s, longer when `KATA_HTTP_TIMEOUT` is), so a slow spoke does not hold the lead's queue or leave the issue marked as delegated. A re-time that fails is tried again at the next settle. Thanks to @salmonumbrella ([#182](https://github.com/Dangerboi/kata-plugin/issues/182)).

#### Inbox and attention

- A subagent's hand-back notice goes to the lead's session inbox (`KATA_INBOX_USER` when it is `<actor>/<name>`); without one it goes to `<actor>/<teammate>` when the lead has a `KATA_TEAMMATE`, else to the bare actor's personal inbox as before. A session reads its session inbox, not a person's. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).

#### Repository content

- A `shell` call running `git commit`, `git merge`, `git tag` or `git notes add` with `-F <file>`, `--file <file>`, `--file=<file>` or `-F<file>` (or `-F -` with stdin redirected from a file, for `git commit`, `git tag` and `git notes add`) is refused when that message file names a Kata ref the session works. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).
  - A relative file is read from the folder the Git command runs in; only a regular file of up to 1 MiB is read, so a device, a pipe, and a missing, unreadable or larger-than-1 MiB file are let through.
  - Text a shell command writes to a file is not checked: a message file the same call writes first with `>`, `>>` or `tee` is not read.
- A heredoc or here-string for another descriptor (`git commit -F - 3<<EOF`) and one given to `git merge -F -` (which names a file called `-`) are no longer refused, since Git does not read them as the message. Thanks to @salmonumbrella ([#189](https://github.com/Dangerboi/kata-plugin/issues/189)).

#### Status

- `/kata status` shows ` (project <name>)` on the workspace row whenever the folder resolves to a project, a bound folder with no plan yet included. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).
- `/kata status` drops the actor's note once a Kata call has returned the actor. Thanks to @salmonumbrella ([#192](https://github.com/Dangerboi/kata-plugin/issues/192)).

## [2.0.0] - 2026-12-03

### Added

#### Settings

- `KATA_AGENTSVIEW_LABELS` set to `off`, `0`, `false` or `no` stops the AgentsView session labels (see Delegates); the default is on. It is a variable only, with no plugin option. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).

#### Plans

- A child's `kata_create` and `kata_comment` MCP calls, direct or in Code Mode, carry its teammate (the input's `teammate` is set, overwriting another); the lead's carry the `teammate` setting. `kata_claim` and `kata_close` have no teammate field and run as written; a delegate's MCP create is not pinned to the plan's project. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
- A `todowrite` item that is `in_progress` with a `blocker` and `evidence: ["pr:<url>"]` is parked on an open PR: the plugin writes `work.pr_url`, sets `work.attention=needs-human` and the message `Waiting on review of <url>` (then the blocker), and no longer leaves the `kata meta set` to the agent.
  - When OpenCode starts the session again the plugin asks `gh pr view <url> --json state` about each parked item's PR, at most 10 different PRs, in the background without holding the prompt. A new session does not sweep.
  - It closes an item whose PR `gh` reports merged, citing `pr:<url>`, and the lead's next `todowrite` result says so. A `gh` that is missing, not logged in, offline or slow leaves the item parked, and the next start asks again.
  - An item another session holds, or one a delegate holds, is left alone.
  - A `pr:` that is not one `https` URL, or two of them, refuses the call and changes nothing; a blocker without `pr:` is as before, and `evidence` on an item with no blocker is ignored.
  - A `completed` item that was blocked now also clears its attention.
  - A ticket item parked on a PR writes the PR on its ticket, and its sweep close can close the ticket when it was the last open item. The plugin still adds no `needs-review` label.
- A new plan task `todowrite` makes whose title looks like an open issue outside the plan is still created, and the next `todowrite` result names up to three such issues in a `Kata:` line, suggesting a ticket item (`<ref>: <action>`) if it is the same work. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).
  - The plan's own tasks, its parent, the tickets its items name, closed issues, other plans' tasks and automatic parents raise none, and nothing is blocked.
  - Kata's look-alike check used to be switched off for plan tasks.
- Every plan task `todowrite` makes carries the label `kata-plan`, so `kata ready --unowned --no-label kata-plan` leaves a lead's plan tasks out of the ready queue, where a pending plan task used to be listed as free work.
  - A task an earlier version made gets the label the next time the plugin creates it again. Ticket items (real tickets) and the automatic parent get no `kata-plan` label.
  - The work-a-ready-queue guide uses the flag; a plain `kata ready --unowned` still lists plan tasks.
- `todowrite` closes a `cancelled` item as superseded or duplicate when its `evidence` holds `superseded-by:<ref>` or `duplicate-of:<ref>` (a ref or a plan item's content), instead of wontfix. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - A superseded or duplicate task shows as cancelled.
  - An item that names a ticket is refused with these forms: its `cancelled` only comments on the ticket, so the ticket is closed with `kata close`.
- `todowrite` closes a `completed` item with `no-change-audit:<rationale>` evidence as an audit that found nothing to change. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
- The evidence forms the tool names include `external:<where the work was done>`, for work whose result lives outside the repo. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
- A `todowrite` result says what to do with a plan parent the plugin did not make, in a `Kata:` line after the list. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The first result under a parent nobody owns says it has no owner: the plugin claims only the issues it makes.
  - The result of the call that leaves the plan with no open item says the parent stays open for the agent to close.
- A `todowrite` item marked `completed` without evidence is refused with the passing test commands and the commits the lead's `shell` calls ran since the item started, in a `Kata:` line the model may cite as evidence if they prove the work. Thanks to @salmonumbrella ([#149](https://github.com/Dangerboi/kata-plugin/issues/149)).
  - The test commands are `bun test`, `npm test`, `pytest`, `go test`, `cargo test` and the like. A call with no exit code yet (still running, or in the background) is not listed.
- A `todowrite` item marked `completed` accepts `docbank:<node-id|/absolute/path>` in `evidence` and cites the Docbank file as an attachment. Thanks to @salmonumbrella ([#172](https://github.com/Dangerboi/kata-plugin/issues/172)).
  - Kata's `close --docbank` refuses the revision guard and idempotency key every close here carries, so the plugin links the file to the closing issue first (the ticket, when the item's completion closes it) and closes with `attachment:<id>`.
  - A failed link refuses the item with Kata's error code; a close that fails after a link names the attachment, and a retry reuses it.

#### Delegates

- The lead's next `todowrite` result, a view included, says when a subagent that exited ran untracked and names the open plan item its prompt most resembles. It is told once and only advises: nothing is bound to the item.
  - The line reads `Kata: subagent <name> ran untracked: its task text named no plan item or ticket. It looks like "<title>" (<ref>); name a plan item by its exact title or ref to track it.`
  - Without one clear best match (at least two shared title words, at least half the title, strictly more than any other item) it says to name an item by its exact title or ref.
- The lead's next `todowrite` result, a view included, names each subagent that settled, with the handle of the comment that holds its finding: `Kata: <name> finished <issue>; its finding is <issue>:<suffix>`.
  - The handle is the subagent's own last comment, or the report the plugin posted for it, and works from any issue, so the lead can pass it on to a verifier.
  - A subagent that failed or was aborted reads `<name> failed <issue>` or `<name> was aborted on <issue>`; a qualified ref gives `<project>#<issue>:<suffix>`.
  - An untracked subagent's line names the plan parent its report went on.
  - Each distinct handle is told once, also after a restart; a follow-up's new report is told again. A lead that never calls `todowrite` again sees nothing else.
  - Settling reads the issue once more after posting a report; when that read fails there is no line.
- A subagent's issue carries `opencode.delegate_session_id`, the id AgentsView lists the subagent's own session under (`opencode:` and its session id). `opencode.session_id` stays the lead's. `kata list --meta opencode.delegate_session_id=<id>` finds the issue the subagent worked. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - It stays on the issue after the delegate hands back or closes it, and goes only when an assignment is rolled back.
- With [AgentsView](https://github.com/kenn-io/agentsview) on `PATH`, sessions carry the issues they work as a `kata` label (`agentsview session label <id> kata=<project>#<id>`), so `agentsview session list --label kata=<project>#<id>` finds the sessions that worked an issue. Thanks to @salmonumbrella ([#174](https://github.com/Dangerboi/kata-plugin/issues/174)).
  - An OpenCode child's own session (`opencode:<its session id>`) is labelled with its issue at its first tool use; a delegate that ran no tool, or holds no issue, is not.
  - The lead's session (`opencode:<id>`) is labelled with its plan parent, and with the issues it closes itself: a ticket item that `todowrite` marks `completed`. Plan tasks, delegates' closes and the plugin's own closes at settlement are not labelled.
  - OpenCode runs no result observer, so a `kata close` in the lead's shell is not labelled.
  - The label runs in the background with a 5 s limit and never delays a tool result, a prompt or a turn end; a run that fails or is killed is asked for again, only a succeeded one is kept (at most 64 per session in the process), and a missing `agentsview` is tried once per process.
- A `subagent` whose prompt names a comment (`c:<suffix>`, `<issue>:<suffix>` or `<project>#<issue>:<suffix>`) is told to answer it with `kata comment <its issue> --confirm|--refute <handle> --body-stdin` (or `--supersede`) instead of a plain comment, so Kata links the reply and sends the verdict notice.
  - A bare `c:<suffix>` is to be qualified with its issue. Delegates whose prompt names none get nothing extra.
  - It is added when the delegate starts, or on a later run whose text names one, and stays with the delegate after that.

#### Inbox and attention

- A `todowrite` result tells the lead when someone replies to a comment one of its subagents left: a confirm, a refute or a supersede, or a plain reply from anyone but that subagent and the lead.
  - The `Kata:` line names the subagent, the replier and the comment, quotes the reply as untrusted data and gives the `kata show … --thread` command that reads it.
  - It comes from Kata's event stream, so a verdict still arrives after the verifier closed its own issue, when Kata no longer lists the notice.
  - The plugin reads the stream when a prompt or a tool result finds a check due (15 seconds after the last one, `KATA_INBOX_POLL_SECONDS`), and only while the lead has subagents.
  - It reads the events of every project and keeps the replies to comments on its delegates' issues, so a delegate in another project is covered; it also arrives under Kata's own inbox adapter. A lead forked from another session reads none of its source's.

#### Repository content

- A lookup, claim, close or create the agent makes through Kata's MCP tools teaches the ref guard like the same shell `kata` command: the issue it names is a ref the guard refuses in the repository. Thanks to @salmonumbrella ([#173](https://github.com/Dangerboi/kata-plugin/issues/173)).
  - The tools are `<server>_kata_show`, `kata_claim`, `kata_close`, `kata_create`, `kata_search`, `kata_list`, `kata_next` and `kata_comment`, on any server name, also inside Code Mode.
  - OpenCode runs no result observer, so an MCP claim or close adopts no plan parent and tidies nothing, as a shell claim or close does not.
  - A failed call, a delegate's call and a tool whose result is not Kata's teach nothing.

#### Status

- `/kata status` adds a note to the inbox line when the address is `<actor>/<name>` and `KATA_TEAMMATE` is unset or differs from `<name>`: Kata sends replies to a comment's `<actor>/<teammate>`, so the lead needs `KATA_TEAMMATE=<name>` to receive them. Shown under Kata's own adapter too.
- A `/kata` command (`/kata status` and `/kata inbox`) for OpenCode versions that let a plugin register commands. The contract and inbox lines read `kata agent-hook status opencode --json` and show `kata hook (user)`, `kata hook (project)`, `none — run kata agent-hook install opencode` or `unknown — <reason>` (with no hook behind it the requests line no longer says Kata supplies the inbox); a `versions` row shows the plugin's, Kata's and OpenCode's versions, and the reply ends with `More: kata doctor`. The reply is posted as a synthetic message of the session that the model reads with the next prompt and that does not start a model turn. Thanks to @salmonumbrella ([#163](https://github.com/Dangerboi/kata-plugin/issues/163)).

### Changed

#### Requirements

- **Breaking:** the minimum Kata is 0.24.0, the release every plugin was tested with. Upgrade Kata to 0.24.0 or later; an older Kata now gets the upgrade message (`unsupported_version`). The install guide holds one table of the host and Kata versions.

#### Settings

- **Breaking:** Close transcripts follow Kata's `[close.transcript]` config instead of being forced on. Thanks to @salmonumbrella ([#156](https://github.com/Dangerboi/kata-plugin/issues/156)).
  - The plugin no longer sets `KATA_CLOSE_TRANSCRIPT_ENABLED=true`, so `enabled = false` in Kata's config, global or per project, stops it recording a session on a close.
  - It still passes the session's agent and id, and passes `KATA_CLOSE_TRANSCRIPT_ENABLED` on only when the environment that launches OpenCode sets it.
  - Users who never configured transcripts stop getting them: set `enabled = "auto"` under `[close.transcript]` in Kata's config to keep them ([Record agent sessions on closes](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/record-session-transcripts.md)).

#### Plans

- A `todowrite` `completed` item with a message under 40 characters keeps the message and gains the evidence (`; verified by <evidence>`) and the task title, instead of being refused.
  - The text Kata receives must still reach 40 characters; a blank message or missing evidence is still refused.
  - This applies to a ticket item's note and close, a retried close and a local plan replayed after an outage.
- Plan tasks and the automatic plan parent take Kata's default priority (`[create].default_priority`) instead of none, so `kata next` ranks them with the user's other tickets. A `[create]` section Kata rejects now fails the create and `todowrite` reports Kata's message, where it used to pass unnoticed.
  - Plan tasks made by an earlier version stay unprioritized; replaying them still finds the same issue.
- A `todowrite` plan marks a task delegated to a subagent with its name (`— delegated to <name>`), a ticket item its subagent holds included. Thanks to @salmonumbrella ([#150](https://github.com/Dangerboi/kata-plugin/issues/150)).
- The lead's system prompt no longer carries the plan section on a request whose window holds a completed `todowrite` result. The section changed with almost every plan change and broke the provider's prompt cache for the whole history after it; the model already holds the plan in its own call and the result. The section comes on a request whose window holds none, such as the first one after a compaction that summarized them. A resumed session's history still holds its `todowrite` results, so a resume shows the plan with its next `todowrite` result. Thanks to @salmonumbrella ([#159](https://github.com/Dangerboi/kata-plugin/issues/159)).
  - A change made outside the lead's `todowrite` calls (a delegate closing its item, another tool, another session) reaches the model with its next `todowrite` result or after the next compaction.
- The `todowrite` tool's description is about 335 words, down from about 875: it is sent with every request, so it keeps the list shape, evidence, pausing with `blocker`, ticket items and subagent assignments. Thanks to @salmonumbrella ([#148](https://github.com/Dangerboi/kata-plugin/issues/148)).
  - The rarer rules (an item left out or sent back to pending, a new item cancelled, `takeover: true`, duplicate contents, the claims the plugin holds, hand-backs) are said by the refusal or result line a call meets, and are in the reference.
  - For an item the description rules out the manual `kata create`, `kata claim` and `kata close` of the Kata contract, and points at the contract for the rest of Kata.
- A close Kata's sibling throttle refused is retried with `--dry` first, so a refused retry writes no `close.throttled` event, and the plugin sends the real close only when the dry run passes. Thanks to @salmonumbrella ([#168](https://github.com/Dangerboi/kata-plugin/issues/168)).
  - The wait before each retry starts at 60 seconds, doubles after every refusal up to 15 minutes, and survives a restart; a close due sooner is not held up by a longer wait.
  - A drain stops retrying a parent's other tasks after the first refusal under that parent.
  - This covers task closes, held ticket closes and the automatic parent's close.
  - The `todowrite` result says the close is deferred under Kata's sibling throttle and the plugin retries until the throttle window clears, instead of naming 60 seconds.
- Removing a plan item frees the tasks that wait on it in Kata even when Kata defers its close. A `todowrite` list is one phase, so its tasks are not blocked by each other; a plan another host made with phases keeps its links, each later-phase task blocked by the open tasks of the phase before it. Thanks to @salmonumbrella ([#161](https://github.com/Dangerboi/kata-plugin/issues/161)).

#### Delegates

- A `todowrite` that runs no change (the plan's own list, or only starts held back for a delegate's ticket) is a view: it carries the one-time `Kata:` lines the lead is owed and counts them as told. Thanks to @salmonumbrella ([#185](https://github.com/Dangerboi/kata-plugin/issues/185)).
  - The lines are a settled subagent's finding, an untracked subagent, a verdict and a look-alike; the next result does not repeat them.
  - A refused list leaves them owed, and the read that binds a session at its start shows none.
- A bound delegate's assignment states the `kata` command prefix once, then the comment, close and leave-open rules, and names the evidence kinds, says not to change the actor (no `--as` or `KATA_AUTHOR`) and how to set attention. Thanks to @salmonumbrella ([#164](https://github.com/Dangerboi/kata-plugin/issues/164)).
  - It is held in the delegate's context for its whole run. The open-PR rule is a short clause that names the `work.pr_url` command.
- A subagent's follow-up report, and the note that it exited without closing its issue, are posted as replies to its earlier report, so `kata show --thread` reads them as one conversation. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Kata refusing a reply (its target is gone, an equal reply is already there, the issue is closed) posts the same text as a plain comment; an outage is retried as before.

#### Inbox and attention

- A reply notice says who confirmed, refuted or superseded which of the session's comments, or replied to it, in the `<kata_inbox>` row: `fleet/verifier-1 refuted your comment c:qnb1mp on demo#xvfk (reply cq8s:52q392 on demo#cq8s)`, then `Read it: kata show demo#xvfk --thread c:qnb1mp`. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - The plugin reads the notice's issue once to find the comment; a failed read keeps the old text and adds `Read it: kata show <issue> --thread <reply uid>`.
  - Handles are Kata's own, six characters or longer: Kata lengthens a comment's suffix until it is unique in the project. The notice prints the handle `kata show` gives the comment it reads; a verdict prints that handle for the comment it answers, and its own reply by the handle that lookup read, else by the last six characters of the uid.
  - The sender's teammate shows in the notice's header.

### Removed

#### Delegates

- The plugin no longer makes an issue for a subagent run that has no plan item or ticket: the closed `<namespace>.mission` issue it made as `done` with `external:subagent-run` evidence. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - Sessions saved by an earlier version keep theirs, and the plugin still reads them.

### Fixed

#### Plans

- A fork bound in a new process, from a session whose automatic parent is already closed, leaves that parent closed and starts a new automatic parent, as a resume does, instead of binding the closed one.
- An automatic parent whose children include one closed as duplicate or superseded, or as an audit that found nothing to change, closes. Thanks to @salmonumbrella ([#153](https://github.com/Dangerboi/kata-plugin/issues/153)).
  - Duplicate and superseded children count as closed without proof, like wontfix ones, and the parent no longer carries their evidence kinds, which Kata rejects under `done`.
  - A parent whose children are all audits closes as an audit, with their reviewed paths.
- An automatic parent carries a child's attachment evidence into its own close instead of staying open for review. Thanks to @salmonumbrella ([#170](https://github.com/Dangerboi/kata-plugin/issues/170)).
  - It copies the child's recorded attachment to the parent and cites it; for a child in another project it cites the attachment by child issue, id and name.
- An automatic parent whose only closed children are tasks closed without proof and legacy mission issues closes as `wontfix` at the session end, with a message that it held no proven work, not as `done`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - A legacy mission issue is one an earlier version made for an untracked run; an open one is closed as `wontfix`.

#### Delegates

- A delegate that plans under its own issue with `todowrite` and finishes the plan is told in the result that the issue stays open and that it closes it itself, unless its lead told it to leave the issue open; the plan tool never closes it, and the delegate used to finish with the issue open and no word of it.
- A subagent session's `kata` call keeps the plan's `--workspace` and `--project` only when it targets the plan. Thanks to @salmonumbrella ([#169](https://github.com/Dangerboi/kata-plugin/issues/169)).
  - `kata init` and `kata doctor`, a call with `--daemon` or a `KATA_HOME`, `KATA_SERVER` or `KATA_DSN` assignment, and a call run in a folder whose `.kata.toml` names another project are left as written, so a delegate's `kata init` in a scratch repository no longer binds the lead's workspace.
  - A folder is told by the call's `cd` and `--workspace` (a leading `~` is the home folder) and, for a `shell` call, by its `workdir`.
  - A call after a `kata init` in the same command and folder is left as written too.
  - A delegate bound to a ticket of another project keeps the pin in the lead's workspace.
  - `--teammate` is still added to every call.
- A subagent session that runs without a plan item or ticket has its report posted as a comment on the plan parent, headed `Report from subagent <name>`. Thanks to @salmonumbrella ([#167](https://github.com/Dangerboi/kata-plugin/issues/167)).
  - The plugin makes no completion claim for a run it cannot vouch for.
  - A plan with no parent still gets its automatic parent for the comment, which closes as `wontfix` at the session end if no plan task was added under it.

#### Inbox and attention

- The live inbox asks for the session's actor again with each read and each event, instead of keeping the first answer for the whole session. Thanks to @salmonumbrella ([#171](https://github.com/Dangerboi/kata-plugin/issues/171)).
  - A daemon that takes the actor from the token no longer makes the session drop every request once a plan exists.

## [1.5.1] - 2026-12-01

### Fixed

#### Plans

- A todo item that names a ticket this session's own `subagent` delegate holds or has closed joins the plan instead of being refused with "belongs to a delegate".
  - While the delegate holds the ticket, the lead writes nothing to it and does not start it, and a `todowrite` that sends the item as `in_progress` leaves it pending instead of failing, and the result says why; after the hand-back a resent `in_progress` starts nothing and keeps the `needs-human` flag, and sending the item pending, then `in_progress`, starts it.
  - The item ends completed once the delegate closes the ticket, also when the delegate closed it before the item was listed.
  - A ticket another session's delegate holds is still refused.

#### Delegates

- A later prompt of a delegate whose assignment failed waits up to 24 s (was 15 s) for its retry.
  - The wait ends as soon as the assignment lands, and a delegate whose retry takes longer goes on without its issue.
- A delegate whose `subagent` prompt says "leave the Kata issues open" (plural) is handed back quietly, as with "leave the Kata issue open", instead of getting the full hand-back with `needs-human` and `needs-review`. A refusal such as "do not leave the Kata issues open" still wins.

## [1.5.0] - 2026-12-01

### Changed

#### Delegates

- The mission issue of an untracked `subagent` delegate closes as `done`, not `audit-no-change`.
  - The evidence is `external:subagent-run`, and the message says the mission records the delegate's run and that any change it made is the lead's to verify, so one close is true of research and implementation runs alike.
  - An automatic parent whose children are only missions closes the same way.

### Fixed

#### Plans

- The shell reader reads `$$'…'` as the process id followed by an ordinary quote, so a claim, a delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader leaves redirections (`>log`, `2>/dev/null`, `> log`, `{fd}>file`, `0<<<word`, `< <(cmd)`) and their targets out of a `kata` or `git` call's arguments wherever they sit, and keeps an empty argument written next to one (`''>log`), so a claim, a delegate's `--teammate` pin and `--as` refusal, and the ref guard's `git commit` message check all see the call. Thanks to @salmonumbrella ([#128](https://github.com/Dangerboi/kata-plugin/issues/128)).
- The shell reader reads `$'…'` and `$"…"` words as the text the shell makes of them (`\n`, `\t`, `\xHH`), so a `cd` into such a folder, a delegate's `--as` refusal and the ref guard's `git commit` message check act on what the command runs.
- An issue the plugin worked that is closed outside the mirror (a person, a delegate, your `kata close`) and that is still yours (its owner and teammate unchanged) ends with `todo.status` set from its close reason (the next `todowrite` call or end of a turn finds it; OpenCode does not see your `kata close` as it runs; the ticket of an item that is no longer open is read once more and then at the next session start).
- A `todowrite` list made only of ticket items no longer reopens the plan's closed automatic parent.
  - The parent's audit no longer closes it again right after.
  - An item that creates a plan task still reopens it.
- A session that starts on a closed automatic parent (a resume, a restart or a reload) no longer puts new work under it.
  - The next plan task or mission starts a new automatic parent, and the closed one stays closed as you left it.

#### Delegates

- The mission issue of an untracked `subagent` delegate is titled from the first line of its task that says something.
  - Fenced code blocks, lines of only markdown markers, table rows written with a pipe at each end, `<tag>` lines, one- or two-word headings, emphasised or colon-ended labels of one or two words (`# Target`, `**Context:**`), lines that hold only pointers (a token with a slash or backslash, a URL or a Kata ref, or a label such as `Brief:`, `Checkout:` or `Ticket:`) and the delegate's name are skipped.
  - A heading with content (`# Fix the crash`) gives its text; a list marker and emphasis that wraps the whole line are dropped, and the text after pointers that end a sentence or clause is the title.
  - A long title is cut on a word boundary when one is near the limit.
- A delegate started with the `subagent` tool whose prompt says "leave the Kata issue open" and that exits normally with its issue open is handed back quietly: its report comment stays, and the issue gets no `needs-human`, no `needs-review` label and no request to the lead.
  - The request survives a resume of the lead. A delegate that failed or was aborted still gets the full hand-back, and so does one whose text refuses the phrase, that is a negation directly before it such as "do not leave the Kata issue open" (a refusal wins over a request). A later run keeps the request unless its new text says the phrase or refuses it.
- A closed issue a delegate left marked, with no unfinished delegate of the session holding it, is returned to the lead at the next plan read.

#### Inbox and attention

- A `needs-human` or `stuck` flag the plugin wrote on an issue that is then closed outside the mirror and is still yours (a hand-back's, or a blocked item's) is set back to `ok` without its message, and the hand-back's request to the lead is cleared.

#### Repository content

- The ref guard lets writes and edits inside a `.git/` directory below the folder the session works in through, a nested repository's included, since git never commits anything there.

## [1.4.0] - 2026-11-29

### Changed

#### Requirements

- Tested with Kata 0.24.0. The minimum stays 0.23.0.
  - Kata 0.24.0 upgrades its SQLite schemas 51 through 55 in place, and older binaries cannot open schema 54. Back up `~/.kata` first if you may need to go back to an older Kata.
  - A 0.23 `kata` refuses a 0.24 daemon. Remove stale `kata` binaries from your `PATH`, and update an `executable` setting (or `KATA_OPENCODE_EXECUTABLE`) that points at an old copy.
  - Restart the Kata daemon after upgrading.

#### Plans

- The `todowrite` description, its `evidence` field and a delegate's assignment say `pr:<url>` is evidence only for a merged PR.
  - For an open PR the agent keeps the item `in_progress` with a `blocker` and runs `kata meta set <ref> work.pr_url <url>` itself; the bookkeeping rule no longer reads as forbidding that write.
- The `todowrite` description says which claims the plugin holds.
  - The plugin drops the TTL of a ticket when its item starts and of the plan parent when it adopts it, if the session holds it. A parent named through the first call's `ref` or `KATA_REF` that nobody owns stays unowned.

#### Delegates

- The `todowrite` tool's description tells the lead to delegate by putting the work in the plan, not by creating child issues itself (`kata create`) for delegates to claim. Thanks to @salmonumbrella ([#105](https://github.com/Dangerboi/kata-plugin/pull/105)).
  - It says the plugin claims and assigns the issue and a delegate never runs `kata claim`.
- A delegate's prompt tells it to write its closing report as a quoted heredoc (`kata comment <ref> --body-stdin <<'EOF'`), so an apostrophe, backtick or `$` in the text stays literal in the comment.

#### Repository content

- The ref guard knows more refs. A `<project>#<id>` of the workspace project (from a version 1 `.kata.toml` as `kata init` writes it, else the plan parent's) counts before any of its issues is known. Thanks to @salmonumbrella ([#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
  - Each `kata` command in a lead's `shell` call teaches, before it runs, every argument that is a whole qualified ref, the bare id it takes as an issue and the project it runs under, so `kata comment q7x2 -m done && git commit -am "fix q7x2"` is refused.
  - A `kata show`, `create`, `next` or `claim` the lead runs alone teaches only the issue it prints as a ref.
  - Every other ref in its output (linked issues, children, the parent, refs in the text) and every ref `kata list` or `kata search` prints teaches only its project, so such a bare id stays an ordinary word.
  - A failed command (a non-zero exit, a signal, a kill or a timeout) and the output of a chained command teach nothing. The plugin now reads `shell` output for this.

### Fixed

#### Plans

- A session that is archived with open plan tasks keeps its saved plan, as one with a close still owed does, so unarchiving it resumes the plan; before, only owed closes kept it and the plan was forgotten. A deleted session keeps only what it owes.
- The event subscription that drives the lead's end-of-turn and end-of-session handling is reported and taken again when it fails, instead of stopping those handlers for the life of the plugin instance.
- A session's automatic parent whose automatic-parent mark was never written (Kata failed or the session stopped before it landed) is closed from its children's evidence once the work settles, as it already counts as the session's parent when the session starts again; it no longer stays open.
- `kata claim --ttl 2h <ref>` and the other `kata` options that take a value are read as option values, so a delegate's `kata` call in `shell` is rewritten around them. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106), [#115](https://github.com/Dangerboi/kata-plugin/pull/115)).
- The shell reader keeps arithmetic, redirections and nested substitutions in one command, so a `kata` call in them is found or ignored correctly. Thanks to @salmonumbrella ([#106](https://github.com/Dangerboi/kata-plugin/pull/106)).
  - It keeps arithmetic (`(( ))`, `$(( ))`), redirections (`2>&1`, `&>`, `>|`), line continuations, ANSI-C quoting and nested `$( )` and backtick substitutions, and a newline ends the command before it after a closing `)` or backtick.
- A claim with a TTL (`kata claim --ttl`) on an issue the session holds no longer expires under it.
  - The plugin removes the TTL when it adopts the plan parent (`KATA_REF` or the first call's `ref`), starts an item on a ticket, or assigns a delegate to an issue the lead already owns. An issue without a TTL gets no extra write.
  - The plugin leaves a claim due within 15 s to lapse, so the `assign` that drops the TTL has time to land. That holds while the daemon clock is no more than 15 s ahead of the host.
  - Before it drops a TTL, the plugin reads the issue again and leaves the claim alone if someone else now owns the issue.
  - If it is dropping the TTL to change an item's status or to assign a delegate, it also writes nothing to that issue when its status or metadata changed since it read the issue for that step.
  - A change that lands after that last read is caught only after the plugin's own write, and that step stops there.
  - When a delegate exits having done nothing, its rollback gives the lead's claim the time left to its old deadline, at least 1 minute and at most 24 hours, if the lead still owns the issue and the claim is untimed.
  - A renewal made while the delegate was being assigned becomes that deadline; OpenCode has no claim hook, so a renewal during the run stays timed and the rollback leaves it alone.
  - A claim the sweep already took back leaves the issue `needs-human` with "claim expired without hand-off". When the plugin claims it again, it sets `ok` and removes that message, as Kata's own attention start does.
- A lead's `kata close` in `shell` that already sets the close transcript variables (`KATA_TRANSCRIPT_SESSION_ID` and its companions) no longer gets a second set in front of it.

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
- A `kata` call inside a command substitution in a double-quoted string, such as `echo "$t: $(kata show $t)"` or `REF="$(kata create …)"`, is read like one outside quotes: a `subagent` delegate's `shell` call there gets its teammate and close transcript, and `--as` or an identity assignment there is refused.
- A `kata` command behind `nohup`, `exec`, `timeout`, `env`, `command` or `time` (with their common options) is handled like a bare one. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
  - A `subagent`'s command gets its `--teammate`, `--workspace`, `--project` and close transcript and refuses `--as`, and the lead's close gets its transcript.
- A `subagent` delegate's `shell` call is refused when it assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER`, because the plugin sets a delegate's identity. Thanks to @salmonumbrella ([#98](https://github.com/Dangerboi/kata-plugin/issues/98)).
  - Refused: a `kata` command that assigns one as a prefix (also behind `env`), and a call that sets one in a way that outlives it (a bare assignment, `export`, `declare`, `typeset`, `readonly`, `local`).
  - `env -u` and a prefix on another command are allowed.

#### Repository content

- The ref guard also reads more `git` messages, so a Kata ref the session works is refused there too. Thanks to @salmonumbrella ([#104](https://github.com/Dangerboi/kata-plugin/pull/104)).
  - It reads `git commit` and `git tag` `--trailer` values, the messages of `git merge`, `git tag` and `git notes add` or `append`, and a heredoc or here-string message read with `-F -`, `-F /dev/stdin` or `--file=/dev/stdin`.
- The ref guard also checks a `shell` `git commit` behind `nohup`, `exec`, `timeout`, `env`, `command` or `time`. Thanks to @salmonumbrella ([#109](https://github.com/Dangerboi/kata-plugin/pull/109)).
- `KATA_REF_GUARD` and the `refGuard` option turn the ref guard off when they are `false` or `no`, as they do for `off` and `0`; before, those two values left the guard on.

## [1.3.0] - 2026-11-26

### Added

#### Repository content

- A `write`, `edit`, `patch` or `shell` `git commit` call that adds a Kata ref the session works to a file under the project folder or to a commit message is refused, for the lead and its delegates, and the reason tells the model to describe the behaviour instead. Kata refs only resolve in the local tracker.
  - Set the `refGuard` option to `off`, `0` or JSON `false`, or `KATA_REF_GUARD` to `off` or `0`, to turn it off.

### Fixed

#### Delegates

- On OpenCode 2.4.2, where every `subagent` call runs in the background, a delegate that starts after the lead's turn ended still works its plan item: it gets its assignment, and its report and hand back are recorded. A second `subagent` call naming that item is refused while it runs.

## [1.2.2] - 2026-11-23

### Fixed

#### Plans

- Restarting a closed task you own with `todowrite` reopens it, instead of failing with "no longer owned" when Kata cleared the owner on close.

## [1.2.1] - 2026-11-18

### Fixed

#### Plans

- A plan item named as the plan view lists it, `<content> (<ticket or ref>)`, is that item for every op.
  - `init` and `append` drop that suffix, and a ticket item's own ref repeated after its action, so an item copied from the view keeps its content and shows its ticket once.
  - The stop reminder lists open items the same way, followed by their status.

#### Delegates

- A `subagent` call that names a ticket goes ahead while Kata cannot be reached, and its delegate's assignment is retried on its next use, instead of the call being refused with Kata's error.

#### Inbox and attention

- A request sent while an earlier inbox read was still answering shows in that turn's `<kata_inbox>` section, not only on the next turn.

## [1.2.0] - 2026-11-16

### Changed

#### Plans

- Deleting or archiving a session releases the items it started at once, as omp and pi do when a session ends. Only an item whose close Kata deferred keeps its holder, so the retry still closes it.
- One `todowrite` call runs as one job, so a delegate event or retry timer no longer runs between its steps, and one session waiting on Kata no longer delays another session's turn end, delegate exits or deletion.
- `init` with `takeover: true` is refused and changes nothing; `takeover` applies to ops that name a task.

#### Delegates

- **Breaking:** Delegate records that ended with an issue are kept with the lead's saved state instead of a separate storage entry, so a follow-up to a delegate that ended before the upgrade starts a new, untracked record. Send such follow-ups before upgrading, or name the item again in a new `subagent` call.

### Fixed

#### Plans

- `todowrite` advice speaks `todowrite`'s words.
  - A session OpenCode cannot read is told so, instead of being called a delegate.
  - A first list under a `ref` that leaves out the issue's open items is told to send them, not to pass `replace: true`.
  - The refusals for a delegated task and for held tasks left out of an `init` no longer name ops `todowrite` does not have.
- A session deleted or archived with work left is finished as soon as that work is done, without a restart; one deleted while no instance of its folder ran is ended by the next setup; and a saved session is no longer picked up after the plugin stopped.
- A task whose session ended normally is held again by the session that next starts it; before, any other session could change it without a takeover.
- A session that ends while Kata has deferred a close keeps that task's hold, so the retry still closes it. Before, the release voided the close.
- Two tasks with the same title dropped for the same reason get distinct close messages, which Kata's close throttle no longer refuses.
- A `todowrite` item completed with blank evidence is refused with the plugin's guidance instead of Kata's error, and blank entries beside real evidence are left out of the close.
- Reading the plan retries a held ticket close in a plan of ticket items alone, as every change does.
- An automatic parent's title made from a long message or session name is cut to 120 characters.

#### Delegates

- A subagent is bound to the call whose prompt is its first message, not to an earlier call whose prompt that message merely ends with.
- A `subagent` call that another plugin's hook refuses, or whose background child never starts, frees its plan item at the end of the lead's turn instead of leaving it "already delegated".
- A late end event of a delegate's earlier run no longer ends its follow-up run; a delegate whose session is gone at its end event still exits, and one whose own session is deleted or archived exits as aborted.
- Kata commands in `shell` from a child session the lead does not track run under a teammate derived from the session, and `--as` is refused. Before, they ran as the lead.
- A failed storage or session read in a hook no longer fails a child session's tool calls.
- Archiving or deleting a lead frees the plan items its pending `subagent` calls held, so they can be delegated again after an unarchive.
- A delegate whose assignment failed on an issue another teammate owns no longer comments on, labels or notifies that issue when it exits.
- A mission whose close Kata throttled is saved at once, so a lead that ends or is killed before the retry still closes it when resumed.
- A delegate that starts without a checked `subagent` call follows the same rules as the check.
  - A spawn that names a blocked ticket item runs untracked, as one naming a blocked plan task does.
  - One that names a ticket it cannot take (closed, or another teammate's) is untracked and leaves a mission, instead of failing with its report lost.
  - A ticket Kata could not be read for is no such refusal: the assignment is retried on the delegate's next use, and a delegate that exits before it was decided leaves its report as a mission.

## [1.1.0] - 2026-11-15

### Added

#### Plans

- An automatic parent whose only children besides retired tasks are missions closes as `audit-no-change` instead of staying open for review.
  - A mission adds no evidence to a parent that closes as done, so it never leaves that parent `needs-review`.
  - A mission left open because the plugin could not close it (a pi child's close was throttled or cut off by its shutdown budget, a kill) is closed by the parent's audit once nothing else under the parent is open.

#### Delegates

- A follow-up to an untracked delegate posts its new report on that delegate's mission, also after a restart.
- An untracked delegate (an omp `task` subagent, a pi child or an OpenCode subagent whose task names no plan item or ticket) that exits with a report leaves a mission: a closed child issue of the plan parent with its task, its agent and its report.
  - The plugin makes and closes the mission itself, as `audit-no-change`, so a delegate without `bash` such as omp's `scout` gets one too. Any change the run made is the lead's to verify.
  - With no plan parent, the plugin creates the automatic parent for it; it never creates one beside an explicit parent.

### Changed

#### Plans

- A `todowrite` call, a session start and a turn end make 11–14% fewer Kata calls, which matters most with a Kata daemon over the network.
  - An issue read twice in one call is read once, until anything in the same process writes to Kata. Changes made elsewhere show from the next call on, as before.
  - The effective actor is read once per session and project instead of before every task change, and session start checks that Kata answers once.

#### Delegates

- A delegate is bound to a plan item only when its task text names the item: its title (quoted, as the whole text, or three or more words), its ref, its short id after `issue`, `kata`, `ref`, `task` or `#`, or for a ticket item its ticket's ref.
  - Word overlap, the item marked for delegation and the "current task" handoff no longer bind anything.
  - A spawn that only describes an item's work, such as a reviewer or scout, runs untracked and no longer claims or closes that item; the lead finishes it in `todowrite`.
  - A ticket item whose ticket is the plan parent is not named by that ref, so a delegate's task text may cite the parent.

### Fixed

#### Delegates

- A delegation call with several spawns that name no plan item is no longer refused with "Ticket … is already delegated" when the plan has an open ticket item.
  - A ticket item whose ticket another spawn or delegate has already reserved is not matched again.
- A delegate leaves its issue open when its task text says not to close issues or to leave the issue open; it is handed back (`needs-review`) and the lead closes it after its own checks.

## [1.0.0] - 2026-11-13

### Added

#### Requirements

- The plugin needs OpenCode 2.2.7 or later and Kata 0.23.0 or later, and checks the Kata version before it uses the CLI.
  - It was tested with OpenCode 2.2.7 and Kata 0.23.0.

#### Install and update

- A new plugin package, `@dangerboi/kata-opencode`, keeps OpenCode's todo plans and delegates in Kata.
  - Add it to the `plugins` list of `opencode.json`, or point `plugins` at the `plugins/opencode` directory of a checkout.
  - Plugin options (`executable`, `ref`, `defaultProject`, `author`, `teammate`, `debugFile`) fall back to `KATA_*` variables in the OpenCode server's environment.
  - Run `kata agent-hook install opencode` for Kata's contract, inbox and attention; the plugin does not add them.
  - The TUI sidebar shows the plan with no extra setting; `experimental.todo: true` is needed only for the desktop composer pill.

#### Plans

- `todowrite` is backed by Kata. The model sends the whole list on every call, and the plugin compares it with the Kata plan.
  - New items become issues, `in_progress` starts a task, `completed` closes it with a message and evidence, `cancelled` drops it with a reason, and `blocker` pauses it.
  - A call whose list disagrees with the plan is refused, changes nothing and carries the current list to send back. That covers an open item missing from the list, a started item sent back as `pending` and an item Kata already closed.
  - An item added in Kata outside the session is asked back unchanged, with no offer to cancel it.
  - A second lead session on the same parent can take over an item the first started and lost to a crash: `takeover: true` on the call, recorded on each issue. Refusal texts speak `todowrite`.
  - Content is kept exactly as written, including surrounding spaces, newlines and long text.
  - A content that appears twice in a plan made elsewhere is one item whose changes apply to every open copy. Copies that name the same ticket cannot be changed from `todowrite`; the refusal asks the model to have the user remove the duplicate.
  - Copies closed both ways (some completed, some cancelled) accept either closed status.
  - A session's automatic parent closes when the session is deleted or archived. An automatic parent Kata leaves open on purpose, such as one whose items were all dropped, does not count as work left.
  - When a close or a delegate cleanup is still owed (Kata was unreachable or throttled, or a delegate is still running), the session becomes an ended session and its saved state is kept. The next plugin setup finishes the work in the background, without delaying startup, and then forgets the session.
  - Unarchiving the session, or new activity in it, stops it being an ended session, so a restart never finishes a session that was unarchived.

#### Delegates

- A `subagent` call that names a plan item or a ticket gets that issue, and its session works it as its own teammate.
  - The assignment happens before the delegate's first model call. A task or ticket that is already delegated refuses the call, also for two parallel calls.
  - An assigned delegate's `todowrite` plans under its issue.
- A delegate that exits is rolled back or handed back in Kata.
  - One that exits without running a tool is rolled back.
  - One that leaves its issue open flags it for review and hands it back to the lead with `needs-review`.
- A `subagent` call with `sessionID` stays on the same issue.
  - An open issue is assigned again, and a closed one gets the report as a comment and stays closed.
- Pending delegate work resumes after a restart of the OpenCode server.
- Kata commands in the `shell` tool are routed by session.
  - A delegate's commands get its teammate and the configured author, and `--as` is refused. The lead's commands get the configured author and teammate.
  - A `kata close` records the session that ran it. The lead's close sets `KATA_CLOSE_TRANSCRIPT_ENABLED=true` unless the server sets it.
  - The TUI keeps showing the command the model wrote.

#### Development

- `bun run smoke:opencode` runs the OpenCode plugin in a real headless OpenCode with a scripted model provider and checks the result in a real Kata daemon. It runs locally and is not part of CI.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.5.0...HEAD
[3.5.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.4.0...opencode-v3.5.0
[3.4.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.3.0...opencode-v3.4.0
[3.3.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.2.0...opencode-v3.3.0
[3.2.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.1.0...opencode-v3.2.0
[3.1.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v3.0.0...opencode-v3.1.0
[3.0.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.9.0...opencode-v3.0.0
[2.9.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.8.0...opencode-v2.9.0
[2.8.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.7.0...opencode-v2.8.0
[2.7.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.6.0...opencode-v2.7.0
[2.6.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.5.0...opencode-v2.6.0
[2.5.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.4.0...opencode-v2.5.0
[2.4.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.3.0...opencode-v2.4.0
[2.3.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.2.0...opencode-v2.3.0
[2.2.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.1.0...opencode-v2.2.0
[2.1.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v2.0.0...opencode-v2.1.0
[2.0.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.5.1...opencode-v2.0.0
[1.5.1]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.5.0...opencode-v1.5.1
[1.5.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.4.0...opencode-v1.5.0
[1.4.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.3.0...opencode-v1.4.0
[1.3.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.2.2...opencode-v1.3.0
[1.2.2]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.2.1...opencode-v1.2.2
[1.2.1]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.2.0...opencode-v1.2.1
[1.2.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.1.0...opencode-v1.2.0
[1.1.0]: https://github.com/Dangerboi/kata-plugin/compare/opencode-v1.0.0...opencode-v1.1.0
[1.0.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/opencode-v1.0.0
