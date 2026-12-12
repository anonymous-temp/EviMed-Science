"""WeChat's supplied cover and article images share the existing protected media store; providers are all faked."""

from __future__ import annotations

import hashlib

import pytest

from knowledge_plugin.social import wechat
from knowledge_plugin.social.collector import SocialCollector
from knowledge_plugin.store import schedule_text

from social_fakes import png_bytes
from test_social_collectors import entries, sync, wx_post, wx_row
from test_social_wechat_bodies import Clock, Dajiala, ok_detail, text_worker


def test_article_images_use_original_markup_and_lazy_addresses_after_the_cover():
    cover = "https://mmbiz.qpic.cn/cover/640"
    detail = {
        "content_multi_text": '<img data-src="http://mmbiz.qpic.cn/cover/640#fragment">'
                              '<img src="data:image/gif;base64,AA" data-src="//mmbiz.qpic.cn/body/640?a=1&amp;b=2" alt="Chart">'
                              '<img data-src="javascript:bad" src="https://mmbiz.qpic.cn/fallback/640">',
        "content": '<img src="https://mmbiz.qpic.cn/light-only/640">',
    }
    assert wechat.pictures_of(detail, cover_url=cover) == [
        {"url": cover, "alt": None},
        {"url": "https://mmbiz.qpic.cn/body/640?a=1&b=2", "alt": "Chart"},
        {"url": "https://mmbiz.qpic.cn/fallback/640", "alt": None},
    ]
    assert wechat.pictures_of({"content_multi_text": " ", "content": detail["content"]}) == [
        {"url": "https://mmbiz.qpic.cn/light-only/640", "alt": None}]


def test_article_images_admit_only_wechat_cdn_addresses_and_bound_the_downloads():
    refused = ["http://127.0.0.1/image", "http://169.254.169.254/image", "https://mmbiz.qpic.cn.evil.test/image",
               "https://user:test-only-password@mmbiz.qpic.cn/image", "https://mmbiz.qpic.cn:8080/image", "file:///image",
               "https://[broken/image", "javascript:alert(1)", "https://mmbiz.qpic.cn/image\\bad"]
    html = "".join(f'<img src="{url}">' for url in refused)
    html += "".join(f'<img src="https://mmbiz.qpic.cn/{index}/640">' for index in range(20))
    pictures = wechat.pictures_of({"content": html}, cover_url="https://mmbiz.qpic.cn/cover/640")
    assert [item["url"] for item in pictures] == ["https://mmbiz.qpic.cn/cover/640"] + [
        f"https://mmbiz.qpic.cn/{index}/640" for index in range(7)]


async def test_stored_images_keep_held_cover_deduplicate_content_and_tolerate_failed_images():
    cover = {"id": "a" * 64, "kind": "image", "original_url": "https://mmbiz.qpic.cn/cover/640"}

    class Media:
        def __init__(self):
            self.calls = []

        async def ensure(self, url, **kwargs):
            self.calls.append(url)
            if "failed" in url:
                return None
            return {"id": cover["id"] if "same-bytes" in url else hashlib.sha256(url.encode()).hexdigest(),
                    "kind": "image", "original_url": url}

    media = Media()
    html = "".join(f'<img src="https://mmbiz.qpic.cn/{key}/640">' for key in ["cover", "same-bytes", "failed", "body", "body"])
    result = await wechat.stored_media({"content": html}, media, existing=[cover])
    assert [item["original_url"] for item in result] == [cover["original_url"], "https://mmbiz.qpic.cn/body/640"]
    assert media.calls == ["https://mmbiz.qpic.cn/same-bytes/640", "https://mmbiz.qpic.cn/failed/640", "https://mmbiz.qpic.cn/body/640"]


@pytest.mark.db
async def test_subscription_stores_body_images_and_refresh_redelivers_new_media_once(social_settings, pool):
    clock = Clock()
    await sync(pool, [wx_row()])
    detail = ok_detail('<p>Original article.</p><img data-src="https://mmbiz.qpic.cn/body/640">')
    dajiala = Dajiala([wx_post(7)], default=detail)
    fetcher = dajiala.fetcher()

    def picture(spec):
        color = (30, 80, 140) if "body" in spec.url else (170, 90, 40) if "added" in spec.url else (20, 30, 40)
        return 200, png_bytes((80, 60), color), {"content-type": "image/png"}

    fetcher.routes[("GET", "https://mmbiz.qpic.cn/")] = picture
    collector = SocialCollector(social_settings, pool, fetcher, clock=clock)
    assert (await collector.tick())["wechat"] == {"ok": 1}
    [before] = await entries(pool, "wx-dxy-heart")
    assert [item["original_url"] for item in before["media"]] == [
        "https://mmbiz.qpic.cn/cover7.jpg", "https://mmbiz.qpic.cn/body/640"]
    assert before["body_text"] == "Original article."

    dajiala.default = ok_detail('<p>Original article.</p><img src="https://mmbiz.qpic.cn/body/640">'
                                '<img data-src="https://mmbiz.qpic.cn/added/640">')
    crawler = text_worker(social_settings, pool, fetcher, clock)
    for changed in (True, False):
        [current] = await entries(pool, "wx-dxy-heart")
        async with pool.connection() as conn:
            await schedule_text(conn, current["entry_id"], current["revision"], clock(), reset=True)
        clock.advance(minutes=1)
        await crawler._text_tick()
        [after] = await entries(pool, "wx-dxy-heart")
        assert [item["original_url"] for item in after["media"]] == [
            "https://mmbiz.qpic.cn/cover7.jpg", "https://mmbiz.qpic.cn/body/640", "https://mmbiz.qpic.cn/added/640"]
        assert after["revision"] == current["revision"] + int(changed)
        assert (after["seq"] > current["seq"]) is changed
        async with pool.connection() as conn:
            text = await (await conn.execute("SELECT revision FROM evimed_knowledge.entry_texts WHERE entry_id = %s",
                                            (after["entry_id"],))).fetchone()
        assert text["revision"] == after["revision"]
    assert len(dajiala.bodies_asked()) == 3, "one initial body and the two explicitly requested refreshes"
    assert fetcher.count("https://mmbiz.qpic.cn/") == 3, "each actual image is downloaded only once"
