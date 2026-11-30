import fs from "node:fs";

/**
 * Reordering a recall's candidates, in the control plane.
 *
 * The index ranks by vector similarity and nothing else: `find` runs the QUICK
 * retriever, which never reranks, and the endpoint that does rerank navigates
 * by directory abstracts that are never generated without a vision model — it
 * answered zero hits on our layout where `find` answered five. So the reranker
 * cannot live behind the index; it runs here, over the candidate texts a recall
 * has already hydrated from the authoritative store.
 *
 * That placement has a second property worth keeping: the text being scored is
 * the record as it exists now, not the copy the index holds, so a stale index
 * cannot influence the final order through an out-of-date abstract.
 *
 * Two things this is not. It is not a filter — it returns an order and drops
 * nothing, because which candidates reach the prompt is the caller's budget to
 * decide. And it is not required: unconfigured, or failing for any reason, it
 * returns the order it was given, so a deployment with no key and a deployment
 * whose rerank endpoint is down both answer with the vector order rather than
 * with an error.
 */

/** DashScope's native rerank path takes a different envelope from the
 *  OpenAI-compatible one, and the endpoint is the only thing that says which.
 *  This is the marker the OpenViking rerank client tests for, kept identical so
 *  that a single configured endpoint means the same thing on both sides. */
const NATIVE_PATH_MARKER = "/api/v1/services/rerank";

/**
 * What the reranker is asked to judge, unless a caller says otherwise.
 *
 * Without one, qwen3-rerank scores relevance as question answering: which
 * passage answers the query. A recall wants something else — which of the
 * researcher's stored memories bear on what they are asking now, including a
 * preference or a project fact that answers nothing. Another caller (knowledge
 * base search) passes its own instruction through `order`'s option.
 */
export const MEMORY_RERANK_INSTRUCT =
  "Given a researcher's current question, retrieve the memories they stored earlier that are relevant to it.";

/** The rerank models that read `instruct`; DashScope documents it for these
 *  only (https://help.aliyun.com/zh/model-studio/text-rerank-api), and a model
 *  outside the list is not sent a field it would at best ignore. */
const INSTRUCT_MODELS = new Set(["qwen3-rerank", "qwen3.7-text-rerank", "qwen3-vl-rerank"]);

/** @param {string} file */
function readKeyFile(file) {
  try {
    const handle = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(handle);
      if (!stat.isFile() || stat.size > 8 * 1024 + 2) return { value: "", error: "memory_rerank_key_invalid" };
      if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) return { value: "", error: "memory_rerank_key_permissions" };
      const value = fs.readFileSync(handle, "utf8").replace(/\r?\n$/, "");
      if (!value || value.includes("\u0000")) return { value: "", error: "memory_rerank_key_invalid" };
      return { value, error: null };
    } finally {
      fs.closeSync(handle);
    }
  } catch {
    return { value: "", error: "memory_rerank_key_unavailable" };
  }
}

export class MemoryRerank {
  /**
   * @param {{apiKey?:string,apiKeyFile?:string,model?:string,apiBase?:string,timeoutMs?:number,
   *   maxDocuments?:number,maxCharsPerDocument?:number,instruct?:string}} options
   * @param {{fetchImpl?:any,report?:(code:string)=>void}} [dependencies]
   */
  constructor({
    apiKey = "",
    apiKeyFile = "",
    model = "",
    apiBase = "",
    timeoutMs = 3_000,
    maxDocuments = 32,
    maxCharsPerDocument = 2_000,
    instruct = "",
  } = {}, { fetchImpl = globalThis.fetch, report = defaultReport } = {}) {
    const key = apiKeyFile ? readKeyFile(apiKeyFile) : { value: String(apiKey ?? ""), error: null };
    this.apiKey = key.value;
    this.keyError = key.error;
    this.model = String(model ?? "");
    this.apiBase = String(apiBase ?? "");
    this.timeoutMs = Math.max(100, Math.min(30_000, Number(timeoutMs) || 3_000));
    this.maxDocuments = Math.max(2, Math.min(100, Number(maxDocuments) || 32));
    this.maxCharsPerDocument = Math.max(100, Math.min(20_000, Number(maxCharsPerDocument) || 2_000));
    // This instance's task instruction (English, per qwen3-rerank's
    // documentation): the knowledge-base search builds its own reranker with one.
    // Unset, `order` asks for MEMORY_RERANK_INSTRUCT; a call may still override.
    this.instruct = String(instruct ?? "").trim();
    this.fetchImpl = fetchImpl;
    this.report = report;
    this.lastError = this.keyError;
    this.reportedError = null;
    // How often this reranker was asked, and how it answered — what
    // `/api/ops/metrics` exports (spec §13, audit 2026-09-26 M-14). A reranker
    // fails open by design, so without a count "it reranked" and "it silently
    // returned the vector order every time" look identical from outside; the
    // one-line stderr report per outage is gone with the next restart.
    this.succeeded = 0;
    /** @type {Map<string, number>} */
    this.failed = new Map();
  }

  /** The counters, for the metrics scrape: calls that reordered, and calls
   *  that kept the arriving order, by the code they failed with. A reranker
   *  that was never asked — unconfigured, or fewer than two candidates — is
   *  in neither. */
  counts() {
    return { succeeded: this.succeeded, failed: Object.fromEntries([...this.failed].sort(([left], [right]) => left.localeCompare(right))) };
  }

  /** True when there is somewhere to ask and something to ask it with. */
  get configured() {
    return Boolean(this.apiKey && this.model && this.apiBase && !this.keyError);
  }

  status() {
    return { configured: this.configured, code: this.lastError };
  }

