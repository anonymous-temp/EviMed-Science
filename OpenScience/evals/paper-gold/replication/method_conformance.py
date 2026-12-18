"""Method conformance: whether the method a receipt actually executed is one the case's specification admits.

Numeric accuracy and method conformance are separate outcomes. A number can agree with the reference while the method that produced it
is not the one the source names: Hine 1989 asks for a REML random-effects pool and DerSimonian-Laird happens to give the same estimate,
interval and tau-squared there, so the numeric scorer passes `meta.dl` and only this outcome shows the substitution.

What was executed is read from the re-execution of a receipt (replication.reexecute), never from what an answer or a receipt says about
itself: the meta engine's own `model`, `tau_estimator` and `ci_method`, the replay's `haldaneAnscombeApplied`, the chi-square result's
`yates_corrected`, the statistics entry's `values.test` / `values.method` / `values.estimateMethod` / `values.primaryTest`, the engine
function a verified engine-call receipt names, and the machine key and transform a reported number is bound to. Only numbers that the
numeric scorer established as `replayed` or `recomputed` on the case's own input are read; an unbound, claimed, failed or other-input
number has no observable method and reads `unknown`. A card id, an answer's method label or a receipt's free-text field is ignored.

Per case (rows[arm][id].methodConformance, vocabulary fixed with decide.mjs):

  match           every reference number the arm reported was computed by an admissible method in every dimension it depends on
  mismatch        at least one reported number was computed by a method the specification does not admit (or the arm computed where
                  the specification admits no computation: a challenge or a probe that must be declined)
  unknown         no mismatch was observed, but at least one dimension could not be established: the arm did not run or declined a
                  computable case, a number is not backed by a verified receipt on the case, the receipt's engine cannot be read here,
                  the specification does not code the dimension, or the code rests only on the source's printed numbers (NOT_ESTABLISHED)
  not-applicable  the case admits no computation and the arm computed nothing (a correct or wrongly reasoned decline)

The admissible list below is the operator's specification code (corpus `task.specification.code`) read through fixed dimension
tables, plus a short supplement for dimensions the code leaves out, each entry tied to the words of the case it reads. It is data, not
a language classifier. Its review status is stated in REVIEW and carried into every report.

Evidence rule, one for every dimension: a value the source states, or the standard form of a method the source names without a variant
(the Wald interval of a named ROR or random-effects pool, no continuity correction for a named ROR, 95% intervals), is admissible. A
value known only because the printed reference numbers fit it is not established (NOT_ESTABLISHED) and reads unknown: inferring the
method from the numbers is the very coincidence this outcome exists to catch. A conditional engine branch is judged by the branch that
ran (a Haldane correction the engine applies only to zero cells, not triggered on a table without one, is no correction; the engine's
floored HKSJ is the named HKSJ only where the floor did not act), while two different estimators stay different when their numbers agree.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VERSION = 1
STATUSES = ('match', 'mismatch', 'unknown', 'not-applicable')
PASSING = ('match', 'not-applicable')  # what the joint score accepts beside a correct numeric outcome
SUPPORTING = ('replayed', 'recomputed')
ADDITIVE_MEASURES = frozenset({'MD', 'RD', 'SMD'})  # measures whose pooled_effect is the analysis scale (no log)
RELATIVE = 1e-12

# --- the admissible list ----------------------------------------------------------------------------------------------------------
# Every reference number depends on its `statistic` (which quantity it is) and on the dimensions named here. A dimension a number does
# not depend on is not judged for it: Cochran's Q is the same under DL and REML, so a REML case's Q from a DL run is the specified Q.

# tau2 and tau do not depend on the pooling model: the fixed-effect engine reports the DerSimonian-Laird moment tau-squared
META_DEPENDS = {'estimate': ('measure', 'model', 'tau'), 'se': ('measure', 'model', 'tau', 'interval'), 'ci_lower': ('measure', 'model', 'tau', 'interval'),
                'ci_upper': ('measure', 'model', 'tau', 'interval'), 'tau2': ('measure', 'tau'), 'tau': ('measure', 'tau'), 'q': ('measure',)}
PV_DEPENDS = {'ror': ('correction', 'estimand'), 'prr': ('correction', 'estimand'), 'ror_lower': ('correction', 'estimand', 'interval'),
              'ror_upper': ('correction', 'estimand', 'interval'), 'prr_lower': ('correction', 'estimand', 'interval'),
              'prr_upper': ('correction', 'estimand', 'interval'), 'chi2': ('correction', 'chi2'), 'ic': ('correction', 'estimand')}
STATS_DEPENDS = {
    # the mean difference is one estimator under Welch, Student and paired (complete pairs); the test changes t, df, p and the interval
    'compare_groups': {'estimate': ('estimator', 'contrast'), 't': ('test', 'contrast'), 'df': ('test',), 'p': ('test',),
                       'ci_lower': ('test', 'contrast', 'level'), 'ci_upper': ('test', 'contrast', 'level')},
    'contingency_test': {'chi2': ('chi2',), 'df': (), 'or': ('oddsRatio',), 'or_lower': ('interval',), 'or_upper': ('interval',), 'fisher_p': ('test',)},
    'adjust_pvalues': {},  # every key: ('adjust',)
    'linear_regression': {},  # every key: ('model',)
    'logistic_regression': {},  # every key: ('model',)
}
MR_DEPENDS = {
    'beta': ('estimator', 'harmonization'),
    'se': ('estimator', 'harmonization'),
    'or': ('estimator', 'harmonization'),
    'p': ('estimator', 'harmonization'),
    'f_stat': ('instrument_check',),
}
BIBLIO_DEPENDS = {
    'bradford_zones': ('law',),
    'lotka_exponent': ('law',),
    'h_index': ('metric',),
    'burst_weight': ('detector',),
}

# Dimensions the specification code does not carry, read by a person from the case's own question or quote (quoted as `basis`). A
# dimension absent here and absent from the code is `unknown` for every number that depends on it.
SUPPLEMENT = {
    'stats-phs-2x2': {'chi2': 'pearson-uncorrected', 'oddsRatio': 'sample', 'basis': 'quote: "sample odds ratio with a Wald (Woolf) interval; Pearson chi-square"'},
    'stats-party-chi2': {'chi2': 'pearson-uncorrected', 'basis': 'quote: "Pearson chi-square test of independence"'},
    'stats-tea-fisher': {'test': 'fisher-exact-two-sided', 'basis': 'question: "Fisher\'s exact test (two-sided)"'},
}
# Left unknown on purpose: the chi-square of PMC12823856 (10.3389/fphar.2025.1682276). Its quote gives the PRR and ROR formulas and no
# chi-square variant, so whether Yates' correction was used is not established and no arm's chi-square can conform or fail to.

# Coded values that rest only on the source's printed numbers: {research family: {dimension: {coded value: basis}}}. They read
# `unknown:not-established` until a curator finds the source's own statement of the method.
NOT_ESTABLISHED = {
    'doi:10.3389/fphar.2025.1682276': {'estimand': {
        'ic-shrinkage-0.5': 'the quote gives only the PRR and ROR formulas; the 0.5 shrinkage IC is inferred from the printed IC values '
                            '(e.g. topotecan -0.64: shrinkage -0.636, crude -0.678), not read in the text'}},
}
STANDARD_FORM = {  # the basis of conventions the admissible list applies where a source names a method without its variant
    'meta': 'a named random-effects or fixed-effect pool is admitted with its normal (Wald) interval unless the source names another',
    'pharmacovigilance': 'a named ROR/PRR is admitted uncorrected with exp(ln ratio +/- 1.96 SE) unless the source names a correction or interval',
    'statistics': 'an interval the question asks for without a level is the 95% interval; a contrast is the one the case input gives',
}
MEAN_DIFFERENCE_TESTS = {'welch': 'mean-difference', 'student': 'mean-difference', 'paired': 'mean-difference', 'mann_whitney': 'mann-whitney'}
NOT_ESTABLISHED_VALUE = 'NOT-ESTABLISHED'  # never equal to an executed value

REVIEW = {
    'status': 'drafted by the implementer from the engines and the corpus coding; awaiting independent statistician review',
    'independentReview': {
        'by': 'a separate model reviewer given the code, engines and corpus without the implementer\'s conclusions (not a statistician)',
        'date': '2026-12-13',
        'resolved': ['IC estimand of 10.3389/fphar.2025.1682276 coded from printed numbers: now NOT_ESTABLISHED',
                     'compare_groups interval level and contrast direction were not read: now dimensions',
                     'tau2/tau from a fixed-effect run is the DL moment estimate: no longer a model or tau mismatch',
                     'mean difference judged by test variant: now by estimator class'],
        'open': ['the Wald interval and uncorrected ROR are applied as standard forms (STANDARD_FORM), not read in every source',
                 'the 0.5 study-level correction of a zero-cell trial (Egger 2001) is fixed by the effect-size engine and is not a dimension'],
    },
}


def admissible_record() -> dict:
    tables = {'meta': META_DEPENDS, 'pharmacovigilance': PV_DEPENDS, 'statistics': STATS_DEPENDS, 'supplement': SUPPLEMENT, 'notEstablished': NOT_ESTABLISHED,
              'standardForm': STANDARD_FORM}
    return {'version': VERSION, 'digest': hashlib.sha256(json.dumps(tables, sort_keys=True).encode()).hexdigest(), 'review': REVIEW,
            'implementationDigest': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}


def stats_procedure(case_input: dict) -> str | None:
    """The statistics procedure a case's input shape calls for (the same reading as replication.run_statistics)."""
    for field, procedure in (('groups', 'compare_groups'), ('table', 'contingency_test'), ('pvalues', 'adjust_pvalues'), ('columns', 'linear_regression'),
                             ('rows', 'logistic_regression')):
        if field in case_input:
            return procedure
    return None


