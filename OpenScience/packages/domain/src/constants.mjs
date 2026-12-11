/**
 * Algorithm constants.
 *
 * Hidden knowledge: the line between a constant and a configuration field
 * (§14 rule 11, §29.4). A number is configuration only when two deployments
 * would genuinely set it differently and the deployer knows better than the
 * designer. Retrieval-ranking weights, decay rates and dedup thresholds fail
 * that test — they are properties of the algorithm, and a deployment that
 * changes them is running a different algorithm. Budgets, periods, ceilings
 * and sampling rates pass it, and live in the control plane's `config.mjs`.
 *
 * A test asserts each of these is exported and numeric, so a later "just make
 * it configurable" has to argue with the three questions first.
 */

/** Delegation depth. A design invariant, not a knob (§10.4). */
export const MAX_DELEGATION_DEPTH = 1

/** Memory reranking weights (§19.22 A2): relevance, importance, recency, utility. */
export const MEMORY_RERANK_WEIGHTS = Object.freeze({ relevance: 3, importance: 2, recency: 1, utility: 1 })

/** Hourly recency decay for memory reranking (Generative Agents). */
export const MEMORY_RECENCY_GAMMA_PER_HOUR = 0.995

/** Session-memory strength half-life input: S(t) = S0 * e^(-dt/tau), tau in days (§19.22 A4). */
export const MEMORY_STRENGTH_TAU_DAYS = 30

/**
 * A fact is promoted from session memory to capsule after this many occurrences across runs.
 *
 * No consumer since 2026-09-20: research memory no longer holds an inference
 * back until it has been observed this often (owner ruling 2026-09-19 — it
 * takes effect at once, labelled as an inference, and fades unless seen again).
 * Kept as the spec's number for the capsule promotion it was written for.
 */
export const MEMORY_PROMOTION_MIN_OCCURRENCES = 3

/** Distinct runs a fact must appear in before promotion. */
export const MEMORY_PROMOTION_MIN_RUNS = 2

/** Successful trajectories sharing a routine before it is induced into a method (AWM). */
export const METHOD_INDUCTION_MIN_TRAJECTORIES = 3

/**
 * The embedding shortlist the consolidation pass groups from (`methodSimilarity.pairs`): each method's nearest
 * `METHOD_SIMILARITY_TOP_K` neighbours by cosine of the method text's embedding, none below `METHOD_SIMILARITY_PAIR_FLOOR`.
 * SkillPyramid's SCREEN retrieves by name, description and embedding similarity; ours had only shared words.
 *
 * The floor is a candidate floor, not a decision about relatedness: SCREEN (names and descriptions) thins the pairs and DECIDE
 * (the bodies of one group, only when the group changed) says whether two methods are related, so a pair that is let through
 * costs one reading and a pair that is kept out can never be related. It was 0.80, chosen before there was a distribution; the
 * first distribution there is — the closest pair of a production library, read off the hourly pass's `shortlist.topScore` on
 * 2026-10-25 — was 0.70, so for eleven days nothing was above the floor and no group ever formed. It is 0.50 now: 0.20 below the
 * only measured number, and still a refusal for texts that are not near each other at all. What bounds the cost is the number
 * of neighbours (five per method, so a group is at most a method and its five nearest, and the incremental pass for one changed
 * method reads exactly those), not the floor. The result of every pass carries the distribution of neighbour cosines
 * (`shortlist.p50`, `shortlist.p90`, with `topScore`) so the number is moved by data, not by a second guess.
 */
export const METHOD_SIMILARITY_PAIR_FLOOR = 0.5
export const METHOD_SIMILARITY_TOP_K = 5

/**
 * When a merge the consolidation pass built, and nobody has used, goes away (`retirementProposal`, code
 * `unproven_merge_expired`). It used to be held back until the harm test cleared it, which needs four runs that opened
 * it; with a library nobody opens, that never happened and the guard froze the whole group (production, 2026-10-12 to
 * 10-23: 705 hourly passes, no relation, no build). A merge has to be opened to be proven, so one that its runs never
 * opened is stopped: carried in `METHOD_UNPROVEN_MERGE_MIN_CARRIED` answered runs without one opening it, or
 * `METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS` days old with no use at all. Stopping is a status: one click restores it.
 * Provisional like the numbers above; half of `METHOD_UNUSED_RETIRE_LOADS` because a merge duplicates what its sources
 * already say, so nothing is lost while it waits to be opened.
 */
