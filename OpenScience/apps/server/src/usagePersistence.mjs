import { createHash } from "node:crypto";
import { USAGE_PURPOSES } from "@evimed/domain";
import { refreshVocabularyChecks } from "./vocabularyChecks.mjs";
import { addConsistencyConstraints, validateConsistencyConstraints } from "./consistencyConstraints.mjs";
import { raiseMigrationBounds } from "./controlPlaneDatabase.mjs";

const migrations = new WeakMap();

// The purpose CHECK is spliced from the domain's closed vocabulary, so every
// member is checked for shape rather than trusted, and the constraint is named
// for the exact list it enforces: when the vocabulary grows, the old name no
// longer matches, and the migration replaces the constraint instead of leaving
// one that refuses the new purpose on insert — unless the one it finds already
// admits every purpose of this list (`purposeCheckPlan`).
for (const purpose of USAGE_PURPOSES) {
  if (!/^[a-z][a-z-]*$/.test(purpose)) throw new Error(`usage purpose ${JSON.stringify(purpose)} cannot be written into SQL`);
}
const purposeCheck = `usage_model_requests_purpose_${createHash("sha256").update(USAGE_PURPOSES.join(",")).digest("hex").slice(0, 12)}_check`;

const sql = `
CREATE SCHEMA IF NOT EXISTS evimed_usage;
CREATE TABLE IF NOT EXISTS evimed_usage.model_requests (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES evimed_control.users(id) ON DELETE CASCADE,
  project_id text,
  run_id text,
  model text NOT NULL,
  price_version text NOT NULL,
  currency text NOT NULL CONSTRAINT usage_model_requests_currency_check CHECK (currency = 'CNY'),
  request_fingerprint text NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
  status text NOT NULL CHECK (status IN ('reserved','settled','released','uncertain')),
  revision integer NOT NULL DEFAULT 1,
  reserved_cost numeric(20,8) NOT NULL CHECK (reserved_cost >= 0),
  actual_cost numeric(20,8),
  priced boolean,
  cache_hit_tokens bigint,
  cache_miss_tokens bigint,
  output_tokens bigint,
  provider_request_id text,
  error_code text,
  reservation_expires_at timestamptz(3) NOT NULL,
  created_at timestamptz(3) NOT NULL,
  settled_at timestamptz(3),
  FOREIGN KEY (user_id,project_id) REFERENCES evimed_control.projects(user_id,id) ON DELETE SET NULL (project_id),
  CHECK (actual_cost IS NULL OR actual_cost >= 0),
  CHECK (cache_hit_tokens IS NULL OR cache_hit_tokens >= 0),
  CHECK (cache_miss_tokens IS NULL OR cache_miss_tokens >= 0),
  CHECK (output_tokens IS NULL OR output_tokens >= 0)
);
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS observed_model text;
CREATE INDEX IF NOT EXISTS usage_model_requests_account_time_idx
  ON evimed_usage.model_requests(user_id,created_at DESC,id DESC);
CREATE INDEX IF NOT EXISTS usage_model_requests_open_idx
  ON evimed_usage.model_requests(user_id,reservation_expires_at,id)
  WHERE status IN ('reserved','uncertain');
-- The reconciliation sweep asks for the oldest expired reservations across every
-- account. The account-leading partial index above can answer that, but only by
-- reading all of itself: its first column is unconstrained, so there is no range
-- to seek and no useful order to stop early in. Leading with
-- reservation_expires_at lets the sweep's ORDER BY ... LIMIT stop after its
-- batch. (The readiness count needs no such index: it is a full count of the
-- open rows and the partial index above already covers exactly that set.)
CREATE INDEX IF NOT EXISTS usage_model_requests_expiry_sweep_idx
  ON evimed_usage.model_requests(reservation_expires_at,id)
  WHERE status = 'reserved';
CREATE INDEX IF NOT EXISTS usage_model_requests_project_fk_idx
  ON evimed_usage.model_requests(user_id,project_id);ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS run_id text;
CREATE INDEX IF NOT EXISTS usage_model_requests_run_idx
  ON evimed_usage.model_requests(user_id,run_id,created_at,id) WHERE run_id IS NOT NULL;
-- The kernel session a runtime's call was made from. A conversation typed into
-- the kernel's own window has no run until the control plane adopts its turn,
-- and a subagent's session is unknown until the progress tracker hears of it,
-- so the first calls of each were booked with no run and a run's cost read below
-- the ledger's sum for its session (2026-10-04). With the session on the row
-- they are attributed once the run is known (UsageLedger.attributeSession).
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS session_id text;
-- Attribution is control-plane metadata; historical requests remain unknown.
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS evolution_mission_id text;
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS evolution_module text;
CREATE INDEX IF NOT EXISTS usage_model_requests_evolution_mission_idx
  ON evimed_usage.model_requests(evolution_mission_id,created_at) WHERE evolution_mission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS usage_model_requests_unattributed_session_idx
  ON evimed_usage.model_requests(user_id,project_id,session_id,created_at) WHERE run_id IS NULL AND session_id IS NOT NULL;
DO $foreign_keys$
DECLARE stale record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='evimed_usage' AND t.relname='model_requests' AND c.contype='f'
      AND pg_get_constraintdef(c.oid) LIKE 'FOREIGN KEY (user_id) REFERENCES evimed_control.users(id)%'
  ) THEN
    ALTER TABLE evimed_usage.model_requests ADD CONSTRAINT usage_model_requests_user_fk
      FOREIGN KEY (user_id) REFERENCES evimed_control.users(id) ON DELETE CASCADE NOT VALID;
  END IF;
  -- The project reference used to cascade, and that is how money left the
  -- books: deleting a project deleted every model request ever charged under
  -- it. Measured on production 2026-09-20 — clearing the acceptance projects
  -- took about 1,700 settled rows with them, and the ledger's newest surviving
  -- row predated the release it was supposed to account for. It also opened the
  -- caps: assertWithinLimits sums the rolling 24h/7d windows per user across
  -- projects, so deleting a project lowered the spend the next request is
  -- admitted against. The reference stays, because refusing a row for a project
  -- the account does not hold is a tenancy check worth keeping at the storage
  -- layer; only its delete action changes. The row survives its project with
  -- an empty project_id: what it cost is a fact, which project asked for it is
  -- no longer one.
  ALTER TABLE evimed_usage.model_requests ALTER COLUMN project_id DROP NOT NULL;
  FOR stale IN
    SELECT c.conname FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='evimed_usage' AND t.relname='model_requests' AND c.contype='f'
      AND c.confrelid='evimed_control.projects'::regclass
      AND pg_get_constraintdef(c.oid) NOT LIKE '%ON DELETE SET NULL (project_id)%'
  LOOP
    EXECUTE format('ALTER TABLE evimed_usage.model_requests DROP CONSTRAINT %I', stale.conname);
  END LOOP;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
    WHERE n.nspname='evimed_usage' AND t.relname='model_requests' AND c.contype='f'
      AND c.confrelid='evimed_control.projects'::regclass
  ) THEN
    ALTER TABLE evimed_usage.model_requests ADD CONSTRAINT usage_model_requests_project_fk
      FOREIGN KEY (user_id,project_id) REFERENCES evimed_control.projects(user_id,id)
      ON DELETE SET NULL (project_id) NOT VALID;
  END IF;
END $foreign_keys$;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='evimed_usage.model_requests'::regclass
      AND conname='usage_model_requests_currency_check'
  ) THEN
    ALTER TABLE evimed_usage.model_requests
      ADD CONSTRAINT usage_model_requests_currency_check CHECK (currency = 'CNY') NOT VALID;
    ALTER TABLE evimed_usage.model_requests VALIDATE CONSTRAINT usage_model_requests_currency_check;
  END IF;
END $$;
-- What each request was for (contract X1, 2026-09-20). A constant default makes
-- this a catalogue-only change on PostgreSQL 11+, not a table rewrite. There is
-- no backfill: nothing recorded a request's origin before this column existed,
-- so every older row stays 'other' — a guessed purpose would read in the report
-- exactly like a recorded one.
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS purpose text NOT NULL DEFAULT 'other';
-- The cost report reads one window across every account. The account-leading
-- index above cannot seek on time alone, so without this the report reads the
-- whole ledger, which grows by every model request the platform makes.
CREATE INDEX IF NOT EXISTS usage_model_requests_time_purpose_idx
  ON evimed_usage.model_requests(created_at,purpose);
-- What one module spent in a project since a moment (the frontier pipeline's per-round budget sum: user, project, purpose, created_at >= the
-- day's start). The project index reaches every row of the project, 1.6 M for the account that runs the feed, and the index above reaches
-- the day's rows of every account; this one reaches exactly the module's rows of the day.
CREATE INDEX IF NOT EXISTS usage_model_requests_project_purpose_time_idx
  ON evimed_usage.model_requests(user_id,project_id,purpose,created_at);
-- What an uncertain row counts for in the rolling spend windows (2026-09-27).
-- The reservation is a worst-case ceiling (every prompt token uncached, the
-- whole output allowance); on production it ran about 70 times what calls
-- settled at, and an uncertain row used to hold all of it in every window it
-- was inside. This is the caller's bounded estimate instead: the prompt as the
-- reservation priced it plus the output the caller saw arrive. Written once,
-- when a row becomes uncertain; never above the reservation; NULL when the
-- caller saw nothing it could count, and the row then counts at its
-- reservation as before. No backfill: nothing recorded what a past call had
-- streamed. A constant-free nullable column is a catalogue-only change.
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS estimated_cost numeric(20,8);
DO $estimate$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='evimed_usage.model_requests'::regclass AND conname='usage_model_requests_estimated_cost_check'
  ) THEN
    ALTER TABLE evimed_usage.model_requests ADD CONSTRAINT usage_model_requests_estimated_cost_check
      CHECK (estimated_cost IS NULL OR (estimated_cost >= 0 AND estimated_cost <= reserved_cost)) NOT VALID;
    ALTER TABLE evimed_usage.model_requests VALIDATE CONSTRAINT usage_model_requests_estimated_cost_check;
  END IF;
END $estimate$;
-- What a settlement cost above its reservation (INV-13). The reservation is the ceiling every cap admits on; a call whose
-- provider counts exceeded it (an unconfirmed cache hit, a prompt the character heuristic undercounted) says so here, so a
-- cap and a report can read how often the ceiling was not one. NULL on a row not yet settled and on rows before this column.
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS overrun numeric(20,8);
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS operation text;
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS task_id text;
ALTER TABLE evimed_usage.model_requests ADD COLUMN IF NOT EXISTS module text;
CREATE INDEX IF NOT EXISTS model_requests_operation_time_idx ON evimed_usage.model_requests(operation,created_at) WHERE operation IS NOT NULL;
`;

