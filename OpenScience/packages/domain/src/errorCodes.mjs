import { VCR_LONGITUDINAL_ERROR_CODES } from './vcrLongitudinal.mjs';
import { EVOLUTION_ERROR_MESSAGES } from './evolution.mjs';
import { READINESS_ERROR_MESSAGES_ZH } from './readinessCodes.mjs';
import { RESULT_WORKBENCH_ERROR_MESSAGES } from "./resultErrors.mjs";
import { DOCUMENT_EXPORT_ERROR_MESSAGES } from "./documentExport.mjs";
import { SOURCE_CHANGE_ERROR_MESSAGES } from "./sourceChange.mjs";
import { CONNECTOR_MISSING_CODES } from "./connectorCredentials.mjs";
import { DATA_SEMANTICS_ERROR_CODES, DATA_SEMANTICS_ERROR_MESSAGE_ZH } from "./dataSemantics.mjs";
import { EVIDENCE_CARD_ERROR_MESSAGES_ZH } from "./evidenceCard.mjs";
import { EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH } from "./evidenceUpkeep.mjs";
import { GENE_EXPRESSION_ERROR_MESSAGE_ZH, GENE_EXPRESSION_LIMITATION_ERROR_CODES, GENE_EXPRESSION_LIMIT_MESSAGE_ZH, GENE_EXPRESSION_RUN_FIX_ERROR_CODES } from "./geneExpression.mjs";

const EVIMED_SEARCH_MESSAGES = Object.freeze({
  evimed_membership_invalid_input: "请检查会员、订单或发票的填写内容后重试。",
  evimed_membership_response_invalid: "会员服务返回的数据暂时无法读取，请稍后重试。",
  evimed_membership_login_required: "会员授权已失效，请重新登录 EviMed 账号。",
  evimed_membership_forbidden: "当前账号没有执行这项会员操作的权限。",
  evimed_membership_rate_limited: "会员请求较多，请稍后重试。",
  evimed_membership_timeout: "会员服务响应超时，请稍后重试。",
  evimed_membership_unavailable: "会员服务暂时无法连接，请稍后重试。",
  evimed_membership_rejected: "会员服务未接受这次请求，请检查内容或刷新状态后重试。",
  evimed_membership_order_changed: "订单状态已变化，请刷新订单列表后继续。",
  evimed_membership_order_not_found: "当前账号中未找到这笔订单，请刷新订单列表。",
  evimed_membership_product_changed: "商品或价格已更新，请刷新套餐后重新选择。",
  evimed_membership_payment_invalid: "支付信息暂时无法确认，请刷新订单后重试。",
  evimed_membership_mutation_unknown: "暂未确认操作结果，请先刷新订单状态，避免重复提交。",
  evimed_membership_avatar_invalid: "头像暂时无法读取，请刷新资料或重新上传。",
  evimed_membership_profile_moderation_unavailable: "资料内容校验暂时不可用，请稍后重试。",
  evimed_membership_profile_content_rejected: "资料或头像未通过内容校验，请修改后重试。",
  evimed_membership_profile_update_unknown: "资料保存结果暂未确认，请先刷新资料，避免重复提交。",
  evimed_search_unavailable: "医学检索暂未开通，请联系管理员。",
  evimed_search_topics_unavailable: "主题推荐暂时无法加载，请稍后重试；你也可以直接输入检索词。",
  evimed_search_login_required: "请重新登录 EviMed 账号后继续检索。",
  evimed_search_credential_expired: "检索授权已失效，请重新登录 EviMed 账号。",
  evimed_search_forbidden: "当前 EviMed 账号没有使用这项功能的权限。",
  evimed_search_invalid_input: "请检查检索词、筛选条件和页码后重试。",
  evimed_search_reference_invalid: "这条详情链接已失效，请返回检索结果重新打开。",
  evimed_search_rate_limited: "检索请求较多，请稍后重试。",
  evimed_search_timeout: "检索响应超时，请稍后重试。",
  evimed_search_upstream_unavailable: "资料来源暂时无法连接，请稍后重试。",
  evimed_search_response_invalid: "资料来源返回的数据暂时无法读取，请稍后重试。",
  evimed_search_detail_unavailable: "暂时无法读取这条资料的详情，可尝试打开来源页面。",
  evimed_search_collection_unavailable: "当前分类暂不支持收藏。",
  evimed_evidence_zone_invalid_input: "请检查证据专区的填写内容后重试。",
  evimed_evidence_zone_invalid_response: "证据专区返回的内容暂时无法读取，请稍后重试。",
  evimed_evidence_zone_creation_forbidden: "当前账号暂无创建证据专区的权限。",
  evidence_zone_creation_unknown: "广场发布结果尚未确认，请先检查创建结果，避免重复创建。",
  evidence_zone_link_pending: "专区已创建，证据卡片尚未关联完成，请继续关联。",
  evidence_zone_creation_incomplete: "专区尚未创建完成，请继续完成这次创建。",
  evimed_evidence_zone_moderation_unavailable: "内容校验暂时不可用，请稍后重试。",
  evimed_evidence_zone_content_rejected: "内容未通过校验，请修改后再提交。",
  evimed_evidence_zone_image_rejected: "图片未通过校验，请选择其他图片。",
  evimed_evidence_zone_follow_conflict: "关注状态已发生变化，请刷新专区后再试。",
  evimed_evidence_factory_review_expired: "审核记录已变化或失效，请刷新待审核列表后再试。",
  evimed_evidence_factory_unavailable: "重新生成服务暂未开通，请联系管理员。",
  evimed_evidence_factory_failed: "重新生成请求未成功，请刷新列表确认卡片状态后再试。",
  evimed_evidence_factory_timeout: "重新生成请求等待超时，请刷新列表确认卡片状态，避免重复提交。",
});

/** The team's account adapter (the login page's phone form) and the names a registration cannot take: what the control plane refuses before it asks anything. */
const EVIMED_ACCOUNT_MESSAGES = Object.freeze({
  evimed_sms_rate_limited: "这个手机号获取验证码太频繁，请稍后再试。",
  account_name_reserved: "这个账号名是系统保留的，请换一个。",
})

/** The tool's own refusals a run repairs by changing what it sent, as opposed to the outages it waits out. */
const DATA_SEMANTICS_RUN_FIXES = ["semantics_request_invalid", "semantics_request_too_large", "semantics_dataset_invalid", "semantics_revision_conflict"];

/**
 * The cross-boundary error-code registry.
 *
 * Hidden knowledge: which failures a run can be asked to repair, which are the
 * source's fault and which are the run's own. Three subsystems used to answer
 * that question separately — the ledger, the preflight and the delivery gate —
 * and drifted apart three times. The classification now lives here, and the
 * ledger, the socket's run policy, the adapter and the browser all read it.
 *
 * §14 rule 17: every mapping function must land an unknown input on an
 * explicit `*_unknown` code and count it, never on "succeeded" or "no progress".
 */

// fix: a receipt naming the wrong path, a citation whose source was never
// recorded, a preserved file that was edited. The run has already done the
// work — the report and every deliverable are on disk — and the repair loop
// hands the specific issues back rather than regenerating anything.
//
// This used to name one code, so a package rejected for provenance was thrown
// away while an otherwise identical package rejected for traceability was
// repaired and delivered. Two production runs died that way with complete
// reports of 42 and 40 kB. The category is "the package is complete and the
// issue is actionable inside it", not any single member of it.
export const repairableEvidencePackageErrorCodes = new Set([
  "specialist_evidence_traceability_failed",
  "specialist_evidence_provenance_failed",
  "specialist_evidence_integrity_failed",
  "specialist_cited_source_unrecorded",
  "specialist_citation_invalid",
  "specialist_evidence_snapshot_missing",
  "specialist_evidence_snapshot_invalid",
  "specialist_evidence_snapshot_empty",
  // The delivery gate's own named defects (clinicalEvidencePackageErrorCode).
  // Each names one element of a finished package — a line, a number, a claim,
  // a reference — so each is repaired in place like the codes above it, never
  // regenerated. A code added there and forgotten here would silently turn a
  // repairable package into a discarded one, which is the failure this set was
  // introduced to stop.
  "practical_emergency_trigger_conditioned_on_medication_response",
  "regulatory_article_without_official_source",
  "declared-appraisal-must-execute",
]);

// A source the run could not read is a limitation to report, not a defect in
// the run. These codes all mean "this document was not obtainable", which the
// skill already instructs the agent to record in failedSources and work around.
export const recoverableEvidenceSourceErrorCodes = new Set([
  "vcr_read_changed",
  ...Object.keys(RESULT_WORKBENCH_ERROR_MESSAGES),
  // The data-semantics checks name why a table could not be checked; the check is
  // reported as not run and every other check, and the analysis, go on.
  "file_unreadable",
  "file_too_large",
  "format_unsupported",
  "tooluniverse_upstream_unavailable",
  "tooluniverse_unavailable",
  "tooluniverse_busy",
  "tooluniverse_rate_limited",
  "full_text_not_available",
  "full_text_upstream_unavailable",
  // `official_page_*` is what `web_read` answered under its old name, until
  // 2026-09-20. Nothing built since emits it, and every entry stays: a
  // runtime started from an image built before the rename speaks it until that
  // runtime is replaced, and a failed tool call with a code this registry does
  // not know fails the whole run (`agentRuns.mjs`).
  "official_page_upstream_unavailable",
  // A data source nobody has configured for this researcher — the deployment
  // holds no credential for it and they have not added their own. Failing the
  // run for that punished an agent that had handled the gap exactly as
  // instructed: it recorded the sources it could not read, declared the
  // limitation and wrote every deliverable. It is now the researcher's to fix
  // when they use the source (2026-10-04 ruling), so the run goes on with the
  // sources it has and the ledger records what was left out
  // (`connectorNeeds`). Derived from the connector registry, never listed by
  // hand: a connector added there is covered by this set at once.
  ...CONNECTOR_MISSING_CODES.keys(),
  "public_source_managed_gateway_required",
  "public_source_managed_credential_required",
  "public_source_pdf_not_open_access",
  "public_source_gateway_upstream_unavailable",
  // An upstream that was down, slow, or rate-limiting. A search hitting one of
  // these has not found nothing — it has failed to ask, and the run goes on to
  // ask elsewhere. HTTP 502 from a single public source failed an otherwise
  // complete run.
  "public_source_http_error",
  "public_source_unavailable",
  "public_source_invalid_response",
  "public_source_response_too_large",
  "public_source_pdf_unavailable",
  "public_source_pdf_too_large",
  "public_source_gateway_upstream_error",
  "public_source_gateway_unavailable",
  "public_source_gateway_timeout",
  "public_source_gateway_rate_limited",
  // One project's runtime asking the public-source gateway faster, or at once more, than a project may (2026-11-01,
  // `projectGatewayLimit.mjs`): the run asks again after the stated wait, or elsewhere.
  "public_source_gateway_project_rate_limited",
  "public_source_gateway_project_busy",
  // A source that said no to this caller (HTTP 401 or 403): the item exists and
  // the source will not serve it, so it is a limitation to report and retrying
  // cannot change it. The gateway names it apart from `..._upstream_error` so
  // a run is told "refused" and not "down" (plan section 5.7).
  "public_source_gateway_upstream_denied",
  // The three whole-result failures of the record and file operations
  // (`source_outcome.py`): refused, out of time, unreachable. Each is a fact
  // about a source, never a defect in the run; the tool says what to do next.
  "source_access_denied",
  "source_timeout",
  "source_unavailable",
  "public_source_gateway_response_invalid",
  "public_source_gateway_response_too_large",
  // `reference_list` asked Europe PMC about a DOI it holds no record of. The
  // run tracing a guideline's references has learned that one list is not
  // there and goes on to the next source (2026-09-23).
  "public_source_not_found",
  // The specialist adapter boundary — the Python agents this platform fronts.
  // These mean the downstream service was unreachable, erroring, or absent from
  // this deployment, which is the same fact as an unreachable public source: a
  // limitation to record, not a defect in the run. A pharmacovigilance run that
  // had written both of its declared deliverables was failed here, because no
  // adapter code was classified at all and the default is to fail.
  "adapter_unavailable",
  "adapter_http_error",
  "adapter_circuit_open",
  "adapter_unconfigured",
  "adapter_workload_token_unavailable",
  // A caller-selected id already exists in this project. The request is safe
  // and the job did not start; choosing a fresh id is sufficient, so this must
  // not fail a run that completes its evidence work through another path.
  "specialist_job_id_conflict",
  // "This deployment does not offer that tool", which is the deployment's
  // shape and not the run's mistake — the same class as an unconfigured
  // adapter, and recoverable for the same reason: the run notes the capability
  // it did not have and finishes with the sources it does.
  "tool_disabled",
  // The open-web gateway's own codes. Only the MCP tool's codes were classified
  // when this was built; the gateway module was never scanned, so the deployment
  // lacking a search backend, or the aggregator being down, killed runs that had
  // found their evidence elsewhere.
  "web_search_gateway_failed",
  "web_search_gateway_token_missing",
  // The long-running specialist workers (meta-analysis, the six Python agents)
  // and the science connectors. Absent, unconfigured, or not running is this
  // deployment's state, not the run's mistake: it records that the analysis
  // could not be produced and works with what it has.
  "meta_agent_unavailable",
  "meta_agent_unconfigured",
  "meta_agent_worker_unavailable",
  "meta_agent_python_unavailable",
  "meta_model_config_unavailable",
  "specialist_agent_unavailable",
  "mr_input_remote_auth_required",
  "mr_input_remote_metadata_unavailable",
  // The token-free GWAS Catalog path (2026-09-28): the catalogue or EBI FTP did
  // not answer, a study's file is missing, unharmonised, unreadable or over the
  // stream limit, too few variants reach genome-wide significance, or the
  // configured LD reference failed. What open data could give is the fact;
  // the run records it and delivers what it has.
  "mr_open_source_unavailable",
  "mr_open_source_too_large",
  "mr_open_source_format",
  "mr_open_source_unharmonised",
  "mr_open_no_instruments",
  "mr_open_clumping_failed",
  // A MetaAgent request that failed at the same step on every allowed run: the
  // engine could not produce the review, as with meta_agent_execution_failed.
  "meta_job_attempts_exhausted",
  "specialist_agent_unconfigured",
  "specialist_worker_unavailable",
  "specialist_python_unavailable",
  "specialist_model_config_unavailable",
  "pharmacy_reference_unconfigured",
  // The terminology file behind term_normalize is optional: absent, unreadable or invalid, the built-in table answers and the answer
  // says the file did not (terminology.py), so a missing file is never a failed run.
  "terminology_invalid",
  "terminology_unavailable",
  "terminology_unconfigured",
  "evimed_evidence_invalid_response",
  // The open web is the one channel that is expected to be partly unreachable:
  // engines rate-limit, serve CAPTCHAs, and suspend themselves, and a
  // deployment may have no metasearch backend at all. Every one of these means
  // the run failed to ask, not that it found nothing — it carries on with the
  // bibliographic channels, which is precisely what the skill tells it to do.
  // Adding the tool without classifying its codes failed a run that had
  // produced all ten deliverables, six full texts, and sixty-seven works.
  "web_search_unconfigured",
  "web_search_unavailable",
  "web_search_rate_limited",
  "web_search_project_rate_limited",
  "web_search_upstream_error",
  "web_search_timeout",
  "web_search_response_invalid",
  "web_search_response_too_large",
  "web_search_gateway_token_invalid",
  // DeepSeek's search declining a query under its content policy (2026-10-17):
  // a fact about that query and that engine, never about the topic.
  "web_search_content_refused",
  // Knowledge-base search not answering — switched off, an outage, a slow
  // index. The documents are still in the workspace to read and grep, which
  // is what the tool's own failure tells the run to do.
  "kb_search_disabled",
  "kb_search_unconfigured",
  "kb_search_unavailable",
  "kb_search_timeout",
  "kb_search_rate_limited",
  "kb_search_upstream_error",
  "kb_search_response_invalid",
  "kb_search_response_too_large",
  "kb_search_gateway_token_missing",
  "kb_search_gateway_token_invalid",
  // The knowledge base as a tree (kb_browse → kbBrowseGateway.mjs) not answering — the knowledge switch off, no
  // engine, an outage, a slow engine — or a page that is not at the path asked for (pages are rewritten by each
  // compile). The search and the files are still there, which is what the tool's own failure tells the run to use.
  "kb_browse_disabled",
  "kb_browse_unconfigured",
  "kb_browse_unavailable",
  "kb_browse_timeout",
  "kb_browse_rate_limited",
  "kb_browse_upstream_error",
  "kb_browse_response_invalid",
  "kb_browse_response_too_large",
  "kb_browse_gateway_token_missing",
  "kb_browse_gateway_token_invalid",
  "kb_browse_not_found",
  // A denied project context is an unavailable source, never permission to widen scope.
  "kb_browse_scope_denied",
  // The stored meaning of a dataset (dataset_semantics → dataSemanticsGateway.mjs) not answering — the module off,
  // an outage, a slow ledger. The analysis goes on from the files, as it did before the tool existed, and says it
  // did not have the recorded interpretation. The two codes a malformed call earns are the run's to fix and sit
  // in the terminal set below.
  ...DATA_SEMANTICS_ERROR_CODES.filter((code) => !DATA_SEMANTICS_RUN_FIXES.includes(code)),
  // NCBI Gene Expression Omnibus (gene_expression_series / gene_expression_differential, 2026-10-04): an input over one of
  // the six limits, identities that do not agree, a series with no matrix or one that cannot be read, an engine that is
  // not there. Each refuses that one retrieval or computation, the report says so, and the rest goes on. The codes a
  // malformed call earns are the run's to fix and sit in the terminal set below.
  ...GENE_EXPRESSION_LIMITATION_ERROR_CODES,
  // 「前沿动态」 search not answering — the module off or not open to this
  // account, an outage, a slow list. Its results were only ever leads; the
  // answer goes on with the literature, guideline and regulatory tools, which
  // is what the tool's own failure tells the run (frontier_search.py).
  "frontier_disabled",
  "frontier_search_unconfigured",
  "frontier_search_unavailable",
  "frontier_search_timeout",
  "frontier_search_rate_limited",
  "frontier_search_upstream_error",
  "frontier_search_response_invalid",
  "frontier_search_response_too_large",
  "frontier_search_gateway_token_missing",
  "frontier_search_gateway_token_invalid",
  // An item the conversation was opened from that the feed no longer holds (withdrawn, or an id nobody published): the run goes on
  // with the link it was given.
  "frontier_search_item_not_found",
  // A zone of 证据专区 the search named that this account cannot read (or that does not exist): the run searches without it.
  "frontier_search_zone_not_found",
  // The service's own name for it, which the gateway reads and answers as the line above: classified the same, so it is never fatal
  // should it reach a run unchanged.
  "frontier_item_not_found",
  // AI-ReAct synthesis is optional. A failed paid generation falls back to original-source search.
  "evidence_answer_gateway_error",
  "evidence_answer_unavailable",
  "evidence_answer_response_invalid",
  "ai_react_credential_rejected",
  "ai_react_generation_failed",
  "ai_react_generation_partial",
  "ai_react_invalid_stream",
  "ai_react_rate_limited",
  "ai_react_response_too_large",
  "ai_react_stream_truncated",
  "ai_react_timeout",
  "ai_react_unavailable",
  "ai_react_unconfigured",
  // 「循证 GEO」's runtime tools (geo_platform.py → geoGateway.mjs) not
  // answering: the module off or not open to this account, a conversation
  // outside a GEO project, the social channel not configured, an outage. The
  // run records that the platform's data was not reachable and goes on with
  // what it has; a social channel that did not answer is 「无信号」, never zero.
  "geo_disabled",
  "geo_no_project",
  "geo_unconfigured",
  "geo_gateway_unreachable",
  "geo_gateway_unavailable",
  "geo_gateway_timeout",
  "geo_gateway_rate_limited",
  "geo_gateway_token_missing",
  "geo_gateway_token_invalid",
  "geo_upstream_error",
  "geo_response_invalid",
  "geo_response_too_large",
  "social_posts_unconfigured",
  // A job the run asked to read on that is not there (aged out, or never this project's) or whose record could not be read: the
  // run searches again or goes on without it.
  "social_posts_job_unknown",
  "social_posts_job_unavailable",
  // 「虚拟临床研究」's runtime tools (vcr_platform.py → vcrGateway.mjs) not
  // answering, read exactly like GEO's: the module off or not open to this
  // account, a conversation outside a study, an outage. The run records that
  // the study's platform data was not reachable and goes on with what it has
  // — it never writes a number the engine did not compute, and a registry it
  // could not reach is 「不可得」, never zero.
  ...VCR_LONGITUDINAL_ERROR_CODES,
  "vcr_disabled",
  "vcr_no_study",
  "vcr_unconfigured",
  "vcr_gateway_unreachable",
  "vcr_gateway_unavailable",
  "vcr_gateway_timeout",
  "vcr_gateway_rate_limited",
  "vcr_gateway_token_missing",
  "vcr_gateway_token_invalid",
  "vcr_upstream_error",
  "vcr_response_invalid",
  "vcr_response_too_large",
  // The scenario help the runtime renders on request (`vcr_simulate` action shape) is generated into the
  // image from the domain's schemas; a build that lacks it says so and the run writes from the refusal's own list.
  "vcr_scenario_help_unavailable",
  "engine_unavailable",
  "registry_unavailable",
  // The trial registry answered, or could not, in a way that is a fact about the
  // record and not about the run: not configured here, no such record, a record
  // or an answer this build cannot read. The run reports the registry item as
  // 「不可得」 and goes on — it never writes a registry field it did not read.
  "registry_not_configured",
  "registry_not_found",
  "registry_record_unreadable",
  "registry_record_not_held",
  "registry_answer_unreadable",
  // A read the data plane refused — every table withheld from this principal,
  // or a document that is not this study's: the guardrail working. The run
  // carries on without that data and says so.
  "vcr_snapshot_withheld",
  "vcr_document_not_found",
  // What a computation's status can tell a run (`vcr_simulate` `status`): the
  // engine was not there, did not answer in time, or answered with something the
  // control plane will not take as a result (a receipt that does not verify, a
  // result that does not echo the job). Each means 「这一步暂不可用」, and the
  // study's other steps stand: a number the engine did not compute is never
  // written by the run instead.
  "vcr_engine_unconfigured",
  "vcr_engine_not_composed",
  // Composed and configured, but not answering its `/health` (readiness's warning).
  "vcr_engine_not_answering",
  "vcr_engine_unreachable",
  "vcr_engine_timeout",
  "vcr_engine_secret_missing",
  "vcr_engine_token_file_short",
  "vcr_engine_receipt_key_file_unavailable",
  "vcr_engine_catalogue_mismatch",
  "vcr_engine_not_found",
  "vcr_engine_response_invalid",
  "vcr_engine_receipt_invalid",
  "vcr_engine_result_invalid",
  "vcr_engine_result_mismatch",
  "vcr_job_failed",
  "vcr_job_canceled",
  // Parts of the module this deployment has not opened: the data plane, the
  // evidence and matching subsystems, the access check. The T0 steps, which
  // need none of them, run as always.
  "vcr_data_plane_unavailable",
  "vcr_data_plane_not_configured",
  "vcr_data_plane_unconfigured",
  "vcr_evidence_unavailable",
  "vcr_matching_unavailable",
  "vcr_access_unavailable",
  // The figure digitizer could not run: not composed here, busy, past its deadline, or its
  // container did not finish. The run records that the curve was not read and goes on with the
  // other work; it never writes a coordinate itself.
  "vcr_curve_digitizer_unavailable",
  "vcr_intake_busy",
  "vcr_intake_timeout",
  "vcr_intake_failed",
  // Host configuration the run cannot do anything about.
  "public_source_gateway_unconfigured",
  "public_source_dataset_unconfigured",
  "public_source_managed_credential_invalid",
  "public_source_gateway_credential_profile_required",
  // A refusal is the guardrail working, not the run breaking. The fetch tool
  // answers official_page_url_forbidden when an agent asks for a page outside
  // the approved official-document set; the agent is meant to hear "not that
  // one" and go elsewhere, which is exactly what it does. Failing the run for
  // it punishes the agent for having asked: one production run explored
  // professional.heart.org/en/science-news, was refused, obeyed, and went on to
  // write a complete package that passed preflight — and was then failed for
  // that single refused request, 50 tool calls after it stopped mattering.
  // Whether the package is sound is decided by the package checks below.
  //
  // The gateway's own refusals are the same judgment, and it answers them with
  // 403: the run asked for a source outside the approved set and was told no.
  // Its 401 is the host's credential configuration, which the run can no more
  // fix than a missing Unpaywall address above.
  "official_page_url_forbidden",
  "public_source_unsupported",
  // A downstream specialist service that could not complete. It is one tool a
  // run may call among many, and calling it is not what the run is judged on:
  // a production analysis wrote all seven deliverables, then was failed because
  // the research-topic service crashed on a PubMed 429 and a missing plotting
  // library — an outage in a helper container and an upstream rate limit,
  // neither of which is a defect in the analysis. Whether the package is sound
  // is what the package checks decide.
  "specialist_execution_failed",
  "meta_agent_execution_failed",
  // The same, for an engine the deployment's wall clock stopped
  // (`EVIMED_SPECIALIST_EXECUTION_TIMEOUT_SECONDS`, default three hours): it
  // hung, or ran past what one job may take. The job ends by this code with what
  // the engine had written kept in the workspace, and the run reports the
  // analysis as not finished rather than as wrong. `mr_analysis_timeout` is the
  // MR engine's own word for it.
  "specialist_job_timeout",
  "specialist_job_canceled",
  "meta_agent_job_timeout",
  "mr_analysis_timeout",
  "upstream_failed",
  "public_source_api_path_forbidden",
  "public_source_api_request_forbidden",
  "public_source_gateway_credential_profile_forbidden",
  "public_source_gateway_graphql_forbidden",
  "public_source_gateway_url_forbidden",
  "public_source_pdf_host_forbidden",
  "public_source_pdf_host_unresolved",
  "public_source_gateway_token_invalid",
  // The GEO probe. Everything here means "this deployment could not put the
  // question to the vendor", which is a limitation to state in the report — a
  // brand's visibility was not measured — and never a reason to discard work
  // that is otherwise complete. `geo_probe_plaintext_forbidden` and
  // `geo_probe_unconfigured` are the operator's transport decisions, obeyed by
  // a run that did nothing wrong; failing over those would repeat the
  // official_page_url_forbidden incident exactly.
  "geo_probe_unconfigured",
  // The inclusion channel's two refusals before a task is taken (not enabled
  // here; an engine not measured through it): the same operator decision as
  // an unconfigured probe, 2026-10-25.
  "geo_inclusion_disabled",
  "geo_inclusion_engine_not_allowed",
  "geo_probe_endpoint_invalid",
  "geo_probe_plaintext_forbidden",
  "geo_probe_busy",
  "geo_probe_rate_limited",
  "geo_probe_timeout",
  "geo_probe_unavailable",
  // The probe host refused this deployment's credential: no visibility was measured, which is a limitation to record, not a result.
  "geo_probe_unauthorized",
  "geo_probe_upstream_error",
  "geo_probe_not_found",
  "geo_probe_response_invalid",
  "geo_probe_response_too_large",
  "geo_probe_screenshot_too_large",
  "geo_probe_gateway_failed",
  "geo_probe_gateway_token_missing",
  "geo_probe_gateway_token_invalid",
  // Who may use the probe (Q-8, 2026-10-10): the module off or not open to the account, and one project's window of calls a minute.
  // Both mean "this runtime may not put a question to a vendor now", which is a limitation the report states, never a vendor
  // that stayed silent.
  "geo_probe_disabled",
  "geo_probe_gateway_rate_limited",
  // A task the host accepted whose answers could not be read afterwards (it is paid for and is never asked a second time), and a read of a
  // request id this project never had accepted or whose record has expired: limitations the report states, never a vendor that stayed silent.
  "geo_probe_result_unavailable",
  "geo_probe_request_unknown",
  // A task still running when the call's deadline passed (its request id comes back to be read on), and a screenshot whose name has
  // expired or is not one the probe host gave: the answer stands without it.
  "geo_probe_result_pending",
  "geo_probe_screenshot_expired",
  "geo_probe_screenshot_invalid",
  // The private evidence API is not configured for this deployment. It is host
  // configuration, like the Unpaywall case above, and the keyless public
  // sources are what the tool falls back to — failing a run over it would
  // punish an agent that did exactly what it was told.
  "evimed_evidence_unconfigured",
  // `locate_quote` (2026-09-18) asked about a preserved source that is not
  // there, or not text, or too large to search: the quotation stays unchecked,
  // which is what the gate would have said anyway. Nothing was fetched.
  "quote_source_not_found",
  "quote_source_unreadable",
  "quote_source_too_large",
  // The drug-label index (2026-09-18) is not shipped to this deployment, or
  // has no label under that approval number: a fact about the source, and
  // the other label connectors are still there to ask.
  "drug_label_index_unconfigured",
  "drug_label_not_found",
  // `web_read` (2026-09-20) reads any public page, so most answers it can get
  // are facts about the page: the site's robots.txt says no, the site needs a
  // browser this deployment does not have, the page is still unreadable after
  // rendering, gone, behind a login, too slow, built too deep to parse, or a
  // type nothing reads. Each is a limitation to report and another source to
  // try — a run that read eight regulator pages and hit one challenge page has
  // not failed.
  "web_read_robots_disallowed",
  "web_read_host_forbidden",
  "web_read_host_unresolved",
  "web_read_url_forbidden",
  "web_read_needs_browser",
  "web_read_unreadable",
  "web_read_page_too_complex",
  "web_read_not_found",
  "web_read_login_required",
  "web_read_upstream_error",
  "web_read_upstream_unavailable",
  "web_read_too_many_redirects",
  "web_read_content_type_unsupported",
  "web_read_document_parser_unavailable",
  "web_read_response_too_large",
  "web_read_timeout",
  "web_read_aborted",
  "web_read_busy",
  "web_read_runtime_busy",
  "web_read_host_busy",
  "web_read_page_out_of_range",
  // The deployment's own switches and the gateway being unreachable: host
  // facts, like an unconfigured web search.
  "web_read_disabled",
  "web_read_unavailable",
  "web_read_unconfigured",
  "web_read_failed",
  "web_render_unavailable",
  "web_render_disabled",
  "web_render_failed",
  "web_render_timeout",
  "web_render_busy",
  // The document parser behind a web read of a PDF: the source was reached and
  // could not be turned into text this time.
  "source_parser_unavailable",
  "source_parser_failed",
  "source_parser_timeout",
  "source_parser_response_invalid",
  "source_parser_response_too_large",
  "source_format_unsupported",
]);


