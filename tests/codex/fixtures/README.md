# Codex hook fixtures

Payloads Codex sends to hooks, recorded from a live run and scrubbed: session, turn and agent ids are replaced by fixed
ones, home and workspace paths by `/work`, the account by `codex-builder`, and the encrypted spawn message is cut to a few
characters.

| Folder | Codex | Kata | Recorded |
|---|---|---|---|
| `0.174.0/` | 0.174.0 (`@openai/codex`, `codex exec --dangerously-bypass-hook-trust`) | 0.26.0 | 2026-12-09 |
| `0.179.0/` | 0.179.0 (`codex exec fork`, against a local stand-in for the model) | none | 2026-12-24 |

`schema/` holds Codex's generated hook schemas, from `openai/codex` tag `rust-v0.174.0`, path
`codex-rs/hooks/schema/generated`. `tests/codex/codex-host.ts` validates every hook output against its output schema, and
`tests/codex/codex-plan.test.ts` the PostCompact payload the host builds against that event's input schema.

When the compatibility row moves to a new Codex, record into a new version folder and refresh `schema/` from that tag.

## What the run showed

- A fork (0.179.0) gets a session id of its own. Its SessionStart has `source: "fork"` and names no source; the first line of
  its rollout does, in `forked_from_id` (`fork-rollout.jsonl`). A subagent's rollout carries the same field.
- Plugin hooks ran with no `[features]` entry in `config.toml`, so there is no `hooks` feature row to set.
- SessionStart `source` was `startup` for a new session and `resume` for `codex exec resume`. The schema also allows
  `clear`, `compact` and `fork`. No compaction happened in the run, so `compact` is not live-confirmed.
- `additionalContext` from SessionStart, UserPromptSubmit and PostToolUse stays in the conversation: the rollout holds each
  one as its own `developer` message, in the order the hooks ran, and every later turn carries all of them. So a block
  sent once does not need sending again.
- MCP tools reach PreToolUse and PostToolUse as `mcp__<server>__<tool>` (here `mcp__kata__kata_create`), with
  `tool_response` `{content, structuredContent}`, for the lead and for a delegate (`agent_id` set).
  Codex applies `updatedInput` to an MCP call: in a later live run (2026-12-09) a delegate's `kata_comment` sent without
  `teammate` reached PostToolUse, and Kata, with the teammate the plugin added.
- The spawn tool is `collaborationspawn_agent`; `task_name` is required (without it Codex fails to parse the call, so no hook
  runs). Its result is `{"task_name":"/root/<name>"}` as a string.
- PostCompact (Codex's hook after a compaction, input `trigger` `manual` or `auto`) was not recorded: no compaction happened in the run. The test payload is built from the UserPromptSubmit one and checked against the vendored PostCompact input schema, and its output schema allows no `additionalContext`, so the hook prints nothing. Not live-confirmed.
- Hook handlers take `additionalContextLimit` (a token threshold, default about 2500) in Codex's hook configuration; the 0.174.0 binary names it. The plugin's context hooks set it; its effect was not measured.
- Nested `exec_command` calls from code mode reach hooks as `tool_name: "Bash"`.
- A Bash result is the output text alone, with no exit code.
- A delegate's Bash PreToolUse payload in `pre-tool-use-bash-child.json` shows the command after the plugin's rewrite: Codex hands
  `updatedInput` on to the next hook.
- `child-rollout.jsonl` is the first line of a delegate's rollout (`base_instructions` cut).
