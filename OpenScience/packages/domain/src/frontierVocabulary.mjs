/**
 * The frontier feed's closed vocabularies (「前沿动态」, plan §6.2, §10.3.8).
 *
 * Hidden knowledge:
 *
 * - **The values are the knowledge-source plugin's contract.** Lane, source
 *   type, egress, access, launch tier, source health, date precision and entry
 *   defect are enums of `contract/knowledge-plugin-openapi.yaml` (v1). The
 *   platform owns the words and writes them into the contract; the plugin may
 *   only use a new value after it has been added there (a minor contract
 *   version), and `test/frontierVocabulary.test.mjs` reads the YAML and fails
 *   when the two lists differ. A second hand-kept copy on either side would be a
 *   second truth that drifts — the drift would surface as a lane nobody can
 *   filter by.
 * - **Unknown values fall back, never refuse** (contract rule 1): a lane this
 *   build does not know is `mixed` (the screening model decides the item's
 *   lane), a source type is `media`, a health state is `degraded`. The ingest
 *   counts every fallback; a plugin one release ahead must never stop the feed.
 * - **`mixed` is not a reader's lane.** It is what a general-news source carries
 *   in the registry; every item it produces gets one of the eight lanes from the
 *   screening model. It has a label only so an operator page can say 「待定」.
 * - **Evidence type is decided by the most reliable party that can decide it.**
 *   PubMed publication types (NLM's closed vocabulary) are mapped by table
 *   (principle 5); only a type that names a study design replaces the model's
 *   pick. At publication time only about 9% of new journal articles carry one
 *   (MEDLINE indexing lags weeks, dry run 2026-09-21), so the model reads the
 *   abstract first and the table corrects it when the types arrive (plan
 *   §10.3.8, review finding #12).
 * - **Authority is arithmetic, not judgement.** Thirty points of a hundred are
 *   the registry's authority grade times a coefficient of the evidence type;
 *   the model scores only impact, novelty and relevance (plan §6.3).
 * - **A masthead is matched by exact title, never by resemblance.** Editorial
 *   boards, tables of contents and issue information pages are fixed names; a
 *   fuzzy match would drop the one real article whose title happens to contain
 *   「Cover」 (plan §10.3.2).
 *
 * @module @evimed/domain/frontierVocabulary
 */

/** @typedef {'evidence'|'guideline'|'regulatory'|'safety'|'pipeline'|'public-health'|'research'|'ai'} FrontierLane */
/** @typedef {FrontierLane|'mixed'} FrontierSourceLane */
/** @typedef {'journal'|'regulator'|'evidence-body'|'preprint'|'company'|'media'} FrontierSourceType */
/** @typedef {'rct'|'systematic-review'|'observational'|'real-world'|'guideline'|'regulatory-decision'|'safety-notice'|'press-release'|'review-opinion'|'other'} FrontierEvidenceType */
/** @typedef {'preprint'|'press-release'|'no-abstract'|'date-inferred'|'retracted'|'corrected'|'expression-of-concern'|'published-version'|'china'|'registry-unpublished'|'data-updated'|'digest'|'class-i-recall'|'boxed-warning'} FrontierItemFlag */
/** @typedef {'new'|'healthy'|'degraded'|'unreadable'|'drifted'|'disabled'} FrontierHealthState */

/** The eight lanes a reader filters by, in display order. */
export const FRONTIER_LANES = /** @type {readonly FrontierLane[]} */ (Object.freeze([
  'evidence',
  'guideline',
  'regulatory',
  'safety',
  'pipeline',
  'public-health',
  'research',
  'ai',
]))

/** The contract's `Lane` enum: the eight plus `mixed`, which a source may
 *  carry and an item never does. */
export const FRONTIER_SOURCE_LANES = /** @type {readonly FrontierSourceLane[]} */ (Object.freeze([...FRONTIER_LANES, 'mixed']))

/** Chinese lane names. `mixed` reads 「待定」 on operator pages only. */
export const FRONTIER_LANE_LABELS_ZH = /** @type {Readonly<Record<FrontierSourceLane, string>>} */ (Object.freeze({
  evidence: '临床证据',
  guideline: '指南共识',
  regulatory: '审批监管',
  safety: '药物安全',
  pipeline: '研发产业',
  'public-health': '公共卫生',
  research: '科研与基金',
  ai: 'AI 与医学',
  mixed: '待定',
}))

/** The publishing organization's province, as stated by the knowledge-source registry; never the article's subject. */
export const FRONTIER_PROVINCE_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  BJ: '北京', TJ: '天津', HE: '河北', SX: '山西', NM: '内蒙古',
  LN: '辽宁', JL: '吉林', HL: '黑龙江', SH: '上海', JS: '江苏',
  ZJ: '浙江', AH: '安徽', FJ: '福建', JX: '江西', SD: '山东',
  HA: '河南', HB: '湖北', HN: '湖南', GD: '广东', GX: '广西',
  HI: '海南', CQ: '重庆', SC: '四川', GZ: '贵州', YN: '云南',
  XZ: '西藏', SN: '陕西', GS: '甘肃', QH: '青海', NX: '宁夏',
  XJ: '新疆', BT: '新疆生产建设兵团',
}))

/** Contract `Province`, in the same order as the registry; national and unknown sources have no province. */
export const FRONTIER_PROVINCES = Object.freeze(Object.keys(FRONTIER_PROVINCE_LABELS_ZH))

/** Who published an entry. Decided by the registry, never by a model. */
export const FRONTIER_SOURCE_TYPES = /** @type {readonly FrontierSourceType[]} */ (Object.freeze([
  'journal',
  'regulator',
  'evidence-body',
  'preprint',
  'company',
  'media',
]))

export const FRONTIER_SOURCE_TYPE_LABELS_ZH = /** @type {Readonly<Record<FrontierSourceType, string>>} */ (Object.freeze({
  journal: '期刊',
  regulator: '监管',
  'evidence-body': '循证机构与学会',
  preprint: '预印本',
  company: '企业',
  media: '媒体',
}))

