"""Opt-in browser-style User-Agent compatibility, selected once per source poll."""

import random


DEFAULT_USER_AGENTS = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/132.0.0.0 Safari/537.36 Edg/132.0.0.0",
)


def valid_user_agent(value) -> bool:
    return isinstance(value, str) and 0 < len(value) <= 1024 and bool(value.strip()) and all(32 <= ord(c) <= 126 for c in value)


def validate_user_agent_config(config: dict) -> list[str]:
    problems = []
    if "random_user_agent" in config and not isinstance(config["random_user_agent"], bool):
        problems.append("config.random_user_agent must be a boolean")
    if "user_agents" in config:
        pool = config["user_agents"]
        if not isinstance(pool, list) or not 1 <= len(pool) <= 50 or not all(valid_user_agent(value) for value in pool):
            problems.append("config.user_agents must contain 1-50 non-empty ASCII User-Agent strings, at most 1024 characters each")
    return problems


def select_user_agent(config: dict) -> str | None:
    problems = validate_user_agent_config(config)
    if problems:
        raise ValueError(problems[0])
    if not config.get("random_user_agent", False):
        return None
    return random.choice(config.get("user_agents", DEFAULT_USER_AGENTS))
