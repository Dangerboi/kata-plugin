"""Kata tracking for Hermes: a thin pipe from Hermes's plugin hooks to the Kata sidecar (sidecar.mjs, run on Node), which answers in Hermes's own return shape.

``register`` does no I/O: ``hermes plugins validate`` calls it with a stub context. The sidecar starts on the first hook.
"""
import json
import os
import re
import shutil
import threading
import uuid
from pathlib import Path

from .client import PLUGIN_DIR, Sidecar

# Names this Hermes process to the sidecar: a pid alone repeats across restarts in a container.
PROCESS_START = uuid.uuid4().hex
OFF_WORDS = {"0", "false", "off", "no"}
# Large, or the conversation itself: the sidecar reads none of them.
DROPPED = ("conversation_history", "middleware_trace", "tool_call_history")
# `ctx.session_surface()` of a session on this machine; anything else is a messaging gateway's chat.
LOCAL_SURFACES = {"", "cli", "tui", "desktop", "acp", "oneshot", "subagent"}
KATA_DESCRIPTION = "Show this session's Kata actor, inbox, refs and contract, or the tickets ready to work on"
KATA_ARGS_HINT = "status | inbox | refresh | ready [--label LABEL] [--priority P0-P4]"
NODE_MISSING = ("Node.js was not found: set plugins.entries.kata.settings.node to a Node 22+ executable, "
                "or put node on PATH")


def _with_added(result, added):
    """The result with the sidecar's text after it. A JSON object result keeps its shape, the text under a `kata` key: Hermes reads some
    results back (a todo_list result restores the list of a resumed session), and text after the JSON would stop that."""
    try:
        data = json.loads(result)
    except ValueError:
        data = None
    if isinstance(data, dict):
        data["kata"] = f"{data['kata']}\n\n{added}" if isinstance(data.get("kata"), str) else added
        return json.dumps(data, ensure_ascii=False)
    return f"{result}\n\n{added}" if result else added


def tracking_off(value):
    return isinstance(value, bool) and not value or isinstance(value, str) and value.strip().lower() in OFF_WORDS


def config_keys():
    """The settings this plugin reads from its profile, as plugin.yaml's `config_schema` lists them: Hermes reads that file before any process runs."""
    text = (PLUGIN_DIR / "plugin.yaml").read_text(encoding="utf-8")
    block = re.search(r"^config_schema:\n((?:[ \t]+.*\n?|\n)*)", text, re.M).group(1)
    return re.findall(r"^  (\w+):\s*$", block, re.M)


def profile_settings():
    """Every key of the profile's `plugins.entries.kata.settings`, the unknown ones too: the sidecar warns of a key it does not read."""
    try:
        from hermes_cli.config import load_config
        entry = load_config()["plugins"]["entries"]["kata"]["settings"]
        return {key: value for key, value in entry.items() if value is not None}
    except Exception:
        return {}


def find_node(ctx):
    configured = ctx.get_config("node")
    if configured:
        return os.path.expanduser(str(configured))
    try:
        from hermes_constants import find_node_executable
        found = find_node_executable("node")
        if found:
            return found
    except Exception:
        pass
    return shutil.which("node")


def kata_hooks():
    """Which of Kata's own Hermes hooks are installed and allowed to run: the contract, and attention (both its start and end)."""
    try:
        from agent.shell_hooks import allowlist_entry_for, iter_configured_hooks
        from hermes_cli.config import load_config
        try:
            from agent.shell_hooks import _resolve_effective_accept
        except ImportError:
            def _resolve_effective_accept(cfg, accept):
                return False
        cfg = load_config()
        accepted = _resolve_effective_accept(cfg, False)
        specs = iter_configured_hooks(cfg)

        def runs(event, pattern):
            return any(spec.event == event and re.search(pattern, spec.command or "")
                       and (accepted or allowlist_entry_for(spec.event, spec.command)) for spec in specs)
        return {
            "contract": runs("pre_llm_call", r"agent-hook\s+contract\s+hermes\b"),
            "attention": runs("on_session_start", r"attention-native\s+hermes\s+start")
            and runs("on_session_finalize", r"attention-native\s+hermes\s+end"),
        }
    except Exception:
        return {"contract": False, "attention": False}


