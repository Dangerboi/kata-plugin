# Changelog

## [Unreleased]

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

[Unreleased]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.3.0...HEAD
[0.3.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.2.0...antigravity-v0.3.0
[0.2.0]: https://github.com/Dangerboi/kata-plugin/compare/antigravity-v0.1.0...antigravity-v0.2.0
[0.1.0]: https://github.com/Dangerboi/kata-plugin/releases/tag/antigravity-v0.1.0
