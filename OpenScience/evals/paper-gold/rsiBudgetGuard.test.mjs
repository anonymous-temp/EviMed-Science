import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RSI_BALANCE_STOP_FLOOR_CNY,
  RSI_SHARED_BENCHMARK_CEILING_CNY,
  assertRsiPaidDispatchAllowed,
  checkRsiPaidDispatch,
  isRestrictedUtcWindow,
  parseSpendLedgerText,
} from '../../packages/domain/src/rsiBudgetGuard.mjs';
import { GuardStop, createSpendLedger, preflight, watch } from '../vcr-matching-boards/spend.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VECTORS = JSON.parse(fs.readFileSync(path.join(HERE, 'rsi-budget-vectors.json'), 'utf8'));

test('shared constants match AGENTS.md (CNY 3,000 shared ceiling, CNY 200 floor)', () => {
  assert.equal(RSI_SHARED_BENCHMARK_CEILING_CNY, 3000);
  assert.equal(RSI_BALANCE_STOP_FLOOR_CNY, 200);
});

test('Node rsiBudgetGuard.mjs and Python rsi_budget_guard.py agree on every dispatch and ledger vector', () => {
  const py = spawnSync('python3', ['-B', path.join(HERE, 'rsi_budget_guard.py')], {
    input: JSON.stringify(VECTORS),
    encoding: 'utf8',
  });
  assert.equal(py.status, 0, py.stderr);
  const pyResult = JSON.parse(py.stdout);

  assert.equal(pyResult.dispatch.length, VECTORS.dispatchVectors.length);
  for (let i = 0; i < VECTORS.dispatchVectors.length; i += 1) {
    const vector = VECTORS.dispatchVectors[i];
    const nodeVerdict = checkRsiPaidDispatch(vector.input);
    assert.deepEqual(nodeVerdict, vector.expect, `Node dispatch mismatch: ${vector.name}`);
    assert.deepEqual(pyResult.dispatch[i], vector.expect, `Python dispatch mismatch: ${vector.name}`);
    assert.deepEqual(nodeVerdict, pyResult.dispatch[i], `Cross-language mismatch: ${vector.name}`);
  }

  assert.equal(pyResult.ledgers.length, VECTORS.ledgerVectors.length);
  for (let i = 0; i < VECTORS.ledgerVectors.length; i += 1) {
    const vector = VECTORS.ledgerVectors[i];
    const nodeParsed = parseSpendLedgerText(vector.text);
    const { entries: _ne, ...nodeSummary } = nodeParsed;
    const { entries: _pe, ...pySummary } = pyResult.ledgers[i];
    assert.deepEqual(nodeSummary, vector.expect, `Node ledger mismatch: ${vector.name}`);
    assert.deepEqual(pySummary, vector.expect, `Python ledger mismatch: ${vector.name}`);
  }
});

test('NaN, Infinity, negative and invalid Date inputs fail closed in checkRsiPaidDispatch', () => {
  const base = { spentCny: 0, reservedCny: 0, requestCny: 10, balanceCny: 500, at: '2026-12-19T12:00:00Z' };
  for (const bad of [
    { ...base, spentCny: NaN },
    { ...base, reservedCny: Infinity },
    { ...base, requestCny: NaN },
    { ...base, requestCny: -1 },
    { ...base, ceilingCny: NaN },
    { ...base, balanceFloorCny: NaN },
  ]) {
    const verdict = checkRsiPaidDispatch(bad);
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.code, 'campaign_budget_unknown');
  }
  for (const badBalance of [NaN, Infinity, -Infinity, undefined, null]) {
    const verdict = checkRsiPaidDispatch({ ...base, balanceCny: badBalance });
    assert.equal(verdict.allowed, false);
    assert.equal(verdict.code, 'campaign_balance_unknown');
  }
  assert.equal(checkRsiPaidDispatch({ ...base, balanceCny: -1 }).code, 'campaign_balance_below_floor');
  assert.equal(checkRsiPaidDispatch({ ...base, at: new Date('invalid') }).code, 'campaign_time_invalid');
  assert.equal(isRestrictedUtcWindow('not-a-date'), null);
  assert.throws(() => assertRsiPaidDispatchAllowed({ ...base, requestCny: NaN }), { message: 'campaign_budget_unknown' });
  assert.equal(assertRsiPaidDispatchAllowed(base).allowed, true);
});

test('B5 regression: vcr-matching-boards/spend.mjs fails closed on torn ledger lines and NaN budgets', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spend-guard-b5-'));
  try {
    const ledgerFile = path.join(dir, 'spend.jsonl');
    fs.writeFileSync(ledgerFile, '{"jobId":"j1","arm":"a","board":"b","costCny":2950}\n{"jobId":"j2","costCn\n', 'utf8');
    const ledger = createSpendLedger(ledgerFile);
    assert.throws(() => ledger.recorded(), (err) => err instanceof GuardStop && err.code === 'spend_ledger_corrupt');

    const offPeak = new Date('2026-12-19T12:00:00Z');
    await assert.rejects(
      preflight({ estimateCny: NaN, capCny: 3000, recordedCny: 0, floor: 200, allowPeak: false, now: offPeak }),
      (err) => err instanceof GuardStop && err.code === 'budget_invalid',
    );
    await assert.rejects(
      preflight({ estimateCny: 10, capCny: NaN, recordedCny: 0, floor: 200, allowPeak: false, now: offPeak }),
      (err) => err instanceof GuardStop && err.code === 'budget_invalid',
    );
    const w = await watch({ spentThisRunCny: NaN, recordedBeforeCny: 0, capCny: 3000, floor: 200, allowPeak: false, now: offPeak });
    assert.ok(w.stop instanceof GuardStop && w.stop.code === 'budget_invalid');

    // Positive control: clean ledger and valid off-peak budget succeed
    const cleanFile = path.join(dir, 'clean.jsonl');
    const clean = createSpendLedger(cleanFile);
    clean.append({ kind: 'job', arm: 'a', board: 'b', jobId: 'j1', costCny: 12.5 });
    assert.equal(clean.recorded(), 12.5);
    const bal = await preflight({
      estimateCny: 10, capCny: 3000, recordedCny: clean.recorded(), floor: 200, allowPeak: false, now: offPeak,
      balance: async () => ({ code: 0, balance: 500, line: 'balance CNY 500' }),
    });
    assert.equal(bal, 500);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
