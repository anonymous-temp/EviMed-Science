/**
 * The finish of a run, made durable (E7 C-02, 2026-12-11).
 *
 * Hidden knowledge: the run ledger writes a run's terminal event and then, in the same process, runs about thirty finishing steps
 * (`onRunFinished` in `server.mjs`): the credits settlement, the transcript, the memory commit, the learning evidence, the VCR and
 * GEO folds, the inbox. A process that died between the terminal write and those steps - a release, an OOM - lost every one of them
 * for that run for good: it was never charged, its transcript never written, its study step left `running`. Nothing looked for it.
 *
 * The design, the simplest that is correct:
 *
 * - ONE path, not two. The finishing steps run through one job of the product job ledger, keyed `run-finished:<runId>`, whoever
 *   runs them. The in-process hook is the fast path of that same job: right after the terminal write it enqueues the job (with its
 *   first run due later than the hook could take) and claims it at once by its key, so the job's lease is held by the process that
 *   is running the steps. A worker only ever claims a job whose lease expired (the process died mid-way) or whose due time came
 *   without anyone claiming it (the process died before claiming). The ledger's lease is what makes the two exclusive.
 * - A step journal. Each step's name is written into the job (its `result` while it runs, under the lease) once it has been
 *   attempted, and a step already in the journal is skipped. A worker that takes a job over after a crash therefore runs only what
 *   had not been attempted - no step runs twice, except the one a crash interrupted mid-way, which must be idempotent by run id
 *   (the settlement is: `ON CONFLICT(run_id)`; the inbox item is: its idempotency key; the transcript is a file rewritten whole;
 *   the VCR and GEO folds move a mark only from an open state). A step that failed is journaled as attempted, as it was audited and
 *   skipped before: this keeps today's behaviour and only adds survival across a restart.
 * - A sweep. A process can also die between the terminal write and the enqueue. The sweep looks, inside a bounded window, for
 *   terminal chargeable runs with no settlement row and no finish job, and enqueues one. It only looks where a settlement row is
 *   evidence (the credits service is settling); with no evidence it does nothing, rather than run old runs' finishes again.
 *
 * Without a product database there is no ledger: the steps run in process with an in-memory journal, exactly as before.
 *
 * @module runFinishedJobs
 */

import { randomUUID } from "node:crypto";
import { migrateProductStore, productId } from "./productPersistence.mjs";

export const RUN_FINISHED_JOB_KIND = "run-finished";

/** @param {string} runId */
export function runFinishedKey(runId) {
  return `run-finished:${runId}`;
}

const TERMINAL = new Set(["succeeded", "failed", "canceled"]);

/** @param {unknown} value */
function codeOf(value) {
  const code = /** @type {any} */ (value)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_.-]{0,63}$/.test(code) ? code : "run_finished_failed";
}

/**
 * The journal of one run's finishing steps: which succeeded and which failed (with bounded retries and dead-letter state, E7-X2).
 * `persist` writes the state under the job's lease and answers false when the lease is gone - another process holds the job now -
 * after which every further step is skipped (`lost`).
 */
export class RunFinishedJournal {
  /**
   * @param {readonly string[]} done
   * @param {((steps: string[], state?: { steps: string[], failed: Record<string, { attempts: number, code: string, deadLettered: boolean }> }) => Promise<boolean>) | null} persist
   * @param {{ failed?: Record<string, { attempts?: number, code?: string, deadLettered?: boolean }>, maxStepAttempts?: number }} [options]
   */
  constructor(done = [], persist = null, options = {}) {
    this.done = new Set(done.filter((name) => typeof name === "string"));
    this.persist = persist;
    this.lost = false;
    this.maxStepAttempts = Number.isSafeInteger(options?.maxStepAttempts) && /** @type {number} */ (options.maxStepAttempts) >= 1
      ? /** @type {number} */ (options.maxStepAttempts) : 3;
    /** @type {Record<string, { attempts: number, code: string, deadLettered: boolean }>} */
    this.failed = {};
    if (options?.failed && typeof options.failed === "object") {
      for (const [name, entry] of Object.entries(options.failed)) {
        if (!entry || typeof entry !== "object") continue;
        const attempts = Number.isSafeInteger(entry.attempts) && /** @type {number} */ (entry.attempts) > 0 ? /** @type {number} */ (entry.attempts) : 1;
        this.failed[name] = {
          attempts,
          code: typeof entry.code === "string" && entry.code ? entry.code : "run_finished_failed",
          deadLettered: entry.deadLettered === true || attempts >= this.maxStepAttempts,
        };
      }
    }
    /** Steps run by this journal, in order (for tests and the job's result). @type {string[]} */
    this.ran = [];
  }

