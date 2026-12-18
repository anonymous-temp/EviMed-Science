/**
 * `@evimed/domain` — the vocabulary every other package derives from.
 *
 * Hidden knowledge: which facts are shared. Tool names, contract kinds, the
 * workspace layout, the four state vocabularies, the error-code registry and
 * the gate rules were each written down two or three times before this package
 * existed, and each duplicate drifted. Everything here is defined once; the
 * control plane, the socket, the browser and the SKILL.md rewrite script all
 * import it and none of them may restate it (§14 rule 4).
 *
 * Zero dependencies and no `node:` imports, on purpose: it has to load inside a
 * browser bundle and inside a plugin sandbox, and its inputs are content, never
 * paths.
 *
 * Every re-export below is named, and `export *` is banned here by lint. That
 * costs a line per symbol and buys the failure mode back: with a star export,
 * two modules defining the same name resolve to `undefined` at the root rather
 * than to either of them, and every consumer sees a defined-looking import that
 * is nothing. It happened twice during the migration — `CLAIM_TIERS` and
 * a second constant — and the tests that caught it were not the ones that
 * should have. Named re-exports make the same mistake a `SyntaxError: Duplicate
 * export` at load time, which nobody can ship past.
 *
 * @module @evimed/domain
 */

export const DOMAIN_VERSION = '0.1.0'
export { GEO_SIGNAL_KINDS, GEO_SIGNAL_STATES, GEO_SIGNAL_DISPOSITIONS, GEO_SIGNAL_STEPS, GEO_SIGNAL_STATE_LABELS_ZH, geoSignalLifecycle, geoSignalHref } from './src/geoSignals.mjs'
export { availableRunActions, availableRunStepActions, runIsStalled } from './src/runActions.mjs'
export { ARTIFACT_ROLES, artifactPresentation, compareArtifacts } from './src/artifactPresentation.mjs'
export { frontierEventEvidenceCounts } from './src/frontierEventEvidence.mjs'
export { webVitalRoute, validWebVital } from './src/webVitals.mjs'
export { conversationReference } from './src/conversationReference.mjs'
/** @typedef {import('./src/artifactPresentation.mjs').ArtifactRole} ArtifactRole */
/** @typedef {import('./src/runActions.mjs').RunAction} RunAction */
export { SOURCE_SCOPE_UNAVAILABLE_CONTEXT, sourceCitationProse, sourceCitationReferences, locateSourceQuotation } from './src/sourceCitations.mjs'
// knowledgePage — 「知识页」: the product layer around the pages OpenViking's Compile writes — where their mirror lives, how one is read, how a person's edits outlive a recompile
export {
  KNOWLEDGE_GRAPH_FOLDER,
  KNOWLEDGE_PAGE_FOLDER,
  KNOWLEDGE_PAGE_TYPES,
  KNOWLEDGE_TREES,
  KNOWLEDGE_USER_EDIT_LIMITS,
  applyKnowledgePageEdits,
  diffKnowledgePageEdit,
  emptyKnowledgeUserEdits,
  isKnowledgeMirrorPath,
  isTypedKnowledgePage,
  knowledgeMirrorPath,
  knowledgeMirrorPathOf,
  knowledgePageTypeLabel,
  knowledgePageUnits,
  knowledgeUnitKey,
  readKnowledgePage,
} from './src/knowledgePage.mjs'
// okfMarkdown — the front matter and the links of a compiled page, read the way upstream writes them
export { okfLinkPath, okfMarkdownLinks, splitOkfFrontmatter } from './src/okfMarkdown.mjs'
// knowledgeGraphs — pages and their links, entities and their relations, as { nodes, links }
export { knowledgeGraphToGraph, wikiPagesToGraph } from './src/knowledgeGraphs.mjs'
// linkChecks — report-only broken links in the method library and in compiled knowledge pages
export { knowledgeLinkIssues, methodLibraryLinkIssues } from './src/linkChecks.mjs'
// knowledgeQuotations — the after-the-fact ✓ / ⚠ of a compiled page's quotations: a label, never a condition
export { KNOWLEDGE_QUOTATION_STATUSES, checkPageQuotations, knowledgeSourceIdOfUri } from './src/knowledgeQuotations.mjs'


export {
  GEO_VALUE_DOMAINS,
  GEO_RESEARCH_CAPABILITIES,
  GEO_VALUE_COLLECTIONS,
  GEO_VALUE_COVERAGE_STATUSES,
  GEO_VALUE_JUDGED_FINDINGS,
  geoValueObject,
  geoValueCanonical,
  mergeGeoValue,
  geoValueList,
  geoValueText,
  geoValueActive,
  geoValueContext,
  geoValueJudged,
  geoValueImpacts,
  summarizeGeoValueCoverage,
  summarizeGeoValueCoverageCounts,
} from './src/geoValue.mjs'

/** @typedef {import('./src/capabilityAvailability.mjs').AvailabilityEntry} AvailabilityEntry */
/** @typedef {import('./src/capabilityAvailability.mjs').AvailabilityReason} AvailabilityReason */
/** @typedef {import('./src/capabilityAvailability.mjs').AvailabilityState} AvailabilityState */
/** @typedef {import('./src/capabilityAvailability.mjs').OperationObservation} OperationObservation */
/** @typedef {import('./src/capabilityAvailability.mjs').OperationRecord} OperationRecord */
/** @typedef {import('./src/skillSupply.mjs').SkillPackageRecord} SkillPackageRecord */
/** @typedef {import('./src/skillSupply.mjs').SkillOperation} SkillOperation */
/** @typedef {import('./src/skillSupply.mjs').ImageRecipe} ImageRecipe */
/** @typedef {import('./src/extensions.mjs').ExtensionCoordinate} ExtensionCoordinate */
/** @typedef {import('./src/extensions.mjs').ExtensionInstallRequest} ExtensionInstallRequest */
/** @typedef {import('./src/extensions.mjs').SkillWriteRequest} SkillWriteRequest */
/** @typedef {import('./src/extensions.mjs').ExtensionProofIdentity} ExtensionProofIdentity */

export {
  EXTENSION_EXECUTION_CLASSES,
  EXTENSION_SUPPORTED_DSH_VERSION,
  EXTENSION_QUALIFICATION_STATES,
  EXTENSION_EVIDENCE_STATES,
  EXTENSION_APPLY_PHASES,
  EXTENSION_PRODUCT_KINDS,
  EXTENSION_JOB_KINDS,
  EXTENSION_SAAS_CASE_IDS,
  ExtensionContractError,
  canonicalExtensionCoordinate,
  isolatedToolProfileHolds,
  isolatedToolRowIsAdmitted,
  validateExtensionInstallRequest,
  validateSkillWriteRequest,
  personalSkillName,
  canonicalPersonalSkillResourcePath,
  extensionGenerationIdentity,
  validateExtensionProofIdentity,
  extensionProofDigest,
  extensionProofAdapterRevision,
  qualifyExtensionProof,
  extensionQualificationStateOf,
  extensionEvidenceState,
} from './src/extensions.mjs'

export { MIN_PASSWORD_LENGTH, meetsPasswordMinimum } from './src/accountPolicy.mjs'
export { safeAppReturnPath } from './src/returnPath.mjs'


// toolNames — 30 exports
export {
  MCP_MANAGED_JOB_BASE_NAMES,
  MCP_SERVER_NAME,
  MCP_TOOL_BASE_NAMES,
  MCP_TOOL_NAMES,
  MCP_TOOL_PREFIX,
  OPENCODE_MCP_SERVER_NAME,
  OPENCODE_MCP_TOOL_PREFIX,
  OPENVIKING_MCP_SERVER_NAME,
  OPENVIKING_MCP_TOOL_PREFIX,
  OPENVIKING_MEMORY_TOOL_BASE_NAMES,
  OPENVIKING_MEMORY_TOOL_NAMES,
  KERNEL_MOUNTED_TOOL_NAMES,
  MOUNTED_TOOL_NAMES,
  PATIENT_MATCHING_TOOL_NAMES,
  PLATFORM_CHOREOGRAPHY_TOOL_NAMES,
  RESEARCH_TEAM_TOOLS,
  RETIRED_MCP_TOOL_NAMES,
  RETIRED_SOCKET_TOOL_NAMES,
  ROOT_VISIBLE_MCP_BASE_NAMES,
  RUNTIME_LEAKAGE_TOOL_TOKENS,
  SOCKET_TOOL_NAMES,
  SOCKET_TOOL_NAME_LIST,
  isEviMedToolName,
  isMcpToolName,
  isOpenVikingMemoryToolName,
  isOpenVikingToolName,
  isPlatformChoreographyTool,
  isSocketToolName,
  mcpToolBaseName,
  mcpToolName,
  referencedToolNames,
  unmountedToolReferences,
} from './src/toolNames.mjs'

// contractKinds — 9 exports
export {
  CLINICAL_CONTRACT_KINDS,
  CONTRACT_KINDS,
  CONTRACT_KIND_LABELS,
  REGULATED_CONTRACT_KINDS,
  SAFETY_CLASSES,
  contractKindLabel,
  isClinicalCapability,
  isClinicalContractKind,
  isContractKind,
  isRegulatedContractKind,
} from './src/contractKinds.mjs'

// fileDeliverable — 6 exports: an ordinary file as a deliverable (exists, not empty, opens as its format).
export {
  FILE_DELIVERABLE_KIND,
  FILE_FORMAT_CHECK,
  FILE_FORMAT_CODES,
  fileFormatIssues,
  fileFormatOf,
  zipEntryNames,
} from './src/fileDeliverable.mjs'

// workspaceLayout — 30 exports
export {
  BRIEF_DIR,
  KNOWLEDGE_DIR,
  CAPSULE_DIR,
  DATA_DIR,
  DELIVERABLES_DIR,
  PROTECTED_WRITE_PREFIXES,
  RUNTIME_WORKSPACE_ROOT,
  RUN_CONTEXT_PROTOCOL,
  RUN_PROTOCOL_SKEW_OPENING,
  RUN_STATE_DIR,
  RUN_TIME_BUDGET_MINUTES,
  PLATFORM_ROOT_DIRECTORIES,
  SCRATCH_DIRECTORIES,
  SOURCES_DIR,
  declaredOutputCopies,
  deliverableDir,
  deliverableIdOfPath,
  deliverablePath,
  isGateImplementationPath,
  isOrdinaryOutputDirectory,
  isProtectedWritePath,
  normalizeWorkspacePath,
  ordinaryOutputPath,
  briefFileForSession,
  deliverySummaryFileFor,
  planFileFor,
  receiptFileFor,
  receiptFilesFor,
  runStateFileFor,
  runStateFileForSession,
  runTimeBudgetMinutes,
  workspaceLayout,
} from './src/workspaceLayout.mjs'

// states — 14 exports
export {
  CLAIM_TIERS,
  EVIDENCE_STATES,
  IllegalTransitionError,
  PLAN_ITEM_STATES,
  RUN_PHASES,
  TERMINAL_RUN_PHASES,
  TURN_END_KINDS,
  VERIFICATION_STATES,
  canTransition,
  isTerminalRunPhase,
  runPhase,
  states,
  transition,
  transitionEvents,
} from './src/states.mjs'

// errorCodes
export {
  ALL_ERROR_CODES,
  ANALYSIS_ERROR_CODES,
  ANALYSIS_NOT_RUN_CODE,
  ANALYSIS_NOT_RUN_REASONS_ZH,
  BALANCE_REFUSAL_CODES,
  CAPSULE_SHARE_ERROR_CODES,
  CONTROL_PLANE_ERROR_CODES,
  CREDIT_ERROR_CODES,
  ERROR_CODE_AUDIENCES,
  ERROR_CODE_FAMILIES,
  ERROR_CODE_MESSAGES,
  ERROR_DETAIL_FIELDS,
  RUNTIME_LOCK_REASONS,
  RUNTIME_LOCK_MESSAGES_ZH,
  runtimeLockMessage,
  EVIDENCE_FLYWHEEL_ERROR_CODES,
  EXTENSION_ERROR_CODES,
  EVIMED_CREDITS_ROUTE_ERROR_CODES,
  EVIDENCE_PLATFORM_ERROR_CODES,
  EVIDENCE_PUBLISH_ERROR_MESSAGES_ZH,
  EVIDENCE_ZONE_ERROR_MESSAGES_ZH,
  RESEARCH_DB_ERROR_MESSAGES_ZH,
  EVIDENCE_PUBLIC_ERROR_CODES,
  GEO_MEDIA_MARKET_ERROR_CODES,
  GEO_ROUTE_ERROR_CODES,
  MANAGED_BROWSER_ERROR_CODES,
  VCR_GATEWAY_ERROR_CODES,
  VCR_MODULE_ERROR_CODES,
  VCR_PROTOCOL_ISSUE_CODES,
  VCR_ENGINE_ISSUE_CODES,
  VCR_ROUTE_ERROR_CODES,
  VCR_WRITE_ISSUE_CODES,
  RUNTIME_ERROR_CODES,
  RUNTIME_ROOM_REFUSAL_CODES,
  RUNTIME_ROOM_WAIT_CODES,
  RUNTIME_START_RECOVERY,
  RUN_OUTCOME_KINDS,
  RUN_VERDICT_ERROR_CODES,
  SOCKET_TOOL_ERROR_CODES,
  TURN_END_ERROR_CODES,
  TURN_END_SUB_CODES,
  TURN_END_WIRE_ERROR_CODES,
  TURN_END_WIRE_STATUS_ERROR_CODES,
  analysisNotRunMessage,
  classifyEvidenceSourceError,
  errorCodeAudience,
  errorCodeMessage,
  errorCodeOutcome,
  knownErrorCodeMessage,
  personErrorCodeMessage,
  recoverableEvidenceSourceErrorCodes,
  repairableEvidencePackageErrorCodes,
  runOutcomeKind,
  runStatusWord,
  runtimeStartRecovery,
  terminalEvidenceSourceErrorCodes,
  turnEndErrorCode,
} from './src/errorCodes.mjs'
// readinessCodes — what the deployment's configuration check (`/api/ready`) says, in an operator's words
export { READINESS_ERROR_CODES, READINESS_ERROR_MESSAGES_ZH } from './src/readinessCodes.mjs'

// constants — 24 exports
export {
  CAPSULE_PROFILE_TOKEN_BUDGET,
  CAPSULE_RECALL_TOP_K,
  CAPSULE_SOURCE_WEIGHTS,
  DEDUP_MINHASH_JACCARD,
  DEDUP_SEMANTIC_COSINE,
  MAX_DELEGATION_DEPTH,
  MEMORY_PROMOTION_MIN_OCCURRENCES,
  MEMORY_PROMOTION_MIN_RUNS,
  MAX_ACTIVE_LEARNED_METHODS,
  METHOD_HARM_TEST,
  METHOD_MOUNT,
  METHOD_SCIENTIFIC_HARM_TEST,
  METHOD_SIMILARITY_PAIR_FLOOR,
  METHOD_SIMILARITY_TOP_K,
  METHOD_UNPROVEN_MERGE_MAX_AGE_DAYS,
  METHOD_UNPROVEN_MERGE_MIN_CARRIED,
  METHOD_UNUSED_RETIRE_LOADS,
  MEMORY_RECENCY_GAMMA_PER_HOUR,
  MEMORY_RERANK_WEIGHTS,
  MEMORY_STRENGTH_TAU_DAYS,
  METHOD_INDUCTION_MIN_TRAJECTORIES,
  OMISSION_AUDIT_SAMPLE_RATES,
  OMISSION_RATE_TARGETS,
  PERSONA_SCORECARD_FLOORS,
  SKILL_AUTHORING_LIMITS,
  TOOL_RESULT_PRUNER,
} from './src/constants.mjs'

// model wire — 4 exports
export {
  MODEL_GATEWAY_OVERSIZE_REFUSAL,
  MODEL_RETRY_POLICY,
  DEEPSEEK_MODEL_NATIVE_UPDATES,
  DEEPSEEK_MESSAGES_NATIVE_SHAPES,
} from './src/modelWire.mjs'

// plan — 3 exports
export {
  PLAN_ACCEPTANCE_LIMIT,
  readyDeliverables,
  validateTaskPlan,
} from './src/plan.mjs'

// studyTypes — 8 exports: the design a planned deliverable reports or designs,
// and the reporting guideline each design is written to (2026-09-24)
export {
  REPORTING_CHECKLIST_FILE,
  REPORTING_GUIDELINES,
  REPORTING_GUIDELINE_TEMPLATE_DIR,
  STUDY_TYPES,
  STUDY_TYPE_LABELS_ZH,
  isStudyType,
  reportingGuidelineFor,
  studyTypeLabel,
} from './src/studyTypes.mjs'

// receipt — 3 exports
export {
  RECEIPT_FORMAT_VERSION,
  checkReceiptVersions,
  validateDeliveryReceipt,
} from './src/receipt.mjs'

// capabilityManifest — 12 exports
export {
  CLAIM_TOOLS,
  DELEGATION_BASE_TOOLS,
  EVIDENCE_MATRIX_OUTPUT,
  GEO_CAPABILITY_IDS,
  KERNEL_GLOBAL_TOOL_NAMES,
  capabilityCatalogueLine,
  capabilityWithdrawal,
  contractUsesClaimMatrix,
  delegationToolFilter,
  moduleOfCapability,
  resolveContractKind,
  validateCapabilityManifest,
} from './src/capabilityManifest.mjs'

