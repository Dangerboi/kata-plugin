---
type: Guide
title: Use the plugins with Kata agent hooks
description: Which hosts need Kata's agent hooks alongside the plugin, the command for each, and how inbox delivery is shared between the hook and the plugin.
generated: { by: codex/gpt-6, at: "2026-12-08T21:54:53Z" }
---

# Use with Kata agent hooks

Kata's hooks add the contract, the inbox and session attention, except on Claude Code, Codex, Antigravity and Hermes, where the plugin supplies the inbox. This plugin adds the plan and delegate tracking (versions: see [compatibility](install.md#compatibility)). Which hosts need the hook:

| Host | Hook | Command |
| --- | --- | --- |
| pi | Optional; the plugin supplies the contract and inbox when the hook does not cover the folder | `kata agent-hook install pi`, or `--contract=false` for attention only |
| oh-my-pi | None; the plugin supplies the contract and writes attention itself | |
| OpenCode | Required | `kata agent-hook install opencode` |
| Claude Code | Required unless the plugin's `contract` option is on, which replaces the contract and has the plugin write session attention for the refs Kata's attention hooks do not cover (all of them without the hooks); the inbox is always the plugin's | `kata agent setup claude`; with the option on, optionally `kata agent-hook install claude --contract=false`, whose attention covers only the `KATA_REF` issue ([Claude Code](#claude-code)) |
| Codex | Required for contract and session attention; the plugin supplies the inbox | `kata agent-hook install codex` |
| dsh | None; the plugin supplies the contract and inbox and writes attention itself | |
| Antigravity | Required (Kata 0.25.0 or later) for the contract and session attention; the inbox is the plugin's. Attention ends only through the Kata launcher's `EXIT` trap, and a resumed conversation starts attention only through the launcher too (the contract is already in the conversation); rerun the install after upgrading Kata | `kata agent-hook install antigravity` |
| Hermes | Optional; without it the plugin supplies the contract and writes session attention. With it installed and approved, Kata supplies the contract when Hermes runs in a Kata workspace (Hermes 1.0.2 runs CLI sessions in a gateway started in its own folder, usually in none), and the attention of a `KATA_REF` that names its project (in cron and one-shot runs the plugin still writes that attention); otherwise the plugin does. The inbox is the plugin's | `kata agent-hook install hermes`, then approve its hooks ([Hermes](#hermes)) |