/** How hard the evidence behind an item is, strongest forms first. */
export const FRONTIER_EVIDENCE_TYPES = /** @type {readonly FrontierEvidenceType[]} */ (Object.freeze([
  'rct',
  'systematic-review',
  'observational',
  'real-world',
  'guideline',
  'regulatory-decision',
  'safety-notice',
  'press-release',
  'review-opinion',
  'other',
]))

export const FRONTIER_EVIDENCE_TYPE_LABELS_ZH = /** @type {Readonly<Record<FrontierEvidenceType, string>>} */ (Object.freeze({
  rct: 'RCT',
  'systematic-review': '系统评价与Meta分析',
  observational: '队列与病例对照',
  'real-world': '真实世界研究',
  guideline: '指南与共识',
  'regulatory-decision': '监管决定',
  'safety-notice': '安全通告',
  'press-release': '企业新闻稿',
  'review-opinion': '综述与观点',
  other: '其他',
}))

/**
 * The specialties a reader files an item under (owner, 2026-10-23: thirty, after 医脉通's 32 科室 and 丁香园's 29 频道, named
 * after 《医疗机构诊疗科目名录》's second-level 科目), in the order the 「专科」 panel lists them, group by group
 * (`FRONTIER_SPECIALTY_GROUPS`). 公共卫生 is a lane only; 老年 is a population tag; 外科与麻醉 was split. A key once
 * published keeps its meaning: `critical-care` reads 急诊与重症 and `general-practice` 全科与基层, and a retired key is
 * read through `FRONTIER_SPECIALTY_RETIRED`.
 */
export const FRONTIER_SPECIALTIES = Object.freeze([
  'cardiology',
  'respiratory',
  'gastroenterology',
  'endocrinology',
  'nephrology',
  'hematology',
  'rheumatology',
  'infectious-disease',
  'neurology',
  'psychiatry',
  'oncology',
  'general-surgery',
  'orthopedics',
  'cardiothoracic-surgery',
  'neurosurgery',
  'urology',
  'obstetrics-gynecology',
  'pediatrics',
  'ophthalmology',
  'otolaryngology',
  'stomatology',
  'dermatology',
  'critical-care',
  'anesthesiology',
  'radiology',
  'laboratory-pathology',
  'pharmacy',
  'general-practice',
  'tcm',
  'rare-disease',
])

export const FRONTIER_SPECIALTY_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  cardiology: '心血管',
  respiratory: '呼吸',
  gastroenterology: '消化与肝病',
  endocrinology: '内分泌代谢',
  nephrology: '肾脏',
  hematology: '血液',
  rheumatology: '风湿免疫',
  'infectious-disease': '感染',
  neurology: '神经',
  psychiatry: '精神心理',
  oncology: '肿瘤',
  'general-surgery': '普通外科',
  orthopedics: '骨科',
  'cardiothoracic-surgery': '心胸外科',
  neurosurgery: '神经外科',
  urology: '泌尿外科',
  'obstetrics-gynecology': '妇产',
  pediatrics: '儿科',
  ophthalmology: '眼科',
  otolaryngology: '耳鼻咽喉',
  stomatology: '口腔',
  dermatology: '皮肤',
  'critical-care': '急诊与重症',
  anesthesiology: '麻醉与疼痛',
  radiology: '影像',
  'laboratory-pathology': '检验与病理',
  pharmacy: '药学',
  'general-practice': '全科与基层',
  tcm: '中医药',
  'rare-disease': '罕见病',
}))

/**
 * The 「专科」 panel's groups, in order (医脉通's 内科 / 外科 / 其他, with 妇儿 and 五官与皮肤 apart as 丁香园 has them); every
 * specialty is in exactly one, and the groups list them in `FRONTIER_SPECIALTIES` order.
 */
export const FRONTIER_SPECIALTY_GROUPS = Object.freeze([
  Object.freeze({ key: 'internal', label: '内科', specialties: Object.freeze(['cardiology', 'respiratory', 'gastroenterology', 'endocrinology', 'nephrology', 'hematology', 'rheumatology', 'infectious-disease', 'neurology', 'psychiatry', 'oncology']) }),
  Object.freeze({ key: 'surgery', label: '外科', specialties: Object.freeze(['general-surgery', 'orthopedics', 'cardiothoracic-surgery', 'neurosurgery', 'urology']) }),
  Object.freeze({ key: 'women-children', label: '妇儿', specialties: Object.freeze(['obstetrics-gynecology', 'pediatrics']) }),
  Object.freeze({ key: 'senses-skin', label: '五官与皮肤', specialties: Object.freeze(['ophthalmology', 'otolaryngology', 'stomatology', 'dermatology']) }),
  Object.freeze({ key: 'other', label: '医技与其他', specialties: Object.freeze(['critical-care', 'anesthesiology', 'radiology', 'laboratory-pathology', 'pharmacy', 'general-practice', 'tcm', 'rare-disease']) }),
])

/**
 * What each specialty takes, as the editor is told (2026-10-23: 全科 and 药学 had become catch-alls — 4,450 and 3,898 of
 * 25,855 items in thirty days — so each says what it is not).
 */