// capabilityDisplay — 6 exports
export {
  CAPABILITY_DISPLAY,
  RESEARCH_TOOLS_NAME,
  capabilityBrief,
  capabilityBriefTask,
  capabilityListed,
  capabilityTitle,
} from './src/capabilityDisplay.mjs'

// blankExamples — 1 export: the pills on a blank conversation
export { BLANK_EXAMPLES } from './src/blankExamples.mjs'

// retiredNames — 4 exports: the two module names replaced on 2026-10-07, and the search alias that reads them as the
// new names until 2027-01-07
export {
  RETIRED_MODULE_NAMES,
  RETIRED_NAME_SEARCH_UNTIL,
  searchMatches,
  searchNeedles,
} from './src/retiredNames.mjs'

// capabilityAvailability — 19 exports: whether a capability, tool, skill or extension has really run on this
// deployment, as a label (source-planned / installed / executable / limited / unavailable / unverified)
export {
  AVAILABILITY_RECORD_SOURCES,
  AVAILABILITY_RECORD_VERSION,
  AVAILABILITY_REASON_CODES,
  AVAILABILITY_SAMPLE_LIMIT,
  AVAILABILITY_STATE_LABELS_ZH,
  AVAILABILITY_SUBJECT_KINDS,
  CAPABILITY_AVAILABILITY_STATES,
  availabilityReasonState,
  countAvailabilityStates,
  describeAvailability,
  emptyOperationRecord,
  foldOperation,
  normalizeOperationRecord,
  operationOutcomeOfRun,
  personAvailability,
  personAvailabilityReasons,
  projectAvailability,
  summarizeOperations,
  typicalOf,
} from './src/capabilityAvailability.mjs'

// contractRegistry — 7 exports
export {
  CONTRACT_VALIDATOR_KINDS,
  GATE_CHECK_IDS,
  METHOD_RELATIONS_ACTIONS,
  contractCompanionPaths,
  layeredIssues,
  unreadableSubmission,
  runGate,
} from './src/contractRegistry.mjs'

// narration — 3 exports
export {
  NARRATED_TOOL_NAMES,
  narrateRunEvent,
  narrateToolCall,
} from './src/narration.mjs'

// toolViewPhrases — 4 exports: the Chinese verb phrase a tool call wears in
// the conversation, as data (the kernel page's bodies may import nothing).
export {
  KERNEL_TOOL_VIEW_NAMES,
  TOOL_VIEW_PHRASE_NAMES,
  toolViewPhrase,
  toolViewPhraseTable,
} from './src/toolViewPhrases.mjs'

// runTranscript — 10 exports
export {
  EMPTY_TRANSCRIPT,
  RUN_EVENT_TYPES,
  eviMedToolCalls,
  finalAssistantText,
  isRawToolCallText,
  isRunTranscript,
  normalizeTurnEndKind,
  progressSignal,
  toolCalls,
  totalOutputTokens,
} from './src/runTranscript.mjs'

// artifactShape + trajectoryDigest — what the learning loop reads of a run: the person's requests and interventions, the files it
// left (by structural shape) and the order of the work's tools with the platform's choreography removed
export { toolchainFingerprint, toolchainsMatch, cleanToolchainFingerprint } from './src/toolchainShape.mjs'
export {
  ARTIFACT_SHAPE_LIMITS,
  ARTIFACT_SHAPE_MATCH_JACCARD,
  ARTIFACT_SHAPE_MIN_LABELS,
  artifactShapesMatch,
  cleanArtifactShape,
  cleanArtifactShapes,
  normalizeShapeLabel,
} from './src/artifactShape.mjs'
export {
  TRAJECTORY_ANCHOR_RADIUS,
  TRAJECTORY_DIGEST_LIMITS,
  ownTurnStarts,
  rootSessionOf,
  steeredMessages,
  trajectoryDigest,
  transcriptMessageText,
} from './src/trajectoryDigest.mjs'
export { scopeRunTranscript } from './src/runTurnScope.mjs'
export { maskOutboundIdentifiers, methodSourceIdentifierShapesIn } from './src/methodSourcePrivacy.mjs'

// learningEvidence — one reaction of the researcher to a run, as the feedback ledger keeps it (steer, follow-up, result-corrected, silent, used)
export {
  LEARNING_ACCEPT_VERDICTS,
  LEARNING_CORRECTION_VERDICTS,
  LEARNING_EVIDENCE_KINDS,
  LEARNING_EVIDENCE_LIMITS,
  LEARNING_EVIDENCE_SUBJECT_TYPE,
  LEARNING_EVIDENCE_TRIGGER,
  LEARNING_EVIDENCE_VERDICTS,
  LEARNING_FOLLOW_UP_WINDOW_MS,
  LEARNING_RULE_VERDICTS,
  LEARNING_STEER_VERDICTS,
  cleanLearningEvidence,
  isLearningCorrection,
  isLearningKept,
  learningRunOutcome,
} from './src/learningEvidence.mjs'

// skillSupply — a skill package's source, licence, version, scripts, references, dependencies and operations as one
// record, and whether the deployment can supply what it needs (read as a label by the availability projection)
export {
  PYTHON_DISTRIBUTION_MODULES,
  R_IMAGE_PACKAGES,
  SKILL_DEPENDENCY_BASES,
  SKILL_DEPENDENCY_KINDS,
  SKILL_DEPENDENCY_SUPPLIES,
  SKILL_OPERATION_KINDS,
  SKILL_PACKAGE_ORIGINS,
  SKILL_PACKAGE_RECORD_VERSION,
  SKILL_PARAM_TYPES,
  SKILL_SOURCE_KINDS,
  buildSkillPackageRecord,
  declaredDependencies,
  defaultDependencySupply,
  describeSkillLicence,
  describeSkillSource,
  fencedPython,
  fencedR,
  imageProvides,
  normalizeSkillOperation,
  normalizeSkillPackageRecord,
  observedDependencies,
  packagePath,
  pinHolds,
  publicSkillPackage,
  pythonImports,
  rLibraries,
  skillDependencyReasons,
  skillPackageRecordDigest,
  unknownFields,
} from './src/skillSupply.mjs'

// operationHelp — bounded help derived from an operation's own schema
export {
  OPERATION_HELP_BUDGET,
  PACKAGE_HELP_BUDGET,
  describeOperationParam,
  operationExample,
  operationExampleText,
  renderOperationHelp,
  renderOperationSummary,
  renderPackageHelp,
} from './src/operationHelp.mjs'

// skillUpdatePlan — what updating an edited copy of a skill toward a newer upstream would change, and what it keeps
export {
  SKILL_UPDATE_PARTS,
  normalizeSkillBaseline,
  planSkillUpdate,
  skillContentDigests,
} from './src/skillUpdatePlan.mjs'

// skillRoots — 3 exports
export {
  RUNTIME_SKILL_ROOTS,
  runtimeSkillRootPaths,
  skillRootGuidance,
} from './src/skillRoots.mjs'

// safetyRules — 16 exports
export {
  CLINICAL_CONTENT_TRIGGER_ENTITIES,
  CLINICAL_HIGH_RISK_ENTITIES,
  CLINICAL_SAFETY_CAUTION_CHECK,
  CLINICAL_SAFETY_CAUTION_RULES,
  TCM_TOXIC_HERBS,
  clinicalContentTriggerPattern,
  clinicalSafetyCautionHits,
  clinicalSafetyRules,
  compileCautionRules,
  compileTcmToxicHerbs,
  matchedClinicalTriggers,
  matchedHighRiskEntities,
  matchedTcmToxicHerbs,
  medicationSafetyIn,
  mentionedMedicines,
  tcmDoseFindings,
} from './src/safetyRules.mjs'

// reviewFindings — 21 exports
export {
  REVIEW_ANSWER_REQUIRED_KINDS,
  REVIEW_DECIDABLE_KINDS,
  REVIEW_EDITOR_FINDINGS_LIMIT,
  REVIEW_EDITOR_OUTPUT_SCHEMA,
  REVIEW_FINDINGS_MAX,
  REVIEW_FINDING_KINDS,
  REVIEW_FINDING_KIND_LABELS_ZH,
  REVIEW_JUDGMENT_KINDS,
  REVIEW_NO_FINDING,
  REVIEW_RESPONSES,
  REVIEW_RESPONSE_REASON_MAX,
  acceptEditorChecks,
  acceptEditorFindings,
  acceptReviewResponses,
  editorSaidNothing,
  evidenceLocated,
  findingMessage,
  isReviewFindingKind,
  reviewEditorSchema,
  reviewSeverity,
  unansweredFindings,
} from './src/reviewFindings.mjs'

// reviewTier — 5 exports
export {
  COMPUTED_CONTRACT_KINDS,
  REVIEW_TIERS,
  UNREVIEWED_CONTRACT_KINDS,
  deliverableReviewTier,
  replyReviewTier,
} from './src/reviewTier.mjs'

// referenceResolution — 6 exports
export {
  REFERENCE_RESOLUTION_LIMIT,
  referenceEntries,
  referenceLookups,
  referenceResolutionFindings,
  titleCoverage,
  titleTokens,
} from './src/referenceResolution.mjs'

// researchTeam — 「虚拟课题组」: the notebook a research team writes in the workspace, its vocabularies (kinds of research,
// members by what they hold, entry and finding kinds) and the one reading of it the control plane and the page share.
export {
  FALSIFICATION_OUTCOMES,
  FINDING_KINDS,
  FINDING_KIND_IDS,
  NOTEBOOK_ENTRY_KINDS,
  RERUN_OUTCOMES,
  RESEARCH_NOTEBOOK_FILE,
  RESEARCH_NOTEBOOK_VERSION,
  RESEARCH_ROUTES,
  RESEARCH_STAGES,
  RESEARCH_STEPS,
  RESEARCH_TEAM_DOCUMENT_KIND,
  RESEARCH_TEAM_ID_PATTERN,
  RESEARCH_TEAM_KINDS,
  RESEARCH_TEAM_KIND_IDS,
  RESEARCH_TEAM_MEMBERS,
  RESEARCH_TEAM_MEMBER_IDS,
  RESEARCH_TEAM_ROOT,
  RESEARCH_TEAM_STATES,
  classifyResearchFiles,
  deliverableNumbers,
  entrySummary,
  memberStep,
  nextStep,
  normalizeEntry,
  notebookView,
  notesProgress,
  parseNotebook,
  researchNotebookPath,
  researchSteps,
  researchTeamDir,
} from './src/researchTeam.mjs'

// numericTraceability — 3 exports
export {
  numericTraceFindings,
  outputNumbers,
  traceNumber,
} from './src/numericTraceability.mjs'

// citedSources — 23 exports
export {
  EMPTY_SNAPSHOT_MESSAGE,
  EVIDENCE_PUBLIC_BASE_PATHS,
  EVIDENCE_SNAPSHOT_FILE,
  INVALID_SNAPSHOT_MESSAGE,
  NOT_OBJECT_SNAPSHOT_MESSAGE,
  PLATFORM_CARD_CITATION_SENTENCE,
  SNAPSHOT_RETRIEVED_KEY,
  UNRECORDED_LIMIT,
  auditCitedSources,
  citationUrlDefects,
  citationUrlDefectsByLine,
  citedHttpUrls,
  isPlatformCardAddress,
  listedNotReadCitationMessage,
  normalizedUrl,
  platformCardCitationMessage,
  platformCardCitations,
  platformCardCitationsByLine,
  pmidOfUrl,
  unrecordedCitationMessage,
  unresolvableCitationHost,
  unretrievedCitationMessage,
  withRetrievedSources,
} from './src/citedSources.mjs'

// csvRecords — 1 export
export {
  csvRecords,
} from './src/csvRecords.mjs'

// statConsistency — 5 exports
export {
  incompleteBeta,
  logGamma,
  statConsistencyFindings,
  twoSidedP,
  upperGamma,
} from './src/statConsistency.mjs'

// replyCheck — 8 exports
export {
  REPLY_CHECK_OUTPUT_SCHEMA,
  REPLY_CHECK_SENTENCE_LIMIT,
  REPLY_CHECK_VERDICTS,
  REPLY_CHECK_VERDICT_LABELS_ZH,
  REPLY_CHECK_WARNING_VERDICTS,
  acceptReplyVerdicts,
  replyCheckCounts,
  replyCitedSentences,
} from './src/replyCheck.mjs'

// capsule — 19 exports
export {
  CAPSULE_ACTIVATION_MODES,
  CAPSULE_ENCRYPTION_SCHEME,
  CAPSULE_LEGACY_ACTIVATION_MODES,
  capsuleActivationMode,
  CAPSULE_FACT_KINDS,
  CAPSULE_FACT_ORIGINS,
  CAPSULE_FACT_STATES,
  CAPSULE_FORMAT_VERSION,
  CAPSULE_LAYERS,
  CAPSULE_SHARE_SCOPES,
  CAPSULE_SIGNATURE_ALG,
  CAPSULE_TIMELINE_EVENT_TYPES,
  NEVER_SHARED_LAYERS,
  SHARE_SCOPE_ENTRIES,
  canonicalJson,
  containerReadme,
  merkleRoot,
  signablePayload,
  validateCapsuleManifest,
} from './src/capsule.mjs'

// metering — 16 exports
export {
  CREDIT_REASONS,
  NOTICE_PRIORITY,
  NOTICE_TYPES,
  OFF_PEAK_MULTIPLIER,
  PEAK_WINDOWS_UTC,
  PRICE_LIST_VERSIONS,
  REFERENCE_PRICE_LIST,
  RESOURCE_TYPES,
  RETENTION_DAYS,
  SPEND_ALERTS,
  estimateCost,
  isPeak,
  priceListAt,
  priceListFor,
  priceUsage,
  spendingPermission,
} from './src/metering.mjs'

// analysis — 16 exports
export {
  ANALYSIS_DEPTHS,
  AUTHORSHIP,
  CONNECTOR_CAPABILITY_FIELDS,
  CONNECTOR_METHODS,
  COVERAGE_STATES,
  COVERAGE_UNIT_TYPES,
  DEFAULT_DEPTH_BY_TYPE,
  EXPECTED_OUTPUT_FLOORS,
  SOURCE_STATES,
  SOURCE_TYPES,
  VALUE_DIMENSIONS,
  VALUE_DIMENSION_LAYERS,
  chooseDepth,
  distillationCompleteness,
  indexCompleteness,
  outputBelowFloor,
} from './src/analysis.mjs'

// runtimeUiSurface — 16 exports
export {
  RUNTIME_UI_MUX_RESPONSE_MAX_BYTES,
  RUNTIME_UI_ANSWERED_HOST_ROUTES,
  RUNTIME_UI_ANSWERED_METHODS,
  RUNTIME_UI_READABLE_SETTINGS,
  RUNTIME_UI_SETTINGS_READ,
  isRuntimeUiSettingsRead,
  runtimeUiSettingsAnswer,
  RUNTIME_UI_DENIED_HOST_ROUTES,
  RUNTIME_UI_DENIED_METHODS,
  RUNTIME_UI_DENIED_NAMESPACES,
  isDeniedRuntimeUiHostRoute,
  isDeniedRuntimeUiMethod,
  runtimeUiMethodFromPath,
  RUNTIME_UI_READ_ROUTES,
  runtimeUiReadRouteRefusal,
  RUNTIME_UI_WORKSPACE_PATH_METHODS,
  isRuntimeUiWorkspacePath,
  runtimeUiWorkspacePathRefusal,
  runtimeUiScheduleRefusal,
} from './src/runtimeUiSurface.mjs'

// Types are re-exported separately because they are not runtime bindings: a
// JSDoc typedef named in an `export {}` clause would make the module throw on
// load. Consumers write `import('@evimed/domain').RunTranscript`, so the root
// has to carry them, and carrying them explicitly means the package's type
// surface is as reviewable as its value surface.
/** @typedef {import('./src/capabilityManifest.mjs').ManifestIssue} ManifestIssue */
/** @typedef {import('./src/capsule.mjs').CapsuleEntry} CapsuleEntry */
/** @typedef {import('./src/capsule.mjs').CapsuleManifest} CapsuleManifest */
/** @typedef {import('./src/contractKinds.mjs').ContractKind} ContractKind */
/** @typedef {import('./src/contractRegistry.mjs').GateInput} GateInput */
/** @typedef {import('./src/contractRegistry.mjs').GateIssue} GateIssue */
/** @typedef {import('./src/contractRegistry.mjs').GateVerdict} GateVerdict */
/** @typedef {import('./src/metering.mjs').PriceList} PriceList */
/** @typedef {import('./src/metering.mjs').UsageEvent} UsageEvent */
/** @typedef {import('./src/plan.mjs').PlanDeliverable} PlanDeliverable */
/** @typedef {import('./src/plan.mjs').PlanIssue} PlanIssue */
/** @typedef {import('./src/plan.mjs').TaskPlan} TaskPlan */
/** @typedef {import('./src/receipt.mjs').DeliveryReceipt} DeliveryReceipt */
/** @typedef {import('./src/receipt.mjs').DeliveryReceiptEntry} DeliveryReceiptEntry */
/** @typedef {import('./src/receipt.mjs').ReceiptFile} ReceiptFile */
/** @typedef {import('./src/artifactShape.mjs').ArtifactShape} ArtifactShape */
/** @typedef {import('./src/trajectoryDigest.mjs').TrajectoryReaction} TrajectoryReaction */
/** @typedef {import('./src/trajectoryDigest.mjs').TrajectoryDigest} TrajectoryDigest */
/** @typedef {import('./src/runTranscript.mjs').RunEvent} RunEvent */
/** @typedef {import('./src/runTranscript.mjs').RunTranscript} RunTranscript */
/** @typedef {import('./src/runTranscript.mjs').TranscriptMessage} TranscriptMessage */
/** @typedef {import('./src/runTranscript.mjs').TranscriptTurn} TranscriptTurn */
/** @typedef {import('./src/runTranscript.mjs').TranscriptPart} TranscriptPart */
/** @typedef {import('./src/runTranscript.mjs').TranscriptTextPart} TranscriptTextPart */
/** @typedef {import('./src/runTranscript.mjs').TranscriptToolCall} TranscriptToolCall */
/** @typedef {import('./src/studyTypes.mjs').ReportingGuideline} ReportingGuideline */

