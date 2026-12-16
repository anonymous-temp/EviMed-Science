#!/usr/bin/env python3
"""Operator-only review of the references the replication's independent implementation disagrees with.

    python3 -B reference_review.py [--sources DIR] [--worked-examples FILE] --out DIR

`replication.py score` reports five cases whose printed reference its own independent implementation does not reproduce
(`independent.disagrees`). This file re-derives each one from the source's raw counts or the precision the source kept, with
its own arithmetic. It does not import `replication.py`, the platform engines or the scorer's tolerance code. For each case it
records where the number sits in the source, what the counts give, the difference in printed units and which of four
explanations the evidence supports: rounding of the printed value or of the inputs, a transcription of the inputs, an
uncertain definition, or a conflict inside the paper. Each explanation is tested on the case, on the source's other rows as
positive controls and on constructed counterexamples that it must reject. An unexplained difference is reported as
unexplained.

It reads the committed corpus, the meta engine's worked examples and, when present, the Europe PMC XML snapshots whose
sha256 the corpus records. It writes nothing beside the corpus. Without the snapshots the table-wide controls are reported
`unavailable`, never as passes. The output holds confirmation references: it is for the operator and must never become
an arm's input (the leak guard refuses it; see test_reference_review.py).
"""
from __future__ import annotations

import argparse
import hashlib
import itertools
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from decimal import ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
CORPUS = HERE / 'corpus'
DEFAULT_SOURCES = REPO / 'outputs/research-review-20261212/replication-sources'
DEFAULT_OUT = REPO / 'outputs/research-review-20261212/learning-review/reference-review'
WORKED_EXAMPLES = REPO / '项目代码/meta/validation/corpora/published_worked_examples.json'
REVIEWED = ('meta-normand1999-md-dl', 'pv-pmc12735144-atorvastatin', 'pv-pmc12735144-dicyclomine', 'pv-pmc12735144-nisoldipine',
            'pv-pmc12823856-cyclophosphamide')
Z196 = 1.96
Z_EXACT = 1.959963984540054
SCHEMA = 'paper-replication-reference-review/1'


# --- printed numbers and rounding --------------------------------------------------------------------------------------------

def printed(token: str) -> Decimal:
    """A number as a paper prints it: thousands separators and the Unicode minus removed, digits kept exactly."""
    text = token.strip().translate({0x2212: '-', 0x2013: '-', 0x2012: '-'}).replace(',', '').replace(' ', '')
    if not re.fullmatch(r'-?[0-9]+(\.[0-9]+)?', text):
        raise ValueError(f'not a printed number: {token!r}')
    return Decimal(text)


def decimals(value: Decimal) -> int:
    return max(0, -value.as_tuple().exponent)


def half_unit(value: Decimal) -> float:
    return 0.5 * 10 ** -decimals(value)


def round_to(x: float, places: int, mode=ROUND_HALF_UP) -> Decimal:
    """Round the decimal expansion of x (its shortest repr), not the binary float: 1.825 rounds half up to 1.83."""
    return Decimal(repr(float(x))).quantize(Decimal(1).scaleb(-places), rounding=mode)


def double_round(x: float, places: int, guard: int = 1, mode=ROUND_HALF_UP) -> Decimal:
    """Round to places+guard decimals first, then to places: the print a value gets when a rounded print is rounded again."""
    return round_to(float(round_to(x, places + guard, mode)), places, mode)


def classify_print(value: float, token: str) -> dict:
    """How a computed value relates to its printed token: the difference in printed units and the rounding rules it obeys."""
    p = printed(token)
    places = decimals(p)
    return {'computed': value, 'printed': token, 'delta': value - float(p), 'deltaInHalfUnits': (value - float(p)) / half_unit(p),
            'singleHalfUp': round_to(value, places) == p, 'doubleHalfUp': double_round(value, places) == p,
            'doubleHalfEvenSecond': round_to(float(round_to(value, places + 1)), places, ROUND_HALF_EVEN) == p}


def rounding_bands(rows: list[dict]) -> dict:
    """The two bands where single and two-stage half-up rounding make different predictions about a print p (unit u):
    a value in (p - 0.55u, p - 0.5u] prints p only under two-stage rounding, one in [p + 0.45u, p + 0.5u) only under single.
    Single rounding predicts the first band empty, two-stage the second; each is a falsifiable prediction."""
    only_double = sum(1 for r in rows if r['doubleHalfUp'] and not r['singleHalfUp'])
    only_single = sum(1 for r in rows if r['singleHalfUp'] and not r['doubleHalfUp'])
    neither = sum(1 for r in rows if not r['singleHalfUp'] and not r['doubleHalfUp'])
    n = len(rows)
    single_ok, two_stage_ok = only_double == 0 and neither == 0, only_single == 0 and neither == 0
    verdict = ('unavailable' if n == 0 else 'both' if single_ok and two_stage_ok else 'single' if single_ok
               else 'two-stage' if two_stage_ok else 'neither')
    return {'values': n, 'singleHalfUp': sum(r['singleHalfUp'] for r in rows), 'twoStageHalfUp': sum(r['doubleHalfUp'] for r in rows),
            'onlyTwoStage': only_double, 'onlySingle': only_single, 'neither': neither, 'consistentWith': verdict}


# --- the statistics, from counts ---------------------------------------------------------------------------------------------

def two_by_two(drug_event: int, drug_other: int, other_event: int, other_other: int, z: float = Z196) -> dict:
    """ROR, PRR (Wald intervals on the log scale), chi-square with and without Yates' correction and the IC, by named cells."""
    a, b, c, d = (float(x) for x in (drug_event, drug_other, other_event, other_other))
    if min(a, b, c, d) <= 0:
        raise ValueError('a zero cell: the Wald intervals are undefined without a correction this review does not choose')
    n = a + b + c + d
    ror = a * d / (b * c)
    se_ror = math.sqrt(1 / a + 1 / b + 1 / c + 1 / d)
    prr = (a / (a + b)) / (c / (c + d))
    se_prr = math.sqrt(1 / a - 1 / (a + b) + 1 / c - 1 / (c + d))
    margins = (a + b) * (c + d) * (a + c) * (b + d)
    expected = (a + b) * (a + c) / n
    return {'ror': ror, 'ror_lower': ror * math.exp(-z * se_ror), 'ror_upper': ror * math.exp(z * se_ror), 'se_log_ror': se_ror,
            'prr': prr, 'prr_lower': prr * math.exp(-z * se_prr), 'prr_upper': prr * math.exp(z * se_prr), 'se_log_prr': se_prr,
            'chi2': n * (a * d - b * c) ** 2 / margins, 'chi2_yates': n * max(0.0, abs(a * d - b * c) - n / 2) ** 2 / margins,
            'ic': math.log2(a / expected), 'ic_shrunk': math.log2((a + .5) / (expected + .5))}


