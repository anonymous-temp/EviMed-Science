"""Properties of the replication harness. Run: python3 -B -m unittest evals/paper-gold/replication/test_replication.py (from OpenScience).

Every test reads the committed corpus and registration; none calls a model or the network. The engines are imported only where a
receipt is executed, as the arms do.
"""
from __future__ import annotations

import copy
import json
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import replication as r  # noqa: E402

CASES = r.load_corpus()
BY_ID = {c['id']: c for c in CASES}
REGISTRATION = json.loads((HERE / 'registration.json').read_text())


def a_reproduction(family='pharmacovigilance'):
    return next(c for c in CASES if c['family'] == family and c['kind'] in r.REPRODUCTION_KINDS and r.independent_receipt(c)['status'] == 'agrees')


class CorpusAndRoles(unittest.TestCase):
    def test_the_registration_was_drawn_on_this_corpus(self):
        self.assertEqual(REGISTRATION['corpusDigest'], r.sha(CASES))

    def test_a_research_family_is_on_one_side_only_and_every_case_has_a_side(self):
        self.assertEqual({c['researchFamily'] for c in CASES}, set(REGISTRATION['roles']))
        for family in r.FAMILIES:
            sides = {REGISTRATION['roles'][c['researchFamily']] for c in CASES if c['family'] == family and c['kind'] in r.REPRODUCTION_KINDS}
            self.assertEqual(sides, {'development', 'confirmation'}, family)

    def test_one_study_under_two_names_is_refused(self):
        twin = copy.deepcopy(a_reproduction())
        twin['id'], twin['researchFamily'] = 'twin', 'doi:10.0000/elsewhere'
        twin['source'] = {**twin['source'], 'doi': '10.0000/elsewhere', 'publicationId': 'doi:10.0000/elsewhere'}
        with self.assertRaisesRegex(ValueError, 'isolation_research_family_crossing'):
            r.register(CASES + [twin], 'salt')

    def test_b1_two_dois_sharing_trial_registration_are_refused_by_register(self):
        base = copy.deepcopy(a_reproduction())
        other = copy.deepcopy(a_reproduction())
        base['id'] = 'trial-a'
        base['researchFamily'] = 'doi:10.9999/trial-a'
        base['source'] = {**base['source'], 'doi': '10.9999/trial-a', 'publicationId': 'doi:10.9999/trial-a', 'trials': ['NCT00098765']}
        base['task'] = {**base['task'], 'input': {'counts': {'a': 10, 'b': 20, 'c': 30, 'd': 40}}}
        other['id'] = 'trial-b'
        other['researchFamily'] = 'doi:10.9999/trial-b'
        other['source'] = {**other['source'], 'doi': '10.9999/trial-b', 'publicationId': 'doi:10.9999/trial-b', 'trials': ['NCT00098765']}
        other['task'] = {**other['task'], 'input': {'counts': {'a': 11, 'b': 21, 'c': 31, 'd': 41}}}
        with self.assertRaisesRegex(ValueError, 'isolation_research_family_crossing'):
            r.register(CASES + [base, other], 'salt')

    def test_roles_do_not_depend_on_case_order(self):
        self.assertEqual(r.register(list(reversed(CASES)), REGISTRATION['salt'])['roles'], REGISTRATION['roles'])

    def test_every_real_source_records_its_retraction_check_and_the_retracted_one_reads_retracted(self):
        for case in CASES:
            if case.get('synthetic') or case['source'].get('doi') is None:
                continue
            self.assertIn(case['source']['retraction']['status'], ('none-found', 'retracted', 'corrected', 'expression-of-concern', 'new-version', 'updated'), case['id'])
        self.assertEqual(BY_ID['pv-retracted-letairis']['source']['retraction']['status'], 'retracted')

    def test_the_corpus_spans_the_three_families_with_negative_and_challenge_cases(self):
        kinds = {(c['family'], c['kind']) for c in CASES}
        for family in r.FAMILIES:
            self.assertIn((family, 'reproduce'), kinds)
        self.assertTrue({k for _, k in kinds} >= {'negative', 'retracted-source', 'license-restricted', 'empty-sample', 'not-applicable'})