class Plugin:
    """``find_node(ctx)``, ``kata_hooks()`` and ``argv(node)`` are the plugin's outside lookups, replaceable by a caller."""

    def __init__(self, ctx, find_node=find_node, kata_hooks=kata_hooks, argv=lambda node: [node, str(PLUGIN_DIR / "sidecar.mjs")]):
        self.ctx = ctx
        self._find_node, self._kata_hooks, self._argv = find_node, kata_hooks, argv
        self.sidecar = None
        self.problem = None
        self.told_problem = False
        self._tracking = None
        self._replies = {}
        self._lock = threading.Lock()

    def tracking(self):
        if self._tracking is None:
            value = os.environ.get("KATA_HERMES_TRACKING")
            if value is None or not value.strip():
                value = self.ctx.get_config("tracking")
            self._tracking = not tracking_off(value)
        return self._tracking

    def _client(self):
        with self._lock:
            if self.sidecar is None and self.problem is None:
                node = self._find_node(self.ctx)
                if not node:
                    self.problem = NODE_MISSING
                    return None
                options = {**profile_settings(), **{key: value for key in config_keys() if (value := self.ctx.get_config(key)) is not None}}
                data_dir = Path(self.ctx.state.data_dir)
                data_dir.mkdir(parents=True, exist_ok=True)
                # Kata's own hooks run in this process's folder: Kata reads their workspace from it.
                try:
                    hook_cwd = os.getcwd()
                except OSError:
                    hook_cwd = ""
                hello = {"pid": os.getpid(), "start": PROCESS_START, "dataDir": str(data_dir), "options": options, "kataHooks": self._kata_hooks(), "hookCwd": hook_cwd}
                self.sidecar = Sidecar(self._argv(node), dict(os.environ), str(data_dir / "sidecar.log"), hello)
            sidecar = self.sidecar
        if sidecar is not None and sidecar.problem:
            self.problem = sidecar.problem
        return sidecar

    def _facts(self):
        """What the sidecar says of itself, starting it if need be; None while tracking is off or the sidecar cannot run."""
        client = self._client() if self.tracking() else None
        started = client is not None and client.start()
        if client is not None and client.problem:
            self.problem = client.problem
        return client.facts if started else None

    def _extra(self, session):
        cwd = ""
        try:
            cwd = self.ctx.session_cwd() or ""
        except Exception:
            pass
        return {"cwd": cwd or os.getcwd(), "surface": self._surface(session), "oneshot": self._oneshot()}

    def _oneshot(self):
        try:
            from agent.oneshot_footprint import is_single_query_session
            return bool(is_single_query_session())
        except Exception:
            return False

    def _surface(self, session):
        if str(session or "").startswith("cron_"):
            return "cron"
        try:
            from agent.delegation_context import owned_kanban_task
            if owned_kanban_task():
                return "kanban"
        except Exception:
            pass
        try:
            if (self.ctx.session_surface() or "") not in LOCAL_SURFACES:
                return "gateway"
        except Exception:
            pass
        return "local"

    def forward(self, hook, kw, timeout, session=None):
        if not self.tracking():
            return None
        client = self._client()
        if client is None:
            return None
        data = {key: value for key, value in kw.items() if key not in DROPPED}
        value = client.call(hook, data, self._extra(kw.get("session_id") if session is None else session), timeout)
        if client.problem:
            self.problem = client.problem
        return value

    def pre_llm_call(self, **kw):
        value = self.forward("pre_llm_call", kw, 10)
        if self.problem and not self.told_problem and not kw.get("parent_session_id"):
            self.told_problem = True
            return {"context": "Kata plugin is off in this Hermes process: " + self.problem}
        return value

    def pre_tool_call(self, **kw):
        """A block or an argument rewrite from the sidecar; None lets the tool run (Hermes blocks it only on a hook that fails)."""
        tool = str(kw.get("tool_name") or "")
        facts = self._facts()
        if facts is None or tool not in facts.checked and not facts.kata_tool(tool):
            return None
        answer = self.forward("pre_tool_call", kw, 15)
        return answer if isinstance(answer, dict) and answer.get("action") in ("block", "modify") else None

    def transform_tool_result(self, **kw):
        """The tool's result with what the sidecar adds to it (an inbox line, a plan); None leaves the result as it is."""
        tool = str(kw.get("tool_name") or "")
        result = kw.get("result")
        # A result that is not text stays as it is (a string returned here would replace it), so nothing is added to it.
        appends = isinstance(result, str)
        facts = self._facts()
        if facts is None:
            return None
        if tool in facts.full or facts.kata_tool(tool):
            added = self.forward("transform_tool_result", {**kw, "appends": appends}, 10 if tool == "todo_list" else 2)
        else:
            brief = {key: kw.get(key) for key in ("session_id", "task_id", "tool_name")}
            added = self.forward("transform_tool_result", {**brief, "appends": appends}, 2)
        if not appends or not isinstance(added, str) or not added:
            return None
        return _with_added(result, added)

    def post_llm_call(self, **kw):
        # Only this hook carries the turn's reply; `on_session_end` follows it and takes its tail, all the question check reads.
        self._replies[str(kw.get("session_id"))] = str(kw.get("assistant_response") or "").rstrip()[-200:]

    def on_session_end(self, **kw):
        reply = self._replies.pop(str(kw.get("session_id")), "")
        self.forward("on_session_end", {**kw, "assistant_response": reply}, None)

    def on_session_finalize(self, **kw):
        self.forward("on_session_finalize", kw, 8)

    def on_session_reset(self, **kw):
        self.forward("on_session_reset", kw, 8, kw.get("old_session_id") or kw.get("session_id"))

    def post_compaction(self, **kw):
        # The new id lost a cron run's `cron_` prefix: the surface is read from the old one.
        self.forward("post_compaction", kw, None, kw.get("old_session_id") or kw.get("session_id"))

    def subagent_start(self, **kw):
        self.forward("subagent_start", kw, None, kw.get("parent_session_id"))

    def subagent_stop(self, **kw):
        self.forward("subagent_stop", kw, None, kw.get("parent_session_id"))

    def command(self, raw_args="", **kw):
        if not self.tracking():
            return "Kata tracking is off (tracking setting)."
        client = self._client()
        if client is None or self.problem:
            return self.problem
        answer = client.call("command", {"args": raw_args or "", "session_id": kw.get("session_id")},
                             self._extra(kw.get("session_id")), 10)
        if client.problem:
            self.problem = client.problem
            return self.problem
        return answer if isinstance(answer, str) else "Kata did not answer /kata in time."


def register(ctx, **collaborators):
    plugin = Plugin(ctx, **collaborators)
    ctx.register_hook("pre_llm_call", plugin.pre_llm_call)
    ctx.register_hook("pre_tool_call", plugin.pre_tool_call)
    ctx.register_hook("transform_tool_result", plugin.transform_tool_result)
    ctx.register_hook("post_llm_call", plugin.post_llm_call)
    ctx.register_hook("on_session_end", plugin.on_session_end)
    ctx.register_hook("on_session_finalize", plugin.on_session_finalize)
    ctx.register_hook("on_session_reset", plugin.on_session_reset)
    ctx.register_hook("post_compaction", plugin.post_compaction)
    ctx.register_hook("subagent_start", plugin.subagent_start)
    ctx.register_hook("subagent_stop", plugin.subagent_stop)
    ctx.register_command("kata", plugin.command, description=KATA_DESCRIPTION, args_hint=KATA_ARGS_HINT)
    return plugin
