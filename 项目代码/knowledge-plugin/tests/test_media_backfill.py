"""Original-media jobs are bounded, resumable and independent of cached text; no real network or provider is used."""

from __future__ import annotations

import asyncio
import io
from dataclasses import replace
from datetime import timedelta

import httpx
import pytest
from PIL import Image

from knowledge_plugin.api import create_app
from knowledge_plugin.media_backfill import LEASE_SECONDS, MediaBackfill, arguments, enqueue, report
from knowledge_plugin.model import FetchError, FetchResult, NormalizedEntry
from knowledge_plugin.normalize import prepare
from knowledge_plugin.store import store_entries

from test_store_db import NOW, SOURCE, seed


class Clock:
    def __init__(self):
        self.value = NOW

    def __call__(self):
        return self.value


class Web:
    def __init__(self, clock, mode="image"):
        self.clock, self.mode, self.calls = clock, mode, []
        output = io.BytesIO()
        Image.new("RGB", (800, 600), (70, 100, 130)).save(output, format="PNG")
        self.picture = output.getvalue()

    def egress_configured(self, egress):
        return egress != "relay"

    async def fetch(self, spec, **kwargs):
        self.calls.append(spec.url)
        if spec.url == "https://cdn.example.org/original.jpg":
            body, ctype = self.picture, "image/png"
        else:
            assert spec.url.startswith("https://a.example.org/")
            assert "text/html" in spec.headers.get("Accept", ""), "DOI/page negotiation must request the actual HTML"
            if self.mode == "failed":
                raise FetchError("http-error", "http_503", status=503)
            if self.mode == "blocked":
                raise FetchError("robots-denied", "robots_disallow")
            meta = '<meta property="og:image" content="https://cdn.example.org/original.jpg">' if self.mode == "image" else ""
            body, ctype = f"<html><head>{meta}</head><body><article><p>Original article.</p></article></body></html>".encode(), "text/html"
        return FetchResult(request=spec, final_url=spec.url, status=200, headers={"content-type": ctype}, body=body, fetched_at=self.clock())


async def setup(pool, settings, tmp_path, *, count=1, source_type="media", daily=120):
    clock = Clock()
    settings = replace(settings, media_dir=str(tmp_path / "media"), media_daily=daily, media_page_enrichment=True)
    source = replace(SOURCE, source_type=source_type, lane="mixed")
    ids = []
    async with pool.connection() as conn:
        await seed(conn, source)
        for index in range(count):
            prepared = prepare(NormalizedEntry(external_key=f"story-{index}", url=f"https://a.example.org/{index}",
                                               title=f"Original article {index}", published_at=NOW, body_text="Cached original text.",
                                               body_from="page", facts={"journal": "Original journal"}), source)
            await store_entries(conn, source.id, [prepared], now=NOW, first_contact=False)
            ids.append(prepared.entry_id)
    return clock, settings, ids


async def stored(pool, entry_id):
    async with pool.connection() as conn:
        return await (await conn.execute(
            """SELECT e.media, e.revision, e.seq, e.facts, e.text_status, t.body_text, t.fetched_at, t.enrichment,
                      t.revision AS text_revision FROM evimed_knowledge.entries e
                 JOIN evimed_knowledge.entry_texts t USING (entry_id) WHERE e.entry_id = %s""", (entry_id,))).fetchone()


def test_cli_accepts_a_bounded_deduplicated_exact_list(tmp_path):
    path = tmp_path / "entry-ids.txt"
    path.write_text("source:a\nsource:b\n\nsource:a\n")
    assert arguments(["--entry-file", str(path), "--entry", "source:b", "--apply"]).entries == ["source:b", "source:a"]
    with pytest.raises(SystemExit):
        arguments([])
    path.write_text("\n".join(f"source:{index}" for index in range(101)))
    with pytest.raises(SystemExit):
        arguments(["--entry-file", str(path)])


