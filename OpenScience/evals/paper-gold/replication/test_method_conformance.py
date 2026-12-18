"""Properties of the method-conformance outcome. Run: python3 -B -m unittest evals/paper-gold/replication/test_method_conformance.py (from OpenScience).

Each property has a revealing counterexample and a positive control. Every executed method is read from the re-execution of a receipt;
none of these tests calls a model or the network, and none writes a file.
"""
from __future__ import annotations

import copy
import json
import subprocess
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import method_conformance as mc  # noqa: E402
import replication as r  # noqa: E402

CASES = r.load_corpus()
BY_ID = {c['id']: c for c in CASES}
REGISTRATION = json.loads((HERE / 'registration.json').read_text())
CARDS = r.load_cards()


def judged(case, record):
    scored = r.score_answer(case, record)
    return scored, mc.conformance(case, record, scored)


def run(case_id, arm):
    case = BY_ID[case_id]
    return judged(case, r.answer(case, arm, CARDS, None))


def statistics_record(case, call):
    values, bindings, receipts = r.run_statistics(case, {'call': call})
    return {'caseId': case['id'], 'arm': 'native-dsh', 'decision': 'compute', 'values': values, 'bindings': bindings, 'receipts': receipts}


def compare_record(case, **parameters):
    """A verified compare_groups engine call with explicit parameters (contrast, test, level), bound as the offline arm binds it."""
    data = case['task']['input']
    parameters = {'contrast': list(data['contrast']), 'test': 'welch', **parameters}
    entry = r._stats_call('compare_groups', data, parameters)
    receipt = r.engine_receipt('analysis_methods.compare_groups', parameters, data, entry, r.STATS_CODE)
    values, bindings = {}, {}
    for key, path in (('estimate', 'estimate'), ('t', 'values.t'), ('df', 'values.df'), ('p', 'pValue'), ('ci_lower', 'interval.lower'), ('ci_upper', 'interval.upper')):
        r._bind(values, bindings, 0, receipt, key, path)
    return {'caseId': case['id'], 'arm': 'native-dsh', 'decision': 'compute', 'values': values, 'bindings': bindings, 'receipts': [receipt]}


def rebind(record, key, machine_key):
    out = copy.deepcopy(record)
    receipt = out['receipts'][out['bindings'][key]['receipt']]
    out['values'][key] = {m['key']: m['value'] for m in receipt['machineValues']}[machine_key]
    out['bindings'][key] = {**out['bindings'][key], 'machineKey': machine_key, 'transform': 'identity'}
    return out


class Vocabulary(unittest.TestCase):
    def test_the_statuses_and_version_are_the_ones_agreed_with_decide(self):
        self.assertEqual(mc.STATUSES, ('match', 'mismatch', 'unknown', 'not-applicable'))
        self.assertEqual(mc.VERSION, 1)
        self.assertEqual(set(mc.PASSING), {'match', 'not-applicable'})

    def test_the_admissible_list_states_its_review_status_and_does_not_claim_a_review_it_lacks(self):
        record = mc.admissible_record()
        self.assertEqual(record['version'], 1)
        self.assertIn('awaiting independent statistician review', record['review']['status'])
        self.assertIn('not a statistician', record['review']['independentReview']['by'])
        self.assertTrue(record['review']['independentReview']['open'])

    def test_every_supplement_entry_names_a_corpus_case_and_its_basis(self):
        for case_id, entry in mc.SUPPLEMENT.items():
            self.assertIn(case_id, BY_ID)
            self.assertTrue(entry.get('basis'))


