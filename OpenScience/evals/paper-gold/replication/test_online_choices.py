"""The model selects an operation. It never supplies data, code or numbers."""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import online_choices as online


class OnlineChoices(unittest.TestCase):
    def setUp(self):
        self.bundles = [online.lab.bundle(c) for c in online.lab.load_corpus()]
        self.roles = {row['caseId']: 'confirmation' if i % 2 else 'development' for i, row in enumerate(self.bundles)}

    def test_prompts_have_no_reference_or_case_identifier_and_no_mixed_partitions(self):
        batches = online.plan(self.bundles, self.roles, None)
        self.assertCountEqual([i for b in batches for i in b['caseIds']], self.roles.keys())
        for batch in batches:
            self.assertEqual(len({self.roles[i] for i in batch['caseIds']}), 1)
            text = batch['turns'][0]['text']
            for field in ['"expect"', '"caseId"', '"code"', *batch['caseIds']]:
                self.assertNotIn(field, text)
        with self.assertRaises(ValueError):
            online.plan([{**self.bundles[0], 'expect': {}}], self.roles, None)
        with self.assertRaises(ValueError):
            online.plan([], self.roles, None)

    def test_no_quarantined_or_unidentified_title_in_retrieval(self):
        candidates = [{'pmid': '12', 'status': 'quarantine', 'reasons': ['registered-confirmation']},
                      {'pmid': '34', 'status': 'awaiting-family-and-rights-review', 'reasons': []}]
        tracks = [{'track': 'adr', 'items': [{'pmid': i, 'title': 'Index ' + i} for i in ('12', '34', '56')]}]
        self.assertEqual(online.titles({'candidates': candidates}, tracks), {'pharmacovigilance': ['Index 34']})
        with self.assertRaises(ValueError):
            online.plan(self.bundles, self.roles, {})

    def test_replies_are_closed_choices_with_exact_cardinality(self):
        batch = {'caseIds': ['opaque'], 'family': 'meta'}
        for value in [[], ['DL', 'DL'], [2], ['welch'], ['anything'], [{'method': 'DL'}], ['../runner']]:
            with self.assertRaises(ValueError):
                online.parse_choices(json.dumps(value), batch)
        self.assertEqual(online.parse_choices('["DL"]', batch), ['DL'])

    def test_a_choice_runs_the_shared_instrument_only_on_compatible_inputs(self):
        row = next(b for b in self.bundles if b['caseId'] == 'stats-sleep-paired')
        for arm in ('native-dsh', 'retrieval'):
            record = online.execute(row, 'paired', arm)
            self.assertTrue(record['values'])
            self.assertEqual(online.lab.verify_receipt(record['receipts'][0]), 'recomputed')
            self.assertEqual(online.execute(row, 'logistic', arm)['declineReason'], 'invalid_input')

    def test_one_omitted_case_lowers_family_agreement_even_when_the_others_pass(self):
        rows = [{'id': i, 'researchFamily': 'f'} for i in ['a', 'b']]
        scores = {'a': {'outcome': 'correct'}, 'b': {'outcome': 'not-run'}}
        self.assertEqual(online.lab.family_scores(rows, {'roles': {'f': 'confirmation'}}, scores, 'confirmation'), {'f': .5})
