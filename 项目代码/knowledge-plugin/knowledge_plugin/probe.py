"""``python -m knowledge_plugin.probe``: read enabled sources once through their own exit, store nothing.

For the checks that can only be made where an exit works — what answers the Beijing host, and the
regulators that answer only the browser from there — this runs, inside the plugin container, exactly
what a poll does up to parsing: the source's adapter plans, the protected fetch sends the first
request through the source's egress (robots, budget spacing, pinning, credentials as usual), the
adapter parses. One JSON line per source: outcome, HTTP status, bytes, entries parsed, seconds.
With ``--show-entries``, follow each summary with one line per entry: title, publication time
in the source's timezone (date only for day precision), and URL. Missing dates display as ``-``.
Nothing is written to the database; the day's budget is counted in memory only, so keep the
selection small (``--egress browser`` is about 35 requests). ``--source`` reads a source whether or
not it is enabled (a disabled row is re-probed this way before it is switched on).

    docker exec evimed-knowledge-plugin python -m knowledge_plugin.probe --egress browser
    python -m knowledge_plugin.probe --source fda-press-announcements --source nmpa-ggtg
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from datetime import datetime, timezone

from .budget import HostBudget, MemoryCounterStore, host_rules
from .adapters.common import source_zone
from .fetch import ProtectedFetcher, is_empty_shell
from .model import FetchError, SourceState
from .registry import load_registry
from .settings import Settings, SettingsError
from .user_agents import select_user_agent


async def probe(settings: Settings, *, egress: str | None, source_ids: list[str], limit: int,
                show_entries: bool = False, out=sys.stdout) -> int:
    from .adapters import REGISTRY as adapters

    rows = [r for r in load_registry(settings.registry_path)
            if (r.source.id in source_ids) or (not source_ids and r.enabled and (egress in (None, "all") or r.source.egress == egress))]
    budget = HostBudget(MemoryCounterStore(), host_rules(ncbi_key=settings.has_ncbi_key(), openfda_key=settings.has_openfda_key()))
    fetcher = ProtectedFetcher(settings, budget)
    failures = 0
    try:
        for row in rows[:limit]:
            source = row.source
            line = {"id": source.id, "egress": source.egress, "access": source.access}
            started = time.monotonic()
            adapter = adapters.get(source.access)
            entries = []
            try:
                if adapter is None:
                    raise FetchError("blocked", "adapter_unavailable")
                now = datetime.now(timezone.utc)
                selected_user_agent = select_user_agent(source.config)
                specs = adapter.plan(source, SourceState(None, None, None, None, None, {}), now)
                if not specs:
                    raise FetchError("empty", "nothing_planned")
                wait_for = None
                if source.egress == "browser":
                    wait_for = source.config.get("wait_for") or (source.config.get("selectors") or {}).get("item")
                    wait_for = wait_for.split("@", 1)[0].strip() if wait_for else None
                extra = {"wait_for": wait_for} if wait_for else {}
                if selected_user_agent is not None:
                    extra["user_agent_override"] = selected_user_agent
                result = await fetcher.fetch(specs[0], source_id=source.id, egress=source.egress,
                                             allowed_hosts=source.config.get("allowed_hosts"), **extra)
                output = adapter.parse(result, source, now)
                entries = output.entries
                line.update(outcome="ok" if output.entries or output.next else "empty", status=result.status,
                            bytes=len(result.body), entries=len(output.entries), chained=output.next is not None)
                if (not output.entries and output.next is None and not specs[0].api
                        and is_empty_shell(result.headers.get("content-type", ""), result.body)):
                    raise FetchError("challenge", "empty_shell", status=result.status, bytes_read=len(result.body))
            except FetchError as error:
                failures += 1
                line.update(outcome=error.outcome, detail=error.detail, status=error.status)
                if error.bytes_read:
                    line["bytes"] = error.bytes_read
            line["seconds"] = round(time.monotonic() - started, 2)
            print(json.dumps(line, ensure_ascii=False), file=out, flush=True)
            if show_entries:
                for index, entry in enumerate(entries, 1):
                    when = "-"
                    if entry.published_at is not None:
                        when = (entry.published_at.strftime("%Y-%m-%d") if entry.date_precision == "day" else
                                entry.published_at.astimezone(source_zone(source.config, source.region)).isoformat(sep=" ", timespec="seconds"))
                    title, url = " ".join(entry.title.split()), " ".join(entry.url.split())
                    print(f"  {index:02d}. {title} | {when} | {url}", file=out, flush=True)
    finally:
        await fetcher.aclose()
    return 1 if failures and failures == len(rows[:limit]) else 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m knowledge_plugin.probe", description=__doc__.split("\n\n")[0])
    parser.add_argument("--egress", choices=["direct", "api", "browser", "all"], default=None)
    parser.add_argument("--source", action="append", default=[], help="a source id (repeatable); overrides --egress")
    parser.add_argument("--limit", type=int, default=60)
    parser.add_argument("--show-entries", action="store_true", help="print each entry's title, publication time and URL on one line")
    args = parser.parse_args(argv)
    if not args.source and not args.egress:
        parser.error("name --egress or at least one --source")
    try:
        settings = Settings.from_env()
    except SettingsError as error:
        print(f"configuration error: {error}", file=sys.stderr)
        return 2
    return asyncio.run(probe(settings, egress=args.egress, source_ids=args.source, limit=max(1, args.limit),
                             show_entries=args.show_entries))


if __name__ == "__main__":
    sys.exit(main())
