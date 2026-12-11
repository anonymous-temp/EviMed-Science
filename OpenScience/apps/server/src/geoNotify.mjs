import { GEO_ENGINE_LABELS_ZH, GEO_URGENT_SEVERITIES, geoAbilitiesOf, geoSignalHref } from "@evimed/domain";
import { mediaMarketConfigured } from "./mediaMarketClient.mjs";
import { notificationEventId } from "./notificationService.mjs";
import { geoSignalId } from "./geoSignals.mjs";

const POTENTIAL_RISK_NOTICE = "严重度反映潜在临床风险；仅凭回答无法判断患者是否已用药或受伤。";

/**
 * 「循证 GEO」's notices (build spec 2026-09-25 §5; plan §5.7): exactly five
 * kinds reach a person, and everything else a project does is only shown on
 * its page.
 *
 *   1. 诊断完成            info     — the baseline (or a single step's round) is measured
 *   2. 三档目标出来了       info     — the strategy run wrote its three tiers
 *   3. 首批稿件可发布       info     — the first article passed the gate with no open safety finding
 *   4. 第一次被 AI 引用     info     — an engine cited one of the project's published articles for the first time
 *   5. 讲错我方 / 安全问题  safety   — an engine said something wrong about our product, an article is
 *                                     held by a clinical-safety finding, or an outlet changed a published text
 *
 * Hidden knowledge:
 *
 * - **The title states the fact** (plan §5.7): 「DeepSeek 把玛仕度肽说成每天注射一次」,
 *   composed from the error row the measurement wrote — the engine's name,
 *   then the wrong statement as the judge recorded it. Never a code, an id or
 *   a count of internal things.
 * - **Every notice is idempotent** by a key naming its event (the round, the
 *   targets version, the error, the article), through the inbox's own
 *   idempotency: a tick that sends the same event again reads back the item it
 *   already made. A key the inbox finds holding different content (a replay
 *   after an edit to a sentence here) is taken as already sent, never as a
 *   failure that would stop the tick.
 * - **Many small errors are one line a day.** A severity S3/S4 error stands
 *   alone and at once; lower severities of one project and one day fold into
 *   one item whose title is the most severe of them (the inbox's `groupKey`).
 *   A baseline finding twenty errors is one line, not twenty.
 * - **A notice reaches the owner and the members it is for** (D-29). The owner is told every one; a member is told the ones whose
 *   work is theirs, by the abilities their roles hold (`geoAbilitiesOf`, the domain's one table): the programme's progress
 *   by those who run it (`run`, the editors), a wrong statement or an article held by a safety finding by those who look at it and
 *   those who revise it (`review` — the medical reviewer, the only member who can clear a stop — and `edit`), a published text an
 *   outlet changed by those who review (`review`). A viewer hears none. A person holding two roles is told once, and a member whose
 *   inbox refuses (or a member list that cannot be read) never takes the owner's notice with it.
 * - **Operators hear about money and machinery, users never do** (plan §3.8:
 *   「余额、对账、熔断只发管理员」). `alertOperator` writes to every operator
 *   account's inbox with severity `attention`, keyed by the event's own key;
 *   with no operator configured it only audits.
 * - A notice opens the GEO page it is about: its source is `{type:'geo',
 *   id:'<geoId>/<tab>'}` (or `<geoId>/answers/<snapshotId>`), which the web
 *   inbox and the IM link builder turn into `/app/geo/…` (`geoNoticeHref`).
 *
 * @module geoNotify
 */

/** The five user-facing kinds, by the key each notice is counted under. */
export const GEO_NOTICE_KINDS = Object.freeze(["diagnosis_done", "targets_ready", "first_publishable", "first_cited", "wrong_or_safety", "signal_discovered"]);

const SOURCE_PATH = /^[A-Za-z0-9_-]{1,80}(?:\/[A-Za-z0-9_-]{1,80}){0,2}$/;

/**
 * Where a GEO notice opens, as an app path, or null for a source id that is
 * not one this module writes.
 * @param {unknown} sourceId
 */
export function geoNoticeHref(sourceId) {
  const id = String(sourceId ?? "");
  const signal = geoSignalHref(id);
  if (signal) return signal;
  return SOURCE_PATH.test(id) ? `/app/geo/${id}` : null;
}

