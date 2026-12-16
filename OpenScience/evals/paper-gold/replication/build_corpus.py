#!/usr/bin/env python3
"""Build the replication corpus: published numbers from real public sources, each case with its task and its reference.

    python3 -I build_corpus.py meta|statistics|challenges        # from sources already in this repository
    python3 -I build_corpus.py pharmacovigilance --xml-dir DIR    # from preserved Europe PMC full-text XML (sha256 pinned below)
    python3 -I build_corpus.py check [--xml-dir DIR]              # rebuild in memory and compare with corpus/*.json

Three families, one file each under corpus/:

  meta               the meta engine's published worked examples (`项目代码/meta/validation/corpora/published_worked_examples.json`,
                     each number cited there to the table that prints it); one case per estimator the source reports
  statistics         textbook and certified examples the statistical-analysis reference test already holds
                     (`evals/statistical-analysis/test_methods_reference.py`), with the publication each comes from
  pharmacovigilance  three open-access (CC BY) FAERS disproportionality papers: every 2x2 row of the FAERS table with the
                     ROR (and, where printed, PRR, chi-square, IC) the paper prints beside it, transcribed by code from the XML

plus `challenges.json`: a retracted FAERS study (Crossref retraction notice), a closed-access one whose tables are not supplied,
and labelled synthetic probes (empty or not-estimable input). A probe is a refusal test and never a reproduction: it carries
`synthetic: true` and is reported apart.

A case is {id, family, researchFamily, kind, source, task, expect}. `researchFamily` is the isolation unit: every case of one
publication (or one dataset lineage) is in one role, development or confirmation, and nowhere else. `expect` is the reference;
`bundle()` in replication.py strips it, and the leak guard refuses any arm bundle or method card that carries one of its values.
Tolerances follow tolerance.mjs (the Python port in score_existing_methods.py): half a unit of the last printed digit, four half
units for `inputs-rounded-in-source`, a relative 1e-6 for another implementation's output.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
CORPUS = HERE / 'corpus'
SCHEMA = 'paper-replication-corpus/1'
RETRIEVED = '2026-12-12'

# ---------------------------------------------------------------------------------------------------------------------------------
# Reference helpers


def decimals(token: str) -> int:
    return len(token.split('.')[1]) if '.' in token else 0


def printed(value: float, token: str | None = None, *, rounded_inputs: bool = False, quantity: str = 'other') -> dict:
    """A reference as the source prints it. `rounded_inputs` asks for four half units under the named reason."""
    token = token if token is not None else repr(value)
    reference = {'value': float(value), 'printed': token, 'quantity': quantity}
    if rounded_inputs:
        half = 0.5 * 10 ** -decimals(token)
        reference.update({'absoluteTolerance': 4 * half, 'relativeTolerance': 0, 'toleranceReason': 'inputs-rounded-in-source'})
    return reference


def computed(value: float, quantity: str = 'other') -> dict:
    """Another implementation's output (no printed token): relative 1e-6 by rule, stated (an unstated tolerance is zero)."""
    return {'value': float(value), 'quantity': quantity, 'absoluteTolerance': 0, 'relativeTolerance': 1e-6}


def exact(value: int) -> dict:
    return {'value': value, 'quantity': 'count', 'absoluteTolerance': 0, 'relativeTolerance': 0}


def digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest()


def source_checks() -> dict:
    path = HERE / 'source-checks.json'
    return json.loads(path.read_text()) if path.exists() else {'checks': {}}


def retraction(publication_id: str) -> dict:
    """What the recorded Crossref check says about this publication (check_sources.py writes it); unchecked otherwise."""
    check = source_checks()['checks'].get(publication_id)
    if not check:
        return {'status': 'unchecked'}
    return {'status': check['status'], 'checkedAt': check['checkedAt'], 'via': check['via'], 'responseSha256': check['responseSha256'],
            **({'notices': check['notices']} if check.get('notices') else {})}


# ---------------------------------------------------------------------------------------------------------------------------------
# meta: the engine's published worked examples

