import json
import os
import re
import sys
import types
import unittest
from unittest import mock

from support import PLUGIN, fake_argv, load_plugin, requests, tempdir

kata = load_plugin()
NO_KATA_HOOKS = {"contract": False, "attention": False}


class FakeCtx:
    def __init__(self, data_dir, config=None, surface="cli"):
        self.config = config or {}
        self.hooks = {}
        self.commands = {}
        self.state = types.SimpleNamespace(data_dir=data_dir)
        self.surface = surface

    def register_hook(self, name, fn):
        self.hooks[name] = fn

    def register_command(self, name, handler, description="", args_hint=""):
        self.commands[name] = handler

    def get_config(self, key):
        return self.config.get(key)

    def session_cwd(self):
        return "/work"

    def session_surface(self):
        return self.surface


def provided_hooks():
    text = (PLUGIN / "plugin.yaml").read_text()
    block = re.search(r"^provides_hooks:\n((?:\s+- .+\n)+)", text, re.M).group(1)
    return set(re.findall(r"- (\S+)", block))


class PluginTest(unittest.TestCase):
    def setUp(self):
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("KATA_HERMES_TRACKING", None)
        self.folder = tempdir(self)
        self.log = os.path.join(self.folder, "requests.jsonl")

    def started(self, mode, config=None, **collaborators):
        ctx = FakeCtx(os.path.join(self.folder, "data"), config)
        collaborators = {"find_node": lambda ctx: "node", "kata_hooks": lambda: NO_KATA_HOOKS,
                         "argv": lambda node: fake_argv(mode, self.log), **collaborators}
        plugin = kata.register(ctx, **collaborators)
        self.addCleanup(lambda: plugin.sidecar and plugin.sidecar.proc and plugin.sidecar.proc.kill())
        return ctx, plugin

    def sent(self, type_):
        return [request for request in requests(self.log) if request["type"] == type_]

    def test_registered_hooks_are_the_manifest_hooks(self):
        ctx, _ = self.started("echo")
        self.assertEqual(set(ctx.hooks), provided_hooks())
        self.assertIn("kata", ctx.commands)

    def test_missing_node_tells_the_lead_once(self):
        ctx, _ = self.started("echo", find_node=lambda ctx: None)
        lead = {"session_id": "s1", "task_id": "s1", "parent_session_id": ""}
        first = ctx.hooks["pre_llm_call"](**lead)
        self.assertIn("Node.js was not found", first["context"])
        self.assertIsNone(ctx.hooks["pre_llm_call"](**lead))
        self.assertIsNone(ctx.hooks["pre_llm_call"](session_id="c1", task_id="sa-0-ab", parent_session_id="s1"))
        self.assertIn("Node.js was not found", ctx.commands["kata"]("status"))

    def test_a_configured_node_under_the_home_folder_is_expanded(self):
        os.environ["HOME"] = self.folder
        ctx = FakeCtx(os.path.join(self.folder, "data"), {"node": "~/bin/node"})
        self.assertEqual(kata.find_node(ctx), os.path.join(self.folder, "bin", "node"))

    def test_tracking_off_starts_nothing(self):
        for config, env in (({"tracking": False}, None), ({}, "off")):
            if env:
                os.environ["KATA_HERMES_TRACKING"] = env
            ctx, plugin = self.started("echo", config)
            self.assertIsNone(ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="", reply={"context": "x"}))
            self.assertIsNone(ctx.hooks["pre_tool_call"](tool_name="terminal", session_id="s1", task_id="s1"))
            self.assertIsNone(ctx.hooks["transform_tool_result"](tool_name="terminal", result="x", session_id="s1", task_id="s1"))
            self.assertIsNone(plugin.sidecar)
            self.assertEqual(ctx.commands["kata"]("status"), "Kata tracking is off (tracking setting).")
            os.environ.pop("KATA_HERMES_TRACKING", None)

    def test_every_key_of_the_profile_settings_reaches_the_sidecar_so_a_mistyped_one_can_be_warned_of(self):
        ctx, _ = self.started("echo", {"executable": "kata-x", "node": "node"})
        profile = {"plugins": {"entries": {"kata": {"settings": {"executable": "kata-y", "debugfile": "/tmp/x", "empty": None}}}}}
        modules = {"hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.config": types.ModuleType("hermes_cli.config")}
        modules["hermes_cli.config"].load_config = lambda: profile
        with mock.patch.dict(sys.modules, modules):
            ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="")
        self.assertEqual(self.sent("hello")[0]["data"]["options"], {"executable": "kata-x", "node": "node", "debugfile": "/tmp/x"})

    def test_a_tool_the_sidecar_reads_goes_with_its_args_and_the_others_by_who_ran_them(self):
        ctx, _ = self.started("echo")
        transform = ctx.hooks["transform_tool_result"]
        transform(tool_name="read_file", args={"path": "x"}, result="secret", session_id="s1", task_id="s1")
        transform(tool_name="terminal", args={"command": "ls"}, result="{}", session_id="s1", task_id="s1")
        transform(tool_name="mcp__kata__kata_show", args={"ref": "p#1"}, result="{}", session_id="s1", task_id="s1")
        brief, terminal, mcp = (request["data"] for request in self.sent("transform_tool_result"))
        self.assertEqual(brief, {"session_id": "s1", "task_id": "s1", "tool_name": "read_file", "appends": True})
        self.assertEqual(terminal["args"], {"command": "ls"})
        self.assertEqual(mcp["args"], {"ref": "p#1"})

    def test_the_turns_reply_reaches_the_sidecar_with_the_session_end(self):
        ctx, _ = self.started("echo")
        ctx.hooks["post_llm_call"](session_id="s1", assistant_response="Which one?  ")
        ctx.hooks["on_session_end"](session_id="s1")
        ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="")
        self.assertEqual(self.sent("on_session_end")[0]["data"]["assistant_response"], "Which one?")

    def test_added_text_follows_the_tools_own_result(self):
        ctx, _ = self.started("added")
        transform = ctx.hooks["transform_tool_result"]
        self.assertEqual(transform(tool_name="read_file", args={"path": "x"}, result="file text", session_id="s1", task_id="s1"), "file text\n\nadded")
        self.assertEqual(transform(tool_name="terminal", args={"command": "ls"}, result="", session_id="s1", task_id="s1"), "added")
        # A JSON object result keeps its shape: Hermes reads a todo_list result back to restore a resumed session's list.
        self.assertEqual(json.loads(transform(tool_name="todo_list", args={}, result='{"todos": [], "revision": 1}', session_id="s1", task_id="s1")),
                         {"todos": [], "revision": 1, "kata": "added"})
        self.assertIsNone(transform(tool_name="read_file", result=["not text"], session_id="s1", task_id="s1"))
        quiet, _ = self.started("echo")
        self.assertIsNone(quiet.hooks["transform_tool_result"](tool_name="read_file", result="file text", session_id="s1", task_id="s1"))

    def test_only_the_tools_the_sidecar_names_reach_it_before_they_run(self):
        ctx, _ = self.started("echo")
        pre = ctx.hooks["pre_tool_call"]
        self.assertIsNone(pre(tool_name="read_file", args={}, session_id="s1", task_id="s1"))
        modify = {"action": "modify", "args": {"command": "x"}}
        self.assertEqual(pre(tool_name="terminal", args={"command": "ls"}, session_id="s1", task_id="s1", reply=modify), modify)
        self.assertIsNone(pre(tool_name="terminal", args={}, session_id="s1", task_id="s1", reply={"action": "other"}))
        pre(tool_name="mcp__kata__kata_show", args={}, session_id="s1", task_id="s1")
        self.assertEqual([request["data"]["tool_name"] for request in self.sent("pre_tool_call")], ["terminal", "terminal", "mcp__kata__kata_show"])

    def test_a_cron_session_reports_the_cron_surface_and_a_local_one_the_local(self):
        ctx, _ = self.started("echo")
        ctx.hooks["pre_llm_call"](session_id="cron_job_1", task_id="cron_job_1", parent_session_id="")
        ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="")
        self.assertEqual([request["surface"] for request in self.sent("pre_llm_call")], ["cron", "local"])

    def test_a_chat_of_a_messaging_gateway_reports_the_gateway_surface(self):
        ctx, _ = self.started("echo")
        ctx.surface = "telegram"
        ctx.hooks["pre_llm_call"](session_id="s1", task_id="s1", parent_session_id="")
        self.assertEqual(self.sent("pre_llm_call")[0]["surface"], "gateway")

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
        modules = {"agent": types.ModuleType("agent"), "agent.shell_hooks": shell_hooks,
                   "hermes_cli": types.ModuleType("hermes_cli"), "hermes_cli.config": config}
        with mock.patch.dict(sys.modules, modules):
            self.assertEqual(kata.kata_hooks(), NO_KATA_HOOKS)
            contract = types.SimpleNamespace(event="pre_llm_call", command="kata agent-hook contract hermes --x")
            start = types.SimpleNamespace(event="on_session_start", command="kata agent-hook attention-native hermes start")
            end = types.SimpleNamespace(event="on_session_finalize", command="kata agent-hook attention-native hermes end")
            specs.extend([contract, start, end])
            self.assertEqual(kata.kata_hooks(), NO_KATA_HOOKS)
            approved.append((contract.event, contract.command))
            approved.append((start.event, start.command))
            self.assertEqual(kata.kata_hooks(), {"contract": True, "attention": False})
            accept[0] = True
            self.assertEqual(kata.kata_hooks(), {"contract": True, "attention": True})


if __name__ == "__main__":
    unittest.main()
