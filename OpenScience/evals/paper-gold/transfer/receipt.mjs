// Offline adapter for the single-turn general-task runner. The controller
// keeps the account, project, transcript and kernel log out of this receipt.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mountedMethodDigest, parseSkillFrontmatter, validateMethodSkill } from '../../../packages/domain/src/methodSkill.mjs';

const sha = value => createHash('sha256').update(value).digest('hex');

// Use the lab's PostgreSQL connection to reproduce the store's JSONB key
// order. The observation of the actual mount must be independent of this.
export async function assignment(spec, db) {
  if (spec.turns?.length !== 1 || spec.inputs?.length || typeof spec.turns[0]?.text !== 'string') {
    throw new Error('expected a single text turn');
  }
  const methods = spec.seed_methods ? JSON.parse(await readFile(spec.seed_methods, 'utf8')).methods : [];
  if (!Array.isArray(methods) || methods.length > 2) throw new Error('invalid development seeds');
  const source = Object.create(null);
  const assignedDigests = Object.create(null);
  for (const skill of methods) {
    const parsed = parseSkillFrontmatter(skill);
    const name = parsed.frontmatter.name;
    const validation = validateMethodSkill({ ...parsed, directoryName: name, requireProvenance: true });
    if (parsed.issues.length || validation.issues.length || Object.hasOwn(source, name)) {
      throw new Error('invalid or duplicate development method');
    }
    source[name] = skill;
    const { rows } = await db.query('SELECT $1::jsonb AS payload', [JSON.stringify(parsed)]);
    assignedDigests[name] = mountedMethodDigest(rows[0].payload, sha);
  }
  return {
    id: spec.id, inputHash: sha(spec.turns[0].text),
    seedHash: sha(JSON.stringify(source, Object.keys(source).sort())), assignedDigests,
  };
}

// Call after account cleanup. An absent observer is distinct from one that
// positively reported zero loads. Leave unanswered cells in the assigned plan.
export function receipt(planned, record, { arm, automated, cleaned, protectedRead, seamOk }) {
  if (record.cell !== planned.id || record.turns?.length !== 1 || !['A', 'B'].includes(arm)) {
    throw new Error('unexpected runner cell');
  }
  const [turn] = record.turns;
  const { run = {}, methodObservation } = turn;
  const mounted = methodObservation?.methodsLoaded;
  const invoked = methodObservation?.methodsInvoked;
  const loadedDigests = Array.isArray(mounted) ? Object.fromEntries(mounted.map(m => [m.name, m.digest])) : null;
  const assigned = Object.entries(planned.assignedDigests);
  const seedsVerified = Boolean(loadedDigests && mounted.length === assigned.length
    && assigned.every(([name, hash]) => loadedDigests[name] === hash));
  return {
    ...planned, arm, automated, cleaned, protectedRead, seamOk, seedsVerified, loadedDigests,
    loaded: mounted?.map(m => m.name), invoked: invoked?.map(m => m.name),
    seedCount: record.seededMethods?.length ?? 0, status: run.status, model: run.model,
    deliveredHash: typeof turn.text === 'string' ? sha(turn.text) : null,
    infra: Boolean(turn.error || turn.timedOut), reply: turn.reply, wallMs: turn.wallMs,
    usage: { costCny: run.usage?.costCny },
  };
}
