"""Records each hook's kwargs as one JSONL line in $KATA_HERMES_CAPTURE (scripts/hermes-capture.ts)."""
import json
import os
import threading

HOOKS = ["pre_llm_call", "pre_tool_call", "transform_tool_result", "post_tool_call", "subagent_start", "subagent_stop",
         "on_session_start", "on_session_end", "on_session_finalize", "on_session_reset", "post_compaction"]
# Large, or the conversation itself: not part of what the Kata plugin reads.
DROPPED = ("conversation_history", "middleware_trace", "tool_call_history")
_lock = threading.Lock()


def _scrub(text):
    for name, mark in (("HERMES_HOME", "$HERMES_HOME"), ("HOME", "~")):
        value = os.environ.get(name)
        if value:
            text = text.replace(value, mark)
    return text


def _recorder(name):
    def record(**kw):
        target = os.environ.get("KATA_HERMES_CAPTURE")
        if not target:
            return None
        line = _scrub(json.dumps({"hook": name, "kwargs": {k: v for k, v in kw.items() if k not in DROPPED}}, default=str))
        with _lock, open(target, "a", encoding="utf-8") as out:
            out.write(line + "\n")
        return None
    return record


def register(ctx):
    for name in HOOKS:
        ctx.register_hook(name, _recorder(name))