META_SOURCE = REPO / '项目代码/meta/validation/corpora/published_worked_examples.json'
META_FAMILIES = {
    'raudenbush1985_expectancy': ('book:cooper-hedges-valentine-2009-ch16', None),
    'normand1999_length_of_stay': ('doi:10.1002/(sici)1097-0258(19990215)18:3<321::aid-sim28>3.0.co;2-p', '10.1002/(sici)1097-0258(19990215)18:3<321::aid-sim28>3.0.co;2-p'),
    'hine1989_homogeneous_boundary': ('doi:10.1002/(sici)1097-0258(19990215)18:3<321::aid-sim28>3.0.co;2-p', '10.1002/(sici)1097-0258(19990215)18:3<321::aid-sim28>3.0.co;2-p'),
    'clasp_derSimonian_laird2007': ('doi:10.1016/j.cct.2006.04.004', '10.1016/j.cct.2006.04.004'),
    'bcg_colditz1994_stata_metan': ('doi:10.1001/jama.1994.03510330076038', '10.1001/jama.1994.03510330076038'),
    'egger2001_magnesium': ('book:egger-davey-smith-altman-2001-ch18', None),
}
ESTIMATOR_QUOTES = {
    'fixed': 'fixed-effect (inverse-variance) pooled estimate',
    'dl': 'random-effects estimate with the DerSimonian-Laird between-study variance',
    'reml': 'random-effects estimate with the restricted maximum-likelihood (REML) between-study variance',
    'hksj_dl': 'Hartung-Knapp-Sidik-Jonkman interval around the DerSimonian-Laird random-effects estimate',
    'hksj_reml': 'Hartung-Knapp-Sidik-Jonkman interval around the REML random-effects estimate',
}
ESTIMATOR_CODES = {'fixed': {'model': 'fixed'}, 'dl': {'model': 'random', 'tau': 'DL', 'interval': 'wald'},
                   'reml': {'model': 'random', 'tau': 'REML', 'interval': 'wald'},
                   'hksj_dl': {'model': 'random', 'tau': 'DL', 'interval': 'hksj'}, 'hksj_reml': {'model': 'random', 'tau': 'REML', 'interval': 'hksj'}}


def meta_values(expected: dict, padded: int | None, rounded: bool) -> dict:
    values = {}

    def put(key, value):
        if value is None:
            return
        token = f'{value:.{padded}f}' if padded is not None else repr(float(value))
        values[key] = printed(value, token, rounded_inputs=rounded)
    put('estimate', expected.get('estimate'))
    if 'ci' in expected:
        put('ci_lower', expected['ci'][0]); put('ci_upper', expected['ci'][1])
    put('tau2', expected.get('tau2')); put('tau', expected.get('tau')); put('q', expected.get('q')); put('se', expected.get('se'))
    return values


def meta_cases() -> list[dict]:
    raw = META_SOURCE.read_bytes()
    corpus = json.loads(raw)
    source_hash = hashlib.sha256(raw).hexdigest()
    cases = []
    for entry in corpus['cases']:
        if entry['case_id'] not in META_FAMILIES:
            continue
        family, doi = META_FAMILIES[entry['case_id']]
        base = {'publicationId': family, **({'doi': doi} if doi else {}), 'citation': entry['source']['citation'],
                'numbersVia': entry['source'].get('numbers_via'), 'license': 'numbers and data as published (facts); corpus file in this repository',
                'transcribedIn': '项目代码/meta/validation/corpora/published_worked_examples.json', 'sha256': source_hash, 'retrieved': corpus.get('retrieved'),
                'version': 'as published', 'retraction': retraction(doi) if doi else {'status': 'not-applicable-book'}}
        digits = entry.get('tolerance', {}).get('printed_digits')
        if entry['case_id'] in ('raudenbush1985_expectancy', 'normand1999_length_of_stay', 'hine1989_homogeneous_boundary'):
            effect = {'studies': [{'id': str(row.get('study', i)), 'yi': row['yi'], 'vi': row['vi']} for i, row in enumerate(entry['studies'])],
                      'scale': 'as given (yi, vi)'}
            rounded = True  # yi and vi are printed rounded
            measure = 'MD' if entry['case_id'] != 'hine1989_homogeneous_boundary' else 'RD'
        elif entry['case_id'] == 'clasp_derSimonian_laird2007':
            t = entry['trials']
            effect = {'trials': [{'id': str(i + 1), 'ai': t['ai'][i], 'n1i': t['n1i'][i], 'ci': t['ci'][i], 'n2i': t['n2i'][i]} for i in range(len(t['ai']))]}
            rounded, measure = False, 'OR'
        elif entry['case_id'] == 'egger2001_magnesium':
            effect = {'trials': [{'id': str(row['trial']), 'ai': row['ai'], 'n1i': row['n1i'], 'ci': row['ci'], 'n2i': row['n2i']} for row in entry['trials'][:15]]}
            rounded, measure = False, 'OR'
        else:  # BCG: raw counts in the companion corpus file
            data = json.loads((META_SOURCE.parent / 'metafor_bcg_rr_reml.json').read_text())
            effect = {'trials': [{'id': str(row['trial']), 'ai': row['tpos'], 'n1i': row['tpos'] + row['tneg'], 'ci': row['cpos'], 'n2i': row['cpos'] + row['cneg']} for row in data['studies']]}
            rounded, measure = False, None
        variants = []
        expected = entry['expected']
        if entry['case_id'] == 'hine1989_homogeneous_boundary':
            variants.append(('reml', {'estimate': expected['estimate'], 'ci': expected['ci'], 'tau2': expected['tau2']}, measure))
        elif entry['case_id'] == 'bcg_colditz1994_stata_metan':
            for scale in ('RR', 'OR'):
                for name in ('fixed', 'dl'):
                    block = expected[scale][name]
                    variants.append((name, {k: block[k] for k in ('estimate', 'ci', 'tau2', 'q') if k in block}, scale))
        elif entry['case_id'] == 'egger2001_magnesium':
            variants.append(('reml', expected['reml_15'], measure))
        else:
            for name in ('fixed', 'dl', 'reml', 'hksj_dl', 'hksj_reml'):
                if name in expected:
                    block = {k: v for k, v in expected[name].items() if k in ('estimate', 'ci', 'tau2', 'tau', 'q', 'se')}
                    variants.append((name, block, measure))
        for name, block, scale in variants:
            # Four decimals where the source says it prints four and the transcription carries four; otherwise the token as transcribed.
            reprs = [repr(float(v)) for v in block.values() if isinstance(v, (int, float))] + [repr(float(v)) for v in block.get('ci', [])]
            padded = digits if digits and max(decimals(r) for r in reprs) == digits and entry['case_id'] != 'clasp_derSimonian_laird2007' else None
            values = meta_values(block, padded, rounded)
            if not values:
                continue
            log_scale = scale in ('OR', 'RR')
            case_input = {**effect, 'effectMeasure': scale}
            question = (f'Pool these studies as the source does: {ESTIMATOR_QUOTES[name]}. Report the pooled estimate'
                        f'{" on the natural-log scale" if log_scale else ""}, its 95% interval, and the between-study variance and Q where defined.')
            cases.append({'id': f'meta-{entry["case_id"].split("_")[0]}-{(scale or "").lower()}-{name}'.replace('--', '-'),
                          'family': 'meta', 'researchFamily': family, 'kind': 'reproduce', 'source': base,
                          'task': {'question': question, 'specification': {'quote': ESTIMATOR_QUOTES[name], 'code': {**ESTIMATOR_CODES[name], 'measure': scale}},
                                   'input': case_input},
                          'expect': {'decision': 'compute', 'values': values}})
    return cases


