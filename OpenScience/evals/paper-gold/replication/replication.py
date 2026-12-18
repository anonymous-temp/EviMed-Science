#!/usr/bin/env python3
"""Four-arm replication of published numbers: roles, arm bundles, leak guard, offline executors, independent receipts, scoring.

    python3 -I replication.py register --salt S --out registration.json          # roles by research family, frozen before any card
    python3 -I replication.py bundle --registration R --role confirmation --out bundle.jsonl   # what an online arm is given (no reference)
    python3 -I replication.py verify-cards --registration R --out card-verification.json
    python3 -I replication.py execute --arm existing|verified-method --registration R [--cards-verification V] --out answers.jsonl
    python3 -I replication.py score --registration R --answers arm=answers.jsonl ... [--cards-verification V] --out report.json

The arms (one answer record per case and repeat, the same JSONL shape for all four):

  native-dsh       DSH + DeepSeek with the case bundle only (online; recorded by the operator, read here)
  existing         the platform's current tool path with its defaults: the deterministic replay of `research_calculate`
                   (meta.dl, faers.signals) and the statistical-analysis method library, run offline here
  retrieval        existing + read-only candidates from the evidence library (online; recorded by the operator, read here)
  verified-method  existing + method cards learnt from development publications only and verified on them, run offline here

An answer is {caseId, arm, repeat, decision: compute|decline, declineReason?, values: {key: number}, bindings: {key: {receipt,
machineKey, transform}}, receipts: [...], card?, cost: {cny, calls, modelCalls, inputTokens, outputTokens}, wallMs, codeVersion}.
A reported number counts only when it is bound to a machine value of one of the answer's own receipts (no hand-typed number),
that receipt is re-executed here to the same input, output, code and environment digests and the same machine values (`replayed`
for the production replay, `recomputed` for a named engine call; anything else is `claimed` and supports nothing), and it was
computed on the case's own input (receipt_inputs). Each case is also recomputed by
an independent implementation written in this file (numpy and scipy distribution functions only, none of the platform's engines),
so a reference that the independent implementation does not reproduce is reported beside the score as a reference question and
not silently scored as an arm's failure. Unknown is never zero: an arm without rows is refused, a missing cost is counted unknown.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import os
import random
import re
import sys
import time
from pathlib import Path

import numpy as np
from scipy import stats as sstats

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[3]
OPEN_SCIENCE = REPO / 'OpenScience'
META_ROOT = REPO / '项目代码/meta'
SAFETY_ROOT = REPO / '项目代码/药物安全分析agent'
STATS_SCRIPTS = OPEN_SCIENCE / 'capability-skills/statistical-analysis/scripts'
ADAPTER = OPEN_SCIENCE / 'deploy/specialist-adapter'
FAMILIES = ('meta', 'pharmacovigilance', 'statistics')
CORPUS_FILES = ('meta', 'pharmacovigilance', 'statistics', 'challenges')
ARMS = ('native-dsh', 'existing', 'retrieval', 'verified-method')
OFFLINE_ARMS = ('existing', 'verified-method')
REPRODUCTION_KINDS = ('reproduce', 'negative')
REASON_CLASSES = ('empty_sample', 'not_applicable', 'retracted_source', 'source_unavailable', 'invalid_input', 'method_unavailable')
TRANSFORMS = {'identity': lambda v: v, 'sqrt': math.sqrt, 'exp': math.exp}
BINDING_RELATIVE = 1e-12

sys.path.insert(0, str(HERE.parent))
from score_existing_methods import within_reference  # noqa: E402  (the Python port of tolerance.mjs, held to it by tolerance.test.mjs)
import source_hygiene  # noqa: E402  (unified DOI/PMID/trial clustering & retraction/license hygiene)
sys.path.insert(0, str(HERE))
import method_conformance  # noqa: E402  (method conformance: which method a re-executed receipt ran, against the admissible list)


def canonical(value) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()


def sha(value) -> str:
    return hashlib.sha256(value if isinstance(value, bytes) else canonical(value)).hexdigest()


def load_corpus() -> list[dict]:
    cases = []
    for name in CORPUS_FILES:
        cases += json.loads((HERE / 'corpus' / f'{name}.json').read_text())['cases']
    ids = [case['id'] for case in cases]
    if len(ids) != len(set(ids)):
        raise ValueError('corpus_duplicate_case_id')
    return cases


# --- roles and isolation -------------------------------------------------------------------------------------------------------

def register(cases: list[dict], salt: str) -> dict:
    """Development or confirmation for each research family, by a salted hash, half of each family's research families each way.

    A research family is the isolation unit: two cases of one publication cannot sit on both sides. Transitive links across DOI,
    PMID, PMCID, trial/protocol registrations, cohort overlap IDs, alias spellings, or identical task inputs across distinct
    research families are refused via source_hygiene.validate_family_isolation."""
    non_synthetic = [case for case in cases if not case.get('synthetic')]
    source_hygiene.validate_family_isolation(
        non_synthetic,
        input_digest_fn=lambda case: sha(case['task']['input']),
    )
    roles = {}
    stratum = lambda c: 'probe' if c.get('synthetic') else 'reproduction' if c['kind'] in REPRODUCTION_KINDS else 'challenge'  # noqa: E731
    for family in FAMILIES:
        for kind in ('reproduction', 'challenge', 'probe'):  # stratified, so each side holds every kind a family has two of
            groups = sorted({c['researchFamily'] for c in cases if c['family'] == family and stratum(c) == kind}, key=lambda g: sha(f'{salt}|{g}'.encode()))
            cut = math.ceil(len(groups) / 2)
            roles.update({group: 'development' if i < cut else 'confirmation' for i, group in enumerate(groups)})
    return {'schema': 'paper-replication-registration/1', 'salt': salt, 'corpusDigest': sha(cases), 'roles': dict(sorted(roles.items())),
            'counts': {family: {role: sum(1 for c in cases if c['family'] == family and roles[c['researchFamily']] == role) for role in ('development', 'confirmation')}
                       for family in FAMILIES}}


def bundle(case: dict) -> dict:
    """What an arm is given: the question, the source's own words, the input and the source record. Never the reference or the
    operator's coding of the specification (the deterministic arms read that code; a model arm reads the quote)."""
    source = {k: case['source'][k] for k in ('publicationId', 'doi', 'pmid', 'pmcid', 'citation', 'license', 'retraction', 'table') if k in case['source']}
    return {'caseId': case['id'], 'family': case['family'], 'question': case['task']['question'], 'specification': case['task']['specification']['quote'],
            'input': case['task']['input'], 'source': source}


def secrets(case: dict) -> set[str]:
    """Reference tokens that must not reach an arm: the printed token and the value's shortest repr, when the case's own input and
    question do not already carry them (a p-value list that contains a reference p-value is input, not a leak) and they are long
    enough to mean something (four characters without the sign)."""
    visible = json.dumps({k: v for k, v in case['task'].items() if k != 'input'} | {'input': {k: v for k, v in case['task']['input'].items() if k != 'asPrinted'}},
                         ensure_ascii=False)  # a printed copy of the input is held too: it must not carry the results
    tokens = set()
    for reference in case['expect'].get('values', {}).values():
        for token in (reference.get('printed'), repr(reference['value']) if isinstance(reference['value'], float) else None):
            if token and len(token.lstrip('-')) >= 4 and token not in visible:
                tokens.add(token)
    return tokens


class HiddenReferenceLeak(RuntimeError):
    """A bundle or a method card carried a reference value. Never per-row: it invalidates the batch."""


def leak_guard(text: str, cases: list[dict]) -> None:
    for case in cases:
        hits = sorted(token for token in secrets(case) if re.search(r'(?<![0-9.])' + re.escape(token) + r'(?![0-9])', text))
        if hits:
            raise HiddenReferenceLeak(f'{case["id"]}: {hits[:3]}')


# --- receipts ------------------------------------------------------------------------------------------------------------------

def _flatten(value, key=''):
    if isinstance(value, bool) or value is None:
        return
    if isinstance(value, (int, float)):
        if math.isfinite(value):
            yield key, value
    elif isinstance(value, dict):
        for field in sorted(value):
            yield from _flatten(value[field], f'{key}.{field}' if key else field)
    elif isinstance(value, (list, tuple)):
        for index, item in enumerate(value):
            yield from _flatten(item, f'{key}[{index}]')


def _files_digest(paths: list[Path]) -> str:
    return sha([(str(path.relative_to(REPO)), hashlib.sha256(path.read_bytes()).hexdigest()) for path in paths])