class CoincidentNumbers(unittest.TestCase):
    """Hine 1989 asks for REML; DerSimonian-Laird gives the same estimate, interval and tau-squared there."""

    def test_the_default_dl_passes_numerically_and_fails_on_method(self):
        scored, found = run('meta-hine1989-rd-reml', 'existing')
        self.assertEqual(scored['outcome'], 'correct')
        self.assertEqual(found['status'], 'mismatch')
        for key in ('estimate', 'ci_lower', 'ci_upper', 'tau2'):
            entry = found['keys'][key]
            self.assertEqual((entry['required']['tau'], entry['executed']['tau'], entry['dimensions']['tau']), ('REML', 'DL', 'mismatch'), key)

    def test_the_reml_call_matches_and_its_numbers_are_the_dl_numbers(self):
        dl, reml = r.answer(BY_ID['meta-hine1989-rd-reml'], 'existing'), r.answer(BY_ID['meta-hine1989-rd-reml'], 'verified-method', CARDS, None)
        scored, found = judged(BY_ID['meta-hine1989-rd-reml'], reml)
        self.assertEqual((scored['outcome'], found['status']), ('correct', 'match'))
        for key, reference in BY_ID['meta-hine1989-rd-reml']['expect']['values'].items():  # the coincidence itself
            self.assertTrue(r.within_reference(dl['values'][key], reference) and r.within_reference(reml['values'][key], reference), key)

    def test_the_joint_score_counts_the_coincidence_as_numeric_only(self):
        rows = {}
        for arm in ('existing', 'verified-method'):
            scored, found = run('meta-hine1989-rd-reml', arm)
            rows[arm] = {'meta-hine1989-rd-reml': {**scored, 'methodConformance': found['status']}}
        joint = mc.joint(CASES, REGISTRATION, rows)
        existing = joint['existing']['families']['meta/confirmation']['reproduction']
        verified = joint['verified-method']['families']['meta/confirmation']['reproduction']
        self.assertEqual((existing['numericCorrect'], existing['jointCorrect'], existing['numericCorrectMethodMismatch']), (1, 0, ['meta-hine1989-rd-reml']))
        self.assertEqual((verified['numericCorrect'], verified['jointCorrect']), (1, 1))

    def test_a_stated_shrinkage_ic_reproduced_by_the_crude_ic_is_a_method_mismatch(self):
        case = copy.deepcopy(BY_ID['pv-pmc12823856-olaparib-ic'])
        case['id'], case['researchFamily'] = 'synthetic-stated-shrinkage-ic', 'synthetic:stated-shrinkage-ic'  # the source states the 0.5 shrinkage
        scored, found = judged(case, r.answer(case, 'existing'))
        self.assertEqual(scored['outcome'], 'correct')  # the crude IC rounds to the printed shrunk IC at these counts
        self.assertEqual(found['status'], 'mismatch')
        self.assertEqual((found['keys']['ic']['required']['estimand'], found['keys']['ic']['executed']['estimand']), ('ic-shrinkage-0.5', 'ic-crude'))

    def test_a_variant_inferred_only_from_the_printed_numbers_is_not_established(self):
        scored, found = run('pv-pmc12823856-olaparib-ic', 'existing')
        self.assertEqual(scored['outcome'], 'correct')
        self.assertEqual((found['status'], found['keys']['ic']['dimensions']['estimand']), ('unknown', 'unknown:not-established'))