// sensitiveText — 3 exports
export {
  SENSITIVE_TEXT_PATTERN,
  hasSensitiveText,
  redactSensitiveText,
  sensitiveTextTokens,
} from './src/sensitiveText.mjs'

// methodSkill — the learned-method format, its digest, and every rule code can decide
export {
  LEARNED_METHOD_CARD_SUMMARY_MAX_CHARS,
  METHOD_BODY_SECTIONS,
  METHOD_FILE_PREFIXES,
  METHOD_FILES_MAX_BYTES,
  METHOD_OPERATIONS,
  METHOD_PRESERVED_SECTIONS,
  METHOD_ROLES,
  METHOD_SCRIPT_DENIED_IMPORTS,
  METHOD_SKILL_ISSUE_CODES,
  METHOD_SKILL_SCHEMA,
  METHOD_STATUSES,
  METHOD_DISPLAY_LIMITS,
  METHOD_STEPS_MAX_CHARS,
  cleanMethodDisplay,
  cleanMethodSteps,
  formatDependsOn,
  LEARNED_METHOD_CARD_FACTS,
  clipCardFact,
  isMethodDigest,
  learnedMethodCardEntry,
  learnedMethodCardFactLines,
  methodBodySections,
  methodContentDigest,
  mountedMethodDigest,
  methodDigestInput,
  normalizeSkillBody,
  parseDependsOn,
  parsePythonToolShape,
  parseReuseReferences,
  parseSkillFrontmatter,
  preservedSectionItems,
  preservedSectionsIntact,
  renderMethodSkill,
  renderSkillFrontmatter,
  scriptStaticIssues,
  skillBodyDigest,
  toolConfigIssues,
  validateMethodSkill,
} from './src/methodSkill.mjs'

// retiredFeatures — what the platform no longer has, as the literal names a lesson uses for it (a closed list)
export {
  RETIRED_FEATURES,
  methodTextOf,
  retiredFeaturesIn,
  retiredFeaturesOfMethod,
} from './src/retiredFeatures.mjs'

// methodGraph — the lifecycle: counters, promotion, retirement, and the graph
export {
  METHOD_APPLIED_OUTCOMES,
  METHOD_COUNT_KINDS,
  METHOD_GRAPH_ISSUE_CODES,
  METHOD_MOUNT_REASONS,
  METHOD_OBSERVATION_OUTCOMES,
  METHOD_ORIGINS,
  METHOD_RELATION_TYPES,
  METHOD_RELEVANT_MOUNT_REASONS,
  METHOD_SUCCESS_OUTCOMES,
  abstractMembersOf,
  computeMethodLevels,
  emptyLearning,
  foldApplied,
  foldCarried,
  foldDecided,
  foldEligible,
  foldExplored,
  foldLevel,
  foldObservation,
  foldRead,
  foldRelation,
  isUnprovenMerge,
  bodyPreservation,
  storedEvidenceQuotes,
  METHOD_EVIDENCE_QUOTE_LENGTH,
  restartCarried,
  methodCardFacts,
  methodCardVerified,
  methodLevel,
  methodStrength,
  promotionVerdict,
  relationIssues,
  resetLearningForDigest,
  retirementProposal,
  libraryEvictions,
  methodHarmTest,
  scientificRegression,
  successfulFamilies,
  trimObservations,
  unresolvedConflicts,
  validateMethodGraph,
  withoutRetiredLearningKeys,
} from './src/methodGraph.mjs'

// methodFeedback — what later became of the results a learned method was used for: the scientific axis of a method's
// record, kept apart from the delivery axis, joined by identifiers and never a claim of cause (plan §11.3 N14)
export {
  METHOD_APPLICABILITY_STATES,
  METHOD_FEEDBACK_LIMIT,
  METHOD_FEEDBACK_POLARITY,
  METHOD_FEEDBACK_SIGNALS,
  METHOD_FEEDBACK_VERSION,
  METHOD_LINK_LIMIT,
  METHOD_LINK_TYPES,
  METHOD_RESULT_LINK_LIMIT,
  METHOD_SCOPE_LIMITS,
  appendMethodLink,
  cleanMethodScope,
  diagnosticApplicability,
  emptyScientific,
  feedbackSignalFromCorrection,
  feedbackSignalFromReplay,
  foldMethodFeedback,
  hasMethodFeedback,
  mergeMethodResultLinks,
  methodScientific,
  projectMethodFeedback,
  projectMethodLink,
  projectMethodResultLinks,
  scientificOutcomes,
} from './src/methodFeedback.mjs'

// toolGraph — ToolVerse's tool dependency graph: validation and the deterministic DAG clean-up
export {
  TOOL_EDGE_SOURCES,
  TOOL_EDGE_STATE_EFFECTS,
  TOOL_EDGE_TYPES,
  TOOL_GRAPH_ISSUE_CODES,
  sanitizeToolGraph,
  validateToolGraph,
} from './src/toolGraph.mjs'

/** @typedef {import('./src/methodSkill.mjs').MethodSkillIssue} MethodSkillIssue */
/** @typedef {import('./src/methodSkill.mjs').MethodPayload} MethodPayload */
/** @typedef {import('./src/methodSkill.mjs').MethodDependency} MethodDependency */
/** @typedef {import('./src/methodGraph.mjs').MethodRecord} MethodRecord */
/** @typedef {import('./src/methodGraph.mjs').MethodLearning} MethodLearning */
/** @typedef {import('./src/methodGraph.mjs').MethodObservation} MethodObservation */
/** @typedef {import('./src/methodGraph.mjs').MethodRelation} MethodRelation */
/** @typedef {import('./src/methodGraph.mjs').MethodProvenance} MethodProvenance */
/** @typedef {import('./src/toolGraph.mjs').ToolGraph} ToolGraph */
/** @typedef {import('./src/toolGraph.mjs').ToolGraphNode} ToolGraphNode */
/** @typedef {import('./src/toolGraph.mjs').ToolGraphEdge} ToolGraphEdge */

export { citedIdentifiers, retractionNotices } from './src/retractionCheck.mjs'
// sourceUnderstanding — 19 exports
// Written one per line so `no two modules export the same name, and the root
// re-exports every one of them` covers this module: the omission audit's names
// were defined here, tested here, and left out of this list, which made them
// unimportable from the control plane while looking finished.
export {
  SOURCE_UNDERSTANDING_AUDIT_MAX_SAMPLES,
  SOURCE_UNDERSTANDING_AUDIT_NOTE_MAX_CHARS,
  SOURCE_UNDERSTANDING_AUDIT_SAMPLE_FRACTION,
  SOURCE_UNDERSTANDING_AUDIT_STATUSES,
  SOURCE_UNDERSTANDING_CONTENTS_ITEM_MAX_CHARS,
  SOURCE_UNDERSTANDING_CONTENTS_MAX_ITEMS,
  SOURCE_UNDERSTANDING_FILE,
  SOURCE_UNDERSTANDING_INPUT_FILE,
  SOURCE_UNDERSTANDING_LIMITATIONS_MAX_ITEMS,
  SOURCE_UNDERSTANDING_LIMITATION_ITEM_MAX_CHARS,
  SOURCE_UNDERSTANDING_MAX_CHARS,
  SOURCE_UNDERSTANDING_SCHEMAS,
  SOURCE_UNDERSTANDING_VERSION,
  normalizeSourceText,
  projectSourceUnderstandingOutput,
  sourceUnderstandingAuditSample,
  sourceUnderstandingOmissionNotice,
  sourceUnderstandingSchema,
  validateSourceUnderstanding,
} from './src/sourceUnderstanding.mjs'

// connectorCredentials — 8 exports
export {
  CONNECTOR_CREDENTIALS,
  CONNECTOR_CREDENTIAL_IDS,
  CONNECTOR_MISSING_CODES,
  connectorCredentialSpec,
  connectorDeploymentSource,
  connectorForMissingCode,
  connectorMissingCode,
  validateConnectorCredentialValue,
} from './src/connectorCredentials.mjs'

// runPhases — 4 exports
export {
  RUN_ACTIVITY_PHASES,
  RUN_ACTIVITY_PHASE_LABELS_ZH,
  phaseOfToolCall,
  summarizeRunPhases,
} from './src/runPhases.mjs'

// sourceTypes — 8 exports
export {
  EVIDENCE_SOURCE_TYPES,
  EVIDENCE_SOURCE_TYPE_LABELS_ZH,
  STUDY_BADGE_KINDS,
  evidenceSourceTypeOf,
  isEvidenceSourceType,
  sourceTypeOfSidecar,
  sourceTypeSidecarPath,
  studyBadgeKind,
} from './src/sourceTypes.mjs'

// appraisalStructure — 9 exports: a claim's PICO, GRADE certainty in parts and
// risk of bias by a named tool, with the level each set of parts gives.
export {
  CERTAINTY_LEVELS,
  CERTAINTY_LEVEL_LABELS_ZH,
  RISK_OF_BIAS_LEVEL_LABELS_ZH,
  RISK_OF_BIAS_TOOL_IDS,
  claimAppraisal,
  claimAppraisalFindings,
  evidenceDesignOf,
  gradeCertaintyFromParts,
  riskOfBiasOverall,
} from './src/appraisalStructure.mjs'

// gateIssueText — 10 exports: a gate finding's Chinese title by its identity
export {
  GATE_CHECKS_TITLED_BY_RULE,
  GATE_CHECK_TITLES_ZH,
  GATE_CODE_TITLES_ZH,
  GATE_FALLBACK_TITLES_ZH,
  GATE_ISSUE_SEVERITIES,
  describeGateIssue,
  gateIssueDetail,
  gateIssueRefs,
  gateIssueSeverity,
  summarizeGateNotices,
} from './src/gateIssueText.mjs'

