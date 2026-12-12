#!/usr/bin/env python3
"""Rebuild the searchable NHSA drug listing artifact from the four official PDFs.

Use Python 3 with pdfplumber==0.11.9. Pass --pdf-dir to use verified local copies
named <year>-<type>.pdf. By default the files are downloaded and checked by digest.
"""
import argparse
import hashlib
import io
import json
import re
from pathlib import Path
from urllib.request import urlopen

import pdfplumber


DOWNLOAD = "https://www.nhsa.gov.cn/module/download/downfile.jsp?classid=0&filename="
RELEASES = {
    2025: ("2025-12-07", "2026-01-01", "https://www.nhsa.gov.cn/art/2025/12/7/art_53_18971.html"),
    2026: ("2026-11-14", "2027-01-01", "https://www.nhsa.gov.cn/art/2026/11/14/art_53_23387.html"),
}
# Counts check numbered entries, additional starred dosage variants and covered herbal slices.
SOURCES = (
    (2025, "basic", "a32f9f2f3fc046afaf08471f87456ce3",
     "82b249771d25f42b372093ab6be76192754ceb67a0b7309f5da0d5e284842dc3", 202, (3253, 662, 892)),
    (2025, "commercial", "da298734646c4a4ca1b5ca612ee23fb1",
     "92cb08ff6dad4fe463e5367af593133212a90142345ebf2f45221f89575d44a9", 4, (19, 0, 0)),
    (2026, "basic", "9d2d8daed97e442a8c42f1eb67193c4e",
     "8dca9fef1f2d2262d9ee5a23ab017c642a015801d93d15eabfd3e309c1475f3c", 186, (3331, 667, 885)),
    (2026, "commercial", "445afaff508d4c77b04b3593011a8841",
     "00921e94f3c2080a7a0f4e091e6b71a7c6cb3f0810f833fdc2777001b0a639f5", 5, (28, 0, 0)),
)
SECTION_PAGES = {
    2025: [(9, "western"), (83, "traditional"), (126, "negotiated-western"),
           (181, "negotiated-traditional"), (189, "bid-western"), (192, "herbal")],
    2026: [(9, "western"), (82, "traditional"), (117, "negotiated-western"),
           (164, "negotiated-traditional"), (172, "bid-western"),
           (175, "bid-traditional"), (176, "herbal")],
}
NUMBER = re.compile(r"(?:\d+|★[（(]\d+[）)])\Z")
CLASSIFICATION = re.compile(r"[XZ][A-Z][A-Z0-9]*\Z")
DATE = re.compile(r"(\d{4})年(\d{1,2})月(\d{1,2})日")
FIELDS = ("section", "number", "name", "page", "coverageClass", "form", "scope", "code",
          "classification", "brand", "from", "through", "paymentStandard")


def cell(value):
    # Line wraps inside cells are formatting, and punctuation and internal spaces are retained.
    return "".join(line.strip() for line in (value or "").splitlines())


def drug_name(value):
    return "\n".join(line.strip() for line in (value or "").splitlines() if line.strip())


def record(section, number, name, page, coverage="", form="", scope="", code="",
           classification="", brand="", start="", end="", payment=""):
    assert number and name and "\ufffd" not in name, (section, number, name, page)
    row = [section, number, name, page, coverage, form, scope, code, classification, brand,
           start, end, payment]
    while row and row[-1] == "":
        row.pop()
    return row


def dates(value):
    matches = DATE.findall(value)
    if len(matches) != 2:
        raise ValueError(f"Unexpected payment agreement period {value!r}")
    result = [f"{int(year):04}-{int(month):02}-{int(day):02}" for year, month, day in matches]
    assert result[0] <= result[1], value
    return result