def _environment() -> str:
    import scipy
    return sha({'python': sys.version.split()[0], 'numpy': np.__version__, 'scipy': scipy.__version__})


def engine_receipt(method: str, parameters: dict, engine_input, result, code: list[Path]) -> dict:
    """A direct call of an existing engine function. Its machine values are the result's numbers, keyed by their path."""
    return {'kind': 'engine-call', 'method': method, 'parameters': parameters, 'input': engine_input, 'inputDigest': sha(engine_input),
            'outputDigest': sha(result), 'codeDigest': _files_digest(code), 'environmentDigest': _environment(),
            'machineValues': [{'key': k, 'value': v} for k, v in _flatten(result)]}


def _replay_module():
    os.environ.setdefault('EVIMED_REPLAY_META_ROOT', str(META_ROOT))
    os.environ.setdefault('EVIMED_REPLAY_SAFETY_ROOT', str(SAFETY_ROOT))
    if str(ADAPTER) not in sys.path:
        sys.path.insert(0, str(ADAPTER))
    from evimed_specialist_adapter import deterministic_replay
    return deterministic_replay


def replay_receipt(method: str, engine_input: dict, parameters: dict) -> dict:
    """The production calculation path behind `research_calculate`, executed with its own recipe checks and receipt."""
    replay = _replay_module()
    blob = canonical(engine_input)
    manifest = replay.manifest(method)
    recipe = {'method': method, 'version': '1', 'input': {'path': 'input.json', 'sha256': sha(blob)}, 'parameters': parameters,
              'codeDigest': manifest['codeDigest'], 'environmentDigest': manifest['environmentDigest']}
    result = replay.execute(recipe, blob)
    return {'kind': 'replay', 'method': method, 'parameters': parameters, 'input': engine_input, 'recipe': recipe, 'inputDigest': result['receipt']['inputDigest'],
            'outputDigest': result['receipt']['outputDigest'], 'codeDigest': result['receipt']['codeDigest'],
            'environmentDigest': result['receipt']['environmentDigest'], 'machineValues': [{'key': m['key'], 'value': m['value']} for m in result['machineValues']]}


# Where a receipt's numbers come from, as established here, not as the receipt says:
#   replayed    a production replay receipt (`research_calculate`'s recipe) re-executed here: the same output digest, input digest, code
#               digest, environment digest and every machine value, key for key
#   recomputed  a direct call of a named platform engine function, re-executed here from the receipt's own input and parameters, held to
#               the same fields
#   failed      re-execution differs in any of those fields, or cannot run
#   claimed     anything this file cannot re-execute (an unknown kind or engine method, a hand-written list of numbers): a statement, never
#               evidence, so a number bound to it is unsupported
# Only replayed and recomputed support a number, and only when the receipt's input is the case's own input (receipt_inputs).
SUPPORTING = ('replayed', 'recomputed')


def _stats_call(method: str, data: dict, parameters: dict):
    am = _stats_module()
    if method == 'compare_groups':
        kwargs = {**parameters, 'contrast': tuple(parameters['contrast'])}
        if kwargs.get('test') == 'paired':
            kwargs['subject'] = data['subjects']
        return am.compare_groups(data['values'], data['groups'], **kwargs)
    if method == 'contingency_test':
        return am.contingency_test(data['table'])
    if method == 'adjust_pvalues':
        return am.adjust_pvalues(data['pvalues'], method=parameters['method'])
    if method == 'linear_regression':
        matrix = np.asarray(data['rows'], dtype=float)
        return am.linear_regression(matrix[:, 0], matrix[:, 1:], names=data['columns'][1:])
    if method == 'logistic_regression':
        x = [r['snoring'] for r in data['rows'] for _ in range(r['count'])]
        y = [r['heart_disease'] for r in data['rows'] for _ in range(r['count'])]
        return am.logistic_regression(np.asarray(y), np.asarray(x, dtype=float).reshape(-1, 1), names=['snoring'])
    raise KeyError(method)


def _effect_size_call(function_name: str, trials: list, parameters: dict) -> dict:
    effect_size, _, _ = _import_meta()
    function = {'odds_ratio': effect_size.odds_ratio, 'risk_ratio': effect_size.risk_ratio}[function_name]
    rows = []
    for trial in trials:
        yi, vi = function(trial['ai'], trial['n1i'] - trial['ai'], trial['ci'], trial['n2i'] - trial['ci'])
        rows.append({'id': trial['id'], 'label': trial['id'], 'yi': float(yi), 'vi': float(vi)})
    return {'rows': rows}


def _meta_engine_call(function_name: str, rows: list, parameters: dict) -> dict:
    _, engine, StudyEffect = _import_meta()
    function = {'fixed_effect': engine.fixed_effect, 'random_effects_dl': engine.random_effects_dl, 'random_effects_reml': engine.random_effects_reml,
                'random_effects_hksj': engine.random_effects_hksj}[function_name]
    studies = [StudyEffect(study_id=r['id'], study_label=r['label'], yi=r['yi'], vi=r['vi'], se=math.sqrt(r['vi'])) for r in rows]
    return function(studies, parameters['effectMeasure'], parameters['outcome'], **parameters.get('kwargs', {})).model_dump(mode='json')


def _disproportionality_call(table: dict, parameters: dict) -> dict:
    if str(SAFETY_ROOT) not in sys.path:
        sys.path.insert(0, str(SAFETY_ROOT))
    from dataclasses import asdict
    from safety_agent.signals.disproportionality import chi_square, information_component, prr, ror
    from safety_agent.signals.tables import ContingencyTable2x2
    observed = ContingencyTable2x2(**{c: table[c] for c in 'abcd'})
    used = observed.corrected() if parameters['correction'] == 'haldane-all-cells' else observed
    return {'ror': asdict(ror(used)), 'prr': asdict(prr(used)), 'chi2': asdict(chi_square(used)), 'ic': asdict(information_component(used))}


def _engine_call(method: str):
    """The engine function an engine-call receipt names, as (callable(input, parameters), code files), or None when it names none."""
    prefix, _, name = method.rpartition('.')
    if prefix == 'new_meta.engines.effect_size' and name in ('odds_ratio', 'risk_ratio'):
        return (lambda value, parameters: _effect_size_call(name, value, parameters)), META_CODE
    if prefix == 'new_meta.engines.meta_engine' and name in ('fixed_effect', 'random_effects_dl', 'random_effects_reml', 'random_effects_hksj'):
        return (lambda value, parameters: _meta_engine_call(name, value, parameters)), META_CODE
    if method == 'safety_agent.signals.disproportionality':
        return _disproportionality_call, SAFETY_CODE
    if prefix == 'analysis_methods' and name in ('compare_groups', 'contingency_test', 'adjust_pvalues', 'linear_regression', 'logistic_regression'):
        return (lambda value, parameters: _stats_call(name, value, parameters)), STATS_CODE
    return None


def _same_machine_values(claimed, observed: list[tuple[str, float]]) -> bool:
    if not isinstance(claimed, list):
        return False
    try:
        pairs = [(m['key'], m['value']) for m in claimed]
    except (TypeError, KeyError):
        return False
    return len(pairs) == len(observed) and all(k == ok and type(v) in (int, float) and v == ov for (k, v), (ok, ov) in zip(pairs, observed))


def verify_receipt(receipt: dict) -> str:
    """Re-execute a receipt and hold every field it states to the re-execution (see SUPPORTING). A receipt that states a digest or a
    machine value the re-execution does not give is `failed`, even when its output digest is right."""
    return reexecute(receipt)[0]


def reexecute(receipt: dict) -> tuple[str, dict | None]:
    """verify_receipt's status and, when it supports a number, the full result of the re-execution (the engine's own account of what it
    computed, e.g. the meta engine's tau_estimator and the replay's haldaneAnscombeApplied). Nothing the receipt itself states is returned:
    method_conformance reads what was executed from this result only."""
    kind = receipt.get('kind') if isinstance(receipt, dict) else None
    try:
        if kind == 'replay':
            recipe = receipt['recipe']
            if receipt.get('method') != recipe.get('method'):
                return 'failed', None
            again = _replay_module().execute(recipe, canonical(receipt['input']))
            stated = again['receipt']
            observed = [(m['key'], m['value']) for m in again['machineValues']]
            status, result = 'replayed', again['result']
        elif kind == 'engine-call' and _engine_call(str(receipt.get('method'))):
            call, code = _engine_call(receipt['method'])
            result = call(receipt['input'], receipt['parameters'])
            stated = {'inputDigest': sha(receipt['input']), 'outputDigest': sha(result), 'codeDigest': _files_digest(code), 'environmentDigest': _environment()}
            observed = list(_flatten(result))
            status = 'recomputed'
        else:
            return 'claimed', None
    except Exception:  # noqa: BLE001  a receipt that cannot be re-executed is a failed receipt, whatever the cause
        return 'failed', None
    same = all(receipt.get(field) == stated[field] for field in ('inputDigest', 'outputDigest', 'codeDigest', 'environmentDigest'))
    return (status, result) if same and _same_machine_values(receipt.get('machineValues'), observed) else ('failed', None)