// usagePurpose — 19 exports: what a metered model request was for (X1), and which runs are the platform's own back office
export {
  USAGE_PURPOSES,
  USAGE_PURPOSE_LABELS_ZH,
  isUsagePurpose,
  usagePurpose,
  usagePurposeOfRun,
  isResearcherOwnedWork,
  isChargeableResearchRun,
  LEARNING_AGENT_IDS,
  PLATFORM_ROUTE_PURPOSES,
  EVIDENCE_PROGRAMME_ROUTE_REASON_PREFIX,
  EVIDENCE_PROGRAMME_VERIFICATION_ROUTE_REASON,
  AUTOPILOT_VERIFICATION_ROUTE_REASON,
  RUN_ROLES,
  PROGRAMME_ROUTE_REASON_PREFIXES,
  CONVERSATION_TURN_ROUTE_REASON_PREFIX,
  conversationTurnRouteReason,
  isConversationTurnRun,
  isProgrammeRun,
  evidenceProgrammeRouteReason,
  isEvidenceProgrammeRouteReason,
  isVerificationRouteReason,
  isVerificationRun,
  runRoleOf,
} from './src/usagePurpose.mjs'
// platformAccount — the platform's own publishing account: its id, name and auth type (evidence-flywheel B2, 2026-10-05)
export {
  PLATFORM_PUBLISHER_USER_ID,
  PLATFORM_PUBLISHER_NAME,
  PLATFORM_ACCOUNT_AUTH_TYPE,
  isPlatformAccountId,
  isPlatformAccountName,
} from './src/platformAccount.mjs'
// sourceUpdates — 5 exports (retraction and correction notices on a cited work, 2026-09-20)
export {
  SOURCE_UPDATE_KINDS,
  SOURCE_UPDATE_LABELS_ZH,
  SOURCE_UPDATE_WEIGHT,
  doiOf,
  sourceUpdatesFromCrossref,
} from './src/sourceUpdates.mjs'
// knowledgeChange — what depends on a changed source: the closed record of the calculations, memories and learned methods
// found by their recorded links, the state a link takes from a check, and the label a method carries (plan 2026-10-02
// §11.3 N15). A notice is a label, never a verdict.
export {
  AFFECTED_CLASSES,
  AFFECTED_LIST_LIMIT,
  AFFECTED_LOOKUP_STATES,
  AFFECTED_VIA,
  METHOD_SOURCE_CHANGE_LIMIT,
  METHOD_SOURCE_RELATIONS,
  SOURCE_CHANGE_LINK_STATES,
  SOURCE_REPLACED_KIND,
  affectedClass,
  affectedCounts,
  foldSourceChange,
  linkReasonOf,
  linkStateOf,
  linkStatesLeftFor,
  methodSourceChanges,
  projectAffected,
} from './src/knowledgeChange.mjs'
// sourceChange — one durable fact per source identifier: the closed vocabulary of what was published about a work
// after it was published, the pure rules that fold detectors' findings into one record, the status the result impact
// path reads back out of it, and the five 时效 labels (plan 2026-10-05 §5.4, B5).
export {
  SOURCE_CHANGE_ASSERTERS,
  SOURCE_CHANGE_ERROR_MESSAGES,
  SOURCE_CHANGE_KINDS,
  SOURCE_CHANGE_LABELS_ZH,
  SOURCE_CHANGE_MAX_CHANGES,
  SOURCE_CHANGE_NOTICE_KINDS,
  SOURCE_CHANGE_OUTCOMES,
  SOURCE_CHANGE_STATES,
  SOURCE_CHANGE_WEIGHT,
  SOURCE_CURRENCY_LABELS,
  SOURCE_CURRENCY_LABELS_ZH,
  canonicalSourceIdentifier,
  changeFromFrontierLink,
  changesFromCrossrefUpdates,
  changesFromPublicationStatus,
  currencyLabel,
  doiOfSourceIdentifier,
  emptySourceChangeRecord,
  foldSourceChanges,
  mergeSourceUpdateStatus,
  normalizeSourceChange,
  noticeIdentifierOf,
  sourceChangeFact,
  sourceIdentifierScheme,
  sourceUpdateStatusOfFact,
  sourceUpdatesOfChanges,
} from './src/sourceChange.mjs'
// evidenceUpkeep — keeping evidence current (flywheel plan 2026-10-05 §5.4, §8): the public change log's categories and
// triggers, a reader's challenge, who answers when something bears on a card, and the sentence an entry reads as.
export {
  EVIDENCE_CHALLENGE_OUTCOMES,
  EVIDENCE_CHALLENGE_OUTCOME_LABELS_ZH,
  EVIDENCE_CHALLENGE_REASON_LIMITS,
  EVIDENCE_CHALLENGE_ROUTES,
  EVIDENCE_CHALLENGE_STATES,
  EVIDENCE_CHANGE_CATEGORIES,
  EVIDENCE_CHANGE_CATEGORY_LABELS_ZH,
  EVIDENCE_CHANGE_SUMMARY_MAX_CHARS,
  EVIDENCE_CHANGE_TRIGGERS,
  EVIDENCE_CHANGE_TRIGGER_LABELS_ZH,
  EVIDENCE_CHALLENGE_WAITING_LABEL_ZH,
  EVIDENCE_UPKEEP_ERROR_CODES,
  EVIDENCE_UPKEEP_ERROR_MESSAGES_ZH,
  evidenceChallengeRoute,
  evidenceChangeSummaryZh,
  evidenceConclusionChanged,
  evidenceConclusionOf,
  evidenceNewEvidenceNoticeTitleZh,
} from './src/evidenceUpkeep.mjs'
// sourceDocuments — 16 exports: where each file of the knowledge base is
// read (by its name, then by its bytes), why one is kept as an original with
// no text, where its pages begin, how a quotation's offset becomes a page
// number, and what a personal-library document's state reads as.
export {
  LIBRARY_ITEM_STATUSES,
  SOURCE_API_FORMATS,
  SOURCE_CODE_FORMATS,
  SOURCE_ENGINE_FORMATS,
  SOURCE_LOCAL_TEXT_FORMATS,
  SOURCE_MEDIA_FORMATS,
  SOURCE_ORIGINAL_CODES,
  SOURCE_PAGE_MAP_MAX_PAGES,
  SOURCE_PAGE_STATUSES,
  SOURCE_TEXT_SAMPLE_BYTES,
  normalizeSourcePageMap,
  renderSourcePageMarkers,
  sourceBytesAreText,
  sourceFileFormat,
  sourceFormatRoute,
  sourcePageForOffset,
  sourceReadRoute,
} from './src/sourceDocuments.mjs'
// sourceVocabulary — what a document in the knowledge base is: its types with their Chinese names, the chip each is counted under, the understanding schema it is read with, where it came from, and the format-only first guess
export {
  SOURCE_DOC_TYPES,
  SOURCE_FOLDERS,
  SOURCE_KINDS,
  SOURCE_ORIGINS,
  SOURCE_CHOICE_TYPES,
  sourceDocTypeIsDeep,
  sourceDocTypeLabel,
  sourceDocTypeShort,
  sourceDocTypesOfSchema,
  sourceFirstPassType,
  sourceKindLabel,
  sourceKindOf,
  sourceOriginLabel,
  sourceOriginOf,
} from './src/sourceVocabulary.mjs'
// sourceMaterials — 26 exports: what a parsed document's tables, figures and spreadsheets say about themselves (cell addresses, closed-format values, captions, footnotes, continuations), derived from the parser's text and never guessed
export {
  SOURCE_CONTINUATION_BASES,
  SOURCE_CONTINUATION_CERTAINTIES,
  SOURCE_MATERIALS_EXTRACTOR,
  SOURCE_MATERIALS_VERSION,
  SOURCE_MATERIAL_LIMITS,
  SOURCE_MATERIAL_REGION_UNKNOWN,
  SOURCE_PAGINATIONS,
  SOURCE_TABLE_STATUSES,
  SOURCE_TABLE_UNEXTRACTED_REASONS,
  SOURCE_VALUE_KINDS,
  SOURCE_VALUE_ORIGINS,
  deriveDelimitedStructure,
  deriveMarkdownStructure,
  deriveSheetStructure,
  materialAddress,
  materialAddressParts,
  materialCaptureText,
  materialCellMarkers,
  materialColumnLetters,
  materialHeaderContext,
  materialLabelKey,
  materialSkeleton,
  materialTableValues,
  materialTimepoint,
  parseMaterialCell,
  sourceMaterialsPagination,
} from './src/sourceMaterials.mjs'
// sourceMaterialsLocate — 13 exports: the page a structured unit is on, found in the document's own text layer, the ledger of what was located, ambiguous, unlocated, unextracted or failed, and where a quotation sits
export {
  SOURCE_LOCATE_LIMITS,
  SOURCE_MATERIAL_COVERAGE_STATUSES,
  SOURCE_MATERIAL_LOCATION_STATUSES,
  SOURCE_MATERIAL_PAGES_STATUSES,
  SOURCE_MATERIAL_PAGE_UNKNOWN_REASONS,
  locateQuoteInText,
  locateUnitsOnPages,
  materialPageSegments,
  materialOrigin,
  materialRowPage,
  materialTableCounts,
  sourceMaterialsCoverage,
  sourceMaterialsCoverageIssues,
} from './src/sourceMaterialsLocate.mjs'
// memoryVocabulary — 10 exports: the tags the platform writes into a
// conversation, the identifiers it calls its own machinery by, the words
// and shapes a run uses to talk about its own bookkeeping, and the shapes of
// credentials and personal identifiers no memory may hold — what a memory
// write is checked against in code — and the one line that tells the engine
// which named project a conversation is held in.
export {
  PLATFORM_CONTEXT_TAGS,
  PLATFORM_JARGON_ZH,
  carriesPlatformContext,
  platformIdentifiersIn,
  runBookkeepingIn,
  identifierShapesIn,
  IDENTIFIER_MASK,
  maskIdentifiers,
  projectContextLine,
  stripPlatformTags,
  unwrapUserWrappers,
} from './src/memoryVocabulary.mjs'
// memoryNeverKept — retention texts and the opt-in safety section contract the native engine's
// type templates and the legacy extraction's instruction both state.
export { MEMORY_DECIDE_TEXT, MEMORY_NEVER_KEPT_TEXT, MEMORY_SAFETY_NOTES_ANCHOR, MEMORY_SAFETY_NOTES_TEXT } from './src/memoryNeverKept.mjs'
// frontierVocabulary — the frontier feed's closed vocabularies
// (lane, source type, evidence type, specialty, flag, health, egress, access, and since contract 1.5.0 channel, platform
// and author role —
// the enums of the knowledge-source plugin's contract), their Chinese labels,
// the fallbacks for values a newer plugin sends, PubMed publication type →
// evidence type, the authority score, the heat arithmetic the hot list states
// (with its 「热度怎么算」 text) and the masthead title list.
export {
  FRONTIER_PROVINCES,
  FRONTIER_PROVINCE_LABELS_ZH,
  FRONTIER_ACCESSES,
  FRONTIER_ACCESS_LABELS_ZH,
  FRONTIER_AUTHOR_ROLES,
  FRONTIER_AUTHORITY_MAX,
  FRONTIER_CHANNELS,
  FRONTIER_CHANNEL_LABELS_ZH,
  FRONTIER_BROAD_SAFETY_FLAGS,
  FRONTIER_CRAWL_PLATFORMS,
  FRONTIER_MEDIA_ID,
  FRONTIER_DATE_PRECISIONS,
  FRONTIER_EGRESSES,
  FRONTIER_EGRESS_LABELS_ZH,
  FRONTIER_ENRICHMENT_KEYS,
  FRONTIER_ENTRY_DEFECTS,
  FRONTIER_ENTRY_STATES,
  FRONTIER_EVIDENCE_AUTHORITY_COEFFICIENTS,
  FRONTIER_EVIDENCE_BASES,
  FRONTIER_EVIDENCE_TYPES,
  FRONTIER_EVIDENCE_TYPE_LABELS_ZH,
  FRONTIER_FACT_KEYS,
  FRONTIER_HEALTH_LABELS_ZH,
  FRONTIER_HEALTH_STATES,
  FRONTIER_HEAT_BILINGUAL_FACTOR,
  FRONTIER_HEAT_DISPLAY_SCALE,
  FRONTIER_HEAT_HALF_LIFE_HOURS,
  FRONTIER_HEAT_METHOD_ZH,
  FRONTIER_HEAT_PRIMARY_FACTOR,
  FRONTIER_HOT_BADGE_HOURS,
  FRONTIER_HOT_MIN_INSTITUTIONS,
  FRONTIER_HOT_TREND,
  FRONTIER_HOT_WINDOW_HOURS,
  FRONTIER_ITEM_FLAGS,
  FRONTIER_MENTION_REGISTRY_IDS,
  FRONTIER_MENTION_SOURCE_TYPES,
  FRONTIER_ITEM_FLAG_LABELS_ZH,
  FRONTIER_ITEM_STATES,
  FRONTIER_LANES,
  FRONTIER_LANE_LABELS_ZH,
  FRONTIER_LAUNCH_TIERS,
  FRONTIER_LEVEL_LABELS_ZH,
  FRONTIER_MASTHEAD_TITLES,
  FRONTIER_MAX_SPECIALTIES,
  FRONTIER_MODEL_FLAGS,
  FRONTIER_OPEN_ACCESS_STATUSES,
  FRONTIER_PLATFORMS,
  FRONTIER_PLATFORM_LABELS_ZH,
  FRONTIER_PREPRINT_AUTHORITY_FACTOR,
  FRONTIER_PREPRINT_LANE_SOURCE_TYPES,
  FRONTIER_FOLLOW_KINDS,
  FRONTIER_FOLLOW_QUERY_KINDS,
  FRONTIER_FOLLOW_LABEL_MAX,
  FRONTIER_SCORE_MAXIMA,
  FRONTIER_SELECTED_RULES,
  FRONTIER_SOURCE_LANES,
  FRONTIER_SOURCE_TYPES,
  FRONTIER_SOURCE_TYPE_LABELS_ZH,
  FRONTIER_SPECIALTIES,
  FRONTIER_SPECIALTY_GROUPS,
  FRONTIER_SPECIALTY_LABELS_ZH,
  FRONTIER_SPECIALTY_RETIRED,
  FRONTIER_SPECIALTY_SCOPES_ZH,
  FRONTIER_TEXT_STATUSES,
  FRONTIER_VERIFICATIONS,
  FRONTIER_VOCABULARY_FALLBACKS,
  FRONTIER_VOCABULARY_NAMES,
  PUBMED_NON_RESEARCH_TYPES,
  PUBMED_RESEARCH_TYPE_EVIDENCE,
  frontierAuthorityScore,
  frontierEvidenceFromPublicationTypes,
  frontierHeatDisplay,
  frontierLabel,
  frontierScoreLevel,
  frontierSpecialtyKey,
  frontierValue,
  isFrontierMastheadTitle,
  isFrontierValue,
  mastheadTitleKey,
  FRONTIER_NOTICE_KINDS,
  frontierUpdateKind,
} from './src/frontierVocabulary.mjs'
/** @typedef {import('./src/frontierGenres.mjs').FrontierGenre} FrontierGenre */
// frontierInteractions — what a 前沿动态 reader did, as the browser sends it and the control plane keeps it: closed event types,
// surfaces, slots, hide reasons, roles, the seen/dwell/session definitions and the one validator both sides use (ct-track 2026-10-24).
export {
  FRONTIER_DEVICE_CLASSES,
  FRONTIER_DWELL,
  FRONTIER_FILTER_CONTROLS,
  FRONTIER_HIDE_REASON_LABELS_ZH,
  FRONTIER_HIDE_REASONS,
  FRONTIER_IMPRESSION,
  FRONTIER_INTERACTION_BATCH,
  FRONTIER_INTERACTION_CLOCK,
  FRONTIER_INTERACTION_DROP_REASONS,
  FRONTIER_INTERACTION_RULES,
  FRONTIER_INTERACTION_TYPES,
  FRONTIER_LIST_SURFACES,
  FRONTIER_ONBOARDING_LIMITS,
  FRONTIER_ONBOARDING_STEPS,
  FRONTIER_READ_DEPTHS,
  FRONTIER_READER_ROLE_LABELS_ZH,
  FRONTIER_READER_ROLES,
  FRONTIER_SESSION_IDLE_MS,
  FRONTIER_SLOTS,
  FRONTIER_SURFACES,
  frontierInteraction,
  isFrontierInteractionType,
} from './src/frontierInteractions.mjs'
/** @typedef {import('./src/frontierInteractions.mjs').FrontierInteraction} FrontierInteraction */
// frontierGenres — 15 exports: what a 前沿动态 item is as a reader names it (研究论文, 政策法规, 行业动态, 会议报道, …),
// the genres code is sure of, and code's fallback and decision over the editor model's genre; and the six kinds of 行业动态
// (交易与授权, 融资与上市, 人事与组织, 公司经营, 研发管线, 其他) with the one check of the model's answer.
export {
  FRONTIER_CODE_GENRES,
  FRONTIER_GENRE_BASES,
  FRONTIER_GENRE_LABELS_ZH,
  FRONTIER_GENRES,
  FRONTIER_INDUSTRY_KIND_LABELS_ZH,
  FRONTIER_INDUSTRY_KINDS,
  frontierGenreDecision,
  frontierGenreFallback,
  frontierIndustryKindDecision,
  frontierItemGenre,
  frontierItemIndustryKind,
  isFrontierGenre,
  isFrontierIndustryKind,
} from './src/frontierGenres.mjs'
/** @typedef {import('./src/frontierGenres.mjs').FrontierIndustryKind} FrontierIndustryKind */
// frontierMix — 24 exports: the mix of 精选 by genre group (the owner's share ranges of 2026-10-24, the Chinese target of
// 30 %), the merge rules (a roundup never; a news rewrite or an X post of a paper never over it; a Chinese 解读 beside
// it), the pure selection of a day's 精选 from its scored candidates (a floor place asks its genre's own bar,
// `FRONTIER_MIX_GENRE_FLOOR`), and the replay of an exported week through it.
export {
  FRONTIER_MIX_CONGRESS_UPLIFT,
  FRONTIER_MIX_COUNTED_RULES,
  FRONTIER_MIX_DAY,
  FRONTIER_MIX_EXCLUSIONS,
  FRONTIER_MIX_FLOOR_SCORE,
  FRONTIER_MIX_GENRE_FLOOR,
  FRONTIER_MIX_GROUP_ORDER,
  FRONTIER_MIX_GROUPS,
  FRONTIER_MIX_NEVER,
  FRONTIER_MIX_PREPRINT_MIN_SCORE,
  FRONTIER_MIX_PREPRINT_PLACES,
  FRONTIER_MIX_RULES,
  FRONTIER_MIX_SOURCE_CAP,
  FRONTIER_MIX_TOP_JOURNAL_CAP,
  FRONTIER_MIX_ZH_MARGIN,
  FRONTIER_MIX_ZH_TARGET,
  frontierMixGenre,
  frontierMixGenreFloors,
  frontierMixGenreFloorScore,
  frontierMixGroup,
  frontierMixMergeVerdict,
  frontierMixReplay,
  frontierMixSelect,
  frontierMixSourceCap,
} from './src/frontierMix.mjs'
// frontierLeadWatch — 16 exports: what the frontier feed goes looking for and when (lead triggers): the triggers and their
// shares of a day's searches, the congress calendar (`frontier-congresses.json`) and its windows, the Chinese regulatory
// and industry watch, a genre group's gap queries, the identifiers a report names, the key a query is deduplicated by, and
// what is not handed over (a result older than the plugin reads, a host it keeps refusing).
export {
  FRONTIER_CONGRESS_WINDOW_DAYS,
  FRONTIER_CONGRESSES,
  FRONTIER_LEAD_FRESH_DAYS,
  FRONTIER_LEAD_GENRE_QUERIES,
  FRONTIER_LEAD_REFUSED_DAYS,
  FRONTIER_LEAD_REFUSED_LIMIT,
  FRONTIER_LEAD_REGULATORY_WATCH,
  FRONTIER_LEAD_RESULTS_PER_QUERY,
  FRONTIER_LEAD_SHARES,
  FRONTIER_LEAD_SKIP_HOSTS,
  FRONTIER_LEAD_TRIGGERS,
  frontierActiveCongresses,
  frontierLeadSkipHost,
  frontierIdentifierLeads,
  frontierLeadPlaces,
  frontierLeadQueryKey,
} from './src/frontierLeadWatch.mjs'
// frontierTrack — c3-track 2026-10-25: 追踪, the approvals, guideline updates and congresses of 前沿动态 as views of their own: the
// approval kinds and the regulators code knows by their source's owner, the limits of the tracker extraction and its version, and
// the congress calendar's clock (on, coming or just over, in the feed's zone) with the window its items are found in.
export {
  FRONTIER_AGENCIES,
  FRONTIER_AGENCY_ALIASES,
  FRONTIER_AGENCY_REGIONS,
  FRONTIER_APPROVAL_AGENCY_KEYS,
  FRONTIER_APPROVAL_KIND_LABELS_ZH,
  FRONTIER_APPROVAL_KINDS,
  FRONTIER_CONGRESS_ITEM_DAYS,
  FRONTIER_CONGRESS_RECENT_DAYS,
  FRONTIER_CONGRESS_UPCOMING_DAYS,
  FRONTIER_TRACK_APPROVAL_DAYS,
  FRONTIER_TRACK_LIMITS,
  FRONTIER_TRACK_PAGE,
  FRONTIER_TRACK_VERSION,
  frontierAgencyByKey,
  frontierAgencyOfOwner,
  frontierCongressById,
  frontierCongressCode,
  frontierCongressItemWindow,
  frontierCongressRecapDays,
  frontierCongressStatus,
  frontierCongressSummary,
  frontierDayIn,
  frontierDaysBetween,
  frontierQuoteNamesAgency,
  frontierShiftDay,
} from './src/frontierTrack.mjs'
/** @typedef {import('./src/frontierTrack.mjs').FrontierApprovalKind} FrontierApprovalKind */
/** @typedef {import('./src/frontierLeadWatch.mjs').FrontierCongress} FrontierCongress */
// frontierTopics — 20 exports: hot-event topics of 前沿动态 (owner 2026-10-25): the fields a hot event comes from and their
// labels, the hot lists it is first seen on, a topic's states, its items' roles and origins, the evidence programme's states
// for it, the limits it lives within, and the outside-event trigger's pure decisions (a candidate, a surge, the title key,
// an item's role, the names a text holds).
export {
  FRONTIER_HOT_BOARDS,
  FRONTIER_TOPIC_BACKGROUND_DAYS,
  FRONTIER_TOPIC_CANDIDATE,
  FRONTIER_TOPIC_DOMAIN_LABELS_ZH,
  FRONTIER_TOPIC_DOMAINS,
  FRONTIER_TOPIC_EVIDENCE_GENRES,
  FRONTIER_TOPIC_ITEM_ROLES,
  FRONTIER_TOPIC_ITEM_VIA,
  FRONTIER_TOPIC_LIMITS,
  FRONTIER_TOPIC_MIN_CONFIDENCE,
  FRONTIER_TOPIC_PROGRAMME_STATES,
  FRONTIER_TOPIC_STATUSES,
  FRONTIER_TOPIC_SURGE,
  frontierHotTitleKey,
  frontierTopicItemRole,
  frontierTopicNamesIn,
  frontierTopicSurge,
  isFrontierTopicDomain,
} from './src/frontierTopics.mjs'
/** @typedef {import('./src/frontierTopics.mjs').FrontierTopicDomain} FrontierTopicDomain */
// evidenceZoneTopics — 24 exports: the topic zones of 证据专区 (owner 2026-10-29): the zone types, perspectives, lifecycles, an
// item's roles and states on a zone, the overview's modules with their per-type order and limits, the guidance the model is given
// for a zone's width (never a rule code enforces), the bounds of a definition and its shape check, and which items are 重要更新.
export {
  EVIDENCE_ZONE_CHANGE_KINDS,
  EVIDENCE_ZONE_CONGRESS_WINDOW,
  EVIDENCE_ZONE_DEFINITION_VERSION,
  EVIDENCE_ZONE_GUIDANCE,
  EVIDENCE_ZONE_ITEM_STATES,
  EVIDENCE_ZONE_ITEM_VIAS,
  EVIDENCE_ZONE_LIFECYCLES,
  EVIDENCE_ZONE_LIMITS,
  EVIDENCE_ZONE_MODULE_LABELS_ZH,
  EVIDENCE_ZONE_MODULE_ORDER,
  EVIDENCE_ZONE_MODULE_RULES,
  EVIDENCE_ZONE_MODULES,
  EVIDENCE_ZONE_PERSPECTIVE_LABELS_ZH,
  EVIDENCE_ZONE_PERSPECTIVES,
  EVIDENCE_ZONE_RELEVANCE,
  EVIDENCE_ZONE_ROLE_LABELS_ZH,
  EVIDENCE_ZONE_ROLES,
  EVIDENCE_ZONE_TYPE_LABELS_ZH,
  EVIDENCE_ZONE_TYPES,
  evidenceZoneBand,
  evidenceZoneIsKeyUpdate,
  evidenceZoneModuleOrder,
  evidenceZoneRole,
  normalizeEvidenceZoneDefinition,
} from './src/evidenceZoneTopics.mjs'
/** @typedef {import('./src/evidenceZoneTopics.mjs').EvidenceZoneType} EvidenceZoneType */
/** @typedef {import('./src/evidenceZoneTopics.mjs').EvidenceZonePerspective} EvidenceZonePerspective */
/** @typedef {import('./src/evidenceZoneTopics.mjs').EvidenceZoneRole} EvidenceZoneRole */
/** @typedef {import('./src/evidenceZoneTopics.mjs').EvidenceZoneModule} EvidenceZoneModule */
/** @typedef {import('./src/evidenceZoneTopics.mjs').EvidenceZoneDefinition} EvidenceZoneDefinition */
// projectCard — the slots a project's memory is read in: six general ones for any kind of
// work, the clinical elements as an extension written only when a study was described,
// `project.ext.<name>` for the extras of other kinds of work, and the one check on a
// value that has a shape: a project's field, an open vocabulary of up to three phrases.
export {
  PROJECT_CARD_CLINICAL_SLOTS,
  PROJECT_CARD_EXTENSION_LABELS_ZH,
  PROJECT_CARD_EXTENSION_NAME_MAX,
  PROJECT_CARD_EXTENSION_PREFIX,
  PROJECT_CARD_EXTENSION_ROWS_MAX,
  PROJECT_CARD_EXTENSION_VALUE_MAX,
  PROJECT_CARD_GENERAL_SLOTS,
  PROJECT_CARD_KEY_PREFIX,
  PROJECT_CARD_SLOTS,
  PROJECT_CARD_SLOT_LABELS_ZH,
  PROJECT_FIELD_MAX,
  PROJECT_FIELD_PHRASE_MAX,
  canonicalProjectField,
  isProjectCardKey,
  projectCardExtensionOfKey,
  projectCardExtensionValueFits,
  projectCardKey,
  projectCardSlotOfKey,
} from './src/projectCard.mjs'
// frontierSelection — 12 exports: what makes an item fit for 精选 in the parts code decides: the ceilings a fixed fact puts on the
// model's scores (`frontier-selection.json`), the republishers that take no floor place, and the rare practice-changing label's
// limits and admission (c3-select, 2026-10-25).
export {
  FRONTIER_PRACTICE_ELIGIBLE,
  FRONTIER_PRACTICE_LIMITS,
  FRONTIER_REPUBLISHERS,
  FRONTIER_SCORE_TIERS,
  frontierFloorEligible,
  frontierPracticeAdmissible,
  frontierPracticeAdmit,
  frontierPracticeCap,
  frontierPracticeReason,
  frontierRepublisher,
  frontierScoreCeilings,
  frontierScoreTier,
} from './src/frontierSelection.mjs'
// frontierSourceNames — 3 exports: what a reader calls a source — the
// institution, by the registry's owner entity, never the feed or interface the
// plugin reads it through (the table is `frontier-source-names.json`).
export {
  FRONTIER_SOURCE_DISPLAY_NAMES,
  frontierIsStreamSource,
  frontierSourceDisplayName,
} from './src/frontierSourceNames.mjs'
// geoVocabulary — 84 exports: 「循证 GEO」's closed vocabularies (pools, engines,
// steps, measurement and error states, source and article words, order and
// ledger states, the social channel, the runtime tools' words), their Chinese
// labels, the metric ids the platform's own views read, the one
// publishability rule the content store, the orchestrator and the market share,
// and the sentence a programme run is asked in (`geoVisibleQuestion`).
export {
  GEO_ARMS,
  GEO_ARM_METRIC_ID,
  GEO_ARTICLE_GATES,
  GEO_ARTICLE_LAYERS,
  GEO_ARTICLE_LAYER_LABELS_ZH,
  GEO_ARTICLE_SAFETY,
  GEO_ARTICLE_STATUSES,
  GEO_CITATION_SUPPORTS,
  GEO_SPECIFIED_TOPICS,
  GEO_STATEMENT_TOPICS,
  GEO_STATEMENT_TOPIC_LABELS_ZH,
  GEO_ABILITIES,
  GEO_ARTICLE_REFERENCE_STATUSES,
  GEO_MEMBER_ROLES,
  GEO_MEMBER_ROLE_LABELS_ZH,
  GEO_ROLE_ABILITIES,
  geoAbilitiesOf,
  geoRoleAllows,
  GEO_PLACEMENT_LABELS,
  GEO_PLACEMENT_LABELS_ZH,
  GEO_AUDIENCES,
  GEO_CELL_STATUSES,
  GEO_CLAIM_SOURCE_KINDS,
  GEO_CLAIM_STATUSES,
  GEO_COVERAGE_DAYS_MAX,
  GEO_COVERAGE_DAYS_MIN,
  GEO_COVERAGE_DAY_OPTIONS,
  GEO_DATA_TYPES,
  GEO_DEFAULT_ENGINES,
  GEO_ENGINES,
  GEO_ENGINE_LABELS_ZH,
  GEO_ERROR_ACTIONS,
  GEO_ERROR_STABILITIES,
  GEO_ERROR_STATUSES,
  GEO_ERROR_TYPES,
  GEO_ERROR_TYPE_LABELS_ZH,
  GEO_EXPORT_KINDS,
  GEO_FAILURE_MODES,
  GEO_FAILURE_MODE_LABELS_ZH,
  GEO_GAP_CLASSES,
  GEO_GAP_CLASS_LABELS_ZH,
  GEO_GROUP_SIGNALS,
  GEO_IDENTITY_STATUSES,
  GEO_LEDGER_KINDS,
  GEO_MEDIA_TYPES,
  GEO_METRIC_LABELS_ZH,
  GEO_METRIC_UNITS,
  GEO_METRIC_ROW_SCOPES,
  geoMetricId,
  geoMetricName,
  geoMetricUnit,
  GEO_ARTICLE_CHANNELS,
  GEO_ARTICLE_CHANNEL_LABELS_ZH,
  GEO_ACTION_KINDS,
  GEO_ACTION_KIND_LABELS_ZH,
  GEO_ACTION_STATUSES,
  GEO_ACTION_STATUS_LABELS_ZH,
  GEO_ACTION_PROMISES,
  GEO_ACTION_PROMISE_LABELS_ZH,
  GEO_ACTION_SOURCE_CHOICES,
  GEO_ACTION_CHECKS,
  GEO_PROMISE_CEILINGS,
  GEO_NEEDS_YOU_KINDS,
  GEO_MIN_CELL_SAMPLES,
  GEO_ORDER_CANCELLABLE_STATES,
  GEO_ORDER_OPEN_STATES,
  GEO_ORDER_STATES,
  GEO_OVERVIEW_METRICS,
  GEO_OWNED_LINK_PLATFORMS,
  GEO_OWNED_LINK_PLATFORM_LABELS_ZH,
  GEO_OWNED_LINK_STATUSES,
  GEO_POOLS,
  GEO_POOL_LABELS_ZH,
  GEO_PROBE_JOB_STATUSES,
  GEO_PROJECT_STATUSES,
  GEO_QUESTION_KINDS,
  GEO_QUESTION_PLATFORMS,
  GEO_READ_WHATS,
  GEO_READ_WHAT_LABELS_ZH,
  GEO_RECONCILIATION_STATUSES,
  GEO_ROUND_KINDS,
  GEO_ROUND_KIND_LABELS_ZH,
  GEO_ROUND_STATUSES,
  GEO_RX_CLASSES,
  GEO_SEVERITIES,
  GEO_SNAPSHOT_STATUSES,
  GEO_SOCIAL_EXCERPT_MAX_CHARS,
  GEO_SOCIAL_PLATFORMS,
  GEO_SOCIAL_PLATFORM_LABELS_ZH,
  GEO_SOCIAL_SORTS,
  GEO_SOCIAL_STATUSES,
  GEO_SOURCE_ATTRIBUTES,
  GEO_SOURCE_KINDS,
  GEO_SOURCE_KIND_LABELS_ZH,
  GEO_SOURCE_LAYERS,
  GEO_SOURCE_LAYER_LABELS_ZH,
  GEO_SOURCE_RELATIONSHIPS,
  GEO_SOURCE_RELATIONSHIP_LABELS_ZH,
  GEO_STATEMENT_VERDICTS,
  GEO_STEPS,
  GEO_STEP_ACTION_LABELS_ZH,
  GEO_STEP_LABELS_ZH,
  GEO_STEP_STATUSES,
  GEO_TARGET_DATA_TYPES,
  GEO_TIERS,
  GEO_TOPUP_STATUSES,
  GEO_URGENT_SEVERITIES,
  GEO_VIEW_METRIC_IDS,
  GEO_VOCABULARIES,
  GEO_WRITE_WHATS,
  GEO_WRITE_WHAT_LABELS_ZH,
  geoArticlePublishable,
  geoSpecifiedInfoAccuracy,
  geoVisibleQuestion,
  geoVisibleQuestionOfReason,
  isGeoValue,
} from './src/geoVocabulary.mjs'
// geoMetrics — 「循证 GEO」's metric table (the owner's
// geo-skills metrics.yaml as `geo/metrics.json`, with its constants and their
// provenance), the probe sanity markers (`geo/sanity.json`), and the pure
// computation — per-scope cells with Wilson intervals and the no-fake-number
// statuses, the composite index with its redistribution declared, the noise
// band, the rolling trend, the net effect, the two hard lines and the
// T/CAACCHINA names; CPython-exact rounding and summation, so a number here
// equals the owner's tooling to the last digit. The pool and engine
// vocabularies are geoVocabulary's.
export {
  GEO_METRICS,
  GEO_MEASUREMENT_METHOD_VERSION,
  geoAnswerAccuracy,
  geoJudgementCoverage,
  GEO_METRIC_IDS,
  GEO_METRIC_POOL_IDS,
  GEO_METRIC_SCOPES,
  GEO_PROBE_SANITY,
  canonicalGeoUrl,
  computeGeoMetrics,
  computeGvi,
  geoCellRows,
  geoMetricMembers,
  geoCitationDomain,
  geoCitationHost,
  geoConstant,
  geoMetricDefinition,
  hardLines,
  isOurCitation,
  netEffect,
  noiseBand,
  pythonRound,
  pythonSum,
  rollingTrend,
  standardName,
  wilsonInterval,
} from './src/geoMetrics.mjs'
// geoCoverage — 5 exports: what a 「循证 GEO」 reading was measured over (the engines that answered, the question set and its
// pools, the probe surface) as one comparable key, and the rule that two readings are compared only when their keys are equal.
export {
  geoCoverageDifference,
  geoCoverageKey,
  geoCoverageStatement,
  geoSurfaceKey,
  parseGeoCoverageKey,
} from './src/geoCoverage.mjs'
// geoActions — the action read model of 「循证 GEO」, once: what is being done for each question group and what came of it, derived
// from rows the caller read (no I/O). A group's reading is k of n and a state — no rate below the platform's floor of 30 answers —
// the target is the chosen tier's row for the group's pool, "did it work" is the arms' net effect, and the status is the furthest
// stage reached (the 8-week stale rule the orchestrator also reads). The page, `geo_read actions`, the weekly report and the
// scheduler share these functions.
export {
  GEO_ACTIONS_READ_CHARS,
  GEO_ACTION_QUESTIONS,
  GEO_ACTION_READ_METRICS,
  GEO_ACTION_SERIES_POINTS,
  GEO_ACTION_SOURCES,
  GEO_STALE_PLACEMENT_WEEKS,
  deriveGeoActions,
  geoActionEntry,
  geoActionKey,
  geoActionNotices,
  geoActionSentence,
  geoErrorsByClaim,
  geoExpectedMetrics,
  geoGroupReading,
  geoChoiceEffects,
  geoGroupShort,
  geoLeanAction,
  geoLeanActionsPage,
  geoNeedsYou,
  geoPlacementStale,
  geoPoolTarget,
  geoStepSummary,
  geoTextKey,
  parseGeoActionKey,
} from './src/geoActions.mjs'
export { frontierNoticeTarget, frontierNoticeHref, FRONTIER_ARRIVAL } from './src/frontierPresentation.mjs';
export { shareNoticeHref } from './src/shareNotice.mjs';

