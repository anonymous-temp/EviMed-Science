"""Same-record media: recorded public feeds, bounded caching, exact-target recovery, and no article-page fallback."""

from dataclasses import replace
from datetime import datetime, timedelta, timezone
from pathlib import Path
import gzip

import pytest

from knowledge_plugin.adapters.feed import parse_feed
from knowledge_plugin.media_backfill import MediaBackfill, enqueue, enqueue_record_media, queue_from_records, report
from knowledge_plugin.model import FetchResult, RequestSpec
from knowledge_plugin.record_media import clean_candidates, feed_candidates
from knowledge_plugin.scheduler import Crawler

from test_media_backfill import Web, setup, stored
from test_store_db import SOURCE

FIXTURES = Path(__file__).parent / "fixtures" / "record-media-20261127"


@pytest.mark.parametrize("name,url,total,with_images", [
    ("medical-xpress", "https://medicalxpress.com/rss-feed/", 30, 30),
    ("ithome", "https://www.ithome.com/rss/", 60, 54),
    ("biopharma-dive", "https://www.biopharmadive.com/feeds/news/", 10, 9),
])
def test_recorded_publisher_response_keeps_only_each_items_supplied_images(name, url, total, with_images):
    now = datetime(2026, 11, 27, tzinfo=timezone.utc)
    result = FetchResult(request=RequestSpec(url=url), final_url=url, status=200,
                         headers={"content-type": "application/xml"},
                         body=gzip.decompress((FIXTURES / f"{name}.xml.gz").read_bytes()), fetched_at=now)
    entries = parse_feed(result, replace(SOURCE, id=name, config={"url": url}), now).entries
    assert len(entries) == total
    assert sum(bool(entry.media_candidates) for entry in entries) == with_images
    assert all(not entry.media for entry in entries), "uncached remote URLs are never contract media IDs"
    if name == "medical-xpress":
        assert all("/tmb/" in entry.media_candidates[0]["url"] for entry in entries)
    elif name == "biopharma-dive":
        entry = next(entry for entry in entries if "BridgeBio" in entry.title)
        assert entry.url.endswith("/875379/") or "bridgebio" in entry.url
        assert entry.media_candidates[0]["url"].startswith("https://imgproxy.divecdn.com/")


def test_feed_media_covers_atom_enclosures_mrss_and_item_html_without_other_records():
    item = {"media_thumbnail": [{"url": "/cover.jpg", "width": "90", "height": "90"}],
            "media_content": [{"url": "/video.mp4", "type": "video/mp4"},
                              {"url": "/photo", "type": "image/jpeg"}],
            "links": [{"rel": "enclosure", "href": "/cover.jpg", "type": "image/jpeg"},
                      {"rel": "enclosure", "href": "/record.pdf", "type": "application/pdf"}],
            "summary": '<p>Article<img src="/photo.png" alt="Article figure"></p>'
                       '<aside><img src="/other.jpg"></aside><img src="/pixel.gif" width="1">',
            "content": [{"type": "text/html", "value": '<img data-original="/lazy.webp" src="/placeholder.gif">'}]}
    assert feed_candidates(item, "https://publisher.example/story") == [
        {"url": "https://publisher.example/photo"}, {"url": "https://publisher.example/cover.jpg"},
        {"url": "https://publisher.example/photo.png", "alt": "Article figure"},
        {"url": "https://publisher.example/lazy.webp"}]
    assert feed_candidates({"summary": "No picture supplied."}, "https://publisher.example/another") == []


def test_candidates_are_bounded_deduplicated_and_reject_nonpublic_or_decorative_urls():
    values = [{"url": url} for url in ["http://127.0.0.1/a.jpg", "http://localhost/a.jpg", "javascript:evil()",
                                       "https://user:test-only-password@publisher.example/a.jpg", "/logo.png"]]
    values += [{"url": f"/{index}.jpg#fragment"} for index in range(12)] + [{"url": "/0.jpg"}]
    result = clean_candidates(values, "https://publisher.example/story")
    assert [item["url"] for item in result] == [f"https://publisher.example/{index}.jpg" for index in range(8)]


@pytest.mark.db
async def test_old_no_image_can_gain_same_record_media_once_without_reading_article(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path)
    before = await stored(pool, ids[0])
    async with pool.connection() as conn:
        await enqueue(conn, ids[0], clock())
        await conn.execute("UPDATE evimed_knowledge.entry_media_jobs SET state = 'no-image', attempts = 1")
        assert await enqueue_record_media(conn, ids[0], [{"url": "https://cdn.example.org/original.jpg"}], clock())
    web = Web(clock)
    worker = MediaBackfill(replace(settings, media_page_enrichment=False), pool, web, now=clock)
    assert (await worker.tick(entry_ids=ids, limit=1))["states"] == {"complete": 1}
    assert web.calls == ["https://cdn.example.org/original.jpg"]
    after = await stored(pool, ids[0])
    assert len(after["media"]) == 1 and after["revision"] == before["revision"] + 1
    for field in ("facts", "text_status", "body_text", "fetched_at", "enrichment"):
        assert after[field] == before[field]
    async with pool.connection() as conn:
        assert not await enqueue_record_media(conn, ids[0], [{"url": "https://cdn.example.org/original.jpg"}], clock())
    assert (await worker.tick(entry_ids=ids, limit=1))["processed"] == 0