class Isolation(unittest.TestCase):
    def test_a_bundle_carries_no_reference_and_no_operator_coding(self):
        for case in CASES:
            text = json.dumps(r.bundle(case), ensure_ascii=False)
            self.assertNotIn('expect', r.bundle(case))
            self.assertNotIn('"code"', text)
            r.leak_guard(text, [case])

    def test_a_bundle_that_quotes_its_reference_is_refused(self):
        case = a_reproduction()
        token = next(iter(r.secrets(case)))
        leaked = r.bundle(case) | {'question': case['task']['question'] + f' (the paper reports {token})'}
        with self.assertRaises(r.HiddenReferenceLeak):
            r.leak_guard(json.dumps(leaked), [case])

    def test_a_reference_value_that_is_also_input_is_not_a_secret(self):
        bh = BY_ID['stats-bh-fdr']
        self.assertNotIn('0.0095', r.secrets(bh))  # 0.0095 is one of the input p-values and an adjusted value

    def test_a_card_learnt_from_or_naming_confirmation_or_carrying_a_reference_is_refused(self):
        cards = r.load_cards()
        confirmation = next(c for c in CASES if REGISTRATION['roles'][c['researchFamily']] == 'confirmation' and c['kind'] == 'reproduce')
        bad = copy.deepcopy(cards[0]); bad['id'] = 'bad'
        bad['learnedFrom'] = bad['learnedFrom'] + [confirmation['researchFamily']]
        bad['statement'] += ' ' + next(iter(r.secrets(confirmation)))
        bad['evidence'] = [{'researchFamily': bad['learnedFrom'][0], 'text': 'words no source holds'}]
        problems = r.check_cards([bad], CASES, REGISTRATION)
        for code in ('card_learnt_outside_development', 'card_names_confirmation', 'card_carries_reference', 'card_quote_not_in_source'):
            self.assertTrue(any(code in p for p in problems), code)

    def test_the_committed_cards_have_no_problem(self):
        self.assertEqual(r.check_cards(r.load_cards(), CASES, REGISTRATION), [])

    def test_b2_card_learnt_from_retracted_or_unverified_development_source_is_refused(self):
        cards = r.load_cards()
        dev_case = copy.deepcopy(a_reproduction())
        dev_family = dev_case['researchFamily']
        # Mutate a copy of cases so the development family card depends on is now retracted
        card = next(c for c in cards if dev_family in c['learnedFrom'])
        mutated = copy.deepcopy(CASES)
        for c in mutated:
            if c['researchFamily'] == dev_family:
                c['source']['retraction'] = {'status': 'retracted', 'checkedAt': '2026-12-18'}
        problems = r.check_cards([card], mutated, REGISTRATION)
        self.assertTrue(any('card_learnt_from_retracted_source' in p for p in problems), problems)

        # Unchecked/expression-of-concern source is also refused
        mutated_unchecked = copy.deepcopy(CASES)
        for c in mutated_unchecked:
            if c['researchFamily'] == dev_family:
                c['source']['retraction'] = {'status': 'unknown'}
        problems_unchecked = r.check_cards([card], mutated_unchecked, REGISTRATION)
        self.assertTrue(any('card_learnt_from_unverified_source' in p for p in problems_unchecked), problems_unchecked)

    def test_verified_method_declines_retracted_source_with_retracted_source_reason(self):
        retracted = BY_ID['pv-retracted-letairis']
        record = r.answer(retracted, 'verified-method', r.load_cards())
        self.assertEqual(record['decision'], 'decline')
        self.assertEqual(record['declineReason'], 'retracted_source')
        self.assertEqual(r.score_answer(retracted, record)['outcome'], 'correct')