export { agendaLocalDate, DISPLAY_TIME_ZONE } from './src/displayDate.mjs'

// vcrVocabulary — 138 exports: 「虚拟临床研究」's closed vocabularies (nine value sources, three scientific
// conclusions, review states, missing reasons, intended uses, model risk and
// the study's seven steps and tabs)
export {
  VCR_ACTIONS,
  VCR_ACTION_LABELS_ZH,
  VCR_ANALYSIS_TABLES,
  VCR_ANALYSIS_TABLE_LABELS_ZH,
  VCR_ASSUMPTION_KEY,
  VCR_ASSUMPTION_KEY_PATTERN,
  VCR_ASSUMPTION_SOURCE_KINDS,
  VCR_ASSUMPTION_SOURCE_KIND_LABELS_ZH,
  VCR_BOOTSTRAP_MIN,
  VCR_CAPABILITIES,
  VCR_COLUMN_SOURCES,
  VCR_COLUMN_SOURCE_EXPORT,
  VCR_COMPARABILITY_DIMENSIONS,
  VCR_COMPARABILITY_DIMENSION_LABELS_ZH,
  VCR_COMPARATOR_ROUTES,
  VCR_COMPARATOR_ROUTE_LABELS_ZH,
  VCR_CONCLUSIONS,
  VCR_CONCLUSION_LABELS_ZH,
  VCR_COUNT_KEYS,
  VCR_COUNT_LABELS_ZH,
  VCR_COX_FEW_EVENTS,
  VCR_CRITERION_STATES,
  VCR_CRITERION_STATE_LABELS_ZH,
  VCR_CRITERION_TYPES,
  VCR_CRITERION_TYPE_LABELS_ZH,
  VCR_DATA_TIERS,
  VCR_DATA_TIER_LABELS_ZH,
  VCR_DATA_TIER_UNLOCKS_ZH,
  VCR_DEFAULT_ESTIMAND,
  VCR_DISTRIBUTIONS,
  VCR_E10_CONDITIONS,
  VCR_E10_CONDITION_LABELS_ZH,
  VCR_ELIGIBILITY_SUMMARIES,
  VCR_ELIGIBILITY_SUMMARY_LABELS_ZH,
  VCR_ENDPOINT_TYPES,
  VCR_ENDPOINT_TYPE_LABELS_ZH,
  VCR_ENROLLMENT_KINDS,
  VCR_ESS_FLOOR,
  VCR_ESTIMANDS,
  VCR_ESTIMAND_LABELS_ZH,
  VCR_EXPORT_KINDS,
  VCR_RUN_EXPORT_KINDS,
  VCR_FIELD_ROLES,
  VCR_EXPORT_KIND_LABELS_ZH,
  VCR_FOLLOWUP_KINDS,
  VCR_FOLLOWUP_KIND_LABELS_ZH,
  VCR_HUMAN_STOPS,
  VCR_HUMAN_STOP_LABELS_ZH,
  VCR_INTENDED_USES,
  VCR_INTENDED_USE_LABELS_ZH,
  VCR_INTERVAL_KINDS,
  VCR_INTERVAL_KIND_LABELS_ZH,
  VCR_JOB_KINDS,
  VCR_RETIRED_JOB_KINDS,
  VCR_JOB_STATES,
  VCR_JOB_STATE_LABELS_ZH,
  VCR_JOB_WAIT_LABELS_ZH,
  VCR_LINEAGE_NODE_KINDS,
  VCR_MAP_CONFLICT_BOUND,
  VCR_MEMBER_ROLES,
  VCR_MEMBER_ROLE_LABELS_ZH,
  VCR_RETIRED_MEMBER_ROLE_LABELS_ZH,
  VCR_MIN_CELL_SIZE,
  VCR_MISSING_REASONS,
  VCR_MISSING_REASON_LABELS_ZH,
  VCR_MATCHING_GAP_REASON_LABELS_ZH,
  VCR_MODEL_RISKS,
  VCR_MODEL_RISK_EVIDENCE,
  VCR_MODEL_RISK_LABELS_ZH,
  VCR_MODEL_TIERS,
  VCR_MODEL_TIER_LABELS_ZH,
  VCR_MODEL_TIER_USE_CEILING,
  VCR_NEGATIVE_CONTROL_CALIBRATION_MIN,
  VCR_NEGATIVE_CONTROL_VERDICTS,
  VCR_NEGATIVE_CONTROL_VERDICT_LABELS_ZH,
  VCR_NON_INDIVIDUAL_SOURCES,
  VCR_NOTIFICATION_KINDS,
  VCR_NOTIFICATION_LABELS_ZH,
  VCR_SIMULATION_NOT_EVIDENCE_ZH,
  VCR_NOT_ESTIMABLE_RULES,
  VCR_NOT_ESTIMABLE_RULE_LABELS_ZH,
  VCR_OPTIONAL_COUNT_KEYS,
  VCR_PEOPLE_COUNT_BLOCK_FIELDS,
  VCR_PEOPLE_COUNT_FIELDS,
  VCR_PEOPLE_COUNT_LINKS,
  VCR_PEOPLE_COUNT_MAP_KEYS,
  VCR_PEOPLE_COUNT_MEASURES,
  VCR_PEOPLE_COUNT_SCALAR_FIELDS,
  VCR_PEOPLE_COUNT_WITHHELD_BLOCKS,
  VCR_PEOPLE_DERIVED_MEASURES,
  VCR_PERFORMANCE_MEASURES,
  VCR_PERFORMANCE_MEASURE_LABELS_ZH,
  VCR_POOLING_METHODS,
  VCR_POOLING_METHOD_LABELS_ZH,
  VCR_POPULATION_KINDS,
  VCR_POPULATION_KIND_LABELS_ZH,
  VCR_PREMISES_DECISIVE_MAX,
  VCR_EFFECT_DISCOUNT,
  VCR_LOCAL_CALIBRATION_MIN,
  VCR_EFFECT_DISCOUNT_LABEL_ZH,
  VCR_EFFECT_DISCOUNT_LIMITS_ZH,
  VCR_PREMISE_SOURCES,
  VCR_PREMISE_SOURCE_LABELS_ZH,
  VCR_PROGNOSTIC_QUALIFICATION,
  VCR_PROGNOSTIC_QUALIFICATION_LABEL_ZH,
  VCR_TRAINED_MODEL_LABEL_ZH,
  VCR_QUALITY_CATEGORIES,
  VCR_QUALITY_CATEGORY_LABELS_ZH,
  VCR_REAL_PATIENT_SOURCES,
  VCR_RECONSTRUCTION_TOLERANCE,
  VCR_REGISTRY_ALLOCATION_LABELS_ZH,
  VCR_REGISTRY_MASKING_LABELS_ZH,
  VCR_REGISTRY_PHASE_LABELS_ZH,
  VCR_CHECK_STAGES,
  VCR_REPLICATES_ALT_MIN,
  VCR_REPLICATES_NULL_MIN,
  VCR_REPLICATES_NULL_MIN_BORROWING,
  VCR_REPLICATES_NULL_MIN_BY_USE,
  VCR_REVIEW_KINDS,
  VCR_REVIEWER_KINDS,
  VCR_REVIEW_LIFECYCLE,
  VCR_REVIEW_KIND_LABELS_ZH,
  VCR_REVIEW_STATES,
  VCR_RISK_USE_CEILING,
  VCR_ROBUSTNESS_STAGES,
  VCR_ROBUSTNESS_STAGE_LABELS_ZH,
  VCR_ROLE_ABILITIES,
  VCR_ROUTE_MIN_TIER,
  VCR_SMD_FLOOR,
  VCR_SMD_SEVERE,
  VCR_BALANCE_BANDS,
  VCR_BALANCE_BAND_LABELS_ZH,
  vcrBalanceBand,
  VCR_SOURCE_FORMATS,
  VCR_SPENDING_FUNCTIONS,
  VCR_CONFIRMATORY_DESIGNS,
  VCR_CONFIRMATORY_SPENDING,
  VCR_DOSE_DESIGNS,
  VCR_DOSE_FINDING_DESIGNS,
  VCR_BAYESIAN_DESIGNS,
  VCR_BAYESIAN_OBJECTIVES,
  VCR_SPENDING_FUNCTION_LABELS_ZH,
  VCR_STALE_REASONS,
  VCR_STALE_REASON_LABELS_ZH,
  VCR_STEPS,
  VCR_STEP_CAPABILITIES,
  VCR_STEP_LABELS_ZH,
  VCR_STEP_NEEDS,
  VCR_STEP_PRODUCTS,
  VCR_STEP_STATUSES,
  vcrStepWorkState,
  vcrStepStateLabel,
  vcrStudyWorkState,
  vcrJobWorkState,
  VCR_STUDY_STATUSES,
  VCR_STUDY_STATUS_LABELS_ZH,
  VCR_USER_STUDY_STATUSES,
  VCR_CONVERSATION_STUDY_NAME,
  VCR_CONVERSATION_TASK_NAMES_ZH,
  VCR_DRAFT_STUDY_NAME,
  VCR_LEGACY_DEFAULT_STUDY_NAME,
  VCR_STUDY_NAME_FROM_QUESTION_MAX,
  VCR_SUPPORT_CEILING,
  vcrNullReplicateFloor,
  VCR_SYNTHETIC_USES,
  VCR_SYNTHETIC_USE_LABELS_ZH,
  VCR_TABS,
  VCR_TAB_LABELS_ZH,
  VCR_RESULT_KIND_TABS,
  VCR_MATCHING_WRITE_WHATS,
  VCR_TIME_KINDS,
  VCR_TIME_KIND_LABELS_ZH,
  VCR_TRIAL_DESIGNS,
  VCR_TRIAL_DESIGN_LABELS_ZH,
  VCR_TWIN_EVIDENCE,
  VCR_TWIN_LABELS_ZH,
  VCR_VALUE_SOURCES,
  VCR_VALUE_SOURCE_LABELS_ZH,
  intendedUseCeiling,
  intendedUseCeilingDetail,
  intendedUseCeilingFor,
  missingModelEvidence,
  roleAllows,
  twinLabel,
  vcrTierIsSupported,
  vcrTierNeedsSupport,
  vcrTierOffer,
  vcrTierSupportedBy,
  useWithin,
  vcrKnown,
  vcrWeakestSource,
  VCR_STEP_ACTION_LABELS_ZH,
  VCR_WAITING_FOR_KINDS,
  VCR_RUN_PLACEMENTS,
  VCR_JOB_KIND_STEPS,
  vcrVisibleQuestion,
  VCR_MATCH_FIT_LEVELS,
  VCR_MATCH_FIT_LEVEL_LABELS_ZH,
  vcrMatchFitLevel,
  vcrMatchConfidenceLevel,
  VCR_MATCH_CONFIDENCE_LABELS_ZH,
  VCR_MATCH_STANCES,
  VCR_MATCH_STANCE_LABELS_ZH,
  VCR_MATCH_REASON_GROUP_LABELS_ZH,
  VCR_MATCH_NO_ELIGIBILITY_ZH,
  VCR_MATCH_EXPORT_FORMATS,
  VCR_MATCH_EXPORT_KINDS,
  VCR_MATCH_FAILURE_REASONS_ZH,
  VCR_MATCH_FAILURE_FALLBACK_ZH,
  vcrMatchFailureReason,
} from './src/vcrVocabulary.mjs'
export {
  VCR_APPLICABILITY_LIMITS,
  VCR_APPLICABILITY_LIMIT_LABELS_ZH,
  VCR_APPLICABILITY_NOTE_MAX,
  VCR_APPLICABILITY_STATES,
  VCR_APPLICABILITY_STATE_LABELS_ZH,
  VCR_BENCHMARK_ONLY_BASES,
  VCR_BENCHMARK_ONLY_BASIS_LABELS_ZH,
  VCR_BENCHMARK_ONLY_USE_CEILING,
  VCR_COMPARISON_CLAIMS,
  VCR_COMPARISON_CLAIM_LABELS_ZH,
  VCR_EFFECT_CARD_KEY_PATTERNS,
  VCR_EFFECT_ROLES,
  VCR_EFFECT_ROLE_LABELS_ZH,
  VCR_RESULT_CLASSES,
  VCR_RESULT_CLASS_LABELS_ZH,
  VCR_TARGET_TRIAL_COMPONENTS,
  VCR_TARGET_TRIAL_COMPONENT_LABELS_ZH,
  VCR_TARGET_TRIAL_STATUSES,
  VCR_TARGET_TRIAL_STATUS_LABELS_ZH,
  VCR_TARGET_TRIAL_TEXT_MAX,
  vcrApplicability,
  vcrApplicabilityLimits,
  vcrBalanceSentence,
  vcrBalanceVerdictOf,
  vcrBenchmarkBasis,
  vcrIsEffectCardKey,
  vcrResultClass,
  vcrResultLimits,
  vcrTargetTrial,
  vcrTargetTrialEngineItems,
  vcrTargetTrialStored,
} from './src/vcrComparability.mjs'