def extract(raw, year, kind, expected_pages):
    entries = []
    section, class_code, classification = "", "", ""
    start_on_page = dict(SECTION_PAGES[year])
    with pdfplumber.open(io.BytesIO(raw)) as pdf:
        assert len(pdf.pages) == expected_pages
        for index, page in enumerate(pdf.pages, 1):
            next_section = "commercial" if kind == "commercial" else start_on_page.get(index, section)
            if next_section != section:
                section, class_code, classification = next_section, "", ""
            if not section:
                if index == 6:
                    for table in page.extract_tables():
                        for row in table:
                            if len(row) != 4:
                                continue
                            for number, name in (row[:2], row[2:]):
                                if cell(number).isdecimal():
                                    entries.append(record("cold-otc", cell(number), drug_name(name), index))
                    page.close()
                continue
            for table in page.extract_tables():
                for raw_row in table:
                    row = [cell(value) for value in raw_row]
                    if section == "herbal" and len(row) == 6:
                        for number, name, note in (row[:3], row[3:]):
                            if number.isdecimal():
                                entries.append(record(section, number, name, index, scope=note))
                        continue
                    if len(row) not in (9, 10, 11, 12):
                        continue
                    if CLASSIFICATION.fullmatch(row[0]):
                        class_code = row[0]
                        classification = next((value for value in row[1:5] if value), "")
                        continue
                    if section == "commercial":
                        number, _, brand, scope = row[5:9]
                        if not NUMBER.fullmatch(number):
                            continue
                        start, end = dates(row[11])
                        entries.append(record(section, number, drug_name(raw_row[6]), index, scope=scope, code=class_code,
                                              classification=classification, brand=brand, start=start, end=end))
                        continue
                    coverage, number = row[5:7]
                    if not NUMBER.fullmatch(number):
                        continue
                    name = drug_name(raw_row[7])
                    assert coverage in ("甲", "乙", ""), (year, index, row)
                    if len(row) == 11:
                        payment, scope, period = row[8:]
                        start, end = dates(period)
                        entries.append(record(section, number, name, index, coverage, scope=scope,
                                              code=class_code, classification=classification,
                                              start=start, end=end, payment=payment))
                    else:
                        form, scope = row[8:] if len(row) == 10 else ("", row[8])
                        entries.append(record(section, number, name, index, coverage, form, scope,
                                              class_code, classification))
            page.close()
    # A wrapped herbal alias may be continued above the next row's name in the same
    # printed column. Retain both row numbers and move only the parenthetical fragment.
    herbs = {(row[3], int(row[1])): row for row in entries if row[0] == "herbal"}
    for (page_number, serial), row in herbs.items():
        previous = herbs.get((page_number, serial - 1))
        if previous and previous[2].count("(") > previous[2].count(")") and ")" in row[2]:
            suffix, _, remainder = row[2].partition(")")
            if remainder and "(" not in suffix:
                previous[2] += suffix + ")"
                row[2] = remainder
    return entries


def validate(entries, expected, year):
    numbered = [row for row in entries if row[0] not in ("herbal", "cold-otc") and row[1].isdecimal()]
    variants = [row for row in entries if row[1].startswith("★")]
    herbs = [row for row in entries if row[0] == "herbal"]
    otc = [row for row in entries if row[0] == "cold-otc"]
    counts = (len(numbered), len(variants), len(herbs))
    assert counts == expected, (counts, expected)
    assert len(otc) == ({2025: 47, 2026: 49}[year] if herbs else 0), (year, len(otc))
    independently_numbered = numbered + herbs + otc
    for section in {row[0] for row in independently_numbered}:
        numbers = sorted(int(row[1]) for row in independently_numbered if row[0] == section)
        # The published 2026 traditional table prints some serial numbers more than once.
        # Keep the row's actual number rather than substituting the inferred sequence number.
        if year == 2026 and section == "traditional":
            assert len(numbers) == 1328 and len(set(numbers)) == 1318 and max(numbers) == 1328
        else:
            assert numbers == list(range(1, len(numbers) + 1)), (year, section)
    scopes = [row[6] for row in entries if len(row) > 6]
    assert not any("\ufffd" in scope for scope in scopes)


def main():
    if pdfplumber.__version__ != "0.11.9":
        raise SystemExit("Install the pinned pdfplumber==0.11.9 before regenerating.")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pdf-dir", type=Path)
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[2]
                        / "apps/server/src/evidenceZoneReimbursementCatalog.json")
    args = parser.parse_args()
    catalogs = []
    for year, kind, attachment, digest, page_count, expected in SOURCES:
        url = DOWNLOAD + attachment + ".pdf"
        if args.pdf_dir:
            raw = (args.pdf_dir / f"{year}-{kind}.pdf").read_bytes()
        else:
            with urlopen(url, timeout=30) as response:
                raw = response.read(4_000_000)
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"Unexpected bytes for {year} {kind} at {url}")
        entries = extract(raw, year, kind, page_count)
        validate(entries, expected, year)
        published, effective, notice = RELEASES[year]
        catalogs.append({
            "year": year, "type": kind, "publishedOn": published, "effectiveOn": effective,
            "noticeUrl": notice, "url": url, "sha256": digest, "pageCount": page_count,
            "counts": {**dict(zip(("numbered", "variants", "herbal"), expected)),
                       "coldOtc": sum(row[0] == "cold-otc" for row in entries)},
            "entries": entries,
        })
        print(f"{year} {kind}: {len(entries)} rows; {page_count} PDF pages")
    # Preserve a stable line per row so a source revision has a reviewable diff.
    dump = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    with args.output.open("w", encoding="utf-8", newline="\n") as output:
        output.write('{"fields":' + dump(FIELDS) + ',"catalogs":[\n')
        for index, catalog in enumerate(catalogs):
            if index:
                output.write(",\n")
            entries = catalog.pop("entries")
            output.write(dump(catalog)[:-1] + ',"entries":[\n')
            output.write(",\n".join(dump(row) for row in entries))
            output.write("\n]}")
        output.write("\n]}\n")


if __name__ == "__main__":
    main()
