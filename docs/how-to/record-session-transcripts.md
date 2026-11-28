# Record agent sessions on closes

Kata can record which agent session closed an issue, and link it to that session in [AgentsView](https://github.com/kenn-io/agentsview). Needs Kata 0.23.0; per-project entries (below) need Kata 0.24.0.

Kata keeps this off by default. The oh-my-pi, pi, OpenCode and Claude Code plugins turn it on for their own sessions: omp and pi set `KATA_CLOSE_TRANSCRIPT_ENABLED=true` in the harness process at each session start, and OpenCode and Claude Code set it on each close, unless the variable is already set. There is nothing to configure. The plugin never edits `$KATA_HOME/config.toml` (`~/.kata/config.toml` when `KATA_HOME` is unset), which also configures the daemon.

## Add links

Without `agentsview_url`, Kata records the agent and session ID without a link. To add links, put your AgentsView address in `~/.kata/config.toml`:

```toml
[close.transcript]
agentsview_url = "https://agentsview.example"
```

Kata still reads `agentsview_url` from the file when the variable turns transcripts on. No daemon restart is needed.

Kata 0.24.0 adds per-project entries. An entry uses its own `agentsview_url` and inherits `enabled` when it omits it:

```toml
[close.transcript.project.alpha]
agentsview_url = "https://agentsview.example"
```

A project with an entry never takes the global `agentsview_url`: an entry without one records the agent and session ID with no link, even when `[close.transcript]` sets a URL.

## Turn it off, or let Kata's config decide

The plugin's `KATA_CLOSE_TRANSCRIPT_ENABLED` decides for every project. Kata does not read its config when the variable is `false`, and `true` and `auto` override `[close.transcript] enabled` and every project's `enabled`. The plugin sets `true` when the variable is unset, so the plugin's sessions record even where the config says `enabled = false` globally or for one project. `auto` behaves the same for the plugin, which always names its session. The plugin does not read Kata's config.

Set the variable in the environment that launches the host (omp, pi, OpenCode's server or Claude Code):

- `KATA_CLOSE_TRANSCRIPT_ENABLED=false` turns recording off. The plugin leaves a value that is already set alone, and pi delegates inherit it.
- `KATA_CLOSE_TRANSCRIPT_ENABLED=` (empty) lets Kata's config decide, per-project entries included. Nothing records unless the config turns it on, globally or for the project. Kata 0.23.0 reads an empty value as unset too, but only 0.24.0 has per-project entries.

## What records a session

The oh-my-pi and pi plugins record the session on every close that carries evidence they can see; you add nothing else.

- The plugin's own closes that carry evidence: `todo done` (pi only; omp refuses `done` while the issue is open, so the agent's `kata close` below records the session), the automatic parent's close, and the close of a superseded plan parent when the session adopts another parent (omp and pi). `drop` and `rm` close as wontfix without evidence, and Kata records a session only on a close that carries evidence, so they record none.
- A `kata close` run in the harness's `bash` tool: the agent closing an issue itself, or a delegate closing its own issue.

Each session start exports `KATA_CLOSE_TRANSCRIPT_ENABLED` (unless already set; an empty value stays empty), `KATA_TRANSCRIPT_AGENT` (`omp` or `pi`) and `KATA_TRANSCRIPT_SESSION_ID` (the session's ID) in the harness process. Neither plugin clears the pair at shutdown: a reload or new session starts in the same process and overwrites the pair, and clearing after a slow cleanup could delete the new pair. Kata uses the pair only when both are set. Kata builds the link from the agent name (`<agentsview_url>/sessions/omp/<id>`).

- **oh-my-pi delegates** run inside the lead's process. A delegate's `kata close --done` in its `bash` tool records the delegate's own session, which AgentsView lists as a child of the lead's. The plugin reads that session ID from the delegate's session file; until the file has its header, the close records no session, never the lead's. A delegate's native `drop` and `rm` are mirrored into Kata too, but the mirror closes those as wontfix with no evidence, and Kata records a session only on a close that carries evidence, so they record none. Any close the plugin spawns for a delegate's context carries that delegate's session or none, never the lead's.
- **pi children** are separate processes, and each records its own session.
- **Other harnesses** started from the `bash` tool (for example `claude -p`) inherit the switch and the pair, and Kata prefers the pair over their own session variable. Their closes record the oh-my-pi or pi session that launched them. Unset the pair in the command to record the child's own session.
- **Harnesses outside omp and pi**, run in their own terminal, get no switch from the plugin: add `enabled = true` under `[close.transcript]` in Kata's config to record their closes. Kata then finds Claude Code and Codex sessions by itself. The Claude Code plugin is the exception: every close carries agent `claude` and the lead's session id, its own closes and a `kata close` the lead or a delegate runs in `Bash` alike (the plugin rewrites that command to set the pair). A Claude Code delegate's transcript is part of the lead's session, so its closes record the lead's. `KATA_CLOSE_TRANSCRIPT_ENABLED=false` in the environment Claude Code runs in stops them, and an empty value lets Kata's config decide. Other harnesses need their own session pair or a `[close.transcript.session_id_env]` mapping (see below).

## `session_id_env`

You do not need Kata's `[close.transcript.session_id_env]` table for oh-my-pi or pi: the explicit pair above takes precedence over it. Without the plugin, oh-my-pi and pi both pass the session ID as `PI_SESSION_ID`, so mapping that variable to `pi` would record oh-my-pi closes as pi sessions that AgentsView cannot open.

## Check it

After a close, read the session back from the close event:

```sh
kata events --project <project> --limit 100 --json \
  | jq '.events[] | select(.type == "issue.closed") | {issue: .issue_short_id, transcript: .payload.transcript}'
```

A recorded close shows `{"agent": "omp", "session_id": "<id>"}`, plus a `url` ending in `/sessions/omp/<id>` when `agentsview_url` is set.