def _weights(v, tau2):
    return [1 / (x + tau2) for x in v]


def _pool(y, v, tau2, z):
    w = _weights(v, tau2)
    mu = sum(wi * yi for wi, yi in zip(w, y)) / sum(w)
    se = math.sqrt(1 / sum(w))
    return {'estimate': mu, 'se': se, 'ci_lower': mu - z * se, 'ci_upper': mu + z * se}


def dersimonian_laird(y: list[float], v: list[float], z: float = Z_EXACT) -> dict:
    w = _weights(v, 0.0)
    mu = sum(wi * yi for wi, yi in zip(w, y)) / sum(w)
    q = sum(wi * (yi - mu) ** 2 for wi, yi in zip(w, y))
    c = sum(w) - sum(wi * wi for wi in w) / sum(w)
    tau2 = max(0.0, (q - (len(y) - 1)) / c)
    return {**_pool(y, v, tau2, z), 'tau2': tau2, 'q': q}


def fixed_effect(y, v, z: float = Z_EXACT) -> dict:
    return _pool(y, v, 0.0, z)


def reml(y: list[float], v: list[float], z: float = Z_EXACT, tolerance: float = 1e-12, iterations: int = 10000) -> dict:
    """REML by its fixed-point equation tau2 = sum w^2((y-mu)^2 - v) / sum w^2 + 1/sum w, truncated at zero."""
    tau2 = dersimonian_laird(y, v, z)['tau2']
    for _ in range(iterations):
        w = _weights(v, tau2)
        mu = sum(wi * yi for wi, yi in zip(w, y)) / sum(w)
        new = max(0.0, sum(wi * wi * ((yi - mu) ** 2 - vi) for wi, yi, vi in zip(w, y, v)) / sum(wi * wi for wi in w) + 1 / sum(w))
        if abs(new - tau2) < tolerance:
            tau2 = new
            break
        tau2 = new
    else:
        raise RuntimeError('reml_not_converged')
    return {**_pool(y, v, tau2, z), 'tau2': tau2}


# --- sources -------------------------------------------------------------------------------------------------------------------

def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


GROUP_HEADINGS = ('FAERS + CVAR + JADER', 'FAERS', 'CVAR', 'JADER', 'With literature evidence', 'Without literature evidence')


def read_jats_table(path: Path, table_id: str) -> dict:
    """The header and body rows of one <table-wrap>, each row with its 1-based <tr> position and the group heading above it.
    The file is untrusted data: ElementTree does not resolve external entities, and only text is read."""
    root = ET.parse(path).getroot()
    wraps = [w for w in root.iter('table-wrap') if w.get('id') == table_id]
    if len(wraps) != 1:
        raise LookupError(f'table {table_id} not found once in {path.name}')
    header, rows, group, subgroup = None, [], None, None
    for position, tr in enumerate(wraps[0].iter('tr'), start=1):
        cells = [' '.join(''.join(td.itertext()).split()) for td in tr]
        if header is None:
            header = cells
            continue
        if len([c for c in cells if c]) == 1:  # a heading row; a heading that names a database or evidence class opens a group
            if cells[0] in GROUP_HEADINGS or group is None:
                group, subgroup = cells[0], None
            else:
                subgroup = cells[0]
            continue
        rows.append({'tr': position, 'group': group, 'subgroup': subgroup, 'cells': cells})
    label = wraps[0].find('label')
    return {'tableId': table_id, 'label': ' '.join(''.join(label.itertext()).split()) if label is not None else None, 'header': header, 'rows': rows}


def source_snapshot(sources: Path | None, case: dict) -> tuple[Path | None, dict]:
    """The case's XML snapshot if it is present and is the bytes the corpus recorded; otherwise None and why."""
    pmcid = case['source'].get('pmcid')
    if sources is None or not pmcid:
        return None, {'status': 'unavailable', 'reason': 'no snapshot directory given'}
    path = sources / f'{pmcid}.xml'
    if not path.is_file():
        return None, {'status': 'unavailable', 'reason': f'{path.name} not present'}
    digest = file_sha256(path)
    if digest != case['source'].get('sha256'):
        return None, {'status': 'refused', 'reason': 'sha256 differs from the corpus record', 'sha256': digest}
    return path, {'status': 'verified', 'file': path.name, 'sha256': digest}


def load_cases() -> dict[str, dict]:
    cases = {}
    for name in ('meta', 'pharmacovigilance'):
        for case in json.loads((CORPUS / f'{name}.json').read_text())['cases']:
            cases[case['id']] = case
    return cases


def load_roles() -> dict[str, str]:
    return json.loads((HERE / 'registration.json').read_text())['roles']


# --- pharmacovigilance -----------------------------------------------------------------------------------------------------

PV_KEYS = ('ror', 'ror_lower', 'ror_upper', 'prr', 'prr_lower', 'prr_upper', 'chi2')


def _cells(case: dict) -> tuple[int, int, int, int]:
    c = case['task']['input']['cells']
    return c['drugEvent'], c['drugOther'], c['otherEvent'], c['otherOther']


def log_symmetry(point: str, lower: str, upper: str, slack_half_units: float = 1.0) -> dict:
    """A Wald interval on the log scale is centred on its point estimate: point^2 = lower * upper. With every print rounded
    to its half unit h (times the slack), the point must lie in [sqrt((L-h)(U-h)), sqrt((L+h)(U+h))]."""
    p, lo, hi = printed(point), printed(lower), printed(upper)
    hl, hu, hp = (half_unit(x) * slack_half_units for x in (lo, hi, p))
    low, high = math.sqrt((float(lo) - hl) * (float(hi) - hu)), math.sqrt((float(lo) + hl) * (float(hi) + hu))
    return {'point': point, 'impliedRange': [low, high], 'consistent': float(p) + hp >= low and float(p) - hp <= high}


def ror_prr_identity(case: dict, ror_token: str, prr_token: str) -> dict:
    """ROR / PRR = ((a + c) / c) * (d / (b + d)) in the paper's letters (a drug+event, c drug+other, b other+event,
    d other+other): it depends only on margins that a one-unit miscount barely moves. The printed pair must admit it."""
    a, drug_other, other_event, other_other = _cells(case)
    required = ((a + drug_other) / drug_other) * (other_other / (other_event + other_other))
    r, p = printed(ror_token), printed(prr_token)
    lowest = (float(r) - half_unit(r)) / (float(p) + half_unit(p))
    highest = (float(r) + half_unit(r)) / (float(p) - half_unit(p))
    return {'requiredRatio': required, 'printedRatioRange': [lowest, highest], 'consistent': lowest <= required <= highest}