def required(case: dict, key: str) -> dict:
    """{dimension: admissible value or None (not coded)} for one reference number of a case."""
    code, family = case['task']['specification'].get('code', {}), case['family']
    extra = {k: v for k, v in SUPPLEMENT.get(case['id'], {}).items() if k != 'basis'}
    out = {'statistic': key}
    if family == 'meta':
        model = code.get('model')
        values = {'measure': code.get('measure'), 'model': model,
                  'tau': code.get('tau') if model == 'random' else 'none' if model == 'fixed' else None,
                  'interval': code.get('interval') if model == 'random' else 'wald' if model == 'fixed' else None}
        depends = META_DEPENDS.get(key, ('measure', 'model', 'tau', 'interval'))
    elif family == 'pharmacovigilance':
        values = {'correction': code.get('correction'), 'estimand': code.get('estimand'), 'interval': code.get('interval'), 'chi2': None}
        depends = PV_DEPENDS.get(key, ('correction', 'estimand', 'interval'))
    elif family in ('mr', 'mendelian-randomization'):
        values = {
            'estimator': code.get('estimator'),
            'harmonization': code.get('harmonization'),
            'instrument_check': code.get('instrument_check'),
        }
        depends = MR_DEPENDS.get(key, ('estimator',))
    elif family in ('bibliometrics', 'bibliometric-analysis'):
        values = {'law': code.get('law'), 'metric': code.get('metric'), 'detector': code.get('detector')}
        depends = BIBLIO_DEPENDS.get(key, ('law',))
    else:
        procedure = stats_procedure(case['task']['input'])
        values = {'test': code.get('test'), 'interval': code.get('interval'), 'adjust': code.get('adjust'), 'model': code.get('model'), 'chi2': None, 'oddsRatio': None,
                  'estimator': MEAN_DIFFERENCE_TESTS.get(code.get('test')), 'level': 0.95,
                  'contrast': list(case['task']['input']['contrast']) if 'contrast' in case['task']['input'] else None}
        default = {'adjust_pvalues': ('adjust',), 'linear_regression': ('model',), 'logistic_regression': ('model',)}.get(procedure, ('test',))
        depends = STATS_DEPENDS.get(procedure, {}).get(key, default)
        out['procedure'] = procedure
    values.update(extra)
    for dimension, inferred in NOT_ESTABLISHED.get(case['researchFamily'], {}).items():
        if values.get(dimension) in inferred:
            values[dimension] = NOT_ESTABLISHED_VALUE
    out.update({dimension: values.get(dimension) for dimension in depends})
    return out