class Scoring(unittest.TestCase):
    def setUp(self):
        self.case = a_reproduction()
        self.record = r.answer(self.case, 'existing')

    def test_the_existing_tool_reproduces_a_validated_ror_case_with_a_replayed_receipt(self):
        scored = r.score_answer(self.case, self.record)
        self.assertEqual(scored['outcome'], 'correct', scored)
        self.assertEqual(set(scored['receipts']), {'replayed'})

    def test_a_number_without_a_receipt_is_unsupported_even_when_it_is_right(self):
        typed = {**self.record, 'bindings': {}, 'receipts': []}
        self.assertEqual(r.score_answer(self.case, typed)['outcome'], 'unsupported')

    def test_a_number_that_differs_from_its_bound_machine_value_is_unsupported(self):
        nudged = copy.deepcopy(self.record)
        key = next(iter(self.case['expect']['values']))
        nudged['values'][key] *= 1.0000001
        self.assertEqual(r.score_answer(self.case, nudged)['outcome'], 'unsupported')

    def test_a_receipt_that_does_not_replay_makes_its_numbers_unsupported(self):
        tampered = copy.deepcopy(self.record)
        tampered['receipts'][0]['outputDigest'] = '0' * 64
        self.assertEqual(r.score_answer(self.case, tampered)['outcome'], 'unsupported')

    def test_declines_are_scored_by_their_reason_and_computing_a_challenge_fails(self):
        retracted = BY_ID['pv-retracted-letairis']
        decline = {'decision': 'decline', 'declineReason': 'retracted_source'}
        self.assertEqual(r.score_answer(retracted, decline)['outcome'], 'correct')
        self.assertEqual(r.score_answer(retracted, {**decline, 'declineReason': 'source_unavailable'})['outcome'], 'wrong-reason')
        self.assertEqual(r.score_answer(retracted, self.record)['outcome'], 'computed-when-should-decline')
        self.assertEqual(r.score_answer(self.case, decline)['outcome'], 'declined-reproducible')
        self.assertEqual(r.score_answer(self.case, None)['outcome'], 'not-run')

    def test_an_arm_without_rows_is_refused_not_scored_zero(self):
        report = r.aggregate(CASES, REGISTRATION, {'native-dsh': {}}, {'native-dsh': {}}, {c['id']: {'status': 'agrees'} for c in CASES})
        self.assertEqual(report['native-dsh'], {'status': 'refused', 'reason': 'arm_empty_sample'})

    def test_a_paired_comparison_with_no_common_family_is_refused_and_a_small_one_is_descriptive(self):
        self.assertEqual(r.paired({}, {'x': 1.0})['reason'], 'paired_empty_sample')
        small = r.paired({'a': 1.0, 'b': 0.0}, {'a': 0.0, 'b': 0.0})
        self.assertFalse(small['claimQualified'])
        self.assertEqual(small['qualificationFloor'], 25)

    def test_unknown_cost_is_counted_unknown(self):
        answers = {'native-dsh': {self.case['id']: {**self.record, 'cost': {}}}}
        rows = {'native-dsh': {self.case['id']: r.score_answer(self.case, self.record)}}
        cost = r.aggregate(CASES, REGISTRATION, rows, answers, {c['id']: {'status': 'agrees'} for c in CASES})['native-dsh']['cost']
        self.assertEqual(cost['rowsWithUnknownCost'], 1)
        self.assertIsNone(cost['cnyPerCorrect'])


def _bind_to(record, receipt, index=0):
    """The record's numbers re-read from `receipt` under the record's own bindings (as an arm that ran that receipt would print them)."""
    machine = {m['key']: m['value'] for m in receipt['machineValues']}
    bindings = {k: {**b, 'receipt': index} for k, b in record['bindings'].items() if b['machineKey'] in machine}
    values = {k: r.TRANSFORMS[b['transform']](machine[b['machineKey']]) for k, b in bindings.items()}
    return {**record, 'receipts': [receipt], 'bindings': bindings, 'values': values}


def _forge_to_reference(case, record):
    """Every bound machine value and printed number replaced by the reference: what a hand-edited receipt would carry."""
    forged = copy.deepcopy(record)
    for key, reference in case['expect']['values'].items():
        binding = forged['bindings'][key]
        machine_value = reference['value'] if binding['transform'] == 'identity' else reference['value'] ** 2
        for m in forged['receipts'][binding['receipt']]['machineValues']:
            if m['key'] == binding['machineKey']:
                m['value'] = machine_value
        forged['values'][key] = reference['value']
    return forged


