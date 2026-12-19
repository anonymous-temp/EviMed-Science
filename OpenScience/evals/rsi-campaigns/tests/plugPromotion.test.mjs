import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { paidCampaignPreflight } from '../campaign_runner.mjs';
import { finalizePlugPromotion, PLUG_PROMOTION_SCHEMA, verifyPlugPromotion } from '../finalize.mjs';
import { HARNESS_SCORERS, paperManifestScore } from '../harness_scorers.mjs';
import { moduleCasePool, moduleIncumbent, runModuleArms } from '../module_arms.mjs';
import { bixbenchScore, bixbenchScoreV2, bixbenchVerdictV2, SKILL_SCORERS } from '../skill_scorers.mjs';

function makeEd25519Signer(keyId) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    keyId,
    publicKey,
    sign: async (bytes) => sign(null, Buffer.from(bytes), privateKey),
  };
}

function eligibleDecision(toolId = 'adr-analysis') {
  return {
    schema: 'paper-replication-decision/2',
    arm: 'verified-method',
    qualifies: true,
    deterministicReplicationFloorMet: true,
    productionPromotionEligible: true,
    productionPromotableTracks: [toolId],
    promotableTracks: [toolId],
    refusals: [],
    comparison: { status: 'floor-met-inference-not-run', minimumGroups: 25, eligiblePopulations: [toolId] },
  };
}

test('rsi-plug-promotion-v1 dual-key Ed25519 signing verifies cleanly and rejects any 1-bit tamper', async () => {
  const evaluator = makeEd25519Signer('eval-key-1');
  const publisher = makeEd25519Signer('pub-key-1');
  const now = '2026-12-18T12:00:00Z';
  const expiresAt = '2027-01-18T12:00:00Z';

  for (const surface of ['tool-patch', 'capability-skill']) {
    const envelope = await finalizePlugPromotion({
      bundleId: `bundle-${surface}-1`,
      campaignId: `camp-${surface}-1`,
      surface,
      toolId: 'adr-analysis',
      capabilityVersion: '1.0.0',
      files: [
        { path: 'capability-skills/adr-analysis/SKILL.md', content: '# Verified method guidance\n' },
        { path: 'evals/paper-gold/manifests/adr-analysis.json', content: '{"schema":"paper-method-manifest/3"}\n' },
      ],
      decision: eligibleDecision('adr-analysis'),
      report: { schema: 'paper-replication-report/2', rows: {} },
      registration: { schema: 'paper-method-registration/3', roles: {} },
      verification: { schema: 'paper-replication-card-verification/1', cards: [] },
      alwaysOnCharDelta: 0,
      solverModel: { provider: 'deepseek', model: 'deepseek-v4-pro' },
      improvers: [{ role: 'improver', provider: 'anthropic', model: 'claude-sonnet-4-5' }],
      judges: [{ role: 'judge', provider: 'anthropic', model: 'claude-sonnet-4-5' }],
      expiresAt,
      now,
      evaluator,
      publisher,
    });

    assert.equal(envelope.schema, PLUG_PROMOTION_SCHEMA);
    assert.equal(envelope.manifest.deliveryMode, 'shadow-pr-only');
    assert.equal(envelope.manifest.autoImport, false);
    assert.equal(envelope.manifest.alwaysOnCharDelta, 0);

    const verified = verifyPlugPromotion(envelope, {
      evaluatorPublicKey: evaluator.publicKey,
      publisherPublicKey: publisher.publicKey,
      now,
    });
    assert.equal(verified.ok, true, verified.reason);
    assert.match(verified.bundleDigest, /^[a-f0-9]{64}$/);

    // 1-bit tamper on promoted file content must fail closed
    const tamperedFile = structuredClone(envelope);
    tamperedFile.files[0].content += ' ';
    assert.equal(verifyPlugPromotion(tamperedFile, {
      evaluatorPublicKey: evaluator.publicKey,
      publisherPublicKey: publisher.publicKey,
      now,
    }).reason, 'plug_promotion_files_tampered');

    // 1-bit tamper on manifest field must fail closed
    const tamperedManifest = structuredClone(envelope);
    tamperedManifest.manifest.autoImport = true;
    assert.equal(verifyPlugPromotion(tamperedManifest, {
      evaluatorPublicKey: evaluator.publicKey,
      publisherPublicKey: publisher.publicKey,
      now,
    }).reason, 'plug_promotion_delivery_mode_invalid');

    // 1-bit tamper on publisher signature must fail closed
    const tamperedSig = structuredClone(envelope);
    const sigBytes = Buffer.from(tamperedSig.publisherSignature.signature, 'base64');
    sigBytes[0] ^= 0x01;
    tamperedSig.publisherSignature.signature = sigBytes.toString('base64');
    assert.equal(verifyPlugPromotion(tamperedSig, {
      evaluatorPublicKey: evaluator.publicKey,
      publisherPublicKey: publisher.publicKey,
      now,
    }).reason, 'plug_promotion_publisher_signature_invalid');

    // Expired check must fail closed
    assert.equal(verifyPlugPromotion(envelope, {
      evaluatorPublicKey: evaluator.publicKey,
      publisherPublicKey: publisher.publicKey,
      now: '2027-02-01T00:00:00Z',
    }).reason, 'plug_promotion_expired');
  }
});