// The other half of the same judgment, kept explicit so that neither list can
// quietly become the default. A failure here says the run's own machinery
// broke — it could not write what it fetched, or it built a request the
// gateway could not parse — and that is worth failing over even when
// deliverables exist. The gateway draws the same line by status: it refuses
// with 403 and rejects a malformed request with 400.
//
// Every code an evidence tool emits must appear in one set or the other; the
// test that enumerates the tool sources holds that line, so a code added to the
// MCP server cannot silently inherit "fails the run" by never being classified.
export const terminalEvidenceSourceErrorCodes = new Set([
  // The artifact could not be preserved, so nothing downstream can quote it.
  "full_text_workspace_invalid",
  "official_page_workspace_invalid",
  "full_text_output_invalid",
  "official_page_output_invalid",
  // A malformed request is still the run's own problem: unlike a refusal, the
  // tool never got far enough to have an opinion about the source.
  "public_source_query_invalid",
  "public_source_pmid_invalid",
  // The N04 operations (2026-10-04): an identifier list with no identifier in it,
  // an NCT id or compareTo that is not one, and a label request that names both or
  // neither of drug and setid. The run built the request wrongly; nothing was asked.
  "public_source_identifier_invalid",
  "public_source_trial_id_invalid",
  "public_source_label_invalid",
  // A record or label that was read and could not be written into the workspace, so
  // nothing downstream can quote it (as full_text_output_invalid).
  "public_source_trial_snapshot_failed",
  "public_source_label_snapshot_failed",
  // `locate_quote` asked with no quote, or with a path outside the preserved
  // sources, or ran where no managed workspace exists: the run's own request
  // or the runtime's own set-up, never a fact about a source.
  "quote_invalid",
  "quote_source_invalid",
  "quote_workspace_unavailable",
  // A label id or section name the run built wrongly, a label that could not
  // be written into the workspace (so nothing downstream can quote it), or an
  // index file this server cannot trust -- as with pharmacy_reference_invalid.
  "drug_label_id_invalid",
  "drug_label_section_unknown",
  "drug_label_preservation_failed",
  "drug_label_index_invalid",
  "public_source_url_invalid",
  "public_source_dataset_invalid",
  "public_source_gateway_invalid",
  "official_page_url_invalid",
  "full_text_identifier_invalid",
  "public_source_gateway_accept_invalid",
  "public_source_gateway_body_invalid",
  "public_source_gateway_body_too_large",
  "public_source_gateway_content_type_invalid",
  "public_source_gateway_credential_profile_invalid",
  "public_source_gateway_doi_invalid",
  "public_source_gateway_evimed_request_invalid",
  "public_source_gateway_field_invalid",
  "public_source_gateway_method_invalid",
  "public_source_gateway_url_invalid",
  "public_source_gateway_variables_invalid",
  // A relation query addressed with something that is not a PubTator3 concept
  // identifier, or with a relation type PubTator3 does not record. Both are the
  // run holding the instrument wrong: normalize the term again with `annotate`
  // and the identifier comes back. Nothing was asked of the source.
  "pubtator_concept_invalid",
  "pubtator_relation_invalid",
  // Named like a refusal, answered as a 400: the runtime tried to supply
  // credentials itself, which it must never do. That is the runtime
  // misbehaving, not a source declining to be read.
  "public_source_gateway_credential_parameter_forbidden",
  // Retrieved, but unusable as evidence, which the run must not paper over.
  "full_text_body_missing",
  "official_page_content_missing",
  "full_text_pdf_encrypted",
  "full_text_pdf_not_machine_readable",
  "full_text_pdf_reader_missing",
  "full_text_pdf_unreadable",
  "full_text_too_large",
  "full_text_upstream_invalid",
  "full_text_xml_invalid",
  "official_page_too_large",
  "official_page_response_invalid",
  // `web_read` asked with no usable URL or page number, or could not write
  // the snapshot it read (so nothing downstream can quote it), or got an
  // answer from its own gateway it could not parse.
  "web_read_url_invalid",
  "web_read_page_invalid",
  "web_read_workspace_invalid",
  "web_read_output_invalid",
  "web_read_response_invalid",
  // The adapter was reached and the request or the answer was wrong. A
  // malformed call is the run's to correct; a response without provenance
  // cannot be quoted, whatever it contains.
  "adapter_url_invalid",
  "adapter_contract_invalid",
  "engine_execution_context_invalid",
  "adapter_invalid_response",
  "adapter_redirect_forbidden",
  "adapter_missing_provenance",
  // The MCP server refusing the call itself: a tool that does not exist, input
  // that does not validate, an assessment request that is not well formed.
  "unknown_tool",
  "invalid_input",
  "ai_react_invalid_input",
  "ai_react_question_invalid",
  "invalid_assessment",
  "invalid_assessment_action",
  "invalid_assessment_requirements",
  // A search the gateway could not parse: the query, its bounds, or its size.
  // The run rewrites and asks again.
  "web_search_query_invalid",
  "web_search_request_invalid",
  "web_search_request_too_large",
  "web_search_categories_invalid",
  "web_search_language_invalid",
  "web_search_limit_invalid",
  "web_search_time_range_invalid",
  // The same for a knowledge-base search the gateway could not parse.
  "kb_search_query_invalid",
  "kb_search_limit_invalid",
  "kb_search_source_ids_invalid",
  "kb_search_request_invalid",
  "kb_search_request_too_large",
  // And a knowledge-base browse: an operation, root, path, pattern or bound the run built wrongly.
  "kb_browse_op_invalid",
  "kb_browse_root_invalid",
  "kb_browse_path_invalid",
  "kb_browse_pattern_invalid",
  "kb_browse_offset_invalid",
  "kb_browse_limit_invalid",
  "kb_browse_request_invalid",
  "kb_browse_request_too_large",
  // And a clinical score (clinical_score → clinical_scores.py): an id, version, item, unit or value the run got wrong, an item
  // it did not give, or a patient outside the score's population. The calculation is declined with the reason and computes
  // nothing; every other answer goes on (`clinical_score_kit.ERROR_CODES` is the list, held equal by a test).
  "clinical_score_request_invalid",
  "clinical_score_unknown_id",
  "clinical_score_unknown_version",
  "clinical_score_unknown_input",
  "clinical_score_input_invalid",
  "clinical_score_unit_invalid",
  "clinical_score_out_of_range",
  "clinical_score_not_applicable",
  "clinical_score_missing_inputs",
  "clinical_score_assume_absent_invalid",
  ...DATA_SEMANTICS_RUN_FIXES,
  // The same for a gene-expression call: an accession, group, path or output directory the run built wrongly, a capture it
  // edited, a result directory that already holds a different analysis (its own results are kept).
  ...GENE_EXPRESSION_RUN_FIX_ERROR_CODES,
  // And for a frontier search: a filter outside its closed vocabulary.
  "frontier_search_query_invalid",
  "frontier_search_lane_invalid",
  "frontier_search_specialty_invalid",
  "frontier_search_window_invalid",
  "frontier_search_mode_invalid",
  "frontier_search_limit_invalid",
  "frontier_search_id_invalid",
  "frontier_search_zone_invalid",
  "frontier_search_request_invalid",
  "frontier_search_request_too_large",
  // And for 「循证 GEO」's tools: a `what` outside the tool's vocabulary, a
  // filter or payload the gateway cannot read, a social query it cannot send.
  // A single invalid item of a write is not one of these — it is refused in the
  // answer's `issues` while the rest are written (principle 14). Nor is an
  // outage: a write the store's own constraint refused (`geo_write_rejected`)
  // is a payload that cannot be stored as sent, so the run corrects it rather
  // than going on without the platform's data.
  "geo_request_invalid",
  "geo_request_too_large",
  "geo_read_what_invalid",
  "geo_read_filter_invalid",
  "geo_write_what_invalid",
  "geo_write_payload_invalid",
  "geo_plan_file_required",
  "geo_write_rejected",
  // The three refusals of a diagnosis start or recovery the gateway passes to
  // the run by name, because each has its own next step: a request key already
  // spent on another request (use a new one), a cell whose recovery is used up
  // (report it as not measured), and a recovery that may call the provider a
  // second time (only the person can accept that). The other refusals of an
  // import, start or recovery reach the run as `geo_write_payload_invalid`, so
  // they are page codes (`GEO_ROUTE_ERROR_CODES`), not these.
  "geo_request_key_conflict",
  "geo_recovery_exhausted",
  "geo_recovery_acknowledgment_required",
  "social_posts_query_invalid",
  "social_posts_platform_invalid",
  "social_posts_sort_invalid",
  "social_posts_limit_invalid",
  "social_posts_request_invalid",
  "social_posts_job_invalid",
  // And 「虚拟临床研究」's, on the same line: a `what` outside the vocabulary, a
  // filter or payload the gateway cannot read, a simulate action that is not
  // start or status. A single invalid item of a write is again not one of
  // these — `vcr_write` refuses it in `issues` and writes the rest.
  "vcr_request_invalid",
  "vcr_request_too_large",
  "vcr_read_what_invalid",
  "vcr_read_filter_invalid",
  "vcr_write_what_invalid",
  "vcr_write_payload_invalid",
  "vcr_simulate_action_invalid",
  "vcr_simulate_payload_invalid",
  // A computation names the object it is for; the answer says which ones the study holds.
  "vcr_simulate_subject_required",
  "vcr_simulate_subject_unknown",
  "vcr_job_not_found",
  // The run's own request was wrong: a job the engine's protocol refuses (the
  // scenario names a key the method does not read, a design it does not
  // implement, a number out of its range), or an engine that rejected what the
  // control plane sent. And the per-item refusals of a write, which are answered
  // as `issues` beside the items that were written rather than failing the
  // call: they are here because the run's answer to each is the same — correct
  // that item and write it again — and a code no set names would inherit
  // "fails the run" by omission.
  "vcr_job_scenario_invalid",
  "vcr_job_kind_invalid",
  "vcr_engine_job_invalid",
  "vcr_engine_rejected",
  "registry_id_invalid",
  "vcr_write_empty",
  "vcr_write_field_forbidden",
  "vcr_write_refused",
  "vcr_write_value_invalid",
  "vcr_criterion_malformed",
  "vcr_evidence_unverified",
  // An evidence item whose source is an EviMed card's page (flywheel F23): the run reads the card's primary source and writes that.
  "vcr_evidence_source_is_card",
  "vcr_evaluation_input_restricted",
  "vcr_evaluation_input_changed",
  "vcr_evaluation_input_unavailable",
  "vcr_evaluation_dataset_not_found",
  "vcr_evaluation_request_invalid",
  "vcr_evaluation_holdout_unavailable",
  "vcr_matching_vocabulary_unavailable",
  "vcr_curve_provenance_unavailable",
  "vcr_method_validation_untrusted",
  "vcr_curve_provenance_invalid",
  "vcr_curve_source_changed",
  // The calibration a run stated for a figure is impossible (an axis that runs backwards, a survival
  // axis past its scale, a negative start time): the run reads the axis labels again and states them right.
  "vcr_curve_calibration_invalid",
  "vcr_number_format_unknown",
  "vcr_number_mcse_missing",
  "vcr_number_typed",
  "vcr_number_unbound",
  "vcr_number_unparsed",
  "vcr_interval_unnamed",
  // A model card or an assessment record the run wrote is stored as it stands and says what it has not said; a section the
  // platform writes itself is refused by name: the run fills what it was told is its own.
  "vcr_model_card_incomplete",
  "vcr_model_assessment_incomplete",
  // A comparator's records (the target trial, the applicability) and an effect card's role that the run has not written: reminders in
  // the answer of the write that saved the object. The object is saved and computed as it stands.
  "vcr_comparator_record_incomplete",
  "vcr_assumption_role_missing",
  "vcr_evidence_item_incomplete",
  // A publication's number the platform could not hold against a text it read: saved as reported and unchecked, a reminder on the item.
  "vcr_evidence_reported_unverified",
  // The numbers of an extracted value (or of a trial's values) that do not agree with each other: a note on the item, which is saved as read.
  "vcr_evidence_values_inconsistent",
  // A second, independent reading of the passage a value was read from found another number: a note on the card, the first value stands.
  "vcr_evidence_second_read_differs",
  // A candidate trial written for a registry record that has no original eligibility wording (ChiCTR is a listing): saved, every criterion
  // unknown for 缺登记原文. A warning on the item the run wrote, not a refusal.
  "registry_text_missing",
  "vcr_report_section_invalid",
  // Malformed calls into the specialist workers and the science connectors:
  // a bad action, an id that is not one, a path outside the workspace, an
  // argument the schema rejects. The run rewrites the call.
  "meta_action_invalid",
  "meta_topic_required",
  "meta_job_id_invalid",
  "meta_job_state_invalid",
  "meta_job_state_too_large",
  "meta_input_path_invalid",
  "meta_output_scope_invalid",
  "meta_workspace_invalid",
  "meta_agent_root_invalid",
  "specialist_action_invalid",
  "specialist_input_required",
  "specialist_input_invalid",
  "specialist_input_path_invalid",
  // The manuscript or data file the run named is not in the project workspace, or holds no readable text: the engine did not start and
  // the answer says what is there instead. The run asks the person for the file; it does not retry the same call.
  "specialist_input_not_found",
  "specialist_no_input",
  // Declared local MR inputs need correction or a fresh job. Missing clumping
  // evidence must never be repaired by inventing a preclumped declaration.
  "mr_input_invalid",
  "mr_input_path_invalid",
  "mr_input_changed",
  "mr_input_size_limit",
  "mr_input_clumping_required",
  "mr_input_manifest_invalid",
  // A declared input that gives no way to derive the effect size (no beta/OR with its standard error, interval or z value).
  "mr_input_effect_underivable",
  // GWAS Catalog sources run one direction per job; the run starts two.
  "mr_input_direction_unsupported",
  // A catalogue identifier the run gave that resolves to no study, or a PubMed
  // id with several: the refusal lists the studies to choose from.
  "mr_open_source_invalid",
  "mr_open_source_not_found",
  "mr_open_source_ambiguous",
  // A second MetaAgent review started while one runs in the project: the answer
  // names the running job, which the run polls instead.
  "meta_job_already_running",
  "specialist_job_id_invalid",
  "specialist_job_not_found",
  "specialist_job_state_invalid",
  "specialist_job_state_too_large",
  "specialist_output_scope_invalid",
  "specialist_workspace_invalid",
  "specialist_agent_root_invalid",
  "specialist_project_env_invalid",
  "science_connector_unknown",
  "science_connector_tool_invalid",
  "science_connector_site_invalid",
  "science_connector_query_invalid",
  "science_connector_request_invalid",
  "science_connector_request_too_large",
  "science_connector_schema_invalid",
  "science_connector_series_invalid",
  "science_connector_period_invalid",
  "science_connector_database_invalid",
  "science_connector_arguments_invalid",
  "science_connector_argument_required",
  "science_connector_argument_unknown",
  "science_connector_enum_invalid",
  "science_connector_integer_invalid",
  "science_connector_number_invalid",
  "science_connector_string_invalid",
  "science_connector_string_pattern_invalid",
  "science_connector_value_above_maximum",
  "science_connector_value_below_minimum",
  "pharmacy_reference_invalid",
  // The GEO probe's own 400s: the run asked for an operation, a vendor, a flag,
  // or a screenshot name outside the closed vocabulary. Unlike a refusal, that
  // is the run's own request being wrong, and the caller has to see it rather
  // than record a vendor as silent.
  "geo_probe_op_invalid",
  "geo_probe_question_invalid",
  "geo_probe_provider_invalid",
  "geo_probe_flag_invalid",
  "geo_probe_screenshot_name_invalid",
  "geo_probe_request_invalid",
  "geo_probe_request_too_large",
  "geo_probe_request_id_invalid",
]);

/**
 * Kernel-boundary codes the adapter lands a DSH turn on (§6.4). `interrupted`
 * is written by the persistence backend on cold load, not by the loop, so it
 * reaches us as a stopped run rather than a failed one.
 *
 * `blocked` is a pre-step rejection: a plugin refused the turn before its first
 * model call, which no tool had a part in. It mapped to `runtime_tool_error`
 * while a tool failure could end a run; the ledger has recorded it as a session
 * error with the sub-code `turn_blocked` since, and the wire now says the same
 * (2026-10-04).
 */
export const TURN_END_ERROR_CODES = Object.freeze({
  completed: null,
  aborted: 'runtime_canceled',
  blocked: 'runtime_session_error',
  error: 'runtime_session_error',
  'max-tokens': 'runtime_session_error',
  interrupted: 'runtime_stopped',
  unknown: 'runtime_turn_end_unknown',
})

/**
 * A turn that ended in `error` because the model call itself was refused, keyed
 * by the kernel's code for that refusal. Our model gateway answers 402 for one
 * reason only — the account's or the run's spending limit refused the call
 * (usageLedger `usage_budget_exceeded`); a provider's own 402 is answered as 502.
 * Read as `runtime_session_error`, a run stopped by its budget told the reader
 * to retry, which spends nothing and changes nothing (2026-09-27: three
 * autopilot verifications with a ¥0.42 budget each, refused on their first
 * ¥1.03 reservation).
 */
export const TURN_END_WIRE_ERROR_CODES = Object.freeze({
  HTTP_402: 'runtime_spend_limit_reached',
})

/**
 * The same refusal, keyed by the HTTP status the kernel recorded beside its
 * code. The code is the kernel's vocabulary and was renamed under us: 0.1.5
 * said `HTTP_402`, 0.1.7 says `QUOTA` — and from the pin change of 2026-09-28
 * a run its budget stopped read `runtime_session_error` again (found on
 * production 2026-10-05). The status is ours: the gateway answers 402 for the spending limit and
 * nothing else. `QUOTA` alone is not read as the limit, because the kernel
 * derives it from wording as well, and the gateway's 502 for a provider whose
 * own balance is exhausted would qualify — that one is the operator's to fix,
 * not the researcher's budget.
 */
export const TURN_END_WIRE_STATUS_ERROR_CODES = Object.freeze({
  402: 'runtime_spend_limit_reached',
})

/** Sub-codes that qualify a kernel-boundary code without multiplying the codes. */
export const TURN_END_SUB_CODES = Object.freeze({
  blocked: 'turn_blocked',
  'max-tokens': 'model_max_tokens',
})

/**
 * Runtime and transport failures the control plane raises. Every one of them
 * used to be able to look like "the run made no progress"; §14 rule 5 requires
 * that reading history or status failing lands here and is counted instead.
 */
export const RUNTIME_ERROR_CODES = Object.freeze([
  'runtime_canceled',
  'runtime_stopped',
  'runtime_session_error',
  'runtime_spend_limit_reached',
  'runtime_session_not_found',
  // Not written onto a run by the ledger since 2026-10-04: a research tool that
  // failed and was not corrected is a notice on the run (`run_tool_failed`),
  // and a turn that ended on its own is judged by what it produced. Kept, with
  // its sentence, so a run recorded before then is still explained by name.
  // Nothing maps onto it any more: the kernel's `blocked` turn end is
  // `runtime_session_error` with the sub-code `turn_blocked`.
  'runtime_tool_error',
  'runtime_turn_end_unknown',
  'runtime_history_unavailable',
  'runtime_status_unavailable',
  'runtime_event_stream_unavailable',
  'runtime_wire_protocol_mismatch',
  'runtime_seam_missing',
  'runtime_sandbox_unavailable',
  'runtime_preset_unavailable',
  'runtime_bundle_version_mismatch',
  'runtime_domain_version_mismatch',
  // A run that wrote its deliverable and then stopped without ever submitting
  // it for grading. Distinct from `runtime_stopped` on purpose: both end with
  // a container that is gone and no receipt, but one lost work to an
  // interruption and the other produced a complete package and never asked for
  // a verdict on it. Reported as the same code, the second reads as
  // infrastructure trouble and the actual cause — the run stopped short of its
  // own contract — is invisible.
  //
  // Not written by the ledger since 2026-10-04: a package that is on disk is
  // delivered, marked unverified, with the same fact as a notice
  // (`run_deliverable_never_submitted`). Kept, with its sentence, so a run
  // recorded before then is still explained by name.
  'runtime_deliverable_never_submitted',
])

/** Codes the socket's own tools return in the `{ok:false, code}` envelope (§8.1). */
export const SOCKET_TOOL_ERROR_CODES = Object.freeze([
  'deliverable_rejected',
  // The structured half of a report-shaped package, checked from its own bytes.
  // Advisory: the blocking budget is spent, so these are findings a run repairs
  // and the ledger counts, not reasons to withhold a delivery.
  'deliverable_json_unparseable',
  // A link the run's own snapshot lists and no retrieval tool of the run
  // returned: a notice until its distribution is observed (principle 4).
  'cited_source_unretrieved',
  // A link over plain HTTP: reachable, so a notice (the manifest's
  // `citationsResolvable`, applied in the run's gate since 2026-09-28).
  'citation_plain_http',
  // A link to one of EviMed's own evidence-card pages: the platform's reading of
  // sources is an index, so the run is asked to cite the card's primary sources
  // (flywheel plan §4.3 rule 2). Advice; nothing is withheld.
  'platform_card_cited',
  'deliverable_run_receipt_shape',
  'deliverable_run_receipt_unbound',
  'deliverable_run_artifact_missing',
  'deliverable_table_shape',
  'deliverable_run_degraded',
  'deliverable_unknown',
  'deliverable_dependency_pending',
  'deliverable_attempts_spent',
  'run_incomplete',
  'plan_missing_clarifications',
  'plan_invalid',
  'plan_absent',
  'capability_unknown',
  'capability_inputs_invalid',
  'contract_kind_unknown',
  'contract_kind_ambiguous',
  'attempt_limit_reached',
  'budget_exhausted',
  'unattended_question_unavailable',
  'path_guard_denied',
  'subagent_failed',
  'capsule_unavailable',
  'review_unavailable',
])

/** Codes the unified analysis layer raises (§29.4 rule 17). */
export const ANALYSIS_ERROR_CODES = Object.freeze([
  'source_unreadable',
  'parser_failed',
  'extractor_slot_missing',
  'connector_rate_limited',
  'connector_unauthorized',
  'connector_unavailable',
  'source_too_large',
  'source_duplicate',
  'source_missing',
  // The engine's own terminal record says the analysis did not run or did not finish (D4-5 / D5-1, 2026-12-10): a peer review
  // that never got a manuscript, a Mendelian randomization that failed at its data source. The run's files are still handed over;
  // its label is 未完成, never 已完成. The engine's own code travels in `errorDetail`, said by `analysisNotRunMessage`.
  'specialist_analysis_not_run',
])

/** Codes the credit and metering layer raises (§25). */
export const CREDIT_ERROR_CODES = Object.freeze([
  'credits_exhausted',
  // The same refusal on a deployment whose wallet is simulated: its own code so
  // the sentence a reader sees says 模拟 and never offers a real top-up.
  'simulated_credits_exhausted',
  'credits_daily_limit_reached',
  'credits_weekly_limit_reached',
  'usage_metering_unavailable',
])

/**
 * The refusals that say 「this account's allowance cannot pay for the start」: the
 * balance gate's own, on a real wallet and on a simulated one. They are the
 * codes work waits on — a scheduled run is deferred, never failed, and a
 * programme step stays pending — so a place that waits for credits asks this
 * list rather than one literal, or the simulated refusal would be a failure there.
 */
export const BALANCE_REFUSAL_CODES = Object.freeze(['credits_exhausted', 'simulated_credits_exhausted'])

/**
 * Every code the control plane can write onto a *finished run* — the one place
 * a code is read by a researcher rather than by a tool loop.
 *
 * It is enumerated separately because the coverage arithmetic over
 * `ALL_ERROR_CODES` answers the wrong question: of the 253 codes there, the
 * overwhelming majority are tool-boundary codes that never end a run (until
 * 2026-10-04 `terminalFromMessages` collapsed an uncorrected one into
 * `runtime_tool_error`; now it reaches a researcher only as a notice on a run
 * that finished), while fifteen codes that really do end runs —
 * `runtime_monitor_stalled`, `specialist_deliverable_not_accepted`,
 * `superseded_by_dispatch` and the rest of this list — were in no registry at
 * all. The browser filled the gap with a twenty-key table of its own whose
 * default sentence was 「运行未通过核验。」, so a run killed on a fifteen-minute
 * stall timer told the researcher their evidence had failed quality control.
 * Every member here therefore carries an *exact* sentence (the family fallback
 * is not good enough for a verdict) and an outcome class, and the test holds
 * that line.
 *
 * Not a closed set at runtime, and deliberately not treated as one:
 * `sanitizeErrorCode` admits any well-formed lowercase identifier, and the run
 * monitor's catch forwards whatever code the runtime controller's `HttpError`
 * carried. That is why `errorCodeOutcome` and `errorCodeMessage` must both be
 * total. This list is what we promise to explain by name.
 */
export const RUN_VERDICT_ERROR_CODES = Object.freeze([
  // The platform stopped the run. None of these is a judgment about the work.
  'runtime_canceled',
  'runtime_stopped',
  'runtime_session_error',
  // No longer written (2026-10-04, see `RUNTIME_ERROR_CODES`); a run recorded
  // before then still carries it and is explained by its sentence.
  'runtime_tool_error',
  'runtime_turn_end_unknown',
  'runtime_deliverable_never_submitted',
  'runtime_monitor_stalled',
  // The model answered nothing, and the run left no file. The provider's bad minutes, not a verdict on the work.
  'model_empty_reply',
  'runtime_monitor_timeout',
  'runtime_monitor_failed',
  'runtime_prompt_rejected',
  'runtime_prompt_admission_busy',
  'runtime_prompt_admission_invalid',
  'runtime_prompt_lost',
  // The run's dispatch ended before the prompt reached the kernel (2026-12-10, R-PERF A1): the work never started, so retrying is safe.
  'dispatch_timeout',
  'dispatch_interrupted',
  'runtime_prompt_not_seen',
  // Manufactured by `sanitizeErrorCode` for a code that is not a well-formed
  // identifier. The system invents it for itself, so it has to be able to
  // explain it: it used to reach the browser's table, miss, and be reported as
  // a failed verification.
  'runtime_error',
  'superseded_by_dispatch',
  // Refused by the delivery gate. The package is on disk and the issues are
  // actionable inside it — every sentence for these says so, because "your
  // files are gone" is what 28 of 179 production runs looked like.
  //
  // The first two are no longer written by the ledger (2026-10-04): the
  // delivery receipt is our own record and labels a delivery, it does not
  // refuse one. A run whose files are on disk is delivered, marked unverified,
  // with the receipt's account of what moved as a notice; one with nothing on
  // disk ends `specialist_required_output_missing`, which says what is missing.
  // They stay, with their sentences, so a run recorded before then is still
  // explained by name.
  'specialist_deliverable_not_accepted',
  'specialist_receipt_digest_mismatch',
  'specialist_required_output_missing',
  'specialist_required_output_stale',
  'specialist_required_skill_missing',
  'specialist_contract_unavailable',
  'specialist_citation_invalid',
  'specialist_citation_integrity_failed',
  'specialist_cited_source_unrecorded',
  'specialist_delegated_evidence_read',
  'specialist_evidence_snapshot_missing',
  'specialist_evidence_snapshot_invalid',
  'specialist_evidence_snapshot_empty',
  'specialist_evidence_traceability_failed',
  'specialist_evidence_provenance_failed',
  'specialist_evidence_integrity_failed',
  'specialist_evidence_repair_failed',
  'specialist_evidence_repair_snapshot_failed',
  // Retired on 2026-09-17 with the question ledger and the search log they
  // judged: nothing writes them any more. Kept, with their sentences, so a run
  // recorded before then is still explained by name rather than by the
  // engine-failure fallback.
  'specialist_question_coverage_missing',
  'specialist_question_coverage_invalid',
  'specialist_question_coverage_unsupported',
  'specialist_question_coverage_gap_overstated',
  'specialist_question_coverage_understated',
  'specialist_screening_ledger_mismatch',
  // The named defects `clinicalEvidencePackageErrorCode` returns.
  'practical_emergency_trigger_conditioned_on_medication_response',
  'regulatory_article_without_official_source',
  'declared-appraisal-must-execute',
])

/**
 * The two ways a runtime start meets a ceiling, and what each asks of the
 * caller (2026-10-05). The deployment's slots are shared with other products
 * on a small host, so a start that finds every one of them taken is a place in
 * line: `runtime_capacity_full` is waited out — by the shell with a backoff, by
 * a run's dispatch for a bounded time, by every worker as a deferral. The
 * per-user ceiling (`runtime_limit_exceeded`) is the researcher's own doing —
 * their other conversations are what hold the room — and stays an honest
 * refusal with its own sentence. Both are 429.
 */
export const RUNTIME_ROOM_WAIT_CODES = Object.freeze(['runtime_capacity_full'])

/** Every refusal of a runtime start for want of room, whoever's it is: the codes a worker defers on without spending an attempt. */
export const RUNTIME_ROOM_REFUSAL_CODES = Object.freeze([...RUNTIME_ROOM_WAIT_CODES, 'runtime_limit_exceeded'])

/** @typedef {'wait' | 'autopilot' | 'slots' | 'room' | 'preparing' | 'spend' | 'retry'} RuntimeStartRecovery */

/**
 * What a researcher is to do about a refused runtime start, by its cause (2026-10-07).
 *
 * The shell used to read the class of the code — `capped`, "a ceiling or a hold" — and offer the allowance page
 * for every one of them. That class is right for a worker deciding whether to spend an attempt and wrong for a
 * person: a runtime still being cleaned up, one that is stopping, the project's own scheduled research and a
 * spending cap are four different things to do, and a reader whose project was held for a cleanup was sent to
 * their usage page for hours, where nothing could lift it (impeccable audit B03). This closed table names what
 * to do instead, by code and never by prose:
 *
 *  - `wait`       the platform is finishing something: the opening asks again by itself, then offers a retry
 *                 and the results the project already holds (`runtime_cleanup_required`, `runtime_busy`)
 *  - `autopilot`  the project's own scheduled research holds the runtime: a retry, and the page of scheduled tasks
 *  - `slots`      the researcher's own ceiling of simultaneous conversations: end one, then retry
 *  - `room`       every slot of the deployment is taken: a place in line (`RUNTIME_ROOM_WAIT_CODES`)
 *  - `preparing`  the project's runtime settings are being applied, or one of its short admission holds (memory upkeep, another
 *                 input being admitted) is on: opened again by itself a few times
 *  - `spend`      a spending ceiling or an empty allowance: no retry can lift it, the page that states it can
 *  - `retry`      anything else, including a rate limit and a code this table has never heard of
 *
 * @type {Readonly<Record<string, RuntimeStartRecovery>>}
 */
export const RUNTIME_START_RECOVERY = Object.freeze({
  runtime_cleanup_required: 'wait',
  runtime_busy: 'wait',
  runtime_source_kernel_mismatch: 'retry',
  runtime_source_helper_unavailable: 'retry',
  runtime_source_inventory_limit: 'retry',
  runtime_source_busy: 'wait',
  runtime_source_identity_changed: 'retry',
  runtime_ui_response_invalid: 'retry',
  runtime_reserved_for_autopilot: 'autopilot',
  runtime_limit_exceeded: 'slots',
  runtime_capacity_full: 'room',
  plugin_apply_in_progress: 'preparing',
  // 2026-12-11: every admission-busy code waits like an apply (E6 #12, P05). Each is a short hold on one project or conversation that
  // the control plane names a definitive refusal (`RuntimeManager.dispatchPrompt`), and the frame reads its wait set from this table.
  memory_source_cleanup_busy: 'preparing',
  memory_context_publication_busy: 'preparing',
  runtime_prompt_admission_busy: 'preparing',
  usage_budget_exceeded: 'spend',
  runtime_spend_limit_reached: 'spend',
  credits_exhausted: 'spend',
  simulated_credits_exhausted: 'spend',
  credits_daily_limit_reached: 'spend',
  credits_weekly_limit_reached: 'spend',
})

/**
 * The recovery for a refused runtime start. The code decides; the HTTP status
 * only places a 402 that carries no code we know, which our model gateway
 * answers for the spending limit and for nothing else.
 * @param {unknown} code @param {number} [status]
 * @returns {RuntimeStartRecovery}
 */
export function runtimeStartRecovery(code, status) {
  const text = String(code ?? '')
  if (Object.hasOwn(RUNTIME_START_RECOVERY, text)) return RUNTIME_START_RECOVERY[text]
  if (/^credits_/.test(text) || status === 402) return 'spend'
  return 'retry'
}

