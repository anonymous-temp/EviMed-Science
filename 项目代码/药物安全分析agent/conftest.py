"""Make the in-repo ``safety_agent`` package importable from any cwd.

Also isolates every test from the operator's machine: the service directory
may hold a local ``.env`` with real credentials, and the process environment
may carry the same keys. Tests never read either, and never write a cache into
the service directory.
"""

import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
# The platform's shared service kit (unified access, audit trail), beside the services.
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "service-kit"))


@pytest.fixture(autouse=True)
def _isolate_settings_from_the_machine(monkeypatch, tmp_path_factory):
    """No ``.env`` file, no ambient configuration, no cache in the service dir."""
    from safety_agent.core import config

    for field in config.Settings.model_fields:
        monkeypatch.delenv(field.upper(), raising=False)
    monkeypatch.setitem(config.Settings.model_config, "env_file", None)
    monkeypatch.setenv("CACHE_DIR", str(tmp_path_factory.mktemp("openfda-cache")))
    config.get_settings.cache_clear()
    yield
    config.get_settings.cache_clear()