export const METHOD_UNPROVEN_MERGE_MIN_CARRIED = 10
export const METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS = 14

/**
 * The detector for a learned method that makes results worse: a capped
 * sequential probability-ratio test over the runs that mounted it, each run
 * bad when its deliverable was rejected.
 *
 * Since 2026-10-23 a learned method is no longer read with these numbers: its steps include the researcher's corrections,
 * which are ordinary work, so `methodHarmTest` reads `METHOD_SCIENTIFIC_HARM_TEST` below. What still reads this one is the
 * evolution module's tool-use test, where a bad outcome is a delivery the gate refused.
 *
 * Ruling of 2026-09-21, from the research behind it (Anthropic "Adding Error
 * Bars to Evals", Kohavi's online experiments, Netflix's sequential canary
 * tests, the self-improving-agent literature): no published system gates each
 * learned item on an offline A/B of full agent runs; they demote from
 * production feedback. Our own offline check could not do the job — with three
 * or four briefs no test reaches 95%, the six-cell tier was forced to
 * `inconclusive`, and the 24-cell rule, simulated on the measured variance of
 * our own cells, retired about one harmless method in six.
 *
 * Numbers: a 10% background rejection rate against a 40% harmful one, with a
 * 5% false-alarm and 20% miss target, decided by 40 runs at most; that flags a
 * 10%→40% change in about seven runs. Three runs at least, so a method's first
 * two uses — often the very runs it was learned beside — cannot decide alone.
 */
export const METHOD_HARM_TEST = Object.freeze({ baseRate: 0.1, harmRate: 0.4, alpha: 0.05, beta: 0.2, minRuns: 3, maxRuns: 40 })

/**
 * How many runs may carry a learned method's card without one of them opening its file before the method is stopped
 * (`retirementProposal`, code `never_opened`).
 *
 * A card is in the prompt of every research run the method's family reaches, and a run weighs it against the question in
 * front of it and opens the file only when it applies. A method that has been weighed twenty times and never opened is
 * not being chosen by the work this researcher does; it costs prompt room in every run (the audit of 2026-10-12 found a
 * run carrying 8.6 cards on average, 22 of the 35 on file rewordings of two lessons) and earns nothing, and the harm test
 * cannot retire it because it reads only runs that opened the method. Twenty is the count the published recipe asks before a
 * skill's outcomes may stop it. A load counts only when the model had a turn to weigh the card in
 * (`runMethodObservations`, `answered`). Stopping is a status: the method stays on its page with the reason written on it,
 * and restoring it gives it a fresh count. Zero turns the rule off (`OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS`).
 */
export const METHOD_UNUSED_RETIRE_LOADS = 20

/**
 * What a run is handed of the learned library (`selectLearnedMethods`), once the library is bigger than a prompt wants.
 *
 * SkillPyramid retrieves by the task: the few methods nearest to what is being asked, what those reuse, and a bundle that
 * fits a budget. Ours mounted the sixteen most recently approved, whatever the question was, so a card was in front of the
 * model in runs it had nothing to do with and "carried and never opened" measured the mix of questions and not the method
 * (`retirementProposal`, `never_opened`).
 *
 *  - `nearest`: how many methods the first message of a conversation pulls in by similarity. Provisional, chosen before there
 *    is a distribution of scores over a real library; a card is a few hundred bytes, so six is a bound on attention and not
 *    on cost. The count of runs each reason produced is a metric (`open_science_learning_mount_selected_total`).
 *  - `explore`: slots held for the approved method that has been in front of the model least. Without one a method that is
 *    never among the nearest never gets a chance to be opened and so can never show it works.
 *  - `abstractMax` / `functionalMax`: how many methods of a higher level may be pulled in as the dependencies of what was
 *    selected (`learning.level`: 0 atomic, 1 functional, 2 and above abstract). The atomic ones a selected method reuses are
 *    always pulled in, up to the prompt budget.
 */
