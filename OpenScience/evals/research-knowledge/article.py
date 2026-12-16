"""Deterministic JATS text and offsets for the offline paper-card extractor."""

from dataclasses import dataclass
from pathlib import Path
import subprocess
import unicodedata
from xml.etree import ElementTree as ET

try:
    import zstandard
except ImportError:
    zstandard = None

TEXT_BUDGET = 60_000
XML_LIMIT = 16_000_000
PUNCTUATION = str.maketrans({
    **dict.fromkeys("‘’‚‛ʼ", "'"),
    **dict.fromkeys("“”„‟«»", '"'),
    **dict.fromkeys("‐‑‒–—―−", "-"),
})
SKIP = {"ref-list", "ref", "ack", "author-notes", "contrib-group", "aff",
        "permissions", "bio", "supplementary-material", "sub-article"}
BINARY_ALTERNATIVES = {"graphic", "inline-graphic", "media"}
MATH_ANNOTATIONS = frozenset({"annotation", "annotation-xml"})
ALTERNATIVE_ORDER = ("textual-form", "math", "tex-math", "table", "table-wrap", "boxed-text", "fig")
BLOCK_SPLITS = {"sec", "table-wrap", "fig", "table", "boxed-text"}
PRIORITY = ("abstract", "methods", "results", "discussion", "table", "title")
SECTION_TYPES = {
    "materials": "methods", "materials and methods": "methods",
    "methods and materials": "methods", "methodology": "methods",
    "participants and methods": "methods", "patients and methods": "methods",
    "findings": "results", "results and discussion": "results",
}


def normalize(text):
    return " ".join(unicodedata.normalize("NFKC", text).translate(PUNCTUATION).split())


@dataclass(frozen=True)
class Section:
    id: str
    title: str
    start: int
    end: int
    background: bool = False


@dataclass(frozen=True)
class Article:
    text: str
    full_text: str
    sections: tuple[Section, ...]
    full_sections: tuple[Section, ...]
    # Source offsets for contiguous runs retained in the prompt.
    retained: tuple[tuple[int, int], ...]
    cut_sections: tuple[str, ...]

    @property
    def truncated(self):
        return bool(self.cut_sections)


