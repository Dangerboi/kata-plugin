import os
import threading
import unittest

from support import FACTS, fake_argv, load_plugin, requests, tempdir

client = load_plugin().client
EXTRA = {"cwd": "/", "surface": "local"}


class ClientTest(unittest.TestCase):
    def sidecar(self, mode, facts=FACTS):
        folder = tempdir(self)
        self.log = os.path.join(folder, "requests.jsonl")
        s = client.Sidecar(fake_argv(mode, self.log, facts), dict(os.environ), os.path.join(folder, "sidecar.log"), {"pid": 1})
        self.addCleanup(lambda: s.proc and s.proc.kill())
        return s

    def test_waited_call_returns_none_and_leaves_the_process_running(self):
        s = self.sidecar("hang")
        self.assertIsNone(s.call("pre_llm_call", {}, EXTRA, 0.5))
        self.assertIsNone(s.proc.poll())

    def test_a_call_without_a_wait_is_sent_and_answers_none(self):
        s = self.sidecar("echo")
        self.assertEqual(s.call("x", {"reply": 1}, EXTRA, 5), 1)
        self.assertIsNone(s.call("x", {"reply": 1}, EXTRA, None))

    def test_each_request_carries_the_wait_its_caller_gives(self):
        s = self.sidecar("echo")
        s.call("a", {}, EXTRA, 7)
        s.call("b", {}, EXTRA, None)
        s.call("c", {}, EXTRA, 5)
        sent = {request["type"]: request["wait"] for request in requests(self.log)}
        self.assertEqual(sent, {"hello": client.HELLO_TIMEOUT, "a": 7, "b": None, "c": 5})

    def test_echo_replies_by_id(self):
        s = self.sidecar("echo")
        self.assertEqual(s.call("x", {"reply": {"context": "hi"}}, EXTRA, 5), {"context": "hi"})

    def test_requests_sent_while_it_starts_reach_it_after_its_hello(self):
        s = self.sidecar("echo")
        answers = {}

        def ask(n):
            answers[n] = s.call("x", {"reply": n}, EXTRA, 5)
        threads = [threading.Thread(target=ask, args=(n,)) for n in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(answers, {n: n for n in range(8)})
        self.assertEqual(requests(self.log)[0]["type"], "hello")

    def test_hello_reply_becomes_the_sidecars_facts(self):
        s = self.sidecar("echo")
        s.call("x", {}, EXTRA, 5)
        self.assertEqual(s.facts.checked, frozenset(FACTS["checked"]))
        self.assertEqual(s.facts.full, frozenset(FACTS["full"]))
        self.assertTrue(s.facts.kata_tool("mcp__kata__kata_show"))
        self.assertFalse(s.facts.kata_tool("kata_show_all"))

    def test_a_hello_reply_the_shim_cannot_read_stays_off(self):
        s = self.sidecar("echo", facts={})
        self.assertIsNone(s.call("x", {"reply": 1}, EXTRA, 5))
        self.assertIn("not one this plugin reads", s.problem)

    def test_exit_answers_a_waiting_call(self):
        # Its wait is long: a call that sat it out would outlast the Python tests' own timeout.
        s = self.sidecar("exit-after-hello")
        self.assertIsNone(s.call("pre_llm_call", {}, EXTRA, 30))

    def test_a_sidecar_that_dies_before_its_hello_turns_off_after_three_starts(self):
        s = self.sidecar("die")
        for _ in range(4):
            self.assertIsNone(s.call("on_session_end", {}, EXTRA, None))
        self.assertIn("exited 3 times", s.problem)

    def test_a_refused_start_says_why_and_stays_off(self):
        s = self.sidecar("refuse")
        self.assertIsNone(s.call("pre_llm_call", {}, EXTRA, 2))
        self.assertIn("refused its start: EACCES: data dir", s.problem)

    def test_three_exits_turn_it_off(self):
        s = self.sidecar("exit-after-hello")
        for _ in range(6):
            s.call("pre_llm_call", {}, EXTRA, 30)
        self.assertEqual([request["type"] for request in requests(self.log)].count("hello"), 3)
        self.assertIn("exited 3 times", s.problem)


if __name__ == "__main__":
    unittest.main()
