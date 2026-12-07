# Changelog

All notable changes to `@dangerboi/kata-dsh` are listed here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/spec/v2.0.0.html). Releases are tagged `dsh-v<version>`.

## [Unreleased]

### Added

- The Kata plugin for the DeepSeek Harness (dsh), built on the shared Kata core. dsh loads the built `lib/kata.js`; the package declares its bundle layer, so `dsh plugin --profile <profile> add @dangerboi/kata-dsh` installs it.
- dsh's own `todo_write` is checked against the Kata plan before it runs, and an allowed list makes its changes in Kata: new items become issues under the session's automatic parent or the `ref` setting, and started items are claimed. An item is sent `completed` only after its issue is closed in Kata, because dsh items carry no evidence; a list that disagrees with the plan is refused with the Kata command to run instead.
- The lead's `subagent` calls bind to the plan item or ticket they name, through the child dsh names in its `subagent/catalog` event. The subagent gets its assignment at its first step, its hand-back comes from its `send_message` to the lead or its last answer, and the lead's turn end settles it as on the other hosts.
- A subagent's Kata command without its teammate and assignment is refused with the exact command to run, since dsh does not let a plugin change a tool's arguments. Identity assignments and `--as` are refused.
- The Kata contract as a system-prompt section, the inbox and the plan as a message at the start of a turn, session attention (written under Kata's `pi` harness name), the ref guard and `/kata status` and `/kata inbox`.
- Plan state, accepted lists and delegates are kept in dsh's storage domain `kata_dsh`, so a resumed session carries on.