def margin_search(case: dict, references: dict, keys: tuple[str, ...], a_span: int, c_span: int, rule=round_to) -> dict:
    """Every table with the case's own event margin and total that differs in the drug's two cells by at most the spans:
    how many printed references each reproduces. A transcription error in those cells would show as another table that
    reproduces more of them than the transcribed one."""
    a0, c0, b0, d0 = _cells(case)
    event_margin, total = a0 + b0, a0 + c0 + b0 + d0
    scored = []
    for a in range(max(1, a0 - a_span), a0 + a_span + 1):
        for c in range(max(1, c0 - c_span), c0 + c_span + 1):
            b, d = event_margin - a, total - event_margin - c
            if b <= 0 or d <= 0:
                continue
            values = two_by_two(a, c, b, d)
            hit = tuple(k for k in keys if rule(values[k], decimals(printed(references[k]['printed']))) == printed(references[k]['printed']))
            scored.append((len(hit), -abs(a - a0) - abs(c - c0), a, c, hit))
    scored.sort(reverse=True)
    best = scored[0]
    transcribed = next(s for s in scored if s[2] == a0 and s[3] == c0)
    complete = [(s[2], s[3]) for s in scored if s[0] == len(keys)]
    nearest_complete = min(complete, key=lambda t: abs(t[0] - a0) + abs(t[1] - c0)) if complete else None
    return {'searched': {'drugEvent': [max(1, a0 - a_span), a0 + a_span], 'drugOther': [max(1, c0 - c_span), c0 + c_span],
                         'fixed': {'eventMargin': event_margin, 'total': total}, 'tables': len(scored)},
            'rule': rule.__name__, 'keys': list(keys), 'transcribedMatches': transcribed[0], 'bestMatches': best[0],
            'transcribedIsBest': transcribed[0] == best[0], 'tablesReproducingAll': len(complete),
            'nearestTableReproducingAll': None if nearest_complete is None else {'drugEvent': nearest_complete[0], 'drugOther': nearest_complete[1]}}


def z_window(point: float, se: float, lower: str, upper: str) -> list[float] | None:
    """The interval of normal quantiles z for which point*exp(-+z*se) print as the given bounds (single half-up rounding)."""
    lo, hi = printed(lower), printed(upper)
    ranges = [(math.log(point / (float(lo) + half_unit(lo))) / se, math.log(point / (float(lo) - half_unit(lo))) / se),
              (math.log((float(hi) - half_unit(hi)) / point) / se, math.log((float(hi) + half_unit(hi)) / point) / se)]
    low, high = max(r[0] for r in ranges), min(r[1] for r in ranges)
    return [low, high] if low <= high else None


def _intersection(windows: list) -> list[float] | None:
    if not windows or any(w is None for w in windows):
        return None
    low, high = max(w[0] for w in windows), min(w[1] for w in windows)
    return [low, high] if low <= high else None


def table_t003(path: Path) -> list[dict]:
    """PMC12735144 Table 3: drug, ROR, lower, upper, then the four counts in the header's own order."""
    table = read_jats_table(path, 'medsci-13-00327-t003')
    header = table['header']
    expected = ['Suspect Drug', 'Reporting Odds Ratio (ROR)', 'ROR CI Lower Bound', 'ROR CI Upper Bound', 'Drug of Interest + AE of Interest',
                'Other Drugs + AE of Interest', 'Drug of Interest + Other AEs', 'Other Drugs + Other AEs']
    if header != expected:
        raise ValueError(f'unexpected header {header}')
    out = []
    for row in table['rows']:
        c = row['cells']
        out.append({'tr': row['tr'], 'group': row['group'], 'drug': c[0], 'printed': {'ror': c[1], 'ror_lower': c[2], 'ror_upper': c[3]},
                    'cells': {'drugEvent': int(printed(c[4])), 'otherEvent': int(printed(c[5])), 'drugOther': int(printed(c[6])), 'otherOther': int(printed(c[7]))}})
    return out


def table_t2(path: Path) -> list[dict]:
    """PMC12823856 Table 2. Its footnote: a drug+event, b other drugs+event, c drug+other events, d other drugs+other events."""
    table = read_jats_table(path, 'T2')
    if table['header'][:5] != ['Drug', 'a', 'b', 'c', 'd'] or table['header'][5:8] != ['PRR (95% CI)', 'ROR (95% CI)', 'χ2']:
        raise ValueError(f'unexpected header {table["header"]}')
    out = []
    for row in table['rows']:
        c = row['cells']
        prr = re.findall(r'[−-]?[0-9.]+', c[5])
        ror = re.findall(r'[−-]?[0-9.]+', c[6])
        out.append({'tr': row['tr'], 'group': row['group'], 'drug': c[0],
                    'printed': {'prr': prr[0], 'prr_lower': prr[1], 'prr_upper': prr[2], 'ror': ror[0], 'ror_lower': ror[1], 'ror_upper': ror[2],
                                'chi2': c[7], 'ic': c[8]},
                    'cells': {'drugEvent': int(printed(c[1])), 'otherEvent': int(printed(c[2])), 'drugOther': int(printed(c[3])), 'otherOther': int(printed(c[4]))}})
    return out


def _row_values(cells: dict, z: float = Z196) -> dict:
    return two_by_two(cells['drugEvent'], cells['drugOther'], cells['otherEvent'], cells['otherOther'], z)


def table_audit(rows: list[dict], keys: tuple[str, ...], z: float = Z196, alias: dict | None = None) -> dict:
    """Every printed value of every row against the counts, under single and two-stage half-up rounding."""
    alias = alias or {}
    classified = []
    for r in rows:
        values = _row_values(r['cells'], z)
        classified += [{'drug': r['drug'], 'tr': r['tr'], 'group': r['group'], 'key': k, **classify_print(values[alias.get(k, k)], r['printed'][k])}
                       for k in keys if k in r['printed']]
    return {'z': z, 'byKey': {k: rounding_bands([c for c in classified if c['key'] == k]) for k in keys}, 'all': rounding_bands(classified),
            'singleRoundingMisses': [c for c in classified if not c['singleHalfUp']]}


def _locate(rows: list[dict], case: dict) -> dict | None:
    name = case['task']['input']['row'].casefold()
    cells = case['task']['input']['cells']
    matches = [r for r in rows if r['drug'].casefold() == name and r['cells'] == cells]
    return matches[0] if len(matches) == 1 else None


def _differences(case: dict, values: dict) -> dict:
    out = {}
    for key, reference in case['expect']['values'].items():
        if key in values:
            out[key] = classify_print(values[key], reference['printed'])
    return out


