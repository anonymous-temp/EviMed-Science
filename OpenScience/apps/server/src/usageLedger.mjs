import { USAGE_PURPOSES, isUsagePurpose, usagePurpose } from "@evimed/domain";
import { HttpError } from "./security.mjs";
import { productId, productInteger } from "./productPersistence.mjs";
import { migrateUsageLedger } from "./usagePersistence.mjs";

const fingerprintPattern = /^[0-9a-f]{64}$/;
const moneyScale = 100_000_000;

/** The rolling windows settled spend is measured over. Open cost is windowed the
 *  same way, so the two halves of one limit answer to the same clock. Frozen
 *  because it is spliced into SQL: the members are the only interval literals
 *  this module will ever interpolate. */
export const openCostWindows = Object.freeze({ day: "24 hours", week: "7 days" });

/** @type {Set<string>} */
const openCostWindowValues = new Set(Object.values(openCostWindows));

/** Purposes the ledger records for the operator and never counts against an
 *  account's caps. An engine's row is our own view of what a specialist job
 *  cost (plan §3.4 #6), not something the researcher settles: the job's price
 *  is its flat per-job one. It also lands after the job has ended, on the run
 *  its project was running at that moment — good enough for a report, and the
 *  wrong input for a limit that refuses the next dispatch or stops a run
 *  mid-way. The frontier feed's rows (`frontier`) are the platform editing a
 *  public feed on its own schedule, billed to an operator's internal project
 *  and held by the module's own daily budget: counted against that operator's
 *  caps, the feed would spend their research allowance, and their research
 *  would starve the feed. 「循证 GEO」's rows (`geo`) are the same: the
 *  platform parsing and judging measured answers on its own schedule, held by
 *  the module's own daily budget. So are the evidence programme's (`evidence`,
 *  2026-10-05): the publisher account's own research, held by its own daily
 *  budget (`evidenceBudget.mjs`). So are the offline improvement campaigns'
 *  incident extractions (`rsi`, 2026-11-03): the publisher's, held by the
 *  deployment's extraction ceiling (`rsiOnlineRuntime.mjs`).
 *  `evidence-upkeep` is deliberately NOT here:
 *  it is an account's own zone kept current, booked to that account, counted
 *  against its caps and charged to it. Bound as a query parameter, never
 *  spliced. */
export const UNCAPPED_USAGE_PURPOSES = Object.freeze(["engine", "frontier", "geo", "vcr", "evolution", "evidence", "rsi"]);
const placeholderPattern = /^\$[1-9][0-9]*$/;

/**
 * The HTTP statuses a provider answers when it refuses a request outright,
 * before producing anything: the request itself is wrong (400, 409, 413, 422),
 * the caller may not or cannot pay (401, 402, 403), what it asked for does not
 * exist (404), or it asked too often (429). Nothing was generated, so nothing
 * was billed, and the reservation is released.
 *
 * Hidden knowledge: these used to be booked `uncertain`, like every call that
 * reached the provider and came back without a count. On 2026-09-23 the
 * DeepSeek balance ran out for two hours and every frontier call was answered
 * 402: 569 ledger rows went `uncertain` at their reserved ceilings — held
 * against the feed's daily budget and reported as possibly spent — for calls
 * the provider had declined in writing. A 5xx, a timeout or a connection lost
 * after the request left is different: the provider may have worked on it, so
 * those stay `uncertain` (plan 2026-09-22 §15.6).
 */
export const PROVIDER_REFUSAL_STATUSES = Object.freeze([400, 401, 402, 403, 404, 409, 413, 422, 429]);

/**
 * End a reservation whose call brought back no count of the provider's own.
 * One rule for every metered client (the model gateway, the control plane's
 * own DeepSeek calls, the reviewer, Jev): never sent is released; refused
 * outright (`PROVIDER_REFUSAL_STATUSES`) is released and names the status;
 * anything else that was sent is `uncertain`. A call that did return a count
 * is settled on it before it gets here.
 * @param {{ release: Function, markUncertain: Function }} usageLedger
 * @param {string} userId @param {string} id
 * @param {{ dispatched: boolean, status?: number, providerRequestId?: string | null, estimatedCost?: number | null }} outcome
 *   `status` is the HTTP status of an answer that arrived without output; 0 when none did.
 *   `estimatedCost` is what the caller can bound an uncertain call at (`OPEN_COST_VALUE`); null when it saw nothing to count.
 */
export function closeUnsettledReservation(usageLedger, userId, id, { dispatched, status = 0, providerRequestId = null, estimatedCost = null }) {
  if (!dispatched) return usageLedger.release(userId, id, "provider_not_accepted");
  if (PROVIDER_REFUSAL_STATUSES.includes(Number(status))) return usageLedger.release(userId, id, `provider_refused_${Number(status)}`);
  return usageLedger.markUncertain(userId, id, "provider_response_incomplete", { providerRequestId, estimatedCost });
}

/**
 * Rows this process booked `uncertain`, by the code that says why, for
 * `/api/ops/metrics` (`open_science_usage_uncertain_total`).
 *
 * `provider_response_incomplete`: the call was sent and ended without the
 * provider's count — a 5xx, a timeout, a connection or a caller lost before the
 * usage frame. `response_usage_missing`: an answer arrived whole with no count.
 * `reservation_expired`: nothing closed the reservation, because the process
 * holding the call exited mid-call (a release) or its terminal write failed;
 * the reconciliation sweep booked it.
 *
 * Hidden knowledge: production held 649 uncertain rows on 2026-09-27, and none
 * of them was waiting on anything — each is already terminal, with
 * `settled_at` set, and no provider count will ever arrive for it (DeepSeek
 * has no per-request usage lookup). 645 were `provider_response_incomplete`,
 * and the two bursts among them were two defects since fixed, not a steady
 * rate: 479 frontier rows on 2026-09-23 (07–13 UTC), booked by
 * `callModelForControlPlane` when every non-2xx answer was uncertain — the
 * DeepSeek balance was exhausted from 11:49 UTC and every call was answered
 * 402, and the feed's screening asked each failing batch of twenty again, then
 * entry by entry, 22 calls a batch (released since, `PROVIDER_REFUSAL_STATUSES`,
 * and no longer fanned out, `frontierEditor.screen`); and 125 learning and
 * source-understanding rows on 2026-09-21, answers the kernel had read to
 * `[DONE]` and dropped while the gateway waited for DeepSeek to close its body
 * (fixed in `pipeModelGatewayBody`). What was left of their harm was the
 * ceiling they held in the spend windows, which `OPEN_COST_VALUE` bounds; the
 * rows stay `uncertain`, the honest state, and leave the windows by age. This
 * counter is what makes the next burst visible while it happens rather than
 * in a query four days later.
 */
const UNCERTAIN_CODES = Object.freeze(["provider_response_incomplete", "response_usage_missing", "reservation_expired"]);
/** Seeded at zero, so the first booking shows as an increase; any code outside
 *  the known set is counted as `other`, so the label set stays closed.
 *  @type {Map<string, number>} */
const uncertainBooked = new Map([...UNCERTAIN_CODES, "other"].map((code) => [code, 0]));

/** @param {string} code @param {number} [rows] */
function countUncertain(code, rows = 1) {
  if (!(rows > 0)) return;
  const label = uncertainBooked.has(code) ? code : "other";
  uncertainBooked.set(label, (uncertainBooked.get(label) ?? 0) + rows);
}

/** How many rows this process has booked `uncertain` under `code`. @param {string} code */
export function usageUncertainCount(code) {
  return uncertainBooked.get(code) ?? 0;
}

/**
 * The counts as the operator's metric family.
 * @returns {{ name: string, help: string, type: "counter", series: Array<{ value: number, labels: Record<string, string> }> }}
 */
