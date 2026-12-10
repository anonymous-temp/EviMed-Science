"""Original-page image extraction requires operator opt-in; all page/image requests are faked."""

from __future__ import annotations

import io
import json
from dataclasses import replace

import pytest
from PIL import Image

from knowledge_plugin.enrich.page_media import pictures_of
from knowledge_plugin.model import FetchError, FetchResult, NormalizedEntry
from knowledge_plugin.normalize import prepare
from knowledge_plugin.scheduler import Crawler
from knowledge_plugin.store import schedule_text, store_entries

from test_store_db import NOW, SOURCE, seed


def test_only_declared_article_images_are_used_with_relative_links_and_duplicates_resolved():
    graph = {"@graph": [
        {"@type": "Organization", "image": "https://cdn.example.org/company-photo.jpg"},
        {"@type": "NewsArticle", "image": [{"@type": "ImageObject", "url": "/photos/cover.jpg"},
                                              "https://cdn.example.org/article.jpg"]},
    ]}
    html = '<meta property="og:image" content="/photos/cover.jpg#preview">'
    html += '<meta name="twitter:image" content="//cdn.example.org/second.jpg">'
    html += '<meta property="og:image" content="/brand/logo.png">'
    html += '<meta property="og:image" content="http://127.0.0.1/private.jpg">'
    html += '<meta property="og:image" content="https://user:test-only-password@cdn.example.org/private.jpg">'
    html += '<img src="https://cdn.example.org/unrelated-page-image.jpg">'
    html += '<script type="application/ld+json">not JSON</script>'
    html += f'<script type="application/ld+json">{json.dumps(graph)}</script>'
    assert pictures_of(html, "https://news.example.org/story/123") == [
        {"url": "https://news.example.org/photos/cover.jpg"},
        {"url": "https://cdn.example.org/second.jpg"},
        {"url": "https://cdn.example.org/article.jpg"},
    ]


def test_article_jsonld_images_are_bounded_and_a_site_logo_is_not_a_fallback():
    article = {"@type": "Article", "image": [f"https://cdn.example.org/{index}.jpg" for index in range(20)]}
    assert len(pictures_of(f'<script type="application/ld+json">{json.dumps(article)}</script>', "https://news.example.org/a")) == 8
    assert pictures_of('<meta property="og:image" content="/images/qrcode.png"><img src="/story/photo.jpg">',
                       "https://news.example.org/a") == []
    assert pictures_of('<meta property="og:image" content="/images/logo100.jpg">', "https://news.example.org/a") == []


@pytest.mark.parametrize("scope", ['id="Written"', 'id="ttde_con"', 'class="TRS_Editor"'])
def test_known_news_body_images_follow_metadata_without_recommendations_or_small_decorations(scope):
    html = '<meta property="og:image" content="/cover.jpg"><main><img src="/outside.jpg">'
    html += f'<div {scope}><p>The original article.</p><img data-src="/cover.jpg">'
    html += '<img src="/placeholder.gif" data-src="/body.jpg" width="640" height="420">'
    html += '<img src="/small.jpg" width="80" height="80"><img src="/pixel.jpg" style="width: 1px; height: 1px">'
    html += '<img src="/code.jpg" alt="扫码关注二维码"><img src="/brand/logo.png">'
    html += '<div class="related-news"><img src="/other-story.jpg"></div><aside><img src="/ad.jpg"></aside></div></main>'
    assert pictures_of(html, "https://news.example.org/a") == [
        {"url": "https://news.example.org/cover.jpg"}, {"url": "https://news.example.org/body.jpg"}]


def test_generic_article_is_one_scope_and_empty_known_body_never_uses_recommended_articles():
    html = '<article><p>The complete original article.</p><img src="/original.jpg">'
    html += '<footer><img src="/footer.jpg"></footer><section id="recommend"><img src="/suggested.jpg"></section></article>'
    html += '<article><p>Related.</p><img src="/unrelated.jpg"></article>'
    assert pictures_of(html, "https://news.example.org/a") == [{"url": "https://news.example.org/original.jpg"}]
    html = '<div id="Written"><p>This article has no picture.</p></div>' + html
    assert pictures_of(html, "https://news.example.org/a") == []


def test_ithome_original_lazy_images_and_medicalxpress_gallery_exclude_placeholders_and_recommendations():
    html = '<div id="paragraph" class="post_content"><p><img class="lazy" src="//img.ithome.com/images/v2/t.png" '
    html += 'data-original="//img.ithome.com/newsuploadfiles/original.jpg" width="800" height="600"></p></div>'
    assert pictures_of(html, "https://www.ithome.com/1/032/979.htm") == [{"url": "https://img.ithome.com/newsuploadfiles/original.jpg"}]
    html = '<article class="news-article"><div class="article-main"><figure class="article-img"><img src="/original.jpg"></figure>'
    html += '<section class="selection-article"><img src="/recommendation.jpg"></section></div></article>'
    assert pictures_of(html, "https://medicalxpress.com/a") == [{"url": "https://medicalxpress.com/original.jpg"}]


