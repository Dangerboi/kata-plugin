---
type: Guide
title: Record the agent session on each Kata close
description: How to have Kata record which agent session closed an issue and link it in AgentsView, including per-host overrides, session_id_env and how to check it.
generated: { by: omp/claude-opus-5-6, at: "2026-12-31T18:12:38Z" }
---

# Record agent sessions on closes

Kata can record which agent session closed an issue, and link it to that session in [AgentsView](https://github.com/kenn-io/agentsview). Versions: see [compatibility](install.md#compatibility).

Kata keeps this off by default, and the plugins follow Kata's config: they never turn it on or off. The oh-my-pi, pi, OpenCode, Claude Code, Codex, Antigravity and Hermes plugins name their own session on every close (agent and session ID), the plugin's own closes included, so when Kata's config turns recording on, a close records the session that made it. The plugin never edits `$KATA_HOME/config.toml` (`~/.kata/config.toml` when `KATA_HOME` is unset), which also configures the daemon.

## Turn it on

Add this to `~/.kata/config.toml` (or put `enabled` under a project entry, below, to turn it on for one project):

```toml
[close.transcript]
enabled = "auto"
agentsview_url = "https://agentsview.example"
```

`auto` records when the close names a session, which the plugin's closes always do. `true` records every close that carries evidence. `false` records none. Without `agentsview_url`, Kata records the agent and session ID without a link. No daemon restart is needed.

## Add links

Links come from `agentsview_url` under `[close.transcript]` (above). Kata still reads it from the file when `KATA_CLOSE_TRANSCRIPT_ENABLED` turns transcripts on.

Per-project entries: an entry uses its own `agentsview_url` and inherits `enabled` when it omits it:

```toml
[close.transcript.project.alpha]
agentsview_url = "https://agentsview.example"
```

A project with an entry never takes the global `agentsview_url`: an entry without one records the agent and session ID with no link, even when `[close.transcript]` sets a URL.

## Override it for one host

The plugin does not read Kata's config and does not set `KATA_CLOSE_TRANSCRIPT_ENABLED`; it passes the variable on only when the environment that launches the host (omp, pi, OpenCode's server or Claude Code) sets it. Kata treats the variable as stronger than every `enabled` in its config, so set it only to override the config for everything that host runs:

- `KATA_CLOSE_TRANSCRIPT_ENABLED=false` turns recording off, and `true` or `auto` turns it on, for every project. pi delegates inherit it.
- `KATA_CLOSE_TRANSCRIPT_ENABLED=` (empty) lets Kata's config decide, as when it is unset.

## What records a session

The oh-my-pi and pi plugins record the session on every close that carries evidence they can see; once Kata's config turns recording on, you add nothing else.

- The plugin's own closes that carry evidence: `todo done` (pi only; omp refuses `done` while the issue is open, so the agent's `kata close` below records the session), the automatic parent's close, and the close of a superseded plan parent when the session adopts another parent (omp and pi). Kata records a session only on a close that carries evidence. `drop` and `rm` close as wontfix without evidence, so they record none; one that cites `superseded-by:<ref>` or `duplicate-of:<ref>` (pi's and Claude Code's `todo`, OpenCode's `cancelled` item) closes with that as its evidence, so it records the session. omp's own list has no evidence field.
- A `kata close` run in the harness's `bash` tool: the agent closing an issue itself (a ticket its delegate finished included), or a delegate closing the plan item it works, or its ticket when it was told it may.

A close made through Kata's MCP `kata_close` records no session: the tool has no session fields and the plugin cannot add them. Close through `kata close` in the shell when the session must be recorded.