export function usageUncertainMetricFamily() {
  return {
    name: "open_science_usage_uncertain_total",
    help: "Model requests this process booked uncertain (sent, no provider count), by code: provider_response_incomplete (lost before the usage frame: 5xx, timeout, dropped connection), response_usage_missing (an answer without a count), reservation_expired (never closed by its call; booked by the reconciliation sweep).",
    type: "counter",
    series: [...uncertainBooked].map(([code, value]) => ({ value, labels: { code } })),
  };
}

/**
 * What one open row counts for in a spend window, once `openCostPredicate`
 * has said it counts at all.
 *
 * A reservation counts at its ceiling: the call is in flight and may yet
 * spend all of it. An `uncertain` row counts at the bounded estimate recorded
 * when it became uncertain (`estimated_cost`: the prompt as its reservation
 * priced it plus the output its caller saw arrive, never above the
 * reservation), and at its ceiling only where nothing could be counted — a
 * JSON answer lost before it arrived, a row the sweep booked after its process
 * died, a row older than the estimate.
 *
 * Why not the ceiling, as before: limits protect resources, not opinions. The
 * ceiling prices every prompt token uncached and the whole output allowance;
 * measured on production it ran about 70 times what calls settled at, so a
 * handful of lost streams could hold an account's week at its cap for spend
 * that never happened. Why not zero: the provider may well have billed the
 * call, and the input and the output it streamed are what it most likely
 * billed. The row keeps counting while it is inside the window, as a settled
 * call would, and leaves it by age.
 *
 * Spliced into SQL; a constant, never built from input.
 */
export const OPEN_COST_VALUE = "(CASE status WHEN 'uncertain' THEN coalesce(estimated_cost,reserved_cost) ELSE reserved_cost END)";

/** Cost a new call must respect on top of settled spend: a reservation counts
 *  until it expires, and an `uncertain` row counts while it is still inside the
 *  rolling window (each at `OPEN_COST_VALUE`). `uncertain` used to count
 *  forever, so one truncated provider response removed that budget from the
 *  account permanently.
 *  Written once because `reserveModel` and `assertWithinLimits` both ask this
 *  question and a divergence between them is invisible until it costs money.
 *
 *  Both fragments it splices are checked rather than trusted: an interval
 *  literal cannot be parameterized, so the only safe inputs are the frozen
 *  window members and a bound-parameter name.
 *
 *  @param {string} window one of `openCostWindows`' values
 *  @param {string} instantPlaceholder the bound parameter holding the decision
 *    instant, e.g. `"$2"` — every caller must actually bind it there
 */
export function openCostPredicate(window, instantPlaceholder) {
  if (!openCostWindowValues.has(window)) {
    throw new HttpError(500, "usage_window_invalid", "Unknown open-cost window.");
  }
  if (!placeholderPattern.test(instantPlaceholder)) {
    throw new HttpError(500, "usage_window_invalid", "Invalid open-cost instant placeholder.");
  }
  const at = `${instantPlaceholder}::timestamptz`;
  return `((status='reserved' AND reservation_expires_at > ${at})`
    + ` OR (status='uncertain' AND created_at >= ${at} - interval '${window}'))`;
}

/**
 * The four sums every spend-window question asks of a set of rows, with `$2`
 * bound to the decision instant: what settled in the last day and in the last
 * week, and what is still open (reserved, or lost and counted at its bound) in
 * each. Written once, because the account's admission check, a reservation and
 * a task's own spend (`spendOfRuns`) must answer to the same clock and the same
 * arithmetic, and a divergence between them is invisible until it costs money.
 * Spliced into SQL; a constant, never built from input.
 */
const SPEND_WINDOW_SUMS = `coalesce(sum(CASE WHEN status='settled' AND created_at >= $2::timestamptz - interval '${openCostWindows.day}' THEN actual_cost ELSE 0 END),0) AS day_settled,
        coalesce(sum(CASE WHEN status='settled' AND created_at >= $2::timestamptz - interval '${openCostWindows.week}' THEN actual_cost ELSE 0 END),0) AS week_settled,
        coalesce(sum(CASE WHEN ${openCostPredicate(openCostWindows.day, "$2")} THEN ${OPEN_COST_VALUE} ELSE 0 END),0) AS day_open,
        coalesce(sum(CASE WHEN ${openCostPredicate(openCostWindows.week, "$2")} THEN ${OPEN_COST_VALUE} ELSE 0 END),0) AS week_open`;

/**
 * The rows `SPEND_WINDOW_SUMS` can count: a settled or uncertain row counts only inside the week (the day is inside it),
 * and a reservation counts while it is open, whenever it was made. Put in the WHERE beside the account, it keeps the sums
 * from reading the account's whole history; it never changes them.
 * @param {string} instantPlaceholder
 */
const RECENT_OR_OPEN_ROWS = (instantPlaceholder) => {
  if (!placeholderPattern.test(instantPlaceholder)) throw new HttpError(500, "usage_window_invalid", "Invalid open-cost instant placeholder.");
  return `(created_at >= ${instantPlaceholder}::timestamptz - interval '${openCostWindows.week}' OR status='reserved')`;
};

/** @param {unknown} value @param {string} name @param {number} max */
function text(value, name, max = 200) {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\r\n]/.test(value)) {
    throw new HttpError(400, "usage_payload_invalid", `Invalid ${name}.`);
  }
  return value;
}

/** @param {unknown} value @param {string} name */
function money(value, name) {
  if (typeof value !== "number") throw new HttpError(400, "usage_payload_invalid", `Invalid ${name}.`);
  const number = value;
  if (!Number.isFinite(number) || number < 0 || number > 1_000_000_000) {
    throw new HttpError(400, "usage_payload_invalid", `Invalid ${name}.`);
  }
  return Math.round(number * moneyScale) / moneyScale;
}

/** @param {unknown} value @param {string} name */
function instant(value, name) {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new HttpError(400, "usage_payload_invalid", `Invalid ${name}.`);
  }
  return value.toISOString();
}

/** @param {unknown} value */
function tokenCount(value) {
  return productInteger(value, 0, Number.MAX_SAFE_INTEGER);
}

/** @param {any} row */
function record(row) {
  return row ? {
    id: row.id,
    userId: row.user_id,
    projectId: row.project_id,
    runId: row.run_id,
    purpose: row.purpose ?? "other",
    evolutionMissionId: row.evolution_mission_id ?? null,
    evolutionModule: row.evolution_module ?? null,
    operation: row.operation ?? null, taskId: row.task_id ?? null, module: row.module ?? null,
    model: row.model,
    priceVersion: row.price_version,
    currency: row.currency,
    requestFingerprint: row.request_fingerprint,
    status: row.status,
    revision: Number(row.revision),
    reservedCost: Number(row.reserved_cost),
    actualCost: row.actual_cost == null ? null : Number(row.actual_cost),
    estimatedCost: row.estimated_cost == null ? null : Number(row.estimated_cost),
    overrun: row.overrun == null ? null : Number(row.overrun),
    priced: row.priced,
    providerRequestId: row.provider_request_id,
    observedModel: row.observed_model ?? null,
    errorCode: row.error_code,
    usage: row.cache_hit_tokens == null ? null : {
      cacheHitTokens: Number(row.cache_hit_tokens),
      cacheMissTokens: Number(row.cache_miss_tokens),
      completionTokens: Number(row.output_tokens),
    },
    reservationExpiresAt: new Date(row.reservation_expires_at).toISOString(),
    createdAt: new Date(row.created_at).toISOString(),
    settledAt: row.settled_at == null ? null : new Date(row.settled_at).toISOString(),
  } : null;
}

