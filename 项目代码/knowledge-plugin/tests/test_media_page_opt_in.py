"""Page-image enrichment stays off unless an operator explicitly enables it."""

from dataclasses import replace

import httpx
import pytest

from knowledge_plugin.api import create_app
from knowledge_plugin.model import NormalizedEntry
from knowledge_plugin.normalize import prepare
from knowledge_plugin.settings import Settings
from knowledge_plugin.store import store_entries

from test_store_db import NOW, SOURCE, seed


def test_original_page_image_enrichment_defaults_off_and_accepts_explicit_opt_in():
    env = {"KNOWLEDGE_PLUGIN_DATABASE_URL": "postgresql://unused"}
    assert Settings(database_url="postgresql://unused").media_page_enrichment is False
    assert Settings.from_env(env).media_page_enrichment is False
    assert Settings.from_env({**env, "KNOWLEDGE_PLUGIN_MEDIA_PAGE_ENRICHMENT": "true"}).media_page_enrichment is True
    assert Settings.from_env({**env, "KNOWLEDGE_PLUGIN_MEDIA_PAGE_ENRICHMENT": "false"}).media_page_enrichment is False


@pytest.mark.db
@pytest.mark.parametrize("enabled", [False, True])
async def test_cached_text_api_only_queues_original_page_images_with_operator_opt_in(pool, settings, tmp_path, enabled):
    settings = replace(settings, media_dir=str(tmp_path / "media"), media_page_enrichment=enabled)
    source = replace(SOURCE, source_type="media", lane="mixed")
    entry = prepare(NormalizedEntry(external_key="cached", url="https://a.example.org/cached", title="Cached report",
                                    published_at=NOW, body_text="The stored article text.", body_from="page"), source)
    async with pool.connection() as conn:
        await seed(conn, source)
        await store_entries(conn, source.id, [entry], now=NOW, first_contact=False)
    app = create_app(settings, pool=pool, clock=lambda: NOW)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                headers={"Authorization": "Bearer test-token-0123456789"}) as client:
        for _ in range(2):
            response = await client.get(f"/v1/entries/{entry.entry_id}/text")
            assert response.status_code == 200 and response.json()["status"] == "available"
    async with pool.connection() as conn:
        jobs = await (await conn.execute("SELECT entry_id FROM evimed_knowledge.entry_media_jobs")).fetchall()
        text = await (await conn.execute("SELECT body_text FROM evimed_knowledge.entry_texts WHERE entry_id = %s",
                                        (entry.entry_id,))).fetchone()
    assert [job["entry_id"] for job in jobs] == ([entry.entry_id] if enabled else [])
    assert text["body_text"] == "The stored article text."