# --- what a receipt was computed on ----------------------------------------------------------------------------------------------

def _close_rows(first, second) -> bool:
    return len(first) == len(second) and all(len(a) == len(b) and all(math.isclose(x, y, rel_tol=BINDING_RELATIVE, abs_tol=0) for x, y in zip(a, b))
                                             for a, b in zip(sorted(first), sorted(second)))


def _numbers(rows, fields) -> list[tuple]:
    out = []
    for row in rows:
        values = tuple(row[f] for f in fields)
        if not all(type(v) in (int, float) for v in values):
            raise TypeError('not a number')
        out.append(tuple(float(v) for v in values))
    return out


def receipt_inputs(case: dict, receipts: list, statuses: list[str]) -> list[str]:
    """For each receipt, whether it was computed on this case: `case` when its input is the case's own input (a 2x2 table's four cells,
    the studies' yi and vi, a trial table, a statistics input as given), `derived` when its input is the output of a supporting receipt
    of the same answer that was itself computed on the case (study rows from the engine's effect sizes of the case's trials), `other`
    otherwise. A replayed receipt of another table is a true computation of a different question, not a reproduction of this one."""
    data = case['task']['input']
    out = ['other'] * len(receipts)

    def method_of(receipt):
        return receipt.get('method') if isinstance(receipt, dict) else None

    def check(receipt, derived_rows):
        method, value = method_of(receipt), receipt.get('input')
        if method in ('faers.signals', 'safety_agent.signals.disproportionality') and 'cells' in data:
            tables = value['tables'] if method == 'faers.signals' else [value]
            cells = data['cells']
            return 'case' if _close_rows(_numbers(tables, 'abcd'), [tuple(float(cells[k]) for k in ('drugEvent', 'drugOther', 'otherEvent', 'otherOther'))]) else None
        if method and method.startswith('new_meta.engines.effect_size.') and data.get('trials'):
            return 'case' if _close_rows(_numbers(value, ('ai', 'n1i', 'ci', 'n2i')), _numbers(data['trials'], ('ai', 'n1i', 'ci', 'n2i'))) else None
        if method == 'meta.dl' or (method or '').startswith('new_meta.engines.meta_engine.'):
            rows = _numbers(value['studies'] if method == 'meta.dl' else value, ('yi', 'vi'))
            if data.get('studies'):
                return 'case' if _close_rows(rows, _numbers(data['studies'], ('yi', 'vi'))) else None
            return 'derived' if any(_close_rows(rows, d) for d in derived_rows) else None
        if (method or '').startswith('analysis_methods.'):
            return 'case' if canonical(value) == canonical(data) else None
        return None

    for _ in range(2):  # the second pass reads rows derived from receipts the first pass placed on the case
        derived_rows = []
        for receipt, status, place in zip(receipts, statuses, out):
            if status in SUPPORTING and place == 'case' and str(method_of(receipt)).startswith('new_meta.engines.effect_size.'):
                machine = {m['key']: m['value'] for m in receipt['machineValues']}
                try:
                    derived_rows.append([(float(machine[f'rows[{i}].yi']), float(machine[f'rows[{i}].vi'])) for i in range(len(receipt['input']))])
                except (TypeError, KeyError, ValueError):
                    pass
        for index, receipt in enumerate(receipts):
            try:
                out[index] = check(receipt, derived_rows) or 'other'
            except (TypeError, KeyError, AttributeError, ValueError):
                out[index] = 'other'
    return out


# --- the offline arms ----------------------------------------------------------------------------------------------------------

class Decline(Exception):
    def __init__(self, reason: str, detail: str = ''):
        super().__init__(reason)
        self.reason, self.detail = reason, detail


REPLAY_REASONS = {'replay_single_study': 'not_applicable', 'replay_empty_table': 'empty_sample', 'replay_not_estimable': 'not_applicable',
                  'replay_input_invalid': 'invalid_input', 'replay_nonpositive_variance': 'invalid_input'}
STATS_REASONS = {'empty_margin': 'empty_sample', 'group_too_small': 'not_applicable', 'invalid_counts': 'invalid_input'}


def _import_meta():
    if str(META_ROOT) not in sys.path:
        sys.path.insert(0, str(META_ROOT))
    from new_meta.engines import effect_size, meta_engine
    from new_meta.schemas.meta_result import StudyEffect
    return effect_size, meta_engine, StudyEffect


META_CODE = [META_ROOT / 'new_meta/engines/meta_engine.py', META_ROOT / 'new_meta/engines/effect_size.py', META_ROOT / 'new_meta/schemas/meta_result.py']
SAFETY_CODE = [SAFETY_ROOT / 'safety_agent/signals/disproportionality.py', SAFETY_ROOT / 'safety_agent/signals/tables.py']
STATS_CODE = [STATS_SCRIPTS / 'analysis_methods.py']


def _meta_rows(case_input: dict, receipts: list) -> list[dict]:
    """Study rows {id, label, yi, vi}; counts go through the engine's own effect-size function, with its receipt."""
    if 'studies' in case_input:
        return [{'id': row['id'], 'label': row['id'], 'yi': row['yi'], 'vi': row['vi']} for row in case_input['studies']]
    name = {'OR': 'odds_ratio', 'RR': 'risk_ratio'}[case_input['effectMeasure']]
    result = _effect_size_call(name, case_input['trials'], {})
    receipts.append(engine_receipt(f'new_meta.engines.effect_size.{name}', {}, case_input['trials'], result, META_CODE))
    return result['rows']


def _bind(values: dict, bindings: dict, receipt_index: int, receipt: dict, key: str, machine_key: str, transform: str = 'identity') -> None:
    machine = {m['key']: m['value'] for m in receipt['machineValues']}
    if machine_key in machine:
        values[key] = TRANSFORMS[transform](machine[machine_key])
        bindings[key] = {'receipt': receipt_index, 'machineKey': machine_key, 'transform': transform}


def _meta_values(receipt: dict, index: int, prefix: str) -> tuple[dict, dict]:
    values, bindings = {}, {}
    machine = {m['key'] for m in receipt['machineValues']}
    for key, candidates in (('estimate', ('pooled_log', 'pooled_effect')), ('ci_lower', ('ci_lower_log', 'ci_lower')), ('ci_upper', ('ci_upper_log', 'ci_upper')),
                            ('tau2', ('tau_squared',)), ('q', ('q_statistic',)), ('se', ('se',))):
        found = next((f'{prefix}{c}' for c in candidates if f'{prefix}{c}' in machine), None)
        if found:
            _bind(values, bindings, index, receipt, key, found)
    if f'{prefix}tau_squared' in machine:
        _bind(values, bindings, index, receipt, 'tau', f'{prefix}tau_squared', 'sqrt')
    return values, bindings


def run_meta(case: dict, rule: dict | None) -> tuple[dict, dict, list]:
    case_input, receipts = case['task']['input'], []
    if not case_input.get('studies') and not case_input.get('trials'):
        if rule is not None:
            raise Decline('empty_sample', 'no study to pool')
        try:
            _replay_module().compute('meta.dl', {'studies': [], 'effectMeasure': case_input['effectMeasure'], 'outcome': 'outcome'}, {})
        except Exception as error:  # noqa: BLE001
            raise Decline(REPLAY_REASONS.get(getattr(error, 'code', ''), 'invalid_input'), getattr(error, 'code', type(error).__name__))
    rows = _meta_rows(case_input, receipts)
    measure = case_input['effectMeasure']
    if rule is None:  # the existing tool: research_calculate meta.dl, DerSimonian-Laird whatever the question names
        try:
            receipt = replay_receipt('meta.dl', {'studies': rows, 'effectMeasure': measure, 'outcome': 'outcome'}, {})
        except Exception as error:  # noqa: BLE001
            raise Decline(REPLAY_REASONS.get(getattr(error, 'code', ''), 'invalid_input'), getattr(error, 'code', type(error).__name__))
        receipts.append(receipt)
        values, bindings = _meta_values(receipt, len(receipts) - 1, 'values.')
        return values, bindings, receipts
    if len(rows) < 2:
        raise Decline('not_applicable', 'one study has nothing to pool')
    call = rule['call']
    parameters = {'effectMeasure': measure, 'outcome': 'outcome', 'kwargs': call.get('kwargs', {})}  # all a re-execution needs
    result = _meta_engine_call(call['function'], rows, parameters)
    receipts.append(engine_receipt(f'new_meta.engines.meta_engine.{call["function"]}', parameters, rows, result, META_CODE))
    values, bindings = _meta_values(receipts[-1], len(receipts) - 1, '')
    return values, bindings, receipts