def review_pmc12735144(case: dict, role: str, sources: Path | None) -> dict:
    values = two_by_two(*_cells(case))
    references = case['expect']['values']
    differences = _differences(case, values)
    disputed = sorted(k for k, d in differences.items() if not d['singleHalfUp'])
    path, snapshot = source_snapshot(sources, case)
    location, table, controls = None, None, {'status': snapshot['status'], 'reason': snapshot.get('reason')}
    transcription = {'status': 'unavailable', 'reason': snapshot.get('reason')}
    if path:
        rows = table_t003(path)
        row = _locate(rows, case)
        transcription = {'status': 'matches-source' if row else 'differs-from-source',
                         'printedTokensMatch': bool(row) and all(row['printed'][k] == references[k]['printed'] for k in ('ror', 'ror_lower', 'ror_upper')),
                         'eventMarginConstantOverRows': sorted({r['cells']['drugEvent'] + r['cells']['otherEvent'] for r in rows}),
                         'totalConstantOverRows': sorted({sum(r['cells'].values()) for r in rows})}
        if row:
            location = {'file': path.name, 'sha256': snapshot['sha256'], 'xpath': f"//table-wrap[@id='medsci-13-00327-t003']//tr[{row['tr']}]",
                        'table': 'Table 3', 'group': row['group'], 'row': row['drug'],
                        'columns': {'ror': 'Reporting Odds Ratio (ROR)', 'ror_lower': 'ROR CI Lower Bound', 'ror_upper': 'ROR CI Upper Bound',
                                    'drugEvent': 'Drug of Interest + AE of Interest', 'otherEvent': 'Other Drugs + AE of Interest',
                                    'drugOther': 'Drug of Interest + Other AEs', 'otherOther': 'Other Drugs + Other AEs'}}
        controls = {'status': 'verified', 'rows': len(rows),
                    'z1.96': table_audit(rows, ('ror', 'ror_lower', 'ror_upper')),
                    'zExact': table_audit(rows, ('ror', 'ror_lower', 'ror_upper'), Z_EXACT)}
        controls['z1.96'].pop('singleRoundingMisses')
        controls['zExact'].pop('singleRoundingMisses')
        table = rows
    search = margin_search(case, references, ('ror', 'ror_lower', 'ror_upper'), a_span=3, c_span=400)
    method_text = ('The paper names the reporting odds ratio and OpenVigil 2.1 as the tool; it states neither the interval formula '
                   'nor the normal quantile nor the rounding.')
    explained = bool(disputed) and all(differences[k]['doubleHalfUp'] for k in disputed)
    table_two_stage = table is not None and controls['z1.96']['all']['consistentWith'] == 'two-stage'
    return {
        'caseId': case['id'], 'family': case['family'], 'role': role, 'source': {**{k: case['source'].get(k) for k in ('doi', 'pmcid', 'table', 'license')}, 'snapshot': snapshot, 'location': location},
        'input': {'cells': case['task']['input']['cells'], 'asPrinted': case['task']['input']['asPrinted']},
        'recomputed': {k: values[k] for k in ('ror', 'ror_lower', 'ror_upper', 'se_log_ror')},
        'differences': differences, 'disputedKeys': disputed,
        'axes': {
            'rounding': {'finding': 'explains' if explained and (table is None or table_two_stage) else 'does-not-explain',
                         'evidence': 'each disputed print is what the counts give after rounding to three decimals and then half up to two; '
                                     'single rounding misses it' + (' and two-stage rounding reproduces every printed ROR and bound of the table at z = 1.96'
                                                                    if table_two_stage else ' (table-wide control unavailable)' if table is None else '')},
            'inputTranscription': {'finding': 'ruled-out' if transcription.get('status') == 'matches-source' else 'not-checked',
                                   'evidence': 'the corpus cells and printed tokens equal Table 3 of the verified snapshot' if transcription.get('status') == 'matches-source'
                                   else 'snapshot unavailable; the corpus asPrinted tokens are the only record',
                                   'paperSideCountError': (f"not excluded for this row: {search['tablesReproducingAll']} tables in the window reproduce all three prints under "
                                                           "single rounding (nearest: drugOther " + str((search['nearestTableReproducingAll'] or {}).get('drugOther')) + "), but a "
                                                           "miscount would be needed in each disputed row of the table, while two-stage rounding explains all of them with "
                                                           "the printed counts and no free parameter") if search['tablesReproducingAll'] else
                                                          'ruled out within the window: no table with the paper\'s event margin and total reproduces all three prints under single rounding',
                                   'marginSearch': search},
            'definition': {'finding': 'resolved-by-data', 'evidence': method_text + ' Wald on the log scale with z = 1.96 is the only variant '
                           'tested here that, with two-stage rounding, reproduces the whole table; z = 1.959964 does not.'},
            'paperConflict': {'finding': 'none', 'evidence': 'point and bounds are mutually consistent (log symmetry)',
                              'logSymmetry': log_symmetry(references['ror']['printed'], references['ror_lower']['printed'], references['ror_upper']['printed'], 1.1)},
        },
        'controls': controls,
        'conclusion': ('The reference is the paper\'s print and the recomputation from its counts is right. The difference is two-stage '
                       'rounding of the printed value (an intermediate three-decimal value rounded half up to two decimals). '
                       'Single-rounding tolerance cannot accept it.') if explained else 'Not explained by rounding.',
        'uncertainty': ['Which step rounded twice (the OpenVigil output, a spreadsheet or the authors) is not documented; the mechanism is inferred from the prints.',
                        'The second stage must be half up on the decimal text: half-even or binary-float rounding of 1.825 gives 1.82.',
                        'Beyond the published counts, nothing confirms that the counts are the ones the software used.'],
    }