/** @param {string} engine */
export const geoEngineLabel = (engine) => /** @type {Record<string, string>} */ (GEO_ENGINE_LABELS_ZH)[engine] ?? engine;

/** An engine's name followed by a space when it ends in a Latin letter (「DeepSeek 把…」, 「豆包把…」). @param {string} engine */
const spacedEngine = (engine) => {
  const label = geoEngineLabel(engine);
  return /[A-Za-z0-9]$/.test(label) ? `${label} ` : label;
};

/** @param {unknown} value @param {number} max */
function clip(value, max) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  return [...text].length > max ? `${[...text].slice(0, max - 1).join("")}…` : text;
}

/** What a project is called in a notice: its brand, else its generic name. @param {any} project */
export function geoProductName(project) {
  const product = project?.product && typeof project.product === "object" ? project.product : {};
  return clip(product.brandName || product.genericName || "循证 GEO 项目", 30);
}

/**
 * The longest statement a 讲错我方 title carries. A title is one line of an inbox row — on a phone, two — so a judge's whole
 * sentence made it six; the sentence is the notice's body when the title had to shorten it.
 */
export const WRONG_OURS_TITLE_STATEMENT_MAX = 36;

/**
 * The title of a 讲错我方 notice: the fact, in the engine's name.
 * 「DeepSeek 把玛仕度肽说成每天注射一次」 when the statement is phrased as the
 * judge phrases a misstatement (「把…说成…」) or begins with the product's
 * name; otherwise 「豆包讲错玛仕度肽：…」.
 * @param {any} project @param {{ engine?: string | null, statement?: string | null }} error
 */
export function wrongOursTitle(project, error) {
  const engine = geoEngineLabel(String(error.engine ?? ""));
  const statement = clip(error.statement, WRONG_OURS_TITLE_STATEMENT_MAX).replace(/[。．.!！]+$/, "");
  const gap = /[A-Za-z0-9]$/.test(engine) ? " " : "";
  if (!statement) return `${engine}${gap}讲错了${geoProductName(project)}`;
  if (statement.startsWith("把")) return `${engine}${gap}${statement}`;
  const product = project?.product && typeof project.product === "object" ? project.product : {};
  for (const name of [product.brandName, product.genericName, ...(Array.isArray(product.aliases) ? product.aliases : [])]) {
    const word = typeof name === "string" ? name.trim() : "";
    if (word && statement.startsWith(word) && statement.length > word.length) {
      const rest = statement.slice(word.length).replace(/^[是为：:，,\s]+/, "");
      if (rest) return `${engine}${gap}把${word}说成${rest}`;
    }
  }
  return `${engine}${gap}讲错${geoProductName(project)}：${statement}`;
}

/**
 * The abilities that make a notice a member's business: the member is told when the abilities of their roles include one of these.
 * The owner holds them all.
 */
const HEARD_BY = Object.freeze({
  /** The programme's progress: those who run it. */
  progress: Object.freeze(["run"]),
  /** A wrong statement about the product, or an article a safety finding holds: those who look at it, and those who revise it. */
  correction: Object.freeze(["review", "edit"]),
  /** An outlet changed a published clinical text: those who review. */
  publishedText: Object.freeze(["review"]),
});

/** The inbox refuses a replay whose content moved; that event was sent. @param {unknown} error */
const alreadySent = (error) => /** @type {any} */ (error)?.code === "notification_idempotency_conflict";