/**
 * Codes a person meets outside a run's verdict: a refusal before anything
 * starts.
 *
 * These never reach `run.errorCode`, but they do reach a human — a 402 at the
 * moment they press Send, a 423 while a bounded run holds the
 * runtime —
 * and each was previously rendered as its raw English identifier or swallowed
 * entirely.
 */
export const CONTROL_PLANE_ERROR_CODES = Object.freeze([
  // The product job ledger's own terminal and waiting words (`productJobRetry.mjs`, the source and plugin workers): they end or hold a
  // background job, never a run.
  'product_job_deferrals_exhausted',
  'source_ingestion_waiting',
  'plugin_waiting_for_runtime',
  // 2026-11-02: the data-analysis API's own limits (`dataAnalysisRoutes.mjs`, `dataAnalysisService.mjs`).
  'analysis_input_busy',
  'analysis_limit_reached',
  // 2026-10-13: memory on OpenViking's native engine. The first four are what a person on the memory page can be answered
  // with; the `memory_gateway_*` ones are what the memory gateway answers a runtime's memory plugin (`memoryGateway.mjs`).
  // Source deletion keeps original bytes, native cleanup and uncertain lineage as separate states.
  'official_promotion_authority_changed',
  'runtime_source_identity_changed',
  'runtime_source_busy',
  'runtime_source_inventory_limit',
  'runtime_source_helper_unavailable',
  'runtime_source_kernel_mismatch',
  'source_deletion_unavailable',
  'source_deletion_pending',
  'source_deletion_identity_changed',
  'source_deletion_limit',
  'memory_source_cleanup_busy',
  'memory_context_publication_busy',
  'memory_source_cleanup_unavailable',
  'memory_summary_rebuild_failed',
  'memory_source_body_changed',
  'memory_source_deleted',
  'memory_source_lineage_unverified',
  'memory_gateway_source_changed',
  'runtime_ui_response_invalid',
  'memory_engine_unavailable',
  'memory_engine_unsupported',
  'memory_content_refused',
  // 2026-10-25: 「从其他 AI 导入」 (`nativeMemoryImport.mjs`): the account paused memory, asked too often, the offer is gone or the text could not be read.
  'memory_import_paused',
  'memory_import_rate_limited',
  'memory_import_expired',
  'memory_import_unavailable',
  'memory_engine_invalid',
  'memory_gateway_disabled',
  'memory_gateway_unauthenticated',
  'memory_gateway_role_refused',
  'memory_gateway_route_refused',
  'memory_gateway_uri_refused',
  'memory_scope_denied',
  'memory_gateway_body_invalid',
  'memory_gateway_payload_too_large',
  'memory_gateway_rate_limited',
  'memory_gateway_tool_refused',
  'memory_gateway_upstream_unavailable',
  'memory_gateway_upstream_invalid',
  'memory_gateway_failed',
  'forget_request_input_limit',
  'forget_request_judge_invalid',
  'forget_request_judge_unavailable',
  'forget_request_messages_unavailable',
  'forget_request_review_invalid',
  'memory_history_archive_invalid',
  'memory_history_archive_unavailable',
  'memory_history_privacy_unavailable',
  'memory_history_scope_denied',
  'memory_history_secret_review_unavailable',
  'memory_history_source_changed',
  'memory_history_source_invalid',
  'memory_history_source_unproven',

  // 2026-10-12: the memory map (`memoryMap.mjs`) — switched off, asked for what it does not have, and the topics it cannot make.
  'memory_map_disabled',
  'memory_map_invalid',
  'memory_map_edges_full',
  'memory_topic_not_found',
  'memory_topic_invalid',
  'memory_topics_unavailable',
  'usage_budget_exceeded',
  'runtime_reserved_for_autopilot',
  'runtime_busy',
  'runtime_cleanup_required',
  // 2026-10-05: the per-user ceiling — the researcher's own doing, refused as
  // such — and the deployment's own: every research environment taken, which
  // is a place in line and not a failure (`RUNTIME_ROOM_WAIT_CODES`).
  'runtime_limit_exceeded',
  'runtime_capacity_full',
  // 2026-10-04: a start or a prompt that met a plugin apply on its project
  // after the control plane's own wait ran out — the first conversation after a
  // release, while the runtime is restarted and verified.
  'plugin_apply_in_progress',
  'agent_run_active',
  'agent_run_limit_reached',
  // 2026-09-18 (C4): the per-account project ceiling, said with its reason,
  // and the one project that can be neither archived nor deleted.
  'project_limit_reached',
  'default_project_protected',
  'illegal_state_transition',
])

/**
 * Codes a knowledge-base intake records on a source, or answers an upload with.
 *
 * A researcher meets these on the source card and in the upload toast, never
 * in a run's verdict; they are here so each one is held to having a Chinese
 * sentence like every other code a person can read. Private: nothing outside
 * this module needs the list, only the guarantee.
 *
 * No format is refused at upload (2026-10-13). `source_format_unsupported` is
 * what a parser answers about a document it was asked to read and cannot — a
 * pasted link, a public page's file; `source_original_*` (`SOURCE_ORIGINAL_CODES`
 * in `sourceDocuments.mjs`) is why a stored document has no text, and is not a
 * failure of anything.
 */
const sourceIntakeErrorCodes = Object.freeze([
  'source_format_unsupported',
  'source_original_media',
  'source_original_unread',
  'source_original_engine_failed',
  'source_original_no_text',
  'source_parser_payload_too_large',
  'source_parser_input_too_large',
  'source_parser_auth_failed',
  'source_parser_document_unreadable',
  'source_parser_quota_exhausted',
  'source_parser_rate_limited',
  'source_parser_unavailable',
  'source_parser_timeout',
  'source_parser_upstream_error',
  'source_parser_unconfigured',
  'source_parser_budget_exceeded',
  'source_parser_spend_unrecordable',
  'source_parser_rejected',
  'source_parser_response_invalid',
  'source_parser_response_too_large',
  'source_changed',
  // 「添加网页链接」 and 「新建笔记」 (`knowledgeBaseEntries.mjs`): the answers to one pasted address or one note. The page
  // reader's own codes (`web_read_*`) are written for a run that tries another source; a person who pasted a link is
  // told which of these it was.
  'source_link_invalid',
  'source_link_private',
  'source_link_blocked',
  'source_link_login_required',
  'source_link_not_found',
  'source_link_unreadable',
  'source_link_too_large',
  'source_link_unavailable',
  'source_link_busy',
  'source_link_unreachable',
  'source_link_failed',
  'source_link_required',
  'source_note_invalid',
  'source_note_required',
  // The compiled pages (知识页): a save that lost to a newer round, a file nobody edits, a round that did not finish.
  'knowledge_page_changed',
  'knowledge_page_not_editable',
  'knowledge_page_empty',
  'knowledge_page_not_found',
  'knowledge_pages_disabled',
  'knowledge_task_expired',
  'knowledge_compile_failed',
  'knowledge_compile_cancelled',
  'knowledge_compile_misplaced',
  // Personal storage is where an account keeps its own materials, not a project, so it has no pages to compile.
  'knowledge_storage_project',
  // A save, a copy or a retry that was chosen on a version of the document that has moved on since (a note edited elsewhere,
  // a document replaced); the page reloads and the person chooses again.
  'source_revision_conflict',
  // 连接网盘 (`openListClient.mjs`): OpenList's own refusals, named so the
  // browse toast says what happened rather than a bare 502. No storage covers
  // the account's namespace; the deployment's credential was not accepted.
  'openlist_storage_missing',
  'openlist_credential_rejected',
  'openlist_permission_denied',
])

/**
 * Codes the personal library answers with (`libraryService.mjs`): shown where
 * a document is added to the library, removed from it, or published from it
 * into the capsule. Private for the same reason as the intake list.
 */
const libraryErrorCodes = Object.freeze([
  'library_unavailable',
  'library_payload_invalid',
  'library_source_invalid',
  'library_item_not_found',
  'library_full',
  'library_source_removed',
  'library_understanding_missing',
  'library_capsule_unavailable',
  'library_publish_busy',
  // 「适用的项目」 of a document (2026-10-28): the list is not "all" or ids, or names a project a document cannot be sent to.
  'library_projects_invalid',
  'library_project_invalid',
])

/**
 * Codes sharing a memory capsule answers with (`capsuleTransferService.mjs`):
 * shown in 分享与导入 where a pack is exported or opened. Private for the same
 * reason as the library list. `capsule_export_empty` was a bare 400 on the
 * owner's own account (2026-09-26 audit, M-6); it is a state with a sentence.
 */
const capsuleTransferErrorCodes = Object.freeze([
  'capsule_export_empty',
  'capsule_recipient_unknown',
  'capsule_password_required',
  // The password key derivation (`capsuleKdfGate.mjs`, `capsuleContainer.mjs`; review C-10, 2026-10-10): it runs one at a time
  // in this process and gives an account one place in the line, so a request that finds this account's place taken or the
  // line full is told to try again; and a container whose password wrap asks for a cost this platform never wrote is not run.
  'capsule_password_busy',
  'capsule_password_params_unsupported',
  // An account keeps a bounded number of live snapshots (`CapsuleTransferService`, review C-10).
  'capsule_snapshots_limit',
  // 「回到上一版」 on a learned method (`learningService.rollback`): a method
  // with one body has nothing to go back to, which is a fact about the
  // method, not 「内容已发生变化」 — what a bare 409 used to be read as.
  'method_no_earlier_version',
  'method_revision_unavailable',
  'user_feedback_invalid',
  'user_feedback_attachment_invalid',
  'user_feedback_not_found',
  'user_feedback_forbidden',
  'user_feedback_rate_limited',
])

/**
 * Codes the 「循证 GEO」 routes answer with (`geoRoutes.mjs`, `/api/geo/*`):
 * the module off, a project that is not this account's, a request the page
 * built wrong, an action whose worker is not composed. The page reads them
 * (it never shows one); they are here so each is held to a Chinese sentence
 * and so the route tests can prove every code they emit is registered.
 */
/**
 * Codes the 「虚拟临床研究」 routes answer with (`vcrRoutes.mjs`, `/api/vcr/*`) and
 * the codes its runtime channel answers with (`vcrGateway.mjs`,
 * `/internal/vcr/v1`). Registered here for the reason GEO's are: each is held
 * to a Chinese sentence, and the route and gateway tests can prove every code
 * they emit is a code somebody enumerated. `vcr_job_not_found` is in both
 * lists and the set below folds it; `registry_unavailable` is the one code
 * that is not the module's own — it is what a trial registry that cannot be
 * reached answers, and the run is told to carry on without it.
 */
export const VCR_ROUTE_ERROR_CODES = Object.freeze([
  'vcr_not_enabled',
  'vcr_path_invalid',
  'vcr_payload_invalid',
  'vcr_conversation_busy',
  'vcr_conversation_unavailable',
  'vcr_calculation_research_required',
  'agent_run_dispatch_conflict',
  'vcr_study_not_found',
  'vcr_study_paused',
  'vcr_name_invalid',
  'vcr_tier_invalid',
  'vcr_tier_unsupported',
  'vcr_intended_use_invalid',
  'vcr_status_invalid',
  'vcr_step_invalid',
  'vcr_definition_missing',
  'vcr_simulate_subject_required',
  'vcr_simulate_subject_unknown',
  'vcr_records_not_found',
  'vcr_records_not_synthetic',
  'vcr_records_quality_missing',
  'vcr_records_unavailable',
  // The rows of a generated table as a page (2026-10-14): a patient the table does not hold, a sort or filter the table has no column
  // for, a table too long to be sorted whole.
  'vcr_patient_not_found',
  'vcr_rows_query_invalid',
  'vcr_rows_too_large',
  'vcr_tab_not_found',
  'vcr_job_kind_invalid',
  'vcr_job_scenario_invalid',
  'vcr_job_not_found',
  'vcr_budget_invalid',
  'vcr_assumption_invalid',
  'vcr_review_kind_invalid',
  'vcr_decision_invalid',
  'vcr_regulatory_contact_invalid',
  'vcr_export_kind_invalid',
  'vcr_export_not_found',
  'vcr_model_invalid',
  'vcr_member_role_invalid',
  'vcr_recruitment_retired',
  'vcr_forbidden',
  'vcr_unavailable',
  'vcr_action_invalid',
  'vcr_criterion_state_invalid',
  'vcr_pack_not_found',
  'vcr_pack_invalid',
  'vcr_definition_not_found',
  'vcr_definition_invalid',
  'vcr_model_assessment_not_found',
  'vcr_publications_not_enabled',
  'vcr_publication_not_found',
  'vcr_publication_not_ready',
  'vcr_publication_patient_data',
  'vcr_platform_packs_not_enabled',
  'vcr_pack_not_curated',
  'vcr_predictions_not_enabled',
  'vcr_prediction_number_refused',
  'vcr_prediction_scenario_not_found',
  'vcr_prediction_not_from_engine',
  'vcr_prediction_unreadable',
])

export const VCR_GATEWAY_ERROR_CODES = Object.freeze([
  ...VCR_LONGITUDINAL_ERROR_CODES,
  'vcr_disabled',
  'vcr_no_study',
  'vcr_gateway_token_missing',
  'vcr_gateway_token_invalid',
  'vcr_gateway_rate_limited',
  'vcr_gateway_timeout',
  'vcr_gateway_unavailable',
  'vcr_request_invalid',
  'vcr_request_too_large',
  'vcr_read_what_invalid',
  'vcr_read_filter_invalid',
  'vcr_read_changed',
  'vcr_write_what_invalid',
  'vcr_write_payload_invalid',
  'vcr_simulate_action_invalid',
  'vcr_simulate_payload_invalid',
  'vcr_simulate_subject_required',
  'vcr_simulate_subject_unknown',
  'registry_unavailable',
  // What the trial registry channel answers (`trialRegistryClient.mjs`): each
  // reaches the run as itself, because 「没有这条登记」 and 「登记库没配置」 are
  // different facts and the run reports them differently.
  'registry_not_configured',
  'registry_not_found',
  'registry_busy',
  'registry_page_timeout',
  'registry_page_unreadable',
  'registry_watch_timeout',
  'registry_id_invalid',
  'registry_record_unreadable',
  'registry_record_not_held',
  'registry_answer_unreadable',
  // A read the data plane refused: every table of the snapshot is withheld from
  // this principal, or the subject document is not this study's. The guardrail
  // working, not the run breaking — the run carries on without it.
  'vcr_snapshot_withheld',
  'vcr_document_not_found',
])

/**
 * The per-item issue codes of `vcr_write` and its report renderer (2026-09-29):
 * an item refused in `issues` while the rest of the write stands, a criterion
 * whose requirement is outside the closed grammar, an evidence citation the
 * platform could not verify against the record it names, a number in a report
 * that is typed rather than bound. The run reads them and corrects that item.
 */
export const VCR_WRITE_ISSUE_CODES = Object.freeze([
  'vcr_write_empty',
  'vcr_write_field_forbidden',
  'vcr_write_refused',
  'vcr_write_value_invalid',
  'vcr_criterion_malformed',
  'vcr_evidence_unverified',
  'vcr_evidence_source_is_card',
  'vcr_curve_provenance_unavailable',
  'vcr_method_validation_untrusted',
  'vcr_curve_provenance_invalid',
  'vcr_curve_source_changed',
  'vcr_curve_calibration_invalid',
  'vcr_curve_digitizer_unavailable',
  'vcr_number_format_unknown',
  'vcr_number_mcse_missing',
  'vcr_number_typed',
  'vcr_number_unbound',
  'vcr_number_unparsed',
  'vcr_interval_unnamed',
  'vcr_model_card_incomplete',
  'vcr_model_assessment_incomplete',
  'vcr_comparator_record_incomplete',
  'vcr_assumption_role_missing',
  'vcr_evidence_item_incomplete',
  'vcr_evidence_reported_unverified',
  'vcr_evidence_values_inconsistent',
  'vcr_evidence_second_read_differs',
  'registry_text_missing',
  'vcr_report_section_invalid',
])

/**
 * The rest of 「虚拟临床研究」's codes: refusals and states of the module's own
 * subsystems that a page shows a person (members, access to data, the data
 * plane, the engine channel, the referral ledger and its contact stop) and the
 * background loops' health. None reaches a run's verdict — the gateway hands the
 * run only the codes in `VCR_GATEWAY_ERROR_CODES` — but each is held to a
 * sentence, and the server's scan of its own sources holds every literal to
 * this list (`vcrErrorCodesRegistered.test.mjs`).
 */
export const VCR_MODULE_ERROR_CODES = Object.freeze([
  // Patient-matching host ABI refusals and operator diagnostics.
  'patient_matching_action_invalid',
  'patient_matching_apply_failed',
  'patient_matching_child_unbound',
  'patient_matching_computation_unavailable',
  'patient_matching_continuation_failed',
  'patient_matching_continuation_superseded',
  'patient_matching_discovery_query_limit',
  'patient_matching_decision_mismatch',
  'patient_matching_dispatch_conflict',
  'patient_matching_embedding_failed',
  'patient_matching_embedding_input_invalid',
  'patient_matching_embedding_invalid',
  'patient_matching_execution_mismatch',
  'patient_matching_execution_not_found',
  'patient_matching_failed',
  'patient_matching_flash_required',
  'patient_matching_generation_changed',
  'patient_matching_generation_unavailable',
  'patient_matching_index_access_denied',
  'patient_matching_index_build_failed',
  'patient_matching_index_dimensions_unsupported',
  'patient_matching_index_embedding_unavailable',
  'patient_matching_index_extension_missing',
  'patient_matching_index_generation_immutable',
  'patient_matching_index_manifest_mismatch',
  'patient_matching_index_not_ready',
  'patient_matching_index_query_failed',
  'patient_matching_index_query_invalid',
  'patient_matching_index_records_invalid',
  'patient_matching_index_resource_invalid',
  'patient_matching_index_source_changed',
  'patient_matching_index_vector_invalid',
  'patient_matching_input_invalid',
  'patient_matching_input_limit',
  'patient_matching_invocation_unavailable',
  'patient_matching_knowledge_changed',
  'patient_matching_knowledge_query_invalid',
  'patient_matching_knowledge_unavailable',
  'patient_matching_model_input_limit',
  'patient_matching_model_access_denied',
  'patient_matching_model_endpoint_invalid',
  'patient_matching_model_identity_mismatch',
  'patient_matching_model_price_unavailable',
  'patient_matching_model_refused',
  'patient_matching_model_response_invalid',
  'patient_matching_model_response_limit',
  'patient_matching_model_sources_changed',
  'patient_matching_model_unconfigured',
  'patient_matching_native_result_invalid',
  'patient_matching_operand_source_mismatch',
  'patient_matching_origin_unavailable',
  'patient_matching_original_mismatch',
  'patient_matching_original_required',
  'patient_matching_priority_failed',
  'patient_matching_priority_input_limit',
  'patient_matching_priority_invalid',
  'patient_matching_probe_failed',
  'patient_matching_protocol_empty',
  'patient_matching_rank_input_invalid',
  'patient_matching_recovery_failed',
  'patient_matching_reference_unavailable',
  'patient_matching_release_invalid',
  'patient_matching_release_unavailable',
  'patient_matching_rerank_disabled',
  'patient_matching_rerank_failed',
  'patient_matching_rerank_invalid',
  'patient_matching_resource_unavailable',
  'patient_matching_result_not_found',
  'patient_matching_runtime_cancel_unconfirmed',
  'patient_matching_runtime_image_changed',
  'patient_matching_scope_mismatch',
  'patient_matching_search_not_found',
  'patient_matching_selection_invalid',
  'patient_matching_source_changed',
  'patient_matching_source_mismatch',
  'patient_matching_source_withdrawn',
  'patient_matching_task_cancelled',
  'patient_matching_task_frozen',
  'patient_matching_task_not_found',
  'patient_matching_token_invalid',
  'patient_matching_unavailable',
  'patient_matching_waiting_for_round',
  'patient_matching_worker_unavailable',
  'vcr_protocol_source_mismatch',
  'vcr_campaign_invalid', 'vcr_completion_covered', 'vcr_experiment_cancel_failed', 'vcr_experiment_enqueue_failed', 'vcr_experiment_invalid', 'vcr_experiment_not_found', 'vcr_experiment_repair_failed', 'vcr_plan_replicates',
  'vcr_task_context_deleted', 'vcr_completion_canceled', 'vcr_completion_disclosed', 'vcr_completion_notice_failed', 'vcr_completion_observed', 'vcr_completion_exhausted', 'vcr_finish_hooks_exhausted', 'vcr_completion_origin_invalid', 'vcr_completion_origin_unavailable', 'vcr_completion_unavailable', 'vcr_invocation_unavailable', 'vcr_job_advance_failed', 'vcr_model_version_changed', 'vcr_patient_context_invalid', 'vcr_object_reference_invalid',
  'vcr_backup_status_unavailable', 'vcr_backup_unhealthy', 'vcr_backup_references_missing', 'vcr_subject_table_unreadable',
  'vcr_table_meaning_not_proposed', 'vcr_table_meaning_failed', 'vcr_table_meaning_not_recorded',
  'registry_reported_not_site_confirmed',
  'vcr_clinical_fact_invalid',
  'vcr_cloud_permission_invalid',
  'vcr_cloud_processing_not_authorized',
  'vcr_cloud_run_unattributed',
  'vcr_matching_input_changed',
  'vcr_matching_evaluator_changed',
  'vcr_matching_selection_invalid',
  'vcr_matching_snapshot_missing',
  'vcr_matching_snapshot_unavailable',
  'vcr_upload_original_unavailable',
  'vcr_projection_invalid',
  'vcr_projection_permission_changed',
  'vcr_projection_quote_invalid',
  'vcr_projection_span_invalid',
  'vcr_projection_unavailable',
  'vcr_subject_not_found',
  // withdrawal of consent and the erasure of a record's text (2026-10-10)
  'vcr_document_withdrawn',
  'vcr_subject_withdrawn',
  'vcr_erasure_unavailable',

  'review_proof_stale', 'document_review_conversion_incomplete', 'document_review_conversion_failed',
  'vcr_evaluation_input_restricted', 'vcr_evaluation_input_changed', 'vcr_evaluation_input_unavailable',
  'vcr_evaluation_dataset_not_found', 'vcr_evaluation_request_invalid', 'vcr_evaluation_holdout_unavailable',
  'vcr_matching_vocabulary_unavailable', 'registry_unsupported', 'registry_terms_forbid_commercial_use',
  // data intake (the data tab and its routes; plan §8.1)
  'vcr_data_file_name_invalid', 'vcr_data_file_too_large', 'vcr_data_file_unreadable', 'vcr_data_format_unsupported',
  'vcr_source_file_not_found', 'vcr_source_file_frozen', 'vcr_source_file_changed',
  'vcr_field_map_invalid', 'vcr_field_map_changed', 'vcr_field_map_unconfirmed',
  'vcr_snapshot_no_tables', 'vcr_snapshot_profile_timeout', 'vcr_snapshot_profile_too_large',
  'vcr_grant_invalid', 'vcr_grant_not_found', 'vcr_grant_owner_only',
  // a PDF or Word record converted to text inside the deployment, and the
  // disposable container that does it (vcrRecordExtract.mjs, vcrIntakeController.mjs)
  'vcr_document_needs_text', 'vcr_document_unreadable', 'vcr_document_too_long', 'vcr_document_converter_unavailable', 'vcr_document_parser_unavailable', 'vcr_document_parser_failed',
  'vcr_intake_busy', 'vcr_intake_timeout', 'vcr_intake_failed', 'vcr_intake_input_invalid',
  'vcr_intake_source_invalid', 'vcr_intake_source_changed', 'vcr_intake_payload_invalid', 'vcr_intake_format_invalid', 'vcr_intake_map_changed',
  // a source held in FHIR, OMOP or ADaM, converted to the module's tables in the same container (vcrImport.mjs)
  'vcr_import_not_this_format', 'vcr_import_nothing_to_import', 'vcr_import_unreadable', 'vcr_import_version_unsupported',
'vcr_import_columns_unknown', 'vcr_import_entry_failed', 'vcr_import_failed', 'vcr_import_original_gone', 'vcr_import_proposal_failed', 'vcr_import_some_skipped',
  'vcr_import_converter_unavailable', 'vcr_import_cell_too_long', 'vcr_import_original_changed', 'vcr_import_person_too_many_documents', 'vcr_import_person_too_much_text',
  'vcr_import_row_too_long', 'vcr_import_too_many_bytes', 'vcr_import_too_many_entries', 'vcr_import_zip_too_large', 'vcr_import_zip_too_many_entries',
  // evidence and matching
  'vcr_asof_invalid', 'vcr_assessment_not_found', 'vcr_candidate_trial_not_found', 'vcr_criteria_missing', 'vcr_pool_endpoint_key_required',
  'vcr_precedent_not_in_study', 'vcr_protocol_version_not_found',
  'vcr_assessment_save_failed', 'vcr_evaluation_failed', 'vcr_recheck_failed', 'vcr_parsed_criteria_unreadable', 'vcr_parsed_criteria_unsaved',
  // the batch reading of patient records (vcrMatchBatch.mjs) and the short record of a result (vcrResultRecord.mjs)
  'vcr_extract_failed', 'vcr_extract_incomplete', 'vcr_extract_timeout', 'vcr_extract_unreadable', 'vcr_extract_context_too_large', 'vcr_extract_questions_invalid', 'vcr_extract_replan_required', 'vcr_result_not_found',
  // judging patients against trials (vcrMatchJudge.mjs)
  'vcr_match_answer_unreadable', 'vcr_match_judge_cut_off', 'vcr_match_judge_failed', 'vcr_match_judge_incomplete', 'vcr_match_judge_network', 'vcr_match_judge_nothing_to_read', 'vcr_match_judge_nothing_to_resume', 'vcr_match_judge_timeout',
  'vcr_match_no_patient_text', 'vcr_match_note_changed', 'vcr_match_nothing_finished', 'vcr_match_stopped_early', 'vcr_match_job_ceiling', 'vcr_match_record_changed',
  // the reordering of a patient's candidate trials (vcrCandidateRerank.mjs): it fails open
  'vcr_rerank_unconfigured', 'vcr_rerank_timeout', 'vcr_rerank_unavailable', 'vcr_rerank_auth_failed', 'vcr_rerank_upstream_error', 'vcr_rerank_response_invalid',
  // jobs, derived tables and the orchestrator's step notes
  'vcr_job_kind_retired', 'vcr_job_retire_failed', 'vcr_derived_table_missing', 'vcr_population_profile_missing', 'vcr_derived_table_unsupported', 'vcr_engine_table_invalid', 'vcr_job_attempts_exhausted',
  'vcr_object_unknown', 'vcr_scenario_endpoint_missing', 'vcr_scenario_grid_empty', 'vcr_scenario_unknown_fields',
  'vcr_model_not_applicable', 'vcr_model_not_found', 'vcr_model_interface_not_hosted',
  // a computation that is not about the population it is filed under, and one the engine's budget cannot finish (vcrSnapshotBinding.mjs, vcrSynthesisLimits.mjs)
  'vcr_cohort_binding_mismatch', 'vcr_synthesis_too_large', 'vcr_synthesis_may_not_finish',
  // members and access to data
  'vcr_member_role_unknown',
  'vcr_member_user_required',
  'vcr_member_owner_fixed',
  'vcr_access_no_actor',
  'vcr_role_forbids',
  'vcr_no_grant',
  'vcr_source_not_found',
  'vcr_source_withdrawn',
  'vcr_purpose_not_granted',
  'vcr_outside_window',
  'vcr_field_not_granted',
  'vcr_field_sealed',
  'vcr_field_identifying',
  'vcr_snapshot_not_found',
  'vcr_snapshot_not_named',
  // the data plane
  'vcr_analysis_table_invalid',
  'vcr_artifact_outside_plane',
  'vcr_artifact_remove_failed',
  'vcr_data_plane_location_missing',
  'vcr_data_plane_location_outside',
  'vcr_data_plane_location_runtime_readable',
  'vcr_snapshot_profile_failed',
  // the engine channel and its jobs
  'vcr_engine_job_remove_failed',
  'vcr_engine_result_mismatch',
  'vcr_model_exists',
  // the module's own health
  'vcr_migration_failed',
  'vcr_engine_receipt_key_unusable',
  'vcr_loop_failed',
  'vcr_orchestrator_failed',
  'vcr_worker_loop_missing',
  'vcr_worker_loop_failing',
  'vcr_worker_loop_stalled',
])

/**
 * The issue codes the engine protocol's validators return
 * (`validateEngineJob`, `validateCallerInputs`, `validateScenario`,
 * `validateRowRule`, `validateRequirement`, `validateEngineResult`,
 * `validateCounts`): one per refused field, rendered to the person or model that
 * caused it. They live with the protocol in `vcrEngineJob.mjs` and
 * `vcrRules.mjs`; the test `vcrProtocolCodesRegistered` walks those sources.
 */
export const VCR_PROTOCOL_ISSUE_CODES = Object.freeze([
  // a job
  'job_not_object', 'job_field_unknown', 'job_id_invalid', 'study_id_invalid', 'protocol_version_mismatch',
  'kind_unknown', 'method_unknown', 'kind_method_mismatch', 'method_version_missing', 'method_version_mismatch',
  'seed_invalid', 'replicates_invalid', 'replicates_missing', 'cpu_limit_invalid', 'cores_invalid', 'batch_size_invalid',
  // its inputs
  'inputs_missing', 'input_not_object', 'input_kind_missing', 'input_kind_unknown', 'input_kind_caller_only',
  'input_id_invalid', 'input_version_missing', 'input_hash_invalid', 'input_hash_missing', 'input_value_source_invalid',
  'input_value_source_missing', 'input_location_invalid', 'input_location_missing', 'input_location_forbidden',
  'input_field_unknown', 'input_shape_invalid', 'input_source_not_individual', 'patient_input_required', 'snapshot_required',
  'input_column_sources_invalid', 'input_column_source_invalid', 'input_column_source_not_individual',
  // its scenario
  'scenario_missing', 'scenario_value_invalid', 'scenario_field_unknown', 'scenario_field_missing',
  'endpoint_unknown', 'endpoint_not_supported', 'design_unknown', 'design_not_supported',
  // the two rule grammars
  'rule_op_unknown', 'rule_shape_invalid', 'rule_too_deep', 'rule_too_large', 'rule_column_unknown', 'rule_expression_forbidden',
  // a result
  'result_not_object', 'status_unknown', 'scenario_hash_invalid', 'conclusion_missing', 'conclusion_unknown',
  'conclusion_status_mismatch', 'not_estimable_rule_missing', 'not_estimable_rule_unknown', 'measures_missing',
  'measure_not_object', 'measure_name_missing', 'measure_value_invalid', 'measure_source_missing', 'measure_source_invalid',
  'mcse_missing', 'mcse_invalid', 'interval_kind_unknown', 'interval_invalid', 'table_invalid', 'model_tier_invalid',
  'model_risk_invalid', 'manifest_missing', 'manifest_field_missing', 'cpu_seconds_invalid', 'package_lock_hash_invalid',
  'output_hash_missing', 'output_hash_invalid', 'counts_not_object', 'count_invalid', 'ess_above_real',
])

/**
 * The issue codes the engine raises itself, beyond the protocol's validators
 * (`VCR_ENGINE_OWN_ISSUE_CODES` in `项目代码/vcr-engine/R/engine.R`; the engine
 * case E10d fails on a literal code in neither list). They travel inside a
 * failed or limited result's `diagnostics.issues`, never as a call failure, so
 * they are held to a sentence here and relayed by the control plane as the
 * result's reason.
 */