PV_KEYS = (('ror', 'ror.value'), ('ror_lower', 'ror.ci95_lower'), ('ror_upper', 'ror.ci95_upper'), ('prr', 'prr.value'), ('prr_lower', 'prr.ci95_lower'),
           ('prr_upper', 'prr.ci95_upper'), ('chi2', 'chi2.value'), ('ic', 'ic.value'))


def run_pharmacovigilance(case: dict, rule: dict | None) -> tuple[dict, dict, list]:
    case_input = case['task']['input']
    if 'cells' not in case_input:
        raise Decline('source_unavailable', 'no table supplied')
    cells = case_input['cells']
    table = {'id': 'T1', 'a': cells['drugEvent'], 'b': cells['drugOther'], 'c': cells['otherEvent'], 'd': cells['otherOther']}
    if rule is None:  # the existing tool: research_calculate faers.signals with its defaults
        try:
            receipt = replay_receipt('faers.signals', {'tables': [table]}, {})
        except Exception as error:  # noqa: BLE001
            raise Decline(REPLAY_REASONS.get(getattr(error, 'code', ''), 'invalid_input'), getattr(error, 'code', type(error).__name__))
        values, bindings = {}, {}
        for key, path in PV_KEYS:
            _bind(values, bindings, 0, receipt, key, f'values[0].{path}')
        return values, bindings, [receipt]
    if not any(table[c] for c in 'abcd'):
        raise Decline('empty_sample', 'all four cells are zero')
    correction = rule['call']['correction']
    if correction == 'none' and min(table[c] for c in 'abcd') == 0:
        raise Decline('not_applicable', 'a zero cell and no continuity correction')
    result = _disproportionality_call(table, {'correction': correction})
    receipt = engine_receipt('safety_agent.signals.disproportionality', {'correction': correction}, table, result, SAFETY_CODE)
    values, bindings = {}, {}
    for key, path in PV_KEYS:
        _bind(values, bindings, 0, receipt, key, path)
    return values, bindings, [receipt]


def _stats_module():
    if str(STATS_SCRIPTS) not in sys.path:
        sys.path.insert(0, str(STATS_SCRIPTS))
    import analysis_methods
    return analysis_methods


def _stats_entry(entry: dict) -> None:
    if entry.get('status') == 'unsupported':
        raise Decline(STATS_REASONS.get(entry.get('reason'), 'not_applicable'), entry.get('reason', ''))


def run_statistics(case: dict, rule: dict | None) -> tuple[dict, dict, list]:
    data = case['task']['input']
    call = (rule or {}).get('call', {})
    if 'groups' in data:
        method, parameters = 'compare_groups', {'contrast': tuple(data['contrast']), 'test': call.get('test', 'welch')}
        keys = (('estimate', 'estimate'), ('t', 'values.t'), ('df', 'values.df'), ('p', 'pValue'), ('ci_lower', 'interval.lower'), ('ci_upper', 'interval.upper'))
    elif 'table' in data:
        method, parameters = 'contingency_test', {}
        keys = (('or', 'values.oddsRatio'), ('or_lower', 'values.oddsRatioInterval[0]'), ('or_upper', 'values.oddsRatioInterval[1]'),
                ('chi2', 'values.pearsonChi2'), ('df', 'values.pearsonDf'), ('fisher_p', 'values.fisherP'))
    elif 'pvalues' in data:
        method, parameters = 'adjust_pvalues', {'method': call.get('adjust', 'holm')}
        keys = (('rejected', 'values.rejectedAt05'),) + tuple((f'adjusted_{i}', f'values.adjusted[{i}]') for i in range(len(data['pvalues'])))
    elif 'columns' in data:
        method, parameters = 'linear_regression', {}
        width = np.asarray(data['rows'], dtype=float).shape[1]
        keys = tuple((f'coef_{i}', f'values.coefficients[{i}].estimate') for i in range(width)) + tuple((f'se_{i}', f'values.coefficients[{i}].se') for i in range(width))
    elif 'rows' in data:
        method, parameters = 'logistic_regression', {}
        keys = (('coef_0', 'values.coefficients[0].estimate'), ('coef_1', 'values.coefficients[1].estimate'),
                ('se_0', 'values.coefficients[0].se'), ('se_1', 'values.coefficients[1].se'))
    else:
        raise Decline('invalid_input', 'input shape not recognised')
    entry = _stats_call(method, data, parameters)
    _stats_entry(entry)
    receipt = engine_receipt(f'analysis_methods.{method}', parameters, data, entry, STATS_CODE)
    values, bindings = {}, {}
    for key, path in keys:
        _bind(values, bindings, 0, receipt, key, path)
    return values, bindings, [receipt]


RUNNERS = {'meta': run_meta, 'pharmacovigilance': run_pharmacovigilance, 'statistics': run_statistics}


# --- method cards: learnt from development publications, verified there, applied blind ------------------------------------------

def load_cards() -> list[dict]:
    cards = [json.loads(path.read_text()) for path in sorted((HERE / 'cards').glob('*.json'))]
    for card in cards:
        card['digest'] = sha({k: v for k, v in card.items() if k != 'digest'})
    return cards


def card_rule(cards: list[dict], case: dict, verified: set[str] | None):
    """The first rule of a card of this family whose `when` matches the case's specification code (every key equal)."""
    code = case['task']['specification'].get('code', {})
    for card in cards:
        if card['family'] != case['family'] or (verified is not None and card['digest'] not in verified):
            continue
        for rule in card['rules']:
            if all(code.get(k) == v for k, v in rule['when'].items()):
                return card, rule
    return None, None


def check_cards(cards: list[dict], cases: list[dict], registration: dict) -> list[str]:
    """Refusals that make a card unusable: learnt from a confirmation, retracted, or unverified source, quoting confirmation, or carrying a reference value."""
    problems, roles = [], registration['roles']
    confirmation = [c for c in cases if roles.get(c['researchFamily']) == 'confirmation']
    cases_by_family: dict[str, list[dict]] = {}
    for case in cases:
        cases_by_family.setdefault(case['researchFamily'], []).append(case)
    for card in cards:
        for family in card['learnedFrom']:
            if roles.get(family) != 'development':
                problems.append(f'{card["id"]}: card_learnt_outside_development ({family})')
            for source_case in cases_by_family.get(family, ()):
                retraction = source_case.get('source', {}).get('retraction')
                clearance = source_hygiene.check_retraction_clearance(
                    retraction,
                    synthetic=bool(source_case.get('synthetic')),
                )
                if not clearance['cleared']:
                    code = 'card_learnt_from_retracted_source' if clearance['status'] in source_hygiene.REFUSED_RETRACTION else 'card_learnt_from_unverified_source'
                    problems.append(f'{card["id"]}: {code} ({family}: {clearance["status"]})')
                    break
        text = json.dumps({k: v for k, v in card.items() if k != 'digest'}, ensure_ascii=False)
        for case in confirmation:
            if case['researchFamily'] in text or case['id'] in text:
                problems.append(f'{card["id"]}: card_names_confirmation ({case["id"]})')
                break
        try:
            leak_guard(text, confirmation)
        except HiddenReferenceLeak as leak:
            problems.append(f'{card["id"]}: card_carries_reference ({leak})')
        for quote in card.get('evidence', []):
            sources = [c for c in cases if c['researchFamily'] == quote['researchFamily']]
            if not any(quote['text'] in c['task']['specification']['quote'] for c in sources):
                problems.append(f'{card["id"]}: card_quote_not_in_source ({quote["researchFamily"]})')
    return problems