  /** Whether a step should run now: not succeeded before, not dead-lettered, and this journal still owns the job. @param {string} name */
  due(name) {
    return !this.lost && !this.done.has(name) && this.failed[name]?.deadLettered !== true;
  }

  /** Failed steps that still have retry attempts remaining. @returns {string[]} */
  retryableFailures() {
    return Object.entries(this.failed)
      .filter(([name, entry]) => !this.done.has(name) && !entry.deadLettered)
      .map(([name]) => name);
  }

  /** Failed steps that exhausted their bounded retry budget and entered dead-letter state. @returns {string[]} */
  deadLetteredSteps() {
    return Object.entries(this.failed)
      .filter(([name, entry]) => !this.done.has(name) && entry.deadLettered)
      .map(([name]) => name);
  }

  async #save() {
    if (!this.persist || this.lost) return;
    let kept = false;
    const steps = [...this.done];
    try { kept = await this.persist(steps, { steps, failed: structuredClone(this.failed) }); } catch { kept = false; }
    if (!kept) this.lost = true;
  }

  /** Records a step as succeeded. @param {string} name */
  async mark(name) {
    this.done.add(name);
    delete this.failed[name];
    this.ran.push(name);
    await this.#save();
  }

  /** Records a failed step attempt; promotes it to dead-letter once `maxStepAttempts` is reached. @param {string} name @param {unknown} error */
  async recordFailure(name, error) {
    const prev = this.failed[name]?.attempts ?? 0;
    const attempts = prev + 1;
    const deadLettered = attempts >= this.maxStepAttempts;
    this.failed[name] = { attempts, code: codeOf(error), deadLettered };
    this.ran.push(name);
    await this.#save();
    return this.failed[name];
  }

  /**
   * Runs one step once: skipped when the journal says it succeeded or was dead-lettered.
   * On success it is marked done; on throw its failure attempt is recorded (not marked done) so bounded retry can re-run it.
   * @template T @param {string} name @param {() => Promise<T> | T} work @returns {Promise<T | undefined>}
   */
  async once(name, work) {
    if (!this.due(name)) return undefined;
    try {
      const value = await work();
      await this.mark(name);
      return value;
    } catch (error) {
      await this.recordFailure(name, error);
      throw error;
    }
  }

  /**
   * Like `once`, but isolates a throwing step so later steps still execute in this pass while scheduling bounded retry
   * (and eventual dead-lettering) for the failed step.
   * @template T @param {string} name @param {() => Promise<T> | T} work @param {((error: unknown) => Promise<void> | void) | null} [onError]
   * @returns {Promise<T | undefined>}
   */
  async onceIsolated(name, work, onError = null) {
    if (!this.due(name)) return undefined;
    try {
      const value = await work();
      await this.mark(name);
      return value;
    } catch (error) {
      await this.recordFailure(name, error);
      if (onError) await onError(error);
      return undefined;
    }
  }
}

/**
 * The durable finish: the fast path the run ledger's hook calls, the worker that takes over what a dead process left, and the sweep.
 */