export const VCR_ENGINE_ISSUE_CODES = Object.freeze([
  'constraint_unsatisfiable', 'cpu_budget_exhausted', 'design_effect_null', 'design_not_computable', 'effect_against_direction', 'grid_cell_failed', 'handler_error',
  'input_format_unsupported', 'input_hash_mismatch', 'input_out_of_range', 'input_parse_failed', 'input_source_not_reconstructed',
  'input_too_large',
  'job_invalid', 'mechanistic_engine_unknown', 'mechanistic_field_missing', 'missing_covariate',
  'model_card_field_missing', 'model_risk_unknown', 'non_inferiority_effect_beyond_margin', 'performance_measure_unsupported', 'replicates_all_failed',
  'required_field_missing', 'twin_label_inconsistent', 'uncertainty_and_variability_conflated',
  // evidence synthesis beyond a pairwise pool (algorithm round C5, C6)
  'dose_response_not_computable', 'dose_response_method_unavailable', 'network_not_connected', 'network_not_computable',
  // imputation of missing covariates (algorithm round C7)
  'imputation_not_possible',
  // target-trial emulation (algorithm round C3, C4)
  'too_many_person_periods',
])

export const GEO_ROUTE_ERROR_CODES = Object.freeze([
  'geo_signal_not_found',
  'geo_signal_conflict',
  'geo_plan_context_invalid',
  'geo_plan_context_not_found',
  'geo_plan_context_unavailable',
  'geo_native_context_unavailable',
  'geo_plan_context_conflict',
  'geo_plan_context_mismatch',
  'geo_plan_context_consumed',
  'geo_plan_context_ambiguous',
  'geo_plan_focus_invalid',
  'geo_plan_basis_unavailable',
  'geo_plan_basis_too_large',
  'geo_plan_action_invalid',
  'geo_plan_output_unavailable',
  'geo_plan_output_invalid',
  'geo_plan_output_ambiguous',
  'geo_strategy_import_failed',
  'geo_strategy_not_found',
  'geo_strategy_version_invalid',

  "geo_review_unavailable",
  "geo_assessment_changed",
  "geo_review_basis_unavailable",
  "geo_feedback_invalid",
  "geo_feedback_request_conflict",
  "geo_feedback_not_found",
  "geo_review_failed",

  // An import, diagnosis start or recovery the page sent wrongly, or a round
  // that could not be planned. The gateway hands the run each of these as
  // `geo_write_payload_invalid`; the recovery refusals the run hears by name
  // are tool codes (above).
  'geo_question_import_invalid', 'geo_diagnosis_invalid', 'geo_contract_missing', 'geo_recovery_invalid',
  'geo_round_empty', 'geo_round_question_invalid', 'geo_round_engine_invalid', 'geo_round_too_large',
  'geo_not_enabled',
  'geo_path_invalid',
  'geo_payload_invalid',
  'geo_project_not_found',
  'geo_spine_incomplete',
  'geo_source_preview_interrupted',
  'geo_project_deleted',
  'geo_project_create_key_conflict',
  'geo_creation_pending',
  'geo_conversation_list_timeout',
  'geo_account_changed',
  'geo_brand_name_invalid',
  'geo_project_name_invalid',
  'geo_engines_invalid',
  'geo_coverage_invalid',
  'geo_tier_invalid',
  'geo_status_invalid',
  'geo_step_invalid',
  'geo_budget_invalid',
  'geo_export_kind_invalid',
  'geo_version_invalid',
  'geo_round_not_found',
  'geo_question_not_found',
  'geo_question_not_current',
  'geo_question_set_invalid',
  'geo_snapshot_not_found',
  'geo_source_not_found',
  'geo_screenshot_not_found',
  'geo_article_not_found',
  'geo_article_state_invalid',
  'geo_article_review_invalid',
  'geo_article_review_stale',
  'geo_article_catalog_changed',
  'geo_article_version_changed',
  'geo_article_head_changed',
  'geo_article_bytes_changed',
  'geo_article_ancestry_invalid',
  'geo_article_text_unsupported',
  'geo_order_not_found',
  'geo_order_not_cancellable',
  // The market's refusals of an operator or owner action (geoMarket.mjs, `marketFailure`): an order whose send is still on its way,
  // an unknown order the vendor does not hold, a top-up that is no longer waiting or confirmed for no amount.
  'geo_order_in_flight',
  'geo_order_not_found_at_vendor',
  'geo_topup_not_found',
  'geo_topup_not_pending',
  'geo_topup_invalid',
  // A citation reported for an engine this deployment does not know (`noteCitation`).
  'geo_engine_invalid',
  'geo_operator_required',
  'geo_unavailable',
  // A paused project runs nothing: 「让 AI 做」 and 导出 wait until it is resumed.
  'geo_project_paused',
  'geo_monitoring_scope_changed',
  'geo_monitoring_authorization_required',
  'geo_confirmation_authorization_required',
  'geo_confirmation_scope_changed',
  'geo_confirmation_round_limit',
  'geo_confirmation_legacy_unapproved',
  // One evidence chain (flywheel F21): the producer settings, and the product-zone cards made from the claims.
  'geo_producer_invalid',
  'geo_card_producer_required',
  'geo_card_reviewer_required',
  'geo_cards_unavailable',
  'geo_article_text_unavailable',
  // Project members (F29): the refusals of the member list, and a member's ability.
  'geo_member_forbidden',
  'geo_member_role_invalid',
  'geo_member_user_required',
  'geo_member_user_unknown',
  'geo_member_owner_fixed',
  'geo_member_detail_invalid',
  // The question-group spine (rectification 2026-10-14): a group, an action or a to-do the project does not have, and a choice that
  // is not one of the two a person may make.
  'geo_cluster_not_found',
  'geo_action_not_found',
  'geo_action_choice_invalid',
  'geo_owned_link_invalid',
])

/**
 * Every code the media marketplace's client throws (`mediaMarketClient.mjs`, `MEDIA_MARKET_ERROR_CODES`), which the market passes through
 * to a route as they are: the vendor could not be reached, did not answer in time, refused, or answered something that is not an
 * answer. The client's list is held equal to this one by a test.
 */
export const GEO_MEDIA_MARKET_ERROR_CODES = Object.freeze([
  'media_market_unconfigured',
  'media_market_unreachable',
  'media_market_timeout',
  'media_market_send_unknown',
  'media_market_refused',
  'media_market_unauthorized',
  'media_market_rate_limited',
  'media_market_http_error',
  'media_market_response_invalid',
  'media_market_response_too_large',
  'media_market_request_invalid',
])

/**
 * Codes the 灵豆 settlement routes answer with (`evimedCreditsRoutes.mjs`,
 * `/api/credits/*`, fusion plan §9.6): the module off, and a request the page
 * built wrong. They are here so each is held to a Chinese sentence and so the
 * route test can prove every code it emits is registered.
 *
 * The refusal that matters most is deliberately *not* here: a start this
 * account cannot pay for is refused with `credits_exhausted`, which
 * `CREDIT_ERROR_CODES` has carried since it was written and which
 * `usageMetering.mjs` reserved in so many words for 「a balance, which this
 * deployment does not have」. It has one now, so the reserved code is emitted
 * rather than duplicated — two codes for one fact would be two sentences to
 * keep in step.
 */
export const EVIMED_CREDITS_ROUTE_ERROR_CODES = Object.freeze([
  'evimed_credits_not_enabled',
  'evimed_credits_request_invalid',
  // The allowance's records could not be read just now: said as a status, never as an empty ledger.
  'evimed_credits_unreachable',
  // The simulated wallet's own pages (`/api/simulated-wallet/*`): off, and a
  // top-up the page built wrong.
  'simulated_wallet_not_enabled',
  'simulated_wallet_request_invalid',
  // An operator's grant of gifted 灵豆 (compensation, campaign) and the one charge a
  // statement line is opened for: who may grant, a grant that is not well formed,
  // a request id already used for another grant, an account that is not here, a line
  // that is not this account's.
  'credit_grant_forbidden',
  'credit_grant_invalid',
  'credit_grant_conflict',
  'credit_grant_account_not_found',
  'credit_statement_not_found',
])

/**
 * Codes the platform publisher account answers with (evidence-flywheel plan §3.3, B2).
 * `platform_account_protected` is a deletion or an export of the publisher account refused by name;
 * `platform_account_reserved` is a registration or a display name that would pass for it.
 */
export const EVIDENCE_PLATFORM_ERROR_CODES = Object.freeze([
  'platform_account_protected',
  'platform_account_reserved',
])

/**
 * What an evidence card's publication from a research result, and the continuation of research from a card, refuse
 * with (evidence-flywheel plan §5.2, F05–F07, 2026-10-05): each names the one operation it stopped — a result that is
 * not a clinical package, a zone that is not the caller's — and never a verdict on a run. Several sentences are
 * written for the dialog that shows them, which lists the claims and the zones the reader can choose between.
 */
export const EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH = Object.freeze({
  evidence_result_request_invalid: '这次发布的内容不对，没有生成证据卡。请重新选择专区和结论后再试。',
  evidence_result_not_clinical_package: '这个结果不是带证据矩阵的临床证据综述，不能直接发布为证据卡。',
  evidence_result_matrix_unreadable: '这个结果的证据矩阵现在读不出来，没有生成证据卡。',
  evidence_result_no_verified_claim: '这个结果里没有引文已核对的结论可以发布。可以勾选其他结论，它们在卡片上仍会标 ⚠。',
  evidence_result_claim_unknown: '所选的结论不在这个结果里，没有生成证据卡。',
  evidence_result_too_many_claims: '一张证据卡最多放 60 条结论，请少选一些。',
  evidence_result_zone_required: '请选择一个自己的专区，或者新建一个。',
  evidence_result_zone_not_owned: '研究结果只能发布到你自己的专区。',
  evidence_result_zone_kind_refused: '研究结果只能发布到用户专区；官方专区和产品专区不接受这种发布。',
  evidence_result_zone_topic_refused: '研究结果不能发布到按主题建的专区；请选择一个放证据卡的专区，或者新建一个。',
  evidence_continue_unavailable: '这个部署没有开通知识库，不能从证据卡带着来源继续研究。',
  evidence_continue_request_invalid: '这次继续研究的内容不对，没有建项目也没有存入来源。',
  evidence_author_not_found: '没有这位作者公开的内容。',
  evidence_author_handle_unavailable: '暂时没能生成这位作者的公开地址，请稍后再试。',
  evidence_lineage_previous_not_own: '这张卡只能接在你自己专区里的另一张卡之后；要引用别人的卡，请把它设为“研究始于”。',
  evidence_lineage_origin_unreadable: '“研究始于”只能指向一张已发布、而且你有权阅读的卡片。',
  evidence_source_verification_rate_limited: '你今天让平台读取来源的次数已达上限，明天再试；已经读取过的来源不会再占用次数。',
})

/**
 * What the topic zones' reads and writes refuse with (证据专区 topics, 2026-10-29/30): each names the one operation it stopped —
 * a save over a newer revision, a zone that is not the caller's, a feature this deployment does not carry — and never a verdict on a
 * run. The page maps some of them to its own words; these are the sentences for every other surface that shows a code.
 */
export const EVIDENCE_ZONE_ERROR_MESSAGES_ZH = Object.freeze({
  evidence_zone_link_conflict: '这个 EviMed 专区已经关联到另一个主题，请先解除原关联，或选择其他专区。',
  evidence_revision_conflict: '内容已有更新，这次没有保存，你填写的内容仍保留。请先复制修改，再关闭编辑并重新打开最新版本后保存。',
  evidence_request_conflict: '这次提交的内容和同一个请求之前提交的不一样，没有保存。请刷新后重新提交。',
  evidence_owner_required: '只有创建者可以修改或发布这项内容。',
  evidence_user_zone_limit: '自己建的专区已经到上限了，先删掉不用的再建。',
  evidence_draft_unavailable: '这个部署暂时不能帮你起草专区，可以自己填写关键词和范围。',
  evidence_feedback_unavailable: '这个部署暂时不能记录对专区的反馈。',
  frontier_zones_unavailable: '这个部署暂时不能建自己的专区。',
  evidence_zone_forbidden: '这是别人的专区，不能对它的内容做这个操作。',
  evidence_zone_not_found: '没有这个专区，或者这条动态已经不存在。',
  evidence_zone_item_not_found: '这条动态不在这个专区里。',
  evidence_zone_feedback_invalid: '这种反馈没有被识别，没有记录。',
  evidence_cursor_invalid: '列表已有更新，请重新加载列表。',
})

/**
 * The public evidence pages' own refusals (flywheel F08, F09): the feed that lets the knowledge-source plugin read
 * what the platform publishes is a public URL, and with the module's switch off it is a route that answers by name
 * rather than a path that never existed.
 */
export const EVIDENCE_PUBLIC_ERROR_CODES = Object.freeze([
  'evidence_public_not_enabled',
  'evidence_feed_cursor_invalid',
  'evidence_feed_query_invalid',
  // The pages and the read-only API (F08, F27).
  'evidence_public_not_found',
  'evidence_public_card_withdrawn',
  'evidence_public_rate_limited',
  'evidence_public_query_invalid',
])

/**
 * What the flywheel's operator figures answer with when their switch is off (evidence-flywheel plan §11, 2026-10-06). It is about the
 * module, never a verdict on a run.
 */
export const EVIDENCE_FLYWHEEL_ERROR_CODES = Object.freeze([
  'evidence_flywheel_not_enabled',
])

/**
 * Codes sharing memory inside the platform answers with (evidence-flywheel plan §7, F17-F19,
 * 2026-10-05): a pack that carries anything but text, a share that is not this account's to
 * make, a link or delivery that can no longer be used, a pack the author or the operator took
 * down, and the evidence-zone subscription. Each refuses the one operation it names, never a
 * run. A recipient who cannot be reached is deliberately NOT a code: an unknown name and a
 * refusing one answer alike, so a name cannot be probed.
 */
export const CAPSULE_SHARE_ERROR_CODES = Object.freeze([
  'capsule_share_not_enabled',
  'capsule_share_not_text_only',
  'capsule_share_not_own',
  'capsule_share_not_found',
  'capsule_share_link_expired',
  'capsule_share_link_revoked',
  'capsule_share_link_exhausted',
  'capsule_share_delivery_closed',
  'capsule_share_links_limit',
  'capsule_share_rate_limited',
  // 2026-12-11: a delivery whose request id another attempt is still carrying out (`CapsuleSharing.deliver`, UX-capsule-send-request-id).
  'capsule_share_request_pending',
  // 2026-12-11: project instructions longer than the kernel's instruction budget (`projectInstructions.mjs`).
  'project_instructions_too_large',
  // 2026-12-11: the EviMed main-site account changed while a sign-in was being completed (`PostgresStore`, the other line's sign-in fix).
  'evimed_identity_changed',
  'capsule_share_operator_required',
  'capsule_pack_taken_down',
  'evidence_zone_subscription_not_enabled',
  'evidence_zone_subscription_not_found',
  'evidence_zone_subscription_limit',
])

/**
 * Every code this build knows, so a mapping test can prove a new code was
 * classified rather than silently inheriting a default.
 *
 * De-duplicated, because the lists above overlap on purpose: a run verdict is
 * also a runtime code, and stating it twice — once as "what the kernel can
 * return" and once as "what a researcher can be shown" — is what keeps the
 * second list from being derived by accident and drifting.
 */
export const EXTENSION_ERROR_CODES = Object.freeze([
  'extension_contract_invalid', 'extension_proof_untrusted',
  'extension_proof_stale', 'extension_proof_incomplete', 'extension_access_denied', 'extension_storage_capacity',
  // The platform's own skills (platformSkillCatalogue.mjs): one that is not in the list, one whose folder this image does not
  // carry or the platform keeps from being copied, and one whose files could not be read whole.
  'skill_platform_not_found', 'skill_platform_not_copyable', 'skill_platform_unreadable',
])

/**
 * What the research-database connector answers with (`apps/server/src/researchDb*.mjs`, 2026-10-29): a project's own
 * PostgreSQL, read as a snapshot into a CSV source. Each names the one operation it stopped -- saving a credential,
 * listing tables, importing one -- and never a verdict on a run. The three connection failures are told apart on purpose
 * (a certificate, a login, a network): they have three different remedies and the person or their database
 * administrator is the one who applies each. The two keyring codes are the operator's.
 */
export const RESEARCH_DB_ERROR_MESSAGES_ZH = Object.freeze({
  research_db_unavailable: '研究数据库连接暂时不可用，请稍后再试。',
  research_db_network_denied: '这个数据库地址还没有开通访问，请联系平台管理员开通。',
  research_db_tls_failed: '数据库的加密连接没有建立：证书不被信任、已过期或与地址不符。请数据库管理员确认证书；如果是云数据库或自签证书，请平台管理员配置它的根证书。',
  research_db_login_failed: '数据库拒绝了这个账号：请核对用户名、密码和数据库名，以及该账号是否允许从这里连接。',
  research_db_unreachable: '连不上这个数据库：地址或端口没有响应。请确认数据库在运行，并且防火墙已允许平台访问。',
  research_db_login_too_privileged: '这个数据库账号权限过高（超级用户或可绕过行级安全），平台不会用它读取数据。请改用一个只读账号。',
  research_db_selection_invalid: '这张表或这些列暂不支持导入，请换一张表或减少列。',
  research_db_busy: '另一项数据导入正在进行，请稍后再试。',
  research_db_connection_invalid: '数据库连接信息不完整或格式不对，请核对后再保存。',
  research_db_connection_limit: '这个项目保存的数据库连接已达上限，请先删除不再用的连接。',
  research_db_connection_missing: '没有找到这个数据库连接，可能已被删除。',
  research_db_connection_revoked: '这次请求保存的连接已被删除，请重新添加。',
  research_db_connection_unavailable: '这个数据库连接的凭据现在读不出来，请删除后重新添加。',
  research_db_request_conflict: '这个请求编号已用于另一个不同的请求，请刷新页面后重试。',
  research_db_request_invalid: '请求缺少有效的编号，请刷新页面后重试。',
  research_db_payload_invalid: '这次提交的内容不对，请刷新页面后重试。',
  research_db_staging_unavailable: '数据库快照的暂存记录读不出来，这次导入没有完成，请重试。',
  research_db_keyring_unavailable: '研究数据库的凭据密钥读不出来，连接功能暂停。请联系平台管理员。',
  research_db_keyring_incomplete: '研究数据库的凭据密钥缺少已保存连接所用的版本，连接功能暂停。请联系平台管理员补回密钥。',
})

export const MANAGED_BROWSER_ERROR_CODES = Object.freeze(['managed_browser_invalid','managed_browser_not_found','managed_browser_sequence_conflict','managed_browser_busy','managed_browser_unavailable','managed_browser_action_unknown','managed_browser_page_failed']);

export const ALL_ERROR_CODES = Object.freeze([...new Set([
  ...Object.keys(EVIMED_SEARCH_MESSAGES),
  ...Object.keys(EVIMED_ACCOUNT_MESSAGES),
  ...Object.keys(EVOLUTION_ERROR_MESSAGES),
  ...Object.keys(READINESS_ERROR_MESSAGES_ZH),
  ...EXTENSION_ERROR_CODES,
  ...MANAGED_BROWSER_ERROR_CODES,
  ...Object.keys(DOCUMENT_EXPORT_ERROR_MESSAGES),
  ...Object.keys(SOURCE_CHANGE_ERROR_MESSAGES),
  ...RUNTIME_ERROR_CODES,
  ...SOCKET_TOOL_ERROR_CODES,
  ...ANALYSIS_ERROR_CODES,
  ...CREDIT_ERROR_CODES,
  ...RUN_VERDICT_ERROR_CODES,
  ...CONTROL_PLANE_ERROR_CODES,
  ...repairableEvidencePackageErrorCodes,
  ...recoverableEvidenceSourceErrorCodes,
  ...terminalEvidenceSourceErrorCodes,
  ...sourceIntakeErrorCodes,
  ...libraryErrorCodes,
  ...capsuleTransferErrorCodes,
  ...GEO_ROUTE_ERROR_CODES,
  ...GEO_MEDIA_MARKET_ERROR_CODES,
  ...VCR_ROUTE_ERROR_CODES,
  ...VCR_GATEWAY_ERROR_CODES,
  ...VCR_WRITE_ISSUE_CODES,
  ...VCR_MODULE_ERROR_CODES,
  ...VCR_PROTOCOL_ISSUE_CODES,
  ...VCR_ENGINE_ISSUE_CODES,
  ...EVIMED_CREDITS_ROUTE_ERROR_CODES,
  ...EVIDENCE_PLATFORM_ERROR_CODES,
  ...EVIDENCE_PUBLIC_ERROR_CODES,
  ...CAPSULE_SHARE_ERROR_CODES,
  ...EVIDENCE_FLYWHEEL_ERROR_CODES,
  ...Object.keys(EVIDENCE_CARD_ERROR_MESSAGES_ZH),
  ...Object.keys(EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH),
  ...Object.keys(EVIDENCE_ZONE_ERROR_MESSAGES_ZH),
  ...Object.keys(EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH),
  ...Object.keys(RESEARCH_DB_ERROR_MESSAGES_ZH),
])])

/**
 * How a source-tool failure should be treated. A code in neither set is
 * `unknown`, which callers must handle explicitly — the point of the two sets
 * is that no code inherits a verdict by omission.
 * @param {string} code
 * @returns {'recoverable' | 'terminal' | 'unknown'}
 */
export function classifyEvidenceSourceError(code) {
  const text = String(code ?? '')
  if (recoverableEvidenceSourceErrorCodes.has(text)) return 'recoverable'
  if (terminalEvidenceSourceErrorCodes.has(text)) return 'terminal'
  return 'unknown'
}

/**
 * Maps a turn-end kind to a run error code. An unrecognized kind lands on
 * `runtime_turn_end_unknown` with the raw kind preserved, so a DSH release that
 * adds a variant shows up as a counted unknown instead of a silent success.
 * @param {string} kind
 * @param {string} [wireCode] the kernel's code for the error that ended the turn
 * @param {number} [wireStatus] the HTTP status the kernel recorded for the refused model call
 * @returns {{ errorCode: string | null, subCode?: string, unknownKind?: string }}
 */
export function turnEndErrorCode(kind, wireCode, wireStatus) {
  const text = String(kind ?? '')
  const wire = String(wireCode ?? '')
  if (text === 'error' && Object.prototype.hasOwnProperty.call(TURN_END_WIRE_STATUS_ERROR_CODES, String(wireStatus))) {
    return { errorCode: TURN_END_WIRE_STATUS_ERROR_CODES[/** @type {keyof typeof TURN_END_WIRE_STATUS_ERROR_CODES} */ (wireStatus)] }
  }
  if (text === 'error' && Object.prototype.hasOwnProperty.call(TURN_END_WIRE_ERROR_CODES, wire)) {
    return { errorCode: TURN_END_WIRE_ERROR_CODES[/** @type {keyof typeof TURN_END_WIRE_ERROR_CODES} */ (wire)] }
  }
  if (Object.prototype.hasOwnProperty.call(TURN_END_ERROR_CODES, text)) {
    const errorCode = TURN_END_ERROR_CODES[/** @type {keyof typeof TURN_END_ERROR_CODES} */ (text)]
    const subCode = TURN_END_SUB_CODES[/** @type {keyof typeof TURN_END_SUB_CODES} */ (text)]
    return subCode ? { errorCode, subCode } : { errorCode }
  }
  return { errorCode: 'runtime_turn_end_unknown', unknownKind: text }
}

/**
 * The user-facing Simplified Chinese text for a code. The rule the UI follows
 * (§23.2 rule 2) is "what happened + what you can do", so each entry carries
 * both. A code without an entry falls back to the code itself: an untranslated
 * code is visibly untranslated rather than invisibly generic.
 */