// vcrModelAssessment — 「虚拟临床研究」's model assessment record (ICH M15 Appendix 1: question of interest, context
// of use, model influence, consequence of a wrong decision, the model risk derived from the two, model impact,
// technical criteria, the evaluation and the outcome), and the section vocabulary of the 模型分析计划 and the
// 模型分析报告 built on it
export {
  VCR_ASSESSMENT_KEY,
  VCR_ASSESSMENT_KEY_PATTERN,
  VCR_ASSESSMENT_LIMITS,
  VCR_ASSESSMENT_RATING_FIELDS,
  VCR_ASSESSMENT_ROWS,
  VCR_ASSESSMENT_TEXT_FIELDS,
  VCR_MODEL_DOCUMENT_ATTRIBUTION_ZH,
  VCR_MODEL_DOCUMENT_KINDS,
  VCR_MODEL_DOCUMENT_SECTIONS,
  VCR_MODEL_DOCUMENT_SECTION_LABELS_ZH,
  VCR_MODEL_DOCUMENT_TITLES_ZH,
  VCR_MODEL_RISK_RULES,
  VCR_MODEL_RISK_RULE_LABELS_ZH,
  VCR_RATINGS,
  VCR_RATING_LABELS_ZH,
  normalizeVcrAssessment,
  vcrAssessmentGroups,
  vcrAssessmentIssues,
  vcrAssessmentRows,
  vcrAssessmentText,
  vcrModelDocumentTakesProse,
  vcrModelRisk,
} from './src/vcrModelAssessment.mjs'

// vcrModelInterfaces — the two model-package call shapes of plan §5.2 (baseline → outcome distribution, event
// history → N future trajectories), the second shape's card contract and the scope check over it
export {
  VCR_DEFAULT_MODEL_INTERFACE,
  VCR_EVENT_HISTORY_CARD_FIELDS,
  VCR_FORECAST_MODEL_INTERFACES,
  VCR_HORIZON_UNIT_DAYS,
  VCR_HOSTED_MODEL_INTERFACES,
  VCR_MECHANISTIC_ENGINES,
  VCR_MECHANISTIC_REQUIRED,
  VCR_MODEL_INTERFACES,
  VCR_MODEL_INTERFACE_LABELS_ZH,
  VCR_MODEL_TRIPOD_FIELDS,
  VCR_MODEL_TRIPOD_MAX_CHARS,
  vcrEventHistoryScopeIssues,
  vcrMechanisticRuntimeIssues,
  vcrModelCardIssues,
  vcrModelInterfaceOf,
  vcrModelTripod,
} from './src/vcrModelInterfaces.mjs'

// vcrModelUse — can a model be run for a question (execution issues) and what the reader is told about the answer (premises)
export {
  VCR_EXECUTION_ISSUE_CODES,
  VCR_PREDICTION_MODES,
  VCR_PREMISE_CODES,
  VCR_UNIT_DIMENSIONS,
  assessModelUse,
  vcrUnitsConvertible,
} from './src/vcrModelUse.mjs'

// vcrExperiment — the immutable experiment version record and the canonical bytes its identity is the hash of
export {
  VCR_EXPERIMENT_FIELDS,
  VCR_DESIGN_EXPERIMENT_LIMITS,
  VCR_EXPERIMENT_ALIGNED_FIELDS,
  VCR_DISEASE_EXPERIMENT_ALIGNED_FIELDS,
  VCR_DISEASE_EXPERIMENT_METHODS,
  vcrDesignExperiment,
  vcrDesignExperimentCanonical,
  vcrDiseaseHypothesis,
  vcrExperimentAlignment,
  vcrExperimentCanonical,
  vcrExperimentIssues,
  vcrExperimentRecord,
} from './src/vcrExperiment.mjs'

// vcrExperimentSearch — a bounded design-search campaign: frozen manifest, candidates, staged precision, conservative constraint verdicts, stop reasons
export {
  VCR_CAMPAIGN_FROZEN_PATHS,
  VCR_CAMPAIGN_LIMITS,
  VCR_CAMPAIGN_METHODS,
  VCR_CAMPAIGN_SCHEMA_VERSION,
  VCR_CAMPAIGN_STOP_REASONS,
  VCR_CONSTRAINT_KINDS,
  VCR_CONSTRAINT_OPS,
  VCR_CONSTRAINT_STATUSES,
  VCR_EVALUATION_PURPOSES,
  VCR_SCREENING,
  vcrBetaQuantile,
  vcrCampaignAdvance,
  vcrCampaignAnalyticScenario,
  vcrCampaignCandidates,
  vcrCampaignCanonical,
  vcrCampaignDrawKey,
  vcrCampaignInitialState,
  vcrCampaignManifest,
  vcrCampaignRecord,
  vcrCampaignSeed,
  vcrCampaignUnit,
  vcrCampaignVerdict,
  vcrCandidateScenario,
  vcrCandidateVerdicts,
  vcrClopperPearson,
  vcrEvaluationContrast,
  vcrEvaluationMeasure,
  vcrJudgeConstraint,
  vcrNominalErrorControl,
  vcrNormalQuantile,
  vcrRegularizedBeta,
  vcrScenarioDerivedMeasures,
  VCR_EXACT_CALIBRATIONS,
  VCR_CAMPAIGN_ALPHA_SEARCH_METHODS,
  VCR_CAMPAIGN_ALPHA_PATH,
} from './src/vcrExperimentSearch.mjs'

// vcrTimeUnits — the one closed table of time units (the model cards' horizon table), the spellings a source writes them in, and
// the conversions: evidence in mixed units is converted before it is pooled, and a scenario's unit is stated, taken from its
// evidence, or months
export {
  VCR_DEFAULT_TIME_UNIT,
  VCR_TIME_UNITS,
  vcrCommonTimeUnit,
  vcrConvertTime,
  vcrTimeUnitOf,
  vcrTimeUnitPeriodsPerYear,
} from './src/vcrTimeUnits.mjs'

// vcrSynthesisLimits — what an empirical synthesis can finish inside a job's CPU budget (a measured cost model) and the sentence that
// names what to change when it cannot; the copies the engine makes (at least five)
export {
  VCR_ENGINE_CPU_CEILING_SECONDS,
  VCR_ENGINE_CPU_STOP_SHARE,
  VCR_SYNTHPOP_COPIES,
  VCR_SYNTHPOP_COST,
  vcrSynthpopBudgetSeconds,
  vcrSynthpopEstimateSeconds,
  vcrSynthpopCalibrationSeconds,
  VCR_SYNTHPOP_CALIBRATION_COST,
  vcrSynthpopFeasibility,
  vcrSynthpopHelpNotes,
} from './src/vcrSynthesisLimits.mjs'

// vcrSchedule — a protocol's schedule of activities and a study's regulatory-contact log: the limits of both, what a schedule adds
// up to, the visit times a virtual-patient trajectory may take from it and how a day and a window read
export {
  VCR_REGULATORY_LIMITS,
  VCR_SOA_LIMITS,
  VCR_SOA_TIME_UNITS,
  VCR_SOA_TRAJECTORY_MAX_VISITS,
  soaDayText,
  soaSummary,
  soaVisitTimes,
  soaWindowText,
} from './src/vcrSchedule.mjs'

