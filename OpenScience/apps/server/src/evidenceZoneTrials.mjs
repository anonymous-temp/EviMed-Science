/**
 * A bounded reading of ClinicalTrials.gov for one evidence zone. The shared registry client owns HTTP,
 * retries and source normalization; this adapter only selects records and counts the records it read.
 * No inferred global pipeline, cross-trial ranking, stored snapshot or clinical recommendation is produced.
 */

const REGISTRY = "clinicaltrials.gov";
const SEARCH_LIMIT = 30;
const DETAIL_LIMIT = 12;
const RESULT_VALUE_LIMIT = 36;
const ALIASES_PER_CONCEPT = 6;
const NCT = /^NCT\d{8}$/;
const SOURCE_PREFIX = "https://clinicaltrials.gov/study/";
const BASE_LIMITATIONS = [
  "范围仅限 ClinicalTrials.gov；最多检索 30 个候选并读取 12 项登记详情，不代表全球研发管线或完整证据检索。",
  "阶段与状态数量仅统计本次成功读取并按注册号去重的登记；同一试验的多篇报道不重复计数。",
  "登记终点不等于已公布结果，不同研究的字段并列不表示可直接比较疗效。",
];

/** @param {unknown} value @returns {string | null} */
const text = value => typeof value === "string" && value.trim() ? value.trim() : null;
/** @param {unknown} value @returns {number | null} */
const numeric = value => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
/** Preserve zero, precision and qualifiers as posted by the registry.
 * @param {unknown} value */
const registryValue = value => typeof value === "number" && Number.isFinite(value) ? String(value) : text(value);
/** @param {unknown} value @returns {string[] | null} */
const strings = value => Array.isArray(value) ? value.map(text).filter(/** @returns {entry is string} */ entry => entry !== null) : null;
/** @param {unknown} value @returns {Record<string, any>} */
const object = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};

/** Each title concept must have at least one registry-compatible term.
 * @param {string[][]} groups */
function registryTopicGroups(groups) {
  if (!groups.length || groups.length > 4) return [];
  const selected = groups.map(group => [...new Map((strings(group) ?? []).map(word => [word.toLowerCase(), word])).values()]
    .filter(word => /^[A-Za-z0-9][A-Za-z0-9 ()+.,/-]{1,99}$/.test(word) && /[A-Za-z]{2}/.test(word)
      && !/^(?:research|trial|trials|study|studies|drug|drugs|treatment|therapy|news|pipeline)$/i.test(word)).slice(0, ALIASES_PER_CONCEPT));
  return selected.some(group => !group.length) ? [] : selected;
}

/** @param {string[][]} groups */
function topicQuery(groups) {
  return groups.map(group => `(${group.slice(0, 3).map(word => `"${word}"`).join(" OR ")})`).join(" AND ");
}

/** @param {string} value */
const tokens = value => value.normalize("NFKC").toLowerCase().match(/[a-z0-9]+\+?/g) ?? [];

/** Match topic concepts in the study's own title, conditions, keywords and interventions.
 * @param {any} answer @param {string[][]} groups */
function hasRegistryTopic(answer, groups) {
  const protocol = object(object(object(answer?.record).reduced).protocolSection);
  const identification = object(protocol.identificationModule);
  const conditions = object(protocol.conditionsModule);
  const arms = object(protocol.armsInterventionsModule);
  const fields = [
    text(identification.briefTitle), text(identification.officialTitle),
    ...(strings(conditions.conditions) ?? []), ...(strings(conditions.keywords) ?? []),
    ...(Array.isArray(arms.interventions) ? arms.interventions.flatMap(intervention =>
      [text(intervention?.name), ...(strings(intervention?.otherNames) ?? [])]) : []),
  ].filter(/** @returns {value is string} */ value => value !== null).map(value => new Set(tokens(value)));
  return groups.every(group => group.some(term => {
    const words = tokens(term);
    return fields.some(field => words.every(word => field.has(word)));
  }));
}