export const FRONTIER_SPECIALTY_SCOPES_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  cardiology: '冠心病、心衰、心律失常、高血压、血脂、结构性心脏病与心血管介入',
  respiratory: '慢阻肺、哮喘、肺部感染、肺栓塞、间质性肺病、睡眠呼吸',
  gastroenterology: '消化道疾病、肝病（病毒性肝炎、脂肪肝、肝硬化）、胰腺、内镜',
  endocrinology: '糖尿病、肥胖、甲状腺、骨质疏松、代谢与内分泌疾病',
  nephrology: '慢性肾病、透析、肾小球疾病、急性肾损伤',
  hematology: '贫血、出凝血、血栓、良性血液病；血液肿瘤同时标肿瘤',
  rheumatology: '类风湿、狼疮、强直、痛风、血管炎等自身免疫病',
  'infectious-disease': '传染病、细菌与病毒感染、耐药、疫苗与疫情',
  neurology: '卒中、癫痫、痴呆、帕金森、头痛、神经免疫病',
  psychiatry: '抑郁、焦虑、精神分裂、成瘾、睡眠与心理健康',
  oncology: '实体瘤与血液肿瘤的筛查、诊断、治疗和新药',
  'general-surgery': '肝胆胰、胃肠、甲乳、疝与减重手术、外科围手术期',
  orthopedics: '骨折、关节、脊柱、运动医学',
  'cardiothoracic-surgery': '心脏外科、胸外科与肺部手术',
  neurosurgery: '颅脑与脊髓手术、脑肿瘤手术、神经介入',
  urology: '前列腺、泌尿系结石、肾与膀胱手术、男科',
  'obstetrics-gynecology': '妊娠与分娩、妇科疾病、生殖与避孕',
  pediatrics: '新生儿与儿童青少年的疾病与健康',
  ophthalmology: '眼病与视力',
  otolaryngology: '耳鼻咽喉与头颈',
  stomatology: '口腔与牙科',
  dermatology: '皮肤病与性病、医学美容',
  'critical-care': '急诊、重症监护、脓毒症、休克、复苏',
  anesthesiology: '麻醉、镇痛、慢性疼痛与围术期管理',
  radiology: '影像检查与影像诊断、介入放射、核医学',
  'laboratory-pathology': '检验、病理、分子诊断与生物标志物检测',
  pharmacy: '药学实践本身：用药安全与合理用药、药物相互作用、处方审核、药物经济学；只是写到某个药不算',
  'general-practice': '基层与社区诊疗、家庭医学、慢病管理、全科医生的工作；不是某个专科的内容不往这里放',
  tcm: '中医药、中成药、针灸与中西医结合',
  'rare-disease': '罕见病的诊断、治疗与政策',
}))

/**
 * A specialty key that is no longer offered, and what reads it now (2026-10-23): a link, a follow or a stored item that names one
 * is read as its successor, or as nothing — 公共卫生 is a lane, 老年 a population tag.
 */
export const FRONTIER_SPECIALTY_RETIRED = /** @type {Readonly<Record<string, string | null>>} */ (Object.freeze({
  'surgery-anesthesia': 'general-surgery',
  geriatrics: null,
  'public-health': null,
}))

/** A specialty key as this build reads it: itself, its successor, or null. @param {unknown} key @returns {string | null} */
export function frontierSpecialtyKey(key) {
  if (typeof key !== 'string') return null
  if (FRONTIER_SPECIALTIES.includes(key)) return key
  return Object.hasOwn(FRONTIER_SPECIALTY_RETIRED, key) ? FRONTIER_SPECIALTY_RETIRED[key] : null
}

/** The most specialties one item carries (two since 2026-10-23: a third was most often a catch-all). */
export const FRONTIER_MAX_SPECIALTIES = 2

/** Where a request leaves from (the plugin's implementation detail, shown on
 *  the public sources page). */
export const FRONTIER_EGRESSES = Object.freeze(['direct', 'browser', 'relay', 'bridge', 'api'])

export const FRONTIER_EGRESS_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  direct: '直连',
  browser: '无头浏览器',
  relay: '海外中继',
  bridge: '公众号桥接',
  api: '开放接口',
}))

/** The read methods, one plugin adapter each (「读法」 on the sources page). */
export const FRONTIER_ACCESSES = Object.freeze([
  'crossref-issn',
  'eutils-query',
  'europepmc',
  'json-api',
  'rss',
  'atom',
  'html-list',
  'browser-list',
  'relay',
  'wechat-bridge',
  'evimed-api',
  'socialdata',
  'dajiala',
  'social-crawl',
  // Contract 1.6.0 (ct-mix 2026-10-24): a lead source — the pages of one site, account or journal the platform's lead
  // triggers found and the plugin read once; never polled.
  'lead',
])

export const FRONTIER_ACCESS_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  'crossref-issn': 'Crossref 期刊接口',
  'eutils-query': 'PubMed 查询流',
  europepmc: 'Europe PMC',
  'json-api': '开放接口',
  rss: 'RSS 订阅源',
  atom: 'Atom 订阅源',
  'html-list': '网页列表',
  'browser-list': '浏览器渲染列表',
  relay: '海外中继',
  'wechat-bridge': '公众号桥接',
  'evimed-api': 'EviMed 接口',
  socialdata: 'X 账号（SocialData）',
  dajiala: '公众号（极致了）',
  'social-crawl': '社媒监测',
  lead: '按需读取',
}))

/** What kind of publication an entry is (contract 1.5.0, `Entry.channel`):
 *  decided by the plugin's registry row and adapter, never by a model. */
export const FRONTIER_CHANNELS = Object.freeze([
  'journal',
  'preprint',
  'news',
  'regulator',
  'registry',
  'guideline',
  'blog',
  'x',
  'wechat',
  'social',
])

export const FRONTIER_CHANNEL_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  journal: '期刊',
  preprint: '预印本',
  news: '资讯',
  regulator: '监管',
  registry: '注册库',
  guideline: '指南',
  blog: '博客',
  x: 'X',
  wechat: '公众号',
  social: '社媒',
}))

/** The platform a social post was made on (contract 1.5.0, `Entry.platform`). */
export const FRONTIER_PLATFORMS = Object.freeze(['x', 'wechat', 'xiaohongshu', 'douyin', 'zhihu', 'weibo', 'bilibili', 'channels', 'web'])

/**
 * The six platforms the plugin's crawler reads posts from (the contract's platforms but `x`, `wechat` and `web`, whose texts arrive
 * as their own articles or posts): a post there is a short text the author wrote under a title the platform made, and the feed reads
 * it as a post (`frontierPostText.mjs`, rd-server 2026-10-31).
 */
export const FRONTIER_CRAWL_PLATFORMS = Object.freeze(['xiaohongshu', 'douyin', 'zhihu', 'weibo', 'bilibili', 'channels'])

/** A stored picture's id (contract `MediaItem.id`): the SHA-256 of its stored bytes, which is also the address it is served at. */
export const FRONTIER_MEDIA_ID = /^[a-f0-9]{64}$/