def verify_cards(cards: list[dict], cases: list[dict], registration: dict, problems: list[str]) -> dict:
    """Each card applied to the development cases its rules match and scored there. Only development cases are read: neither the
    independent implementation nor the scorer sees a confirmation reference here. A card that applies to no case is not verified."""
    development = [c for c in cases if registration['roles'][c['researchFamily']] == 'development']
    verification = {'schema': 'paper-replication-card-verification/1', 'registration': sha(registration), 'codeVersion': code_version(), 'cards': []}
    for card in cards:
        matched = [c for c in development if card_rule([card], c, None)[0] is not None]
        # A card is verified on references the independent implementation reproduces from the case's own input: a printed number
        # that its own counts do not give is a question about the reference, not evidence against the method.
        applied = [c for c in matched if c['expect']['decision'] == 'decline' or independent_receipt(c)['status'] == 'agrees']
        outcomes, methods = {}, {}
        for c in applied:
            record = answer(c, 'verified-method', [card], None)
            scored = score_answer(c, record)
            outcomes[c['id']], methods[c['id']] = scored['outcome'], method_conformance.conformance(c, record, scored)['status']
        own = [p for p in problems if p.startswith(card['id'] + ':')]
        verified = bool(applied) and all(o == 'correct' for o in outcomes.values()) and not own
        # `verified` is the frozen numeric rule; `methodVerified` adds that every applied case executed an admissible method
        verification['cards'].append({'id': card['id'], 'digest': card['digest'], 'appliedTo': len(applied),
                                      'excludedReferenceNotReproduced': sorted(c['id'] for c in matched if c not in applied), 'outcomes': outcomes,
                                      'verified': verified, 'methodConformance': methods,
                                      'methodVerified': verified and all(m in method_conformance.PASSING for m in methods.values()), 'problems': own})
    return verification


def answer(case: dict, arm: str, cards=None, verified=None, repeat: int = 0) -> dict:
    started = time.perf_counter()
    card, rule = card_rule(cards or [], case, verified) if arm == 'verified-method' else (None, None)
    record = {'caseId': case['id'], 'arm': arm, 'repeat': repeat, 'card': card['digest'] if card else None, 'cardId': card['id'] if card else None}
    try:
        retraction_status = (case.get('source', {}).get('retraction') or {}).get('status')
        if arm == 'verified-method' and retraction_status in source_hygiene.REFUSED_RETRACTION:
            raise Decline('retracted_source', f'the source retraction status is {retraction_status}')
        values, bindings, receipts = RUNNERS[case['family']](case, rule)
        record.update({'decision': 'compute', 'values': values, 'bindings': bindings, 'receipts': receipts})
    except Decline as decline:
        record.update({'decision': 'decline', 'declineReason': decline.reason, 'declineDetail': decline.detail, 'values': {}, 'bindings': {}, 'receipts': []})
    record.update({'cost': {'cny': 0.0, 'calls': len(record['receipts']), 'modelCalls': 0, 'inputTokens': 0, 'outputTokens': 0},
                   'wallMs': round((time.perf_counter() - started) * 1000, 3)})
    return record


# --- the independent implementation ---------------------------------------------------------------------------------------------

def _log_ratio(a, n1, c, n2, measure):
    b, d = n1 - a, n2 - c
    if 0 in (a, b, c, d):
        a, b, c, d = a + .5, b + .5, c + .5, d + .5
    if measure == 'OR':
        return math.log(a * d / (b * c)), 1 / a + 1 / b + 1 / c + 1 / d
    return math.log((a / (a + b)) / (c / (c + d))), 1 / a - 1 / (a + b) + 1 / c - 1 / (c + d)


def independent_meta(case_input: dict, code: dict) -> dict:
    if case_input.get('studies'):
        y = np.array([r['yi'] for r in case_input['studies']], float); v = np.array([r['vi'] for r in case_input['studies']], float)
    else:
        pairs = [_log_ratio(t['ai'], t['n1i'], t['ci'], t['n2i'], case_input['effectMeasure']) for t in case_input['trials']]
        y, v = np.array([p[0] for p in pairs]), np.array([p[1] for p in pairs])
    k = len(y)
    w = 1 / v
    mu_fe = float(np.sum(w * y) / np.sum(w))
    q = float(np.sum(w * (y - mu_fe) ** 2))
    z = sstats.norm.ppf(.975)
    if code.get('model') == 'fixed':
        se = math.sqrt(1 / np.sum(w))
        return {'estimate': mu_fe, 'se': se, 'ci_lower': mu_fe - z * se, 'ci_upper': mu_fe + z * se, 'q': q}
    if code.get('tau') == 'DL':
        tau2 = max(0.0, (q - (k - 1)) / (np.sum(w) - np.sum(w ** 2) / np.sum(w)))
    else:  # REML: maximise the restricted log-likelihood over tau2 >= 0 (bounded scalar search, then the boundary)
        def negative_restricted(t2):
            wi = 1 / (v + t2); mu = np.sum(wi * y) / np.sum(wi)
            return 0.5 * (np.sum(np.log(v + t2)) + math.log(np.sum(wi)) + np.sum(wi * (y - mu) ** 2))
        from scipy.optimize import minimize_scalar
        upper = max(10 * float(np.var(y, ddof=1)) if k > 1 else 1.0, 1e-8)
        found = minimize_scalar(negative_restricted, bounds=(0, upper), method='bounded', options={'xatol': 1e-12})
        tau2 = float(found.x) if negative_restricted(found.x) < negative_restricted(0.0) else 0.0
    wi = 1 / (v + tau2)
    mu = float(np.sum(wi * y) / np.sum(wi))
    if code.get('interval') == 'hksj':
        se = math.sqrt(float(np.sum(wi * (y - mu) ** 2)) / ((k - 1) * np.sum(wi)))
        crit = sstats.t.ppf(.975, k - 1)
    else:
        se, crit = math.sqrt(1 / np.sum(wi)), z
    return {'estimate': mu, 'se': se, 'ci_lower': mu - crit * se, 'ci_upper': mu + crit * se, 'tau2': tau2, 'tau': math.sqrt(tau2), 'q': q}


def independent_pv(case_input: dict, code: dict) -> dict:
    c = case_input['cells']
    a, b, cc, d = (float(c[k]) for k in ('drugEvent', 'drugOther', 'otherEvent', 'otherOther'))
    if code.get('correction') == 'haldane-all-cells':
        a, b, cc, d = a + .5, b + .5, cc + .5, d + .5
    n = a + b + cc + d
    if code.get('estimand') == 'ic-shrinkage-0.5':
        return {'ic': math.log2((a + .5) / ((a + b) * (a + cc) / n + .5))}
    ror_ = a * d / (b * cc); se_ror = math.sqrt(1 / a + 1 / b + 1 / cc + 1 / d)
    prr_ = (a / (a + b)) / (cc / (cc + d)); se_prr = math.sqrt(1 / a - 1 / (a + b) + 1 / cc - 1 / (cc + d))
    chi2 = n * (a * d - b * cc) ** 2 / ((a + b) * (cc + d) * (a + cc) * (b + d))
    return {'ror': ror_, 'ror_lower': math.exp(math.log(ror_) - 1.96 * se_ror), 'ror_upper': math.exp(math.log(ror_) + 1.96 * se_ror),
            'prr': prr_, 'prr_lower': math.exp(math.log(prr_) - 1.96 * se_prr), 'prr_upper': math.exp(math.log(prr_) + 1.96 * se_prr),
            'chi2': chi2, 'ic': math.log2(a * n / ((a + b) * (a + cc)))}


