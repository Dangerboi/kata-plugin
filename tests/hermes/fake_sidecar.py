"""A stand-in for the Kata sidecar: `echo` answers each request with its data's `reply`, `added` answers each with "added",
`hang` answers only hello, `exit-after-hello` answers hello and exits, `die` exits at once, `refuse` answers hello with an error. A request before hello is answered with an error, as
the sidecar does."""
import json
import sys

mode = sys.argv[1]
if mode == "die":
    sys.exit(1)
greeted = False
for line in sys.stdin:
    request = json.loads(line)
    if request["type"] == "hello" and mode == "refuse":
        print(json.dumps({"id": request["id"], "error": "EACCES: data dir"}), flush=True)
    elif request["type"] == "hello":
        greeted = True
        print(json.dumps({"id": request["id"], "value": {"version": "test"}}), flush=True)
        if mode == "exit-after-hello":
            sys.exit(0)
    elif not greeted:
        print(json.dumps({"id": request["id"], "error": "hello must come first"}), flush=True)
    elif mode == "echo":
        print(json.dumps({"id": request["id"], "value": request["data"].get("reply")}), flush=True)
    elif mode == "added":
        print(json.dumps({"id": request["id"], "value": "added"}), flush=True)