// vcrSuppression — 3 exports: small-cell suppression for everything a model may read: every people-count
// below the floor, in any shape the stores produce
export {
  VCR_CELL_IDENTITY_KEYS,
  hiddenSet,
  suppressForModel,
} from './src/vcrSuppression.mjs'

// vcrIdentifierSuggestions — 6 exports: the identifiers of closed formats in a patient record (resident identity number with its
// checksum, mobile number, record number after its label, date) as spans a reviewer may accept; never applied, no date shifted
export {
  VCR_IDENTIFIER_FORMATS,
  VCR_IDENTIFIER_KINDS,
  VCR_IDENTIFIER_SUGGESTION_LIMIT,
  isResidentIdNumber,
  maskIdentifierSpans,
  suggestIdentifierSpans,
} from './src/vcrIdentifierSuggestions.mjs'

// vcrPopulationProfile — 4 exports: the profile block of a generated population (scenario, literature,
// empirical synthetic) the 人群 tab draws, and its validator
export {
  VCR_PROFILE_CONTINUOUS_FIELDS,
  VCR_PROFILE_HISTOGRAM_BINS,
  VCR_PROFILE_KINDS,
  validatePopulationProfile,
} from './src/vcrPopulationProfile.mjs'

// vcrRules — 16 exports: the two closed rule grammars 「虚拟临床研究」 uses instead of code: row rules over table
// columns (three-valued, Kleene) and eligibility requirements over dated facts,
// with their limits, validators and the row-rule evaluator the parity fixture pins
export {
  VCR_REQUIREMENT_AGGREGATES,
  VCR_REQUIREMENT_NODE_FIELDS,
  VCR_REQUIREMENT_CONTRACT,
  VCR_ELAPSED_COMPARATORS,
  VCR_REQUIREMENT_COMPARATORS,
  VCR_REQUIREMENT_LIMITS,
  VCR_REQUIREMENT_OPS,
  VCR_REQUIREMENT_VARIABLE_PATTERN,
  VCR_ROW_RULE_COLUMN_PATTERN,
  VCR_ROW_RULE_COMPARATORS,
  VCR_ROW_RULE_LIMITS,
  VCR_ROW_RULE_OPS,
  VCR_ROW_RULE_ORDERING_COMPARATORS,
  evaluateRowRule,
  evaluateRowRuleColumn,
  findExpressionFields,
  validateNamedRules,
  validateRequirement,
  validateRowRule,
} from './src/vcrRules.mjs'

// vcrKnowledgePack — 25 exports: 「虚拟临床研究」's disease knowledge pack: the contract a pack is written to
// (sections, closed licence and code-system tables, restricted sources), its validator at two levels, and
// the pure readers a page and a tool use (entry sources, summary, name search, concept-to-column mapping)
export {
  VCR_PACK_CODE_SYSTEMS,
  VCR_PACK_ID_PATTERN,
  VCR_PACK_LEVELS,
  VCR_PACK_LICENCES,
  VCR_PACK_LIMITS,
  VCR_PACK_MAPPING_TYPES,
  VCR_PACK_REFUSED_CODE_SYSTEMS,
  VCR_PACK_RESTRICTED_SOURCES,
  VCR_PACK_SCHEMA,
  VCR_PACK_SECTIONS,
  VCR_PACK_SECTION_LABELS_ZH,
  VCR_PACK_STATUSES,
  VCR_PACK_TERM_KINDS,
  VCR_PACK_USE_CLASSES,
  validateKnowledgePack,
  vcrPackConceptColumns,
  vcrPackEntrySources,
  vcrPackMatchesName,
  vcrPackRestrictedSource,
  vcrPackSummary,
  vcrRemapRowRuleColumns,
  vcrRequirementVariables,
  vcrRowRuleColumns,
  vcrSuggestColumnRemap,
} from './src/vcrKnowledgePack.mjs'

// vcrKnowledgePackData — 1 export: the curated packs that ship with the platform, validated on import
export {
  VCR_SHIPPED_PACKS,
} from './src/vcrKnowledgePackData.mjs'

// vcrEngineJob — 28 exports: the engine protocol: a frozen scenario, its canonical bytes, the replicate
// arithmetic behind every Monte-Carlo standard error, the input kinds a caller
// and the control plane may write, and the validators the control plane and
// `vcr-engine` both run
export {
  VCR_CALLER_SNAPSHOT_KIND,
  VCR_COLUMN_SOURCE_LIMITS,
  VCR_DESIGN_SUPPORT,
  VCR_CONFIRMATORY_SUPPORT,
  VCR_ENGINE_METHODS,
  VCR_ENGINE_METHOD_IDS,
  VCR_ENGINE_PROTOCOL_VERSION,
  VCR_ENGINE_TABLE_INPUT_KINDS,
  VCR_INPUT_KINDS,
  VCR_JOB_FIELDS,
  VCR_JOB_METHODS,
  VCR_LOCATION_LIMITS,
  VCR_MAX_REPLICATES,
  VCR_CALLER_INPUT_KEYS,
  VCR_ENGINE_LINEAGE_INPUT_KEYS,
  VCR_ENGINE_TABLE_INPUT_KEYS,
  VCR_INDIVIDUAL_INPUT_SOURCES,
  VCR_OBSERVED_ONLY_METHODS,
  VCR_PATIENT_LEVEL_JOB_KINDS,
  VCR_PATTERNS,
  VCR_SCENARIO_SCHEMAS,
  VCR_VERSIONED_INPUT_KINDS,
  canonicalScenarioJson,
  mcseOf,
  replicateFloor,
  replicatePlan,
  replicatesForMcse,
  validateCallerInputs,
  validateCounts,
  validateEngineJob,
  validateEngineResult,
  vcrBorrowsExternally,
  vcrIsNullScenario,
  vcrLocationIsValid,
  vcrReplicateFloorFor,
  vcrReplicatePlanFor,
  vcrResultOutputPayload,
} from './src/vcrEngineJob.mjs'

// vcrEvidencePriors — empirical priors for the heterogeneity of a pooling and the reference mixture of the trials of the Cochrane Database,
// with the place in each paper every number was read at (algorithm round E7, E8)
export {
  VCR_BARTOS_2023_EFFECT_SCALES,
  VCR_BARTOS_2023_EFFECT_SCALE_LABELS_ZH,
  VCR_BARTOS_2023_PRIORS,
  VCR_BARTOS_2023_SOURCE,
  VCR_TURNER_2015_GENERIC,
  VCR_TURNER_2015_PRIORS,
  VCR_TURNER_2015_SOURCE,
  VCR_TURNER_COMPARISONS,
  VCR_TURNER_COMPARISON_LABELS_ZH,
  VCR_TURNER_OUTCOMES,
  VCR_TURNER_OUTCOME_LABELS_ZH,
  VCR_VAN_ZWET_2023_MIXTURE,
  VCR_VAN_ZWET_2023_SOURCE,
  VCR_VAN_ZWET_2023_TABLE_2,
  VCR_VAN_ZWET_2023_TABLE_3,
} from './src/vcrEvidencePriors.mjs'

// vcrSuccessRates — historical success rates of clinical development, BIO 2011-2020 and Wong 2019 side by side (algorithm round E6)
export {
  VCR_BIO_2011_2020,
  VCR_SUCCESS_RATE_AREAS,
  VCR_SUCCESS_RATE_PHASES,
  VCR_SUCCESS_RATE_PHASE_LABELS_ZH,
  VCR_SUCCESS_RATE_SOURCES,
  VCR_WONG_2019,
  VCR_WONG_2019_GROUP_LABELS_ZH,
  vcrSuccessRates,
} from './src/vcrSuccessRates.mjs'

// vcrValueConsistency — do the numbers an extraction carries agree with each other (interval symmetry, p against interval, counts against rate,
// arms against total); a pure function whose findings are advice, never a refusal (algorithm round E2)
export {
  P_LEVELS,
  extractedValueConsistency,
  printedHalfUnit,
} from './src/vcrValueConsistency.mjs'

// vcrScenarioSchemas — 4 exports: the walker that checks a scenario against its method's schema, and the two tables of
// which analysis a design may run
export {
  VCR_SINGLE_ARM_ANALYSIS_METHODS,
  VCR_TWO_ARM_ANALYSIS_METHODS,
  validateScenario,
  vcrAppliedDefaults,
  vcrEvaluationAllowed,
  vcrNoClosedFormFields,
  vcrNullTruth,
  whenHolds,
} from './src/vcrScenarioSchemas.mjs'

// vcrScenarioDescriptive — 3 exports: the closed list of keys that only describe what the engine does anyway, taken out of a scenario
// before it is checked and hashed, and the lists whose entries may carry a display label
export {
  VCR_DESCRIPTIVE_SCENARIO_KEYS,
  VCR_LABELLED_SCENARIO_LISTS,
  vcrNormalizeScenarioKeys,
} from './src/vcrScenarioDescriptive.mjs'

// vcrWriteWords — 5 exports: the closed words of a write's fields with what each means, and the near-miss spellings that mean exactly one
// of them (read as that one, and said), so a spelling costs no round
export {
  VCR_WRITE_WORDS,
  vcrNormalizeWriteRow,
  vcrReadWord,
  vcrWordKey,
  vcrWordList,
} from './src/vcrWriteWords.mjs'

// vcrScenarioHelp — 10 exports: what a model is given to write a scenario from, rendered from the schemas above
// (`runtime/mcp/evimed-research/vcr_scenario_help.json` is generated from it), and the keys read inside a node
export {
  VCR_RUN_SCENARIO_FIELDS,
  VCR_MINIMAL_TEMPLATES,
  VCR_SCENARIO_EXAMPLES,
  VCR_SCENARIO_HELP_VERSION,
  vcrScenarioChildKeys,
  vcrScenarioHelp,
  vcrScenarioParentOf,
  vcrRowRole,
  vcrScenarioRows,
  VCR_FORECAST_FIELD_NOTES,
} from './src/vcrScenarioHelp.mjs'

// vcrLineage — 8 exports: lineage: which results a changed input makes stale, and whether a
// countersignature still holds
export {
  VCR_HEAVY_NODE_KINDS,
  VCR_LIGHT_NODE_KINDS,
  affectedNodes,
  lineageImpact,
  lineageNode,
  parseLineageNode,
  recomputePlan,
  reviewStateFor,
} from './src/vcrLineage.mjs'

// vcrContracts — 14 exports: the five 「虚拟临床研究」 contracts' own findings — all advisory
export {
  VCR_BACKSTAGE_FILES,
  VCR_CHECK_IDS,
  VCR_CRITERIA_FILE,
  VCR_PACKAGE_FILE,
  VCR_RESULTS_FILE,
  VCR_SIMULATION_FILE,
  proseNumbers,
  resultNumbers,
  vcrCohortFindings,
  vcrComparatorFindings,
  vcrSimulationReportFindings,
  vcrStudyPackageFindings,
} from './src/vcrContracts.mjs'

export { DOCUMENT_EXPORT_VERSION, DOCUMENT_RENDERER_VERSION, DOCUMENT_REPORT_EXPORT_FORMATS, DOCUMENT_EXPORT_FORMATS, DOCUMENT_EXPORT_MIME, DOCUMENT_EXPORT_ERROR_MESSAGES, documentExportFormats, documentExportDigest } from "./src/documentExport.mjs";

// numberBinding — the one mechanism by which a number in a report is resolved from a result, not typed (plan 2026-10-02 §11.3 N06;
// lifted out of the 「虚拟临床研究」 renderer, which keeps its own issue codes and sentences).
export {
  NUMBER_FORMATS,
  NUMBER_REFERENCE_PATTERN,
  NUMBER_UNCOMPUTED,
  NUMBER_UNIT_FORMATS,
  NUMBER_UNPARSED_PATTERN,
  formatNumberValue,
  readNumberPath,
  renderNumberTemplate,
  resolveNumberPath,
  typedNumberSpans,
  typedNumbersOf,
} from './src/numberBinding.mjs'

// producerSnapshot — what produced a result version's bytes: script/method identity, input versions, environment facts,
// and, as a closed list, what the platform did not observe (plan 2026-10-02 §11.3 N06).
export {
  PRODUCER_SNAPSHOT_KINDS,
  REPRODUCTION_STATES,
  SNAPSHOT_ORIGINS,
  SNAPSHOT_UNKNOWNS,
  authoredSnapshot,
  engineJobSnapshot,
  isCodePath,
  methodIdentityFromResult,
  projectProducerSnapshot,
  renderSnapshot,
  skillScriptSnapshot,
  snapshotGaps,
  unobservedSnapshot,
} from './src/producerSnapshot.mjs'

// valueBindings — each number a report, table or figure prints, bound to the calculation version, key, unit and format
// it came from; what binds no value is labelled unbound, never withheld (plan 2026-10-02 §11.3 N06).
export {
  MATCHED_BINDING_FORMAT,
  NUMBER_BINDING_VERSION,
  RESULT_LINEAGE_LIMITS,
  UNBOUND_REASONS,
  VALUE_BINDING_BASES,
  VALUE_BINDING_STATUSES,
  applyBindingFormat,
  bindPrintedNumbers,
  bindableKind,
  bindingGaps,
  bindingSources,
  changeImpact,
  emptyValueBindings,
  flattenMachineValues,
  locatorIndex,
  printedNumberWords,
  projectValueBindings,
  renderWithBindings,
  valueBindingRecord,
  valueBindingStatus,
} from './src/valueBindings.mjs'

// resultCorrection — a correction made through the anchored revision, as a fact about two immutable result versions:
// the pair, what differs between them, the researcher's words and who generated the successor (plan §11.3 N12).
export {
  RENDERING_FORMATS,
  RESULT_CORRECTION_ANCHOR_KINDS,
  RESULT_CORRECTION_DETAIL_BYTES,
  RESULT_CORRECTION_KINDS,
  RESULT_CORRECTION_STATES,
  RESULT_CORRECTION_VERSION,
  correctionCalculations,
  correctionEffects,
  fitResultCorrection,
  projectCorrectionOutcome,
  projectResultCorrection,
  renderingFormat,
} from './src/resultCorrection.mjs'

// resultPackage — the selected research package: its omission and exclusion vocabulary, the credential check that keeps
// a secret out of its bytes, and the execution, verification and reproduction records beside its files (plan §11.3 N16).
export {
  RESULT_PACKAGE_EXCLUSIONS,
  RESULT_PACKAGE_FILE_ROLES,
  RESULT_PACKAGE_FORMAT,
  RESULT_PACKAGE_OMISSION_REASONS,
  RESULT_PACKAGE_RECORD_FILES,
  RESULT_PACKAGE_SCAN_LIMIT_BYTES,
  RESULT_PACKAGE_VERSION,
  credentialShapedText,
  executionRecord,
  omissionReason,
  packageCompleteness,
  packageCorrection,
  packageCredentialScan,
  packageReplay,
  pinnedRequirements,
  reproductionRecord,
  verificationRecord,
} from './src/resultPackage.mjs'

export { RESULT_PRODUCER_KINDS, RESULT_INPUT_KINDS, RESULT_AVAILABILITY, isResultDigest, normalizeResultPath, projectResultInput, projectResultVersion, projectResultMethod, resultMethodDifference, validateResultAnchor, resultVersionDifference } from "./src/resultProvenance.mjs";
export { RESULT_R_REPLAY_METHOD_KINDS, RESULT_REPLAY_METHODS, compareResultNumbers } from "./src/resultReplay.mjs";
export { RESEARCH_BILLING_VERSION, RESEARCH_BILLING_VERSION_WHOLE_CREDIT, RESEARCH_BILLING_VERSIONS, WALLET_CONTRACT_WHOLE_CREDIT, WALLET_CONTRACT_EXACT, RESEARCH_MONEY_SCALE, RESEARCH_BILLABLE_PURPOSES, STEP_WAITING_ALLOWANCE, allowanceRefusalSentence, allowanceWaitingNote, allowanceWaitingSentence, stepWaitingFor, researchMoneyUnits, researchMoneyDecimal, researchTaskCharge, creditUnitsOrNull, formatCredits, estimateRunCostUnits, SIMULATED_WALLET_LABEL, SIMULATED_START_CREDITS, SIMULATED_LOW_CREDITS, SIMULATED_WALLET_PAGES, SIMULATED_TOPUP_PACKAGES } from './src/researchBilling.mjs';

// creditLots — 灵豆 held as lots: the two kinds, where a gift comes from, and the Asia/Shanghai calendar of expiry and monthly dates.
export {
  CREDIT_EXPIRY_REMINDER_DAYS,
  CREDIT_GIFT_MAX_DAYS,
  CREDIT_GIFT_SOURCES,
  CREDIT_LOT_KINDS,
  CREDIT_LOT_SOURCES,
  CREDIT_NOT_CHARGED_REASONS,
  CREDIT_OPERATOR_GRANT_DEFAULT_DAYS,
  CREDIT_OPERATOR_GRANT_SOURCES,
  CREDIT_SOURCE_LABELS,
  CREDIT_STATEMENT_KINDS,
  CREDIT_TIME_ZONE,
  accountMonthStart,
  expiryDateOf,
  expiryInstantAfterDays,
  expiryInstantOfDate,
  expiryReminderDue,
  expiryWords,
  monthlyCycleAt,
  monthlyDateOf,
} from './src/creditLots.mjs';