export const FRONTIER_PLATFORM_LABELS_ZH = /** @type {Readonly<Record<string, string>>} */ (Object.freeze({
  x: 'X',
  wechat: '微信公众号',
  xiaohongshu: '小红书',
  douyin: '抖音',
  zhihu: '知乎',
  weibo: '微博',
  bilibili: '哔哩哔哩',
  channels: '微信视频号',
  web: '网页',
}))

/** Who wrote a post, as the registry knows it (contract 1.5.0, `Entry.author.role`). */
export const FRONTIER_AUTHOR_ROLES = Object.freeze(['organisation', 'person'])

/** The registry's launch tiers. */
export const FRONTIER_LAUNCH_TIERS = Object.freeze(['P0', 'P1', 'P2'])

/** A source's health as the plugin reports it. */
export const FRONTIER_HEALTH_STATES = /** @type {readonly FrontierHealthState[]} */ (Object.freeze([
  'new',
  'healthy',
  'degraded',
  'unreadable',
  'drifted',
  'disabled',
]))

export const FRONTIER_HEALTH_LABELS_ZH = /** @type {Readonly<Record<FrontierHealthState, string>>} */ (Object.freeze({
  new: '新接入',
  healthy: '正常',
  degraded: '退化',
  unreadable: '暂时读不到',
  drifted: '漂移',
  disabled: '已停用',
}))

/** How exact an entry's publication time is. `inferred` is the first-seen time
 *  standing in for a date the source did not give (or gave in the future). */
export const FRONTIER_DATE_PRECISIONS = Object.freeze(['instant', 'day', 'inferred'])

/** What the plugin found wrong with an entry (plan §10.3.2), per entry. */
export const FRONTIER_ENTRY_DEFECTS = Object.freeze([
  'no-date',
  'future-date',
  'truncated-summary',
  'short-summary',
  'no-summary',
  'encoding',
  'link-derived',
  'oversize-truncated',
])

/** The only keys `Entry.facts` may carry (contract rule 4: anything else never
 *  exists past the adapter, and the platform re-checks on receipt). */
export const FRONTIER_FACT_KEYS = Object.freeze([
  'crossref_type',
  'update_to',
  'author_count',
  'journal',
  'issn',
  'trial_phase',
  'trial_status',
  'trial_event',
  'sponsor',
  'recall_class',
  'fda_application',
  'fda_supplement',
  'wx_biz',
  'wx_author',
  'wx_original',
  'is_correction_notice',
  'is_masthead',
])

/** The keys `EntryText.enrichment` may carry (`affiliation_countries` since
 *  contract 1.1.0: ISO 3166-1 alpha-2 codes of the authors' affiliations,
 *  the deterministic basis of the 「涉华」 flag). */
export const FRONTIER_ENRICHMENT_KEYS = Object.freeze([
  'publication_types',
  'mesh',
  'journal',
  'authors_short',
  'open_access',
  'oa_pdf_url',
  'impact_factor',
  'core_journal_tags',
  'preprint_of_doi',
  'published_version_doi',
  'trial_facts',
  'drug_label_excerpt',
  'affiliation_countries',
])

/** `EntryText.status`: whether the plugin has the text now. */
export const FRONTIER_TEXT_STATUSES = Object.freeze(['available', 'pending', 'unavailable'])

/** `EntryText.enrichment.open_access`, as Unpaywall classifies it. */
export const FRONTIER_OPEN_ACCESS_STATUSES = Object.freeze(['gold', 'green', 'bronze', 'closed', 'unknown'])

/** The marks an item card carries. Every one is decided by code (registry,
 *  defects, identifiers, links); only `press-release` (a company release
 *  republished by a media source) and `boxed-warning` (a safety notice that
 *  adds or strengthens one) may also come from the editor model. */
export const FRONTIER_ITEM_FLAGS = /** @type {readonly FrontierItemFlag[]} */ (Object.freeze([
  'preprint',
  'press-release',
  'no-abstract',
  'date-inferred',
  'retracted',
  'corrected',
  'expression-of-concern',
  'published-version',
  'china',
  'registry-unpublished',
  'data-updated',
  'digest',
  'class-i-recall',
  'boxed-warning',
]))

/**
 * Source types whose items write *about* registrations rather than being one:
 * a story that names two or more trials states mentions, not its own identity
 * (2026-09-22: a column's fifth NCT number pulled an unrelated results posting
 * into it).
 */
export const FRONTIER_MENTION_SOURCE_TYPES = Object.freeze(['media', 'company'])
/** From this many registry ids on, such an item's ids are mentions. */
export const FRONTIER_MENTION_REGISTRY_IDS = 2

export const FRONTIER_ITEM_FLAG_LABELS_ZH = /** @type {Readonly<Record<FrontierItemFlag, string>>} */ (Object.freeze({
  preprint: '未经同行评议',
  'press-release': '企业新闻稿·数据未发表',
  'no-abstract': '无摘要',
  'date-inferred': '日期为推断',
  retracted: '已撤稿',
  corrected: '已更正',
  'expression-of-concern': '关注声明',
  'published-version': '已正式发表',
  china: '涉华',
  'registry-unpublished': '注册，未发表结果',
  'data-updated': '数据已更新',
  digest: '多事汇总',
  'class-i-recall': 'I 类召回',
  'boxed-warning': '黑框警告',
}))

/** The flags the editor model may propose; every other flag is code's. */
export const FRONTIER_MODEL_FLAGS = /** @type {readonly FrontierItemFlag[]} */ (Object.freeze(['press-release', 'boxed-warning']))

/**
 * The marks that send a safety alert to every reader whose notification switches allow it, not only to the readers who follow a
 * matching drug, specialty or event (the owner's ruling of 2026-10-10, review B §7.3): a Class I recall - the regulator's own
 * scale for a reasonable probability of serious harm or death, read by code from the recall's class - and a boxed warning added or
 * strengthened, which the editor proposes and code keeps only on a safety alert. Every other safety alert keeps the follow-based reach.
 */
