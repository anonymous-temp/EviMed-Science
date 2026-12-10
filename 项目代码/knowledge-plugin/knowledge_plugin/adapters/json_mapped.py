"""Configuration-driven, single-page JSON lists; specialized families keep their own readers."""

from __future__ import annotations

import json
import re
from collections import Counter
from datetime import datetime
from urllib.parse import urlencode

from ..model import FetchError, FetchResult, ParseOutput, RequestSpec, SourceConfig
from ..normalize import canonical_url
from .common import absolute_url, clean_markup, dig, guess_language, host_allowed, load_json, make_entry, parse_date, source_zone
from .html_list import list_entries


FIELDS = frozenset({"item_lst", "id", "title", "published_time", "detail_url", "summary"})


def _path(path: str) -> str:
    return ".".join(part.strip() for part in re.split(r"[.,]", path))


def _read(record, path: str):
    return record if path.strip() in (".", "$") else dig(record, _path(path))


def _values(record, spec):
    for path in spec if isinstance(spec, list) else [spec]:
        if path is not None:
            value = _read(record, path)
            if isinstance(value, (str, int, float)) and not isinstance(value, bool) and str(value).strip():
                yield value


def _valid_path(path) -> bool:
    return (isinstance(path, str) and bool(path.strip())
            and (path.strip() in (".", "$") or all(_path(path).split("."))))


def _validate_field_mapping(config: dict) -> list[str]:
    problems = []
    mapping = config.get("field_mapping")
    if not isinstance(mapping, dict):
        return ["mapped JSON needs a field_mapping object"]
    for key in ("item_lst", "title", "detail_url"):
        if key not in mapping:
            problems.append(f"field_mapping.{key} missing")
    for key, spec in mapping.items():
        if key not in FIELDS:
            problems.append(f"unknown field_mapping field: {key}")
        paths = spec if isinstance(spec, list) else [spec]
        if not paths or (key == "item_lst" and not isinstance(spec, str)):
            problems.append(f"field_mapping.{key} needs a path string" if key == "item_lst" else f"field_mapping.{key} needs at least one path")
        for path in paths:
            if not _valid_path(path):
                problems.append(f"field_mapping.{key} contains an invalid path")
    return problems


def validate_mapped(config: dict) -> list[str]:
    if "html_field" in config:
        problems = []
        if not _valid_path(config["html_field"]):
            problems.append("html_field needs a valid path string")
        if "field_mapping" in config:
            problems.append("mapped JSON uses either html_field or field_mapping, not both")
        selectors = config.get("selectors")
        if not isinstance(selectors, dict) or any(
            not isinstance(value, str) or not value.strip() for value in selectors.values()
        ):
            problems.append("html_field needs a selectors object with non-empty selector strings")
        if (config.get("mode") or "html") != "html":
            problems.append("html_field requires HTML list mode")
    else:
        problems = _validate_field_mapping(config)
    method = str(config.get("method") or "GET").upper()
    if method not in ("GET", "POST"):
        problems.append("mapped JSON method must be GET or POST")
    body_type = config.get("body_type") or ("form" if "data" in config else "json")
    if body_type not in ("form", "json"):
        problems.append("mapped JSON body_type must be form or json")
    if "data" in config and "body" in config:
        problems.append("mapped JSON uses either data or body, not both")
    if "data" in config and (body_type != "form" or not isinstance(config["data"], (str, dict))):
        problems.append("mapped JSON data must be a form string or object")
    if "body" in config and not isinstance(config["body"], dict):
        problems.append("mapped JSON body must be an object")
    if method == "GET" and ("data" in config or "body" in config):
        problems.append("mapped JSON GET parameters belong in config.url")
    if isinstance(config.get("max_items", 60), bool) or not isinstance(config.get("max_items", 60), int) or config.get("max_items", 60) < 1:
        problems.append("mapped JSON max_items must be a positive integer")
    if type(config.get("max_pages", 1)) is not int or config.get("max_pages", 1) != 1:
        problems.append("mapped JSON currently supports max_pages=1 only")
    if config.get("date_format") is not None and not isinstance(config["date_format"], str):
        problems.append("mapped JSON date_format must be a string")
    return problems


def mapped_request(url: str, config: dict) -> RequestSpec:
    problems = validate_mapped(config)
    if problems:
        raise FetchError("parse-error", "json_mapped_invalid_config: " + problems[0])
    method = str(config.get("method") or "GET").upper()
    if method == "GET":
        return RequestSpec(url=url, api=True)
    body_type = config.get("body_type") or ("form" if "data" in config else "json")
    data = config.get("data", config.get("body", {}))
    if body_type == "form":
        text = data if isinstance(data, str) else urlencode(data, doseq=True)
        content_type = "application/x-www-form-urlencoded; charset=UTF-8"
    else:
        text = json.dumps(data, ensure_ascii=False)
        content_type = "application/json"
    return RequestSpec(url=url, method=method, body=text.encode("utf-8"), headers={"Content-Type": content_type},
                       conditional=False, api=True)


def parse_mapped(result: FetchResult, source: SourceConfig, now: datetime) -> ParseOutput:
    if result.status != 200:
        raise FetchError("http-error", f"json_mapped_http_{result.status}", status=result.status)
    config = source.config
    problems = validate_mapped(config)
    if problems:
        raise FetchError("parse-error", "json_mapped_invalid_config: " + problems[0])
    payload = load_json(result, "json_mapped")
    if "html_field" in config:
        html = _read(payload, config["html_field"])
        if not isinstance(html, str):
            raise FetchError("parse-error", "json_mapped_html_field_not_a_string", status=result.status)
        entries, notes = list_entries(html, source=source, base=result.final_url or result.request.url, now=now)
        return ParseOutput(entries=entries, notes=notes)
    mapping = config["field_mapping"]
    records = _read(payload, mapping["item_lst"])
    if not isinstance(records, list):
        raise FetchError("parse-error", "json_mapped_items_not_a_list", status=result.status)
    entries, notes = [], Counter()
    for record in records[:config.get("max_items", 60)]:
        if not isinstance(record, dict):
            notes["invalid_record"] += 1
            continue
        title = next((clean_markup(v) for v in _values(record, mapping["title"]) if clean_markup(v)), "")
        if not title:
            notes["missing_title"] += 1
            continue
        link = next((url for v in _values(record, mapping["detail_url"])
                     if (url := absolute_url(v, result.final_url))), None)
        if not link:
            notes["missing_link"] += 1
            continue
        if not host_allowed(link, config.get("allowed_hosts")):
            notes["host_not_allowed"] += 1
            continue
        identifier = next(_values(record, mapping.get("id")), None)
        summary = next((clean_markup(v) for v in _values(record, mapping.get("summary")) if clean_markup(v)), None)
        date = next(_values(record, mapping.get("published_time")), None)
        when, precision = parse_date(date, naive_zone=source_zone(config, source.region), date_format=config.get("date_format"))
        if date is not None and when is None:
            notes["invalid_date"] += 1
        entries.append(make_entry(
            external_key=str(identifier) if identifier is not None else canonical_url(link), url=link, title=title,
            summary=summary, published_at=when, precision=precision, language=guess_language(title, source.language or "und"),
        ))
    return ParseOutput(entries=entries, notes=[f"json_mapped_{key}={value}" for key, value in sorted(notes.items())])
