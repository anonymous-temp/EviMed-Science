"""Article images declared by an already-read news page, cached through the existing protected media store."""

from __future__ import annotations

import ipaddress
import json
import re
from urllib.parse import urljoin, urlsplit, urlunsplit

from selectolax.parser import HTMLParser

from ..adapters.base import decode_body
from ..adapters.common import decompose_all
from ..model import MEDIA_MAX, URL_MAX
from ..normalize import clean_media
from .page import _BODY_CONTAINERS, _REMOVE

_DECORATION = re.compile(r"(?:^|[/_.-])(?:logo|favicon|qrcode|qr-code|sprite|icon)\d*(?:[/_.-]|$)", re.I)
_METADATA = ("og:image", "og:image:url", "og:image:secure_url", "twitter:image", "twitter:image:src")
_ARTICLE_CONTAINERS = ("#Written", "#ttde_con", "#paragraph.post_content", "article.news-article .article-main",
                       ".trs_paper_default.trs_web", *_BODY_CONTAINERS)
_RELATED = ('[class*="related"]', '[id*="related"]', '[class*="recommend"]', '[id*="recommend"]',
            '[class*="share"]', '[id*="share"]', '[role="complementary"]', '.selection-article')
_DECORATION_TEXT = re.compile(r"\b(?:logo|icon|qrcode|qr[ -]code)\b|二维码|扫码关注", re.I)


def _small_image(attributes: dict) -> bool:
    """Explicit pixel dimensions identify icons/avatars; percentages and unknown natural sizes do not."""
    sizes = []
    for dimension in ("width", "height"):
        value = attributes.get(dimension) or attributes.get(f"data-{dimension}") or ""
        match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)(?:px)?\s*", value)
        if match is None:
            match = re.search(rf"(?:^|;)\s*{dimension}\s*:\s*(\d+(?:\.\d+)?)px\b", attributes.get("style") or "", re.I)
        if match:
            sizes.append(float(match[1]))
    return any(size <= 48 for size in sizes) or (len(sizes) == 2 and max(sizes) <= 96)


def _image_url(value, base_url: str) -> str | None:
    if not isinstance(value, str) or not value.strip() or len(value) > URL_MAX:
        return None
    try:
        parts = urlsplit(urljoin(base_url, value.strip()))
        if (parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None
                or parts.password is not None or parts.port not in (None, 80, 443)
                or re.search(r"[\x00-\x20\\]", value) or _DECORATION.search(parts.path)):
            return None
        if parts.hostname == "localhost" or parts.hostname.endswith(".localhost"):
            return None
        try:
            if not ipaddress.ip_address(parts.hostname).is_global:
                return None
        except ValueError:
            pass
        return urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))
    except ValueError:
        return None


