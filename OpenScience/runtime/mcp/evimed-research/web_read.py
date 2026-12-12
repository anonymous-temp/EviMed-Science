"""Reading one public web page or online document for a run.

`web_read` is `official_page_fetch` extended and renamed (2026-09-20, plan
§3.5): one tool, reading any public page instead of twenty-odd allowlisted
hosts. The runtime still names only a URL. Everything that decides how the
page is fetched lives in the control plane's gateway (`webRead.mjs`): every
redirect hop checked and pinned to public addresses, robots.txt honoured, one
request per site per second, a page drawn in script opened in AgentBay's cloud
browser, a PDF or office attachment sent to the document parser. What comes back
is text plus a receipt, and this module does what `official_page_fetch` did with
it: preserve a snapshot in `.evimed-sources/` with its sha256, because a
preserved snapshot is what makes a web source citable under the quote gate.

Long text is paged here, not in the gateway: the snapshot holds the whole text,
the result carries one page of it, and `page=N` reads on from the same snapshot
— the boundaries are a pure function of the text, so page 2 is page 2 of the
text page 1 came from, not of whatever the site serves a minute later.

A long page does not fill the context on its first read (2026-10-28: a PMC article page came back as ~44,000
characters in one result). Past `PAGE_CHARS` of text, page 1 carries the first `HEAD_CHARS` of it and an outline of
the preserved file — every Markdown heading with the line it starts on and how long its section runs — so the run
reads the sections it needs by line range and checks a quotation with `locate_quote`; `page=2` continues exactly where
that opening ends and the later pages are `PAGE_CHARS` slices of the rest, so paging through a text returns every
character once. (Page 2 used to start at `PAGE_CHARS`, so the text between the opening and the first 12,000 characters
was in no page — 2026-10-28.) The preserved snapshot is unchanged: it is the quotable record, whatever the result shows.

Pages from authorities carry `official: true`. The label is the gateway's,
from its own table; it says where a page comes from, for an evidence grade,
and never decides whether the page could be read.

A page our own read could not get may come back as DeepSeek Fetch's rendition
of it (2026-10-17; the gateway's receipt says `via: "deepseek-fetch"`). It is
preserved like any page, with one more line in its header (`RENDITION_LINE`)
that every later reader of the file sees — the quote check included, which
labels a quotation found in it as found in a rendition, not in the page's own
bytes.
"""

from __future__ import annotations

import hashlib
import json
import re
import threading
import urllib.error
import urllib.request
from collections import OrderedDict
from pathlib import Path

import public_sources
import source_types
from immutable_capture import ImmutableCaptureError, managed_workspace, preserve

# Characters of text one result carries. About three thousand tokens of
# English, fewer of Chinese: enough for a notice or a guideline section, small
# enough that reading a 300-page PDF is thirty deliberate calls rather than one
# that fills the context.
PAGE_CHARS = 12_000
# What page 1 of a text longer than PAGE_CHARS shows of it (the rest is in the preserved file, found by the outline).
HEAD_CHARS = 6_000
# Headings listed in that outline: a long document's table of contents, not its every subheading.
MAX_OUTLINE_ENTRIES = 60
# A list page's links are how a run reaches the notice it wants; forty is a
# page of a regulator's list, not a portal's whole navigation.
MAX_LINKS = 40
# The gateway returns at most two million characters of text plus receipts;
# CJK text is three bytes a character in UTF-8.
MAX_RESPONSE_BYTES = 24 * 1024 * 1024
# The gateway's own budget is 150 s and the kernel abandons a tool call at
# 180 s; waiting longer than the gateway would only hide its timeout.
TIMEOUT_SECONDS = 170
# Snapshots remembered for `page=N`, most recent first.
SNAPSHOT_CACHE = 64
SOURCES_ROOT = Path(".evimed-sources") / "web-pages"
# The snapshot header line of a page read through DeepSeek Fetch. Written exactly
# so: the domain's claim check (`RENDITION_SNAPSHOT_LINE` in clinicalEvidence.mjs)
# compares header lines with it, character for character.
RENDITION_LINE = "- Read through: DeepSeek Fetch, a rendition of the page by another reader, not the page's own bytes"
RENDITION_WARNING = (
    "This text is DeepSeek Fetch's rendition of the page, not the page's own bytes; a quotation from it is checked "
    "against the rendition. Where exact wording matters, prefer the page itself or another source."
)

_SNAPSHOTS: "OrderedDict[str, dict]" = OrderedDict()
_SNAPSHOTS_LOCK = threading.Lock()  # calls of one batch run on worker threads