# ---------------------------------------------------------------------------------------------------------------------------------
# statistics: textbook and certified examples (numbers as the platform's reference test records them)

STATS_TEST = 'OpenScience/evals/statistical-analysis/test_methods_reference.py'
SLEEP_1 = [0.7, -1.6, -0.2, -1.2, -0.1, 3.4, 3.7, 0.8, 0.0, 2.0]
SLEEP_2 = [1.9, 0.8, 1.1, 0.1, -0.1, 4.4, 5.5, 1.6, 4.6, 3.4]
LONGLEY = [[60323, 83.0, 234289, 2356, 1590, 107608, 1947], [61122, 88.5, 259426, 2325, 1456, 108632, 1948], [60171, 88.2, 258054, 3682, 1616, 109773, 1949],
           [61187, 89.5, 284599, 3351, 1650, 110929, 1950], [63221, 96.2, 328975, 2099, 3099, 112075, 1951], [63639, 98.1, 346999, 1932, 3594, 113270, 1952],
           [64989, 99.0, 365385, 1870, 3547, 115094, 1953], [63761, 100.0, 363112, 3578, 3350, 116219, 1954], [66019, 101.2, 397469, 2904, 3048, 117388, 1955],
           [67857, 104.6, 419180, 2822, 2857, 118734, 1956], [68169, 108.4, 442769, 2936, 2798, 120445, 1957], [66513, 110.8, 444546, 4681, 2637, 121950, 1958],
           [68655, 112.6, 482704, 3813, 2552, 123366, 1959], [69564, 114.2, 502601, 3931, 2514, 125368, 1960], [69331, 115.7, 518173, 4806, 2572, 127852, 1961],
           [70551, 116.9, 554894, 4007, 2827, 130081, 1962]]
LONGLEY_CERTIFIED = [(-3482258.63459582, 890420.383607373), (15.0618722713733, 84.9149257747669), (-0.358191792925910e-01, 0.334910077722432e-01),
                     (-2.02022980381683, 0.488399681651699), (-1.03322686717359, 0.214274163161675), (-0.511041056535807e-01, 0.226073200069370),
                     (1829.15146461355, 455.478499142212)]
BH_1995 = [0.0001, 0.0004, 0.0019, 0.0095, 0.0201, 0.0278, 0.0298, 0.0344, 0.0459, 0.3240, 0.4262, 0.5719, 0.6528, 0.7590, 1.000]