export class RunFinishedJobs {
  /**
   * @param {{
   *   jobs: any | null,
   *   complete: (project: any, run: any, journal: RunFinishedJournal) => Promise<void>,
   *   resolveProject: (userId: string, projectId: string) => Promise<any | null>,
   *   readRuns: (project: any) => Promise<any[]>,
   *   chargeable?: (project: any, run: any) => boolean,
   *   unsettledRunIds?: ((userId: string, runIds: string[]) => Promise<Set<string> | null>) | null,
   *   leaseMs?: number, takeoverDelayMs?: number, sweepWindowMs?: number, pollMs?: number, perTick?: number,
   *   maxStepAttempts?: number, retryDelayMs?: number, maxSweepEnqueue?: number,
   *   now?: () => Date, report?: (code: string) => void,
   * }} dependencies
   */
  constructor({ jobs, complete, resolveProject, readRuns, chargeable = () => true, unsettledRunIds = null,
    leaseMs = 10 * 60_000, takeoverDelayMs = 10 * 60_000, sweepWindowMs = 2 * 86_400_000, pollMs = 15_000, perTick = 10,
    maxStepAttempts = 3, retryDelayMs = 60_000, maxSweepEnqueue = 100,
    now = () => new Date(), report = () => {} }) {
    this.jobs = jobs;
    this.complete = complete;
    this.resolveProject = resolveProject;
    this.readRuns = readRuns;
    this.chargeable = chargeable;
    this.unsettledRunIds = unsettledRunIds;
    this.leaseMs = leaseMs;
    this.takeoverDelayMs = takeoverDelayMs;
    this.sweepWindowMs = sweepWindowMs;
    this.pollMs = pollMs;
    this.perTick = perTick;
    this.maxStepAttempts = Math.max(1, Math.trunc(maxStepAttempts));
    this.retryDelayMs = Math.max(0, Math.trunc(retryDelayMs));
    this.maxSweepEnqueue = Math.max(1, Math.trunc(maxSweepEnqueue));
    this.now = now;
    this.report = report;
    this.workerId = `run-finished-${randomUUID()}`;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.timer = null;
    /** @type {Promise<number> | null} */
    this.running = null;
    this.counters = { fastPath: 0, fastPathSkipped: 0, unjournaled: 0, claimFailed: 0, takenOver: 0, sweepEnqueued: 0, sweeps: 0, failures: 0, deadLettered: 0 };
  }

  /**
   * The fast path: right after the terminal write, the run's job is enqueued and claimed by this process, and the steps run under its
   * lease. A job someone else holds, or one already finished, is not run again here. Never throws for the job ledger's sake: if it
   * cannot be reached the steps run as before, in process, and the sweep is what catches a run left unsettled.
   * @param {any} project @param {any} run
   */
  async runNow(project, run) {
    if (!this.jobs) {
      await this.complete(project, run, new RunFinishedJournal());
      return;
    }
    /** @type {any} */
    let job = null;
    let enqueued = false;
    try {
      await this.jobs.enqueue(project.userId, RUN_FINISHED_JOB_KIND, { projectId: project.id, runId: run.id }, {
        idempotencyKey: runFinishedKey(run.id), projectId: project.id, maxAttempts: this.maxStepAttempts,
        runAfter: new Date(this.now().getTime() + this.takeoverDelayMs),
      });
      enqueued = true;
      job = await this.#claimKey(project.userId, runFinishedKey(run.id));
    } catch (error) {
      this.report(codeOf(error));
      if (enqueued) {
        // The job is in the ledger and its steps are its own (R4): the worker runs them once it is due, or once its lease expires
        // if the claim landed and only its answer was lost. Run here as well, unjournaled, every step would run twice.
        this.counters.claimFailed += 1;
        return;
      }
      // The ledger could not be reached: the steps still run, unjournaled, as they did before this existed.
      this.counters.unjournaled += 1;
      await this.complete(project, run, new RunFinishedJournal());
      return;
    }
    if (!job) {
      // Finished already, or another process holds it: its steps are that holder's.
      this.counters.fastPathSkipped += 1;
      return;
    }
    this.counters.fastPath += 1;
    await this.#execute(job, project, run);
  }