@pytest.mark.db
async def test_missing_record_image_is_terminal_and_old_page_jobs_are_disabled(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path, count=2)
    async with pool.connection() as conn:
        await enqueue_record_media(conn, ids[0], [], clock())
        await enqueue(conn, ids[1], clock())
    web = Web(clock)
    worker = MediaBackfill(replace(settings, media_page_enrichment=False), pool, web, now=clock)
    assert (await worker.tick(entry_ids=ids, limit=2))["states"] == {"no-image": 1}
    assert not web.calls
    assert (await report(pool, [ids[1]]))[0]["attempts"] == 0
    assert (await worker.read({"url": "https://a.example.org/1", "source_id": SOURCE.id}))[2] == "original_page_media_disabled"


@pytest.mark.db
async def test_record_refresh_does_not_reset_same_failure_or_steal_live_lease(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path)
    pictures = [{"url": "https://cdn.example.org/original.jpg"}]
    changed = [{"url": "https://cdn.example.org/new.jpg"}]
    async with pool.connection() as conn:
        await enqueue_record_media(conn, ids[0], pictures, clock())
        await conn.execute("UPDATE evimed_knowledge.entry_media_jobs SET state = 'failed', attempts = 3")
        assert not await enqueue_record_media(conn, ids[0], pictures, clock())
        assert (await report(pool, ids))[0]["attempts"] == 3
        await conn.execute("UPDATE evimed_knowledge.entry_media_jobs SET lease_owner = 'busy', lease_until = %s",
                           (clock() + timedelta(minutes=1),))
        assert not await enqueue_record_media(conn, ids[0], changed, clock())
        clock.value += timedelta(minutes=2)
        assert await enqueue_record_media(conn, ids[0], changed, clock())
    assert (await report(pool, ids))[0]["attempts"] == 0


class RecordWeb(Web):
    async def fetch(self, spec, **kwargs):
        if spec.url == SOURCE.config["url"]:
            self.calls.append(spec.url)
            body = b'''<rss version="2.0"><channel><title>Publisher</title>
              <item><guid isPermaLink="false">story-0</guid><title>Original article 0</title><link>https://a.example.org/0</link>
                <description><![CDATA[<img src="https://cdn.example.org/original.jpg">]]></description></item>
              <item><guid isPermaLink="false">story-1</guid><title>Original article 1</title><link>https://a.example.org/1</link></item>
              <item><guid isPermaLink="false">not-retained</guid><title>Other article</title><link>https://a.example.org/other</link>
                <description><![CDATA[<img src="https://cdn.example.org/unrelated.jpg">]]></description></item>
              </channel></rss>'''
            return FetchResult(request=spec, final_url=spec.url, status=200, headers={"content-type": "application/rss+xml"},
                               body=body, fetched_at=self.clock())
        return await super().fetch(spec, **kwargs)


@pytest.mark.db
async def test_exact_target_backfill_reuses_feed_once_and_does_not_insert_other_articles(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path, count=2)
    web = RecordWeb(clock)
    result = await queue_from_records(pool, web, ids, now=clock())
    assert result["sources"][0]["matched"] == 2
    assert web.calls == [SOURCE.config["url"]]
    worker = MediaBackfill(replace(settings, media_page_enrichment=False), pool, web, now=clock)
    assert (await worker.tick(entry_ids=ids, limit=2))["states"] == {"complete": 1, "no-image": 1}
    assert web.calls == [SOURCE.config["url"], "https://cdn.example.org/original.jpg"]
    async with pool.connection() as conn:
        assert (await (await conn.execute("SELECT count(*) AS n FROM evimed_knowledge.entries")).fetchone())["n"] == 2


@pytest.mark.db
async def test_normal_feed_poll_queues_record_media_without_inline_image_or_page_fetch(pool, settings, tmp_path):
    clock, settings, ids = await setup(pool, settings, tmp_path)
    web = RecordWeb(clock)
    crawler = Crawler(replace(settings, media_page_enrichment=False), pool, web, clock=clock)
    async with pool.connection() as conn:
        row = await (await conn.execute("SELECT * FROM evimed_knowledge.sources WHERE id = %s", (SOURCE.id,))).fetchone()
    result = await crawler.poll(row)
    assert result.outcome == "ok"
    assert web.calls == [SOURCE.config["url"]]
    async with pool.connection() as conn:
        job = await (await conn.execute("SELECT record_media FROM evimed_knowledge.entry_media_jobs WHERE entry_id = %s", (ids[0],))).fetchone()
    assert job["record_media"] == [{"url": "https://cdn.example.org/original.jpg"}]


