import {
  FRONTIER_CHANNELS, FRONTIER_DATE_PRECISIONS, FRONTIER_ENTRY_DEFECTS, FRONTIER_PLATFORM_LABELS_ZH, FRONTIER_PLATFORMS, FRONTIER_PROVINCES,
  FRONTIER_VOCABULARY_FALLBACKS,
} from "@evimed/domain";
import { FRONTIER_META_KEYS, bumpFrontierVersion, metaNumber, migrateFrontier } from "./frontierPersistence.mjs";

/**
 * Pulling the knowledge-source plugin into `evimed_frontier` (plan §14.4).
 *
 * Hidden knowledge:
 *
 * - Three reads, three cadences. The manifest (contract version, what this
 *   plugin build populates, the oldest `seq` it still holds) and the registry
 *   are mirrored hourly; the stream is pulled every
 *   `OPEN_SCIENCE_KNOWLEDGE_PLUGIN_POLL_MS`, page after page while the plugin
 *   says there is more. The platform never reads a source itself: the public
 *   sources page reads the mirror.
 * - One page, one transaction: the rows go in `ON CONFLICT (plugin_entry_id,
 *   revision) DO NOTHING` and the cursor moves in the same commit, so a crash
 *   between the two is impossible and a page read twice stores nothing twice.
 *   The cursor row is locked for the write and compared with the cursor the
 *   page was asked for: a second control plane that got there first wins, and
 *   this one's page is discarded rather than moving the cursor backwards.
 * - Trust, but verify (plan §14.2). The client already refused rows that break
 *   the contract's shape; here the platform's own rules run a second time: only
 *   whitelisted `facts` keys survive, each with its type; a link that is not
 *   http(s) is never stored as something a reader could click (the row is kept
 *   as `dropped` with its reason, so the defect is countable); an identity key
 *   outside the contract's ladder is dropped the same way, because cross-source
 *   dedupe is a lookup by that key.
 * - Unknown vocabulary never rejects an entry (contract rule 1). A lane the
 *   platform does not know becomes `mixed` — the screening model decides — a
 *   source type becomes `media`, and a health word is stored verbatim and
 *   served as `degraded`. Each is counted, because "the plugin started speaking
 *   a word we do not know" is a release note someone forgot to send.
 * - An entry whose source the mirror does not know makes the ingest mirror the
 *   registry again at once. If the plugin still does not list it, a placeholder
 *   row is written so the entry is kept (principle 19) — the next hourly mirror
 *   either fills it in or retires it.
 * - A registry listing with any row skipped, or with no rows at all, never
 *   retires anything: a source missing from an incomplete list is not a source
 *   the plugin retired.
 * - The plugin purges entries 30 days after delivery. A cursor that fell
 *   behind `oldest_seq_available` (the platform was down longer than that)
 *   resumes from there and counts the gap, which is the only honest thing left
 *   to do with entries nobody can deliver any more. A fresh platform starting
 *   from 0 is not a gap: it never had those entries to lose.
 * - A cursor *ahead* of the plugin's latest `seq` means the plugin's numbering
 *   went back — its database was restored from a backup, or rebuilt (review
 *   2026-10-10, D-03). Left alone, every entry the plugin numbers up to the old
 *   cursor sits behind it and is never asked for, and the status reads ok with
 *   no lag. So the cursor is rewound to the start of what the plugin holds and
 *   the stream read again; a replay stores nothing twice (the key above), the
 *   status says `cursorAhead` (degraded, `knowledge_plugin_cursor_ahead`) until
 *   the cursor has caught up, and `rewinds` counts it.
 * - A contract major the platform does not consume is refused, not guessed at:
 *   the stream is not pulled until the manifest says a compatible version
 *   again, which is re-checked on every pull until it does.
 * - A page over the client's response cap is asked for again with half the
 *   limit, down to one entry, and the limit is back once a page is stored
 *   (review 2026-10-10, D-17): the plugin bounds a page by count, the client
 *   by bytes, and one fat catch-up page must not block every source.
 * - The plugin being down costs the feed its freshness and nothing else. The
 *   pull backs off exponentially by the code the client named, up to fifteen
 *   minutes, and resumes from the stored cursor — nothing lost, nothing twice.
 * - Contract 1.5.0 (social posts): an entry may carry its channel, platform,
 *   author, stored media, the post it quotes and the platform's counts. They
 *   are stored on the entry as the client checked them; a channel or platform
 *   the domain does not know is stored as null and counted (rule 1: unknown
 *   vocabulary never rejects an entry). The pipeline copies them onto the item
 *   made from the entry. What the screening model is shown of a post — who wrote
 *   it (an organisation's account or a person's), its counts and the post it
 *   quotes — is `frontierScreenSource` / `frontierScreenExcerpt`, built from the
 *   same stored entry, inside the excerpt length the screen already has.
 *
 * @module frontierIngest
 */

/** Contract rule 1's documented fallbacks for unknown enum values, keyed by
 *  the column each lands in; the values are the domain vocabulary's. */
export const FRONTIER_FALLBACKS = Object.freeze({
  lane: FRONTIER_VOCABULARY_FALLBACKS.lane,
  source_type: FRONTIER_VOCABULARY_FALLBACKS.sourceType,
  health: FRONTIER_VOCABULARY_FALLBACKS.health,
});

const DATE_PRECISIONS = new Set(FRONTIER_DATE_PRECISIONS);
/** A defect this build does not know is dropped, not stored: defects have no
 *  fallback (the domain vocabulary says so) and the pipeline branches on them. */
