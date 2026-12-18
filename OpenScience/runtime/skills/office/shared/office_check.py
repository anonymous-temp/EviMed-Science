#!/usr/bin/env python3
"""Structural check of a DOCX, PPTX or XLSX, standard library only.

Until DSH 0.2.1 the kernel's own `@deepseek-ai/dsh-skill-office` shipped `assets/scripts/check_office.py`, and
`office_kit.py check` ran it. 0.2.1 split that package into instruction-only skills (`office-docx`, `office-xlsx`, …)
whose check is "reopen the file and verify the content", and the script is gone, so the `check` step our skills
name failed with "the checker is not installed". This is that check, kept beside the kit wrapper: it reads the file
without changing it, parses every XML part, follows each internal relationship to a part that exists, reports
paragraphs / slides / sheets, and optionally asserts required text or a slide count. A pass says the file is sound and
holds the text, not that it looks right or that its formulas are calculated.

    python3 office_check.py contract.docx --contains "Payment is due within 30 days"
    python3 office_check.py deck.pptx --count 11
"""
from __future__ import annotations

import argparse
import json
import posixpath
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
S = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
PR = "{http://schemas.openxmlformats.org/package/2006/relationships}"

_CELL_REF = re.compile(r"^([A-Za-z]+)([0-9]+)$")
_HEADER_VALUE_LIMIT = 24
_EMPTY_LABEL_LIMIT = 20
_FORMULA_HEAD_LIMIT = 15
_FORMULA_TAIL_LIMIT = 10
_FORMULA_TOTAL_LIMIT = _FORMULA_HEAD_LIMIT + _FORMULA_TAIL_LIMIT


def _parts(package: zipfile.ZipFile, failures: list[str]) -> dict[str, ElementTree.Element]:
    parsed: dict[str, ElementTree.Element] = {}
    for name in package.namelist():
        if name.endswith((".xml", ".rels")):
            try:
                parsed[name] = ElementTree.fromstring(package.read(name))
            except ElementTree.ParseError as error:
                failures.append(f"{name} is not well-formed XML: {error}")
    if "[Content_Types].xml" not in parsed:
        failures.append("[Content_Types].xml is missing")
    names = set(package.namelist())
    for name, root in parsed.items():
        if not name.endswith(".rels"):
            continue
        base = posixpath.dirname(posixpath.dirname(name))
        for relationship in root.iter(f"{PR}Relationship"):
            if relationship.get("TargetMode") == "External":
                continue
            target = relationship.get("Target") or ""
            resolved = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join(base, target))
            if resolved not in names:
                failures.append(f"{name} points at {target}, which is not in the package")
    return parsed


def _docx(parts: dict[str, ElementTree.Element]) -> tuple[dict, str]:
    body = parts.get("word/document.xml")
    paragraphs = [] if body is None else ["".join(text.text or "" for text in paragraph.iter(f"{W}t")) for paragraph in body.iter(f"{W}p")]
    return {"paragraphs": len(paragraphs)}, "\n".join(paragraphs)


def _pptx(parts: dict[str, ElementTree.Element]) -> tuple[dict, str]:
    presentation = parts.get("ppt/presentation.xml")
    slides = [] if presentation is None else list(presentation.iter(f"{P}sldId"))
    texts = []
    for name in sorted(parts, key=lambda item: (len(item), item)):
        if name.startswith("ppt/slides/slide") and name.endswith(".xml"):
            texts.append("\n".join("".join(text.text or "" for text in paragraph.iter(f"{A}t")) for paragraph in parts[name].iter(f"{A}p")))
    return {"slides": len(slides)}, "\n".join(texts)


def _col_to_index(letters: str) -> int:
    index = 0
    for ch in letters.upper():
        index = index * 26 + (ord(ch) - ord("A") + 1)
    return index


def _index_to_col(index: int) -> str:
    letters: list[str] = []
    while index > 0:
        index, rem = divmod(index - 1, 26)
        letters.append(chr(ord("A") + rem))
    return "".join(reversed(letters))


def _parse_ref(ref: str | None) -> tuple[int, int] | None:
    if not ref:
        return None
    match = _CELL_REF.match(ref)
    if not match:
        return None
    return int(match.group(2)), _col_to_index(match.group(1))


def _merged_ranges(sheet_root: ElementTree.Element) -> list[tuple[int, int, int, int]]:
    ranges: list[tuple[int, int, int, int]] = []
    for merge in sheet_root.iter(f"{S}mergeCell"):
        ref = merge.get("ref") or ""
        if ":" not in ref:
            continue
        start, end = ref.split(":", 1)
        p1, p2 = _parse_ref(start), _parse_ref(end)
        if p1 and p2:
            ranges.append((min(p1[0], p2[0]), min(p1[1], p2[1]), max(p1[0], p2[0]), max(p1[1], p2[1])))
    return ranges


def _parse_number(raw: str) -> int | float | str:
    try:
        num = float(raw)
    except ValueError:
        return raw
    if num.is_integer() and raw.strip().lstrip("+-").isdigit():
        return int(raw)
    return num