export const ERROR_CODE_MESSAGES = Object.freeze({
  analysis_input_busy: '这个账户（或服务）同时在接收的数据文件已达上限，稍等片刻再重新发送；已保存的数据不受影响。',
  analysis_limit_reached: '这个账户保存的分析数量已达上限。先删除不再需要的分析，再新建。',
  // A project's runtime held by the per-project limit of a gateway that spends outside resources (`projectGatewayLimit.mjs`).
  public_source_gateway_project_rate_limited: '这个项目一分钟内读取公共数据源的次数已达上限，稍等片刻再继续；已读到的内容不受影响。',
  public_source_gateway_project_busy: '这个项目同时在读的公共数据源请求过多，等当前的读完再继续。',
  web_search_project_rate_limited: '这个项目一分钟内的网页检索次数已达上限，稍等片刻再继续。',
  // c3-ask: the feed holds no such item (withdrawn, or an id nobody published) — a reader's page, or the run asked by id.
  frontier_item_not_found: '这条动态已不再提供。',
  vcr_split_invalid: '请为验证指定患者、时间或中心划分，并检查日期顺序。',
  vcr_history_perturbation_invalid: '请指定要省略的事件代码或有效的历史起始日期。',
  vcr_benchmark_invalid: '请按试验效果模板提供比较记录和已有证据的引用。',
  vcr_longitudinal_not_found: '这个研究中没有该历史或预测版本，请选择已有记录。',
  vcr_forecast_provider_unavailable: '尚未接入所选预测模型；可以导入预测文件或继续文献情景分析。',
  vcr_forecast_endpoint_unsupported: '所选模型未提供这个终点的预测，请更换模型或导入外部结果。',
  vcr_forecast_horizon_unsupported: '所选模型不支持这个预测跨度，请调整时间范围。',
  vcr_forecast_fields_unavailable: '本次预测使用的部分字段已不可用，其他研究结果仍可查看。',
  vcr_forecast_request_changed: '这次请求与原来的计算输入不同，请创建新的预测版本。',
  vcr_forecast_unavailable: '这次计算没有得到预测结果，已保存的其他结果仍可使用。',
  vcr_history_input_changed: '输入文件与冻结版本不同，请从当前文件创建新的历史版本。',
  vcr_history_mapping_missing: '请先说明事件代码、受试者编号及观测和可用时间所在的列。',
  vcr_history_required: '请选择一个已冻结的历史版本作为预测输入。',
  vcr_history_subject_mapping: '请使用快照提供的受试者代号列连接随访记录。',
  vcr_history_too_large: '这批历史超过单次计算容量，请分批处理；已有结果会保留。',
  vcr_longitudinal_changed: '该记录的文件内容已改变，请使用完整保存的版本或重新导入。',
  vcr_prediction_rows_missing: '预测文件中缺少结果行，请按模板补充。',
  registry_reported_not_site_confirmed: '登记记录反映抓取时的信息，尚未由研究中心确认当前招募情况。',
  vcr_clinical_fact_invalid: '这条事实的临床字段不完整或格式有误，请按原文补齐或保留未知。',
  vcr_cloud_permission_invalid: '云端处理授权信息不完整，请核对用途、服务范围和授权依据。',
  vcr_cloud_processing_not_authorized: '这份病历没有适用的云端处理授权，其余研究工作仍可继续。',
  vcr_cloud_run_unattributed: '请从本研究的对话读取病历，以便记录授权范围和使用出处。',
  vcr_matching_input_changed: '本次匹配的冻结输入发生了变化，请保留旧结果并重新评估。',
  vcr_matching_evaluator_changed: '匹配方法已更新，请保留旧结果并重新创建评估。',
  vcr_matching_selection_invalid: '请核对所选方案、受试者和评估日期；一次最多比较十个方案。',
  vcr_matching_snapshot_missing: '这项旧作业没有完整的冻结输入，请重新创建评估。',
  vcr_matching_snapshot_unavailable: '本研究找不到这次匹配的冻结输入。',
  vcr_upload_original_unavailable: '文件已上传，但暂时无法保留用于匹配的原始资料，请重新上传。',
  vcr_projection_invalid: '脱敏文本的审阅信息不完整，请核对后保存。',
  vcr_projection_permission_changed: '云端处理授权已变更，请重新准备脱敏文本并在新对话使用。',
  vcr_projection_quote_invalid: '引文无法对应脱敏文本的完整片段，请重新选择原句。',
  vcr_projection_span_invalid: '替换范围重叠、超出文本或拆开了字符，请重新选择。',
  vcr_projection_unavailable: '这份病历尚未准备好经审阅的脱敏文本。',
  vcr_subject_not_found: '所选受试者不在本研究已登记的名单中。',
  vcr_document_withdrawn: '这份病历已撤回，文本已清除。',
  vcr_subject_withdrawn: '这位受试者已撤回同意，不再评估。',
  vcr_erasure_unavailable: '本部署暂不支持这项清除。',

  ...EVIMED_SEARCH_MESSAGES,
  ...EVIMED_ACCOUNT_MESSAGES,
  ...EVOLUTION_ERROR_MESSAGES,
  // What the deployment's configuration check says (`/api/ready`): the operator console reads these.
  ...READINESS_ERROR_MESSAGES_ZH,
  // The evidence card's own refusals (`evidenceCard.mjs`): who may write where, a simulated value, a producer a card
  // must name. Each touches the one write it names.
  ...EVIDENCE_CARD_ERROR_MESSAGES_ZH,
  ...EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH,
  ...EVIDENCE_ZONE_ERROR_MESSAGES_ZH,
  ...EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH,
  // The research-database connector's refusals: one operation each, and a connection failure says which of three it is.
  ...RESEARCH_DB_ERROR_MESSAGES_ZH,
  // Why a data-semantics check could not read a table. The check is reported as
  // not run; the other checks and the analysis go on.
  file_unreadable: '这个数据文件没能读取，对应的数据检查未执行；其他检查和分析不受影响。',
  file_too_large: '这个数据文件超过了可检查的大小或行数，对应的数据检查未执行；可以先导出一个较小的表再检查。',
  format_unsupported: '这种文件格式暂时无法做数据检查；可以另存为 CSV 或 Excel 后再检查。',

  managed_browser_invalid: '网址或操作无效，请检查后重试。',
  managed_browser_not_found: '浏览会话已结束，请重新打开。',
  managed_browser_sequence_conflict: '页面状态已更新，请刷新后再操作。',
  managed_browser_busy: '浏览器正在处理操作，请稍后重试。',
  managed_browser_unavailable: '浏览器暂时无法连接，可稍后重试。',
  managed_browser_action_unknown: '本次操作结果尚未确认，请先查看页面再继续。',
  managed_browser_page_failed: '页面无法打开，可在系统浏览器中打开。',

  extension_contract_invalid: '提交的内容格式不正确，请检查后重新提交。',
  extension_proof_untrusted: '这个扩展尚未取得平台可核对的兼容记录。',
  extension_proof_stale: '扩展或运行环境版本已变化，兼容记录需要重新核对。',
  extension_proof_incomplete: '扩展的兼容核对尚未完成，已有科研任务仍可继续。',
  extension_access_denied: '你没有执行这个扩展操作的权限，请检查项目和连接授权。',
  extension_storage_capacity: '技能存储空间暂时不足，请整理技能文件后重试。',
  skill_platform_not_found: '平台技能列表里没有这个技能，请刷新后重试。',
  skill_platform_not_copyable: '这个技能暂时不能复制为我的技能，可以在对话里直接使用它。',
  skill_platform_unreadable: '这个技能的文件暂时读不全，请稍后重试。',
  vcr_backup_status_unavailable: '恢复备份状态暂时无法核对。',
  vcr_backup_unhealthy: '恢复备份尚未通过检查。',
  vcr_subject_table_unreadable: '这份受试者数据表现在读不出来；这次匹配只用病历文档和已有事实，其余步骤照常。',
  vcr_table_meaning_not_proposed: '这次没能让 AI 读懂数据表里各列取值的含义：「有、无」一类的条件会显示为未记载，不会被当作已排除；其余照常。',
  vcr_table_meaning_failed: 'AI 没有给出数据表各列取值含义的可用答案；这些取值按「不详」处理，其余照常。',
  vcr_table_meaning_not_recorded: '数据表各列取值的含义没能记下来；这些取值按「不详」处理，其余照常。',
  vcr_backup_references_missing: '这一轮恢复备份没有做成：数据库记录的部分文件在备份时被删除了，下一轮会重新备份；PostgreSQL 备份不受影响。',
  review_proof_stale: '复核对应的报告或数据版本已变更，原文件仍保留。',
  document_review_conversion_incomplete: '复核后的文件转换尚未完成，原文件仍可下载。',
  document_review_conversion_failed: '复核后的文件转换未完成，原文件仍保留。',
  ...DOCUMENT_EXPORT_ERROR_MESSAGES,
  ...SOURCE_CHANGE_ERROR_MESSAGES,
  ...RESULT_WORKBENCH_ERROR_MESSAGES,
  tooluniverse_upstream_unavailable: '补充科研数据源暂时无法访问，可继续使用其他文献和指南来源。',
  tooluniverse_unavailable: '补充科研数据源尚未配置，可继续使用其他文献和指南来源。',
  tooluniverse_busy: '补充科研数据源正忙，请稍后再试或继续使用其他来源。',
  tooluniverse_rate_limited: '补充科研数据源请求过于频繁，请稍后再试。',
  geo_probe_disabled: '循证 GEO 没有对这个账号开放，可见度探测不可用；报告会写明这一点，不会把没测的当作没提到。',
  geo_spine_incomplete: '项目关联记录超过当前完整读取上限，暂时无法计算相关行动；请联系管理员处理后再试。',
  geo_source_preview_interrupted: '信源读取被中断，请重试；如反复发生，请联系管理员。',
  geo_creation_pending: '新建对话的结果尚未确认，系统不会重复创建；请稍后核对，必要时联系管理员。',
  geo_conversation_list_timeout: '对话列表读取超时，请重试；已有会话仍然保留。',
  geo_probe_gateway_rate_limited: '这个项目一分钟内的可见度探测太频繁了，稍后再试；被拒的这次不算测量，也不会记成没提到。',
  geo_order_in_flight: '这笔订单正在发给媒体，要等媒体收到之后才能撤；稍后再试。',
  geo_order_not_found_at_vendor: '媒介集市里没有查到这个订单号对应这家媒体的订单；核对订单号，别重复下单。',
  geo_topup_not_pending: '这笔充值已经处理过，不再等待确认。',
  geo_topup_invalid: '实付金额要大于 0。',
  geo_engine_invalid: '这个引擎名不对，请从项目里测量的引擎中选择。',
  media_market_unconfigured: '媒介集市还没有接通，这一步暂时做不了；计划和预算照常可用。',
  media_market_unreachable: '媒介集市这次连不上，稍后再试。',
  media_market_timeout: '媒介集市没有在时限内答复，这一步的结果还不确定；先别重复操作。',
  media_market_send_unknown: '订单可能已经发到媒介集市，也可能没有；系统不会重发，需要运营人员核对后处理。',
  media_market_refused: '媒介集市拒绝了这次请求。',
  media_market_unauthorized: '媒介集市不接受本部署的密钥，需要运营人员更换。',
  media_market_rate_limited: '媒介集市限制了本部署的请求频率，稍后再试。',
  media_market_http_error: '媒介集市返回了异常状态，稍后再试。',
  media_market_response_invalid: '媒介集市的答复格式不对，这次结果没有采用。',
  media_market_response_too_large: '媒介集市的答复超过了大小上限，这次结果没有采用。',
  media_market_request_invalid: '发给媒介集市的请求不符合要求（媒体类型、订单号、标题或正文），已拒绝。',
  geo_project_paused: '这个项目已暂停，继续之后再让 AI 做。',
  geo_monitoring_scope_changed: '所选引擎超出了已保存的监测范围。请在原对话中调整并保存问题的测量范围，再开启持续监测。',
  geo_monitoring_authorization_required: '自动复核尚未获得当前范围的持续监测授权。已有回答和结果已保留；如需继续，请确认监测范围并开启持续监测。',
  geo_confirmation_authorization_required: '错误复问需要当前范围的单独授权，请核对确认范围。',
  geo_confirmation_scope_changed: '错误复问范围或观察时间已变化，请重新读取范围。已有结果已保留。',
  geo_confirmation_round_limit: '这条错误已有进行中的确认或已达到该事件的复问上限。',
  geo_confirmation_legacy_unapproved: '历史确认任务缺少明确授权，未发出新的请求。',
  geo_signal_not_found: '找不到这条线索，请刷新后查看当前记录。',
  geo_signal_conflict: '这条线索或处理请求已更新，请刷新后继续。',
  geo_plan_context_invalid: '方案选择不完整，请刷新方案页后重新选择。',
  geo_plan_context_not_found: '找不到所选方案依据，请返回信源页重新选择。',
  geo_plan_context_unavailable: '暂时无法读取方案依据，请保留当前稿件并稍后重试。',
  geo_native_context_unavailable: '暂时无法读取这次对话的项目上下文，请保留当前工作并稍后重试。',
  geo_plan_context_conflict: '这次请求已关联另一份方案，请重新打开要使用的方案。',
  geo_plan_context_mismatch: '所选方案不属于当前对话，请从方案页重新打开。',
  geo_plan_context_consumed: '这份方案选择已用于另一条消息，请重新选择后继续。',
  geo_plan_context_ambiguous: '本次对话包含多份方案输入，请分别选择需要处理的方案。',
  geo_plan_focus_invalid: '所选问题群或页面不在该方案范围内，请刷新后重新选择。',
  geo_plan_basis_unavailable: '这份方案缺少可用依据，请在当前范围重新生成方案。',
  geo_plan_basis_too_large: '所选范围过大，请缩小问题群、信源或日期范围后生成方案。',
  geo_plan_action_invalid: '请从所选方案版本中选择要处理的行动。',
  geo_plan_file_required: '请在当前对话中完成并保存所选方案，再刷新方案页。',
  geo_plan_output_unavailable: '暂时无法读取本次方案成果，文件已保留，请稍后刷新。',
  geo_plan_output_invalid: '方案数据暂时无法读取，请检查原任务中的文件后重试导入。',
  geo_plan_output_ambiguous: '发现多份不同的方案文件，请选择需要导入的那一份。',
  geo_strategy_import_failed: '方案暂未写入项目，文件仍保留；请查看导入记录并重试。',
  geo_strategy_not_found: '找不到这个方案版本，请返回方案页重新选择。',
  geo_strategy_version_invalid: '方案版本不正确，请从方案页选择已有版本。',
  geo_source_not_found: '找不到这个信源，它可能已被移除。',
  geo_producer_invalid: '出品方设置不对：类型选“企业”或“医生”，医生要写姓名，与产品的关系只能选列出的几种。',
  geo_card_producer_required: '先在项目里写明由谁出品（企业或医生），才能生成产品专区的证据卡；结论库里的结论都还在。',
  geo_card_reviewer_required: '产品专区的证据卡要写明作者和审核医生。先在项目成员里加一位医学审核，再生成；结论库里的结论都还在。',
  geo_review_unavailable: '暂时无法复核判定，请稍后重试。',
  geo_assessment_changed: '判定已经更新，请刷新后提交反馈。',
  geo_review_basis_unavailable: '原始判定依据暂不可用，已保留原判定和反馈。',
  geo_feedback_invalid: '请选定具体原句并填写反馈理由。',
  geo_feedback_request_conflict: '这次请求已有不同反馈，请刷新后重试。',
  geo_feedback_not_found: '未找到这条反馈。',
  geo_review_failed: '复核暂未完成，请稍后查看。',
  geo_cards_unavailable: '这个部署没有开通证据专区，结论暂时不能生成证据卡；结论库里的结论都还在。',
  geo_article_text_unavailable: '这篇稿件的正文现在读不到，暂时不能核对它引用的结论；稿件本身没有变化。',
  geo_article_review_invalid: '请重新打开稿件后再放行。',
  geo_article_review_stale: '稿件已有新版本，请重新查看后再放行。',
  geo_article_catalog_changed: '稿件列表已变化，请从第一页重新读取。',
  geo_article_version_changed: '稿件版本已变化，请重新打开后再处理。',
  geo_article_head_changed: '稿件已有新版本，请重新打开后再处理。',
  geo_article_bytes_changed: '稿件内容已变化，请重新打开后再处理。',
  geo_article_ancestry_invalid: '这份文件不能确认为原稿的修订稿，请重新打开原稿后再处理。',
  geo_article_text_unsupported: '这份文件暂时不能提取可编辑正文，请提供 Markdown 或 Word 原稿。',
  geo_member_forbidden: '你在这个项目里的角色不能做这件事；请联系项目负责人调整角色。',
  geo_member_role_invalid: '成员角色只能选：编辑、医学审核、只读。',
  geo_member_user_required: '请填写成员的账号。',
  geo_member_user_unknown: '没有这个账号，请核对账号后再添加。',
  geo_member_owner_fixed: '项目负责人就是创建项目的账号，不能在成员里增减。',
  geo_member_detail_invalid: '成员的补充信息只能写医院、科室、专业、职称、所属机构和备注，每项不超过 120 个字。',
  geo_cluster_not_found: '找不到这个问题群，它可能已经随问题地图的新版本换掉了。',
  geo_action_not_found: '找不到这条行动，它可能已经完成或被新一版策略取代。',
  geo_action_choice_invalid: '这一步只能“跳过”或“换信源”，换信源要写明一个信源的网站域名。',
  geo_owned_link_invalid: '这个发布链接没有登记成功：需要一个具体页面的网址和发布平台，并且不能和已登记的重复。',
  geo_project_create_key_conflict: '这个创建请求编号已经用于不同的项目请求，请核对后开启新的创建。',
  geo_project_deleted: '这个创建请求对应的项目已删除，可以开始另一个项目。',
  geo_account_changed: '账号已变化，请重新确认身份后再创建项目。',
  geo_request_key_conflict: '这个请求编号已经用在另一次请求上；新的开始或补测要换一个新的编号，只有重试同一次请求时才沿用原编号。',
  geo_recovery_exhausted: '这些单元格已经补测过，不能再补测；仍未测到的会按未测记入结果。',
  geo_recovery_acknowledgment_required: '这次补测涉及可能已经发出、甚至已经计费的请求，再补测可能重复计费；需要你确认接受后才能补测。',
  geo_question_import_invalid: '这份问句没有导入：请按提示修改问句或测量约定后再导入。',
  geo_diagnosis_invalid: '请选择一个已保存的问句版本，再开始诊断。',
  geo_contract_missing: '这个问句版本没有保存测量约定；请连同测量约定重新保存后再开始。',
  geo_recovery_invalid: '只能补测这次诊断里失败或缺失的单元格，请重新选择。',
  geo_round_empty: '这次没有可以测量的问句或平台，所以没有开始测量。',
  geo_inclusion_disabled: '这个部署没有开通收录检查，这一项这次没有测。',
  geo_inclusion_engine_not_allowed: '这个 AI 引擎不通过收录检查来测，这一项这次没有测。',
  geo_round_question_invalid: '这次测量的问句不属于同一个可测量的问句版本，所以没有开始；请检查问句版本后再试。',
  geo_round_engine_invalid: '这次测量选择的平台不在可测范围或测量约定里，所以没有开始。',
  geo_round_too_large: '这次测量的提问次数超过单轮上限，所以没有开始；请减少问句、平台或重复次数。',
  // 「虚拟临床研究」's page refusals. Every one of these is permanent for the request
  // that caused it — retrying the same thing gets the same answer — so none of
  // them says 「稍后再试」, which is what the family sentence for an unknown
  // vcr_ code says and is wrong here. Each says what happened and what to do.
  vcr_study_paused: '这个研究已暂停，继续之后再让 AI 做。',
  vcr_forbidden: '你在这个研究里没有做这件事的权限。',
  vcr_unavailable: '这个操作在当前部署里还没有开放。',
  vcr_not_enabled: '这个部署没有开通虚拟临床研究。',
  vcr_publications_not_enabled: '这个部署没有开通模拟研究栏目。',
  vcr_publication_not_found: '找不到这条发布，或它已经撤回。',
  vcr_publication_not_ready: '这份报告还没有写完，写完后再发布到模拟研究。',
  vcr_publication_patient_data: '这份报告的文字里出现了本研究受试者的编号，不能公开；去掉后再发布。',
  vcr_platform_packs_not_enabled: '这个部署没有开通平台知识包。',
  vcr_predictions_not_enabled: '这个部署没有开通预测登记。',
  vcr_prediction_number_refused: '预测的数不由请求给出：它只从引擎结果的指定位置读取。',
  vcr_prediction_scenario_not_found: '这项研究里没有这个试验情景。',
  vcr_prediction_not_from_engine: '这个情景还没有引擎算出的、可估计的结果；有了再登记预测。',
  vcr_prediction_unreadable: '结果里这个位置没有“估计值加区间”或“成功概率”：换一个指标，例如 measure(power) 或带区间的效应估计。',
  vcr_pack_not_curated: '只有研究负责人已经标为「已整理」的知识包，才能申请成为平台知识包；先在研究页上确认整理。',
  vcr_path_invalid: '这个地址不是虚拟临床研究的页面；从研究列表重新进入。',
  vcr_payload_invalid: '提交的内容格式不对，没有保存；刷新页面后重新填写。',
  vcr_conversation_busy: '研究对话正在处理其他请求，请完成后重试。',
  vcr_conversation_unavailable: '研究对话暂时不可用，请重试。',
  vcr_calculation_research_required: '请先选择或新建研究，再将本次计算用于研究。',
  agent_run_dispatch_conflict: '这次启动请求已用于另一份研究内容，请重新发起。',
  vcr_study_not_found: '找不到这个研究，或它不属于你的账号；从研究列表重新进入。',
  vcr_name_invalid: '研究名要写 1 到 40 个字。',
  vcr_tier_invalid: '数据档位只能选 T0 到 T3 之一。',
  vcr_tier_unsupported: '研究里已冻结的数据还支持不了这个档位；先在「定义与证据」里接入并冻结数据，再升档位。',
  vcr_intended_use_invalid: '预期用途只能选：探索、研究设计支持、指定研究分析、申报准备。',
  vcr_status_invalid: '研究状态只能是进行中、已暂停或已归档。',
  vcr_step_invalid: '没有这一步；研究的步骤是定义、证据、人群、患者、对照、试验、匹配。',
  vcr_definition_missing: '先说一句要研究什么：在对话里写下问题，或上传方案。',
  vcr_simulate_subject_required: '这项计算要说明它算的是研究里的哪一个对象：把对象的 id 作为 subjectId 传进来，先用 vcr_write 写下这个对象。',
  vcr_simulate_subject_unknown: 'subjectId 不是本研究的对象；用 vcr_read 看研究里现有的对象，再传它的 id。',
  vcr_records_not_found: '这次计算没有可下载的记录：重新生成一次，再下载。',
  vcr_records_not_synthetic: '这是真实患者的记录，不能下载：真实患者的行不离开数据平面。',
  vcr_records_quality_missing: '这份经验合成的记录还没有质量报告和泄露检查，不能下载：先生成质量报告。',
  vcr_records_unavailable: '本部署没有接入数据平面，生成的记录暂时不能下载。',
  vcr_patient_not_found: '这一批记录里没有这位虚拟患者；回到名单重新选。',
  vcr_rows_query_invalid: '这张表没有这一列，不能按它排序或筛选；换一列再试。',
  vcr_rows_too_large: '这张表太长，不能整表排序；先用筛选缩小范围，或下载后在本地处理。',
  vcr_tab_not_found: '研究页没有这个页签。',
  vcr_job_kind_invalid: '没有这种计算；请在页面上给出的计算类型里选。',
  vcr_job_scenario_invalid: '这项计算的参数不符合引擎的要求，没有排队；按提示的字段修改后再提交。',
  vcr_job_not_found: '这个研究里没有这项计算。',
  vcr_budget_invalid: '计算预算要填一个不小于 0 的数（单位是 CPU 秒）。',
  vcr_assumption_invalid: '这张假设卡填得不完整：要写参数名、取值或分布，以及它的来源。',
  vcr_review_kind_invalid: '复核类型只能是临床、统计或数据。',
  vcr_decision_invalid: '决策记录要写明决定的是什么，以及依据。',
  vcr_regulatory_contact_invalid: '监管沟通记录要写明日期（真实存在的年-月-日）和机构，其余文字不超过规定长度；按提示的字段修改后再添加。',
  vcr_export_kind_invalid: '没有这种导出；可选研究包、CDE 沟通交流资料包、模拟报告、系统验证文档包。',
  vcr_export_not_found: '找不到这次导出，可能已被清理；重新导出即可。',
  vcr_model_invalid: '模型卡填得不完整：要有名字、版本和层级。',
  vcr_member_role_invalid: '可添加角色为研究负责人、临床复核、统计复核、数据管理或只读查看者；旧版角色只支持移除。',
  vcr_recruitment_retired: '该运营流程已停用；患者匹配仍可使用，历史观察可在“依据”中只读查看或导出。',
  vcr_pack_not_found: '找不到这份知识包，或它不属于你的账号；刷新知识包列表后重选。',
  vcr_pack_invalid: '这份知识包不符合规定的结构，没有保存；按提示的字段修改后再写。',
  vcr_definition_not_found: '人群定义库里没有这条定义或这个版本，或它不属于你的账号；刷新定义库后重选。',
  vcr_definition_invalid: '这条人群定义不符合要求，没有保存；按提示补全名称、说明或条件后再试。',
  vcr_model_assessment_not_found: '这个研究里没有这条模型评估记录；新的评估记录由 AI 在分析中写入。',
  // The runtime channel's write items. The run reads these in `issues` and
  // corrects the item it named.
  // Four the runtime channel already had, which fell through to the family's
  // 「稍后再试」: none is a refusal of the run's request.
  vcr_unconfigured: '虚拟临床研究的运行时通道在本部署里没有配置；运行会如实记下这一点，用已有的资料继续。',
  vcr_upstream_error: '虚拟临床研究的研究数据这次没能读写；运行会如实记下这一点，用已有的资料继续。',
  vcr_response_invalid: '虚拟临床研究返回的内容读不出来，这次没有采用；运行会如实记下，用已有的资料继续。',
  vcr_response_too_large: '虚拟临床研究返回的内容太大，这次没有采用；缩小范围再问。',
  vcr_scenario_help_unavailable: '这个运行环境里没有各计算方法的字段清单；按平台拒绝时给出的字段列表改写，其余研究步骤照常。',
  vcr_write_empty: '这次写入没有任何内容，什么都没有保存。',
  vcr_write_field_forbidden: '这次写入里带了不允许由运行写入的字段，那一项没有保存，其余照常。',
  vcr_write_refused: '平台拒绝了这一项，原因见提示；其余各项照常保存。',
  vcr_write_value_invalid: '这一项的取值不在允许的范围里，没有保存；按提示修改后再写。',
  vcr_criterion_malformed: '这条入排条件的结构化要求不在封闭语法里，没有保存；判不了的条件写成 language 类型并保留原句。',
  vcr_curve_provenance_unavailable: '缺少已记录的曲线图像与点位来源，暂不进行这项重建；其他研究继续。',
  vcr_method_validation_untrusted: '当前方法验证来源无法核对，暂不显示验证通过；其他研究继续。',
  vcr_curve_provenance_invalid: '曲线输入没有对上已记录的来源，这项重建没有执行；其他成果保留。',
  vcr_curve_source_changed: '曲线图像在记录点位后发生变化，请提供与点位一致的来源；其他成果保留。',
  vcr_curve_calibration_invalid: '给出的坐标轴标定不可能成立（比如终点不大于起点、时间为负、生存率轴超出所选刻度）。请重新读图上的坐标轴刻度，再写一遍。',
  vcr_curve_digitizer_unavailable: '本部署暂时不能把曲线图数字化；这条曲线先不重建，其他研究继续。',
  vcr_evaluation_input_restricted: '当前来源授权或封存状态不允许整份文档重放；其他研究继续。',
  vcr_evaluation_input_changed: '纠正案例的输入与冻结记录不一致，本次没有重放；已有成果保留。',
  vcr_evaluation_input_unavailable: '这个案例缺少可重放的已授权输入或版本，其他研究继续。',
  vcr_evaluation_dataset_not_found: '找不到当前研究中的这份评测集。',
  vcr_evaluation_request_invalid: '纠正案例请求格式不正确，请检查分页或评测集标识。',
  vcr_evaluation_holdout_unavailable: '这一页没有留出案例，不能据此报告留出重放结果。',
  vcr_matching_vocabulary_unavailable: '这次匹配记录的词表版本不受支持，不能按当前映射重新解释。',
  vcr_model_not_found: '所选模型的这个版本不可用，请从模型库选择确切的模型版本；其他研究继续。',
  registry_unsupported: '本部署尚未接入这个注册库，不把未查询当成没有记录。',
  registry_terms_forbid_commercial_use: '这个注册库的使用条款禁止商业使用，所以不接入；它没有被查询，不等于没有记录。',
  vcr_completion_origin_invalid: '这项结果的原始对话标识不完整，无法自动续接；已保存的结果仍可查看。',
  vcr_completion_origin_unavailable: '这项结果的原始对话暂不可用，自动续接等待恢复；已保存的结果仍可查看。',
  vcr_completion_unavailable: '结果续接服务暂不可用；计算结果仍保留在研究中。',
  vcr_invocation_unavailable: '这次工具调用没有可核对的当前对话来源，请从原对话重新发起。',
  vcr_job_advance_failed: '计算已结束，但结果关联尚未完成，系统会重试；不要重复提交计算。',
  vcr_object_reference_invalid: '选定的研究对象或版本已不可用，请重新打开结果后选择。',
  vcr_model_version_changed: '所选模型版本已变化，请读取确切版本后重新配置；已有结果保留。',
  vcr_task_context_deleted: '这段对话的研究资料已删除，请新开对话继续研究。',
  vcr_completion_canceled: '已按你的停止请求结束自动续接，计算结果仍可查看。',
  vcr_completion_disclosed: '计算结果已保存，可在原对话中查看。',
  vcr_campaign_invalid: '这次设计搜索的设置不完整或前后不一致，没有开始。',
  vcr_experiment_invalid: '这项实验的设置不完整或前后不一致，没有开始。',
  vcr_experiment_not_found: '没有找到这项实验。',
  vcr_completion_notice_failed: '结果通知暂未送达，请稍后查看原对话。',
  vcr_completion_observed: '计算结果已在原对话读取。',
  vcr_completion_exhausted: '计算结果已保存，请在原对话中查看。',
  vcr_finish_hooks_exhausted: '计算结果已保存，部分后续整理未能完成。',
  vcr_patient_context_invalid: '请选择当前对话中的原始用户消息或本项目的已上传资料，不能把改写内容作为患者原始记录。',
  vcr_evidence_unverified: '这条证据没能对上它引用的登记记录或文献原文，没有保存；重新核对原文位置后再写。',
  vcr_evidence_source_is_card: '证据条目的出处写成了证据卡的页面，没有保存；卡只是线索，去读它列出的原始来源，再按原文写这一条。',
  vcr_number_format_unknown: '报告里引用的数字格式不认识；改用平台支持的写法。',
  vcr_number_mcse_missing: '这个数字来自仿真，引用它必须带蒙特卡洛标准误。',
  vcr_number_typed: '报告里有手打的数字，已在报告中写成「未计算」；改成对结果字段的引用，由平台渲染。',
  vcr_number_unbound: '报告里引用的结果字段不存在；核对字段名。',
  vcr_number_unparsed: '报告里有读不成数字引用的 {{n:…}}；写成 {{n:路径|格式}}，格式用小写。',
  vcr_interval_unnamed: '区间没有写明是哪一种（置信、可信、预测或蒙特卡洛），补上再写。',
  vcr_model_card_incomplete: '这张模型卡缺少它所用接口要求的内容；模型已保存，适用性检查会逐项说明缺什么，补齐后再写一个版本。',
  vcr_comparator_record_incomplete: '这项对照的记录（目标试验的七个要素、适用性）还有没写的项；这一版已保存并照常计算，补上后再写一个版本。',
  vcr_assumption_role_missing: '这张效应卡没有写它是“重要差异”还是“现实预期”；已保存，补上后再写一个版本。',
  registry_text_missing: '这条登记记录没有入排条件原文（ChiCTR 经证据接口只有清单）；条件已保存，评估时一律按未知算，原因是缺登记原文，不会判成满足或不满足。',
  vcr_evidence_item_incomplete: '这条抽取值还缺合并要用的项（置信区间或样本量）；已保存，论文里有就补进同一条，论文没有报告就另写一条“未报告”。',
  vcr_evidence_reported_unverified: '这条文献数值已保存，但引文没能对上平台读到的原文，所以标为“未核对”；它仍可作为假设卡的依据，取回原文后再写同一条就会核对。',
  vcr_evidence_values_inconsistent: '这条抽取值的几个数彼此对不上（区间、p 值、事件数或各组人数）；已按读到的保存、照常使用，请回到原文核对是不是抄错了。',
  vcr_evidence_second_read_differs: '同一段原文被独立读了两次，两次读到的数不一样；已按第一次读到的保存、照常使用，请回到原文核对是哪一个。',
  vcr_model_assessment_incomplete: '这条模型评估记录还有没填的项（关注的问题、使用情境、评级及理由、技术标准等）；已保存，文件里会写「未填写」，补上后再写一个版本。',
  vcr_report_section_invalid: '这份文件的文字只写规定的几节，表格与登记项由平台写；这次提交的文字没有保存，换成允许的节再写。',
  // The trial registry channel.
  registry_not_configured: '这个试验登记库没有可用的凭据，登记信息取不到；可以在「设置 → 数据源」添加 EviMed 证据库的凭据。报告会写「不可得」，不会编造。',
  registry_not_found: '登记库里没有这条记录；报告会写「不可得」，不会编造。',
  registry_id_invalid: '登记号的格式不对；核对后重查。',
  registry_record_unreadable: '这条登记记录读不出来；报告会写「不可得」。',
  registry_record_not_held: '这条登记记录这次没有重新读取；已保存的判断不受影响。',
  registry_answer_unreadable: '登记库的应答读不出来，这次没有采用；稍后可以重查。',
  // The engine channel and its jobs.
  vcr_engine_unconfigured: '本部署还没有配置计算引擎，需要计算的步骤暂不可用；其余步骤照常。',
  vcr_engine_not_composed: '本部署没有接入计算引擎，需要计算的步骤暂不可用；其余步骤照常。',
  vcr_engine_not_answering: '计算引擎现在没有回应；排队和进行中的计算会在它恢复后自动继续，无需操作。',
  vcr_engine_unreachable: '连不上计算引擎；这一步暂不可用，研究的其余部分照常，引擎恢复后可以重新计算。',
  vcr_engine_timeout: '计算引擎这次没有及时应答；作业会自动重试。',
  vcr_engine_secret_missing: '计算引擎的口令没有配置，引擎按未配置处理；请联系管理员。',
  vcr_engine_token_file_short: '计算引擎的口令文件太短（至少 32 字节），引擎按未配置处理；请联系管理员。',
  vcr_engine_receipt_key_file_unavailable: '回执密钥文件读不到；计算照常进行。请联系管理员。',
  vcr_engine_catalogue_mismatch: '计算引擎和平台的方法目录对不上，已停用这个引擎；请联系管理员升级。',
  vcr_engine_not_found: '引擎里找不到这项作业，可能已被清理；重新排一次即可。',
  vcr_engine_response_invalid: '计算引擎的应答格式不对，这次没有采用；可以重新计算。',
  vcr_engine_receipt_invalid: '计算引擎的运行回执验不过，这次结果没有采用；请重新计算。',
  vcr_engine_result_invalid: '计算引擎的结果没有通过协议校验，这次没有采用；请重新计算。',
  vcr_engine_result_mismatch: '引擎返回的结果和提交的作业对不上（方法、版本、种子或情景哈希不同），这次结果没有采用。',
  vcr_engine_job_invalid: '这项计算的参数不符合引擎协议，没有提交；按提示的字段修改后再排。',
  vcr_engine_rejected: '计算引擎拒绝了这项作业，原因见作业详情；参数需要修改后再排。',
  vcr_engine_job_remove_failed: '引擎侧的作业目录没能清理；已记录，不影响研究。',
  vcr_job_failed: '这项计算没有做成；已保留能保留的部分，研究的其余部分照常。',
  vcr_job_canceled: '这项计算已取消。',
  // Parts of the module this deployment has not opened.
  vcr_data_plane_unavailable: '数据平面暂时不可用；T0（公开资料）的步骤照常。',
  vcr_data_plane_not_configured: '本部署没有配置数据平面；T0（公开资料）的步骤照常。',
  vcr_data_plane_unconfigured: '本部署未接入数据平面；T0（公开资料）的全部步骤照常。',
  vcr_evidence_unavailable: '证据模块在本部署里还没有接入。',
  vcr_matching_unavailable: '暂时无法进行患者匹配；请先保留患者资料与方案，恢复后重试。',
  vcr_access_unavailable: '数据访问的权限检查这次没能完成，已按不允许处理；稍后再试。',
  // Members and access to data.
  vcr_member_role_unknown: '这个角色不在研究成员的角色里；换一个再加。',
  vcr_member_user_required: '添加成员要指明是哪个账号。',
  vcr_member_owner_fixed: '研究负责人是研究的创建者，不能被移除，也不能改成别的角色。',
  vcr_access_no_actor: '这次读取没有指明是谁在操作，已拒绝；从研究页里重新发起。',
  vcr_role_forbids: '你在这个研究里的角色不能读取这份数据。',
  vcr_no_grant: '这份数据还没有授权给这个研究；请数据管理员先做授权。',
  vcr_source_not_found: '找不到这个数据源，或它不属于这个研究。',
  vcr_source_withdrawn: '这个数据源已被撤回，不能再读取。',
  vcr_purpose_not_granted: '授权里没有包含这次读取的用途；请数据管理员补授权。',
  vcr_outside_window: '这次读取超出了授权的时间范围。',
  vcr_field_not_granted: '这次要读的字段不在授权范围内。',
  vcr_field_sealed: '这个字段处于封存状态：分析计划冻结之前，结局字段不向任何人开放。',
  vcr_field_identifying: '这是标识性字段，不向分析开放。',
  vcr_snapshot_not_found: '找不到这个数据快照，或它不属于这个研究。',
  vcr_snapshot_not_named: '这项计算没有指明要用哪个数据快照；先选一个已冻结的快照。',
  // The data plane.
  vcr_analysis_table_invalid: '这份分析表不符合要求（缺必填列，或取值不合理），没有登记；按提示修正后重新提交。',
  vcr_artifact_outside_plane: '这个文件不在数据平面目录里，已拒绝处理。',
  vcr_artifact_remove_failed: '数据平面里的文件没能删除；已记录，管理员可以手动清理。',
  vcr_data_plane_location_missing: '数据平面的存放目录没有配置。',
  vcr_data_plane_location_outside: '数据平面的存放目录不在允许的位置。',
  vcr_data_plane_location_runtime_readable: '数据平面目录不能放在运行时读得到的位置；请改到运行时看不到的目录。',
  vcr_snapshot_profile_failed: '这个数据快照的概况没能生成；快照本身没有受影响，可以重试。',
  vcr_model_exists: '这个名字和版本的模型已经存在；换一个名字或版本。',
  // The module's own health (an operator reads these).
  vcr_migration_failed: '虚拟临床研究的数据表升级失败，模块已停用；请联系管理员。',
  vcr_engine_receipt_key_unusable: '配置了计算引擎的回执密钥，但读不到或太短（至少 32 字节）；计算照常进行。请联系管理员修正。',
  vcr_loop_failed: '虚拟临床研究的后台循环出错，已记录并会重试。',
  vcr_orchestrator_failed: '虚拟临床研究的自动编排出错，已记录并会重试。',
  vcr_worker_loop_missing: '虚拟临床研究的后台循环没有启动；请联系管理员。',
  vcr_worker_loop_failing: '虚拟临床研究的后台循环在反复出错；请联系管理员。',
  vcr_worker_loop_stalled: '虚拟临床研究的后台循环停住了；请联系管理员。',
  // The protocol's issues that a person or a model is told by name.
  rule_expression_forbidden: '规则里不能写表达式：入排、筛选和约束都要用封闭语法的规则对象，平台从不把它当代码执行。',
  rule_op_unknown: '规则用了封闭语法里没有的运算；可用 all、any、not、compare、between、in、not_in、missing、present。',
  rule_column_unknown: '规则里用了数据表里没有的列；核对列名。',
  rule_too_deep: '规则嵌套太深（最多 8 层）；拆成几条更简单的规则。',
  rule_too_large: '规则太大（最多 200 个节点）；拆成几条更简单的规则。',
  rule_shape_invalid: '规则的结构不符合封闭语法，位置见提示。',
  endpoint_not_supported: '这个方法不处理这种终点类型。',
  design_not_supported: '引擎没有实现这种设计和终点的组合；已拒绝，不会当成别的设计去算。',
  kind_method_mismatch: '这项计算的类型和它要用的方法对不上；已拒绝。',
  input_location_forbidden: '输入的存放位置、哈希和形态只能由平台从数据快照解析，不接受调用方给出。',
  vcr_action_invalid: '起点只能是自动，或人群、虚拟患者、对照、试验之一。',
  vcr_criterion_state_invalid: '条件的判定只能是满足、不满足、未知或待复评。',
  vcr_snapshot_withheld: '这个快照的数据表对你都不可见（封存、未授权或含标识列），没有交给计算。',
  vcr_document_not_found: '这份病历文档不属于本研究，或已不存在。',
  vcr_data_file_name_invalid: '文件名缺失或没有扩展名。',
  vcr_data_file_too_large: '文件超过了本部署允许的上传大小。',
  vcr_data_file_unreadable: '文件读不成一张表（列名重复、编码不对或不是表格）。',
  vcr_data_format_unsupported: '这种文件格式暂不支持上传；数据文件请导出为 CSV、TSV、XLSX 或 JSON，患者文档请用 .txt、.md、PDF 或 .docx。',
  vcr_document_needs_text: '这份文件里没有可提取的文字（多半是扫描件或图片）。请提供文字版：可复制文字的 PDF、Word（.docx）或 .txt。',
  vcr_document_parser_unavailable: '这份病历是扫描件或图片，要交给文档解析服务才能读出文字，但解析服务现在没有接通。请稍后再试，或提供文字版。',
  vcr_document_parser_failed: '文档解析服务这次没有读出这份病历。请稍后再试，或提供文字版。',
  vcr_document_unreadable: '这份文件打不开：可能已损坏、加密，或并不是 PDF / .docx。请另存为未加密的 PDF、.docx 或 .txt 后再上传。',
  vcr_document_too_long: '这份文档的页数超过了本部署转换的上限。请按受试者或时间段拆开，分别上传。',
  vcr_document_converter_unavailable: '本部署暂时不能转换 PDF 和 Word。请先另存为 .txt 后再上传。',
  vcr_intake_busy: '文件转换正忙，请稍后再试。',
  vcr_intake_timeout: '文件转换用时过长，已经停止。请拆小文件，或另存为文字版后再试。',
  vcr_intake_failed: '文件转换没有完成。请另存为 .txt 或可复制文字的 PDF 后再试。',
  vcr_intake_input_invalid: '待转换的文件不完整或已发生变化，请重新上传。',
  vcr_intake_source_invalid: '请选择当前账户和项目中可核对的上传原件。',
  vcr_intake_source_changed: '上传原件的版本或内容已经变化，请重新读取原件信息后导入。',
  vcr_intake_payload_invalid: '数据导入的字段不完整，请按字段说明修改。',
  vcr_intake_format_invalid: '这个格式暂不能按所选方式导入，请使用支持的表格或 UTF-8 病例文本。',
  vcr_intake_map_changed: '字段映射已经变化，请读回当前映射后再确认和冻结。',
  registry_busy: '登记平台现在太忙，这次没有读到；稍后会再试。',
  registry_page_timeout: '登记记录的页面没有及时打开；这一对按标题和适应症判定。',
  registry_page_unreadable: '登记记录的页面读不出入排标准；这一对按标题和适应症判定。',
  registry_watch_timeout: '登记平台没有及时回答；下一轮会再查这条记录。',
  vcr_import_cell_too_long: '这一格太长，这一行没有收下，其他照常；把这一格拆短再导入即可。',
  vcr_import_original_changed: '要导入的文件和上传时不一样了，这一份没有收下；重新上传再导入。',
  vcr_import_person_too_many_documents: '这位患者的病历份数超过一次导入的上限，多出的没有收下；分批再导入即可。',
  vcr_import_person_too_much_text: '这位患者的病历总量超过一次导入的上限，多出的没有收下；分批再导入即可。',
  vcr_import_row_too_long: '这一行太长，没有收下，其他照常；把这一行拆短再导入即可。',
  vcr_import_too_many_bytes: '这次导入超过了总量上限，多出的没有收下；分批再导入即可。',
  vcr_import_too_many_entries: '这次导入的人数或文件数超过了上限，多出的没有收下；分批再导入即可。',
  vcr_import_zip_too_large: '压缩包解开后超过了大小上限，多出的没有收下；分成几个压缩包再导入即可。',
  vcr_import_zip_too_many_entries: '压缩包里的文件数超过了上限，多出的没有收下；分成几个压缩包再导入即可。',
  vcr_import_columns_unknown: '没能判断哪一列是患者、哪一列是病历。指明这两列再导入一次即可。',
  vcr_import_entry_failed: '这一份没有收下，其他照常；再启动同样的导入只取没收下的。',
  vcr_import_failed: '这次导入没有做成，已收下的保留；可以再启动一次。',
  vcr_import_original_gone: '要导入的文件已经不在了：请重新上传。',
  vcr_import_proposal_failed: '模型这次没能读出各列的含义；可以指明患者列和病历列再导入。',
  vcr_import_some_skipped: '有些文件没有收下，其他已经导入；原因已列出。',
  vcr_import_not_this_format: '这个文件不是你选的那种标准格式：FHIR 要是 NDJSON 或 Bundle（JSON），OMOP 要是 CSV 表的 .zip，ADaM 要是 SAS 传输文件（.xpt）。请确认格式后再上传。',
  vcr_import_nothing_to_import: '这个文件里没有可导入的内容：没有受支持的资源类型、数据表或数据集。支持的范围见导入面板的说明。',
  vcr_import_unreadable: '这个文件打不开：可能已损坏或加密。请重新导出后再上传。',
  vcr_import_version_unsupported: '这个文件的格式版本暂不支持（SAS 传输文件需为 V5 版）。请重新导出为 V5 的 .xpt 后再上传。',
  vcr_import_converter_unavailable: '本部署暂时不能转换这种标准格式。请先导出为 CSV 后按普通数据文件上传。',
  vcr_source_file_not_found: '这个数据文件不存在或已删除。',
  vcr_source_file_frozen: '这个文件已被冻结进快照，不能删除。',
  vcr_source_file_changed: '文件内容与上传时记录的哈希不一致，已拒绝使用。',
  vcr_field_map_invalid: '字段映射有问题，详情见各列的提示。',
  vcr_field_map_changed: '字段映射在你确认之后又改过了；请重新确认。',
  vcr_field_map_unconfirmed: '冻结快照前需要先确认字段映射。',
  vcr_snapshot_no_tables: '这个快照还没有派生出分析表。',
  vcr_snapshot_profile_timeout: '数据画像超时了；文件可能太大。',
  vcr_snapshot_profile_too_large: '数据画像的结果超过了上限。',
  vcr_grant_invalid: '授权的内容不完整或不合法。',
  vcr_grant_not_found: '这条授权不存在。',
  vcr_grant_owner_only: '只有登记这个数据源的账号可以授权。',
  vcr_asof_invalid: '判定时点不是一个合法的日期。',
  vcr_assessment_not_found: '这个评估不属于本研究。',
  vcr_criteria_missing: '方案还没有结构化的入排条件，无法匹配。',
  vcr_candidate_trial_not_found: '本研究中没有找到所选试验，请核对后重试。',
  vcr_pool_endpoint_key_required: '汇总证据需要指明终点。',
  vcr_precedent_not_in_study: '这个先例不在本研究的证据里。',
  vcr_protocol_version_not_found: '这个方案版本不存在。',
  vcr_assessment_save_failed: '匹配评估没有保存成功，下一轮会重试。',
  vcr_evaluation_failed: '匹配判定在这位受试者上出错，其余照常。',
  vcr_recheck_failed: '到期复评没有完成，下一轮会重试。',
  vcr_match_answer_unreadable: '模型的回答读不出结论，这一对没有判成；再启动同样的选择会再判它。',
  vcr_match_judge_cut_off: '模型的回答超出了输出额度被截断，这一对没有判成；再启动同样的选择会再判它。',
  vcr_match_judge_failed: '这一对没有判成；已判完的保留，再启动同样的选择会再判它。',
  vcr_match_judge_incomplete: '模型没有把回答写完，这一对没有判成；再启动同样的选择会再判它。',
  vcr_match_judge_network: '连不上模型服务，这一对没有判成；再启动同样的选择会再判它。',
  vcr_match_job_ceiling: '这个作业用到了费用上限，先停在这里，判完的都保留；再启动同样的选择会接着判。',
  vcr_match_record_changed: '判定时病历有更新，这一对会按新病历再判一次。',
  vcr_job_kind_retired: '这类作业已停用，没有继续做。',
  vcr_job_retire_failed: '停用旧作业时没有成功，下次启动会再试一次。',
  vcr_match_judge_nothing_to_read: '没有可判定的内容：先写入病历或入排条件，再判定。',
  vcr_match_judge_nothing_to_resume: '没有需要继续判定的了：已经判完，或剩下的不用再试。',
  vcr_match_judge_timeout: '模型回答超时，这一对没有判成；再启动同样的选择会再判它。',
  vcr_match_no_patient_text: '这位受试者没有可读的病历或表格；写入后再判定。',
  vcr_match_note_changed: '这份病历在读取之后变了，句子编号已不对应：重新读一次再写。',
  vcr_match_nothing_finished: '这一批都没有判成；再启动同样的选择会再判。',
  vcr_match_stopped_early: '这一批中途停下了；判完的保留，再启动同样的选择只判没判过的。',
  vcr_rerank_unconfigured: '候选试验的重排服务没有配置，这次按检索顺序给出候选，其余照常。',
  vcr_rerank_timeout: '候选试验的重排超时了，这次按检索顺序给出候选，其余照常。',
  vcr_rerank_unavailable: '候选试验的重排服务连不上，这次按检索顺序给出候选，其余照常。',
  vcr_rerank_auth_failed: '候选试验的重排服务拒绝了这里的凭据，这次按检索顺序给出候选；请运维检查密钥。',
  vcr_rerank_upstream_error: '候选试验的重排服务出错了，这次按检索顺序给出候选，其余照常。',
  vcr_rerank_response_invalid: '候选试验的重排服务返回的内容读不出来，这次按检索顺序给出候选，其余照常。',
  vcr_extract_failed: '这份病历没有读成；已读完的保留，没读成的会在下一次启动时再读。',
  vcr_extract_incomplete: '模型的回答被截断了，这份病历没有读成；下一次启动时会再读它。',
  vcr_extract_timeout: '读这份病历超时了，没有读成；下一次启动时会再读它。',
  vcr_extract_unreadable: '模型的回答不是能读的格式，这份病历没有读成；下一次启动时会再读它。',
  vcr_extract_context_too_large: '条件信息超过当前读取范围，可在会话中单独核对；现有结果会保留。',
  vcr_extract_questions_invalid: '这次读取的问题分组需要重新规划，请重新开始读取；已保存的事实会保留。',
  vcr_extract_replan_required: '方案或读取预算已变化，请重新开始读取；已保存的事实会保留。',
  vcr_result_not_found: '这条结果不在这个研究里。',
  vcr_parsed_criteria_unreadable: '本账户以前对这份登记记录的解析现在读不出来；这次需要重新写入选排除条件，其余照常。',
  vcr_parsed_criteria_unsaved: '这次写的条件没能记到账户里供下一个研究沿用；这个试验本身已保存，下一个研究需要重新写条件。',
  vcr_derived_table_missing: '这项计算需要的派生数据表不存在。',
  vcr_population_profile_missing: '这份人群还没有可以对照的生成结果；先生成人群，再和第二份基线表对照。',
  vcr_derived_table_unsupported: '这种派生数据表不能作为这项计算的输入。',
  vcr_engine_table_invalid: '统计引擎返回的数据表与它的记录对不上，已拒绝。',
  vcr_job_attempts_exhausted: '这项计算已重试到上限，不再重跑。',
  vcr_object_unknown: '研究里没有这个对象。',
  vcr_scenario_endpoint_missing: '情景没有写明终点类型。',
  vcr_scenario_grid_empty: '方案网格里没有可比较的设计或真值。',
  vcr_scenario_unknown_fields: '情景里有这项计算不读取的字段，已拒绝。',
  vcr_model_not_applicable: '这个模型的适用范围没有覆盖当前研究（终点、变量或取值范围不符）；未排队计算，换一个适用的模型或补齐条件。',
  vcr_cohort_binding_mismatch: '这项队列计算和它要记在名下的人群对不上（数据快照或入选规则不同），没有排队；先写一个对应的新人群版本再算，旧版本和它的结果不动。',
  vcr_synthesis_too_large: '这份表在当前计算预算内合成不完，没有排队；按提示减少列数、行数或份数，或提高计算预算后再提交。',
  vcr_synthesis_may_not_finish: '这份表已排队合成，但可能在当前计算预算内做不完；若没有完成，可按提示减少列数、行数或份数后重新提交。',
  vcr_model_interface_not_hosted: '这个模型用的调用接口，本部署还没有接入能执行它的模型包；这一步不用替代模型，其他研究继续。',
  constraint_unsatisfiable: '人群的约束条件在重抽 200 轮后仍无法同时满足；放宽或改写约束。',
  cpu_budget_exhausted: '这项计算用完了它的计算时间上限；已完成的部分作为有限结果保留。',
  design_effect_null: '这个情景没有效应，解析法给不出样本量；方案的 I 类错误请用同一情景的模拟来测。',
  design_not_computable: '这个设计在这些设定下算不出来；换一组设定（样本量、效应、期中分析的时点）再试，其余结果不受影响。',
  effect_against_direction: '要为它定样本量的效应，必须是有利的一边：风险比和率比要小于 1，均数差和率差要落在你写的“哪个方向更好”那一侧；改一下效应的正负号或方向再算，其余结果不受影响。',
  non_inferiority_effect_beyond_margin: '预期效应比非劣效界值还差，样本越多检验越不可能通过，所以不存在能达到目标把握度的样本量；把预期效应改到界值好的一侧再算。已定样本量下的把握度可以用模拟来看。',
  dose_response_method_unavailable: '剂量反应方法所需的程序包在这个引擎里没能加载，和你的研究无关；稍后再试，其余结果不受影响。',
  dose_response_not_computable: '这些研究的剂量水平太少，或水平之间太接近，拟合不出所选的剂量反应模型；改用线性模型，或补上研究的水平和病例数再试，其余结果不受影响。',
  network_not_connected: '这些研究连不成一张网：有的治疗与其余治疗之间没有任何研究相连，无法比较；补上连接它们的研究，或把不相连的治疗分开分析，其余结果不受影响。',
  network_not_computable: '这张网络在这些数据下算不出来；检查每项研究的结局数据和治疗名称是否写全、是否一致，其余结果不受影响。',
  imputation_not_possible: '有缺失值的协变量观察到的值太少、类别太多或类别没有写清，插补不出来；换一个更完整的协变量，或去掉这个协变量，其余设置不受影响。',
  too_many_person_periods: '这份人-期数据展开成随访表之后太大，超过了计算引擎的内存；缩短随访期数、让试验从更少的期开始，或者用更少的人。',
  grid_cell_failed: '方案网格里有一个格子没有算出来；其余格子照常给出。',
  handler_error: '统计引擎在这项计算里遇到了意外错误，没有给出任何数字。',
  input_format_unsupported: '数据文件的格式不受支持：请用 CSV、TSV、JSON 或 Excel（.xlsx）；Parquet 请先转成 CSV。',
  input_hash_mismatch: '数据文件的内容和冻结快照时的哈希对不上；已拒绝读取。',
  input_out_of_range: '有一个输入值超出了这个方法允许的范围。',
  input_parse_failed: '数据文件无法解析成表格。',
  input_source_not_reconstructed: '这个输入必须是由已发表生存曲线重建出的伪个体数据（来源标记为「重建」）；真实患者数据不能冒充它。',
  input_too_large: '数据文件超过了引擎允许读取的大小。',
  job_invalid: '这项计算不符合引擎协议，已拒绝，没有运行。',
  mechanistic_engine_unknown: '机制模型声明的计算引擎不在支持列表里。',
  mechanistic_field_missing: '机制模型缺少必需的字段。',
  missing_covariate: '有效应的协变量存在缺失值或不是数值；补齐或去掉这个协变量。',
  model_card_field_missing: '模型卡缺少必需的字段。',
  model_risk_unknown: '模型卡的风险等级不在词表里。',
  performance_measure_unsupported: '有一个性能指标这个方法算不出来，已略过。',
  replicates_all_failed: '仿真的每一次重复都失败了，没有可报告的结果。',
  required_field_missing: '缺少必需的字段。',
  twin_label_inconsistent: '「数字孪生」标签与模型的证据不一致，已拒绝。',
  uncertainty_and_variability_conflated: '模型把参数不确定性和个体变异混在了一起；分开声明。',
  input_source_not_individual: '这个方法只接受观察到的真实患者数据，不接受合成、汇总、预测或重建的数据。',
  scenario_field_unknown: '情景里有引擎不读取的键，已拒绝——被忽略的参数等于悄悄改了参数；删掉它，或核对拼写。',
  scenario_field_missing: '情景里缺少这个方法必需的键，位置见提示。',
  scenario_value_invalid: '情景里这个值的类型或范围不对，位置见提示。',
  runtime_canceled: '运行已被取消。可以重新发起，或从某一步分叉后继续。',
  runtime_stopped: '运行进程中断，已按中断记录收尾。重试即可继续。',
  runtime_deliverable_never_submitted:
    '运行已经写出交付文件，但没有提交就结束了。'
    + '文件仍在工作区里，可以重新发起让它提交。',
  runtime_session_error: '模型调用失败。稍后重试；若反复出现请缩小题面范围。',
  runtime_spend_limit_reached: '模型调用被用量上限拒绝：这次运行或账户的花费已到上限，已经写出的文件仍在工作区里。可在“设置 → 用量”查看已用与上限，上限恢复或调高后再继续。',
  runtime_session_not_found: '运行时还没有这个会话，因此它还没有产生任何记录。',
  // Was 「查看运行树中标红的节点」. The run tree is not on the router — it lives
  // under an unreachable page — so the sentence sent the reader to a screen
  // that does not exist. Say what is true and reachable instead.
  runtime_tool_error: '一次工具调用被拒绝或失败，运行没能继续。这不是对成果的质量判断；已经写出的文件仍在工作区里，可以重试或把题面缩小一些。',
  runtime_turn_end_unknown: '运行以本版本未知的方式结束，已记录待排查。',
  runtime_history_unavailable: '暂时无法读取会话内容，这不代表运行没有进展，请稍后刷新。',
  runtime_status_unavailable: '暂时读不到运行状态，稍后刷新。',
  runtime_event_stream_unavailable: '实时事件流断开，正在重连。',
  runtime_wire_protocol_mismatch: '运行时协议与控制面不一致，请联系管理员升级。',
  runtime_seam_missing: '运行时缺少必需组件，已拒绝启动。',
  runtime_sandbox_unavailable: '运行时沙箱不可用，命令执行已整体关闭。',
  runtime_preset_unavailable: '运行时的统一组合未装载，已拒绝启动。',
  runtime_bundle_version_mismatch: '运行时插座版本与镜像声明不一致。',
  runtime_domain_version_mismatch: '运行时与控制面的契约版本不一致。',
  deliverable_rejected: '交付物未通过契约校验，已列出必修项。',
  deliverable_json_unparseable: '交付包里的 JSON 文件无法解析，下游读不到它写的内容。',
  cited_source_unretrieved: '报告链接的来源只出现在运行自己写的证据快照里，本次运行的检索工具没有取回过它。',
  citation_plain_http: '报告里有引用使用未加密的 http 链接；来源可以打开，结论不受影响，出版方提供 https 地址时换用即可。',
  platform_card_cited: '这是 EviMed 自己的证据卡，请改引原始来源。证据卡只是索引，引用它等于平台引用自己；打开卡片列出的论文、指南或说明书，引用它们。',
  deliverable_run_receipt_shape: '引擎运行回执缺少必要字段（作业 id、终态、产物清单）。',
  deliverable_run_receipt_unbound: '引擎运行回执没有作业 id，交付包无法与产生它的那次引擎运行对上。',
  deliverable_run_artifact_missing: '运行回执点名的产物不在交付包里。',
  deliverable_table_shape: '交付的表件列数与表头不一致，无法作为表加载。',
  deliverable_run_degraded: '引擎完成了，但有步骤没做成；读者需要知道是哪几步。',
  deliverable_unknown: '计划里没有这件交付物。',
  deliverable_dependency_pending: '这件交付物依赖的产物还没通过。',
  deliverable_attempts_spent: '这件交付物的提交次数已经用完，已写出的文件会按未核验交付。',
  run_incomplete: '还有交付物未通过或缺少澄清记录，运行未结束。',
  plan_missing_clarifications: '计划里没有写下澄清或假设。',
  plan_invalid: '计划文件不符合格式要求。',
  plan_absent: '这次运行没有写计划。',
  capability_unknown: '能力目录里没有这个能力。',
  capability_inputs_invalid: '委派参数不满足能力清单的要求。',
  contract_kind_unknown: '未知的契约种类。',
  contract_kind_ambiguous: '这个能力有多种产出，需要在计划里指明契约种类。',
  attempt_limit_reached: '提交次数已用尽，请以部分交付结束。',
  budget_exhausted: '本次运行的预算已用尽。',
  unattended_question_unavailable: '这次任务无人值守，已按现有资料继续；缺少的信息会在结果中说明。',
  path_guard_denied: '这个路径不允许写入。',
  subagent_failed: '一个分工失败了，已自动重派一次。',
  capsule_unavailable: '记忆胶囊暂不可用，本次未启用。',
  review_unavailable: '语义审查暂不可用，本次未启用。',
  source_unreadable: '这份资料读不出来，已保留原件可重试。',
  parser_failed: '解析失败，已保留原件可重试。',
  extractor_slot_missing: '这份资料缺少必填信息，补一句话即可。',
  connector_rate_limited: '网盘限速，已排队稍后继续。',
  connector_unauthorized: '网盘授权已失效，请重新授权。',
  connector_unavailable: '网盘暂时连不上，已排队重试。',
  // No local agent ships, and none is planned: the connector id stayed a
  // constant nothing registers, and the page that advertised it was corrected
  // on 2026-09-07. This sentence was the last place still sending a researcher
  // to look for it.
  source_too_large: '文件超过单次上传上限。请拆分后再传，或把它放进已接入的资料目录由知识库导入。',
  source_duplicate: '这份资料已经存在。',
  source_missing: '原始库里找不到这份资料了，派生内容已保留。',
  credits_exhausted: '额度已用尽，充值后即可继续。',
  simulated_credits_exhausted: '模拟额度不足，这次没有开始。到“设置 → 额度”做一次模拟充值后即可继续。',
  credits_daily_limit_reached: '今日额度上限已到，这次请求没有开始。窗口重置后自动恢复，也可以在“设置 → 用量”调高上限。',
  credits_weekly_limit_reached: '本周额度上限已到，这次请求没有开始。下一个计费周期自动恢复，也可以在“设置 → 用量”调高上限。',
  // 灵豆 settlement (fusion plan §9.6). A deployment that has not joined
  // EviMed's billing shows no balance at all, so the first of these is normally
  // read by a client that asked anyway rather than by a person.
  evimed_credits_not_enabled: '这个部署还没有接入灵豆计费，因此没有余额和预计消耗可看。',
  evimed_credits_request_invalid: '这次查询的参数不对，没有得到预计消耗。换一个科研工具再看即可。',
  evimed_credits_unreachable: '额度的记录暂时读不出来，稍后再试。',
  simulated_wallet_not_enabled: '这个部署没有开启模拟额度，没有可以充值的内容。',
  simulated_wallet_request_invalid: '这次模拟充值的内容不对，没有入账。换一个充值额度再试。',
  credit_grant_forbidden: '只有运营账号可以赠送灵豆，这次没有入账。',
  credit_grant_invalid: '这笔赠送的内容不对，没有入账。检查账户、来源（补偿或活动）、金额和到期日后再试。',
  credit_grant_conflict: '这个请求编号已经用于另一笔不同的赠送，没有重复入账。换一个请求编号再试。',
  credit_grant_account_not_found: '没有找到这个账户，这笔赠送没有入账。',
  credit_statement_not_found: '没有找到这一条流水。',
  // The platform's publishing account and the upkeep of an account's own zone (2026-10-05).
  platform_account_protected: '这是平台出版方账号，不能删除或导出。',
  platform_account_reserved: '这个账号名或显示名留给平台出版方，请换一个。',
  evidence_public_not_enabled: '这个部署没有开放证据专区的公开页面和订阅源。',
  evidence_feed_cursor_invalid: '订阅源的翻页游标已经失效，请从第一页重新读取。',
  evidence_feed_query_invalid: '订阅源的参数不对：每页条数要在 1 到 200 之间。',
  evidence_public_not_found: '没有找到这个公开页面。它可能不存在，或者作者没有把它公开到互联网。',
  evidence_public_card_withdrawn: '这张证据卡已被撤回，不再作为证据；撤回的原因和日期保留在它的说明页上。',
  evidence_public_rate_limited: '访问太频繁了，请稍等一分钟再试。',
  evidence_public_query_invalid: '公开接口的参数不对：请检查 kind、view、limit 和 cursor。',
  usage_metering_unavailable: '计量暂时不可用，本次用量稍后补记。',
  illegal_state_transition: '状态变更不合法，已拒绝。',

  // ——— Run verdicts: the platform stopped the run ———
  //
  // Every sentence below is written under one rule: a run the platform stopped
  // must never be described as work that failed quality control. That was the
  // single most damaging string in the product — the browser's own table
  // answered 「运行未通过核验。」 for a stall timer, a cancel and a supersede
  // alike — and the rule is what these entries exist to carry.
  model_empty_reply:
    '模型这一次没有给出回复，也没有留下文件，多半是模型服务繁忙。'
    + '这不是质量问题；回到这个会话再发一次就好。',
  runtime_monitor_stalled:
    '运行连续很长时间没有产生新的消息或工具调用，已按“无进展”中断收尾。'
    + '这不是质量问题；已经写出的文件仍在工作区里，可以回到这个会话让它从中断处继续。',
  runtime_monitor_timeout:
    '运行超过了本次任务的总时长上限，已中止。'
    + '这不是质量问题；已经写出的文件仍在工作区里，把题面拆小后重跑通常能跑完。',
  runtime_monitor_failed:
    '平台在监控这次运行时自身出错，运行按失败收尾。'
    + '这是我们这边的问题，与你的题面和已经产出的内容无关，请重试；反复出现时把这条运行的编号发给管理员。',
  // No claim about billing here, unlike the ceiling messages below: the prompt
  // is refused before the turn is accepted, but this file cannot promise what
  // the gateway did or did not charge, and a sentence that promises it would be
  // one more thing the product says without guaranteeing.
  runtime_prompt_admission_busy: '该对话正在接收输入，请稍后重试。',
  runtime_prompt_admission_invalid: '本部署的对话接入配置不可用，请联系管理员。',
  runtime_prompt_rejected: '运行时拒绝了这次提问，任务没有开始。稍后重试；反复出现请联系管理员。',
  runtime_prompt_lost:
    '这次提问没有送达运行时：等了很久，运行时的记录里始终没有它，任务从未开始。'
    + '这不是质量问题，也没有产出任何内容；稍后重试即可。',
  dispatch_timeout:
    '这次提问在送达运行时之前就等得太久，已停止：任务从未开始，没有产出任何内容。稍后重试即可。',
  dispatch_interrupted:
    '服务在把这次提问送达运行时的途中重启了：任务从未开始，没有产出任何内容。重新发起即可。',
  runtime_prompt_not_seen:
    '这次提问发出后，运行时的记录里始终没有出现它：任务从未开始，没有产出任何内容。稍后重试即可。',
  product_job_deferrals_exhausted:
    '这项后台任务一直等不到可以运行的时机，已经停止重试。稍后重新发起即可。',
  source_ingestion_waiting:
    '这份资料在等运行环境或理解任务，还没有处理；到时会自动重试，也可以稍后手动重新分析。',
  plugin_waiting_for_runtime:
    '这项插件配置在等项目的运行环境空闲，到时会自动重试。',
  specialist_input_not_found:
    '要分析的文件不在这个项目的工作区里，引擎没有开始。把文件上传到对话里，或告诉助手它的位置，再继续。',
  specialist_no_input:
    '这份文件里没有读到可分析的文字，引擎没有开始。请换一份带文字层的文件（扫描件先做文字识别），或把内容粘贴进对话。',
  mr_input_effect_underivable:
    '这个孟德尔随机化输入无法得出效应量：需要效应值与其标准误（或置信区间、z 值）；请补全后再提交。',
  geo_probe_unauthorized:
    '可见度探测服务不接受本部署的凭据，这次没有测量；报告会把它记为限制，不会当成「没被提到」。需要管理员更新探测令牌。',
  runtime_error: '运行以一个本版本无法识别的原因结束，已记录待排查。这不是对成果的质量判断。',
  superseded_by_dispatch:
    '这次运行被你随后发出的新任务取代，已按取消收尾。'
    + '接着做同一件事的是列表里更靠前的那一条运行。',

  // ——— Run verdicts: refused by the delivery gate ———
  //
  // The package exists. Each sentence says where the work is and what the
  // repair is, because 28 of 179 production runs ended here with a finished
  // report on disk and a screen that said 「暂无交付物。」
  specialist_deliverable_not_accepted:
    '交付物已经写好，但没有通过交付契约的检查。'
    + '文件没有被删除，仍在本次运行的工作区里。',
  specialist_receipt_digest_mismatch:
    '写下交付回执之后文件又被改动过。'
    + '文件仍在工作区里，可以自行取用。',
  specialist_job_timeout:
    '专科引擎运行超过了部署设定的单次时限，已被停止。已经写出的文件保留在工作区里；'
    + '重新发起（范围较大的请求可以缩小范围）也许就能完成。',
  specialist_job_canceled:
    '专科引擎任务已取消。已经写出的文件保留在工作区里。',
  meta_agent_job_timeout:
    '荟萃分析引擎运行超过了部署设定的单次时限，已被停止。已经完成的步骤和写出的文件都保留着，'
    + '用同样的请求再发起一次会从上次完成的步骤接着做。',
  mr_analysis_timeout:
    '孟德尔随机化分析运行超过了部署设定的单次时限，已被停止。已经写出的文件保留在工作区里；'
    + '重新发起（例如换成更少的暴露或结局）也许就能完成。',
  specialist_required_output_missing:
    '这项能力约定必须产出的文件里，有一个没有写出来，因此这份成果不完整、没有通过质量门。'
    + '已经写好的部分仍在工作区里。',
  specialist_required_output_stale:
    '必须产出的文件是上一次运行留下的旧文件，不是这次的成果，因此不能作为这次的交付物。'
    + '请让运行用这次的工作重新生成它。',
  specialist_required_skill_missing:
    '这次运行没有加载本项能力约定必须使用的方法说明，因此无法确认结论是按该方法做出来的。'
    + '这不是对结论对错的判断，重新发起一次即可。',
  specialist_contract_unavailable:
    '这次运行所依据的能力契约在服务端已经更新或不再提供，无法据此核验产出。请重新发起。',
  specialist_citation_invalid:
    '报告里有读者打不开的引用地址（需要登录、或指向内部地址），这些引用无法作为可核对的证据。'
    + '成果仍在，换成公开可访问的出处即可。',
  specialist_citation_integrity_failed:
    '报告里的引文与它标注的来源对不上，引用链没有通过核验。成果仍在，逐条订正引文或改标出处即可。',
  specialist_cited_source_unrecorded:
    '报告引用了没有登记在证据快照（evidence-snapshot.json）里的来源，证据链缺了一环。'
    + '把该来源补登为已检索，或去掉依赖它的那句结论即可。',
  specialist_evidence_snapshot_missing:
    '这份成果缺少证据快照 evidence-snapshot.json —— 报告所引每一条来源的冻结记录，因此证据链无法核验。其余文件都已写好。',
  specialist_evidence_snapshot_invalid: '证据快照 evidence-snapshot.json 不是合法的来源记录，证据链无法核验。',
  specialist_evidence_snapshot_empty: '证据快照 evidence-snapshot.json 里没有登记任何来源地址，证据链无法核验。',
  specialist_evidence_traceability_failed:
    '成果的证据链有对不上的地方：引用、检索记录与来源清单之间不一致，因此没有通过质量门。'
    + '报告和其余文件都在工作区里，按退回意见逐条订正即可，不需要重做。',
  specialist_evidence_provenance_failed:
    '来源清单里列出的文件，没有任何检索工具在这次运行中报告保存过，因此这些来源的出处无法证实。'
    + '只列检索工具在本次运行中实际返回的来源路径即可。',
  specialist_evidence_integrity_failed:
    '保存下来的原始来源与检索时写下的内容已经不一致，从中摘出的引文不能算作原文。'
    + '不要改动、截断或重排已保存的来源；确需更新时重新检索一次。',
  specialist_delegated_evidence_read:
    '这份成果里有一部分证据是分工子任务读取的，主运行没有亲自读过原文。'
    + '成果可以正常查看。',
  specialist_evidence_repair_failed:
    '按退回意见做的修复没能完成，成果保持未通过状态。已经写好的文件仍在工作区里，可以自行取用或重新发起。',
  specialist_evidence_repair_snapshot_failed:
    '进入修复前没能把已完成的成果备份到工作区之外，为免改坏原件，这次没有开始修复。文件仍在工作区里。',
  specialist_question_coverage_missing:
    '题面逐问核对台账（question-coverage.json）没有写，因此无法证明每一问都答到了。'
    + '其余成果都已写好，补上这份台账即可交付。',
  specialist_question_coverage_invalid: '题面逐问核对台账的格式无效，无法据此核对每一问是否答到。其余成果都已写好。',
  specialist_question_coverage_unsupported: '题面逐问核对台账里的条目指向了不存在的报告位置或论据，核对不成立。',
  specialist_question_coverage_gap_overstated: '题面逐问核对台账把报告其实已经答到的问题登记成了缺口。',
  specialist_question_coverage_understated: '题面里有问题在逐问核对台账中没有任何条目，等于没有交代它。',
  specialist_screening_ledger_mismatch:
    '检索筛选流程里的数字与最终纳入的来源对不上（或参考文献条目数与正文引用不一致），这份台账不能自证。',
  practical_emergency_trigger_conditioned_on_medication_response:
    '临床实践要点把“就医／急救”的触发条件写成了取决于用药后的反应，这在安全上不成立：就医指征必须是无条件的。'
    + '这是必须改的一处，其余成果都在。',
  regulatory_article_without_official_source:
    '报告以条款级方式引用了法规，却没有给出官方出处，不能这样发布。补上官方文件的出处，或把表述降为概述即可。',
  'declared-appraisal-must-execute':
    '报告声明做了证据分级，但 GRADE 等级与降级理由不自洽，等于分级没有真正执行。补齐或订正分级理由即可。',

  // ——— Refusals a person meets before anything runs ———
  usage_budget_exceeded: '这次请求会超出账户设定的用量上限，因此没有开始，也没有产生费用。可在“设置 → 用量”查看已用与上限。',
  runtime_reserved_for_autopilot:
    '这个项目的运行环境正在执行你设定的定时任务，暂时不接受提问。'
    + '等这次执行结束后即可继续，或在“定时任务”里先停止这次执行。',
  runtime_busy: '这个项目的运行时正被另一次任务占用，稍后会自动重试。',
  runtime_cleanup_required: '上一次任务的运行环境尚未关闭，清理完成后可继续研究。',
  runtime_limit_exceeded: '你同时进行的研究已达上限，这次没有开始。先结束一个再试。',
  runtime_capacity_full: '所有研究环境都在使用中，这次没有开始。空出来之后再试，或先结束一个正在进行的研究。',
  plugin_apply_in_progress: '正在为这个项目准备运行环境，通常半分钟内完成。完成后再试一次即可。',
  agent_run_active: '这个研究会话已经有一次运行在进行中。等它结束，或先取消它，再发起新的。',
  agent_run_limit_reached: '这个项目同时进行的研究运行已达上限。等其中一次结束后再发起。',
  project_limit_reached: '这个账户的项目数已达上限。每个项目都有独立的存储空间和研究运行时，上限用来保证服务器资源够用。可以先导出并删除不再需要的项目，再新建。',
  default_project_protected: '默认项目不能归档或删除。可以改名，或把不再需要的内容移到别的项目。',

  // ——— Knowledge-base intake: what a source card and an upload refusal say ———
  // The document reader's refusals reach a researcher on the source card, and
  // three of them (413, 415, 422) are final on the first answer, so each says
  // what to do instead of only that it failed.
  source_format_unsupported:
    '这种文件格式还读不出文字。能读出文字的有 PDF、Word、PPT、Excel、图片（jpg、png、bmp、gif、webp、tif），以及文本、代码和数据类文件（txt、md、csv、json 等）；EPUB、MOBI、HTML、RTF 和旧版 Excel 由知识引擎读取。',
  // A document kept as an original with no text: stored, listed and opened like
  // any other, and searched by nothing. Each says what was kept and what to do
  // when the content is wanted; none of them is a failure.
  source_original_media: '音频和视频只保存原件：录音和视频还不能转成文字，所以搜不到里面的内容。原件可以照常打开和下载；需要引用内容时，可以另外上传讲稿或逐字稿。',
  source_original_unread: '这种格式的文件只保存了原件：现在还读不出里面的文字，所以搜不到它的内容。原件可以照常打开和下载。',
  source_original_engine_failed: '这份文件只保存了原件：这一次没能读出里面的文字，所以暂时搜不到它的内容。原件可以照常打开和下载，稍后可以重新读取。',
  source_original_no_text: '这份文件里没有读到文字，只保存了原件。原件可以照常打开和下载；若是扫描件，请上传带文字层的版本（先做文字识别的 PDF 或 Word），或把需要的内容粘贴进对话。',
  source_parser_payload_too_large: '文件超过文字识别 100 MB 的上限，拆分后再上传即可。',
  source_parser_input_too_large: '文件超过可解析的大小上限，拆分后再上传即可。',
  source_parser_auth_failed: '文字识别服务没有接受本平台的密钥，需要管理员检查；纯文本和 Office 文件不受影响，PDF 由平台自行读出文字层。',
  source_parser_document_unreadable: '读不出这份文件里的文字：文件可能已加密、已损坏，或者文字层无法使用（扫描件请上传清晰的图片版）。',
  source_parser_quota_exhausted: '文字识别服务的可用额度已经用完，需要管理员补充额度后再重新分析。',
  source_parser_rate_limited: '文字识别这会儿请求太多，稍后再重新分析。',
  source_parser_unavailable: '文档解析暂时连不上，稍后再重新分析。',
  source_parser_timeout: '文档解析超时了。文件很大时可以拆分后再上传。',
  source_parser_upstream_error: '文字识别这次没有给出结果，稍后再重新分析。',
  source_parser_unconfigured: '这个部署还没有配置文字识别：PDF 只能读出文字层，图片和扫描件暂时读不出文字。',
  source_parser_budget_exceeded: '这个账户的用量已到上限，这份文件这次没有做文字识别；额度恢复后重新分析即可。',
  source_parser_spend_unrecordable: '用量这会儿记不了账，这份文件这次没有做文字识别，稍后再重新分析。',
  source_parser_rejected: '文档解析服务拒绝了这份文件；请确认文件完整、扩展名与内容一致后重新上传。',
  source_parser_response_invalid: '文档解析服务返回的结果无法使用，稍后再重新分析。',
  source_parser_response_too_large: '这份文件解析出的正文超过了可保存的上限，拆分后再上传即可。',
  source_changed: '文件在登记之后被改动过；刷新知识库后再分析。',
  source_link_invalid: '这不是一个可以读取的网址。请粘贴以 http 或 https 开头的完整地址。',
  source_link_private: '这个地址指向内网或不对外公开的主机，不能读取。',
  source_link_blocked: '这个网站的 robots.txt 不允许读取这个页面，没有添加。可以把页面另存为文件后上传。',
  source_link_login_required: '这个页面需要登录才能查看，EviMed 不会替你登录网站。可以把页面另存为文件后上传。',
  source_link_not_found: '网站说这个页面不存在，请检查网址。',
  source_link_unreadable: '读不出这个页面的正文：它可能完全由脚本绘制，或不是网页、PDF、Word 这类文档。可以把内容另存为文件后上传。',
  source_link_too_large: '这个页面太大，没有读取。',
  source_link_unavailable: '这个部署没有开启网页读取，暂时不能添加网页链接。',
  source_link_busy: '同时读取的网页太多了，稍后再试。',
  source_link_unreachable: '这个网页暂时打不开，稍后再试。',
  source_link_failed: '这个网页这次没有读取成功，稍后再试。',
  source_link_required: '这份资料不是保存下来的网页，没有可以重新读取的网址。',
  source_note_invalid: '笔记需要一个不超过 120 个字的标题，正文必须是文字。',
  source_note_required: '这份资料不是笔记，不能在这里编辑。',
  // The compiled pages (知识页): what the reader and the status say when a save or a round does not go through. A round that
  // fails keeps every page it already had, so each says what is still true as well as what did not happen.
  knowledge_page_changed: '这页在你打开之后又被重新整理过，请重新打开再修改，以免盖掉新的内容。',
  knowledge_page_not_editable: '这个文件由系统生成，不能手动修改。',
  knowledge_page_empty: '页面内容不能为空。',
  knowledge_page_not_found: '没有找到这个知识页。',
  knowledge_pages_disabled: '这个部署没有开启知识页整理。',
  knowledge_task_expired: '这一轮整理超时了，已有的页面没有变；可以再点一次“重新整理”。',
  knowledge_compile_failed: '这一轮整理没有完成，已有的页面没有变；可以稍后再点“重新整理”。',
  knowledge_compile_cancelled: '这一轮整理被取消了，已有的页面没有变。',
  knowledge_compile_misplaced: '这一轮整理把图谱写到了错误的位置，已清理，图谱保持上一轮的样子；可以再点一次“重新整理”。',
  openlist_storage_missing: '这个账户还没有接入网盘，无法从网盘导入。可以先直接上传文件。',
  openlist_credential_rejected: '网盘服务没有接受这个部署的凭据，暂时无法浏览网盘。请联系管理员。',
  openlist_permission_denied: '网盘不允许这个账户访问它的目录，暂时无法浏览网盘。请联系管理员。',
  knowledge_storage_project: '个人资料只是存放资料的地方，不整理成知识页；知识页在项目里整理。',
  source_revision_conflict: '这份资料刚刚有了新的内容。刷新知识库后再试。',
  library_unavailable: '个人资料库暂时不可用，稍后再试。',
  library_payload_invalid: '资料库请求的内容不完整，刷新页面后再试。',
  library_source_invalid: '没有找到这份资料，刷新知识库后再试。',
  library_item_not_found: '这份资料不在个人资料库里。',
  library_full: '个人资料库已满。先移出不再需要的资料，再加入新的。',
  library_source_removed: '这份资料在各个项目里都已删除，它的资料理解结果也随之删除，没有可以发布到记忆胶囊的内容；资料库里的正文副本仍然可以阅读和检索。',
  library_understanding_missing: '这份资料还没有资料理解结果。分析深度为“结构化”或“深度”的资料理解完成后，才能发布到记忆胶囊。',
  library_capsule_unavailable: '账户的主要胶囊是别人分享来的，资料只会写进你自己的胶囊。先把自己的胶囊设为主要胶囊，再发布。',
  library_publish_busy: '资料库正有一次发布到记忆胶囊的操作在进行，等它完成后再试。',
  library_projects_invalid: '适用项目的选择不完整：选“所有项目”，或勾选具体的项目，刷新页面后再试。',
  library_project_invalid: '这个项目不能用来放资料：它可能已删除、已归档，或是循证 GEO、虚拟临床研究这类专门的项目。换一个普通项目再试。',
  capsule_export_empty: '还没有可以分享的内容：学到做法，或在对话里说明你的工作方式之后，就可以分享了。',
  capsule_recipient_unknown: '要分享给的账号不在这个平台上，请核对账号名。',
  capsule_password_required: '这个胶囊需要发送者设定的口令才能打开。',
  capsule_password_busy: '口令解密这会儿在排队：你已有一次在进行，或等待的人太多。几秒后再试一次即可。',
  capsule_password_params_unsupported: '这个胶囊的口令加密方式不是本平台写出的，没有尝试打开。请让发送者在本平台重新导出一份。',
  capsule_snapshots_limit: '你有效的分享快照太多了。先在“分享与导入”里撤回不再需要的，再新建。',
  // Sharing inside the platform (`capsuleTransferService.mjs`, `capsuleShareLinks.mjs`): text only, the author's own
  // pack, and what the recipient hears when a share can no longer be used.
  capsule_share_not_enabled: '这个部署没有开放胶囊分享。',
  capsule_share_not_text_only: '这个胶囊里含有文字以外的内容，平台不接收：用户之间只分享纯文字的方法，不分享脚本、附件或工具。',
  capsule_share_not_own: '只能分享你自己的胶囊；收到的胶囊不能再转发。',
  capsule_share_not_found: '这个分享不存在，或已经不能用了。',
  capsule_share_link_expired: '这个分享链接已过期，请向分享的人要一个新的。',
  capsule_share_link_revoked: '这个分享链接已被分享的人撤回。',
  capsule_share_link_exhausted: '这个分享链接的使用次数已用完，请向分享的人要一个新的。',
  capsule_share_delivery_closed: '这份分享已经处理过，或已被撤回。',
  capsule_share_links_limit: '有效的分享链接太多了，先撤回不用的再新建。',
  capsule_share_rate_limited: '今天发出的分享已经够多了，明天再试。',
  capsule_share_request_pending: '上一次发送还在处理，稍后刷新就能看到结果。',
  project_instructions_too_large: '项目说明超过了长度上限，请删减后再保存。',
  evimed_identity_changed: '登录过程中账号发生了变化，请重新登录。',
  capsule_share_operator_required: '只有平台管理员可以下架一位作者的全部分享。',
  capsule_pack_taken_down: '这个胶囊已被下架，不能再启用或试用。',
  evidence_zone_subscription_not_enabled: '证据专区订阅这个部署没有开放。',
  evidence_zone_subscription_not_found: '这个证据专区不存在，或还没有发布。',
  evidence_zone_subscription_limit: '这个项目订阅的证据专区已经够多了，先取消不用的再订阅。',
  evidence_flywheel_not_enabled: '这个部署没有开启证据飞轮的运营指标。',
  method_no_earlier_version: '这个做法没有更早的版本。',
  method_revision_unavailable: '要回到的版本已不存在，刷新后再试。',

  // ——— 记忆：原生引擎 (nativeMemoryStore.mjs, memoryGateway.mjs) ———
  official_promotion_authority_changed: '这一做法的确认依据已变化，暂未启用。',
  runtime_source_identity_changed: '来源对话已变化，暂未清除，请刷新后重试。',
  runtime_source_busy: '研究环境仍在使用或清理中，请稍后重试。',
  runtime_source_inventory_limit: '内容较多，暂时无法确认清除范围。',
  runtime_source_helper_unavailable: '暂时无法清除来源对话，请稍后重试。',
  runtime_source_kernel_mismatch: '当前研究环境版本暂不支持这项清除操作。',
  source_deletion_unavailable: '当前研究环境尚不支持清除来源对话。',
  source_deletion_pending: '来源对话仍在清除，稍后再导出。',
  source_deletion_identity_changed: '来源对话已变化，清除尚未完成。',
  source_deletion_limit: '这段对话的关联内容较多，清除尚未完成。',
  memory_source_cleanup_busy: '记忆正在更新，请稍后重试。',
  memory_context_publication_busy: '项目记忆正在准备，请稍后重试。',
  memory_source_cleanup_unavailable: '记忆清除暂时无法完成，待服务恢复后会继续。',
  memory_summary_rebuild_failed: '记忆维护尚未完成，待服务恢复后会继续。',
  memory_source_body_changed: '这份记忆刚有更新，请刷新后重试。',
  memory_source_deleted: '该版本的来源对话已删除，无法恢复。',
  memory_source_lineage_unverified: '相关记忆的清除尚未完成，暂时无法使用。',
  memory_gateway_source_changed: '相关记忆正在更新，请重试。',
  runtime_ui_response_invalid: '对话暂时无法读取，请稍后重试。',
  memory_engine_unavailable: '记忆服务暂时不可用，稍后再来看；对话照常进行，不受影响。',
  memory_engine_unsupported: '这项操作在当前的记忆方式下不可用。',
  memory_content_refused: '这条含有密钥、证件号、手机号、卡号或邮箱这类信息，没有记下。可以只记住不含这些信息的部分。',
  memory_import_paused: '记忆已暂停，恢复记忆后才能导入。',
  memory_import_rate_limited: '一小时内导入的次数太多了，稍后再试。',
  memory_import_expired: '这份导入清单已经失效，请重新粘贴一次。',
  memory_import_unavailable: '暂时没能读这段文字，稍后再试。',
  memory_engine_invalid: '记忆引擎只能是 legacy 或 native。',
  memory_gateway_disabled: '这个部署没有开放原生记忆。',
  memory_gateway_unauthenticated: '记忆网关不认识这个调用方。',
  memory_gateway_role_refused: '调用方不能自己声明角色。',
  memory_gateway_route_refused: '记忆网关不提供这个接口。',
  memory_gateway_uri_refused: '这个地址不在本人的记忆范围内。',
  memory_scope_denied: '当前身份不能访问这份项目记忆，请从所属项目重新打开。',
  memory_gateway_body_invalid: '记忆请求的内容不完整。',
  memory_gateway_payload_too_large: '记忆请求过大。',
  memory_gateway_rate_limited: '记忆请求过于频繁，请稍后再试。',
  memory_gateway_tool_refused: '记忆服务不提供这个工具。',
  memory_gateway_upstream_unavailable: '记忆服务暂时不可用；对话照常进行。',
  memory_gateway_upstream_invalid: '记忆服务的应答无法读取。',
  memory_gateway_failed: '记忆网关没能应答这次请求。',
  forget_request_input_limit: '这次遗忘请求需要核对的内容过多，请缩小范围后重试。',
  forget_request_judge_invalid: '这次遗忘请求尚未得到有效的核对结果，请稍后重试。',
  forget_request_judge_unavailable: '暂时无法核对这次遗忘请求，请稍后重试。',
  forget_request_messages_unavailable: '暂时无法读取遗忘请求所在的对话，请稍后重试。',
  forget_request_review_invalid: '这次遗忘请求的复核未能完成，请稍后重试。',
  memory_history_archive_invalid: '无法解析这条历史对话的内容。',
  memory_history_archive_unavailable: '暂时无法读取早先的对话，请稍后重试。',
  memory_history_privacy_unavailable: '暂时无法完成早先对话的隐私检查，请稍后重试；尚不能确认遗忘已完成。',
  memory_history_scope_denied: '这条历史对话不在当前可访问的记忆范围内。',
  memory_history_secret_review_unavailable: '对话的隐私检查暂时不可用，请稍后重试。',
  memory_history_source_changed: '早先的对话内容已变化，需要重新确认来源。',
  memory_history_source_invalid: '这条历史对话的来源地址无效。',
  memory_history_source_unproven: '暂时无法确认这条历史对话的来源。',


  // ——— 记忆地图 (memoryMap.mjs) ———
  memory_map_disabled: '这个部署没有开放记忆地图；记忆本身照常可以在记忆页查看。',
  memory_map_invalid: '记忆地图的这次请求不完整，请刷新页面后再试。',
  memory_map_edges_full: '隐藏的关联已经很多了；先把不再需要隐藏的恢复，再隐藏新的。',
  memory_topic_not_found: '这个主题已经不在了，刷新后再看。',
  memory_topic_invalid: '这个主题的修改不完整，请重新操作。',
  memory_topics_unavailable: '主题暂时整理不了；已有的记忆和其他视图不受影响。',

  patient_matching_runtime_image_changed: '运行环境已更新，患者匹配需要适配新版本。',
  patient_matching_release_unavailable: '当前环境未提供选定的患者匹配版本。',
  patient_matching_worker_unavailable: '当前环境无法运行这个版本的患者匹配服务。',
  patient_matching_probe_failed: '患者匹配工具未通过验证。',
  patient_matching_release_invalid: '患者匹配版本与当前环境不兼容或文件校验失败。',
  patient_matching_unavailable: '患者匹配所需的服务暂时不可用。',
  patient_matching_apply_failed: '患者匹配设置未能应用。',

  // ——— Tool-boundary codes that have no family and would otherwise be bare ———
  tool_disabled: '这个部署没有开放这项工具，运行会绕开它继续。',
  unknown_tool: '调用了一个不存在的工具。',
  invalid_input: '这次工具调用的参数不符合要求。',
  engine_execution_context_invalid: '这次计算的执行设置无法确认，尚未启动。',
  upstream_failed: '下游服务这次没能完成。',
  user_feedback_invalid: '请填写反馈内容并选择有效的反馈类型。',
  user_feedback_attachment_invalid: '仅支持 PNG、JPEG、WebP 或 GIF 图片，最多 3 张且每张不超过 4 MB。',
  user_feedback_not_found: '未找到这条反馈记录。',
  user_feedback_forbidden: '没有权限查看或处理这条反馈。',
  user_feedback_rate_limited: '提交反馈过于频繁，请稍后再试。',
})

