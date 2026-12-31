# kata-cc

[Kata](https://github.com/kenn-io/kata) work tracking for Claude Code. The plugin keeps Claude Code's plan in Kata, a local-first issue tracker for people and coding agents: each plan item is an issue, the delegates that work an item claim it, and every close records evidence and the session that made it. Kata checks each close, and the automatic parent of a session's plan closes once its children are done.

It is a Claude Code mod (a hooks module, `src/register.ts`), so it runs inside Claude Code. It works in the terminal, the desktop Code tab and the VS Code chat panel; `claude -p` and the Agent SDK run its hooks and draw nothing.

## Requirements

- Claude Code 2.1.358, the tested version (2.1.334 is the minimum). The mod API is early access, so a later Claude Code release can need a plugin update.
- Kata 0.28.0 or later (see [compatibility](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md#compatibility)), with `kata` on `PATH` (or set `kataExecutable`). The plugin does nothing useful without it.
- Required unless you turn on `contract`: `kata agent setup claude`, which adds Kata's contract and session attention. The `contract` option replaces the contract; the inbox is always the plugin's. With it on, the plugin writes session attention for the refs Kata's hook does not cover (all of them without the hook). You can pair the option with `kata agent-hook install claude --contract=false`: Kata writes session attention for `KATA_REF`, the plugin supplies the contract and writes attention for other tickets, and `kata agent setup --check claude` and `kata doctor` report the hooks as ok. Each ref has one writer. With `KATA_REF` set, a claim, `/todo ref` or `work.attention ok` mark starts no attention, as without the hook. With the option off, that hook leaves the session with no contract and `/kata status` shows `attention only (user) — turn on the plugin's contract option, or run kata agent-hook install claude`. Check it with `/kata status`.

## Install

```
/plugin install kata-cc --marketplace Dangerboi/kata-plugin
```

Or `claude plugin marketplace add Dangerboi/kata-plugin` and `claude plugin install kata-cc@kata-plugin` from a shell.

`kata-cc` runs in Claude Code only. Codex lists it from the same marketplace and will install it, but cannot run it.

## What it does

- Replaces `TaskCreate`, `TaskGet`, `TaskList`, `TaskUpdate` and `TodoWrite` with one Kata-backed `todo` tool (`init`, `start`, `done`, `drop`, `block`, `append`, `view` and the rest). A plan item can name an existing ticket as `<project>#<id>: <action>`.
- Adds the current plan to each prompt as hidden context, and keeps the model working at the end of a turn while a task is in progress or ready to work on. A pending task that waits on an open one does not count.
- Gives each `Agent` subagent, Workflow agent or teammate the plan item or ticket its task names, and settles it when the agent exits.
- Keeps a session's plan across `/resume`, `/clear` and `/branch`, and finishes what a session left open when it is resumed.
- Draws a plan band above the prompt while the plan has open tasks, a checklist card under each `todo` call (each task's ref links to its Kata issue when Kata serves its web UI), `#` ticket completion in the prompt and a `/todo` command. When Claude Code stops providing `todo` mid-session, the band says so and the model is told to finish the plan with the `kata` CLI.
- Delivers Kata inbox requests to the main session as they arrive.
- Gives a subagent its own inbox (`<actor>/<teammate>`) at spawn and on its tool results, when the lead has a session address: `KATA_INBOX_USER`, or with it unset and the `sessionInbox` switch on, `<actor>/cc-<folder>-<id6>` (or `<actor>/<KATA_TEAMMATE>`) once Kata's daemon names the actor.

## What it runs, changes, sends and stores

The plugin makes no network requests of its own. Everything it records goes to Kata through the `kata` command.

- **Processes.** It runs the `kata` executable (or `kataExecutable`) to read and change issues: create, claim, comment, label and close. With the live inbox on, it keeps one `kata events --tail` process running for the main session. When the session has no plan parent yet, it runs `kata whoami` for the actor; when Kata names none and neither `KATA_AUTHOR` nor `USER` is set, it runs `git config user.name` for the user's name.
- **What Kata receives.**
  - Plan item text and delegate assignments.
  - The lead session's id, as metadata on the plan's issues and delegated issues and in the automatic parent's body, and the workspace's absolute path, as metadata on the automatic parent.
  - A delegate's final report: as a comment on its issue when it left none itself or ran as a follow-up, or, for an untracked delegate, as a comment on the plan parent (on the issue of a blocked item it named, which it is not assigned).
  - On every close, the agent name `claude` and the lead session's id. Whether Kata records the session follows Kata's own `[close.transcript]` config; the plugin sets `KATA_CLOSE_TRANSCRIPT_ENABLED` only when Claude Code's environment does, and then it overrides the config. The id is still passed, and still stored in the metadata above.
- **Tool list.** It removes the task tools listed above and adds `todo`. The plugin answers `todo` calls itself, so they need no permission prompt.
- **Bash commands.** A `kata close` in a `Bash` call is rewritten to set `KATA_TRANSCRIPT_AGENT='claude'`, `KATA_TRANSCRIPT_SESSION_ID='<session id>'` and, only when Claude Code's environment sets it, `KATA_CLOSE_TRANSCRIPT_ENABLED` (an empty value included) for that command. A delegate's `kata` commands get `--teammate`, `--workspace` and `--project` for its assignment (the last two not on a read across projects), its `kata inbox` reads its own address, and a delegate's `--as` is refused. With a derived session address, the lead's bare `kata inbox` gets `env KATA_INBOX_USER='<address>'`. Other commands are left alone.
- **Permissions.** That rewrite (an `env NAME=…` prefix, or bare `NAME=…` words behind prefixes such as `nohup`) stops an allow rule such as `Bash(kata *)` from matching. When Claude Code's own rules would ask about a rewritten call, the plugin allows it only if the command the model wrote is allowed outright. Deny rules, asks from hooks or other plugins, and every other verdict stand. Under auto permission mode the plugin refuses the call instead and tells the model the exact command to run.
- **Delegate spawns.** It appends to each new `Agent` subagent's, Workflow agent's or teammate's prompt its assignment (issue, said to be already claimed for it, teammate, the command to comment on it, the one to close it or, for a ticket, to leave it open for the lead, and the refs its prompt cites only as context), or a note that it has no Kata issue and the lead tracks its work. A resumed agent's prompt is left alone. It refuses a spawn whose item or ticket is already delegated (a Workflow agent of the holder's own run gets a child issue under the item instead; a close of the item that Kata refuses for open children is held until they close), whose prompt names two tickets or items without marking the one it works, or whose ticket cannot be delegated.
- **Prompts it submits.** When `KATA_INBOX_USER` names a session address (`<actor>/<name>`), with `KATA_TEAMMATE=<name>` set too so replies to the lead's comments reach it, or with it unset and the address derived (`<actor>/cc-<folder>-<id6>`, or `<actor>/<KATA_TEAMMATE>`, once Kata's daemon names the actor; replies to the lead's comments reach it only with `KATA_TEAMMATE` set to its name), the main session follows that inbox and submits each new request from the same actor into the session, starting a turn if the session is idle. Turn this off with `liveInbox` off or `KATA_CLAUDE_LIVE_INBOX` set to `off`, `0`, `false` or `no`.
- **Refused tool calls.** A `Write`, `Edit`, `MultiEdit`, `NotebookEdit`, or `git commit`, `merge`, `tag` or `notes` message that would put a Kata ref the session works into the repository is denied, with the reason; the check runs locally. Turn it off with `refGuard` off or `KATA_REF_GUARD=off` (or `0`, `false`, `no`).
- **Local storage.** Each session's plan record is saved in Claude Code's plugin store under `session/<session id>`. Ended sessions' records are dropped after 7 days, or 30 days when the session left work open. With `debugFile` set, the plugin writes a diagnostic log there, capped at its last 1,000,000 characters.
- **Environment.** It reads `KATA_REF`, `KATA_DEFAULT_PROJECT`, `KATA_AUTHOR`, `KATA_TEAMMATE`, `KATA_INBOX_USER`, `KATA_HOME`, `KATA_ATTENTION_HOST`, `KATA_CLOSE_TRANSCRIPT_ENABLED`, `KATA_REF_GUARD`, `KATA_CONTRACT_SOURCE`, `KATA_HTTP_TIMEOUT`, `KATA_AGENTSVIEW_LABELS`, `KATA_KEEP_CLAIM_EXPIRY`, `HOME`, `KATA_CLAUDE_LIVE_INBOX`, `KATA_CLAUDE_SESSION_INBOX`, `KATA_CLAUDE_REF_LINKS`, `KATA_CLAUDE_WORKFLOW_ITEMS`, `KATA_CLAUDE_EXECUTABLE`, `KATA_CLAUDE_DEBUG` and `USER`, and writes none.

## Settings

Set with `/plugin configure kata-cc@kata-plugin` or `--config KEY=VALUE` at install. Nothing has to be set.

| Option | Variable | Default | Meaning |
| --- | --- | --- | --- |
| `liveInbox` | `KATA_CLAUDE_LIVE_INBOX` | on | Deliver inbox requests as they arrive. Either one set off turns it off. |
| `sessionInbox` | `KATA_CLAUDE_SESSION_INBOX` | on | Give the session its own inbox address when `KATA_INBOX_USER` is unset. Either one set off turns it off. |
| `refLinks` | `KATA_CLAUDE_REF_LINKS` | on | Link each task's ref in the todo card to its Kata issue's web page, where Kata gives one (it prints a `web_url` only while its web UI is served). Terminal only. Either one set off turns it off. |
| `workflowItems` | `KATA_CLAUDE_WORKFLOW_ITEMS` | on | Give a Workflow agent whose prompt names no plan item an item from its label, closed with its report when it ends; a `Kata: untracked` line leaves one agent out. Either one set off turns it off. |
| `refGuard` | `KATA_REF_GUARD` | on | Refuse writes and Git messages that name a Kata ref. Either one set off turns it off. |
| `contract` | | off | Add the Kata contract to each prompt (the inbox is always added). Leave off when `kata agent setup claude` is set up. Can be paired with `kata agent-hook install claude --contract=false`; Kata's hook then writes session attention for `KATA_REF` and the plugin for every other ref it starts attention on. With `KATA_REF` set, a claim, `/todo ref` or `work.attention ok` mark starts no attention, as without Kata's hook. |
| `contractSource` | `KATA_CONTRACT_SOURCE` | built-in | A file whose text replaces the Kata contract; applies only with `contract` on. A relative path is read from the session folder and must stay inside it, and a path starting with `~/` from the home folder; use an absolute path otherwise. Blank: `KATA_CONTRACT_SOURCE`, else Kata's built-in contract. A file that does not exist gets one warning per session, and the built-in contract is used; in a folder with a `.kata.toml`, a file Kata refuses (a folder, an unreadable or non-UTF-8 file) gets one warning with Kata's reason; without one it adds none. The session folder decides this, whatever plan the session has. The session keeps the contract it first gets, the built-in one included: start a new session after editing the file or correcting its path. A folder without `.kata.toml` still gets no contract. |
| `kataExecutable` | `KATA_CLAUDE_EXECUTABLE` | `kata` | The Kata executable the plugin runs. |
| `debugFile` | `KATA_CLAUDE_DEBUG` | none | Path of the diagnostic log. |

`/kata status` shows which source set each non-default value and warns about a value it cannot read; the [reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/claude-code.md#settings) has every setting, with its order.

## Documentation

- [Claude Code reference](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/claude-code.md)
- [Install guide](https://github.com/Dangerboi/kata-plugin/blob/main/docs/how-to/install.md)
- [Closing rules](https://github.com/Dangerboi/kata-plugin/blob/main/docs/reference/closing-rules.md) and [limits](https://github.com/Dangerboi/kata-plugin/blob/main/docs/explanation/limits.md)
- [Changelog](https://github.com/Dangerboi/kata-plugin/blob/main/plugins/claude-code/CHANGELOG.md)

## License

MIT. See [LICENSE](https://github.com/Dangerboi/kata-plugin/blob/main/LICENSE).