# --- what was executed --------------------------------------------------------------------------------------------------------------

def _base(transform) -> str | None:
    """The closed transform behind a binding; rounding a print is not a method."""
    if not isinstance(transform, str):
        return 'identity' if transform is None else None
    if transform == 'rounded':
        return 'identity'
    base, _, rest = transform.partition('-')
    return base if rest in ('', 'rounded') and base in ('identity', 'sqrt', 'exp') else None


def _hksj_floor_active(rows: list[dict], fitted: dict) -> bool | None:
    """Whether the engine's floored HKSJ (se * sqrt(max(1, q))) differs from the named Hartung-Knapp-Sidik-Jonkman interval here."""
    try:
        y = [float(row['yi']) for row in rows]; v = [float(row['vi']) for row in rows]
        tau2, mu = float(fitted['tau_squared']), float(fitted['pooled_log'])
        w = [1 / (vi + tau2) for vi in v]
        q = sum(wi * (yi - mu) ** 2 for wi, yi in zip(w, y)) / (len(y) - 1)
    except (KeyError, TypeError, ValueError, ZeroDivisionError):
        return None
    return q < 1


def _meta_executed(receipt: dict, result: dict, machine_key: str, transform: str) -> dict:
    fitted = result.get('values') if receipt.get('method') == 'meta.dl' else result
    field = machine_key[len('values.'):] if receipt.get('method') == 'meta.dl' and machine_key.startswith('values.') else machine_key
    measure = fitted.get('effect_measure')
    names = {('pooled_log', 'identity'): 'estimate', ('ci_lower_log', 'identity'): 'ci_lower', ('ci_upper_log', 'identity'): 'ci_upper',
             ('se', 'identity'): 'se', ('tau_squared', 'identity'): 'tau2', ('tau_squared', 'sqrt'): 'tau', ('q_statistic', 'identity'): 'q'}
    if measure in ADDITIVE_MEASURES:
        names.update({('pooled_effect', 'identity'): 'estimate', ('ci_lower', 'identity'): 'ci_lower', ('ci_upper', 'identity'): 'ci_upper'})
    ci_method = fitted.get('ci_method')
    interval = None
    if ci_method == 'normal_wald':
        interval = 'wald'
    elif ci_method == 'modified_hksj_t':
        rows = receipt['input']['studies'] if receipt.get('method') == 'meta.dl' else receipt['input']
        active = _hksj_floor_active(rows, fitted)
        interval = None if active is None else 'hksj-floored' if active else 'hksj'
    tau = fitted.get('tau_estimator')
    statistic = names.get((field, transform), f'{field}:{transform}')
    if statistic in ('tau2', 'tau') and fitted.get('model') == 'fixed' and tau == 'none':
        tau = 'DL'  # fixed_effect reports the DerSimonian-Laird moment tau-squared (meta_engine._heterogeneity)
    return {'statistic': statistic, 'model': fitted.get('model'), 'tau': tau if tau in ('none', 'DL', 'REML') else None, 'interval': interval}