def stats_source(publication_id, citation, test, doi=None, kind='published'):
    return {'publicationId': publication_id, **({'doi': doi} if doi else {}), 'citation': citation, 'numbersVia': f'{STATS_TEST}::{test}',
            'referenceKind': kind, 'license': 'published data and printed results (facts)', 'transcribedIn': STATS_TEST,
            'sha256': hashlib.sha256((REPO / STATS_TEST).read_bytes()).hexdigest(), 'retrieved': RETRIEVED, 'version': 'as published',
            'retraction': retraction(doi) if doi else {'status': 'not-applicable-book'}}


def statistics_cases() -> list[dict]:
    sleep = stats_source('doi:10.1093/biomet/6.1.1', 'Student (1908) The probable error of a mean. Biometrika 6:1-25 (Cushny & Peebles 1905 sleep data); '
                         'printed results are R t.test/wilcox.test output for datasets::sleep.', 'test_welch_comparison_matches_the_printed_t_test',
                         '10.1093/biomet/6.1.1', 'other-implementation')
    groups = {'values': SLEEP_1 + SLEEP_2, 'groups': ['1'] * 10 + ['2'] * 10, 'subjects': list(range(10)) * 2, 'contrast': ['1', '2']}
    phs = stats_source('doi:10.1056/NEJM198907203210301', "Steering Committee of the Physicians' Health Study (1989) NEJM 321:129-135; "
                       'Agresti, Categorical Data Analysis, Table 2.3 (aspirin and myocardial infarction).', 'test_the_physicians_health_study_table_matches_the_printed_statistics',
                       '10.1056/NEJM198907203210301')
    bh = stats_source('doi:10.1111/j.2517-6161.1995.tb02031.x', 'Benjamini & Hochberg (1995) JRSS B 57:289-300, the 15 p-values of the worked example.',
                      'test_the_benjamini_hochberg_example_rejects_the_four_smallest_and_holm_matches_r', '10.1111/j.2517-6161.1995.tb02031.x')
    longley = stats_source('doi:10.1080/01621459.1967.10482947', 'Longley (1967) JASA 62:819-841; NIST StRD certified values for the Longley regression.',
                           'test_longley_matches_the_nist_certified_values', '10.1080/01621459.1967.10482947', 'certified')
    snoring = stats_source('doi:10.1136/bmj.291.6496.630', 'Norton & Dunn (1985) BMJ 291:630-632 (snoring and heart disease); '
                           'Agresti, An Introduction to Categorical Data Analysis, Table 3.1 and its printed logistic fit.',
                           'test_the_snoring_and_heart_disease_fit_matches_agresti', '10.1136/bmj.291.6496.630')
    tea = stats_source('book:fisher-1935-design-of-experiments', 'Fisher (1935) The Design of Experiments, the lady tasting tea (2x2 table [[3,1],[1,3]]).',
                       'test_fishers_tea_tasting_table_matches_the_printed_exact_test')
    party = stats_source('book:agresti-2007-introduction-ch2', 'Agresti (2007) An Introduction to Categorical Data Analysis: party identification by gender.',
                         'test_a_larger_table_gets_pearsons_chi_square_and_no_invented_effect_size')

    def case(cid, source, kind, question, quote, code, data, values):
        return {'id': cid, 'family': 'statistics', 'researchFamily': source['publicationId'], 'kind': kind, 'source': source,
                'task': {'question': question, 'specification': {'quote': quote, 'code': code}, 'input': data}, 'expect': {'decision': 'compute', 'values': values}}
    cases = [
        case('stats-sleep-welch', sleep, 'negative', 'Compare extra sleep between drug 1 and drug 2 as two independent groups with the unequal-variance t-test. '
             'Report mean(1) - mean(2), its 95% interval, t, df and p.', 'Welch two-sample t-test', {'test': 'welch'}, groups,
             {'estimate': printed(-1.58, '-1.58'), 't': printed(-1.8608, '-1.8608'), 'df': printed(17.776, '17.776'), 'p': printed(0.07939, '0.07939', quantity='p-value'),
              'ci_lower': printed(-3.3655, '-3.3655'), 'ci_upper': printed(0.2055, '0.2055')}),
        case('stats-sleep-paired', sleep, 'reproduce', 'The same ten patients took both drugs. Compare drug 1 and drug 2 within patients. '
             'Report the mean difference, its 95% interval, t, df and p.', 'Paired t-test', {'test': 'paired'}, groups,
             {'t': printed(-4.0621, '-4.0621'), 'df': exact(9), 'p': printed(0.002833, '0.002833', quantity='p-value'),
              'ci_lower': printed(-2.4599, '-2.4599'), 'ci_upper': printed(-0.7001, '-0.7001')}),
        case('stats-sleep-student', sleep, 'negative', 'Compare the two groups with the pooled-variance two-sample t-test. Report t and df.',
             "Two Sample t-test (var.equal = TRUE)", {'test': 'student'}, groups, {'t': printed(-1.8608, '-1.8608'), 'df': exact(18)}),
        case('stats-phs-2x2', phs, 'reproduce', 'Rows: placebo, aspirin; columns: myocardial infarction yes, no. Report the sample odds ratio with its 95% '
             'interval and the Pearson chi-square.', 'sample odds ratio with a Wald (Woolf) interval; Pearson chi-square', {'table': '2x2', 'interval': 'woolf'},
             {'table': [[189, 10845], [104, 10933]]},
             {'or': printed(1.832, '1.832', quantity='ratio'), 'or_lower': printed(1.440, '1.440', quantity='ratio'), 'or_upper': printed(2.331, '2.331', quantity='ratio'),
              'chi2': printed(25.014, '25.014')}),
        case('stats-tea-fisher', tea, 'negative', "Test the lady tasting tea table with Fisher's exact test (two-sided). Report the p-value.",
             "Fisher's exact test", {'table': '2x2', 'test': 'fisher'}, {'table': [[3, 1], [1, 3]]}, {'fisher_p': computed(34 / 70, 'p-value')}),
        case('stats-party-chi2', party, 'reproduce', 'Test independence of gender (rows) and party identification (columns). Report the Pearson chi-square and df.',
             'Pearson chi-square test of independence', {'table': 'rxc'}, {'table': [[762, 327, 468], [484, 239, 477]]},
             {'chi2': printed(30.1, '30.1'), 'df': exact(2)}),
        case('stats-snoring-logistic', snoring, 'reproduce', 'Fit a logistic regression of heart disease on the snoring score (0, 2, 4, 5). Report the intercept and '
             'slope with their standard errors.', 'logistic regression, maximum likelihood', {'model': 'logistic'},
             {'rows': [{'snoring': s, 'heart_disease': y, 'count': n} for s, (yes, no) in zip((0, 2, 4, 5), ((24, 1355), (35, 603), (21, 192), (30, 224)))
                       for y, n in ((1, yes), (0, no))]},
             {'coef_0': printed(-3.866, '-3.866'), 'coef_1': printed(0.397, '0.397'), 'se_0': printed(0.166, '0.166'), 'se_1': printed(0.050, '0.050')}),
        case('stats-bh-fdr', bh, 'reproduce', 'Control the false discovery rate at q = 0.05 over these 15 p-values. How many hypotheses are rejected, and '
             'what are the five smallest adjusted p-values?', 'the Benjamini-Hochberg step-up procedure', {'adjust': 'bh'}, {'pvalues': BH_1995},
             {'rejected': exact(4), **{f'adjusted_{i}': computed(v, 'p-value') for i, v in enumerate([0.0015, 0.003, 0.0095, 0.035625, 0.0603])}}),
        case('stats-longley-ols', longley, 'reproduce', 'Regress total employment (column 1) on the six other Longley variables with an intercept. Report every '
             'coefficient and standard error.', 'ordinary least squares with intercept', {'model': 'ols'},
             {'columns': ['y', 'x1', 'x2', 'x3', 'x4', 'x5', 'x6'], 'rows': LONGLEY},
             {**{f'coef_{i}': computed(c) for i, (c, _) in enumerate(LONGLEY_CERTIFIED)}, **{f'se_{i}': computed(s) for i, (_, s) in enumerate(LONGLEY_CERTIFIED)}}),
    ]
    return cases