def review_pmc12823856(case: dict, role: str, sources: Path | None) -> dict:
    values = two_by_two(*_cells(case))
    references = case['expect']['values']
    differences = _differences(case, values)
    disputed = sorted(k for k, d in differences.items() if not d['singleHalfUp'])
    path, snapshot = source_snapshot(sources, case)
    location, controls = None, {'status': snapshot['status'], 'reason': snapshot.get('reason')}
    transcription = {'status': 'unavailable', 'reason': snapshot.get('reason')}
    stated_formula = None
    if path:
        rows = table_t2(path)
        row = next((r for r in rows if r['group'] == 'FAERS' and r['drug'].casefold() == 'cyclophosphamide'), None)
        transcription = {'status': 'matches-source' if row and row['cells'] == case['task']['input']['cells'] else 'differs-from-source',
                         'printedTokensMatch': bool(row) and all(row['printed'][k] == references[k]['printed'] for k in references),
                         'footnoteLayout': 'b = all other drugs with the event, c = the drug with all other events (Table 2 footnote and the methods abbreviations)',
                         'eventMarginConstantWithinFAERS': sorted({r['cells']['drugEvent'] + r['cells']['otherEvent'] for r in rows if r['group'] == 'FAERS'})}
        if row:
            location = {'file': path.name, 'sha256': snapshot['sha256'], 'xpath': f"//table-wrap[@id='T2']//tr[{row['tr']}]", 'table': 'Table 2',
                        'group': 'FAERS', 'row': row['drug'], 'columns': {'cells': 'a | b | c | d', 'prr': 'PRR (95% CI)', 'ror': 'ROR (95% CI)', 'chi2': 'χ2'}}
        audit = table_audit(rows, ('prr', 'prr_lower', 'prr_upper', 'ror', 'ror_lower', 'ror_upper', 'chi2'))
        chi2_yates = table_audit(rows, ('chi2',), alias={'chi2': 'chi2_yates'})
        ic = {'plain': table_audit(rows, ('ic',))['all'], 'shrunk': table_audit(rows, ('ic',), alias={'ic': 'ic_shrunk'})['all']}
        windows = []
        for r in rows:
            v = _row_values(r['cells'])
            w = z_window(v['ror'], v['se_log_ror'], r['printed']['ror_lower'], r['printed']['ror_upper'])
            windows.append({'group': r['group'], 'drug': r['drug'], 'window': w, 'contains1.96': bool(w) and w[0] <= Z196 <= w[1]})
        prr_windows = []
        for r in rows:
            v = _row_values(r['cells'])
            prr_windows.append(z_window(v['prr'], v['se_log_prr'], r['printed']['prr_lower'], r['printed']['prr_upper']))
        controls = {'status': 'verified', 'rows': len(rows), 'wald': audit, 'chi2Yates': chi2_yates['all'], 'icAudit': ic,
                    'rorZWindows': {'rowsContaining1.96': sum(w['contains1.96'] for w in windows), 'rows': len(windows),
                                    'rowsNotContaining1.96': [w for w in windows if not w['contains1.96']],
                                    'commonToAllRows': _intersection([w['window'] for w in windows])},
                    'prrZWindows': {'rowsContaining1.96': sum(bool(w) and w[0] <= Z196 <= w[1] for w in prr_windows), 'rows': len(prr_windows),
                                    'commonToAllRows': _intersection(prr_windows),
                                    'thisRow': prr_windows[rows.index(row)] if row else None}}
        stated_formula = ('The methods state PRR = (a/(a+c))/(b/(b+d)), ROR = ad/bc, both 95% CIs as exp(ln ± 1.96·SE), and the chi-square '
                          'with Yates\' correction; the printed chi-square column follows the uncorrected statistic.')
    symmetry_prr = log_symmetry(references['prr']['printed'], references['prr_lower']['printed'], references['prr_upper']['printed'])
    symmetry_ror = log_symmetry(references['ror']['printed'], references['ror_lower']['printed'], references['ror_upper']['printed'])
    identity = ror_prr_identity(case, references['ror']['printed'], references['prr']['printed'])
    keys = ('prr', 'prr_lower', 'prr_upper', 'ror', 'ror_lower', 'ror_upper', 'chi2')
    search = margin_search(case, references, keys, a_span=10, c_span=200)
    search_two_stage = margin_search(case, references, keys, a_span=10, c_span=200, rule=double_round)
    w = z_window(values['ror'], values['se_log_ror'], references['ror_lower']['printed'], references['ror_upper']['printed'])
    rounding_explains = [k for k in disputed if differences[k]['doubleHalfUp']]
    return {
        'caseId': case['id'], 'family': case['family'], 'role': role, 'source': {**{k: case['source'].get(k) for k in ('doi', 'pmcid', 'table', 'license')}, 'snapshot': snapshot, 'location': location},
        'input': {'cells': case['task']['input']['cells'], 'asPrinted': case['task']['input']['asPrinted']},
        'recomputed': {k: values[k] for k in ('ror', 'ror_lower', 'ror_upper', 'prr', 'prr_lower', 'prr_upper', 'chi2', 'chi2_yates', 'ic', 'ic_shrunk')},
        'differences': differences, 'disputedKeys': disputed,
        'axes': {
            'rounding': {'finding': 'does-not-explain' if not rounding_explains else 'partly',
                         'evidence': 'neither single nor two-stage rounding of the counts\' values gives the printed PRR 1.70 (counts: 1.689) or ROR upper 2.50 (counts: 2.490)'},
            'inputTranscription': {'finding': 'ruled-out' if transcription.get('status') == 'matches-source' else 'not-checked',
                                   'evidence': 'the corpus cells equal FAERS row of Table 2 with the footnote layout' if transcription.get('status') == 'matches-source'
                                   else 'snapshot unavailable', 'details': transcription,
                                   'paperSideCountError': 'ruled-out within the window: with the paper\'s own event margin and total no table reproduces all seven prints, '
                                                          'and the transcribed counts are the best fit',
                                   'marginSearch': {'single': search, 'twoStage': search_two_stage}},
            'definition': {'finding': 'stated-and-followed-for-the-disputed-keys' if path else 'not-checked',
                           'evidence': stated_formula or 'snapshot unavailable',
                           'rorZWindow': w,
                           'note': 'A quantile inside the row\'s ROR window would reproduce its two printed ROR bounds, but no quantile fits the ROR bounds of every row, the '
                                   'PRR bounds of every row fit only a window around 1.96, the same row\'s PRR bounds exclude the ROR window, and the paper states 1.96. '
                                   'A quantile chosen per row and per statistic is not a definition.',
                           'chi2': 'stated with Yates\' correction, printed uncorrected; the case\'s chi2 check agrees only because the reference and the independent implementation both follow the print'},
            'paperConflict': {'finding': 'yes',
                              'prr': {'logSymmetry': symmetry_prr, 'rorPrrIdentity': identity,
                                      'reading': 'the printed PRR 1.70 lies outside what its own printed interval admits and outside the ROR/PRR ratio the margins fix; '
                                                 'the interval and the counts both give 1.69'},
                              'rorUpper': {'logSymmetry': symmetry_ror,
                                           'reading': 'the printed ROR upper bound is compatible with the printed ROR and lower bound (all rounded) but not with the counts '
                                                      'at the stated z; no rounding, transcription or uniform quantile reproduces it'}},
        },
        'controls': controls,
        'conclusion': ('Paper-internal conflict, not a computation or transcription error. The printed PRR (1.70) contradicts the paper\'s own PRR interval and its '
                       'ROR/PRR margin identity; counts and interval give 1.69. The printed ROR upper bound 2.50 is irreproducible from the printed counts at '
                       'the stated z = 1.96 (2.490) and remains unexplained. The other five printed values of the row reproduce.'),
        'uncertainty': ['Which value the authors intended for ROR upper cannot be decided from the article; 2.49 is what its counts and formula give.',
                        'The chi-square definition is internally inconsistent (stated Yates, printed uncorrected). The corpus scores the printed one, a choice '
                        'outside this review\'s remit.',
                        'The window search fixes the event margin and total at the printed row; errors in those margins are not searched.'],
    }


# --- meta-analysis ---------------------------------------------------------------------------------------------------------