/** @param {Date} date @param {string} timeZone */
function dayIn(date, timeZone) {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

const OPERATOR_TITLES = Object.freeze({
  order_unknown: "投放：一笔订单发送结果不明，需要人工核对",
  order_article_conflict: "投放：一篇稿件已有在投订单，另一笔订单无法恢复，需要人工结案",
  reconciliation_mismatch: "投放：对账不平，新订单已暂停",
  orders_missing_at_vendor: "投放：有订单在媒介平台查不到",
  topup_requested: "投放：媒介平台余额偏低，请充值",
  refund_not_in_balance: "投放：退款没有到账",
  refund_overdue: "投放：退款超时未到",
  price_above_reserve: "投放：订单结算价高于预留，未自动付款",
  order_unpublished: "投放：订单超时未发布",
  published_off_domain: "投放：发布链接不在媒体自己的域名上",
  market_unauthorized: "投放：媒介平台拒绝了接口密钥",
  diagnosis_empty: "测量：一轮诊断没有测到任何有效回答",
  metrics_missing: "测量：一轮测量结束已过半小时，指标还没有算出来",
  geo_probe_suspect: "测量：出现可疑回答（登录页或空白页）",
  geo_probe_engine_paused: "测量：一家 AI 引擎暂停探测",
  geo_probe_host_down: "测量：探测机连不上",
  geo_probe_busy: "测量：探测机持续繁忙，开始消耗重试次数",
  geo_probe_misconfigured: "测量：探测通道配置有误",
  geo_probe_unconfigured: "测量：探测通道没有配置，测量在排队",
});

/**
 * @param {{ notifications: { create: (userId: string, input: Record<string, any>) => Promise<any>, get?: (userId:string,id:string)=>Promise<any>, retargetEventSource?: (userId:string,key:string,change:{from:any,to:any})=>Promise<any> } | null,
 *   store: { query: (sql: string, values?: unknown[]) => Promise<{ rows: any[] }> },
 *   config?: Record<string, any>, now?: () => Date,
 *   audit?: (event: string, status: string, details: Record<string, any>) => Promise<unknown> | unknown }} dependencies
 */
export function createGeoNotifier({ notifications, store, config = {}, now = () => new Date(), audit = () => {} }) {
  if (!store) throw new TypeError("The GEO notifier needs the GEO store.");
  const timeZone = String(config.geoTimeZone || "Asia/Shanghai");
  /** @type {Record<string, number>} */
  const counts = Object.fromEntries([...GEO_NOTICE_KINDS, "operator", "members", "skipped", "failed"].map((kind) => [kind, 0]));

  /**
   * One person's inbox item. Their own refusal is their own loss: it is counted and audited, and the next person is still told. The
   * item is filed under the control-plane project only for the owner: the inbox holds an item's project to the recipient's own
   * (a foreign key on user and project), and a member's project is the owner's. The item opens the GEO page by its source either way.
   * A refusal answers `false`, never `null`: the caller tells "the inbox did not take it, try again" from "there was nothing to send".
   * @param {any} project @param {string} kind @param {Record<string, any>} input @param {string} userId @param {any} [redirectFrom] @param {any} [compatible]
   */
  async function deliver(project, kind, input, userId, redirectFrom = null, compatible = null) {
    try {
      if (compatible && notifications?.get) for (const key of compatible.keys) {
        let prior;
        try { prior = await notifications.get(userId, notificationEventId(userId, key)); }
        catch (error) { if (error?.code === 'notification_not_found') continue; throw error; }
        if (prior.source?.type !== 'geo' || ![`${project.id}/distribution`, compatible.source.id].includes(prior.source.id)) continue;
        const redirected = prior.source.id === compatible.source.id ? prior : await notifications.retargetEventSource?.(userId, key, { from: prior.source, to: compatible.source });
        counts[kind] = (counts[kind] ?? 0) + 1;
        return redirected ?? prior;
      }
      if (redirectFrom && notifications?.retargetEventSource && input.idempotencyKey) {
        let original = redirectFrom;
        if (notifications.get) {
          try {
            const previous = await notifications.get(userId, notificationEventId(userId, input.idempotencyKey));
            if (previous.source?.type === 'geo' && previous.source.id.startsWith(`${project.id}/answers/`)) original = previous.source;
          } catch (error) { if (error?.code !== 'notification_not_found') throw error; }
        }
        const redirected = await notifications.retargetEventSource(userId, input.idempotencyKey, { from: original, to: input.source });
        if (redirected) { counts[kind] = (counts[kind] ?? 0) + 1; return redirected; }
      }
      const item = await /** @type {NonNullable<typeof notifications>} */ (notifications).create(userId, {
        noticeType: "notify",
        actions: [{ id: "open", label: "打开", style: "primary" }],
        projectId: userId === String(project.userId) ? project.projectId : null,
        ...input,
      });
      counts[kind] = (counts[kind] ?? 0) + 1;
      return item;
    } catch (error) {
      if (alreadySent(error)) return true;
      counts.failed += 1;
      await audit("geo.notice", "failed", { userId, projectId: project.projectId,
        code: typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "notification_unavailable", detail: kind });
      return false;
    }
  }

  /**
   * The members of a project, other than its owner, whose roles hold one of the abilities a notice is for, each once however many
   * roles they hold. A member list that cannot be read is audited and means no member: the owner's notice does not wait for it.
   * @param {any} project @param {readonly string[]} abilities
   * @returns {Promise<string[]>}
   */
  async function membersFor(project, abilities) {
    if (typeof /** @type {any} */ (store).memberRows !== "function") return [];
    try {
      /** @type {Map<string, string[]>} */
      const held = new Map();
      for (const row of await /** @type {any} */ (store).memberRows(project.id)) held.set(String(row.userId), [...(held.get(String(row.userId)) ?? []), String(row.role)]);
      return [...held].filter(([userId, roles]) => userId !== String(project.userId) && geoAbilitiesOf(roles).some((ability) => abilities.includes(ability)))
        .map(([userId]) => userId);
    } catch (error) {
      counts.failed += 1;
      await audit("geo.notice", "failed", { userId: project.userId, projectId: project.projectId,
        code: typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "geo_members_unreadable", detail: "members" });
      return [];
    }
  }

  /**
   * A notice to the owner and to the members it is for (`HEARD_BY`). The answer is the owner's.
   * @param {any} project @param {string} kind @param {Record<string, any>} input @param {readonly string[]} abilities the abilities that make it a member's business
   * @param {any} [redirectFrom] @param {any} [compatible]
   */
  async function send(project, kind, input, abilities, redirectFrom = null, compatible = null) {
    if (!notifications) { counts.skipped += 1; return null; }
    const owner = await deliver(project, kind, input, String(project.userId), redirectFrom, compatible);
    for (const userId of await membersFor(project, abilities)) {
      if (await deliver(project, kind, input, userId, redirectFrom, compatible)) counts.members += 1;
    }
    return owner;
  }

  /** @param {string} geoId @param {string} tab @param {string} [item] */
  const source = (geoId, tab, item) => ({ type: "geo", id: item ? `${geoId}/${tab}/${item}` : `${geoId}/${tab}` });
  const textChangeCompatibility = async (project, orderId, origin = null) => {
    const first = (await store.query(`SELECT e.id FROM evimed_geo.order_events e JOIN evimed_geo.orders o ON o.id=e.order_id
      WHERE o.geo_project_id=$1 AND o.id=$2 AND e.detail->>'reason'='text_changed' ORDER BY e.at,e.id LIMIT 1`, [project.id, orderId])).rows[0];
    if (!first || origin != null && first.id !== origin) return null;
    const id = geoSignalId(project.id, 'order_anomaly', orderId, `text:${first.id}`);
    return { keys: [`geo:order:${orderId}:text_changed`, `geo:${project.id}:signal:${id}`], source: source(project.id, 'signals', id) };
  };

  const notifier = {
    counts,

    /** A persisted versioned finding. Ordinary page sightings stay in history; the existing first-cited milestone remains singular. */
    async signal(project, row) {
      const signal = row.payload;
      if (signal.kind === "citation_observed" || signal.kind === "group_changed") return Promise.resolve(null);
      const safety = signal.kind === "error_observed" || signal.kind === "source_changed" || signal.basis.changedText;
      const folded = signal.kind === "error_observed" && !GEO_URGENT_SEVERITIES.includes(String(signal.basis.severity));
      let notificationKey = signal.basis.notificationKey;
      const compatible = signal.kind === 'order_anomaly' && signal.basis.changedText && signal.basis.eventId
        ? await textChangeCompatibility(project, signal.basis.orderId, signal.basis.eventId) : null;
      // Older immutable signal rows predate the compatible notification key.
      // Derive it from the same authoritative first episode without rewriting history.
      if (!notificationKey && signal.kind === "order_anomaly" && signal.basis.changedText && signal.basis.eventId) {
        if (compatible) notificationKey = compatible.keys[0];
      }
      return send(project, "signal_discovered", {
        title: signal.kind === "error_observed" ? wrongOursTitle(project, signal.basis) : clip(signal.title, 100), body: signal.kind === "source_changed" ? "查看本次变化关联的结论和稿件版本，选择要处理的范围。" : signal.kind === "error_observed" ? `查看原始记录、当前状态和可执行的下一步。\n${POTENTIAL_RISK_NOTICE}` : "查看原始记录、当前状态和可执行的下一步。",
        severity: safety ? "safety" : "attention", source: source(project.id, "signals", row.id),
        idempotencyKey: notificationKey ?? `geo:${project.id}:signal:${row.id}`,
        ...(folded ? { groupKey: `geo-wrong:${project.id}:${dayIn(new Date(signal.detectedAt), timeZone)}` } : {}),
      }, signal.kind === "order_anomaly" && signal.basis.changedText ? HEARD_BY.publishedText : safety ? HEARD_BY.correction : HEARD_BY.progress,
      signal.kind === "error_observed" && signal.basis.snapshotId ? source(project.id, "answers", signal.basis.snapshotId)
        : signal.kind === "order_anomaly" && signal.basis.changedText && notificationKey ? source(project.id, "distribution") : null, compatible);
    },

    /** 1. 诊断完成. @param {any} project @param {{ roundId: string, engines: number, answers: number, wrongOurs: number }} facts */
    diagnosisDone(project, { roundId, engines, answers, wrongOurs }) {
      const wrong = wrongOurs > 0 ? `，发现 ${wrongOurs} 处讲错我方` : "";
      return send(project, "diagnosis_done", {
        title: `${geoProductName(project)}：诊断完成`,
        body: `${engines} 家 AI 引擎、${answers} 次回答已经测完${wrong}。`,
        severity: "info", source: source(project.id, "diagnosis"), idempotencyKey: `geo:${project.id}:diagnosis:${roundId}`,
      }, HEARD_BY.progress);
    },

    /**
     * 1'. The diagnosis measured nothing — said plainly instead of 「诊断完成」,
     * with what the user can do once operators have looked.
     * @param {any} project @param {{ roundId: string }} facts
     */
    diagnosisEmpty(project, { roundId }) {
      return send(project, "diagnosis_done", {
        title: `${geoProductName(project)}：诊断没有测到回答`,
        // The way to measure again is the overview's 「需要你」 row of the failed step (「接着做」): the notice opens there and names it.
        body: "这一轮没有从任何 AI 拿到有效回答，平台已在处理。测量恢复后，在项目总览的“需要你”里点“接着做”重新测一轮。",
        severity: "attention", source: source(project.id, "overview"), idempotencyKey: `geo:${project.id}:diagnosis-empty:${roundId}`,
      }, HEARD_BY.progress);
    },

    /** 2. 三档目标出来了. @param {any} project @param {{ version: number, suggestedBudgetCny: number | null }} facts */
    targetsReady(project, { version, suggestedBudgetCny }) {
      const budget = suggestedBudgetCny ? `，档${project.tier}建议投放预算 ¥${Math.round(suggestedBudgetCny).toLocaleString("zh-CN")}` : "";
      return send(project, "targets_ready", {
        title: `${geoProductName(project)}：三档目标出来了`,
        body: `信源分析、每个引擎的预期和三档目标已经写好${budget}。`,
        severity: "info", source: source(project.id, "sources"), idempotencyKey: `geo:${project.id}:targets:${version}`,
      }, HEARD_BY.progress);
    },

    /** 3. 首批稿件可发布. @param {any} project @param {{ count: number, budgetSet: boolean }} facts */
    firstPublishable(project, { count, budgetSet }) {
      // What the reader can do next. Without a media market on this
      // deployment no budget places anything, so none is asked for.
      const market = mediaMarketConfigured(config);
      const next = !market ? "可以在“行动”里查看；投放渠道接通后才能投放。" : budgetSet ? "会在预算内自动投放。" : "设置投放预算后会自动投放。";
      return send(project, "first_publishable", {
        title: `${geoProductName(project)}：首批稿件可发布`,
        body: `${count} 篇稿件可以发布了，${next}`,
        severity: "info", source: source(project.id, market && !budgetSet ? "distribution" : "content"), idempotencyKey: `geo:${project.id}:first-publishable`,
      }, HEARD_BY.progress);
    },

    /** 4. 第一次被 AI 引用. @param {any} project @param {{ engine: string, title: string | null }} facts */
    firstCited(project, { engine, title }) {
      return send(project, "first_cited", {
        title: `${spacedEngine(engine)}第一次引用了${title ? `《${clip(title, 40)}》` : "投放的稿件"}`,
        body: `${geoProductName(project)}：投放的稿件出现在 AI 回答的引用里。`,
        severity: "info", source: source(project.id, "monitoring"), idempotencyKey: `geo:${project.id}:first-cited`,
      }, HEARD_BY.progress);
    },

    /**
     * 5a. 讲错我方, from the error row. S3/S4 alone; lower severities of one
     * project and day fold into one item led by the most severe.
     * @param {any} project @param {any} error a row of `evimed_geo.errors` (snake or camel case)
     * @param {{ key?: string | null }} [options] the event's own key (the measurement's
     *   `geo:wrong_ours:<id>:first`, or `…:seen:<snapshot>` for an error back after it closed)
     */
    async wrongOurs(project, error, { key = null } = {}) {
      if (error?.judgment_state === "withdrawn" || error?.judgmentState === "withdrawn") return null;
      const row = normalizedError(error);
      const idempotencyKey = key || `geo:wrong_ours:${row.id}:first`;
      const target = row.snapshotId ? source(project.id, "answers", row.snapshotId) : source(project.id, "diagnosis");
      const evidence = row.evidenceQuote ? `依据：“${clip(row.evidenceQuote, 200)}”` : "点开看这条回答和依据。";
      // The title shortens a long statement; the whole sentence is then the first line of the body.
      const whole = clip(row.statement, 200);
      const body = `${[...whole.replace(/[。．.!！]+$/, "")].length > WRONG_OURS_TITLE_STATEMENT_MAX ? `${whole}\n${evidence}` : evidence}\n${POTENTIAL_RISK_NOTICE}`;
      if (GEO_URGENT_SEVERITIES.includes(String(row.severity))) {
        return send(project, "wrong_or_safety", {
          title: wrongOursTitle(project, row), body, severity: "safety", source: target, idempotencyKey,
        }, HEARD_BY.correction);
      }
      const day = dayIn(row.createdAt ? new Date(row.createdAt) : now(), timeZone);
      const same = await store.query(`SELECT id, engine, statement, severity FROM evimed_geo.errors
        WHERE geo_project_id = $1 AND judgment_state='active' AND status <> 'closed' AND (severity IS NULL OR severity <> ALL($2::text[]))
          AND created_at >= $3::timestamptz AND created_at < $3::timestamptz + interval '1 day'
        ORDER BY severity DESC NULLS LAST, created_at, id LIMIT 50`, [project.id, [...GEO_URGENT_SEVERITIES], zonedMidnight(day, timeZone)])
        .then((result) => result.rows).catch(() => []);
      const lead = same[0] ?? row;
      const others = Math.max(0, same.length - 1);
      return send(project, "wrong_or_safety", {
        title: `${wrongOursTitle(project, normalizedError(lead))}${others ? `（另有 ${others} 处）` : ""}`,
        body, severity: "safety", source: others ? source(project.id, "diagnosis") : target,
        groupKey: `geo-wrong:${project.id}:${day}`, idempotencyKey,
      }, HEARD_BY.correction);
    },

    /** 5b. An article held by a clinical-safety finding (the second human stop). @param {any} project @param {{ id: string, title?: string | null }} article */
    articleSafety(project, article) {
      return send(project, "wrong_or_safety", {
        title: `${article.title ? `《${clip(article.title, 40)}》` : "一篇稿件"}有临床安全问题，暂不投放`,
        body: "看过之后，改稿或在内容页放行。",
        severity: "safety", source: source(project.id, "content"), idempotencyKey: `geo:article-safety:${article.id}`,
      }, HEARD_BY.correction);
    },

    /**
     * 5c. An outlet changed a published text (the market's `notify`,
     * `published_text_changed`). The project is read by its id.
     * @param {{ userId?: string, geoProjectId?: string, orderId?: string, articleId?: string, mediaName?: string, changed?: string[], idempotencyKey?: string }} event
     */
    async textChanged(event) {
      // The market's one `notify` hook also carries an order whose send outcome stayed unknown past the owner's threshold (geoMarket.mjs
      // `escalateUnknown`, E2 Liveness-4): told to the owner once, as it holds their budget.
      if (/** @type {any} */ (event)?.type === "order_unknown") return notifier.orderUnknown(event);
      const project = await projectRow(store, event.geoProjectId, event.userId);
      if (!project) return null;
      const article = event.articleId
        ? (await store.query(`SELECT title FROM evimed_geo.articles WHERE geo_project_id = $1 AND id = $2`, [project.id, event.articleId])).rows[0] : null;
      const changed = (Array.isArray(event.changed) ? event.changed : []).map((text) => clip(text, 30)).filter(Boolean).slice(0, 5);
      const compatible = event.orderId ? await textChangeCompatibility(project, event.orderId) : null;
      return send(project, "wrong_or_safety", {
        title: `${clip(event.mediaName || "媒体", 20)}改动了已发布的${article?.title ? `《${clip(article.title, 40)}》` : "稿件"}`,
        body: changed.length ? `和交稿不一致：${changed.join("、")}。已要求媒体改回。` : "和交稿不一致，已要求媒体改回。",
        severity: "safety", source: source(project.id, "distribution"),
        idempotencyKey: String(event.idempotencyKey || `geo:order:${event.orderId}:text_changed`),
      }, HEARD_BY.publishedText, null, compatible);
    },

    /**
     * 5d. A media order whose send outcome is still unknown after the owner's threshold: the money stays counted as spent until it is
     * settled, which the platform is checking. Told once per order, to the owner.
     * @param {{ userId?: string, geoProjectId?: string, orderId?: string, idempotencyKey?: string }} event
     */
    async orderUnknown(event) {
      const project = await projectRow(store, event.geoProjectId, event.userId);
      if (!project) return null;
      return send(project, "wrong_or_safety", {
        title: "一笔媒体投放还没有确认结果",
        body: "下单时没收到媒体平台的答复，这笔费用先按已花出记在预算里。平台正在核对，结果确定后预算会自动更新。",
        severity: "attention", source: source(project.id, "distribution"),
        idempotencyKey: String(event.idempotencyKey || `geo:order:${event.orderId}:unknown:owner`),
      }, []);
    },

    /**
     * The measurement package's `notify` hook. An event naming an error is a
     * 讲错我方 notice read from the error row; the market's text change is
     * 5c; an event about the machinery (an engine paused, the probe host
     * down) goes to operators only.
     *
     * For an error it answers `false` exactly when the owner's inbox refused
     * the notice, and the measurement then leaves the error unnotified to try
     * again. Anything else — the item, an earlier delivery of the same key, no
     * inbox on this deployment, or an error or project that is gone — is
     * final. Before 2026-10-25 a refusal answered `null` like the rest, and an
     * S3/S4 notice the inbox did not take was recorded as told.
     * @param {Record<string, any>} event
     */
    async measurement(event) {
      if (event?.type === "published_text_changed") return notifier.textChanged(event);
      const errorId = typeof event?.errorId === "string" ? event.errorId : null;
      if (errorId) {
        const row = (await store.query(`SELECT * FROM evimed_geo.errors WHERE id = $1 AND judgment_state='active'`, [errorId])).rows[0];
        if (!row) return null;
        const project = await projectRow(store, row.geo_project_id, row.user_id);
        return project ? notifier.wrongOurs(project, row, { key: typeof event.idempotencyKey === "string" ? event.idempotencyKey : null }) : null;
      }
      return notifier.alertOperator(event ?? {});
    },

    /**
     * Money and machinery, for operators only (the market's and the
     * measurement's alerts).
     * @param {Record<string, any>} event
     */
    async alertOperator(event) {
      const type = String(event?.type ?? event?.kind ?? "");
      const title = /** @type {Record<string, string>} */ (OPERATOR_TITLES)[type] ?? "循证 GEO 后台需要人工处理";
      const key = String(event?.idempotencyKey || `geo-op:${type}:${dayIn(now(), timeZone)}`);
      const operators = (config.operatorUsers ?? []).map(String).filter(Boolean);
      await audit("geo.operator.alert", "reported", { code: type || "unknown", detail: key });
      if (!notifications || !operators.length) { counts.skipped += 1; return null; }
      for (const operatorId of operators) {
        try {
          await notifications.create(operatorId, {
            noticeType: "notify", title, body: operatorBody(event), severity: "attention",
            source: { type: "system", id: `geo-operator:${type || "alert"}` }, idempotencyKey: `geo-op:${key}`,
          });
          counts.operator += 1;
        } catch (error) {
          if (!alreadySent(error)) counts.failed += 1;
        }
      }
      return null;
    },
  };
  return notifier;
}

/** The midnight that begins a zoned day, as an ISO instant. @param {string} day YYYY-MM-DD @param {string} timeZone */
function zonedMidnight(day, timeZone) {
  const [year, month, date] = day.split("-").map(Number);
  const utc = Date.UTC(year, month - 1, date);
  // The zone's offset at that moment, read back from the formatter.
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(utc)).map((part) => [part.type, part.value]));
  const shown = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
  return new Date(utc - (shown - utc)).toISOString();
}

