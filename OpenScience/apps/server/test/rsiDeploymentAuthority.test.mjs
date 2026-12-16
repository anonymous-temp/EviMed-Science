import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, chmod, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createRsiDeploymentAuthority, createRsiTrustRegistry, validateRsiActivationPolicies } from '../src/rsiDeploymentAuthority.mjs';
import { canonicalRsiJson, rsiDigest } from '../src/rsiCampaignBundle.mjs';

test('deployment agreement binds version, owned source and current private record', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rsi-authority-'));
  try {
    const file = path.join(dir, 'agreement.json');
    const record = { id: 'quality', version: 1, purpose: 'platform-quality', providers: ['deepseek', 'dashscope'], scope: 'authorized-incident' };
    await writeFile(file, JSON.stringify(record), { mode: 0o600 });
    const authority = await createRsiDeploymentAuthority({ agreementRef: file });
    const input = { agreementId: authority.agreementId, user: { id: 'a' }, project: { userId: 'a' }, run: { id: 'run' } };
    assert.equal(await authority.authorizeIncident(input), true);
    assert.equal(await authority.authorizeIncident({ ...input, project: { userId: 'b' } }), false);
    await writeFile(file, JSON.stringify({ ...record, version: 2 }));
    assert.equal(await authority.authorizeIncident(input), false);
    await chmod(file, 0o644);
    await assert.rejects(createRsiDeploymentAuthority({ agreementRef: file }), /record_invalid/);
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test('independent signed evaluator receipt admits new campaign evidence only in registered consumer/procedure scope', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'rsi-trust-'));
  try {
    const issuer = generateKeyPairSync('ed25519'), evaluator = generateKeyPairSync('ed25519');
    const publicPem = key => key.export({ type: 'spki', format: 'pem' });
    const issuerRef = path.join(dir, 'issuer.json'), evaluatorRef = path.join(dir, 'evaluator.json');
    const h = rsiDigest('qualified');
    await writeFile(issuerRef, JSON.stringify({ keyId: 'issuer', publicKey: publicPem(issuer.publicKey), surfaces: ['frontier-selection'], kinds: ['policy'] }), { mode: 0o600 });
    await writeFile(evaluatorRef, JSON.stringify({ schemaVersion: 1, version: 1, activationPolicies: { 'frontier-selection': { mode: 'shadow', afterShadow: 'global', allowGlobal: true, allowExpansion: true, minExecutions: 200, minDays: 2, maxErrors: 0 } }, evaluators: [{ keyId: 'independent', publicKey: publicPem(evaluator.publicKey), surfaces: ['frontier-selection'], procedureDigests: [h], consumerDigests: [h] }] }), { mode: 0o600 });
    const trust = await createRsiTrustRegistry({ trustedKeyRefs: [issuerRef], evaluatorRegistryRef: evaluatorRef }, { currentTarget: async () => ({ surface: 'frontier-selection' }) });
    assert.deepEqual(await trust.activationPolicy({ surface: 'frontier-selection', mode: 'global', allowGlobal: false }),
      { mode: 'shadow', afterShadow: 'global', allowGlobal: true, allowExpansion: true, minExecutions: 200, minDays: 2, maxErrors: 0 });
    const selected = await trust.activationPolicy({ surface: 'frontier-selection' });
    selected.minExecutions = 1;
    assert.equal((await trust.activationPolicy({ surface: 'frontier-selection' })).minExecutions, 200);
    assert.equal((await trust.activationPolicy({ surface: 'unknown' })).reason, 'campaign_activation_policy_unconfigured');
    const proof = { schemaVersion: 1, bundleId: 'bundle-1', campaignId: 'campaign-1', scope: 'frontier-selection', status: 'qualified', ...Object.fromEntries(['candidateDigest','registrationDigest','datasetDigest','measurementDigest','consumerDigest','evaluatorDigest','procedureDigest','qualificationDigest','corpusDigest'].map(name => [name,h])) };
    const signed = value => { const payload = canonicalRsiJson(value); return { keyId: 'independent', payload, signature: sign(null, Buffer.from(`evimed-rsi-evaluator-v1\nindependent\n${payload}`), evaluator.privateKey).toString('base64') }; };
    const envelope = { keyId: 'issuer', evaluatorReceipt: signed(proof) };
    const result = await trust.verificationOptions(envelope);
    assert.deepEqual(result.expectedIdentity, { id: 'bundle-1', campaignId: 'campaign-1' });
    assert.equal(await result.qualification.verifyReceipt({ verdict: proof, manifest: { id: proof.bundleId, campaignId: proof.campaignId }, candidateDigest: h }), true);
    assert.equal((await trust.verificationOptions({ ...envelope, evaluatorReceipt: signed({ ...proof, campaignId: 'new-campaign', datasetDigest: rsiDigest('new dataset') }) })).expectedIdentity.campaignId, 'new-campaign');
    await assert.rejects(trust.verificationOptions({ ...envelope, evaluatorReceipt: signed({ ...proof, procedureDigest: rsiDigest('unapproved procedure') }) }), /scope_forbidden/);
    await assert.rejects(trust.verificationOptions({ ...envelope, evaluatorReceipt: { ...envelope.evaluatorReceipt, payload: envelope.evaluatorReceipt.payload + ' ' } }), /receipt_untrusted/);
    const admission = { surface: proof.scope, evidenceReferences: proof, authenticatedAdmissionIdentity: result.authenticatedAdmissionIdentity };
    assert.equal(await trust.validateAdmission(admission), true);
    const originalIssuer = await readFile(issuerRef), originalRegistry = await readFile(evaluatorRef);
    await rm(issuerRef);
    assert.equal(await trust.validateAdmission(admission), false);
    await assert.rejects(trust.verificationOptions(envelope));
    await writeFile(issuerRef, originalIssuer, { mode: 0o600 });
    const rotatedIssuer = JSON.parse(originalIssuer.toString());
    rotatedIssuer.publicKey = publicPem(generateKeyPairSync('ed25519').publicKey);
    await writeFile(issuerRef, JSON.stringify(rotatedIssuer));
    assert.equal(await trust.validateAdmission(admission), false, 'same issuer id cannot retain old key authority after rotation');
    await writeFile(issuerRef, originalIssuer);
    const rotatedRegistry = JSON.parse(originalRegistry.toString());
    rotatedRegistry.version++;
    rotatedRegistry.evaluators[0].publicKey = publicPem(generateKeyPairSync('ed25519').publicKey);
    await writeFile(evaluatorRef, JSON.stringify(rotatedRegistry));
    assert.equal(await trust.validateAdmission(admission), false);
    await assert.rejects(trust.verificationOptions(envelope), /receipt_untrusted/);
    await writeFile(evaluatorRef, originalRegistry);
    const changedPolicy = JSON.parse(originalRegistry.toString());
    changedPolicy.activationPolicies['frontier-selection'].minExecutions++;
    await writeFile(evaluatorRef, JSON.stringify(changedPolicy));
    assert.equal(await trust.validateAdmission(admission), false, 'policy scope fingerprint is live even without a version bump');

  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
});