/** Keep the registry client's quoted arm measurements and their original precision and qualifiers.
 * Group IDs, categories and denominators belong to a specific reported outcome, not the whole trial.
 * @param {any} answer @param {string} registryId */
function reportedResults(answer, registryId) {
  const measures = answer.record.reduced.resultsSection?.outcomeMeasuresModule?.outcomeMeasures;
  if (answer.record.reduced.hasResults !== true || !Array.isArray(measures)) return null;
  const outcomes = new Map();
  let count = 0;
  for (const item of answer.extractions ?? []) {
    if (item.sourceRef !== `ctgov:${registryId}` || item.valueSource !== "extracted" || !Number.isFinite(item.value)) continue;
    const path = item.locator?.path;
    const indexes = /^resultsSection\.outcomeMeasuresModule\.outcomeMeasures\[(\d+)\]\.classes\[(\d+)\]\.categories\[(\d+)\]\.measurements\[(\d+)\]\.value$/.exec(path);
    if (!indexes) continue;
    const [, measureIndex, classIndex, categoryIndex, measurementIndex] = indexes;
    const measure = measures[Number(measureIndex)];
    const measurement = measure?.classes?.[classIndex]?.categories?.[categoryIndex]?.measurements?.[measurementIndex];
    if (!text(measure?.title) || !measurement?.groupId || !text(item.arm) || item.quote !== `${path}: ${measurement.value}`) continue;
    count++;
    if (count > RESULT_VALUE_LIMIT) continue;
    if (!outcomes.has(measureIndex)) {
      outcomes.set(measureIndex, {
        title: measure.title, timeFrame: text(measure.timeFrame), statistic: text(measure.paramType),
        unit: text(measure.unitOfMeasure), dispersion: text(measure.dispersionType),
        population: text(measure.populationDescription), values: [],
      });
    }
    outcomes.get(measureIndex).values.push({
      path, group: item.arm, strata: [text(item.detail?.class), text(item.detail?.category)].filter(Boolean),
      value: String(measurement.value), spread: registryValue(measurement.spread),
      lower: registryValue(measurement.lowerLimit), upper: registryValue(measurement.upperLimit),
      groupTotals: (Array.isArray(measure.denoms) ? measure.denoms : []).flatMap(denom =>
        (Array.isArray(denom?.counts) ? denom.counts : []).flatMap(entry => {
          const value = registryValue(entry?.value);
          return value && entry.groupId === measurement.groupId ? [{ value, unit: text(denom.units) }] : [];
        })),
    });
  }
  return { outcomes: [...outcomes.values()], count };
}

/** @param {any} struct */
function registryDate(struct) {
  return text(struct?.date) ? { date: struct.date, type: text(struct.type) } : null;
}

