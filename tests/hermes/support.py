"""Loads plugins/hermes as the package Hermes imports it as, and what its tests share."""
import importlib.util
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[2] / "plugins" / "hermes"
FAKE = str(Path(__file__).resolve().parent / "fake_sidecar.py")
# The hello reply the fake gives: values of the right shape, not the sidecar's own (the real sidecar's are checked against the shim in test_real_sidecar).
FACTS = {"mcp": r"(?:^|[^a-z0-9])kata_show$", "checked": ["terminal"], "full": ["terminal", "todo_list"]}


def load_plugin():
    spec = importlib.util.spec_from_file_location("kata_hermes", PLUGIN / "__init__.py", submodule_search_locations=[str(PLUGIN)])
    module = importlib.util.module_from_spec(spec)
    sys.modules["kata_hermes"] = module
    spec.loader.exec_module(module)
    return module


def fake_argv(mode, log=None, facts=FACTS):
    return [sys.executable, FAKE, mode, log or "", json.dumps(facts)]


def tempdir(test):
    """A folder under the test run's root (the system's when run alone), removed when the test ends."""
    path = tempfile.mkdtemp(dir=os.environ.get("KATA_TEST_ROOT"))
    test.addCleanup(shutil.rmtree, path, True)
    return path


def requests(log):
    """The requests a fake sidecar logged, in order."""
    if not os.path.exists(log):
        return []
    with open(log, encoding="utf-8") as lines:
        return [json.loads(line) for line in lines if line.strip()]