test('activation profiles reject unbounded or malformed exposure thresholds', () => {
  const policy = { mode: 'cohort', allowGlobal: false, allowExpansion: true, cohortPercent: 10, cohortSteps: [10,25,50,100], minExecutions: 200, minDays: 2, maxErrors: 0 };
  assert.deepEqual(validateRsiActivationPolicies({ 'geo-supplements': policy })['geo-supplements'], policy);
  for (const patch of [{ minExecutions: 0 }, { minDays: 91 }, { maxErrors: -1 }, { cohortSteps: [10,5,100] }, { cohortSteps: [10,25,50] }, { cohortPercent: 25 }, { afterShadow: 'global' }, { arbitrary: true }]) {
    assert.throws(() => validateRsiActivationPolicies({ 'geo-supplements': { ...policy, ...patch } }), /activation_policy_invalid/);
  }
});

test('a volume bound is registered data: its shape and range are checked, and it is optional', () => {
  const policy = { mode: 'shadow', afterShadow: 'global', allowGlobal: true, allowExpansion: true, minExecutions: 200, minDays: 2, maxErrors: 0 };
  const bound = { max: 1.1, min: 0.5, minPicks: 50 };
  assert.deepEqual(validateRsiActivationPolicies({ 'frontier-selection': { ...policy, volumeBound: bound } })['frontier-selection'].volumeBound, bound);
  assert.equal(validateRsiActivationPolicies({ 'frontier-selection': policy })['frontier-selection'].volumeBound, undefined);
  for (const volumeBound of [null, 7, {}, { ...bound, extra: 1 }, { ...bound, max: 0.9 }, { ...bound, max: Infinity }, { ...bound, min: 1.5 }, { ...bound, min: -0.1 }, { ...bound, minPicks: 0 }, { ...bound, minPicks: 1.5 }, { max: 1.1, min: 0.5 }]) {
    assert.throws(() => validateRsiActivationPolicies({ 'frontier-selection': { ...policy, volumeBound } }), /rsi_activation_policy_invalid/, JSON.stringify(volumeBound));
  }
});