const DEFECTS = new Set(FRONTIER_ENTRY_DEFECTS);
const CHANNELS = new Set(FRONTIER_CHANNELS);
const PLATFORMS = new Set(FRONTIER_PLATFORMS);
/** The identity ladder of contract rule 3; a key outside it cannot be looked up. */
const IDENTITY_KEY = /^(doi|pmid|wx|reg|fda|url):\S/;
const MAX_BACKOFF_MS = 15 * 60_000;
const MAX_UNKNOWN_VALUES = 20;
/** The code `lastError` carries while a rewound cursor is still catching up with the plugin. */
const CURSOR_AHEAD = "knowledge_plugin_cursor_ahead";
/** The codes that mean the platform cannot reach the plugin at all, as opposed
 *  to reaching it and getting something wrong back. */
const UNREACHABLE_CODES = new Set(["knowledge_plugin_unreachable", "knowledge_plugin_unauthorized", "knowledge_plugin_unconfigured"]);

/** @param {unknown} value @param {number} max */
const boundedText = (value, max) => (typeof value === "string" && value.trim() && value.length <= max ? value.trim() : undefined);
/** @param {unknown} value @param {number} min @param {number} max */
const boundedInteger = (value, min, max) => (Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max ? Number(value) : undefined);

/**
 * The contract's `Entry.facts`, each key with the type the contract gives it.
 * A key not listed here does not exist past this line; a listed key with the
 * wrong type is dropped on its own. The key set is the domain's
 * `FRONTIER_FACT_KEYS`, and a test holds the two equal: a key added there and
 * forgotten here would be dropped from every entry in silence.
 * @type {Readonly<Record<string, (value: unknown) => unknown>>}
 */
export const FRONTIER_FACT_RULES = Object.freeze({
  crossref_type: (value) => boundedText(value, 60),
  update_to: (value) => {
    if (!Array.isArray(value)) return undefined;
    const notices = value.slice(0, 20).map((notice) => {
      if (!notice || typeof notice !== "object") return null;
      const type = boundedText(/** @type {any} */ (notice).type, 40);
      const doi = boundedText(/** @type {any} */ (notice).doi, 300);
      const date = boundedText(/** @type {any} */ (notice).date, 40);
      return doi ? { ...(type ? { type } : {}), doi, ...(date ? { date } : {}) } : null;
    }).filter(Boolean);
    return notices.length ? notices : undefined;
  },
  author_count: (value) => boundedInteger(value, 0, 100_000),
  journal: (value) => boundedText(value, 300),
  issn: (value) => boundedText(value, 20),
  trial_phase: (value) => boundedText(value, 40),
  trial_status: (value) => boundedText(value, 60),
  trial_event: (value) => boundedText(value, 40),
  sponsor: (value) => boundedText(value, 300),
  recall_class: (value) => boundedText(value, 40),
  fda_application: (value) => boundedText(value, 40),
  fda_supplement: (value) => boundedText(value, 40),
  wx_biz: (value) => boundedText(value, 100),
  wx_author: (value) => boundedText(value, 200),
  wx_original: (value) => (typeof value === "boolean" ? value : undefined),
  is_correction_notice: (value) => (typeof value === "boolean" ? value : undefined),
  is_masthead: (value) => (typeof value === "boolean" ? value : undefined),
});

/**
 * The whitelisted facts of one entry, and the keys that did not survive.
 * @param {unknown} facts
 * @returns {{ facts: Record<string, unknown>, dropped: string[] }}
 */
export function whitelistFacts(facts) {
  /** @type {Record<string, unknown>} */
  const kept = {};
  /** @type {string[]} */
  const dropped = [];
  if (!facts || typeof facts !== "object" || Array.isArray(facts)) return { facts: kept, dropped };
  for (const [key, value] of Object.entries(facts)) {
    const rule = Object.hasOwn(FRONTIER_FACT_RULES, key) ? FRONTIER_FACT_RULES[key] : null;
    const checked = rule ? rule(value) : undefined;
    if (checked === undefined) dropped.push(key.slice(0, 60));
    else kept[key] = checked;
  }
  return { facts: kept, dropped };
}

/** @param {string} value */
function httpLink(value) {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch { return false; }
}

/** @param {unknown} value @param {number} max */
const clipped = (value, max) => {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
};
/** A count as the screen reads it: 12345 → 1.2万. @param {number} value */
const readableCount = (value) => (value >= 10_000 ? `${(value / 10_000).toFixed(1).replace(/\.0$/, "")}万` : String(value));

/**
 * The source line the screening model reads for an entry: the source's name and, for a post, its platform and who wrote
 * it — an organisation's account or a person's, as the plugin's registry says (contract 1.5.0). At most 120 characters,
 * the screen's own bound.
 * @param {Record<string, any>} entry a stored `evimed_frontier.entries` row @param {string} sourceName
 */
export function frontierScreenSource(entry, sourceName) {
  const author = entry?.author && typeof entry.author === "object" ? entry.author : null;
  if (!author?.name) return clipped(sourceName, 120);
  const platform = FRONTIER_PLATFORM_LABELS_ZH[entry.platform] ?? null;
  const role = author.role === "organisation" ? "机构账号" : author.role === "person" ? "个人账号" : null;
  const who = `${author.name}${author.handle ? ` @${author.handle}` : ""}${role ? `（${role}）` : ""}`;
  return clipped([sourceName, platform, who].filter(Boolean).join("｜"), 120);
}

/**
 * The excerpt the screening model reads for an entry. An entry that is not a post reads exactly as before (its summary,
 * cut to `max`); a post reads its counts first (short, and the reach of a post is part of judging it), then its text,
 * then the post it quotes, all within `max` — the quoted text gets what the post's own text leaves, at least a short line.
 * @param {Record<string, any>} entry a stored `evimed_frontier.entries` row @param {number} max
 */
