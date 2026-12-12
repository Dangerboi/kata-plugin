"""The Kata sidecar's process and its NDJSON pipe: one request per line on its stdin, one reply per line on its stdout."""
import itertools
import json
import re
import subprocess
import threading
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent
MAX_STARTS = 3
HELLO_TIMEOUT = 5.0


class _Call:
    __slots__ = ("done", "value", "error")

    def __init__(self):
        self.done = threading.Event()
        self.value = None
        self.error = None


class Facts:
    """What the sidecar's hello reply says of itself: the pattern of Kata's MCP tool names, the tools it checks before they run and the
    tools whose arguments and results it reads whole."""

    def __init__(self, reply):
        self.mcp = re.compile(reply["mcp"], re.I)
        self.checked = frozenset(reply["checked"])
        self.full = frozenset(reply["full"])

    def kata_tool(self, tool):
        return self.mcp.search(tool) is not None


class Sidecar:
    """A sidecar started on first use. A call that runs out of time answers None and leaves the process running; a process that
    exits (or does not answer its start) answers every waiting call None at once and is started again by the next call; after
    ``MAX_STARTS`` starts it stays off, and ``problem`` says why."""

    def __init__(self, argv, env, log_path, hello):
        self.argv, self.env, self.log_path, self.hello = argv, env, log_path, hello
        self.proc = None
        self.problem = None
        self.facts = None
        self._starts = 0
        self._ids = itertools.count(1)
        # The waiting calls of the running process; each start gets a new map, so an old process's exit answers only its own.
        self._pending = {}
        self._write = threading.Lock()
        self._state = threading.Lock()

    def start(self):
        """Starts the process if it is not running, and says whether it is; ``facts`` are read once it is."""
        return self._ensure()[0] is not None

    def call(self, type_, data, extra, timeout):
        """Sends a request; waits at most ``timeout`` seconds for its reply. ``timeout=None``: sends it and returns None at once.
        A request the pipe refuses (the process died unseen) goes once more, to a process started again."""
        for _ in range(2):
            proc, pending = self._ensure()
            if proc is None:
                return None
            sent, call = self._send(proc, pending, type_, data, extra, timeout)
            if sent:
                return call.value if call is not None else None
            self._lost(proc, pending)
        return None

    def _send(self, proc, pending, type_, data, extra, timeout):
        request_id = next(self._ids)
        call = _Call()
        if timeout is not None:
            pending[request_id] = call
        line = json.dumps({"id": request_id, "type": type_, "data": data, "wait": timeout, **extra}, default=str)
        try:
            with self._write:
                proc.stdin.write(line + "\n")
                proc.stdin.flush()
        except (OSError, ValueError):
            pending.pop(request_id, None)
            return False, None
        if timeout is None:
            return True, None
        call.done.wait(timeout)
        pending.pop(request_id, None)
        return True, call

    def _ensure(self):
        # Started and greeted under the lock: no other request reaches a process before its hello.
        with self._state:
            if self.proc is not None or self.problem is not None:
                return self.proc, self._pending
            if self._starts >= MAX_STARTS:
                self.problem = f"the Kata sidecar exited {MAX_STARTS} times; restart Hermes to try again"
                return None, None
            self._starts += 1
            try:
                with open(self.log_path, "a", encoding="utf-8") as log:
                    # A session of its own: the terminal's Ctrl+C reaches Hermes, not the sidecar, which finishes its work when Hermes exits.
                    proc = subprocess.Popen(self.argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True,
                                            encoding="utf-8", bufsize=1, cwd=str(PLUGIN_DIR), env=self.env,
                                            start_new_session=True)
            except OSError as error:
                self.problem = f"the Kata sidecar did not start: {error}"
                return None, None
            pending = {}
            threading.Thread(target=self._read, args=(proc, pending), daemon=True, name="kata-sidecar-reader").start()
            sent, hello = self._send(proc, pending, "hello", self.hello, {"cwd": str(PLUGIN_DIR), "surface": "local"}, HELLO_TIMEOUT)
            if not sent or hello.value is None:
                proc.kill()
                # A sidecar that answered its start with an error will answer the same way again.
                if sent and hello.error:
                    self.problem = f"the Kata sidecar refused its start: {hello.error}"
                return None, None
            try:
                self.facts = Facts(hello.value)
            except (KeyError, TypeError, re.error):
                proc.kill()
                self.problem = "the Kata sidecar's start reply is not one this plugin reads"
                return None, None
            self.proc, self._pending = proc, pending
            return proc, pending

    def _lost(self, proc, pending):
        # The waiting calls first: a start waiting for its hello holds the state lock.
        for call in list(pending.values()):
            call.done.set()
        with self._state:
            if self.proc is proc:
                self.proc = None

    def _read(self, proc, pending):
        try:
            for line in proc.stdout:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                call = pending.get(message.get("id"))
                if call is not None:
                    call.value, call.error = message.get("value"), message.get("error")
                    call.done.set()
        except (OSError, ValueError):
            pass
        proc.wait()
        for pipe in (proc.stdin, proc.stdout):
            try:
                pipe.close()
            except OSError:
                pass
        self._lost(proc, pending)
