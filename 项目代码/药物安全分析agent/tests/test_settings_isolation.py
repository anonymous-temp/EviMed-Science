"""L6 (2026-12-10 review): plain pytest never reads the service's own .env or ambient credentials."""

import os
from pathlib import Path

from safety_agent.core.config import PROJECT_ROOT, Settings, get_settings


def test_settings_do_not_read_the_env_file():
    # Whatever is (or is not) in the real .env, the model config must not name it.
    assert Settings.model_config.get("env_file") is None
    assert Settings().deepseek_api_key.get_secret_value() == ""
    assert Settings().openfda_api_key.get_secret_value() == ""
    assert Settings().evimed_evidence_search_url == ""


def test_ambient_credentials_are_cleared():
    for name in Settings.model_fields:
        if name == "cache_dir":
            continue
        assert name.upper() not in os.environ


def test_cache_dir_is_outside_the_service_directory():
    cache = get_settings().resolved_cache_dir
    assert PROJECT_ROOT not in Path(cache).resolve().parents