export function frontierScreenExcerpt(entry, max) {
  const summary = String(entry?.summary_raw ?? "");
  const metrics = entry?.metrics && typeof entry.metrics === "object" ? entry.metrics : null;
  const quoted = entry?.quoted && typeof entry.quoted === "object" && entry.quoted.text ? entry.quoted : null;
  if (!metrics && !quoted) return summary.slice(0, max);
  const counts = metrics ? [["赞", metrics.likes], ["转发", metrics.reposts], ["回复", metrics.replies], ["浏览", metrics.views]]
    .filter(([, value]) => Number.isSafeInteger(value)).map(([label, value]) => `${label} ${readableCount(Number(value))}`).join(" · ") : "";
  const head = counts ? `【互动】${counts} ` : "";
  const quote = quoted ? ` 【引用 ${quoted.author?.handle ? `@${quoted.author.handle}` : clipped(quoted.author?.name, 40)}】` : "";
  const quoteRoom = quoted ? Math.min(clipped(quoted.text, 1000).length, Math.max(40, Math.floor((max - head.length - quote.length) / 3))) : 0;
  const own = clipped(summary, Math.max(20, max - head.length - quote.length - quoteRoom));
  return `${head}${own}${quoted ? `${quote}${clipped(quoted.text, quoteRoom)}` : ""}`.slice(0, max);
}

/**
 * The key → label maps (or key lists) of the frontier vocabulary this module
 * reads: the lanes (with `mixed`), source types, health states, read methods,
 * egresses and launch tiers.
 * @typedef {{ lanes: Record<string, string>, sourceTypes: Record<string, string>, health: Record<string, string>,
 *   access?: Record<string, string> | readonly string[], egress?: Record<string, string> | readonly string[],
 *   launchTiers?: readonly string[] }} IngestVocabulary
 */

/** @param {Record<string, string> | readonly string[] | undefined} vocabulary @returns {Set<string>} */
function keysOf(vocabulary) {
  if (!vocabulary) return new Set();
  return new Set(Array.isArray(vocabulary) ? vocabulary : Object.keys(vocabulary));
}