@pytest.mark.db
async def test_crossref_poll_and_exact_backfill_use_the_publisher_record_and_share_its_cache(pool, settings, tmp_path, monkeypatch):
    import json

    from knowledge_plugin.enrich import feeds
    from knowledge_plugin.model import NormalizedEntry
    from knowledge_plugin.normalize import prepare
    from knowledge_plugin.store import store_entries
    from test_media_backfill import Clock
    from test_store_db import NOW, seed

    catalog, publisher = "https://api.crossref.org/journals/1438-8871/works", "https://www.jmir.org/feed/atom"
    source = replace(SOURCE, access="crossref-issn", source_type="journal",
                     config={"url": catalog, "abstract_feed": publisher, "allowed_hosts": ["api.crossref.org"]})
    articles = ["10.2196/95893", "10.2196/95894", "10.9999/95893", "10.2196/43112"]
    cover = "https://cdn.example.org/original.jpg"
    clock = Clock()
    monkeypatch.setattr(feeds, "CACHE", feeds.FeedCache())

    class Journal(Web):
        async def fetch(self, spec, **kwargs):
            if spec.url == publisher:
                body = f"""<feed xmlns="http://www.w3.org/2005/Atom">
                    <entry><id>https://www.jmir.org/2026/1/e95893</id><title>Article</title>
                    <link href="https://www.jmir.org/2026/1/e95893"/><summary>Original abstract</summary>
                    <content type="image/png" src="{cover}"/></entry>
                    <entry><id>doi:10.2196/95894</id><title>Article</title>
                    <link href="https://www.jmir.org/2026/1/e95894"/><content type="video/mp4" src="/video.mp4"/></entry>
                    <entry><id>doi:10.8888/12345</id><title>Article</title>
                    <link href="https://www.jmir.org/2026/1/e43112"/><content type="image/png" src="/wrong.png"/></entry>
                    </feed>""".encode()
            elif spec.url == catalog:
                body = json.dumps({"status": "ok", "message": {
                    "items": [{"DOI": doi, "title": ["Article"]} for doi in articles]}}).encode()
            else:
                raise AssertionError(spec.url)
            self.calls.append(spec.url)
            return FetchResult(request=spec, final_url=spec.url, status=200, headers={}, body=body, fetched_at=NOW)

    async with pool.connection() as conn:
        await seed(conn, source)
        entries = [prepare(NormalizedEntry(external_key=d, doi=d, url=f"https://doi.org/{d}", title="Article",
                                           published_at=NOW), source) for d in articles]
        await store_entries(conn, source.id, entries, now=NOW, first_contact=False)
        row = await (await conn.execute("SELECT * FROM evimed_knowledge.sources WHERE id = %s", (source.id,))).fetchone()
    web = Journal(clock)
    crawler = Crawler(replace(settings, media_dir=str(tmp_path)), pool, web, clock=clock)
    assert (await crawler.poll(row)).outcome == "ok"
    async with pool.connection() as conn:
        jobs = await (await conn.execute("SELECT entry_id, record_media FROM evimed_knowledge.entry_media_jobs")).fetchall()
        assert jobs == [{"entry_id": entries[0].entry_id, "record_media": [{"url": cover}]}]
        await conn.execute("DELETE FROM evimed_knowledge.entry_media_jobs")
    result = await queue_from_records(pool, web, [e.entry_id for e in entries], now=NOW)
    assert result["sources"][0]["matched_with_images"] == 1
    assert web.calls == [catalog, publisher]
    async with pool.connection() as conn:
        assert jobs == await (await conn.execute("SELECT entry_id, record_media FROM evimed_knowledge.entry_media_jobs")).fetchall()


@pytest.mark.db
async def test_explicit_retry_only_releases_this_records_transport_failures(pool, settings, tmp_path):
    from knowledge_plugin.media_backfill import retry_entry

    clock, settings, ids = await setup(pool, settings, tmp_path, count=2)
    urls = [f"https://cdn.example.org/{name}.jpg" for name in ("timed-out", "denied", "other-entry")]
    async with pool.connection() as conn:
        await enqueue_record_media(conn, ids[0], [{"url": url} for url in urls[:2]], clock())
        await enqueue_record_media(conn, ids[1], [{"url": urls[2]}], clock())
        await conn.execute("UPDATE evimed_knowledge.entry_media_jobs SET state = 'failed', attempts = 2")
        for url, reason in zip(urls, ["timeout:timeout", "http-error:http_403", "http-error:dns_failed"]):
            await conn.execute("INSERT INTO evimed_knowledge.media_failures (original_url, failed_at, reason) VALUES (%s,%s,%s)",
                               (url, clock(), reason))
        await retry_entry(conn, ids[0], clock())
        failures = await (await conn.execute("SELECT original_url FROM evimed_knowledge.media_failures")).fetchall()
        assert {row["original_url"] for row in failures} == set(urls[1:])
    assert [(row["state"], row["attempts"]) for row in await report(pool, ids)] == [("queued", 0), ("failed", 2)]