class LabelsAreNotEvidence(unittest.TestCase):
    def setUp(self):
        self.case = BY_ID['meta-hine1989-rd-reml']
        self.dl = r.answer(self.case, 'existing')

    def test_a_method_label_on_the_answer_or_the_receipt_changes_nothing(self):
        labelled = copy.deepcopy(self.dl)
        reml_card = next(c for c in CARDS if c['family'] == 'meta')
        labelled.update({'card': reml_card['digest'], 'cardId': reml_card['id'], 'method': 'REML'})
        labelled['receipts'][0]['executedMethod'] = {'model': 'random', 'tau_estimator': 'REML', 'ci_method': 'normal_wald'}
        labelled['receipts'][0]['parameters'] = {}
        scored, found = judged(self.case, labelled)
        self.assertEqual(scored['outcome'], 'correct')
        self.assertEqual(found['status'], 'mismatch')

    def test_a_replay_receipt_relabelled_reml_does_not_re_execute_and_supports_no_method(self):
        relabelled = copy.deepcopy(self.dl)
        relabelled['receipts'][0]['method'] = 'meta.reml'
        scored, found = judged(self.case, relabelled)
        self.assertEqual(scored['outcome'], 'unsupported')
        self.assertEqual(found['status'], 'unknown')

    def test_an_engine_call_named_reml_that_carries_dl_numbers_fails_re_execution(self):
        rows = [{'id': s['id'], 'label': s['id'], 'yi': s['yi'], 'vi': s['vi']} for s in self.case['task']['input']['studies']]
        parameters = {'effectMeasure': 'RD', 'outcome': 'outcome', 'kwargs': {}}
        dl_result = r._meta_engine_call('random_effects_dl', rows, parameters)
        forged = r.engine_receipt('new_meta.engines.meta_engine.random_effects_reml', parameters, rows, dl_result, r.META_CODE)
        values, bindings = r._meta_values(forged, 0, '')
        record = {'caseId': self.case['id'], 'arm': 'native-dsh', 'decision': 'compute', 'values': values, 'bindings': bindings, 'receipts': [forged]}
        scored, found = judged(self.case, record)
        self.assertEqual(set(scored['receipts']), {'failed'})
        self.assertEqual(found['status'], 'unknown')

    def test_a_hand_written_receipt_of_the_right_numbers_is_a_claim(self):
        claimed = copy.deepcopy(self.dl)
        claimed['receipts'][0] = {'kind': 'reml-result', 'method': 'random_effects_reml', 'machineValues': claimed['receipts'][0]['machineValues']}
        scored, found = judged(self.case, claimed)
        self.assertEqual((scored['outcome'], found['status']), ('unsupported', 'unknown'))

    def test_one_number_from_the_wrong_receipt_makes_the_case_a_mismatch(self):
        reml = r.answer(self.case, 'verified-method', CARDS, None)
        mixed = copy.deepcopy(reml)
        mixed['receipts'].append(self.dl['receipts'][0])
        mixed['bindings']['tau2'] = {'receipt': len(mixed['receipts']) - 1, 'machineKey': 'values.tau_squared', 'transform': 'identity'}
        mixed['values']['tau2'] = {m['key']: m['value'] for m in self.dl['receipts'][0]['machineValues']}['values.tau_squared']
        scored, found = judged(self.case, mixed)
        self.assertEqual(scored['outcome'], 'correct')
        self.assertEqual((found['status'], found['keys']['estimate']['status'], found['keys']['tau2']['status']), ('mismatch', 'match', 'mismatch'))


