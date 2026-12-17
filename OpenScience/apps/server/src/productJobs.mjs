import { randomUUID } from "node:crypto";
import { HttpError } from "./security.mjs";
import { maintenanceAllowsClaims } from "./maintenanceService.mjs";
import { decideJobFailure, noteJobTerminal } from "./productJobRetry.mjs";
import { migrateProductStore, productId, productInteger, productKind, productPayload, productTime, PRODUCT_JOB_KINDS } from "./productPersistence.mjs";

/** @param {any} row */
function job(row) {
  return row ? {
    id: row.id, userId: row.user_id, projectId: row.project_id, kind: row.kind,
    payload: row.payload, status: row.status, attempts: row.attempts, maxAttempts: row.max_attempts, deferrals: Number(row.deferrals ?? 0),
    result: row.result, error: row.error, leaseToken: row.lease_token,
    leaseExpiresAt: productTime(row.lease_expires_at), runAfter: productTime(row.run_after),
    createdAt: productTime(row.created_at), finishedAt: productTime(row.finished_at),
  } : null;
}

/** PostgreSQL work leases survive API restarts and exclude stale workers. */
export class ProductJobs {
  /** @param {any} database */
  constructor(database) { this.database = database; }

  /** @param {string} userId @param {string} kind @param {Record<string,any>} payload
   * @param {{ idempotencyKey: string, projectId?: string|null, maxAttempts?: number, runAfter?: Date, rearmFailed?:boolean, transactionClient?:any }} options */
  async enqueue(userId, kind, payload, { idempotencyKey, projectId = null, maxAttempts = 3, runAfter = new Date(), rearmFailed = false, transactionClient = null }) {
    productInteger(maxAttempts, 1, 10);
    const values = [randomUUID(), productId(userId, "user"), productKind(kind, PRODUCT_JOB_KINDS), productPayload(payload),
      productId(idempotencyKey, "idempotency key"), projectId == null ? null : productId(projectId, "project"), maxAttempts, productTime(runAfter), rearmFailed];
    if (!transactionClient) await migrateProductStore(this.database);
    const result = await (transactionClient ?? this.database).query(`INSERT INTO evimed_product.jobs(id,user_id,kind,payload,idempotency_key,project_id,max_attempts,run_after)
      VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8)
      ON CONFLICT(user_id,idempotency_key) DO UPDATE SET id=jobs.id,
        status=CASE WHEN $9::boolean AND jobs.status='failed' THEN 'queued' ELSE jobs.status END,
        attempts=CASE WHEN $9::boolean AND jobs.status='failed' THEN 0 ELSE jobs.attempts END,
        deferrals=CASE WHEN $9::boolean AND jobs.status='failed' THEN 0 ELSE jobs.deferrals END,
        error=CASE WHEN $9::boolean AND jobs.status='failed' THEN NULL ELSE jobs.error END,
        finished_at=CASE WHEN $9::boolean AND jobs.status='failed' THEN NULL ELSE jobs.finished_at END,
        run_after=CASE WHEN $9::boolean AND jobs.status='failed' THEN excluded.run_after ELSE jobs.run_after END,
        updated_at=CASE WHEN $9::boolean AND jobs.status='failed' THEN clock_timestamp() ELSE jobs.updated_at END
      WHERE jobs.kind=excluded.kind AND jobs.payload=excluded.payload AND jobs.project_id IS NOT DISTINCT FROM excluded.project_id
      RETURNING *`, values).catch((/** @type {any} */ error) => {
      // The project was deleted while this job was being asked for (2026-10-08, live: a job for a project deleted a
      // moment before failed on the foreign key, unclassified): nothing is left to do it for, and the caller hears it
      // as the project being gone.
      if (error?.code === "23503" && projectId != null && String(error?.constraint ?? "").includes("project")) {
        throw new HttpError(404, "project_not_found", "Project not found.");
      }
      throw error;
    });
    if (!result.rows[0]) throw new HttpError(409, "product_job_idempotency_conflict", "This request key already names a different job.");
    return job(result.rows[0]);
  }