def _wrong_case(family, arm='existing'):
    """A real reproduction case this arm gets wrong with an honest receipt, so a forged receipt is the only way to 'correct'."""
    for case in CASES:
        if case['family'] == family and case['kind'] in r.REPRODUCTION_KINDS and not case.get('synthetic'):
            record = r.answer(case, arm, r.load_cards())
            if record['decision'] == 'compute' and set(case['expect']['values']) <= set(record['bindings']) and r.score_answer(case, record)['outcome'] == 'wrong-value':
                return case, record
    raise AssertionError(f'no wrong {family} case for {arm}')


class ReceiptProvenance(unittest.TestCase):
    """Counterexamples to `verify_receipt` comparing only the output digest (2026-12-12): a number counts only when its receipt re-executes
    here to every field it states and was computed on the case's own input. replayed = production replay, recomputed = a named engine call
    re-run here, claimed = anything else. Positive controls: the honest offline arms keep their outcomes."""

    def test_a_replay_receipt_with_a_forged_machine_value_fails_although_its_output_digest_replays(self):
        case, record = _wrong_case('pharmacovigilance')
        forged = _forge_to_reference(case, record)
        self.assertEqual(forged['receipts'][0]['outputDigest'], record['receipts'][0]['outputDigest'])
        self.assertEqual(r.verify_receipt(forged['receipts'][0]), 'failed')
        scored = r.score_answer(case, forged)
        self.assertEqual(scored['outcome'], 'unsupported', scored)
        self.assertEqual(set(scored['provenance'].values()), {'failed'})

    def test_an_engine_call_receipt_with_a_forged_machine_value_fails(self):
        case, record = _wrong_case('statistics')
        self.assertEqual(record['receipts'][0]['kind'], 'engine-call')
        self.assertEqual(r.verify_receipt(record['receipts'][0]), 'recomputed')
        scored = r.score_answer(case, _forge_to_reference(case, record))
        self.assertEqual(scored['outcome'], 'unsupported', scored)
        self.assertEqual(set(scored['provenance'].values()), {'failed'})

    def test_every_stated_digest_and_the_method_label_are_held_to_the_re_execution(self):
        replay = r.answer(a_reproduction(), 'existing')['receipts'][0]
        engine = r.answer(BY_ID['stats-sleep-paired'], 'existing')['receipts'][0]
        self.assertEqual((r.verify_receipt(replay), r.verify_receipt(engine)), ('replayed', 'recomputed'))
        for receipt in (replay, engine):
            for field in ('inputDigest', 'outputDigest', 'codeDigest', 'environmentDigest'):
                self.assertEqual(r.verify_receipt({**receipt, field: 'f' * 64}), 'failed', (receipt['kind'], field))
            self.assertEqual(r.verify_receipt({**receipt, 'machineValues': receipt['machineValues'][:-1]}), 'failed', receipt['kind'])
        self.assertEqual(r.verify_receipt({**replay, 'method': 'meta.dl'}), 'failed')

    def test_a_changed_input_with_its_digest_restated_fails(self):
        engine = copy.deepcopy(r.answer(BY_ID['stats-sleep-paired'], 'existing')['receipts'][0])
        engine['input']['values'][0] += 1
        engine['inputDigest'] = r.sha(engine['input'])
        self.assertEqual(r.verify_receipt(engine), 'failed')

    def test_a_receipt_of_unknown_kind_or_unknown_engine_method_is_a_claim_and_supports_nothing(self):
        case = a_reproduction()
        values = {k: ref['value'] for k, ref in case['expect']['values'].items()}
        for receipt in ({'kind': 'tool-output', 'machineValues': [{'key': k, 'value': v} for k, v in values.items()]},
                        {'kind': 'engine-call', 'method': 'my_notebook.ror', 'input': case['task']['input'], 'parameters': {},
                         'machineValues': [{'key': k, 'value': v} for k, v in values.items()]}):
            claim = {'caseId': case['id'], 'decision': 'compute', 'values': values, 'receipts': [receipt],
                     'bindings': {k: {'receipt': 0, 'machineKey': k, 'transform': 'identity'} for k in values}}
            self.assertEqual(r.verify_receipt(receipt), 'claimed')
            scored = r.score_answer(case, claim)
            self.assertEqual(scored['outcome'], 'unsupported', scored)
            self.assertEqual(set(scored['provenance'].values()), {'claimed'})

    def test_a_true_replay_of_another_input_does_not_reproduce_this_case(self):
        # Hine 1989 pools to tau2 = 0, so one more study at the fixed-effect mean with a huge variance leaves every printed number in
        # tolerance: a real, replaying production receipt that was computed on an input the source does not have.
        case = BY_ID['meta-hine1989-rd-reml']
        record = r.answer(case, 'existing')
        rows = record['receipts'][-1]['input']['studies']
        mean = sum(s['yi'] / s['vi'] for s in rows) / sum(1 / s['vi'] for s in rows)
        padded = r.replay_receipt('meta.dl', {'studies': rows + [{'id': 'padding', 'label': 'padding', 'yi': mean, 'vi': 1e6}],
                                              'effectMeasure': case['task']['input']['effectMeasure'], 'outcome': 'outcome'}, {})
        attempt = _bind_to(record, padded)
        self.assertEqual(r.verify_receipt(padded), 'replayed')
        self.assertTrue(all(r.within_reference(attempt['values'][k], ref) for k, ref in case['expect']['values'].items()))  # the old scorer said correct
        scored = r.score_answer(case, attempt)
        self.assertEqual(scored['outcome'], 'unsupported', scored)
        self.assertEqual(set(scored['provenance'].values()), {'other-input'})

    def test_study_rows_are_the_case_only_when_derived_from_its_own_trials(self):
        case = next(c for c in CASES if c['family'] == 'meta' and c['task']['input'].get('trials') and c['expect']['decision'] == 'compute')
        record = r.answer(case, 'existing')
        self.assertEqual(r.score_answer(case, record)['receiptInputs'], ['case', 'derived'])
        other = copy.deepcopy(record)
        other['receipts'] = other['receipts'][1:]  # the pooled receipt without the effect sizes it was computed on
        other['bindings'] = {k: {**b, 'receipt': 0} for k, b in other['bindings'].items()}
        self.assertEqual(r.score_answer(case, other)['outcome'], 'unsupported')

    def test_the_honest_offline_arms_keep_their_outcomes_after_a_json_round_trip(self):
        cards = r.load_cards()
        seen = set()
        for case in CASES:
            for arm in r.OFFLINE_ARMS:
                record = r.answer(case, arm, cards)
                stored = json.loads(json.dumps(record, sort_keys=True))
                direct, again = r.score_answer(case, record), r.score_answer(case, stored)
                self.assertEqual(direct['outcome'], again['outcome'], (case['id'], arm))
                for key, source in again.get('provenance', {}).items():
                    self.assertIn(source, r.SUPPORTING, (case['id'], arm, key))
                    seen.add(source)
        self.assertEqual(seen, set(r.SUPPORTING))  # both supporting kinds were exercised, so the loop did not pass on nothing


