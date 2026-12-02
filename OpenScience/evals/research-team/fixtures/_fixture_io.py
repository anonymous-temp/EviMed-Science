"""Shared helpers of the fixture generators: deterministic bytes (fixed seeds, fixed zip timestamps, LF newlines)."""
import io
import re
import zipfile
from datetime import datetime

FIXED_ZIP_TIME = (2026, 1, 1, 0, 0, 0)
FIXED_DATETIME = datetime(2026, 1, 1)


def workbook_bytes(workbook):
    """An openpyxl workbook as bytes that do not depend on the clock: fixed core properties and zip entry times."""
    workbook.properties.created = FIXED_DATETIME
    workbook.properties.modified = FIXED_DATETIME
    workbook.properties.creator = "evimed-eval"
    raw = io.BytesIO()
    workbook.save(raw)
    out = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(raw.getvalue())) as source, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as target:
        for info in sorted(source.infolist(), key=lambda item: item.filename):
            entry = zipfile.ZipInfo(info.filename, FIXED_ZIP_TIME)
            entry.compress_type = zipfile.ZIP_DEFLATED
            entry.external_attr = 0o600 << 16
            content = source.read(info.filename)
            if info.filename == "docProps/core.xml":
                # openpyxl stamps `modified` with the clock at save time whatever the property says.
                content = re.sub(rb"(<dcterms:modified[^>]*>)[^<]*", rb"\g<1>2026-01-01T00:00:00Z", content)
            target.writestr(entry, content)
    return out.getvalue()


def write_csv(path, header, rows):
    with open(path, "w", encoding="utf-8", newline="") as handle:
        handle.write(",".join(header) + "\n")
        for row in rows:
            handle.write(",".join(str(value) for value in row) + "\n")