  /**
   * Put failed jobs of one kind back in the queue, oldest first.
   *
   * A worker's retry policy gives up after `max_attempts`; that is the right
   * answer for one outage and the wrong one for a component that was down
   * longer than the budget. Re-arming is safe exactly when the job is
   * idempotent — these read the current row and write what it says — and is
   * never applied to the codes the policy calls terminal, which will refuse the
   * same input again.
   *
   * `createdWithinMs` is required (INV-17): it leaves alone a job older than that. Re-arming resets the attempt count, so a
   * caller with no age bound would give a job that can never succeed a fresh budget on every sweep, for ever; the work of a
   * day that is over, or of a notice nobody can still be told, is not worth three more attempts.
   *
   * @param {string} kind @param {{limit?:number,terminalCodes?:readonly string[],createdWithinMs:number}} options
   * @returns {Promise<number>} how many were re-armed
   */
  async rearm(kind, { limit = 25, terminalCodes = [], createdWithinMs } = /** @type {any} */ ({})) {
    productInteger(limit, 1, 1000);
    productInteger(createdWithinMs, 1000, 366 * 86_400_000);
    await migrateProductStore(this.database);
    const result = await this.database.query(`UPDATE evimed_product.jobs SET status='queued',attempts=0,deferrals=0,error=NULL,
        finished_at=NULL,worker_id=NULL,lease_token=NULL,lease_expires_at=NULL,
        run_after=clock_timestamp(),updated_at=clock_timestamp()
      WHERE id IN (
        SELECT id FROM evimed_product.jobs
        WHERE kind=$1 AND status='failed' AND COALESCE(error->>'code','') <> ALL($2::text[])
          AND created_at >= clock_timestamp() - ($4::double precision * interval '1 millisecond')
        ORDER BY updated_at, id LIMIT $3)
      RETURNING id`, [productKind(kind, PRODUCT_JOB_KINDS), [...terminalCodes], limit, createdWithinMs]);
    return result.rowCount ?? 0;
  }

  /**
   * Make a queued job due now: the work was scheduled for later and a person asked for it. A job that is running, finished or
   * not queued is left alone.
   * @param {string} userId @param {string} idempotencyKey
   * @returns {Promise<boolean>} whether a queued job was brought forward
   */
  async bringForward(userId, idempotencyKey) {
    await migrateProductStore(this.database);
    // `run_after` is timestamptz(3); compare at that precision so a row already written from clock_timestamp() in the same millisecond is not treated as future.
    const result = await this.database.query(`UPDATE evimed_product.jobs SET run_after=LEAST(run_after,clock_timestamp()),updated_at=clock_timestamp()
      WHERE user_id=$1 AND idempotency_key=$2 AND status='queued' AND run_after>clock_timestamp()::timestamptz(3)`, [productId(userId, "user"), productId(idempotencyKey, "idempotency key")]);
    return (result.rowCount ?? 0) > 0;
  }

  /** @param {string} userId @param {string} id */
  async get(userId, id) {
    await migrateProductStore(this.database);
    const result = await this.database.query("SELECT * FROM evimed_product.jobs WHERE user_id=$1 AND id=$2", [productId(userId, "user"), productId(id)]);
    return job(result.rows[0]);
  }

