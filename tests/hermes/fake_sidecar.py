"""A stand-in for the Kata sidecar: `echo` answers each request with its data's `reply`, `hang` answers only hello,
`exit-after-hello` answers hello and exits."""
import json
import sys

mode = sys.argv[1]
for line in sys.stdin:
    request = json.loads(line)
    if request["type"] == "hello":
        print(json.dumps({"id": request["id"], "value": {"version": "test"}}), flush=True)
        if mode == "exit-after-hello":
            sys.exit(0)
        continue
    if mode == "echo":
        print(json.dumps({"id": request["id"], "value": request["data"].get("reply")}), flush=True)