/**
 * Families of source-tool codes, matched in order.
 *
 * There are 156 evidence-source codes and a table with 156 rows would be a
 * table nobody keeps current — a new code would arrive with no message and show
 * a reader a bare identifier. A family prefix means a new code inherits a
 * sentence that is true of its whole family, and the code itself is still shown
 * beside it for anyone who needs the exact one.
 */
/**
 * Exported so a test can walk it, and so a caller can tell "we have a sentence
 * for this family" from "we have nothing". It was module-private, which meant
 * the registry's coverage could only be measured by re-typing these patterns
 * somewhere else — and the copy is what goes stale.
 * @type {ReadonlyArray<readonly [RegExp, string]>}
 */
export const ERROR_CODE_FAMILIES = Object.freeze([
  [/^patient_matching_/, '患者匹配这次未能完成此操作，请核对输入、来源授权或服务状态后重试。'],
  [/^full_text_/, '这篇文献的全文取不到。报告会把它记为限制，而不是当作读过。'],
  [/^official_page_/, '这个官方页面取不到。报告会把它记为限制。'],
  [/^web_read_/, '这个网页这次读不到。报告会把它记为限制，运行会改用其他来源。'],
  [/^web_render_/, '这个网页需要浏览器打开，云端浏览器这次没能打开它；运行会改用其他来源。'],
  [/^source_parser_/, '文档解析服务这次没能把这份文件转成文字。'],
  [/^source_format_/, '这种文件格式无法转成文字。'],
  // The three ways a record or file retrieval can fail as a whole (`source_outcome.py`):
  // the source refused this reader, the call's one time budget ran out, or the source
  // could not be reached. Each is a limitation the report states and never a finding
  // that the thing does not exist.
  [/^source_access_denied$/, '这个数据源不向当前用户提供这份内容；报告会把它记为限制，不会当作读过。'],
  [/^source_timeout$/, '这个数据源这次没有在时限内给出结果；报告会把它记为限制，稍后可以再试。'],
  [/^source_unavailable$/, '这个数据源这次连不上；报告会把它记为限制，不会当作查不到。'],
  [/^gene_expression_input_over_limit$/, GENE_EXPRESSION_LIMIT_MESSAGE_ZH],
  [/^(?:gene_expression_|public_source_gene_expression_)/, GENE_EXPRESSION_ERROR_MESSAGE_ZH],
  [/^public_source_[a-z0-9_]+_credential_missing$/, '这个数据源还没有配置凭据，相关部分已跳过；可以在「设置 → 数据源」添加后继续。'],
  [/^public_source_/, '公共数据源这次没能给出结果。'],
  [/^pubtator_/, '关系式检索的概念标识或关系类型不对，用 term_normalize 的 annotate 取一次标识再试。'],
  [/^web_search_/, '网页检索这次没能完成。'],
  [/^adapter_/, '专有数据接口这次没能给出结果。'],
  // Added because 64 codes matched no family and no entry, so they rendered as
  // a bare English identifier in a Simplified-Chinese interface. They are
  // tool-boundary codes a run handles internally, which is why they get a
  // family and not 64 sentences: a table that size is the table nobody keeps
  // current, which is the failure the family mechanism exists to prevent.
  [/^geo_probe_/, '生成式检索的可见度探测这次没能完成，报告会把它记为限制。'],
  // 「循证 GEO」's runtime tools, then its routes. The tool family comes first:
  // a run reading the platform's data has a different next step (go on with
  // what it has) from a person whose page action was refused (try again).
  [/^(?:geo_(?:disabled$|no_project$|unconfigured$|plan_file_required$|recovery_exhausted$|recovery_acknowledgment_required$|gateway_|upstream_|response_|request_|read_|write_)|social_posts_)/,
    '循证 GEO 的项目数据这次没能读写；运行会如实记下这一点，用已有的资料继续。'],
  [/^geo_(?!probe_)/, '循证 GEO 这次没能完成这个操作，稍后再试。'],
  // 「虚拟临床研究」, read the same way and for the same reason: a run whose study
  // data could not be read carries on with what it has, and a person whose
  // page action was refused tries again. The engine family is separate — a
  // computation that could not run is not a study that could not be read, and
  // the study's other steps are unaffected (plan §10.5).
  [/^vcr_(?:disabled$|no_study$|gateway_|request_|read_|write_|simulate_)/,
    '虚拟临床研究的研究数据这次没能读写；运行会如实记下这一点，用已有的资料继续。'],
  [/^(?:vcr_engine_|engine_unavailable$)/, '确定性计算引擎这次不可用；这一步暂不可用，研究的其余部分照常。'],
  [/^vcr_/, '虚拟临床研究这次没能完成这个操作，稍后再试。'],
  [/^registry_unavailable$/, '试验登记库这次取不到记录；运行会如实记下，不会编造登记信息。'],
  [/^science_connector_/, '科学数据连接器这次没能给出结果。'],
  [/^mr_input_/, '孟德尔随机化的本地输入需要更正后才能继续。'],
  [/^mr_open_/, 'GWAS Catalog 的公开汇总数据这次没能用于孟德尔随机化；报告会写明缺了什么，或改用其他研究。'],
  [/^pharmacy_reference_/, '药学参考数据这次没能给出结果。'],
  [/^terminology_/, '术语对照文件这次没能用上，改用内置对照表；运行照常。'],
  [/^drug_label_/, '药品说明书库这次没能给出结果；可以改用其他说明书来源继续。'],
  [/^quote_/, '引文核对这次没能完成；这只是一次查找，已写的报告不受影响。'],
  [/^evimed_evidence_/, '专有证据接口这次没能给出结果。'],
  [/^invalid_assessment/, '这次评估请求的格式不符合要求。'],
  // The specific family comes first: matching is in order, and an evidence
  // defect is not an engine failure — telling a reader to retry it would send
  // them to the wrong place.
  [/^specialist_evidence_/, '交付物的证据链有缺口。'],
  [/^(meta|specialist)_/, '专科引擎这次没能完成，稍后重试或缩小范围。'],
  [/^runtime_/, '运行时出现问题，稍后重试。'],
  [/^credits_/, '额度不足或已达上限。'],
  // A parser code this build has no exact sentence for still says what failed
  // and what the card's own button does about it.
  [/^source_parser_/, '文档解析这次没有完成，稍后再重新分析。'],
  [/^kb_search_/, '资料库检索这次没能完成；运行会直接读取知识库里的文件继续。'],
  [/^kb_browse_/, '知识库目录这次没能打开；运行会改用资料库检索或直接读取知识库里的文件继续。'],
  [/^clinical_score_/, '这次临床评分没有算出：输入有缺项、单位不对或超出该评分的适用人群；请按提示补充后再算，其余结论不受影响。'],
  [/^semantics_/, DATA_SEMANTICS_ERROR_MESSAGE_ZH],
  [/^(?:evidence_answer_|ai_react_)/, '这次循证问答未能取得完整结果，可以继续检索原始文献或指南。'],
  [/^frontier_(?:disabled$|search_)/, '前沿动态检索这次没能完成；回答会改用文献、指南和监管来源继续。'],
  // The engine protocol's per-field issues (`VCR_PROTOCOL_ISSUE_CODES`), last so
  // no earlier family can take one of them. Three families, because each is
  // held by a different hand: the request a run or a page built, the inputs
  // named in it, and what the engine sent back.
  [/^(?:scenario_|rule_|endpoint_|design_|job_|study_id_|protocol_version_|kind_|method_version_|method_unknown$|seed_invalid$|replicates_|cpu_limit_|cores_|batch_size_|inputs_missing$)/,
    '这项计算的请求不符合引擎协议，已拒绝；按提示的字段修改后再提交。'],
  [/^(?:input_|patient_input_|snapshot_required$)/,
    '这项计算的输入不符合要求，已拒绝；数据只能通过研究里已授权的数据快照给出。'],
  [/^(?:result_|status_unknown$|conclusion_|not_estimable_rule_|measure|mcse_|interval_|table_invalid$|model_(?:tier|risk)_|manifest_|cpu_seconds_|package_lock_|output_hash_|counts_not_|count_invalid$|ess_above_)/,
    '计算引擎返回的结果没有通过协议校验，这次结果没有采用；可以重新计算。'],
])