class MetaEstimatorsAndIntervals(unittest.TestCase):
    def test_a_random_effects_pool_for_a_fixed_effect_question_is_a_mismatch_and_the_fixed_pool_matches(self):
        self.assertEqual(run('meta-raudenbush1985-md-fixed', 'existing')[1]['status'], 'mismatch')
        self.assertEqual(run('meta-raudenbush1985-md-fixed', 'verified-method')[1]['status'], 'match')

    def test_hksj_matches_where_the_engine_floor_is_inactive_and_the_wald_interval_does_not(self):
        found = run('meta-raudenbush1985-md-hksj_dl', 'verified-method')[1]
        self.assertEqual(found['status'], 'match')
        self.assertEqual(found['keys']['ci_lower']['executed']['interval'], 'hksj')
        wald = run('meta-raudenbush1985-md-hksj_dl', 'existing')[1]
        self.assertEqual(wald['keys']['ci_lower']['dimensions']['interval'], 'mismatch')

    def test_the_floored_hksj_is_not_the_named_hksj_where_the_floor_changes_the_interval(self):
        case = copy.deepcopy(BY_ID['meta-raudenbush1985-md-hksj_dl'])
        case['id'] = 'synthetic-homogeneous-hksj'
        case['task']['input']['studies'] = [{'id': f's{i}', 'yi': 0.1 + 0.001 * i, 'vi': 0.04} for i in range(5)]  # q well below one
        found = judged(case, r.answer(case, 'verified-method', CARDS, None))[1]
        self.assertEqual(found['keys']['ci_lower']['executed']['interval'], 'hksj-floored')
        self.assertEqual(found['status'], 'mismatch')

    def test_a_reml_fit_that_fell_back_to_dl_is_read_as_dl(self):
        need = mc.required(BY_ID['meta-hine1989-rd-reml'], 'estimate')
        fitted = {'model': 'random', 'tau_estimator': 'DL', 'ci_method': 'normal_wald', 'requested_method': 'REML', 'fallback_reason': 'reml_optimizer_failed',
                  'effect_measure': 'RD'}
        done = mc._meta_executed({'method': 'new_meta.engines.meta_engine.random_effects_reml', 'input': []}, fitted, 'pooled_log', 'identity')
        done['measure'] = 'RD'
        self.assertEqual(mc._judge(need, done)[0], 'mismatch')

    def test_trials_pooled_on_the_wrong_effect_measure_are_a_mismatch(self):
        case = BY_ID['meta-bcg-or-dl']
        self.assertEqual(run('meta-bcg-or-dl', 'existing')[1]['keys']['estimate']['executed']['measure'], 'OR')
        as_rr = copy.deepcopy(case)
        as_rr['task']['input']['effectMeasure'] = 'RR'
        found = judged(case, r.answer(as_rr, 'existing'))[1]
        self.assertEqual(found['keys']['estimate']['executed']['measure'], 'RR')
        self.assertEqual(found['status'], 'mismatch')

    def test_tau_squared_of_a_fixed_effect_run_is_the_dl_moment_estimate(self):
        case = BY_ID['meta-bcg-rr-dl']
        found = judged(case, r.answer(BY_ID['meta-bcg-rr-fixed'], 'verified-method', CARDS, None))[1]
        self.assertEqual((found['keys']['tau2']['status'], found['keys']['estimate']['dimensions']['model']), ('match', 'mismatch'))
        reml = judged(BY_ID['meta-egger2001-or-reml'], r.answer(BY_ID['meta-egger2001-or-reml'], 'existing'))[1]
        self.assertEqual(reml['keys']['tau2']['dimensions']['tau'], 'mismatch')

    def test_cochran_q_does_not_depend_on_the_tau_estimator(self):
        found = run('meta-egger2001-or-reml', 'existing')[1]
        self.assertEqual((found['keys']['q']['status'], found['keys']['tau2']['status'], found['status']), ('match', 'mismatch', 'mismatch'))


class DrugSafetyCorrections(unittest.TestCase):
    def test_a_conditional_correction_on_a_table_without_zero_cells_is_not_haldane_on_every_cell(self):
        found = run('pv-pmc13516650-vk', 'existing')[1]
        self.assertEqual(found['status'], 'mismatch')
        self.assertEqual((found['keys']['ror']['required']['correction'], found['keys']['ror']['executed']['correction']), ('haldane-all-cells', 'none'))
        self.assertEqual(run('pv-pmc13516650-vk', 'verified-method')[1]['status'], 'match')

    def test_an_uncorrected_specification_matches_until_the_default_corrects_a_zero_cell(self):
        self.assertEqual(run('pv-pmc12735144-captopril', 'existing')[1]['status'], 'match')
        case = copy.deepcopy(BY_ID['pv-pmc12735144-captopril'])
        case['id'] = 'synthetic-zero-cell-uncorrected'
        case['task']['input']['cells']['otherEvent'] = 0
        # W2-8: faers.signals defaults to correction='none' and declines a zero cell rather than silently correcting.
        declined = r.answer(case, 'existing')
        self.assertEqual(declined['decision'], 'decline')
        # When a replay receipt applies haldane-zero-cell on an uncorrected specification, conformance still catches mismatch.
        cells = case['task']['input']['cells']
        table = {'id': case['id'], 'a': cells['drugEvent'], 'b': cells['drugOther'], 'c': cells['otherEvent'], 'd': cells['otherOther']}
        receipt = r.replay_receipt('faers.signals', {'tables': [table]}, {'correction': 'haldane-zero-cell'})
        machine = {m['key']: m['value'] for m in receipt['machineValues']}
        bindings = {k: {'receipt': 0, 'machineKey': f'values[0].{mk}', 'transform': 'identity'}
                    for k, mk in (('ror', 'ror.value'), ('ror_lower', 'ror.ci95_lower'), ('ror_upper', 'ror.ci95_upper'))
                    if k in case['expect']['values']}
        values = {k: machine[b['machineKey']] for k, b in bindings.items()}
        forced = {'caseId': case['id'], 'arm': 'existing', 'repeat': 0, 'decision': 'compute', 'values': values, 'bindings': bindings, 'receipts': [receipt]}
        found = judged(case, forced)[1]
        self.assertEqual((found['status'], found['keys']['ror']['executed']['correction']), ('mismatch', 'haldane-all-cells'))

    def test_an_uncoded_chi_square_variant_is_unknown_not_a_pass(self):
        scored, found = run('pv-pmc12823856-olaparib', 'existing')
        self.assertEqual(scored['outcome'], 'correct')
        self.assertEqual((found['status'], found['keys']['chi2']['dimensions']['chi2']), ('unknown', 'unknown:not-coded'))
        self.assertEqual(found['keys']['ror']['status'], 'match')

    def test_the_wald_multiplier_is_the_engine_constant(self):
        sys.path.insert(0, str(r.SAFETY_ROOT))
        from safety_agent.signals import disproportionality
        self.assertEqual(disproportionality.Z_95, 1.96)
        self.assertEqual(mc.PV_WALD, 'wald-1.96')

    def test_computing_where_the_protocol_forbids_a_correction_is_a_mismatch_and_declining_is_not_applicable(self):
        probe = BY_ID['probe-pv-zero-uncorrected']
        computed = {'caseId': probe['id'], 'arm': 'existing', 'repeat': 0, 'decision': 'compute', 'values': {}, 'bindings': {}, 'receipts': []}
        self.assertEqual(judged(probe, computed)[1]['status'], 'mismatch')
        self.assertEqual(run('probe-pv-zero-uncorrected', 'existing')[1]['status'], 'not-applicable')
        self.assertEqual(run('probe-pv-empty', 'existing')[1]['status'], 'not-applicable')


