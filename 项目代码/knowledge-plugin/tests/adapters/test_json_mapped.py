"""Generic JSON mappings, form requests and publisher identity without live services."""

import json
from dataclasses import replace
from datetime import datetime, timezone
from urllib.parse import parse_qs

import pytest

from knowledge_plugin.adapters import REGISTRY
from knowledge_plugin.adapters.json_api import family_of
from knowledge_plugin.model import FetchError, FetchResult, SourceConfig, SourceState
from knowledge_plugin.normalize import prepare


ADAPTER = REGISTRY["json-api"]
NOW = datetime(2026, 11, 20, tzinfo=timezone.utc)
STATE = SourceState(None, None, None, None, None, {})


def source(**overrides):
    config = {
        "url": "http://hc.jiangxi.gov.cn/queryList", "method": "POST",
        "data": "current=1&pageSize=15&webSiteCode%5B%5D=jxswsjkwyh&channelId%5B%5D=813445566116663296",
        "max_pages": 1, "allowed_hosts": ["jiangxi.gov.cn"], "timezone": "Asia/Shanghai",
        "date_format": "%Y-%m-%d %H:%M",
        "field_mapping": {"item_lst": "data,results", "id": "id", "title": "source,title",
                          "published_time": "source,pubDate", "summary": "source.summary",
                          "detail_url": ["source,redirectUrl", "source.urls.pc"]},
    }
    config.update(overrides)
    return SourceConfig(
        id="cn-jx-nhc-gzdt", name="Jiangxi health news", homepage="http://hc.jiangxi.gov.cn/",
        lane="regulatory", source_type="regulator", access="json-api", egress="direct", authority=5,
        safety_feed=False, owner_entity="Jiangxi Health Commission", launch_tier="P0", language="zh",
        region="CN", province="JX", poll_floor_s=3600, poll_ceiling_s=21600, config=config,
    )


def record(identifier="2123679543349280768", **fields):
    return {"id": identifier, "source": {
        "title": "A publisher announcement", "pubDate": "2026-11-17 15:22", "redirectUrl": None,
        "urls": '{"pc":"/news/article.html"}', **fields,
    }}


def parse(payload, src=None, status=200):
    src = src or source()
    request = ADAPTER.plan(src, STATE, NOW)[0]
    result = FetchResult(request, request.url, status, {"content-type": "application/json"},
                         json.dumps(payload).encode(), NOW)
    return ADAPTER.parse(result, src, NOW)


def test_embedded_html_uses_list_selectors_and_host_policy():
    src = source(html_field="data.html", link_base="https://hc.jiangxi.gov.cn/news/",
                 selectors={"item": ".page-content li", "title": "a@title", "link": "a@href", "date": "span"})
    src.config.pop("field_mapping")
    assert family_of(src) == "mapped"
    assert ADAPTER.validate_config(src) == []
    html = """<ul class="page-content">
      <li><a href="article.html" title="Full announcement title">Short title</a><span>2026-11-17 15:22</span></li>
      <li><a href="https://example.org/article" title="External article title">External</a></li>
    </ul>"""
    output = parse({"data": {"html": html}}, src)
    entry, = output.entries
    assert entry.title == "Full announcement title"
    assert entry.url == "https://hc.jiangxi.gov.cn/news/article.html"
    assert entry.published_at == datetime(2026, 11, 17, 7, 22, tzinfo=timezone.utc)
    assert "html_list_dropped_host=1" in output.notes
    with pytest.raises(FetchError, match="json_mapped_html_field_not_a_string"):
        parse({"data": {"html": []}}, src)


def test_mapping_selects_generic_family_and_posts_raw_form_without_double_encoding():
    src = source()
    assert family_of(src) == "mapped"
    assert ADAPTER.validate_config(src) == []
    req = ADAPTER.plan(src, STATE, NOW)[0]
    assert req.method == "POST" and not req.conditional and req.api
    assert req.headers["Content-Type"].startswith("application/x-www-form-urlencoded")
    assert parse_qs(req.body.decode())["channelId[]"] == ["813445566116663296"]
    assert b"%255B" not in req.body