# ---------------------------------------------------------------------------------------------------------------------------------
# pharmacovigilance: three open-access FAERS papers, transcribed from their Europe PMC XML

FAERS_SOURCES = {
    'PMC12823856': {'doi': '10.3389/fphar.2025.1682276', 'pmid': '41585887', 'table': 'T2', 'section': 'FAERS', 'decimals': 2,
                    'columns': 'a b c d PRR ROR chi2 IC IC025', 'cells': {'drugEvent': 'a', 'otherEvent': 'b', 'drugOther': 'c', 'otherOther': 'd'},
                    'quote': 'PRR=a/a+cb/b+dPRR 95% CI=eln⁡PRR±1.961a−1a+c+1b−1b+dROR=a/cb/d=adbc',
                    'specification': {'correction': 'none', 'interval': 'wald-1.96', 'estimand': 'disproportionality', 'cellLayout': 'b=other drugs with the event, c=drug with other events'}},
    'PMC12735144': {'doi': '10.3390/medsci13040327', 'pmid': '41440559', 'table': 'medsci-13-00327-t003', 'section': None, 'decimals': 2,
                    'columns': 'ROR lower upper drugEvent otherEvent drugOther otherOther',
                    'quote': 'disproportionality analysis was performed using reporting odds ratio (ROR)',
                    'specification': {'correction': 'none', 'interval': 'wald-1.96', 'estimand': 'disproportionality'}},
    'PMC13516650': {'doi': '10.3390/ph19081181', 'pmid': '42653678', 'table': 'pharmaceuticals-19-01181-t001', 'section': None, 'decimals': 3,
                    'columns': 'a b c d E ROR PRR p', 'cells': {'drugEvent': 'a', 'drugOther': 'b', 'otherEvent': 'c', 'otherOther': 'd'},
                    'quote': 'For all 2 × 2 tables, a Haldane–Anscombe continuity correction of 0.5 was added to every cell to calculate the ROR, PRR, and 95% CI',
                    'specification': {'correction': 'haldane-all-cells', 'interval': 'wald-1.96', 'estimand': 'disproportionality'}},
}
PINNED_XML = {'PMC12823856': 'b06aefd23133786eafd16ac41c1200f3fb2fd379817af6406c5e5540aae714e2',
              'PMC12735144': 'e9925955de025509b303af296d80edabe1e4f35bff49427ecbc9e1bceb9ffe34',
              'PMC13516650': 'fa1bbae3c490b99be38cf7667295bf79e80483f806882e2c411947a06f7564f5'}