def read_xml(path: Path):
    if zstandard is not None:
        with path.open("rb") as compressed:
            with zstandard.ZstdDecompressor().stream_reader(compressed, read_across_frames=True) as stream:
                data = stream.read(XML_LIMIT + 1)
    else:
        # The decoder writes to a pipe. Stop it if its output crosses the limit.
        with subprocess.Popen(["zstd", "-qdc", "--", str(path)], stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as decoder:
            try:
                data = decoder.stdout.read(XML_LIMIT + 1)
                if len(data) > XML_LIMIT:
                    decoder.kill()
            finally:
                code = decoder.wait()
        if code and len(data) <= XML_LIMIT:
            raise ValueError("invalid_zstd")
    if len(data) > XML_LIMIT:
        raise ValueError("xml_too_large")
    return data


def _tex_math(node):
    text = "".join(node.itertext())
    if "\\begin{document}" in text:
        text = text.split("\\begin{document}", 1)[1]
    if "\\end{document}" in text:
        text = text.split("\\end{document}", 1)[0]
    text = text.strip()
    for left, right in (("$$", "$$"), ("\\[", "\\]"), ("\\(", "\\)"), ("$", "$")):
        if (text.startswith(left) and text.endswith(right) and len(text) >= len(left) + len(right)
                and right not in text[len(left):-len(right)]):
            text = text[len(left):-len(right)].strip()
            break
    return text


def _render_candidate(node, skip=frozenset()):
    tag = node.tag
    if tag == "tex-math":
        return _tex_math(node)
    if tag == "math":
        return _inline(node, skip | MATH_ANNOTATIONS)
    if tag in {"table", "table-wrap"}:
        return " ".join(filter(None, [node.findtext("label") or "", _caption(node), _table(node)]))
    if tag == "fig":
        return _caption(node)
    if tag == "boxed-text":
        _, heading = _box_header(node)
        body = " ".join(_inline(c, skip) for c in node
                        if c.tag not in SKIP and c.tag not in {"label", "title", "caption"})
        return " ".join(filter(None, [heading, body]))
    return _inline(node, skip)


def _pick_alternative(node, skip=frozenset()):
    ordered = [child for tag in ALTERNATIVE_ORDER for child in node.findall(tag)]
    ordered.extend(child for child in node
                   if child.tag not in ALTERNATIVE_ORDER and child.tag not in SKIP
                   and child.tag not in skip and child.tag not in BINARY_ALTERNATIVES)
    for child in ordered:
        if child.tag in skip:
            continue
        rendered = _render_candidate(child, skip)
        if normalize(rendered):
            return child, rendered
    return None, ""


def _inline(node, skip=frozenset()):
    if node.tag == "alternatives":
        _, rendered = _pick_alternative(node, skip)
        return (node.text or "") + rendered
    pieces = [node.text or ""]
    for child in node:
        if child.tag not in SKIP and child.tag not in skip:
            pieces.append(_inline(child, skip))
        pieces.append(child.tail or "")
    return "".join(pieces)


def _caption(node):
    caption = node.find("caption")
    if caption is None:
        return ""
    parts = [normalize(_inline(n)) for n in node.findall("caption/*")]
    return " ".join(filter(None, parts)) if parts else normalize(_inline(caption))


def _box_header(node):
    label = normalize(_inline(node.find("label"))) if node.find("label") is not None else ""
    direct_title = normalize(_inline(node.find("title"))) if node.find("title") is not None else ""
    caption = node.find("caption")
    cap_title = (normalize(_inline(caption.find("title")))
                 if caption is not None and caption.find("title") is not None else "")
    cap_text = _caption(node)
    box_title = " ".join(filter(None, [label, direct_title or cap_title])) or cap_text or "Box"
    heading = normalize(" ".join(filter(None, [label, direct_title, cap_text])))
    return box_title, heading


def _iter_table_rows(node):
    if node.tag == "tr":
        yield node
        return
    if node.tag == "alternatives":
        for table in node.findall("table"):
            rows = list(_iter_table_rows(table))
            if rows:
                yield from rows
                return
        return
    for child in node:
        if child.tag not in SKIP:
            yield from _iter_table_rows(child)


def _table(node):
    rows = []
    for row in _iter_table_rows(node):
        cells = [normalize(_inline(cell)) for cell in row if cell.tag in {"th", "td"}]
        if cells:
            rows.append(" | ".join(cells))
    return " / ".join(rows)


def _chunks(root):
    """Yield (title, kind, normalized block, background), splitting at nested JATS sections."""
    def walk(node, title, kind, heading="", background=False):
        parts = [heading, node.text or ""]
        header_tags = {"label", "title", "caption"} if node.tag == "boxed-text" else {"title"}
        for child in node:
            tag = child.tag
            target = child
            if tag == "alternatives" and any(n.tag in BLOCK_SPLITS for n in child.iter()):
                chosen, _ = _pick_alternative(child)
                if chosen is None:
                    parts.append(child.tail or "")
                    continue
                target = chosen
                tag = target.tag
            if tag in BLOCK_SPLITS:
                text = normalize(" ".join(parts))
                if text:
                    yield title, kind, text, background
                parts = []
                if tag == "sec":
                    child_title = normalize(_inline(target.find("title"))) if target.find("title") is not None else ""
                    sec_type = normalize(target.get("sec-type", "")).casefold()
                    declared = SECTION_TYPES.get(sec_type, sec_type)
                    named = SECTION_TYPES.get(child_title.casefold(), child_title.casefold())
                    child_kind = kind
                    if kind != "abstract":
                        child_kind = next((key for key in (declared, named) if key in PRIORITY[1:4]), kind)
                    intro = sec_type in {"intro", "background"} or (node.tag == "body" and target is node.find("sec"))
                    yield from walk(target, child_title or title, child_kind, child_title, background or intro)
                elif tag == "boxed-text":
                    box_title, box_heading = _box_header(target)
                    sec_type = normalize(target.get("sec-type", "")).casefold()
                    intro = sec_type in {"intro", "background"}
                    yield from walk(target, box_title, kind, box_heading, background or intro)
                else:
                    default = "Figure" if tag == "fig" else "Table"
                    label = normalize(target.findtext("label") or default)
                    cells = _table(target) if tag != "fig" else ""
                    contents = normalize(" ".join([label, _caption(target), cells]))
                    if contents != label:
                        yield label, default.casefold(), contents, background
            elif tag not in SKIP and tag not in header_tags:
                # Block containers can hold figures, tables or boxed panels nested inside a paragraph.
                if any(n.tag in BLOCK_SPLITS for n in target.iter()):
                    text = normalize(" ".join(parts))
                    if text:
                        yield title, kind, text, background
                    parts = []
                    yield from walk(target, title, kind, background=background)
                else:
                    parts.append(_inline(target))
            parts.append(child.tail or "")
        text = normalize(" ".join(parts))
        if text:
            yield title, kind, text, background

    metadata = root.find("front/article-meta")
    if metadata is not None:
        title = metadata.find("title-group/article-title")
        if title is not None and (text := normalize(_inline(title))):
            yield "Title", "title", text, False
        for abstract in metadata.findall("abstract"):
            yield from walk(abstract, "Abstract", "abstract", "Abstract")
    body = root.find("body")
    if body is not None:
        yield from walk(body, "Body", "body")
    for tag in ("floats-group", "back"):
        container = root.find(tag)
        if container is not None:
            # A reference may embed a graphic. Traverse only these known float containers.
            for child in container:
                if child.tag in {"fig", "table-wrap", "table", "fig-group", "table-wrap-group", "boxed-text"}:
                    wrapper = ET.Element("floats")
                    wrapper.append(child)
                    yield from walk(wrapper, "Floats", "body")


def parse_article(xml: bytes):
    root = ET.fromstring(xml)
    for node in root.iter():
        node.tag = node.tag.rsplit("}", 1)[-1]
    if root.tag != "article":
        raise ValueError("not_jats_article")
    return root


def build_article(xml: bytes, budget: int = TEXT_BUDGET):
    if budget <= 0:
        raise ValueError("invalid_text_budget")
    chunks = list(_chunks(parse_article(xml)))
    full_text = " ".join(text for _, _, text, _ in chunks)
    if not full_text:
        raise ValueError("empty_article_text")

    full_sections = []
    offset = 0
    for i, (title, _, text, background) in enumerate(chunks, 1):
        full_sections.append(Section(f"s{i}", title, offset, offset + len(text), background))
        offset += len(text) + 1

    kept = {}
    remaining = budget + 1
    priority = {kind: i for i, kind in enumerate(PRIORITY)}
    indices = sorted(range(len(chunks)), key=lambda i: priority.get(chunks[i][1], len(priority)))
    for i in indices:
        text = chunks[i][2]
        if remaining <= 1:
            break
        if len(text) >= remaining:
            text = text[:remaining - 1]
            if not chunks[i][2][len(text)].isspace():
                text = text.rpartition(" ")[0] or text
            text = text.rstrip()
            # Leave lower-priority chunks out after clipping this block.
            kept[i] = text
            break
        kept[i] = text
        remaining -= len(text) + 1

    offset = 0
    sections, ranges, cuts = [], [], []
    for i, full in enumerate(full_sections):
        text = kept.get(i)
        if text:
            sections.append(Section(full.id, full.title, offset, offset + len(text), full.background))
            end = full.start + len(text)
            if ranges and ranges[-1][1] + 1 == full.start:
                ranges[-1] = (ranges[-1][0], end)
            else:
                ranges.append((full.start, end))
            offset += len(text) + 1
        if text != chunks[i][2]:
            cuts.append(full.id)
    return Article(" ".join(kept[i] for i in sorted(kept)), full_text,
                   tuple(sections), tuple(full_sections), tuple(ranges), tuple(cuts))