Each session start exports `KATA_TRANSCRIPT_AGENT` (`omp` or `pi`) and `KATA_TRANSCRIPT_SESSION_ID` (the session's ID) in the harness process. Neither plugin clears the pair at shutdown: a reload or new session starts in the same process and overwrites the pair, and clearing after a slow cleanup could delete the new pair. Kata uses the pair only when both are set. Kata builds the link from the agent name (`<agentsview_url>/sessions/omp/<id>`). The switch stays as the launching environment set it; the plugin adds none.

- **oh-my-pi delegates** run inside the lead's process. A delegate's `kata close --done` in its `bash` tool records the delegate's own session, which AgentsView lists as a child of the lead's. The plugin reads that session ID from the delegate's session file; until the file has its header, the close records no session, never the lead's. A delegate's native `drop` and `rm` are mirrored into Kata too, but the mirror closes those as wontfix with no evidence, and Kata records a session only on a close that carries evidence, so they record none. Any close the plugin spawns for a delegate's context carries that delegate's session or none, never the lead's. The plugin's own close of the plan task of a subagent on another host records the lead's session.
- **pi children** are separate processes, and each records its own session.
- **Other harnesses** started from the `bash` tool (for example `claude -p`) inherit the pair (and the switch, when the launching environment set one), and Kata prefers the pair over their own session variable. Their closes record the oh-my-pi or pi session that launched them. Unset the pair in the command to record the child's own session.
- **Harnesses outside omp and pi**, run in their own terminal, get nothing from the plugin: set `enabled` under `[close.transcript]` in Kata's config to record their closes. Kata then finds Claude Code and Codex sessions by itself. The Claude Code plugin is the exception: every close carries agent `claude` and the lead's session id, its own closes and a `kata close` the lead or a delegate runs in `Bash` alike (the plugin rewrites that command to set the pair). AgentsView lists a Claude Code subagent as its own session (`agent-<agentId>`), but Kata accepts only a UUID as a Claude transcript id, so a subagent's closes record the lead's session. The plugin writes the subagent's own id on its issue as `claude.delegate_session_id` (see [metadata](../reference/metadata.md)). Kata's config decides whether they record; `KATA_CLOSE_TRANSCRIPT_ENABLED` in the environment Claude Code runs in overrides it. Other harnesses need their own session pair or a `[close.transcript.session_id_env]` mapping (see below).

## `session_id_env`

You do not need Kata's `[close.transcript.session_id_env]` table for oh-my-pi or pi: the explicit pair above takes precedence over it. Without the plugin, oh-my-pi and pi both pass the session ID as `PI_SESSION_ID`, so mapping that variable to `pi` would record oh-my-pi closes as pi sessions that AgentsView cannot open.

## Check it

After a close, read the session back from the close event:

```sh
id=$(kata audit closes --project <project> --json | jq '[.rows[] | select(.issue == "<short id>") | .event_id] | max')
if [ "$id" = null ]; then echo "no close of <short id> in the audit"; else
  kata events --project <project> --after $((id - 1)) --limit 1 --json \
    | jq --argjson id "$id" '.events[] | select(.event_id == $id and .type == "issue.closed") | .payload.transcript'
fi
```

A recorded close shows `{"agent": "omp", "session_id": "<id>"}`, plus a `url` ending in `/sessions/omp/<id>` when `agentsview_url` is set, and a close that recorded no session shows `null`. A close older than a purge in the project prints nothing here, because Kata hides events older than a purge (kenn-io/kata#1406).

## Find the sessions that worked an issue

Going from an issue to its sessions, or from a session to its issues, you have these lookups:

- `agentsview session list --label kata=<project>#<id>` lists the sessions the plugin labelled with the issue: a delegate's own session and, for the lead, the plan parent and the issues it closed itself. It needs [AgentsView](https://github.com/kenn-io/agentsview) installed. The oh-my-pi, pi, OpenCode and Claude Code plugins set the labels in the background when `agentsview` is on `PATH` and stop when `KATA_AGENTSVIEW_LABELS` is `off`; the other hosts' plugins set none. See your host's reference (for example [oh-my-pi](../reference/oh-my-pi.md#agentsview-labels)).
- `kata list --status all --meta <host>.delegate_session_id=<id>` (`omp`, `pi`, `opencode` or `claude`) finds the issue a delegate's session worked, from the id AgentsView lists the session under. Keep `--status all`: `kata list` shows open issues only by default, and the issue is closed once the delegate closed its plan item or the ticket was closed.
- `kata audit closes` has no `--issue` or `--session` filter, and its rows carry no `transcript` field until kenn-io/kata#1399, so use the two lookups above.
