"""The Kata sidecar's process and its NDJSON pipe: one request per line on its stdin, one reply per line on its stdout."""
import itertools
import json
import subprocess
import threading
from pathlib import Path

PLUGIN_DIR = Path(__file__).resolve().parent
MAX_STARTS = 3
HELLO_TIMEOUT = 5.0


class _Call:
    __slots__ = ("done", "value")

    def __init__(self):
        self.done = threading.Event()
        self.value = None


class Sidecar:
    """A sidecar started on first use. A call that runs out of time answers None and leaves the process running; a process that
    exits answers every waiting call None at once and is started again by the next call; after ``MAX_STARTS`` starts it stays off."""

    def __init__(self, argv, env, log_path, hello):
        self.argv, self.env, self.log_path, self.hello = argv, env, log_path, hello
        self.proc = None
        self.problem = None
        self._starts = 0
        self._ids = itertools.count(1)
        self._pending = {}
        self._write = threading.Lock()
        self._state = threading.Lock()

    def call(self, type_, data, extra, timeout):
        """Sends a request; waits at most ``timeout`` seconds for its reply. ``timeout=None``: sends it and returns None at once."""
        proc = self._ensure()
        if proc is None:
            return None
        return self._send(proc, type_, data, extra, timeout)

    def _send(self, proc, type_, data, extra, timeout):
        request_id = next(self._ids)
        call = _Call()
        if timeout is not None:
            self._pending[request_id] = call
        line = json.dumps({"id": request_id, "type": type_, "data": data, **extra}, default=str)
        try:
            with self._write:
                proc.stdin.write(line + "\n")
                proc.stdin.flush()
        except (OSError, ValueError):
            self._pending.pop(request_id, None)
            return None
        if timeout is None:
            return None
        call.done.wait(timeout)
        self._pending.pop(request_id, None)
        return call.value

    def _ensure(self):
        with self._state:
            if self.proc is not None or self.problem is not None:
                return self.proc
            if self._starts >= MAX_STARTS:
                self.problem = f"the Kata sidecar exited {MAX_STARTS} times; restart Hermes to try again"
                return None
            self._starts += 1
            try:
                with open(self.log_path, "a", encoding="utf-8") as log:
                    proc = subprocess.Popen(self.argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log, text=True,
                                            bufsize=1, cwd=str(PLUGIN_DIR), env=self.env)
            except OSError as error:
                self.problem = f"the Kata sidecar did not start: {error}"
                return None
            threading.Thread(target=self._read, args=(proc,), daemon=True, name="kata-sidecar-reader").start()
            self.proc = proc
        if self._send(proc, "hello", self.hello, {"cwd": str(PLUGIN_DIR), "surface": "local"}, HELLO_TIMEOUT) is None:
            with self._state:
                self.problem = "the Kata sidecar did not answer its start"
                self.proc = None
            proc.kill()
            return None
        return proc

    def _read(self, proc):
        for line in proc.stdout:
            try:
                message = json.loads(line)
            except ValueError:
                continue
            call = self._pending.get(message.get("id"))
            if call is not None:
                call.value = message.get("value")
                call.done.set()
        proc.wait()
        for pipe in (proc.stdin, proc.stdout):
            try:
                pipe.close()
            except OSError:
                pass
        with self._state:
            if self.proc is proc:
                self.proc = None
        for call in list(self._pending.values()):
            call.done.set()