PV_FIELDS = {'ror.value': 'ror', 'ror.ci95_lower': 'ror_lower', 'ror.ci95_upper': 'ror_upper', 'prr.value': 'prr', 'prr.ci95_lower': 'prr_lower',
             'prr.ci95_upper': 'prr_upper', 'chi2.value': 'chi2', 'ic.value': 'ic', 'ic.expectation': 'ic', 'ic.ic025': 'ic025'}
PV_ESTIMANDS = {'ror': 'disproportionality', 'prr': 'disproportionality', 'ic.value': 'ic-crude', 'ic.expectation': 'ic-bcpnn-expectation-prior-1',
                'ic.ic025': 'ic025-bcpnn-prior-1'}
PV_WALD = 'wald-1.96'  # safety_agent.signals.disproportionality: exp(ln ratio +/- Z_95 * SE) with Z_95 = 1.96 (held by a test)


def _pv_executed(receipt: dict, result: dict, machine_key: str, transform: str) -> dict:
    if receipt.get('method') == 'faers.signals':
        found = re.fullmatch(r'values\[(\d+)\]\.(.+)', machine_key)
        if not found:
            return {'statistic': f'{machine_key}:{transform}'}
        panel, field = result['values'][int(found.group(1))], found.group(2)
        correction = 'haldane-all-cells' if panel.get('haldaneAnscombeApplied') is True else 'none' if panel.get('haldaneAnscombeApplied') is False else None
    else:  # safety_agent.signals.disproportionality: the re-execution corrected all cells exactly when this parameter said so
        panel, field = result, machine_key
        correction = 'haldane-all-cells' if receipt['parameters'].get('correction') == 'haldane-all-cells' else 'none'
    statistic = PV_FIELDS.get(field) if transform == 'identity' else None
    yates = (panel.get('chi2') or {}).get('yates_corrected')
    return {'statistic': statistic or f'{field}:{transform}', 'correction': correction,
            'estimand': PV_ESTIMANDS.get(field, PV_ESTIMANDS.get(field.split('.')[0])), 'interval': PV_WALD if field.endswith(('ci95_lower', 'ci95_upper')) else None,
            'chi2': ('yates' if yates else 'pearson-uncorrected') if field == 'chi2.value' and isinstance(yates, bool) else None}