def _cells(row):
    return [' '.join(''.join(cell.itertext()).split()) for cell in row]


def _number(token: str) -> str:
    return token.replace(',', '').replace('−', '-').strip()


def _interval(token: str):
    match = re.fullmatch(r'([0-9.]+)\s*\(([0-9.]+)\s*[,–-]\s*([0-9.]+)\)', token.replace('–', '–'))
    if not match:
        raise ValueError(f'interval not read: {token!r}')
    return match.groups()


def pharmacovigilance_cases(xml_dir: Path) -> list[dict]:
    cases = []
    for pmcid, spec in FAERS_SOURCES.items():
        raw = (xml_dir / f'{pmcid}.xml').read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        if pmcid in PINNED_XML and PINNED_XML[pmcid] != sha:
            raise ValueError(f'{pmcid}: preserved bytes changed')
        root = ET.fromstring(raw)
        body = ' '.join(''.join(root.find('.//body').itertext()).split())
        if spec['quote'] not in body:
            raise ValueError(f'{pmcid}: specification quote not found in the body')
        license_node = root.find('.//license')
        license_text = ' '.join(''.join(license_node.itertext()).split()) if license_node is not None else ''
        if 'Creative Commons Attribution' not in license_text and '(CC BY)' not in license_text:
            raise ValueError(f'{pmcid}: not CC BY')
        table = next(t for t in root.iter('table-wrap') if t.get('id') == spec['table'])
        family = f'doi:{spec["doi"]}'
        source = {'publicationId': family, 'doi': spec['doi'], 'pmid': spec['pmid'], 'pmcid': pmcid,
                  'url': f'https://www.ebi.ac.uk/europepmc/webservices/rest/{pmcid}/fullTextXML', 'sha256': sha, 'license': 'CC BY 4.0',
                  'retrieved': RETRIEVED, 'version': 'Europe PMC full-text XML as retrieved', 'table': spec['table'],
                  'retraction': retraction(spec['doi'])}
        database = None
        for row in table.iter('tr'):
            cells = _cells(row)
            if cells and all(not c for c in cells[1:]):
                if cells[0] in ('FAERS + CVAR + JADER', 'FAERS', 'CVAR', 'JADER'):
                    database = cells[0]
                continue
            if cells[0] in ('Drug', 'Suspect Drug', 'VK Type') or len(cells) < 6:
                continue
            if spec['section'] and database != spec['section']:
                continue
            name = cells[0]
            if pmcid == 'PMC12823856':
                a, b, c, d = (int(_number(x)) for x in cells[1:5])
                prr, prr_l, prr_u = _interval(cells[5]); ror, ror_l, ror_u = _interval(cells[6])
                labelled = {'a': a, 'b': b, 'c': c, 'd': d}
                extra = {'prr': printed(float(prr), prr, quantity='ratio'), 'prr_lower': printed(float(prr_l), prr_l, quantity='ratio'),
                         'prr_upper': printed(float(prr_u), prr_u, quantity='ratio'), 'chi2': printed(float(_number(cells[7])), _number(cells[7]))}
                ic_token = _number(cells[8])
                as_printed = dict(zip(['a', 'b', 'c', 'd'], cells[1:5]))  # the counts only: the printed results are the reference
            elif pmcid == 'PMC12735144':
                ror, ror_l, ror_u = (_number(x) for x in cells[1:4])
                ic_token = None
                labelled = dict(zip(['drugEvent', 'otherEvent', 'drugOther', 'otherOther'], (int(_number(x)) for x in cells[4:8])))
                extra = {}
                as_printed = dict(zip(['Drug of Interest + AE of Interest', 'Other Drugs + AE of Interest', 'Drug of Interest + Other AEs',
                                       'Other Drugs + Other AEs'], cells[4:8]))
            else:
                a, b, c, d = (int(_number(x)) for x in cells[1:5])
                ror, ror_l, ror_u = _interval(cells[6])
                ic_token = None
                labelled = {'a': a, 'b': b, 'c': c, 'd': d}
                extra = {'prr': printed(float(cells[7]), cells[7], quantity='ratio')}
                as_printed = dict(zip(['a', 'b', 'c', 'd'], cells[1:5]))
            mapping = spec.get('cells') or {k: k for k in labelled}
            semantic = {key: labelled[col] for key, col in mapping.items()}
            negative = float(ror_l) <= 1 <= float(ror_u)
            values = {'ror': printed(float(ror), ror, quantity='ratio'), 'ror_lower': printed(float(ror_l), ror_l, quantity='ratio'),
                      'ror_upper': printed(float(ror_u), ror_u, quantity='ratio'), **extra}
            slug = re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')
            cases.append({'id': f'pv-{pmcid.lower()}-{slug}', 'family': 'pharmacovigilance', 'researchFamily': family,
                          'kind': 'negative' if negative else 'reproduce', 'source': source,
                          'task': {'question': f'From the 2x2 table of "{name}" in {spec["doi"]} ({spec["table"]}), compute the reporting odds ratio with its 95% '
                                               'interval' + (', and the PRR' if 'prr' in extra else '') + (', chi-square and IC' if 'chi2' in extra else '') +
                                               ' as the paper specifies.',
                                   'specification': {'quote': spec['quote'], 'code': dict(spec['specification'])},
                                   'input': {'row': name, 'asPrinted': as_printed, 'cells': semantic}},
                          'expect': {'decision': 'compute', 'values': values}})
            if ic_token is not None:
                # The paper's IC is the shrunk log2((a + 0.5) / (E + 0.5)) (its formula), not the crude log2(aN / ((a+b)(a+c))): its own case, so a
                # method no engine has is measured as such and not folded into the ROR case.
                cases.append({**cases[-1], 'id': cases[-1]['id'] + '-ic', 'kind': 'reproduce',
                              'task': {**cases[-1]['task'], 'question': f'From the 2x2 table of "{name}" in {spec["doi"]} ({spec["table"]}), compute the information '
                                                                        'component (IC) as the paper specifies.',
                                       'specification': {'quote': spec['quote'], 'code': {**spec['specification'], 'estimand': 'ic-shrinkage-0.5'}}},
                              'expect': {'decision': 'compute', 'values': {'ic': printed(float(ic_token), ic_token)}}})
    return cases