  /**
   * Claims one job by its key for this process: a job not started yet (whatever its due time) or one whose lease expired.
   * @param {string} userId @param {string} key
   */
  async #claimKey(userId, key) {
    const database = this.jobs.database;
    await migrateProductStore(database);
    const result = await database.query(`UPDATE evimed_product.jobs SET status='running',worker_id=$3,lease_token=$4,
        lease_expires_at=clock_timestamp()+($5::integer*interval '1 millisecond'),attempts=attempts+1,updated_at=clock_timestamp()
      WHERE user_id=$1 AND idempotency_key=$2 AND kind=$6 AND attempts<max_attempts
        AND (status='queued' OR (status='running' AND lease_expires_at<=clock_timestamp()))
      RETURNING id,user_id,payload,result,lease_token`,
    [productId(userId, "user"), productId(key, "idempotency key"), this.workerId, randomUUID(), this.leaseMs, RUN_FINISHED_JOB_KIND]);
    const row = result.rows[0];
    return row ? { id: row.id, userId: row.user_id, payload: row.payload, result: row.result, leaseToken: row.lease_token } : null;
  }

  /** Runs one claimed job's steps under its lease and closes it (retrying failed steps up to `maxStepAttempts` and dead-lettering exhausted ones). @param {any} job @param {any} project @param {any} run */
  async #execute(job, project, run) {
    const journal = new RunFinishedJournal(
      Array.isArray(job.result?.steps) ? job.result.steps : [],
      (steps, state) => this.jobs.withLease(job.userId, job.id, job.leaseToken,
        (/** @type {any} */ client) => client.query(`UPDATE evimed_product.jobs SET result=$4::jsonb,updated_at=clock_timestamp()
          WHERE user_id=$1 AND id=$2 AND lease_token=$3`, [job.userId, job.id, job.leaseToken, JSON.stringify(state ?? { steps })]))
        .then((/** @type {any} */ outcome) => Boolean(outcome?.rowCount)),
      { failed: job.result?.failed, maxStepAttempts: this.maxStepAttempts },
    );
    const renewal = setInterval(() => {
      void this.jobs.renew(job.userId, job.id, job.leaseToken, this.leaseMs).then((/** @type {boolean} */ held) => { if (!held) journal.lost = true; },
        () => { journal.lost = true; });
    }, Math.max(1_000, Math.floor(this.leaseMs / 3)));
    renewal.unref?.();
    try {
      await this.complete(project, run, journal);
      if (!journal.lost) {
        const retryable = journal.retryableFailures();
        const deadLetters = journal.deadLetteredSteps();
        if (retryable.length > 0) {
          this.counters.failures += 1;
          await this.jobs.fail(job.userId, job.id, job.leaseToken,
            { code: "run_finished_step_failed", message: `Retrying failed finishing steps: ${retryable.join(", ")}.`, failedSteps: retryable },
            { retry: true, delayMs: this.retryDelayMs });
          return;
        }
        if (deadLetters.length > 0) this.counters.deadLettered += deadLetters.length;
        await this.jobs.finish(job.userId, job.id, job.leaseToken, {
          steps: [...journal.done],
          ...(deadLetters.length > 0 ? { deadLetters, failed: journal.failed } : {}),
          runId: run.id,
          status: run.status,
        });
      }
    } catch (error) {
      this.counters.failures += 1;
      const deadLetters = journal.deadLetteredSteps();
      if (deadLetters.length > 0) this.counters.deadLettered += deadLetters.length;
      this.report(codeOf(error));
      if (!journal.lost) {
        await this.jobs.fail(job.userId, job.id, job.leaseToken,
          { code: codeOf(error), message: "The run's finishing steps did not complete.", ...(deadLetters.length > 0 ? { deadLetters } : {}) },
          { retry: true, delayMs: this.retryDelayMs }).catch(() => {});
      }
      throw error;
    } finally {
      clearInterval(renewal);
    }
  }

  start() {
    if (this.timer || !this.jobs) return;
    this.timer = setInterval(() => { void this.tick(); }, this.pollMs);
    this.timer.unref?.();
    void this.tick();
  }

  async close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  /** The worker's wake: the jobs a dead process left (expired lease) or never claimed (due), a bounded number. */
  async tick() {
    if (this.running || !this.jobs) return this.running ?? 0;
    this.running = (async () => {
      let done = 0;
      while (done < this.perTick) {
        const job = await this.jobs.claim([RUN_FINISHED_JOB_KIND], this.workerId, { leaseMs: this.leaseMs });
        if (!job) break;
        done += 1;
        await this.#takeOver(job).catch(() => {});
      }
      return done;
    })().catch((error) => { this.report(codeOf(error)); return 0; }).finally(() => { this.running = null; });
    return this.running;
  }

  /** @param {any} job */
  async #takeOver(job) {
    const projectId = String(job.payload?.projectId ?? "");
    const runId = String(job.payload?.runId ?? "");
    const project = projectId ? await this.resolveProject(job.userId, projectId).catch(() => null) : null;
    if (!project) return this.jobs.finish(job.userId, job.id, job.leaseToken, { skipped: "project_unavailable" });
    const run = (await this.readRuns(project)).find((/** @type {any} */ item) => item?.id === runId) ?? null;
    if (!run) return this.jobs.finish(job.userId, job.id, job.leaseToken, { skipped: "run_unavailable" });
    if (!TERMINAL.has(String(run.status))) {
      return this.jobs.fail(job.userId, job.id, job.leaseToken, { code: "run_finished_run_open", message: "The run has not finished." },
        { retry: true, delayMs: 60_000 });
    }
    this.counters.takenOver += 1;
    return this.#execute(job, project, run);
  }

  /**
   * Enqueues the finish job of every terminal run (chargeable AND non-chargeable, E7-X2), inside the window, that has no
   * finish job yet — skipping already-settled chargeable runs when `unsettledRunIds` confirms they were settled prior to
   * durable finish jobs. Bounded per sweep by `maxSweepEnqueue`.
   * @param {readonly any[]} projects
   * @returns {Promise<{ candidates: number, enqueued: number }>}
   */
  async sweep(projects) {
    this.counters.sweeps += 1;
    if (!this.jobs) return { candidates: 0, enqueued: 0 };
    const nowMs = this.now().getTime();
    let candidates = 0;
    let enqueued = 0;
    for (const project of projects) {
      if (enqueued >= this.maxSweepEnqueue) break;
      /** @type {any[]} */
      let runs;
      try { runs = await this.readRuns(project); } catch { continue; }
      const due = runs.filter((run) => {
        if (!TERMINAL.has(String(run?.status))) return false;
        const finished = Date.parse(String(run.finishedAt ?? ""));
        return Number.isFinite(finished) && finished <= nowMs - this.takeoverDelayMs && finished >= nowMs - this.sweepWindowMs;
      });
      if (!due.length) continue;
      /** @type {Set<string> | null} */
      let unsettled = null;
      const chargeableDue = due.filter((run) => this.chargeable(project, run));
      if (this.unsettledRunIds && chargeableDue.length) {
        unsettled = await this.unsettledRunIds(project.userId, chargeableDue.map((run) => run.id)).catch(() => null);
      }
      const eligible = due.filter((run) => {
        if (this.chargeable(project, run) && unsettled !== null && !unsettled.has(run.id)) return false;
        return true;
      });
      if (!eligible.length) continue;
      const keys = eligible.map((run) => runFinishedKey(run.id));
      candidates += keys.length;
      const known = await this.#knownKeys(project.userId, keys).catch(() => null);
      if (!known) continue;
      for (const run of eligible) {
        if (enqueued >= this.maxSweepEnqueue) break;
        const key = runFinishedKey(run.id);
        if (known.has(key)) continue;
        try {
          await this.jobs.enqueue(project.userId, RUN_FINISHED_JOB_KIND, { projectId: project.id, runId: run.id }, {
            idempotencyKey: key, projectId: project.id, maxAttempts: this.maxStepAttempts,
          });
          enqueued += 1;
        } catch (error) { this.report(codeOf(error)); }
      }
    }
    this.counters.sweepEnqueued += enqueued;
    return { candidates, enqueued };
  }

  /** @param {string} userId @param {string[]} keys */
  async #knownKeys(userId, keys) {
    if (!keys.length) return new Set();
    await migrateProductStore(this.jobs.database);
    const result = await this.jobs.database.query("SELECT idempotency_key FROM evimed_product.jobs WHERE user_id=$1 AND idempotency_key=ANY($2::text[])",
      [productId(userId, "user"), keys]);
    return new Set(result.rows.map((/** @type {any} */ row) => String(row.idempotency_key)));
  }
}