export const FRONTIER_BROAD_SAFETY_FLAGS = /** @type {readonly FrontierItemFlag[]} */ (Object.freeze(['class-i-recall', 'boxed-warning']))

/** Why an item is selected (`items.selected_rule`). */
export const FRONTIER_SELECTED_RULES = Object.freeze(['threshold', 'lane-floor', 'preprint-lane', 'safety-bypass', 'operator-pin'])

/**
 * The source classes whose best possible total sits under the selection line whatever they publish (review B, D-08): a company
 * newsroom's evidence type is fixed to a press release (coefficient 0.5) and a preprint server's authority term takes a preprint's
 * 0.6 off, so at the registry's authority of 2 they top out at 76 and 77 against a line of 82. They reach 精选 only through the
 * preprint lane (`items.selected_rule = 'preprint-lane'`, a few a day, the owner's ruling of 2026-10-10). The server's
 * `frontierPipeline.test.mjs` computes both ceilings: the day the arithmetic stops capping a class, the test says it needs no lane.
 */
export const FRONTIER_PREPRINT_LANE_SOURCE_TYPES = Object.freeze(['preprint', 'company'])

/** What the number and format check concluded (`items.verification`):
 *  `pending` — not edited yet (published title-only, edit deferred);
 *  `passed` — the first answer passed; `repaired` — the one rewrite passed;
 *  `title-only` — it did not, and the summary and reason were dropped. */
export const FRONTIER_VERIFICATIONS = Object.freeze(['pending', 'passed', 'repaired', 'title-only'])

/** Who decided the evidence type: PubMed publication types, a registry-level
 *  rule of the source, or the editor model. */
export const FRONTIER_EVIDENCE_BASES = Object.freeze(['pubmed-types', 'registry', 'model'])

/** `evimed_frontier.entries.state` (plan §10.3.1). */
export const FRONTIER_ENTRY_STATES = Object.freeze(['received', 'held', 'merged', 'screened-out', 'promoted', 'dropped', 'backfill', 'failed'])

/** `evimed_frontier.items.state` (plan §10.3.1). */
export const FRONTIER_ITEM_STATES = Object.freeze(['screened', 'scored', 'published', 'withdrawn', 'failed'])

/** What a plugin value this build does not know becomes (contract rule 1).
 *  Vocabularies without an entry have no fallback: an unknown value there is
 *  dropped (a defect, a flag) or refused by the caller. */
export const FRONTIER_VOCABULARY_FALLBACKS = Object.freeze({
  lane: /** @type {FrontierSourceLane} */ ('mixed'),
  sourceType: /** @type {FrontierSourceType} */ ('media'),
  health: /** @type {FrontierHealthState} */ ('degraded'),
})

/** Every vocabulary by name: its values and, where it has them, its labels. */
const VOCABULARIES = Object.freeze({
  lane: { values: FRONTIER_SOURCE_LANES, labels: FRONTIER_LANE_LABELS_ZH },
  sourceType: { values: FRONTIER_SOURCE_TYPES, labels: FRONTIER_SOURCE_TYPE_LABELS_ZH },
  evidenceType: { values: FRONTIER_EVIDENCE_TYPES, labels: FRONTIER_EVIDENCE_TYPE_LABELS_ZH },
  specialty: { values: FRONTIER_SPECIALTIES, labels: FRONTIER_SPECIALTY_LABELS_ZH },
  flag: { values: FRONTIER_ITEM_FLAGS, labels: FRONTIER_ITEM_FLAG_LABELS_ZH },
  health: { values: FRONTIER_HEALTH_STATES, labels: FRONTIER_HEALTH_LABELS_ZH },
  egress: { values: FRONTIER_EGRESSES, labels: FRONTIER_EGRESS_LABELS_ZH },
  access: { values: FRONTIER_ACCESSES, labels: FRONTIER_ACCESS_LABELS_ZH },
  channel: { values: FRONTIER_CHANNELS, labels: FRONTIER_CHANNEL_LABELS_ZH },
  platform: { values: FRONTIER_PLATFORMS, labels: FRONTIER_PLATFORM_LABELS_ZH },
  launchTier: { values: FRONTIER_LAUNCH_TIERS, labels: null },
  datePrecision: { values: FRONTIER_DATE_PRECISIONS, labels: null },
  defect: { values: FRONTIER_ENTRY_DEFECTS, labels: null },
})

/** @typedef {keyof typeof VOCABULARIES} FrontierVocabularyName */

/** The names `frontierLabel`, `isFrontierValue` and `frontierValue` accept. */
export const FRONTIER_VOCABULARY_NAMES = /** @type {readonly FrontierVocabularyName[]} */ (Object.freeze(Object.keys(VOCABULARIES)))

/** @param {string} name */
function vocabularyOf(name) {
  const vocabulary = /** @type {Record<string, { values: readonly string[], labels: Readonly<Record<string, string>> | null }>} */ (VOCABULARIES)[name]
  if (!vocabulary) throw new TypeError(`Unknown frontier vocabulary ${JSON.stringify(name)}.`)
  return vocabulary
}

/**
 * Whether a value belongs to a vocabulary.
 * @param {FrontierVocabularyName} name @param {unknown} value @returns {boolean}
 */
export function isFrontierValue(name, value) {
  return typeof value === 'string' && vocabularyOf(name).values.includes(value)
}

/**
 * A plugin value as this build stores it: the value when known, else the
 * vocabulary's fallback (contract rule 1) — `known: false` either way, so the
 * caller can count it. `value` is null when the value is unknown and the
 * vocabulary has no fallback.
 * @param {FrontierVocabularyName} name @param {unknown} value
 * @returns {{ value: string | null, known: boolean }}
 */
export function frontierValue(name, value) {
  if (isFrontierValue(name, value)) return { value: /** @type {string} */ (value), known: true }
  const fallback = /** @type {Record<string, string>} */ (FRONTIER_VOCABULARY_FALLBACKS)[name]
  return { value: fallback ?? null, known: false }
}

