# Changelog

## [Unreleased]

### Added

#### Plans

- Mirror the lead's `task.md` checklist into Kata issues under one parent, once agy reports the write. `[x]` is refused until the item's issue is closed with evidence, and an item that starts with `<project>#<short_id>:` works that ticket.

#### Delegates

- Bind an `invoke_subagent` child to the plan item its prompt names, by the conversation id its spawn result gives. Its report and its stop hand the work back; any other subagent runs untracked.

#### Prompts and guards

- Inject the plan rules, the plan, the inbox and a subagent's assignment at model invocations, and remind the lead of open items when it stops idle.
- Refuse Kata refs in Git messages and repository writes, record the conversation on `kata close`, and read a shell command's exit code from its result.

[Unreleased]: https://github.com/Dangerboi/kata-plugin/commits/main/plugins/antigravity
