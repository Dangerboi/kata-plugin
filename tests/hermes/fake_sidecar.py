"""A stand-in for the Kata sidecar, for the failures a real one cannot be made to show on demand: `echo` answers each request with its
data's `reply`, `added` answers each with "added", `hang` answers only hello, `exit-after-hello` answers hello and exits, `die`
exits at once, `refuse` answers hello with an error. A request before hello is answered with an error.
Usage: fake_sidecar.py MODE [LOG [HELLO_REPLY_JSON]]; each request is appended to LOG as one JSON line."""
import json
import sys

mode = sys.argv[1]
log = sys.argv[2] if len(sys.argv) > 2 else None
facts = json.loads(sys.argv[3]) if len(sys.argv) > 3 else {}
if mode == "die":
    sys.exit(1)
greeted = False
for line in sys.stdin:
    request = json.loads(line)
    if log:
        with open(log, "a", encoding="utf-8") as out:
            out.write(line if line.endswith("\n") else line + "\n")
    if request["type"] == "hello" and mode == "refuse":
        print(json.dumps({"id": request["id"], "error": "EACCES: data dir"}), flush=True)
    elif request["type"] == "hello":
        greeted = True
        print(json.dumps({"id": request["id"], "value": facts}), flush=True)
        if mode == "exit-after-hello":
            sys.exit(0)
    elif not greeted:
        print(json.dumps({"id": request["id"], "error": "hello must come first"}), flush=True)
    elif mode == "echo":
        print(json.dumps({"id": request["id"], "value": request["data"].get("reply")}), flush=True)
    elif mode == "added":
        print(json.dumps({"id": request["id"], "value": "added"}), flush=True)