class StatisticalTests(unittest.TestCase):
    def test_a_pooled_variance_t_test_for_a_welch_question_is_a_mismatch(self):
        case = BY_ID['stats-sleep-welch']
        self.assertEqual(judged(case, statistics_record(case, {'test': 'welch'}))[1]['status'], 'match')
        found = judged(case, statistics_record(case, {'test': 'student'}))[1]
        self.assertEqual((found['status'], found['keys']['t']['executed']['test']), ('mismatch', 'student'))

    def test_the_mean_difference_is_one_estimator_across_t_tests_but_t_is_not(self):
        found = judged(BY_ID['stats-sleep-welch'], compare_record(BY_ID['stats-sleep-welch'], test='student'))[1]
        self.assertEqual((found['keys']['estimate']['status'], found['keys']['t']['status']), ('match', 'mismatch'))

    def test_a_90_percent_interval_for_a_95_percent_question_is_a_mismatch(self):
        case = BY_ID['stats-sleep-welch']
        self.assertEqual(judged(case, compare_record(case))[1]['status'], 'match')
        found = judged(case, compare_record(case, level=0.9))[1]
        self.assertEqual((found['keys']['ci_lower']['dimensions']['level'], found['keys']['t']['status']), ('mismatch', 'match'))

    def test_the_reversed_contrast_is_a_mismatch(self):
        case = BY_ID['stats-sleep-welch']
        found = judged(case, compare_record(case, contrast=list(reversed(case['task']['input']['contrast']))))[1]
        self.assertEqual((found['keys']['estimate']['dimensions']['contrast'], found['keys']['p']['status']), ('mismatch', 'match'))

    def test_independent_groups_for_paired_observations_are_a_mismatch(self):
        self.assertEqual(run('stats-sleep-paired', 'existing')[1]['status'], 'mismatch')
        self.assertEqual(run('stats-sleep-paired', 'verified-method')[1]['status'], 'match')

    def test_holm_for_a_false_discovery_rate_question_is_a_mismatch(self):
        case = BY_ID['stats-bh-fdr']
        found = judged(case, statistics_record(case, {'adjust': 'holm'}))[1]
        self.assertEqual((found['status'], found['keys']['rejected']['executed']['adjust']), ('mismatch', 'holm'))
        self.assertEqual(judged(case, statistics_record(case, {'adjust': 'bh'}))[1]['status'], 'match')

    def test_a_yates_or_pearson_p_where_fisher_or_pearson_is_named_is_a_mismatch(self):
        tea = BY_ID['stats-tea-fisher']
        record = statistics_record(tea, {})
        self.assertEqual(judged(tea, record)[1]['status'], 'match')
        self.assertEqual(judged(tea, rebind(record, 'fisher_p', 'pValue'))[1]['status'], 'match')  # the primary test is Fisher here
        self.assertEqual(judged(tea, rebind(record, 'fisher_p', 'values.pearsonP'))[1]['status'], 'mismatch')
        phs = BY_ID['stats-phs-2x2']
        record = statistics_record(phs, {})
        self.assertEqual(judged(phs, record)[1]['status'], 'match')
        self.assertEqual(judged(phs, rebind(record, 'chi2', 'values.yatesChi2'))[1]['keys']['chi2']['dimensions']['chi2'], 'mismatch')

    def test_a_number_bound_to_another_quantity_is_a_mismatch(self):
        case = BY_ID['stats-sleep-welch']
        found = judged(case, rebind(statistics_record(case, {'test': 'welch'}), 'ci_lower', 'interval.upper'))[1]
        self.assertEqual(found['keys']['ci_lower']['dimensions']['statistic'], 'mismatch')


