import os
import shutil
import unittest

from support import load_plugin, tempdir
from test_plugin import FakeCtx

kata = load_plugin()


@unittest.skipUnless(shutil.which("node"), "node is not on PATH")
class RealSidecarTest(unittest.TestCase):
    def setUp(self):
        self.ctx = FakeCtx(os.path.join(tempdir(self), "data"))
        self.plugin = kata.register(self.ctx)
        self.addCleanup(lambda: self.plugin.sidecar and self.plugin.sidecar.proc and self.plugin.sidecar.proc.kill())

    def test_its_hello_reply_tells_the_shim_which_tools_it_reads(self):
        facts = self.plugin._facts()
        self.assertIsNotNone(facts, self.plugin.problem)
        self.assertTrue({"todo_list", "delegate_task", "terminal"} <= facts.checked)
        for tool in ("mcp__kata__kata_claim", "kata_comment", "mcp__kata_notify"):
            self.assertTrue(facts.kata_tool(tool), tool)
        for tool in ("read_file", "kata_unknown", "kata_claim_all"):
            self.assertFalse(facts.kata_tool(tool), tool)

    def test_a_request_gets_its_answer_by_id(self):
        # A /kata command with no session to name is answered by the sidecar itself.
        self.assertIn("main session", self.ctx.commands["kata"]("status"))
        self.assertIsNone(self.plugin.problem)


if __name__ == "__main__":
    unittest.main()