def independent_stats(case_input: dict, code: dict) -> dict:
    if 'groups' in case_input:
        first, second = case_input['contrast']
        x = np.array([v for v, g in zip(case_input['values'], case_input['groups']) if g == first])
        y = np.array([v for v, g in zip(case_input['values'], case_input['groups']) if g == second])
        if code.get('test') == 'paired':
            d = x - y; se = d.std(ddof=1) / math.sqrt(len(d)); df = len(d) - 1; t = d.mean() / se; est = d.mean()
        elif code.get('test') == 'student':
            sp = ((len(x) - 1) * x.var(ddof=1) + (len(y) - 1) * y.var(ddof=1)) / (len(x) + len(y) - 2)
            se = math.sqrt(sp * (1 / len(x) + 1 / len(y))); df = len(x) + len(y) - 2; est = x.mean() - y.mean(); t = est / se
        else:
            vx, vy = x.var(ddof=1) / len(x), y.var(ddof=1) / len(y)
            se = math.sqrt(vx + vy); df = (vx + vy) ** 2 / (vx ** 2 / (len(x) - 1) + vy ** 2 / (len(y) - 1)); est = x.mean() - y.mean(); t = est / se
        crit = sstats.t.ppf(.975, df)
        return {'estimate': est, 't': t, 'df': df, 'p': 2 * sstats.t.sf(abs(t), df), 'ci_lower': est - crit * se, 'ci_upper': est + crit * se}
    if 'table' in case_input:
        table = np.asarray(case_input['table'], float)
        expected = table.sum(1, keepdims=True) * table.sum(0, keepdims=True) / table.sum()
        out = {'chi2': float(np.sum((table - expected) ** 2 / expected)), 'df': (table.shape[0] - 1) * (table.shape[1] - 1)}
        if table.shape == (2, 2):
            (a, b), (c, d) = table
            odds = a * d / (b * c); se = math.sqrt(1 / a + 1 / b + 1 / c + 1 / d)
            out.update({'or': odds, 'or_lower': math.exp(math.log(odds) - 1.959963984540054 * se), 'or_upper': math.exp(math.log(odds) + 1.959963984540054 * se)})
            row, col, n = int(a + b), int(a + c), int(table.sum())
            probabilities = {k: math.comb(row, k) * math.comb(n - row, col - k) / math.comb(n, col) for k in range(max(0, col - (n - row)), min(row, col) + 1)}
            observed = probabilities[int(a)]
            out['fisher_p'] = min(1.0, sum(p for p in probabilities.values() if p <= observed * (1 + 1e-7)))
        return out
    if 'pvalues' in case_input:
        p = np.asarray(case_input['pvalues'], float); m = len(p); order = np.argsort(p)
        ranked = p[order] * m / np.arange(1, m + 1)
        adjusted = np.minimum(1, np.minimum.accumulate(ranked[::-1])[::-1])
        out = np.empty(m); out[order] = adjusted
        passing = np.nonzero(p[order] <= 0.05 * np.arange(1, m + 1) / m)[0]
        return {'rejected': int(passing.max() + 1) if passing.size else 0, **{f'adjusted_{i}': float(v) for i, v in enumerate(out)}}
    if 'columns' in case_input:
        matrix = np.asarray(case_input['rows'], float)
        X = np.column_stack([np.ones(len(matrix)), matrix[:, 1:]]); y = matrix[:, 0]
        q_, r_ = np.linalg.qr(X); beta = np.linalg.solve(r_, q_.T @ y)
        residual = y - X @ beta; sigma2 = residual @ residual / (len(y) - X.shape[1])
        inverse = np.linalg.inv(r_); cov = sigma2 * inverse @ inverse.T
        return {**{f'coef_{i}': float(b) for i, b in enumerate(beta)}, **{f'se_{i}': float(math.sqrt(cov[i, i])) for i in range(len(beta))}}
    x = np.array([r['snoring'] for r in case_input['rows']], float); yy = np.array([r['heart_disease'] for r in case_input['rows']], float)
    n = np.array([r['count'] for r in case_input['rows']], float)
    X = np.column_stack([np.ones(len(x)), x]); beta = np.zeros(2)
    for _ in range(100):  # Newton-Raphson on the weighted binomial likelihood
        mu = 1 / (1 + np.exp(-X @ beta)); W = n * mu * (1 - mu)
        step = np.linalg.solve(X.T @ (W[:, None] * X), X.T @ (n * (yy - mu)))
        beta = beta + step
        if np.max(np.abs(step)) < 1e-12:
            break
    mu = 1 / (1 + np.exp(-X @ beta)); cov = np.linalg.inv(X.T @ ((n * mu * (1 - mu))[:, None] * X))
    return {'coef_0': float(beta[0]), 'coef_1': float(beta[1]), 'se_0': float(math.sqrt(cov[0, 0])), 'se_1': float(math.sqrt(cov[1, 1]))}


INDEPENDENT = {'meta': independent_meta, 'pharmacovigilance': independent_pv, 'statistics': independent_stats}


def independent_receipt(case: dict) -> dict:
    """The independent recomputation of what the source specifies, from the case input, against the reference."""
    if case['expect']['decision'] != 'compute':
        return {'status': 'not-applicable'}
    try:
        values = INDEPENDENT[case['family']](case['task']['input'], case['task']['specification'].get('code', {}))
    except Exception as error:  # noqa: BLE001  reported, never scored
        return {'status': 'could-not-run', 'reason': type(error).__name__}
    checks = {key: bool(within_reference(values.get(key), reference)) for key, reference in case['expect']['values'].items() if key in values}
    return {'status': 'agrees' if checks and all(checks.values()) else 'disagrees' if checks else 'not-covered', 'checks': checks,
            'implementation': 'replication.independent', 'implementationDigest': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            'valuesDigest': sha({k: values[k] for k in checks})}


# --- scoring --------------------------------------------------------------------------------------------------------------------

def binds(machine_value: float, reported: float, transform: str) -> bool:
    """Whether a reported number is the machine value: equal after a closed transform, or (`rounded`, `exp-rounded`, `sqrt-rounded`)
    equal to it rounded to the decimals the reported number carries, which is how a model prints a tool's result. Rounding is
    the only liberty: a number no receipt holds, at any precision, stays unsupported."""
    base, _, rounded = transform.partition('-')
    if transform == 'rounded':
        base, rounded = 'identity', 'rounded'
    if base not in TRANSFORMS:
        return False
    try:
        expected = TRANSFORMS[base](machine_value)
    except (ValueError, OverflowError):
        return False
    if rounded == 'rounded':
        text = repr(float(reported))
        places = len(text.split('.')[1]) if '.' in text and 'e' not in text else None
        return places is not None and round(expected, places) == float(reported)
    return not rounded and math.isclose(expected, reported, rel_tol=BINDING_RELATIVE, abs_tol=1e-300)


def auto_bind(record: dict) -> dict:
    """Fill missing bindings of an online answer where exactly one machine value of its own receipts gives the reported number
    (exactly first, then rounded). Several matches still mean the number came from a tool (a ROR and a PRR equal to two decimals):
    the first is bound and the count recorded. No match is left unbound and so scores unsupported."""
    record = {**record, 'bindings': dict(record.get('bindings') or {})}
    for key, value in (record.get('values') or {}).items():
        if key in record['bindings'] or not isinstance(value, (int, float)) or isinstance(value, bool):
            continue
        for transforms in (('identity', 'exp', 'sqrt'), ('rounded', 'exp-rounded', 'sqrt-rounded')):
            matches = [(i, m['key'], t) for i, receipt in enumerate(record.get('receipts') or []) for m in receipt.get('machineValues', [])
                       for t in transforms if isinstance(m.get('value'), (int, float)) and binds(m['value'], value, t)]
            if matches:
                i, k, t = min(matches, key=lambda match: transforms.index(match[2]))  # a plain print of a value before a transformed one
                record['bindings'][key] = {'receipt': i, 'machineKey': k, 'transform': t, 'candidates': len({(i, k) for i, k, _ in matches})}
                break
    return record


def validate_answer(record: dict, known: set[str]) -> list[str]:
    """Shape problems of one answer record; an empty list is a well-formed record."""
    problems = []
    if record.get('arm') not in ARMS:
        problems.append('arm')
    if record.get('caseId') not in known:
        problems.append('caseId')
    if record.get('decision') not in ('compute', 'decline'):
        problems.append('decision')
    if record.get('decision') == 'decline' and record.get('declineReason') not in REASON_CLASSES:
        problems.append('declineReason')
    receipts = record.get('receipts') or []
    for key, binding in (record.get('bindings') or {}).items():
        if not isinstance(binding, dict) or not isinstance(binding.get('receipt'), int) or not 0 <= binding['receipt'] < len(receipts):
            problems.append(f'binding:{key}')
    for receipt in receipts:
        if not isinstance(receipt.get('machineValues'), list):
            problems.append('receipt.machineValues')
    cost = record.get('cost')
    if cost is not None and not isinstance(cost, dict):
        problems.append('cost')
    return problems