def test_research_square_only_uses_this_articles_visible_original_figure_files():
    data = {"props": {"pageProps": {"initialData": {"identity": "rs-11636606", "files": [
        {"role": "figure", "visible": True, "url": "https://assets-eu.researchsquare.com/files/rs-11636606/v1/figure.png"},
        {"role": "figure", "visible": False, "url": "https://assets-eu.researchsquare.com/files/private.png"},
        {"role": "manuscript-pdf", "visible": True, "url": "https://assets-eu.researchsquare.com/files/paper.pdf"},
    ]}}}}
    html = f'<script id="__NEXT_DATA__" type="application/json">{json.dumps(data)}</script>'
    assert pictures_of(html, "https://www.researchsquare.com/article/rs-11636606/v1") == [
        {"url": "https://assets-eu.researchsquare.com/files/rs-11636606/v1/figure.png"}]
    assert pictures_of(html, "https://other.example.org/a") == []
    assert pictures_of(html, "https://www.researchsquare.com/article/rs-999999/v1") == []


def test_jsonld_recommendations_and_other_articles_never_supply_this_articles_image():
    other = {"@type": "NewsArticle", "url": "https://news.example.org/other", "image": "/other.jpg"}
    data = {"@graph": [{"@type": "ItemList", "itemListElement": [other]}, other]}
    html = f'<script type="application/ld+json">{json.dumps(data)}</script><div id="Written">No image.</div>'
    assert pictures_of(html, "https://news.example.org/current") == []
    data["@graph"].append({"@type": "Article", "mainEntityOfPage": {"@id": "https://news.example.org/current"}, "image": "/own.jpg"})
    html = f'<script type="application/ld+json">{json.dumps(data)}</script>'
    assert pictures_of(html, "https://news.example.org/current") == [{"url": "https://news.example.org/own.jpg"}]


def test_medicalxpress_declared_resolutions_of_one_photo_are_one_image():
    html = '<meta property="og:image" content="https://scx2.b-cdn.net/gfx/news/hires/2026/a.jpg">'
    html += '<meta name="twitter:image" content="https://scx2.b-cdn.net/gfx/news/2026/a.jpg">'
    html += '<article class="news-article"><div class="article-main"><img src="https://scx1.b-cdn.net/csz/news/800a/2026/a.jpg">'
    html += '<img src="https://scx1.b-cdn.net/csz/news/800/2026/b.jpg"></div></article>'
    assert pictures_of(html, "https://medicalxpress.com/current") == [
        {"url": "https://scx2.b-cdn.net/gfx/news/hires/2026/a.jpg"}, {"url": "https://scx1.b-cdn.net/csz/news/800/2026/b.jpg"}]


@pytest.mark.db
@pytest.mark.parametrize("image_fails", [False, True])
@pytest.mark.parametrize("declared_cover", [False, True])
@pytest.mark.parametrize("page_enrichment", [False, True])
async def test_text_worker_reads_text_and_only_extracts_page_images_when_enabled(settings, pool, tmp_path, image_fails, declared_cover, page_enrichment):
    source = replace(SOURCE, source_type="media", lane="mixed")
    settings = replace(settings, media_dir=str(tmp_path / "media"), media_page_enrichment=page_enrichment)
    page_url = "https://a.example.org/story"
    image_url = "https://cdn.example.org/article.jpg"
    metadata = f'<meta property="og:image" content="{image_url}">' if declared_cover else ""
    html = (f'<html><head>{metadata}</head><body><article><img data-src="{image_url}" width="800" height="600">'
            '<h1>Original news report</h1><p>' + "The report describes the original research and its observations. " * 30
            + '</p></article></body></html>').encode()
    picture = io.BytesIO()
    Image.new("RGB", (100, 80), (40, 90, 130)).save(picture, format="PNG")

    class Fetcher:
        def __init__(self):
            self.calls = []

        def egress_configured(self, egress):
            return egress != "relay"

        async def fetch(self, spec, **kwargs):
            self.calls.append((spec.url, kwargs))
            assert spec.url in (page_url, image_url)
            if spec.url == image_url and image_fails:
                raise FetchError("blocked", "http_403", status=403)
            body, ctype = (html, "text/html") if spec.url == page_url else (picture.getvalue(), "image/png")
            return FetchResult(request=spec, final_url=spec.url, status=200, headers={"content-type": ctype}, body=body, fetched_at=NOW)

    async with pool.connection() as conn:
        await seed(conn, source)
        entry = prepare(NormalizedEntry(external_key="story", url=page_url, title="Original news report", published_at=NOW), source)
        await store_entries(conn, source.id, [entry], now=NOW, first_contact=False)
        await schedule_text(conn, entry.entry_id, 1, NOW, reset=True)
    fetcher = Fetcher()
    worker = Crawler(settings, pool, fetcher, adapters={}, clock=lambda: NOW)
    await worker._text_tick()
    async with pool.connection() as conn:
        found = await (await conn.execute(
            "SELECT e.media, e.revision, t.revision AS text_revision, t.body_text FROM evimed_knowledge.entries e "
            "JOIN evimed_knowledge.entry_texts t USING (entry_id) WHERE e.entry_id = %s", (entry.entry_id,))).fetchone()
    assert found["body_text"].startswith("Original news report")
    image_stored = page_enrichment and not image_fails
    assert found["revision"] == found["text_revision"] == (2 if image_stored else 1)
    assert [item["original_url"] for item in found["media"]] == ([image_url] if image_stored else [])
    assert [url for url, _ in fetcher.calls] == ([page_url, image_url] if page_enrichment else [page_url])
    if page_enrichment:
        assert fetcher.calls[1][1]["source_id"] == "media" and fetcher.calls[1][1]["allowed_hosts"] == ["cdn.example.org"]
