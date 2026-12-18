/**
 * The guards a paid runner keeps, apart from any model call: the peak window, the balance floor (through `budget.py`, the one
 * place the key is read for a balance), and the campaign's cap, kept in one append-only ledger file across every arm.
 *
 * Nothing here prints a key. `budget.py` receives the key file by path; this module never reads the file.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isPeak } from '@evimed/domain';
import { parseSpendLedgerText } from '../../packages/domain/src/rsiBudgetGuard.mjs';
import { fail } from './board_cases.mjs';

export const DEFAULT_FLOOR_CNY = 200;
export const DEFAULT_CAP_CNY = 3000;

/** A stop with a reason that is not a failure: the guard did its job and the run keeps what it has. */
export class GuardStop extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/** Is this instant inside the full-price window (weekdays 01-04 and 06-10 UTC)? @param {Date} [now] */
export const inPeakWindow = (now = new Date()) => isPeak(now);

/**
 * Ask `budget.py` for the balance. Exit 0 is fine, 2 is under the floor, 3 is unreadable; the balance is read off the one line it prints.
 * @param {{ python: string, script: string, keyFile: string, floor?: number, spawnImpl?: typeof spawn }} deps
 * @returns {() => Promise<{ code: number, balance: number | null, line: string }>}
 */
export function createBalanceChecker({ python, script, keyFile, floor = DEFAULT_FLOOR_CNY, spawnImpl = spawn }) {
  return () => new Promise((resolve) => {
    const child = spawnImpl(python, ['-I', '-B', script, '--key-file', keyFile, '--floor', String(floor)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (chunk) => { out += chunk; });
    child.stderr.on('data', (chunk) => { out += chunk; });
    child.once('error', (error) => resolve({ code: 3, balance: null, line: `budget check could not start: ${/** @type {any} */ (error)?.code ?? 'error'}` }));
    child.once('close', (code) => {
      const found = /balance CNY (-?\d+(?:\.\d+)?)/u.exec(out);
      resolve({ code: code ?? 3, balance: found ? Number(found[1]) : null, line: out.trim().split('\n').slice(0, 2).join(' ').slice(0, 200) });
    });
  });
}

/**
 * The campaign's spend, one JSON line per paid job or reconciliation, appended and never rewritten. `recorded()` is what every arm
 * together has spent; `append` takes a cost the run has already incurred.
 * @param {string} file
 */
export function createSpendLedger(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const read = () => {
    if (!fs.existsSync(file)) return { entries: [], recordedCny: 0 };
    const parsed = parseSpendLedgerText(fs.readFileSync(file, 'utf8'));
    if (!parsed.ok) {
      throw new GuardStop('spend_ledger_corrupt', `Spend ledger ${path.basename(file)} has corrupt line(s): ${parsed.corruptLines.join(', ')}.`);
    }
    return parsed;
  };
  return {
    file,
    /** Total CNY across every arm. Fails closed on any torn/corrupt line instead of returning 0. */
    recorded: () => read().recordedCny,
    /** The job ids already in the file, so a start can find the ones a killed run never wrote. */
    jobIds: () => new Set(read().entries.map((entry) => entry.jobId).filter(Boolean)),
    byArm: () => {
      /** @type {Record<string, number>} */
      const totals = {};
      for (const entry of read().entries) totals[`${entry.arm}/${entry.board}`] = (totals[`${entry.arm}/${entry.board}`] ?? 0) + entry.costCny;
      return totals;
    },
    /** @param {{ kind: 'job' | 'reconcile', arm: string, board: string, jobId: string, costCny: number, calls?: number, at?: string }} entry */
    append(entry) {
      if (!(Number.isFinite(entry.costCny) && entry.costCny >= 0)) throw fail('A spend entry carries a cost of zero or more.', 'spend_entry_invalid');
      fs.appendFileSync(file, `${JSON.stringify({ at: new Date().toISOString(), ...entry, costCny: Math.round(entry.costCny * 1e6) / 1e6 })}\n`, { mode: 0o600 });
    },
  };
}

/** @param {unknown} value @returns {value is number} */
const finiteNonNegative = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * The checks before the first paid call. Throws a `GuardStop` with the reason; returns the balance it read.
 * Fails closed on any NaN, infinite, negative or invalid date/budget input.
 * @param {{ estimateCny: number, capCny: number, recordedCny: number, floor: number, allowPeak: boolean, now?: Date, balance?: (() => Promise<{ code: number, balance: number | null, line: string }>) | null }} input
 */
export async function preflight({ estimateCny, capCny, recordedCny, floor, allowPeak, now = new Date(), balance = null }) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    throw new GuardStop('budget_invalid', 'Preflight received an invalid timestamp.');
  }
  if (!finiteNonNegative(estimateCny) || !finiteNonNegative(recordedCny) || !finiteNonNegative(capCny) || capCny <= 0 || !finiteNonNegative(floor)) {
    throw new GuardStop('budget_invalid', 'Preflight budget inputs must be finite non-negative numbers with a positive cap.');
  }
  if (!allowPeak && inPeakWindow(now)) throw new GuardStop('peak_window', 'It is the full-price window (weekdays 01-04 and 06-10 UTC): wait, or pass --allow-peak.');
  if (recordedCny + estimateCny > capCny) {
    throw new GuardStop('cap', `The estimate (CNY ${estimateCny.toFixed(2)}) and the recorded spend (CNY ${recordedCny.toFixed(2)}) pass the cap of CNY ${capCny.toFixed(2)}.`);
  }
  if (!balance) return null;
  const read = await balance();
  if (read.code === 2) throw new GuardStop('balance_floor', `The balance is under the floor of CNY ${floor}${read.balance == null ? '' : ` (CNY ${read.balance.toFixed(2)})`}.`);
  if (read.code !== 0 || !finiteNonNegative(read.balance)) throw new GuardStop('balance_unreadable', `The balance could not be read (${read.line || `exit ${read.code}`}).`);
  if (read.balance < floor || read.balance - estimateCny < floor) {
    throw new GuardStop('balance_floor', `The balance (CNY ${read.balance.toFixed(2)}) minus estimate (CNY ${estimateCny.toFixed(2)}) is under the floor of CNY ${floor}.`);
  }
  return read.balance;
}