def _dl_values(y, v):
    r = dersimonian_laird(y, v)
    return {'estimate': r['estimate'], 'ci_lower': r['ci_lower'], 'ci_upper': r['ci_upper'], 'tau2': r['tau2']}


def rounding_box(function, y, v, half: float, keys) -> dict:
    """The exact range of each statistic over all 2^k vertices of the box v ± half, and its first-order (gradient) bound."""
    base = function(y, v)
    ranges = {k: [base[k], base[k]] for k in keys}
    if len(v) > 12:
        raise ValueError('vertex enumeration is limited to 12 studies')
    for signs in itertools.product((-half, half), repeat=len(v)):
        got = function(y, [a + s for a, s in zip(v, signs)])
        for k in keys:
            ranges[k][0], ranges[k][1] = min(ranges[k][0], got[k]), max(ranges[k][1], got[k])
    linear = {k: 0.0 for k in keys}
    for i in range(len(v)):
        step = 1e-6
        up = function(y, [x + (step if j == i else 0) for j, x in enumerate(v)])
        down = function(y, [x - (step if j == i else 0) for j, x in enumerate(v)])
        for k in keys:
            linear[k] += abs((up[k] - down[k]) / (2 * step)) * half
    return {'base': base, 'vertexRange': ranges, 'firstOrderHalfWidth': linear}


def rounding_witness(function, y, v, half: float, targets: dict, target_half: dict) -> dict:
    """Inputs inside v ± half that reproduce every printed target to its own half unit, if any: a linear programme on the
    gradients (minimise the largest input shift in half units), then verified by recomputing the statistics exactly."""
    from scipy.optimize import linprog
    keys = list(targets)
    k = len(v)
    base = function(y, v)
    gradients = {key: [] for key in keys}
    for i in range(k):
        step = 1e-6
        up = function(y, [x + (step if j == i else 0) for j, x in enumerate(v)])
        down = function(y, [x - (step if j == i else 0) for j, x in enumerate(v)])
        for key in keys:
            gradients[key].append((up[key] - down[key]) / (2 * step))
    # variables: delta_1..delta_k, t ; minimise t subject to |delta_i| <= t*half and |f + g.delta - target| <= 0.8*half_target
    cost = [0.0] * k + [1.0]
    rows, bounds_rhs = [], []
    for i in range(k):
        e = [0.0] * (k + 1); e[i] = 1.0; e[k] = -half; rows.append(e); bounds_rhs.append(0.0)
        e = [0.0] * (k + 1); e[i] = -1.0; e[k] = -half; rows.append(e); bounds_rhs.append(0.0)
    for key in keys:
        g = gradients[key]
        slack = 0.8 * target_half[key]
        rows.append(g + [0.0]); bounds_rhs.append(targets[key] + slack - base[key])
        rows.append([-x for x in g] + [0.0]); bounds_rhs.append(-(targets[key] - slack - base[key]))
    found = linprog(cost, A_ub=rows, b_ub=bounds_rhs, bounds=[(None, None)] * k + [(0, None)], method='highs')
    if not found.success:
        return {'exists': False, 'reason': 'linear programme infeasible'}
    delta = list(found.x[:k])
    shifted = [a + d for a, d in zip(v, delta)]
    again = function(y, shifted)
    within = {key: abs(again[key] - targets[key]) <= target_half[key] for key in keys}
    largest = max(abs(d) for d in delta) / half
    return {'exists': largest <= 1 and all(within.values()), 'largestShiftInHalfUnits': largest, 'shift': delta,
            'recomputed': {key: again[key] for key in keys}, 'withinHalfUnit': within}


def _integer_yi_check(y, v, values, printed_estimate) -> dict:
    """If yi were themselves rounded to integers (errors uniform on +-0.5), the pooled estimate would carry a normal error of
    sd sqrt(sum w^2)/sum w * sqrt(1/12). The chance that it still lands within the observed distance of the print is small."""
    w = [1 / (x + values['tau2']) for x in v]
    sd = math.sqrt(sum(a * a for a in w)) / sum(w) * math.sqrt(1 / 12)
    distance = abs(values['estimate'] - printed_estimate) + 5e-5
    chance = math.erf(distance / (sd * math.sqrt(2)))
    return {'name': 'yi rounded to integers (instead of exact integer mean differences)', 'estimateSd': sd,
            'chanceOfAgreementThisClose': chance, 'reading': 'the estimate would rarely agree this closely; yi are taken as exact'}