/** An error row, whichever case it came in. @param {any} row */
function normalizedError(row) {
  return {
    id: String(row?.id ?? ""),
    engine: row?.engine ?? null,
    statement: row?.statement ?? null,
    severity: row?.severity ?? null,
    evidenceQuote: row?.evidence_quote ?? row?.evidenceQuote ?? null,
    snapshotId: row?.last_snapshot_id ?? row?.lastSnapshotId ?? row?.snapshotId ?? row?.first_snapshot_id ?? null,
    createdAt: row?.created_at ?? row?.createdAt ?? null,
  };
}

/** @param {{ query: Function }} store @param {unknown} geoProjectId @param {unknown} [userId] */
async function projectRow(store, geoProjectId, userId) {
  if (typeof geoProjectId !== "string" || !geoProjectId) return null;
  const row = (await store.query(`SELECT id, user_id, project_id, product, tier FROM evimed_geo.projects WHERE id = $1 AND deleted_at IS NULL`,
    [geoProjectId])).rows[0];
  if (!row || (userId != null && String(row.user_id) !== String(userId))) return null;
  return { id: String(row.id), userId: String(row.user_id), projectId: String(row.project_id), product: row.product ?? {}, tier: String(row.tier) };
}

/**
 * Where an operator handles an alert, by what it is about (G21, 2026-09-26:
 * every alert — an engine logged out on the probe host included — said to
 * handle it in the GEO placement account). The probe host's engines are
 * browser tabs logged in by a person; the market is the placement account.
 */