/**
 * What the run re-checks while it works: the window, the cap with what this run has spent so far, and the balance. Answers the
 * stop to make (a `GuardStop`) or null, and whether the balance could not be read this time; three unreadable answers in a row
 * are the caller's to count, because one is a network blip and a run within its cap is not stopped by it.
 * Fails closed on any NaN/invalid spend or cap.
 * @param {{ spentThisRunCny: number, recordedBeforeCny: number, capCny: number, floor: number, allowPeak: boolean, now?: Date, balance?: (() => Promise<{ code: number, balance: number | null, line: string }>) | null }} input
 * @returns {Promise<{ stop: GuardStop | null, unreadable: boolean, balance: number | null }>}
 */
export async function watch({ spentThisRunCny, recordedBeforeCny, capCny, floor, allowPeak, now = new Date(), balance = null }) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) {
    return { stop: new GuardStop('budget_invalid', 'Watch received an invalid timestamp.'), unreadable: false, balance: null };
  }
  if (!finiteNonNegative(spentThisRunCny) || !finiteNonNegative(recordedBeforeCny) || !finiteNonNegative(capCny) || capCny <= 0 || !finiteNonNegative(floor)) {
    return { stop: new GuardStop('budget_invalid', 'Watch budget inputs must be finite non-negative numbers with a positive cap.'), unreadable: false, balance: null };
  }
  if (!allowPeak && inPeakWindow(now)) return { stop: new GuardStop('peak_window', 'The full-price window began; the run stops cleanly and resumes from its ledger.'), unreadable: false, balance: null };
  if (recordedBeforeCny + spentThisRunCny >= capCny) return { stop: new GuardStop('cap', `The campaign's spend reached the cap of CNY ${capCny.toFixed(2)}.`), unreadable: false, balance: null };
  if (!balance) return { stop: null, unreadable: false, balance: null };
  const read = await balance();
  if (read.code === 2 || (read.code === 0 && finiteNonNegative(read.balance) && read.balance < floor)) {
    return { stop: new GuardStop('balance_floor', `The balance fell under the floor of CNY ${floor}.`), unreadable: false, balance: read.balance };
  }
  return { stop: null, unreadable: read.code !== 0 || !finiteNonNegative(read.balance), balance: read.balance };
}