/**
 * The Chinese label of a vocabulary value, or null for a value the vocabulary
 * does not know or a vocabulary without labels. Never the raw key: a UI that
 * printed `public-health` would be printing an identifier.
 * @param {FrontierVocabularyName} name @param {unknown} key @returns {string | null}
 */
export function frontierLabel(name, key) {
  const vocabulary = vocabularyOf(name)
  if (!vocabulary.labels || typeof key !== 'string' || !vocabulary.values.includes(key)) return null
  return vocabulary.labels[key] ?? null
}

// ───────────────────────── evidence type from PubMed publication types ─────────────────────────

/**
 * PubMed publication types that name a study design, most decisive first: a
 * record typed both "Practice Guideline" and "Systematic Review" is a
 * guideline, one typed "Meta-Analysis" and "Review" a systematic review. Only
 * these replace the editor model's pick. Designs NLM leaves open ("Clinical
 * Trial, Phase III" without randomisation, "Multicenter Study", "Comparative
 * Study") are not here: the model reads the abstract for those.
 * Keys are lower-case, as compared.
 * @type {ReadonlyArray<readonly [string, FrontierEvidenceType]>}
 */
export const PUBMED_RESEARCH_TYPE_EVIDENCE = Object.freeze(/** @type {Array<readonly [string, FrontierEvidenceType]>} */ ([
  ['practice guideline', 'guideline'],
  ['guideline', 'guideline'],
  ['consensus development conference, nih', 'guideline'],
  ['consensus development conference', 'guideline'],
  ['network meta-analysis', 'systematic-review'],
  ['meta-analysis', 'systematic-review'],
  ['systematic review', 'systematic-review'],
  ['randomized controlled trial', 'rct'],
  ['randomized controlled trial, veterinary', 'rct'],
  ['equivalence trial', 'rct'],
  ['pragmatic clinical trial', 'rct'],
  ['observational study', 'observational'],
  ['observational study, veterinary', 'observational'],
  ['twin study', 'observational'],
  ['case reports', 'other'],
  ['scoping review', 'review-opinion'],
  ['review', 'review-opinion'],
].map((pair) => Object.freeze(pair))))

/**
 * PubMed types that are not research (plan §10.3.2: letters, comments,
 * editorials, news, biographies — 17.5% of indexed articles in the dry run).
 * An article carrying only these (besides the generic types below) is not a
 * research item: `demote` keeps it out of the selected feed (it stays in
 * 「全部」); news is the exception — a journal's news piece is news and competes
 * like any other.
 * @type {Readonly<Record<string, { evidenceType: FrontierEvidenceType, demote: boolean }>>}
 */
export const PUBMED_NON_RESEARCH_TYPES = Object.freeze({
  letter: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('review-opinion'), demote: true }),
  comment: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('review-opinion'), demote: true }),
  editorial: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('review-opinion'), demote: true }),
  news: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: false }),
  'newspaper article': Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: false }),
  interview: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  biography: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  autobiography: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  portrait: Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  'personal narrative': Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  'published erratum': Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  'retraction of publication': Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
  'expression of concern': Object.freeze({ evidenceType: /** @type {FrontierEvidenceType} */ ('other'), demote: true }),
})

/** The evidence types that are a research design (what a research letter is). */
const RESEARCH_DESIGN_TYPES = Object.freeze(['rct', 'systematic-review', 'observational', 'real-world'])

/** Types every indexed article carries, which say nothing about its design. */
const GENERIC_PUBLICATION_TYPES = Object.freeze(['journal article', 'english abstract', 'preprint'])

/** @param {string} type */
function isGenericPublicationType(type) {
  return GENERIC_PUBLICATION_TYPES.includes(type) || type.startsWith('research support')
}

/**
 * What PubMed's publication types say about an article's evidence type.
 *
 * `evidenceType` is non-null only when a type decides it — a research design
 * from `PUBMED_RESEARCH_TYPE_EVIDENCE`, or, when every specific type is a
 * non-research one, that type's entry; then it replaces the model's pick.
 * `demote` is true when the article is only a letter, comment, editorial, …:
 * it is shown in 「全部」 and never selected.
 *
 * A bare `Letter` is the one type PubMed gives both correspondence and a
 * journal's research letters (a JAMA secondary analysis of an RCT, a kidney
 * journal's genetics letters — 2026-09-22): the design is in the text, not in
 * the type. So it decides only once the model has read the article
 * (`modelType`) and found no research design there; before that, or when the
 * model found one, it decides nothing.
 * @param {unknown} publicationTypes
 * @param {{ modelType?: string | null }} [reading]
 * @returns {{ evidenceType: FrontierEvidenceType | null, matched: string | null, demote: boolean }}
 */
export function frontierEvidenceFromPublicationTypes(publicationTypes, { modelType = null } = {}) {
  const types = [...new Set((Array.isArray(publicationTypes) ? publicationTypes : [])
    .filter((type) => typeof type === 'string')
    .map((type) => type.trim().toLowerCase().replace(/\s+/g, ' '))
    .filter(Boolean))]
  for (const [name, evidenceType] of PUBMED_RESEARCH_TYPE_EVIDENCE) {
    if (types.includes(name)) return { evidenceType, matched: name, demote: false }
  }
  const specific = types.filter((type) => !isGenericPublicationType(type))
  if (specific.length === 1 && specific[0] === 'letter' && (!modelType || RESEARCH_DESIGN_TYPES.includes(modelType))) {
    return { evidenceType: null, matched: null, demote: false }
  }
  if (specific.length && specific.every((type) => Object.hasOwn(PUBMED_NON_RESEARCH_TYPES, type))) {
    const decisive = specific.find((type) => !PUBMED_NON_RESEARCH_TYPES[type].demote) ?? specific[0]
    return {
      evidenceType: PUBMED_NON_RESEARCH_TYPES[decisive].evidenceType,
      matched: decisive,
      demote: specific.every((type) => PUBMED_NON_RESEARCH_TYPES[type].demote),
    }
  }
  return { evidenceType: null, matched: null, demote: false }
}

// ───────────────────────── authority score ─────────────────────────

