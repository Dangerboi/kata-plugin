import json
import os
import re
import sys
import tempfile
import types
import unittest

from support import PLUGIN, fake_argv, load_plugin

kata = load_plugin()


class FakeCtx:
    def __init__(self, config=None):
        self.config = config or {}
        self.hooks = {}
        self.commands = {}
        self.state = types.SimpleNamespace(data_dir=tempfile.mkdtemp())

    def register_hook(self, name, fn):
        self.hooks[name] = fn

    def register_command(self, name, handler, description="", args_hint=""):
        self.commands[name] = handler

    def get_config(self, key):
        return self.config.get(key)

    def session_cwd(self):
        return "/work"

    def session_surface(self):
        return "cli"


def provided_hooks():
    text = (PLUGIN / "plugin.yaml").read_text()
    block = re.search(r"^provides_hooks:\n((?:\s+- .+\n)+)", text, re.M).group(1)
    return set(re.findall(r"- (\S+)", block))


class PluginTest(unittest.TestCase):
    def setUp(self):
        os.environ.pop("KATA_HERMES_TRACKING", None)

    def started(self, mode, config=None):
        ctx = FakeCtx(config)
        plugin = kata.register(ctx)
        plugin._argv = lambda node: fake_argv(mode)
        plugin._kata_hooks = lambda: {"contract": False, "attention": False}
        self.addCleanup(lambda: plugin.sidecar and plugin.sidecar.proc and plugin.sidecar.proc.kill())
        return ctx, plugin

    def test_registered_hooks_are_the_manifest_hooks(self):
        ctx = FakeCtx()
        kata.register(ctx)
        self.assertEqual(set(ctx.hooks), provided_hooks())
        self.assertIn("kata", ctx.commands)

    def test_missing_node_tells_the_lead_once(self):
        ctx, plugin = self.started("echo")
        plugin._node = lambda: None
        lead = {"session_id": "s1", "task_id": "s1", "parent_session_id": ""}
        first = ctx.hooks["pre_llm_call"](**lead)
        self.assertIn("Node.js was not found", first["context"])
        self.assertIsNone(ctx.hooks["pre_llm_call"](**lead))
        self.assertIsNone(ctx.hooks["pre_llm_call"](session_id="c1", task_id="sa-0-ab", parent_session_id="s1"))
        self.assertIn("Node.js was not found", ctx.commands["kata"]("status"))

    def test_tracking_off_starts_nothing(self):
        for config, env in (({"tracking": False}, None), ({}, "off")):
            if env:
                os.environ["KATA_HERMES_TRACKING"] = env
            ctx, plugin = self.started("echo", config)
            self.assertIsNone(ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="", reply={"context": "x"}))
            self.assertIsNone(plugin.sidecar)
            self.assertEqual(ctx.commands["kata"]("status"), "Kata tracking is off (tracking setting).")
            os.environ.pop("KATA_HERMES_TRACKING", None)

    def test_other_tools_send_no_args_or_result(self):
        ctx, plugin = self.started("echo")
        sent = []
        real = kata.Sidecar.call

        def spy(self, type_, data, extra, timeout):
            sent.append((type_, data))
            return real(self, type_, data, extra, timeout)
        kata.Sidecar.call = spy
        try:
            ctx.hooks["transform_tool_result"](tool_name="read_file", args={"path": "x"}, result="secret", session_id="s1", task_id="s1")
            ctx.hooks["transform_tool_result"](tool_name="terminal", args={"command": "ls"}, result="{}", session_id="s1", task_id="s1")
        finally:
            kata.Sidecar.call = real
        self.assertEqual(sent[0], ("transform_tool_result", {"session_id": "s1", "task_id": "s1", "tool_name": "read_file", "appends": True}))
        self.assertEqual(sent[1][1]["args"], {"command": "ls"})

    def test_added_text_follows_the_tools_own_result(self):
        ctx, plugin = self.started("added")
        transform = ctx.hooks["transform_tool_result"]
        self.assertEqual(transform(tool_name="read_file", args={"path": "x"}, result="file text", session_id="s1", task_id="s1"), "file text\n\nadded")
        self.assertEqual(transform(tool_name="terminal", args={"command": "ls"}, result="", session_id="s1", task_id="s1"), "added")
        # A JSON object result keeps its shape: Hermes reads a todo_list result back to restore a resumed session's list.
        self.assertEqual(json.loads(transform(tool_name="todo_list", args={}, result='{"todos": [], "revision": 1}', session_id="s1", task_id="s1")),
                         {"todos": [], "revision": 1, "kata": "added"})
        quiet, _ = self.started("echo")
        self.assertIsNone(quiet.hooks["transform_tool_result"](tool_name="read_file", result="file text", session_id="s1", task_id="s1"))

    def test_only_checked_tools_reach_the_sidecar_before_they_run(self):
        ctx, plugin = self.started("echo")
        sent = []
        real = kata.Sidecar.call

        def spy(self, type_, data, extra, timeout):
            sent.append(data.get("tool_name"))
            return real(self, type_, data, extra, timeout)
        kata.Sidecar.call = spy
        try:
            pre = ctx.hooks["pre_tool_call"]
            self.assertIsNone(pre(tool_name="read_file", args={}, session_id="s1", task_id="s1"))
            modify = {"action": "modify", "args": {"command": "x"}}
            self.assertEqual(pre(tool_name="terminal", args={"command": "ls"}, session_id="s1", task_id="s1", reply=modify), modify)
            self.assertIsNone(pre(tool_name="terminal", args={}, session_id="s1", task_id="s1", reply={"action": "other"}))
        finally:
            kata.Sidecar.call = real
        self.assertEqual(sent, ["terminal", "terminal"])

    def test_kata_hooks(self):
        approved = []
        specs = []
        accept = [False]
        shell_hooks = types.ModuleType("agent.shell_hooks")
        shell_hooks.iter_configured_hooks = lambda cfg: specs
        shell_hooks.allowlist_entry_for = lambda event, command: {"ok": True} if (event, command) in approved else None
        shell_hooks._resolve_effective_accept = lambda cfg, arg: accept[0]
        config = types.ModuleType("hermes_cli.config")
        config.load_config = lambda: {}
        agent, hermes_cli = types.ModuleType("agent"), types.ModuleType("hermes_cli")
        modules = {"agent": agent, "agent.shell_hooks": shell_hooks, "hermes_cli": hermes_cli, "hermes_cli.config": config}
        saved = {name: sys.modules.get(name) for name in modules}
        sys.modules.update(modules)
        try:
            plugin = kata.Plugin(FakeCtx())
            self.assertEqual(plugin._kata_hooks(), {"contract": False, "attention": False})
            contract = types.SimpleNamespace(event="pre_llm_call", command="kata agent-hook contract hermes --x")
            start = types.SimpleNamespace(event="on_session_start", command="kata agent-hook attention-native hermes start")
            end = types.SimpleNamespace(event="on_session_finalize", command="kata agent-hook attention-native hermes end")
            specs.extend([contract, start, end])
            self.assertEqual(plugin._kata_hooks(), {"contract": False, "attention": False})
            approved.append((contract.event, contract.command))
            approved.append((start.event, start.command))
            self.assertEqual(plugin._kata_hooks(), {"contract": True, "attention": False})
            accept[0] = True
            self.assertEqual(plugin._kata_hooks(), {"contract": True, "attention": True})
        finally:
            for name, module in saved.items():
                if module is None:
                    sys.modules.pop(name, None)
                else:
                    sys.modules[name] = module


if __name__ == "__main__":
    unittest.main()
