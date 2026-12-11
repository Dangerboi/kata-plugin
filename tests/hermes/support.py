"""Loads plugins/hermes as the package Hermes imports it as."""
import importlib.util
import sys
from pathlib import Path

PLUGIN = Path(__file__).resolve().parents[2] / "plugins" / "hermes"
FAKE = str(Path(__file__).resolve().parent / "fake_sidecar.py")


def load_plugin():
    spec = importlib.util.spec_from_file_location("kata_hermes", PLUGIN / "__init__.py", submodule_search_locations=[str(PLUGIN)])
    module = importlib.util.module_from_spec(spec)
    sys.modules["kata_hermes"] = module
    spec.loader.exec_module(module)
    return module


def fake_argv(mode):
    return [sys.executable, FAKE, mode]