export class FrontierIngest {
  /**
   * @param {{ database: any, plugin: any, vocabulary: IngestVocabulary, now?: () => Date, dimension?: number,
   *   pollMs?: number, pageLimit?: number, maxPagesPerPull?: number }} options
   */
  constructor({ database, plugin, vocabulary, now = () => new Date(), dimension = 1024, pollMs = 60_000,
    pageLimit = 500, maxPagesPerPull = 20 }) {
    if (!database || !plugin || !vocabulary) throw new TypeError("The frontier ingest needs the product database, the plugin client and the vocabulary.");
    if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > 500) throw new TypeError("The frontier page limit is invalid.");
    if (!Number.isSafeInteger(maxPagesPerPull) || maxPagesPerPull < 1 || maxPagesPerPull > 1000) throw new TypeError("The frontier page budget is invalid.");
    if (!Number.isSafeInteger(pollMs) || pollMs < 1000) throw new TypeError("The frontier poll interval is invalid.");
    this.database = database;
    this.plugin = plugin;
    this.now = now;
    this.dimension = dimension;
    this.pollMs = pollMs;
    this.pageLimit = pageLimit;
    this.maxPagesPerPull = maxPagesPerPull;
    this.vocabulary = {
      lanes: keysOf(vocabulary.lanes),
      sourceTypes: keysOf(vocabulary.sourceTypes),
      health: keysOf(vocabulary.health),
      access: keysOf(vocabulary.access),
      egress: keysOf(vocabulary.egress),
      launchTiers: keysOf(vocabulary.launchTiers),
    };
    if (!this.vocabulary.lanes.has(FRONTIER_FALLBACKS.lane) || !this.vocabulary.sourceTypes.has(FRONTIER_FALLBACKS.source_type)) {
      throw new TypeError("The frontier vocabulary must hold its own fallbacks.");
    }
    /** @type {{ state: "unknown" | "compatible" | "incompatible", contract: string | null, version: string | null, checkedAt: string | null }} */
    this.compatibility = { state: "unknown", contract: null, version: null, checkedAt: null };
    /** @type {number | null} */
    this.oldestSeqAvailable = null;
    /** @type {number | null} */
    this.cursor = null;
    /** @type {number | null} */
    this.latestSeq = null;
    /** @type {string | null} */
    this.pluginHealth = null;
    /** @type {{ egress: Record<string, string>, backlog: any, lastOkFetchAt: string | null, lastNewEntryAt: string | null, rateLimited: { max: number, host: string | null } | null, modelCalls24h: number | null, hostBudget: Record<string, { used: number, cap: number }> | null, providers?: any[] | null, discovery?: any | null, at: string } | null} */
    this.pluginHealthDetail = null;
    this.lastPullAt = null;
    this.lastPullOkAt = null;
    /** @type {string | null} */
    this.lastError = null;
    this.lastMirrorAt = null;
    this.lastManifestAt = null;
    this.failures = 0;
    this.backoffUntil = 0;
    this.gaps = { count: 0, entries: 0 };
    /** The cursor found ahead of the plugin and put back (D-03): how often, and the last time's `from` → `to`. @type {{ count: number, from: number | null, to: number | null, at: string | null }} */
    this.rewinds = { count: 0, from: null, to: null, at: null };
    /** Whether a rewind's replay has not yet caught up with the plugin's latest seq. */
    this.cursorAhead = false;
    /** @type {Record<string, number>} */
    this.unknownVocabulary = {};
    /** @type {Record<string, string[]>} a few of the unknown values seen, for whoever reads the status */
    this.unknownValues = {};
    this.counters = { pulls: 0, pullFailures: 0, pages: 0, received: 0, inserted: 0, duplicates: 0, dropped: 0, invalid: 0,
      placeholders: 0, mirrors: 0, mirrorFailures: 0, factKeysDropped: 0, cursorConflicts: 0, pageShrinks: 0,
      screeningReports: 0, screeningReportFailures: 0 };
  }

  /** @param {string} vocabulary @param {unknown} value */
  #unknown(vocabulary, value) {
    this.unknownVocabulary[vocabulary] = (this.unknownVocabulary[vocabulary] ?? 0) + 1;
    const seen = this.unknownValues[vocabulary] ?? [];
    const label = String(value ?? "").slice(0, 60);
    if (!seen.includes(label) && seen.length < MAX_UNKNOWN_VALUES) seen.push(label);
    this.unknownValues[vocabulary] = seen;
  }

  async ready() { return migrateFrontier(this.database, { dimension: this.dimension }); }

  /**
   * Read the manifest and store it with its verdict (`meta.plugin_manifest`).
   * An incompatible contract is recorded, not thrown: the caller reads
   * `compatibility` and the status page says which versions disagree.
   */
  async mirrorManifest() {
    await this.ready();
    const manifest = await this.plugin.manifest();
    const at = this.now().toISOString();
    this.compatibility = {
      state: manifest.compatible ? "compatible" : "incompatible",
      contract: manifest.contract.version,
      version: manifest.plugin.version,
      checkedAt: at,
    };
    this.oldestSeqAvailable = manifest.oldest_seq_available;
    this.lastManifestAt = at;
    const stored = { manifest: { ...manifest, compatible: undefined }, compatible: manifest.compatible, fetchedAt: at };
    await this.database.query(`INSERT INTO evimed_frontier.meta(key, value, updated_at) VALUES ($1, $2::jsonb, clock_timestamp())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = clock_timestamp()`,
    [FRONTIER_META_KEYS.pluginManifest, JSON.stringify(stored)]);
    return this.compatibility;
  }

  /**
   * One registry row as the mirror stores it: vocabulary checked, fallbacks
   * applied, unknowns counted.
   * @param {Record<string, any>} source
   */
  #sourceRow(source) {
    let lane = source.lane;
    if (!lane || !this.vocabulary.lanes.has(lane)) { this.#unknown("lane", lane); lane = FRONTIER_FALLBACKS.lane; }
    let sourceType = source.source_type;
    if (!sourceType || !this.vocabulary.sourceTypes.has(sourceType)) { this.#unknown("source_type", sourceType); sourceType = FRONTIER_FALLBACKS.source_type; }
    // Stored verbatim, served as `degraded` (the schema's own comment): the
    // word is evidence of what the plugin said, and a reader needs a state.
    const health = source.health ?? FRONTIER_FALLBACKS.health;
    if (!this.vocabulary.health.has(health)) this.#unknown("health", health);
    for (const [name, value] of /** @type {const} */ ([["access", source.access], ["egress", source.egress], ["launchTiers", source.launch_tier]])) {
      const known = this.vocabulary[name];
      if (known.size && (!value || !known.has(value))) this.#unknown(name === "launchTiers" ? "launch_tier" : name, value);
    }
    return {
      id: source.id,
      name: source.name,
      homepage: source.homepage,
      lane,
      source_type: sourceType,
      access: source.access ?? "unknown",
      egress: source.egress ?? "unknown",
      authority: source.authority ?? 2,
      safety_feed: source.safety_feed === true,
      platform_produced: source.platform_produced === true,
      // Independent-source counts are by operating entity (plan §11.6); a row
      // without one counts as its own entity rather than as nobody.
      owner_entity: source.owner_entity ?? source.id,
      launch_tier: source.launch_tier ?? "P2",
      language: source.language,
      region: source.region,
      province: source.region === "CN" && FRONTIER_PROVINCES.includes(source.province) ? source.province : null,
      retired_at: source.retired_at,
      plugin_enabled: source.enabled !== false,
      plugin_health: health,
      last_ok_at: source.last_ok_at,
      last_new_entry_at: source.last_new_entry_at,
      entries_7d: source.entries_7d ?? 0,
      registry_sha256: source.registry_sha256,
    };
  }

  /**
   * Mirror the registry. Every plugin field is replaced; `selected_30d` is the
   * platform's. Sources the plugin no longer lists are retired, never deleted —
   * items still point at them (a source the plugin retires keeps its items in
   * the lists: retirement stops the collection, it does not withdraw content).
   *
   * `enabled` follows the plugin's own switch (fr-sources 2026-10-22): the
   * mirror said 753 sources were on while the plugin polled 521 — the other 232
   * are rows the plugin never reads (no selectors yet, an exit this build lacks,
   * owner exclusions), and readers saw them listed. The plugin's switch as last
   * mirrored is kept in `plugin_enabled`; when it changes, `enabled` takes it,
   * and otherwise the platform's display switch (`setSourceEnabled`) stands.
   * The first mirror after the column exists turns off what the plugin does not
   * poll and keeps every display switch that was already off. Of the 232, four
   * had ever been polled — CDE's and Fierce's, the owner's exclusions — and their
   * old items leave the lists with them.
   *
   * After the mirror, the screen's verdicts per source go back to the plugin
   * (`#reportScreening`).
   */
  async mirrorSources() {
    await this.ready();
    let listing;
    try {
      listing = await this.plugin.sources({ includeRetired: true });
    } catch (error) {
      this.counters.mirrorFailures += 1;
      throw error;
    }
    const rows = listing.sources.map((source) => this.#sourceRow(source));
    const complete = listing.skipped.length === 0 && rows.length > 0;
    const result = await this.database.transaction(async (/** @type {any} */ client) => {
      await client.query("SELECT pg_advisory_xact_lock(hashtext('evimed-frontier-mirror'))");
      // What a card shows of its source: a change of either is a change of the
      // content, and the lists' version has to move with it.
      const displayKey = (/** @type {Record<string, any>} */ row) => JSON.stringify([row.name, row.homepage ?? null, row.platform_produced, row.region ?? null, row.province ?? null]);
      const before = new Map((await client.query("SELECT id, name, homepage, platform_produced, region, province FROM evimed_frontier.sources")).rows
        .map((/** @type {any} */ row) => [row.id, displayKey(row)]));
      const displayChanged = rows.some((row) => before.has(row.id) && before.get(row.id) !== displayKey(row));
      if (rows.length) {
        await client.query(`INSERT INTO evimed_frontier.sources AS s (id, name, homepage, lane, source_type, access, egress, authority,
            safety_feed, owner_entity, launch_tier, language, region, province, retired_at, plugin_health, last_ok_at, last_new_entry_at,
            entries_7d, registry_sha256, mirrored_at, platform_produced, enabled, plugin_enabled)
          SELECT r.id, r.name, r.homepage, r.lane, r.source_type, r.access, r.egress, r.authority, r.safety_feed, r.owner_entity,
            r.launch_tier, r.language, r.region, r.province, r.retired_at, r.plugin_health, r.last_ok_at, r.last_new_entry_at, r.entries_7d,
            r.registry_sha256, clock_timestamp(), coalesce(r.platform_produced, false), r.plugin_enabled, r.plugin_enabled
          FROM jsonb_to_recordset($1::jsonb) AS r(id text, name text, homepage text, lane text, source_type text, access text,
            egress text, authority smallint, safety_feed boolean, owner_entity text, launch_tier text, language text, region text, province text,
            retired_at timestamptz, plugin_health text, last_ok_at timestamptz, last_new_entry_at timestamptz, entries_7d integer,
            registry_sha256 text, platform_produced boolean, plugin_enabled boolean)
          ON CONFLICT (id) DO UPDATE SET
            enabled = CASE WHEN s.plugin_enabled IS NULL THEN s.enabled AND EXCLUDED.plugin_enabled
                           WHEN s.plugin_enabled IS DISTINCT FROM EXCLUDED.plugin_enabled THEN EXCLUDED.plugin_enabled
                           ELSE s.enabled END,
            plugin_enabled=EXCLUDED.plugin_enabled,
            name=EXCLUDED.name, homepage=EXCLUDED.homepage, lane=EXCLUDED.lane,
            source_type=EXCLUDED.source_type, access=EXCLUDED.access, egress=EXCLUDED.egress, authority=EXCLUDED.authority,
            safety_feed=EXCLUDED.safety_feed, owner_entity=EXCLUDED.owner_entity, launch_tier=EXCLUDED.launch_tier,
            language=EXCLUDED.language, region=EXCLUDED.region, province=EXCLUDED.province, retired_at=EXCLUDED.retired_at,
            plugin_health=EXCLUDED.plugin_health, last_ok_at=EXCLUDED.last_ok_at, last_new_entry_at=EXCLUDED.last_new_entry_at,
            entries_7d=EXCLUDED.entries_7d, registry_sha256=EXCLUDED.registry_sha256, mirrored_at=EXCLUDED.mirrored_at,
            platform_produced=EXCLUDED.platform_produced`,
        [JSON.stringify(rows)]);
      }
      let retired = 0;
      if (complete) {
        retired = (await client.query(`UPDATE evimed_frontier.sources SET retired_at = clock_timestamp(), mirrored_at = clock_timestamp()
          WHERE retired_at IS NULL AND NOT (id = ANY($1::text[]))`, [rows.map((row) => row.id)])).rowCount ?? 0;
      }
      if (displayChanged) await bumpFrontierVersion(client);
      return { retired, displayChanged };
    });
    this.counters.mirrors += 1;
    this.lastMirrorAt = this.now().toISOString();
    await this.#reportScreening();
    return { mirrored: rows.length, skipped: listing.skipped.length, retired: result.retired, complete };
  }

  /**
   * The screen's verdicts per source over 14 days, back to the plugin
   * (fr-sources 2026-10-22): how many of each source's entries the screen read
   * (`promoted` or `screened-out`) and how many it judged not medical. The
   * plugin makes no content judgement; its trials of new sources and its
   * off-topic retirement read these. Best effort after the mirror: a plugin
   * without the route, or down, costs this report and nothing else (counted).
   */
  async #reportScreening() {
    if (typeof this.plugin.reportScreening !== "function") return null;
    try {
      // `selected`: what the feed selected from the source over 30 days — a source with one selected item is never
      // retired as off-topic by the plugin, however much else it sends (2026-10-22: 中国政府网 最新政策).
      const sources = (await this.database.query(`SELECT e.source_id AS id,
          count(*) FILTER (WHERE e.state IN ('screened-out', 'promoted'))::integer AS screened,
          count(*) FILTER (WHERE e.state = 'screened-out' AND e.state_reason = 'not-medical')::integer AS off_topic,
          coalesce(max(s.selected), 0)::integer AS selected
        FROM evimed_frontier.entries e
        LEFT JOIN (SELECT primary_source_id, count(*) FILTER (WHERE selected) AS selected FROM evimed_frontier.items
          WHERE first_seen_at > clock_timestamp() - interval '30 days' GROUP BY primary_source_id) s ON s.primary_source_id = e.source_id
        WHERE e.received_at > clock_timestamp() - interval '14 days'
        GROUP BY e.source_id HAVING count(*) FILTER (WHERE e.state IN ('screened-out', 'promoted')) > 0 ORDER BY e.source_id`)).rows;
      if (!sources.length) return { accepted: 0, unknown: 0 };
      const result = await this.plugin.reportScreening({ windowDays: 14, sources });
      this.counters.screeningReports += 1;
      return result;
    } catch {
      this.counters.screeningReportFailures += 1;
      return null;
    }
  }

  /**
   * The stored row for one entry: the platform's own rules applied.
   * @param {Record<string, any>} entry a contract `Entry` the client accepted
   */
  #entryRow(entry) {
    const { facts, dropped } = whitelistFacts(entry.facts);
    if (dropped.length) this.counters.factKeysDropped += dropped.length;
    let laneHint = entry.lane_hint ?? null;
    if (laneHint && !this.vocabulary.lanes.has(laneHint)) { this.#unknown("lane_hint", laneHint); laneHint = FRONTIER_FALLBACKS.lane; }
    let precision = entry.date_precision ?? "instant";
    if (!DATE_PRECISIONS.has(precision)) {
      // Not knowing how precise a date is is itself imprecision: say so.
      this.#unknown("date_precision", precision);
      precision = "inferred";
    }
    const defects = [];
    for (const defect of entry.defects ?? []) {
      if (DEFECTS.has(defect)) defects.push(defect);
      else this.#unknown("defect", defect);
    }
    /** @type {string | null} */
    let reason = null;
    if (!httpLink(entry.url) || !httpLink(entry.canonical_url)) reason = "url_scheme_invalid";
    else if (!IDENTITY_KEY.test(entry.identity_key)) reason = "identity_key_invalid";
    // Contract 1.5.0: an unknown channel or platform is stored as null and counted, never a reason to drop the entry.
    let channel = entry.channel ?? null;
    if (channel && !CHANNELS.has(channel)) { this.#unknown("channel", channel); channel = null; }
    let platform = entry.platform ?? null;
    if (platform && !PLATFORMS.has(platform)) { this.#unknown("platform", platform); platform = null; }
    return {
      plugin_entry_id: entry.entry_id,
      plugin_seq: entry.seq,
      revision: entry.revision,
      source_id: entry.source_id,
      identity_key: entry.identity_key,
      url: entry.url,
      canonical_url: entry.canonical_url,
      doi: entry.doi,
      pmid: entry.pmid,
      registry_ids: entry.registry_ids,
      title_raw: entry.title,
      summary_raw: entry.summary,
      facts,
      lang: entry.language,
      lane_hint: laneHint,
      published_at: entry.published_at,
      date_precision: precision,
      first_seen_at: entry.first_seen_at,
      content_sha256: entry.content_sha256,
      backfill: entry.backfill,
      defects,
      state: reason ? "dropped" : entry.backfill ? "backfill" : "received",
      state_reason: reason,
      channel,
      platform,
      author: entry.author ?? null,
      media: Array.isArray(entry.media) ? entry.media : [],
      quoted: entry.quoted ?? null,
      metrics: entry.metrics ?? null,
    };
  }

  /** Source ids of these entries the mirror does not hold. @param {Record<string, any>[]} entries */
  async #unknownSources(entries) {
    const ids = [...new Set(entries.map((entry) => entry.source_id))];
    if (!ids.length) return [];
    const known = new Set((await this.database.query("SELECT id FROM evimed_frontier.sources WHERE id = ANY($1::text[])", [ids]))
      .rows.map((/** @type {any} */ row) => row.id));
    return ids.filter((id) => !known.has(id));
  }

  /**
   * Store one page and move the cursor, in one transaction.
   * @param {Record<string, any>[]} rows @param {number} expected the cursor the page was asked with
   * @param {number} nextAfter @param {string[]} placeholders source ids to create first
   * @returns {Promise<{ inserted: number, conflict: boolean }>}
   */
  async #storePage(rows, expected, nextAfter, placeholders) {
    return this.database.transaction(async (/** @type {any} */ client) => {
      const locked = await client.query("SELECT value FROM evimed_frontier.meta WHERE key=$1 FOR UPDATE", [FRONTIER_META_KEYS.pluginCursor]);
      const stored = metaNumber(locked.rows[0]?.value);
      if (stored !== expected) return { inserted: 0, conflict: true };
      if (placeholders.length) {
        await client.query(`INSERT INTO evimed_frontier.sources (id, name, lane, source_type, access, egress, owner_entity, launch_tier, plugin_health)
          SELECT id, id, $2, $3, 'unknown', 'unknown', id, 'P2', $4 FROM unnest($1::text[]) AS p(id)
          ON CONFLICT (id) DO NOTHING`, [placeholders, FRONTIER_FALLBACKS.lane, FRONTIER_FALLBACKS.source_type, FRONTIER_FALLBACKS.health]);
      }
      let inserted = 0;
      if (rows.length) {
        const result = await client.query(`INSERT INTO evimed_frontier.entries (plugin_entry_id, plugin_seq, revision, source_id,
            identity_key, url, canonical_url, doi, pmid, registry_ids, title_raw, summary_raw, facts, lang, lane_hint, published_at,
            date_precision, first_seen_at, content_sha256, backfill, defects, state, state_reason, channel, platform, author, media,
            quoted, metrics)
          SELECT r.plugin_entry_id, r.plugin_seq, r.revision, r.source_id, r.identity_key, r.url, r.canonical_url, r.doi, r.pmid,
            coalesce(r.registry_ids, '{}'), r.title_raw, r.summary_raw, coalesce(r.facts, '{}'::jsonb), r.lang, r.lane_hint,
            r.published_at, r.date_precision, r.first_seen_at, r.content_sha256, r.backfill, coalesce(r.defects, '{}'), r.state,
            r.state_reason, r.channel, r.platform, r.author, coalesce(r.media, '[]'::jsonb), r.quoted, r.metrics
          FROM jsonb_to_recordset($1::jsonb) AS r(plugin_entry_id text, plugin_seq bigint, revision integer, source_id text,
            identity_key text, url text, canonical_url text, doi text, pmid text, registry_ids text[], title_raw text,
            summary_raw text, facts jsonb, lang text, lane_hint text, published_at timestamptz, date_precision text,
            first_seen_at timestamptz, content_sha256 text, backfill boolean, defects text[], state text, state_reason text,
            channel text, platform text, author jsonb, media jsonb, quoted jsonb, metrics jsonb)
          ON CONFLICT (plugin_entry_id, revision) DO NOTHING`, [JSON.stringify(rows)]);
        inserted = result.rowCount ?? 0;
      }
      if (nextAfter > stored) {
        await client.query(`UPDATE evimed_frontier.meta SET value = to_jsonb($2::bigint), updated_at = clock_timestamp() WHERE key=$1`,
          [FRONTIER_META_KEYS.pluginCursor, nextAfter]);
      }
      return { inserted, conflict: false };
    });
  }

  /** The stored cursor. */
  async #storedCursor() {
    const result = await this.database.query("SELECT value FROM evimed_frontier.meta WHERE key=$1", [FRONTIER_META_KEYS.pluginCursor]);
    return metaNumber(result.rows[0]?.value);
  }

  /**
   * A cursor behind what the plugin still holds resumes from there, and the
   * entries it skipped are counted (see the module header).
   * @param {number} cursor
   */
  async #resyncIfPurged(cursor) {
    const oldest = this.oldestSeqAvailable;
    if (oldest == null || oldest <= cursor + 1) return cursor;
    const resumed = oldest - 1;
    const moved = await this.database.transaction(async (/** @type {any} */ client) => {
      const locked = await client.query("SELECT value FROM evimed_frontier.meta WHERE key=$1 FOR UPDATE", [FRONTIER_META_KEYS.pluginCursor]);
      if (metaNumber(locked.rows[0]?.value) !== cursor) return false;
      await client.query(`UPDATE evimed_frontier.meta SET value = to_jsonb($2::bigint), updated_at = clock_timestamp() WHERE key=$1`,
        [FRONTIER_META_KEYS.pluginCursor, resumed]);
      return true;
    });
    if (!moved) return this.#storedCursor();
    if (cursor > 0) {
      this.gaps.count += 1;
      this.gaps.entries += resumed - cursor;
    }
    return resumed;
  }

  /**
   * A cursor ahead of the plugin's latest seq: the plugin's numbering went back (D-03, see the module header). The cursor
   * goes back to just below the oldest seq the plugin holds — never lower, since below it there is nothing to read and the
   * resync would count a purge gap that is not one — and the stream is read again from there. That is a write that
   * re-reads up to thirty days, so the suspicion is confirmed first: a second health answer (the first may be stale, or
   * another control plane may have outrun it a moment ago) and a fresh manifest (its oldest seq is the new start). The
   * move is a compare-and-set on the cursor, like the page store's: a second control plane that rewound first wins.
   * @param {number} cursor the stored cursor, ahead of the latest seq the plugin just reported
   * @returns {Promise<{ from: number, to: number } | null>} null when the suspicion did not hold or another puller moved the cursor
   */
  async #rewindAhead(cursor) {
    const confirmed = await this.plugin.health().catch(() => null);
    if (!confirmed || confirmed.latest_seq == null || cursor <= confirmed.latest_seq) return null;
    this.latestSeq = confirmed.latest_seq;
    await this.mirrorManifest();
    if (this.compatibility.state !== "compatible") return null;
    const to = Math.max(0, (this.oldestSeqAvailable ?? 1) - 1);
    if (to >= cursor) return null;
    const moved = await this.database.transaction(async (/** @type {any} */ client) => {
      const locked = await client.query("SELECT value FROM evimed_frontier.meta WHERE key=$1 FOR UPDATE", [FRONTIER_META_KEYS.pluginCursor]);
      if (metaNumber(locked.rows[0]?.value) !== cursor) return false;
      await client.query(`UPDATE evimed_frontier.meta SET value = to_jsonb($2::bigint), updated_at = clock_timestamp() WHERE key=$1`,
        [FRONTIER_META_KEYS.pluginCursor, to]);
      return true;
    });
    if (!moved) return null;
    this.rewinds = { count: this.rewinds.count + 1, from: cursor, to, at: this.now().toISOString() };
    return { from: cursor, to };
  }

  /**
   * One page of the stream. The plugin bounds a page by count and the client by bytes (8 MiB), so a catch-up page of long
   * full-content feeds can be over the cap however it is asked for the same way: it was, every time, and the whole feed stood
   * behind it (review 2026-10-10, D-17). On that one code the limit is halved and the page asked for again, down to a single
   * entry — which the contract's bounds always fit, so the pull still fails by its code if it does not. The caller puts the
   * limit back once the page is stored, so a stretch of ordinary pages after a fat one is read at full size again.
   * @param {number} after @param {number} limit @param {(smaller: number) => void} shrunk told the limit the page was read at
   */
  async #entriesPage(after, limit, shrunk) {
    for (;;) {
      try {
        return await this.plugin.entries({ after, limit });
      } catch (error) {
        if (/** @type {any} */ (error)?.code !== "knowledge_plugin_response_too_large" || limit <= 1) throw error;
        limit = Math.max(1, Math.floor(limit / 2));
        this.counters.pageShrinks += 1;
        shrunk(limit);
      }
    }
  }

  /** Whether a pull may run now (not inside a backoff window). */
  due() { return this.now().getTime() >= this.backoffUntil; }

  /**
   * Pull the stream from the stored cursor: pages until the plugin says there
   * is no more, at most `maxPagesPerPull` of them — the rest is the next
   * pull's.
   * @returns {Promise<Record<string, any>>}
   */
  async pull() {
    if (!this.due()) return { skipped: "backoff", retryAt: new Date(this.backoffUntil).toISOString() };
    this.counters.pulls += 1;
    this.lastPullAt = this.now().toISOString();
    const totals = { pages: 0, received: 0, inserted: 0, duplicates: 0, dropped: 0, invalid: 0 };
    try {
      await this.ready();
      if (this.compatibility.state !== "compatible") await this.mirrorManifest();
      if (this.compatibility.state !== "compatible") {
        this.lastError = "knowledge_plugin_incompatible";
        return { skipped: "incompatible", contract: this.compatibility.contract };
      }
      // Liveness and the latest seq ride along; a health failure is not a
      // pull failure — the stream itself answers for that below.
      /** What the plugin said its latest seq was in this pull; null when it could not be asked (the last answer is then stale). @type {number | null} */
      let reportedLatest = null;
      try {
        const health = await this.plugin.health();
        this.latestSeq = health.latest_seq;
        reportedLatest = health.latest_seq;
        this.pluginHealth = health.status;
        this.pluginHealthDetail = { egress: health.egress, backlog: health.backlog, lastOkFetchAt: health.last_ok_fetch_at,
          lastNewEntryAt: health.last_new_entry_at, rateLimited: health.rate_limited_1h, modelCalls24h: health.model_calls_24h ?? null,
          hostBudget: health.host_budget ?? null, providers: health.providers ?? null, discovery: health.discovery ?? null,
          at: this.now().toISOString() };
        if (!health.compatible) {
          // Upgraded under us: the manifest is the authority, read it now.
          await this.mirrorManifest();
          if (this.compatibility.state !== "compatible") {
            this.lastError = "knowledge_plugin_incompatible";
            return { skipped: "incompatible", contract: this.compatibility.contract };
          }
        }
      } catch {
        this.pluginHealth = null;
        this.pluginHealthDetail = null;
      }
      let cursor = await this.#storedCursor();
      /** @type {{ from: number, to: number } | null} */
      let rewound = null;
      if (reportedLatest != null && cursor > reportedLatest) {
        rewound = await this.#rewindAhead(cursor);
        cursor = rewound ? rewound.to : await this.#storedCursor();
      }
      cursor = await this.#resyncIfPurged(cursor);
      let remirrored = false;
      let limit = this.pageLimit;
      for (let page = 0; page < this.maxPagesPerPull; page += 1) {
        const answer = await this.#entriesPage(cursor, limit, (smaller) => { limit = smaller; });
        totals.pages += 1;
        totals.received += answer.entries.length + answer.skipped.length;
        totals.invalid += answer.skipped.length;
        let unknown = await this.#unknownSources(answer.entries);
        if (unknown.length && !remirrored) {
          remirrored = true;
          await this.mirrorSources().catch(() => null);
          unknown = await this.#unknownSources(answer.entries);
        }
        if (unknown.length) this.counters.placeholders += unknown.length;
        const rows = answer.entries.map((entry) => this.#entryRow(entry));
        const stored = await this.#storePage(rows, cursor, answer.nextAfter, unknown);
        if (stored.conflict) {
          // Another control plane moved the cursor first; its page stands.
          this.counters.cursorConflicts += 1;
          cursor = await this.#storedCursor();
          break;
        }
        totals.inserted += stored.inserted;
        totals.duplicates += rows.length - stored.inserted;
        totals.dropped += rows.filter((row) => row.state === "dropped").length;
        cursor = Math.max(cursor, answer.nextAfter);
        limit = this.pageLimit;
        if (!answer.hasMore) break;
      }
      this.cursor = cursor;
      this.counters.pages += totals.pages;
      this.counters.received += totals.received;
      this.counters.inserted += totals.inserted;
      this.counters.duplicates += totals.duplicates;
      this.counters.dropped += totals.dropped;
      this.counters.invalid += totals.invalid;
      this.failures = 0;
      this.backoffUntil = 0;
      // A rewind stays flagged until a pull that did not itself rewind ends with the cursor at the plugin's latest seq.
      if (rewound) this.cursorAhead = true;
      else if (this.cursorAhead && reportedLatest != null && cursor >= reportedLatest) this.cursorAhead = false;
      this.lastError = this.cursorAhead ? CURSOR_AHEAD : null;
      this.lastPullOkAt = this.now().toISOString();
      return { ...totals, cursor, ...(rewound ? { rewound } : {}) };
    } catch (error) {
      this.counters.pullFailures += 1;
      this.failures += 1;
      const code = typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "frontier_pull_failed";
      this.lastError = code;
      const retryAfter = Number(/** @type {any} */ (error)?.retryAfterSeconds) * 1000;
      const wait = Math.min(MAX_BACKOFF_MS, this.pollMs * 2 ** Math.min(this.failures - 1, 10));
      this.backoffUntil = this.now().getTime() + Math.max(wait, Number.isFinite(retryAfter) ? retryAfter : 0);
      throw error;
    }
  }

  /** What readiness, metrics and the status route read about the plugin. */
  status() {
    const lag = this.latestSeq != null && this.cursor != null ? Math.max(0, this.latestSeq - this.cursor) : null;
    // `degraded` also covers "not verified yet": before the first pull there
    // is no evidence the plugin answers, and `ok` would claim some.
    /** @type {"ok" | "degraded" | "unreachable" | "incompatible" | "unconfigured"} */
    let state = "ok";
    if (!this.plugin.configured) state = "unconfigured";
    else if (this.compatibility.state === "incompatible") state = "incompatible";
    else if (this.lastError && UNREACHABLE_CODES.has(this.lastError)) state = "unreachable";
    else if (this.lastError || !this.lastPullOkAt || (this.pluginHealth && this.pluginHealth !== "ok")) state = "degraded";
    return {
      state,
      contract: this.compatibility.contract,
      version: this.compatibility.version,
      compatibility: this.compatibility.state,
      pluginHealth: this.pluginHealth,
      pluginHealthDetail: this.pluginHealthDetail ?? null,
      lastPullAt: this.lastPullAt,
      lastPullOkAt: this.lastPullOkAt,
      lastError: this.lastError,
      cursor: this.cursor,
      latestSeq: this.latestSeq,
      lag,
      oldestSeqAvailable: this.oldestSeqAvailable,
      lastMirrorAt: this.lastMirrorAt,
      lastManifestAt: this.lastManifestAt,
      backoffUntil: this.backoffUntil ? new Date(this.backoffUntil).toISOString() : null,
      gaps: { ...this.gaps },
      cursorAhead: this.cursorAhead,
      rewinds: { ...this.rewinds },
      unknownVocabulary: { ...this.unknownVocabulary },
      unknownValues: Object.fromEntries(Object.entries(this.unknownValues).map(([key, values]) => [key, [...values]])),
      counters: { ...this.counters },
    };
  }
}