def pictures_of(html: str, base_url: str) -> list[dict]:
    """Declared covers first, then one explicit article body; publisher logos and page chrome are not articles."""
    tree = HTMLParser(html)
    pictures: list[dict] = []
    seen: set[str] = set()

    def add(value):
        url = _image_url(value, base_url)
        key = url
        if url and urlsplit(url).hostname in ("scx1.b-cdn.net", "scx2.b-cdn.net"):
            variant = re.fullmatch(r"/(?:gfx/news/(?:hires/)?|csz/news/[^/]+/)(\d{4}/[^/]+)", urlsplit(url).path)
            if variant:
                key = "scx:" + variant[1]
        if url and key not in seen and len(pictures) < MEDIA_MAX:
            seen.add(key)
            pictures.append({"url": url})

    metadata = {}
    for node in tree.css("meta"):
        key = (node.attributes.get("property") or node.attributes.get("name") or "").lower()
        if key in _METADATA:
            metadata.setdefault(key, []).append(node.attributes.get("content"))
    for key in _METADATA:
        for value in metadata.get(key, []):
            add(value)

    # Research Square's public article state names original figure files while the HTML uses tiny Next image previews.
    # Only this article's visible figures qualify, never its manuscript cover, supplementary files or recommendations.
    if urlsplit(base_url).hostname in ("www.researchsquare.com", "researchsquare.com"):
        state = tree.css_first("script#__NEXT_DATA__")
        # Some Next pages put this script after markup Modest treats as inert; read that exact JSON script only.
        raw_state = state.text() if state is not None else None
        if raw_state is None:
            match = re.search(r'<script\b[^>]*\bid=["\x27]__NEXT_DATA__["\x27][^>]*>(.*?)</script\s*>', html, re.I | re.S)
            raw_state = match[1] if match else None
        if raw_state is not None and len(raw_state) <= 2_000_000:
            try:
                data = json.loads(raw_state)
                article_data = data.get("props", {}).get("pageProps", {}).get("initialData", {})
                identity = re.search(r"/article/(rs-\d+)(?:/|$)", urlsplit(base_url).path)
                files = article_data.get("files", []) if identity and article_data.get("identity") == identity[1] else []
                for item in files if isinstance(files, list) else []:
                    if isinstance(item, dict) and item.get("role") == "figure" and item.get("visible") is True:
                        add(item.get("url"))
            except (ValueError, TypeError, AttributeError, RecursionError):
                pass

    def image(value):
        if isinstance(value, str):
            add(value)
        elif isinstance(value, list):
            for item in value[:MEDIA_MAX]:
                image(item)
        elif isinstance(value, dict):
            add(value.get("contentUrl") or value.get("url") or value.get("@id"))

    articles = []

    def article(value, depth=0):
        if depth > 12 or len(pictures) >= MEDIA_MAX:
            return
        if isinstance(value, list):
            for item in value[:100]:
                article(item, depth + 1)
        elif isinstance(value, dict):
            types = value.get("@type", [])
            types = types if isinstance(types, list) else [types]
            if any(isinstance(kind, str) and kind.rsplit("/", 1)[-1].rsplit(":", 1)[-1]
                   in ("ItemList", "ListItem", "CollectionPage", "SearchResultsPage") for kind in types):
                return
            if any(isinstance(kind, str) and (kind.rsplit("/", 1)[-1].endswith("Article") or kind == "BlogPosting")
                   for kind in types):
                articles.append(value)
                return
            for key, nested in value.items():
                if key in ("itemListElement", "isRelatedTo", "relatedLink", "subjectOf", "citation", "mentions", "hasPart", "recommendations"):
                    continue
                if isinstance(nested, (dict, list)):
                    article(nested, depth + 1)

    for node in tree.css('script[type="application/ld+json"]'):
        raw = node.text()
        if len(raw) > 500_000:
            continue
        try:
            article(json.loads(raw))
        except (ValueError, RecursionError):
            continue

    def page_key(value):
        if isinstance(value, dict):
            value = value.get("@id") or value.get("url")
        if not isinstance(value, str) or not value.strip():
            return None
        try:
            parts = urlsplit(urljoin(base_url, value.strip()))
            return (parts.hostname, parts.path.rstrip("/") or "/") if parts.scheme in ("http", "https") and parts.hostname else None
        except ValueError:
            return None

    own_pages = {page_key(base_url)}
    for node in tree.css('link[rel="canonical"]'):
        canonical = page_key(node.attributes.get("href"))
        if canonical and canonical[0] == urlsplit(base_url).hostname:
            own_pages.add(canonical)
    for item in articles:
        identities = {key for field in ("url", "@id", "mainEntityOfPage") if (key := page_key(item.get(field))) is not None}
        if identities & own_pages or (not identities and len(articles) == 1):
            image(item.get("image"))
    # Reuse the text reader's known CMS bodies. A known but image-free body stays empty: never fall through to
    # unrelated articles elsewhere. Generic <article> is the last explicit scope; <body>/<main> are never scanned.
    for selector in (*_REMOVE, *_RELATED):
        decompose_all(tree.css(selector))
    candidates = [node for selector in _ARTICLE_CONTAINERS for node in tree.css(selector)]
    if not candidates:
        candidates = tree.css("article")
    if candidates:
        body = max(candidates, key=lambda node: len(node.text()))
        for node in body.css("img"):
            attributes = node.attributes
            if _small_image(attributes) or _DECORATION_TEXT.search(" ".join(attributes.get(key) or "" for key in ("alt", "title"))):
                continue
            add(_image_url(attributes.get("data-original"), base_url)
                or _image_url(attributes.get("data-src"), base_url) or attributes.get("src"))
            if len(pictures) >= MEDIA_MAX:
                break
    return pictures


async def stored_media(result, media_store, *, existing=None) -> list[dict]:
    """Only image downloads are new requests; the article HTML and final URL come from the successful text read."""
    if media_store is None or not media_store.configured or result is None:
        return []
    media = clean_media(existing or [])
    urls = {item["original_url"] for item in media}
    ids = {item["id"] for item in media}
    for picture in pictures_of(decode_body(result), result.final_url):
        if len(media) >= MEDIA_MAX:
            break
        if picture["url"] in urls:
            continue
        urls.add(picture["url"])
        item = await media_store.ensure(picture["url"])
        if item and item["id"] not in ids:
            media.append(item)
            ids.add(item["id"])
    return media