@pytest.mark.db
@pytest.mark.parametrize("source_type", ["media", "journal", "preprint"])
async def test_cached_text_can_gain_original_images_without_any_text_or_fact_rewrite(pool, settings, tmp_path, source_type):
    clock, settings, ids = await setup(pool, settings, tmp_path, source_type=source_type)
    before = await stored(pool, ids[0])
    async with pool.connection() as conn:
        await enqueue(conn, ids[0], clock(), priority=100)
    web = Web(clock)
    worker = MediaBackfill(settings, pool, web, now=clock)
    assert (await worker.tick(entry_ids=ids, limit=1))["states"] == {"complete": 1}
    after = await stored(pool, ids[0])
    assert after["revision"] == after["text_revision"] == before["revision"] + 1 and after["seq"] > before["seq"]
    assert after["media"][0]["original_url"] == "https://cdn.example.org/original.jpg"
    for field in ("facts", "text_status", "body_text", "fetched_at", "enrichment"):
        assert after[field] == before[field]
    assert (await worker.tick(entry_ids=ids, limit=1))["processed"] == 0
    assert len(web.calls) == 2


@pytest.mark.db
async def test_cached_text_api_queues_media_once_and_no_image_result_is_not_read_again(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path)
    app = create_app(settings, pool=pool, clock=clock)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test",
                                headers={"Authorization": "Bearer test-token-0123456789"}) as client:
        for _ in range(2):
            response = await client.get(f"/v1/entries/{ids[0]}/text")
            assert response.status_code == 200 and response.json()["status"] == "available"
        web = Web(clock, "none")
        worker = MediaBackfill(settings, pool, web, now=clock)
        assert (await worker.tick())["states"] == {"no-image": 1}
        await client.get(f"/v1/entries/{ids[0]}/text")
        assert (await worker.tick())["processed"] == 0
    assert len(web.calls) == 1 and (await report(pool, ids))[0]["attempts"] == 1


@pytest.mark.db
async def test_exact_targets_and_daily_cap_leave_other_entries_untouched(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path, count=3, daily=1)
    async with pool.connection() as conn:
        for key in ids:
            await enqueue(conn, key, clock())
    worker = MediaBackfill(settings, pool, Web(clock, "none"), now=clock)
    assert (await worker.tick(entry_ids=ids[:2], limit=2))["processed"] == 1
    assert (await worker.tick(entry_ids=ids[:2], limit=2))["processed"] == 0
    clock.value += timedelta(days=1)
    assert (await worker.tick(entry_ids=ids[:2], limit=2))["processed"] == 1
    assert (await report(pool, [ids[2]]))[0]["attempts"] == 0


@pytest.mark.db
async def test_expired_lease_is_recovered_and_stale_worker_cannot_commit(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path)
    async with pool.connection() as conn:
        await enqueue(conn, ids[0], clock())
    worker = MediaBackfill(settings, pool, Web(clock), now=clock)
    a, b = await asyncio.gather(worker.claim(1), worker.claim(1))
    first = (a or b)[0]
    assert bool(a) is not bool(b)
    clock.value += timedelta(seconds=LEASE_SECONDS + 1)
    [second] = await worker.claim(1)
    assert (await worker.finish(first, ("no-image", [], None, None)))["state"] == "lease-lost"
    assert (await worker.finish(second, await worker.read(second)))["state"] == "complete"


@pytest.mark.db
async def test_transient_failure_has_bounded_backoff_and_robots_is_terminal(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path, count=2)
    async with pool.connection() as conn:
        for key in ids:
            await enqueue(conn, key, clock())
    web = Web(clock, "failed")
    worker = MediaBackfill(settings, pool, web, now=clock)
    for attempt in range(1, 4):
        assert (await worker.tick(entry_ids=ids[:1], limit=1))["states"] == {"failed": 1}
        assert (await worker.tick(entry_ids=ids[:1], limit=1))["processed"] == 0
        status = (await report(pool, ids[:1]))[0]
        assert status["attempts"] == attempt
        if attempt < 3:
            clock.value = status["next_attempt_at"]
        else:
            assert status["next_attempt_at"] is None
    web.mode = "blocked"
    assert (await worker.tick(entry_ids=ids[1:], limit=1))["states"] == {"blocked": 1}
    assert (await worker.tick(entry_ids=ids[1:], limit=1))["processed"] == 0