/** The purpose CHECK's current name, for the tests that pin the migration. */
export const USAGE_PURPOSE_CHECK = purposeCheck;

/** The names a purpose CHECK has had: one per list it enforced. */
const PURPOSE_CHECK_NAME = /^usage_model_requests_purpose_[0-9a-f]+_check$/;

/**
 * What the migration does about the purpose CHECK, from the ones the table holds (`pg_get_constraintdef`, `convalidated`).
 *
 * Nothing, when one of them already admits every purpose this release writes: its own, or a later release's wider list, which a
 * rollback to this release must keep — swapping it for this release's would refuse the rows of the newer purposes, and the validation
 * would fail the start. Otherwise the others are dropped and this release's is added NOT VALID. Whichever is kept or added is
 * validated when it is not yet (`validate`), in a transaction of its own (`migrateUsageLedger`): a VALIDATE in the transaction
 * that added the constraint scans the ledger under the ACCESS EXCLUSIVE lock the ADD took, and every reservation waits for it.
 * @param {readonly { name: string, definition: string, validated: boolean }[]} constraints
 * @param {readonly string[]} [purposes]
 * @returns {{ drop: string[], add: boolean, validate: string | null }}
 */
export function purposeCheckPlan(constraints, purposes = USAGE_PURPOSES) {
  const held = constraints.filter((constraint) => PURPOSE_CHECK_NAME.test(constraint.name));
  /** @param {string} definition the purposes a CHECK admits, as PostgreSQL writes its list back */
  const admitted = (definition) => new Set([...String(definition).matchAll(/'([a-z][a-z-]*)'::text/g)].map((match) => match[1]));
  const kept = held.find((constraint) => constraint.name === purposeCheck)
    ?? held.find((constraint) => { const admits = admitted(constraint.definition); return purposes.every((purpose) => admits.has(purpose)); });
  if (kept) return { drop: held.filter((constraint) => constraint !== kept).map((constraint) => constraint.name), add: false, validate: kept.validated ? null : kept.name };
  return { drop: held.map((constraint) => constraint.name), add: true, validate: purposeCheck };
}