class WebReadError(Exception):
    def __init__(self, code: str, message: str, retryable: bool = False):
        super().__init__(message)
        self.code = code
        self.retryable = retryable


def _gateway():
    try:
        settings = public_sources._gateway_settings()  # noqa: SLF001 - one token, one owner
    except public_sources.PublicSourceError as error:
        raise WebReadError(getattr(error, "code", "web_read_unconfigured"), str(error)) from error
    if settings is None:
        raise WebReadError(
            "web_read_unconfigured",
            "Web reading needs the EviMed server gateway, which this runtime was not given.",
        )
    return settings


def _fetch(url: str) -> dict:
    gateway_url, token = _gateway()
    request = urllib.request.Request(
        gateway_url,
        data=json.dumps({"webRead": {"url": url}}).encode("utf-8"),
        headers={
            "accept": "application/json",
            "authorization": "Bearer %s" % token,
            "content-type": "application/json",
            "user-agent": "EviMed-Research/1.3 (runtime web read)",
        },
        method="POST",
    )
    try:
        with public_sources._OPENER.open(request, timeout=TIMEOUT_SECONDS) as response:  # noqa: SLF001
            body = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as error:
        code, message = "web_read_failed", "The gateway could not read this page (HTTP %d)." % error.code
        try:
            failure = json.loads(error.read(64 * 1024).decode("utf-8", "replace")).get("error") or {}
            code = str(failure.get("code") or code)
            message = str(failure.get("message") or message)
        except Exception:  # noqa: BLE001 - the status is the finding, not the parse
            pass
        raise WebReadError(code, message, retryable=error.code in (429, 502, 503, 504)) from error
    except (urllib.error.URLError, TimeoutError, OSError) as error:
        raise WebReadError("web_read_unavailable", "The web-reading gateway is unreachable.", retryable=True) from error
    if len(body) > MAX_RESPONSE_BYTES:
        raise WebReadError("web_read_response_too_large", "The page's text exceeded the runtime's limit.")
    try:
        payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise WebReadError("web_read_response_invalid", "The gateway returned an unreadable answer.", retryable=True) from error
    receipt = payload.get("receipt") if isinstance(payload, dict) else None
    if not isinstance(receipt, dict) or not isinstance(payload.get("text"), str):
        raise WebReadError("web_read_response_invalid", "The gateway's answer carried no receipt.", retryable=True)
    if not str(receipt.get("sha256") or "").strip():
        raise WebReadError("web_read_response_invalid", "The gateway's receipt carried no digest.", retryable=True)
    return payload


def pages_of(text: str, size: int = PAGE_CHARS) -> list[str]:
    """Split text into pages of at most `size` characters, at paragraph
    boundaries where there are any, then at line boundaries, then hard. A pure
    function of the text: the same text always pages the same way."""
    if not text:
        return [""]
    pieces: list[str] = []
    for paragraph in text.split("\n\n"):
        if len(paragraph) <= size:
            pieces.append(paragraph)
            continue
        for line in paragraph.split("\n"):
            while len(line) > size:
                pieces.append(line[:size])
                line = line[size:]
            pieces.append(line)
    pages: list[str] = []
    current = ""
    for piece in pieces:
        candidate = piece if not current else current + "\n\n" + piece
        if len(candidate) <= size:
            current = candidate
        else:
            if current:
                pages.append(current)
            current = piece
    if current or not pages:
        pages.append(current)
    return pages


def reading_pages(text: str) -> list[str]:
    """The pages `page=N` returns. A text of at most `PAGE_CHARS` is one page. A longer one opens with its head
    (`head_of`: what page 1 shows) and continues from the character after it in slices of `PAGE_CHARS`, so the pages
    are the text with nothing between them missing. A pure function of the text, like `pages_of`."""
    if len(text) <= PAGE_CHARS:
        return pages_of(text)
    head = head_of(text)
    return [head, *pages_of(text[len(head):].lstrip("\n"))]


def head_of(text: str, size: int = HEAD_CHARS) -> str:
    """The first `size` characters of `text`, cut at the last paragraph boundary inside them (else the last line
    boundary, else hard); a boundary in the first half would leave a stub, so it does not count. Text that fits
    is returned whole."""
    if len(text) <= size:
        return text
    for separator in ("\n\n", "\n"):
        cut = text.rfind(separator, 0, size)
        if cut >= size // 2:
            return text[:cut]
    return text[:size]


_HEADING = re.compile(r"^(#{1,4})\s+(.+?)\s*$")


