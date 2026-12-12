"""Prints, as JSON, what the shim restates of the core, for the TypeScript test that compares it (hermes-python.test.ts)."""
import json

from support import load_plugin

kata = load_plugin()
WORDS = ["0", "false", "off", "no", "1", "true", "on", "yes", " OFF ", "No", "", "maybe", "nope"]
print(json.dumps({
    "description": kata.KATA_DESCRIPTION,
    "argsHint": kata.KATA_ARGS_HINT,
    "configKeys": kata.config_keys(),
    "off": {word: kata.tracking_off(word) for word in WORDS},
    "offBooleans": {"false": kata.tracking_off(False), "true": kata.tracking_off(True)},
}))
