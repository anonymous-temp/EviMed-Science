"""Properties of the reference review. Run: python3 -B -m unittest evals/paper-gold/replication/test_reference_review.py (from OpenScience).

The tests read the committed corpus, the meta engine's committed worked examples and synthetic tables. The Europe PMC
snapshots are untracked: the tests that need them skip with a reason when they are absent or differ from the recorded
sha256, and the corpus-only tests assert that the review then reports the table-wide controls `unavailable`, never as passed.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import reference_review as rr  # noqa: E402

CASES = rr.load_cases()
ROLES = rr.load_roles()


def snapshot(pmcid: str, case_id: str) -> Path | None:
    path = rr.DEFAULT_SOURCES / f'{pmcid}.xml'
    return path if path.is_file() and rr.file_sha256(path) == CASES[case_id]['source']['sha256'] else None


T003 = snapshot('PMC12735144', 'pv-pmc12735144-atorvastatin')
T2 = snapshot('PMC12823856', 'pv-pmc12823856-cyclophosphamide')


class Rounding(unittest.TestCase):
    def test_half_up_works_on_the_decimal_text_not_the_binary_float(self):
        self.assertEqual(rr.round_to(1.825, 2), Decimal('1.83'))
        self.assertEqual(round(1.825, 2), 1.82)  # why the review never rounds the float

    def test_two_stage_rounding_moves_a_value_just_below_a_half_unit_up(self):
        self.assertEqual(rr.round_to(1.824886, 2), Decimal('1.82'))
        self.assertEqual(rr.double_round(1.824886, 2), Decimal('1.83'))

    def test_two_stage_rounding_is_not_a_wider_tolerance(self):
        # positive control: an ordinary value prints the same both ways
        self.assertEqual(rr.double_round(1.8244, 2), Decimal('1.82'))
        # counterexample: a value in [p + 0.45u, p + 0.5u) prints p only under single rounding
        self.assertEqual(rr.round_to(1.8247, 2), Decimal('1.82'))
        self.assertEqual(rr.double_round(1.8247, 2), Decimal('1.83'))

    def test_the_bands_name_the_rule_a_set_of_prints_follows(self):
        follows = lambda values: rr.rounding_bands([rr.classify_print(v, p) for v, p in values])['consistentWith']  # noqa: E731
        self.assertEqual(follows([(1.824886, '1.83'), (3.2508, '3.25')]), 'two-stage')
        self.assertEqual(follows([(1.8247, '1.82'), (3.2508, '3.25')]), 'single')
        self.assertEqual(follows([(3.2508, '3.25')]), 'both')
        self.assertEqual(follows([(1.824886, '1.83'), (1.8247, '1.82')]), 'neither')
        self.assertEqual(follows([(1.70, '1.80')]), 'neither')
        self.assertEqual(follows([]), 'unavailable')


class Statistics(unittest.TestCase):
    def test_two_by_two_by_hand(self):
        v = rr.two_by_two(drug_event=10, drug_other=20, other_event=30, other_other=40)
        self.assertAlmostEqual(v['ror'], 10 * 40 / (20 * 30), places=14)
        self.assertAlmostEqual(v['prr'], (10 / 30) / (30 / 70), places=14)
        self.assertAlmostEqual(v['chi2'], 100 * (400 - 600) ** 2 / (30 * 70 * 40 * 60), places=12)
        self.assertAlmostEqual(v['chi2_yates'], 100 * (200 - 50) ** 2 / (30 * 70 * 40 * 60), places=12)
        self.assertAlmostEqual(math.log(v['ror_upper'] / v['ror']), 1.96 * math.sqrt(1 / 10 + 1 / 20 + 1 / 30 + 1 / 40), places=12)

    def test_the_cell_layout_matters_for_prr_and_not_for_ror(self):
        # the counterexample a swapped layout would be: same ROR, different PRR
        right = rr.two_by_two(27, 1789, 2756, 310330)
        swapped = rr.two_by_two(27, 2756, 1789, 310330)
        self.assertAlmostEqual(right['ror'], swapped['ror'], places=12)
        self.assertGreater(abs(right['prr'] - swapped['prr']), 1e-3)

    def test_a_zero_cell_is_refused_not_corrected(self):
        with self.assertRaises(ValueError):
            rr.two_by_two(0, 10, 10, 10)

    def test_dersimonian_laird_on_two_studies_by_hand(self):
        y, v = [0.0, 1.0], [0.1, 0.1]
        q = 0.5 ** 2 / 0.1 * 2
        tau2 = (q - 1) / (20 - 200 / 20)
        got = rr.dersimonian_laird(y, v)
        self.assertAlmostEqual(got['tau2'], tau2, places=14)
        self.assertAlmostEqual(got['estimate'], 0.5, places=14)
        self.assertEqual(rr.dersimonian_laird([0.0, 0.0], [0.1, 0.1])['tau2'], 0.0)

    @unittest.skipUnless(rr.WORKED_EXAMPLES.is_file(), 'the meta engine worked examples are not in this checkout')
    def test_reml_reproduces_the_worked_example_on_the_same_inputs(self):
        entry = next(c for c in json.loads(rr.WORKED_EXAMPLES.read_text())['cases'] if c['case_id'] == 'normand1999_length_of_stay')
        got = rr.reml([s['yi'] for s in entry['studies']], [s['vi'] for s in entry['studies']])
        self.assertLessEqual(abs(got['tau2'] - entry['expected']['reml']['tau2']), 5e-5)
        self.assertLessEqual(abs(got['estimate'] - entry['expected']['reml']['estimate']), 5e-5)


class CorpusOnlyReview(unittest.TestCase):
    """The review as CI runs it: no snapshots, so every table-wide control must read unavailable."""

    @classmethod
    def setUpClass(cls):
        cls.before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(rr.CORPUS.glob('*.json'))}
        cls.report = rr.review(None)
        cls.by_id = {c['caseId']: c for c in cls.report['cases']}

    def test_the_five_cases_are_real_compute_reproductions(self):
        self.assertEqual(len(rr.REVIEWED), 5)
        for case_id in rr.REVIEWED:
            self.assertEqual(CASES[case_id]['expect']['decision'], 'compute')
            self.assertIn(ROLES[CASES[case_id]['researchFamily']], ('development', 'confirmation'))

    def test_without_snapshots_controls_are_unavailable_and_transcription_unchecked(self):
        for case_id in rr.REVIEWED[1:]:
            review = self.by_id[case_id]
            self.assertEqual(review['source']['snapshot']['status'], 'unavailable')
            self.assertEqual(review['controls']['status'], 'unavailable')
            self.assertEqual(review['axes']['inputTranscription']['finding'], 'not-checked')

    def test_the_three_table_3_rows_differ_only_by_two_stage_rounding(self):
        expected = {'pv-pmc12735144-atorvastatin': ['ror_lower'], 'pv-pmc12735144-dicyclomine': ['ror_lower'], 'pv-pmc12735144-nisoldipine': ['ror']}
        for case_id, keys in expected.items():
            review = self.by_id[case_id]
            self.assertEqual(review['disputedKeys'], keys)
            for key in keys:
                self.assertFalse(review['differences'][key]['singleHalfUp'])
                self.assertTrue(review['differences'][key]['doubleHalfUp'])
                self.assertLess(-1.1, review['differences'][key]['deltaInHalfUnits'])
            self.assertEqual(review['axes']['rounding']['finding'], 'explains')
            self.assertTrue(review['axes']['paperConflict']['logSymmetry']['consistent'])

    def test_a_miscount_cannot_explain_dicyclomine_or_nisoldipine_but_can_atorvastatin(self):
        for case_id in ('pv-pmc12735144-dicyclomine', 'pv-pmc12735144-nisoldipine'):
            self.assertEqual(self.by_id[case_id]['axes']['inputTranscription']['marginSearch']['tablesReproducingAll'], 0)
        self.assertGreater(self.by_id['pv-pmc12735144-atorvastatin']['axes']['inputTranscription']['marginSearch']['tablesReproducingAll'], 0)

    def test_cyclophosphamide_is_a_conflict_inside_the_paper(self):
        review = self.by_id['pv-pmc12823856-cyclophosphamide']
        self.assertEqual(review['disputedKeys'], ['prr', 'ror_upper'])
        for key in review['disputedKeys']:
            self.assertFalse(review['differences'][key]['singleHalfUp'] or review['differences'][key]['doubleHalfUp'])
        conflict = review['axes']['paperConflict']
        self.assertFalse(conflict['prr']['logSymmetry']['consistent'])
        self.assertFalse(conflict['prr']['rorPrrIdentity']['consistent'])
        self.assertTrue(conflict['rorUpper']['logSymmetry']['consistent'])
        for rule in ('single', 'twoStage'):
            search = review['axes']['inputTranscription']['marginSearch'][rule]
            self.assertTrue(search['transcribedIsBest'])
            self.assertEqual(search['tablesReproducingAll'], 0)
        self.assertGreater(review['axes']['definition']['rorZWindow'][0], 1.96)
        self.assertEqual(self.report['summary'][4]['cause'], 'paperConflict')

    def test_normand_tau2_is_input_rounding(self):
        review = self.by_id['meta-normand1999-md-dl']
        self.assertEqual(review['disputedKeys'], ['tau2'])
        rounding = review['axes']['rounding']
        low, high = rounding['roundingBox']['vertexRange']['tau2']
        self.assertTrue(low < 218.7216 < high)
        self.assertGreater(high - low, 20 * 0.0002)  # the rounding of vi moves tau2 far more than the scorer's half width
        self.assertTrue(rounding['witness']['exists'])
        self.assertLessEqual(rounding['witness']['largestShiftInHalfUnits'], 1.0)
        self.assertTrue(all(rounding['witness']['withinHalfUnit'].values()))
        counter = review['controls']['counterexamples']
        self.assertFalse(counter[0]['printedInside'])
        self.assertFalse(counter[1]['insideRange'])
        self.assertLess(counter[2]['chanceOfAgreementThisClose'], 0.01)
        if rr.WORKED_EXAMPLES.is_file():
            self.assertTrue(all(c['insideRoundingBox'] for c in review['controls']['positive']))
            self.assertTrue(review['source']['location']['localRecord']['inputsEqualCorpus'])

    def test_each_case_states_all_four_axes_a_conclusion_and_its_uncertainty(self):
        for review in self.report['cases']:
            self.assertEqual(set(review['axes']), {'rounding', 'inputTranscription', 'definition', 'paperConflict'})
            self.assertTrue(review['conclusion'])
            self.assertTrue(review['uncertainty'])

    def test_the_review_leaves_the_corpus_as_it_was(self):
        after = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in sorted(rr.CORPUS.glob('*.json'))}
        self.assertEqual(after, self.before)

    def test_the_review_cannot_reach_an_arm_unnoticed(self):
        import replication
        text = json.dumps(self.report, default=rr._json_default, ensure_ascii=False)
        confirmation = [CASES[i] for i in rr.REVIEWED if ROLES[CASES[i]['researchFamily']] == 'confirmation']
        self.assertTrue(confirmation)
        with self.assertRaises(replication.HiddenReferenceLeak):
            replication.leak_guard(text, confirmation)
        self.assertNotIn('import replication', (HERE / 'reference_review.py').read_text())  # independent of the code it reviews


class Counterexamples(unittest.TestCase):
    """The same procedures must reject what they are not: a real misprint is not rounding, a consistent print is no conflict."""

    def test_a_misprint_beyond_rounding_is_not_called_rounding(self):
        case = copy.deepcopy(CASES['pv-pmc12735144-atorvastatin'])
        case['expect']['values']['ror_lower'].update(value=1.84, printed='1.84')
        review = rr.review_pmc12735144(case, 'synthetic', None)
        self.assertEqual(review['axes']['rounding']['finding'], 'does-not-explain')

    def test_a_consistent_prr_print_raises_no_conflict(self):
        case = copy.deepcopy(CASES['pv-pmc12823856-cyclophosphamide'])
        case['expect']['values']['prr'].update(value=1.69, printed='1.69')
        review = rr.review_pmc12823856(case, 'synthetic', None)
        self.assertTrue(review['axes']['paperConflict']['prr']['logSymmetry']['consistent'])
        self.assertTrue(review['axes']['paperConflict']['prr']['rorPrrIdentity']['consistent'])
        self.assertNotIn('prr', review['disputedKeys'])

    def test_a_tau2_misprint_larger_than_input_rounding_is_not_explained(self):
        case = copy.deepcopy(CASES['meta-normand1999-md-dl'])
        case['expect']['values']['tau2'].update(value=218.7716, printed='218.7716')
        review = rr.review_normand(case, 'synthetic', None)
        self.assertEqual(review['axes']['rounding']['finding'], 'does-not-explain')
        self.assertFalse(review['axes']['rounding']['witness']['exists'])

    def test_a_snapshot_with_other_bytes_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, 'PMC12735144.xml').write_text('<article/>')
            path, status = rr.source_snapshot(Path(tmp), CASES['pv-pmc12735144-atorvastatin'])
        self.assertIsNone(path)
        self.assertEqual(status['status'], 'refused')

    def test_main_refuses_to_write_beside_the_corpus(self):
        argv = sys.argv
        sys.argv = ['reference_review.py', '--sources', str(HERE / 'missing'), '--out', str(HERE / 'corpus' / 'x')]
        try:
            with self.assertRaises(SystemExit):
                rr.main()
        finally:
            sys.argv = argv
        self.assertFalse((HERE / 'corpus' / 'x').exists())


class SyntheticTable(unittest.TestCase):
    """Table parsing and the table-wide audit on a constructed JATS table: no article text is copied."""

    HEADER = ['Suspect Drug', 'Reporting Odds Ratio (ROR)', 'ROR CI Lower Bound', 'ROR CI Upper Bound', 'Drug of Interest + AE of Interest',
              'Other Drugs + AE of Interest', 'Drug of Interest + Other AEs', 'Other Drugs + Other AEs']

    @staticmethod
    def discriminating_rows(rule) -> list[dict]:
        """Rows whose ROR lower bound falls in a band where single and two-stage rounding print different values."""
        rows = []
        for drug_other in range(2000, 40000, 7):
            cells = {'drugEvent': 5, 'otherEvent': 95, 'drugOther': drug_other, 'otherOther': 1_000_000}
            values = rr._row_values(cells)
            lower = values['ror_lower']
            if rr.round_to(lower, 2) != rr.double_round(lower, 2):
                rows.append({'cells': cells, 'printed': {k: str(rule(values[k], 2)) for k in ('ror', 'ror_lower', 'ror_upper')}})
            if len(rows) == 3:
                return rows
        raise AssertionError('no discriminating counts found')

    def xml(self, rows) -> str:
        cell = lambda tag, text: f'<{tag}>{text}</{tag}>'  # noqa: E731
        head = '<tr>' + ''.join(cell('th', h) for h in self.HEADER) + '</tr>'
        body = '<tr><td>With literature evidence</td></tr>'
        for i, r in enumerate(rows):
            c, p = r['cells'], r['printed']
            body += '<tr>' + ''.join(cell('td', x) for x in (f'Drug {i}', p['ror'], p['ror_lower'], p['ror_upper'], c['drugEvent'], c['otherEvent'],
                                                              f"{c['drugOther']:,}", f"{c['otherOther']:,}")) + '</tr>'
        return (f'<article><table-wrap id="medsci-13-00327-t003"><label>Table 3</label><table><thead>{head}</thead>'
                f'<tbody>{body}</tbody></table></table-wrap></article>')

    def audit(self, rule) -> dict:
        rows = self.discriminating_rows(rule)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp, 'table.xml')
            path.write_text(self.xml(rows))
            parsed = rr.table_t003(path)
        self.assertEqual([r['cells'] for r in parsed], [r['cells'] for r in rows])  # thousands separators read back as counts
        self.assertEqual({r['group'] for r in parsed}, {'With literature evidence'})
        return rr.table_audit(parsed, ('ror', 'ror_lower', 'ror_upper'))['all']

    def test_a_two_stage_table_is_recognised(self):
        self.assertEqual(self.audit(rr.double_round)['consistentWith'], 'two-stage')

    def test_a_single_rounding_table_is_not_called_two_stage(self):
        self.assertEqual(self.audit(rr.round_to)['consistentWith'], 'single')


@unittest.skipUnless(T003 and T2, 'Europe PMC snapshots absent or not the recorded bytes (untracked; operator machine only)')
class Snapshots(unittest.TestCase):
    def test_table_3_follows_two_stage_rounding_at_196_and_nothing_else_tested(self):
        rows = rr.table_t003(T003)
        self.assertEqual(len(rows), 14)
        at196 = rr.table_audit(rows, ('ror', 'ror_lower', 'ror_upper'))['all']
        self.assertEqual((at196['values'], at196['twoStageHalfUp'], at196['singleHalfUp'], at196['consistentWith']), (42, 42, 39, 'two-stage'))
        self.assertEqual(rr.table_audit(rows, ('ror', 'ror_lower', 'ror_upper'), rr.Z_EXACT)['all']['consistentWith'], 'neither')

    def test_table_2_follows_single_rounding_so_the_two_stage_test_discriminates_between_papers(self):
        audit = rr.table_audit(rr.table_t2(T2), ('prr', 'prr_lower', 'prr_upper', 'ror', 'ror_lower', 'ror_upper'))
        self.assertGreater(audit['all']['onlySingle'], 0)
        misses = sorted((m['group'], m['drug'], m['key']) for m in audit['singleRoundingMisses'])
        self.assertEqual(misses, [('FAERS', 'Cyclophosphamide', 'prr'), ('FAERS', 'Cyclophosphamide', 'ror_upper'),
                                  ('FAERS + CVAR + JADER', 'Doxorubicin hydrochloride liposome', 'ror_upper'), ('JADER', 'Gemcitabine hydrochloride', 'prr')])

    def test_table_2_prints_the_uncorrected_chi_square_it_does_not_state(self):
        rows = rr.table_t2(T2)
        self.assertEqual(rr.table_audit(rows, ('chi2',), alias={'chi2': 'chi2_yates'})['all']['singleHalfUp'], 0)
        self.assertEqual(rr.table_audit(rows, ('chi2',))['all']['singleHalfUp'], 38)

    def test_with_snapshots_transcription_is_checked_and_matches(self):
        report = rr.review(rr.DEFAULT_SOURCES)
        for review in report['cases'][1:]:
            self.assertEqual(review['source']['snapshot']['status'], 'verified')
            self.assertEqual(review['axes']['inputTranscription']['finding'], 'ruled-out')
        cyclo = report['cases'][4]['controls']
        self.assertIsNone(cyclo['rorZWindows']['commonToAllRows'])
        low, high = cyclo['prrZWindows']['commonToAllRows']
        self.assertTrue(low <= 1.96 <= high)


if __name__ == '__main__':
    unittest.main()