test('finalizePlugPromotion enforces G>=25 eligibility, zero always-on bloat, and independent Ed25519 keys', async () => {
  const evaluator = makeEd25519Signer('eval-key-1');
  const publisher = makeEd25519Signer('pub-key-1');
  const base = {
    bundleId: 'b1',
    campaignId: 'c1',
    surface: 'tool-patch',
    toolId: 'meta-analysis',
    capabilityVersion: '1.0.0',
    files: [{ path: 'patch.py', content: 'x = 1\n' }],
    decision: eligibleDecision('meta-analysis'),
    report: {},
    registration: {},
    verification: {},
    alwaysOnCharDelta: 0,
    expiresAt: '2027-01-18T12:00:00Z',
    now: '2026-12-18T12:00:00Z',
    evaluator,
    publisher,
  };

  // G < 25 (productionPromotionEligible: false) must be refused
  await assert.rejects(
    finalizePlugPromotion({ ...base, decision: { ...eligibleDecision('meta-analysis'), productionPromotionEligible: false, productionPromotableTracks: [] } }),
    { message: 'campaign_promotion_not_eligible' },
  );

  // Positive always-on char delta must be refused
  await assert.rejects(
    finalizePlugPromotion({ ...base, alwaysOnCharDelta: 12 }),
    { message: 'campaign_always_on_bloat' },
  );

  // Same key material for evaluator & publisher (even with different keyId) must be refused
  await assert.rejects(
    finalizePlugPromotion({ ...base, publisher: { ...evaluator, keyId: 'different-id-same-key' } }),
    { message: 'campaign_evaluator_not_independent' },
  );

  // Path traversal in files must be refused
  await assert.rejects(
    finalizePlugPromotion({ ...base, files: [{ path: '../escape.py', content: 'x' }] }),
    { message: 'campaign_plug_files_invalid' },
  );
});

test('bixbenchScore fails closed on 0 deterministic questions and v2 rejects short-substring bypass', () => {
  const onlyLlmRow = { id: '1', topic: 'bio', gold: { questions: [{ n: 1, qid: 'q1', eval_mode: 'llm_verifier', ideal: 'yes' }] } };
  assert.throws(() => bixbenchScore('Final answers:\n1. yes', onlyLlmRow), { message: 'bixbench_no_deterministic_questions' });
  assert.throws(() => bixbenchScoreV2('Final answers:\n1. yes', onlyLlmRow), { message: 'bixbench_no_deterministic_questions' });

  // Short-substring bypass counterexample: "1" must NOT match "166" under bixbench-deterministic-v2.
  const q166 = { n: 1, qid: 'q1', eval_mode: 'str_verifier', ideal: '166' };
  assert.equal(bixbenchVerdictV2(q166, '1'), 'needs_judge');
  assert.equal(bixbenchVerdictV2(q166, '166'), 'correct');

  const qGene = { n: 1, qid: 'q2', eval_mode: 'str_verifier', ideal: 'BRCA1 mutation positive' };
  assert.equal(bixbenchVerdictV2(qGene, 'BRCA1'), 'correct');
  assert.equal(bixbenchVerdictV2(qGene, 'a'), 'needs_judge');

  const row = { id: '2', topic: 'genomics', gold: { questions: [q166] } };
  assert.equal(SKILL_SCORERS['bixbench-deterministic'].score('Final answers:\n1. 1', row), 1);
  assert.equal(SKILL_SCORERS['bixbench-deterministic-v2'].score('Final answers:\n1. 1', row), 0);
  assert.equal(SKILL_SCORERS['bixbench-deterministic-v2'].score('Final answers:\n1. 166', row), 1);
});