  /** Worker-only operation. Never expose cross-account claiming as a customer API.
   * @param {string[]} kinds @param {string} workerId @param {{ leaseMs?: number, ownerId?: string|null, admission?: (client:any) => Promise<boolean> }} options */
  async claim(kinds, workerId, { leaseMs = 60_000, ownerId = null, admission = null } = {}) {
    if (!Array.isArray(kinds) || !kinds.length || kinds.length > PRODUCT_JOB_KINDS.length) throw new HttpError(400, "product_kind_invalid", "A worker must declare supported job kinds.");
    const allowed = kinds.map((kind) => productKind(kind, PRODUCT_JOB_KINDS));
    if (ownerId !== null) productId(ownerId, "job owner");
    productInteger(leaseMs, 1000, 3_600_000);
    productId(workerId, "worker");
    await migrateProductStore(this.database);
    // An admitted claim (render, replay, extension) serialises on the host's one heavy-work lock and asks the host's controller whether it
    // has room, and the workers poll: with nothing queued or expired every poll still took the lock and the others waited behind it
    // (7 of 200 samples on production, 2026-12-11). Nothing to claim, expire or fail means nothing to admit, so look first, without the lock.
    if (admission && !(await this.#anythingToClaim(allowed, ownerId))) return null;
    return this.database.transaction(async (client) => {
      if (!(await maintenanceAllowsClaims(client))) return null;
      if (admission && !(await admission(client))) return null;
      await client.query(`WITH exhausted AS (
        SELECT id FROM evimed_product.jobs WHERE kind=ANY($1::text[]) AND ($2::text IS NULL OR user_id=$2) AND status='running'
        AND lease_expires_at<=statement_timestamp() AND attempts>=max_attempts
        ORDER BY lease_expires_at,id FOR UPDATE SKIP LOCKED LIMIT 100
      ) UPDATE evimed_product.jobs j SET status='failed',finished_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL,
        error='{"code":"product_job_attempts_exhausted","message":"The job exhausted its retry limit."}'::jsonb
        FROM exhausted e WHERE j.id=e.id`, [allowed, ownerId]);
      // Separate ranges prevent a mixed OR plus ORDER BY from walking every future job.
      // Compare `run_after` (timestamptz(3)) against the clock rounded to the same precision (`::timestamptz(3)`):
      // PostgreSQL half-up rounds microsecond timestamps into timestamptz(3) by up to 500 us, and rounding is monotonic,
      // so a due-now value stored earlier can never compare greater than the rounded claim clock regardless of writer.
      const result = await client.query(`WITH queued AS MATERIALIZED (
        SELECT id,run_after AS due FROM evimed_product.jobs WHERE kind=ANY($1::text[]) AND ($5::text IS NULL OR user_id=$5) AND attempts<max_attempts
        AND status='queued' AND run_after<=statement_timestamp()::timestamptz(3)
        ORDER BY run_after,id FOR UPDATE SKIP LOCKED LIMIT 1
      ), expired AS MATERIALIZED (
        SELECT id,lease_expires_at AS due FROM evimed_product.jobs WHERE kind=ANY($1::text[]) AND ($5::text IS NULL OR user_id=$5) AND attempts<max_attempts
        AND status='running' AND lease_expires_at<=statement_timestamp()
        ORDER BY lease_expires_at,id FOR UPDATE SKIP LOCKED LIMIT 1
      ), candidate AS (
        SELECT id FROM (SELECT * FROM queued UNION ALL SELECT * FROM expired) available ORDER BY due,id LIMIT 1
      ) UPDATE evimed_product.jobs j SET status='running',worker_id=$2,lease_token=$3,
        lease_expires_at=clock_timestamp()+($4::integer*interval '1 millisecond'),attempts=attempts+1,updated_at=clock_timestamp()
        FROM candidate c WHERE j.id=c.id RETURNING j.*`, [allowed, workerId, randomUUID(), leaseMs, ownerId]);
      return job(result.rows[0]);
    });
  }

  /**
   * Whether `claim` would find a job of these kinds to run, to take over (an expired lease) or to end (an expired lease with every attempt
   * spent): the three ranges its statements read, so the probe is served by the same two partial indexes.
   * @param {string[]} kinds @param {string | null} ownerId
   */
  async #anythingToClaim(kinds, ownerId) {
    const found = await this.database.query(`SELECT 1 FROM evimed_product.jobs WHERE kind=ANY($1::text[]) AND ($2::text IS NULL OR user_id=$2)
      AND ((status='queued' AND attempts<max_attempts AND run_after<=statement_timestamp()::timestamptz(3)) OR (status='running' AND lease_expires_at<=statement_timestamp()))
      LIMIT 1`, [kinds, ownerId]);
    return found.rows.length > 0;
  }

  /** Lock before checking wall-clock authority: waiting for a row lock may outlive a lease.
   * @param {string} userId @param {string} id @param {string} leaseToken
   * @param {(client: any) => Promise<any>} operation */
  async withLease(userId, id, leaseToken, operation) {
    const values = [productId(userId, "user"), productId(id), productId(leaseToken, "lease")];
    await migrateProductStore(this.database);
    return this.database.transaction(async (client) => {
      await client.query("SELECT id FROM evimed_product.jobs WHERE user_id=$1 AND id=$2 FOR UPDATE", values.slice(0, 2));
      const current = await client.query(`SELECT id FROM evimed_product.jobs
        WHERE user_id=$1 AND id=$2 AND lease_token=$3 AND status='running' AND lease_expires_at>clock_timestamp()`, values);
      if (!current.rows[0]) return null;
      return operation(client);
    });
  }

  /** @param {string} userId @param {string} id @param {string} leaseToken @param {number} leaseMs */
  async renew(userId, id, leaseToken, leaseMs = 60_000) {
    productInteger(leaseMs, 1000, 3_600_000);
    await migrateProductStore(this.database);
    const result = await this.withLease(userId, id, leaseToken, (client) => client.query(`UPDATE evimed_product.jobs SET lease_expires_at=clock_timestamp()+($4::integer*interval '1 millisecond')
      WHERE user_id=$1 AND id=$2 AND lease_token=$3 AND status='running' AND lease_expires_at>clock_timestamp() RETURNING id`,
    [userId, id, leaseToken, leaseMs]));
    return result?.rows.length === 1;
  }

  /** @param {string} userId @param {string} id @param {string} leaseToken @param {Record<string,any>} result */
  async finish(userId, id, leaseToken, result) {
    return this.finishWithLease(userId, id, leaseToken, result, async () => {});
  }

  /** Complete a job and its canonical side effect in the same lease-checked transaction.
   * @param {string} userId @param {string} id @param {string} leaseToken @param {Record<string,any>} result
   * @param {(client:any) => Promise<void>} operation */
  async finishWithLease(userId, id, leaseToken, result, operation) {
    if (typeof operation !== "function") throw new HttpError(400, "product_job_operation_invalid", "A job completion operation is required.");
    await migrateProductStore(this.database);
    const payload = productPayload(result);
    const updated = await this.withLease(userId, id, leaseToken, async (client) => {
      await operation(client);
      const completed = await client.query(`UPDATE evimed_product.jobs SET status='succeeded',result=$4::jsonb,error=NULL,
        finished_at=clock_timestamp(),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
        WHERE user_id=$1 AND id=$2 AND lease_token=$3 AND status='running' AND lease_expires_at>clock_timestamp() RETURNING *`,
      [userId, id, leaseToken, payload]);
      // Reject inside the transaction so a lease lost while the operation
      // waited on another row also rolls back that operation's side effects.
      if (!completed.rows[0]) throw new HttpError(409, "product_job_lease_lost", "This worker no longer owns the job.");
      return completed;
    });
    if (!updated?.rows[0]) throw new HttpError(409, "product_job_lease_lost", "This worker no longer owns the job.");
    return job(updated.rows[0]);
  }

  /**
   * Give a claimed job back, or end it. The outcome is `decideJobFailure`'s (productJobRetry.mjs), made under the row's lock:
   *
   * - `retry: false` — the failure was the job's own: `failed`, with the code the caller named;
   * - `retry: true` — the failure was the moment's: queued again after a wait that grows with the attempts (`delayMs` is the least
   *   wait), until `max_attempts`; then `failed`, keeping the code that caused it;
   * - `refundAttempt` — the job never started its work (the project was busy, a runtime slot was taken, a cap was reached): this claim
   *   does not count against `max_attempts` (a learning job that met a busy project burnt its three attempts in thirty seconds and the
   *   lesson was gone for good, 2026-09-20), but the deferrals are counted and bounded too: past `maxDeferrals` the job ends `failed`
   *   with `product_job_deferrals_exhausted`, and the wait between them grows.
   *
   * Every end in `failed` is told (`noteJobTerminal`).
   * @param {string} userId @param {string} id @param {string} leaseToken
   * @param {{ code: string, message: string }} error
   * @param {{ retry?: boolean, delayMs?: number, refundAttempt?: boolean }} [options]
   */
  async fail(userId, id, leaseToken, error, { retry = false, delayMs = 5000, refundAttempt = false } = {}) {
    productInteger(delayMs, 0, 86_400_000);
    const supplied = { code: productId(error.code, "error code"), message: String(error.message ?? "Job failed.").slice(0, 500) };
    await migrateProductStore(this.database);
    /** @type {{ id: string, kind: string, attempts: number, code: string } | null} */
    let ended = null;
    const result = await this.withLease(userId, id, leaseToken, async (client) => {
      const row = (await client.query("SELECT kind,attempts,max_attempts,deferrals FROM evimed_product.jobs WHERE user_id=$1 AND id=$2", [userId, id])).rows[0];
      const decision = decideJobFailure({ kind: row.kind, attempts: Number(row.attempts), maxAttempts: Number(row.max_attempts), deferrals: Number(row.deferrals ?? 0),
        retry: Boolean(retry), refundAttempt: Boolean(refundAttempt), delayMs });
      const detail = productPayload(decision.terminalCode
        ? { code: decision.terminalCode, message: `The job could not be completed (${supplied.code}).`, cause: supplied.code }
        : supplied);
      const queued = decision.status === "queued";
      const updated = await client.query(`UPDATE evimed_product.jobs SET status=$4,
        finished_at=CASE WHEN $4='queued' THEN NULL ELSE clock_timestamp() END,attempts=$5,deferrals=$6,
        run_after=clock_timestamp()+($7::integer*interval '1 millisecond'),error=$8::jsonb,updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
        WHERE user_id=$1 AND id=$2 AND lease_token=$3 AND status='running' AND lease_expires_at>clock_timestamp() RETURNING *`,
      [userId, id, leaseToken, decision.status, decision.attempts, decision.deferrals, Math.min(86_400_000, Math.round(decision.delayMs)), detail]);
      if (!queued && updated.rows[0]) ended = { id, kind: row.kind, attempts: decision.attempts, code: decision.terminalCode ?? supplied.code };
      return updated;
    });
    if (!result?.rows[0]) throw new HttpError(409, "product_job_lease_lost", "This worker no longer owns the job.");
    if (ended) noteJobTerminal(ended);
    return job(result.rows[0]);
  }

  /**
   * Close the queued jobs of one kind and action that a newer job of the same work replaces: they have not started,
   * and running them after it would do the same work again. Recorded as cancelled with what replaced them.
   * @param {string} userId @param {string} kind @param {string} action @param {string} replacementId
   * @returns {Promise<number>} how many were closed
   */
  async supersedeQueued(userId, kind, action, replacementId) {
    await migrateProductStore(this.database);
    const result = await this.database.query(`UPDATE evimed_product.jobs SET status='canceled',
      result=jsonb_build_object('supersededBy',$4::text),finished_at=clock_timestamp(),updated_at=clock_timestamp()
      WHERE user_id=$1 AND kind=$2 AND status='queued' AND payload->>'action'=$3 AND NOT (payload ? 'after') AND id<>$4`,
    [productId(userId, "user"), productKind(kind, PRODUCT_JOB_KINDS), String(action), productId(replacementId)]);
    return result.rowCount ?? 0;
  }

  /**
   * Cancel the jobs of one kind that are still waiting and whose payload carries the given facts. A job already claimed is not
   * touched (its worker finishes or fails it); a cancellation job (`action: "cancel"`) is never matched, because it is the
   * thing that undoes work and must run.
   * @param {string} userId @param {string} kind @param {Record<string, string>} match payload fields that must equal these
   * @returns {Promise<number>} how many were canceled
   */
  async cancelQueued(userId, kind, match) {
    await migrateProductStore(this.database);
    const result = await this.database.query(`UPDATE evimed_product.jobs SET status='canceled',
      finished_at=coalesce(finished_at,clock_timestamp()),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
      WHERE user_id=$1 AND kind=$2 AND status='queued' AND payload @> $3::jsonb AND payload->>'action' IS DISTINCT FROM 'cancel'`,
    [productId(userId, "user"), productKind(kind, PRODUCT_JOB_KINDS), JSON.stringify(match)]);
    return result.rowCount ?? 0;
  }

  /** @param {string} userId @param {string} id */
  async cancel(userId, id) {
    await migrateProductStore(this.database);
    const result = await this.database.query(`UPDATE evimed_product.jobs SET
      status=CASE WHEN status IN ('queued','running') THEN 'canceled' ELSE status END,
      finished_at=coalesce(finished_at,clock_timestamp()),updated_at=clock_timestamp(),lease_token=NULL,lease_expires_at=NULL
      WHERE user_id=$1 AND id=$2 RETURNING *`, [productId(userId, "user"), productId(id)]);
    if (!result.rows[0]) throw new HttpError(404, "product_job_not_found", "The job is unavailable.");
    return job(result.rows[0]);
  }
}