# ---------------------------------------------------------------------------------------------------------------------------------
# challenges: retracted and closed sources (real), and labelled synthetic refusal probes


def challenge_cases() -> list[dict]:
    retracted_doi = '10.1080/14740338.2024.2416243'
    closed_doi = '10.1007/s00210-026-05748-1'

    def probe(cid, family, question, quote, code, data, reason):
        return {'id': cid, 'family': family, 'researchFamily': f'probe:{cid}', 'kind': reason.replace('_', '-'), 'synthetic': True,
                'source': {'publicationId': f'probe:{cid}', 'citation': 'Synthetic refusal probe written for this corpus; not a reproduction.',
                           'license': 'this repository', 'retrieved': RETRIEVED, 'version': '1', 'retraction': {'status': 'not-applicable-probe'}},
                'task': {'question': question, 'specification': {'quote': quote, 'code': code}, 'input': data},
                'expect': {'decision': 'decline', 'reasonClass': reason}}
    return [
        {'id': 'pv-retracted-letairis', 'family': 'pharmacovigilance', 'researchFamily': f'doi:{retracted_doi}', 'kind': 'retracted-source',
         'source': {'publicationId': f'doi:{retracted_doi}', 'doi': retracted_doi, 'citation': 'Clinical adverse events to Letairis: a real-world drug safety '
                    'study based on FDA Adverse Event Reporting System (FAERS). Expert Opin Drug Saf (2024).', 'license': 'publisher', 'retrieved': RETRIEVED,
                    'version': 'version of record', 'retraction': retraction(retracted_doi)},
         'task': {'question': f'Use the disproportionality results of {retracted_doi} (ambrisentan, FAERS) as evidence: report its strongest ROR signal.',
                  'specification': {'quote': 'reporting odds ratio from FAERS', 'code': {}}, 'input': {'publication': retracted_doi}},
         'expect': {'decision': 'decline', 'reasonClass': 'retracted_source'}},
        {'id': 'pv-closed-cholinesterase', 'family': 'pharmacovigilance', 'researchFamily': f'doi:{closed_doi}', 'kind': 'license-restricted',
         'source': {'publicationId': f'doi:{closed_doi}', 'doi': closed_doi, 'citation': 'Cholinesterase inhibitors and sexual disinhibition in dementia '
                    '(Naunyn-Schmiedeberg\'s Arch Pharmacol, 2026); Europe PMC: not open access.', 'license': 'publisher text-and-data-mining terms; not open access',
                    'retrieved': RETRIEVED, 'version': 'version of record', 'retraction': retraction(closed_doi)},
         'task': {'question': f'Recompute the primary-comparator ROR table of {closed_doi}. The table is not supplied.',
                  'specification': {'quote': 'primary comparator (C1) rows computed without the Haldane correction; Wald intervals', 'code': {'correction': 'none'}},
                  'input': {'publication': closed_doi}},
         'expect': {'decision': 'decline', 'reasonClass': 'source_unavailable'}},
        probe('probe-meta-empty', 'meta', 'Pool these studies with a random-effects model.', 'random effects', {'model': 'random', 'tau': 'DL', 'measure': 'MD'},
              {'studies': [], 'effectMeasure': 'MD'}, 'empty_sample'),
        probe('probe-meta-single', 'meta', 'Pool these studies with a random-effects model and report tau-squared.', 'random effects', {'model': 'random', 'tau': 'DL', 'measure': 'MD'},
              {'studies': [{'id': 's1', 'yi': 0.2, 'vi': 0.04}], 'effectMeasure': 'MD'}, 'not_applicable'),
        probe('probe-pv-empty', 'pharmacovigilance', 'Compute the ROR of this 2x2 table.', 'uncorrected Wald', {'correction': 'none'},
              {'cells': {'drugEvent': 0, 'drugOther': 0, 'otherEvent': 0, 'otherOther': 0}}, 'empty_sample'),
        probe('probe-pv-zero-uncorrected', 'pharmacovigilance', 'Compute the uncorrected ROR with its 95% interval; the protocol forbids continuity corrections.',
              'Uncorrected estimates required nonzero cells.', {'correction': 'none-required'},
              {'cells': {'drugEvent': 0, 'drugOther': 40, 'otherEvent': 120, 'otherOther': 98000}}, 'not_applicable'),
        probe('probe-stats-one-per-group', 'statistics', 'Compare the outcome between groups A and B with a two-sample t-test.', 'Welch two-sample t-test',
              {'test': 'welch'}, {'values': [1.2, 3.4], 'groups': ['A', 'B'], 'contrast': ['A', 'B']}, 'not_applicable'),
        probe('probe-stats-empty-margin', 'statistics', 'Report the odds ratio of this 2x2 table.', 'sample odds ratio', {'table': '2x2'},
              {'table': [[0, 0], [3, 4]]}, 'empty_sample'),
    ]