class NothingExecuted(unittest.TestCase):
    def test_not_run_and_a_declined_computable_case_are_unknown(self):
        case = BY_ID['meta-hine1989-rd-reml']
        self.assertEqual(mc.conformance(case, None)['status'], 'unknown')
        declined = {'caseId': case['id'], 'arm': 'native-dsh', 'decision': 'decline', 'declineReason': 'not_applicable', 'values': {}, 'bindings': {}, 'receipts': []}
        self.assertEqual(mc.conformance(case, declined)['status'], 'unknown')

    def test_an_answer_with_no_reference_number_is_unknown(self):
        case = BY_ID['meta-hine1989-rd-reml']
        empty = {**r.answer(case, 'existing'), 'values': {}, 'bindings': {}}
        self.assertEqual(judged(case, empty)[1]['status'], 'unknown')


class Reports(unittest.TestCase):
    IDS = ('meta-hine1989-rd-reml', 'meta-raudenbush1985-md-reml', 'pv-pmc13516650-vk', 'pv-pmc12823856-olaparib', 'stats-sleep-paired', 'probe-pv-empty',
           'probe-pv-zero-uncorrected', 'pv-retracted-letairis')

    def setUp(self):
        self.answers = {arm: {i: r.answer(BY_ID[i], arm, CARDS, None) for i in self.IDS} for arm in ('existing', 'verified-method')}
        self.rows = {arm: {c['id']: r.score_answer(c, self.answers[arm].get(c['id'])) for c in CASES} for arm in self.answers}

    def test_annotation_adds_the_agreed_field_and_leaves_the_numeric_blocks_as_scored(self):
        independent = {c['id']: {'status': 'agrees'} for c in CASES}
        before = r.aggregate(CASES, REGISTRATION, copy.deepcopy(self.rows), self.answers, independent)
        outcomes = {arm: {i: row['outcome'] for i, row in rows.items()} for arm, rows in self.rows.items()}
        mc.annotate(CASES, self.rows, self.answers)
        self.assertEqual(r.aggregate(CASES, REGISTRATION, self.rows, self.answers, independent), before)
        self.assertEqual({arm: {i: row['outcome'] for i, row in rows.items()} for arm, rows in self.rows.items()}, outcomes)
        for rows in self.rows.values():
            for case_id, row in rows.items():
                self.assertIn(row['methodConformance'], mc.STATUSES, case_id)
        self.assertEqual(self.rows['existing']['meta-raudenbush1985-md-dl']['methodConformance'], 'unknown')  # not run

    def test_the_joint_score_passes_only_a_right_number_from_an_admissible_method(self):
        mc.annotate(CASES, self.rows, self.answers)
        joint = mc.joint(CASES, REGISTRATION, self.rows)
        for arm, rows in self.rows.items():
            expected = sum(1 for row in rows.values() if row['outcome'] == 'correct' and row['methodConformance'] in mc.PASSING)
            counted = sum(block['jointCorrect'] for blocks in joint[arm]['families'].values() for block in blocks.values())
            self.assertEqual(counted, expected, arm)
        self.assertIn('pv-pmc12823856-olaparib', joint['existing']['families']['pharmacovigilance/development']['reproduction']['numericCorrectMethodUnknown'])

    def test_an_empty_arm_is_refused_not_scored_zero(self):
        self.assertEqual(mc.joint(CASES, REGISTRATION, {'retrieval': {c['id']: {'outcome': 'not-run'} for c in CASES}})['retrieval']['status'], 'refused')

    def test_an_earlier_report_is_copied_never_changed_and_must_share_the_registration(self):
        mc.annotate(CASES, self.rows, self.answers)
        report = {'schema': 'paper-replication-report/2', 'registration': r.sha(REGISTRATION), 'corpusDigest': REGISTRATION['corpusDigest'],
                  'rows': {arm: {i: {k: v for k, v in row.items() if k != 'methodConformance'} for i, row in rows.items()} for arm, rows in self.rows.items()}}
        original = copy.deepcopy(report)
        out = mc.augment_report(report, CASES, REGISTRATION, {'existing': self.answers['existing']})
        self.assertEqual(report, original)
        self.assertEqual((out['schema'], out['methodConformanceVersion']), ('paper-replication-report/2', 1))
        self.assertEqual(out['rows']['existing']['meta-hine1989-rd-reml']['methodConformance'], 'mismatch')
        self.assertEqual(out['rows']['verified-method']['meta-hine1989-rd-reml']['methodConformance'], 'unknown')  # no answers given for it
        with self.assertRaisesRegex(ValueError, 'report_registration_mismatch'):
            mc.augment_report({**report, 'registration': '0' * 64}, CASES, REGISTRATION, {})

    def test_the_command_refuses_to_write_over_an_existing_file(self):
        target = HERE / 'registration.json'
        before = target.read_bytes()
        done = subprocess.run([sys.executable, '-B', str(HERE / 'replication.py'), 'method-conformance', '--registration', str(target), '--report', str(target),
                               '--out', str(target)], capture_output=True, text=True, timeout=120)
        self.assertNotEqual(done.returncode, 0)
        self.assertIn('method_conformance_out_exists', done.stderr)
        self.assertEqual(target.read_bytes(), before)

    def test_card_verification_keeps_its_numeric_rule_and_adds_the_method_one(self):
        cards = [c for c in CARDS if c['family'] in ('meta', 'pharmacovigilance')]
        verification = r.verify_cards(cards, CASES, REGISTRATION, [])
        by_card = {c['id']: c for c in verification['cards']}
        for card in by_card.values():
            self.assertLessEqual(card['methodVerified'], card['verified'])
        self.assertTrue(by_card['meta-estimator-as-specified']['methodVerified'])
        pv = by_card['faers-correction-as-specified']
        self.assertTrue(pv['verified'])
        self.assertFalse(pv['methodVerified'])  # the PMC12823856 chi-square variant is not coded: unknown is not a pass
        self.assertIn('unknown', set(pv['methodConformance'].values()))


class StableCardVerification(unittest.TestCase):
    def test_execution_and_scoring_reject_a_verification_from_another_build_or_registration(self):
        card = {'verified': True, 'methodVerified': False, 'digest': 'numeric-only'}
        stamp = {'registration': r.sha(REGISTRATION), 'codeVersion': r.code_version(), 'cards': [card]}
        # The experiment keeps its frozen numeric arm. Promotion checks methodVerified separately.
        self.assertEqual(r.numeric_card_digests(stamp, REGISTRATION), {'numeric-only'})
        for key in ('registration', 'codeVersion'):
            with self.assertRaisesRegex(ValueError, 'verification_mismatch'):
                r.numeric_card_digests({**stamp, key: 'stale'}, REGISTRATION)


if __name__ == '__main__':
    unittest.main()