Run `/kata status` after the install to check it worked; Codex checks with the bundled [`src/status.ts`](../reference/codex.md#status), and Antigravity has no `/kata status`: run `kata agent-hook status antigravity --json` and look for `configured.contract: true`, or start a session and see whether the first plan step reports the hook missing. Where the plugin leaves the contract to Kata, its contract line carries the hook: `kata hook (user)` or `kata hook (project)` when the hook is installed, `attention only (user)` or `attention only (project)` followed by the fix when it is installed without the contract (`--contract=false`), `none — run kata agent-hook install <host>` when it is not, `unknown — <reason>` when Kata could not say. OpenCode and Codex always show it, oh-my-pi never does, and pi and Claude Code show it only while they leave the contract to Kata ([pi](../reference/pi.md), [Claude Code](../reference/claude-code.md#display)).

`kata agent setup` installs hooks and ends with a readiness report; `kata doctor` checks them too. It installs hooks only for `claude` and `codex`: for any other name, such as `opencode` or `pi`, it installs nothing, so use `kata agent-hook install` for those hosts. `kata agent setup --check` reports readiness without installing. From Kata 0.27.0, `kata agent setup --check <host>` reports the real hook state for pi, OpenCode, Hermes, Antigravity and the other hosts too: `ok` (with a note that Kata is offline and cannot confirm the host loads the hook), `missing` (naming `kata agent-hook install <host>`) or `outdated` (naming the command that repairs it). `kata agent setup` reads only the user-scope hook (`agent_setup.go:318`): `kata agent setup <host>` exits 0 with `ok` when the hook is installed at user scope and 1 otherwise, and a project-scope hook reads as missing there. `kata doctor` lists such a host only once it has a Kata hook at user scope, so a missing one shows in `kata agent setup --check <host>` or `/kata status`, not in `kata doctor`. Kata before 0.27.0 reports those hosts as `unknown`, with "Hook inspection is unavailable".

## Inbox rules

Where Kata's hook supplies the inbox and where the plugin does, the rules differ. There is no option to make one follow the other.

| | Kata's hook | This plugin |
| --- | --- | --- |
| Who writes the inbox section | OpenCode; pi under the native adapter | Codex; oh-my-pi; pi without the native adapter; Claude Code, with its `contract` option on or off (its live inbox, when on, keeps the section current); Antigravity; Hermes |
| Addresses read | Any: whatever `KATA_INBOX_USER` names, a bare `<actor>` included | Only `<actor>/<name>`; a bare `<actor>` is a personal inbox and the session reads none |
| Senders shown | Every request, whoever wrote it | Only requests whose `from` is the session's own actor |

A delegate reads an inbox only when the lead has a session address: `KATA_INBOX_USER=<actor>/<name>`, or, with `KATA_INBOX_USER` unset and the host's session-inbox switch on, `<actor>/<prefix>-<folder>-<id6>` (or `<actor>/<KATA_TEAMMATE>`) for a main session whose actor Kata's daemon names: see [give delegates an inbox](give-delegates-an-inbox.md). `/kata status` and `/kata inbox` say which side supplies the inbox ([pi](../reference/pi.md), [Claude Code](../reference/claude-code.md#live-inbox), [OpenCode](../reference/opencode.md), [oh-my-pi](../reference/oh-my-pi.md#live-inbox-delivery)).

## Codex

```sh
kata agent-hook install codex
```

The Codex plugin supplies plan, delegate tracking and the inbox. Kata's hook supplies the contract and session attention.

Do not add `--contract=false` here. On Kata 0.26.0 or later it installs attention only, and the Codex plugin never supplies the contract, so Codex gets none. The status script's `contract hook` row then shows `attention only (user) — run kata agent-hook install codex` (or `(project)`); run that command to add the contract.

## dsh

Kata has no dsh harness, so there is nothing to install. The dsh plugin supplies the contract and the inbox, and for a `KATA_REF` session it calls `kata agent-hook attention-native pi start|end` itself, as the omp plugin does: Kata refuses a harness name it does not know, and with `--session` given the name only selects payload parsing and the session token. `/kata status` shows the attention the plugin wrote. Do not install another session-attention writer for the same issue alongside it. Not checked: a native pi that dsh starts with the same `KATA_REF` holds its own session token, so it may write attention for the issue too.

## Pi

```sh
kata agent-hook install pi
```

The Claude Code mod with its `contract` option on reads `kata agent-hook status claude --json` once when a session starts and behaves as with the option off when Kata's contract hook is configured for the user or the session's project. `/kata status` shows what Kata's hook supplies in Claude Code, pi (under the native adapter) and OpenCode, and says `none — run …` with the install command when the hook is missing. The pi plugin checks the native adapter registry at prompt time. When a contract-enabled adapter covers the current folder, native code alone fetches and inserts contract/inbox sections. Otherwise, the plugin provides those sections. The `kata_todo` section is separate and other extensions' sections are preserved.

Kata's pi hook keeps delegate sessions off the lead's attention with `KATA_ATTENTION_HOST` and does nothing inside omp. Kata gives that hook no contract outside folders with a `.kata.toml`, and the hook passes the session folder as `--workspace`. After upgrading Kata, rerun the install command above and restart pi (a stale hook: see [troubleshoot](troubleshoot.md)). The plugin leaves native attention to that hook and keeps the main process's `KATA_REF`. Delegate processes inherit the plugin's own parent marker (including the parent's provider, model and thinking level), receive a distinct teammate and their own assignment, and receive no contract. When the plugin's handler runs after Kata's adapter (a package install), the plugin removes the contract and the lead's inbox that adapter added to a delegate's prompt, and the delegate's own inbox stays; when it runs first (a settings `extensions` entry, or `-e`), Kata's adapter runs last and gives the delegate its contract and inbox anyway. Kata 0.27.0's adapter skips the contract and inbox only for a child that inherits the lead's `KATA_REF`; the plugin clears it in the child, which works its own assignment instead, so the skip never applies to the plugin's delegates and this removal still handles every one. A delegate still clears the inherited lead `KATA_REF` so its own assigned issue wins. Todo start/block operations still update their task's guarded attention; unfinished children request review on their own issues. See the [pi reference](../reference/pi.md).

With Kata 0.26.0 or later, `kata agent-hook install pi --contract=false` installs the adapter for session attention only. The adapter then adds neither the contract nor the inbox, so the plugin supplies both, with its actor-filtered inbox, and `/kata status` shows the plugin's contract size and inbox delivery. Kata adds nothing to a delegate's prompt either, so the load order above stops mattering: no delegate gets the contract or the lead's inbox from Kata. Rerun `kata agent-hook install pi` to hand the contract back to Kata.

## Oh-my-pi

Kata has no omp harness, so there is nothing to install. For a `KATA_REF` session, and for each ticket the lead claims, marks with `kata meta set ... work.attention ok` or names with `/todo ref`, and for the parent a fork keeps or a resume finds still `ok`, the omp plugin calls `kata agent-hook attention-native pi start|end` itself. Starts and the `KATA_REF` issue's end check the actor and teammate first (at shutdown from a detached process, not atomically); claimed-ticket ends rely on the session token ([limits](../explanation/limits.md)). Pi is the closest harness and only selects payload parsing and the session token. Kata's pi hook does nothing inside omp (`pi.zod`), so a `PI_CODING_AGENT_DIR` shared with omp no longer adds a second attention writer. Do not install another session-attention writer for the same issue alongside it. Subagents receive their own binding and do not run the lead's attention transitions. Once attention starts, the lead also publishes Kata's `KATA_ATTENTION_HOST`, so a native Pi it starts from bash with the same `KATA_REF`, folder and daemon leaves its attention alone; a Pi started in another folder or on another issue tracks its own.

## OpenCode

```sh
kata agent-hook install opencode
```

Run it once for the contract, the inbox and session attention. OpenCode needs Kata 0.27.0 or later: from that release its hook adds the contract and the lead's inbox to the lead's session only, and the plugin refuses an older Kata (`/kata status` shows `below 0.27.0`). After upgrading Kata, rerun the command with the flags you used before and restart OpenCode, so the installed hook is the 0.27.0 one. A hook installed by an older Kata still adds the contract and the inbox to delegates, and Kata 0.27 reports it `ok`; the plugin then removes both from a delegate's prompt, which works only when Kata's hook runs before the plugin's, so reinstalling the hook is the fix. The OpenCode plugin asks the core for the plan section only (no contract, no inbox) and leaves the contract, the inbox and attention to Kata's hook, so nothing needs configuring on the plugin side. The installer probes `opencode --version` to pick the v1 or v2 API (`--api v1|v2` overrides the probe) and installs at user scope; add `--local` for the project folder, or `--attention=false` for the contract alone. Kata's OpenCode hook starts session attention at the first prompt of a root session and never ends it; the end comes from a launcher that runs `kata attention-hook end` in an `EXIT` trap ([Kata's recipe](https://github.com/kenn-io/kata/blob/main/docs/operations/agent-orchestration.md#keep-attention-truthful-with-hooks)). The plugin writes no attention end of its own. Do not install a second session-attention writer for the same issue alongside it.

Do not add `--contract=false` here. On Kata 0.26.0 or later it installs attention only, and the plugin never supplies the contract or the inbox, so OpenCode gets neither. `/kata status` then shows `attention only (user) — run kata agent-hook install opencode` (or `(project)`) on its contract and requests lines; run that command to add them.

## Claude Code

```sh
kata agent setup claude
```

Required unless you turn on the plugin's `contract` option: without the hook the model gets no Kata contract. Run it once for the contract and session attention; the inbox comes from the plugin. It installs three hooks at user scope (the contract on session start, attention on start and end) and prints a readiness line; it does nothing when the hooks are already ready, and its only option is `--check`, which reports readiness without installing. `kata agent-hook install claude` installs the same hooks and takes `--local` for the project folder and `--contract-only` for the contract alone. `kata doctor` is separate: it prints `[ok]` and `[warn]` checks across Kata's config, daemon and agents. The Claude Code plugin (`kata-cc`) stands down when Kata's contract hook is installed: it gives neither the lead nor its delegates a contract of its own, and sends the plan and the inbox sections, so nothing needs configuring on the plugin side. Turn `contract` on only when Kata's hook does not supply the contract, and the plugin then supplies it itself. The plugin's live inbox follower is separate from the hook; `KATA_CLAUDE_LIVE_INBOX=0` turns it off and the plugin then puts the inbox in each prompt ([reference](../reference/claude-code.md#live-inbox)).

With the `contract` option on and Kata 0.26.0 or later, install Kata's hooks without the contract:

```sh
kata agent-hook install claude --contract=false
```

Kata then writes session attention for `KATA_REF`, and the plugin writes it for every other ticket it starts attention on, and `kata agent setup --check claude` reports the Claude Code hooks as ok, with "(contract supplied elsewhere)"; `kata doctor` reports them ready too. `/kata status` shows the contract's size and `kata hook (KATA_REF); plugin (other refs)` on the attention line. Each ref has one writer: Kata's hook for `KATA_REF`, the plugin for any other ticket (claimed tickets, `/todo ref`, `work.attention ok` marks, a parent restored on fork or resume); with `KATA_REF` set, a claim, `/todo ref` or `work.attention ok` mark starts no attention, as without the hook. With the option off, the same hook leaves the session with no contract, and `/kata status` shows `attention only (user) — turn on the plugin's contract option, or run kata agent-hook install claude`. `kata agent setup claude` keeps the recorded choice (`contract = false` in Kata's config) and installs attention only; `kata agent-hook install claude` adds the contract back and clears that choice.

## Antigravity

```sh
kata agent-hook install antigravity
```

Required, with Kata 0.25.0 or later: the plugin injects no contract. When the hook is missing, the lead's first plan step says so (`Kata's contract hook for Antigravity is missing: …`), once per conversation (a recheck shows it again only when its line differs from the last one shown, for example after Kata's hook state changed). Kata's hook supplies the contract and starts session attention; the plugin injects the plan, the inbox and a subagent's assignment through `PreInvocation`, and binds subagents to plan items, so nothing needs configuring on the plugin side. Session attention ends only through the Kata launcher's `EXIT` trap (`kata attention-hook end`), and SessionStart does not fire when a conversation is resumed with `--conversation`, so a resume starts attention only when agy is started through the launcher. Rerun `kata agent-hook install antigravity` after upgrading Kata. See the [Antigravity reference](../reference/antigravity.md) and the [install steps](install.md#antigravity).

Do not add `--contract=false` here either: it installs attention only, the plugin supplies no contract in its place, and the first plan step then reports the hook missing as `attention only (user) — run kata agent-hook install antigravity`.

## Hermes

```sh
kata agent-hook install hermes
```

Optional. Kata writes three shell hooks into the user's Hermes config (`~/.hermes/config.yaml`; `--config <file>` names another profile's): the contract on `pre_llm_call`, attention start on `on_session_start` and attention end on `on_session_finalize`. Hermes runs a shell hook only once it is approved: approve them when an interactive `hermes` asks (Hermes records the approval), or set `hooks_auto_accept: true` in the profile's `config.yaml`. The messaging gateway and cron cannot ask, so there an unapproved hook is skipped with a warning.

The plugin reads, when its sidecar starts, which of those hooks are configured and approved, and fills in the rest:

- **Contract.** With Kata's contract hook approved and Hermes running in a Kata workspace, the contract is Kata's; otherwise the plugin gives it. After a context compression the plugin gives it once either way, since the compressed history no longer holds it.
- **Attention.** With both attention hooks approved, Kata writes the attention of a `KATA_REF` it can resolve (one that names its project, or any when Hermes runs in a Kata workspace), and the plugin writes it for any other ticket. In a cron run and a one-shot run (`hermes -z`) the plugin writes `KATA_REF`'s too: Kata's hook ends attention at `on_session_finalize`, which those runs never fire. Session attention needs Kata 0.25.0 or later.
- **Inbox.** Always the plugin's.

A hook installed or approved while Hermes runs counts once the Hermes process running the session starts again (for CLI sessions, the gateway Hermes starts for them). Kata's contract hook reads its workspace from the folder of that process, not the session's, and gives the contract only inside a Kata workspace; Hermes 1.0.2 starts that gateway in its own folder, so the plugin usually supplies the contract. Kata's attention hooks resolve a `KATA_REF` that names its project (`<project>#<id>`) from any folder, a bare id only inside a workspace; the plugin writes the attention Kata's hooks cannot. `/kata status` shows who supplies the contract and who writes attention.