/** @param {any} answer @param {string} expectedId @param {string} queriedAt @param {boolean} includeOutcomeValues */
function trialRecord(answer, expectedId, queriedAt, includeOutcomeValues) {
  const source = object(answer?.record);
  const raw = object(source.reduced);
  const protocol = object(raw.protocolSection);
  const identification = object(protocol.identificationModule);
  if (answer?.status !== "ok" || identification.nctId !== expectedId || answer?.precedent?.registryId !== expectedId) return null;
  const design = object(protocol.designModule);
  const status = object(protocol.statusModule);
  const treatment = object(protocol.armsInterventionsModule);
  const eligibility = object(protocol.eligibilityModule);
  const outcome = object(protocol.outcomesModule);
  const phases = strings(design.phases);
  const enrollment = object(design.enrollmentInfo);
  const outcomes = ["primaryOutcomes", "secondaryOutcomes"].some(key => Array.isArray(outcome[key]))
    ? ["primary", "secondary"].flatMap(role => (Array.isArray(outcome[`${role}Outcomes`]) ? outcome[`${role}Outcomes`] : [])
      .map((/** @type {any} */ row) => ({ role, measure: text(row?.measure), timeFrame: text(row?.timeFrame), description: text(row?.description) }))) : null;
  const url = `${SOURCE_PREFIX}${expectedId}`;
  return {
    id: expectedId,
    title: text(identification.briefTitle) ?? text(identification.officialTitle) ?? expectedId,
    url,
    phase: phases?.length ? phases.join(" / ") : null,
    status: text(status.overallStatus),
    leadSponsor: text(answer.precedent.design?.leadSponsor),
    milestones: {
      firstPosted: registryDate(status.studyFirstPostDateStruct), start: registryDate(status.startDateStruct),
      completion: registryDate(status.completionDateStruct),
    },
    conditions: strings(object(protocol.conditionsModule).conditions),
    interventions: Array.isArray(treatment.interventions) ? treatment.interventions.map((/** @type {any} */ row) => text(row?.name)).filter(Boolean) : null,
    studyType: text(design.studyType),
    enrollment: Object.keys(enrollment).length ? { count: numeric(enrollment.count), type: text(enrollment.type) } : null,
    population: { sex: text(eligibility.sex), minimumAge: text(eligibility.minimumAge), maximumAge: text(eligibility.maximumAge), eligibilityCriteria: text(eligibility.eligibilityCriteria) },
    outcomes,
    arms: Array.isArray(treatment.armGroups) ? treatment.armGroups.map((/** @type {any} */ row) => ({ label: text(row?.label), type: text(row?.type),
      description: text(row?.description), interventions: strings(row?.interventionNames) })) : null,
    lastUpdated: text(object(status.lastUpdatePostDateStruct).date),
    resultsAvailable: typeof raw.hasResults === "boolean" ? raw.hasResults : null,
    reportedResults: includeOutcomeValues ? reportedResults(answer, expectedId) : null,
    source: { id: `ctgov:${expectedId}`, url, retrievedAt: text(answer.precedent?.fetchedAt) ?? queriedAt, recordHash: text(source.hash) },
  };
}

/** @param {Array<NonNullable<ReturnType<typeof trialRecord>>>} records @param {"phase" | "status"} key */
function counts(records, key) {
  const tally = new Map();
  for (const record of records) {
    const label = record[key] ?? "未明确";
    tally.set(label, (tally.get(label) ?? 0) + 1);
  }
  return [...tally].map(([label, count]) => ({ label, count }));
}

/**
 * @param {{ client: Pick<ReturnType<import("./trialRegistryClient.mjs").createTrialRegistryClient>, "search" | "record">,
 * now?: () => Date, deadlineMs?: number }} options
 */