def _inspect_worksheet(name: str, sheet_root: ElementTree.Element | None, shared_strings: list[str]) -> dict:
    if sheet_root is None:
        return {
            "name": name,
            "rows": 0,
            "columns": 0,
            "header_row": None,
            "empty_label_cells": [],
            "formula_count": 0,
            "formula_cells": [],
        }
    rows_map: dict[int, dict[int, tuple[str, object]]] = {}
    all_formulas: list[tuple[str, str]] = []
    shared_formulas: dict[str, str] = {}
    last_row = 0
    for row_el in sheet_root.iter(f"{S}row"):
        r_attr = row_el.get("r")
        row_num = int(r_attr) if r_attr and r_attr.isdigit() else last_row + 1
        last_row = row_num
        last_col = 0
        for cell in row_el.findall(f"{S}c"):
            parsed = _parse_ref(cell.get("r"))
            if parsed is not None:
                row_num, col_num = parsed
            else:
                col_num = last_col + 1
            last_col = col_num
            cell_ref = f"{_index_to_col(col_num)}{row_num}"
            cell_type = cell.get("t") or ""
            f_el = cell.find(f"{S}f")
            v_el = cell.find(f"{S}v")
            is_el = cell.find(f"{S}is")
            if f_el is not None:
                si = f_el.get("si")
                raw_formula = (f_el.text or "").strip()
                if raw_formula:
                    formula_text = raw_formula if raw_formula.startswith("=") else f"={raw_formula}"
                    if si is not None:
                        shared_formulas[si] = formula_text
                elif si is not None and si in shared_formulas:
                    formula_text = f"=(shared:{si})"
                else:
                    formula_text = "="
                rows_map.setdefault(row_num, {})[col_num] = ("formula", formula_text)
                all_formulas.append((cell_ref, formula_text))
                continue
            if cell_type == "s":
                if v_el is not None and v_el.text is not None:
                    try:
                        text = shared_strings[int(v_el.text)]
                    except (ValueError, IndexError):
                        text = v_el.text
                    if text.strip():
                        rows_map.setdefault(row_num, {})[col_num] = ("text", text)
            elif cell_type == "inlineStr":
                if is_el is not None:
                    text = "".join(t.text or "" for t in is_el.iter(f"{S}t"))
                    if text.strip():
                        rows_map.setdefault(row_num, {})[col_num] = ("text", text)
            elif cell_type == "str":
                if v_el is not None and (v_el.text or "").strip():
                    rows_map.setdefault(row_num, {})[col_num] = ("text", v_el.text or "")
            elif cell_type == "b":
                if v_el is not None and v_el.text is not None:
                    rows_map.setdefault(row_num, {})[col_num] = ("boolean", v_el.text == "1")
            elif cell_type == "e":
                if v_el is not None and (v_el.text or "").strip():
                    rows_map.setdefault(row_num, {})[col_num] = ("error", v_el.text or "")
            elif v_el is not None and (v_el.text or "").strip():
                rows_map.setdefault(row_num, {})[col_num] = ("number", _parse_number(v_el.text or ""))

    if not rows_map:
        return {
            "name": name,
            "rows": 0,
            "columns": 0,
            "header_row": None,
            "empty_label_cells": [],
            "formula_count": 0,
            "formula_cells": [],
        }

    sorted_rows = sorted(rows_map)
    active_cols = sorted({c for row in rows_map.values() for c in row})
    max_row = sorted_rows[-1]
    max_col = active_cols[-1]
    first_col = active_cols[0]

    merges = _merged_ranges(sheet_root)
    covered_by_populated_merge: set[tuple[int, int]] = set()
    for r1, c1, r2, c2 in merges:
        if c1 in rows_map.get(r1, {}):
            for r in range(r1, r2 + 1):
                for c in range(c1, c2 + 1):
                    if (r, c) != (r1, c1):
                        covered_by_populated_merge.add((r, c))

    min_width = max(2, (len(active_cols) + 1) // 2) if len(active_cols) >= 2 else 1
    header_row_num = next((r for r in sorted_rows if len(rows_map[r]) >= min_width), None)
    if header_row_num is None and len(active_cols) >= 2:
        header_row_num = next((r for r in sorted_rows if len(rows_map[r]) >= 2), None)
    if header_row_num is None:
        header_row_num = sorted_rows[0]

    header_cells = rows_map[header_row_num]
    text_cells = sum(1 for kind, _ in header_cells.values() if kind == "text")
    numeric_cells = sum(1 for kind, _ in header_cells.values() if kind == "number")
    formula_cells_in_header = sum(1 for kind, _ in header_cells.values() if kind == "formula")
    header_values = {
        f"{_index_to_col(c)}{header_row_num}": val
        for c, (_, val) in sorted(header_cells.items())[:_HEADER_VALUE_LIMIT]
    }
    header_row = {
        "row": header_row_num,
        "all_text": bool(header_cells) and text_cells == len(header_cells),
        "text_cells": text_cells,
        "numeric_cells": numeric_cells,
        "formula_cells": formula_cells_in_header,
        "values": header_values,
    }

    body_cols = sorted({c for r in sorted_rows if r >= header_row_num for c in rows_map[r]})
    empty_label_cells: list[str] = []
    for c in body_cols:
        if c not in header_cells and (header_row_num, c) not in covered_by_populated_merge:
            empty_label_cells.append(f"{_index_to_col(c)}{header_row_num}")

    body_rows = [r for r in sorted_rows if r > header_row_num]
    if len(body_cols) >= 2 and body_rows:
        if any(first_col in rows_map[r] for r in body_rows):
            for r in body_rows:
                if (
                    first_col not in rows_map[r]
                    and (r, first_col) not in covered_by_populated_merge
                    and any(c > first_col for c in rows_map[r])
                ):
                    empty_label_cells.append(f"{_index_to_col(first_col)}{r}")

    formula_count = len(all_formulas)
    if formula_count <= _FORMULA_TOTAL_LIMIT:
        shown_formulas = all_formulas
    else:
        shown_formulas = all_formulas[:_FORMULA_HEAD_LIMIT] + all_formulas[-_FORMULA_TAIL_LIMIT:]
    formula_cells = [{"cell": ref, "formula": expr} for ref, expr in shown_formulas]

    return {
        "name": name,
        "rows": max_row,
        "columns": max_col,
        "header_row": header_row,
        "empty_label_cells": empty_label_cells[:_EMPTY_LABEL_LIMIT],
        "formula_count": formula_count,
        "formula_cells": formula_cells,
    }


def inspect_xlsx_parts(parts: dict[str, ElementTree.Element]) -> tuple[list[dict], list[str]]:
    """Deterministic format-level sheet summaries (header row, empty labels, formulas) and texts."""
    strings = parts.get("xl/sharedStrings.xml")
    shared_strings = [] if strings is None else ["".join(text.text or "" for text in item.iter(f"{S}t")) for item in strings.iter(f"{S}si")]
    rel_map: dict[str, str] = {}
    wb_rels = parts.get("xl/_rels/workbook.xml.rels")
    if wb_rels is not None:
        for rel in wb_rels.iter(f"{PR}Relationship"):
            rel_id = rel.get("Id")
            target = rel.get("Target") or ""
            if rel_id and target:
                rel_map[rel_id] = target.lstrip("/") if target.startswith("/") else posixpath.normpath(posixpath.join("xl", target))

    book = parts.get("xl/workbook.xml")
    sheets: list[dict] = []
    if book is not None:
        for index, sheet in enumerate(book.iter(f"{S}sheet"), start=1):
            sheet_name = sheet.get("name") or ""
            rel_id = sheet.get(f"{R}id") or ""
            part_name = rel_map.get(rel_id) or f"xl/worksheets/sheet{index}.xml"
            sheets.append(_inspect_worksheet(sheet_name, parts.get(part_name), shared_strings))

    texts = list(shared_strings)
    for name, root in parts.items():
        if name.startswith("xl/worksheets/") and name.endswith(".xml"):
            texts += ["".join(text.text or "" for text in cell.iter(f"{S}t")) for cell in root.iter(f"{S}is")]
    return sheets, texts


def inspect_xlsx(path: str | Path) -> list[dict]:
    """Read an .xlsx package without modifying it and return per-sheet format-level summaries."""
    failures: list[str] = []
    with zipfile.ZipFile(path) as package:
        parts = _parts(package, failures)
    sheets, _ = inspect_xlsx_parts(parts)
    return sheets


def _xlsx(parts: dict[str, ElementTree.Element]) -> tuple[dict, str]:
    sheets, texts = inspect_xlsx_parts(parts)
    return {"sheets": sheets}, "\n".join(texts)


def check(path: str | Path, contains: list[str] | None = None, count: int | None = None) -> tuple[dict, int]:
    """The report and the exit status (0 = every check passed)."""
    path = Path(path)
    failures: list[str] = []
    kind = path.suffix.lower().lstrip(".")
    summary: dict = {}
    text = ""
    try:
        with zipfile.ZipFile(path) as package:
            parts = _parts(package, failures)
    except (OSError, zipfile.BadZipFile) as error:
        failures.append(f"{path.name} is not an Office package: {error}")
        parts = {}
    if parts:
        reader = {"docx": _docx, "pptx": _pptx, "xlsx": _xlsx}.get(kind)
        if reader is None:
            failures.append(f"{path.name}: only .docx, .pptx and .xlsx are checked")
        else:
            summary, text = reader(parts)
    flat = " ".join(text.split())
    missing = [needle for needle in contains or [] if " ".join(needle.split()) not in flat]
    failures += [f"the text {needle!r} is not in the file" for needle in missing]
    if count is not None and kind == "pptx" and summary.get("slides") != count:
        failures.append(f"{summary.get('slides')} slides, not {count}")
    report = {"file": path.name, "format": kind, "verdict": "fail" if failures else "pass", "summary": summary, "failures": failures}
    return report, 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("file")
    parser.add_argument("--contains", action="append", default=[])
    parser.add_argument("--count", type=int)
    args = parser.parse_args()
    report, status = check(args.file, args.contains, args.count)
    print(json.dumps(report, ensure_ascii=False))
    return status


if __name__ == "__main__":
    sys.exit(main())
