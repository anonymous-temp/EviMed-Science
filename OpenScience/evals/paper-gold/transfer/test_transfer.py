"""Blind transfer inputs: a synthetic end-to-end build as the positive control and one refusal per mandatory check.

    python3 -B -m unittest discover -s evals/paper-gold/transfer -p 'test_*.py'      (from OpenScience)

Every refusal case changes one thing in the synthetic manifest and expects its own code; the unchanged manifest must build in the
same test class, so a refusal can never be a refusal of everything. Nothing here runs an agent, a model or the network.
"""
from __future__ import annotations

import ast
import contextlib
import copy
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import transfer  # noqa: E402

EXAMPLE = HERE / 'examples' / 'synthetic'
OPENSCIENCE = HERE.parents[2]


class Workspace:
    """A private copy of the synthetic example whose manifest a test may change."""

    def __init__(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.src = self.root / 'src'
        shutil.copytree(EXAMPLE, self.src)
        self.manifest = json.loads((self.src / 'manifest.json').read_text())

    def ref(self, rid):
        return next(r for r in self.manifest['references'] if r['id'] == rid)

    def item(self, iid):
        return next(i for i in self.manifest['items'] if i['id'] == iid)

    def card(self, cid):
        return next(c for c in self.manifest['cards'] if c['id'] == cid)

    def build(self, out='out', **kwargs):
        (self.src / 'manifest.json').write_text(json.dumps(self.manifest, ensure_ascii=False))
        return transfer.build(self.src / 'manifest.json', self.root / out, **kwargs)

    def close(self):
        self.tmp.cleanup()


class Base(unittest.TestCase):
    def setUp(self):
        self.ws = Workspace()

    def tearDown(self):
        self.ws.close()

    def refused(self, code, **kwargs):
        with self.assertRaises(transfer.Refusal) as caught:
            self.ws.build(**kwargs)
        codes = [i['code'] for i in caught.exception.issues]
        self.assertIn(code, codes, json.dumps(caught.exception.issues, ensure_ascii=False))
        self.assertFalse((self.ws.root / 'out').exists(), 'a refused build writes nothing')
        return caught.exception.issues


class EndToEnd(Base):
    def test_synthetic_build_validates_and_only_the_intervention_differs(self):
        result = self.ws.build(arms=['A', 'B', 'C', 'D', 'S'])
        self.assertEqual(result['status'], 'built')
        out = self.ws.root / 'out'
        self.assertEqual(transfer.validate(out)['issues'], [])
        record = json.loads((out / 'BUILD.json').read_text())
        self.assertTrue(record['synthetic'])
        self.assertIs(record['promotionEligible'], False)
        self.assertEqual(record['claims'], [])
        arms = json.loads((out / 'sealed' / 'arms.json').read_text())['arms']
        by_label = {a['label']: (code, a) for code, a in arms.items()}
        suites = {label: json.loads((out / a['suite'] / 'cases.json').read_text())['cases'] for label, (_, a) in by_label.items()}
        strip = lambda cases: [{k: v for k, v in c.items() if k != 'seed_methods'} for c in cases]  # noqa: E731
        for label in 'BCDS':
            self.assertEqual(strip(suites[label]), strip(suites['A']), label)
        self.assertTrue(all('seed_methods' not in c for c in suites['A'] + suites['B']))
        self.assertTrue(all('seed_methods' in c for c in suites['C'] + suites['D'] + suites['S']))
        # Fixtures are byte-identical across arms.
        for case in suites['A']:
            for spec in case['inputs']:
                digests = {transfer.file_sha256(out / a['suite'] / 'fixtures' / spec['fixture']) for _, a in by_label.values()}
                self.assertEqual(len(digests), 1)
        # Nothing an arm sees names the item, the paper, the authors, the method code or the answer.
        public = '\n'.join(p.read_text() for p in (out / 'suites').rglob('*') if p.is_file())
        for secret in ('item-pooled', 'syn-blind', '99000001', '10.99999', 'Quillfeather', 'meta.random.dl', 'stats.paired_t', 'spec-syn',
                       '-0.284', '0.0147', 'syn-family', 'card-pooling', 'excerpt-paired'):
            self.assertNotIn(secret, public, secret)
        # Arm codes are opaque: no label in a suite path.
        self.assertTrue(all(code.startswith('arm-') and len(code) == 10 for code in arms))
        # C and D seeds differ in content; S got the other group's excerpts.
        key = json.loads((out / 'sealed' / 'key.json').read_text())
        for entry in key['items'].values():
            self.assertNotEqual(entry['seedNames']['C'], entry['seedNames']['D'])
            self.assertNotEqual(entry['seedNames']['C'], entry['seedNames']['S'])
        groups = json.loads((out / 'sealed' / 'groups.json').read_text())
        self.assertTrue(all(f['directional'] for f in groups['families'].values()), 'two synthetic groups can never qualify')

    def test_rebuild_is_idempotent_and_a_changed_build_needs_replace(self):
        first = self.ws.build()
        self.assertEqual(self.ws.build()['status'], 'unchanged')
        self.assertEqual(self.ws.build()['buildDigest'], first['buildDigest'])
        self.ws.item('item-pooled')['prompt'] += ' 请简要作答。'
        with self.assertRaises(transfer.Refusal) as caught:
            self.ws.build()
        self.assertEqual(caught.exception.issues[0]['code'], 'output_exists')
        self.assertEqual(self.ws.build(replace=True)['status'], 'built')

    def test_never_writes_into_a_foreign_directory(self):
        foreign = self.ws.root / 'out'
        foreign.mkdir()
        (foreign / 'notes.txt').write_text('someone else')
        with self.assertRaises(transfer.Refusal):
            self.ws.build(replace=True)
        self.assertEqual((foreign / 'notes.txt').read_text(), 'someone else')

    def test_validate_catches_tampering_and_a_late_leak(self):
        self.ws.build()
        out = self.ws.root / 'out'
        fixture = next((out / 'suites').rglob('studies.csv'))
        fixture.write_text(fixture.read_text() + 'S6,-0.10,0.30\n')
        self.assertIn('file_changed', [i['code'] for i in transfer.validate(out)['issues']])
        # A prompt edited after the build and re-hashed is still re-scanned against the sealed secrets.
        self.ws.build(out='out2')
        out2 = self.ws.root / 'out2'
        cases_path = next((out2 / 'suites').glob('*/cases.json'))
        cases = json.loads(cases_path.read_text())
        cases['cases'][0]['turns'][0]['text'] += ' 参见 PMID 99000002。'
        cases_path.write_text(json.dumps(cases))
        record = json.loads((out2 / 'BUILD.json').read_text())
        record['files'][cases_path.relative_to(out2).as_posix()] = transfer.file_sha256(cases_path)
        (out2 / 'BUILD.json').write_text(json.dumps(record))
        codes = [i['code'] for i in transfer.validate(out2)['issues']]
        self.assertIn('leak', codes)
        self.assertIn('arms_differ_beyond_intervention', codes)

    def test_cli_exit_codes(self):
        manifest = str(self.ws.src / 'manifest.json')
        (self.ws.src / 'manifest.json').write_text(json.dumps(self.ws.manifest))
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(transfer.main(['build', '--manifest', manifest, '--out', str(self.ws.root / 'cli')]), 0)
            self.assertEqual(transfer.main(['validate', '--build', str(self.ws.root / 'cli')]), 0)
            self.ws.manifest['items'] = []
            (self.ws.src / 'manifest.json').write_text(json.dumps(self.ws.manifest))
            self.assertEqual(transfer.main(['build', '--manifest', manifest, '--out', str(self.ws.root / 'cli2')]), 3)


class Refusals(Base):
    """One mandatory check each; the unchanged manifest builds (test_positive_control)."""

    def test_positive_control(self):
        self.assertEqual(self.ws.build()['status'], 'built')

    # source, licence, retraction
    def test_retracted_blind_source(self):
        self.ws.ref('syn-blind-pooled')['retraction']['status'] = 'retracted'
        self.refused('retracted_source')

    def test_retraction_never_checked(self):
        del self.ws.ref('syn-blind-pooled')['retraction']
        self.refused('retraction_unchecked')

    def test_retraction_check_too_old(self):
        self.ws.ref('syn-dev-paired')['retraction']['checkedAt'] = '2026-09-01'
        self.refused('retraction_check_stale')

    def test_correction_not_reconciled(self):
        self.ws.ref('syn-blind-pooled')['retraction']['status'] = 'corrected'
        self.refused('correction_unreconciled')

    def test_source_checks_file_overrules_a_clean_claim(self):
        (self.ws.src / 'checks.json').write_text(json.dumps({'schema': 'paper-replication-source-checks/1', 'checks': {
            '10.99999/syn.blind.0001': {'status': 'retracted', 'checkedAt': '2026-12-12'}}}))
        self.ws.manifest['sourceChecks'] = ['checks.json']
        self.refused('retraction_conflict')

    def test_source_incomplete(self):
        del self.ws.ref('syn-blind-pooled')['source']['version']
        self.refused('source_incomplete')

    def test_blind_licence_not_permitted(self):
        self.ws.ref('syn-blind-pooled')['license']['id'] = 'CC-BY-NC-ND-4.0'
        self.refused('license_not_permitted')

    def test_supplement_licence_checked_separately(self):
        self.ws.ref('syn-blind-pooled')['license']['supplement'] = 'all-rights-reserved'
        self.ws.item('item-pooled')['inputs'][0]['fromSupplement'] = True
        self.refused('supplement_license_not_permitted')

    def test_excerpt_licence_not_permitted(self):
        self.ws.ref('syn-dev-pooling')['license']['id'] = 'all-rights-reserved'
        self.refused('excerpt_license_not_permitted')

    # method cards
    def test_card_validated_for_another_version(self):
        self.ws.card('card-pooling')['validation']['validatedVersion'] = 1
        self.refused('card_validation_version_mismatch')

    def test_card_validated_by_its_author(self):
        card = self.ws.card('card-paired')
        card['validation']['reviewers'] = [card['author']]
        self.refused('card_review_not_independent')

    def test_card_not_validated(self):
        self.ws.card('card-paired')['validation']['status'] = 'draft'
        self.refused('card_not_validated')

    def test_item_pins_a_stale_card_version(self):
        self.ws.item('item-pooled')['match']['cards'] = ['card-pooling@1']
        self.refused('item_card_version_mismatch')

    def test_card_incomplete(self):
        del self.ws.card('card-paired')['counterexample']
        self.refused('card_incomplete')

    def test_card_learnt_from_a_blind_paper(self):
        self.ws.card('card-paired')['sourceLocations'][0]['ref'] = 'syn-blind-before-after'
        self.refused('source_not_development')

    # isolation and exposure
    def test_shared_trial_identifier_across_development_and_blind(self):
        self.ws.ref('syn-blind-pooled')['overlapIds'].append('trial:SYN-TRIAL-11')
        self.refused('isolation_dev_blind_overlap')

    def test_shared_research_family_across_development_and_blind(self):
        self.ws.ref('syn-blind-before-after')['researchFamily'] = 'syn-family-beta'
        self.refused('isolation_dev_blind_overlap')

    def test_blind_paper_exposed_this_round_by_identifier(self):
        ledger = json.loads((self.ws.src / 'exposure.json').read_text())
        ledger['entries'].append({'identifiers': ['pmid:99000001']})
        (self.ws.src / 'exposure.json').write_text(json.dumps(ledger))
        self.refused('blind_reference_exposed')

    def test_blind_paper_exposed_this_round_by_title(self):
        ledger = json.loads((self.ws.src / 'exposure.json').read_text())
        ledger['entries'].append({'titles': [self.ws.ref('syn-blind-before-after')['title'].upper()]})
        (self.ws.src / 'exposure.json').write_text(json.dumps(ledger))
        self.refused('blind_reference_exposed')

    def test_replication_registration_counts_as_exposure(self):
        (self.ws.src / 'registration.json').write_text(json.dumps({'schema': 'paper-replication-registration/1',
                                                                    'roles': {'doi:10.99999/SYN.BLIND.0002': 'confirmation'}}))
        self.ws.manifest['exposureFiles'].append('registration.json')
        self.refused('blind_reference_exposed')

    def test_exposure_through_a_near_duplicate(self):
        # A second blind report of the same trial is exposed: the whole linked group is.
        self.ws.manifest['references'].append({**copy.deepcopy(self.ws.ref('syn-blind-pooled')), 'id': 'syn-blind-duplicate-report',
                                               'identifiers': {'doi': '10.99999/syn.exposed.0009'}})
        self.refused('blind_reference_exposed')

    def test_malformed_exposure_file(self):
        (self.ws.src / 'exposure.json').write_text('{not json')
        self.refused('side_file_invalid')

    def test_exposure_ledger_required(self):
        self.ws.manifest['exposureFiles'] = []
        self.refused('exposure_ledger_missing')

    def test_an_empty_or_blank_exposure_file_cannot_establish_isolation(self):
        path = self.ws.src / 'exposure.json'
        ledger = json.loads(path.read_text())
        for entries in ([], [{}], [{'titles': ['  ']}]):
            with self.subTest(entries=entries):
                path.write_text(json.dumps({**ledger, 'entries': entries}))
                self.refused('exposure_ledger_empty')

    def test_exposure_ledger_of_another_round(self):
        self.ws.manifest['round'] = 'another-round'
        self.refused('exposure_round_mismatch')

    # review, reference, samples
    def test_item_without_reference(self):
        del self.ws.item('item-pooled')['reference']
        self.refused('item_reference_missing')

    def test_item_from_a_development_reference(self):
        self.ws.item('item-pooled')['reference'] = 'syn-dev-pooling'
        self.refused('item_reference_not_blind')

    def test_item_not_reviewed(self):
        self.ws.item('item-pooled')['review']['status'] = 'pending'
        self.refused('item_not_reviewed')

    def test_key_not_reviewed(self):
        self.ws.item('item-before-after')['key']['review'] = {'status': 'approved', 'reviewer': ''}
        self.refused('key_reviewer_missing')

    def test_no_answer_key(self):
        del self.ws.item('item-pooled')['key']
        self.refused('item_key_missing')

    def test_zero_items(self):
        self.ws.manifest['items'] = []
        self.refused('items_empty')

    def test_header_only_sample(self):
        (self.ws.src / 'inputs' / 'readings.csv').write_text('participant,before,after\n')
        self.refused('input_sample_empty')

    def test_empty_file(self):
        (self.ws.src / 'inputs' / 'readings.csv').write_text('')
        self.refused('input_empty')

    def test_no_inputs(self):
        self.ws.item('item-pooled')['inputs'] = []
        self.refused('item_inputs_missing')

    def test_input_cannot_be_scanned(self):
        (self.ws.src / 'inputs' / 'paper.pdf').write_bytes(b'%PDF-1.4 not scannable here')
        self.ws.item('item-pooled')['inputs'].append({'path': 'inputs/paper.pdf'})
        self.refused('input_unscannable')

    def test_input_path_escapes(self):
        self.ws.item('item-pooled')['inputs'][0]['path'] = '../../etc/hosts'
        self.refused('path_escapes_manifest')

    def test_real_build_takes_no_synthetic_reference(self):
        self.ws.manifest['mode'] = 'real'
        self.refused('synthetic_in_real_build')

    def test_transfer_item_needs_a_hint_list(self):
        self.ws.item('item-before-after')['key']['forbiddenHints'] = []
        self.refused('item_hint_list_missing')

    # leakage
    def test_prompt_carries_the_pmid(self):
        self.ws.item('item-pooled')['prompt'] += '（PMID 99000001）'
        self.refused('leak')

    def test_prompt_carries_another_blind_papers_doi(self):
        self.ws.item('item-pooled')['prompt'] += ' 10.99999/SYN.BLIND.0002'
        self.refused('leak')

    def test_prompt_names_the_method(self):
        self.ws.item('item-pooled')['prompt'] += '请用 REML。'
        issues = self.refused('leak')
        self.assertIn('method hint', [i['detail'] for i in issues])

    def test_prompt_names_an_author(self):
        self.ws.item('item-pooled')['prompt'] += ' 这是 Ostrander 团队的数据。'
        issues = self.refused('leak')
        self.assertIn('blind author', [i['detail'] for i in issues])

    def test_input_carries_the_answer(self):
        path = self.ws.src / 'inputs' / 'studies.csv'
        path.write_text(path.read_text() + 'pooled,-0.28417,0.10\n')
        issues = self.refused('leak')
        self.assertIn('answer value pooled', [i['detail'] for i in issues])

    def test_answer_allowed_in_input_is_reported_not_silent(self):
        path = self.ws.src / 'inputs' / 'studies.csv'
        path.write_text(path.read_text() + 'S6,-0.284,0.40\n')
        self.ws.item('item-pooled')['inputs'][0]['answersMayAppear'] = ['pooled']
        self.ws.build()
        report = json.loads((self.ws.root / 'out' / 'sealed' / 'report.json').read_text())
        self.assertIn('answer_allowed_in_input', [u['code'] for u in report['unchecked']])

    def test_card_carries_the_blind_title(self):
        self.ws.card('card-pooling')['computation'] += ' As in ' + self.ws.ref('syn-blind-pooled')['title'] + '.'
        issues = self.refused('leak')
        self.assertTrue(any(i['where'].startswith('card card-pooling') for i in issues))

    def test_card_carries_a_curator_method_code(self):
        self.ws.card('card-paired')['computation'] += ' (stats.paired_t)'
        self.refused('leak')

    def test_excerpt_carries_the_answer(self):
        next(e for e in self.ws.manifest['excerpts'] if e['id'] == 'excerpt-paired')['text'] += ' The change was -5.00 units.'
        self.refused('leak')

    def test_shuffle_needs_two_groups(self):
        self.ws.ref('syn-blind-before-after')['researchFamily'] = 'syn-family-gamma'
        self.refused('shuffle_infeasible', arms=['A', 'B', 'C', 'D', 'S'])

    def test_unknown_arm(self):
        self.refused('arms_invalid', arms=['A', 'E'])


class Delivery(Base):
    def test_delivery_separates_not_loaded_from_delivered(self):
        self.ws.build()
        out = self.ws.root / 'out'
        key = json.loads((out / 'sealed' / 'key.json').read_text())
        arms = json.loads((out / 'sealed' / 'arms.json').read_text())['arms']
        runs = self.ws.root / 'runs'
        for code, arm in arms.items():
            for index, (item_code, entry) in enumerate(sorted(key['items'].items())):
                names = entry['seedNames'][arm['label']]
                loaded = names if index == 0 else []  # the second item's seed is posted but never mounted
                suite = out / arm['suite']
                case = next(row for row in json.loads((suite / 'cases.json').read_text())['cases'] if row['id'] == item_code)
                inputs = [{'to': i['to'], 'sha256': transfer.file_sha256(suite / 'fixtures' / i['fixture']), 'status': 200}
                          for i in case['inputs']]
                text = entry['prompt'] + '\n\n（附件已上传：' + '、'.join(i['to'] for i in inputs) + '）'
                record = {'cell': item_code, 'inputs': inputs, 'turns': [{'text': text,
                          'run': {'methodsLoaded': [{'name': n, 'digest': 'x'} for n in loaded]}}],
                          'seededMethods': [{'id': n} for n in names]}
                path = runs / code / 'records' / f'{item_code}-r1.json'
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(record, ensure_ascii=False))
        report = transfer.delivery(out, runs)
        by_label = {a['label']: a['counts'] for a in report['arms'].values()}
        self.assertEqual(by_label['A']['noInterventionAsExpected'], 2)
        self.assertEqual(by_label['B']['noInterventionAsExpected'], 2)
        for label in 'CD':
            self.assertEqual(by_label[label]['delivered'], 1)
            self.assertEqual(by_label[label]['seed_not_loaded'], 1)

    def test_delivery_requires_all_seeds_the_exact_prompt_and_unchanged_uploads(self):
        turn = {'text': 'Question\n\n（附件已上传：x.csv）', 'run': {'methodsLoaded': [{'name': 'one'}]}}
        data = {'to': 'x.csv', 'sha256': 'original', 'status': 200}
        record = {'cell': 'T1', 'inputs': [data], 'turns': [turn], 'seededMethods': [{}, {}]}

        def status():
            return transfer.delivery_state(record, 'T1', 'Question', [('x.csv', 'original')], ['one', 'two'], {'one', 'two', 'foreign'})

        self.assertEqual(status(), 'seed_not_loaded')
        turn['run']['methodsLoaded'].append({'name': 'two'})
        self.assertEqual(status(), 'delivered')
        data['status'] = 503
        self.assertEqual(status(), 'input_mismatch')
        data.update(status=200, sha256='changed')
        self.assertEqual(status(), 'input_mismatch')
        data.update(sha256='original')
        turn['text'] += ' answer hint'
        self.assertEqual(status(), 'prompt_changed')
        turn['text'] = turn['text'].removesuffix(' answer hint')
        turn['run']['methodsLoaded'].append({'name': 'foreign'})
        self.assertEqual(status(), 'unexpected_seed')
        record['cell'] = 'T2'
        self.assertEqual(status(), 'cell_mismatch')

    def test_missing_records_are_counted_not_skipped(self):
        self.ws.build()
        report = transfer.delivery(self.ws.root / 'out', self.ws.root / 'no-runs')
        self.assertFalse(report['complete'])
        self.assertTrue(all(a['counts']['missing_record'] == 2 for a in report['arms'].values()))