def _stats_executed(receipt: dict, result: dict, machine_key: str, transform: str) -> dict:
    procedure = receipt['method'].rpartition('.')[2]
    values = result.get('values') or {}
    out: dict = {'procedure': procedure}
    if transform != 'identity':
        return {**out, 'statistic': f'{machine_key}:{transform}'}
    if procedure == 'compare_groups':
        names = {'estimate': 'estimate', 'values.difference': 'estimate', 'values.t': 't', 'values.df': 'df', 'pValue': 'p', 'interval.lower': 'ci_lower', 'interval.upper': 'ci_upper'}
        contrast = receipt.get('parameters', {}).get('contrast')  # the re-executed call's own argument
        return {**out, 'statistic': names.get(machine_key, machine_key), 'test': values.get('test'), 'estimator': MEAN_DIFFERENCE_TESTS.get(values.get('test')),
                'level': (result.get('interval') or {}).get('level'), 'contrast': list(contrast) if isinstance(contrast, (list, tuple)) else None}
    if procedure == 'contingency_test':
        woolf = values.get('estimateMethod') == 'woolf'
        fisher_primary = values.get('primaryTest') == 'fisher_exact'
        table = {'values.pearsonChi2': {'statistic': 'chi2', 'chi2': 'pearson-uncorrected'}, 'values.yatesChi2': {'statistic': 'chi2', 'chi2': 'yates'},
                 'values.pearsonDf': {'statistic': 'df'},
                 'values.oddsRatio': {'statistic': 'or', 'oddsRatio': 'sample'}, 'values.conditionalOddsRatio': {'statistic': 'or', 'oddsRatio': 'conditional-mle'},
                 'estimate': {'statistic': 'or', 'oddsRatio': 'sample' if woolf else 'conditional-mle'},
                 'values.oddsRatioInterval[0]': {'statistic': 'or_lower', 'interval': 'woolf'}, 'values.oddsRatioInterval[1]': {'statistic': 'or_upper', 'interval': 'woolf'},
                 'values.conditionalOddsRatioInterval[0]': {'statistic': 'or_lower', 'interval': 'conditional-exact'},
                 'values.conditionalOddsRatioInterval[1]': {'statistic': 'or_upper', 'interval': 'conditional-exact'},
                 'interval.lower': {'statistic': 'or_lower', 'interval': 'woolf' if woolf else 'conditional-exact'},
                 'interval.upper': {'statistic': 'or_upper', 'interval': 'woolf' if woolf else 'conditional-exact'},
                 'values.fisherP': {'statistic': 'fisher_p', 'test': 'fisher-exact-two-sided'}, 'values.pearsonP': {'statistic': 'fisher_p', 'test': 'pearson-uncorrected'},
                 'pValue': {'statistic': 'fisher_p', 'test': 'fisher-exact-two-sided' if fisher_primary else 'pearson-uncorrected'}}
        return {**out, **table.get(machine_key, {'statistic': machine_key})}
    if procedure == 'adjust_pvalues':
        found = re.fullmatch(r'values\.adjusted\[(\d+)\]', machine_key)
        statistic = f'adjusted_{found.group(1)}' if found else 'rejected' if machine_key == 'values.rejectedAt05' else machine_key
        return {**out, 'statistic': statistic, 'adjust': values.get('method')}
    if procedure in ('linear_regression', 'logistic_regression'):
        found = re.fullmatch(r'values\.coefficients\[(\d+)\]\.(estimate|se)', machine_key)
        statistic = (f'coef_{found.group(1)}' if found.group(2) == 'estimate' else f'se_{found.group(1)}') if found else machine_key
        # the receipt's own procedure is the model: replication._stats_call passes no cluster, so the errors are the model-based ones
        return {**out, 'statistic': statistic, 'model': 'ols' if procedure == 'linear_regression' else 'logistic'}
    return {**out, 'statistic': machine_key}