def test_form_object_and_json_body_are_distinct():
    form = source(data={"channelId[]": ["one", "two"], "current": 1})
    req = ADAPTER.plan(form, STATE, NOW)[0]
    assert parse_qs(req.body.decode()) == {"channelId[]": ["one", "two"], "current": ["1"]}
    config = {**form.config, "body_type": "json", "body": {"page": 1}}
    config.pop("data")
    req = ADAPTER.plan(replace(form, config=config), STATE, NOW)[0]
    assert req.headers == {"Content-Type": "application/json"}
    assert json.loads(req.body) == {"page": 1}


def test_get_uses_url_parameters_without_body():
    src = source(method="GET", url="http://hc.jiangxi.gov.cn/list?page=1")
    config = dict(src.config)
    config.pop("data")
    req = ADAPTER.plan(replace(src, config=config), STATE, NOW)[0]
    assert req.method == "GET" and req.body is None
    assert req.url.endswith("?page=1")


def test_nested_fields_json_string_links_redirect_priority_and_local_timezone():
    output = parse({"data": {"results": [record(), record("second", redirectUrl="https://www.jiangxi.gov.cn/news/2.html")]}})
    assert len(output.entries) == 2 and output.next is None
    first, second = output.entries
    assert first.external_key == "2123679543349280768"
    assert first.url == "http://hc.jiangxi.gov.cn/news/article.html"
    assert second.url == "https://www.jiangxi.gov.cn/news/2.html"
    assert first.published_at == datetime(2026, 11, 17, 7, 22, tzinfo=timezone.utc)
    assert first.date_precision == "instant"
    assert prepare(first, source()).source_id == source().id


def test_root_array_and_id_fallback_use_normalized_url():
    src = source()
    mapping = {**src.config["field_mapping"], "item_lst": "$"}
    mapping.pop("id")
    output = parse([record(urls='{"pc":"http://hc.jiangxi.gov.cn/news/a?utm_source=x"}')],
                   source(field_mapping=mapping))
    assert output.entries[0].external_key == "https://hc.jiangxi.gov.cn/news/a"


def test_bad_links_missing_fields_invalid_inner_json_and_dates_are_reported():
    records = [record("foreign", redirectUrl="https://unrelated.example/article"),
               record("missing", redirectUrl=None, urls="not JSON"), record("title", title=None),
               record("date", pubDate="not a date"), None]
    output = parse({"data": {"results": records}})
    assert len(output.entries) == 1 and output.entries[0].published_at is None
    assert set(output.notes) == {"json_mapped_host_not_allowed=1", "json_mapped_missing_link=1",
                                 "json_mapped_missing_title=1", "json_mapped_invalid_date=1",
                                 "json_mapped_invalid_record=1"}


def test_empty_array_is_valid_but_missing_list_is_a_parse_error():
    assert parse({"data": {"results": []}}).entries == []
    with pytest.raises(FetchError, match="items_not_a_list"):
        parse({"data": {"changed_results": []}})
    with pytest.raises(FetchError, match="http_500"):
        parse({}, status=500)


def test_max_items_caps_the_response_and_no_unconfigured_pages_are_followed():
    output = parse({"data": {"results": [record("one"), record("two")], "next": "http://hc.jiangxi.gov.cn/next"}},
                   source(max_items=1))
    assert len(output.entries) == 1 and output.next is None


@pytest.mark.parametrize("changes", [
    {"field_mapping": {}}, {"field_mapping": {"item_lst": [], "title": "title", "detail_url": "url"}},
    {"field_mapping": {"item_lst": "data.results", "title": "a,,b", "detail_url": "url"}},
    {"method": "DELETE"}, {"method": "GET"}, {"body_type": "xml"}, {"body_type": "json"},
    {"data": []}, {"body": {}}, {"max_items": 0}, {"max_items": True}, {"max_pages": 2},
])
def test_invalid_config_is_rejected_before_requesting(changes):
    src = source(**changes)
    assert ADAPTER.validate_config(src)
    with pytest.raises(FetchError, match="invalid_config"):
        ADAPTER.plan(src, STATE, NOW)


def test_explicit_specialized_family_is_not_replaced_by_mapping_inference():
    src = source(family="star-rating")
    assert family_of(src) == "star-rating"
    req = ADAPTER.plan(src, STATE, NOW)[0]
    assert req.headers["Content-Type"] == "application/json"
    assert json.loads(req.body) == {"page": 1, "limit": 40}