export const METHOD_MOUNT = Object.freeze({ nearest: 6, explore: 1, abstractMax: 1, functionalMax: 3 })

/**
 * The same test over the other axis: the results produced while a revision of a method was read, each bad when a trusted
 * recalculation did not reproduce it or the researcher corrected it, good when a trusted recalculation did
 * (`scientificRegression`, N14).
 *
 * Not the delivery axis's numbers, on purpose. A delivery the gate rejects is rare, so 10% is a fair background rate for
 * it; a researcher asking for a change to a result they were handed is ordinary work, and treating it as rare would retire
 * methods for being read in the course of normal research. The background rate here is 25% against a 60% harmful one, with
 * the same 5% false-alarm and 20% miss targets: four results in a row that were corrected or not reproduced flag it, three
 * do not, and every trusted agreement in between takes some of the weight back. Four runs at least. These are a provisional
 * choice made before there is a distribution of corrections to read one from (the plan's own rule: a new check is observed
 * before it acts harder), and the action it licenses is the reversible one — return to the earlier body, or stop — never a
 * claim that the method caused anything.
 */
export const METHOD_SCIENTIFIC_HARM_TEST = Object.freeze({ baseRate: 0.25, harmRate: 0.6, alpha: 0.05, beta: 0.2, minRuns: 4, maxRuns: 40 })

/**
 * How many methods one account's library may hold as effective.
 *
 * The failure this bounds is not cost, it is silence: an unbounded library
 * degrades retrieval and injects the wrong method into runs that would have
 * been fine, and nothing in the run says so. The published cap is 50 and there
 * is no reason ours should differ. A library over it stops its least-used
 * methods (`libraryEvictions`) — a status with the reason written on it and
 * one click to restore, never a deletion; it used to be a proposal nobody read.
 */
export const MAX_ACTIVE_LEARNED_METHODS = 50

/** Resident capsule profile budget, in tokens (§19.7). */
export const CAPSULE_PROFILE_TOKEN_BUDGET = 1500

/** Default top-k for capsule recall assembly (§19.22 A2). */
export const CAPSULE_RECALL_TOP_K = 8

/** Near-duplicate thresholds for the analysis layer (§26.4). */
export const DEDUP_MINHASH_JACCARD = 0.8
export const DEDUP_SEMANTIC_COSINE = 0.95

/** Distillation completeness targets by depth (§26.7). */
export const OMISSION_RATE_TARGETS = Object.freeze({ deep: 0.05, structured: 0.15 })

/** QA omission-audit sampling rate by depth (§26.7). */
export const OMISSION_AUDIT_SAMPLE_RATES = Object.freeze({ deep: 1, structured: 0.2, index_only: 0, skip: 0 })

/** Source weights used when computing a capsule fact's strength (§27.3). */
export const CAPSULE_SOURCE_WEIGHTS = Object.freeze({
  explicitNote: 1,
  ownReviewComments: 0.9,
  ownProtocolOrSop: 0.9,
  ownPublication: 0.8,
  grantOrCv: 0.8,
  ownSlides: 0.7,
  editDiff: 0.7,
  rejectionReason: 0.6,
  runTrajectory: 0.6,
  runPrompt: 0.4,
  externalParaphrase: 0.3,
})

/** Nuwa scorecard floors for a persona SKILL.md (§27.3.1); a report, never a gate. */
export const PERSONA_SCORECARD_FLOORS = Object.freeze({
  mentalModelsMin: 3,
  mentalModelsMax: 7,
  honestBoundariesMin: 3,
  tensionsMin: 2,
  firstHandSourceShareMin: 0.5,
})

/** Agent Skills authoring limits a generated SKILL.md is checked against (§27.3.1). */
export const SKILL_AUTHORING_LIMITS = Object.freeze({
  maxBodyLines: 500,
  maxDescriptionChars: 1024,
  minTestScenarios: 3,
  maxReferenceDepth: 1,
  referenceTocLineThreshold: 100,
})