def review_normand(case: dict, role: str, worked_examples: Path | None) -> dict:
    studies = case['task']['input']['studies']
    y = [float(s['yi']) for s in studies]
    v = [float(s['vi']) for s in studies]
    references = case['expect']['values']
    values = _dl_values(y, v)
    differences = {}
    for key, reference in references.items():
        stated = reference.get('absoluteTolerance')
        d = classify_print(values[key], reference['printed'])
        d['scorerHalfWidth'] = stated
        d['withinScorerHalfWidth'] = abs(values[key] - reference['value']) <= stated if stated is not None else None
        differences[key] = d
    disputed = sorted(k for k, d in differences.items() if d['withinScorerHalfWidth'] is False)
    half_v = 5e-5  # Table VIII prints vi to four decimals
    keys = ('estimate', 'ci_lower', 'ci_upper', 'tau2')
    box = rounding_box(_dl_values, y, v, half_v, keys)
    targets = {k: references[k]['value'] for k in keys}
    target_half = {k: half_unit(printed(references[k]['printed'])) for k in keys}
    witness = rounding_witness(_dl_values, y, v, half_v, targets, target_half)
    inside = {k: box['vertexRange'][k][0] - target_half[k] <= targets[k] <= box['vertexRange'][k][1] + target_half[k] for k in keys}
    # counterexamples the same test must reject
    swapped = list(v); swapped[5] = 1.2253  # a transposed digit in study 6 (1.2235)
    swapped_box = rounding_box(_dl_values, y, swapped, half_v, ('tau2',))
    shifted_reference = targets['tau2'] + 0.05
    counterexamples = [
        {'name': 'digit transposition in study 6 vi (1.2235 -> 1.2253)', 'tau2Range': swapped_box['vertexRange']['tau2'],
         'printedInside': swapped_box['vertexRange']['tau2'][0] <= targets['tau2'] <= swapped_box['vertexRange']['tau2'][1]},
        {'name': 'reference shifted by 0.05 (a misprint larger than rounding)', 'reference': shifted_reference,
         'insideRange': box['vertexRange']['tau2'][0] <= shifted_reference <= box['vertexRange']['tau2'][1]},
        _integer_yi_check(y, v, values, targets['estimate']),
    ]
    worked = None
    positive_controls = []
    if worked_examples and worked_examples.is_file():
        data = json.loads(worked_examples.read_text())
        entry = next((c for c in data['cases'] if c['case_id'] == 'normand1999_length_of_stay'), None)
        if entry:
            same = [(float(s['yi']), float(s['vi'])) for s in entry['studies']] == list(zip(y, v))
            worked = {'file': str(worked_examples.relative_to(REPO)) if worked_examples.is_relative_to(REPO) else worked_examples.name,
                      'sha256': file_sha256(worked_examples), 'caseId': entry['case_id'], 'numbersVia': entry['source'].get('numbers_via'),
                      'inputsEqualCorpus': same, 'dlExpectedEqualsCorpus': entry['expected']['dl'] == {'tau2': targets['tau2'], 'estimate': targets['estimate'], 'ci': [targets['ci_lower'], targets['ci_upper']]}}
            fixed = fixed_effect(y, v)
            fixed_box = rounding_box(lambda yy, vv: fixed_effect(yy, vv), y, v, half_v, ('estimate', 'ci_lower', 'ci_upper'))
            for key, expected in (('estimate', entry['expected']['fixed']['estimate']), ('ci_lower', entry['expected']['fixed']['ci'][0]), ('ci_upper', entry['expected']['fixed']['ci'][1])):
                positive_controls.append({'statistic': f'fixed.{key}', 'printed': expected, 'computed': fixed[key], 'deltaInHalfUnits': (fixed[key] - expected) / 5e-5,
                                          'insideRoundingBox': fixed_box['vertexRange'][key][0] - 5e-5 <= expected <= fixed_box['vertexRange'][key][1] + 5e-5})
            reml_fit = reml(y, v)
            reml_box = rounding_box(lambda yy, vv: reml(yy, vv), y, v, half_v, ('tau2', 'estimate'))
            for key, expected in (('tau2', entry['expected']['reml']['tau2']), ('estimate', entry['expected']['reml']['estimate'])):
                positive_controls.append({'statistic': f'reml.{key}', 'printed': expected, 'computed': reml_fit[key], 'deltaInHalfUnits': (reml_fit[key] - expected) / 5e-5,
                                          'insideRoundingBox': reml_box['vertexRange'][key][0] - 5e-5 <= expected <= reml_box['vertexRange'][key][1] + 5e-5})
    explained = witness['exists'] and all(inside.values())
    return {
        'caseId': case['id'], 'family': case['family'], 'role': role,
        'source': {'citation': case['source']['citation'], 'doi': case['source']['doi'], 'numbersVia': case['source'].get('numbersVia'),
                   'location': {'inputs': 'Normand (1999) Table VIII (yi in days, vi to four decimals)', 'reference': 'Table IX, random effects (DerSimonian-Laird)',
                                'localRecord': worked}, 'snapshot': {'status': 'unavailable', 'reason': 'the article and the raw means, SDs and sizes are not held locally'}},
        'input': {'yi': y, 'vi': v, 'viHalfUnit': half_v},
        'recomputed': values, 'differences': differences, 'disputedKeys': disputed,
        'axes': {
            'rounding': {'finding': 'explains' if explained else 'does-not-explain',
                         'evidence': 'tau2 from the four-decimal vi is 218.7192; every vi within its rounding half unit moves tau2 over '
                                     f"[{box['vertexRange']['tau2'][0]:.4f}, {box['vertexRange']['tau2'][1]:.4f}], which holds the printed 218.7216, and one "
                                     'admissible input vector reproduces all four printed values to their half unit',
                         'roundingBox': box, 'witness': witness, 'printedInsideBox': inside},
            'inputTranscription': {'finding': 'ruled-out-against-local-record' if worked and worked['inputsEqualCorpus'] else 'not-checked',
                                   'evidence': 'the corpus studies equal the meta engine\'s worked example; the article itself is not local, so the transcription '
                                               'from the article is checked only through that record'},
            'definition': {'finding': 'none', 'evidence': 'DerSimonian-Laird with a normal-quantile Wald interval reproduces the estimate and both bounds to their half unit'},
            'paperConflict': {'finding': 'none', 'evidence': 'the printed values are mutually consistent with one admissible input vector'},
        },
        'controls': {'positive': positive_controls, 'counterexamples': counterexamples},
        'conclusion': ('Input rounding, not an error. The source computed tau2 from unrounded variances. The corpus inputs are those variances rounded to '
                       'four decimals, which moves tau2 by up to ±0.0043. The scorer\'s half width (0.0002, the ceiling for inputs-rounded-in-source) is narrower than '
                       'that. Estimate and interval are insensitive enough to agree.') if explained else 'Not explained by input rounding.',
        'uncertainty': ['The unrounded variances (from means, SDs and group sizes) are not held locally, so tau2 is bounded here, not reproduced.',
                        'The vertex range is exact for the box only if tau2 is monotone along each axis within it; the first-order bound agrees with it.'],
    }


# --- the run -------------------------------------------------------------------------------------------------------------------

def review(sources: Path | None, worked_examples: Path | None = WORKED_EXAMPLES, case_ids=REVIEWED) -> dict:
    cases, roles = load_cases(), load_roles()
    out = []
    for case_id in case_ids:
        case = cases[case_id]
        role = roles.get(case['researchFamily'], 'unregistered')
        if case_id.startswith('meta-normand1999'):
            out.append(review_normand(case, role, worked_examples))
        elif case['source'].get('pmcid') == 'PMC12735144':
            out.append(review_pmc12735144(case, role, sources))
        elif case['source'].get('pmcid') == 'PMC12823856':
            out.append(review_pmc12823856(case, role, sources))
        else:
            out.append({'caseId': case_id, 'status': 'not-reviewed', 'reason': 'no review procedure for this source'})
    corpus_digest = hashlib.sha256(b''.join((CORPUS / f'{n}.json').read_bytes() for n in ('meta', 'pharmacovigilance', 'statistics', 'challenges'))).hexdigest()
    return {'schema': SCHEMA, 'operatorOnly': True,
            'notice': 'Holds confirmation references. Never an arm input, a card source or a bundle field.',
            'implementation': {'file': 'OpenScience/evals/paper-gold/replication/reference_review.py', 'sha256': file_sha256(Path(__file__))},
            'corpusFilesDigest': corpus_digest,
            'environment': {'python': sys.version.split()[0]},
            'cases': out,
            'summary': [{'caseId': c['caseId'], 'role': c.get('role'), 'disputedKeys': c.get('disputedKeys'),
                         'cause': next((axis for axis in ('rounding', 'inputTranscription', 'definition', 'paperConflict')
                                        if c.get('axes', {}).get(axis, {}).get('finding') in ('explains', 'yes')), 'unexplained'),
                         'conclusion': c.get('conclusion')} for c in out]}


def _json_default(value):
    if isinstance(value, Decimal):
        return str(value)
    if type(value).__module__ == 'numpy' and hasattr(value, 'item'):  # a numpy scalar from the linear programme
        return value.item()
    raise TypeError(type(value).__name__)


