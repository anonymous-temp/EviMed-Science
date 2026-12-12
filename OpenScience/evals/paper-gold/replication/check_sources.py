#!/usr/bin/env python3
"""Record what Crossref says has updated each corpus publication (retraction, correction, new version), once, as data.

    python3 -I check_sources.py            # network: one Crossref request per DOI; writes source-checks.json

The query is Crossref's own `filter=updates:<doi>` (notices that name the DOI in `update-to`); its correctness was probed on a
known retraction (10.1080/14740338.2024.2416243, notice 10.1080/14740338.2025.2542063) before it was trusted. No contact
header is sent. The corpus builder reads the recorded result; nothing re-queries at scoring time, so a later retraction is
a new check run and a new corpus digest, never a silent change. `none-found` is what Crossref held that day, not a proof
that no notice exists elsewhere.
"""
from __future__ import annotations

import hashlib
import json
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
DOIS = ('10.3389/fphar.2025.1682276', '10.3390/medsci13040327', '10.3390/ph19081181', '10.1007/s00210-026-05748-1', '10.1080/14740338.2024.2416243',
        '10.1016/j.cct.2006.04.004', '10.1001/jama.1994.03510330076038', '10.1002/(sici)1097-0258(19990215)18:3<321::aid-sim28>3.0.co;2-p',
        '10.1093/biomet/6.1.1', '10.1056/NEJM198907203210301', '10.1111/j.2517-6161.1995.tb02031.x', '10.1080/01621459.1967.10482947',
        '10.1136/bmj.291.6496.630')
UPDATE_STATUS = {'retraction': 'retracted', 'withdrawal': 'retracted', 'removal': 'retracted', 'correction': 'corrected', 'erratum': 'corrected',
                 'corrigendum': 'corrected', 'expression_of_concern': 'expression-of-concern', 'new_version': 'new-version'}


def check(doi: str) -> dict:
    url = 'https://api.crossref.org/works?' + urllib.parse.urlencode({'filter': f'updates:{doi}', 'rows': 20})
    request = urllib.request.Request(url, headers={'User-Agent': 'evidence-replication-check/1.0'})
    with urllib.request.urlopen(request, timeout=60) as response:
        body = response.read()
    items = json.loads(body)['message']['items']
    notices = [{'doi': item['DOI'], 'type': update['type']} for item in items for update in item.get('update-to', []) if update.get('DOI', '').lower() == doi.lower()]
    ranked = [UPDATE_STATUS.get(n['type'], 'updated') for n in notices]
    status = next((s for s in ('retracted', 'expression-of-concern', 'corrected', 'new-version', 'updated') if s in ranked), 'none-found')
    return {'status': status, 'notices': notices, 'checkedAt': datetime.now(timezone.utc).strftime('%Y-%m-%d'), 'via': 'crossref works filter=updates',
            'responseSha256': hashlib.sha256(body).hexdigest()}


def main() -> int:
    path = HERE / 'source-checks.json'
    record = json.loads(path.read_text()) if path.exists() else {'schema': 'paper-replication-source-checks/1', 'checks': {}}
    failures = 0
    for doi in DOIS:
        try:
            record['checks'][doi] = check(doi)
        except (OSError, ValueError, KeyError) as error:
            failures += 1
            print(json.dumps({'doi': doi, 'error': type(error).__name__}), file=sys.stderr)
    path.write_text(json.dumps(record, indent=1, sort_keys=True) + '\n')
    print(json.dumps({doi: c['status'] for doi, c in record['checks'].items()}, indent=1))
    return 1 if failures else 0


if __name__ == '__main__':
    sys.exit(main())
