"""Source-scoped User-Agent compatibility without network or browser processes."""

from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from knowledge_plugin.budget import HostBudget, MemoryCounterStore
from knowledge_plugin.fetch import ProtectedFetcher
from knowledge_plugin.model import FetchError, RequestSpec
from knowledge_plugin.settings import Settings
from knowledge_plugin.user_agents import DEFAULT_USER_AGENTS, select_user_agent, validate_user_agent_config


BODY = b"<html><body>" + b"A full publisher article with content. " * 40 + b"</body></html>"


def test_disabled_sources_keep_the_default_and_enabled_sources_choose_from_the_pool(monkeypatch):
    selected = []

    def choose(pool):
        selected.append(pool)
        return pool[-1]

    monkeypatch.setattr("knowledge_plugin.user_agents.random.choice", choose)
    assert select_user_agent({}) is None
    assert select_user_agent({"random_user_agent": False, "user_agents": ["Custom/1"]}) is None
    assert selected == []
    assert select_user_agent({"random_user_agent": True}) == DEFAULT_USER_AGENTS[-1]
    assert select_user_agent({"random_user_agent": True, "user_agents": ["First/1", "Second/2"]}) == "Second/2"


@pytest.mark.parametrize("config", [
    {"random_user_agent": "true"}, {"random_user_agent": 1}, {"user_agents": []},
    {"user_agents": "a"}, {"user_agents": [None]}, {"user_agents": [""]},
    {"user_agents": ["  "]}, {"user_agents": ["a\r\nInjected: b"]}, {"user_agents": ["a\t"]},
    {"user_agents": ["非ASCII"]}, {"user_agents": ["a" * 1025]}, {"user_agents": ["a"] * 51},
])
def test_invalid_pools_are_rejected(config):
    assert validate_user_agent_config(config)
    with pytest.raises(ValueError):
        select_user_agent(config)


async def test_selected_ua_covers_robots_redirects_and_pages_without_changing_defaults():
    seen = []

    async def resolver(host, port):
        return ["93.184.216.34"]

    async def no_sleep(seconds):
        pass

    def upstream(request):
        seen.append(request)
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text="User-agent: *\nAllow: /\n")
        if request.url.path == "/redirect":
            return httpx.Response(302, headers={"Location": "https://api.example.org/article"})
        return httpx.Response(200, headers={"content-type": "text/html"}, content=BODY)

    fetcher = ProtectedFetcher(Settings(database_url="postgresql://unused/unused"),
                               HostBudget(MemoryCounterStore(), {}, sleep=no_sleep), resolver=resolver,
                               transport_factory=lambda: httpx.MockTransport(upstream))
    try:
        # A poll chooses once, then passes that choice to all its page requests.
        selected = select_user_agent({"random_user_agent": True, "user_agents": ["Compatibility/1"]})
        for path in ("redirect", "page2"):
            result = await fetcher.fetch(RequestSpec(f"https://www.example.org/{path}"),
                                         allowed_hosts=["example.org"], user_agent_override=selected)
            assert result.status == 200
        assert all(request.headers["User-Agent"] == selected for request in seen)
        assert len([request for request in seen if request.url.path == "/robots.txt"]) == 2
        await fetcher.fetch(RequestSpec("https://www.example.org/default", headers={"User-Agent": "Adapter/ignored"}),
                            allowed_hosts=["example.org"])
        assert seen[-1].headers["User-Agent"].startswith("EviMedBot/1.0")
        assert seen[-2].url.path == "/robots.txt"
        assert seen[-2].headers["User-Agent"].startswith("EviMedBot/1.0")
    finally:
        await fetcher.aclose()


async def test_browser_override_is_passed_to_the_renderer():
    renderer = SimpleNamespace(render=AsyncMock(return_value=(200, {"content-type": "text/html"}, BODY,
                                                               "https://www.example.org/article")), aclose=AsyncMock())
    fetcher = ProtectedFetcher(Settings(database_url="postgresql://unused/unused"),
                               HostBudget(MemoryCounterStore(), {}), browser=renderer)
    try:
        await fetcher.fetch(RequestSpec("https://www.example.org/article", api=True), egress="browser",
                            user_agent_override="Compatibility/1")
        assert renderer.render.await_args.kwargs["user_agent_override"] == "Compatibility/1"
    finally:
        await fetcher.aclose()


async def test_invalid_override_is_rejected_before_any_browser_or_network_request():
    renderer = SimpleNamespace(render=AsyncMock(), aclose=AsyncMock())
    fetcher = ProtectedFetcher(Settings(database_url="postgresql://unused/unused"),
                               HostBudget(MemoryCounterStore(), {}), browser=renderer)
    try:
        with pytest.raises(FetchError, match="user_agent_invalid"):
            await fetcher.fetch(RequestSpec("https://www.example.org/article", api=True), egress="browser",
                                user_agent_override="Bad\r\nHeader: value")
        renderer.render.assert_not_called()
    finally:
        await fetcher.aclose()
