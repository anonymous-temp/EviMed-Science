"""Images supplied inside one feed/API record; no page reads or cross-record image selection."""

from __future__ import annotations

import ipaddress
import re
from html import unescape
from urllib.parse import urljoin, urlsplit, urlunsplit

from selectolax.parser import HTMLParser

from .model import MEDIA_MAX, URL_MAX

_DECORATION = re.compile(r"(?:^|[/_.-])(?:logo|favicon|qrcode|qr-code|sprite|icon|avatar|pixel)\d*(?:[/_.-]|$)", re.I)
_IMAGE = re.compile(r"\.(?:jpe?g|png|webp|gif|avif)(?:$|[?#])", re.I)


def image_url(value, base: str) -> str | None:
    if not isinstance(value, str) or not value.strip() or len(value) > URL_MAX:
        return None
    try:
        parts = urlsplit(urljoin(base, unescape(value.strip())))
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


def clean_candidates(values, base: str) -> list[dict]:
    pictures, seen = [], set()
    for item in values if isinstance(values, list) else []:
        if not isinstance(item, dict):
            continue
        url = image_url(item.get("url"), base)
        if not url or url in seen:
            continue
        seen.add(url)
        picture = {"url": url}
        if isinstance(item.get("alt"), str) and item["alt"].strip():
            picture["alt"] = item["alt"].strip()[:1000]
        pictures.append(picture)
        if len(pictures) >= MEDIA_MAX:
            break
    return pictures


def _small(attributes: dict) -> bool:
    sizes = []
    for key in ("width", "height"):
        value = str(attributes.get(key) or "")
        match = re.fullmatch(r"\s*(\d+(?:\.\d+)?)(?:px)?\s*", value)
        if match:
            sizes.append(float(match[1]))
    # MedicalXpress explicitly supplies a 90x90 article thumbnail in its feed. Keep that real image at its supplied
    # resolution rather than guessing a larger URL; only definite tracking/icon-sized images are discarded.
    return any(size <= 48 for size in sizes)


def feed_candidates(item: dict, base: str) -> list[dict]:
    """Media RSS, image enclosures, then HTML belonging to this item (including ITHome's embedded images)."""
    pictures = []
    for value in item.get("media_content") or []:
        if not isinstance(value, dict) or _small(value):
            continue
        mime, medium, url = str(value.get("type") or ""), value.get("medium"), value.get("url")
        if mime.startswith("image/") or medium == "image" or (not mime and not medium and _IMAGE.search(str(url or ""))):
            pictures.append({"url": url})
    for value in [*(item.get("enclosures") or []), *(item.get("links") or [])]:
        if isinstance(value, dict) and value.get("rel", "enclosure") == "enclosure":
            mime = str(value.get("type") or "")
            url = value.get("href") or value.get("url")
            if mime.startswith("image/") or (not mime and _IMAGE.search(str(url or ""))):
                pictures.append({"url": url})
    for value in item.get("content") or []:
        if isinstance(value, dict) and str(value.get("type") or "").lower().startswith("image/"):
            pictures.append({"url": value.get("src")})
    for value in item.get("media_thumbnail") or []:
        if isinstance(value, dict) and not _small(value):
            pictures.append({"url": value.get("url")})
    bodies = [item.get("summary")]
    bodies.extend(value.get("value") for value in item.get("content") or [] if isinstance(value, dict))
    for body in bodies:
        if not isinstance(body, str) or "img" not in body.lower():
            continue
        tree = HTMLParser(unescape(body[:500_000]))
        for node in reversed(tree.css('[class*="related"], [class*="recommend"], [class*="share"], footer, aside')):
            if node.parent is not None:
                node.decompose()
        for node in tree.css("img"):
            attr = node.attributes
            if not _small(attr):
                pictures.append({"url": attr.get("data-original") or attr.get("data-src") or attr.get("src"),
                                 "alt": attr.get("alt") or ""})
    return clean_candidates(pictures, base)