/** How much of a source's authority an evidence type carries (plan §6.3). */
export const FRONTIER_EVIDENCE_AUTHORITY_COEFFICIENTS = /** @type {Readonly<Record<FrontierEvidenceType, number>>} */ (Object.freeze({
  guideline: 1,
  'regulatory-decision': 1,
  'safety-notice': 1,
  rct: 1,
  'systematic-review': 1,
  observational: 0.8,
  'real-world': 0.75,
  other: 0.6,
  'review-opinion': 0.5,
  'press-release': 0.5,
}))

/** A preprint's discount: not yet peer reviewed. */
export const FRONTIER_PREPRINT_AUTHORITY_FACTOR = 0.6

/** The authority dimension's maximum (of the 100-point total). */
export const FRONTIER_AUTHORITY_MAX = 30

/**
 * The authority and evidence-strength score, 0–30: the registry's authority
 * grade (1–5) times the evidence type's coefficient, times 0.6 for a
 * preprint. An unknown evidence type counts as `other`.
 * @param {{ authority: unknown, evidenceType?: unknown, preprint?: boolean }} input
 * @returns {number}
 */
export function frontierAuthorityScore({ authority, evidenceType = null, preprint = false }) {
  const grade = Math.max(1, Math.min(5, Math.round(Number(authority) || 1)))
  const coefficient = /** @type {Record<string, number>} */ (FRONTIER_EVIDENCE_AUTHORITY_COEFFICIENTS)[String(evidenceType)]
    ?? FRONTIER_EVIDENCE_AUTHORITY_COEFFICIENTS.other
  const score = FRONTIER_AUTHORITY_MAX * (grade / 5) * coefficient * (preprint ? FRONTIER_PREPRINT_AUTHORITY_FACTOR : 1)
  return Math.max(0, Math.min(FRONTIER_AUTHORITY_MAX, Math.round(score)))
}

/**
 * What a reader may follow (c3-base 2026-10-25): the six kinds picked from an item, and `query` — something the reader typed (a
 * drug, a trial, a question), kept with its parsed form and matched against new items (c3-watch). The control plane's CHECK and
 * the page read this list.
 */
export const FRONTIER_FOLLOW_KINDS = /** @type {readonly ('topic'|'specialty'|'drug'|'source'|'event'|'tag'|'query')[]} */ (Object.freeze(['topic', 'specialty', 'drug', 'source', 'event', 'tag', 'query']))

/**
 * What a typed follow was understood to be (c3-watch): one medicine or class, one named study, one condition, a subject of several parts,
 * or a question. The model proposes one of these words, code holds it to the list (anything else reads as `topic`).
 */
export const FRONTIER_FOLLOW_QUERY_KINDS = /** @type {readonly ('drug'|'trial'|'disease'|'topic'|'question')[]} */ (Object.freeze(['drug', 'trial', 'disease', 'topic', 'question']))

/** The longest a typed follow's words may be, in characters. */
export const FRONTIER_FOLLOW_LABEL_MAX = 60

/** Each score dimension's maximum; the four sum to 100. */
export const FRONTIER_SCORE_MAXIMA = Object.freeze({ authority: 30, impact: 30, novelty: 20, relevance: 20 })

/** A score as the card's 「为什么入选」 shows it — never the number. */
export const FRONTIER_LEVEL_LABELS_ZH = Object.freeze({ high: '高', medium: '中', low: '低' })

/**
 * The level a dimension's score reads as: high from two thirds of its
 * maximum, medium from one third, else low; null when there is no score.
 * @param {'authority'|'impact'|'novelty'|'relevance'} dimension @param {unknown} score
 * @returns {'high'|'medium'|'low'|null}
 */
export function frontierScoreLevel(dimension, score) {
  const maximum = FRONTIER_SCORE_MAXIMA[dimension]
  if (!maximum || score == null || score === '' || !Number.isFinite(Number(score))) return null
  const share = Number(score) / maximum
  return share >= 2 / 3 ? 'high' : share >= 1 / 3 ? 'medium' : 'low'
}

// ───────────────────────── heat ─────────────────────────
//
// An event's heat is arithmetic the page states (plan 2026-09-23 §6.2: the
// hot list shows it, and 「热度怎么算」 says how it is made). The control plane
// computes it (`apps/server/src/frontierEvents.mjs`) from these numbers and
// the page explains it from the same ones, so the explanation cannot say one
// thing while the list does another.

/** Half-life of an institution's contribution to an event's heat, in hours (plan §6.4). */
export const FRONTIER_HEAT_HALF_LIFE_HOURS = 36
/** An event reported in both Chinese and English weighs this much more. */
export const FRONTIER_HEAT_BILINGUAL_FACTOR = 1.3
/** An event holding first-hand material — a paper, a notice, a guideline — weighs this much more. */
export const FRONTIER_HEAT_PRIMARY_FACTOR = 1.5
/** The heat a page shows is the computed heat times this, rounded (plan 2026-09-23 §6.5 #1). */
export const FRONTIER_HEAT_DISPLAY_SCALE = 10
/** The hot list reads institutions reporting in this many hours. */
export const FRONTIER_HOT_WINDOW_HOURS = 72
/** Independent institutions an event needs in that window to be hot (one suffices for a major regulator notice). */
export const FRONTIER_HOT_MIN_INSTITUTIONS = 2
/** The hot list's measured trend window; `minHistoryHours` applies only to the event page's recomputed trend. */
export const FRONTIER_HOT_TREND = Object.freeze({ hours: 24, minHistoryHours: 6 })
/** 「新」: first reported within `new` hours of the list; 「升温」: rank or heat above the list of `rising` hours before. */
export const FRONTIER_HOT_BADGE_HOURS = Object.freeze({ new: 12, rising: 6 })

/**
 * The heat a reader is shown: the computed heat times ten, rounded — an
 * integer, never negative; null when there is no heat to show.
 * @param {unknown} heat @returns {number | null}
 */
export function frontierHeatDisplay(heat) {
  if (heat == null || heat === '' || typeof heat === 'boolean') return null
  const value = Number(heat)
  if (!Number.isFinite(value)) return null
  return Math.max(0, Math.round(value * FRONTIER_HEAT_DISPLAY_SCALE))
}

