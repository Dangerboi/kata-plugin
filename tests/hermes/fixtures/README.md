# Hermes hook fixtures

What Hermes Agent passes its plugin hooks, recorded from a real run so the Kata plugin's tests (`tests/hermes/hermes.test.ts`, through `tests/hermes/hermes-fixtures.ts`) feed it schema-true payloads instead of hand-written ones.

- Release: Hermes Agent **v1.0.2**, commit `750c82d8c6ea29fe0d431cd71d4baef86692eb64` (the annotated tag `1b2bfa83` points at it: `gh api repos/NousResearch/hermes-agent/git/ref/tags/v1.0.2`), installed from the tag's source with its `uv.lock` (`scripts/hermes-lib.ts`).
- Recorded by `bun scripts/hermes-capture.ts [scenario...]`: each scenario runs Hermes once on a fresh `HERMES_HOME` with the recording plugin in `scripts/hermes-capture/` enabled, against the scripted provider of `scripts/smoke-chat-provider.ts`, and writes `1.0.2/<scenario>.jsonl`, one `{"hook", "kwargs"}` line per hook call. `conversation_history`, `middleware_trace` and `tool_call_history` are dropped; home paths read `~`, `$HERMES_HOME` and `<scratch>`.

| Scenario | Run | What it records |
|---|---|---|
| `todo` | `hermes -z` | `todo_list`: a replace with a heading (`parent`) and two items of the same content, a merge that changes a status, a merge that renames an item by id, a replace that drops one item and cancels another, a read |
| `delegate-joined` | `hermes -z`, `delegation.oneshot_max_children: 8` | `delegate_task` with two `tasks[]`, then a single top-level `goal` whose child writes its own `todo_list`, then `action: "list"`; each child's `subagent_start`, `on_session_start`, `pre_llm_call`, tool hooks, `on_session_end` and `subagent_stop` |
| `terminal` | `hermes -z` | `terminal` with `echo hi`, `exit 3` and `background: true` |
| `write` | `hermes chat -q` (non-TTY) | `write_file` and `patch`, and the `on_session_finalize` a finite chat fires at exit |

## Hermes 1.1.2

These recordings stay at 1.0.2, the oldest release the plugin supports. **v1.1.2** (commit `d8778557d325ba4ad5c7da02ec9717c7e7b72e66`) was recorded once with the same four scenarios and compared: the same hook calls, and two differences in their kwargs.

- `post_tool_call` and `transform_tool_result` get the coerced `args`: a `todo_list` sent with `todos` and `merge` as text reaches them as a list and a boolean. `pre_tool_call` still gets the text. The sidecar reads both forms (`coerced` in `plugins/hermes/src/todo.ts`).
- `on_session_end` adds `conversation_id`, `failure_class`, `failure_retryable`, `failure_resets_at` and `failure_attempts`. The sidecar reads none of them.

Read from source, not recorded: the TUI gateway no longer fires `on_session_reset` when a session starts, its `/new` reset carries `old_session_id` and `new_session_id`, and its `on_session_finalize` carries `reason`.

## Answers to #362

- **Does a `modify` reach the inline `todo_list` and `delegate_task`?** Yes, from source: every call, inline executors included, passes `_dispatch_authorized_once` (`agent/tool_executor.py:684-712`), which applies plugin `modify` hooks before any executor. Not captured: the plugin modifies only `terminal` commands and Kata MCP calls.
- **Do the handle's `subagent_ids` appear for background calls, and not for synchronous ones?** Yes, from source: only `_dispatched_payload` (`agent/subagents/batch.py:404-421`) adds `subagent_ids`. Captured for the synchronous side only: the `delegate_task` result in `delegate-joined` has a `results[]` entry per child with its `subagent_id` and no handle. Every finite run joins its children (`agent/subagents/batch.py:278`: `-z`, `-Q`, non-TTY chat, cron, `/bg`), so a background call needs an interactive chat or the gateway.
- **Does a child's `pre_llm_call` fire with `task_id` equal to its subagent id?** Yes: `delegate-joined`, the child `pre_llm_call` calls carry `task_id` `sa-0-…`/`sa-1-…`, the `child_subagent_id` of their `subagent_start`, and their tool hooks carry the same `task_id`.
- **Is plugin context replayed on the next turn?** Yes, from source: `pre_llm_call` context is appended to the turn's user message (`agent/turn_context.py:578`), which stays in the history. `pre_llm_call` fires once per user turn, not per model request: `todo` has one `pre_llm_call` for six model requests.
- **Does `transform_tool_result` fire for `todo_list` or `delegate_task`?** Yes (the roadmap expected no): `todo` and `delegate-joined` record it for both. Upstream applies it to inline tools too (`agent/inline_tool_executors.py:95-118`).
- **Which runs first on turn 1: Kata's shell hook or a plugin's `pre_llm_call`?** Not captured. Shell hooks register at CLI start (`hermes_cli/main.py:2653`) and plugin hooks at plugin load; the order does not matter to the plugin, which leaves the contract to Kata's hook when that hook is installed and approved.
- **Can a prompt-section callable tell a child from a lead?** Not captured: the plugin registers no prompt section. A child's `pre_llm_call` tells it apart instead: `platform` is `subagent` and `parent_session_id` is the lead's session (`delegate-joined`).

## Where upstream differs from the fork refs in #361

- The delegate code moved from `tools/delegate_tool*.py` to `agent/subagents/` (`spawn.py`, `batch.py`, `results.py`, `background.py`).
- `transform_tool_result` covers inline tools (`agent/inline_tool_executors.py:95-118`), so `todo_list` and `delegate_task` results pass through it.
- A one-shot run may spawn at most `delegation.oneshot_max_children` children (default 2; `agent/subagents/spawn.py:589-604`); a call past it fails with a tool error and spawns none.
- `subagent_stop` fires once per child after its batch joins (`agent/subagents/results.py:361-395`), still with `child_session_id` and no subagent id.

## Shapes not captured

- **Gateway `/new`**: `on_session_reset` with `session_id` the new session and `old_session_id` the old one (`gateway/slash_commands_session.py:273-279`); the CLI's `/new` fires `on_session_finalize` for the old session, then `on_session_reset` with only the new `session_id` (`hermes_cli/cli_session_mixin.py:495-510`, `:661`).
- **Cron run**: a session id `cron_<job>_<stamp>` (`cron/scheduler.py:2440`) that no plugin hook finalizes (`_finalize_cron_session`, `cron/scheduler.py:2017`, closes only Hermes's own session row); the run's one `on_session_end` is its end.
- **Compaction**: `post_compaction` with `session_id`, `old_session_id` (non-empty only when compression rotated the id), `kind` and `reason` (`agent/compaction_events.py:240-250`).
- **An MCP call**: tool hooks name it `mcp__<server>__<tool>` (`tools/mcp/schema.py:169`); the plugin reads Kata's by `core/mcp.ts`'s pattern.