export function createEvidenceZoneTrials({ client, now = () => new Date(), deadlineMs = 20_000 }) {
  const budget = Math.max(10, Math.min(30_000, Number(deadlineMs) || 20_000));
  return {
    /** The caller supplies terms anchored in the authorized zone's canonical title.
     * @param {{ zone: { id: string, title: string }, query?: string | null, keywordGroups?: string[][] }} input
     * @param {{ includeOutcomeValues?: boolean }} options */
    async analyze({ query = null, keywordGroups = [] }, { includeOutcomeValues = false } = {}) {
      const queriedAt = now().toISOString();
      const deadline = Date.now() + budget;
      const limitations = [...BASE_LIMITATIONS];
      const refinement = text(query);
      const registryId = refinement?.toUpperCase() ?? "";
      const isRegistryId = NCT.test(registryId);
      let selectedQuery = /** @type {string | null} */ (null);
      let totalMatches = /** @type {number | null} */ (null);
      let truncated = false;
      let failed = 0;
      let missing = 0;
      let offTopic = 0;
      let expired = false;
      /** @type {Array<NonNullable<ReturnType<typeof trialRecord>>>} */
      const records = [];
      /** @param {"ready" | "empty" | "unavailable" | "needs-query"} status */
      const result = status => ({ status, query: selectedQuery, queriedAt, registry: REGISTRY, records,
        totalMatches, truncated, phaseCounts: counts(records, "phase"), statusCounts: counts(records, "status"), limitations });
      /** A wrapper deadline stops queuing new work even when an injected upstream client never settles.
       * @param {() => Promise<any>} operation */
      async function bounded(operation) {
        const remaining = deadline - Date.now();
        if (expired || remaining <= 0) { expired = true; return { status: "registry_unavailable", reason: "timeout" }; }
        /** @type {ReturnType<typeof setTimeout> | undefined} */
        let timer;
        try {
          return await Promise.race([Promise.resolve().then(operation).catch(() => ({ status: "registry_unavailable", reason: "request_failed" })),
            new Promise(resolve => { timer = setTimeout(() => { expired = true; resolve({ status: "registry_unavailable", reason: "timeout" }); }, remaining); })]);
        } finally { clearTimeout(timer); }
      }
      const groups = registryTopicGroups(keywordGroups);
      if (!groups.length) {
        limitations.push("当前专区标题暂无完整的英文检索术语。");
        return result("needs-query");
      }
      selectedQuery = topicQuery(groups);
      if (refinement) {
        if (isRegistryId) {
          selectedQuery += ` AND AREA[NCTId]${registryId}`;
        } else {
          if (refinement.length > 200 || !/^[A-Za-z0-9 +.,/-]+$/.test(refinement) || !/[A-Za-z]{2}/.test(refinement)) {
            limitations.push("请输入有效的英文检索词或一个 NCT 注册号来筛选当前专区。");
            return result("needs-query");
          }
          selectedQuery += refinement.split(/\s+/).filter(word => /[A-Za-z0-9]/.test(word)).map(word => ` AND "${word}"`).join("");
        }
      }
      limitations.push("本次查询以当前专区标题的主题词为必选条件，候选研究须与标题主题匹配。");
      const found = await bounded(() => client.search({ term: selectedQuery ?? "", limit: SEARCH_LIMIT }));
      if (found.status !== "ok" || !Array.isArray(found.items)) {
        limitations.push("本次未能完成登记库检索，不能将服务不可用解释为没有相关试验。");
        return result("unavailable");
      }
      totalMatches = numeric(found.total);
      const ids = [...new Set(found.items.slice(0, SEARCH_LIMIT).map((/** @type {any} */ item) => text(item?.registryId)?.toUpperCase())
        .filter((/** @type {string | undefined} */ id) => id && NCT.test(id)))];
      if (found.items.length && !ids.length) {
        limitations.push("登记库返回的候选缺少可核验注册号，不能将无法识别的结果解释为没有相关试验。");
        return result("unavailable");
      }
      truncated = Boolean(found.nextPageToken) || found.items.length > DETAIL_LIMIT || (totalMatches !== null && totalMatches > ids.length);
      const selected = (isRegistryId ? ids.filter(id => id === registryId) : ids).slice(0, DETAIL_LIMIT);
      let cursor = 0;
      // Two concurrent reads share the registry client's existing pacing and the enclosing deadline.
      async function readNext() {
        while (cursor < selected.length) {
          const id = selected[cursor++];
          const answer = await bounded(() => client.record(id));
          const record = trialRecord(answer, id, queriedAt, includeOutcomeValues);
          if (record && hasRegistryTopic(answer, groups)) records.push(record);
          else if (record) offTopic += 1;
          else if (answer?.status === "registry_not_found") missing += 1;
          else failed += 1;
        }
      }
      await Promise.all([readNext(), readNext()]);
      records.sort((a, b) => selected.indexOf(a.id) - selected.indexOf(b.id));
      if (truncated) limitations.push("候选超过本次读取范围；统计不涵盖尚未读取的登记。");
      if (offTopic) limitations.push(`${offTopic} 项候选登记的主题与当前专区标题不符，已从结果中略去。`);
      if (missing) limitations.push(`${missing} 项注册号未返回记录；未据此推断研究不存在。`);
      if (failed) limitations.push(`${failed} 项登记详情未能读取，已保留其余可读取记录；未读取项不进入阶段和状态统计。`);
      if (expired && failed) limitations.push("本次读取达到时间上限，可稍后按注册号重试。");
      return result(records.length ? "ready" : failed ? "unavailable" : "empty");
    },
  };
}