/** @param {any} database */
export async function migrateUsageLedger(database) {
  if (migrations.has(database)) return migrations.get(database);
  const attempt = (async () => {
    const plan = await database.transaction(async (/** @type {any} */ client) => {
      await raiseMigrationBounds(database, client);
      await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-usage-v1'))");
      await client.query(sql);
      // A word added to the status list reaches a database that already has the table (E7 C-15); `purpose` is named by its list's hash below.
      await refreshVocabularyChecks(client, sql, "evimed_usage");
      // The settled/reserved row invariants (consistencyConstraints.mjs, E7 D(2)), NOT VALID here and validated after.
      await addConsistencyConstraints(client, "evimed_usage");
      const held = await client.query(`SELECT conname AS name, pg_get_constraintdef(oid) AS definition, convalidated AS validated FROM pg_constraint
        WHERE conrelid='evimed_usage.model_requests'::regclass AND contype='c' AND conname ~ '^usage_model_requests_purpose_[0-9a-f]+_check$'`);
      const decided = purposeCheckPlan(held.rows.map((/** @type {any} */ row) => ({ name: String(row.name), definition: String(row.definition), validated: row.validated === true })));
      // Names read from the catalogue and matched against the one shape above, so they are spliced as identifiers.
      for (const name of decided.drop) await client.query(`ALTER TABLE evimed_usage.model_requests DROP CONSTRAINT ${name}`);
      if (decided.add) {
        await client.query(`ALTER TABLE evimed_usage.model_requests ADD CONSTRAINT ${purposeCheck}
          CHECK (purpose IN (${USAGE_PURPOSES.map((purpose) => `'${purpose}'`).join(",")})) NOT VALID`);
      }
      return decided;
    });
    await validateConsistencyConstraints(database, "evimed_usage");
    if (!plan.validate) return;
    // Its own transaction: VALIDATE takes SHARE UPDATE EXCLUSIVE, which lets reservations write while the ledger is scanned.
    await database.transaction(async (/** @type {any} */ client) => {
      const pending = await client.query(`SELECT 1 FROM pg_constraint WHERE conrelid='evimed_usage.model_requests'::regclass AND conname=$1 AND NOT convalidated`, [plan.validate]);
      if (pending.rowCount) await client.query(`ALTER TABLE evimed_usage.model_requests VALIDATE CONSTRAINT ${plan.validate}`);
    });
  })();
  migrations.set(database, attempt);
  try { await attempt; }
  catch (error) { migrations.delete(database); throw error; }
}