/** Durable, concurrency-safe model request reservations and settlement. */
export class UsageLedger {
  /** @param {any} database */
  constructor(database) {
    this.database = database;
    /** Late attribution since this process started: sweeps made and calls they named a run for
     *  (`open_science_usage_late_attributed_calls_total`). */
    this.lateAttribution = { sweeps: 0, calls: 0, outside: 0 };
    /** Settlements that cost more than their reservation since this process started (INV-13). */
    this.overruns = { calls: 0, cost: 0 };
  }

  /** Public-key usage survives rotation and revocation because attribution lives on the settled request. */
  async byAgentKey(userId) {
    await migrateUsageLedger(this.database);
    const { rows } = await this.database.query(`SELECT task_id AS "keyId",
      count(*) FILTER (WHERE status='settled')::int AS "settledCalls",
      count(*) FILTER (WHERE status='uncertain')::int AS "uncertainCalls",
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0)::text AS "costCny"
      FROM evimed_usage.model_requests WHERE user_id=$1 AND module='agent-memory' GROUP BY task_id`, [userId]);
    return rows;
  }

  /** Load the durable reservation for one external admission across restarts. */
  async memoryReservation(userId, keyId, id) {
    await migrateUsageLedger(this.database);
    const { rows } = await this.database.query(`SELECT created_at, status FROM evimed_usage.model_requests
      WHERE user_id=$1 AND task_id=$2 AND id=$3 AND module='agent-memory'`, [userId, keyId, id]);
    return rows[0] ?? null;
  }

  /** The credits worker retries the gap between recording measured spend and opening its wallet settlement. */
  async unsettledMemoryCharges(limit) {
    await migrateUsageLedger(this.database);
    const { rows } = await this.database.query(`SELECT r.user_id AS "userId",r.project_id AS "projectId",r.run_id AS "runId",
      u.created_at::text AS "accountCreatedAt",r.created_at AS "startedAt",r.settled_at AS "finishedAt"
      FROM evimed_usage.model_requests r JOIN evimed_control.users u ON u.id=r.user_id
      WHERE r.module='agent-memory' AND left(r.run_id,4)='amc_' AND r.status='settled' AND r.actual_cost>0
        AND NOT EXISTS(SELECT 1 FROM evimed_credits.settlements s WHERE s.run_id=r.run_id)
      ORDER BY r.settled_at,r.id LIMIT $1`, [limit]);
    return rows;
  }

  async byOperation() {
    await migrateUsageLedger(this.database);
    const result=await this.database.query(`SELECT operation,count(*)::int AS requests,coalesce(sum(actual_cost) FILTER(WHERE status='settled'),0)::float AS cost_cny FROM evimed_usage.model_requests WHERE operation IS NOT NULL AND provider_request_id IS DISTINCT FROM 'openviking-account-allocation' GROUP BY operation`);
    return result.rows.map(row=>({operation:row.operation,requests:Number(row.requests),costCny:Number(row.cost_cny)}));
  }
  async health() {
    await migrateUsageLedger(this.database);
    // Expired reservations are reported next to the uncertain count so a
    // reconciler that stopped running is visible on /api/ready instead of
    // looking exactly like an account that simply spent nothing. Readiness runs
    // this every 30 seconds, so it reads only the rows it can count: settled and
    // released rows contribute 0 to both filters, and excluding them is what
    // lets the status-partial index answer this instead of the whole table.
    const result = await this.database.query(`SELECT
      count(*) FILTER (WHERE status='uncertain')::integer AS uncertain,
      count(*) FILTER (WHERE status='reserved' AND reservation_expires_at <= clock_timestamp())::integer AS expired_reservations
      FROM evimed_usage.model_requests WHERE status IN ('reserved','uncertain')`);
    return {
      connected: true,
      uncertain: Number(result.rows[0]?.uncertain ?? 0),
      expiredReservations: Number(result.rows[0]?.expired_reservations ?? 0),
    };
  }