const OPERATOR_WHERE = Object.freeze({
  probeEngine: "在探测机上重新登录这家 AI，或重开它的标签页；恢复后会自动续测。",
  probeHost: "检查探测机是否在线、有没有卡在某个页面。",
  probeConfig: "检查探测通道的地址和密钥配置。",
  measurement: "检查探测通道和这一轮的测量任务。",
  market: "在“循证 GEO”的投放账户里处理。",
});

/** @param {string} type */
function operatorWhere(type) {
  if (["geo_probe_engine_paused", "geo_probe_suspect"].includes(type)) return OPERATOR_WHERE.probeEngine;
  if (["geo_probe_host_down", "geo_probe_busy"].includes(type)) return OPERATOR_WHERE.probeHost;
  if (["geo_probe_misconfigured", "geo_probe_unconfigured"].includes(type)) return OPERATOR_WHERE.probeConfig;
  if (["diagnosis_empty", "metrics_missing"].includes(type)) return OPERATOR_WHERE.measurement;
  return OPERATOR_WHERE.market;
}

/**
 * What an operator alert says beyond its title: the amounts and counts it
 * carries, never a key, and where to handle it.
 * @param {Record<string, any>} event
 */
export function operatorBody(event) {
  const parts = [];
  if (event.day) parts.push(`日期 ${event.day}`);
  if (Number.isFinite(Number(event.amountCny)) && event.amountCny != null) parts.push(`金额 ¥${Number(event.amountCny).toFixed(2)}`);
  if (Number.isFinite(Number(event.diff)) && event.diff != null) parts.push(`差额 ¥${Number(event.diff).toFixed(2)}`);
  if (Number.isFinite(Number(event.balance)) && event.balance != null) parts.push(`余额 ¥${Number(event.balance).toFixed(2)}`);
  if (Array.isArray(event.orderIds)) parts.push(`${event.orderIds.length} 笔订单`);
  if (event.engine) parts.push(`引擎 ${geoEngineLabel(String(event.engine))}`);
  const where = operatorWhere(String(event?.type ?? event?.kind ?? ""));
  return parts.length ? `${parts.join("，")}。${where}` : where;
}