class Compatibility(unittest.TestCase):
    def test_group_floor_matches_rsi_statistics(self):
        tree = ast.parse((OPENSCIENCE / 'evals' / 'rsi-campaigns' / 'statistics.py').read_text())
        procedure = next(ast.literal_eval(node.value) for node in tree.body
                         if isinstance(node, ast.Assign) and any(getattr(t, 'id', '') == 'PROCEDURE' for t in node.targets))
        self.assertEqual(procedure['minimum_slice_groups'], transfer.RSI_MINIMUM_GROUPS)

    def test_standard_library_only(self):
        tree = ast.parse((HERE / 'transfer.py').read_text())
        modules = {alias.name.split('.')[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        modules |= {node.module.split('.')[0] for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module and node.level == 0}
        self.assertEqual(modules - set(sys.stdlib_module_names) - {'__future__'}, set())

    @unittest.skipUnless(shutil.which('node') and (OPENSCIENCE / 'packages' / 'domain' / 'src' / 'methodSkill.mjs').is_file(),
                         'node or the domain package is unavailable')
    def test_runner_plans_every_item_in_every_arm_and_the_store_accepts_every_seed(self):
        ws = Workspace()
        try:
            ws.build(arms=['A', 'B', 'C', 'D', 'S'])
            script = """
import fs from 'node:fs';
import { parseSkillFrontmatter, validateMethodSkill } from './packages/domain/src/methodSkill.mjs';
import { buildPlan } from './evals/general-tasks/runner/run.mjs';
const out = process.argv[1]; const arms = JSON.parse(fs.readFileSync(out + '/sealed/arms.json')).arms; const res = {};
for (const arm of Object.values(arms)) {
  const cases = JSON.parse(fs.readFileSync(out + '/' + arm.suite + '/cases.json')).cases;
  const issues = []; let seeds = 0;
  for (const c of cases) if (c.seed_methods) for (const m of JSON.parse(fs.readFileSync(c.seed_methods)).methods) {
    seeds += 1; const p = parseSkillFrontmatter(m.skill);
    issues.push(...p.issues, ...validateMethodSkill({ frontmatter: p.frontmatter, body: p.body, directoryName: p.frontmatter.name, requireProvenance: true }).issues);
  }
  res[arm.label] = { units: buildPlan(cases, { ids: null, set: 'all', arm: arm.runnerArm }).length, seeds, issues: issues.map((i) => i.code) };
}
console.log(JSON.stringify(res));
"""
            done = subprocess.run(['node', '--input-type=module', '-e', script, str(ws.root / 'out')], cwd=OPENSCIENCE, capture_output=True,
                                  text=True, timeout=120)
            self.assertEqual(done.returncode, 0, done.stderr[-2000:])
            result = json.loads(done.stdout.strip().splitlines()[-1])
            for label, row in result.items():
                self.assertEqual(row['units'], 2, f'arm {label}: the runner must plan every item (arm A keeps kind "general" only)')
                self.assertEqual(row['issues'], [], label)
            self.assertEqual({k: v['seeds'] for k, v in result.items()}, {'A': 0, 'B': 0, 'C': 2, 'D': 2, 'S': 2})
        finally:
            ws.close()


if __name__ == '__main__':
    unittest.main()