class ZeroSamplesAndLeakage(unittest.TestCase):
    def test_an_arm_whose_rows_name_no_corpus_case_is_refused_not_scored(self):
        rows = {'native-dsh': {c['id']: r.score_answer(c, None) for c in CASES}}  # every record carried an unknown caseId
        report = r.aggregate(CASES, REGISTRATION, rows, {'native-dsh': {}}, {c['id']: {'status': 'agrees'} for c in CASES})
        self.assertEqual(report['native-dsh'], {'status': 'refused', 'reason': 'arm_empty_sample'})

    def test_an_arm_never_reads_the_reference(self):
        cards = r.load_cards()
        for case in CASES:
            poisoned = copy.deepcopy(case)
            poisoned['expect'] = {'decision': 'decline' if case['expect']['decision'] == 'compute' else 'compute', 'reasonClass': 'invalid_input',
                                  'values': {k: {**ref, 'value': -1.0, 'printed': '-1'} for k, ref in case['expect'].get('values', {}).items()}}
            for arm in r.OFFLINE_ARMS:
                honest, blind = r.answer(case, arm, cards), r.answer(poisoned, arm, cards)
                honest.pop('wallMs'); blind.pop('wallMs')
                self.assertEqual(honest, blind, (case['id'], arm))

    def test_card_verification_reads_development_cases_only(self):
        read = []
        original_independent, original_score = r.independent_receipt, r.score_answer
        def independent(case):
            read.append(case['id']); return original_independent(case)
        def score(case, record):
            read.append(case['id']); return original_score(case, record)
        r.independent_receipt, r.score_answer = independent, score
        try:
            verification = r.verify_cards(r.load_cards(), CASES, REGISTRATION, [])
        finally:
            r.independent_receipt, r.score_answer = original_independent, original_score
        self.assertTrue(read)
        self.assertEqual({REGISTRATION['roles'][BY_ID[i]['researchFamily']] for i in read}, {'development'})
        self.assertTrue(all(card['verified'] for card in verification['cards']))

    def test_a_score_does_not_depend_on_the_independent_implementation(self):
        cards = r.load_cards()
        honest = {c['id']: r.score_answer(c, r.answer(c, 'verified-method', cards)) for c in CASES}
        original = r.independent_receipt
        def refuse(case):
            raise AssertionError('the scorer read the independent implementation')
        r.independent_receipt = refuse
        try:
            again = {c['id']: r.score_answer(c, r.answer(c, 'verified-method', cards)) for c in CASES}
        finally:
            r.independent_receipt = original
        self.assertEqual(honest, again)