/**
 * The sentence this build actually has for a code, or `null` when it has none.
 *
 * Split out of `errorCodeMessage` so a caller can tell "the registry answered"
 * from "the registry fell back" without comparing the answer against the code,
 * which is what every substitute dictionary in the browser had to do. A caller
 * with a better fallback of its own — one that can read the run's own facts —
 * uses this; a caller with nothing better uses `errorCodeMessage`.
 * @param {string} code @returns {string | null}
 */
export function knownErrorCodeMessage(code) {
  const text = String(code ?? '')
  const exact = ERROR_CODE_MESSAGES[/** @type {keyof typeof ERROR_CODE_MESSAGES} */ (text)]
  if (exact) return exact
  for (const [pattern, message] of ERROR_CODE_FAMILIES) {
    if (pattern.test(text)) return message
  }
  return null
}

/**
 * The sentence shown for a code, always.
 *
 * The exact entry wins, then the family, then an honest fallback that says only
 * what is true of every unrecognized code — that the run did not finish and
 * that we do not have an explanation for this one — and carries the raw code
 * inside it.
 *
 * Falling through to the bare code was the old behaviour and it lost twice: the
 * one surface that rendered it showed 「失败原因：runtime_monitor_stalled」 to a
 * Chinese-reading researcher, and the surfaces that refused to show an English
 * identifier substituted a *specific* sentence instead — 「运行未通过核验。」 —
 * which is a false accusation about the researcher's own work whenever the
 * cause was a timer, a cancel or an outage. Neither half of that trade is
 * necessary: a sentence that declines to guess the cause is honest, and keeping
 * the code inside it keeps the one handle support has for finding the run. The
 * fallback deliberately makes no claim about quality, delivery or files.
 * @param {string} code @param {unknown} [detail] the record's `errorDetail`, which only `specialist_analysis_not_run` reads
 * @returns {string}
 */