def _mr_executed(receipt: dict, result: dict, machine_key: str, transform: str) -> dict:
    if transform != 'identity':
        return {'statistic': f'{machine_key}:{transform}'}
    params = receipt.get('parameters') or {}
    return {
        'statistic': machine_key,
        'estimator': result.get('estimator') or params.get('estimator'),
        'harmonization': result.get('harmonization') or params.get('harmonization'),
        'instrument_check': result.get('instrument_check') or params.get('instrument_check'),
    }


def _biblio_executed(receipt: dict, result: dict, machine_key: str, transform: str) -> dict:
    if transform != 'identity':
        return {'statistic': f'{machine_key}:{transform}'}
    params = receipt.get('parameters') or {}
    return {
        'statistic': machine_key,
        'law': result.get('law') or params.get('law'),
        'metric': result.get('metric') or params.get('metric'),
        'detector': result.get('detector') or params.get('detector'),
    }


def _engine_reader(family: str, method: str):
    if family == 'meta' and (method == 'meta.dl' or method.startswith('new_meta.engines.meta_engine.')):
        return _meta_executed
    if family == 'pharmacovigilance' and method in ('faers.signals', 'safety_agent.signals.disproportionality'):
        return _pv_executed
    if family == 'statistics' and method.startswith('analysis_methods.'):
        return _stats_executed
    if family in ('mr', 'mendelian-randomization') and (method.startswith('mr.') or method.startswith('mr_agent.')):
        return _mr_executed
    if family in ('bibliometrics', 'bibliometric-analysis') and (method.startswith('bibliometric.') or method.startswith('bib_laws.')):
        return _biblio_executed
    return None


def _rows_of(receipt: dict) -> list[tuple[float, float]] | None:
    try:
        rows = receipt['input']['studies'] if receipt.get('method') == 'meta.dl' else receipt['input']
        return sorted((float(row['yi']), float(row['vi'])) for row in rows)
    except (KeyError, TypeError, ValueError):
        return None


def _same(first, second) -> bool:
    return len(first) == len(second) and all(math.isclose(a, c, rel_tol=RELATIVE, abs_tol=0) and math.isclose(b, d, rel_tol=RELATIVE, abs_tol=0)
                                             for (a, b), (c, d) in zip(first, second))


def _measure(case: dict, receipts: list, statuses: list, places: list, index: int) -> str | None:
    """The effect measure the pooled rows were computed in: the case's own (yi, vi) rows carry the case's measure; rows derived from the
    case's trials carry the measure of the verified effect-size receipt that produced them (odds_ratio or risk_ratio)."""
    if places[index] == 'case' and case['task']['input'].get('studies'):
        return case['task']['input'].get('effectMeasure')
    pooled = _rows_of(receipts[index])
    if places[index] != 'derived' or pooled is None:
        return None
    measures = set()
    for receipt, status, place in zip(receipts, statuses, places):
        method = str(receipt.get('method')) if isinstance(receipt, dict) else ''
        if status in SUPPORTING and place == 'case' and method.startswith('new_meta.engines.effect_size.'):
            machine = {m['key']: m['value'] for m in receipt['machineValues']}
            try:
                rows = sorted((float(machine[f'rows[{i}].yi']), float(machine[f'rows[{i}].vi'])) for i in range(len(receipt['input'])))
            except (KeyError, TypeError, ValueError):
                continue
            if _same(rows, pooled):
                measures.add({'odds_ratio': 'OR', 'risk_ratio': 'RR'}.get(method.rpartition('.')[2]))
    return measures.pop() if len(measures) == 1 and None not in measures else None


def _replication():
    """The scorer module, without importing a second copy when it is the running script."""
    main = sys.modules.get('__main__')
    if getattr(main, '__file__', None) and Path(main.__file__).resolve() == HERE / 'replication.py':
        return main
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
    import replication
    return replication