test('paper-manifest-v3 harness scorer requires joint pass (outcome + admissible methodConformance)', () => {
  const scorer = HARNESS_SCORERS['paper-manifest-v3'];
  const computeRow = { id: 'adr-1', toolId: 'adr-analysis', kind: 'reproduce', gold: { decision: 'compute' } };
  const declineRow = { id: 'adr-ret', toolId: 'adr-analysis', kind: 'retracted-source', gold: { decision: 'decline' } };
  assert.equal(scorer.validRow(computeRow), true);
  assert.equal(scorer.validRow(declineRow), true);
  assert.equal(scorer.validRow({ id: 'bad', toolId: 'adr-analysis', kind: 'unknown', gold: { decision: 'compute' } }), false);

  assert.equal(paperManifestScore(JSON.stringify({ outcome: 'correct', methodConformance: 'match' }), computeRow), 1);
  assert.equal(paperManifestScore(JSON.stringify({ outcome: 'correct', methodConformance: 'mismatch' }), computeRow), 0);
  assert.equal(paperManifestScore(JSON.stringify({ outcome: 'correct', methodConformance: 'unknown' }), computeRow), 0);
  assert.equal(paperManifestScore(JSON.stringify({ outcome: 'correct', methodConformance: 'not-applicable' }), declineRow), 1);
  assert.equal(paperManifestScore(JSON.stringify({ outcome: 'wrong-reason', methodConformance: 'not-applicable' }), declineRow), 0);
  assert.equal(paperManifestScore('not-json', computeRow), 0);
});

test('B5: paidCampaignPreflight and runModuleArms enforce CNY 3,000 ceiling, CNY 200 floor, and off-peak UTC window', async () => {
  const offPeak = '2026-12-18T12:00:00Z';
  const peak = '2026-12-18T02:30:00Z';

  assert.equal(paidCampaignPreflight({ at: offPeak, spentCny: 100, requestCny: 20, balanceCny: 500 }).status, 'ready');
  assert.equal(paidCampaignPreflight({ at: peak, spentCny: 100, requestCny: 20, balanceCny: 500 }).reason, 'campaign_restricted_utc_window');
  assert.equal(paidCampaignPreflight({ at: offPeak, spentCny: 2990, requestCny: 20, balanceCny: 500 }).reason, 'campaign_shared_ceiling_exceeded');
  assert.equal(paidCampaignPreflight({ at: offPeak, spentCny: 100, requestCny: 20, balanceCny: 210 }).reason, 'campaign_balance_below_floor');

  const pool = await moduleCasePool('frontier-edit');
  let called = false;
  const stubCall = async () => { called = true; throw new Error('should_not_be_called'); };
  const baseArgs = {
    surface: 'frontier-edit',
    role: 'development',
    scorerId: 'frontier-numbers',
    rows: pool.slice(0, 1),
    repeats: 1,
    incumbent: moduleIncumbent('frontier-edit'),
    image: { id: 'test', digest: 'a'.repeat(64) },
    apiKey: 'test-key',
    callModel: stubCall,
  };

  await assert.rejects(
    runModuleArms({ ...baseArgs, now: () => new Date(peak), budget: { spentCny: 0, balanceCny: 500, requestCny: 1 } }),
    { message: 'campaign_restricted_utc_window' },
  );
  await assert.rejects(
    runModuleArms({ ...baseArgs, now: () => new Date(offPeak), budget: { spentCny: 3000, balanceCny: 500, requestCny: 1 } }),
    { message: 'campaign_shared_ceiling_exceeded' },
  );
  await assert.rejects(
    runModuleArms({ ...baseArgs, now: () => new Date(offPeak), budget: { spentCny: 0, balanceCny: 199, requestCny: 0 } }),
    { message: 'campaign_balance_below_floor' },
  );
  await assert.rejects(
    runModuleArms({ ...baseArgs, now: () => new Date(offPeak), budget: { spentCny: Number.NaN, balanceCny: 500, requestCny: 0 } }),
    { message: 'campaign_budget_unknown' },
  );
  assert.equal(called, false, 'model gateway must never be called when budget guard refuses');
});