export function errorCodeMessage(code, detail = null) {
  const text = String(code ?? '')
  if (text === ANALYSIS_NOT_RUN_CODE) return analysisNotRunMessage(detail)
  const known = knownErrorCodeMessage(text)
  if (known) return known
  if (!text) return '这次没有完成，系统没有记下原因。'
  return `这次没有完成，本版本还没有为这个原因准备说明。把这个代号交给管理员即可定位：${text}`
}

/**
 * How an outcome should be read, so a surface can group and act on codes
 * without keeping a table of its own.
 *
 *   delivered  the work shipped and every check that could run, ran clean
 *   qualified  the work shipped with something the reader must check
 *              themselves: a check that did not run, or one that ran and found
 *              something the package cannot self-prove. Named `qualified`
 *              rather than `reserved` or `unverified` because both of those are
 *              already values of other vocabularies in this domain, and this
 *              package's rule is that no two things share a name
 *   gated      a finished package the delivery gate refused; the files exist
 *              and the issues are repairable inside them
 *   stopped    the platform ended the run — a timer, a cancel, a supersede, an
 *              outage. Never a statement about the work
 *   capped     refused before anything started: a spend ceiling, a concurrency
 *              limit, a hold. Nothing was produced and nothing was charged
 *   upstream   the problem was at a source, connector, tool or downstream
 *              service boundary rather than in the package or the platform.
 *              `classifyEvidenceSourceError` draws the finer line inside this
 *              class — whether the run may carry on or must stop
 *   unknown    a code this build does not recognize
 *
 * Six classes and not more, because each one implies a different next action —
 * read it, read it and check the stated part, repair it, resume it, wait or
 * raise the ceiling, try another source — and a class nobody would act on
 * differently is a class that only splits the copy.
 */
export const RUN_OUTCOME_KINDS = Object.freeze([
  'delivered',
  'qualified',
  'gated',
  'stopped',
  'capped',
  'upstream',
  'unknown',
])

/**
 * Codes whose class cannot be read off their prefix. Everything else is derived
 * below, so this table holds only the exceptions — a derived classification
 * that is 90% table is a table.
 * @type {Readonly<Record<string, typeof RUN_OUTCOME_KINDS[number]>>}
 */
const ERROR_CODE_OUTCOMES = Object.freeze({
  // The provider's bad minutes, which ended a turn with nothing to read: the platform's trouble and not a verdict.
  model_empty_reply: 'stopped',
  // The run's dispatch ended before the prompt reached the kernel: the platform stopped it, nothing was produced.
  dispatch_timeout: 'stopped',
  dispatch_interrupted: 'stopped',
  // Background jobs: one that waited too long and was given up, and two that are holding for a runtime.
  product_job_deferrals_exhausted: 'stopped',
  source_ingestion_waiting: 'capped',
  plugin_waiting_for_runtime: 'capped',
  // `specialist_*` and `meta_*` are gate codes by prefix (below), but these
  // three name a downstream service or a subagent that did not answer, which is
  // the same fact as an unreachable source.
  specialist_agent_unavailable: 'upstream',
  specialist_execution_failed: 'upstream',
  meta_agent_execution_failed: 'upstream',
  // Prefixed `runtime_`, but nothing ran: they are holds and ceilings, and the
  // action is to wait or to raise the ceiling, not to retry immediately.
  runtime_reserved_for_autopilot: 'capped',
  runtime_busy: 'capped',
  runtime_cleanup_required: 'capped',
  runtime_limit_exceeded: 'capped',
  runtime_capacity_full: 'capped',
  plugin_apply_in_progress: 'capped',
  agent_run_active: 'capped',
  agent_run_limit_reached: 'capped',
  project_limit_reached: 'capped',
  analysis_input_busy: 'capped',
  analysis_limit_reached: 'capped',
  default_project_protected: 'capped',
  // Memory on the native engine (2026-10-13): what the page or the gateway refused before asking the engine, and the engine not answering.
  official_promotion_authority_changed: 'capped',
  runtime_source_identity_changed: 'capped',
  runtime_source_busy: 'capped',
  runtime_source_inventory_limit: 'capped',
  runtime_source_helper_unavailable: 'upstream',
  runtime_source_kernel_mismatch: 'upstream',
  source_deletion_unavailable: 'upstream',
  source_deletion_pending: 'capped',
  source_deletion_identity_changed: 'capped',
  source_deletion_limit: 'capped',
  memory_source_cleanup_busy: 'capped',
  memory_context_publication_busy: 'capped',
  memory_source_cleanup_unavailable: 'upstream',
  memory_summary_rebuild_failed: 'upstream',
  memory_source_body_changed: 'capped',
  memory_source_deleted: 'capped',
  memory_source_lineage_unverified: 'capped',
  memory_gateway_source_changed: 'capped',
  runtime_ui_response_invalid: 'upstream',
  memory_engine_unavailable: 'upstream',
  memory_engine_unsupported: 'capped',
  memory_content_refused: 'capped',
  memory_import_paused: 'capped',
  memory_import_rate_limited: 'capped',
  memory_import_expired: 'capped',
  memory_import_unavailable: 'upstream',
  memory_engine_invalid: 'capped',
  memory_gateway_disabled: 'capped',
  memory_gateway_unauthenticated: 'capped',
  memory_gateway_role_refused: 'capped',
  memory_gateway_route_refused: 'capped',
  memory_gateway_uri_refused: 'capped',
  memory_scope_denied: 'capped',
  memory_gateway_body_invalid: 'capped',
  memory_gateway_payload_too_large: 'capped',
  memory_gateway_rate_limited: 'capped',
  memory_gateway_tool_refused: 'capped',
  memory_gateway_upstream_unavailable: 'upstream',
  memory_gateway_upstream_invalid: 'upstream',
  memory_gateway_failed: 'upstream',
  forget_request_input_limit: 'capped',
  forget_request_judge_invalid: 'upstream',
  forget_request_judge_unavailable: 'upstream',
  forget_request_messages_unavailable: 'upstream',
  forget_request_review_invalid: 'upstream',
  memory_history_archive_invalid: 'upstream',
  memory_history_archive_unavailable: 'upstream',
  memory_history_privacy_unavailable: 'upstream',
  memory_history_scope_denied: 'capped',
  memory_history_secret_review_unavailable: 'upstream',
  memory_history_source_changed: 'upstream',
  memory_history_source_invalid: 'upstream',
  memory_history_source_unproven: 'upstream',

  // The memory map (2026-10-12): a request it refused before reading anything, and the topics a model could not make.
  memory_map_disabled: 'capped',
  memory_map_invalid: 'capped',
  memory_map_edges_full: 'capped',
  memory_topic_not_found: 'capped',
  memory_topic_invalid: 'capped',
  memory_topics_unavailable: 'upstream',
  usage_budget_exceeded: 'capped',
  paper_gold_administrative_deferred: 'capped',
  runtime_spend_limit_reached: 'capped',
  // The gate's own named defects, which carry no recognizable prefix.
  'declared-appraisal-must-execute': 'gated',
  practical_emergency_trigger_conditioned_on_medication_response: 'gated',
  regulatory_article_without_official_source: 'gated',
  // Socket tool codes that are neither a gate refusal nor a platform stop.
  budget_exhausted: 'capped',
  attempt_limit_reached: 'capped',
  capsule_unavailable: 'upstream',
  review_unavailable: 'upstream',
  subagent_failed: 'upstream',
  illegal_state_transition: 'stopped',
  // Prefixed like a ceiling, but nothing was refused: the run went ahead and
  // the usage is recorded late. Calling it `capped` would tell a reader to wait
  // for a window that is not holding anything.
  usage_metering_unavailable: 'upstream',
  // The 灵豆 routes' own refusals are about the module, never about a run: one
  // says the deployment has no credits billing, the other that the question was
  // malformed. Neither is a ceiling — the ceiling is `credits_exhausted`.
  evimed_credits_not_enabled: 'upstream',
  evimed_credits_request_invalid: 'upstream',
  evimed_credits_unreachable: 'upstream',
  simulated_wallet_not_enabled: 'upstream',
  simulated_wallet_request_invalid: 'upstream',
  credit_grant_forbidden: 'upstream',
  credit_grant_invalid: 'upstream',
  credit_grant_conflict: 'upstream',
  credit_grant_account_not_found: 'upstream',
  credit_statement_not_found: 'upstream',
  // A refusal of one operation on the publisher account, and a name it keeps for itself: about the
  // account, never a verdict on work. The upkeep that waits for an allowance is a ceiling.
  platform_account_protected: 'upstream',
  platform_account_reserved: 'upstream',
  // The public evidence pages are off in this deployment: about the module, never a verdict on work.
  evidence_public_not_enabled: 'upstream',
  evidence_feed_cursor_invalid: 'upstream',
  evidence_feed_query_invalid: 'upstream',
  // The pages and the read-only API: a missing or withdrawn page is about the page; a rate limit frees by itself.
  evidence_public_not_found: 'upstream',
  evidence_public_card_withdrawn: 'upstream',
  evidence_public_rate_limited: 'capped',
  evidence_public_query_invalid: 'upstream',
})

/**
 * The outcome class of a code. Total by construction: an unrecognized code is
 * `unknown`, never a guess, because `sanitizeErrorCode` admits any well-formed
 * identifier and the run monitor forwards whatever code the runtime controller
 * raised — so the vocabulary is open however carefully this file is maintained.
 *
 * `delivered` and `qualified` are never returned here: a run that shipped
 * carries no error code at all (on the degraded path the gate clears
 * `errorCode` and marks `verification` instead), so those two classes can only
 * be reached from the run record. See `runOutcomeKind`.
 * @param {string} code @returns {typeof RUN_OUTCOME_KINDS[number]}
 */
export function errorCodeOutcome(code) {
  const text = String(code ?? '')
  if (!text) return 'unknown'
  const explicit = ERROR_CODE_OUTCOMES[text]
  if (explicit) return explicit
  // The two source sets first: they are enumerated, and a `specialist_worker_*`
  // or `meta_agent_*` code inside them is a source problem, not a gate verdict.
  if (recoverableEvidenceSourceErrorCodes.has(text) || terminalEvidenceSourceErrorCodes.has(text)) return 'upstream'
  if (repairableEvidencePackageErrorCodes.has(text)) return 'gated'
  if (ANALYSIS_ERROR_CODES.includes(text)) return 'upstream'
  // A parse that failed or a format that was refused happened at the source
  // boundary; nothing about it is a verdict on anyone's work.
  if (sourceIntakeErrorCodes.includes(text)) return 'upstream'
  // The library's refusals are about the library, never about a run: a full
  // library and a publication already running are ceilings, and everything
  // else names a document that is not there to act on.
  if (text === 'library_full' || text === 'library_publish_busy') return 'capped'
  if (libraryErrorCodes.includes(text)) return 'upstream'
  // Sharing a capsule refuses for what the pack holds or who it is for —
  // nothing to share yet, an account that is not here, a missing password —
  // never as a verdict on a run.
  if (capsuleTransferErrorCodes.includes(text)) return 'upstream'
  // Sharing memory inside the platform refuses one share, link or subscription, never a run.
  if (CAPSULE_SHARE_ERROR_CODES.includes(text)) return 'upstream'
  // The flywheel's figures refuse about the module, never about a run.
  if (EVIDENCE_FLYWHEEL_ERROR_CODES.includes(text)) return 'upstream'
  // Optional extension refusals affect that operation, not research delivery.
  if (Object.hasOwn(EVOLUTION_ERROR_MESSAGES, text)) return 'upstream'
  if (Object.hasOwn(EVIMED_SEARCH_MESSAGES, text)) return 'upstream'
  if (Object.hasOwn(EVIMED_ACCOUNT_MESSAGES, text)) return 'upstream'
  // An evidence card's refusals are about one write to one zone, never a verdict on a run.
  if (Object.hasOwn(EVIDENCE_CARD_ERROR_MESSAGES_ZH, text)) return 'upstream'
  if (Object.hasOwn(EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH, text)) return 'upstream'
  // A topic zone's refusals are about one read or write of one zone, never a verdict on a run.
  if (Object.hasOwn(EVIDENCE_ZONE_ERROR_MESSAGES_ZH, text)) return 'upstream'
  // Keeping a card current refuses one operation on one card (a challenge, a switch), never a run.
  if (Object.hasOwn(EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH, text)) return 'upstream'
  // The research-database connector refuses one listing, one credential or one import, never a run.
  if (Object.hasOwn(RESEARCH_DB_ERROR_MESSAGES_ZH, text)) return 'upstream'
  if (EXTENSION_ERROR_CODES.includes(text)) return 'upstream'
  if (text === 'managed_browser_busy') return 'capped'
  if (MANAGED_BROWSER_ERROR_CODES.includes(text)) return 'upstream'
  // 循证 GEO's page refusals are about the module and what it holds — a
  // project, a round, an order that is not there to act on, a worker not yet
  // composed — never a verdict on a run.
  if (Object.hasOwn(DOCUMENT_EXPORT_ERROR_MESSAGES, text)) return 'upstream'
  if (Object.hasOwn(SOURCE_CHANGE_ERROR_MESSAGES, text)) return 'upstream'
  if (GEO_ROUTE_ERROR_CODES.includes(text)) return 'upstream'
  // The media marketplace is a downstream service: what it refused, or did not answer, is at its boundary, never a verdict on a run.
  if (GEO_MEDIA_MARKET_ERROR_CODES.includes(text)) return 'upstream'
  if (VCR_ROUTE_ERROR_CODES.includes(text) || VCR_GATEWAY_ERROR_CODES.includes(text)) return 'upstream'
  // The rest of the module's codes and the protocol's per-field issues are about
  // the module, the engine channel or the shape of a computation's request —
  // never a verdict on a run.
  if (VCR_WRITE_ISSUE_CODES.includes(text) || VCR_MODULE_ERROR_CODES.includes(text) || VCR_PROTOCOL_ISSUE_CODES.includes(text)
    || VCR_ENGINE_ISSUE_CODES.includes(text)) return 'upstream'
  if (CREDIT_ERROR_CODES.includes(text) || /^credits_/.test(text) || /^usage_/.test(text)) return 'capped'
  if (/^(specialist|meta)_/.test(text)) return 'gated'
  if (/^runtime_/.test(text)) return 'stopped'
  if (text === 'superseded_by_dispatch') return 'stopped'
  if (SOCKET_TOOL_ERROR_CODES.includes(text)) return 'gated'
  // The deployment's own configuration, as `/api/ready` reports it: it describes the platform, never a run.
  if (Object.hasOwn(READINESS_ERROR_MESSAGES_ZH, text)) return 'upstream'
  return 'unknown'
}

/** The code of a run whose analysis engine's own record says it did not run or did not finish (UX-4). */
export const ANALYSIS_NOT_RUN_CODE = 'specialist_analysis_not_run'

/**
 * Why an analysis did not run, by the engine's own terminal word (a closed map: the engine names the reason, the platform
 * says it in the researcher's language). An unknown word says only that it did not start or stopped.
 * @type {Readonly<Record<string, string>>}
 */
export const ANALYSIS_NOT_RUN_REASONS_ZH = Object.freeze({
  not_started_missing_input: '没有拿到需要的输入文件',
  failed_at_source_resolution: '没能读到所需的公开数据',
  incomplete_running: '任务结束时计算仍在运行',
  incomplete_queued: '任务结束时计算仍在排队',
  incomplete_pending: '任务结束时计算仍在等待',
  incomplete_processing: '任务结束时计算仍在处理',
  incomplete_in_progress: '任务结束时计算仍在进行',
  incomplete_submitted: '计算已提交，未收到最终结果',
  incomplete_waiting: '计算还在等待所需条件',
  timeout: '计算已超时',
  timed_out: '计算已超时',
  canceled: '计算已取消',
  cancelled: '计算已取消',
  engine_not_started: '计算没有启动',
  not_computed: '未完成计算',
  no_execution: '没有执行记录',
  no_results_written: '没有写出结果文件',
  execution_failed: '执行计算时出错',
})

/**
 * The sentence for a run whose analysis did not run (UX-4): what happened, and that what was written is still there.
 * @param {unknown} detail the engine's terminal word, from the record's `errorDetail`
 * @returns {string}
 */
export function analysisNotRunMessage(detail) {
  const reason = ANALYSIS_NOT_RUN_REASONS_ZH[String(detail ?? '')] ?? '分析没有开始或中途停止'
  return `这次没有完成分析：${reason}。已写出的文件仍在对话里。`
}

/**
 * The one status word a run is read by on every surface that names it — the sidebar, the inbox (UX-5). The same record gives
 * the same word wherever it is drawn: a run that did not deliver (including one whose analysis did not run) is 未完成; one that
 * delivered with something to check — a verification mark, a degraded phase, claims still pending — is 待核对; the rest are 已完成.
 * A run still working is 进行中, a cancelled one 已停止. The words are the existing state vocabulary; none is new.
 * @param {{ status?: string | null, errorCode?: string | null, verification?: string | null, phase?: string | null, research?: { completion?: string } | null, claimSummary?: { total?: number, unverified?: number } | null }} run
 * @param {number | null} [pending] claims or findings the caller counts as still to check, when it knows more than the record
 * @returns {{ key: 'running' | 'canceled' | 'failed' | 'review' | 'done', label: '进行中' | '已停止' | '未完成' | '待核对' | '已完成' | '部分完成' }}
 */
export function runStatusWord(run, pending = null) {
  const status = String(run?.status ?? '')
  if (status === 'running') return { key: 'running', label: '进行中' }
  if (status === 'canceled') return { key: 'canceled', label: '已停止' }
  const kind = runOutcomeKind({ status, errorCode: run?.errorCode ?? null, verification: run?.verification ?? null })
  if (status === 'failed' || (kind !== 'delivered' && kind !== 'qualified')) return { key: 'failed', label: '未完成' }
  if (run?.research?.completion === 'none') return { key: 'failed', label: '未完成' }
  if (run?.research?.completion === 'partial') return { key: 'review', label: '部分完成' }
  const claims = run?.claimSummary
  const owed = pending ?? (claims && Number(claims.total) > 0 && Number.isFinite(Number(claims.unverified)) ? Math.max(0, Math.trunc(Number(claims.unverified))) : 0)
  return run?.phase === 'degraded' || run?.verification != null || owed > 0
    ? { key: 'review', label: '待核对' }
    : { key: 'done', label: '已完成' }
}

/**
 * The outcome class of a finished run, which is the code's class except in the
 * one case a code cannot express: a run that shipped its package and could not
 * fully prove it. That run succeeds with `errorCode: null` and a `verification`
 * of `unverified` or `unchecked`, and reporting it as a plain success is what
 * let 「已交付，但未完成核验」 and 「暂无交付物。」 sit six lines apart in the
 * same card.
 *
 * Total for any shape, including a record from an older ledger that predates a
 * field: an unrecognized status with no code is `unknown`, never `delivered`.
 * @param {{ status?: string | null, errorCode?: string | null, verification?: string | null }} run
 * @returns {typeof RUN_OUTCOME_KINDS[number]}
 */
export function runOutcomeKind(run) {
  const status = String(run?.status ?? '')
  const code = run?.errorCode == null ? '' : String(run.errorCode)
  if (code) return errorCodeOutcome(code)
  if (status === 'succeeded') {
    const verification = String(run?.verification ?? '')
    return verification === 'unverified' || verification === 'unchecked' ? 'qualified' : 'delivered'
  }
  if (status === 'canceled') return 'stopped'
  return 'unknown'
}

/**
 * Who each code's sentence is written for (R19, plan §3 S4).
 *
 * Hidden knowledge: a sentence is true for one reader and a stranger's for the next. 「这项能力约定必须产出的文件里，有一个
 * 没有写出来，因此这份成果不完整、没有通过质量门」 is what the run that wrote it is told (it repairs in place) and what the
 * person who started it reads on that run's card. On the card of a tool — which every account sees and nobody can change —
 * it was a stranger's sentence about somebody else's run, stamped on the tool as 「受限」. The registry said what every
 * code means and not whom it is for, so each page that drew one decided by hand, and one decided wrong.
 *
 *   run       about a run's own work or one of its tools: the gate's verdicts and repairs, a source or a tool that did not
 *             answer, a platform stop. Read where that run is the subject — its card, its notices, the model repairing it.
 *   person    what happened to the reader's own action or object, and what they can do: a refusal, a ceiling, a link that
 *             expired, a file that could not be read. Written to be said on whichever page they acted on.
 *   operator  about the deployment: its configuration, its wiring and the platform's own programmes. The operations view.
 *
 * A surface that lists things for everyone — a card, an inventory row, a drawer — reads `person` only
 * (`personErrorCodeMessage`), and says nothing where the code is not. Total by construction, like `errorCodeOutcome`: a
 * code no rule claims is `null`, never a guess, and a test holds `ALL_ERROR_CODES` to have none — a code added without a
 * home fails there instead of reaching a page as somebody's sentence.
 */
export const ERROR_CODE_AUDIENCES = Object.freeze(['run', 'person', 'operator'])

/**
 * The audience of every code in `ALL_ERROR_CODES`, built once from the groups that list them. First claim wins, so the
 * narrow exceptions come before the groups they cut out of.
 * @type {ReadonlyMap<string, typeof ERROR_CODE_AUDIENCES[number]>}
 */
const ERROR_CODE_AUDIENCE_TABLE = (() => {
  /** @type {Map<string, typeof ERROR_CODE_AUDIENCES[number]>} */
  const table = new Map()
  /** @param {typeof ERROR_CODE_AUDIENCES[number]} audience @param {Iterable<string>} codes */
  const claim = (audience, codes) => { for (const code of codes) if (!table.has(code)) table.set(code, audience) }
  const keys = (/** @type {object} */ record) => Object.keys(record)
  const memoryGateway = CONTROL_PLANE_ERROR_CODES.filter((code) => code.startsWith('memory_gateway_'))

  // The deployment's own wiring: a run that stops on one of these says nothing about anyone's work, and nobody who reads
  // it can mend it. Cut out of the runtime group they sit in.
  claim('operator', [
    'runtime_wire_protocol_mismatch', 'runtime_seam_missing', 'runtime_sandbox_unavailable', 'runtime_preset_unavailable',
    'runtime_bundle_version_mismatch', 'runtime_domain_version_mismatch',
    // Usage is recorded late: nothing was refused and there is nothing for the reader to do.
    'usage_metering_unavailable', 'illegal_state_transition',
    // The publisher account's own protections (「EviMed 证据中心」 cannot sign in).
    'platform_account_protected', 'platform_account_reserved',
  ])
  // A ceiling the reader can raise or wait out: shown to them, on the run it stopped.
  claim('person', ['runtime_spend_limit_reached'])
  claim('operator', [...keys(READINESS_ERROR_MESSAGES_ZH), ...keys(EVOLUTION_ERROR_MESSAGES),
    // The connector's credential keys are the deployment's: the person cannot mend a keyring.
    'research_db_keyring_unavailable', 'research_db_keyring_incomplete'])
  claim('run', [
    ...RUNTIME_ERROR_CODES, ...RUN_VERDICT_ERROR_CODES, ...SOCKET_TOOL_ERROR_CODES,
    ...repairableEvidencePackageErrorCodes, ...recoverableEvidenceSourceErrorCodes, ...terminalEvidenceSourceErrorCodes,
    ...VCR_GATEWAY_ERROR_CODES, ...VCR_WRITE_ISSUE_CODES, ...VCR_PROTOCOL_ISSUE_CODES, ...VCR_ENGINE_ISSUE_CODES,
    ...MANAGED_BROWSER_ERROR_CODES, ...memoryGateway,
  ])
  claim('person', [
    ...keys(EVIMED_SEARCH_MESSAGES), ...keys(EVIMED_ACCOUNT_MESSAGES),
    ...CREDIT_ERROR_CODES, ...ANALYSIS_ERROR_CODES, ...sourceIntakeErrorCodes,
    ...libraryErrorCodes, ...capsuleTransferErrorCodes, ...CAPSULE_SHARE_ERROR_CODES, ...EXTENSION_ERROR_CODES,
    ...GEO_ROUTE_ERROR_CODES, ...GEO_MEDIA_MARKET_ERROR_CODES, ...VCR_ROUTE_ERROR_CODES, ...VCR_MODULE_ERROR_CODES,
    ...EVIMED_CREDITS_ROUTE_ERROR_CODES, ...EVIDENCE_PUBLIC_ERROR_CODES, ...EVIDENCE_FLYWHEEL_ERROR_CODES,
    ...keys(DOCUMENT_EXPORT_ERROR_MESSAGES), ...keys(SOURCE_CHANGE_ERROR_MESSAGES), ...keys(EVIDENCE_CARD_ERROR_MESSAGES_ZH),
    ...keys(EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH), ...keys(EVIDENCE_ZONE_ERROR_MESSAGES_ZH), ...keys(EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH), ...keys(RESEARCH_DB_ERROR_MESSAGES_ZH),
    // What the control plane refused on a page or a ceiling the reader meets: the engine and the map of memory, the holds on
    // a project's runtime, the limits of an account (the gateway's and the independent check's own codes are the run's).
    ...CONTROL_PLANE_ERROR_CODES,
  ])
  return table
})()

/**
 * The audience of a code, or `null` for one no rule claims (an open code a runtime forwarded).
 * @param {string} code @returns {typeof ERROR_CODE_AUDIENCES[number] | null}
 */
export function errorCodeAudience(code) {
  return ERROR_CODE_AUDIENCE_TABLE.get(String(code ?? '')) ?? null
}

/**
 * The sentence for a code, only where it is written for the person reading: what a card, an inventory row or a drawer
 * may say. `null` for a run's or an operator's code — and for one nobody has classified — so the caller says nothing, or
 * says its own plain word, never somebody else's sentence.
 * @param {string} code @returns {string | null}
 */
export function personErrorCodeMessage(code) {
  return errorCodeAudience(code) === 'person' ? knownErrorCodeMessage(code) : null
}

/**
 * Why a project's runtime is held back from the person's conversation while one run works in it (the 423
 * `runtime_reserved_for_autopilot`): a scheduled task's execution, a step of a module's programme (虚拟临床研究, 循证 GEO), or
 * the platform's own background job. The code stays one — it is what every client already knows — and the reason rides in its
 * declared detail, so the sentence a person reads says what is actually running.
 */
export const RUNTIME_LOCK_REASONS = Object.freeze(['scheduled-task', 'module-step', 'platform-task'])

/** The sentence of each reason, in the words of the person who is refused (the first is what the code's own sentence has always said). */
export const RUNTIME_LOCK_MESSAGES_ZH = Object.freeze({
  'scheduled-task': '这个项目的运行环境正在执行你设定的定时任务，暂时不接受提问。等这次执行结束后即可继续，或在“定时任务”里先停止这次执行。',
  'module-step': '这个项目的运行环境正在做研究里的一个步骤，暂时不接受提问。这一步做完后即可继续，也可以在研究页里先取消它。',
  'platform-task': '这个项目的运行环境正被平台的后台任务占用，暂时不接受提问。稍后即可继续。',
})

/**
 * The sentence for a held runtime's reason; an unknown or missing reason reads as the code's own sentence.
 * @param {unknown} reason @returns {string}
 */
export function runtimeLockMessage(reason) {
  const table = /** @type {Record<string, string>} */ (RUNTIME_LOCK_MESSAGES_ZH)
  return typeof reason === 'string' && Object.hasOwn(table, reason) ? table[reason] : table['scheduled-task']
}

/**
 * What a refusal is allowed to tell the client beyond its code and sentence.
 *
 * Declared here, in the domain, because both ends need the same list: the
 * control plane filters an outgoing body against it (`errorDetailShapes` in
 * `apps/server/src/security.mjs`, which must derive its acceptors from this
 * table rather than restate them) and the browser decides whether to look for
 * numbers at all. They were restated, and the copies disagreed: only
 * `usage_budget_exceeded` was declared, so the two codes the deployment
 * actually raises — `credits_daily_limit_reached` and
 * `credits_weekly_limit_reached` — reached the browser with the amount, the
 * ceiling and the reset time computed, filtered out, and thrown away, leaving
 * 「请重试」 as the advice for a ceiling that retrying cannot clear.
 *
 * A value is either `'number'` (finite) or a frozen array of the exact strings
 * allowed. Nothing here may be an open string: this channel's safety is that
 * no caller-supplied text can leave through it.
 * @type {Readonly<Record<string, Readonly<Record<string, 'number' | readonly string[]>>>>}
 */
export const ERROR_DETAIL_FIELDS = Object.freeze({
  memory_scope_denied: Object.freeze({ reason: Object.freeze(['paused', 'trial', 'automated_run', 'clinical_context', 'engine_unavailable', 'memory_off', 'internal_project', 'before_reset', 'source_deleted', 'subagent']) }),
  // Why a project's runtime does not take a question now (`RUNTIME_LOCK_REASONS`): the browser says the sentence of the reason it was
  // given, not the one every holder used to share.
  runtime_reserved_for_autopilot: Object.freeze({
    reason: RUNTIME_LOCK_REASONS,
  }),
  usage_budget_exceeded: Object.freeze({
    window: Object.freeze(['day', 'week', 'run', 'mission']),
    limit: 'number',
    committed: 'number',
    requested: 'number',
    currency: Object.freeze(['CNY']),
  }),
  // `assertSpendWithinLimits` already holds every one of these — the window it
  // refused on, the ceiling, what has been spent, the currency, and how long
  // until it frees up — and passed only `retryAfterSeconds`, which the browser
  // never read because it arrives as a header.
  credits_daily_limit_reached: Object.freeze({
    window: Object.freeze(['day']),
    limit: 'number',
    committed: 'number',
    currency: Object.freeze(['CNY']),
    retryAfterSeconds: 'number',
  }),
  credits_weekly_limit_reached: Object.freeze({
    window: Object.freeze(['week']),
    limit: 'number',
    committed: 'number',
    currency: Object.freeze(['CNY']),
    retryAfterSeconds: 'number',
  }),
})
