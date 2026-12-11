import { createHash } from "node:crypto";
import { entryReaches } from "./capsuleEntryProject.mjs";
import { HttpError } from "./security.mjs";
import { capsuleFactUri, capsuleMemoryRoot, capsuleSegment, capsuleTreeUri, parseCapsuleFactUri, userMemoryRoot } from "./openVikingClient.mjs";

function digest(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function provenanceIds(provenance) {
  if (!Array.isArray(provenance)) return [];
  return provenance.map((item) => `${item.type}:${item.id}`);
}

function accountLockName(userId) {
  return `memory-index-account:${userId}`;
}

/**
 * How many more hits the index is asked for than the caller wants. A person has one capsule and so one subtree, and the notes of their
 * other projects rank beside the project's own: the index cannot tell them apart (the path names the capsule, not the project), so the
 * label is read from the canonical row and what does not reach the project is dropped before the reranker sees it. Asking for more is what
 * keeps a project's own notes from being crowded out of the first hits by notes it may not read.
 */
const LABEL_HEADROOM = 4;

/** How many facts are written at once. A write waits for its vector (`wait: true`) under the client's own request
 *  deadline; the engine's `timeout` field is gone from v0.5.1, so there is no second, shorter bound to set. */
const WRITE_CONCURRENCY = 4;

/** What one fact looks like as a file. The kind and the layer lead, because
 *  they are the words a reader (and an embedding) needs to place the sentence
 *  that follows. Provenance is deliberately absent: it is delivered from the
 *  canonical row at recall time and has no business being embedded. */
function factDocument(entry) {
  const header = entry.layer ? `${entry.factKind} / ${entry.layer}` : entry.factKind;
  return `${header}\n\n${entry.content}`;
}

/**
 * The capsule index: canonical PostgreSQL stays authoritative, OpenViking ranks.
 *
 * The index holds a derived copy of approved capsule facts, one file per fact,
 * under a path bound to the account generation. Nothing is ever delivered from
 * it: a hit names a fact, that fact is reloaded from PostgreSQL, and a hit
 * whose row is gone, retired, superseded or in a deactivated capsule is
 * dropped. That is what makes a stale index harmless and a rebuild always safe.
 */
export class MemoryIndexing {
  /** @param {{database:any,openViking:any,jobs:any,withdrawals?:any,rerank?:any,scoreThreshold?:number}} dependencies */
  constructor({ database, openViking, jobs, withdrawals = null, rerank = null, scoreThreshold = 0 }) {
    this.database = database;
    this.openViking = openViking;
    this.jobs = jobs;
    // What the account's deletion owes the index (`MemoryIndexWithdrawals`).
    // Without one, the purge asks the index itself and fails the deletion when
    // it cannot answer, which is what every deployment did until 2026-10-05.
    this.withdrawals = withdrawals;
    this.rerank = rerank;
    // The relevance floor a recall asks the index for. Zero rather than the
    // server's own 0.1, which is applied even with no reranker configured and
    // drops weak but correct hits; every hit is re-checked against PostgreSQL
    // and then ranked and budgeted by the caller, so a weak one costs a slot,
    // not correctness. A deployment that would rather spend fewer slots sets a
    // floor here: the composition passes the research recall's own, so that a
    // lookup in which neither half reaches it can answer so (review M6).
    this.scoreThreshold = Number(scoreThreshold) || 0;
  }

  /** @param {string} userId */
  async accountGeneration(userId) {
    const account = await this.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]);
    return account.rows[0]?.generation ?? null;
  }

  /** Acquire before the account row lock so rebuild, FK checks and deletion share one lock order.
   * @param {string} userId @param {any} client */
  async lockAccountDeletion(userId, client) {
    if (!client || typeof client.query !== "function") {
      throw new HttpError(503, "memory_index_delete_unavailable", "Memory index account deletion requires the transactional database client.");
    }
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [accountLockName(userId)]);
  }

  /** Purge every registered capsule subtree while the caller holds the account deletion transaction.
   * Taking the same capsule locks as rebuild prevents an index worker from restoring data after purge.
   * @param {string} userId @param {string} accountCreatedAt @param {any} client */
  async prepareAccountDeletion(userId, accountCreatedAt, client) {
    if (!client || typeof client.query !== "function") {
      throw new HttpError(503, "memory_index_delete_unavailable", "Memory index account deletion requires the transactional database client.");
    }
    const account = await client.query(
      "SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1",
      [userId],
    );
    if (account.rows[0]?.generation !== accountCreatedAt) {
      throw new HttpError(409, "memory_account_changed", "The account changed before memory index deletion completed.");
    }
    const result = await client.query(`SELECT id AS capsule_id FROM evimed_product.documents
      WHERE user_id=$1 AND kind='capsule'
      UNION SELECT capsule_id FROM evimed_product.memory_index_state WHERE user_id=$1
      ORDER BY capsule_id`, [userId]);
    const capsuleIds = result.rows.map((row) => row.capsule_id);
    for (const capsuleId of capsuleIds) {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [`memory-index:${userId}:${capsuleId}`]);
    }
    // Every address the account's copies can be at: each registered capsule's
    // subtree, then the whole capsule tree, which is the only thing that also
    // removes a subtree this ledger never recorded — an earlier account
    // generation's, or one whose publication row was lost — and the account's
    // research memory with it.
    const uris = [
      ...capsuleIds.map((capsuleId) => capsuleMemoryRoot(userId, { accountCreatedAt, capsuleId })),
      capsuleTreeUri(userId), userMemoryRoot(userId),
    ];
    if (this.withdrawals) {
      // Owed in this transaction and asked for after it commits: the account
      // goes whether or not the index answers today, and its copies go when it
      // does. The row is the account's alone to outlive it, which is why it is
      // not a job of the account's own queue.
      await this.withdrawals.enqueue(client, userId, uris);
      return { scopes: capsuleIds.length, verified: false, queued: uris.length };
    }
    for (const uri of uris.slice(0, -1)) await this.openViking.remove(userId, uri, { recursive: true });
    return { scopes: capsuleIds.length, verified: true };
  }

  /** @param {string} userId @param {string} capsuleId @param {{client?:any,lock?:boolean}} [options] */
  async snapshot(userId, capsuleId, { client = this.database, lock = false } = {}) {
    const lockClause = lock ? " FOR SHARE" : "";
    // Account generation is immutable. Do not lock its row here: rebuild holds
    // the capsule advisory lock, while account deletion holds the user row and
    // then requests that advisory lock. Locking both in the opposite order
    // creates a real PostgreSQL deadlock. Capsule and fact rows still receive
    // FOR SHARE below, which is the mutable canonical state being published.
    const account = await client.query(
      "SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1",
      [userId],
    );
    if (!account.rows[0]) return null;
    const capsule = await client.query(`SELECT id,revision,payload,deleted_at
      FROM evimed_product.documents WHERE user_id=$1 AND kind='capsule' AND id=$2${lockClause}`, [userId, capsuleId]);
    const row = capsule.rows[0] ?? null;
    const facts = row && row.deleted_at == null
      ? await client.query(`SELECT id,revision,payload FROM evimed_product.documents
          WHERE user_id=$1 AND kind='fact' AND deleted_at IS NULL
          AND payload->>'capsuleId'=$2 AND payload->>'status'='approved' ORDER BY id${lockClause}`, [userId, capsuleId])
      : { rows: [] };
    const generation = account.rows[0].generation;
    const entries = [];
    // A fact whose kind, id or revision cannot become a path is not a reason to
    // leave a whole capsule unindexed. It would be: the path is built inside
    // the rebuild, after the subtree has already been removed, and the worker
    // treats that refusal as terminal — so one legacy row without a `factKind`
    // (nothing stops one being written) would empty its capsule permanently and
    // silently. It is counted and skipped instead, and the count rides on the
    // job result. It stays out of the fingerprint, which describes what the
    // index is meant to hold: the row becomes publishable the moment it is
    // repaired, and that changes the fingerprint by itself.
    let unpublishable = 0;
    // A root this capsule could never have — no account generation, no capsule
    // id — is not one fact's fault, and counting it per fact would publish an
    // empty capsule instead of failing. It is raised here, once, before the
    // per-fact refusals below can be mistaken for it.
    capsuleMemoryRoot(userId, { accountCreatedAt: generation, capsuleId });
    for (const fact of facts.rows) {
      const entry = {
        id: fact.id,
        revision: fact.revision,
        // The kind is part of the path and the layer part of the file, so both
        // belong to the fingerprint: editing either has to force a rebuild.
        factKind: String(fact.payload.factKind ?? ""),
        layer: String(fact.payload.layer ?? ""),
        content: fact.payload.content,
        provenanceIds: provenanceIds(fact.payload.provenance),
      };
      try {
        capsuleFactUri(userId, { accountCreatedAt: generation, capsuleId, factKind: entry.factKind, factId: entry.id, revision: entry.revision });
      } catch (error) {
        if (error?.code !== "memory_id_invalid") throw error;
        unpublishable++;
        continue;
      }
      entries.push(entry);
    }
    const live = Boolean(row && row.deleted_at == null);
    return {
      userId, capsuleId, generation, live, capsuleRevision: row?.revision ?? 0, entries, unpublishable,
      fingerprint: digest([generation, capsuleId, live, row?.revision ?? 0, entries]),
    };
  }

  /** What the index actually holds for this capsule, read from the paths.
   *
   * The leaf name carries the fact id and its revision, so this compares exact
   * pairs without reading a single file: OpenViking drops unknown frontmatter,
   * which means a header inside the file could not be trusted to survive the
   * round trip, while the path it was written to always does.
   *
   * What it verifies is our own drift — a leaf of ours that names a revision
   * the snapshot does not, a fact that is no longer canonical, a fact that is
   * missing. An entry this layout never wrote is counted, not raised: the
   * server materializes artifacts of its own next to the files it is given, and
   * a rewrite cannot remove what it did not write, so raising on one would put
   * the capsule in a rebuild loop that repeats forever. No hit is ever
   * delivered from a path alone, so a foreign file can name nothing.
   *
   * @param {any} snapshot
   */
  async readback(snapshot) {
    const root = capsuleMemoryRoot(snapshot.userId, { accountCreatedAt: snapshot.generation, capsuleId: snapshot.capsuleId });
    const segment = capsuleSegment(snapshot.generation, snapshot.capsuleId);
    const expected = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
    const mismatch = () => new HttpError(502, "memory_index_readback_mismatch", "Memory index readback contained a stale or unowned leaf.");
    const found = [];
    const seen = new Set();
    let foreign = 0;
    for (const directory of await this.#list(snapshot.userId, root)) {
      // Only a directory holds leaves of ours: every fact is written under its
      // kind. A file directly in the capsule root is therefore not ours.
      if (!directory?.isDir) { foreign++; continue; }
      for (const leaf of await this.#list(snapshot.userId, String(directory.uri ?? ""))) {
        const parsed = parseCapsuleFactUri(String(leaf?.uri ?? ""));
        if (!parsed || parsed.capsuleSegment !== segment) { foreign++; continue; }
        const entry = expected.get(parsed.factId);
        if (!entry || seen.has(parsed.factId) || entry.revision !== parsed.revision || entry.factKind !== parsed.factKind) {
          throw mismatch();
        }
        seen.add(parsed.factId);
        found.push({ factId: parsed.factId, factKind: parsed.factKind, revision: parsed.revision, uri: String(leaf.uri) });
      }
    }
    if (seen.size !== expected.size) {
      throw new HttpError(502, "memory_index_readback_incomplete", "Memory index readback did not contain every canonical fact.");
    }
    return { found, foreign };
  }

  /** A directory as it is, where "not there" and "empty" mean the same thing.
   *  A capsule that was never indexed, or whose subtree was removed, must read
   *  as an empty index rather than as an error, or rebuild could never be the
   *  thing that repairs it. Only a directory that was already absent reaches
   *  this: the client ends a walk that broke after its first page with the
   *  pages it had, so a subtree removed underneath a reader is reported as the
   *  part that is still there rather than as nothing at all.
   *  @param {string} userId @param {string} uri */
  async #list(userId, uri) {
    try {
      return await this.openViking.listAll(userId, uri);
    } catch (error) {
      if (error instanceof HttpError && error.code === "memory_index_not_found") return [];
      throw error;
    }
  }

  /**
   * Rebuild one capsule as a unit. A later writer changes the fingerprint and prevents publication.
   *
   * No database lock is held across an engine call (2026-12-11, E2 no-deadlock 2). This used to take two session advisory locks
   * (account, then capsule) on a pooled connection and keep them, and the connection, through the readback and every write: a slow
   * engine held every other rebuild and every deletion of the account behind it with no bound, and a few of them starved the pool.
   * What the locks bought is kept another way:
   *
   * - two rebuilds of one capsule: the job ledger's own leases decide — a rebuild that finds an older running claim of the same
   *   capsule defers (a deferral of the ledger, bounded, spending no attempt) and the older one goes on;
   * - a deletion of the account during the engine writes: after the writes, a short transaction under the account's deletion lock
   *   reads the account; if it is gone or re-created, the capsule's subtree is owed a withdrawal in that transaction (the ledger
   *   outlives the account) and nothing is published. A deletion that commits after that check enqueues its own withdrawals after
   *   these writes, so its drain removes them; one that committed before it is what the check sees.
   * @param {any} job
   */
  async rebuild(job) {
    const capsuleId = job.payload?.capsuleId;
    const accountCreatedAt = job.payload?.accountCreatedAt;
    if (typeof capsuleId !== "string" || typeof accountCreatedAt !== "string") {
      throw new HttpError(400, "memory_index_job_invalid", "Memory index job payload is invalid.");
    }
    if (await this.#olderRebuildRunning(job, capsuleId)) {
      await this.jobs.fail(job.userId, job.id, job.leaseToken,
        { code: "memory_index_rebuild_busy", message: "Another rebuild of this capsule is running." },
        { retry: true, refundAttempt: true, delayMs: 5000 });
      return { status: "deferred", reason: "memory_index_rebuild_busy", capsuleId };
    }
    const snapshot = await this.snapshot(job.userId, capsuleId);
    if (!snapshot || snapshot.generation !== accountCreatedAt) {
      return this.jobs.finish(job.userId, job.id, job.leaseToken, { status: "superseded_account_generation" });
    }
    const verifySnapshot = async (client) => {
      const current = await this.snapshot(job.userId, capsuleId, { client, lock: true });
      if (!current || current.fingerprint !== snapshot.fingerprint) {
        throw new HttpError(409, "memory_index_snapshot_changed", "Canonical memory changed while its index was being verified.");
      }
    };
    const published = await this.database.query(`SELECT fingerprint,account_created_at FROM evimed_product.memory_index_state
      WHERE user_id=$1 AND capsule_id=$2`, [job.userId, capsuleId]);
    if (published.rows[0]?.fingerprint === snapshot.fingerprint
      && published.rows[0]?.account_created_at === snapshot.generation) {
      let verified = false;
      try {
        await this.readback(snapshot);
        verified = true;
      } catch (error) {
        // An old SQL receipt cannot prove that the index still has its files.
        // Only observed drift justifies rewriting a subtree; transport and
        // malformed-response failures retain ordinary retries.
        if (!["memory_index_readback_incomplete", "memory_index_readback_mismatch"].includes(error?.code)) throw error;
      }
      if (verified) {
        return this.jobs.finishWithLease(job.userId, job.id, job.leaseToken,
          { status: "already_current", capsuleId, fingerprint: snapshot.fingerprint }, verifySnapshot);
      }
    }
    await this.openViking.remove(job.userId, capsuleMemoryRoot(job.userId, { accountCreatedAt, capsuleId }), { recursive: true });
    await this.#writeEntries(job.userId, accountCreatedAt, capsuleId, snapshot.entries);
    const { foreign } = await this.readback(snapshot);
    if (await this.#withdrawIfAccountGone(job.userId, accountCreatedAt, capsuleId)) {
      // Closed with its reason, not left running until its lease runs out and claimed again (R6). The account's deletion usually
      // took the job's row with it (the jobs' user key cascades): then there is nothing left to close, and that is no failure of this
      // rebuild. Any other refusal is the worker's to retry, and the retry finds the account gone before it writes anything.
      const outcome = { status: "superseded_account_generation", capsuleId, withdrawn: true };
      try {
        await this.jobs.finish(job.userId, job.id, job.leaseToken, outcome);
      } catch (error) {
        if (/** @type {any} */ (error)?.code !== "product_job_lease_lost") throw error;
      }
      return outcome;
    }
    const status = snapshot.live ? "published" : "retired";
    // What was skipped and what was found that we did not write are reported
    // on the job, not enforced: both are things this index cannot repair, and
    // the ledger is where an operator can see them accumulate.
    return this.jobs.finishWithLease(job.userId, job.id, job.leaseToken,
      { status, capsuleId, entries: snapshot.entries.length, fingerprint: snapshot.fingerprint,
        ...(snapshot.unpublishable ? { unpublishable: snapshot.unpublishable } : {}),
        ...(foreign ? { foreign } : {}) },
      async (client) => {
        await verifySnapshot(client);
        await client.query(`INSERT INTO evimed_product.memory_index_state
          (user_id,capsule_id,account_created_at,fingerprint,entry_count,status,last_job_id,published_at,verified_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,clock_timestamp(),clock_timestamp())
          ON CONFLICT(user_id,capsule_id) DO UPDATE SET account_created_at=excluded.account_created_at,
            fingerprint=excluded.fingerprint,entry_count=excluded.entry_count,status=excluded.status,
            last_job_id=excluded.last_job_id,published_at=clock_timestamp(),verified_at=clock_timestamp()`,
        [job.userId, capsuleId, accountCreatedAt, snapshot.fingerprint, snapshot.entries.length, status, job.id]);
      });
  }

  /**
   * Whether an older, live claim of a rebuild of the same capsule is running: the job ledger is the lease row. The older claim (by
   * claim time, then id) goes on and the younger defers, so exactly one of two concurrent rebuilds works.
   * @param {any} job @param {string} capsuleId
   */
  async #olderRebuildRunning(job, capsuleId) {
    const result = await this.database.query(`SELECT 1 FROM evimed_product.jobs other, evimed_product.jobs mine
      WHERE mine.user_id=$1 AND mine.id=$2 AND other.user_id=$1 AND other.kind=mine.kind AND other.id<>mine.id
        AND other.status='running' AND other.lease_expires_at>clock_timestamp() AND other.payload->>'capsuleId'=$3
        AND (other.updated_at, other.id) < (mine.updated_at, mine.id)
      LIMIT 1`, [job.userId, job.id, capsuleId]);
    return (result?.rows?.length ?? 0) > 0;
  }

  /**
   * After the engine writes: if the account is gone or is another incarnation, owe the capsule's subtree a withdrawal (or remove it
   * at once where there is no ledger) and say so. Under the account's deletion lock, in a short transaction of its own.
   * @param {string} userId @param {string} accountCreatedAt @param {string} capsuleId @returns {Promise<boolean>}
   */
  async #withdrawIfAccountGone(userId, accountCreatedAt, capsuleId) {
    const root = capsuleMemoryRoot(userId, { accountCreatedAt, capsuleId });
    const check = async (/** @type {any} */ client) => {
      if (client !== this.database) await this.lockAccountDeletion(userId, client);
      const account = await client.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]);
      if (account.rows[0]?.generation === accountCreatedAt) return false;
      if (this.withdrawals && client !== this.database) await this.withdrawals.enqueue(client, userId, [root]);
      return true;
    };
    const gone = typeof this.database.transaction === "function" ? await this.database.transaction(check) : await check(this.database);
    if (gone && !(this.withdrawals && typeof this.database.transaction === "function")) {
      await this.openViking.remove(userId, root, { recursive: true });
    }
    return gone;
  }

  /** Write every fact of one capsule, a few at a time.
   *
   * There is no batch write, and `wait: true` is not optional here: a file the
   * server has accepted but not yet embedded is invisible to `find`, so a
   * rebuild that did not wait would publish a fingerprint for an index that
   * cannot answer yet, and the readback that follows would fail at random.
   * Concurrency is bounded because each write costs one embedding call.
   *
   * @param {string} userId @param {string} accountCreatedAt @param {string} capsuleId @param {any[]} entries
   */
  async #writeEntries(userId, accountCreatedAt, capsuleId, entries) {
    const pending = [...entries];
    /** @type {any} */
    let failure = null;
    const worker = async () => {
      for (let entry = pending.shift(); entry && !failure; entry = pending.shift()) {
        try {
          await this.openViking.write(userId, capsuleFactUri(userId, {
            accountCreatedAt, capsuleId, factKind: entry.factKind, factId: entry.id, revision: entry.revision,
          }), factDocument(entry), { wait: true });
        } catch (error) {
          // Stop taking new work, but let the writers already in flight settle
          // before the failure is raised: a rebuild that abandoned them would
          // race its own retry.
          failure ??= error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(WRITE_CONCURRENCY, entries.length) }, worker));
    if (failure) throw failure;
  }

  /** The index nominates; PostgreSQL decides. Every value delivered here is
   *  read from the canonical row, so the worst a stale index can do is name a
   *  fact that is then dropped.
   * @param {string} userId @param {string} accountCreatedAt @param {{capsuleId:string,mode:string}[]} selections
   * @param {string} query @param {number} limit @param {string|null} projectId the project the recall is for: an entry labelled with another project is not a candidate */
  async recall(userId, accountCreatedAt, selections, query, limit, projectId = null) {
    const current = await this.database.query("SELECT created_at::text AS generation FROM evimed_control.users WHERE id=$1", [userId]);
    if (current.rows[0]?.generation !== accountCreatedAt) throw new HttpError(409, "memory_account_changed", "The account changed during memory recall.");
    if (!selections.length) return [];
    const targets = [];
    /** @type {Map<string,{capsuleId:string,scopeRank:number}>} */
    const owners = new Map();
    for (const [scopeRank, selection] of selections.entries()) {
      targets.push(capsuleMemoryRoot(userId, { accountCreatedAt, capsuleId: selection.capsuleId }));
      owners.set(capsuleSegment(accountCreatedAt, selection.capsuleId), { capsuleId: selection.capsuleId, scopeRank });
    }
    // One search over every active capsule's subtree. No peer header: it filters
    // nothing outside `peers/`, and the isolation that matters is the target
    // list plus the canonical re-check below.
    const hits = await this.openViking.find(userId, query, {
      targets, limit: Math.max(1, Math.min(100, (Number(limit) || 1) * LABEL_HEADROOM)), scoreThreshold: this.scoreThreshold,
    });
    const candidates = [];
    const nominated = new Set();
    for (const [rank, hit] of hits.entries()) {
      const parsed = parseCapsuleFactUri(hit.uri);
      // A hit we did not write, or one from a capsule this recall did not ask
      // for: it names nothing we can hydrate, so it is not a candidate.
      if (!parsed || nominated.has(parsed.factId)) continue;
      const owner = owners.get(parsed.capsuleSegment);
      if (!owner) continue;
      nominated.add(parsed.factId);
      candidates.push({ ...parsed, rank, score: hit.score, capsuleId: owner.capsuleId, scopeRank: owner.scopeRank });
    }
    if (!candidates.length) return [];
    candidates.sort((a, b) => b.score - a.score || a.scopeRank - b.scopeRank || a.rank - b.rank);
    const ids = candidates.map((candidate) => candidate.factId);
    // The capsules in force are the account's one list; which project may read an entry is the caller's to decide, from the row's `project_id`.
    const preferences = await this.database.query(`SELECT id,payload FROM evimed_product.documents
      WHERE user_id=$1 AND kind='preferences' AND id='active-capsules:account' AND deleted_at IS NULL`, [userId]);
    const active = new Map();
    for (const preference of preferences.rows) {
      for (const item of preference.payload.items ?? []) {
        if (!active.has(item.capsuleId)) active.set(item.capsuleId, item.mode);
      }
    }
    const canonical = await this.database.query(`SELECT id,revision,payload,created_at,project_id FROM evimed_product.documents
      WHERE user_id=$1 AND kind='fact' AND id=ANY($2::text[]) AND deleted_at IS NULL`, [userId, ids]);
    const byId = new Map(canonical.rows.map((row) => [row.id, row]));
    const eligible = [];
    const seen = new Set();
    for (const candidate of candidates) {
      const row = byId.get(candidate.factId);
      if (!row || seen.has(row.id) || row.revision !== candidate.revision
        || row.payload.status !== "approved" || row.payload.capsuleId !== candidate.capsuleId
        || !active.has(candidate.capsuleId) || !entryReaches(row, projectId)) continue;
      seen.add(row.id);
      eligible.push({ row, selection: { capsuleId: candidate.capsuleId, mode: active.get(candidate.capsuleId) } });
    }
    const ordered = await this.#reranked(query, eligible);
    return ordered.slice(0, limit);
  }

  /** Reorder the hydrated candidates, if a reranker is configured.
   *
   * The candidates are already the surviving canonical rows, so this reorders
   * the text the researcher would actually see. Anything unexpected keeps the
   * vector order: a reranker is an improvement, never a dependency.
   *
   * @param {string} query @param {{row:any,selection:any}[]} candidates
   */
  async #reranked(query, candidates) {
    if (!this.rerank?.configured || candidates.length < 2) return candidates;
    try {
      const order = await this.rerank.order(query, candidates.map((candidate) => String(candidate.row.payload.content ?? "")));
      if (!Array.isArray(order) || order.length !== candidates.length) return candidates;
      const reordered = [];
      const used = new Set();
      for (const index of order) {
        if (!Number.isInteger(index) || index < 0 || index >= candidates.length || used.has(index)) return candidates;
        used.add(index);
        reordered.push(candidates[index]);
      }
      return reordered;
    } catch {
      return candidates;
    }
  }

  /** Detect canonical changes and index loss without manufacturing recurring duplicate jobs. */
  async reconcile(limit = 25) {
    const rows = await this.database.query(`SELECT d.user_id,d.id,s.fingerprint,s.status,s.published_at
      FROM evimed_product.documents d LEFT JOIN evimed_product.memory_index_state s
        ON s.user_id=d.user_id AND s.capsule_id=d.id
      WHERE d.kind='capsule' ORDER BY coalesce(s.verified_at,'epoch'::timestamptz),d.user_id,d.id LIMIT $1`, [limit]);
    let enqueued = 0;
    for (const row of rows.rows) {
      const snapshot = await this.snapshot(row.user_id, row.id);
      if (!snapshot) continue;
      let drift = row.fingerprint !== snapshot.fingerprint;
      if (!drift) {
        try { await this.readback(snapshot); }
        catch { drift = true; }
      }
      if (drift) {
        await this.jobs.enqueue(row.user_id, "memory-index", { capsuleId: row.id, accountCreatedAt: snapshot.generation,
          reason: row.fingerprint === snapshot.fingerprint ? "index_drift" : "canonical_change" }, {
          idempotencyKey: `memory-index:reconcile:${snapshot.fingerprint}:${row.published_at?.toISOString?.() ?? "new"}`,
          maxAttempts: 10, rearmFailed: true,
        });
        enqueued++;
      } else {
        await this.database.query("UPDATE evimed_product.memory_index_state SET verified_at=clock_timestamp() WHERE user_id=$1 AND capsule_id=$2", [row.user_id, row.id]);
      }
    }
    return { scanned: rows.rowCount, enqueued };
  }
}
