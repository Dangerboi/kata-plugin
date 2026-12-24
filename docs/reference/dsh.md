---
type: Reference
title: dsh plugin settings and behavior
description: Reference for the DeepSeek Harness (dsh) Kata plugin, covering settings, the todo_write check, delegates, shell identity, the /kata command, attention and session state.
generated: { by: claude-code/claude-opus-5-5, at: "2026-12-24T00:48:08Z" }
---

# dsh reference

Terms are defined in the [glossary](../../GLOSSARY.md).

Verified against dsh 0.2.3-alpha.4: the host behavior this page describes (event names, payload shapes, the sandbox, the plugin manager) was checked against that release and a later dsh may have drifted. The plugin is also typechecked against the `@deepseek-ai` packages at exactly that version. Why the adapter is native and does not go through dsh's hook bridges is in [#144](https://github.com/Dangerboi/kata-plugin/issues/144).

Package: `@dangerboi/kata-dsh` on npm; a checkout of this repository installs too. Source entry: `plugins/dsh/src/kata.ts`, built to `lib/kata.js` (`bun run build` in `plugins/dsh`, and by the package's `prepack`), which the package's `main` and `exports` name; the npm package ships only the built file. Needs dsh and Kata at the versions in [compatibility](../how-to/install.md#compatibility), Kata checked before CLI use (see [runtime compatibility](../how-to/install.md#runtime-compatibility)). It is a Cordis plugin named `kata`: dsh calls its `apply` with the plugin row's `config` and injects the `subprocess`, `storageDomain`, `systemPrompt`, `commands` and `agents` services. The package declares its bundle layer (`dsh.bundle.patch`), so `dsh plugin add @dangerboi/kata-dsh` (or `dsh plugin add <path to plugins/dsh>` for a checkout, which it links) installs it into a profile (dsh's plugin manager runs `pnpm add`, so pnpm must be on `PATH`); see [install](../how-to/install.md#dsh).

The plugin checks dsh's own `todo_write` tool against the Kata plan ([The `todo_write` tool](#the-todo_write-tool)), binds the lead's `subagent` calls to Kata issues ([Delegates](#delegates)), keeps a subagent's Kata commands on its teammate ([Shell](#shell)), and supplies the Kata contract, the inbox and session attention itself. No Kata hook step is needed.

## Settings

Options go in the plugin row's `config` in the profile's `cordis.patch.yml`. Each falls back to a variable in the environment dsh was started with; the Order column says which source decides: `option` takes the option when it is set (a value counts only when it is a non-blank string, and it is trimmed); `either off` is for `refGuard`, where a JSON `true` is the default and says nothing, so either source turning it off wins. `/kata status` shows where each non-default value came from and warns about an option the plugin does not know, a value it cannot read, two sources that disagree, and another host's variable for the same setting; the warnings are also logged once at start.

| Setting | Scope | Default | Variable | Order | Effect |
| --- | --- | --- | --- | --- | --- |
| `ref` | shared | none | `KATA_REF` | option | Explicit parent issue every session plans under. |
| `teammate` | shared | none | `KATA_TEAMMATE` | option | Optional teammate for the lead; also set in the environment of every Kata process the plugin starts. |
| `author` | shared | none | `KATA_AUTHOR` | option | Existing actor; also set in the environment of every Kata process the plugin starts. |
| `defaultProject` | shared | none | `KATA_DEFAULT_PROJECT` | option | Existing Kata project that collects the plans of folders without a project. |
|  | shared | none | `KATA_CONTRACT_SOURCE` | — | A file whose text replaces the Kata contract. A relative path is read from the session folder and must stay inside it, and a path starting with `~/` from the home folder; use an absolute path otherwise. Empty: Kata's built-in contract, which is also used, and reported by `/kata status`, when the file does not exist. |
| `refGuard` | shared | on | `KATA_REF_GUARD` | either off | `off`, `0`, `false` or `no` (or the JSON `false`) stops the refusal of writes and Git messages that name a Kata ref ([below](#kata-refs-in-repository-content)); either source turning it off wins. `block`, `1`, `true`, `on` and `yes` keep it. Case and surrounding spaces are ignored. |
|  | shared | on | `KATA_AGENTSVIEW_LABELS` | — | No effect on dsh: the plugin puts no labels on its AgentsView sessions. No option. |
|  | shared | none | `KATA_INBOX_USER` | — | The session's inbox address, `<actor>/<name>`. A bare `<actor>` is a personal inbox: the session reads none and says so once. |
|  | shared | `15` | `KATA_INBOX_POLL_SECONDS` | — | Seconds between inbox checks on tool results; `0` checks on every result. A value that is not a number of zero or more is ignored. |
|  | shared | none | `KATA_CLOSE_TRANSCRIPT_ENABLED` | — | Never set by the plugin. A value in the environment that launches the host overrides Kata's `[close.transcript]` config (`false` stops closes recording the session); unset or empty, Kata's config decides. |
|  | shared | none | `KATA_HTTP_TIMEOUT` | — | Kata's own per-request wait for a slow daemon (`30s`, `2m`); Kata 0.27 waits at least 11 s for a remote request and 15 s for a claim. The plugin's fixed waits on `kata daemon locate`, `kata whoami` and a delegate rollback's claim re-time's re-read take it when it is longer, up to 10 s, and the re-time's claim waits the larger of 18 s and the value + 3 s, a bound so a slow hub does not hold the lead's settle queue longer (a re-time cut off before Kata answers is retried by the next settle, which re-reads first) ([limits](../explanation/limits.md)). No option. |
| `executable` | host | `kata` | `KATA_DSH_EXECUTABLE` | option | The Kata executable the plugin itself runs; defaults to `kata`. |
| `debugFile` | host | none | `KATA_DSH_DEBUG` | option | Optional append-only diagnostic log: every error the plugin survives, and every `[kata]` line below. |
| `liveInbox` | host | on | `KATA_DSH_LIVE_INBOX` | option | Live delivery to an idle lead; defaults to on. Set to `false` or `off` for per-step delivery only. |
| `contract` | host | on | — | — | `false`, `off`, `0` or `no` leaves the Kata contract out of the system prompt, for a profile where another extension supplies it; the `todo_write` rules stay. On by default; a value that is neither on nor off warns and leaves it on. |

A leading `~/` in a path setting (the executable, the debug file, the contract source) is the home folder, whether an option or a variable sets it. An error Kata gives because of a configured ref, default project or teammate (`KATA_REF`, `KATA_DEFAULT_PROJECT`, `KATA_TEAMMATE`) ends with `check` and the name it was set under, with its value; `/kata status` warns about a `KATA_TEAMMATE` Kata would refuse and a `KATA_INBOX_POLL_SECONDS` that is no number.

The plugin names what it cannot do on stderr, the channel dsh shows for plugins, in lines that start `[kata] `, and never puts them in the model's context. The first lead of a process writes one line: the first problem found, with its fix (the executable is missing: set `executable` or `KATA_DSH_EXECUTABLE`; the daemon is unreachable: run `kata doctor`; Kata is below the minimum, with both versions; the contract was not fetched, with the first line of the error), or `ready: workspace <folder> (project <name>), kata <version>`. A step that fails (the todo check, a subagent bind, a settle, an end, the saved state) writes one line per kind of step per process, `[kata] <step>: <first line of the error>`; an unreachable Kata is reported only by the first line and by `/kata status`. An option the plugin does not know (`refguard` for `refGuard`, a case-insensitive near match is named), a text option that is not text and a switch that is neither on nor off each write one line at start and show in a `warnings` row of `/kata status`, which is absent when there are none.

dsh starts every child process, the model's shell included, from a copy of its environment without names containing `KEY`, `PASSWORD`, `SECRET` or `TOKEN`, and without `DSH_*`. The plugin's own Kata processes get every `KATA_*` variable dsh was started with back (so `KATA_AUTH_TOKEN` reaches Kata), then the settings Kata reads (`author`, `teammate`). On a Kata that requires a token, the model’s shell has none, so the gate’s `kata close` and a subagent’s retry fail authentication; the upstream asks are for dsh to pass `KATA_*` to the shell or for Kata to provide a token source outside the scrubbed names. Where the plan lives follows the [oh-my-pi rules](oh-my-pi.md#where-the-plan-lives) with `ref` and `defaultProject` in place of `KATA_REF` and `KATA_DEFAULT_PROJECT`. dsh's `todo_write` has no `ref` or `workspace` parameter: for one session, start dsh with `KATA_REF=<ref>`, or in the other repository's folder.

When `KATA_INBOX_USER` is unset, the lead derives a session inbox once Kata's daemon identifies its actor; set `KATA_INBOX_USER` for a fixed address instead. A subagent has no inbox of its own; the lead's session address is where its hand-back goes. Replies to comments use the session teammate, so they reach a derived address only when that teammate matches its name.

## The `todo_write` tool

dsh's `todo_write` sends the whole list on every call, `todos: [{ content, status }]` with status `pending`, `in_progress` or `completed`, and stores it itself. The plugin does not replace the tool. It checks each call in `tools/pre-execute`, after the rest of dsh's chain allows it or asks permission: a list that disagrees with the Kata plan is refused there and changes nothing in Kata or in dsh. Kata is changed in `tools/post-execute`, after dsh's tool stored the list, and Kata's reply is added to the tool's result. A call that dsh declines, the user denies, a guard refuses or the tool rejects (malformed items, blank or repeated content) changes nothing in Kata. If Kata is unreachable at the write, if the plan changed since the check, or if Kata refuses one of the changes, the result says dsh stored the list, what Kata did (nothing, or possibly part of it) and why, and that the next `todo_write` reconciles it. Keep the native todo tool setting `allowParallelInProgress: true`. The plugin cannot read profile settings: with `false`, the tool rejects a list with several `in_progress` items, and Kata is not written.

The first list of a session without a `ref` creates the session's automatic parent issue. An item's identity is its exact `content`, trimmed as dsh stores it.

| In the list | Effect in Kata |
| --- | --- |
| New content, `pending` or `in_progress` | Appended as a child issue of the parent, and started when `in_progress`. |
| `pending` to `in_progress` | The task starts (claimed by the session). |
| `completed` | Accepted only once Kata has the task closed. dsh items carry no message or evidence, so the close is made in the shell first, with `kata close <ref> --done --message '<what changed and how it was verified, 40+ characters>' --test '<command>'` (or `--commit`, `--reviewed`, or `--pr` for a merged PR only); a task Kata dropped may be sent `completed` too. |

A call is refused, with nothing changed, when the list disagrees with Kata. The refusal starts with `Refused: this list disagrees with the Kata plan. Nothing was changed.`, names each problem and ends with the current plan:

- An item sent `completed` whose task is still open: the refusal names the `kata close` command to run first.
- A new item sent `completed`: send it `pending` first.
- An item started that another session holds: the refusal names the task and its holder, before anything is written to Kata; take the task over first.
- An open task missing from the list, unless [somebody else holds it](closing-rules.md) or it waits on a PR (such a task may be left out: it stays open and is named): the refusal says `The new list leaves out tasks that are still open in Kata` (or, for a task the session's list never held, `... but were never in your list`) and lists them with their refs. Keep them in the list, or close their issues as wontfix in the shell first (the refusal names the command), then send the whole list again.
- A started item sent back as `pending`, and the other refusals of the shared list check (see [OpenCode](opencode.md#the-todowrite-tool)).

When Kata cannot read the plan, the call is refused and changes nothing. If Kata fails part-way through one accepted call, the refusal says earlier changes may have been applied and ends with the current plan. A plan task held by a subagent's ticket stays `pending` in Kata, and the result says so.

dsh's description of `todo_write` says nothing of Kata, so the plugin's system-prompt section (`kata:contract`, after dsh's own plan and team sections) adds, for the lead, after the Kata contract, what the list does in Kata: that new work goes in the list first, close an item's issue before sending it `completed`, drop an item by closing it as wontfix, ticket items, how to name an item for a subagent, and how to record a wait. A subagent that holds an issue gets the same rules for its own list, and no contract.

The plan reaches the lead at its first step, and again at the first step after the lead's context is compacted (dsh's `compaction/end` session event, when the compaction did not fail). dsh 0.2.3-alpha.4 has no `/clear` command and announces an agent only as `startup` or `resume`, so a compaction is the only case; dsh's own todo reminder re-sends dsh's list now and then, but not Kata's refs, so the plugin does not rely on it. A subagent's compaction never re-sends the lead's plan: a subagent that holds an issue gets its assignment again at its next step. The compaction event is read from dsh's source and was not seen in a live run (headless runs never compacted). The inbox is checked on each step (`agent/pre-step`), with rate-limited reads. It enters the conversation only when it changed, and one line says so when its requests are withdrawn; a failed read sends nothing. A resumed session remembers what the inbox section told its model, so with `liveInbox: false` a standing request is not sent again and one withdrawn meanwhile is still announced. With live inbox on, a request delivered as it arrived is remembered only while dsh runs: after a restart the resumed session lists it again while it stands, and says nothing if it was cleared meanwhile. An ended session's record stays while it holds work (open tasks or ticket items, an owed close, a local plan). One kept only for a told request is removed by a later start, 30 days after the session ended. When live inbox is on, requests also wake an idle lead through `agent.followup`.

A subagent's `todo_write` reaches Kata only when the subagent holds an assigned issue: it plans under that issue, never the lead's plan. Without one, dsh stores the list and Kata is not touched.

## Delegates

A delegate is a subagent the lead's `subagent` tool starts. The plugin matches the call to a plan item or a named ticket with the rules of the [oh-my-pi reference](oh-my-pi.md): the same naming rules, the same refusals, the same hand back.

| Step | What the plugin does |
| --- | --- |
| The lead's `subagent` call (`tools/pre-execute`) | Matches the call's `prompt`, `description` and `name` against the plan, and holds what it names under the call's id. A call the plan refuses (a task already delegated, for example) is denied with the reason. A call Kata cannot be asked about runs untracked. |
| `subagent/start` and the lead's `subagent/catalog` session event | dsh names the child (`{childId, name}`) before the call's result. |
| The call's result (`tools/post-execute`) | Binds the call to the child: the result's `name` to the one catalog entry with that name. A name more than one catalog entry has binds none, and the child runs untracked. The core then claims the issue for the child's teammate. |
| The child's first step (`agent/pre-step`) | Waits up to 24 seconds for that binding, the core's wait for a delegate's assignment, then adds the assignment as a Kata message: the issue, the teammate and the commands to comment on it and close it. |
| A tool call of the child | Marks it as having acted, so its assignment is no longer rolled back at exit. |
| The child's `send_message` to `lead` | Kept as its hand-back until the child makes another tool call or claims a message of its inbox: dsh uses a message as a report only when neither came after it. |
| `subagent/start` of a child the lead already tracks | A child the lead continues (a message of the lead) has no spawn call: when the lead already tracks it, it binds at once and the exit its earlier run recorded is taken back. After the lead's own exit and resume the lead holds a record only for a child that ran a tool before the exit: the exit hands its issue back but leaves its issue and binding on the record, which the saved state keeps, so the continued child is bound and gets its assignment again. A child that never ran a tool had its assignment rolled back and its record dropped at the exit: its continuation runs untracked. A child continued before the resumed lead's start has put its records back is not recognized either. |
| `subagent/end` | Ends the delegate: `completed` and `aborted` stop reasons as they are, any other as `failed`. Its report is its last `send_message` to the lead when no tool call of its own came after it, else its last assistant text. The core queues the exit behind a claim of the issue that is still running. |

A subagent from an external provider (`local: false`) runs its tools outside dsh's pipeline and is never bound. At the lead's turn end the core settles each delegate as for omp: a delegate that closed its issue returns it to the lead, one that ran no tool is rolled back, and one that left its issue open comments, flags it and hands it back with the `needs-review` label.

A `Kata task: <title>` line in a subagent prompt creates or reuses a plan item and assigns it to that subagent when the lead has a plan, whatever other items and refs the prompt mentions.

## Shell

dsh freezes a tool call's arguments before a plugin sees them, so the plugin cannot rewrite a subagent's command. A subagent's `bash` call that runs Kata without its teammate, its assignment's workspace and project, or the pinned settings the other hosts add, is denied with the exact command to run instead: a sentence that the plugin sets `KATA_AUTHOR`, the transcript variables, `--teammate`, `--workspace`, `--project` and `--for` as needed (so the subagent does not take typing them as breaking its assignment's "no --as or KATA_AUTHOR"), `Run Kata as your teammate, with this exact command instead:` and the command, which then passes unchanged. A subagent that assigns `KATA_AUTHOR`, `KATA_TEAMMATE` or `KATA_INBOX_USER`, or passes `--as`, is refused as on the other hosts. The lead's commands run as written.

The lead's `bash` results feed the evidence the core suggests on a refused close. dsh reports a command that ran and failed as a successful tool call with its code in `value.exitCode`; the plugin counts a call as passed only with exit code 0, and a result without an exit code, a timeout or an abort as failed. The lead's shell `kata claim` and `kata close` are read as on omp (see [claim detection](oh-my-pi.md#claim-detection)): a claim the plan keeps its parent against is told once, as a `Kata:` line on the claim's own result.

## The `/kata` command

`/kata` (or `/kata status`), `/kata inbox` and `/kata refresh` work as in [Pi](pi.md), in the lead session only; a subagent gets a reply saying so. The status shows the session's attention as the plugin writes it, and a `warnings` row when the plugin row has a warning.

## Attention

The plugin starts session attention when a lead starts and ends it when the lead ends, through `kata agent-hook attention-native`. Kata has no dsh harness, and refuses a name it does not know, so the plugin passes `pi`: with `--session` given, the harness name only picks the payload parsing and feeds the owner hash, as for omp.

## Kata refs in repository content

The ref guard refuses a `write` (`content`), an `edit` (`new_string`), a `str_replace_editor` (`file_text`, `insert_text` or `new_str`) or a Git commit or tag message in a `bash` call that puts a ref the session works into the repository under its folder, as on the [other hosts](oh-my-pi.md#kata-refs-in-repository-content). `refGuard: false` turns it off.

## Sessions, settling and restart

dsh runs a lead and its subagents in one process. The plugin makes one core per lead session (an agent whose session has no `parentSession`), at `agent/created`, which dsh waits for before the first turn; there it binds the plan, reads the contract and starts attention.

| Moment | What the plugin does |
| --- | --- |
| `agent/turn-stopping` of a lead | Settles pending closes and exited delegates, then steers a reminder when work remains. |
| `agent/disposed` of a lead | Ends the lead as a session that may resume: drains, releases the tasks it holds, and closes the automatic parent when its children are closed. dsh does not wait for this; the plugin's own teardown does, before it closes its storage. An end of one of its subagents that cannot be recorded yet holds it up by at most 2 s. |
| `agent/created` with `source: resume` | The saved lead comes back with its plan, its accepted list and its delegates, including an untracked subagent whose report was not posted yet (it ended while the lead's plan parent was not read from Kata): the resumed lead posts that report on the plan parent. |
| Next start | A lead that ended with work left (dsh exited first, or Kata was out of reach) is ended again: at most five per start, the ones tried longest ago first, so records that keep failing do not hold back the rest. The plugin saves a lead as ended before it starts the end, so an exit in the middle of it is covered too. |
| The plugin loads again while sessions are live (a config edit, a reload) | At an exit dsh unloads the app's root fiber, the plugin's ancestor, so every lead ends as usual. When only the plugin unloads, its ancestors stay active: the earlier instance does not end a lead whose session dsh still runs, it marks the lead as `ending` and leaves its plan, its automatic parent and its delegates as they are. A subagent with an assigned issue that ended just before the reload keeps its outcome and report, which the new instance posts. When that end cannot be recorded yet (the lead continued the subagent and its earlier exit is still being taken back, or the lead's records are not back yet), the lead, once marked, waits up to 2 s for it, at an exit too; an end still not recorded by then may lose its report. The new instance takes the live leads up as resumes. Its start takes back, as still running and with nothing settled for them, the delegates whose agents dsh still lists (one the lead had just continued has its earlier exit settled first, its report included, and then goes on as a follow-up); the others come back as aborted and are settled as for any resumed lead (a child that ended while no instance of the plugin was loaded left no event, so its real outcome and report are lost). Each live child that has a record is bound again, so a reload raises no "exited without closing" note on a running child. Its sweep leaves live sessions alone. |
| The startup sweep | It waits for the first session of the process to start, or 2 s, whichever comes first, then ends the sessions earlier runs left unfinished (at most five, the longest-untried first), then removes up to five records kept only for a told request for over 30 days. A session resumed by id after that, or a second session of a process that already started one, may be swept first: it then comes back as if its last exit had finished, and revives. |

State lives in dsh's storage domain `kata_dsh` (version 1), table `leads`, one record per lead session, one file per session (the `per-record` layout: two dsh processes that share a home do not overwrite each other's sessions; dsh copies a record file from an older single-file store on first open): the core's saved entries, the folder they belong to, the last accepted list per planning session, and whether the session ended with work left. A record that dsh reads but whose shape this version cannot parse (a different shape of the plugin's own record, for example after a downgrade) is skipped, left in storage and counted in one `[kata]` line at start (`N saved session(s) could not be read; they will not resume`): the plugin still loads and the readable sessions resume. A session whose own record is unreadable starts a new plan and saves it in a record beside the unreadable one (`<session id>-fresh`), which is never overwritten or deleted; a session whose fresh record cannot be read either saves nothing. dsh's JSON backend reads a record file that is not valid JSON, or whose version stamp is outside the domain's accepted versions, as absent: the plugin cannot see such a record, so it is not counted and its session's next save replaces it. The domain's `parse` never throws; a later version of the domain lists the versions it still reads in `compatibleVersions` and migrates in `parse` the same way. A save also marks the session as `ending` before its end starts, so an end that dsh's exit cuts short is finished by the next start, whether or not work is owed.

dsh has no transcript reader in Kata, so closes record no agent session.

See [limits](../explanation/limits.md#dsh).

## The model's Kata commands under the sandbox

The plugin's own Kata calls run through dsh's subprocess service and work under every permission preset. The model's own `kata` commands (the `kata close` the todo check asks for, a subagent's `kata comment`) run in the `bash` tool's sandbox. Under dsh's default `workspace-write` preset that sandbox is another PID namespace, and Kata refuses to start a daemon for a store whose daemon runs in a different namespace: `a kata daemon in another PID namespace owns this store (pid … there …); run kata where that daemon runs, or set KATA_SERVER to reach it`, or `daemon exited before readiness`. `--add-dir <KATA_HOME>` does not change this. Run dsh with `--permission-mode danger-full-access`, or a profile whose permission preset is that, and the commands work. Kata's own message also names `KATA_SERVER` (`kata --help`: it selects a remote daemon), which would reach a daemon the sandbox can connect to; that route has not been tried with dsh. Seen with dsh 0.2.3-alpha.4 and Kata 0.26.0.