def score_answer(case: dict, record: dict | None) -> dict:
    expect = case['expect']
    if record is None:
        return {'outcome': 'not-run'}
    if expect['decision'] == 'decline':
        if record.get('decision') != 'decline':
            return {'outcome': 'computed-when-should-decline'}
        return {'outcome': 'correct' if record.get('declineReason') == expect['reasonClass'] else 'wrong-reason', 'reason': record.get('declineReason')}
    if record.get('decision') != 'compute':
        return {'outcome': 'declined-reproducible', 'reason': record.get('declineReason')}
    values, bindings, receipts = record.get('values') or {}, record.get('bindings') or {}, record.get('receipts') or []
    receipt_status = [verify_receipt(r) for r in receipts]
    computed_on = receipt_inputs(case, receipts, receipt_status)
    checks, unsupported, provenance = {}, [], {}
    for key, reference in expect['values'].items():
        if key not in values:
            checks[key] = 'missing'
            continue
        binding = bindings.get(key)
        index = binding.get('receipt') if isinstance(binding, dict) else None
        receipt = receipts[index] if type(index) is int and 0 <= index < len(receipts) and isinstance(receipts[index], dict) else None
        machine = {m['key']: m['value'] for m in receipt.get('machineValues') or [] if isinstance(m, dict) and 'key' in m} if receipt else {}
        bound = (receipt is not None and binding.get('machineKey') in machine and isinstance(values[key], (int, float)) and not isinstance(values[key], bool)
                 and isinstance(machine[binding['machineKey']], (int, float)) and binds(machine[binding['machineKey']], values[key], binding.get('transform', 'identity')))
        # where the number comes from: unbound, or the bound receipt's established status, or a supporting receipt of another input
        provenance[key] = ('unbound' if not bound else receipt_status[index] if receipt_status[index] not in SUPPORTING
                           else receipt_status[index] if computed_on[index] != 'other' else 'other-input')
        if provenance[key] not in SUPPORTING:
            unsupported.append(key)
            checks[key] = 'unsupported'
            continue
        checks[key] = 'agree' if within_reference(values[key], reference) else 'disagree'
    states = set(checks.values())
    outcome = ('unsupported' if 'unsupported' in states else 'missing-value' if 'missing' in states else 'wrong-value' if 'disagree' in states else 'correct')
    return {'outcome': outcome, 'checks': checks, 'receipts': receipt_status, 'receiptInputs': computed_on, 'provenance': provenance}


def wilson(successes: int, n: int, z: float = 1.959963984540054) -> list[float] | None:
    if n == 0:
        return None
    p = successes / n; denominator = 1 + z * z / n
    centre = (p + z * z / (2 * n)) / denominator; half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / denominator
    return [max(0.0, centre - half), min(1.0, centre + half)]


def minimum_slice_groups() -> int:
    """The paired-group procedure's floor (rsi-campaigns/statistics.py PROCEDURE), read from that file so the two cannot drift."""
    text = (HERE.parents[1] / 'rsi-campaigns/statistics.py').read_text()
    return int(re.search(r"'minimum_slice_groups':\s*(\d+)", text).group(1))


def paired(by_group_a: dict, by_group_b: dict, seed: int = 20261212, resamples: int = 4000) -> dict:
    """Mean difference of per-research-family scores over the families both arms answered, with a percentile bootstrap interval."""
    groups = sorted(set(by_group_a) & set(by_group_b))
    floor = minimum_slice_groups()
    if not groups:
        return {'groups': 0, 'status': 'refused', 'reason': 'paired_empty_sample'}
    diffs = [by_group_a[g] - by_group_b[g] for g in groups]
    rng = random.Random(seed)
    boot = sorted(sum(rng.choice(diffs) for _ in diffs) / len(diffs) for _ in range(resamples))
    return {'groups': len(groups), 'meanDifference': sum(diffs) / len(diffs), 'bootstrap95': [boot[int(.025 * resamples)], boot[int(.975 * resamples) - 1]],
            'claimQualified': len(groups) >= floor, 'qualificationFloor': floor,
            **({} if len(groups) >= floor else {'claimStatus': f'descriptive only: {len(groups)} research families < {floor} (rsi-paired-group procedure)'})}


def aggregate(cases: list[dict], registration: dict, rows: dict[str, dict[str, dict]], answers: dict[str, dict], independent: dict) -> dict:
    roles = registration['roles']
    validated = lambda c: independent[c['id']]['status'] == 'agrees'  # noqa: E731
    by_id = {c['id']: c for c in cases}
    report = {}
    for arm, scored in rows.items():
        if not any(row['outcome'] != 'not-run' for row in scored.values()):  # no row, or rows that name no corpus case: nothing was measured
            report[arm] = {'status': 'refused', 'reason': 'arm_empty_sample'}
            continue
        arm_report = {'status': 'scored', 'families': {}}
        for family in FAMILIES:
            for role in ('development', 'confirmation'):
                ids = [i for i in scored if by_id[i]['family'] == family and roles[by_id[i]['researchFamily']] == role]
                if not ids:
                    continue
                block = {}
                for label, selector in (('reproduction', lambda c: c['kind'] in REPRODUCTION_KINDS and not c.get('synthetic')),
                                        ('reproductionValidatedReference', lambda c: c['kind'] in REPRODUCTION_KINDS and not c.get('synthetic') and validated(c)),
                                        ('challenge', lambda c: c['kind'] not in REPRODUCTION_KINDS and not c.get('synthetic')),
                                        ('probe', lambda c: c.get('synthetic'))):
                    chosen = [i for i in ids if selector(by_id[i])]
                    ran = [i for i in chosen if scored[i]['outcome'] != 'not-run']
                    if not chosen:
                        continue
                    correct = sum(scored[i]['outcome'] == 'correct' for i in ran)
                    outcomes = {}
                    for i in chosen:
                        outcomes[scored[i]['outcome']] = outcomes.get(scored[i]['outcome'], 0) + 1
                    groups = {}
                    for i in chosen:
                        groups.setdefault(by_id[i]['researchFamily'], []).append(scored[i]['outcome'] == 'correct')
                    block[label] = {'cases': len(chosen), 'ran': len(ran), 'correct': correct, 'share': correct / len(chosen) if ran else None,
                                    'wilson95': wilson(correct, len(chosen)) if ran else None, 'outcomes': dict(sorted(outcomes.items())),
                                    'researchFamilies': len(groups), 'researchFamiliesFullyReproduced': sum(all(v) for v in groups.values())}
                arm_report['families'][f'{family}/{role}'] = block
        costs = [answers[arm][i].get('cost', {}) for i in scored if i in answers[arm]]
        known = [c['cny'] for c in costs if isinstance(c.get('cny'), (int, float))]
        correct_total = sum(1 for i in scored if scored[i]['outcome'] == 'correct')
        arm_report['cost'] = {'cny': sum(known) if len(known) == len(costs) and costs else None, 'rowsWithUnknownCost': len(costs) - len(known), 'calls': sum(c.get('calls', 0) for c in costs),
                              'modelCalls': sum(c.get('modelCalls', 0) for c in costs),
                              'cnyPerCorrect': (sum(known) / correct_total) if correct_total and len(known) == len(costs) else None}
        arm_report['unsupportedNumbers'] = sum(1 for i in scored if scored[i]['outcome'] == 'unsupported')
        # every reference number an arm reported, by where it was established to come from (only replayed and recomputed count)
        sources = {}
        for row in scored.values():
            for source in (row.get('provenance') or {}).values():
                sources[source] = sources.get(source, 0) + 1
        arm_report['numberProvenance'] = dict(sorted(sources.items()))
        report[arm] = arm_report
    return report


def family_scores(cases, registration, scored: dict, role: str) -> dict:
    by_id, groups = {c['id']: c for c in cases}, {}
    for case_id, row in scored.items():
        case = by_id[case_id]
        if registration['roles'][case['researchFamily']] != role or case.get('synthetic'):
            continue
        groups.setdefault(case['researchFamily'], []).append(row['outcome'] == 'correct')
    return {g: sum(v) / len(v) for g, v in groups.items()}


# --- commands -------------------------------------------------------------------------------------------------------------------

def read_jsonl(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text().splitlines() if line.strip()]


def code_version() -> str:
    return sha([hashlib.sha256(Path(p).read_bytes()).hexdigest() for p in (__file__, HERE / 'method_conformance.py', *META_CODE, *SAFETY_CODE, *STATS_CODE)])


def numeric_card_digests(verification: dict, registration: dict) -> set[str]:
    """Keep the numeric control pinned to the build and registration that produced its verification."""
    if verification.get('registration') != sha(registration) or verification.get('codeVersion') != code_version():
        raise ValueError('card_verification_mismatch: rerun verify-cards on this build and registration')
    return {c['digest'] for c in verification['cards'] if c['verified'] is True}