  /** @param {{id:string,userId:string,projectId:string,runId?:string|null,sessionId?:string|null,operation?:string|null,taskId?:string|null,module?:string|null,purpose?:string|null,model:string,priceVersion:string,currency:string,requestFingerprint:string,estimatedCost:number,dailyLimit?:number,weeklyLimit?:number,runLimit?:number,now?:Date,ttlMs?:number,moduleLimit?:number,budgetPurpose?:string}} input */
  async reserveModel(input) {
    const now = input.now ?? new Date();
    const ttlMs = input.ttlMs ?? 30 * 60_000;
    productInteger(ttlMs, 60_000, 24 * 60 * 60_000);
    const values = {
      id: productId(input.id), userId: productId(input.userId, "user"), projectId: productId(input.projectId, "project"),
      runId: input.runId == null ? null : productId(input.runId, "run"),
      // The kernel session the call came from, kept only while the call has no
      // run: it is what lets `attributeSession` name the run afterwards.
      sessionId: input.runId == null && input.sessionId != null ? text(input.sessionId, "session", 200) : null,
      purpose: usagePurpose(input.purpose),
      operation: input.operation==null?null:text(input.operation,"operation",64), taskId: input.taskId==null?null:text(input.taskId,"task id",128), module: input.module==null?null:text(input.module,"module",64),
      model: text(input.model, "model"), priceVersion: text(input.priceVersion, "price version"), currency: text(input.currency, "currency", 12),
      requestFingerprint: text(input.requestFingerprint, "request fingerprint", 64), estimatedCost: money(input.estimatedCost, "estimated cost"),
      dailyLimit: money(input.dailyLimit ?? 0, "daily limit"), weeklyLimit: money(input.weeklyLimit ?? 0, "weekly limit"),
      runLimit: money(input.runLimit ?? 0, "run limit"),
      now: instant(now, "reservation time"), expiresAt: new Date(now.getTime() + ttlMs).toISOString(),
    };
    if (values.currency !== "CNY") throw new HttpError(400, "usage_payload_invalid", "Unsupported usage currency.");
    if (!fingerprintPattern.test(values.requestFingerprint)) throw new HttpError(400, "usage_payload_invalid", "Invalid request fingerprint.");
    await migrateUsageLedger(this.database);
    return this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${values.userId}`]);
      const existing = await client.query("SELECT *,reservation_expires_at>clock_timestamp() AS reservation_active FROM evimed_usage.model_requests WHERE id=$1 FOR UPDATE", [values.id]);
      if (existing.rowCount) {
        const same = existing.rows[0].user_id === values.userId && existing.rows[0].project_id === values.projectId
          && existing.rows[0].model === values.model && existing.rows[0].request_fingerprint === values.requestFingerprint
          && existing.rows[0].run_id === values.runId
          && existing.rows[0].purpose === values.purpose
          && (existing.rows[0].operation??null) === values.operation && (existing.rows[0].task_id??null) === values.taskId && (existing.rows[0].module??null) === values.module
          && existing.rows[0].price_version === values.priceVersion && existing.rows[0].currency === values.currency
          && Number(existing.rows[0].reserved_cost) === values.estimatedCost
          && existing.rows[0].status === "reserved"
          && new Date(existing.rows[0].reservation_expires_at).toISOString() === values.expiresAt
          && existing.rows[0].reservation_active === true;
        if (!same) throw new HttpError(409, "usage_reservation_conflict", "The request id already names another reservation.");
        return record(existing.rows[0]);
      }
      if(Number(input.moduleLimit)>0) {
        const budgetPurpose=usagePurpose(input.budgetPurpose??input.purpose);
        const budgetUser = budgetPurpose === "learning" ? values.userId : null;
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))",[`evimed-usage:module:${budgetPurpose}:${budgetUser??'all'}`]);
        const budget=await client.query(`SELECT coalesce(sum(CASE WHEN status='settled' THEN actual_cost WHEN ${openCostPredicate(openCostWindows.day,"$2")} THEN ${OPEN_COST_VALUE} ELSE 0 END),0) AS committed FROM evimed_usage.model_requests WHERE purpose=$1 AND ($3::text IS NULL OR user_id=$3) AND created_at >= $2::timestamptz - interval '${openCostWindows.day}'`,[budgetPurpose,values.now,budgetUser]);
        if(Number(budget.rows[0]?.committed??0)+values.estimatedCost>Number(input.moduleLimit))throw new HttpError(402,'usage_module_budget_exceeded','The module daily budget is exhausted.');
      }
      // The account's windows and the run's own total are read only when a limit applies to this call. An account with no
      // limit (the production default) and a module-budgeted call outside a run paid for a sum nobody read, taken under the
      // account's lock: 6.2 s per call on an account holding 1.6 M rows, one call after another (measured 2026-12-10).
      const windowsApply = values.dailyLimit > 0 || values.weeklyLimit > 0 || (values.runLimit > 0 && values.runId != null);
      if (windowsApply) {
        // Every arm of the sums needs a row inside the week, an open reservation or this run's id, so the scan is held to
        // those rows (RECENT_OR_OPEN_ROWS): the sums are unchanged and the account's history is not read.
        const totals = await client.query(`SELECT
          ${SPEND_WINDOW_SUMS},
          coalesce(sum(CASE WHEN run_id=$3 AND status='settled' THEN actual_cost
            WHEN run_id=$3 AND ${openCostPredicate(openCostWindows.week, "$2")} THEN ${OPEN_COST_VALUE} ELSE 0 END),0) AS run_committed
          FROM evimed_usage.model_requests WHERE user_id=$1 AND
          (CASE WHEN $5::boolean THEN purpose='evolution' ELSE purpose <> ALL($4::text[]) END)
          AND (${RECENT_OR_OPEN_ROWS("$2")} OR run_id=$3)`,
        [values.userId, values.now, values.runId, [...UNCAPPED_USAGE_PURPOSES], values.purpose === "evolution"]);
        const day = Number(totals.rows[0].day_settled) + Number(totals.rows[0].day_open);
        const week = Number(totals.rows[0].week_settled) + Number(totals.rows[0].week_open);
        const overDay = values.dailyLimit > 0 && day + values.estimatedCost > values.dailyLimit;
        const overWeek = values.weeklyLimit > 0 && week + values.estimatedCost > values.weeklyLimit;
        const runCommitted = Number(totals.rows[0].run_committed);
        const overRun = values.runLimit > 0 && values.runId != null && runCommitted + values.estimatedCost > values.runLimit;
        if (overRun || overDay || overWeek) {
          throw new HttpError(402, "usage_budget_exceeded", "This request exceeds the account spending limit.", {
            window: overRun ? "run" : overDay ? "day" : "week",
            limit: overRun ? values.runLimit : overDay ? values.dailyLimit : values.weeklyLimit,
            committed: overRun ? runCommitted : overDay ? day : week,
            requested: values.estimatedCost, currency: values.currency,
          });
        }
      }
      const inserted = await client.query(`INSERT INTO evimed_usage.model_requests
        (id,user_id,project_id,run_id,model,price_version,currency,request_fingerprint,status,reserved_cost,reservation_expires_at,created_at,purpose,session_id,operation,task_id,module)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'reserved',$9,$10,$11,$12,$13,$14,$15,$16) RETURNING *`,
      [values.id, values.userId, values.projectId, values.runId, values.model, values.priceVersion, values.currency,
        values.requestFingerprint, values.estimatedCost, values.expiresAt, values.now, values.purpose, values.sessionId,
        values.operation, values.taskId, values.module]);
      return record(inserted.rows[0]);
    });
  }

  /**
   * Name the run of the calls a conversation made before its run was known.
   *
   * A conversation typed into the kernel's own window has no run until the
   * control plane adopts its turn, and a subagent's session is unknown until
   * the progress tracker hears of it, so their first calls were booked with no
   * run: a native run's cost read below the ledger's sum for the same session
   * and window. This fills the run on exactly those rows — same account, same
   * project, same kernel session, no run yet, since the run began — and changes
   * nothing else about them: never an amount, never a call that already has a
   * run, never one of another session. A call that belongs to no run (memory
   * extraction, a control-plane call) carries no session and is never touched.
   * Serialized with reservations by the account's usage lock.
   *
   * `until` (exclusive) is where the run stopped being the session's active run (`lateAttributionWindow`, C-04): a call booked after
   * it is another run's or, if the run had ended and nothing followed, nobody's, and it is left unattributed. With `ended`, those
   * calls are counted (`lateAttribution.outside`): spend of a turn whose run was already over.
   * @param {{userId:string,projectId:string,sessionId:string,runId:string,since:Date,until?:Date|null,ended?:boolean}} input
   * @returns {Promise<number>} how many calls were attributed
   */
  async attributeSession(input) {
    const values = {
      userId: productId(input.userId, "user"), projectId: productId(input.projectId, "project"),
      sessionId: text(input.sessionId, "session", 200), runId: productId(input.runId, "run"),
      since: instant(input.since, "attribution start"),
      until: input.until == null ? null : instant(input.until, "attribution end"),
    };
    await migrateUsageLedger(this.database);
    const { attributed, outside } = await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${values.userId}`]);
      const result = await client.query(`UPDATE evimed_usage.model_requests SET run_id=$4
        WHERE user_id=$1 AND project_id=$2 AND session_id=$3 AND run_id IS NULL AND purpose='kernel' AND created_at >= $5::timestamptz
          AND ($6::timestamptz IS NULL OR created_at < $6::timestamptz)`,
      [values.userId, values.projectId, values.sessionId, values.runId, values.since, values.until]);
      let left = 0;
      if (input.ended === true && values.until !== null) {
        const after = await client.query(`SELECT count(*)::integer AS n FROM evimed_usage.model_requests
          WHERE user_id=$1 AND project_id=$2 AND session_id=$3 AND run_id IS NULL AND purpose='kernel' AND created_at >= $4::timestamptz`,
        [values.userId, values.projectId, values.sessionId, values.until]);
        left = Number(after.rows[0]?.n ?? 0);
      }
      return { attributed: result.rowCount ?? 0, outside: left };
    });
    this.lateAttribution.sweeps += 1;
    this.lateAttribution.calls += attributed;
    this.lateAttribution.outside += outside;
    return attributed;
  }

  /** @param {string} id @param {{usage:{cacheHitTokens:number,cacheMissTokens:number,completionTokens:number},actualCost:number,priced:boolean,providerRequestId?:string|null,observedModel?:string|null}} input */
  async settleModel(userId, id, input) {
    const usage = {
      cacheHitTokens: tokenCount(input.usage?.cacheHitTokens),
      cacheMissTokens: tokenCount(input.usage?.cacheMissTokens),
      completionTokens: tokenCount(input.usage?.completionTokens),
    };
    const actualCost = money(input.actualCost, "actual cost");
    if (typeof input.priced !== "boolean") throw new HttpError(400, "usage_payload_invalid", "Invalid price status.");
    const providerRequestId = input.providerRequestId == null ? null : text(input.providerRequestId, "provider request id", 512);
    const observedModel = input.observedModel == null ? null : text(input.observedModel, 'observed model', 160);
    await migrateUsageLedger(this.database);
    return this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${productId(userId, "user")}`]);
      const current = await this.#locked(client, userId, id);
      if (current.status === "settled") {
        const same = Number(current.actual_cost) === actualCost && current.priced === input.priced
          && Number(current.cache_hit_tokens) === usage.cacheHitTokens && Number(current.cache_miss_tokens) === usage.cacheMissTokens
          && Number(current.output_tokens) === usage.completionTokens && current.provider_request_id === providerRequestId
          && (current.observed_model ?? null) === observedModel;
        if (same) return record(current);
        throw new HttpError(409, "usage_settlement_conflict", "The request already has another settlement.");
      }
      if (!['reserved', 'uncertain'].includes(current.status)) throw new HttpError(409, "usage_settlement_conflict", "The request is no longer settleable.");
      const result = await client.query(`UPDATE evimed_usage.model_requests SET status='settled',revision=revision+1,
        actual_cost=$2,priced=$3,cache_hit_tokens=$4,cache_miss_tokens=$5,output_tokens=$6,provider_request_id=$7,observed_model=$8,
        overrun=GREATEST(0,$2::numeric-reserved_cost),error_code=NULL,settled_at=clock_timestamp() WHERE id=$1 RETURNING *`,
      [current.id, actualCost, input.priced, usage.cacheHitTokens, usage.cacheMissTokens, usage.completionTokens, providerRequestId, observedModel]);
      // The reservation is a ceiling only if a settlement above it says so (INV-13): counted for the metric, written on the row.
      const excess = Number(result.rows[0]?.overrun ?? 0);
      if (excess > 0) { this.overruns.calls += 1; this.overruns.cost += excess; }
      return record(result.rows[0]);
    });
  }

  /**
   * A model spend that already happened elsewhere, recorded settled in one
   * step: a specialist engine's job, which called the provider itself and
   * reports its totals when it finishes (purpose `engine`).
   *
   * No reservation and no cap check, on purpose. The money is spent; refusing
   * the record would not un-spend it, only make the ledger wrong. An `engine`
   * row is not counted by later cap checks either (`UNCAPPED_USAGE_PURPOSES`);
   * every summary and report includes it. Idempotent on `id` for the same
   * fingerprint, so a report retried after a lost answer lands once; a
   * different report under the same id is a conflict.
   * @param {{id:string,userId:string,projectId:string,runId?:string|null,purpose?:string|null,operation?:string|null,taskId?:string|null,module?:string|null,model:string,priceVersion:string,currency:string,requestFingerprint:string,usage:{cacheHitTokens:number,cacheMissTokens:number,completionTokens:number},actualCost:number,priced:boolean,providerRequestId?:string|null,now?:Date}} input
   */
  async recordSettled(input) {
    const values = {
      id: productId(input.id), userId: productId(input.userId, "user"), projectId: productId(input.projectId, "project"),
      runId: input.runId == null ? null : productId(input.runId, "run"),
      purpose: usagePurpose(input.purpose),
      operation: input.operation==null?null:text(input.operation,"operation",64), taskId: input.taskId==null?null:text(input.taskId,"task id",128), module: input.module==null?null:text(input.module,"module",64),
      model: text(input.model, "model"), priceVersion: text(input.priceVersion, "price version"), currency: text(input.currency, "currency", 12),
      requestFingerprint: text(input.requestFingerprint, "request fingerprint", 64),
      actualCost: money(input.actualCost, "actual cost"),
      cacheHitTokens: tokenCount(input.usage?.cacheHitTokens),
      cacheMissTokens: tokenCount(input.usage?.cacheMissTokens),
      completionTokens: tokenCount(input.usage?.completionTokens),
      providerRequestId: input.providerRequestId == null ? null : text(input.providerRequestId, "provider request id", 512),
      now: instant(input.now ?? new Date(), "usage time"),
    };
    if (values.currency !== "CNY") throw new HttpError(400, "usage_payload_invalid", "Unsupported usage currency.");
    if (!fingerprintPattern.test(values.requestFingerprint)) throw new HttpError(400, "usage_payload_invalid", "Invalid request fingerprint.");
    if (typeof input.priced !== "boolean") throw new HttpError(400, "usage_payload_invalid", "Invalid price status.");
    await migrateUsageLedger(this.database);
    return this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${values.userId}`]);
      const existing = await client.query("SELECT * FROM evimed_usage.model_requests WHERE id=$1 FOR UPDATE", [values.id]);
      if (existing.rowCount) {
        const row = existing.rows[0];
        if (row.user_id === values.userId && row.status === "settled" && row.request_fingerprint === values.requestFingerprint) return record(row);
        throw new HttpError(409, "usage_settlement_conflict", "The request id already names another settlement.");
      }
      // Nothing was reserved, so the reservation columns say so: the reserved
      // cost is the settled one and the reservation expired as it was made.
      const inserted = await client.query(`INSERT INTO evimed_usage.model_requests
        (id,user_id,project_id,run_id,model,price_version,currency,request_fingerprint,status,reserved_cost,actual_cost,priced,
          cache_hit_tokens,cache_miss_tokens,output_tokens,provider_request_id,reservation_expires_at,created_at,settled_at,purpose,operation,task_id,module)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'settled',$9,$9,$10,$11,$12,$13,$14,$15,$15,clock_timestamp(),$16,$17,$18,$19) RETURNING *`,
      [values.id, values.userId, values.projectId, values.runId, values.model, values.priceVersion, values.currency,
        values.requestFingerprint, values.actualCost, input.priced, values.cacheHitTokens, values.cacheMissTokens,
        values.completionTokens, values.providerRequestId, values.now, values.purpose,
        values.operation, values.taskId, values.module]);
      return record(inserted.rows[0]);
    });
  }

  /** @param {string} userId @param {string} id @param {string} errorCode */
  async release(userId, id, errorCode) { return this.#terminal(userId, id, "released", errorCode, null, null); }

  /**
   * @param {string} userId @param {string} id @param {string} errorCode
   * @param {{providerRequestId?:string|null,estimatedCost?:number|null}} options
   *   `estimatedCost` is the caller's bound on what the call may have cost (the
   *   prompt as reserved plus the output it saw arrive); stored no higher than
   *   the reservation, and what the row then counts for in the spend windows
   *   (`OPEN_COST_VALUE`). Null when the caller saw nothing it could count.
   */
  async markUncertain(userId, id, errorCode, { providerRequestId = null, estimatedCost = null } = {}) {
    return this.#terminal(userId, id, "uncertain", errorCode, providerRequestId, estimatedCost);
  }

  async #terminal(userId, id, status, errorCode, providerRequestId, estimatedCost) {
    const code = text(errorCode, "error code", 120);
    const provider = providerRequestId == null ? null : text(providerRequestId, "provider request id", 512);
    const estimate = status !== "uncertain" || estimatedCost == null ? null : money(estimatedCost, "estimated cost");
    await migrateUsageLedger(this.database);
    let booked = false;
    const row = await this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${productId(userId, "user")}`]);
      const current = await this.#locked(client, userId, id);
      if (current.status === status && current.error_code === code && current.provider_request_id === provider) return record(current);
      // `reservation_expired` is the sweep's placeholder cause, not a verdict:
      // it means "the settle call never arrived", so a late call that finally
      // names the real reason must be allowed to replace it. The money state
      // the sweep already reported is kept — only the diagnosis is written,
      // because the sweep decided `uncertain` for a reason that has not changed.
      const sweptPlaceholder = current.status === "uncertain" && current.error_code === "reservation_expired";
      if (current.status !== "reserved" && !sweptPlaceholder) {
        throw new HttpError(409, "usage_settlement_conflict", "The request already reached another state.");
      }
      // The estimate is clamped here, in the row's own terms, because the
      // reservation is the one number both sides agree bounds the call.
      const result = await client.query(`UPDATE evimed_usage.model_requests SET status=$2,revision=revision+1,
        error_code=$3,provider_request_id=$4,
        estimated_cost=CASE WHEN $5::numeric IS NULL THEN estimated_cost ELSE LEAST(reserved_cost,$5::numeric) END,
        settled_at=clock_timestamp() WHERE id=$1 RETURNING *`,
      [current.id, sweptPlaceholder ? current.status : status, code, provider, estimate]);
      booked = status === "uncertain" && current.status === "reserved";
      return record(result.rows[0]);
    });
    if (booked) countUncertain(code);
    return row;
  }

  /** Move reservations whose settlement never arrived out of `reserved`.
   *
   *  A reservation whose settle call failed stays `reserved` forever: once its
   *  expiry passes the budget predicate stops counting it, so the row is
   *  stranded with no transition and no audit line. It becomes `uncertain`, not
   *  `released`, because the provider may already have charged for the call —
   *  `uncertain` is the honest state and is the one `health()` surfaces.
   *
   *  The database's `clock_timestamp()` is the authoritative clock here, the
   *  same one `health()`'s `expiredReservations` counts against. Binding the
   *  Node process instant instead would let the metric that exists to reveal a
   *  stuck sweeper disagree with the sweeper itself. `now` overrides it for
   *  tests only and is null in production.
   *
   *  @param {{now?:Date|null,limit?:number}} options
   *  @returns {Promise<{reconciled:number,remaining:number,failedAccounts:number}>}
   *    rows transitioned by this batch, rows still expired after it (a non-zero
   *    remainder is the signal to run again, not an error), and accounts whose
   *    own transaction failed and were skipped.
   */
  async reconcileExpiredReservations({ now = null, limit = 200 } = {}) {
    const at = now == null ? null : instant(now, "reconciliation time");
    const batch = productInteger(limit, 1, 1_000);
    await migrateUsageLedger(this.database);
    const candidates = await this.database.query(`SELECT user_id,id FROM evimed_usage.model_requests
      WHERE status='reserved' AND reservation_expires_at <= coalesce($1::timestamptz,clock_timestamp())
      ORDER BY reservation_expires_at,id LIMIT $2`, [at, batch]);
    /** @type {Map<string,string[]>} */
    const byAccount = new Map();
    for (const row of candidates.rows) {
      const ids = byAccount.get(row.user_id) ?? [];
      ids.push(row.id);
      byAccount.set(row.user_id, ids);
    }
    let reconciled = 0;
    let failedAccounts = 0;
    for (const [userId, ids] of byAccount) {
      try {
        const updated = await this.database.transaction(async (client) => {
          // Bounded, because candidates always arrive in the same order: an
          // account holding its advisory lock indefinitely would otherwise stall
          // this batch and every batch after it at the same head of the queue.
          await client.query("SET LOCAL lock_timeout = '5s'");
          // The same per-account advisory lock every other mutation takes, so a
          // sweep can never interleave with the settlement it is giving up on.
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${productId(userId, "user")}`]);
          return client.query(`UPDATE evimed_usage.model_requests SET status='uncertain',revision=revision+1,
            error_code='reservation_expired',settled_at=clock_timestamp()
            WHERE user_id=$1 AND id=ANY($2::text[]) AND status='reserved'
              AND reservation_expires_at <= coalesce($3::timestamptz,clock_timestamp())
            RETURNING id`, [userId, ids, at]);
        });
        reconciled += updated.rowCount ?? updated.rows.length;
      } catch {
        // One account's deadlock, lock wait or dropped connection must not end
        // the batch: the next account's expired rows are independent, and an
        // abort here would strand them behind the same failing account on every
        // later run. Counted and returned so a persistent failure is visible.
        failedAccounts += 1;
      }
    }
    countUncertain("reservation_expired", reconciled);
    const rest = await this.database.query(`SELECT count(*)::integer AS remaining FROM evimed_usage.model_requests
      WHERE status='reserved' AND reservation_expires_at <= coalesce($1::timestamptz,clock_timestamp())`, [at]);
    return { reconciled, remaining: Number(rest.rows[0]?.remaining ?? 0), failedAccounts };
  }

  /**
   * `purposes`, when given, narrows the summary to those purposes — how a
   * caller separates the platform's own background calls from the rest.
   * @param {string} userId @param {{since?:Date, purposes?: readonly string[] | null}} options */
  async summary(userId, { since = new Date(0), purposes = null } = {}) {
    const at = instant(since, "summary start");
    const only = purposes == null ? null : [...purposes].map((purpose) => {
      if (!isUsagePurpose(purpose)) throw new HttpError(400, "usage_payload_invalid", "Invalid usage purpose.");
      return purpose;
    });
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`WITH filtered AS MATERIALIZED (
        SELECT * FROM evimed_usage.model_requests WHERE user_id=$1 AND created_at >= $2
          AND ($3::text[] IS NULL OR purpose = ANY($3::text[]))
      ), models AS (
        SELECT model,count(*)::integer AS calls,coalesce(sum(actual_cost),0) AS cost
        FROM filtered WHERE status='settled' GROUP BY model
      ) SELECT
      count(*)::integer AS total_calls,
      count(*) FILTER (WHERE status='reserved')::integer AS reserved_calls,
      count(*) FILTER (WHERE status='settled')::integer AS settled_calls,
      count(*) FILTER (WHERE status='released')::integer AS released_calls,
      count(*) FILTER (WHERE status='uncertain')::integer AS uncertain_calls,
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0) AS actual_cost,
      coalesce(sum(reserved_cost) FILTER (WHERE status IN ('reserved','uncertain')),0) AS reserved_cost,
      coalesce(sum(coalesce(estimated_cost,reserved_cost)) FILTER (WHERE status='uncertain'),0) AS uncertain_cost,
      coalesce(sum(cache_hit_tokens) FILTER (WHERE status='settled'),0) AS cache_hit_tokens,
      coalesce(sum(cache_miss_tokens) FILTER (WHERE status='settled'),0) AS cache_miss_tokens,
      coalesce(sum(output_tokens) FILTER (WHERE status='settled'),0) AS output_tokens,
      count(*) FILTER (WHERE status='settled' AND priced=false)::integer AS unpriced_calls,
      coalesce((SELECT jsonb_agg(jsonb_build_object('model',model,'calls',calls,'cost',cost)
        ORDER BY cost DESC,model) FROM models),'[]'::jsonb) AS by_model,
      coalesce(array_agg(DISTINCT price_version) FILTER (WHERE price_version IS NOT NULL),ARRAY[]::text[]) AS price_versions
      FROM filtered`, [productId(userId, "user"), at, only]);
    const row = result.rows[0];
    return {
      since: at, totalCalls: row.total_calls, reservedCalls: row.reserved_calls, settledCalls: row.settled_calls,
      releasedCalls: row.released_calls, uncertainCalls: row.uncertain_calls,
      actualCost: Number(row.actual_cost), reservedCost: Number(row.reserved_cost),
      // What the uncertain calls alone are counted at where the account's
      // limits count them: their bounded estimates, or their reserved ceilings
      // where nothing could be counted (`OPEN_COST_VALUE`), since the provider
      // never reported what they used.
      uncertainCost: Number(row.uncertain_cost), currency: "CNY",
      cacheHitTokens: Number(row.cache_hit_tokens), cacheMissTokens: Number(row.cache_miss_tokens),
      completionTokens: Number(row.output_tokens), unpricedCalls: row.unpriced_calls,
      byModel: row.by_model.map((item) => ({ model: item.model, calls: item.calls, cost: Number(item.cost) })),
      priceVersions: row.price_versions,
    };
  }

  async summaryRun(userId, runId) {
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT count(*)::integer AS calls,
      count(*) FILTER (WHERE status='settled')::integer AS settled_calls,
      count(*) FILTER (WHERE status='reserved')::integer AS reserved_calls,
      count(*) FILTER (WHERE status='settled' AND (cache_hit_tokens IS NULL OR cache_miss_tokens IS NULL
        OR output_tokens IS NULL OR actual_cost IS NULL))::integer AS incomplete_usage_calls,
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0) AS actual_cost,
      -- Lifetime by design, not the windowed budget predicate reserveModel uses:
      -- a finished run's receipt must not change as its rows age out of a
      -- rolling window. This reports open cost, never charged cost.
      coalesce(sum(reserved_cost) FILTER (WHERE status IN ('reserved','uncertain')),0) AS open_cost,
      count(*) FILTER (WHERE status='uncertain')::integer AS uncertain,
      coalesce(sum(cache_hit_tokens + cache_miss_tokens) FILTER (WHERE status='settled'),0) AS input_tokens,
      coalesce(sum(output_tokens) FILTER (WHERE status='settled'),0) AS output_tokens,
      coalesce(array_agg(DISTINCT model) FILTER (WHERE status='settled'),ARRAY[]::text[]) AS models
      FROM evimed_usage.model_requests WHERE user_id=$1 AND run_id=$2`,
    [productId(userId, "user"), productId(runId, "run")]);
    const row = result.rows[0];
    return { calls: row.calls, settledCalls: row.settled_calls, reservedCalls: row.reserved_calls,
      incompleteUsageCalls: row.incomplete_usage_calls,
      actualCost: Number(row.actual_cost), openCost: Number(row.open_cost), uncertain: row.uncertain,
      currency: "CNY", inputTokens: Number(row.input_tokens), outputTokens: Number(row.output_tokens),
      // This ledger is settled by the existing DeepSeek gateway. Report the
      // actually billed model only when the run has one unambiguous identity.
      providerId: "deepseek", modelId: row.models.length === 1 ? row.models[0] : null,
    };
  }

  /**
   * What each of several runs has used, in one query (C3 `usage`): requests
   * made, prompt tokens (and how many of them were served from the provider's
   * cache), output tokens, and the settled cost. For a run list, which would
   * otherwise ask once per row. A run with no attributed request is absent.
   * @param {string} userId @param {readonly string[]} runIds
   * @returns {Promise<Map<string, { requests: number, inputTokens: number, cachedInputTokens: number, outputTokens: number, costCny: number, firstRequestAt: string | null }>>}
   */
  async summaryRuns(userId, runIds) {
    const ids = [...new Set((runIds ?? []).filter((id) => typeof id === "string" && id))].slice(0, 500).map((id) => productId(id, "run"));
    const summaries = new Map();
    if (ids.length === 0) return summaries;
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT run_id, count(*)::integer AS requests,
      coalesce(sum(cache_hit_tokens + cache_miss_tokens) FILTER (WHERE status='settled'),0) AS input_tokens,
      coalesce(sum(cache_hit_tokens) FILTER (WHERE status='settled'),0) AS cached_input_tokens,
      coalesce(sum(output_tokens) FILTER (WHERE status='settled'),0) AS output_tokens,
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0) AS cost,
      min(created_at) AS first_at
      FROM evimed_usage.model_requests WHERE user_id=$1 AND run_id = ANY($2::text[]) GROUP BY run_id`,
    [productId(userId, "user"), ids]);
    for (const row of result.rows) {
      summaries.set(row.run_id, {
        requests: Number(row.requests), inputTokens: Number(row.input_tokens), cachedInputTokens: Number(row.cached_input_tokens),
        outputTokens: Number(row.output_tokens), costCny: Number(row.cost),
        firstRequestAt: row.first_at ? new Date(row.first_at).toISOString() : null,
      });
    }
    return summaries;
  }

  /**
   * What each run of one account cost since `since`, in one query: the
   * settings page's usage 明细 (2026-09-23 plan §5.9), one row per research
   * run — date, conversation, cost. A group per attributed `run_id`, counting
   * settled calls and their money and tokens, and one group (`runId: null`)
   * for spend no run is attributed to, placed first so the bound never drops
   * it. The caller resolves a run id to its conversation.
   * @param {string} userId @param {{ since?: Date, limit?: number }} [options]
   * @returns {Promise<Array<{ runId: string | null, calls: number, cost: number, inputTokens: number, outputTokens: number, firstAt: string | null }>>}
   */
  async runsSince(userId, { since = new Date(0), limit = 500 } = {}) {
    const at = instant(since, "summary start");
    const bound = Math.max(1, Math.min(1_000, Math.floor(Number(limit) || 500)));
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT run_id,
      count(*) FILTER (WHERE status='settled')::integer AS calls,
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0) AS cost,
      coalesce(sum(cache_hit_tokens + cache_miss_tokens) FILTER (WHERE status='settled'),0) AS input_tokens,
      coalesce(sum(output_tokens) FILTER (WHERE status='settled'),0) AS output_tokens,
      min(created_at) AS first_at
      FROM evimed_usage.model_requests WHERE user_id=$1 AND created_at >= $2::timestamptz
      GROUP BY run_id ORDER BY (run_id IS NOT NULL), min(created_at) DESC LIMIT $3`,
    [productId(userId, "user"), at, bound]);
    return result.rows.map((row) => ({
      runId: row.run_id ?? null,
      calls: Number(row.calls),
      cost: Number(row.cost),
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      firstAt: row.first_at ? new Date(row.first_at).toISOString() : null,
    }));
  }

  /**
   * What each purpose cost across every account since `since` — the operator's
   * cost report (X1): requests made, and the settled tokens and money.
   *
   * Every purpose in the vocabulary gets a row, zero or not, so a purpose that
   * disappears from the report is a caller that stopped calling, never a query
   * that lost a group. `requests` counts every row, settled or not, because a
   * released or uncertain call is still a call someone made; tokens and cost
   * are the provider's settled counts only.
   * @param {{ since: Date }} options
   * @returns {Promise<Array<{ purpose: string, requests: number, cacheHitTokens: number, cacheMissTokens: number, outputTokens: number, costCny: number }>>}
   */
  async usageByPurpose({ since }) {
    const at = instant(since, "report start");
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT purpose, count(*)::integer AS requests,
      coalesce(sum(cache_hit_tokens) FILTER (WHERE status='settled'),0) AS cache_hit_tokens,
      coalesce(sum(cache_miss_tokens) FILTER (WHERE status='settled'),0) AS cache_miss_tokens,
      coalesce(sum(output_tokens) FILTER (WHERE status='settled'),0) AS output_tokens,
      coalesce(sum(actual_cost) FILTER (WHERE status='settled'),0) AS cost
      FROM evimed_usage.model_requests WHERE created_at >= $1::timestamptz AND provider_request_id IS DISTINCT FROM 'openviking-account-allocation' GROUP BY purpose`, [at]);
    const rows = new Map(result.rows.map((row) => [row.purpose, row]));
    return USAGE_PURPOSES.map((purpose) => {
      const row = rows.get(purpose);
      return {
        purpose,
        requests: Number(row?.requests ?? 0),
        cacheHitTokens: Number(row?.cache_hit_tokens ?? 0),
        cacheMissTokens: Number(row?.cache_miss_tokens ?? 0),
        outputTokens: Number(row?.output_tokens ?? 0),
        costCny: Number(row?.cost ?? 0),
      };
    });
  }

  /**
   * What one purpose has cost one project since `since`: settled cost, plus what is still reserved or uncertain
   * at the bound its client recorded — the rule the account caps use (`OPEN_COST_VALUE`), so a burst of lost
   * calls priced at the reservation ceiling cannot spend a day's budget on money nobody was charged. The sum a
   * module's own daily budget gates on (`evidenceBudget.mjs`, the frontier pipeline's `budget()`).
   * `until`, when given, closes the window (exclusive): a day's budget read at an injected instant — a test's, a replay's —
   * must not count rows written after that day. Absent, the window is open-ended, as the frontier pipeline's is.
   * `runIdPrefix` narrows the sum to the calls whose run id starts with it (the evidence challenges' judgements are booked under
   * `evch_…` scopes, which is how their day is told from the programme's own).
   * @param {{ userId: string, projectId: string, purpose: string, since: Date, until?: Date | null, runIdPrefix?: string | null }} input
   * @returns {Promise<number>} CNY, to 4 decimals
   */
  async purposeSpend({ userId, projectId, purpose, since, until = null, runIdPrefix = null }) {
    if (!isUsagePurpose(purpose)) throw new HttpError(400, "usage_payload_invalid", "Invalid usage purpose.");
    const at = instant(since, "spend window start");
    const end = until == null ? null : instant(until, "spend window end");
    await migrateUsageLedger(this.database);
    // Read through to_jsonb so a database whose usage migration has not yet added `estimated_cost` still answers,
    // at the reservation.
    const result = await this.database.query(`SELECT coalesce(sum(CASE
        WHEN m.status='settled' THEN coalesce(m.actual_cost, 0)
        WHEN m.status='reserved' THEN m.reserved_cost
        WHEN m.status='uncertain' THEN LEAST(m.reserved_cost, coalesce((to_jsonb(m)->>'estimated_cost')::numeric, m.reserved_cost))
        ELSE 0 END), 0) AS spent
      FROM evimed_usage.model_requests m
      WHERE m.user_id=$1 AND m.project_id=$2 AND m.purpose=$3 AND m.created_at >= $4::timestamptz
        AND ($5::timestamptz IS NULL OR m.created_at < $5::timestamptz)
        AND ($6::text IS NULL OR left(coalesce(m.run_id, ''), length($6::text)) = $6::text)`,
    [productId(userId, "user"), productId(projectId, "project"), purpose, at, end, runIdPrefix]);
    return Math.round(Number(result.rows[0]?.spent ?? 0) * 10_000) / 10_000;
  }

  /** Refuse a new interactive entry point that is already at its configured limit. */
  async assertWithinLimits(userId, { dailyLimit = 0, weeklyLimit = 0, purposes = null, now = new Date() } = {}) {
    const user = productId(userId, "user");
    const dayLimit = money(dailyLimit, "daily limit");
    const weekLimit = money(weeklyLimit, "weekly limit");
    if (dayLimit <= 0 && weekLimit <= 0) return { allowed: true };
    // A cap that belongs to one kind of work counts that work only. The
    // learning caps used to be compared with everything the account spent, so
    // a researcher's own research spent the learning budget (2026-09-20).
    const only = purposes == null ? null : [...purposes].map((purpose) => {
      if (!isUsagePurpose(purpose)) throw new HttpError(400, "usage_payload_invalid", "Invalid usage purpose.");
      return purpose;
    });
    const at = instant(now, "admission time");
    await migrateUsageLedger(this.database);
    return this.database.transaction(async (client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`evimed-usage:${user}`]);
      // The named purposes are counted exactly, even a purpose the account's caps leave out:
      // a cap that belongs to one kind of work (the module's own daily budget) is the only
      // place that work is counted, as `reserveModel` does for `evolution`. Excluding the
      // uncapped set first emptied the set for such a purpose, so its check could never
      // refuse (2026-10-05 review, S7/F9).
      const result = await client.query(`SELECT
        ${SPEND_WINDOW_SUMS}
        FROM evimed_usage.model_requests WHERE user_id=$1 AND
          (CASE WHEN $4::text[] IS NULL THEN purpose <> ALL($3::text[]) ELSE purpose = ANY($4::text[]) END)
          AND ${RECENT_OR_OPEN_ROWS("$2")}`,
      [user, at, [...UNCAPPED_USAGE_PURPOSES], only]);
      const day = Number(result.rows[0].day_settled) + Number(result.rows[0].day_open);
      const week = Number(result.rows[0].week_settled) + Number(result.rows[0].week_open);
      const exceeded = dayLimit > 0 && day >= dayLimit ? { window: "day", limit: dayLimit, committed: day }
        : weekLimit > 0 && week >= weekLimit ? { window: "week", limit: weekLimit, committed: week } : null;
      if (exceeded) throw new HttpError(402, "usage_budget_exceeded", "This account reached its spending limit.", { ...exceeded, currency: "CNY" });
      return { allowed: true };
    });
  }

  /**
   * What a set of runs has spent in the rolling day and week, counted exactly as
   * the account's own windows count (`SPEND_WINDOW_SUMS`: settled calls at what
   * they cost, open ones at `OPEN_COST_VALUE`, and the purposes the caps leave
   * out left out here too). The question a task's own caps ask: a scheduled
   * agenda's ¥3 a day is compared with what its own episodes spent — their
   * planner decisions, their runs and their verifications are all booked under
   * the episode's id or its verifications' — never with everything the account
   * spent, which is what an account cap is for (`assertWithinLimits`).
   *
   * A read, not an admission: no lock, nothing reserved. Zero runs spent zero.
   * @param {string} userId @param {{ runIds: readonly string[], now?: Date }} options
   * @returns {Promise<{ day: number, week: number }>}
   */
  async spendOfRuns(userId, { runIds, now = new Date() }) {
    const user = productId(userId, "user");
    const ids = [...new Set(runIds)].map((id) => productId(id, "run"));
    if (ids.length === 0) return { day: 0, week: 0 };
    const at = instant(now, "spend window time");
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT
      ${SPEND_WINDOW_SUMS}
      FROM evimed_usage.model_requests WHERE user_id=$1 AND purpose <> ALL($3::text[]) AND run_id = ANY($4::text[])`,
    [user, at, [...UNCAPPED_USAGE_PURPOSES], ids]);
    const row = result.rows[0];
    return { day: Number(row.day_settled) + Number(row.day_open), week: Number(row.week_settled) + Number(row.week_open) };
  }

  /**
   * When the spend `spendOfRuns` counts was made, one entry per minute, oldest
   * first, over the last week: what a refusal needs to say when its window frees.
   * Minute buckets keep the answer small for a run that made hundreds of calls;
   * `at` is the start of the minute, so a caller adding the window to it errs
   * early by under a minute, which is the direction it must add a minute for.
   * Only read when something was refused.
   * @param {string} userId @param {{ runIds: readonly string[], now?: Date }} options
   * @returns {Promise<Array<{ at: string, cost: number }>>}
   */
  async spendTimelineOfRuns(userId, { runIds, now = new Date() }) {
    const user = productId(userId, "user");
    const ids = [...new Set(runIds)].map((id) => productId(id, "run"));
    if (ids.length === 0) return [];
    const at = instant(now, "spend window time");
    await migrateUsageLedger(this.database);
    const result = await this.database.query(`SELECT date_trunc('minute',created_at) AS minute,
      sum(CASE WHEN status='settled' THEN actual_cost ELSE ${OPEN_COST_VALUE} END) AS cost
      FROM evimed_usage.model_requests WHERE user_id=$1 AND purpose <> ALL($3::text[]) AND run_id = ANY($4::text[])
        AND created_at >= $2::timestamptz - interval '${openCostWindows.week}'
        AND (status='settled' OR ${openCostPredicate(openCostWindows.week, "$2")})
      GROUP BY 1 ORDER BY 1`, [user, at, [...UNCAPPED_USAGE_PURPOSES], ids]);
    return result.rows.map((row) => ({ at: new Date(row.minute).toISOString(), cost: Number(row.cost) }));
  }

  /** @param {any} client @param {string} userId @param {string} id */
  async #locked(client, userId, id) {
    const result = await client.query("SELECT * FROM evimed_usage.model_requests WHERE id=$1 AND user_id=$2 FOR UPDATE", [productId(id), productId(userId, "user")]);
    if (result.rowCount !== 1) throw new HttpError(404, "usage_request_not_found", "Usage request not found.");
    return result.rows[0];
  }
}