def _headings(lines: list[str]) -> list[tuple[int, int, str]]:
    """`(line index, level, title)` of every Markdown heading, levels 1-4."""
    found = []
    for index, line in enumerate(lines):
        match = _HEADING.match(line)
        if match:
            found.append((index, len(match.group(1)), match.group(2)))
    return found


def _outline(lines: list[str]) -> list[dict]:
    """The headings of the preserved file as a reading map: where each starts (1-based line, what `read` takes as
    its offset), how many lines and characters its section runs to the next heading. Capped at MAX_OUTLINE_ENTRIES."""
    headings = _headings(lines)
    outline = []
    for position, (index, level, title) in enumerate(headings[:MAX_OUTLINE_ENTRIES]):
        end = headings[position + 1][0] if position + 1 < len(headings) else len(lines)
        outline.append({
            "heading": title[:120], "level": level, "line": index + 1, "lines": end - index,
            "characters": sum(len(line) + 1 for line in lines[index:end]),
        })
    return outline


def _snapshot_markdown(receipt: dict, text: str) -> bytes:
    """The preserved page. Deterministic — no retrieval time — so reading the
    same bytes again reuses the same capture, as `official_page_fetch` did."""
    title = str(receipt.get("title") or receipt.get("site") or "Web page").strip()
    read_as = {"html": "HTML page", "text": "plain text", "document": "document"}.get(str(receipt.get("contentType")), "page")
    extractor = receipt.get("extractor") if isinstance(receipt.get("extractor"), dict) else {}
    lines = ["# " + title, "", "- Source: " + str(receipt.get("url") or "")]
    if receipt.get("finalUrl") and receipt.get("finalUrl") != receipt.get("url"):
        lines.append("- Final URL: " + str(receipt["finalUrl"]))
    lines.append("- Site: " + str(receipt.get("site") or ""))
    lines.append("- Official source: " + ("yes" if receipt.get("official") is True else "no"))
    if receipt.get("rendered") is True:
        lines.append("- Rendered in a browser before reading: yes")
    if receipt.get("via") == "deepseek-fetch":
        lines.append(RENDITION_LINE)
    lines.append("- Read as: %s (%s; %s %s)" % (
        read_as, receipt.get("mediaType") or "unknown type", extractor.get("name") or "extractor", extractor.get("version") or "",
    ))
    lines.append("- SHA-256: " + str(receipt.get("sha256")))
    lines.extend(["", text, ""])
    return "\n".join(lines).encode("utf-8")


def _preserve(receipt: dict, text: str) -> dict:
    try:
        workspace = managed_workspace()
    except ImmutableCaptureError as error:
        raise WebReadError("web_read_workspace_invalid", str(error)) from error
    digest = str(receipt["sha256"])
    source_id = "web-page:" + digest[:16]
    markdown = _snapshot_markdown(receipt, text)
    artifacts = {"page.md": markdown}
    # What the page is, beside it (C8): decided by its host and path in the
    # domain's table — a NICE guideline, an NMPA notice, a trial registration.
    sidecar = source_types.sidecar({
        "id": source_id, "title": receipt.get("title"), "url": receipt.get("finalUrl") or receipt.get("url"), "tool": "web_read",
    })
    if sidecar:
        artifacts[sidecar[0]] = sidecar[1]
    try:
        paths = preserve(workspace, SOURCES_ROOT / digest[:16], artifacts)
    except ImmutableCaptureError as error:
        raise WebReadError("web_read_output_invalid", str(error)) from error
    relative = paths["page.md"]
    file_lines = markdown.decode("utf-8").split("\n")
    return {
        "sourceId": source_id,
        "markdownPath": relative,
        "markdownSha256": hashlib.sha256(markdown).hexdigest(),
        # The reading map of the file just written, for a long page's first result.
        "outline": _outline(file_lines),
        "outlineHeadings": len(_headings(file_lines)),
        "fileLines": len(file_lines),
    }


def _remember(url: str, snapshot: dict) -> None:
    with _SNAPSHOTS_LOCK:
        _SNAPSHOTS[url] = snapshot
        _SNAPSHOTS.move_to_end(url)
        while len(_SNAPSHOTS) > SNAPSHOT_CACHE:
            _SNAPSHOTS.popitem(last=False)


def _requested_page(arguments: dict) -> int:
    value = arguments.get("page", 1)
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise WebReadError("web_read_page_invalid", "page must be a positive integer.")
    return value