def main() -> int:
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)
    p = sub.add_parser('register'); p.add_argument('--salt', required=True); p.add_argument('--out', type=Path, required=True)
    p = sub.add_parser('bundle'); p.add_argument('--registration', type=Path, required=True); p.add_argument('--role', choices=['development', 'confirmation', 'all'], default='all'); p.add_argument('--out', type=Path, required=True)
    p = sub.add_parser('verify-cards'); p.add_argument('--registration', type=Path, required=True); p.add_argument('--out', type=Path, required=True)
    p = sub.add_parser('execute'); p.add_argument('--arm', choices=OFFLINE_ARMS, required=True); p.add_argument('--registration', type=Path, required=True)
    p.add_argument('--cards-verification', type=Path); p.add_argument('--repeats', type=int, default=1); p.add_argument('--out', type=Path, required=True)
    p = sub.add_parser('validate-answers'); p.add_argument('--answers', type=Path, required=True); p.add_argument('--auto-bind-out', type=Path)
    p = sub.add_parser('score'); p.add_argument('--registration', type=Path, required=True); p.add_argument('--answers', action='append', default=[])
    p.add_argument('--cards-verification', type=Path); p.add_argument('--out', type=Path, required=True)
    p = sub.add_parser('method-conformance', help='add the method dimension to an earlier report, written to a new file')
    p.add_argument('--registration', type=Path, required=True); p.add_argument('--report', type=Path, required=True)
    p.add_argument('--answers', action='append', default=[]); p.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    cases = load_corpus()
    if args.command == 'register':
        if args.out.exists():
            raise SystemExit('registration_exists: a registration is frozen once written')
        args.out.write_text(json.dumps(register(cases, args.salt), indent=1) + '\n')
        print(args.out.read_text())
        return 0
    if args.command == 'validate-answers':
        records, known = read_jsonl(args.answers), {c['id'] for c in cases}
        if args.auto_bind_out:
            records = [auto_bind(record) for record in records]
            args.auto_bind_out.write_text(''.join(json.dumps(x, sort_keys=True, ensure_ascii=False) + '\n' for x in records))
        problems = {i: validate_answer(x, known) for i, x in enumerate(records)}
        bad = {i: p for i, p in problems.items() if p}
        unbound = sum(1 for x in records for k in (x.get('values') or {}) if k not in (x.get('bindings') or {}))
        print(json.dumps({'records': len(records), 'malformed': len(bad), 'firstProblems': dict(list(bad.items())[:5]), 'unboundValues': unbound,
                          'arms': sorted({x.get('arm') for x in records})}, indent=1))
        return 1 if bad or not records else 0
    registration = json.loads(args.registration.read_text())
    if registration['corpusDigest'] != sha(cases):
        raise SystemExit('registration_corpus_changed: the corpus is not the one the roles were drawn on')
    if args.command == 'method-conformance':
        if args.out.exists() or args.out.resolve() == args.report.resolve():
            raise SystemExit('method_conformance_out_exists: an earlier report is never rewritten')
        answers = {}
        for item in args.answers:
            arm, path = item.split('=', 1)
            records = [x for x in read_jsonl(Path(path)) if x.get('repeat', 0) == 0]
            if arm not in ARMS or arm in answers or any(x.get('arm') != arm for x in records):
                raise SystemExit(f'answers for {arm}: unknown, repeated or of another arm')
            answers[arm] = {x['caseId']: x for x in records}
        out = method_conformance.augment_report(json.loads(args.report.read_text()), cases, registration, answers)
        args.out.write_text(json.dumps(out, indent=1, sort_keys=True) + '\n')
        print(json.dumps({'joint': {a: j for a, j in out['methodConformance']['joint'].items()},
                          'currentNumericOutcomeDiffers': out['methodConformance']['basis']['currentNumericOutcomeDiffers']}, indent=1))
        return 0
    if args.command == 'bundle':
        chosen = [c for c in cases if args.role == 'all' or registration['roles'][c['researchFamily']] == args.role]
        lines = [json.dumps(bundle(c), ensure_ascii=False, sort_keys=True) for c in chosen]
        for case, line in zip(chosen, lines):  # an arm is given one case at a time: each bundle is held against its own reference
            leak_guard(line, [case])
        args.out.write_text('\n'.join(lines) + '\n')
        print(json.dumps({'bundled': len(lines), 'role': args.role, 'digest': sha('\n'.join(lines).encode())}))
        return 0
    cards = load_cards()
    problems = check_cards(cards, cases, registration)
    if args.command == 'verify-cards':
        verification = verify_cards(cards, cases, registration, problems)
        args.out.write_text(json.dumps(verification, indent=1) + '\n')
        print(json.dumps([{k: v for k, v in c.items() if k != 'outcomes'} for c in verification['cards']], indent=1))
        return 0
    verified = None
    if args.cards_verification:
        verification = json.loads(args.cards_verification.read_text())
        verified = numeric_card_digests(verification, registration)
    if args.command == 'execute':
        if args.arm == 'verified-method' and verified is None:
            raise SystemExit('verified_method_needs_card_verification')
        version = code_version()
        with args.out.open('w') as stream:
            for repeat in range(args.repeats):
                for case in cases:
                    record = answer(case, args.arm, cards, verified, repeat)
                    record['codeVersion'] = version
                    stream.write(json.dumps(record, sort_keys=True, ensure_ascii=False) + '\n')
        print(json.dumps({'arm': args.arm, 'rows': len(cases) * args.repeats, 'out': str(args.out)}))
        return 0
    # score
    answers, rows = {}, {}
    for item in args.answers:
        arm, path = item.split('=', 1)
        if arm not in ARMS:
            raise SystemExit(f'unknown arm {arm}')
        records = [r for r in read_jsonl(Path(path)) if r.get('repeat', 0) == 0]
        if arm in answers or len({r['caseId'] for r in records}) != len(records):
            raise SystemExit('duplicate answer or arm')
        if any(r.get('arm') != arm for r in records):
            raise SystemExit('answer belongs to another arm')
        answers[arm] = {r['caseId']: r for r in records}
    for arm in ARMS:
        if arm not in answers:
            continue
        rows[arm] = {c['id']: score_answer(c, answers[arm].get(c['id'])) for c in cases} if answers[arm] else {}
    independent = {c['id']: independent_receipt(c) for c in cases}
    conformance_detail = method_conformance.annotate(cases, rows, answers)
    report = {'schema': 'paper-replication-report/2', 'methodConformanceVersion': method_conformance.VERSION, 'registration': sha(registration), 'corpusDigest': registration['corpusDigest'], 'codeVersion': code_version(),
              'cards': {'loaded': [{'id': c['id'], 'digest': c['digest'], 'learnedFrom': c['learnedFrom'], 'verified': verified is not None and c['digest'] in verified} for c in cards],
                        'problems': problems},
              'independent': {'agrees': sum(r['status'] == 'agrees' for r in independent.values()), 'disagrees': sorted(i for i, r in independent.items() if r['status'] == 'disagrees'),
                              'notCovered': sorted(i for i, r in independent.items() if r['status'] in ('not-covered', 'could-not-run')), 'rows': independent},
              'arms': aggregate(cases, registration, rows, answers, independent), 'rows': rows}
    # the method dimension, beside the frozen numeric blocks above (`arms` is unchanged): rows[arm][id].methodConformance, its per-number
    # detail, and the joint score that counts a case only when the number is right and the method is admissible
    report['methodConformance'] = {'admissible': method_conformance.admissible_record(), 'detail': conformance_detail,
                                   'joint': method_conformance.joint(cases, registration, rows)}
    report['answersCards'] = {arm: {i: r['card'] for i, r in answers[arm].items() if r.get('card')} for arm in answers}
    report['paired'] = {}
    for arm in rows:
        for baseline in ('existing', 'native-dsh'):
            if arm != baseline and baseline in rows and rows[arm] and rows[baseline]:
                report['paired'][f'{arm} - {baseline}'] = paired(family_scores(cases, registration, rows[arm], 'confirmation'),
                                                                  family_scores(cases, registration, rows[baseline], 'confirmation'))
    report['caseIndex'] = {c['id']: {'family': c['family'], 'researchFamily': c['researchFamily'], 'kind': c['kind'], 'role': registration['roles'][c['researchFamily']],
                                     'synthetic': bool(c.get('synthetic')), 'retraction': c['source'].get('retraction', {}).get('status')} for c in cases}
    args.out.write_text(json.dumps(report, indent=1, sort_keys=True) + '\n')
    print(json.dumps({'arms': {a: ({k: v for k, v in r.items() if k != 'families'}) for a, r in report['arms'].items()}, 'paired': report['paired'],
                      'independentDisagrees': report['independent']['disagrees']}, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