  /**
   * The order these candidates should be delivered in.
   *
   * Returns indices into `documents`, always a complete permutation of them, so
   * a caller applies it without deciding what to do about a missing entry.
   *
   * @param {string} query
   * @param {string[]} documents
   * @param {{ instruct?: string }} [options] what to judge the documents for;
   *   the instance's own instruction, else `MEMORY_RERANK_INSTRUCT`, unless
   *   given; none when given empty
   * @returns {Promise<number[]>}
   */
  async order(query, documents, { instruct = this.instruct || MEMORY_RERANK_INSTRUCT } = {}) {
    const texts = Array.isArray(documents) ? documents : [];
    const identity = texts.map((_, index) => index);
    const scores = await this.scores(query, texts, { instruct });
    if (!scores) return identity;
    // Only the head was scored, and the tail keeps the order it arrived in. Equal scores keep the order the
    // candidates arrived in, whatever order the endpoint happened to list them in.
    const head = identity.filter((index) => scores[index] !== null)
      .sort((left, right) => /** @type {number} */ (scores[right]) - /** @type {number} */ (scores[left]) || left - right);
    return [...head, ...identity.filter((index) => scores[index] === null)];
  }

  /**
   * How relevant each of these candidates is to the query, 0 to 1, as the model scored it: one entry per
   * document, `null` past the scored head. Null as a whole when nothing was scored — unconfigured, fewer
   * than two candidates, or the call failed (counted and reported once, as `order` does), so a caller
   * that cuts by score can tell "no score" from "a low score".
   *
   * The scores are the model's own and are not calibrated across queries; a floor read off them is a
   * measured property of one model and one instruction, never a constant to reuse elsewhere.
   *
   * @param {string} query @param {string[]} documents
   * @param {{ instruct?: string }} [options]
   * @returns {Promise<(number | null)[] | null>}
   */
  async scores(query, documents, { instruct = this.instruct || MEMORY_RERANK_INSTRUCT } = {}) {
    const texts = Array.isArray(documents) ? documents : [];
    if (!this.configured || texts.length < 2) return null;
    // Only the head is scored. Bounding the request is what makes its cost and latency a property of the
    // configuration rather than of how much the researcher happens to remember.
    const head = texts.slice(0, this.maxDocuments)
      .map((text) => String(text ?? "").slice(0, this.maxCharsPerDocument));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    let response;
    try {
      response = await this.fetchImpl(this.apiBase, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(this.#body(String(query ?? "").slice(0, this.maxCharsPerDocument), head, String(instruct ?? ""))),
        signal: controller.signal,
      });
    } catch (error) {
      return this.#failOpen(error?.name === "AbortError" ? "memory_rerank_timeout" : "memory_rerank_unavailable");
    } finally {
      clearTimeout(timeout);
    }
    if (!response.ok) {
      return this.#failOpen(response.status === 401 || response.status === 403
        ? "memory_rerank_auth_failed"
        : "memory_rerank_upstream_error");
    }
    let parsed = null;
    try {
      parsed = JSON.parse(await response.text());
    } catch {
      return this.#failOpen("memory_rerank_response_invalid");
    }
    const scored = scoredIndices(parsed, head.length);
    if (!scored) return this.#failOpen("memory_rerank_response_invalid");
    this.lastError = null;
    this.reportedError = null;
    this.succeeded += 1;
    return texts.map((_, index) => (index < head.length ? scored[index] : null));
  }

  /** The two paths put the instruction in different places: top level beside
   *  `query` on the OpenAI-compatible one, under `parameters` on the native one.
   *  @param {string} query @param {string[]} documents @param {string} instruct */
  #body(query, documents, instruct) {
    const instruction = instruct && INSTRUCT_MODELS.has(this.model) ? { instruct } : {};
    return this.apiBase.includes(NATIVE_PATH_MARKER)
      ? { model: this.model, input: { query, documents }, parameters: { return_documents: false, ...instruction } }
      : { model: this.model, query, documents, top_n: documents.length, ...instruction };
  }

  /** Say once why nothing was scored; the caller keeps the order that arrived.
   *  @param {string} code @returns {null} */
  #failOpen(code) {
    this.lastError = code;
    this.failed.set(code, (this.failed.get(code) ?? 0) + 1);
    // One line per outage, not per recall: a reranker that cannot be reached
    // is asked again on every question a researcher types, and a log that
    // repeats it thousands of times hides the outage it is reporting.
    if (this.reportedError !== code) {
      this.reportedError = code;
      this.report(code);
    }
    return null;
  }
}

/** Each candidate's score by its index, or null when the answer does not cover the candidates.
 *
 * A short, padded or duplicated result is a shape surprise, not a partial
 * success: reordering only part of a list by scores that were computed for a
 * different list is how a reranker makes a recall worse than no reranker.
 *
 * @param {any} parsed @param {number} count @returns {number[]|null}
 */
function scoredIndices(parsed, count) {
  const results = Array.isArray(parsed?.output?.results)
    ? parsed.output.results
    : Array.isArray(parsed?.results) ? parsed.results : null;
  if (!Array.isArray(results) || results.length !== count) return null;
  /** @type {number[]} */
  const scores = new Array(count);
  for (const item of results) {
    const index = item?.index;
    if (!Number.isInteger(index) || index < 0 || index >= count || Object.hasOwn(scores, index)) return null;
    const score = Number(item?.relevance_score ?? item?.relevance_scores ?? 0);
    scores[index] = Number.isFinite(score) ? score : 0;
  }
  return scores;
}

/** @param {string} code */
function defaultReport(code) {
  process.stderr.write(`memory rerank unavailable: ${code}\n`);
}