/** Tool-result pruning thresholds mirrored from the preset row, in Unicode code points. */
export const TOOL_RESULT_PRUNER = Object.freeze({ thresholdChars: 8192, headChars: 4096, tailChars: 1024 })

/**
 * The model provider's retry policy, written into the runtime's profile patch.
 *
 * A provider's `retryPolicy` replaces the kernel adapter's default list rather
 * than extending it, so it is written whole: the kernel's defaults (5 retries,
 * 0.5-10 s backoff, 10% jitter; EMPTY_RESPONSE, RATE_LIMIT, SERVER, TIMEOUT,
 * TRANSPORT) plus two transient failures the defaults leave out:
 * MALFORMED_RESPONSE (production 2026-09-28: a tool call whose arguments did
 * not parse ended an MR run's turn) and STREAM_CLOSED (the adapter raises it
 * when a stream ends before its final event; the model gateway is one more hop
 * where a connection can drop, and a second sample of the same request is what
 * recovers it). `@evimed/harness-port`'s tests hold the list to a superset of
 * the installed kernel's own defaults, so a code the kernel adds at a pin bump
 * cannot silently fall out of ours.
 */
/**
 * How the model gateway words its own refusal of an oversized request body. The kernel's model adapter classifies a
 * refusal by its type, code and message, and this wording is what makes it read as a context window exceeded, so the
 * kernel condenses the conversation and sends again instead of ending the turn; `@evimed/harness-port`'s tests hold it
 * to the installed kernel's own classifier.
 */
export const MODEL_GATEWAY_OVERSIZE_REFUSAL = Object.freeze({
  type: 'invalid_request_error',
  code: 'model_gateway_body_too_large',
  message: "The request is too large for the model's context window: it passes the platform's request size limit.",
})

/**
 * The native update modes the pinned kernel's DeepSeek adapter declares for a model in its own default catalogue
 * (`@deepseek-ai/dsh-llm-deepseek` DEFAULT_MODELS, 0.2.2-rc.1).
 *
 * The runtime's generated profile replaces that catalogue with one entry, so whatever the entry leaves out the model
 * loses — the class of loss that took image input on 2026-09-22. `systemPromptUpdate: in-history` lets a system prompt
 * that changed mid-conversation be appended after the history instead of rewriting the first message (the provider's
 * prefix cache survives a refreshed method or guidance); `toolUpdate: addition-only` lets a tool join a conversation
 * that has started (the kernel declares it deferred and announces it in-history) instead of the whole tool list being
 * re-sent. Verified against DeepSeek's Messages API on 2026-12-11 before it was switched on (a mid-history system
 * message and a `tool_addition` block with the tool-changes beta: HTTP 200, the update obeyed). The image build boots
 * the kernel with the same entry, which refuses a mode its schema does not know.
 */
export const DEEPSEEK_MODEL_NATIVE_UPDATES = Object.freeze({
  'deepseek-flash': Object.freeze({ systemPromptUpdate: 'in-history', toolUpdate: 'addition-only' }),
})

/**
 * What the pinned kernel's DeepSeek adapter writes on the Messages route beyond the plain conversation (`serialize`,
 * `@deepseek-ai/dsh-llm-deepseek` 0.2.2-rc.1), recorded so the model gateway admits exactly that and nothing else: the
 * roles of the messages, the content blocks a system update carries, and the beta values of the `anthropic-beta`
 * header. Re-recorded at every kernel pin move; the gateway's allowlists are read from here.
 */
export const DEEPSEEK_MESSAGES_NATIVE_SHAPES = Object.freeze({
  roles: Object.freeze(['user', 'assistant', 'system']),
  systemUpdateBlockTypes: Object.freeze(['text', 'tool_addition', 'tool_removal']),
  betas: Object.freeze(['mid-conversation-tool-changes-2026-07-01']),
})

export const MODEL_RETRY_POLICY = Object.freeze({
  maxRetries: 5,
  retryableCodes: Object.freeze(['EMPTY_RESPONSE', 'RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'MALFORMED_RESPONSE', 'STREAM_CLOSED']),
  backoff: Object.freeze({ initialDelayMs: 500, maxDelayMs: 10000, jitterRatio: 0.1 }),
})