/**
 * The run lifecycle's figures for `/metrics`: runs ended by their deadline or their monitor, kernel stops after a platform end and
 * whether the kernel acknowledged them, adoption and sweeps, the oldest running run's age, and the durable finish's jobs.
 * @param {{ lifecycle: Record<string, any> } | null} runs the run store (`AgentRunStore`)
 * @param {RunFinishedJobs | null} finished
 * @returns {{ name: string, help: string, type: string, series: { labels?: Record<string, string>, value: number }[] }[]}
 */
export function runLifecycleMetricFamilies(runs, finished) {
  const life = runs?.lifecycle;
  if (!life) return [];
  const families = [
    { name: "open_science_runs_deadline_ended_total", help: "Running runs ended because their stored wall-clock deadline passed, since this process started.", type: "counter",
      series: [{ value: Number(life.deadlineEnded) || 0 }] },
    { name: "open_science_runs_monitor_timeout_total", help: "Running runs ended because their monitor's poll budget ran out, since this process started.", type: "counter",
      series: [{ value: Number(life.monitorTimeouts) || 0 }] },
    { name: "open_science_runs_kernel_stop_total", help: "Kernel turns stopped after the platform ended their run (deadline, timeout, superseded), by whether the kernel acknowledged the stop.", type: "counter",
      series: ["acknowledged", "unacknowledged", "skipped"].map((outcome) => ({ labels: { outcome }, value: Number(life.kernelStops?.[outcome]) || 0 })) },
    { name: "open_science_runs_superseded_total", help: "Adopted placeholder runs a dispatch took the session over from, ended through the finishing function.", type: "counter",
      series: [{ value: Number(life.superseded) || 0 }] },
    { name: "open_science_runs_adoption_total", help: "Run adoption outcomes: running runs given a monitor by the sweep, projects whose ledger could not be read (retried), runs whose project did not resolve.", type: "counter",
      series: [["adopted_by_sweep", life.adoptedBySweep], ["ledger_unreadable", life.adoptionLedgerUnreadable], ["project_unresolved", life.adoptionProjectUnresolved],
        ["sweep_failed", life.sweepFailures]].map(([outcome, value]) => ({ labels: { outcome: String(outcome) }, value: Number(value) || 0 })) },
    { name: "open_science_run_lifecycle_sweeps_total", help: "Run lifecycle sweeps completed since this process started.", type: "counter", series: [{ value: Number(life.sweeps) || 0 }] },
    { name: "open_science_run_oldest_running_age_seconds", help: "Age of the oldest running run at the last lifecycle sweep (0 when none is running).", type: "gauge",
      series: [{ value: life.oldestRunningAgeMs == null ? 0 : Math.round(Number(life.oldestRunningAgeMs) / 1000) }] },
  ];
  if (finished) {
    families.push({ name: "open_science_run_finished_jobs_total", help: "The durable finish of runs: fast paths run, skipped (held elsewhere or done), run unjournaled (job ledger unreachable), left to the worker (enqueued, claim failed), taken over after a dead process, enqueued by the sweep, failed.", type: "counter",
      series: [["fast_path", finished.counters.fastPath], ["fast_path_skipped", finished.counters.fastPathSkipped], ["unjournaled", finished.counters.unjournaled],
        ["claim_failed", finished.counters.claimFailed],
        ["taken_over", finished.counters.takenOver], ["sweep_enqueued", finished.counters.sweepEnqueued],
        ["failed", finished.counters.failures], ["dead_lettered", finished.counters.deadLettered]]
        .map(([event, value]) => ({ labels: { event: String(event) }, value: Number(value) || 0 })) });
  }
  return families;
}