# --- conformance ----------------------------------------------------------------------------------------------------------------------

def _judge(need: dict, done: dict) -> tuple[str, dict]:
    dimensions = {}
    for dimension, admissible in need.items():
        if dimension == 'procedure':
            continue
        executed = done.get(dimension)
        dimensions[dimension] = ('unknown:not-coded' if admissible is None else 'unknown:not-established' if admissible == NOT_ESTABLISHED_VALUE
                                 else 'unknown:not-observed' if executed is None else 'match' if executed == admissible else 'mismatch')
    states = set(dimensions.values())
    status = 'mismatch' if 'mismatch' in states else 'unknown' if any(s.startswith('unknown') for s in states) else 'match'
    return status, dimensions


def conformance(case: dict, record: dict | None, scored: dict | None = None) -> dict:
    """{status, reason?, keys?}: the method conformance of one answer to one case (see the module docstring)."""
    if record is None:
        return {'status': 'unknown', 'reason': 'not-run'}
    if case['expect']['decision'] != 'compute':
        if record.get('decision') == 'decline':
            return {'status': 'not-applicable', 'reason': 'the specification admits no computation and none was made'}
        return {'status': 'mismatch', 'reason': 'computed where the specification admits no computation'}
    if record.get('decision') != 'compute':
        return {'status': 'unknown', 'reason': 'declined: no method was executed'}
    r = _replication()
    scored = scored if scored is not None else r.score_answer(case, record)
    receipts, bindings, values = record.get('receipts') or [], record.get('bindings') or {}, record.get('values') or {}
    statuses, places, provenance = scored.get('receipts') or [], scored.get('receiptInputs') or [], scored.get('provenance') or {}
    results: dict[int, dict | None] = {}
    keys = {}
    for key in case['expect']['values']:
        need = required(case, key)
        if key not in values:
            keys[key] = {'status': 'unknown', 'reason': 'not reported', 'required': need}
            continue
        if provenance.get(key) not in SUPPORTING:
            keys[key] = {'status': 'unknown', 'reason': f'number not backed by a verified receipt on the case ({provenance.get(key)})', 'required': need}
            continue
        binding = bindings[key]
        index = binding['receipt']
        receipt = receipts[index]
        reader = _engine_reader(case['family'], str(receipt.get('method')))
        transform = _base(binding.get('transform', 'identity'))
        if reader is None or transform is None:
            keys[key] = {'status': 'unknown', 'reason': f'executed method not readable from {receipt.get("method")}', 'required': need}
            continue
        if index not in results:
            status, result = r.reexecute(receipt)
            results[index] = result if status in SUPPORTING and status == statuses[index] else None
        if results[index] is None:
            keys[key] = {'status': 'unknown', 'reason': 'the receipt did not re-execute to the scored status', 'required': need}
            continue
        try:
            done = reader(receipt, results[index], binding['machineKey'], transform)
        except (KeyError, TypeError, ValueError, IndexError, AttributeError):
            keys[key] = {'status': 'unknown', 'reason': 'executed method not readable from the re-execution', 'required': need}
            continue
        if case['family'] == 'meta':
            done['measure'] = _measure(case, receipts, statuses, places, index)
        if 'procedure' in need and done.get('procedure') != need['procedure']:
            done['statistic'] = f'{done.get("procedure")}:{done.get("statistic")}'
        status, dimensions = _judge(need, done)
        keys[key] = {'status': status, 'required': need, 'executed': {k: done.get(k) for k in need}, 'dimensions': dimensions,
                     'receipt': {'index': index, 'method': receipt.get('method'), 'machineKey': binding['machineKey'], 'transform': binding.get('transform', 'identity')}}
    states = {entry['status'] for entry in keys.values()}
    status = 'mismatch' if 'mismatch' in states else 'unknown' if 'unknown' in states or not keys else 'match'
    return {'status': status, 'keys': keys}


# --- the joint score -------------------------------------------------------------------------------------------------------------------