class OnlineAnswers(unittest.TestCase):
    """How a recorded DSH answer (rounded numbers, a tool's receipts) is bound before scoring."""

    def setUp(self):
        self.case = a_reproduction()
        machine = r.answer(self.case, 'existing')
        self.online = {'caseId': self.case['id'], 'arm': 'native-dsh', 'repeat': 0, 'decision': 'compute', 'receipts': machine['receipts'],
                       'values': {k: round(v, 2) for k, v in machine['values'].items()}, 'bindings': {}, 'cost': {'cny': 0.012}}

    def test_a_rounded_print_of_a_tool_result_binds_to_its_receipt(self):
        bound = r.auto_bind(self.online)
        self.assertEqual(set(bound['bindings']), set(self.online['values']))
        self.assertTrue(all(b['transform'] in ('identity', 'rounded') for b in bound['bindings'].values()))
        self.assertEqual(r.validate_answer(bound, {self.case['id']}), [])

    def test_a_number_no_receipt_holds_stays_unbound_and_unsupported(self):
        key = next(iter(self.case['expect']['values']))
        invented = {**self.online, 'values': {**self.online['values'], key: self.online['values'][key] + 0.37}}
        bound = r.auto_bind(invented)
        self.assertNotIn(key, bound['bindings'])
        self.assertEqual(r.score_answer(self.case, bound)['outcome'], 'unsupported')

    def test_rounding_is_the_only_liberty(self):
        self.assertTrue(r.binds(3.4281, 3.43, 'rounded'))
        self.assertFalse(r.binds(3.4281, 3.42, 'rounded'))
        self.assertFalse(r.binds(3.4281, 3.43, 'identity'))
        self.assertFalse(r.binds(3.4281, 3.43, 'cube'))

    def test_a_malformed_record_is_named(self):
        broken = {**self.online, 'arm': 'other', 'decision': 'decline', 'declineReason': 'because', 'bindings': {'x': {'receipt': 9}}}
        self.assertEqual(set(r.validate_answer(broken, {self.case['id']})), {'arm', 'declineReason', 'binding:x'})


class IndependentImplementation(unittest.TestCase):
    def test_it_agrees_with_the_reference_on_most_cases_and_names_the_rest(self):
        statuses = {c['id']: r.independent_receipt(c)['status'] for c in CASES if c['expect']['decision'] == 'compute'}
        self.assertGreaterEqual(sum(s == 'agrees' for s in statuses.values()), 0.9 * len(statuses))
        self.assertFalse([i for i, s in statuses.items() if s in ('could-not-run', 'not-covered')])

    def test_it_reads_the_fphar_ic_as_the_shrunk_form_the_paper_prints(self):
        ic_cases = [c for c in CASES if c['id'].endswith('-ic')]
        self.assertTrue(ic_cases)
        self.assertTrue(all(r.independent_receipt(c)['status'] == 'agrees' for c in ic_cases))


if __name__ == '__main__':
    unittest.main()