def read(arguments: dict) -> dict:
    try:
        url = str(arguments.get("url") or "").strip()
        if not url or len(url) > 2048:
            raise WebReadError("web_read_url_invalid", "A URL of at most 2048 characters is required.")
        page = _requested_page(arguments)
        snapshot = _SNAPSHOTS.get(url) if page > 1 else None
        if snapshot is None:
            payload = _fetch(url)
            receipt = dict(payload["receipt"])
            text = payload["text"]
            snapshot = {
                "receipt": receipt,
                "pages": reading_pages(text),
                "characters": len(text),
                "links": [
                    {"text": str(link.get("text") or "")[:160], "url": str(link.get("url") or "")}
                    for link in (payload.get("links") or [])[:MAX_LINKS]
                    if isinstance(link, dict) and str(link.get("url") or "").startswith(("http://", "https://"))
                ],
                "notice": str(payload.get("notice") or ""),
                **_preserve(receipt, text),
            }
            _remember(url, snapshot)
        total = len(snapshot["pages"])
        if page > total:
            raise WebReadError("web_read_page_out_of_range", "The page has %d page(s) of text; page %d does not exist." % (total, page))
        receipt = snapshot["receipt"]
        data = {
            "url": receipt.get("url"),
            "finalUrl": receipt.get("finalUrl"),
            "title": receipt.get("title"),
            "site": receipt.get("site"),
            "fetchedAt": receipt.get("fetchedAt"),
            "official": receipt.get("official") is True,
            "rendered": receipt.get("rendered") is True,
            "contentType": receipt.get("contentType"),
            "mediaType": receipt.get("mediaType"),
            "sha256": receipt.get("sha256"),
            **({"via": "deepseek-fetch"} if receipt.get("via") == "deepseek-fetch" else {}),
            "sourceId": snapshot["sourceId"],
            "markdownPath": snapshot["markdownPath"],
            "artifactSha256s": {snapshot["markdownPath"]: snapshot["markdownSha256"]},
            "characters": snapshot["characters"],
            "page": page,
            "pages": total,
            "nextPage": page + 1 if page < total else None,
            "content": snapshot["pages"][page - 1],
        }
        # A long text's first page is its opening and the file's outline, not 12,000 characters of it (`reading_pages`).
        long_text = page == 1 and snapshot["characters"] > PAGE_CHARS
        if long_text:
            data["outline"] = snapshot["outline"]
            data["fileLines"] = snapshot["fileLines"]
            if snapshot["outlineHeadings"] > len(snapshot["outline"]):
                data["outlineHeadings"] = snapshot["outlineHeadings"]
        if page == 1 and snapshot["links"]:
            data["links"] = snapshot["links"]
        # Exactly the provenance fields the server's ToolResult contract admits
        # (`_validated_sources`). `official` sat here from 2026-09-19 and failed
        # every successful read as "sources[0] has an invalid shape" -- the tool
        # worked in this module's tests and never once through the server. The
        # official flag is in `data`; the preserved page is the artifact a
        # claim quotes, so its path travels on the source like a guideline's.
        source = {
            "id": snapshot["sourceId"],
            "url": receipt.get("finalUrl") or receipt.get("url"),
            "source": "web-page",
            "retrievedAt": receipt.get("fetchedAt"),
            "artifactPath": snapshot["markdownPath"],
        }
        title = str(receipt.get("title") or "").strip()
        if title:
            source["title"] = title
        result = {
            "status": "success",
            "summary": "Read %s and preserved it (page %d of %d)." % (receipt.get("site") or "the page", page, total),
            "data": data,
            "sources": [source],
            "artifacts": [snapshot["markdownPath"]],
        }
        if long_text:
            result["summary"] += " The text is %d characters long: this result shows the first %d of them and an outline of the preserved file." % (
                snapshot["characters"], len(data["content"]),
            )
            result["next_actions"] = [
                "Read the sections you need from %s with read (offset and limit from the outline's line numbers) and check a quotation with locate_quote, "
                "rather than paging through the whole text; page=2 continues exactly where this opening ends, in slices of up to %d characters."
                % (snapshot["markdownPath"], PAGE_CHARS),
            ]
        if snapshot["notice"]:
            result["status"] = "warning"
            result["warnings"] = [snapshot["notice"]]
            result["next_actions"] = [*result.get("next_actions", []), "Prefer another source for anything the page may have left out."]
        if receipt.get("via") == "deepseek-fetch":
            result["warnings"] = [*result.get("warnings", []), RENDITION_WARNING]
        return result
    except WebReadError as error:
        return {
            "status": "error",
            "summary": str(error),
            "next_actions": [
                "Retry later." if error.retryable
                else "Use another source for this page; do not infer what it would have said.",
            ],
            "error": {
                "code": error.code,
                "message": str(error),
                "retryable": error.retryable,
                "stopReason": "No web page was read or preserved.",
            },
        }
