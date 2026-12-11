import os
import tempfile
import threading
import time
import unittest

from support import fake_argv, load_plugin

client = load_plugin().client


class ClientTest(unittest.TestCase):
    def sidecar(self, mode):
        log = os.path.join(tempfile.mkdtemp(), "sidecar.log")
        s = client.Sidecar(fake_argv(mode), dict(os.environ), log, {"pid": 1})
        self.addCleanup(lambda: s.proc and s.proc.kill())
        return s

    def test_waited_call_returns_none_within_its_budget(self):
        s = self.sidecar("hang")
        started = time.monotonic()
        self.assertIsNone(s.call("pre_llm_call", {}, {"cwd": "/", "surface": "local"}, 0.5))
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertIsNotNone(s.proc)

    def test_fire_and_forget_returns_at_once(self):
        s = self.sidecar("hang")
        s.call("on_session_end", {}, {"cwd": "/", "surface": "local"}, 0.5)
        started = time.monotonic()
        self.assertIsNone(s.call("on_session_end", {}, {"cwd": "/", "surface": "local"}, None))
        self.assertLess(time.monotonic() - started, 0.1)

    def test_echo_replies_by_id(self):
        s = self.sidecar("echo")
        self.assertEqual(s.call("x", {"reply": {"context": "hi"}}, {"cwd": "/", "surface": "local"}, 5), {"context": "hi"})

    def test_requests_sent_while_it_starts_reach_it_after_its_hello(self):
        s = self.sidecar("echo")
        answers = {}

        def ask(n):
            answers[n] = s.call("x", {"reply": n}, {"cwd": "/", "surface": "local"}, 5)
        threads = [threading.Thread(target=ask, args=(n,)) for n in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(answers, {n: n for n in range(8)})

    def test_exit_answers_a_waiting_call_at_once(self):
        s = self.sidecar("exit-after-hello")
        started = time.monotonic()
        self.assertIsNone(s.call("pre_llm_call", {}, {"cwd": "/", "surface": "local"}, 5))
        self.assertLess(time.monotonic() - started, 2.0)

    def test_a_sidecar_that_dies_before_its_hello_costs_no_wait(self):
        s = self.sidecar("die")
        started = time.monotonic()
        for _ in range(3):
            self.assertIsNone(s.call("on_session_end", {}, {"cwd": "/", "surface": "local"}, None))
        self.assertLess(time.monotonic() - started, 3.0)
        self.assertIsNone(s.call("on_session_end", {}, {"cwd": "/", "surface": "local"}, None))
        self.assertIn("exited 3 times", s.problem)

    def test_a_refused_start_says_why_and_stays_off(self):
        s = self.sidecar("refuse")
        self.assertIsNone(s.call("pre_llm_call", {}, {"cwd": "/", "surface": "local"}, 2))
        self.assertIn("refused its start: EACCES: data dir", s.problem)

    def test_three_exits_turn_it_off(self):
        s = self.sidecar("exit-after-hello")
        starts = []
        real = client.subprocess.Popen

        def counted(*args, **kwargs):
            starts.append(1)
            return real(*args, **kwargs)
        client.subprocess.Popen = counted
        try:
            for _ in range(6):
                s.call("pre_llm_call", {}, {"cwd": "/", "surface": "local"}, 2)
                deadline = time.monotonic() + 2
                while s.proc is not None and time.monotonic() < deadline:
                    time.sleep(0.01)
        finally:
            client.subprocess.Popen = real
        self.assertEqual(len(starts), 3)
        self.assertIn("exited 3 times", s.problem)


if __name__ == "__main__":
    unittest.main()