// dataSemantics — the reusable meaning of a researcher's tables (plan 2026-10-02 §11.3 N03): facts with a basis,
// exact source versions, versioned transformations and the named outcomes of the deterministic data checks.
export {
  DATA_CHECK_FAMILIES,
  DATA_CHECK_FAMILY_LABELS_ZH,
  DATA_CHECK_NOT_CHECKED_REASONS,
  DATA_CHECK_NOT_CHECKED_REASON_IDS,
  DATA_CHECK_OUTCOMES,
  DATA_CHECK_OUTCOME_IDS,
  DATA_CHECK_SEVERITIES,
  DATA_DATASET_FACETS,
  DATA_DRIFT_BOUNDS,
  DATA_FACET_LABELS_ZH,
  DATA_JOIN_CARDINALITIES,
  DATA_JOIN_CARDINALITY_LABELS_ZH,
  DATA_SEMANTICS_ERROR_CODES,
  DATA_SEMANTICS_ERROR_MESSAGE_ZH,
  DATA_SEMANTICS_KIND,
  DATA_SEMANTICS_LIMITS,
  DATA_SEMANTICS_SCHEMA_VERSION,
  DATA_TABLE_FACETS,
  DATA_TRANSFORM_KINDS,
  DATA_TRANSFORM_KIND_LABELS_ZH,
  DATA_VALUE_SOURCES,
  DATA_VALUE_STATES,
  DATA_VALUE_STATE_LABELS_ZH,
  DATA_VARIABLE_FACETS,
  DATA_VARIABLE_ROLES,
  DATA_VARIABLE_ROLE_LABELS_ZH,
  DATA_VARIABLE_TYPES,
  SEMANTIC_BASES,
  SEMANTIC_BASIS_LABELS_ZH,
  SEMANTIC_VIAS,
  applyCheckReport,
  applySemanticsPatch,
  applyTransformation,
  asWorkspacePath,
  confirmationPatch,
  emptySemanticsAsset,
  fitAsset,
  interpretationOf,
  isDatasetId,
  joinId,
  mergeFact,
  normalizeBinding,
  normalizeCheckReport,
  normalizeDenominators,
  normalizeSaid,
  normalizeTransformation,
  semanticBasisRank,
  semanticFacts,
  semanticsListing,
  statementTraceable,
  summarizeSemantics,
} from './src/dataSemantics.mjs'

// geneExpression — NCBI Gene Expression Omnibus series to differential expression (plan 2026-10-02 §11.3 N17): the
// accessions, the six limits, the tool's refusals and the advisory findings over its package. Not 「循证 GEO」.
export {
  GENE_EXPRESSION_ACCESSIONS,
  GENE_EXPRESSION_CAPABILITY_ID,
  GENE_EXPRESSION_CHECK_IDS,
  GENE_EXPRESSION_CONTRACT_KIND,
  GENE_EXPRESSION_ERROR_CODES,
  GENE_EXPRESSION_ERROR_MESSAGE_ZH,
  GENE_EXPRESSION_LIMITATION_ERROR_CODES,
  GENE_EXPRESSION_LIMITS,
  GENE_EXPRESSION_LIMIT_ACTIONS,
  GENE_EXPRESSION_LIMIT_MESSAGE_ZH,
  GENE_EXPRESSION_LIMIT_NAMES,
  GENE_EXPRESSION_METHOD_ID,
  GENE_EXPRESSION_NOT_LIMMA,
  GENE_EXPRESSION_REPORT_FILE,
  GENE_EXPRESSION_RESULTS_KIND,
  GENE_EXPRESSION_RESULT_FILES,
  GENE_EXPRESSION_RUN_FIX_ERROR_CODES,
  GENE_EXPRESSION_SCHEMA_VERSION,
  GENE_EXPRESSION_SOURCES_ROOT,
  geneExpressionFindings,
} from './src/geneExpression.mjs'

export { EVOLUTION_ERROR_MESSAGES, EVOLUTION_TRACKS, EVOLUTION_GAP_CODES, EVOLUTION_LEAD_SOURCES, EVOLUTION_JOB_KINDS, evolutionMethodFields } from './src/evolution.mjs'

// geoEvidenceChain — 「循证 GEO」 as one evidence chain (flywheel F21, F28, 2026-10-06): the product zone's cards made from a
// project's verified claims, the closed vocabulary of how a difference is known, the producer settings and the disclosure's
// people, and the claim-reference grammar the lower layers cite the cards by
export {
  EVIDENCE_FEED_ZONE_KINDS,
  GEO_CARD_HELD_REASONS_ZH,
  GEO_COMPARISON_EVIDENCE_TYPES,
  GEO_AI_LABEL_ZH,
  GEO_CITING_LAYERS,
  GEO_COMPARISON_EVIDENCE_TYPE_LABELS_ZH,
  GEO_DEFAULT_PRODUCER_RELATION,
  GEO_PRODUCER_KINDS,
  GEO_PRODUCER_KIND_LABELS_ZH,
  GEO_STALE_CHANGE_CATEGORIES,
  geoCardClaimId,
  geoCardLayerMarkdown,
  geoCardPlan,
  geoCardProducer,
  geoClaimJourneyStage,
  geoClaimReferenceMarker,
  geoComparisonEvidenceType,
  geoDisclosurePerson,
  geoNumberTokens,
  geoProducerSettingsIssues,
  geoPublishableText,
  geoReferenceGraph,
  geoSentences,
  geoSourceUrl,
  geoStaleReferences,
  parseGeoClaimReferences,
  stripGeoClaimReferences,
  isFeedEligibleCard,
  isFeedEligibleZone,
  normalizeGeoProducerSettings,
} from './src/geoEvidenceChain.mjs'

// geoQuestionBank — the platform's own medication-question bank (flywheel F22): about sixty neutral questions by drug class, the month
// they are measured in, and the per-class accuracy and the share of answers citing an EviMed page, computed from the judged answers
export {
  GEO_QUESTION_BANK,
  GEO_QUESTION_BANK_CLASSES,
  GEO_QUESTION_BANK_CLASS_LABELS_ZH,
  GEO_QUESTION_BANK_VERSION,
  geoQuestionBankClassOf,
  geoQuestionBankMonth,
  summarizeQuestionBank,
} from './src/geoQuestionBank.mjs'

// evidenceCard — 80 exports: the evidence card, the platform's single evidence unit (flywheel plan 2026-10-05 §4): its contract
// (producer, originality, lineage, entity keys, journey stage, disclosure, claims, the public view's content), the two
// views of one card, the three rules (who may write where, no paid ranking input, no simulated value) and the error
// codes they raise
export {
  EvidenceCardError,
  EVIDENCE_CARD_ERROR_MESSAGES_ZH,
  EVIDENCE_CARD_ERROR_CODES,
  EVIDENCE_ZONE_KINDS,
  EVIDENCE_ZONE_KIND_LABELS_ZH,
  EVIDENCE_ZONE_VISIBILITY,
  EVIDENCE_ZONE_VISIBILITY_LABELS_ZH,
  EVIDENCE_PRODUCER_KINDS,
  EVIDENCE_PRODUCER_KIND_LABELS_ZH,
  EVIDENCE_PRODUCER_RELATIONS,
  EVIDENCE_PRODUCER_RELATION_LABELS_ZH,
  EVIDENCE_ZONE_PRODUCER_KINDS,
  EVIDENCE_PLATFORM_PRODUCER_NAME,
  EVIDENCE_PRIMARY_ORIGINALITY,
  EVIDENCE_INTERPRETIVE_ORIGINALITY,
  EVIDENCE_ORIGINALITY,
  EVIDENCE_ORIGINALITY_LABELS_ZH,
  evidenceOriginalityIsPrimary,
  EVIDENCE_AI_STEPS,
  EVIDENCE_AI_STEP_LABELS_ZH,
  EVIDENCE_CLAIM_TYPES,
  EVIDENCE_CARD_CLAIM_TYPES,
  EVIDENCE_CALCULATION_LABEL_ZH,
  EVIDENCE_CALCULATION_FORMATS,
  EVIDENCE_CALCULATION_REASONS,
  EVIDENCE_CALCULATION_REASON_LABELS_ZH,
  EVIDENCE_CALCULATION_EXTRA_VALUES,
  EVIDENCE_METHOD_ENGINES,
  EVIDENCE_REPORTING_STANDARDS,
  EVIDENCE_RECALCULATION_VERDICTS,
  EVIDENCE_RECALCULATION_VERDICT_LABELS_ZH,
  evidenceReportingStandard,
  evidenceCalculationBasis,
  evidenceComparisonCalculation,
  evidenceCalculationVerdict,
  evidenceComparisonCalculationVerdict,
  evidenceCalculationReceiptIds,
  evidenceOriginalityBasisIssues,
  EVIDENCE_CLAIM_CONFIDENCE,
  EVIDENCE_OUTCOME_ROLES,
  EVIDENCE_WRITE_ORIGINS,
  EVIDENCE_WRITE_ORIGIN_LABELS_ZH,
  EVIDENCE_RANKING_INPUTS,
  evidencePublicationStatus,
  createEvidenceCardHashing,
  evidencePublicExcerpt,
  evidenceStructuredContent,
  evidenceProducer,
  evidenceProducerNameIsPlatform,
  assertEvidenceProducerName,
  evidenceDefaultProducer,
  evidenceOriginality,
  EVIDENCE_PLATFORM_LINEAGE_KEYS,
  evidenceLineage,
  EVIDENCE_ENTITY_KEY_LIMITS,
  evidenceEntityKeys,
  evidenceMergeEntityKeys,
  evidenceJourneyStage,
  evidenceDisclosure,
  assertEvidenceCardForZone,
  EVIDENCE_CLAIM_LIMIT,
  EVIDENCE_CLAIMS_MAX_CHARS,
  EVIDENCE_SOURCE_LIMIT,
  EVIDENCE_BODY_MAX_CHARS,
  evidenceCardClaims,
  evidenceCardCarry,
  verifyEvidenceCardClaims,
  EVIDENCE_SIMULATED_VALUE_SOURCES,
  EVIDENCE_DERIVED_ONLY_VALUE_SOURCES,
  evidenceValueSourceIssues,
  assertEvidenceValueSources,
  EVIDENCE_ABSOLUTE_EFFECT_PER,
  evidenceAbsoluteEffect,
  EVIDENCE_FACT_BOX_REASONS,
  evidenceFactBox,
  EVIDENCE_PUBLIC_TEXT_PANELS,
  EVIDENCE_PUBLIC_PANEL_LABELS_ZH,
  EVIDENCE_PUBLIC_PANEL_LIMITS,
  evidencePublicViewContent,
  evidenceCardClinicalView,
  evidenceCardPublicView,
  evidenceCardIdentifiers,
  evidenceCardTexts,
  evidenceWriteAllowed,
  assertEvidenceWriteAllowed,
  evidenceRankingComparator,
} from './src/evidenceCard.mjs'

/** @typedef {import('./src/evidenceCard.mjs').EvidenceCalculationReceipt} EvidenceCalculationReceipt */

export {
  CLINICAL_FACT_SCHEMA,
  CLINICAL_FACT_CONTRACT,
  FACT_EVIDENCE_RULE,
  CLINICAL_ASSERTIONS,
  CLINICAL_EXPERIENCERS,
  CLINICAL_RELATIONS,
  CLINICAL_ASSERTIVE_POLARITIES,
  clinicalLocatorIssues,
  clinicalFactIssues,
  clinicalFactPolarity,
  clinicalSemanticFields,
  clinicalTerminologyContext,
  clinicalFactView,
} from './src/clinicalFact.mjs'

export {
  CLINICAL_UNIT_VERSION,
  clinicalUnitToken,
  clinicalUnitInQuote,
  clinicalUnitPrintedBesideValue,
  clinicalConventionalUnit,
  clinicalNumericValue,
  convertClinicalUnit,
} from './src/clinicalUnits.mjs'

export {
  VCR_MATCH_BATCH_METHODS,
  VCR_MATCH_BATCH_JOBS,
  VCR_SLOW_LOCAL_METHODS,
  VCR_MATCH_JUDGE_LIMITS,
  VCR_RECORDS_IMPORT_INPUTS,
  VCR_MATCH_BATCH_DEFAULT_MODEL,
  validateMatchBatchScenario,
} from './src/vcrMatchBatch.mjs'

export {
  VCR_JUDGMENT_PROMPT_VERSIONS,
  VCR_CRITERION_LABELS,
  VCR_TRIAL_VERDICT_LABELS_ZH,
  VCR_FIT_BANDS,
  segmentSentences,
  segmentCriteria,
  fitMessages,
  criteriaMessages,
  parseFitAnswer,
  parseCriteriaAnswer,
  reasonList,
  criterionDisplay,
  trialVerdict,
  rankJudgments,
  splitNoteParts,
  mergeFitAnswers,
  mergeCriteriaAnswers,
} from './src/vcrTrialJudgment.mjs'

export { vcrSubjectLabel, vcrSubjectLabels } from './src/vcrSubjectLabel.mjs'


export { VCR_LONGITUDINAL_SCHEMA, VCR_LONGITUDINAL_ERROR_CODES, VCR_LONGITUDINAL_SCHEMAS, VCR_LONGITUDINAL_METHODS, VCR_LONGITUDINAL_JOBS, VCR_PREDICTION_TYPES,
  VCR_FORECAST_UNCERTAINTY, VCR_LONGITUDINAL_LIMITS, longitudinalNumber, longitudinalInstant, longitudinalMean,
  longitudinalVariance, longitudinalQuantile, eventsFromMappedTable, replayClinicalEvents, longitudinalReadiness,
  validateForecast, validateLongitudinalScenario, longitudinalSubjects } from './src/vcrLongitudinal.mjs'
export { forecastRandom, empiricalCrps, discrimination, forecastMetrics, metricIntervals, pairForecastOutcomes,
  continuousBaselines, ipcwBrier, evaluateForecast, compareForecasts, compareVersionsToObserved, forecastDesignInputs, forecastShiftDiagnostics } from './src/vcrForecastEvaluation.mjs'

export { evaluateTrialBenchmark } from './src/vcrTrialBenchmark.mjs'
export { VCR_OBJECT_REFERENCE_KINDS, vcrObjectReference } from './src/vcrObjectReference.mjs';
export { VCR_PREDICTION_LIMIT_LABELS_ZH, vcrPredictionLimit } from './src/vcrPredictionLimits.mjs';
export { previewGeoQuestionImport, validateGeoMeasurementContract } from './src/geoQuestionImport.mjs'

export { geoClaimApplicability, geoClaimAssessmentIdentity, geoStatementAssessmentIdentity, geoClaimForStatement, geoEnrichStatementIdentity } from './src/geoClaimAssessment.mjs'

export { RSI_CAMPAIGN_LIMITS, RSI_CAMPAIGN_SCHEMA_VERSION, RSI_CAMPAIGN_CLAIMS, RSI_CAMPAIGN_SURFACES,
  rsiCampaignIssues, rsiLabBindingIssues, rsiCompatibilityIssues, rsiBudgetAdmission, rsiCampaignMonth } from './src/rsiCampaign.mjs'

export { GEO_STEP_DEPENDENCIES, geoWorkflowState, geoAutomationEnabled } from './src/geoWorkflow.mjs'
export { WORK_STATES, WORK_STATE_LABEL, WORK_NEED_KINDS, WORK_NEED_LABEL, WORK_ACTION_KINDS, workStateLabel } from './src/workState.mjs'

export { dnsKey, registrableDomain } from './src/geoDomains.mjs'

export { RESEARCH_NATIVE_BUNDLES, researchNativeReceiptDigest, researchNativeArtifactDigest } from './src/researchNativeBundles.mjs'
export { nativeResearchRowIsAdmitted, nativeResearchToolProfileHolds } from './src/researchNativeBundles.mjs'
export { privateByDefault, sourcePrivacyOf, sourceAllowsEgress } from "./src/memoryPrivacy.mjs";

export { checkMemoryNoteLabels, memoryHistoryLine, MEMORY_EXTRACTION_V2_REVIEW_TEXT } from './src/memoryExtractionFormat.mjs';

export { MEMORY_PROFILE_NEUTRAL_TITLES, MEMORY_PROFILE_STRUCTURAL_TITLES, MEMORY_PROFILE_HEADING_RULE, isNeutralProfileHeading, profileMemoryStatements, profileAddressFieldValue, profileNameFieldValue, profileNameDuplicateLines, preserveProfileName, withoutProfileNameDuplicates } from './src/memoryProfile.mjs';

export {
  RSI_SHARED_BENCHMARK_CEILING_CNY,
  RSI_BALANCE_STOP_FLOOR_CNY,
  RSI_RESTRICTED_UTC_WINDOWS,
  parseGuardInstant,
  isRestrictedUtcWindow,
  parseSpendLedgerText,
  checkRsiPaidDispatch,
  assertRsiPaidDispatchAllowed,
} from './src/rsiBudgetGuard.mjs';

export {
  CHECK_STATES,
  CHECK_STATE_VALUES,
  normalizeCheckState,
  checkStateWords,
  formatCheckStateLabel,
} from './src/checkState.mjs';