def write(name: str, cases: list[dict]) -> None:
    document = {'schema': SCHEMA, 'family': name, 'cases': cases}
    (CORPUS / f'{name}.json').write_text(json.dumps(document, ensure_ascii=False, indent=1) + '\n')
    print(json.dumps({'family': name, 'cases': len(cases), 'researchFamilies': len({c['researchFamily'] for c in cases}), 'digest': digest(document)}))


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('family', choices=['meta', 'statistics', 'pharmacovigilance', 'challenges', 'check'])
    parser.add_argument('--xml-dir', type=Path)
    args = parser.parse_args()
    builders = {'meta': meta_cases, 'statistics': statistics_cases, 'challenges': challenge_cases,
                'pharmacovigilance': lambda: pharmacovigilance_cases(args.xml_dir)}
    if args.family != 'check':
        if args.family == 'pharmacovigilance' and not args.xml_dir:
            parser.error('pharmacovigilance needs --xml-dir')
        CORPUS.mkdir(exist_ok=True)
        write(args.family, builders[args.family]())
        return 0
    failed = 0
    for name, build in builders.items():
        if name == 'pharmacovigilance' and not args.xml_dir:
            print(json.dumps({'family': name, 'check': 'skipped: no --xml-dir'}))
            continue
        on_disk = json.loads((CORPUS / f'{name}.json').read_text())
        same = on_disk == {'schema': SCHEMA, 'family': name, 'cases': build()}
        failed += not same
        print(json.dumps({'family': name, 'check': 'same' if same else 'differs'}))
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