/**
 * 「热度怎么算」, paragraph by paragraph, in the words the hot list is read in
 * and with the numbers it is computed with.
 * @type {readonly string[]}
 */
export const FRONTIER_HEAT_METHOD_ZH = Object.freeze([
  `热度按报道这件事的独立机构计算：同一机构的多个渠道只算一次，每家机构按来源权威加权（期刊、监管机构高于媒体），它的分数随最近一次报道的时间衰减，每 ${FRONTIER_HEAT_HALF_LIFE_HOURS} 小时减半；有论文、官方公告或指南原文时乘以 ${FRONTIER_HEAT_PRIMARY_FACTOR}，中文和英文来源都有报道时再乘以 ${FRONTIER_HEAT_BILINGUAL_FACTOR}。页面上的热度数是这个分数乘以 ${FRONTIER_HEAT_DISPLAY_SCALE} 后取整。`,
  `热度衡量关注程度，不衡量证据强弱；证据强弱看每条报道的证据类型。近 ${FRONTIER_HOT_WINDOW_HOURS} 小时内至少 ${FRONTIER_HOT_MIN_INSTITUTIONS} 家独立机构报道，或者有一条高分的监管公告，才进热榜。`,
  `热榜走势展示近 ${FRONTIER_HOT_TREND.hours} 小时实际记录的热度，至少有两个记录点才绘制；缺失记录保留断点，不补造热度。「新」是首次报道在 ${FRONTIER_HOT_BADGE_HOURS.new} 小时以内，「升温」是名次或热度比 ${FRONTIER_HOT_BADGE_HOURS.rising} 小时前高。事件详情按已有报道计算的走势仍需至少 ${FRONTIER_HOT_TREND.minHistoryHours} 小时的报道历史。`,
  '本周榜和本月榜按窗口内报道它的独立机构数排，一样多时有一手材料的在前，再看它在热榜上到过的最高名次。',
])

// ───────────────────────── mastheads ─────────────────────────

/**
 * The fixed pages of a journal issue, matched against a whole title after
 * `mastheadTitleKey` (plan §10.3.2: 3.4% of the dry run's entries). Exact, on
 * purpose: 「Cover」 is a masthead, 「Covering the uninsured」 is an article.
 */
export const FRONTIER_MASTHEAD_TITLES = Object.freeze([
  'editorial board',
  'editorial board and contents',
  'editorial board and table of contents',
  'table of contents',
  'contents',
  'issue information',
  'issue highlights',
  'in this issue',
  'this issue',
  'cover',
  'cover image',
  'cover picture',
  'front cover',
  'back cover',
  'inside front cover',
  'inside back cover',
  'issue cover',
  'masthead',
  'masthead and table of contents',
  'front matter',
  'back matter',
  'title page',
  'copyright page',
  'full issue',
  'full issue pdf',
  'information for authors',
  'instructions for authors',
  'author index',
  'subject index',
  'index',
  'reviewer acknowledgement',
  'reviewer acknowledgment',
  'acknowledgement of reviewers',
  'acknowledgment of reviewers',
  'acknowledgement to reviewers',
  'thank you to our reviewers',
  'advertisement',
  '目录',
  '本期目录',
  '封面',
  '封二',
  '封三',
  '封底',
  '编委会',
  '编辑委员会',
  '本期导读',
  '版权页',
])

/**
 * A title in the form the masthead list is written in: lower case, `&` as
 * "and", runs of whitespace as one space, no surrounding punctuation.
 * @param {unknown} title @returns {string}
 */
export function mastheadTitleKey(title) {
  return String(title ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s"'“”‘’«»:：.。,，;；\-–—|()[\]（）【】]+|[\s"'“”‘’«»:：.。,，;；\-–—|()[\]（）【】]+$/g, '')
    .trim()
}

/** @param {unknown} title @returns {boolean} */
export function isFrontierMastheadTitle(title) {
  const key = mastheadTitleKey(title)
  return key.length > 0 && FRONTIER_MASTHEAD_TITLES.includes(key)
}

/**
 * The kinds of notice a work can carry about another work, most serious first:
 * what a correction, a retraction, an expression of concern and a withdrawal
 * each are. They are four states of their own, and a feed that read all of them
 * as 「更正」 told a reader a retracted trial had merely been corrected.
 */
export const FRONTIER_NOTICE_KINDS = Object.freeze(['retraction', 'withdrawal', 'expression-of-concern', 'correction'])

/**
 * Crossref's `update-to` types, by what the relation says about the record that
 * carries it. The vocabulary is closed, so this is a table and not a pattern
 * (principle 5). A record that updates another work with one of the first four
 * kinds is a *notice about* that work; one that says it is a new version of it
 * is an item in its own right and says nothing against the other work.
 * @type {Readonly<Record<string, 'retraction' | 'withdrawal' | 'expression-of-concern' | 'correction' | 'new-version'>>}
 */
const FRONTIER_UPDATE_TYPE_KINDS = Object.freeze({
  retraction: 'retraction',
  partial_retraction: 'retraction',
  withdrawal: 'withdrawal',
  removal: 'withdrawal',
  expression_of_concern: 'expression-of-concern',
  correction: 'correction',
  corrigendum: 'correction',
  erratum: 'correction',
  new_version: 'new-version',
  new_edition: 'new-version',
})

/**
 * The kind of one `update_to` relation: one of `FRONTIER_NOTICE_KINDS`,
 * `'new-version'`, or `'update'` for anything else (an addendum, a
 * clarification, a type this table has not met). Only the first group are
 * notices; the last two are updates.
 * @param {unknown} type @returns {'retraction' | 'withdrawal' | 'expression-of-concern' | 'correction' | 'new-version' | 'update'}
 */
export function frontierUpdateKind(type) {
  const key = String(type ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  return Object.hasOwn(FRONTIER_UPDATE_TYPE_KINDS, key) ? FRONTIER_UPDATE_TYPE_KINDS[key] : 'update'
}