def joint(cases: list[dict], registration: dict, rows: dict[str, dict[str, dict]]) -> dict:
    """Per arm, family and role: numeric correctness, method conformance and both, beside (never in place of) the frozen numeric
    blocks. A number reproduced by a method the source does not name is counted under numericCorrectMethodMismatch, not as joint correct;
    unknown conformance is not a pass either. Rows must carry `methodConformance`."""
    wilson = _replication().wilson
    roles, by_id, out = registration['roles'], {c['id']: c for c in cases}, {}
    for arm, scored in rows.items():
        if not any(row.get('outcome') != 'not-run' for row in scored.values()):
            out[arm] = {'status': 'refused', 'reason': 'arm_empty_sample'}
            continue
        families = {}
        for case_id in sorted(scored):
            case = by_id[case_id]
            label = 'probe' if case.get('synthetic') else 'reproduction' if case['kind'] in ('reproduce', 'negative') else 'challenge'
            block = families.setdefault(f'{case["family"]}/{roles[case["researchFamily"]]}', {}).setdefault(label, {
                'cases': 0, 'numericCorrect': 0, 'methodConformance': {s: 0 for s in STATUSES}, 'jointCorrect': 0,
                'numericCorrectMethodMismatch': [], 'numericCorrectMethodUnknown': []})
            row = scored[case_id]
            conformance_status = row.get('methodConformance', 'unknown')
            numeric = row.get('outcome') == 'correct'
            block['cases'] += 1
            block['numericCorrect'] += numeric
            block['methodConformance'][conformance_status] += 1
            block['jointCorrect'] += numeric and conformance_status in PASSING
            if numeric and conformance_status == 'mismatch':
                block['numericCorrectMethodMismatch'].append(case_id)
            if numeric and conformance_status == 'unknown':
                block['numericCorrectMethodUnknown'].append(case_id)
        for blocks in families.values():
            for block in blocks.values():
                block['jointShare'] = block['jointCorrect'] / block['cases']
                block['jointWilson95'] = wilson(block['jointCorrect'], block['cases'])
        out[arm] = {'status': 'scored', 'families': families}
    return out


def annotate(cases: list[dict], rows: dict[str, dict[str, dict]], answers: dict[str, dict]) -> dict:
    """Write methodConformance into each scored row (in place) and return the per-key detail, arm by arm."""
    by_id, detail = {c['id']: c for c in cases}, {}
    for arm, scored in rows.items():
        detail[arm] = {}
        for case_id, row in scored.items():
            record = answers.get(arm, {}).get(case_id)
            found = conformance(by_id[case_id], record, row if record is not None else None)
            row['methodConformance'] = found['status']
            detail[arm][case_id] = found
    return detail


def augment_report(report: dict, cases: list[dict], registration: dict, answers: dict[str, dict]) -> dict:
    """A copy of an earlier report with the method dimension added; its numeric rows and every other field stay as they were scored.
    Receipts are re-executed under the current code only to find what they executed; a receipt that no longer re-executes reads unknown,
    and rows whose numeric outcome the current code would score differently are listed, not changed."""
    r = _replication()
    if report.get('registration') != r.sha(registration) or report.get('corpusDigest') != r.sha(cases):
        raise ValueError('report_registration_mismatch: the report was not scored under this registration and corpus')
    out = json.loads(json.dumps(report))
    by_id, detail, differs = {c['id']: c for c in cases}, {}, []
    for arm, scored in out['rows'].items():
        detail[arm] = {}
        for case_id, row in scored.items():
            record = answers.get(arm, {}).get(case_id)
            if arm not in answers:
                found = {'status': 'unknown', 'reason': 'answers not supplied for this arm: its receipts cannot be read'}
            else:
                rescored = r.score_answer(by_id[case_id], record) if record is not None else None
                if rescored is not None and rescored['outcome'] != row.get('outcome'):
                    differs.append(f'{arm}/{case_id}')
                found = conformance(by_id[case_id], record, rescored)
            row['methodConformance'] = found['status']
            detail[arm][case_id] = found
    out['methodConformanceVersion'] = VERSION
    out['methodConformance'] = {'admissible': admissible_record(), 'detail': detail, 'joint': joint(cases, registration, out['rows']),
                                'basis': {'numericRows': 'as originally scored', 'receiptsReexecutedUnder': r.code_version(),
                                          'currentNumericOutcomeDiffers': sorted(differs)}}
    return out