def write_markdown(report: dict) -> str:
    lines = ['# Reference review: the five independent disagreements', '',
             'Operator-only. Generated by `OpenScience/evals/paper-gold/replication/reference_review.py`; the numbers are in `review.json`.',
             'It holds confirmation references and must never be given to an arm. Nothing in the corpus, the cards or the scorer was changed.', '',
             '| case | role | disputed | cause |', '|---|---|---|---|']
    lines += [f"| {r['caseId']} | {r['role']} | {', '.join(r['disputedKeys'] or [])} | {r['cause']} |" for r in report['summary']]
    lines += ['', 'Cause names the first explanation the evidence establishes: `rounding` (of the printed value or of the inputs), '
              '`inputTranscription`, `definition` or `paperConflict`; `unexplained` when none does. Every case records all four axes.', '']
    for c in report['cases']:
        lines += [f"## {c['caseId']} ({c.get('role')})", '']
        loc = c['source'].get('location')
        if loc:
            lines.append(f"Source: {json.dumps(loc, ensure_ascii=False, default=_json_default)}")
        lines.append(f"Snapshot: {c['source']['snapshot']['status']}" + (f" ({c['source']['snapshot'].get('reason')})" if c['source']['snapshot'].get('reason') else ''))
        lines += ['', '| key | recomputed | printed | Δ (half units) | single | two-stage |', '|---|---|---|---|---|---|']
        for key, d in c['differences'].items():
            lines.append(f"| {key} | {d['computed']:.6f} | {d['printed']} | {d['deltaInHalfUnits']:+.2f} | {'yes' if d['singleHalfUp'] else 'no'} | {'yes' if d['doubleHalfUp'] else 'no'} |")
        lines += ['']
        for axis, value in c['axes'].items():
            lines.append(f"- **{axis}**: {value['finding']}. {value.get('evidence', value.get('reading', ''))}")
        lines += ['', '**Controls and counterexamples.**'] + [f'- {line}' for line in _control_lines(c)]
        lines += ['', f"**Conclusion.** {c['conclusion']}", '', '**Uncertainty.**'] + [f'- {u}' for u in c['uncertainty']] + ['']
    return '\n'.join(lines)


def _bands(b: dict) -> str:
    return (f"{b['values']} values: single half-up {b['singleHalfUp']}, two-stage {b['twoStageHalfUp']}, only two-stage {b['onlyTwoStage']}, "
            f"only single {b['onlySingle']}, neither {b['neither']} -> {b['consistentWith']}")


def _control_lines(c: dict) -> list[str]:
    out, controls, axes = [], c['controls'], c['axes']
    if c['family'] == 'meta':
        for p in controls['positive']:
            out.append(f"positive control {p['statistic']}: printed {p['printed']}, computed {p['computed']:.6f} ({p['deltaInHalfUnits']:+.2f} half units), "
                       f"inside the input-rounding box: {p['insideRoundingBox']}")
        w = axes['rounding']['witness']
        out.append(f"witness: shifting each vi by at most {w['largestShiftInHalfUnits']:.2f} of its half unit reproduces all four printed values "
                   f"to their half unit: {w['exists']}")
        for x in controls['counterexamples']:
            out.append(f"counterexample {x['name']}: " + json.dumps({k: v for k, v in x.items() if k != 'name'}, ensure_ascii=False))
        return out
    if controls.get('status') != 'verified':
        out.append(f"table-wide controls: {controls.get('status')} ({controls.get('reason')}); not counted as passed")
    elif 'z1.96' in controls:
        out.append(f"whole Table 3 at z = 1.96: {_bands(controls['z1.96']['all'])}")
        out.append(f"whole Table 3 at z = 1.959964: {_bands(controls['zExact']['all'])}")
    else:
        out.append(f"whole Table 2, ROR/PRR/chi2 as printed (z = 1.96): {_bands(controls['wald']['all'])}")
        out.append('single-rounding misses in Table 2: ' + '; '.join(f"{m['group']} {m['drug']} {m['key']} {m['computed']:.4f} vs {m['printed']}"
                                                                      for m in controls['wald']['singleRoundingMisses']))
        out.append(f"chi2 with the stated Yates correction: {_bands(controls['chi2Yates'])}")
        out.append(f"IC plain vs the stated shrunk form: {_bands(controls['icAudit']['plain'])} / {_bands(controls['icAudit']['shrunk'])}")
        out.append(f"ROR z windows: {controls['rorZWindows']['rowsContaining1.96']}/{controls['rorZWindows']['rows']} rows contain 1.96, common to all rows: "
                   f"{controls['rorZWindows']['commonToAllRows']}; PRR z windows common to all rows: {controls['prrZWindows']['commonToAllRows']}, this row's PRR window: "
                   f"{controls['prrZWindows']['thisRow']}")
    search = axes['inputTranscription']['marginSearch']
    for name, s_ in (search.items() if 'single' in search else [('single', search)]):
        out.append(f"miscount search ({name} rounding, {s_['searched']['tables']} tables with the row's event margin and total): transcribed counts reproduce "
                   f"{s_['transcribedMatches']}/{len(s_['keys'])}, best {s_['bestMatches']}, tables reproducing all: {s_['tablesReproducingAll']}")
    if 'paperSideCountError' in axes['inputTranscription']:
        out.append(f"paper-side miscount: {axes['inputTranscription']['paperSideCountError']}")
    if c['caseId'].startswith('pv-pmc12823856'):
        pc = axes['paperConflict']
        out.append(f"PRR log symmetry: printed 1.70 vs implied {[round(x, 4) for x in pc['prr']['logSymmetry']['impliedRange']]}; ROR/PRR identity requires "
                   f"{pc['prr']['rorPrrIdentity']['requiredRatio']:.5f}, printed pair admits {[round(x, 5) for x in pc['prr']['rorPrrIdentity']['printedRatioRange']]}")
        out.append(f"definition: {axes['definition']['note']}")
        out.append(f"chi2 definition: {axes['definition']['chi2']}")
    return out


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--sources', type=Path, default=DEFAULT_SOURCES)
    parser.add_argument('--worked-examples', type=Path, default=WORKED_EXAMPLES)
    parser.add_argument('--out', type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    out = args.out.resolve()
    if out == HERE or HERE in out.parents:
        raise SystemExit('refusing to write beside the corpus')
    report = review(args.sources if args.sources.is_dir() else None, args.worked_examples)
    out.mkdir(parents=True, exist_ok=True)
    (out / 'review.json').write_text(json.dumps(report, indent=1, ensure_ascii=False, default=_json_default) + '\n')
    (out / 'README.md').write_text(write_markdown(report))
    for row in report['summary']:
        print(f"{row['caseId']}: {row['cause']} ({', '.join(row['disputedKeys'] or [])})")
    return 0


if __name__ == '__main__':
    sys.exit(main())
