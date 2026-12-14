import { createPasteRangeIndex } from './memoryPasteRanges.mjs';
import { createMemoryBilling } from './agentMemoryBilling.mjs';
import { recallDigest, recallRunAt, recallTurn, residentOperation } from './memoryRecallReceipt.mjs';
import { rememberAdmission } from './agentMemoryRemember.mjs';
import { recallHistoryForAgent } from './agentMemoryRecall.mjs';
import { agentMemoryAvailable } from './agentMemoryAvailability.mjs';
import { NativeMemoryEngineDeferred } from './nativeMemoryEngineDeferred.mjs';
import { MethodCorrectionJudge, correctionSources, judgeCorrection } from './methodCorrectionJudge.mjs';
import { createForgetRequestJudge } from './nativeMemoryForgetRequests.mjs';
import { finished } from 'node:stream/promises';
import { createPersonalLibraryRoutes, createPersonalLibraryWriter } from "./personalLibraryIntake.mjs";
import {RuntimePromptStops} from './runtimePromptStops.mjs';
import {withSessionPromptAdmission} from './runtimePromptAdmission.mjs';
import { resolveVcrReplyStudy,vcrReplyUsesStudy } from './vcrReplyContext.mjs';
import { mirrorSourceRuntimeReplica } from "./sourceRuntimeReplica.mjs";
import { canonicalJson } from "./geoStore.mjs";
import { GeoNativeAuthority } from "./geoNativeAuthority.mjs";
import { GeoNativeFramePolicy, createGeoFrameResolver } from "./geoNativeFramePolicy.mjs";
import { GeoNativeInputs } from "./geoNativeInputs.mjs";
import { GeoNativeSelections } from "./geoNativeSelections.mjs";
import { GeoNativeMemoryContext } from "./geoNativeMemoryContext.mjs";
import { GeoNativeMemoryRemember } from "./geoNativeMemoryRemember.mjs";
import { ContextItemAuthorization, contextPolicyIdentity } from "./geoContextItems.mjs";
import { GeoContextProvenance } from "./geoContextProvenance.mjs";
import { platformSessionOf } from "./openVikingSessions.mjs";
import { readVerifiedRunTranscript } from "./runTranscripts.mjs";
import { GeoSharedContext } from "./geoSharedContext.mjs";
import { createSharedKnowledgeContext } from "./sharedKnowledgeContext.mjs";
import { createVcrStudyStart } from "./vcrStudyStart.mjs";
import { WebVitals } from './webVitals.mjs';
import { createModuleEvolutionPolicies } from './moduleEvolutionPolicies.mjs';
import { jevTransport } from "./jevTransport.mjs";
import { createJudgeService } from './judgeService.mjs';
import { createJudgeGatewayHandler, JUDGE_GATEWAY_PATH } from './judgeGateway.mjs';
import { createVcrCloudEgress, createVcrSessionResolver } from './vcrCloudEgress.mjs';
import { createPatientMatchingHostAdapter } from './patientMatchingHostAdapter.mjs';
import { createPatientMatchingGatewayHandler, PATIENT_MATCHING_GATEWAY_PATH } from './patientMatchingGateway.mjs';
import { verifyPatientMatchingInvocation } from './patientMatchingInvocation.mjs';
import { installPatientMatchingLegacyBridge } from './patientMatchingLegacyBridge.mjs';
import { createPatientMatchingModelPorts } from './patientMatchingModels.mjs';
import { createPatientMatchingDiscovery, joinableDiscovery } from './patientMatchingDiscovery.mjs';
import { createPatientMatchingTrialResource } from './patientMatchingTrialResource.mjs';
import { createPatientMatchingKnowledge } from './patientMatchingKnowledge.mjs';
import { createPatientMatchingWorkerClient } from './patientMatchingWorkerClient.mjs';
import { PatientMatchingContinuation } from './patientMatchingContinuation.mjs';
import { patientMatchingDispatchDescriptor, patientMatchingContinuationOptions } from './patientMatchingRuntimeBinding.mjs';
import { PatientMatchingLifecycleService, PatientMatchingLifecycleWorker } from './patientMatchingLifecycle.mjs';
import { loadPatientMatchingDeployment } from './patientMatchingDeployment.mjs';
import { createPatientMatchingRoutes } from './patientMatchingRoutes.mjs';

import { VcrStore } from './vcrStore.mjs';
import { deploymentCloudPermission, vcrCloudDestinations } from './vcrCloudProjection.mjs';
import { DocumentExportService, freezeArtifactDocument, freezeResultVersionDocument } from "./documentExport.mjs";
import { ResultProvenanceService } from "./resultProvenanceService.mjs";
import { createResultProvenanceRoutes } from "./resultProvenanceRoutes.mjs";
import { ResultCaptureRepairService } from "./resultCaptureRepair.mjs";
import { createResultCaptureRepairRoutes } from "./resultCaptureRepairRoutes.mjs";
import { createResultProducerCapture, createResultCaptureQueue } from "./resultProducerCapture.mjs";
import { captureFinishedRun, sourceCapture } from "./resultDeliveryCapture.mjs";
import { createSourceIntakeHandoff } from "./sourceIntakeHandoff.mjs";
import { ResultReplayClient } from "./resultReplayClient.mjs";
import { ResultEngineRouter } from "./resultEngineRouter.mjs";
import { ResultVcrReplay } from "./resultVcrReplay.mjs";
import { ResultReplayService } from "./resultReplayService.mjs";
import { ResultLineageService } from "./resultLineage.mjs";
import { ResultReplayWorker } from "./resultReplayWorker.mjs";
import { createResultReplayRoutes } from "./resultReplayRoutes.mjs";
import { readVcrBenchmarkFile } from './vcrBenchmarkFile.mjs';
import { createVcrPatientContext } from './vcrPatientContext.mjs';
import { VcrConversationCompletions, createVcrCompletionResolver } from './vcrConversationCompletions.mjs';
import { VcrExperiments } from "./vcrExperiments.mjs";
import { verifyVcrInvocation, vcrOriginalHumanMessages } from './vcrExecutionContext.mjs';
import { createResultGateway, RESULT_GATEWAY_PATH } from "./resultGateway.mjs";
import { DataSemanticsService } from "./dataSemanticsService.mjs";
import { createDataSemanticsGateway, DATA_SEMANTICS_GATEWAY_PATH } from "./dataSemanticsGateway.mjs";
import { createDataSemanticsRoutes } from "./dataSemanticsRoutes.mjs";
import { ResultExportService } from "./resultExport.mjs";
import { bindVcrConversationReference, validateVcrConversationReference } from "./vcrConversationReference.mjs";
import { ResultRevisionService } from "./resultRevision.mjs";
import { ResultCorrectionService } from "./resultCorrection.mjs";
import { createResultReuseRoutes } from "./resultReuseRoutes.mjs";
import { KnowledgeChangeService } from "./knowledgeChange.mjs";
import { KnowledgePageService } from "./knowledgePageService.mjs";
import { createKnowledgePageRoutes } from "./knowledgePageRoutes.mjs";
import { KnowledgePageWorker } from "./knowledgePageWorker.mjs";
import { ResultImpactService } from "./resultImpact.mjs";
import { createResultImpactRoutes } from "./resultImpactRoutes.mjs";
import { createResultSourceUpdatesRoutes } from "./resultSourceUpdatesRoutes.mjs";
import { DocumentExportWorker } from "./documentExportWorker.mjs";
import { createDocumentExportRoutes } from "./documentExportRoutes.mjs";
import { createVcrDocumentAdapter } from "./vcrDocumentExport.mjs";
import { RuntimeControllerClient } from "./runtimeControllerClient.mjs";
import { EvolutionLedger } from "./evolutionLedger.mjs";
import { evolutionOpsMetricFamilies } from "./evolutionOpsMetrics.mjs";
import { createEvolutionSignals } from "./evolutionSignals.mjs";
import { createEvolutionRunSignals, evolutionRunGap } from "./evolutionRunSignals.mjs";
import { createEvolutionRetentionRunner } from "./evolutionRetentionRunner.mjs";
import { evolutionAccountFloors } from "./evolutionAccountClasses.mjs";
import { createRsiOnlineRuntime, createRsiSourceInvalidation } from "./rsiOnlineRuntime.mjs";
import { heavyWorkAdmission, heavyWorkBlockerCount } from "./heavyWorkAdmission.mjs";
import { PluginService } from "./pluginService.mjs";
import { PluginApplyWorker } from "./pluginApplyWorker.mjs";
import { createPluginRoutes } from "./pluginRoutes.mjs";
import { createInventoryRoutes } from "./inventoryRoutes.mjs";
import { createSearchTopicsRoutes } from './searchTopicsRoutes.mjs';
import { SearchTopicsUnavailable } from './searchTopicsRuntime.mjs';
import { SearchTopicsRecommendations } from './searchTopicsRecommendations.mjs';
import { ExtensionAccess } from "./extensionAccess.mjs";
import { ExtensionService } from "./extensionService.mjs";
import { createExtensionRoutes } from "./extensionRoutes.mjs";
import { loadExtensionDeployment } from "./extensionDeployment.mjs";
import { createHostedExtensionIntegration } from "./extensionHostedIntegration.mjs";
import { EXTENSION_GATEWAY_PATH } from "./extensionGateway.mjs";
import { SkillLibraryService } from "./skillLibraryService.mjs";
import { SkillLibraryArtifacts } from "./skillLibraryArtifacts.mjs";
import { createSkillLibraryRoutes } from "./skillLibraryRoutes.mjs";
import { SkillSupply } from "./skillSupplyService.mjs";
import { NativeSkillCatalogue } from "./nativeSkillCatalogue.mjs";
import { createPlatformSkillCatalogue } from "./platformSkillCatalogue.mjs";
import { moduleState } from "./deploymentComposition.mjs";
import { PersonalSkillRepositoryImport } from "./personalSkillRepositoryImport.mjs";
import { PersonalSkillTransfer } from "./personalSkillTransfer.mjs";
import { createPersonalSkillTransferRoutes } from "./personalSkillTransferRoutes.mjs";
import { sessionListItems } from "./dshRuntimeAdapter.mjs";
import { decodeSkillArchive } from "./skillArchive.mjs";
import { ExtensionConnections } from "./extensionConnections.mjs";
import { PersonalSkillGenerationService } from "./personalSkillGenerationService.mjs";
import { PersonalSkillGenerationWorker } from "./personalSkillGenerationWorker.mjs";
import { personalSkillRuntimeIdentity } from "./personalSkillRuntimeIdentity.mjs";
import { removePrivateExtensionFiles, removeProjectGenerationFiles } from "./extensionPrivateCleanup.mjs";
import { createServer } from "node:http";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { isIP } from "node:net";
import os from "node:os";
import path from "node:path";
import { createGzip } from "node:zlib";
import { postgresBackupReadiness } from "./postgresBackupReadiness.mjs";
import { vcrBackupReadiness } from "./vcrBackupReadiness.mjs";
import { openVikingBackupReadiness } from "./openVikingBackupReadiness.mjs";
import { EVIDENCE_PROJECT_ID, EVOLUTION_PROJECT_ID, LEARNING_PROJECT_ID, assertClientProject, ensureEvidenceProject, ensureLibraryProject, ensureOpenVikingProject, isEvolutionProject, isInternalProjectOf, isReservedProjectId } from "./internalProjects.mjs";
import { createEvidenceBudget, evidenceBudgetMetricFamilies } from "./evidenceBudget.mjs";
import { PROMOTION_CLASSES, createOfficialPromotion, officialPromotionMetricFamilies, projectFactsReader, promotionJudgeMessages } from "./officialPromotion.mjs";
import { retireHandbookArm } from "./handbookArmRetirement.mjs";
import { evidenceEstablishedAuthors } from "./evidenceAuthorStanding.mjs";
import { callReviewModel } from "./reviewModel.mjs";
import { accountStanding, guestMarkedRuns } from "./capsuleShareTrust.mjs";
import { createCalculationReceiptReader } from "./evidenceCalculationReceipts.mjs";
import { createPredictionRegistry, predictionRegistryMetricFamilies } from "./predictionRegistry.mjs";
import { evidenceCardMetricFamilies } from "./evidenceCardMetrics.mjs";
import { assertNotPlatformAccount, isPlatformAccount } from "./platformAccount.mjs";
import { withDeadline, retryWithBackoff } from "./deadline.mjs";
import { loadAgentRegistry } from "./agentRegistry.mjs";
import { AgentRunStore, readRunStateProjection, readDeliveryReceipt,runHistory } from "./agentRuns.mjs";
import { PreStopTranscripts, collectRunTranscripts, persistRunTranscript, pruneRunTranscripts, readRunTranscript, runsToReadBeforeStop } from "./runTranscripts.mjs";
import { preservedRunEvidence } from "./runEvidenceRead.mjs";
import { resolveGatewayFetch } from "./recordedGateway.mjs";
import { LearningService } from "./learningService.mjs";
import { MethodFeedbackService } from "./methodFeedback.mjs";
import { FollowUpJudge, LearningEvidence } from "./learningEvidence.mjs";
import { createFollowUpExamples } from "./followUpExamples.mjs";
import { LearningTriggers } from "./learningTriggers.mjs";
import { createClinicalReuse } from "./clinicalContextReuse.mjs";
import { createLearningRuntime } from "./learningRuntime.mjs";
import { MethodDistillationRuns } from "./methodDistillationRuns.mjs";
import { MethodConsolidation, createMethodScreenBaseline } from "./methodConsolidation.mjs";
import { createMemoryForgetReader, forgetAuthorityView, forgetRecord } from "./memoryForgetPropagation.mjs";
import { MethodReplay, MethodReplayJudge, createTrajectoryReader } from "./methodReplay.mjs";
import { ScriptLessons, ScriptUses } from "./scriptLessons.mjs";
import { createEvolutionVerification } from "./evolutionVerification.mjs";
import { createMethodSimilarity } from "./methodSimilarity.mjs";
import { NativeInputRoute } from "./nativeInputRoute.mjs";
import { createResearchDispatchContext } from "./researchDispatchContext.mjs";
import { LearningWorker } from "./learningWorker.mjs";
import { methodTaskOutcomes } from "./methodTaskOutcomes.mjs";
import { methodObservationSessionsForRun, runMethodObservations } from "./methodObservations.mjs";
import { LearningMetrics, learningLedgerCounts, learningMetricFamilies, learningSummary } from "./learningMetrics.mjs";
import { archivedLessonRun, ensureLearningProject, preserveProjectLessons, resolveLessonSourceRun } from "./learningPreservation.mjs";
import { learnedMethodFamilyForRuntime, methodFamily, officialMethodDocument, runScopeOf } from "./learnedMethodMount.mjs";
import { OfficialPacks, officialPackMetricFamilies } from "./officialPacks.mjs";
import { OFFICIAL_PACKS_DIR } from "./officialPackSources.mjs";
import { createMethodAppliedOutcomes, learningPassAccounts } from "./methodAppliedOutcomes.mjs";
import { persistExecutedToolEdges, persistToolTraces } from "./toolExecutionEdges.mjs";
import { PLATFORM_PUBLISHER_USER_ID, CONNECTOR_CREDENTIAL_IDS, MIN_PASSWORD_LENGTH, accountMonthStart, conversationTurnRouteReason, deliverableDir, deliverableIdOfPath, geoCardProducer, geoDisclosurePerson, geoMetricDefinition, geoPublishableText, geoVisibleQuestionOfReason, isChargeableResearchRun, isConversationTurnRun, isResearcherOwnedWork, isVerificationRun, meetsPasswordMinimum, mountedMethodDigest, runRoleOf, RUN_TIME_BUDGET_MINUTES, runTimeBudgetMinutes, usagePurposeOfRun, VCR_STEP_CAPABILITIES } from "@evimed/domain";
import { requestedSourceScope, ResearchSessionStore } from "./researchSessions.mjs";
import { boundConversationNote, prepareResearchContext } from "./researchContext.mjs";
import { preservedConversationHistory } from "./conversationHistory.mjs";
import { resolveConversationSourceScope, sourceConversationContext } from "./sourceConversationContext.mjs";
import { SOURCE_SCOPE_UNAVAILABLE_CONTEXT } from "@evimed/domain";
import {
  OPEN_DOMAIN_ANSWER_AGENT_ID,
  classifierFailureReason,
  routeOpenDomain,
} from "./specialistRouting.mjs";
import { SpecialistClassifier } from "./specialistClassifier.mjs";
import { ROUTING_DECISION_PATH, createRoutingDecisionRoutes } from "./routingDecision.mjs";
import { kernelRunTitle } from "./kernelRunTitle.mjs";
import { PROJECT_INSTRUCTIONS_MAX_BYTES, readProjectInstructions, saveProjectInstructions } from "./projectInstructions.mjs";
import { terminalNoticeMetricFamily } from "./runNotices.mjs";
import { consistencyMetricFamilies } from "./consistencyMetrics.mjs";
import { createPgTargetLeases } from "./knowledgeTargetLeases.mjs";
import { runEstimate } from "./runRoute.mjs";
import { BUNDLED_EXAMPLES, createCommandRegistry } from "./commands.mjs";
import { loadConfig } from "./config.mjs";
import { assertDockerVolumeName } from "./dockerMounts.mjs";
import { callModelForControlPlane, createModelGatewayHandler, isModelGatewayPath, issueModelGatewayBudgetMarker, modelGatewayFilesRefusals, modelStreamEndingMetricFamily, supportedDeepSeekModels } from "./modelGateway.mjs";
import { createRuntimeGatewayEntry } from "./runtimeGatewayEntry.mjs";
import { assertSpendWithinLimits, readUsageEvents, summarizeUsage } from "./usageMetering.mjs";
import { UsageLedger, usageUncertainMetricFamily } from "./usageLedger.mjs";
import { createLateUsageAttribution } from "./lateUsageAttribution.mjs";
import { RunFinishedJobs, RunFinishedJournal, runLifecycleMetricFamilies } from "./runFinishedJobs.mjs";
import { keyedMutexMetricFamilies } from "./keyedMutex.mjs";
import { accountUsageRuns } from "./accountUsageRuns.mjs";
import { MEMORY_IMPORT_INVITATION, NotificationService, questionWaitingInboxItem, questionWaitingKey, runFinishedInboxItem, runFinishedReachesInbox } from "./notificationService.mjs";
import { createNotificationRoutes } from "./notificationRoutes.mjs";
import { withdrawProjectDerivedMemory } from "./derivedMemory.mjs";
import { createLearningRoutes } from "./learningRoutes.mjs";
import { createMemoryRoutes } from "./memoryRoutes.mjs";
import { capabilityUse, projectWorks } from "./projectOverview.mjs";
import { memoryMetricFamilies, recordMethodsRetired } from "./memoryMetrics.mjs";
import { resetLearnedMemory } from "./memoryReset.mjs";
import { ResidentProfiles, nativeResidentMemos, nativeSessionResident } from "./residentProfile.mjs";
import { sessionDispatchNotes, withTrialTitles } from "./memorySessions.mjs";
import { createMemoryMapRoutes } from "./memoryMap.mjs";
import { MapEdgeCorrections } from "./memoryMapEdges.mjs";
import { MemoryTopics } from "./memoryTopics.mjs";
import { createActivitySource } from "./memoryMapSources/activity.mjs";
import { createDocumentsSource } from "./memoryMapSources/documents.mjs";
import { createKnowledgeGraphSource } from "./memoryMapSources/knowledgeGraph.mjs";
import { createCapsuleNotesSource } from "./memoryMapSources/capsuleNotes.mjs";
import { createMethodsSource } from "./memoryMapSources/methods.mjs";
import { createNativeMemorySource } from "./memoryMapSources/nativeMemory.mjs";
import { createNativeRecordLinks } from "./memoryMapSources/recordLinks.mjs";
import { createTopicsSource } from "./memoryMapSources/topics.mjs";
import { AgentApiKeyStore } from "./agentApiKeys.mjs";
import { ServiceAccess } from "./serviceAccess.mjs";
import { ServiceAuditLog } from "./serviceAudit.mjs";
import { CONTROL_PLANE_AUDIT_SERVICE, createServiceAccessRoutes, serviceAccessRoutePattern } from "./serviceAccessRoutes.mjs";
import { DataAnalysisService, createDataAnalysisSession, assertNotDataAnalysisProject, isDataAnalysisProject } from "./dataAnalysisService.mjs";
import { createDataAnalysisDispatchLock } from "./dataAnalysisAdmission.mjs";
import { removeAnalysisSnapshots } from "./dataAnalysisArtifacts.mjs";
import { createDataAnalysisRoutes, DATA_ANALYSIS_PATH } from "./dataAnalysisRoutes.mjs";
import { createRequestAgentKeyResolver } from "./requestAgentKeyResolver.mjs";
import { visibleWorkSignal } from './agentMemoryHost.mjs';
import { createAgentMemoryRoutes, AGENT_MEMORY_PATH } from "./agentMemoryRoutes.mjs";
import { createAgentKeyRoutes } from "./agentKeyRoutes.mjs";
import { UserFeedbackService } from "./userFeedbackService.mjs";
import { UserFeedbackMailer } from "./userFeedbackMailer.mjs";
import { createUserFeedbackRoutes, userFeedbackRoutePattern } from "./userFeedbackRoutes.mjs";
import { deleteSubjectAccounts, migrateAgentApiKeys } from "./agentApiKeys.mjs";
import { AgentObservations, HabitWriter } from "./agentMemoryObservations.mjs";
import { createResearchHandoffRoutes } from "./researchHandoff.mjs";
import {
  createPublicSourceGatewayHandler,
  PUBLIC_SOURCE_GATEWAY_PATH,
  publicSourceCacheMetricFamilies,
  publicSourceCredentialMissingMetricFamily,
  publicSourceCredentialReadiness,
} from "./publicSourceGateway.mjs";
import { WEB_SEARCH_GATEWAY_PATH, createWebSearch, createWebSearchGatewayHandler } from "./webSearchGateway.mjs";
import { createDeepSeekTools, deepseekToolMetricFamilies } from "./deepseekTools.mjs";
import { geneExpressionMetricFamilies } from "./geneExpressionMetrics.mjs";
import { dataAnalysisMetricFamilies } from "./dataAnalysisMetrics.mjs";
import { projectGatewayLimitMetricFamily } from "./projectGatewayLimit.mjs";
import { TOOL_UNIVERSE_GATEWAY_PATH, createToolUniverseGateway } from "./toolUniverseGateway.mjs";
import { GEO_PROBE_GATEWAY_PATH, createGeoProbeGatewayHandler } from "./geoProbeGateway.mjs";
import { GeoProbeRequests } from "./geoProbeRequests.mjs";
import { MemorySettingsStore, memoryPausedFor } from "./memorySettings.mjs";
import { migrateMemorySettings } from "./memorySettingsPersistence.mjs";
import { MemoryIndexProvider, selectedMemoryIndexProvider } from "./memoryIndexProvider.mjs";
import { MemoryRerank } from "./memoryRerank.mjs";
import { createRecallDecision } from "./nativeMemoryRecallDecision.mjs";
import { OpenVikingClient } from "./openVikingClient.mjs";
import { ProductDocuments, ProductJobs } from "./productStore.mjs";
import { productJobTerminalCounts } from "./productJobRetry.mjs";
import { noteIsolatedFailure, processCounterFamilies } from "./isolatedFailure.mjs";
import { FeedbackEvents, deliverableSubjectId } from "./feedbackEvents.mjs";
import { withAccountExportSnapshot, appendAccountStateArchiveEntry, accountMemoryProjection } from "./accountExport.mjs";
import { migrateProductStore } from "./productPersistence.mjs";
import { CONNECTOR_CREDENTIAL_GATEWAY_PATH, ConnectorCredentialStore, createConnectorCredentialGatewayHandler } from "./connectorCredentials.mjs";
import { checkConnectorCredential } from "./connectorCredentialCheck.mjs";
import { createEngineUsageHandler, ENGINE_USAGE_PATH } from "./engineUsage.mjs";
import { createEngineExecutionContextResolver } from "./engineExecutionContext.mjs";
import { createEngineModelTokenHandler, ENGINE_MODEL_TOKEN_PATH } from "./modelGatewayEngineTokens.mjs";
import { ALERT_RECEIVER_PATH, createAlertReceiver } from "./alertReceiver.mjs";
import { RunMetrics, runCapabilityLabel } from "./runMetrics.mjs";
import { relationalIntegrity } from "./relationalIntegrity.mjs";
import { MemoryIndexing } from "./memoryIndexing.mjs";
import { OpenVikingEngine } from "./openVikingEngine.mjs";
import { OpenVikingResources } from "./openVikingResources.mjs";
import { OpenVikingCompileExecution } from "./openVikingCompileExecution.mjs";
import { OpenVikingSourceSync, OpenVikingSourceSyncWorker, readableSourceProjects } from "./openVikingSourceSync.mjs";
import { createOpenVikingModelCaller } from "./openVikingModelCaller.mjs";
import { MemoryIndexWorker } from "./memoryIndexWorker.mjs";
import { MemoryIndexWithdrawals } from "./memoryIndexWithdrawals.mjs";
import { retireLegacyMemory } from "./legacyMemoryRetirement.mjs";
import { retireLegacyScheduler } from "./legacySchedulerRetirement.mjs";
import { schedulerRetirementMetricFamilies } from "./schedulerRetirementMetrics.mjs";
import { MaintenanceService } from "./maintenanceService.mjs";
import { CapsuleService } from "./capsuleService.mjs";
import { foldAllIntoOneCapsule, indexWithdrawalOfCapsules } from "./capsuleOneCapsule.mjs";
import { CapsuleIdentityStore } from "./capsuleIdentityStore.mjs";
import { CapsuleTransferService } from "./capsuleTransferService.mjs";
import { configurePasswordKdfGate } from "./capsuleContainer.mjs";
import { CapsuleShareLinks } from "./capsuleShareLinks.mjs";
import { CapsuleSharing } from "./capsuleSharing.mjs";
import { capsuleShareMetricFamilies, capsuleStewardshipMetricFamilies } from "./capsuleShareMetrics.mjs";
import { createReceivedPackOutcomes } from "./capsuleShareOutcomes.mjs";
import { createGuestInfluence } from "./capsuleShareTrust.mjs";
import { EvidenceZoneSubscriptions, subscriptionsForAudience } from "./evidenceZoneSubscription.mjs";
import { createCapsuleRoutes } from "./capsuleRoutes.mjs";
import { createVcrModelSources } from "./vcrModelSources.mjs";
import { createVcrEvidenceSources } from "./vcrEvidenceSources.mjs";
import { SourceService, projectSourceManifestRecord, sourceIndexDocument, sourceReadable } from "./sourceService.mjs";
import { sourceDisplayOf } from "./sourceDisplay.mjs";
import { createKnowledgeBaseEntries } from "./knowledgeBaseEntries.mjs";
import { verifySourceMetadata } from "./sourceMetadata.mjs";
// Knowledge-base search (2026-09-20): the index, its embedder and its gateway.
import { KB_RERANK_INSTRUCT, KnowledgeBaseIndex } from "./kbIndex.mjs";
import { createLibrary, libraryProjectDeleted } from "./libraryService.mjs";
import { assertOrdinaryProject } from "./libraryScope.mjs";
import { KbEmbedder } from "./kbEmbedding.mjs";
import { nativeInputText } from "@evimed/harness-port";
import { KB_SEARCH_GATEWAY_PATH, createKbSearchGatewayHandler } from "./kbSearchGateway.mjs";
import { createKbSearchService } from "./kbSearchService.mjs";
import { KB_SEARCH_API_PATH, createKbSearchRoutes } from "./kbSearchRoutes.mjs";
// The knowledge base as a tree, for the runtime's `kb_browse` tool: the engine's documents, wiki and graph (2026-10-13).
import { KB_BROWSE_GATEWAY_PATH, createKbBrowseGatewayHandler } from "./kbBrowseGateway.mjs";
// 「前沿动态」 search for the runtime's `frontier_search` tool (2026-09-22).
import { FRONTIER_GATEWAY_PATH, createFrontierGatewayHandler } from "./frontierGateway.mjs";
import { fetchFrontierMedia } from "./frontierMedia.mjs";
// The independent reviewer (plan 2026-09-22, tiered review): the gateway a
// run's submission asks, the module that reviews, and its reply-check worker.
import { REVIEW_GATEWAY_PREFIX, createReviewGatewayHandler } from "./reviewGateway.mjs";
import { ReviewService, replyOfRun, reviewMetricFamilies } from "./reviewService.mjs";
import { providerRefusalMetricFamily } from "./providerRefusals.mjs";
import { createVcrReviewAdapter } from "./vcrReview.mjs";
import { ReviewWorker } from "./reviewWorker.mjs";
import { createReviewRoutes, reviewRoutePattern } from "./reviewRoutes.mjs";
import { createEvimedCreditsClient } from "./evimedCreditsClient.mjs";
import { EvimedCreditsService, creditsReadiness } from "./evimedCreditsService.mjs";
import { SimulatedWallet, evimedCreditsRefusal } from "./evimedCreditsSimulator.mjs";
import { createSimulatedWalletRoutes, simulatedWalletRoutePattern } from "./simulatedWalletRoutes.mjs";
import { prepareResearchBillingAccountDeletion } from "./evimedCreditsPersistence.mjs";
import { EvimedCreditsWorker } from "./evimedCreditsWorker.mjs";
import { createEvimedCreditsRoutes, evimedCreditsRoutePattern } from "./evimedCreditsRoutes.mjs";
import { createResearchAllowanceRoutes, researchAllowanceRoutePattern } from "./researchAllowanceRoutes.mjs";
import { createResearchCommerce } from "./researchCommerce.mjs";
import { CapsuleScanner } from "./capsuleScan.mjs";
import { createSourceRoutes } from "./sourceRoutes.mjs";
import { SourceUses, nameConversations, recordSourceUsesOfRun } from "./sourceUses.mjs";
import { createSourceDependents } from "./sourceDependents.mjs";
import { KnowledgeVaultExport } from "./knowledgeVaultExport.mjs";
import { projectDeliverables } from "./projectDeliverables.mjs";
import { projectComposition } from "./sourceComposition.mjs";
import { SourceIngestionWorker } from "./sourceWorker.mjs";
import { SourceUnderstandingRuns } from "./sourceUnderstandingRuns.mjs";
import { createSourceMaterials } from "./sourceMaterials.mjs";
import { createSourceUnderstandingRuntime } from "./sourceUnderstandingRuntime.mjs";
import { MethodDescriber } from "./methodDisplay.mjs";
import { removeSourceCopies, sourceAttemptId, sourceReadCopyDirectory } from "./sourceFiles.mjs";
import { DocumentParserClient } from "./documentParserClient.mjs";
import { createDeepSeekOcr, deepseekOcrMetricFamilies } from "./deepseekOcr.mjs";
import { createDocumentMetadataWriter } from "./documentMetadata.mjs";
import { createLocalDocumentReader } from "./documentLocalReader.mjs";
import { createConfiguredWebRenderer } from "./webRender.mjs";
import { createWebReader, webReadMetricFamilies, webReadTransportFor, webReadUserAgent } from "./webRead.mjs";
import { pagesReadFromSessions } from "./webReadPages.mjs";
import { createSourceChanges, sourceChangeMetricFamilies } from "./sourceChanges.mjs";
import { createSourceUpdateLookup, sourceUpdateMetricFamilies } from "./sourceUpdates.mjs";
import { geoValueSourceReplaced } from "./geoValueStore.mjs";
import { OpenListClient } from "./openListClient.mjs";
import { OpenListSourceConnector } from "./openListSourceConnector.mjs";
import { runUsageKeys } from "./runUsage.mjs";
import { researchDbCredentialsFromConfig } from "./researchDbCredentials.mjs";
import { createResearchDbPublisher } from "./researchDbPublish.mjs";
import { ResearchGoals } from "./researchGoalService.mjs";
import { researchGoalMetricFamilies } from "./researchGoalMetrics.mjs";
import { researchTeamMetricFamilies } from "./researchTeamMetrics.mjs";
import { ResearchTeams } from "./researchTeamService.mjs";
import { createResearchTeamRoutes } from "./researchTeamRoutes.mjs";
import { ScheduleWakes } from "./scheduleWake.mjs";
import { scheduleWakeMetricFamilies } from "./scheduleWakeMetrics.mjs";
import { researchDbMetricFamilies } from "./researchDbMetrics.mjs";
import { createResearchDbRoutes } from "./researchDbRoutes.mjs";
import { ResearchDbStaging } from "./researchDbStaging.mjs";
// 「前沿动态」, the frontier feed (plan 2026-09-21 §7): the plugin client, the
// ingest, package E's editor and pipeline, the reader's service and routes, and
// the worker that turns them.
import { KnowledgePluginClient } from "./knowledgePluginClient.mjs";
import { FrontierIngest } from "./frontierIngest.mjs";
import { FrontierMonthly } from "./frontierMonthly.mjs";
import { FrontierEditor } from "./frontierEditor.mjs";
import { FrontierFollowWatch } from "./frontierFollowMatches.mjs";
import { FrontierPipeline } from "./frontierPipeline.mjs";
import { FrontierTagStore } from "./frontierTags.mjs";
import { FrontierTagUpkeep } from "./frontierTagUpkeep.mjs";
import { FrontierService, frontierAudienceAllows, frontierDomainVocabulary, frontierMetricFamilies, frontierMetricsSnapshot,
  frontierReadiness } from "./frontierService.mjs";
import { createFrontierRoutes, frontierEventsBeacon, frontierRoutePattern, isFrontierItemsPath, isFrontierItemDetailPath, MOBILE_FRONTIER_ITEMS_PREFIX } from "./frontierRoutes.mjs";
import { FrontierInteractions } from "./frontierInteractions.mjs";
import { createFrontierReadingMetrics } from "./frontierReadingMetrics.mjs";
import { createEvidenceSourceReader } from "./evidenceSourceReader.mjs";
import { EvidenceZoneService } from "./evidenceZoneService.mjs";
import { createEvidenceFeed, evidenceFeedMetricFamilies } from "./evidenceFeed.mjs";
import { createEvidenceFlywheelMetrics } from "./evidenceFlywheelMetrics.mjs";
import { createGeoCardCitationReader } from "./geoCardCitations.mjs";
import { createEvidenceOutcomes, evidenceOutcomeMetricFamilies } from "./evidenceIncidents.mjs";
import { createEvidenceFeedRoutes } from "./evidenceFeedRoutes.mjs";
import { setEvidencePublicBase } from "./evidencePublicPaths.mjs";
import { createEvidencePublicRoutes, evidencePublicMetricFamilies } from "./evidencePublicRoutes.mjs";
import { platformContentCitedMetricFamilies } from "./evidenceCitationMetrics.mjs";
import { createEvidenceZoneRoutes } from "./evidenceZoneRoutes.mjs";
import { createEvidenceZoneWorkspace } from "./evidenceZoneWorkspace.mjs";
import { createEvidenceZoneTrials } from "./evidenceZoneTrials.mjs";
import { createEvidenceZonePackages } from "./evidenceZonePackages.mjs";
import { createEvidenceZonePackageDraft } from "./evidenceZonePackageDraft.mjs";
import { createTrialRegistryClient } from "./trialRegistryClient.mjs";
import { createEvidenceZoneReads } from "./evidenceZoneReads.mjs";
import { createEvidenceZoneCards } from "./evidenceZoneCards.mjs";
import { createEvidenceMysqlProvider } from "./evidenceMysqlProvider.mjs";
import { createEvidenceCardRelevance } from "./evidenceCardRelevance.mjs";
import { createEvidenceZoneSyncStore } from "./evidenceZoneSyncStore.mjs";
import { createEvidenceZoneDedup } from "./evidenceZoneDedup.mjs";
import { createEvidenceZoneDedupRoutes } from "./evidenceZoneDedupRoutes.mjs";
import { createEvidenceZoneSyncClient } from "./evidenceZoneSyncClient.mjs";
import { createEvidenceZoneSyncWorker } from "./evidenceZoneSyncWorker.mjs";
import { createEvidenceZoneDraft } from "./evidenceZoneDraft.mjs";
import { createEvidenceZonePlanner } from "./evidenceZonePlanner.mjs";
import { createEvidenceZoneWrites } from "./evidenceZoneWrites.mjs";
import { EvidenceCardFromResult } from "./evidenceCardFromResult.mjs";
import { EvidenceAuthors } from "./evidenceAuthors.mjs";
import { createCitationGift } from "./evidenceCitationGift.mjs";
import { EvidenceContinuation, evidenceOriginNotes } from "./evidenceContinuation.mjs";
import { EvidenceOrigins } from "./evidenceOrigins.mjs";
import { createEvidencePublishRoutes } from "./evidencePublishRoutes.mjs";
import { evidencePublishMetricFamilies } from "./evidencePublishMetrics.mjs";
import { createEvidenceSourceVerification, evidenceSourceVerificationMetricFamilies } from "./evidenceSourceVerification.mjs";
// Keeping the cards current and answering readers' challenges (flywheel F13, F14): composed after the result impact path they feed.
import { createEvidenceChangeLog, evidenceChangeLogMetricFamilies } from "./evidenceChangeLog.mjs";
import { createEvidenceUpkeep, createEvidenceUpkeepLoop, evidenceUpkeepMetricFamilies } from "./evidenceCurrency.mjs";
import { createChallengeJudge, createEvidenceChallenges, evidenceChallengeMetricFamilies } from "./evidenceChallenges.mjs";
import { createEvidenceFigures } from "./evidenceFigures.mjs";
import { createEvidenceUpkeepRoutes } from "./evidenceUpkeepRoutes.mjs";
import { parseModelJson } from "./frontierEditor.mjs";
import { FrontierWorker, ensureFrontierProject } from "./frontierWorker.mjs";
// Its second wave: events and the hot list, the daily and its push, 与你相关,
// the two reader actions, and the composer the worker ticks.
import { createEntityVocabulary, entityVocabularyMetricFamilies } from "./entityVocabulary.mjs";
import { FrontierEvents } from "./frontierEvents.mjs";
import { FrontierDaily } from "./frontierDaily.mjs";
import { FrontierWeekly } from "./frontierWeekly.mjs";
import { FrontierNotifications } from "./frontierNotifications.mjs";
import { createFrontierUsage } from "./frontierUsage.mjs";
import { FrontierProfiles } from "./frontierProfiles.mjs";
import { FrontierLeads } from "./frontierLeads.mjs";
import { FrontierTopics } from "./frontierTopics.mjs";
import { EvidenceZoneMembership } from "./evidenceZoneMembership.mjs";
import { FrontierActions } from "./frontierActions.mjs";
import { FrontierComposer } from "./frontierComposer.mjs";
// 「循证 GEO」 (build spec 2026-09-25): the schema's content store, the pages'
// service and routes, the runtime tools' gateway and the social channel. The
// measurement, market and orchestration packages attach to the composed
// `geo` object (`geo.worker`, `geo.orchestrator`, `geo.market`, `geo.exporter`).
import { GeoStore, deleteGeoProjectRows, deleteGeoUserRows, removeGeoScreenshotFiles } from "./geoStore.mjs";
import { createGeoDeliveryImport } from "./geoDeliveryImport.mjs";
import { createGeoArtifactRefresh, pinGeoRunOutputs } from "./geoPreservedRunImport.mjs";
import { GeoPlanContext } from "./geoPlanContext.mjs";
import { GeoSignals } from "./geoSignals.mjs";
import { GeoSignalDiscovery } from "./geoSignalDiscovery.mjs";
import { GeoSignalResults } from "./geoSignalResults.mjs";
import { GeoSourceReviews } from "./geoSourceReviews.mjs";
import { GeoSignalInputs } from "./geoSignalInputs.mjs";
import { GeoArticleResults } from "./geoArticleResults.mjs";
import { GeoCards } from "./geoCards.mjs";
import { GeoMembers } from "./geoMembers.mjs";
import { createGeoQuestionBank, questionBankSummary } from "./geoQuestionBank.mjs";
import { createGeoValueUpkeep } from "./geoValueUpkeep.mjs";
import { geoArticleGateBound, geoArticleGateOf } from "./geoWrites.mjs";
import { GeoService, geoAccountGeneration, geoAudienceAllows, isGeoPlaceholderName, geoMetricFamilies, geoMetricsSnapshot, geoReadiness, oldestPersonalConversation } from "./geoService.mjs";
import { createGeoRoutes, geoRoutePattern } from "./geoRoutes.mjs";
import { GEO_GATEWAY_PATH, createGeoGatewayHandler, geoGatewayRoutePattern } from "./geoGateway.mjs";
import { createSocialCrawlClient } from "./socialCrawlClient.mjs";
import { createSocialJobLedger } from "./geoSocialJobs.mjs";
// The moving parts (packages B, C and F): measurement ticks and rounds, the
// marketplace's ticks and hooks, the orchestrator, the worker and the notices.
import { GeoOrchestrator, geoBriefBlock, geoRunId } from "./geoOrchestrator.mjs";
import { GeoWorker, withGeoWorkerWarnings } from "./geoWorker.mjs";
import { createGeoNotifier } from "./geoNotify.mjs";
// 「虚拟临床研究」 (build plan 2026-09-28 §11.2). Composed in one call
// (`vcrComposition.mjs`) so the seven packages behind it never reach this
// file; off, or without a product database, the whole module is absent and
// every route answers 404 `vcr_not_enabled`.
import { composeVcr, vcrMetricFamilies, vcrMetricsSnapshot, withVcrEngineWarnings } from "./vcrComposition.mjs";
import { createAvailability } from "./availabilityModule.mjs";
import { availabilityMetricFamilies } from "./availabilityService.mjs";
import { createVcrRoutes, vcrRoutePattern } from "./vcrRoutes.mjs";
import { VCR_GATEWAY_PATH, createVcrGatewayHandler, vcrGatewayRoutePattern } from "./vcrGateway.mjs";
import { VcrOrchestrator, vcrBriefBlock, vcrRunId, vcrStoppedBlock } from "./vcrOrchestrator.mjs";
import { VcrWorker, createVcrWorkerLoops, withVcrWorkerWarnings } from "./vcrWorker.mjs";
import { createVcrDataIntake } from './vcrDataIntake.mjs';
import { readinessTerminology } from './terminologyReadiness.mjs';
import { createVcrUploadReceipts } from './vcrUploadReceipts.mjs';
import { recordNativeUploadAttempt } from "./nativeUploadActivity.mjs";
import { createVcrDraftSweeper, createVcrDraftUsage } from "./vcrDrafts.mjs";
import { createVcrNotifier } from "./vcrNotify.mjs";
import { createOfficialZoneLookup } from "./vcrZoneLink.mjs";
import { seedVcrCatalogue, vcrAudienceAllows, vcrReadiness } from "./vcrService.mjs";
import { deleteVcrProjectRows, deleteVcrUserRows, removeVcrArtifacts } from "./vcrStoreBase.mjs";
import { GeoMeasureStore } from "./geoMeasureStore.mjs";
import { createGeoDiagnosisReview } from "./geoDiagnosisReview.mjs";
import { createGeoLearningSignals } from "./geoLearningSignals.mjs";
import { countProbeTask, enqueueRound as enqueueGeoRound, geoMeasureState, tickProbe as tickGeoProbe } from "./geoProbeQueue.mjs";
import { tickParse as tickGeoParse } from "./geoJudge.mjs";
import { tickMetrics as tickGeoMetrics } from "./geoMetricsJob.mjs";
import { tickErrors as tickGeoErrors } from "./geoErrors.mjs";
import { GeoMarketStore } from "./geoMarketStore.mjs";
import { GeoMarketOperations } from "./geoMarketOperations.mjs";
import { cancelOrder as cancelGeoOrder, clearStop as clearGeoMarketStop, confirmTopup as confirmGeoTopup, markOrderLost as markGeoOrderLost,
  marketStatus as geoMarketStatus, noteCitation as noteGeoCitation, previewOutlets as previewGeoOutlets, recheckSelectedDomain, resolveUnknownOrder as resolveGeoUnknownOrder,
  setBudget as setGeoBudget,
  tickCatalogue as tickGeoCatalogue, tickOrders as tickGeoOrders, tickPoll as tickGeoPoll, tickReconcile as tickGeoReconcile,
  tickTopups as tickGeoTopups, tickVerify as tickGeoVerify } from "./geoMarket.mjs";
import { createMediaMarketClient } from "./mediaMarketClient.mjs";
import { GeoInclusionClient, inclusionEnabled } from "./geoInclusionClient.mjs";
import { assertBoundedRunAffordable, boundedRunBudget } from "./boundedRunBudget.mjs";
import { createImModule } from "./imService.mjs";
import { CAPSULE_GATEWAY_PATH, createCapsuleGatewayHandler, createNativeCapsuleSearch } from "./capsuleGateway.mjs";
import { MEMORY_GATEWAY_PATH, personDecisionMessages, createMemoryGatewayHandler, memoryGatewayRoutePattern } from "./memoryGateway.mjs";
import { createGoalStatusReader } from './memoryGoalStatus.mjs';
import { createClinicalSegments } from './memoryClinicalSegments.mjs';
import { createAccountProjections } from './memoryAccountProjections.mjs';
import { humanInputReceipt } from './memoryHumanSegments.mjs';
import { createMemoryAdmission } from "./memoryAdmission.mjs";
import { isPlatformStartedRun } from "./memoryDispatch.mjs";
import { OpenVikingSessions } from "./openVikingSessions.mjs";
import { NativeMemoryOverlay } from "./nativeMemoryOverlay.mjs";
import { NativeMemoryStore, nativeConversationTitleKey } from "./nativeMemoryStore.mjs";
import { NativeMemoryImport } from "./nativeMemoryImport.mjs";
import { withNativeMemoryWrite } from './nativeMemoryWriteFence.mjs';
import { ConversationSourceDeletionLedger } from './conversationSourceDeletionPersistence.mjs';
import { ConversationSourceDeletionService } from './conversationSourceDeletionService.mjs';
import { createConversationSourceDeletionRoutes } from './conversationSourceDeletionRoutes.mjs';
import { nativeFileId } from './nativeMemoryStore.mjs';
import { MemoryHistory, MemoryHistoryLedger } from './memoryHistory.mjs';
import { createMemoryHistorySources } from './memoryHistorySources.mjs';
import { safetyClassifier } from './memorySafetyMigration.mjs';
import { NativeMemoryWorker } from "./nativeMemoryWorker.mjs";
import { NativeTurnCommit } from "./nativeTurnCommit.mjs";
import { createRejectionJudge } from "./nativeMemoryRejections.mjs";
import { createPreferenceJudge } from "./nativeMemoryPreferences.mjs";
import { createPastedInstructionJudge } from "./nativeMemoryPastedInstructions.mjs";
import { createVerificationJudge } from './nativeMemoryVerification.mjs';
import { NativeMemoryConsolidation } from "./nativeMemoryConsolidation.mjs";
import { nativeMemoryMetricFamilies } from "./nativeMemoryMetrics.mjs";
import { knowledgeQueueMetricFamilies } from "./knowledgeQueueMetrics.mjs";
import { REVISION_GATEWAY_PATH, createRevisionGatewayHandler } from "./revisionGateway.mjs";
import { OidcService, validateOidcSettings } from "./oidc.mjs";
// The `evimed` login mode (fusion plan 2026-09-26 §9.2): the EviMed shell's
// signed-in user becomes a Science session without signing in twice.
import { EvimedAuthService, evimedAuthReadiness } from "./evimedAuthService.mjs";
import { EvimedAccountService, isEvimedAccountPath, validateEvimedAccountSettings } from "./evimedAccountService.mjs";
import { createEvimedAuthRoutes, evimedAuthRoutePattern } from "./evimedAuthRoutes.mjs";
import { EvimedSearchService } from "./evimedSearchService.mjs";
import { createEvimedSearchRoutes, EVIMED_SEARCH_PATH } from "./evimedSearchRoutes.mjs";
import { EvimedEvidenceZoneService } from "./evimedEvidenceZoneService.mjs";
import { createEvimedEvidenceZoneRoutes, EVIMED_EVIDENCE_ZONE_PATH } from "./evimedEvidenceZoneRoutes.mjs";
import { EvimedEvidenceCardsService } from "./evimedEvidenceCardsService.mjs";
import { createEvimedEvidenceCardsRoutes } from "./evimedEvidenceCardsRoutes.mjs";
import { EvimedMembershipService } from "./evimedMembershipService.mjs";
import { createEvimedMembershipRoutes, EVIMED_MEMBERSHIP_PATH } from "./evimedMembershipRoutes.mjs";
import { EvidenceZoneLinks } from "./evidenceZoneLinks.mjs";
import { createEvidenceZoneLinkRoutes } from "./evidenceZoneLinkRoutes.mjs";
import { EvidenceZoneCreation } from "./evidenceZoneCreation.mjs";
import { createEvidenceZoneCreationRoutes } from "./evidenceZoneCreationRoutes.mjs";
import { runtimeReleasePolicyError } from "./releaseManifest.mjs";
import {
  RUNTIME_CAPABILITY_SKILLS_DIR,
  RUNTIME_KERNEL_NAME,
  RuntimeManager,
  runtimeCompactionSettings,
  runtimeNetworkRequiresEgressOptIn,
  runtimeNetworkUsesHostOrContainer,
  validateEviMedAdapterConfig,
} from "./runtimeManager.mjs";
import { createStore, projectDisplayName, projectIdFromName, requestSessionReference } from "./store.mjs";
import { DEVICE_REQUEST, deviceTokenRouteAllowed } from "./channels/deviceTokens.mjs";
import { AUTH_SESSIONS_PATH, authSessionRoutePattern, createAuthSessionRoutes } from "./authSessionRoutes.mjs";
import { readinessSaasProfile } from "./saasProfile.mjs";
import { TaskManager } from "./taskManager.mjs";
import { RunEventHub, attachRunStream, resumePosition } from "./runEventStream.mjs";
import { RuntimeEventPump } from "./dshEventPump.mjs";
import { createRuntimeUiServer } from "./runtimeUiServer.mjs";
import { UploadOwnership, reportUploadOwnershipFailure } from "./uploadOwnership.mjs";
import { createManagedBrowserService } from "./managedBrowserService.mjs";
import { assertRuntimeUiFrameConfiguration, issueRuntimeUiFrame, releaseRuntimeUiFrameCookie, renewRuntimeUiFrame } from "./runtimeUiFrames.mjs";
import { DEEPSEEK_RECEIPT_RENEWAL_COMMAND, deepSeekReleaseReceiptFreshness, readDeepSeekReleaseReceiptFile } from "../../../scripts/ops/deepseek-kernel-release-gate.mjs";
import {
  HttpError,
  apiBaseFromRequest,
  attachmentDisposition,
  appendJsonLineNoFollow,
  assertNoSymlinkPath,
  assertObject,
  assertProjectCapacity,
  assertSameSiteBrowserRequest,
  assertString,
  clearSessionCookie,
  cloneFileNoFollow,
  directorySize,
  mimeFor,
  normalizeRoot,
  normalizeWorkspaceRelativePath,
  openScopedDirectoryNoFollow,
  openScopedFileNoFollow,
  randomId,
  readJson,
  readFileNoFollow,
  readJsonWithSize,
  resolveScopedPath,
  safeId,
  sendError,
  sendJson,
  withProjectStorageMutation,
  writeFileAtomicNoFollow,
} from "./security.mjs";

// How often a running agent is polled for progress. The run monitor's limits are
// expressed as counts of this interval, so it has to be stated once rather than
// repeated as a literal at each call site.
const AGENT_RUN_MONITOR_INTERVAL_MS = 500;

function originFor(value) {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function isLocalDevelopmentOrigin(origin) {
  try {
    const url = new URL(origin);
    return ["localhost", "127.0.0.1", "::1"].includes(url.hostname);
  } catch {
    return false;
  }
}

function isAllowedCorsOrigin(origin, config) {
  if (config.corsOrigins.includes(origin)) return true;
  const publicOrigin = originFor(config.publicUrl);
  if (publicOrigin && publicOrigin === origin) return true;
  return !config.production && isLocalDevelopmentOrigin(origin);
}

function applyCors(req, res, config) {
  const origin = req.headers.origin;
  if (!origin) return;
  if (isAllowedCorsOrigin(origin, config)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Open-Science-Project, X-Open-Science-CSRF",
    );
    res.setHeader("Access-Control-Expose-Headers", "X-Open-Science-Request-Id");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  }
}

function applySecurityHeaders(res, config) {
  if (!config.securityHeaders) return;
  const publicOrigin = originFor(config.publicUrl);
  // The kernel's browser application is the product's session surface and it
  // is served on an origin of its own, so `default-src 'self'` would refuse to
  // frame it. Named rather than widened: only that origin.
  const uiOrigin = config.runtimeUiProxyEnabled ? originFor(config.runtimeUiPublicOrigin) : null;
  // …and `connect-src` has to name it too. The shell asks whether that origin
  // is reachable before it frames it, because an iframe cannot report a
  // network failure and a frame pointed at a blocked port spins forever. That
  // question is a `fetch`, which `connect-src` governs — so with only
  // `frame-src` widened, our own policy refused the probe, the probe reported
  // the origin unreachable, and the frame was never rendered even when the
  // origin was fine. Observed in a real browser on 2026-09-04; the unit tests
  // could not see it, because a test browser has no CSP.
  const connectSrc = [
    config.production ? "connect-src 'self'" : "connect-src 'self' http://127.0.0.1:* http://localhost:* ws: wss:",
    uiOrigin,
  ].filter(Boolean).join(" ");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  if (publicOrigin?.startsWith("https://")) {
    res.setHeader("Strict-Transport-Security", "max-age=31536000");
  }
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      connectSrc,
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "font-src 'self' data:",
      "style-src 'self' 'unsafe-inline'",
      "script-src 'self' 'unsafe-eval'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self' https://openapi.alipay.com",
      "frame-ancestors 'none'",
      // `'self'` is the file preview: a PDF or a page is shown in a frame of
      // `/api/files/preview/…` on this origin. Without it every preview drawer
      // in the product showed Chrome's 「该内容被屏蔽了」 (2026-09-24). What
      // that frame may do is the preview response's own policy
      // (`previewContentSecurityPolicy`); the shell itself stays unframeable.
      ["frame-src 'self'", uiOrigin].filter(Boolean).join(" "),
    ].join("; "),
  );
}

function routePath(req) {
  return new URL(req.url ?? "/", "http://open-science.local").pathname;
}

function decodeRouteComponent(value, label) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new HttpError(400, "invalid_encoding", `${label} contains invalid percent encoding.`);
  }
}

/**
 * Turns a browser's answer into the outcome the kernel accepts.
 *
 * The kernel's own vocabulary is not exposed to the client, deliberately. Its
 * gateway validates outcomes with exact-key equality and its approval service
 * normalizes anything outside a four-word vocabulary to `unavailable` — so a
 * pass-through would let a caller mint a shape that is either refused at the
 * boundary or silently downgraded into a refusal, and in both cases the person
 * who clicked "allow" would be told it worked. Two decisions go over the wire;
 * this is where they become the kernel's words.
 *
 * `question` answers carry the person's text, which the kernel takes verbatim.
 *
 * @param {Record<string, any>} body
 * @returns {{ kind: 'result', value: unknown }}
 */
function interactionOutcome(body) {
  const decision = String(body?.decision ?? "");
  if (decision === "allow") return { kind: "result", value: "allowed-once" };
  if (decision === "deny") return { kind: "result", value: "rejected" };
  if (decision === "answer") {
    const answer = body?.answer;
    if (typeof answer !== "string" || !answer.trim()) {
      throw new HttpError(400, "interaction_answer_missing", "An answer decision needs the text to send back.");
    }
    return { kind: "result", value: answer };
  }
  throw new HttpError(400, "interaction_decision_invalid", 'Decision must be one of "allow", "deny" or "answer".');
}

function decodeTail(pathname, prefix, label = "path") {
  const tail = pathname.slice(prefix.length).replace(/^\/+/, "");
  return decodeRouteComponent(tail, label);
}

function requestIdFor(req) {
  const header = req.headers["x-request-id"];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,128}$/.test(value)) return value;
  return randomId("req_");
}

function routePattern(pathname) {
  const serviceAccessPattern = serviceAccessRoutePattern(pathname);
  if (serviceAccessPattern) return serviceAccessPattern;
  if (pathname === "/api/health" || pathname === "/api/ready" || pathname === "/api/me" || pathname === KB_SEARCH_API_PATH) return pathname;
  if (pathname.startsWith(`${CAPSULE_GATEWAY_PATH}/`)) return `${CAPSULE_GATEWAY_PATH}/:action`;
  if (pathname.startsWith(`${MEMORY_GATEWAY_PATH}/`)) return memoryGatewayRoutePattern(pathname);
  if (pathname === "/api/document-exports") return pathname;
  if (pathname.startsWith("/api/document-exports/")) return "/api/document-exports/:id/:action/:format";
  if (pathname === "/api/capsules") return pathname;
  if (pathname.startsWith("/api/capsules/")) return "/api/capsules/:id/:action";
  if (pathname === "/api/inbox") return pathname;
  if (pathname.startsWith("/api/inbox/")) return "/api/inbox/:id/:action";
  if (pathname === "/api/auth/register") return pathname;
  if (pathname === AUTH_SESSIONS_PATH || pathname.startsWith(`${AUTH_SESSIONS_PATH}/`)) return authSessionRoutePattern(pathname);
  if (pathname === "/api/account" || pathname === "/api/account/export" || pathname === "/api/account/usage" || pathname === "/api/account/usage/runs") return pathname;
  if (pathname === "/api/account/allowance" || pathname.startsWith("/api/account/allowance/")) return researchAllowanceRoutePattern(pathname);
  if (pathname === "/api/connectors") return pathname;
  if (pathname.startsWith("/api/connectors/")) return "/api/connectors/:connector";
  if (pathname === "/api/ops/metrics") return pathname;
  if (pathname === "/api/ops/native-memory/consolidation") return pathname;
  if (pathname === "/api/ops/evidence-flywheel") return pathname;
  if (pathname === "/api/ops/frontier-usage") return pathname;
  if (pathname === "/api/ops/frontier-reading") return pathname;
  if (pathname === ALERT_RECEIVER_PATH) return pathname;
  if (pathname === "/api/ops/usage/by-purpose") return pathname;
  if (pathname === "/api/availability" || pathname === "/api/ops/availability") return pathname;
  if (pathname.startsWith("/api/auth/oidc/")) return "/api/auth/oidc/:action";
  if (pathname.startsWith("/api/auth/evimed")) return evimedAuthRoutePattern(pathname);
  if (pathname === EVIMED_SEARCH_PATH || pathname.startsWith(`${EVIMED_SEARCH_PATH}/`)) return `${EVIMED_SEARCH_PATH}/:category/:action`;
  if (pathname === EVIMED_EVIDENCE_ZONE_PATH || pathname.startsWith(`${EVIMED_EVIDENCE_ZONE_PATH}/`)) return `${EVIMED_EVIDENCE_ZONE_PATH}/:operation`;
  if (pathname === EVIMED_MEMBERSHIP_PATH || pathname.startsWith(`${EVIMED_MEMBERSHIP_PATH}/`)) return `${EVIMED_MEMBERSHIP_PATH}/:operation`;
  if (
    pathname === "/api/auth/login" ||
    pathname === "/api/auth/logout" ||
    pathname === "/api/auth/password" ||
    pathname === "/api/auth/dev-login" ||
    pathname === "/api/auth/methods"
  ) return pathname;
  if (pathname === "/api/projects" || pathname === "/api/tasks" || pathname === "/api/commands") return pathname;
  if (pathname.startsWith("/api/projects/")) {
    return pathname.endsWith("/export") ? "/api/projects/:projectId/export" : "/api/projects/:projectId";
  }
  if (pathname.startsWith("/api/commands/")) return "/api/commands/:command";
  if (pathname.startsWith("/api/tasks/")) return "/api/tasks/:taskId";
  if (pathname.startsWith("/api/logs/")) return "/api/logs/:kind";
  if (pathname === "/api/feedback/events") return pathname;
  const userFeedbackPattern = userFeedbackRoutePattern(pathname);
  if (userFeedbackPattern) return userFeedbackPattern;
  // Its own label: the composer asks on every pause in typing, so it must be
  // readable on the dashboard rather than folded into the `/api/:route` bucket.
  if (pathname === ROUTING_DECISION_PATH) return pathname;
  if (pathname.startsWith("/api/memory/")) return "/api/memory/:route";
  if (pathname.startsWith("/api/agent-memory/v1")) return "/api/agent-memory/v1/:action";
  if (pathname.startsWith("/api/agent-keys/")) return "/api/agent-keys/:keyId";
  if (pathname === "/api/agent-keys") return pathname;
  if (pathname.startsWith("/api/runtime-ui/")) return "/api/runtime-ui/:projectId/*";
  if (pathname.startsWith("/api/opencode/")) return "/api/opencode/:projectId/* (retired)";
  if (pathname.startsWith("/api/runs/") && pathname.includes("/interactions/")) return "/api/runs/:id/interactions/:eventId";
  if (pathname.startsWith("/api/runs/") && pathname.endsWith("/events")) return "/api/runs/:id/events";
  if (pathname.startsWith("/api/runs/") && pathname.endsWith("/usage")) return "/api/runs/:id/usage";
  if (pathname === "/api/runtime/sessions") return "/api/runtime/sessions";
  if (pathname.startsWith("/api/runtime/sessions/") && pathname.endsWith("/transcript")) return "/api/runtime/sessions/:id/transcript";
  if (pathname.startsWith("/api/files/preview/")) return "/api/files/preview/:path";
  if (pathname.startsWith("/api/files/download/")) return "/api/files/download/:path";
  if (pathname === "/api/files/upload") return pathname;
  if (pathname === "/api/frontier" || pathname.startsWith("/api/frontier/")) return frontierRoutePattern(pathname);
  if (pathname === "/api/review" || pathname.startsWith("/api/review/")) return reviewRoutePattern(pathname);
  if (pathname === "/api/geo" || pathname.startsWith("/api/geo/")) return geoRoutePattern(pathname);
  if (pathname === "/api/credits" || pathname.startsWith("/api/credits/")) return evimedCreditsRoutePattern(pathname);
  if (pathname === "/api/simulated-wallet" || pathname.startsWith("/api/simulated-wallet/")) return simulatedWalletRoutePattern(pathname);
  if (pathname.startsWith("/api/")) return "/api/:route";
  // The internal gateways carry the runtime's entire outbound traffic —
  // every model call, every source fetch, every search, every probe. They used
  // to fall through to "/static", so a provider 401 storm and a wave of images
  // were the same line on the dashboard. The probe keeps its own label rather
  // than sharing the source gateway's: it is metered and audited separately
  // because it is a different kind of traffic with a different failure mode.
  if (
    isModelGatewayPath(pathname) ||
    pathname === PUBLIC_SOURCE_GATEWAY_PATH ||
    pathname === WEB_SEARCH_GATEWAY_PATH ||
    pathname === GEO_PROBE_GATEWAY_PATH ||
    pathname === REVISION_GATEWAY_PATH ||
    pathname === CONNECTOR_CREDENTIAL_GATEWAY_PATH ||
    pathname === ENGINE_USAGE_PATH ||
    pathname === ENGINE_MODEL_TOKEN_PATH ||
    pathname === KB_SEARCH_GATEWAY_PATH ||
    pathname === KB_BROWSE_GATEWAY_PATH ||
    pathname === FRONTIER_GATEWAY_PATH
  ) return pathname;
  // The rest of the runtime's and the engines' gateways: one label each, a prefix gateway's operations folded
  // into `:action` so a caller cannot mint labels. Until 2026-10-10 these fell through to "/static" too
  // (production: 181 workload-token refusals in a day filed as static traffic, their gateway unknowable).
  if (pathname === JUDGE_GATEWAY_PATH || pathname === TOOL_UNIVERSE_GATEWAY_PATH) return pathname;
  for (const prefix of [DATA_SEMANTICS_GATEWAY_PATH, EXTENSION_GATEWAY_PATH, RESULT_GATEWAY_PATH]) {
    if (pathname === prefix || pathname.startsWith(`${prefix}/`)) return `${prefix}/:action`;
  }
  if (pathname.startsWith(REVIEW_GATEWAY_PREFIX)) return pathname.startsWith(`${REVIEW_GATEWAY_PREFIX}deliverables/`) ? `${REVIEW_GATEWAY_PREFIX}deliverables/:id` : pathname;
  if (pathname.startsWith(`${GEO_GATEWAY_PATH}/`)) return geoGatewayRoutePattern(pathname);
  if (pathname.startsWith(`${VCR_GATEWAY_PATH}/`)) return vcrGatewayRoutePattern(pathname);
  if (pathname === "/api/vcr" || pathname.startsWith("/api/vcr/")) return vcrRoutePattern(pathname);
  return pathname === "/" ? "/" : "/static";
}

function uploadJsonLimit(config) {
  return Math.max(config.maxJsonBytes, Math.ceil(config.maxFileBytes * 1.4) + 8192);
}

function commandJsonLimit(config, command) {
  return command === "upload_file" ? uploadJsonLimit(config) : config.maxJsonBytes;
}

const runtimeLifecycleCommands = new Map([
  ["start_runtime", "start"],
  ["stop_runtime", "stop"],
  ["restart_runtime", "restart"],
]);

class FixedWindowRateLimiter {
  constructor() {
    this.buckets = new Map();
  }

  check(key, { max, windowMs, code = "rate_limited", label = "requests" }) {
    if (!Number.isFinite(max) || max <= 0 || !Number.isFinite(windowMs) || windowMs <= 0) return;
    const now = Date.now();
    const current = this.buckets.get(key);
    const bucket = !current || current.resetAt <= now ? { count: 0, resetAt: now + windowMs } : current;
    bucket.count += 1;
    this.buckets.set(key, bucket);
    if (bucket.count > max) {
      throw new HttpError(429, code, `Too many ${label}.`, {
        retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000),
      });
    }
    if (this.buckets.size > 10_000) this.prune(now);
  }

  prune(now = Date.now()) {
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key);
    }
  }
}

const httpDurationBuckets = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120];
const knownHttpMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

function metricHttpMethod(value) {
  const method = String(value ?? "").toUpperCase();
  return knownHttpMethods.has(method) ? method : "OTHER";
}

function metricErrorCode(value) {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(value) ? value : "unknown_error";
}

function requestStartsMutation(req, pathname) {
  const method = String(req.method ?? "GET").toUpperCase();
  return ["POST", "PUT", "PATCH", "DELETE"].includes(method)
    || (method === "GET" && ["/api/auth/oidc/start", "/api/auth/oidc/callback"].includes(pathname));
}

class OperationalMetrics {
  constructor() {
    this.activeRequests = 0;
    this.requests = new Map();
    this.errors = new Map();
    this.durations = new Map();
  }

  start(req, pathname) {
    this.activeRequests += 1;
    return {
      method: metricHttpMethod(req.method),
      route: routePattern(pathname),
      startedAt: process.hrtime.bigint(),
    };
  }

  finish(operation, { statusCode, errorCode = null }) {
    this.activeRequests = Math.max(0, this.activeRequests - 1);
    const status = Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 499;
    const statusClass = `${Math.floor(status / 100)}xx`;
    const labels = {
      method: operation.method,
      route: operation.route,
      status_code: String(status),
      status_class: statusClass,
    };
    const requestKey = JSON.stringify(labels);
    const request = this.requests.get(requestKey) ?? { labels, value: 0 };
    request.value += 1;
    this.requests.set(requestKey, request);

    const duration = Number(process.hrtime.bigint() - operation.startedAt) / 1_000_000_000;
    const durationLabels = { method: operation.method, route: operation.route };
    const durationKey = JSON.stringify(durationLabels);
    const series = this.durations.get(durationKey) ?? {
      labels: durationLabels,
      count: 0,
      sum: 0,
      buckets: httpDurationBuckets.map(() => 0),
    };
    series.count += 1;
    series.sum += duration;
    for (let index = 0; index < httpDurationBuckets.length; index++) {
      if (duration <= httpDurationBuckets[index]) series.buckets[index] += 1;
    }
    this.durations.set(durationKey, series);

    if (errorCode) {
      const errorLabels = { route: operation.route, code: metricErrorCode(errorCode) };
      const errorKey = JSON.stringify(errorLabels);
      const error = this.errors.get(errorKey) ?? { labels: errorLabels, value: 0 };
      error.value += 1;
      this.errors.set(errorKey, error);
    }
  }

  snapshot() {
    return {
      activeRequests: this.activeRequests,
      requests: [...this.requests.values()],
      errors: [...this.errors.values()],
      durations: [...this.durations.values()],
    };
  }
}

/**
 * A failed recall, for a dispatch that must not answer without memories.
 *
 * A research-memory store exists exactly when the control-plane database does,
 * so a store that is there and cannot answer is a fault rather than a
 * deployment choice: the agent would otherwise reply as if the researcher had
 * never told it anything, and nothing in the reply would say so. The only other
 * way a recall throws is a strict index that is down, which is the operator
 * asking for exactly this. Definitive, because a repair attempt would run the
 * same broken recall again.
 *
 * @param {any} error
 */
/**
 * A dispatch's explicit line (`line` on `POST /api/agent-runs/dispatch`):
 * `"answer"` for the answer line, or the id of a public capability. Null when
 * the caller chose nothing. A choice is only meaningful where the platform
 * would otherwise route — an open conversation; one bound to a capability
 * already has its line, and a choice there is refused rather than ignored.
 *
 * @param {unknown} value
 * @param {any} boundSession
 * @param {readonly any[]} routableAgents public capabilities, answer line excluded
 * @returns {{ agent: any | null } | null}
 */
function chosenDispatchLine(value, boundSession, routableAgents) {
  if (value == null) return null;
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) {
    throw new HttpError(400, "invalid_agent_run", "line must be \"answer\" or a capability id.");
  }
  if (boundSession?.mode !== "open-domain") {
    throw new HttpError(400, "invalid_agent_run", "A line can be chosen only in an open conversation; this one is bound to a capability.");
  }
  if (value === "answer") return { agent: null };
  const agent = routableAgents.find((candidate) => candidate.id === value);
  if (!agent) throw new HttpError(400, "invalid_agent_run", "line names no capability this deployment offers.");
  return { agent };
}

function memoryRecallRejection(error) {
  /** @type {any} */
  const rejection = error instanceof HttpError
    ? error
    : new HttpError(503, "memory_unavailable", "Required research memory is unavailable.");
  rejection.definitivelyRejected = true;
  return rejection;
}

/**
 * Whether a run was started by a machine rather than a person: an evaluation
 * or acceptance harness that said so at dispatch, or an independent verification
 * the retired scheduler ran. Such a run's completion is recorded in the inbox without notifying
 * anyone (C1).
 * @param {Record<string, any>} run
 */
/**
 * One run's usage from the ledger's per-run aggregate (C3 `usage`). A run is
 * stamped under its own id by the model gateway, and a bounded run
 * under the id its runtime was minted for, which is the run's
 * dispatch id; both are read and added. Null when nothing was attributed.
 * @param {Map<string, any>} summaries @param {Record<string, any>} run
 */
/**
 * How long after a run started its first attributed model call may come and
 * the run still count as measured. A run's first call follows its start by
 * seconds; one whose first attributed call came later than this began before
 * calls were attributed (2026-09-18), and the sum of what was attributed
 * afterwards — a title, a memory pass — would read as the run's whole cost.
 */
export const RUN_USAGE_START_SLACK_MS = 10 * 60_000;

export function runUsageFrom(summaries, run) {
  const parts = runUsageKeys(run).map(id => summaries.get(id)).filter(Boolean);
  if (parts.length === 0) return null;
  const started = Date.parse(run.startedAt ?? run.createdAt ?? "");
  const firsts = parts.map((part) => Date.parse(part.firstRequestAt ?? "")).filter(Number.isFinite);
  if (Number.isFinite(started) && firsts.length > 0 && Math.min(...firsts) - started > RUN_USAGE_START_SLACK_MS) return null;
  const sum = (field) => parts.reduce((total, part) => total + (Number(part[field]) || 0), 0);
  return {
    requests: sum("requests"), inputTokens: sum("inputTokens"), cachedInputTokens: sum("cachedInputTokens"),
    outputTokens: sum("outputTokens"), costCny: Math.round(sum("costCny") * 1e6) / 1e6,
  };
}

export function automatedRun(run) {
  return run?.automated === true
    // A run the retired scheduler wrote before 2026-11: its route reason is all that says a machine started it.
    || String(run?.effectiveRouteReason ?? "").startsWith("autopilot:")
    || isVerificationRun(run);
}

/**
 * The open calls of an account's month — reserved and not yet settled, or
 * never reported (`uncertain`) — without the platform's own background ones.
 *
 * Money is never read from these fields (`cost` is settled spend only), but
 * the page states their count, and a learning step's cut stream is not a call
 * the researcher made. Rounded to the ledger's own money scale.
 * @param {any} summary @param {any} background the same summary, narrowed to the background purposes
 */
export function accountOpenUsage(summary, background) {
  const less = (/** @type {string} */ field) => Math.max(0, Number(summary?.[field] ?? 0) - Number(background?.[field] ?? 0));
  const money = (/** @type {string} */ field) => Math.round(less(field) * 1e6) / 1e6;
  return {
    reservedCalls: less("reservedCalls"),
    uncertainCalls: less("uncertainCalls"),
    reservedCost: money("reservedCost"),
    uncertainCost: money("uncertainCost"),
  };
}

/**
 * The request header a harness marks its dispatches with, equivalent to
 * `automated: true` in the dispatch body: a probe, an audit, an acceptance or
 * an evaluation driver says "this run is the platform checking itself", so
 * nothing learns from it and nobody is notified of it.
 */
export const AUTOMATED_REQUEST_HEADER = "x-evimed-automated";

/** @param {{headers?: Record<string, string | string[] | undefined>}} req @returns {boolean} */
export function automatedRequest(req) {
  const value = req?.headers?.[AUTOMATED_REQUEST_HEADER];
  const first = Array.isArray(value) ? value[0] : value;
  return ["1", "true"].includes(String(first ?? "").trim().toLowerCase());
}

function normalizeClientAddress(value) {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  if (!candidate || candidate.length > 64 || isIP(candidate) === 0) return null;
  return candidate.toLowerCase();
}

/**
 * The address the API's rate limits and audit records are keyed on.
 *
 * Behind a trusted proxy this is the entry of `X-Forwarded-For` our own
 * proxies wrote: the right-most one with one proxy, the second from the right
 * with two (`OPEN_SCIENCE_TRUSTED_PROXY_HOPS`). The left-most entry is whatever
 * the browser sent. The bundled Caddy replaces the header, so the two agree there, but the
 * production nginx site (`deploy/web/nginx`, `$proxy_add_x_forwarded_for`)
 * appended to the client's chain, and reading the first entry let any caller
 * pick a fresh rate-limit bucket (login attempts included) per request by
 * sending a made-up `X-Forwarded-For`.
 * @param {any} req @param {Record<string, any>} config
 */
function clientAddress(req, config) {
  const direct = normalizeClientAddress(req.socket.remoteAddress) ?? "unknown";
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const value = Array.isArray(forwarded) ? forwarded.join(",") : forwarded;
    if (typeof value === "string") {
      const chain = value.split(",");
      // A short chain does not establish the configured trust boundary; fall
      // back to the direct peer rather than accepting a caller-controlled hop.
      const hops = Number.isSafeInteger(config.trustedProxyHops) && config.trustedProxyHops > 0 ? config.trustedProxyHops : 1;
      const client = chain.length >= hops ? normalizeClientAddress(chain[chain.length - hops]) : null;
      if (client) return client;
    }
  }
  return direct;
}

/** TypeScript infers a destructured parameter as exactly the shape its
 *  defaults name, which rejects every other property a caller passes.
 *  @param {any} overrides
 */
/**
 * A file of a project's workspace by its path relative to it, read without following links; null when it cannot be read.
 * What 「循证 GEO」 reads a claim's preserved source and an article's text with.
 * @param {{ workspaceDir: string }} controlProject
 */
function geoSourceReaderOf(controlProject) {
  return async (/** @type {string} */ relative) => {
    try { return String(await readFileNoFollow(controlProject.workspaceDir, resolveScopedPath(controlProject.workspaceDir, relative), "utf8")); } catch { return null; }
  };
}

export function createWebApiApp(overrides = {}, {extensionIntegrationFactory = createHostedExtensionIntegration, runtimeManagerFactory = (config, hooks) => new RuntimeManager(config, hooks)} = {}) {
  if(typeof extensionIntegrationFactory !== "function" || typeof runtimeManagerFactory !== "function") throw new TypeError("Invalid server constructor factory.");
  const config = loadConfig(overrides);
  // Where the public evidence pages, their API, the sitemap and the feed are served: one setting, read by everything that writes or answers
  // one of their addresses (`evidencePublicPaths.mjs`), made once here.
  setEvidencePublicBase(config.evidencePublicBasePath);
  // Whether a project is the platform's own, for its owner (`internalProjects.mjs`): a name alone is never enough.
  const internalFor = (/** @type {unknown} */ userId, /** @type {unknown} */ projectId) => isInternalProjectOf(config, userId, projectId);
  // What the person's own lists leave out: the platform's projects, and the data-analysis API's (made and deleted through that API, kept in
  // the person's account for their own data). Not `internalFor`: an analysis's runs are the person's, charged and counted like any other.
  const hiddenFor = (/** @type {unknown} */ userId, /** @type {unknown} */ projectId) => internalFor(userId, projectId) || isDataAnalysisProject(String(projectId));
  const managedBrowser = overrides.managedBrowserService ?? createManagedBrowserService(config);
  // All consumers must see the same validated generation. Retry transient reads
  // before admission, never replace an invalid policy with a display fallback.
  const agentRegistry = retryWithBackoff(
    () => withDeadline(() => loadAgentRegistry({ packageDirs: config.agentPackageDirs, capabilityDirs: config.capabilityDirs, capabilitySkillsDir: config.capabilitySkillsDir }), 15_000, "registry_deadline"),
    { retryable: (error) => error instanceof Error && "code" in error && ["EIO", "EMFILE", "ENFILE", "ESTALE", "registry_deadline"].includes(String(error.code)) },
  );
  const store = createStore(config, { databasePool: overrides.databasePool });
  const productDatabase = "database" in store ? store.database : null;
  // One sign-in, one token, one permission policy and one audit trail for the
  // platform's services (serviceAccess.mjs, serviceAudit.mjs).
  const serviceAccess = overrides.serviceAccess ?? new ServiceAccess({
    ...config.serviceAuth,
    operatorUsers: config.operatorUsers,
    store,
  });
  const serviceAuditLog = overrides.serviceAuditLog ?? new ServiceAuditLog({
    database: productDatabase,
    retentionDays: config.serviceAuth?.auditRetentionDays,
  });
  for (const problem of serviceAccess.problems) process.stderr.write(`service access: ${problem}\n`);
  // What `audit()` writes to a project's own ledger is also the person's
  // history in the central trail, so one place answers "who did what".
  centralAuditSinks.set(config, (/** @type {Record<string, any>} */ event) => serviceAuditLog.record(CONTROL_PLANE_AUDIT_SERVICE, event));
  const serviceAccessRoutes = createServiceAccessRoutes({
    store,
    access: serviceAccess,
    auditLog: serviceAuditLog,
    clientAddress: (req) => clientAddress(req, config),
    requestId: (req) => requestIdFor(req),
    sessionReferenceOf: (req) => requestSessionReference(config, req),
    log: (message, fields) => process.stderr.write(`${message} ${JSON.stringify(fields)}\n`),
  });
  // A researcher's own connector credentials. Postgres-backed and keyed under
  // the gateway signing secret; a file-store deployment has neither the table
  // nor a reason to hold personal keys, and answers 503 by name.
  const connectorCredentials = overrides.connectorCredentials
    ?? (productDatabase && typeof config.modelGatewaySigningSecret === "string" && config.modelGatewaySigningSecret.length >= 32
      ? new ConnectorCredentialStore({
        database: productDatabase, secret: config.modelGatewaySigningSecret, config,
        // One cheap question to the source when a credential is saved, over the
        // same egress the gateway uses. Resolved when
        // a save happens, by which time `gatewayFetch` below exists.
        check: (connector, value) => checkConnectorCredential(connector, value, { fetchImpl: gatewayFetch }),
      })
      : null);
  let maintenanceService = null;
  /** The closed-code signal store (`evolutionLedger.mjs`) and what is built on it, composed with the product ledger further down; `evolutionSignals` reads them lazily. @type {EvolutionLedger | null} */
  let evolutionLedger = null;
  /** @type {ReturnType<typeof createEvolutionSignals> | null} */ let evolutionSignalStore = null;
  /** @type {ReturnType<typeof createEvolutionRunSignals> | null} */ let evolutionRunSignals = null;
  /** @type {ReturnType<typeof createEvolutionRetentionRunner> | null} */ let evolutionRetention = null;
  /** @type {any} */ let rsiOnline = null;
  /** @type {any} */ let rsiServingAdapters = null;
  // A source deletion never waits on the optional RSI layer succeeding: a failure is said with a closed code and retried
  // from a deployment-owned job (`createRsiSourceInvalidation` never throws). The job store is read when it is called.
  const invalidateRsiSource = createRsiSourceInvalidation({ initialize: () => initializeRsiOnline(), jobs: () => productJobs,
    report: code => process.stderr.write(`rsi: ${code}\n`) });
  const evolutionSignals = {record: async input => evolutionSignalStore?.record(input)};
  // A module's serving policy is a campaign's (`rsiServingAdapters.mjs`), or its code default; 循证 GEO's supplements stay the code default.
  const evolutionModulePolicies = createModuleEvolutionPolicies({readPolicy: async (moduleId, policyScope) => moduleId !== 'geo' && rsiServingAdapters ? rsiServingAdapters.readPolicy(moduleId, policyScope) : null});
  /** @type {ReturnType<typeof createPredictionRegistry> | null} */
  let predictionRegistry = null;
  /** @type {ReturnType<typeof createEvidenceFlywheelMetrics> | null} */
  let evidenceFlywheel = null;
  /** @type {ReturnType<typeof createEvidenceOutcomes> | null} */
  let evidenceOutcomes = null;
  /** The promotion of a person's general method to the pack of everyone's (`officialPromotion.mjs`): composed once the learning loop's models exist. @type {ReturnType<typeof createOfficialPromotion> | null} */
  let officialPromotion = null;
  /** The platform's official starter packs (`officialPacks.mjs`): composed beside the capsule service, asked for by name by what runs before it. @type {OfficialPacks | null} */
  let officialPacks = null;
  const maintenanceMutation = (operation) => maintenanceService ? maintenanceService.withMutation(operation) : operation();
  const productDocuments = productDatabase ? new ProductDocuments(productDatabase) : null;
  const uploadOwnership = overrides.uploadOwnership ?? (productDatabase ? new UploadOwnership(productDatabase) : null);
  // The project floor survives GEO disable/removal and is reused by native context composition.
  const sharedContextPolicies = productDatabase && productDocuments ? new GeoSharedContext({ database: productDatabase, documents: productDocuments, runtimeLockIsolation: config.memoryRuntimeLockIsolationEnabled }) : null;
  let sharedKnowledgeContext = null;
  /** @type {GeoNativeAuthority | null} */ let geoNativeAuthority = null;
  /** @type {GeoNativeInputs | null} */ let geoNativeInputs = null;
  /** @type {GeoNativeSelections | null} */ let geoNativeSelections = null;
  const resolveContextSourceRun = async (userId, projectId, runId) => {
    const run = await resolveLessonSourceRun(store, agentRuns, userId, projectId, runId);
    return run ? { ...run, userId, projectId, automated: run.automated === true || run.trigger === "automated" } : null;
  };
  const contextItems = productDocuments && sharedContextPolicies ? new ContextItemAuthorization({ documents: productDocuments,
    contextPolicies: sharedContextPolicies, resolveSourceRun: resolveContextSourceRun,
    verifyAcceptedContext: request => contextProvenance.verifyAcceptedContext(request),
    verifyMergedAncestor: request => contextProvenance.verifyMergedAncestor(request) }) : null;
  const contextProvenance = productDocuments && sharedContextPolicies ? new GeoContextProvenance({ documents: productDocuments,
    contextPolicies: sharedContextPolicies, contextItems,
    nativeInputs: { forRun: (...args) => geoNativeInputs?.forRun(...args) ?? null },
    resolveSourceRun: resolveContextSourceRun,
    resolveProject: async (userId, projectId) => { const owner = await store.userById(userId); return owner ? store.requireProject(owner, projectId) : null; },
    readTranscript: async (project, run) => ({ ...await readVerifiedRunTranscript(project, run, run.transcript?.sha256), sessionId: run.sessionId }),
    historicalContextReceipt: (project, referenceId) => runtimeManager.historicalContextReceipt(project, referenceId) }) : null;
  // KB reads also recognize actual automated module dispatches; memory eligibility stays narrower.
  const sharedKnowledgeSessionProof = async (project, sessionId) => Boolean(await proveGeoKnowledgeSession(project, sessionId));
  const productJobs = productDatabase ? new ProductJobs(productDatabase) : null;
  // The one durable fact per source identifier (B5, plan 2026-10-05): the frontier feed, the evidence zone and the
  // Crossref lookup write what they saw about a retraction, correction, concern or new version; the result impact path,
  // the memory labels and the cards read it. It belongs to the platform publisher account — the platform's, never a
  // tenant's — which the control plane's own migration creates (`PLATFORM_PUBLISHER_USER_ID`); `overrides` is how a
  // test names another. Without the product ledger there is no record, and every module behaves as it did before.
  const sourceChanges = productDocuments
    ? createSourceChanges({ documents: productDocuments, ownerUserId: overrides.sourceChangesOwnerUserId ?? PLATFORM_PUBLISHER_USER_ID,
      report: code => { void securityAudit(config, "source.change", "failed", { code }).catch(() => {}); } })
    : null;
  const independentProductWork = work => productDatabase ? productDatabase.withoutTransactionClient(work) : work();
  const pluginService = productDatabase ? new PluginService(productDatabase, { jobs: productJobs, maxTimeoutMs: config.publicSourceGatewayTimeoutMs,
    runtimeLockIsolation: config.memoryRuntimeLockIsolationEnabled === true, databasePoolMax: config.databasePoolMax }) : null;
  const pluginRoutes = createPluginRoutes({ store, service: pluginService, maxJsonBytes: config.maxJsonBytes });
  /** @type {SearchTopicsRecommendations | null} */
  let searchTopicsRecommendations = null;
  const inventoryRoutes = createInventoryRoutes({ store, pluginService, config, builtinSettings: (user, project) => skillLibraryService?.projectBuiltins(user, project) ?? null,
    searchTopicsAvailable: (_user, project) => runtimeManager.searchTopicsInstalled(project, searchTopicsRecommendations?.file) });
  const searchTopicsRoutes = createSearchTopicsRoutes({ store, runtimeManager: { searchTopicsFor: (project, query) => runtimeManager.searchTopicsFor(project, query) },
    ensureCurrent: async () => {
      if (!searchTopicsRecommendations) throw new SearchTopicsUnavailable(config.searchTopicsEnabled ? 'topics_publisher_not_configured' : 'topics_disabled');
      return searchTopicsRecommendations.ensureCurrent();
    } });
  const extensionAccess = new ExtensionAccess({ store, studyAccess: async (user, projectId, { client }) => {
    if (!vcr) return null;
    const study = await vcr.store.studyByControlProject(user.id, projectId, client);
    if (!study) return null;
    const membership = await vcr.dataStore.membershipAuthority(study.id, user.id, client);
    return { ownerId: study.userId, roles: study.userId === user.id ? ["lead"] : membership.roles, epoch: study.userId === user.id ? null : membership.epoch };
  }, connectionAccess: overrides.extensionConnectionAccess ?? null });
  const extensionConnections = new ExtensionConnections({ credentials: connectorCredentials, access: extensionAccess,
    adapters: overrides.extensionConnectionAdapters ?? new Map() });
  if (!overrides.extensionConnectionAccess) extensionAccess.connectionAccess = (user, ref, scope) => extensionConnections.authorize(user, ref, scope);
  const extensionDeployment = loadExtensionDeployment(config);
  /** @type {any} */
  let hostedExtensions = null;
  const recordExtensionPromptActor = async (user, project, request) => {
    if (!hostedExtensions) return;
    try { await hostedExtensions.actors.accept(user, project, request); }
    catch (error) { await securityAudit(config, "extension.actor.admission", "unavailable", { userId: user.id, projectId: project.id, code: error?.code ?? "product_state_unavailable" }); }
  };
  const extensionService = productDatabase ? new ExtensionService(productDatabase, {
    access: extensionAccess, catalogue: overrides.extensionCatalogue ?? extensionDeployment.catalogue,
    proofAuthority: overrides.extensionProofAuthority ?? null,
    catalogueGeneratedAt: overrides.extensionCatalogueGeneratedAt ?? extensionDeployment.generatedAt,
    catalogueAvailability: overrides.extensionCatalogue ? { state: 'available', reason: null }
      : { state: extensionDeployment.status === 'configured' ? 'available' : 'unavailable',
        reason: extensionDeployment.status === 'configured' ? null : extensionDeployment.status === 'unconfigured' ? 'catalogue_unconfigured' : 'catalogue_unavailable' },
    // Evidence labels, never gates (owner ruling 2026-10-04): the deployment file's own staleness travels to the
    // catalogue, and a qualification record that cannot be read as a record is logged for the operator while the
    // researcher sees the extension without a label.
    policyState: extensionDeployment.policyState,
    report: ({ catalogueId, code }) => { void securityAudit(config, "extension.qualification.record", "unreadable", { code, detail: catalogueId }).catch(() => {}); },
    connectionList: (user, entry, projectId) => extensionConnections.list(user, entry, projectId),
  }) : null;
  const extensionRoutes = createExtensionRoutes({ store, service: extensionService, maxJsonBytes: config.maxJsonBytes,
    onSelectionChanged: async (user, projectId) => {
      if (!hostedExtensions) return;
      try { await hostedExtensions.reconcile(user, projectId); }
      catch (error) { await securityAudit(config, "extension.selection.reconcile", "waiting", { userId: user.id, projectId, code: error?.code ?? "product_state_unavailable" }); }
    },
    projectState: (user, projectId, view) => hostedExtensions ? hostedExtensions.projectState(user, projectId, view) : view,
  });
  const skillRoot = path.join(config.dataDir, ".openscience", "skill-library");
  const skillController = overrides.skillValidationController ?? new RuntimeControllerClient(config);
  let skillStorageReady = false;
  const skillArtifacts = productDatabase ? new SkillLibraryArtifacts({
    root: skillRoot, decodeArchive: decodeSkillArchive,
    sharedStorageRoots: ["personal-skill-generations", "extension-generations"].map(namespace => path.join(config.dataDir, ".openscience", namespace)),
    parseSkill: async (root, options) => {
      if (!skillStorageReady) throw new HttpError(503, "product_state_unavailable", "Skill storage is unavailable.");
      const relative = path.relative(skillRoot, root).split(path.sep).join("/");
      const match = /^([a-f0-9]{64})\/(imports|packages)\/([a-f0-9]{64})$/.exec(relative);
      if (!match) throw new HttpError(400, "extension_contract_invalid", "Invalid owned skill reference.");
      return skillController.validatePersonalSkill({ ownerHash: match[1], kind: match[2], contentId: match[3], expectedName: options.expectedName ?? null }, { signal: options.signal });
    },
    withStorageAdmission: async (work, existingClient) => {
      if (!skillStorageReady) throw new HttpError(503, "product_state_unavailable", "Skill storage is unavailable.");
      const admit = async client => {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["evimed-personal-skill-storage"]);
        return work();
      };
      return existingClient ? admit(existingClient) : productDatabase.transaction(admit);
    },
  }) : null;
  // What each shipped or imported skill needs against what the runtime image installs: a label beside the package.
  const skillSupply = new SkillSupply({ config });
  const skillLibraryService = productDatabase ? new SkillLibraryService(productDatabase, {
    builtinAvailability: { annotation: config.runtimeAnnotationEnabled !== false, mermaid: config.runtimeMermaidEnabled !== false },
    artifacts: skillArtifacts, supply: skillSupply,
    // The skills the platform ships, listed and read from the control plane's own packages — no runtime needed.
    platformCatalogue: createPlatformSkillCatalogue({ rootDir: config.rootDir, dataDir: config.dataDir, packAllowed: user => moduleState(config, user, "geo") === "on", loopxEnabled: config.loopxEnabled !== false }),
    projectAccess: async (user, project) => {
      const current = await store.requireProject(user, project.id);
      if (current.userId !== user.id || current.userId !== project.userId) throw new HttpError(404, "project_not_found", "Project not found.");
    },
    invoke: overrides.personalSkillInvocation ?? (input => {
      if (config.runtimeMode !== "kernel") throw new HttpError(503, "product_state_unavailable", "Native skill invocation is unavailable.");
      return runtimeManager.invokePersonalSkill({ ...input,
        recordPromptActor: request => recordExtensionPromptActor(input.user, input.project, request),
      });
    }),
    onRemoved: async (user, skillId) => {
      if (config.runtimeMode !== "kernel") return;
      const affected = await productDatabase.query(`SELECT project_id FROM evimed_product.documents
        WHERE user_id=$1 AND kind='extension-defaults' AND id LIKE 'skills:project:%' AND deleted_at IS NULL
        AND payload->'skills' @> $2::jsonb ORDER BY project_id LIMIT 1001`, [user.id, JSON.stringify([{ skillId }])]);
      if (affected.rows.length > 1000) throw new HttpError(413, "project_scan_too_large", "Too many projects select this skill.");
      for (const row of affected.rows) {
        const project = await store.requireProject(user, row.project_id);
        await pluginService.withAdmission(project, () => personalSkillGenerations.reconcile(user, project));
      }
    },
  }) : null;
  const skillLibraryRoutes = createSkillLibraryRoutes({ store, service: skillLibraryService, maxJsonBytes: config.maxJsonBytes,
    saveProject: (user, project, input) => pluginService.withAdmission(project, async () => {
      const selection = await skillLibraryService.saveProjectSelections(user, project, input);
      if (config.runtimeMode !== "kernel") return selection;
      try { await personalSkillGenerations.reconcile(user, project); }
      catch { await personalSkillGenerations.recordFailure(user, project, selection.revision); }
      return skillLibraryService.projectSelections(user, project);
    }),
    savePlatform: (user, project, input) => pluginService.withAdmission(project, async () => {
      const selection = await skillLibraryService.saveProjectPlatform(user, project, input);
      if (config.runtimeMode === 'kernel') {
        try { await personalSkillGenerations.reconcile(user, project); }
        catch { await personalSkillGenerations.recordFailure(user, project, selection.revision); }
      }
      return skillLibraryService.projectPlatform(user, project);
    }),
    saveBuiltins: (user, project, input) => pluginService.withAdmission(project, async () => {
      const selection = await skillLibraryService.saveProjectBuiltins(user, project, input);
      if (config.runtimeMode === 'kernel') {
        try { await personalSkillGenerations.reconcile(user, project); }
        catch { await personalSkillGenerations.recordFailure(user, project, selection.revision); }
      }
      return skillLibraryService.projectBuiltins(user, project);
    }),
  });
  const personalSkillTransfer = skillLibraryService ? new PersonalSkillTransfer({ skills: skillLibraryService, artifacts: skillArtifacts }) : null;
  const personalSkillTransferRoutes = createPersonalSkillTransferRoutes({ store, service: personalSkillTransfer, skills: skillLibraryService,
    artifacts: skillArtifacts, maxJsonBytes: config.maxJsonBytes });
  // `overrides.usageLedger` is for tests that need the ledger's interface
  // without a database, as `memorySettings` and `connectorCredentials` are.
  const usageLedger = overrides.usageLedger ?? (productDatabase ? new UsageLedger(productDatabase) : null);
  // Every judge site asks the privacy hook before Jev sees a state, as the reviewer and the model gateway do: the hook is defined
  // further down, so it is reached through a closure (it is only ever called while a request is being served).
  const judgeService = overrides.judgeService ?? createJudgeService({config,usageLedger,database:productDatabase,fetchImpl:overrides.jevFetch,
    assertModelAccess:(caller,body)=>assertVcrCloudAccess?.(caller,body)??Promise.resolve()});
  const judgeGatewayHandler = createJudgeGatewayHandler({config,judgeService,runtimeManager:{assertActiveModelGatewayToken: token => runtimeManager.assertActiveModelGatewayToken(token)}});
  const notificationService = productDatabase ? new NotificationService(productDatabase) : null;
  const notificationRoutes = createNotificationRoutes({ store, service: notificationService, maxJsonBytes: config.maxJsonBytes });
  // Alertmanager's deliveries, into the operators' inbox (alertReceiver.mjs).
  const alertReceiver = createAlertReceiver({ config, notificationService });
  let notificationTimer = null;
  let notificationRun = null;
  let inboxPrunedAt = 0;
  const applyNotificationDefaults = () => {
    if (!notificationService) return Promise.resolve([]);
    if (notificationRun) return notificationRun;
    notificationRun = maintenanceMutation(async () => {
      const applied = await notificationService.applyDueDefaults();
      // The retention sweep rides the same tick, at most hourly: read items
      // leave 90 days after they were read (C1). Its own failure is reported
      // on its own line, and never costs the defaults that were applied.
      if (Date.now() - inboxPrunedAt >= 3_600_000) {
        inboxPrunedAt = Date.now();
        await notificationService.pruneRead().catch((/** @type {any} */ error) => {
          process.stderr.write(`inbox retention sweep failed: ${typeof error?.code === "string" ? error.code : "notification_unavailable"}\n`);
        });
      }
      return applied;
    }).catch((error) => {
      if (error?.code === "maintenance_active") return [];
      process.stderr.write(`inbox default processing failed: ${typeof error?.code === "string" ? error.code : "notification_unavailable"}\n`);
      return [];
    }).finally(() => { notificationRun = null; });
    return notificationRun;
  };
  // The account's own say over its memory (the switches, the reset instant, a conversation's memory state) is a schema of the
  // control-plane database, so the store exists exactly when that database does. `overrides.memorySettings` is for tests that need
  // the interface without one. The memories themselves are the engine's (`nativeMemory`, below).
  const openVikingClient = overrides.openVikingClient
    ?? new OpenVikingClient(config, { fetchImpl: overrides.openVikingFetch ?? globalThis.fetch });
  // OpenViking as an engine (v0.5.0): what must be true of the running service before native memory or knowledge
  // compile can rely on it (`ready(feature)`), read at start and on a slow cadence, and reported under
  // `memoryIndex.engine`. Only when the engine is this deployment's index: a deployment that pinned `builtin` asks
  // nothing of a service it does not use.
  const openVikingEngine = overrides.openVikingEngine ?? (selectedMemoryIndexProvider(config) === "openviking" && openVikingClient.configured
    ? new OpenVikingEngine({ client: openVikingClient, config, pin: config.openVikingPin,
      report: (line) => process.stderr.write(`${line}\n`) })
    : null);
  // The Resources and Compile half of the engine (`openVikingResources.mjs`): a project's documents as the files a compile
  // reads, and the wiki and the graph it writes. Built on the same client, so it exists exactly when the engine does.
  // A compile and a write-back on one target share a lease (C-11); in PostgreSQL when there is one, so it outlives a restart
  // and binds every process of the deployment.
  const openVikingResources = overrides.openVikingResources ?? new OpenVikingResources({ client: openVikingClient,
    leases: productDatabase ? createPgTargetLeases(productDatabase) : null, compileLeaseMs: config.knowledgeCompileLeaseMs });
  const sharedKnowledgeCompileExecution = new OpenVikingCompileExecution({ client: openVikingClient, controller: new RuntimeControllerClient(config),
    documents: productDocuments, ensureOwner: () => ensureOpenVikingProject(store) });
  // The engine's own model calls, as a caller of the model gateway (`openVikingModelCaller.mjs`).
  const openVikingModelCaller = createOpenVikingModelCaller({ config, usageLedger, ensureOwner: () => ensureOpenVikingProject(store) });
  // Whether the capsule index has an index to write to. Decided by the same function the index provider reads, so that the writer
  // and the reader cannot disagree about which provider is on.
  const memoryIndexActive = selectedMemoryIndexProvider(config) === "openviking"
    && Boolean(openVikingClient.configured) && Boolean(productDatabase && productJobs);
  // What a deletion owes the index as whole subtrees, kept in the deleting
  // transaction and drained by the index worker (`memoryIndexWithdrawals.mjs`):
  // deleting a project, resetting memory or erasing an account never waits on
  // the index answering. Exists exactly when the index does.
  const memoryWithdrawals = memoryIndexActive ? new MemoryIndexWithdrawals({ database: productDatabase, openViking: openVikingClient, maxAttempts: config.memoryIndexWithdrawalMaxAttempts }) : null;
  const memorySettings = overrides.memorySettings ?? new MemorySettingsStore(config, { database: productDatabase });
  // Memory on OpenViking's engine: the calls the control plane makes of it, with the gateway's short deadlines, and the overlay of
  // what the engine has no place for. Both exist whenever their dependency does; whether memory is on at all is whether the engine
  // is configured here (`config.memoryEngineEnabled`).
  const openVikingSessions = overrides.openVikingSessions ?? new OpenVikingSessions(openVikingClient, {
    safetyNotes: config.memorySafetyNotesEnabled === true,
    timeoutMs: config.memoryGatewayTimeoutMs, fastTimeoutMs: Math.round(Number(config.memoryGatewayTimeoutMs ?? 4_000) / 3),
  });
  if (productDatabase) {
    openVikingClient.writeAdmission=(userId,operation)=>withNativeMemoryWrite(productDatabase,userId,operation);
    openVikingSessions.client.writeAdmission=(userId,operation)=>withNativeMemoryWrite(productDatabase,userId,operation);
  }
  const nativeMemoryOverlay = overrides.nativeMemoryOverlay ?? new NativeMemoryOverlay({ database: productDatabase, deferredSummaryRebuildEnabled: config.memoryDeferredSummaryRebuildEnabled });
  // The registered memory namespaces of an account: its own, and each shared GEO project's (`geoNativeMemoryContext.mjs`).
  const nativeMemoryContexts = productDatabase && sharedContextPolicies ? new GeoNativeMemoryContext({ database: productDatabase,
    documents: productDocuments, policies: sharedContextPolicies, sessions: openVikingSessions,
    allowLiteralPercentPaths: config.memoryForgetRequestCheckEnabled === true,
    proveCapture: (memoryContext, sessionId) => proveGeoCapture({ userId: memoryContext.ownerId, id: memoryContext.projectId }, platformSessionOf(sessionId)),
    settingsForOwner: userId => memorySettings.settings(userId) }) : null;
  const nativeRememberJournal = nativeMemoryContexts ? new GeoNativeMemoryRemember({ contexts: nativeMemoryContexts, overlay: nativeMemoryOverlay }) : null;
  // The memory page, the map and the account's own operations, and the worker that reads what the engine did into the overlay,
  // replays what failed and carries a changed source's label into the files that name it.
  // One judge of whether a line says what another says: it holds a line the engine wrote near one the person removed out (one call a
  // commit) and finds the other lines that say what a line the person forgot said (`nativeMemoryRejections.mjs`, `nativeMemoryForgetEverywhere.mjs`).
  const rejectionJudge = createRejectionJudge({ config, usageLedger });
  const preferenceJudge = createPreferenceJudge({ config, usageLedger });
  const recallDecision = createRecallDecision({ config, usageLedger });
  const nativeMemory = new NativeMemoryStore({ sourceEnvelopeEnabled: config.memorySourceEnvelopeEnabled, personMergeEnabled: config.memoryPersonMergeEnabled, personAliasHintEnabled: config.memoryPersonAliasHintEnabled, profileNameDedupeEnabled: config.memoryProfileNameDedupeEnabled, preferenceReconcileEnabled: config.memoryPreferenceReconcileEnabled, preferenceJudge, standingInstructionsEnabled: config.memoryStandingInstructionsEnabled, peopleAcrossProjectsEnabled: config.memoryPeopleAcrossProjectsEnabled, forgetTargetsEnabled: config.memoryForgetTargetsEnabled, sessions: openVikingSessions, overlay: nativeMemoryOverlay, memoryContexts: nativeMemoryContexts, rejectionJudge,
    report: (line) => process.stderr.write(`${line}\n`),
    // The conversation a memory came out of is named from the run ledger, which is composed further down.
    conversationTitles: (userId, refs) => nativeConversationTitles(userId, refs) });
  // A new account starts with an empty memory, and the page that fills it from another assistant is one it has no reason to open (owner,
  // 2026-11-30, cold start): at a sign-in into an account whose memory holds nothing, its inbox is told once where that page is.
  store.onSignedIn = async (/** @type {any} */ user) => {
    if (!notificationService || !nativeMemoryOverlay.configured || !nativeMemory.configured) return;
    if ((await nativeMemoryOverlay.files(user.id)).size > 0) return;
    await notificationService.create(user.id, MEMORY_IMPORT_INVITATION);
  };
  const pasteRangeIndex = createPasteRangeIndex();
  const nativeMemoryWorker = new NativeMemoryWorker({
    pasteRangeIndex,
    usageLedger,
    config, memorySettings, sessions: openVikingSessions, overlay: nativeMemoryOverlay, nativeMemory, memoryContexts: nativeMemoryContexts,
    rejectionJudge,
    forgetRequestJudge: createForgetRequestJudge({ config, usageLedger }),
    pastedInstructionJudge: createPastedInstructionJudge({ config, usageLedger }),
    report: (line) => process.stderr.write(`${line}\n`),
  });
  nativeMemoryWorker.safetyReady = () => openVikingEngine?.ready("nativeMemory").ok === true;
  nativeMemoryWorker.classifySafety = safetyClassifier(config, usageLedger);
  nativeMemoryWorker.verification.judge = createVerificationJudge({ config, usageLedger });
  // 重读旧记忆 on the native engine: the engine's own memory consolidation, asked for now and then and read back into the overlay as
  // revisions (`nativeMemoryConsolidation.mjs`). On by default since 2026-10-24; `OPEN_SCIENCE_NATIVE_MEMORY_CONSOLIDATION_ENABLED=false` turns it
  // off (config.mjs); the worker's pass asks it.
  nativeMemoryWorker.consolidation = new NativeMemoryConsolidation({
    config, memorySettings, sessions: openVikingSessions, resources: openVikingResources, overlay: nativeMemoryOverlay,
    ingest: (userId, task) => nativeMemoryWorker.ingestConsolidation(userId, task),
    verification: nativeMemoryWorker.verification,
    report: (line) => process.stderr.write(`${line}\n`),
  });
  /**
   * Everything the engine holds of an account's memories, for the deletions that owe it: only where the memory plane ever touched
   * the account (`NativeMemoryOverlay.touched`), so the deletion of an account that never used memory asks nothing of the engine.
   * @param {string} userId
   */
  const nativeMemoryHeldBy = async (userId) => {
    if (!nativeMemory.configured || config.memoryEngineEnabled !== true) return false;
    return nativeMemoryOverlay.touched(userId).catch(() => true);
  };
  // One reranker for the capsule index. It orders candidates that have already
  // been hydrated from the authoritative store, because the index's own
  // reranked endpoint navigates by directory abstracts that nothing generates
  // for this layout. Unconfigured it is inert: the vector order stands.
  const memoryRerank = overrides.memoryRerank ?? new MemoryRerank({
    apiKey: config.dashscopeApiKey,
    model: config.memoryRerankModel,
    apiBase: config.memoryRerankApiBase,
    timeoutMs: config.memoryRerankTimeoutMs,
  }, { fetchImpl: overrides.memoryRerankFetch ?? globalThis.fetch });
  // A memory search (the page's box and the agent API's recall) orders its candidates with the same reranker and leaves out the
  // semantic ones the decision model finds unrelated to the question (J24, calibrated on labelled recall questions; uncalibrated,
  // disabled or unanswered, nothing is left out). `nativeMemoryRetrieval.mjs`.
  // When J24 does not settle — the decision model unreachable, rate-limited, switched off or unsure — the same question goes to
  // DeepSeek Flash, which matched the decision models on the same labelled heads (`nativeMemoryRecallDecision.mjs`).
  nativeMemory.rerank = memoryRerank;
  nativeMemory.recallDecision = async (userId, query, memories) => {
    const decision = await judgeService.judge("J24", { query: query.slice(0, 2_000), memories: memories.map((memory) => ({ id: memory.id.slice(0, 128), text: memory.text.slice(0, 1_200) })) },
      { userId, projectId: "default", module: "memory-recall" });
    const items = decision.outcome === "settled" && Array.isArray(decision.value?.items) ? decision.value.items : null;
    if (items && items.length === memories.length && items.every((item, index) => item.id === memories[index].id.slice(0, 128))) return items.map((item) => item.related === true);
    return recallDecision.decide(userId, query, memories);
  };
  // Which component ranks the capsule's facts, and whether it can be reached. The facts themselves stay in the control-plane
  // database whichever provider is selected.
  const memoryIndexProvider = new MemoryIndexProvider(config, { openViking: openVikingClient, rerank: memoryRerank });
  // The capsule index exists exactly when the provider is selected and reachable — never as a second thing to configure.
  // And one relevance floor (`OPEN_SCIENCE_MEMORY_SEARCH_MIN_SCORE`, 0.75): the recall tool answers "nothing above the floor" only if
  // neither half pads the answer with its nearest neighbours however far they are (review M6, 2026-10-10).
  const memoryIndexing = productDatabase && productJobs && memoryIndexProvider.active
    ? new MemoryIndexing({ database: productDatabase, openViking: openVikingClient, jobs: productJobs, withdrawals: memoryWithdrawals, rerank: memoryRerank,
      scoreThreshold: memoryIndexProvider.searchMinScore }) : null;
  // Composed whenever there is a queue, not only when there is an index. The
  // database trigger that enqueues `memory-index` jobs fires on every capsule
  // and fact write — a Postgres trigger cannot read this config — so a
  // `builtin` deployment produced jobs nobody would ever claim. With no
  // indexing the worker drains them and records why (M5, 2026-09-16).
  const memoryIndexWorker = productJobs
    ? new MemoryIndexWorker({ jobs: productJobs, indexing: memoryIndexing,
      withdrawals: memoryIndexing ? memoryWithdrawals : null,
      pollMs: config.memoryIndexPollMs, leaseMs: config.memoryIndexLeaseMs,
      reconcileMs: config.memoryIndexReconcileMs }) : null;
  // What the researcher did, and the one producer that reads it back. Both
  // exist exactly when the product ledger does; without it the memory routes
  // below record nothing and say so by being null rather than by pretending.
  // The queue is handed over only when something will claim from it.
  //
  // `distill` has exactly one claimer, `LearningWorker`, and that worker is
  // composed only when `learningEnabled`. Passing the queue unconditionally
  // would enqueue a lesson per adopted-then-edited deliverable on a deployment
  // that has nothing to run it — jobs that sit `queued` forever while
  // `POST /api/feedback/events` reports a `distillJobId` for work that will
  // never happen. With no queue the ledger still records the fact, which is the
  // half of this that stands on its own, and answers `null` for the job.
  /** What became of the packs people received, in the runs that opened one (`capsuleShareOutcomes.mjs`); made with the capsule service below. @type {ReturnType<typeof createReceivedPackOutcomes> | null} */
  let packOutcomes = null;
  const feedbackEvents = productDatabase
    ? new FeedbackEvents({ evolutionSignals, database: productDatabase, jobs: config.learningEnabled ? productJobs : null,
      onRecorded: async event => {
        // A correction of a run that opened a received pack's method is that pack's `corrected` in the sharing funnel; counting never fails the record.
        packOutcomes?.onEvidence(event);
      } }) : null;
  /** Optional infrastructure says so, rather than answering 500 to a valid request. */
  function requireFeedbackEvents() {
    if (!feedbackEvents) throw new HttpError(503, "feedback_unavailable", "Recording feedback requires the shared product store.");
    return feedbackEvents;
  }

  const learningService = productDocuments
    ? new LearningService({ documents: productDocuments, jobs: productJobs, contextProvenance, correctionPrecedence: config.methodCorrectionPrecedenceEnabled })
    : null;
  // The loop's own counters (learningMetrics.mjs): the ones nothing durable
  // records, counted as launches and runs happen; the rest are read from the
  // ledger when asked.
  const learningMetrics = new LearningMetrics();
  const learningRoutes = createLearningRoutes({
    store, service: learningService, maxJsonBytes: config.maxJsonBytes,
    // Whether the loop is turning for this account, beside its list (§13).
    summary: productDatabase && config.learningEnabled ? (userId) => learningSummary(productDatabase, userId, { consolidationQueue: config.methodConsolidationQueueEnabled }) : null,
    // 「从哪里学到的」: a lesson's run, live or kept when its project was deleted (`agentRuns` is composed further down; asked per request).
    resolveRun: (userId, projectId, runId) => resolveLessonSourceRun(store, agentRuns, userId, projectId, runId),
  });
  // Terminal-hook writes still in flight.
  //
  // `onRunFinished` fires from the run store's own monitor, so a transcript
  // write can land after the process has been asked to stop — and in a test
  // that is a write racing the temp directory's removal. Held here so `close`
  // can wait for them, the way it already waits for the capsule cleanup and the
  // inbox default pass.
  /** @type {Set<Promise<unknown>>} */
  const learningWrites = new Set();
  /** @param {Promise<unknown>} work @returns {Promise<unknown>} */
  const trackLearningWrite = (work) => {
    const tracked = work.finally(() => learningWrites.delete(tracked));
    learningWrites.add(tracked);
    return tracked;
  };
  /**
   * Fold one finished run into the counters of every method it was given.
   *
   * Best effort and self-auditing, like everything else in the terminal hook: a
   * counter that could not be written must not be the reason a run reports
   * failure, and must not be silent either.
   *
   * @param {{project: any, run: any, sessions: readonly any[]}} input
   * @returns {Promise<void>}
   */
  /** @param {string} text @returns {string} */
  const sha256Hex = (text) => createHash("sha256").update(text, "utf8").digest("hex");
  /**
   * The platform's official methods a finished run opened, in the shape a follow-up is judged against: identity, the body it read, what it is for.
   * @param {string} userId @param {any} run
   * @returns {Promise<{ id: string, digest: string, title: string, whenToUse: string }[]>}
   */
  const officialOpenedBy = async (userId, run) => {
    const opened = new Set((Array.isArray(run?.methodsInvoked) ? run.methodsInvoked : []).map((/** @type {any} */ entry) => String(entry?.name ?? "")).filter((name) => name.startsWith("official-")));
    if (!opened.size || !officialPacks) return [];
    return (await officialPacks.methodsFor(userId).catch(() => []))
      .filter((method) => opened.has(method.name))
      .map((method) => ({ id: method.key, digest: officialMethodDocument(method).digest, title: method.description, whenToUse: method.whenToUse }));
  };
  const recordMethodUse = async ({ project, run, sessions }) => {
    if (!learningService || !config.learningEnabled) return;
    // A conversation trying someone else's capsule (「试用一次」) reads that
    // pack and teaches nothing (build spec §9.4-5): what the researcher's own
    // methods did in it is not a use of them.
    if (run.sessionId && (await memoryPausedFor(memorySettings, project.userId, project.id, run.sessionId)
      .catch(() => ({ trial: false }))).trial) return;
    // The runtime's receipt of the run, when it left one. A conversation that planned and delegated nothing — the answer line, most
    // of the traffic — leaves none the control plane can scope to its turn (`readRunStateProjection`), and used to be counted for
    // nothing: not carried, not read. What the control plane gave the conversation when its first prompt arrived is its receipt then.
    const read = await agentRuns.runWorkflowProjection(project, run);
    const recorded = config.methodTaskOutcomesEnabled ? run.methodsLoaded ?? (run.nativeTurn
      ? runtimeManager.methodReceiptFor(project, run.sessionId, run.startedAt) ?? [] : null) : null;
    const projection = { ...(read ?? {}), mountedMethods: Array.isArray(read?.mountedMethods) && read.mountedMethods.length ? read.mountedMethods : recorded };
    if (!projection.mountedMethods) {
      const learnedGiven = run.sessionId ? runtimeManager.methodsGivenTo(project, String(run.sessionId)) : [];
      const officialOffered = run.sessionId ? runtimeManager.officialGivenTo(project, String(run.sessionId)).offered : [];
      const given = [...learnedGiven, ...officialOffered.map((method) => ({ ...method, reason: "similarity" }))];
      if (!read && !given.length) return;
      projection.mountedMethods = given.map(({ name, digest, reason }) => ({ name, digest, reason }));
    }
    // The whole library: a researcher's methods follow them across projects
    // (`selectLearnedMethods`), so a use is attributed wherever it happens —
    // of the kind of work this run's runtime carried (L-G7), so a research
    // method a GEO run was never given is not counted as passed over by it.
    // A dispatch id says what the runtime was reserved for only when the
    // platform chose it (an automated dispatch, the GEO orchestrator's among
    // them); a researcher's client may name its own.
    const family = learnedMethodFamilyForRuntime({ projectId: String(project.id), boundedRunId: run.automated === true ? run.dispatchId ?? null : null });
    const approved = family === null ? [] : (await learningService.approvedMethods(project.userId))
      .filter((/** @type {any} */ document) => methodFamily(document?.payload?.provenance?.capabilityId) === family);
    /** @type {{id: string, name: string, digest: string, contentDigest?: string}[]} */
    const methods = [];
    for (const document of approved) {
      if (methods.some((method) => method.id === document.id)) continue;
      const name = String(document.payload?.frontmatter?.name ?? "");
      if (!name) continue;
      methods.push({
        id: String(document.id),
        name,
        digest: mountedMethodDigest(document.payload, sha256Hex),
        contentDigest: document.payload.contentDigest,
      });
    }
    // The platform's official methods this account holds are known methods of the run too, so the ones it opened are in the run's
    // `methodsInvoked`: what the researcher does next is folded into their own, platform-wide counters (`OfficialPacks.recordApplied`), and none of the
    // learned-method writes below applies to them.
    const officialKnown = family === null || !officialPacks ? [] : await officialPacks.methodsFor(project.userId).catch(() => []);
    const officialNames = new Set(officialKnown.map((method) => method.name));
    for (const method of officialKnown) {
      const { digest } = officialMethodDocument(method);
      methods.push({ id: method.key, name: method.name, digest, contentDigest: digest });
    }
    const observedSessions = methodObservationSessionsForRun({ run, projection, sessions });
    const derived = runMethodObservations({ run, projection, methods, sessions: observedSessions });
    const isOfficialId = (/** @type {string} */ id) => String(id).startsWith("official:");
    derived.invokedWithoutMount = derived.invokedWithoutMount.filter((entry) => !isOfficialId(entry.id));
    derived.carriedBy = derived.carriedBy.filter((entry) => !isOfficialId(entry.id));
    derived.observations = derived.observations.filter((entry) => !isOfficialId(entry.methodId));
    derived.eligible = derived.eligible.filter((id) => !isOfficialId(id));
    officialPacks?.noteOpened(derived.methodsInvoked.filter((entry) => officialNames.has(entry.name)).length);
    learningMetrics.observeRun({ loaded: derived.methodsLoaded.length, invoked: derived.methodsInvoked.length });
    if (derived.methodsLoaded.length || derived.methodsInvoked.length) {
      await agentRuns.recordLearning(project, run.id, {
        methodsLoaded: derived.methodsLoaded,
        methodsInvoked: derived.methodsInvoked,
      });
    }
    if (config.methodTaskOutcomesEnabled && learningTriggers && !run.automated && !internalFor(project.userId, project.id)
      && !await learningTriggers.refusalFor(project, run)) {
      for (const entry of methodTaskOutcomes(run, derived, methods)) {
        await learningService.recordTaskOutcome(project.userId, entry.methodId, entry.digest, entry.sample, config.methodFailureStreak)
          .catch(error => securityAudit(config, "learning.task_outcome", "failed", { runId: run.id, code: error?.code ?? "method_outcome_failed" }));
      }
    }
    // A read with no proven mount stays a read. Mounted ordinary conversations
    // already earned one run observation above, even without a workflow receipt.
    if (derived.invokedWithoutMount.length) {
      await securityAudit(config, "learning.observation.record", "unmounted", {
        userId: project.userId, projectId: project.id, runId: run.id,
        code: `read_without_receipt:${derived.invokedWithoutMount.length}`,
      });
      // And into the method's own ledger, which is where the loop reads it.
      // The audit line alone showed the reading to an operator and hid it from
      // `retirementProposal`, so a method the answer line opened daily still
      // arrived at the nightly job with a strength of 0 and could be proposed
      // for retirement as unused. One timestamp for the run, so several methods
      // read by the same run are read at the same moment.
      const readAt = new Date().toISOString();
      for (const entry of derived.invokedWithoutMount) {
        await learningService.recordRead(project.userId, entry.id, readAt).catch(async (error) => {
          await securityAudit(config, "learning.observation.record", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "method_read_failed",
          });
        });
      }
    }
    if (!methods.length) return;
    // The cards this run put in front of a model that then answered, whether or not it opened any: the denominator of the stop for a
    // method that is carried and never opened (`never_opened`, `OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS`). A run the model never
    // got to act in weighed nothing, and counts for nothing.
    if (derived.answered) {
      // Why each card was in front of the run decides what the load is counted as: a method that was meant for the work is one the
      // run passed over when it did not open it, and one that was the exposure slot's is not (`LearningService.recordCarried`).
      for (const { id: methodId, reason } of derived.carriedBy) {
        await learningService.recordCarried(project.userId, methodId, reason ?? undefined).catch(async (error) => {
          await securityAudit(config, "learning.observation.record", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "method_carried_failed",
          });
        });
      }
    }
    for (const { methodId, observation } of derived.observations) {
      await learningService.recordObservation(project.userId, methodId, observation).catch(async (error) => {
        await securityAudit(config, "learning.observation.record", "failed", {
          userId: project.userId, projectId: project.id, runId: run.id,
          code: typeof error?.code === "string" ? error.code : "method_observation_failed",
        });
      });
    }
    for (const methodId of derived.eligible) {
      await learningService.recordEligible(project.userId, methodId).catch(() => {});
    }
    // A mounted digest that is not the stored one is worth a line. It is not an
    // error — a method amended mid-run is legitimate — but it is the one way
    // this producer can silently record nothing while everything looks healthy,
    // which is the failure the whole module exists to have ended.
    if (derived.mismatched.length) {
      await securityAudit(config, "learning.observation.record", "stale", {
        userId: project.userId, projectId: project.id, runId: run.id,
        code: `digest_moved:${derived.mismatched.length}`,
      });
    }
  };
  // Constructed after the runtime exists, and left null when the loop is off
  // so that a deployment that has not opted in has no claimer for the two
  // learning job kinds rather than a claimer that declines every job.
  let learningRuntime = null;
  /** @type {any} */
  let learningWorker = null;
  /** What the researcher did after a run that opened a learned method, folded into the method's counters on the hourly pass (`methodAppliedOutcomes.mjs`). @type {ReturnType<typeof createMethodAppliedOutcomes> | null} */
  let methodApplied = null;
  /** What queues a lesson when a run finishes (learningTriggers.mjs). */
  /** @type {LearningTriggers | null} */
  let learningTriggers = null;
  /** What the researcher did to a run, kept as evidence and settled when its window closes (learningEvidence.mjs). */
  /** @type {LearningEvidence | null} */
  let learningEvidence = null;
  // Strictness reaches the capsules too. An operator who asked for a failing
  // index to be visible must not be given the lexical fallback in silence on
  // one of the two recall paths.
  // The automatic scan a shared capsule passes (capsuleScan.mjs), metered like
  // every control-plane model call.
  const capsuleScanner = new CapsuleScanner(config, { usageLedger, fetchImpl: overrides.capsuleScanFetch ?? globalThis.fetch });
  const capsuleService = productDocuments
    ? new CapsuleService(productDocuments, { indexing: memoryIndexing, strictIndex: config.memoryIndexStrict, scanner: capsuleScanner,
      // Enabling or disabling a pack reaches the runtimes that are up (the methods they mounted at launch change before the next
      // turn, no restart). The list is the account's, so no project is named: every project's runtime of the account. Asked at request
      // time: the manager is composed further down, and a manager that does not have the refresh (package `mount`'s `refreshCapsuleMethods`)
      // answers nothing.
      onActivationChanged: ({ userId }) => /** @type {any} */ (runtimeManager).refreshCapsuleMethods?.({ userId }),
      // What became of an outside agent's staged conversation: it leaves the memory page once the engine has taken it in.
      admissions: nativeMemoryOverlay })
    : null;
  if (capsuleService) packOutcomes = createReceivedPackOutcomes({ capsules: capsuleService });
  // The password derivation's gate is the process's one, and its limits are the deployment's (review C4e).
  configurePasswordKdfGate({ concurrency: config.capsuleKdfConcurrency, maxWaiting: config.capsuleKdfMaxWaiting, maxWaitMs: config.capsuleKdfMaxWaitMs });
  // The researcher's standing profile and the decision whether a dispatch hands it over (review M6, `residentProfile.mjs`).
  const accountProjections = createAccountProjections({ config, native: nativeMemory, overlay: nativeMemoryOverlay, methods: learningService,
    verification: nativeMemoryWorker.verification, provenance: contextProvenance, settings: memorySettings, contexts: nativeMemoryContexts,
    projectFor: async (userId, projectId) => store.requireProject(await store.userById(userId), projectId),
    projectRuns: project => agentRuns.researcherRuns(project),
    deleted: (project, sessionId) => sourceDeletion?.ledger.get(project, sessionId),
    clinical: (userId, projectId, refs) => vcrPrivacyStore?.hasClinicalContext(userId, projectId, refs) ?? false });
  const goalStatus = createGoalStatusReader({ config, documents: productDocuments, contexts: nativeMemoryContexts,
    projectFor: async (userId, projectId) => store.requireProject(await store.userById(userId), projectId),
    runsOf: project => agentRuns.conversationIndex(project),
    resetInstant: userId => memorySettings.resetInstant(userId),
    permitted: async (project, sessionId, rows = []) => {
      if (isInternalProjectOf(config, project.userId, project.id) || config.memoryRecallEnabled === false) return false;
      if ((await memoryPausedFor(memorySettings, project.userId, project.id, sessionId)).recall) return false;
      if (!sessionId) return true;
      if (!sourceDeletion || await sourceDeletion.ledger.get(project, sessionId) || !vcrPrivacyStore) return false;
      return !await vcrPrivacyStore.hasClinicalContext(project.userId, project.id, [{sessionId}, ...rows.map(run => ({sessionId,runId:run.id}))]);
    } });
  const goalCardRows = async (userId, projectId, sessionId = null) =>
    (await goalStatus(userId,projectId,sessionId)).map(item => item.row);
  const residentProfiles = new ResidentProfiles({
    presentation: (userId,projectId,sessionId) => accountProjections.presentation(userId,projectId,sessionId),
    config, store: memorySettings, capsules: capsuleService, contextPolicies: sharedContextPolicies,
    nativeFiles: config.memoryEngineEnabled ? (userId, projectId, limit) => nativeMemory.openingFiles(userId, projectId, limit) : null,
    nativeIndex: config.memoryEngineEnabled ? (userId, projectId) => nativeMemory.openingIndex(userId, projectId) : null,
    safetyNotes: config.memoryEngineEnabled ? (userId, projectId) => nativeMemory.safetyNotes(userId, projectId) : null,
    // The project's card, read as the memory page's 项目 tab reads it: the engine's own project-context file. Handed to a
    // conversation a person is in (`ResidentProfiles.forDispatch`); a deployment without the engine has no card to hand over.
    // What a conversation of the project is handed up front is the card and the project's other standing files (`residentCard`); the
    // 项目 tab keeps reading the card alone (`projectCard`). A shared GEO project's card is read from its own namespace.
    projectCard: config.memoryEngineEnabled ? async (userId, projectId, sessionId) => [
      ...await nativeMemory.residentCard(userId, projectId),
      ...await goalCardRows(userId,projectId,sessionId).catch(() => []),
    ] : null,
  });
  const capsuleTransferService = productDocuments ? new CapsuleTransferService({ documents: productDocuments, capsules: capsuleService, identities: new CapsuleIdentityStore(config.dataDir), dataDir: config.dataDir, scanner: capsuleScanner,
    nativeMemory: config.memoryEngineEnabled ? nativeMemory : null,
    maxLiveSnapshots: config.capsuleMaxLiveSnapshots,
    privateAccountCleanup: userId => removePrivateExtensionFiles(config.dataDir, userId),
    // What became of an account's capsule cleanup: a deletion that rolled back and was released, or a cleanup that stopped on a code.
    report: (event, details) => { void securityAudit(config, "capsule.account-cleanup", event === "rolled_back" ? "released" : "failed", { userId: details.userId, code: details.code ?? event }).catch(() => {}); },
  }) : null;
  // The platform's official starter packs (`officialPacks.mjs`): published once at start, held by every ordinary account when it first reads its capsules, the
  // lowest tier of the methods a run is offered. The one model scan of a version is metered to the publisher's own evidence project.
  officialPacks = config.officialPacksEnabled && productDocuments && productDatabase && capsuleService && capsuleTransferService
    ? new OfficialPacks({ documents: productDocuments, database: productDatabase, transfers: capsuleTransferService, scanner: capsuleScanner,
      scanOwner: () => ensureEvidenceProject(store), sourcesDir: overrides.officialPacksDir ?? OFFICIAL_PACKS_DIR,
      report: (line) => process.stderr.write(`${line}\n`) }) : null;
  if (capsuleService) capsuleService.official = officialPacks;
  // A person's general method becomes everyone's (`officialPromotion.mjs`): told by the learning service when a method may have come into force, and read
  // by the loop's housekeeping tick. Its three model calls are the platform's own, booked to the publisher's evidence project and bounded by the per-day count
  // (`OPEN_SCIENCE_OFFICIAL_PROMOTION_PER_DAY`), not by a spend cap (method learning has none, owner 2026-10-10). With no independent reviewer nothing is asked.
  if (config.officialPromotionEnabled && config.learningEnabled && officialPacks && learningService && productDocuments && productDatabase) {
    const promotionFetch = overrides.frontierModelFetch ?? globalThis.fetch;
    const promotionLimits = { daily: 0, weekly: 0 };
    const promotionKey = (/** @type {string} */ text) => createHash("sha256").update(text).digest("hex");
    officialPromotion = createOfficialPromotion({
      documents: productDocuments, officialPacks, perDay: config.officialPromotionPerDay, report: code => process.stderr.write(`${code}\n`),
      facts: projectFactsReader({ store, documents: productDocuments }),
      judge: async ({ text, scopeId }) => {
        const response = await callModelForControlPlane({ config, usageLedger, fetchImpl: promotionFetch }, { ...await ensureEvidenceProject(store),
          purpose: "evidence", runId: `official-promotion-judge:${promotionKey(text)}`, limits: promotionLimits, signal: AbortSignal.timeout(60_000),
          body: { model: "deepseek-flash", thinking: { type: "disabled" }, response_format: { type: "json_object" }, max_tokens: 200, messages: promotionJudgeMessages({ text, scopeId }) } });
        return JSON.parse(response.choices?.[0]?.message?.content ?? "{}");
      },
      // Another family, or none: with the DeepSeek review provider there is no independent reviewer and no method is considered.
      review: config.reviewProvider === "dashscope" ? async ({ text, scopeId }) => {
        const result = await callReviewModel({ config, usageLedger, fetchImpl: promotionFetch }, { ...await ensureEvidenceProject(store), purpose: "evidence", limits: promotionLimits,
          signal: AbortSignal.timeout(120_000), schemaName: "official_promotion_review", maxTokens: 400,
          schema: { type: "object", properties: { general: { type: "boolean" }, class: { type: "string", enum: [...PROMOTION_CLASSES] } }, required: ["general", "class"], additionalProperties: false },
          messages: promotionJudgeMessages({ text, scopeId }) });
        return { ...result.value, independent: result.modelReported === true && /^qwen/i.test(result.model) };
      } : null,
      // A model of an independent family (the Jev judge port, site J23) reads what the method tells a reader to do, before it can be promoted. Calibrated
      // since 2026-10-27 (deps-version.json, evals/judge-sites/J23); a failure, an unsure answer or a changed prompt flags nothing and is counted.
      harm: judgeService ? async ({ text }) => judgeService.judge("J23", { text }, { ...await ensureEvidenceProject(store), taskId: `promotion-harm:${promotionKey(text).slice(0, 32)}`,
        module: "learning", limits: { daily: 0, weekly: 0, moduleDaily: 0 } }) : null,
      audit: (event, detail) => securityAudit(config, event, "recorded", detail),
      established: userIds => evidenceEstablishedAuthors(productDatabase, userIds),
      // An author and the account that corroborates it count only in standing (old enough, with runs of their own): accounts register themselves.
      standing: userIds => accountStanding(productDatabase, userIds, { minAccountAgeDays: config.officialPromotionMinAccountAgeDays,
        minFinishedRuns: config.officialPromotionMinFinishedRuns }),
      recentGuestRun: async (userId, runId) => (runId ? (await guestMarkedRuns(productDatabase, userId, [runId])).has(runId) : false),
    });
    // A person who paused learning has no method of theirs taken anywhere: the pause is read at the moment, not when the method was written.
    learningService.onTookEffect = async (userId, methodId) => {
      if ((await memoryPausedFor(memorySettings, userId, null)).learning) return;
      const method = await learningService.getMethod(userId, methodId);
      if (method) await officialPromotion?.consider({ userId, method });
    };
  }
  // Sharing a capsule with other accounts of this deployment, in the app (plan §7, F17): share links, deliveries to named accounts, and
  // taking either back. Off with its own switch (`OPEN_SCIENCE_CAPSULE_SHARE_ENABLED`): not composed, so no table of it is read and its routes
  // answer 404 by name. Needs the control-plane database and the transfer service; absent either, the routes answer 503 by name.
  const capsuleShareLinks = config.capsuleShareEnabled && productDatabase && capsuleTransferService
    ? new CapsuleShareLinks({ database: productDatabase, ttlDays: config.capsuleShareLinkTtlDays, maxUses: config.capsuleShareLinkMaxUses }) : null;
  const capsuleSharing = capsuleShareLinks && notificationService
    ? new CapsuleSharing({ database: productDatabase, transfers: capsuleTransferService, links: capsuleShareLinks, notifications: notificationService,
      perDay: config.capsuleShareDeliveriesPerDay, report: code => { void securityAudit(config, "capsule.share", "failed", { code }).catch(() => {}); } }) : null;
  // A project's evidence-zone subscriptions (F18): off with the switch, and read only for the project that subscribed.
  const zoneSubscriptions = productDatabase && productDocuments
    ? new EvidenceZoneSubscriptions({ judgeService, database: productDatabase, documents: productDocuments, enabled: config.evidenceZoneSubscriptionEnabled,
      maxPerProject: config.evidenceZoneSubscriptionMaxPerProject, maxItems: config.evidenceZoneSubscriptionMaxItems }) : null;
  const capsuleRoutes = createCapsuleRoutes({ store, service: capsuleService, transferService: capsuleTransferService, maxJsonBytes: config.maxJsonBytes,
    sharing: capsuleSharing, links: capsuleShareLinks, subscriptions: zoneSubscriptions, isOperator: user => config.operatorUsers.includes(user.id),
    // Sharing has its own switch; a zone subscription is the frontier's, so it asks the frontier's audience like every zone route.
    // (Asked per request: the frontier is composed further down.)
    shareEnabled: config.capsuleShareEnabled === true, frontier: { allows: user => Boolean(frontier) && frontier.service.allows(user) },
    // A 「试用一次」 conversation is marked in its own memory state.
    trials: memorySettings.configured ? { mark: (userId, projectId, sessionId, capsuleId) => memorySettings.updateSessionState(userId, projectId, sessionId,
      { trialCapsuleId: capsuleId }) } : null,
    // An account's pack actions, in its account-level ledger (build spec §12).
    audit: (user, action, details) => securityAudit(config, action, "completed", {
      userId: user.id, username: user.id, detail: JSON.stringify(details),
    }) });
  // 「从其他 AI 导入」: one Flash call splits a pasted text, the person reviews it, the engine writes what they keep (`nativeMemoryImport.mjs`).
  const nativeMemoryImport = new NativeMemoryImport({ config, overlay: nativeMemoryOverlay, nativeMemory, memorySettings, usageLedger });
  const memoryRoutes = createMemoryRoutes({
    config, memorySettings, nativeMemory, nativeMemoryImport, store, context, audit, decodeRouteComponent, goalCardRows, accountProjections,
    // 「重置记忆」 clears what the page shows: the methods and capsule notes live in the product ledger.
    resetProduct: productDatabase ? userId => resetLearnedMemory(productDatabase, userId) : null,
    resetHistory: userId => memoryHistory?.reset(userId),
    // A pause for recall turned on under a live runtime: the methods it mounted at launch leave with the idle ones.
    releasePausedRuntimes: userId => runtimeManager.releasePausedMethodRuntimes(userId),
    // 项目 tab: what a project's own runs did and delivered, read from its ledger like the usage 明细 reads the month's.
    projectWork: async (_user, project, { timeZone }) => {
      const registry = await agentRegistry;
      const isInternal = (/** @type {string} */ agent) => registry?.get?.(agent)?.visibility === "internal";
      const runs = await agentRuns.list(project);
      return {
        capabilities: capabilityUse(runs, isInternal),
        works: projectWorks(runs, { describe: run => agentRuns.withArtifactKinds(run, registry), isInternal, timeZone }),
      };
    },
  });
  const agentApiKeys = productDatabase ? new AgentApiKeyStore(productDatabase) : null;
  const resolveAgentKey = createRequestAgentKeyResolver(agentApiKeys);
  /** The accounts an integration key of `ownerId` made for the people behind
   *  it — all of them, or `only` one — deleted the way an account is
   *  (`deleteSubjectAccounts`).
   *  @param {string} ownerId @param {string | null} [only] */
  const deleteAgentSubjects = (ownerId, only = null) => deleteSubjectAccounts(
    { apiKeys: agentApiKeys, store, memoryIndexing, capsuleTransfers: capsuleTransferService,
      nativeMemory: { erase: async (/** @type {string} */ userId) => { await memoryHistory?.eraseAccount(userId); if (await nativeMemoryHeldBy(userId)) await nativeMemory.eraseAccount(userId); } } }, ownerId, { only });
  const agentKeyRoutes = createAgentKeyRoutes({ config, apiKeys: agentApiKeys, context, audit, usageLedger });
  const userFeedbackMailer = new UserFeedbackMailer(config.userFeedbackEmail);
  const userFeedbackService = new UserFeedbackService({
    dataDir: config.dataDir,
    database: productDatabase,
    mailer: userFeedbackMailer,
  });
  const userFeedbackRoutes = createUserFeedbackRoutes({
    service: userFeedbackService,
    businessRateLimitsEnabled: config.businessRateLimitsEnabled,
    context,
    isOperator: (user) => config.operatorUsers.includes(user.id),
    audit,
    maxJsonBytes: config.maxJsonBytes,
  });
  // 「知识页」 (knowledgePageService.mjs): composed further down, once the run ledger and the runtime exist. The hooks below reach it
  // through these, so a deployment without it (or with it switched off) behaves as it always did.
  /** @type {KnowledgePageService | null} */
  let knowledgePages = null;
  // Every readable document kept in the engine as the file its compile reads (`openVikingSourceSync.mjs`): told here of each
  // change to a document, converging on its own worker.
  /** @type {OpenVikingSourceSync | null} */
  let sourceSync = null;
  /** @type {OpenVikingSourceSyncWorker | null} */
  let sourceSyncWorker = null;
  // What readiness and the operator metrics say of the knowledge module built on the engine: counters only.
  const knowledgeStatus = () => ({
    pages: knowledgePages?.status() ?? null, worker: knowledgePagesWorker?.status() ?? null,
    sources: sourceSync ? { ...sourceSync.status(), worker: sourceSyncWorker?.status() ?? null } : null,
    resources: openVikingResources.status(),
  });
  /** @type {KnowledgePageWorker | null} */
  let knowledgePagesWorker = null;
  /** @type {((req: any, res: any) => Promise<boolean>) | null} */
  let knowledgePageRoutes = null;
  // A file that arrives with new bytes for one the project already held is a source change: what rests on the old
  // document is labelled and told (N15). `resultImpacts` is composed below; the hook runs only after boot.
  const sourceService = productDocuments && productJobs ? new SourceService(productDocuments, productJobs, { evolutionSignals, measurementAccounts: config.operatorUsers,
    judgeService,
    beforeRemove: event => invalidateRsiSource(event),
    beforeReplace: event => invalidateRsiSource(event),
    prepareRegistration: async (userId, input) => {
      if (input.connector?.type !== "openlist") return input;
      if (!openListConnector) throw new HttpError(503, "openlist_unavailable", "OpenList is unavailable.");
      const user = await store.userById(userId);
      if (!user) throw new HttpError(404, "source_account_unavailable", "Source account is unavailable.");
      const project = await store.requireProject(user, input.projectId);
      const buffer = await openListConnector.capture(userId, input);
      const logicalPath = input.logicalPath ?? input.path;
      const name = path.posix.basename(String(input.connector.id));
      const relative = `knowledge-base/.evimed-revisions/${input.sha256}/${name}`;
      const full = resolveScopedPath(project.baseDir, relative);
      await withProjectStorageMutation(project, async () => {
        let existing;
        try { existing = await readFileNoFollow(project.baseDir, full); }
        catch (error) { if (!["ENOENT", "file_not_found"].includes(error.code)) throw error; }
        if (existing) {
          if (createHash("sha256").update(existing).digest("hex") !== input.sha256) {
            throw new HttpError(409, "source_changed", "The preserved OpenList original changed.");
          }
          return;
        }
        await assertProjectCapacity(project, full, buffer.length, config);
        await writeFileAtomicNoFollow(project.baseDir, full, buffer, { mode: 0o600 });
      });
      return { ...input, logicalPath, path: relative };
    },
    afterReplace: async event => {
      const outcomes = await Promise.allSettled([
        resultImpacts?.reconcileReplacement(event.userId, event),
        event.sourceRetired !== false ? geoValueSourceReplaced(geo?.store, event) : null,
        // The pages that quote the document that was replaced are labelled and queued for a recompile.
        event.sourceRetired !== false ? knowledgePages?.noteSourcesChanged(event.userId, event.projectId, [{ sourceId: event.replaced.sourceId, reason: "changed" }], { strict: true }) : null,
        // The new version applies where the old one did (the library entry is carried to the new bytes), so a replacement never
        // narrows or drops what the person chose.
        libraryService?.carryOver(event.userId, event),
        // The engine's copy follows: the document that was replaced goes, the one that replaces it is pushed when it is read.
        event.sourceRetired !== false ? sourceSync?.note(event.userId, event.projectId, event.replaced.sourceId) : null,
      ]);
      const failed = outcomes.find(outcome => outcome.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
    },
    // A page's older version going is the page being rewritten, not a document the pages quote.
    afterRemove: async event => {
      if (KnowledgePageService.isPage(event.source)) return;
      // A document whose last holder this was has lost its library entry in the deletion's own transaction; its copy and the
      // projects' directories follow now, and a failure is reported and left to the convergence pass.
      await libraryService?.syncCopies({ userId: event.userId })
        .catch((/** @type {any} */ error) => securityAudit(config, "library.sync", "failed", { code: error?.code ?? "library_sync_failed" }).catch(() => {}));
      void sourceSync?.note(event.userId, event.projectId, event.sourceId);
      await knowledgePages?.noteSourcesChanged(event.userId, event.projectId, [{ sourceId: event.sourceId, reason: "removed" }]);
    },
    report: code => { void securityAudit(config, "source.replacement", "failed", { code }).catch(() => {}); },
  }) : null;
  // The document reader: DeepSeek's OCR (with the deployment's DeepSeek key, booked to whoever each caller names), one
  // model call's bibliographic label, and the intake container's own reading of the file, attached below once the
  // controller exists.
  const documentParser = new DocumentParserClient({
    ocr: overrides.documentOcr ?? createDeepSeekOcr(config, { fetchImpl: overrides.documentOcrFetch ?? globalThis.fetch, usageLedger }),
    metadata: overrides.documentMetadata ?? createDocumentMetadataWriter({ config, usageLedger, callModel: callModelForControlPlane }),
    report: (code, fields) => process.stderr.write(`document-parser: ${code} ${JSON.stringify(fields ?? {})}\n`),
  });
  const openListClient = config.openListUrl && config.openListToken && !config.openListTokenError
    ? new OpenListClient({
      baseUrl: config.openListUrl, token: config.openListToken, timeoutMs: 300_000,
      maxDownloadBytes: config.openListMaxDownloadBytes, fetchImpl: overrides.openListFetch ?? globalThis.fetch,
    }) : null;
  const openListConnector = openListClient
    ? new OpenListSourceConnector(openListClient, { tenantRoot: config.openListTenantRoot,
      probeTimeoutMs: config.openListProbeTimeoutMs, probeCacheMs: config.openListProbeCacheMs }) : null;
  // 「添加网页链接」 and 「新建笔记」: a page or a note becomes a file in the project's knowledge base and is registered the way an
  // upload is (`writeProjectUpload`); the page is read by the public-web reader every run's `web_read` uses. Both are reached
  // through closures: the write path and the reader are built further down this function.
  const knowledgeEntries = sourceService ? createKnowledgeBaseEntries({
    sources: sourceService,
    write: (request) => personalLibraryWrite(request),
    readWeb: (url, options) => webReader.read(url, options),
    readFile: (project, rel) => readFileNoFollow(project.baseDir, resolveScopedPath(project.baseDir, rel)),
    readTimeoutMs: config.webReadTimeoutMs,
    // A person's save of a compiled page: a ledger revision, their blocks kept, the engine's copy written to match (knowledgePageService.saveEdit).
    savePage: ({ user, project, source, markdown }) => (knowledgePages ? knowledgePages.saveEdit({ user, project, source, markdown }) : null),
  }) : null;
  // Which conversations used a document (N-16): recorded when a run finishes, read here with each conversation's title
  // from the ledger of the project it happened in. `agentRuns` and `kbIndex` are built further down; both are read only
  // when a request arrives.
  const sourceUses = productDatabase && sourceService ? new SourceUses({ database: productDatabase }) : null;
  const sourceUsesReader = sourceUses ? {
    /** @param {any} user @param {string} sourceId */
    list: async (user, sourceId) => {
      const rows = await sourceUses.list(user.id, sourceId);
      /** @type {Map<string, any[]>} */
      const ledgers = new Map();
      for (const projectId of new Set(rows.map((row) => row.projectId))) {
        // A project that can no longer be opened, or a ledger that cannot be read, costs the title and not the entry.
        try { ledgers.set(projectId, await agentRuns.list(await store.requireProject(user, projectId))); } catch { ledgers.set(projectId, []); }
      }
      return nameConversations(rows, ledgers);
    },
  } : null;
  // What rests on a document (「相关记忆与做法」): read through the change service the source-change path labels with, the result
  // ledger and the research memory — all built further down, and all read only when a request arrives.
  const sourceDependents = createSourceDependents({
    knowledge: { dependents: (ownerId, projectId, ref, versionIds) => knowledgeChange.dependents(ownerId, projectId, ref, versionIds) },
    documents: productDocuments, memory: nativeMemory.configured ? nativeMemory : null,
    // The compiled pages that cite the document, from the mirror's record of each page's links.
    pages: (userId, projectId, sourceId) => (knowledgePages ? knowledgePages.pagesQuoting(userId, projectId, sourceId) : Promise.resolve([])),
    runs: async (project, runIds) => {
      const wanted = new Set(runIds);
      /** @type {Map<string, { title: string | null, deleted: boolean }>} */
      const named = new Map();
      for (const run of await agentRuns.list(project)) {
        if (!wanted.has(run.id)) continue;
        const title = String(run.title ?? run.question ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
        named.set(run.id, { title: title || null, deleted: run.deleted === true });
      }
      return named;
    },
    report: code => { void securityAudit(config, "source.dependents", "failed", { code }).catch(() => {}); },
  });
  // 「导出到 Obsidian」: the project's documents as notes in one zip, under the archive limits the project and account exports obey.
  const knowledgeVault = sourceService && productDocuments ? new KnowledgeVaultExport({
    contextFor: project => sharedKnowledgeContext?.forProject(project) ?? null,
    sources: sourceService, documents: productDocuments,
    readText: async (project, rel) => String(await readFileNoFollow(project.baseDir, resolveScopedPath(project.baseDir, rel), "utf8")),
    // Where the engine keeps the project's wiki and graph: how a compiled page's absolute links are told from its documents'.
    roots: (userId, projectId) => openVikingResources.roots(userId, projectId),
    maxEntries: config.maxArchiveEntries, maxBytes: config.maxArchiveBytes,
    report: code => { void securityAudit(config, "source.vault", "failed", { code }).catch(() => {}); },
  }) : null;
  const sourceRoutes = createSourceRoutes({ store, service: sourceService, openList: openListConnector, knowledge: knowledgeEntries, uses: sourceUsesReader,
    passages: { find: (request) => kbIndex ? kbIndex.passages(request) : Promise.resolve(null) }, dependents: sourceDependents, vault: knowledgeVault,
    // 「对话产出」: what the project's runs delivered, as the run ledger says it. Built over the ledger and the registry further down.
    outputs: async (project) => {
      const registry = await agentRegistry;
      return projectDeliverables(await agentRuns.list(project), {
        describe: run => agentRuns.withArtifactKinds(run, registry),
        isInternal: agent => registry?.get?.(agent)?.visibility === "internal",
      });
    },
    // 资料组成: the library counted by year and keyword, in SQL over the account's documents of the project.
    composition: productDatabase ? (userId, project) => projectComposition(productDatabase, userId, project.id) : null,
    file: {
      read: (user, project, rel) => commands.invoke("read_artifact", { path: rel, root: "base" }, { config, user, project }),
      serve: (req, res, user, project, rel, download) => sendWorkspaceFile(req, res, { config, user, project }, rel, download, "base"),
    },
    maxJsonBytes: config.maxJsonBytes });
  // One intake for every way a file reaches `knowledge-base/`: the upload
  // route and the upload command both register what they wrote. The web page
  // uploads through the command, which until 2026-09-20 wrote the file and
  // registered nothing — a researcher's upload never became a source, and the
  // knowledge base stayed empty however much was uploaded.
  const knowledgeBaseUploads = {
    /** @param {string} root @param {string} rel */
    covers: (root, rel) => root === "base" && (rel === "knowledge-base" || rel.startsWith("knowledge-base/")),
    publish: (ctx, rel, buffer) => writeProjectUpload(ctx, { root: "base", rel, buffer }),
    // No file is refused for its format (2026-10-13; until then a closed list of twenty-nine extensions answered
    // 415 here): what a file is decides who reads its text (`sourceReadRoute`), and one nothing reads is kept as an
    // original. What an upload is still refused for — its size, the project's room, an unsafe path — its callers check.
    /** @param {string} _rel */
    admit: (_rel) => {},
    /** @param {any} ctx @param {string} rel @param {Buffer} buffer */
    register: async (ctx, rel, buffer, meta = null) => {
      if (!sourceService) return null;
      // Native upload/save commands share the immutable publication path as HTTP uploads.
      if (!meta?.logicalPath && !/^knowledge-base\/(wiki|kg)\//.test(rel)) {
        return writeProjectUpload(ctx, { root: "base", rel, buffer });
      }
      const registered = await sourceService.register(ctx.user.id, {
        projectId: ctx.project.id,
        connector: { type: "upload", id: `${ctx.project.id}-library` },
        path: rel,
        size: buffer.length,
        mtime: new Date().toISOString(),
        mimeType: mimeFor(rel),
        sha256: createHash("sha256").update(buffer).digest("hex"),
        // What a saved page or a note says about itself beyond its bytes (`knowledgeBaseEntries.mjs`).
        ...(meta?.title ? { title: meta.title } : {}),
        ...(meta?.link ? { link: meta.link } : {}),
        // How much of a table imported from the researcher's own database the file holds (`researchDbImport.mjs`).
        ...(meta?.snapshot ? { snapshot: meta.snapshot } : {}),
        ...(meta?.logicalPath ? { logicalPath: meta.logicalPath } : {}),
      });
      await audit(ctx, "source.register", "completed", { target: registered.source.id, duplicate: registered.duplicate });
      return registered;
    },
  };
  /**
   * Write one file into a project the way an upload writes it — the one path
   * `/api/files/upload` and 「前沿动态」's 存入知识库 (frontierActions.mjs) share,
   * so a saved item is a source like any upload: the size limit, the project's
   * capacity, an atomic no-follow write, the mirror into a running runtime, the
   * audit line, and the source registration that reads and indexes it. Returns
   * the registration, or null outside `knowledge-base/`.
   * `meta` is the title and link a registered page or note carries; `register: false` keeps the bytes in the knowledge base's
   * folder without making them a source (the original HTML beside a page's text snapshot).
   * @param {{ config: any, user: any, project: any }} ctx @param {{ root: string, rel: string, buffer: Buffer, meta?: Record<string, any>, register?: boolean, createAlias?: boolean }} file
   */
  const writeProjectUpload = async (ctx, { root, rel, buffer, meta = undefined, register = true, createAlias = true }) => {
    if (buffer.length > config.maxFileBytes) throw new HttpError(413, "file_too_large", "file is too large.");
    const base = root === "base" ? ctx.project.baseDir : ctx.project.workspaceDir;
    const knowledge = knowledgeBaseUploads.covers(root, rel);
    if (knowledge && register && sourceService && !sourceService.publicationActive()) {
      return sourceService.withRegistrationLocks([`publication:${ctx.user.id}:${ctx.project.id}:${meta?.logicalPath ?? rel}`],
        () => writeProjectUpload(ctx, { root, rel, buffer, meta, register, createAlias }));
    }
    // Publish immutable bytes first. Every source reader follows the ledger's paths; a later
    // edit or a failed registration cannot overwrite the bytes of an earlier source.
    const logicalPath = meta?.logicalPath ?? rel;
    const immutablePath = (logical, sha256) => `${path.posix.dirname(logical)}/.evimed-revisions/${sha256}/${path.posix.basename(logical)}`;
    if (knowledge && register && sourceService && !/^knowledge-base\/(wiki|kg)\//.test(logicalPath)) {
      // Legacy originals are verified before their ledger pointers move. Their stable aliases
      // remain untouched: older revision records and citations may still name those paths.
      for (const deleted of [false, true]) {
        let cursor = null;
        do {
          const page = await sourceService.documents.list(ctx.user.id, "source", { projectId: ctx.project.id,
            filter: { paths: [logicalPath] }, deleted, limit: 100, cursor });
          for (const legacy of page.items) {
            let opened;
            try { opened = await openScopedFileNoFollow(base, resolveScopedPath(base, logicalPath)); }
            catch (error) { if (error?.code === "ENOENT" || error?.code === "file_not_found") continue; throw error; }
            let original;
            try {
              if (opened.stat.size > config.maxFileBytes) continue;
              original = await opened.handle.readFile();
            } finally { await opened.handle.close(); }
            const sha256 = createHash("sha256").update(original).digest("hex");
            if (sha256 !== legacy.payload.fingerprint?.sha256) continue;
            const frozen = immutablePath(logicalPath, sha256);
            await withProjectStorageMutation(ctx.project, async () => {
              const destination = resolveScopedPath(base, frozen);
              await assertProjectCapacity(ctx.project, destination, original.length, config);
              await writeFileAtomicNoFollow(base, destination, original, { mode: 0o600 });
            });
            await sourceService.freezePublicationPath(ctx.user.id, legacy, logicalPath, frozen);
          }
          cursor = page.nextCursor;
        } while (cursor);
      }
    }
    if (knowledge && register && !/^knowledge-base\/(wiki|kg)\//.test(rel)) {
      const sha256 = createHash("sha256").update(buffer).digest("hex");
      rel = immutablePath(logicalPath, sha256);
      meta = { ...meta, logicalPath };
    }
    const full = resolveScopedPath(base, rel);
    if (knowledge) knowledgeBaseUploads.admit(rel);
    await withProjectStorageMutation(ctx.project, async () => {
      await assertProjectCapacity(ctx.project, full, buffer.length, config);
      await writeFileAtomicNoFollow(base, full, buffer, { mode: 0o600 });
    });
    // rt: a running remote runtime sees the upload now (plan §3.1 #4).
    // Registered knowledge files use their durable lifecycle outbox. A false-returning
    // best-effort mirror must never masquerade as a replica acknowledgment.
    if (!knowledge || !register) await runtimeManager.mirrorWorkspaceUpload(ctx.project, full, buffer);
    await audit(ctx, "file.upload", "completed", { target: root === "base" ? `${root}:${rel}` : rel, bytes: buffer.length });
    const registered = knowledge && register ? await knowledgeBaseUploads.register(ctx, rel, buffer, meta) : null;
    // Workspace browsing keeps the requested filename as a convenience alias. Source readers
    // and the parser use only the immutable path committed above, including historical versions.
    if (createAlias && registered && logicalPath !== rel) {
      await sourceService.afterPublication(async () => {
        const alias = resolveScopedPath(base, logicalPath);
        await withProjectStorageMutation(ctx.project, async () => {
          // Keep existing aliases until all historical references have been migrated. A
          // committed current source always reads its immutable path, never this alias.
          try { await fsp.lstat(alias); return; }
          catch (error) { if (error?.code !== "ENOENT") throw error; }
          await assertProjectCapacity(ctx.project, alias, buffer.length, config);
          await writeFileAtomicNoFollow(base, alias, buffer, { mode: 0o600 });
        });
      });
    }
    return registered;
  };
  const sourceProject = async (job) => {
    const user = await store.userById(job.userId);
    if (!user) throw new HttpError(404, "source_account_unavailable", "Source account is unavailable.");
    return store.requireProject(user, job.projectId);
  };
  let sourceUnderstandingRuntime = null;
  /** @type {KnowledgeBaseIndex | null} */
  let kbIndex = null;
  /** @type {import("./libraryService.mjs").LibraryService | null} */
  let libraryService = null;
  // The disposable intake container's client, shared by 「虚拟临床研究」's conversions
  // and the source-material read (a PDF's pages, a spreadsheet's cells).
  const intakeController = overrides.vcrIntakeController ?? new RuntimeControllerClient(config);
  // A PDF the OCR cannot give, and a Word file, a deck or a workbook first of all, are read from the original bytes in that
  // container (`documentLocalReader.mjs`); one path for the knowledge base and for `web_read`.
  documentParser.useLocalReader(createLocalDocumentReader({ config, controller: intakeController,
    report: (code) => process.stderr.write(`document-parser: local_read_failed ${code}\n`) }));
  const sourceWorker = sourceService && config.sourceIngestionEnabled ? new SourceIngestionWorker({
    jobs: productJobs,
    sources: sourceService,
    parser: documentParser,
    // The tables, cells and pages of a parsed source; a failure of it is the
    // source's ledger entry, never a failed ingestion.
    materials: createSourceMaterials({ config, controller: intakeController, report: (code) => process.stderr.write(`source-materials: ${code}\n`) }),
    // A file neither the local reader nor the OCR takes (an archive, an e-book, a web page, a binary nobody listed) is read by the
    // engine's own parsers where the knowledge engine is on; elsewhere it is kept as an original with no text.
    engineParser: config.ovKnowledgeEnabled === true && openVikingResources.configured
      ? (userId, file) => openVikingResources.parseWithEngine(userId, file) : null,
    pollMs: config.sourceIngestionPollMs,
    leaseMs: config.sourceIngestionLeaseMs,
    // The orphan sweep's own line: what it withdrew, or why it could not.
    report: (event, detail) => {
      const failed = event === "derived_memory_sweep_failed";
      void securityAudit(config, "memory.derived.sweep", failed ? "failed" : "completed", failed
        ? { code: detail.code }
        : { code: event, detail: `sources=${detail.sources} projects=${detail.projects} entries=${detail.entries} ledgers=${detail.ledgers}` });
    },
    understandingRuns: new SourceUnderstandingRuns({
      dispatch: request => sourceUnderstandingRuntime.dispatch(request),
      readResult: identity => sourceUnderstandingRuntime.readResult(identity),
      releaseYielded: ({ job, dispatchId }) => sourceService.releaseYieldedUnderstanding(job, { dispatchId }),
    }),
    cancelUnderstanding: identity => sourceUnderstandingRuntime.cancel(identity),
    verifyMetadata: (metadata) => verifySourceMetadata(metadata, {
      fetchImpl: overrides.sourceMetadataFetch ?? globalThis.fetch, timeoutMs: config.sourceDoiCheckTimeoutMs,
    }),
    onPublished: (job) => {
      kbIndex?.wake();
      void libraryService?.refreshSource(job.userId, job.payload?.sourceId);
      // The engine's copy and the project's pages are told here too: a document read without an understanding is published
      // without ever passing `onReadable`, and both hooks are idempotent for one that passed it.
      void sourceSync?.note(job.userId, job.projectId, job.payload?.sourceId);
      void knowledgePages?.noteSourceReady(job.userId, job.projectId, job.payload?.sourceId);
      // What the platform read out of the document goes into the researcher's
      // capsule here, labelled 来自资料 and reversible — the replacement for
      // the 「放进胶囊」 button that used to ask them to do it once per file
      // (plan §3.10). Never awaited and never able to fail the ingestion: a
      // document is parsed and indexed whatever the capsule is doing, and the
      // publication is idempotent, so the next understanding of the same
      // document retries it.
      if (config.documentMemoryEnabled) {
        void libraryService?.publishSourceUnderstanding(job.userId, job.payload?.sourceId)
          .catch(() => securityAudit(config, "library.publish.failed", "failed", { target: job.payload?.sourceId }));
      }
    },
    // The document's text is written out ahead of its understanding: the
    // index and the library's copy can take it now, so it is searchable and
    // readable while the understanding still runs.
    onReadable: (job) => {
      kbIndex?.wake();
      void libraryService?.refreshSource(job.userId, job.payload?.sourceId);
      // Readable is usable: the engine gets its copy and the project's pages have something new to take in, whatever the
      // understanding that follows does (a compiled page is ignored by both).
      void sourceSync?.note(job.userId, job.projectId, job.payload?.sourceId);
      void sourceSync?.note(job.userId, null, job.payload?.sourceId, { library: true });
      void knowledgePages?.noteSourceReady(job.userId, job.projectId, job.payload?.sourceId);
    },
    resolveSource: async (job, source) => {
      const connectorType = source.payload.connector?.type;
      if (!["upload", "internal", "openlist"].includes(connectorType)) {
        throw new HttpError(503, "source_connector_unavailable", "This source connector is not available to the ingestion worker.");
      }
      const project = await sourceProject(job);
      job.sourceProject = project;
      let localPath;
      if (connectorType === "openlist" && !String(source.payload.paths?.[0] ?? "").startsWith("knowledge-base/.evimed-revisions/")) {
        if (!openListConnector) throw new HttpError(503, "openlist_unavailable", "OpenList is not configured for this deployment.");
        const remotePath = source.payload.connector?.id;
        const buffer = await openListConnector.read(job.userId, remotePath);
        const expectedSize = Number(source.payload.fingerprint?.size);
        const actualHash = createHash("sha256").update(buffer).digest("hex");
        if (buffer.length !== expectedSize || actualHash !== source.payload.fingerprint?.sha256) {
          throw new HttpError(409, "openlist_source_changed", "The OpenList file changed after it was registered; refresh the source before analysis.");
        }
        const name = path.posix.basename(String(remotePath));
        const relative = `knowledge-base/.evimed-openlist-staging/${source.id}/${job.id}-${sourceAttemptId(job)}/${name}`;
        const full = resolveScopedPath(project.baseDir, relative);
        await sourceService.withIngestionLease(job, () => withProjectStorageMutation(project, async () => {
          await assertProjectCapacity(project, full, buffer.length, config);
          await writeFileAtomicNoFollow(project.baseDir, full, buffer, { mode: 0o600 });
        }));
        localPath = full;
      } else {
        const relative = source.payload.paths?.[0];
        if (typeof relative !== "string") throw new HttpError(400, "source_path_invalid", "Source path is invalid.");
        localPath = resolveScopedPath(project.baseDir, relative);
        await assertNoSymlinkPath(project.baseDir, localPath);
      }
      // The parser reads these bytes once, without following a link, and
      // refuses them unless they hash to the digest the source was registered
      // under — the check that used to sit here before a staging copy.
      return localPath;
    },
    releaseResolved: async (job, source, _resolved) => {
      const project = job.sourceProject;
      if (!project) throw new HttpError(409, "source_scope_unavailable", "The source workspace was not resolved.");
      await withProjectStorageMutation(project, () => removeSourceCopies({ projectRoot: project.baseDir, sourceId: source.id,
        jobIds: [job.id], generation: source.payload.generation, attemptId: sourceAttemptId(job), stagingOnly: true }));
    },
    materialize: async (job, source, result) => {
      const project = job.sourceProject ?? await sourceProject(job);
      const generation = Number(source.payload?.generation);
      if (!Number.isSafeInteger(generation) || generation < 1) throw new HttpError(409, "source_generation_stale", "Source generation is invalid.");
      // Beside the attempt's run directory, never in it: the run's cleanup
      // removes that one, and this text is read while the run still works.
      const relative = `${sourceReadCopyDirectory({ sourceId: source.id, generation, jobId: job.id, attemptId: sourceAttemptId(job) })}/index.md`;
      const full = resolveScopedPath(project.baseDir, relative);
      const value = sourceIndexDocument({ original: source.payload.paths?.[0] ?? source.id, sha256: source.payload.fingerprint.sha256,
        extractor: result.extractor, text: result.text, pageMap: result.pageMap, metadata: result.metadata });
      await withProjectStorageMutation(project, async () => {
        await assertProjectCapacity(project, full, Buffer.byteLength(value), config);
        await writeFileAtomicNoFollow(project.baseDir, full, value, { encoding: "utf8", mode: 0o600 });
      });
      return relative;
    },
    discardMaterialized: async (job, source, _artifactPath) => {
      const project = job.sourceProject ?? await sourceProject(job);
      await withProjectStorageMutation(project, () => removeSourceCopies({ projectRoot: project.baseDir, sourceId: source.id,
        jobIds: [job.id], generation: source.payload.generation, attemptId: sourceAttemptId(job), readCopy: true }));
    },
    prepareCleanup: sourceProject,
    cleanupSource: async (_job, source, jobIds, project) => {
      await withProjectStorageMutation(project, () => removeSourceCopies({ projectRoot: project.baseDir, sourceId: source.id,
        jobIds }));
    },
  }) : null;
  // The knowledge-base index: derived from the sources, switched with
  // `kb_search`. Built only where there is a product database to derive from.
  kbIndex = productDatabase && sourceService && config.kbSearchEnabled ? new KnowledgeBaseIndex({
    database: productDatabase,
    sources: sourceService,
    embedder: overrides.kbEmbedder ?? new KbEmbedder({
      apiKey: config.dashscopeApiKey, model: config.kbEmbeddingModel, dimension: config.kbEmbeddingDimension,
      apiBase: config.kbEmbeddingApiBase, timeoutMs: config.kbEmbeddingTimeoutMs,
    }, { fetchImpl: overrides.kbEmbeddingFetch ?? globalThis.fetch }),
    rerank: overrides.kbRerank ?? new MemoryRerank({
      apiKey: config.dashscopeApiKey, model: config.memoryRerankModel, apiBase: config.memoryRerankApiBase,
      timeoutMs: config.memoryRerankTimeoutMs, instruct: KB_RERANK_INSTRUCT,
    }, { fetchImpl: overrides.memoryRerankFetch ?? globalThis.fetch }),
    dimension: config.kbEmbeddingDimension,
    smallLibraryTokens: config.kbSmallLibraryTokens,
    reconcileMs: config.kbIndexReconcileMs,
    canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
    report: (code) => process.stderr.write(`knowledge-base index: ${code}\n`),
  }) : null;
  // The personal library: an account's documents across projects, read-only
  // in every run, searched beside the project's own (plan §3.2 #4–5).
  // Where a document may apply — the projects its library record lists — is one rule: an ordinary project of the account
  // (`assertOrdinaryProject`). A 循证 GEO project or a 虚拟临床研究 study the account owns is not one, and neither is a
  // platform project. The geo and vcr stores are composed further down and read only when a request arrives.
  const libraryProjectRule = {
    store,
    internalProject: (/** @type {any} */ user, /** @type {string} */ id) => isInternalProjectOf(config, user.id, id),
    moduleProject: async (/** @type {any} */ user, /** @type {string} */ id) => Boolean(await geo?.store.projectByControlProject(user.id, id))
      || (await vcr?.store.studyByControlProject(user.id, id))?.userId === user.id,
  };
  const library = createLibrary({ config, store, documents: productDocuments, sources: sourceService, capsules: capsuleService,
    kbIndex, report: (code) => process.stderr.write(`personal library: ${code}\n`),
    projectGuard: async (userId, projectId) => {
      const owner = await store.userById(userId);
      if (!owner) throw new HttpError(404, "user_not_found", "User not found.");
      await assertOrdinaryProject(libraryProjectRule, owner, projectId);
    } });
  libraryService = library.service;
  const personalLibraryWrite = createPersonalLibraryWriter({ sources: sourceService, library: () => libraryService,
    write: ({ user, project, rel, buffer, meta, register }) => writeProjectUpload({ config, user, project }, { root: "base", rel, buffer, meta, register }) });
  const personalLibraryRoutes = createPersonalLibraryRoutes({ store, sources: sourceService, knowledge: knowledgeEntries,
    write: personalLibraryWrite, maxJsonBytes: config.maxJsonBytes, maxFileBytes: config.maxFileBytes });
  // The one entity vocabulary (entityVocabulary.mjs, plan §4.2): the frontier's glossary and entity keys, read by
  // the pipeline, the evidence zones, GEO products and VCR studies. It follows the frontier
  // module: off, every answer is empty and no table is read.
  const entityVocabulary = createEntityVocabulary({ database: productDatabase, enabled: Boolean(config.frontierEnabled && productDatabase),
    report: (code) => process.stderr.write(`${code}\n`) });
  // The research-database connector exists when the operator configured an egress allowlist and an independent keyring
  // file (`OPEN_SCIENCE_RESEARCH_DB_ALLOW`, `OPEN_SCIENCE_RESEARCH_DB_KEYRING_FILE`), or under the isolated test injection.
  const researchDbCredentials = researchDbCredentialsFromConfig({ environment: process.env.NODE_ENV, testOnly: overrides.researchDbTestOnly,
    database: productDatabase, testKey: overrides.researchDbTestKey, keyringFile: config.researchDbKeyringFile, allow: config.researchDbAllow,
    maxConnections: config.researchDbLimits.connections,
    report: code => { process.stderr.write(`research database unavailable: ${code}\n`); } });
  const researchDbStaging = researchDbCredentials && productDatabase ? new ResearchDbStaging({ database: productDatabase, store,
    report: code => { void securityAudit(config, 'research_db.staging', 'failed', { code }).catch(() => {}); } }) : null;
  let researchDbCleanupTimer = null;
  let researchDbCleanupRun = Promise.resolve();
  // The snapshot is a CSV source with a sidecar that says how much of the table it holds (`researchDbPublish.mjs`); it is
  // written the way an upload is, so the size limit, the project's room and the audit line are the upload's.
  const researchDbPublish = sourceService && productDatabase && researchDbCredentials && researchDbStaging
    ? createResearchDbPublisher({ sourceService, database: productDatabase, credentials: researchDbCredentials, staging: researchDbStaging,
      store, limits: config.researchDbLimits,
      write: (ctx, file) => writeProjectUpload({ config, user: ctx.user, project: ctx.project }, file) }) : null;
  const researchDbRoutes = createResearchDbRoutes({ store, credentials: researchDbCredentials,
    policy: config.researchDbAllow, caDir: config.researchDbCaDir, limits: config.researchDbLimits, maxJsonBytes: config.maxJsonBytes,
    open: overrides.researchDbOpen ?? undefined, publish: researchDbPublish,
    audit: (user, project, action, status, details) => audit({ config, user, project }, action, status, details) });
  // 「前沿动态」 (frontierService.mjs): composed only when switched on and a
  // product database exists; otherwise its routes answer 404
  // `frontier_not_enabled` and nothing of it runs. Its model calls are billed
  // to the first operator's internal project, which the worker makes before
  // its first batch and hands to the editor then.
  /** @type {{ client: KnowledgePluginClient, ingest: FrontierIngest, editor: any, pipeline: any, service: FrontierService, worker: FrontierWorker,
   *   evidenceZones: EvidenceZoneService, evidenceUpkeep?: any, composer: FrontierComposer, actions: FrontierActions, profiles: FrontierProfiles,
   *   weekly: FrontierWeekly, notifications: FrontierNotifications, usage?: ReturnType<typeof createFrontierUsage>, interactions: FrontierInteractions,
   *   reading?: ReturnType<typeof createFrontierReadingMetrics>, topics?: FrontierTopics, zoneMembership?: EvidenceZoneMembership,
   *   tagStore?: FrontierTagStore, budget?: (() => Promise<{ state: string }>) | null, embedder?: any,
   *   zoneDraft?: ReturnType<typeof createEvidenceZoneDraft>, zoneWrites?: ReturnType<typeof createEvidenceZoneWrites>, zonePlanner?: ReturnType<typeof createEvidenceZonePlanner>,
   *   zoneSyncStore?: ReturnType<typeof createEvidenceZoneSyncStore>, zoneDedup?: ReturnType<typeof createEvidenceZoneDedup> | null,
   *   zoneSyncWorker?: ReturnType<typeof createEvidenceZoneSyncWorker> | null } | null} */
  let frontier = null;
  // The gateway's search (composed with the gateways below), which the feed's lead triggers call in-process.
  /** @type {{ service: ReturnType<typeof createWebSearch> | null }} */
  const webSearchRef = { service: null };
  if (config.frontierEnabled && productDatabase) {
    const client = new KnowledgePluginClient({
      baseUrl: config.knowledgePluginUrl, tokenFile: config.knowledgePluginTokenFile, timeoutMs: config.knowledgePluginTimeoutMs,
      minContract: config.knowledgePluginMinContract, fetchImpl: overrides.knowledgePluginFetch ?? globalThis.fetch,
    });
    const vocabulary = frontierDomainVocabulary();
    // The knowledge base's embedder, model and width: one key and one price
    // cover both, and the vectors are comparable with the pin's.
    const embedder = overrides.frontierEmbedder ?? new KbEmbedder({
      apiKey: config.dashscopeApiKey, model: config.kbEmbeddingModel, dimension: config.kbEmbeddingDimension,
      apiBase: config.kbEmbeddingApiBase, timeoutMs: config.kbEmbeddingTimeoutMs,
    }, { fetchImpl: overrides.kbEmbeddingFetch ?? globalThis.fetch });
    const ingest = new FrontierIngest({ database: productDatabase, plugin: client, vocabulary,
      dimension: config.kbEmbeddingDimension, pollMs: config.knowledgePluginPollMs });
    const editor = new FrontierEditor(config, { judgeService, usageLedger, policies:evolutionModulePolicies, fetchImpl: overrides.frontierModelFetch ?? globalThis.fetch });
    // The tag tree (frontierTags.mjs, 2026-10-23): one store the pipeline writes, the service reads and the upkeep grows.
    const tagStore = new FrontierTagStore({ database: productDatabase });
    const pipeline = new FrontierPipeline({ database: productDatabase, editor, plugin: client, embedder, config, sourceChanges, tags: tagStore, policies:evolutionModulePolicies,
      glossary: entityVocabulary.glossaryStore, workerId: randomId("frontier-"),
      // An open-access PDF the plugin could not read (2026-10-22): read through the platform's own web reader, when it runs.
      webReader: { read: (/** @type {string} */ url, /** @type {any} */ options) => webReader.read(url, options) },
      // The words in the pictures of a crawl post that says nothing in its text (rd-server 2026-10-31): read through the same document parser.
      parser: documentParser, media: (/** @type {string} */ id) => fetchFrontierMedia(client, id) });
    // One implementation of "today's spend": the pipeline's, which it gates on.
    const budget = typeof pipeline.budget === "function" ? () => pipeline.budget(new Date()) : null;
    const tagUpkeep = new FrontierTagUpkeep({ database: productDatabase, editor, tags: tagStore, ...(budget ? { budget } : {}) });
    // The second wave (build spec D): events and the hot list, the daily and
    // its push, 与你相关, and the two reader actions — every model call the
    // editor's, under the pipeline's budget; the worker's compose hook ticks them.
    // Typed follows (c3-watch 2026-10-25): their words read by the editor under the feed's budget, matched to published items by the
    // shared glossary's keys and the search vector, and counted new. (The daily notice names zones now, frontierZoneUpdates.mjs.)
    const followWatch = new FrontierFollowWatch({ database: productDatabase, editor, embedder, glossary: entityVocabulary.glossaryStore, budget, config,
      dimension: config.kbEmbeddingDimension });
    const events = new FrontierEvents({ database: productDatabase, editor, embedder, config, budget });
    const daily = new FrontierDaily({ database: productDatabase, jobs: productJobs, notifications: notificationService, editor, events, config,
      owner: () => editor.owner, budget, workerId: randomId("frontier-daily-") });
    const weekly = new FrontierWeekly({ database: productDatabase, jobs: productJobs, owner: () => editor.owner, config,
      workerId: randomId("frontier-weekly-") });
    // The monthly (2026-10-22): compiled from the month's dailies; its writer is the editor, its sentences held to the entries.
    const monthly = new FrontierMonthly({ database: productDatabase, jobs: productJobs, editor, owner: () => editor.owner, config, budget,
      glossary: entityVocabulary.glossaryStore, workerId: randomId("frontier-monthly-") });
    const frontierNotifications = new FrontierNotifications({ database: productDatabase, jobs: productJobs,
      notifications: notificationService, weekly, config, workerId: randomId("frontier-notify-") });
    // What each reader was served and did (frontierInteractions.mjs): list ids for every list answer, and the page's events.
    const interactions = new FrontierInteractions({ database: productDatabase, config });
    const profiles = new FrontierProfiles({ database: productDatabase, ownedLines: accountProjections.ownedLines, memorySettings, nativeMemory: config.memoryEngineEnabled ? nativeMemory : null, editor, embedder, config, budget, entityVocabulary, tags: tagStore,
      // 与我相关 reads a reader's own recent questions: their runs across
      // their projects, the platform's internal ones left out. Asked in the
      // background, a few readers a round, never on a request.
      conversations: async (userId) => {
        const user = await store.userById(userId);
        if (!user || !agentRuns) return [];
        const runs = [];
        for (const listed of await store.listProjects(user)) {
          if (hiddenFor(userId, listed.id)) continue;
          const project = await store.requireProject(user, listed.id);
          for (const run of await agentRuns.researcherRuns(project, { includeManaged: true })) runs.push({ projectId: project.id, run });
        }
        return runs;
      } });
    const actions = new FrontierActions({ database: productDatabase, editor, config, budget,
      // 存入知识库 writes the way an upload writes (`writeProjectUpload`).
      library: sourceService ? {
        project: (user, projectId) => store.requireProject(user, projectId),
        save: ({ user, project, rel, buffer }) => writeProjectUpload({ config, user, project }, { root: "base", rel, buffer }),
      } : null,
      ...(overrides.frontierPdfTransport ? { pdfTransport: overrides.frontierPdfTransport } : {}) });
    // Hot-event topics (c2-leads 2026-10-25, frontierTopics.mjs): the plugin's hot lists, the editor's two calls under the feed's
    // budget, the shared vocabulary's keys; their searches ride the lead triggers below, their reading the service.
    const topics = new FrontierTopics({ database: productDatabase, plugin: client, editor, entityVocabulary, budget, config });
    // The topic zones' data plane (evidenceZoneMembership.mjs, 2026-10-29): recall by tags, entity keys, words and vectors, the judge
    // model's membership, backfill, counts and 「最新进展」, on the feed's editor and budget; its worker loop is `zones`.
    const zoneMembership = new EvidenceZoneMembership({ database: productDatabase, editor, embedder, tags: tagStore, entities: entityVocabulary, budget, config });
    const service = new FrontierService({ database: productDatabase, config, vocabulary, ingest, embedder, policies:evolutionModulePolicies, topics,
      dimension: config.kbEmbeddingDimension, budget, events, daily, weekly, monthly, profiles, actions, tags: tagStore, tagUpkeep, interactions, watch: followWatch });
    const composer = new FrontierComposer({ events, daily, weekly, monthly, profiles, notifications: frontierNotifications, follows: followWatch,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (loop, code) => process.stderr.write(`frontier ${loop}: ${code}\n`) });
    // Official zones belong to the platform publisher; a zone and its cards are tagged with the shared entity keys.
    const evidenceZones = new EvidenceZoneService({database:productDatabase,entityKeysFor:entityVocabulary.entityKeysFor,platformPublisherUserId:PLATFORM_PUBLISHER_USER_ID});
    // Lead triggers (ct-mix 2026-10-24): searches for what the feed is missing, through the gateway's search under the
    // module's purpose and budget, handed to the plugin.
    const leads = new FrontierLeads({ database: productDatabase, plugin: client, config, budget, owner: () => editor.owner, topics,
      webSearch: { search: (/** @type {Record<string, unknown>} */ body, /** @type {{ caller: any }} */ searchContext) => {
        if (!webSearchRef.service) throw Object.assign(new Error("Open-web search is not composed yet."), { code: "web_search_unconfigured" });
        return webSearchRef.service.search(body, searchContext);
      } } });
    const worker = new FrontierWorker({
      ingest, pipeline, composer, tags: tagUpkeep, leads, topics, zones: zoneMembership, database: productDatabase,
      ensureOwner: async () => {
        const owner = await ensureFrontierProject({ store, config });
        editor.owner = owner;
        return owner;
      },
      pollMs: config.frontierPollMs, leaseMs: config.frontierLeaseMs, pluginPollMs: config.knowledgePluginPollMs,
      zoneSyncMs: config.evidenceZoneSyncIntervalMs,
      concurrency: config.frontierProcessConcurrency,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (loop, code) => process.stderr.write(`frontier ${loop}: ${code}\n`),
    });
    const zoneSyncStore = createEvidenceZoneSyncStore({ database: productDatabase });
    frontier = { evidenceZones,client, ingest, editor, pipeline, service, worker, composer, actions, profiles, weekly, notifications: frontierNotifications,
      interactions, topics, zoneMembership, tagStore, budget, embedder, zoneSyncStore };
  }
  // The operators' figures for the feed (frontierUsage.mjs): readers, reads, notices, sources, discovery, providers and the model's spend per day.
  // They ride the module's switch and read tables it already has; the plugin's own blocks come from the ingest's last health read.
  if (frontier) {
    const { ingest: frontierIngest } = frontier;
    const frontierTopics = frontier.topics ?? null;
    frontier.usage = createFrontierUsage({ database: productDatabase, config, plugin: () => frontierIngest.status(),
      topics: frontierTopics ? () => frontierTopics.figures() : null });
    // What readers do with what they are served (frontierReadingMetrics.mjs): click-through by genre, slot, surface and position,
    // dwell, the end reached, return on the next day and the seventh, onboarding — for the operator only.
    frontier.reading = createFrontierReadingMetrics({ database: productDatabase, config });
  }
  // The day's ceiling on judging readers' challenges (evidenceBudget.mjs): counted from the publisher account's `evidence` rows in the usage ledger.
  const evidenceBudget = createEvidenceBudget({ usageLedger, config });
  const frontierRoutes = createFrontierRoutes({ store, service: frontier?.service ?? null, config, maxJsonBytes: config.maxJsonBytes,
    audit: (event, status, details) => securityAudit(config, event, status, details) });
  // The topic zones' read side (ez-api-read): the directory, a zone's detail, overview, 「动态」 and cards; the cards come through the card
  // port. The optional source reader and subject judge preserve source identity; membership tells an item's page its zones.
  const evidenceMysql = createEvidenceMysqlProvider(config);
  if (evidenceMysql.error) process.stderr.write(`evidence cards: ${evidenceMysql.error}\n`);
  const evidenceZoneDedup = frontier && productDatabase && frontier.zoneSyncStore
    ? createEvidenceZoneDedup({
      database: productDatabase,
      syncStore: frontier.zoneSyncStore,
      mysqlAdapter: evidenceMysql.adapter,
      embedder: frontier.embedder ?? null,
    })
    : null;
  if (frontier) frontier.zoneDedup = evidenceZoneDedup;
  const evidenceZoneDedupRoutes = createEvidenceZoneDedupRoutes({
    dedup: evidenceZoneDedup,
    token: config.evidenceZoneSyncInternalToken,
    maxJsonBytes: config.maxJsonBytes,
  });
  const matchedEvidenceCards = evidenceMysql.adapter && frontier && productDatabase
    ? createEvidenceCardRelevance({ adapter: evidenceMysql.adapter, editor: frontier.editor, budget: frontier.budget,
      database: productDatabase, syncStore: frontier.zoneSyncStore }) : null;
  const evidenceZoneCards = createEvidenceZoneCards({ config, external: matchedEvidenceCards });
  const zoneMembership = /** @type {any} */ (frontier)?.zoneMembership ?? null;
  // One switch composes the whole of the topic zones: the reads below, the write side and the planner after them. With it off no route
  // writes a zone, the planner makes none (and spends nothing), the membership stands down (it reads the same switch) and a typed follow is
  // refused by name; the directory answers empty and says it cannot create.
  const zoneTopicsOn = Boolean(frontier && productDatabase && config.evidenceZoneTopicsEnabled !== false);
  const evidenceZoneReads = zoneTopicsOn && frontier && productDatabase
    ? createEvidenceZoneReads({ database: productDatabase, service: frontier.service, zones: frontier.evidenceZones, membership: zoneMembership,
      cards: evidenceZoneCards, tags: frontier.tagStore, config }) : null;
  if (frontier && evidenceZoneReads && zoneMembership?.zonesForItem) {
    frontier.service.zonesForItem = (/** @type {string} */ rowId, /** @type {string} */ userId) => zoneMembership.zonesForItem(rowId, userId);
  }
  // The topic zones' write side (owner 2026-10-29): a sentence drafted into a zone, a reader's zone made, edited and deleted, a reader's
  // word on an item, and the planner that keeps the platform's zones. It answers with the read side's zone detail.
  /** @type {ReturnType<typeof createEvidenceZoneWrites> | null} */
  let zoneWrites = null;
  if (frontier && zoneTopicsOn) {
    const zoneDraft = createEvidenceZoneDraft({ editor: frontier.editor, tags: frontier.tagStore, membership: zoneMembership, database: productDatabase,
      hydrate: (user, ids) => frontier.service.hydrate(user, ids), summaries: (user, ids) => evidenceZoneReads?.summaries?.(user, ids) ?? Promise.resolve([]),
      budget: frontier.budget, config });
    zoneWrites = createEvidenceZoneWrites({ database: productDatabase, zones: frontier.evidenceZones, membership: zoneMembership, draft: zoneDraft,
      detail: async (user, zoneId) => (await evidenceZoneReads?.detail?.(user, zoneId))?.zone ?? null, config });
    // A typed follow ("用自己的话关注") is a zone of the reader's now.
    frontier.service.zoneFromWords = (user, words) => /** @type {any} */ (zoneWrites).createFromWords(user, words);
    frontier.zoneDraft = zoneDraft;
    frontier.zoneWrites = zoneWrites;
    frontier.zonePlanner = createEvidenceZonePlanner({ database: productDatabase, editor: frontier.editor, membership: zoneMembership, zones: frontier.evidenceZones,
      budget: frontier.budget, config, publisherUserId: PLATFORM_PUBLISHER_USER_ID, dedup: evidenceZoneDedup, syncStore: frontier.zoneSyncStore ?? null });
    frontier.worker.zonePlanner = frontier.zonePlanner;
    if (config.evidenceZoneSyncEnabled && productDatabase && evidenceMysql.adapter && evidenceZoneDedup && frontier.zoneSyncStore) {
      const javaSyncClient = createEvidenceZoneSyncClient({ config });
      if (javaSyncClient.error) process.stderr.write(`evidence zone sync: ${javaSyncClient.error}\n`);
      const zoneSyncWorker = createEvidenceZoneSyncWorker({
        database: productDatabase,
        syncStore: frontier.zoneSyncStore,
        mysqlAdapter: evidenceMysql.adapter,
        javaClient: javaSyncClient,
        dedup: evidenceZoneDedup,
        zoneDraft,
        zones: frontier.evidenceZones,
        membership: zoneMembership,
        publisherUserId: PLATFORM_PUBLISHER_USER_ID,
      });
      frontier.zoneSyncWorker = zoneSyncWorker;
      frontier.worker.zoneSync = zoneSyncWorker;
    }
  }
  const evidenceZoneWorkspace = evidenceZoneReads ? createEvidenceZoneWorkspace({ reads: evidenceZoneReads,
    trials: createEvidenceZoneTrials({ client: createTrialRegistryClient({ timeoutMs: 8000, maxAttempts: 2, paceMs: 200 }) }),
    packages: productDocuments ? createEvidenceZonePackages({ documents: productDocuments }) : null,
    draftPackage: createEvidenceZonePackageDraft({ config, store, usageLedger }) }) : null;
  const evidenceZoneRoutes = createEvidenceZoneRoutes({store,service:frontier?.evidenceZones??null,
    frontier:frontier?.service??null,config,maxJsonBytes:config.maxJsonBytes,reads:evidenceZoneReads,writes:zoneWrites,workspace:evidenceZoneWorkspace});
  if (config.searchTopicsEnabled && frontier && productDatabase) searchTopicsRecommendations = new SearchTopicsRecommendations({ database: productDatabase, config, tags: frontier.service.tags });
  // What the platform's own evidence offers the frontier (flywheel F09): a public feed the knowledge-source plugin reads like
  // any other publisher's. It reads cards, so it exists only where the evidence tables do; off, its two paths answer by name.
  const evidenceFeed = frontier && config.evidencePublicWebEnabled ? createEvidenceFeed({ database: productDatabase, config }) : null;
  const evidenceFeedRoutes = createEvidenceFeedRoutes({ config, feed: evidenceFeed });
  // The public evidence pages and their read-only API (flywheel F08, F27). Composed
  // only where the feed is (the frontier's zones, a database) and with the same switch; off, the router answers `false` before it does
  // anything and the request is whatever an unknown path is. The per-address limiter is the server's own, keyed apart from the API's.
  const evidencePublicOn = Boolean(frontier && productDatabase && config.evidencePublicWebEnabled);
  // The 「模拟研究」 column reads what 虚拟临床研究's study leads published (vcrPublications.mjs). That module is composed further down, so the
  // reader is found when a page is asked for; the module answers one page as a list and the pages read `{ items, next }`. With the
  // module or its publication switch off there is no reader and the column says it is empty.
  /** @type {{ current: { list: (query: { limit?: number, before?: string | null }) => Promise<any[]>, get: (id: string) => Promise<any> } | null }} */
  const vcrSimulations = { current: null };
  const evidenceSimulations = {
    list: async (/** @type {{ limit?: number, before?: string | null }} */ { limit = 20, before = null } = {}) => {
      const items = vcrSimulations.current ? await vcrSimulations.current.list({ limit, before }) : [];
      return { items, next: items.length >= limit ? items[items.length - 1].id : null };
    },
    get: async (/** @type {string} */ id) => (vcrSimulations.current ? vcrSimulations.current.get(id) : null),
  };
  // The monthly page's optional section is found the same way (evidencePublicMetrics.mjs): the question bank's month where 循证 GEO and its question-bank lever are composed.
  // It does not exist yet here; it is set where its module is made, and until then (or without it) the section answers nothing and is not rendered.
  /** @type {{ questionBank: ((query: { month: string }) => Promise<any>) | null }} */
  const evidenceMetricSections = { questionBank: null };
  const evidencePublicRoutes = createEvidencePublicRoutes({
    config: evidencePublicOn ? config : { ...config, evidencePublicWebEnabled: false }, database: evidencePublicOn ? productDatabase : null,
    simulations: overrides.evidenceSimulations ?? evidenceSimulations,
    questionBank: overrides.evidenceQuestionBank ?? (async (query) => evidenceMetricSections.questionBank?.(query) ?? null),
    // A first-hand card's calculated claims are checked against their engine receipts here as in the app (the zone service reads them).
    receiptsFor: frontier ? (/** @type {any} */ card) => frontier.evidenceZones.receiptsFor(card) : null,
    limiter: (req) => rateLimiter.check(`evidence-public:${clientAddress(req, config)}`, { max: config.evidencePublicRatePerMinute, windowMs: 60_000, code: "evidence_public_rate_limited", label: "evidence page requests" }),
    report: (code) => process.stderr.write(`${code}\n`),
  });
  /**
   * A researcher's new project, as `POST /api/projects` makes it and as a new
   * GEO project makes its own: a name in any language and an id the
   * researcher never has to see (C4) — the id is a path segment under
   * projects/, so it stays ASCII and is derived; a caller that still sends one
   * keeps it. Counted against the account's project limit before the create.
   * @param {any} user @param {{ id?: unknown, name?: unknown }} body
   * @param {boolean} analysisOwned @param {"named" | "random" | undefined} reservation
   */
  async function createResearcherProject(user, body, analysisOwned = false, reservation = undefined) {
    const existing = (await store.listProjects(user)).filter((project) => !hiddenFor(user.id, project.id));
    if (body.id == null && body.name == null) throw new HttpError(400, "invalid_payload", "A project needs a name.");
    const takenIds = new Set(existing.map((project) => project.id));
    let id = body.id == null
      ? projectIdFromName(String(body.name), takenIds)
      : safeId(assertString(body.id, "id", { max: 64 }), "project id");
    // The ids the platform makes itself — the loop's, the knowledge base's, the frontier's and an
    // evaluation cell's — are internal by name for any owner, so they cannot be typed here. Not the
    // self-measurement shapes (`acceptance-*`, `audit-*`, `eval-method-*`): the paired evaluation makes
    // its own through this very route, and they are internal only for an operator (`isInternalProjectOf`);
    // for everyone else, the throwaway accounts of the acceptance drivers included, they are ordinary projects.
    if (isReservedProjectId(id) && !(analysisOwned && isDataAnalysisProject(id))) {
      throw new HttpError(409, "project_id_reserved", "This project id is reserved for the platform's own work.");
    }
    // 「循证进化」's own projects are named, not detected: the id is what puts
    // a project outside the account's project ceiling and the per-user runtime
    // limit, and what (flag on) gives its runtime the evaluation network and
    // ends it after each run. The server makes them itself (`store.projectFor`);
    // an operator may make an evaluation project here, as the standalone
    // paper-gold harness does before it registers a policy (operator-only).
    if (isEvolutionProject(id) && !config.operatorUsers.includes(user.id)) {
      throw new HttpError(409, "project_id_reserved", "This project id is reserved for the platform's own work.");
    }
    const name = projectDisplayName(body.name ?? id);
    // Counted before the create, and only for a project that is new: a
    // per-project storage quota and a per-user runtime limit bound nothing
    // on their own, because an account at the limit can make another
    // project and have another of each. Archived projects count: they
    // still hold their storage.
    // The data-analysis API's projects have a count of their own (`dataAnalysisMaxPerAccount`, in the service) and are outside this one.
    if (
      !(analysisOwned && isDataAnalysisProject(id)) &&
      config.maxProjectsPerUser > 0 &&
      existing.length >= config.maxProjectsPerUser &&
      (reservation || !takenIds.has(id))
    ) {
      throw new HttpError(
        409,
        "project_limit_reached",
        `This account already holds ${existing.length} projects, which is its limit: each has its own storage and research runtime. Export and delete one to make another.`,
      );
    }
    if (reservation) {
      const defaultProject = await store.defaultProject(user);
      const root = path.dirname(defaultProject.rootDir);
      let reserved = false;
      for (let attempt = 0; attempt < 16; attempt++) {
        id = reservation === "random" ? `p-${randomBytes(16).toString("hex")}` : projectIdFromName(name, takenIds);
        try { await fsp.mkdir(path.join(root, id), { mode: 0o700 }); }
        catch (error) {
          if (error?.code !== "EEXIST") throw error;
          takenIds.add(id);
          continue;
        }
        reserved = true;
        break;
      }
      if (!reserved) throw new HttpError(503, "geo_unavailable", "Unable to reserve a project path.");
      // An uncertain COMMIT can already own this directory. Record the path and leave it untouched.
      productDatabase?.afterRollback(() => securityAudit(config, "geo.project.create", "filesystem_reservation_retained", { userId: user.id, detail: id }));
    }
    const data = await store.createProject(user, id, name);
    const project = await store.requireProject(user, id);
    if (skillLibraryService && !existing.some(item => item.id === id)) {
      // Defaults snapshot only on actual creation. An optional method must never prevent ordinary research project creation.
      await skillLibraryService.initializeProject(user, project).catch(() => { process.stderr.write("new-project personal skill defaults snapshot failed\n"); });
    }
    if (!reservation) await audit({ config, user, project }, "project.create", "completed", { target: id });
    return data;
  }

  /**
   * A project's deletion whole: the runtime stopped, the memory, library and engine copies withdrawn, the rows and the directory gone. One
   * teardown for `DELETE /api/projects/:id` and for the data-analysis API's `DELETE /analyses/:id`, so neither can leave behind what the other
   * removes. The caller has checked who may ask; this checks that nothing is queued or running.
   * @param {any} user @param {any} project
   */
  async function deleteResearcherProject(user, project) {
    const projectId = project.id;
    if (await taskManager.hasActiveProject(project)) {
      throw new HttpError(409, "project_busy", "Project has queued or running tasks.");
    }
    // The researcher deleting their own project stops what was working in it: their stop.
    await runtimeManager.stop(project, { by: "user" });
    // Where the learning loop's lessons from this project go instead of
    // down with it (learningPreservation.mjs): the account's learning
    // project, made now if the account never learnt anything yet, and
    // the ledger the waiting lessons' runs are read from. Before the
    // transaction, because making a project is its own.
    const learningProject = learningService && productDatabase && !hiddenFor(project.userId, project.id)
      ? await ensureLearningProject(store, user) : null;
    const lessonRuns = learningProject ? await agentRuns.list(project).catch(() => []) : [];
    /** @type {{moved: number, preserved: string[]}} */
    let lessons = { moved: 0, preserved: [] };
    let methodsStopped = 0;
    // The conversations' own memory state goes with the project; the capsule index's copies are owed a withdrawal in the capsule's
    // own transaction below, and the index is never waited on (`memoryIndexWithdrawals.mjs`).
    await memoryHistory?.deleteProject(user.id, project.id);
    if (memorySettings.configured) await memorySettings.deleteProjectState(user.id, project.id);
    // The engine's own memories of this project and the sessions of its conversations (`NativeMemoryStore.deleteProject`).
    if (await nativeMemoryHeldBy(user.id)) await nativeMemory.deleteProject(user.id, project.id);
    void memoryIndexWorker?.drainWithdrawals();
    // What the project's documents and runs put in the account's own
    // capsule — 「来自资料」 above all — is account-level and outlived
    // every project deletion until 2026-09-24 (62 such memories were
    // cleared by hand on production the day before). Withdrawn inside
    // the deletion's own transaction, so the two commit together; the
    // update is also what tells the recall index (`derivedMemory.mjs`).
    if (productDatabase) await migrateProductStore(productDatabase);
    /** @type {string[]} */
    let geoScreenshots = [];
    /** @type {import("./vcrStoreBase.mjs").VcrArtifacts | null} */
    let vcrArtifacts = null;
    await invalidateRsiSource({ userId: user.id, projectId });
    const data = await store.deleteProject(user, projectId, {
      beforeDelete: async (client) => {
        await managedBrowser.closeProject(user.id, project.id);
        if (client && hostedExtensions && !await productDatabase.withTransactionClient(client, () => hostedExtensions.joinProject(user.id, project.id))) {
          throw new HttpError(409, "project_busy", "Extension execution is still stopping.");
        }
        if (client) { await documentExportService?.cancelProject(user.id, project.id, client); await resultReplays?.cancelProject(user.id, project.id, client); }
        if (client) await withdrawProjectDerivedMemory(client, user.id, project.id);
        // The project's id leaves every library entry's list, and an entry only this project's documents held goes with
        // them: a project made later under the same id inherits nothing.
        if (client) await libraryProjectDeleted(client, user.id, project.id);
        // A GEO project's rows go with it, whether or not the module is
        // on today (its money rows stay; geoStore.mjs).
        if (client) geoScreenshots = (await deleteGeoProjectRows(client, user.id, project.id)).screenshots;
        if (client) vcrArtifacts = (await deleteVcrProjectRows(client, user.id, project.id)).artifacts;
        // The learning jobs filed under it move to the learning project,
        // with what the waiting ones need to still be learnt (L-G1).
        if (client && learningProject) {
          lessons = await preserveProjectLessons({ client, userId: user.id, project, learningProject, runs: lessonRuns });
        }
        // A method is the account's, but one learnt only in this project is part of what the project held: it is
        // stopped with it (review M-10/M-11, 2026-10-10). A method that a lesson from another project also shaped
        // is not only this project's and stands. In the deletion's own transaction.
        if (client && learningService && !hiddenFor(user.id, project.id)) {
          methodsStopped = (await learningService.retireProjectMethods(user.id, project.id, { transactionClient: client })).retired.length;
        }
      },
    });
    // The project's directory of the library goes, and the other projects' directories follow the entries the deletion released.
    // After the commit: a failure here is the convergence pass's to repair, never a reason the project is still there.
    await libraryService?.dropProjectView(user.id, projectId)
      .then(() => libraryService?.syncCopies({ userId: user.id }))
      .catch((/** @type {any} */ error) => securityAudit(config, "library.sync", "failed", { code: error?.code ?? "library_sync_failed" }).catch(() => {}));
    // What the engine held of the project — its documents' copies, its wiki, its graph — is owed a removal (openVikingSourceSync.forgetProject).
    void sourceSync?.forgetProject(user.id, projectId);
    recordMethodsRetired("project_deleted", methodsStopped);
    // The audit line outlives the project. It used to be written into
    // the project's own `.openscience/audit.jsonl` a moment before that
    // directory was removed, so nobody could tell who deleted what, or
    // when (audit 2026-09-26, L-G11).
    await securityAudit(config, "project.delete", "completed", {
      userId: user.id,
      detail: `project=${project.id} learning_jobs_moved=${lessons.moved} lesson_inputs_kept=${lessons.preserved.length} methods_stopped=${methodsStopped}`,
    });
    // The screenshots only those rows referenced, once the deletion has committed.
    await removeGeoScreenshotFiles(config.dataDir, geoScreenshots, (code) => process.stderr.write(`geo screenshot cleanup: ${code}\n`));
    await removeVcrArtifacts({ dataPlaneDir: config.vcrDataPlaneDir, artifacts: vcrArtifacts, engineRemove: vcr?.removeEngineJob ?? null,
      report: (code) => process.stderr.write(`vcr deletion cleanup: ${code}\n`) });
    // One extracted package copy per generation lived on in the data volume after the project was gone; the rows are gone, so a
    // failure here is only reported and never undoes the deletion.
    await removeProjectGenerationFiles(config.dataDir, user.id, projectId)
      .catch((/** @type {any} */ error) => process.stderr.write(`project generation cleanup: ${error?.code ?? "failed"}\n`));
    taskManager.purgeProject(project);
    return data;
  }
  // 「循证 GEO」 (geoService.mjs): composed only when switched on and a
  // product database exists; otherwise its routes answer 404 `geo_not_enabled`,
  // its tools are not offered and nothing of it runs. The other packages attach
  // here: `geo.worker` (the leased loops, started and stopped with the rest),
  // `geo.orchestrator` (「让 AI 做」), `geo.market` (budget, orders, top-ups)
  // and `geo.exporter` (导出). Each is null until its package composes it, and
  // each route or loop that needs one reads it at the moment it is needed.
  /** @type {{ store: GeoStore, service: GeoService, social: ReturnType<typeof createSocialCrawlClient>, worker: any, orchestrator: any,
   *   market: any, exporter: any, renameProject: (userId: string, projectId: string, name: string) => Promise<unknown>,
   *   articleGate: (project: any, ref: { runId: string | null, deliverableId: string | null, path: string, contentSha256?: string | null }) => Promise<string>,
   *   articleExists: (project: any, articlePath: string) => Promise<boolean>,
   *   articleRunId: (project: any, deliverableId: string) => Promise<string | null>,
   *   gradedSha256: (project: any, ref: { runId: string | null, deliverableId: string | null, path: string }) => Promise<string | null>,
   *   cards: GeoCards, members: GeoMembers, probeRequests: GeoProbeRequests, refreshCards: (geoProject: any, controlProject: any) => ReturnType<GeoCards["refresh"]>, measureState?: any, questionBank?: ReturnType<typeof createGeoQuestionBank>,
   *   valueUpkeep?: ReturnType<typeof createGeoValueUpkeep>, signals?: GeoSignals, signalDiscovery?: GeoSignalDiscovery, signalResults?: GeoSignalResults,
   *   importDelivery: ReturnType<typeof createGeoDeliveryImport> } | null} */
  let geo = null;
  /** @type {GeoArticleResults | null} */
  let geoArticleResults = null;
  /** @type {GeoPlanContext | null} */ let geoPlanContexts = null;
  const geoPlanRevisionInputs = new WeakMap();
  const geoPlanOwnWork = new WeakMap();
  if (config.geoEnabled && productDatabase) {
    const geoStore = new GeoStore({ database: productDatabase, entityVocabulary });
    const social = createSocialCrawlClient({ baseUrl: config.geoSocialUrl, timeoutMs: config.geoSocialTimeoutMs,
      apiKeyFile: config.geoSocialApiKeyFile, allowPlaintext: config.geoSocialAllowPlaintext,
      jobs: createSocialJobLedger({ store: geoStore }),
      fetchImpl: overrides.geoSocialFetch ?? globalThis.fetch });
    // The project's product zone and its cards (geoCards.mjs): the evidence zones the frontier composes, or one of its own where
    // the frontier is off — the zone service needs nothing of the feed.
    // The project's members, and the people a card discloses (the owner and the editors write it, the medical reviewers review it).
    const geoMembers = new GeoMembers({ store: geoStore });
    const geoCards = new GeoCards({
      store: geoStore, database: productDatabase, report: (code) => process.stderr.write(`geo cards: ${code}\n`),
      people: async (project) => geoMembers.peopleOf(project, { ownerName: (await store.userById(project.userId))?.name ?? null }),
      zones: frontier?.evidenceZones ?? new EvidenceZoneService({ database: productDatabase, entityKeysFor: entityVocabulary.entityKeysFor, platformPublisherUserId: PLATFORM_PUBLISHER_USER_ID }),
      ownerName: async (userId) => (await store.userById(userId))?.name ?? null,
    });
    /** A claim's preserved source file from its project's workspace. @param {any} controlProject */
    const geoSourceReader = (controlProject) => async (/** @type {{ artifactPath: string | null }} */ claim) =>
      (claim.artifactPath ? geoSourceReaderOf(controlProject)(claim.artifactPath) : null);
    geo = {
      store: geoStore,
      service: new GeoService({ store: geoStore, config, social, cards: geoCards, documents: productDocuments, metricName: (id) => geoMetricDefinition(id)?.name ?? null }),
      social,
      worker: null,
      orchestrator: null,
      market: null,
      exporter: null,
      cards: geoCards,
      members: geoMembers,
      // The tasks the probe host accepted for a runtime, so an ask that outlives the tool's deadline is read later by its id.
      probeRequests: new GeoProbeRequests(productDatabase, { keepHours: config.geoProbeResultKeepHours }),
      refreshCards: (geoProject, controlProject) => geoCards.refresh(geoProject, { readSource: geoSourceReader(controlProject) }),
      importDelivery: createGeoDeliveryImport({ store: geoStore,
        beforeImport: async (project, run) => {
          if (!resultProvenance || internalFor(project.userId, project.id)) return;
          await resultCaptureQueue.drain();
          await captureFinishedRun({ results: resultProvenance, project, run, readReceipt: readDeliveryReceipt });
        },
        afterImport: async (project, run) => { await geoArticleResults?.complete(project, run); await geoPlanContexts?.complete(project, run); },
        planningContext: (project, run) => geoPlanContexts?.forRun(project, run),
        readRunFile: async (project, run, relative) => {
          const pinned = await pinGeoRunOutputs({ results: resultProvenance, project, run, context: null, paths: [relative] });
          return pinned.readFile(project, run, relative);
        },
        capabilityOutputs: async (id) => ((await agentRegistry)?.get?.(id)?.outputs ?? []).map(output => output.path),
        report: (code) => process.stderr.write(`geo import: ${code}\n`),
        // An attempt that lost a write is on the audit record as well as stderr, and in the metrics (`open_science_geo_run_import_total`).
        audit: (event, status, details) => securityAudit(config, event, status, details),
        refreshCards: (geoProject, controlProject) => geo?.refreshCards(geoProject, controlProject) ?? Promise.resolve(null),
        checkReferences: (geoProject, article, text) => geoCards.checkArticle(geoProject, article, text),
        articleGate: (project, ref) => geo?.articleGate(project, ref) ?? Promise.resolve("unverified"),
        articleRunId: (project, deliverableId) => geo?.articleRunId(project, deliverableId) ?? Promise.resolve(null) }),
      // A project made before its brand was known is named by the brand once
      // the run writes it; a name the researcher chose is left alone.
      renameProject: async (userId, projectId, name) => {
        const owner = await store.userById(userId);
        if (!owner) return;
        const current = (await store.listProjects(owner)).find((project) => project.id === projectId);
        if (isGeoPlaceholderName(current?.name)) await store.renameProject(owner, projectId, [...name].slice(0, 40).join(""));
      },
      // An article's gate is the run ledger's verdict on the deliverable it
      // was written in — the newest run of the project holding that
      // deliverable (or the run named) — never the run's own claim. A pass
      // counts for the article only when the receipt graded the bytes the run
      // declares for it (`geoArticleGateBound`, M-10).
      articleGate: async (project, { runId, deliverableId, path: articlePath, contentSha256 = null }) => {
        const id = deliverableId ?? deliverableIdOfPath(articlePath);
        const run = id ? await geoDeliverableRun(project, id, runId) : null;
        const gate = run ? geoArticleGateOf(run, id) : "unverified";
        return gate === "passed" ? geoArticleGateBound(gate, { contentSha256, gradedSha256: await geoGradedSha(project, run, id, articlePath) }) : gate;
      },
      articleExists: async (project, articlePath) => {
        const controlProject = await sourceProject({ userId: project.userId, projectId: project.projectId });
        try {
          const file = await openScopedFileNoFollow(controlProject.workspaceDir, resolveScopedPath(controlProject.workspaceDir, articlePath));
          try {
            return file.stat.isFile() && file.stat.size > 0;
          } finally { await file.handle.close(); }
        } catch (error) {
          if (["ENOENT", "ENOTDIR"].includes(String(/** @type {any} */ (error)?.code))) return false;
          throw error;
        }
      },
      articleRunId: async (project, deliverableId) => (await geoDeliverableRun(project, deliverableId, null))?.id ?? null,
      // The sha256 the delivery gate graded an article's file at (its run's receipt), or null where the receipt cannot say: what a send is held to (M-10).
      gradedSha256: async (project, { runId, deliverableId, path: articlePath }) => {
        const id = deliverableId ?? deliverableIdOfPath(articlePath);
        const run = id && articlePath ? await geoDeliverableRun(project, id, runId) : null;
        return run ? geoGradedSha(project, run, id, articlePath) : null;
      },
    };
  }
  // 「虚拟临床研究」: one call, seven packages (vcrComposition.mjs). Null when the
  // module is off or this deployment has no product database — the schema is
  // the module, and a half-running module is worse than an absent one.
  const vcr = composeVcr({
    config, productDatabase, projectStore: store,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    report: (code) => process.stderr.write(`vcr: ${code}\n`),
    fetchImpl: overrides.vcrFetch ?? globalThis.fetch,
    // A researcher's own EviMed evidence key, where the deployment holds none:
    // the ChiCTR listing is theirs to enable (2026-10-04).
    connectorCredentials,
    // A record document to text and a figure to curve points run in the runtime
    // controller's disposable container, like a document export does.
    intakeController,
    // A scan or a picture of a record is read by the document reader — DeepSeek's OCR since 2026-12-12, the in-house parser
    // before it — under the source's cloud permission (owner decisions 2026-11-04 and 2026-12-12); the plane's own conversion
    // handles a document with a text layer.
    documentParser,
    entityVocabulary,
    sourceChanges,
    // The batch reading of patient records calls the model through the same usage ledger every control-plane call goes through (purpose vcr).
    usageLedger,
    // What a table's codes mean is kept in the project's dataset-semantics record (built below, hence a function); off, the codes stay unread.
    dataSemantics: () => dataSemantics,
    // The web reader is built further down; a ChiCTR record's page (its eligibility text, vcrRegistryPages) is read through it, with every check it makes.
    webReader: { read: (/** @type {string} */ url, /** @type {any} */ options) => webReader.read(url, options) },
    officialZoneForKeys: productDatabase ? createOfficialZoneLookup({ database: productDatabase }) : null,
    // The learning package's prediction registry (flywheel F25) is given here when it exists; without one the filing route is absent.
    // The prediction registry is composed with the evolution module, after this: the filing route asks for it when a prediction is filed.
    // Given only where its two switches say it will exist, so that off the filing route stays absent as the module rules.
    predictionRegistry: overrides.vcrPredictionRegistry ?? (config.predictionRegistryEnabled && productDatabase ? { register: async (/** @type {Record<string, any>} */ prediction) => {
      if (!predictionRegistry) throw Object.assign(new Error("The prediction registry is not enabled."), { status: 404, code: "prediction_registry_disabled" });
      return predictionRegistry.register(prediction);
    } } : null),
  });
  if (vcr && sourceService) {
    vcr.service.attach({ modelSources: createVcrModelSources({ sources: sourceService }) });
    vcr.evidence.attachSources(createVcrEvidenceSources({ sources: sourceService }));
  }
  vcrSimulations.current = vcr?.simulations ?? null;
  // Rows made while the vocabulary could not tag (the frontier off, the glossary not yet seeded) are tagged once it
  // can: a bounded pass per module after each glossary load, each row through its own owner (entityVocabulary.mjs).
  if (geo) entityVocabulary.registerBackfill("geo", ({ limit }) => geo.store.backfillEntityKeys({ limit }));
  if (vcr) entityVocabulary.registerBackfill("vcr", ({ limit }) => vcr.store.backfillEntityKeys({ limit }));
  // Processing a projection does not authorize copying it into account-wide
  // methods, memory capsules or the shared evaluation corpus.
  const vcrPrivacyStore = overrides.vcrPrivacyStore ?? vcr?.store ?? (productDatabase ? new VcrStore({database:productDatabase}) : null);
  const { canReuseRun, canReuseRuns } = createClinicalReuse({ store: vcrPrivacyStore });

  /**
   * The newest run of a GEO project's control-plane project that holds the
   * deliverable (or the run named, when it does).
   * @param {any} project @param {string} deliverableId @param {string | null} runId
   */
  async function geoDeliverableRun(project, deliverableId, runId) {
    const owner = agentRuns ? await store.userById(project.userId) : null;
    if (!owner) return null;
    const runs = (await agentRuns.list(await store.requireProject(owner, project.projectId)))
      .filter((run) => (!runId || run.id === runId) && (run.deliverables ?? []).some((/** @type {any} */ item) => item?.id === deliverableId))
      .sort((left, right) => String(right.startedAt ?? "").localeCompare(String(left.startedAt ?? "")));
    return runs[0] ?? null;
  }
  /**
   * The sha256 a run's delivery receipt graded the file at `articlePath` at, in its entry for `deliverableId`: the bytes the gate judged,
   * as it recorded them. Null when the receipt cannot be read or names no such file.
   * @param {any} project @param {any} run @param {string} deliverableId @param {string} articlePath
   */
  async function geoGradedSha(project, run, deliverableId, articlePath) {
    const owner = await store.userById(project.userId);
    if (!owner) return null;
    const receipt = await readDeliveryReceipt(await store.requireProject(owner, project.projectId), run).catch(() => null);
    const wanted = articlePath.startsWith(`${deliverableDir(deliverableId)}/`) ? articlePath : `${deliverableDir(deliverableId)}/${articlePath}`;
    const entry = receipt?.entries?.find((/** @type {any} */ item) => item?.deliverableId === deliverableId);
    return entry?.files?.find((/** @type {any} */ file) => file?.path === wanted)?.sha256 ?? null;
  }
  const geoRoutes = createGeoRoutes({
    store, service: geo?.service ?? null, config, maxJsonBytes: config.maxJsonBytes,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    onPublicationConfirmed: async (user, geoId, receipt) => {
      if (!learningEvidence || !resultProvenance || !geoNativeAuthority) return;
      const { project } = await geoNativeAuthority.identity(user, geoId, { ability: "read" });
      if (project.userId !== user.id) return;
      const { version } = await resultProvenance.raw(user.id, project.id, receipt.resultVersionId);
      if (version.digest === receipt.digest) await learningEvidence.noteResultUse(project, { actorId: user.id,
        source: "share", version });
    },
    projects: {
      create: (user, name, options) => createResearcherProject(user, { name }, false, options?.reservation),
      // Create the real primary only when the person explicitly opens it.
      bindSession: async () => ({ sessionId: null, bound: false }),
      // The project's own conversation: the native authority's primary (`geoNativeAuthority.primary`), the one a GEO frame is issued
      // for. A project whose conversation was recorded on it before that pointer existed (`conversation_session_id`, 2026-10-24) keeps
      // that one while `researchSessions.get` still finds it; one the person deleted gives way to the oldest one no programme step
      // opened (`personalConversationSessionId`). The owner's read adopts it as the primary when the running kernel still lists it,
      // under the same lock as an open (`GeoNativeAuthority.readPrimary`), so the next explicit open lands in it instead of beginning
      // another; a member reads only what is already the primary. Null when there is none: the page's open settles it.
      conversationSessionId: async (user, geoId) => geoNativeAuthority ? geoNativeAuthority.readPrimary(user, geoId) : null,
      // The strip's stop of one programme run (the same stop the run's own page has): the kernel first, then the ledger. Only a run of this project.
      stopProgrammeRun: async (ownerId, projectId, runId) => {
        const owner = await store.userById(ownerId);
        if (!owner) return { root: "not-running" };
        const project = await store.requireProject(owner, projectId);
        const run = (await agentRuns.list(project)).find((item) => item.id === runId);
        if (!run || run.status !== "running") return { root: "not-running" };
        return { root: (await stopRunForUser(project, run)).root };
      },
      listConversations: async (user, geoId, options) => geoNativeAuthority.listConversations(user, geoId, options),
      openConversation: async (user, geoId, target) => geoNativeAuthority.descriptor(user, geoId, target),
      readPublicationVersion: async (user, geoId, kind, recordId, versionId, digest, revision) => {
        if (!geoNativeAuthority || !geoArticleResults) throw new HttpError(404, "geo_not_enabled", "The GEO article is unavailable.");
        return geoArticleResults.readPublicationVersion(user, geoId, kind, recordId, versionId, digest, revision, geoNativeAuthority);
      },
      readArticleVersion: async (user, geoId, articleId, versionId, digest) => {
        if (!geoNativeAuthority || !geoArticleResults) throw new HttpError(404, "geo_not_enabled", "The GEO article is unavailable.");
        return geoArticleResults.readArticleVersion(user, geoId, articleId, versionId, digest, geoNativeAuthority);
      },
      stageArticleRevision: async (user, geoId, articleId, input) => {
        if (!geoNativeAuthority || !geoArticleResults) throw new HttpError(404, "geo_not_enabled", "The GEO conversation is unavailable.");
        return geoArticleResults.stageSelected(user, geoId, articleId, input, geoNativeAuthority);
      },
      conversationRead: async (user, geoId, sessionId, action, body = undefined) => {
        const resolved = await geoNativeAuthority.resolve(user, { kind: "geo", geoProjectId: geoId, sessionId }, { ability: action === "start" || body ? "run" : "read" });
        const project = resolved.project;
        if (action === "start") {
          await runtimeManager.ensureContextPolicyGeneration(project);
          await runtimeManager.start(project, { opening: true });
          await runtimeManager.assertContextPolicyGeneration(project);
          await authorizeOwnedNativeSession(await store.userById(project.userId), project, sessionId);
          return runtimeManager.status(project);
        }
        if (action === "stop") {
          // Ability `run` (a body): the run must be one of this conversation's, and it is stopped the way its own cancel stops it.
          const runId = body?.runId;
          if (typeof runId !== "string" || !/^[A-Za-z0-9_-]{1,160}$/.test(runId)) throw new HttpError(400, "invalid_payload", "The run is invalid.");
          const run = (await agentRuns.list(project)).find(item => item.id === runId && item.sessionId === sessionId);
          if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
          if (run.status !== "running") return { run, cancellation: { root: "not-running", children: [] } };
          const children = agentRuns.knownChildSessions(run).map(childSessionId => ({ childSessionId, stop: "with-root" }));
          const { root, canceled } = await stopRunForUser(project, run);
          return { run: canceled, cancellation: { root, children } };
        }
        if (action === "status") return runtimeManager.status(project);
        if (action === "capability") { const binding = await researchSessions.get(project, sessionId); return { capabilityId: binding?.mode === "specialist" ? binding.agentId : null }; }
        if (action === "reply-checks") return { checks: await review?.service.replyChecksForSession({ userId: project.userId, projectId: project.id }, sessionId) ?? [] };
        if (action === "sources" || action === "source-scope") {
          const knowledge = await sharedKnowledgeContext?.forProject(project);
          if (!knowledge) throw new HttpError(503, "product_state_unavailable", "The project sources are unavailable.");
          // A shared project's sources are its context's; a GEO project its owner works in alone reads its knowledge base as
          // any conversation of theirs does — its own documents and what is shared with it.
          const shared = knowledge.kind === "geo-project";
          const readable = async candidate => {
            if (shared) return knowledge.acceptSource(candidate);
            const source = await sourceService.get(project.userId, candidate.id).catch(() => null);
            return Boolean(source && source.deletedAt == null && await sourceService.appliesTo(project.userId, source, project.id));
          };
          if (action === "sources") {
            const items = []; let cursor = null;
            do {
              const page = await sourceService.list(project.userId, { projectId: project.id, state: "ready", limit: 100, cursor });
              for (const item of page.items) if (!shared || await knowledge.acceptSource(item)) items.push({ id: item.id, title: sourceDisplayOf(item).title });
              cursor = page.nextCursor;
            } while (cursor);
            return { items };
          }
          if (body) {
            if (!Array.isArray(body.sourceIds) || body.sourceIds.length > 50 || !body.sourceIds.every(id => /^src_[a-f0-9]{32}$/.test(id))
              || (body.sourceScopeMode !== undefined && body.sourceScopeMode !== "project" && body.sourceScopeMode !== "selected")) throw new HttpError(400, "invalid_payload", "The source selection is invalid.");
            // `selected` with no document is "no document", as on the personal route; only `project` (or no mode and no id) lifts it.
            const ids = requestedSourceScope(body.sourceIds, body.sourceScopeMode);
            for (const id of ids ?? []) if (!await readable({ id })) throw new HttpError(404, "source_not_found", "Source not found.");
            // The exact module identity is rechecked immediately before the existing session writer.
            await geoNativeAuthority.resolve(user, { kind: "geo", geoProjectId: geoId, sessionId });
            await researchSessions.setSourceScope(project, sessionId, ids, ids === null ? "project" : "selected");
          }
          const sourceScope = shared ? await knowledge.sourceScope(sessionId) : (await researchSessions.get(project, sessionId))?.sourceScope ?? null;
          return { sourceScope, sourceScopeMode: sourceScope == null ? "project" : "selected", originReference: null };
        }
        const runs = (await agentRuns.list(project)).filter(run => run.sessionId === sessionId);
        if (action === "history") return preservedConversationHistory(project, sessionId, runs);
        return runs;
      },
      // What the programme did in the background, newest first: a read-only record, never a destination.
      programmeRuns: async (userId, projectId) => {
        const owner = await store.userById(userId);
        return owner ? programmeRunsOf(await store.requireProject(owner, projectId)) : [];
      },
      // A rename is the project owner's: an editor of the GEO project asks, and the name is written as its owner.
      rename: async (ownerId, projectId, name) => {
        const owner = await store.userById(ownerId);
        if (!owner) throw new HttpError(404, "geo_project_not_found", "GEO project not found.");
        await store.renameProject(owner, projectId, name);
      },
    },
    get orchestrator() { return geo?.orchestrator ?? null; },
    get market() { return geo?.market ?? null; },
    get signals() { return geo?.signals ?? null; },
    get signalResults() { return geo?.signalResults ?? null; },
    get selectedExporter() { return documentExportService; },
    get exporter() { return geo?.exporter ?? null; },
    get members() { return geo?.members ?? null; },
    // The cards of the project's product zone: read as the project, written as its owner (the zone is the owner's).
    get cards() {
      const parts = geo;
      if (!parts) return null;
      /** @type {any} */
      const hooks = {
        list: (/** @type {any} */ project) => parts.cards.list(project),
        // An article's text: a card-layer article as the card renders now, a stored one as its file reads. Null when it cannot be read.
        articleText: async (/** @type {any} */ project, /** @type {string} */ articleId) => {
          const article = await parts.store.getArticle(project.id, articleId);
          if (!article) throw new HttpError(404, "geo_article_not_found", "Article not found.");
          let text = null;
          if (article.cardId) text = (await parts.cards.cardLayerText(project, article))?.markdown ?? null;
          else if (article.path) {
            const owner = await store.userById(project.userId);
            const control = owner ? await store.requireProject(owner, project.projectId) : null;
            if (control && article.currentResultVersionId && geoArticleResults) text = (await geoArticleResults.readVersion(control, article.currentResultVersionId)).text;
            else if (control) text = await geoSourceReaderOf(control)(article.path);
          }
          if (text == null) throw new HttpError(404, "geo_article_text_unavailable", "The article's text is not available.");
          return { article, text };
        },
        // An article's references against the cards, and the references a card's change log says moved since.
        articleReferences: async (/** @type {any} */ project, /** @type {string} */ articleId) => {
          const { article, text } = await hooks.articleText(project, articleId);
          const checked = await parts.cards.checkText(project, { text, layer: String(article.layer ?? "") });
          const stale = await parts.cards.staleReferences(project, [{ id: article.id, claimRefs: checked.references }]);
          return { articleId: article.id, status: checked.status, ...checked.graph, staleReferences: stale.get(article.id) ?? [] };
        },
        // The article as it leaves the platform for a channel of its author's: references off, the author named, the relation to the
        // product said, and the label that an AI drafted it (a doctor signs their own).
        articlePublishable: async (/** @type {any} */ project, /** @type {string} */ articleId) => {
          const { article, text } = await hooks.articleText(project, articleId);
          const producer = geoCardProducer(project.producer, project.product);
          const doctor = project.producer?.kind === "doctor" && project.producer?.name ? geoDisclosurePerson({ ...project.producer, name: String(project.producer.name) }) : null;
          return { articleId: article.id, layer: article.layer, aiGenerated: true, markdown: geoPublishableText({ text, producer, person: doctor, aiGenerated: true }) };
        },
        refresh: async (/** @type {any} */ _user, /** @type {any} */ project) => {
          const owner = await store.userById(project.userId);
          if (!owner) throw new HttpError(404, "geo_project_not_found", "GEO project not found.");
          return parts.refreshCards(project, await store.requireProject(owner, project.projectId));
        },
      };
      return hooks;
    },
  });
  const documentController = overrides.documentExportController ?? new RuntimeControllerClient(config);
  const vcrDocumentAdapter = vcr ? createVcrDocumentAdapter({ vcr, store }) : null;
  const documentExportService = productDocuments && productJobs ? new DocumentExportService({
    config, documents: productDocuments, jobs: productJobs, controller: documentController,
    resolveSource: async (user, request) => {
      if (request.source?.studyId) {
        if (!vcrDocumentAdapter) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
        return vcrDocumentAdapter.resolve(user, request);
      }
      const project = await store.requireProject(user, request.projectId);
      const source = request.source ?? {};
      // A result version converted from its own preserved bytes, so a Word or PDF of a revision's successor is the
      // successor's, and one of the original is the original's, whatever the workspace holds now.
      if (source.versionId !== undefined) {
        if (!resultProvenance || Object.keys(source).some(key => key !== "versionId") || typeof source.versionId !== "string") {
          throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
        }
        const { version, bytes } = await resultProvenance.raw(user.id, project.id, source.versionId);
        return { project, reference: { versionId: version.versionId, digest: version.digest },
          ...await freezeResultVersionDocument(project, version, bytes, {
            // A figure the document embeds goes into the conversion only when it is exactly a version the same run captured.
            preserved: async asset => (version.producer.runId || version.producer.sessionId)
              ? (await resultProvenance.query(user.id, project.id, { path: asset.path, digest: asset.sha256,
                producer: version.producer.runId ? { runId: version.producer.runId } : { sessionId: version.producer.sessionId } }, { limit: 1 })).items.length > 0
              : false }) };
      }
      return { project, reference: { artifactId: source.artifactId, root: source.root ?? "workspace", workspace: project.activeWorkspace ?? "" },
        ...await freezeArtifactDocument(project, source) };
    },
    authorize: async (user, payload, ability = "read") => {
      if (payload.source.kind === "geo-selected-analysis") {
        if (!geo) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
        const project = await geo.service.requireProject(user, payload.source.geoId, ability === "read" ? "read" : "run");
        if (project.projectId !== payload.projectId || project.userId !== payload.ownerId) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
      } else if (payload.source.studyId) {
        if (!vcrDocumentAdapter) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
        const { project } = await vcrDocumentAdapter.authorize(user, payload.source);
        if (project.id !== payload.projectId || project.userId !== payload.ownerId) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
      } else {
        if (user.id !== payload.ownerId) throw new HttpError(404, "document_export_unavailable", "The document is unavailable.");
        await store.requireProject(user, payload.projectId);
      }
    },
  }) : null;
  const documentExportWorker = documentExportService ? new DocumentExportWorker({ service: documentExportService, jobs: productJobs,
    controller: documentController, admission: client => heavyWorkAdmission(client, "render"),
    report: code => process.stderr.write(`document export: ${code}\n`) }) : null;
  const documentExportRoutes = createDocumentExportRoutes({ store, service: documentExportService });
  // What a project's datasets mean: one ledger document per dataset, read and written by the two data capabilities
  // through their tool's gateway and shown beside the dataset on the files page. No patient row is ever in it.
  const dataSemantics = productDocuments && config.dataSemanticsEnabled ? new DataSemanticsService({ evolutionSignals, documents: productDocuments }) : null;
  const dataSemanticsRoutes = createDataSemanticsRoutes({ store, service: dataSemantics, maxJsonBytes: config.maxJsonBytes });
  const resultProvenance = productDocuments && config.resultsEnabled ? new ResultProvenanceService({
    documents: productDocuments, config, maxSnapshotBytes: config.resultSnapshotMaxBytes,
    resolveCaptureContext: async (project, input) => {
      if (!input.relativePath.startsWith("artifacts/result-revisions/") || !input.producer?.runId || !agentRuns) return null;
      const run = (await agentRuns.list(project)).find(row => row.id === input.producer.runId);
      return resultRevisions.captureContext(project, input, run);
    },
    // The researcher's act a captured successor answers, recorded with the immutable pair it produced (resultCorrection.mjs).
    afterCorrection: event => resultCorrections?.capture(event),
    authorizeProject: async (userId, projectId) => {
      const user = await store.userById(userId);
      if (!user) throw new HttpError(403, "result_project_forbidden", "The result project is unavailable.");
      return store.requireProject(user, projectId);
    },
    authorizeReference: async (_userId, project, reference) => {
      if (reference.versionId) {
        const row = await productDocuments.get(project.userId, "result-version", reference.versionId);
        if (!row) return { ...reference, path: null, availability: "deleted" };
        if (row.projectId !== project.id || row.payload.recordType !== "result-version" || row.payload.digest !== reference.digest) return null;
        return { ...reference, path: row.payload.path, availability: "captured" };
      }
      if (reference.kind === "source" && reference.id.startsWith("src_")) {
        const row = await productDocuments.get(project.userId, "source", reference.id);
        if (!row) return { ...reference, path: null, availability: "deleted" };
        if (row.projectId !== project.id) return null;
        return { ...reference, path: null, availability: "reference" };
      }
      return { ...reference, path: null, availability: "reference" };
    },
  }) : null;
  const resultRevisions = resultProvenance ? new ResultRevisionService({ results: resultProvenance,
    documents: productDocuments, config, mirror: (project, full, bytes) => runtimeManager.mirrorWorkspaceUpload(project, full, bytes) }) : null;
  if (geo && resultProvenance && resultRevisions) geoArticleResults = new GeoArticleResults({ store: geo.store, service: geo.service,
    results: resultProvenance, revisions: resultRevisions, documents: productDocuments, cards: geo.cards, parser: documentParser,
    report: code => process.stderr.write(`geo article results: ${code}\n`) });
  if (productDocuments && sharedContextPolicies) geoNativeAuthority = new GeoNativeAuthority({ store: geo?.store ?? new GeoStore({database:productDatabase}), accounts: store, service: geo?.service ?? null, documents: productDocuments,
      results: null, runs: async project => { const owner = await store.userById(project.userId); return owner ? agentRuns.list(await store.requireProject(owner, project.projectId)) : []; },
      createSession: (project, options = {}) => runtimeManager.createRuntimeSession(project, { opening: true, ...options }),
      adoptSession: (/** @type {any} */ identity) => existingGeoConversation(identity),
      // A read never starts a runtime: a session is listed only by the runtime already running, and any failure reads as "not now".
      sessionListed: async (project, sessionId) => authorizeOwnedNativeSession(await store.userById(project.userId), project, sessionId).then(() => true, () => false),
      ensureSession: async (project, sessionId) => {
        await runtimeManager.ensureContextPolicyGeneration(project);
        await runtimeManager.start(project, { opening: true });
        await runtimeManager.assertContextPolicyGeneration(project);
        await authorizeOwnedNativeSession(await store.userById(project.userId), project, sessionId);
      } });
  if (geo && productDocuments) {
    geoPlanContexts = new GeoPlanContext({ documents: productDocuments, store: geo.store, service: geo.service,
      authorizeSession: async (user, project, sessionId) => {
        await geoNativeAuthority.resolve(user, { kind: "geo", geoProjectId: project.id, sessionId });
      },
      runs: async project => { const control = await store.requireProject(await store.userById(project.userId), project.projectId); return control ? agentRuns.list(control) : []; },
      articleResults: geoArticleResults,
      consumedContexts: (...args) => geoNativeInputs?.consumedContexts(...args) ?? [] });
    geo.service.planContexts = geoPlanContexts;
    geo.signals = new GeoSignals({ documents: productDocuments, store: geo.store, service: geo.service,
      runs: project => geoPlanContexts.runs(project),
      resultForRun: async (project, run) => {
        const control = await store.requireProject(await store.userById(project.userId), project.projectId);
        const artifacts = [];
        let cursor = null;
        if (resultProvenance) do {
          const page = await resultProvenance.list(project.userId, { projectId: project.projectId, runId: run.id, limit: 100, cursor });
          artifacts.push(...page.items.filter(result => result.producer?.runId === run.id && result.producer?.sessionId === run.sessionId)
            .map(result => ({ id: result.versionId, path: result.path, runId: run.id, sessionId: run.sessionId })));
          cursor = page.nextCursor;
        } while (cursor);
        const history = await preservedConversationHistory(control, run.sessionId, [run], undefined, { runId: run.id });
        const answer = { available: history.messages.some(message => message.role === "assistant" && message.text.trim()), partial: history.partial };
        const professional = ["geo-insight", "geo-strategy", "geo-content", "geo-proposal"].includes(run.effectiveAgentId ?? run.agentId);
        return { present: artifacts.length > 0 || !professional && answer.available, artifacts, answer };
      } });
    geo.service.signals = geo.signals;
    const signalControlProject = async project => {
      const owner = await store.userById(project.userId);
      if (!owner) throw new HttpError(404, "geo_project_not_found", "The GEO project owner is unavailable.");
      return store.requireProject(owner, project.projectId);
    };
    if (resultProvenance) geo.signalResults = new GeoSignalResults({ signals: geo.signals, contexts: geoPlanContexts, results: resultProvenance,
      programmeRuns: async project => programmeRunsOf(await signalControlProject(project)), controlProject: signalControlProject });
    if (geo.signalResults && resultProvenance) {
      const reviews = new GeoSourceReviews({ bridge: geo.signalResults, results: resultProvenance, store: geo.store });
      geo.signals.sourceReviewForRun = (project, signal, run, targets) => reviews.forRun(project, signal, run, targets);
    }
    geoNativeSelections = new GeoNativeSelections({ contexts: geoPlanContexts, revisions: resultRevisions, articles: geoArticleResults,
      authorizeRequest: async (user, project, request) => {
        const policy = await sharedContextPolicies.forProject(project);
        const resolved = await geoNativeAuthority.resolve(user, { kind: "geo", geoProjectId: policy.geoProjectId, sessionId: request.sessionId });
        if (resolved.project.userId !== project.userId || resolved.project.id !== project.id) throw new HttpError(403, "geo_member_forbidden", "The conversation project changed.");
        return resolved;
      } });
    geoNativeInputs = new GeoNativeInputs({ database: productDatabase, documents: productDocuments, authority: geoNativeAuthority,
      policies: sharedContextPolicies, contexts: geoPlanContexts, revisions: resultRevisions,
      previewSelections: (...args) => geoNativeSelections.preview(...args),
      resolveLaunchedContext: ({ project }) => runtimeManager.launchedContextReceipt(project),
      proveSession: async ({ project, receipt, transcript, turn }) => {
        const policy = await sharedContextPolicies.forProject(project);
        const launched = await runtimeManager.historicalContextReceipt(project, receipt.runtime.launchedContextRef);
        const identity = await geoNativeAuthority.retainedIdentity(project, policy);
        await geoNativeAuthority.proveSession(identity, receipt.rootSessionId);
        if (!launched || transcript.sessionId !== receipt.rootSessionId || !Number.isSafeInteger(turn.startSeq)
          || !turn.inputs.some(input => input.sourceRequestId === receipt.native.requestId && input.turnStartSeq === turn.startSeq)
          || launched.generation !== receipt.runtime.generation || launched.digest !== receipt.runtime.launchedContextDigest
          || canonicalJson(launched.policy) !== canonicalJson(contextPolicyIdentity(policy))) return null;
        return { namespaceId: policy.namespace.id, rootSessionId: receipt.rootSessionId, generation: launched.generation,
          launchedContextRef: launched.referenceId, launchedContextDigest: launched.digest };
      } });
    geo.service.signalInputs = new GeoSignalInputs({ contexts: geoPlanContexts, service: geo.service, store: geo.store, articles: geoArticleResults });
  }
  const resultEngine = overrides.resultReplayEngine ?? new ResultEngineRouter({ python: new ResultReplayClient({ config }),
    vcr: resultProvenance && vcr?.engine ? new ResultVcrReplay({ engine: vcr.engine, config,
      authorizeProject: (userId, projectId) => resultProvenance.scope(userId, projectId) }) : null });
  const resultReplays = resultProvenance && productJobs ? new ResultReplayService({ results: resultProvenance,
    documents: productDocuments, jobs: productJobs, engine: resultEngine, config,
    // What a recalculation found, carried to the learned methods the original's run read (methodFeedback.mjs, N14).
    compared: async input => { await methodFeedback?.fromReplay(input); } }) : null;
  if (resultProvenance && resultReplays) resultProvenance.deriveEligibility = (userId, version) => resultReplays.eligibility(userId, version);
  const resultReplayWorker = resultReplays ? new ResultReplayWorker({ service: resultReplays, jobs: productJobs,
    engine: resultEngine, config, admission: client => heavyWorkAdmission(client, "replay"),
    report: code => process.stderr.write(`result replay: ${code}\n`) }) : null;
  const resultReplayRoutes = createResultReplayRoutes({ store, service: resultReplays });
  // What a changed source reaches besides result versions: the memories that name it and the learned methods linked to the
  // results that rest on it, each labelled (N15).
  const knowledgeChange = new KnowledgeChangeService({ methods: learningService, sourceChanges,
    // The memory files that name a source: labelled by the overlay's worker, found by the store the memory page uses.
    native: config.memoryEngineEnabled ? { labelSource: (userId, source, state) => nativeMemoryWorker.labelSource(userId, source, state),
      dependentsOfSource: (userId, source) => nativeMemory.dependentsOfSource(userId, source) } : null,
    // The knowledge pages that quote a changed source; composed later, read at the moment a change is reconciled.
    // Labelling reads and writes the ledger's mirror only, so it works with compiling off and with the engine down.
    pages: { get enabled() { return Boolean(knowledgePages); },
      sourceIdsByDoi: (userId, projectId, doi) => knowledgePages ? knowledgePages.sourceIdsByDoi(userId, projectId, doi) : [],
      noteSourcesChanged: (userId, projectId, changes) => knowledgePages ? knowledgePages.noteSourcesChanged(userId, projectId, changes) : { pages: 0 },
      pagesQuoting: (userId, projectId, sourceId) => knowledgePages ? knowledgePages.pagesQuoting(userId, projectId, sourceId) : [] },
    report: code => { void securityAudit(config, "knowledge.change", "failed", { code }).catch(() => {}); } });
  const resultImpacts = resultProvenance ? new ResultImpactService({ documents: productDocuments, results: resultProvenance,
    notifications: notificationService, knowledge: knowledgeChange, sourceChanges,
    report: code => { void securityAudit(config, "result.impact", "failed", { code }).catch(() => {}); } }) : null;
  // Keeping the evidence cards current and answering a reader's challenge (evidenceCurrency.mjs, evidenceChallenges.mjs; flywheel F13, F14). Composed with
  // the frontier and switched by OPEN_SCIENCE_EVIDENCE_UPKEEP_ENABLED; off, the routes answer 404 and the worker's `evidence-upkeep` loop does not exist. The
  // frontier worker ticks the loops (no new scheduler), and what a changed source reaches besides cards — the result impact path and the memory labels — is driven
  // from the same feed, which nothing polled until now.
  /** @type {{ changeLog: ReturnType<typeof createEvidenceChangeLog>, upkeep: ReturnType<typeof createEvidenceUpkeep>, challenges: ReturnType<typeof createEvidenceChallenges>, figures: ReturnType<typeof createEvidenceFigures> } | null} */
  let evidenceUpkeep = null;
  if (frontier && config.evidenceUpkeepEnabled && productDatabase) {
    const zones = frontier.evidenceZones;
    const changeLog = createEvidenceChangeLog({ database: productDatabase });
    const upkeep = createEvidenceUpkeep({
      database: productDatabase, changeLog, sourceChanges, notifications: notificationService, resultImpacts, knowledgeChange,
      levers: { batch: config.evidenceUpkeepBatch, intervalHours: config.evidenceUpkeepIntervalHours, challengesPerDay: config.evidenceChallengesPerDay },
      isOperator: (/** @type {string} */ userId) => config.operatorUsers.includes(userId),
      report: (code) => process.stderr.write(`${code}\n`),
    });
    const judge = createChallengeJudge({ config, usageLedger, fetchImpl: overrides.frontierModelFetch ?? globalThis.fetch, callModel: callModelForControlPlane,
      parseJson: parseModelJson, billing: () => ensureEvidenceProject(store) });
    const challenges = createEvidenceChallenges({ database: productDatabase, service: zones, changeLog, notifications: notificationService, judge, budget: evidenceBudget,
      levers: { challengesPerDay: config.evidenceChallengesPerDay }, report: (code) => process.stderr.write(`${code}\n`),
      // A calculated claim is checked against its receipt: the reader the composition gives the zone service below (read when a challenge is, not now).
      receiptsFor: (card) => zones.receiptsFor(card) });
    zones.onCardSaved = async (event) => { await upkeep.onCardRevision(event); await challenges.onCardRevision(event); };
    frontier.worker.upkeep = createEvidenceUpkeepLoop({ upkeep, challenges, report: (code) => process.stderr.write(`${code}\n`) });
    evidenceUpkeep = { changeLog, upkeep, challenges, figures: createEvidenceFigures({ database: productDatabase }) };
    frontier.evidenceUpkeep = evidenceUpkeep;
  }
  const evidenceUpkeepRoutes = createEvidenceUpkeepRoutes({ store, service: frontier?.evidenceZones ?? null, frontier: frontier?.service ?? null, config,
    challenges: evidenceUpkeep?.challenges ?? null, upkeep: evidenceUpkeep?.upkeep ?? null, changeLog: evidenceUpkeep?.changeLog ?? null, maxJsonBytes: config.maxJsonBytes });
  // The engine receipts a first-hand card's calculated claims are read back from (evidenceCalculationReceipts.mjs): the platform's own
  // internal evidence project and never another account's, and the evolution ledger's recalculation receipts. Reading is lazy, so
  // the ledger composed further down is found when a card is read; without a product database a recalculation receipt reads as unavailable.
  if (frontier && resultProvenance) {
    frontier.evidenceZones.calculationReceipts = createCalculationReceiptReader({
      results: resultProvenance, scopes: [{ userId: PLATFORM_PUBLISHER_USER_ID, projectId: EVIDENCE_PROJECT_ID }],
      evolution: { get: (/** @type {string} */ id) => (evolutionLedger ? evolutionLedger.get(id) : Promise.resolve(null)) },
    });
  }
  // The numerical chain: which calculation a printed number came from, and the platform writing a report's numbers itself.
  const resultLineage = resultProvenance ? new ResultLineageService({ results: resultProvenance, replays: resultReplays, config,
    mirror: (project, full, bytes) => runtimeManager.mirrorWorkspaceUpload(project, full, bytes),
    transformationsFor: dataSemantics ? (project, digests) => dataSemantics.transformationsByCode(project.userId, project.id, digests) : null,
    runtimeImageId: async () => (await runtimeManager.inspectRuntimeImage().catch(() => null))?.imageId ?? null }) : null;
  if (resultRevisions) resultRevisions.lineage = resultLineage;
  // What a correction made through the anchored revision was and left: the feedback event of each (original, successor)
  // pair, the settled record of what the run recomputed, and the lesson it is evidence for.
  const resultCorrections = resultProvenance && productDocuments ? new ResultCorrectionService({ results: resultProvenance,
    documents: productDocuments, feedback: feedbackEvents,
    runs: { list: project => agentRuns.list(project) },
    learning: () => (learningWorker ? learningTriggers : null),
    onRevisionSettled: (project, run) => learningEvidence?.considerRedo(project, run) ?? Promise.resolve(),
    // And the correction itself, carried to the learned methods the corrected result's run read (N14).
    methods: () => methodFeedback,
    report: code => { void securityAudit(config, "result.correction", "failed", { code }).catch(() => {}); } }) : null;
  // What later became of a result — a trusted recalculation reproduced it or did not, the researcher corrected it, the
  // engine's own diagnostics flagged the data — joined by identifiers to the methods the producing run read, on the
  // scientific axis of each method's record. Where the loop is on; the researcher's own 「停止学习」 and a capsule trial apply.
  const methodFeedback = learningService && config.learningEnabled ? new MethodFeedbackService({
    learning: learningService, runs: { list: project => agentRuns.list(project) },
    admitPublishedRun: async (project, run) => Boolean(learningTriggers) && !run.automated
      && !internalFor(project.userId, project.id) && await learningTriggers.refusalFor(project, run) === null,
    enabled: async (project, run) => {
      const state = await memoryPausedFor(memorySettings, project.userId, project.id, run.sessionId).catch(() => ({ learning: false, trial: false }));
      return !state.learning && !state.trial;
    },
    report: code => { void securityAudit(config, "method.feedback", "failed", { code }).catch(() => {}); } }) : null;
  const resultRoutes = createResultProvenanceRoutes({ store, service: resultProvenance, lineage: resultLineage, corrections: resultCorrections });
  // The selected research package: the result, its recorded dependencies, and the replays and corrections read beside them.
  const resultExporter = resultProvenance ? new ResultExportService({ results: resultProvenance, replays: resultReplays, corrections: resultCorrections,
    maxBytes: config.resultExportMaxBytes, maxFiles: config.resultExportMaxFiles }) : null;
  const resultReuseRoutes = createResultReuseRoutes({ store, exporter: resultExporter, revisions: resultRevisions,
    onExported: async (user, projectId, versionId, version) => {
      if (learningEvidence && version.versionId === versionId) await learningEvidence.noteResultUse(
        await store.requireProject(user, projectId), { actorId: user.id, source: "export", version });
    } });
  const resultImpactRoutes = createResultImpactRoutes({ store, service: resultImpacts });
  const resultCapture = resultProvenance ? createResultProducerCapture({ service: resultProvenance,
    runtimeWorkspaceRoot: project => runtimeManager.runtimeWorkspaceRoot(project),
    onFailure: failure => { void securityAudit(config, "result.capture", "failed", failure).catch(() => {}); } }) : null;
  // Keep native call/result order while hydrating the pump's project stub.
  // Capture failures are observations; they never remove a usable delivery.
  const resultCaptureQueue = createResultCaptureQueue({ capture: resultCapture,
    resolveProject: project => resultProvenance.scope(project.userId, project.id),
    onFailure: failure => securityAudit(config, "result.capture", "failed", failure) });
  const observeResult = (project, runId, observed) => resultCaptureQueue.observe(project, runId, observed);
  /**
   * A study's project and the study with it, in the one transaction a project's deletion already is (a failed 「新建研究」 and the
   * draft sweep both end here).
   * @param {any} user @param {string} projectId
   */
  const removeStudyProject = (user, projectId) => store.deleteProject(user, projectId, {
    beforeDelete: async (client) => { await invalidateRsiSource({ userId: user.id, projectId }); await managedBrowser.closeProject(user.id, projectId); if (client) { await documentExportService?.cancelProject(user.id, projectId, client); await resultReplays?.cancelProject(user.id, projectId, client); await deleteVcrProjectRows(client, user.id, projectId); } },
  });
  /**
   * A conversation for a study, made the way every conversation is: the kernel mints the session (`POST /api/runtime/sessions`,
   * `createRuntimeSession`), so the id is one the kernel knows — it opens with its history, and is listed with the project's own —
   * and, when the module's first capability is installed, it is bound in the project: the binding is what puts the module's chip on the
   * composer and what makes the router honour the choice. An id made up here, which the kernel has never seen, opened as an empty
   * conversation of its own that nothing listed (B §2.2b). A runtime that cannot be opened now (no room, a held project, a quota)
   * leaves the study without one — `sessionId: null` — and the owner's next read of the study tries again.
   * @param {any} project @param {string | null | undefined} capabilityId
   * @returns {Promise<{ sessionId: string | null, bound: boolean }>}
   */
  async function mintStudyConversation(project, capabilityId = VCR_STEP_CAPABILITIES.definition) {
    /** @type {string | null} */
    let sessionId = null;
    try { sessionId = (await runtimeManager.createRuntimeSession(project)).id || null; } catch { /* made on the owner's next read */ }
    if (!sessionId) return { sessionId: null, bound: false };
    const agent = (await agentRegistry)?.get?.(capabilityId ?? VCR_STEP_CAPABILITIES.definition) ?? null;
    if (!agent) return { sessionId, bound: false };
    await researchSessions.put(project, sessionId, { mode: "specialist", agentId: agent.id, agentVersion: agent.version });
    return { sessionId, bound: true };
  }
  /**
   * A project's programme runs, newest first, as the AI-run record lists them: what each was (its capability and route reason), the
   * session it ran in, its state and when it began. A module's programme steps run in the module's own project, each in a session of its
   * own, and no conversation list draws them (`runRoleOf`); the record is where they are read, and a session here is never a place to go.
   * @param {any} project @param {{ except?: string | null, includeAutomated?: boolean }} [options] `except`: the person's own conversation;
   *   `includeAutomated`: a scheduled task's executions in the project count as background work too
   * @returns {Promise<Array<{ sessionId: string, runId: string, capabilityId: string | null, reason: string | null, status: string, startedAt: string | null }>>}
   */
  async function programmeRunsOf(project, { except = null, includeAutomated = false } = {}) {
    return (await agentRuns.list(project))
      .filter((run) => (runRoleOf(run) === "programme" || (includeAutomated && run.automated === true)) && run.sessionId && run.sessionId !== except)
      .sort((a, b) => String(b.startedAt ?? b.createdAt ?? "").localeCompare(String(a.startedAt ?? a.createdAt ?? "")))
      .map((run) => ({ sessionId: run.sessionId, runId: run.id, capabilityId: run.effectiveAgentId ?? null, reason: run.effectiveRouteReason ?? null,
        status: run.status, startedAt: run.startedAt ?? run.createdAt ?? null }));
  }
  /**
   * The conversation a person has in a GEO project made before its own conversation was recorded on it: the oldest session that no
   * programme run opened (`oldestPersonalConversation`). "The newest session of the project" was where the header's 「对话」 landed
   * after any step — in the step's own session, which the person can neither take part in nor leave — and then after any other
   * conversation of the project was touched. Null when the project has none of the person's own.
   * @param {any} project
   * @returns {Promise<string | null>}
   */
  /**
   * The conversation a GEO project already has, for one whose primary conversation was never registered (made before GEO
   * conversations were delegated, 2026-10-25): its recorded conversation while that still exists, else the oldest of the person's.
   * Registered as the primary on the owner's read (`conversationSessionId`) and the owner's first open (`GeoNativeAuthority.descriptor`)
   * once the kernel is seen to have it, so the project keeps opening the conversation it was worked in instead of a new, empty one.
   * A failed read is not an absence: the pointer is written once, and falling through to the oldest conversation on a transient error
   * would make that one the project's for good.
   * @param {{ geo: any, project: any }} identity
   */
  async function existingGeoConversation(identity) {
    const recorded = typeof identity.geo?.conversationSessionId === "string" && identity.geo.conversationSessionId ? identity.geo.conversationSessionId : null;
    const binding = recorded ? await researchSessions.get(identity.project, recorded).catch((/** @type {any} */ error) => {
      if (error?.code === "invalid_id") return null;
      throw error;
    }) : null;
    if (binding) return recorded;
    return personalConversationSessionId(identity.project);
  }
  async function personalConversationSessionId(project) {
    const [sessions, runs] = await Promise.all([researchSessions.list(project), agentRuns.list(project)]);
    const programme = new Set(runs.filter((run) => run.automated === true || runRoleOf(run) === "programme").map((run) => run.sessionId));
    return oldestPersonalConversation(sessions, programme);
  }
  /**
   * The study's own conversation (R3, 2026-10-14): the one recorded when it was made; for a study made before that, the oldest
   * conversation of its project that no programme run opened — the programme's runs are where "the oldest session" used to land —
   * and, for the owner, one made on the spot when the project has none. Recorded once it is found, so it stays that one.
   * @param {any} study @param {{ create: boolean }} options
   * @returns {Promise<{ sessionId: string | null, exists: boolean } | null>}
   */
  async function resolveStudyConversation(study, { create }) {
    const owner = await store.userById(String(study.userId));
    if (!owner) return null;
    const project = await store.requireProject(owner, study.projectId);
    if (study.scope === 'conversation') {
      const sessionId = study.conversationSessionId;
      return { sessionId, exists: Boolean(sessionId && await researchSessions.get(project, sessionId)) };
    }
    const recorded = typeof study.conversationSessionId === "string" && study.conversationSessionId ? study.conversationSessionId : null;
    if (recorded) {
      if (await researchSessions.get(project, recorded).catch(() => null)) return { sessionId: recorded, exists: true };
      // Recorded and not bound (a project whose session rows were cleaned): the same id is bound again, for the owner.
      if (!create) return { sessionId: recorded, exists: false };
      const agent = (await agentRegistry)?.get?.(VCR_STEP_CAPABILITIES.definition) ?? null;
      if (!agent) return { sessionId: recorded, exists: false };
      await researchSessions.put(project, recorded, { mode: "specialist", agentId: agent.id, agentVersion: agent.version });
      return { sessionId: recorded, exists: true };
    }
    const [sessions, runs] = await Promise.all([researchSessions.list(project), agentRuns.list(project)]);
    const programme = new Set(runs.filter((run) => run.automated === true || runRoleOf(run) === "programme").map((run) => run.sessionId));
    const oldest = [...sessions].filter((entry) => !programme.has(entry.sessionId))
      .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))[0] ?? null;
    if (oldest) {
      if (create) await vcr.store.setConversationSession(study.id, oldest.sessionId);
      return { sessionId: oldest.sessionId, exists: true };
    }
    if (!create) return { sessionId: null, exists: false };
    const minted = await mintStudyConversation(project);
    if (!minted.sessionId) return { sessionId: null, exists: false };
    await vcr.store.setConversationSession(study.id, minted.sessionId);
    // Two readers racing: the first write stands, and both answer with it.
    const winner = (await vcr.store.studyById(study.id))?.conversationSessionId ?? minted.sessionId;
    return { sessionId: winner, exists: winner === minted.sessionId ? minted.bound : true };
  }
  /**
   * The id of the study's own conversation when a step may be a turn of it: the conversation that exists in the kernel (made now for the
   * owner when the study has none), or null — the step then runs in a session of its own.
   * A conversation with something waiting in it is not taken: the kernel hands an input somebody queued to the next turn to start, so a
   * step sent in behind it would run under the question's turn (found live), and the step runs in a session of its own instead.
   * @param {any} project @param {string} studyId @returns {Promise<string | null>}
   */
  async function vcrStudyConversationId(project, studyId) {
    if (!vcr?.store) return null;
    try {
      const study = await vcr.store.studyById(studyId);
      if (!study) return null;
      const found = await resolveStudyConversation(study, { create: true });
      if (found?.exists !== true || !found.sessionId) return null;
      const inbox = await runtimeManager.sessionInbox(project, found.sessionId);
      return inbox && inbox.running === false && inbox.queued === 0 ? found.sessionId : null;
    } catch {
      // isolated: the step runs in its own session, as it did before the conversation was asked
      return null;
    }
  }
  const startVcrStudy = createVcrStudyStart({
    conversations: study => resolveStudyConversation(study, { create: true }),
    runs: { list: project => agentRuns.list(project), existingDispatch: (project, run) => agentRuns.existingDispatch(project, run) },
    projectFor: async study => store.requireProject(await store.userById(study.userId), study.projectId),
    inbox: (project, sessionId) => runtimeManager.sessionInbox(project, sessionId),
    orchestrator: () => vcr.orchestrator,
    save: async (user, study, input) => {
      await vcr.store.updateStudy(study.id, { question: input.brief, ...(input.name ? { name: input.name } : {}) }, String(user.id));
      if (input.name && input.name !== study.name) {
        const owner = await store.userById(study.userId);
        const project = await store.requireProject(owner, study.projectId);
        if (project.name === study.name) await store.renameProject(owner, project.id, [...input.name].slice(0, 40).join(""));
      }
    },
    dispatch: (user, project, sessionId, dispatchId, text, options) => dispatchChannelRun(user, project, sessionId, dispatchId, text, options),
  });
  const vcrRoutes = createVcrRoutes({
    // The platform's store answers the session and the CSRF check; every
    // question about a study goes to the module's own (review CS-1).
    store, vcrStore: vcr?.store ?? null, service: vcr?.service ?? null, config, maxJsonBytes: config.maxJsonBytes,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    startStudy: overrides.vcrStartStudy ?? ((user, study, input) => startVcrStudy(user, study, input)),
    projects: {
      create: (user, name) => createResearcherProject(user, { name }),
      // A study whose row (or first conversation) could not be made takes the
      // project the same request made with it, and the study row if one got as
      // far as existing, in the one transaction a project deletion is.
      remove: (user, projectId) => removeStudyProject(user, projectId),
      // The project carries the study's name, so a rename of the study is the project's too (the sidebar lists projects). A project
      // the researcher renamed on its own is left alone: only a name equal to the study's previous one follows it.
      rename: async (ownerId, projectId, name, previousName) => {
        // The project is the owner's, whoever renamed the study.
        const owner = await store.userById(ownerId);
        if (!owner) return;
        const current = (await store.listProjects(owner)).find((project) => project.id === projectId);
        if (current && current.name === previousName) await store.renameProject(owner, projectId, [...String(name)].slice(0, 40).join(""));
      },
      // What the programme did in the background: the project's programme runs, each with the conversation it ran in — a read-only
      // record, never a destination (the study's own conversation is not among them).
      backgroundRuns: async (userId, projectId, conversationSessionId) => {
        const owner = await store.userById(userId);
        return owner ? programmeRunsOf(await store.requireProject(owner, projectId), { except: conversationSessionId, includeAutomated: true }) : [];
      },
      // The study's first conversation, bound to a 虚拟临床研究 capability before
      // the study has a step to run: the binding is what puts the module's
      // chip on the composer and what makes the router honour the choice.
      bindSession: async (user, projectId, capabilityId) => {
        const project = await store.requireProject(user, projectId);
        return mintStudyConversation(project, capabilityId);
      },
      // Stops the run a study's step is in (the same stop the run's own page has): the kernel first, then the ledger.
      cancelRun: async (userId, projectId, runId) => {
        const owner = await store.userById(userId);
        if (!owner) return { root: "not-running" };
        const project = await store.requireProject(owner, projectId);
        const run = (await agentRuns.list(project)).find((item) => item.id === runId);
        if (!run || run.status !== "running") return { root: "not-running" };
        return { root: (await stopRunForUser(project, run)).root };
      },
    },
    get orchestrator() { return vcr?.orchestrator ?? null; },
    get jobs() { return vcr?.jobs ?? null; },
    get exporter() { return vcr?.exporter ?? null; },
    get publications() { return vcr?.publications ?? null; },
    get predictions() { return vcr?.predictions ?? null; },
    // The generated records as a file (`vcrRecords.mjs`).
    get records() { return vcr?.records ?? null; },
    get members() { return vcr?.members ?? null; },
    // A person's re-judgment and countersignature of a matching assessment.
    get assessments() { return vcr?.matching ?? null; },
  });
  let consolidationScheduleTimer = null;
  let consolidationScheduleRun = null;
  let capsuleCleanupTimer = null;
  let capsuleCleanupRun = null;
  /** When the snapshot files nothing can serve were last looked for (review C-10): at start and then hourly, on the cleanup's own timer. */
  let capsuleSnapshotSweepAt = 0;
  const retryCapsuleCleanup = () => {
    if (!capsuleTransferService) return Promise.resolve();
    if (capsuleCleanupRun) return capsuleCleanupRun;
    capsuleCleanupRun = maintenanceMutation(async () => {
      const result = await capsuleTransferService.recoverPendingDeletions();
      if (Date.now() - capsuleSnapshotSweepAt >= 3_600_000) {
        capsuleSnapshotSweepAt = Date.now();
        // Best effort: a sweep that cannot run is counted and tried again next hour, and never costs the cleanup its result.
        await capsuleTransferService.sweepSnapshots().catch((error) => securityAudit(config, "capsule.snapshots.sweep", "failed", { code: typeof error?.code === "string" ? error.code : "capsule_sweep_failed" }));
      }
      return result;
    })
      .then(async result => {
        if (result.pending) await securityAudit(config, "capsule.cleanup", "pending", { code: result.causes[0] ?? null, detail: `completed=${result.completed} pending=${result.pending} rolledBack=${result.rolledBack}` });
      })
      .catch((error) => {
        if (error?.code !== "maintenance_active") console.error("Capsule cleanup retry failed; protected pending state was retained.");
      })
      .finally(() => { capsuleCleanupRun = null; });
    return capsuleCleanupRun;
  };
  const researchSessions = new ResearchSessionStore(agentRegistry, { stateStore: store });
  // 「转为深度研究」: a quick answer handed to a new research conversation.
  const researchHandoffRoutes = createResearchHandoffRoutes({ config, store, researchSessions, agentRegistry, context, audit });
  const oidcService = new OidcService(config, store);
  const evimedAuth = new EvimedAuthService(config, store, { fetchImpl: overrides.evimedIntrospectFetch });
  const evimedAccount = new EvimedAccountService(config, evimedAuth, { fetchImpl: overrides.evimedAccountFetch });
  const evimedSearch = new EvimedSearchService(config, store, { fetchImpl: overrides.evimedSearchFetch,
    addLibraryNote: knowledgeEntries && libraryService ? async ({ user, title, body, stableKey }) => {
      const project = await ensureLibraryProject(store, user);
      const registered = await knowledgeEntries.addNote({ user, project, title, body, stableKey });
      // This click is an explicit retention request, including for a previously unshared snapshot.
      await libraryService.addCurrent(user.id, registered.source.id, { personal: true });
      return { source: projectSourceManifestRecord(registered.source), reused: registered.duplicate === true, changed: registered.duplicate !== true };
    } : null });
  const evimedSearchRoutes = createEvimedSearchRoutes({ store, service: evimedSearch, maxJsonBytes: config.maxJsonBytes,
    audit: (action, status, details) => securityAudit(config, action, status, details) });
  const evimedEvidenceZone = new EvimedEvidenceZoneService(evimedSearch);
  const evimedEvidenceZoneRoutes = createEvimedEvidenceZoneRoutes({ store, service: evimedEvidenceZone, maxJsonBytes: config.maxJsonBytes,
    audit: (action, status, details) => securityAudit(config, action, status, details) });
  const evimedEvidenceCards = new EvimedEvidenceCardsService(evimedSearch);
  const evimedEvidenceCardsRoutes = createEvimedEvidenceCardsRoutes({ store, service: evimedEvidenceCards, maxJsonBytes: config.maxJsonBytes,
    audit: (action, status, details) => securityAudit(config, action, status, details) });
  const evimedMembership = new EvimedMembershipService(evimedSearch);
  const evimedMembershipRoutes = createEvimedMembershipRoutes({ store, service: evimedMembership, maxJsonBytes: config.maxJsonBytes,
    audit: (action, status, details) => securityAudit(config, action, status, details) });
  const evidenceZoneLinks = productDocuments && evidenceZoneReads ? new EvidenceZoneLinks({ documents: productDocuments, zones: evidenceZoneReads, external: evimedEvidenceZone }) : null;
  const evidenceZoneLinkRoutes = createEvidenceZoneLinkRoutes({ store,
    service: evidenceZoneLinks,
    allows: user => Boolean(frontier?.service.allows(user)), maxJsonBytes: config.maxJsonBytes });
  const evidenceZoneCreationRoutes = createEvidenceZoneCreationRoutes({ store,
    service: productDocuments && zoneWrites && evidenceZoneReads && evidenceZoneLinks
      ? new EvidenceZoneCreation({
        documents: productDocuments,
        writes: zoneWrites,
        reads: evidenceZoneReads,
        external: evimedEvidenceZone,
        links: evidenceZoneLinks,
        syncStore: frontier?.zoneSyncStore ?? null,
        dedup: evidenceZoneDedup,
      }) : null,
    allows: user => Boolean(frontier?.service.allows(user)), maxJsonBytes: config.maxJsonBytes });
  const evimedAuthRoutes = createEvimedAuthRoutes({
    store,
    service: evimedAuth,
    accountService: evimedAccount,
    maxJsonBytes: config.maxJsonBytes,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    onSignIn: (userId) => warmAfterSignIn(userId),
  });
  const authSessionRoutes = createAuthSessionRoutes({ store, cookieName: config.sessionCookieName,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    onCurrentRevoked: userId => managedBrowser.closeOwner(userId).catch(async () => {
      await securityAudit(config, "browser.cleanup", "pending", { userId });
    }),
  });
  // The external agent-memory API (`/api/agent-memory/v1`): reads and acts on an account's memory through the store the memory page
  // uses, and stages an episode as a pending candidate that the owner confirms (`agentMemoryRoutes.mjs`).
  const memoryBilling = createMemoryBilling({ config, ledger: usageLedger, store, wallet: () => credits?.service });
  nativeMemory.agentBilling = memoryBilling;
  const agentMemoryRoutes = createAgentMemoryRoutes({
    resolveAgentKey,
    meter: memoryBilling,
    workEvidence: () => learningEvidence?.judge?.available && feedbackEvents ? { judge: learningEvidence.judge, feedback: feedbackEvents } : null,
    shareServices: capsuleTransferService ? { service: capsuleService, sharing: capsuleSharing, transfers: capsuleTransferService, links: capsuleShareLinks } : null,
    openingContext: { resident: residentProfiles, opening: input => /** @type {any} */ (memoryGatewayHandler).opening(input), get sourceDeletion() { return sourceDeletion; } },
    admission: { admit: input => memoryAdmission.admit(input) },
    config, apiKeys: agentApiKeys, store, memorySettings, capsules: capsuleService,
    historySearch: input => recallHistoryForAgent({ config, history: memoryHistory, admission: memoryAdmission, sourceDeletion }, input),
    // The account's memory, read and acted on through the store the memory page uses (`agentMemoryRoutes.mjs`).
    nativeMemory: config.memoryEngineEnabled ? nativeMemory : null,
    // The methods recall returns: the account's own learned library.
    learning: learningService,
    // The dashboard: forgetting one person, and the audit line each act leaves.
    deleteSubject: (ownerId, subjectAccountId) => deleteAgentSubjects(ownerId, subjectAccountId),
    // Prescription edits counted into habits, worded once through the model
    // gateway and written to the same method ledger the learning loop uses.
    observations: productDatabase && learningService ? new AgentObservations({
      database: productDatabase, learning: learningService, memorySettings,
      writer: new HabitWriter(config, { usageLedger, fetchImpl: overrides.habitWriterFetch ?? globalThis.fetch }),
    }) : null,
    audit: (event, status, details) => securityAudit(config, event, status, details),
  });
  const specialistClassifier = new SpecialistClassifier(config, {
    judgeService,
    fetchImpl: overrides.specialistClassifierFetch ?? globalThis.fetch,
    usageLedger,
  });
  // Which run an interactive runtime's model request belongs to (E §9.4).
  //
  // By conversation, when the request says which one it is: the kernel stamps
  // its session id on every model call, and the run ledger knows which run each
  // conversation — and each of its subagents — belongs to. Without it, the old
  // rule: the run in this project, when exactly one is running. That rule is
  // why two conversations in the default project both read 「约 ¥0.00」 on
  // 2026-09-20; the catch-all project makes concurrency the normal case.
  //
  // The running list is remembered for a few seconds because the gateway asks
  // on every model call, and forgotten the moment any run of the project
  // changes state. The session is resolved per request against that list, so a
  // conversation never inherits another's cached answer.
  /** @type {Map<string, { at: number, running: { id: string, sessionId: string }[] }>} */
  const runAttribution = new Map();
  const attributeRun = async ({ userId, projectId, sessionId = null }) => {
    const key = `${userId}\0${projectId}`;
    const known = runAttribution.get(key);
    let running = known && Date.now() - known.at < 3_000 ? known.running : null;
    if (!running) {
      const user = await store.userById(userId);
      if (!user) return null;
      running = await agentRuns.activeRuns(await store.requireProject(user, projectId));
      runAttribution.set(key, { at: Date.now(), running });
      if (runAttribution.size > 5_000) runAttribution.delete(runAttribution.keys().next().value);
    }
    // Scoped to this project's own running runs, because the session id is a
    // hint from inside the container.
    return agentRuns.runIdForSession(sessionId, running) ?? (running.length === 1 ? running[0].id : null);
  };
  // The model calls a native conversation made before its run was known
  // (`lateUsageAttribution.mjs`): named for the run when it is adopted and again
  // when it ends.
  const attributeLateCalls = createLateUsageAttribution({ usageLedger, get agentRuns() { return agentRuns; } });
  // Run outcomes for /api/ops/metrics (plan §3.8): counted in memory as each
  // run ends, never read back from a project's run ledger, which can be wiped.
  const runMetrics = new RunMetrics();
  const observeRunMetrics = async (project, run) => {
    try {
      const registry = await agentRegistry;
      // Settled spend at the moment the run ended, under both of its ids: a
      // bounded runtime's calls carry its dispatch id, everything else the run's.
      const spent = usageLedger
        ? await usageLedger.summaryRuns(project.userId, runUsageKeys(run))
        : null;
      const read = await readRunStateProjection(project, project.workspaceDir, run);
      const evidence = read.state === "read" ? read.projection?.evidence?.byStatus ?? {} : {};
      runMetrics.observe({
        capability: runCapabilityLabel(run.effectiveAgentId, (id) => Boolean(registry?.get?.(id))),
        status: run.status,
        errorCode: run.errorCode ?? null,
        durationMs: run.durationMs ?? null,
        costCny: spent ? [...spent.values()].reduce((sum, row) => sum + row.costCny, 0) : null,
        claims: run.claimSummary ?? null,
        // `ready` and `verified` are the evidence records with a preserved,
        // readable artifact; a `queued` or `stale` one is a lead never read.
        sources: { resolved: Number(evidence.ready ?? 0) + Number(evidence.verified ?? 0) },
      });
    } catch {
      // Counted, not thrown: a metric must never hold up a run that has ended.
      runMetrics.failed();
    }
  };
  // Truthful capability availability (availabilityModule.mjs): what this deployment can say it has really run, as a
  // label and never a gate. Registered here; hooked in four places below (the run-finish hook, the route chain, the
  // recurring-work start and the operators' metrics).
  const availability = createAvailability({
    config, authStore: store, registry: agentRegistry, database: productDatabase, jobs: productJobs, documents: productDocuments,
    agentRuns: () => agentRuns, usageLedger, connectorCredentials, extensionService, skillSupply,
    vcrEngine: () => vcr?.engineProbe?.snapshot() ?? null,
    mutation: maintenanceMutation,
    canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
    fetchImpl: overrides.availabilityFetch ?? globalThis.fetch,
    report: (code) => process.stderr.write(`availability: ${code}\n`),
  });
  // What a runtime's model request is for in the usage ledger (X1): the
  // kernel's, unless its run is source understanding. A bounded runtime's
  // token names its dispatch id, an interactive one's attribution the run id,
  // so either matches. A run's capability never changes, so the answer is kept
  // for the process's life; a run not found yet is asked about again.
  /** @type {Map<string, string>} */
  const runPurposes = new Map();
  const runPurpose = async ({ userId, projectId, runId }) => {
    if (!runId) return "kernel";
    const key = `${userId}\u0000${projectId}\u0000${runId}`;
    const known = runPurposes.get(key);
    if (known) return known;
    const user = await store.userById(userId);
    if (!user) return "kernel";
    const run = (await agentRuns.list(await store.requireProject(user, projectId)))
      .find((item) => runUsageKeys(item).includes(runId));
    if (!run) return "kernel";
    const purpose = usagePurposeOfRun(run);
    runPurposes.set(key, purpose);
    if (runPurposes.size > 5_000) runPurposes.delete(runPurposes.keys().next().value);
    return purpose;
  };
  // One fan-out per live run. The browser subscribes here, never to a kernel.
  const runEvents = new RunEventHub();
  // The kernel's own live stream, decoded onto the same fan-out. The flag is
  // what the pump was given when a second kernel without a downlink could be
  // selected; there is one kernel now and it always publishes one.
  /** @type {NativeInputRoute | null} */
  let nativeInputRoute = null;
  const runtimeEventPump = new RuntimeEventPump({
    runEvents,
    isDshKernel: true,
    maxListBytes: config.maxJsonBytes,
    reconnectMaxDelayMs: config.runtimeDownlinkReconnectMaxMs, restartBaseMs: config.runtimeEventPumpRestartBaseMs,
    restartMaxMs: config.runtimeEventPumpRestartMaxMs, callTimeoutMs: config.runtimeCallTimeoutMs,
    // Sessions the runtime's own browser application creates. `agentRuns` is
    // assigned just below, so this reads it at call time rather than closing
    // over the binding before it exists.
    //
    // The pump holds only `{ userId, id }`; the ledger and the research-session
    // store both read from a project's directories, so they need the full
    // record. Handing them the pump's stub made both lookups fail quietly, and
    // a check that cannot see the research session adopts every session the
    // control plane is in the middle of starting.
    adoptSession: async (project, sessionId, summary = null) => {
      const user = await store.userById(project.userId);
      if (!user) return null;
      const full = await store.requireProject(user, project.id);
      // Routed on what the person actually asked, exactly as a dispatch is.
      // Adoption used to file the run with no agent at all, which meant no
      // deliverable contract and so nothing for the delivery gate to check --
      // work that ran outside the evidence rules and was only labelled as such.
      // Each committed user turn carries its own input and request identity;
      // an existing conversation is not a permanent ownership exemption.
      const transcript = await runtimeManager.sessionTranscript(full, sessionId, { wake: false });
      // A fork names its source as its parent and is no subagent: the
      // kernel's own parentage, which is what makes this a branch (decision 6).
      const parent = String(summary?.parentSessionId ?? summary?.parentSession ?? summary?.header?.parentSession ?? "");
      const origin = String(summary?.origin ?? summary?.header?.origin ?? "");
      const run = await agentRuns.adoptRuntimeSession(full, sessionId, {
        transcript,
        routeTurn: async (text, input) => {
          // A new turn of a conversation is the researcher's answer to the run before it: read once for what it says about that run,
          // beside the adoption and never in front of it (learningEvidence.mjs).
          void learningEvidence?.onNewTurn(full, { sessionId, text, requestId: input?.requestIds?.[0] ?? "" }).catch(() => null);
          const frozen = await nativeInputRoute?.routeFor(full, sessionId, input?.requestIds, text);
          // Only the authenticated immutable snapshot can commission a GEO turn over the persistent binding.
          // A fallback classification or text that merely names a context has no such authority.
          return frozen ? { ...frozen, routedOverBinding: /^gpc_[a-f0-9]{64}$/.test(frozen.geoContextRef ?? "")
            || frozen.geoModuleScope?.version === 1 && frozen.geoModuleScope.rootSessionId === sessionId }
            : routeAdoptedInput(full, sessionId, text);
        },
        ...(parent && origin !== "subagent" ? { forkedFrom: parent } : {}),
      });
      // The calls this conversation made before its run existed (see `attributeLateCalls`).
      for (const running of (await agentRuns.list(full).catch(() => [])).filter((/** @type {any} */ item) => item.sessionId === sessionId && item.status === "running")) {
        await attributeLateCalls(full, running);
      }
      return run;

    },
    // The pump has already authenticated the runtime and attributed root and
    // child sessions to one project-scoped run. Feed that kernel-owned
    // sequence directly to the stall monitor; the model's workspace
    // projection remains useful UI detail, but is not the heartbeat.
    onRunActivity: (project, runId, activity) => agentRuns?.noteKernelActivity(project, runId, activity),
    // The same events, into the run's progress aggregate (`run/progress`): a
    // delegated child's tool calls reach the count within a second instead of
    // at the monitor's next read of the child's own history.
    onRunEvent: (project, runId, observed) => {
      agentRuns?.noteRunEvent(project, runId, observed);
      observeResult(project, runId, observed);
      // What a run is called (C3): the kernel's own title for the conversation, never over the researcher's (N6).
      const title = kernelRunTitle(observed);
      if (title) {
        void agentRuns?.recordRunLabels(project, runId, { title, titleSource: "auto" })
          .catch((error) => noteIsolatedFailure("evimed_run_title_record_failures_total", error));
      }
    },
    // Recorded, not merely published: the browser shows a compaction card and
    // forgets it, while "does compaction ever fire, and what does it cost"
    // needs the ledger (`evals/context-fidelity/report.py` reads it).
    onCompaction: (project, runId, record) => {
      void agentRuns?.recordLearning(project, runId, {
        appendCompaction: {
          at: new Date().toISOString(),
          seq: record.seq,
          replaced: record.replaced,
          tokens: record.tokens,
        },
      }).catch(() => {});
      // A compaction takes the resident profile out of the history it was written into, so the conversation's next dispatch hands
      // it over again (review M6). Only the conversation's own: a delegated child's compaction leaves its parent's history alone.
      if (!record.child && record.sessionId && memorySettings.configured) {
        void memorySettings.noteCompaction(project.userId, project.id, record.sessionId).catch(() => {});
      }
    },
  });
  let agentRuns;
  // Transcripts read by `onRuntimeStopping` and drained by `onRunFinished`.
  // Declared beside the store they belong to rather than inside either hook:
  // the two halves are a handoff, and a Map owned by one of them would read as
  // that one's private state.
  const preStopTranscripts = new PreStopTranscripts();
  /** Waking a stopped runtime when a scheduled task falls due (`scheduleWake.mjs`); composed further down. @type {ScheduleWakes | null} */
  let scheduleWakes = null;
  let appClosing = false;
  const runtimeManager = runtimeManagerFactory(config, {
    // The read fence releases its admission lock before a boot while keeping
    // an enclosing plugin transaction and its owned connection intact.
    runtimeCreationMutation: async operation => {
      if (!maintenanceService) return operation();
      const release = await maintenanceService.admitMutation();
      try { return await operation(); } finally { release(); }
    },
    agentRegistry,
    readPromptStop: (project,sessionId,runId)=>agentRuns?.promptStopRequested(project,sessionId,runId),

    // Read the conversations while the container is still answering.
    //
    // `onRuntimeStop` below is what finishes these runs, and it runs after the
    // container is gone — so the capture inside `onRunFinished` found nothing
    // and every stopped run recorded `unavailable`. This is the same read, one
    // step earlier, held until that finish takes it.
    //
    // Bounded here rather than in the manager: the manager guarantees only that
    // the hook is awaited before the container goes, and a stop that waited on
    // a pathological history would hold a container open for minutes. On
    // timeout the capture is abandoned and the run records `history_unavailable`
    // exactly as it did before — the failure mode is the old behaviour, never a
    // stuck stop.
    onRuntimeStopping: async (project, { by = null, event = null, idleOnly = false } = {}) => {
      // Snapshot active schedule wake due times while the container is still answering, so idle stops
      // or project switches before the 60s background poll do not leave the wake ledger stale.
      if (scheduleWakes && !appClosing && event !== "schedule_rest") {
        /** @type {ReturnType<typeof setTimeout> | null} */
        let wakeTimer = null;
        try {
          await Promise.race([
            scheduleWakes.observe(project).catch(() => {}),
            new Promise((resolve) => { wakeTimer = setTimeout(resolve, 1500); wakeTimer.unref?.(); }),
          ]);
        } finally {
          if (wakeTimer) clearTimeout(wakeTimer);
        }
      }
      if (!agentRuns) return;
      // First, before any pre-read: whatever the container's exit is read as, a stop the user asked for is theirs.
      await agentRuns.noteRuntimeStop(project, { by });
      let running = [];
      try {
        // Every run still going, and the bounded run this runtime was reserved
        // for while its transcript is unwritten: its own finish hook releases
        // the runtime before it writes the conversation down (L-G6).
        // A run admitted during an idle check will veto the stop. Its current transcript is not final.
        const runs = await agentRuns.list(project);
        running = runsToReadBeforeStop(idleOnly ? runs.filter(run => run.status !== "running") : runs, {
          boundedRunId: runtimeManager.boundedRuntimeScope(project)?.runId ?? null,
          captured: (runId) => preStopTranscripts.has(runId),
        });
      } catch {
        return;
      }
      if (!running.length) return;
      let timer;
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve("timeout"), config.runtimePreStopTranscriptTimeoutMs);
        timer.unref?.();
      });
      const capture = (async () => {
        for (const run of running) {
          // Final by construction: the container this was read from is being
          // killed, so the run cannot produce another message.
          const children = await agentRuns.childSessionsOf(project, run).catch(() => []);
          preStopTranscripts.put(run.id, await collectRunTranscripts(runtimeManager, project, run, { children }));
        }
        return "captured";
      })();
      try {
        const outcome = await Promise.race([capture, deadline]);
        if (outcome === "timeout") {
          await securityAudit(config, "run.transcript.prestop", "failed", {
            userId: project.userId, projectId: project.id,
            code: `timeout:${running.length}`,
          });
        }
      } catch (error) {
        await securityAudit(config, "run.transcript.prestop", "failed", {
          userId: project.userId, projectId: project.id,
          code: typeof error?.code === "string" ? error.code : "transcript_unreadable",
        });
      } finally {
        clearTimeout(timer);
      }
    },
    onRuntimeStop: (project, status, errorCode, options) => {
      runtimeEventPump.detach(project);
      // No run belonged to an idle runtime at detachment. A reservation made during provider close is for its successor.
      if (options?.detachedWhileIdle) return;
      // Returned, not fired-and-forgotten here: `notifyRuntimeStop` already
      // wraps this call in its own `.catch()`, and returning the promise is
      // what keeps a rejection — a project whose ledger cannot be read,
      // oversized or corrupted — flowing through that existing handling
      // instead of becoming a second, unguarded unhandled rejection.
      return agentRuns?.closeProject(project, status, errorCode, options);
    },
    // The researcher's own stop, relayed through the runtime proxy.
    onSessionAbort: (project, sessionId) => agentRuns?.cancelSession(project, sessionId, { by: "user" }),
    // A runtime whose project still has a run in the ledger never yields its
    // slot to another project: the stop would close that run as cancelled.
    hasRunningRuns: async (project) => agentRuns ? agentRuns.hasRunningRuns(project) : true,
    onRuntimeStart: (project, runtime) => {
      independentProductWork(() => {
        runtimeEventPump.attach(project, runtime);
        if (!runtimeManager.pluginOverrides.has(runtimeManager.key(project))) {
          void pluginService?.runtimeStarted(project).catch(() => { process.stderr.write("plugin first-launch verification enqueue failed\n"); });
        }
        if (!runtimeManager.personalSkillOverrides.has(runtimeManager.key(project))) {
          void personalSkillGenerations?.requestRuntimeProof(project, runtimeManager.runtimePersonalSkillGeneration(project), runtimeManager.runtimeGeneration(project))
            .catch(() => { process.stderr.write('project skill runtime verification enqueue failed\n'); });
        }
      });
    },
  });
  researchSessions.onSpecialistBound = (project, sessionId, agentId) => runtimeManager.writeSessionBinding?.(project, sessionId, agentId) ?? Promise.resolve(false);
  runtimeManager.pluginService = pluginService;
  runtimeManager.promptAdmissionDatabase=productDatabase;
  runtimeManager.contextPolicies = sharedContextPolicies;
  runtimeManager.contextItems = contextItems;
  runtimeManager.contextDocuments = productDocuments;
  // The other half of the same seam. `syncCapsuleMethods` reads this before
  // every launch, and left unassigned it materializes an empty directory: the
  // work-style pack a user exported, imported and approved would reach no run,
  // and nothing would say so. Assigned beside `pluginService` because the two
  // have the same lifetime -- both are null exactly when no product database is
  // configured.
  runtimeManager.capsuleService = capsuleService;
  // And whether a project is a 「循证 GEO」 project decides whether its runtime mounts the GEO method pack (`RuntimeManager.geoSkillsFor`).
  // Null where the module is off: no GEO project exists there, and no runtime carries the pack.
  runtimeManager.geoProjectOf = geo ? async (userId, projectId) => Boolean(await geo.store.projectByControlProject(userId, projectId)) : null;
  // Each project mounts its own directory of the personal library (`libraryService.ensureProjectView`), brought to the entries that
  // apply to it at every launch. Null where there is no product store, and no library.
  runtimeManager.libraryViews = libraryService ? { ensure: (userId, projectId) => libraryService.ensureProjectView(userId, projectId) } : null;
  // And the other source of mountable methods. Without this assignment
  // `materializeCapsuleMethods` writes only capsule entries, which is what the
  // deployment did until 2026-09-10: approving a learned method changed nothing
  // anywhere, and the counters that decide whether one may be approved could
  // never move, because moving them requires the method to have been in a run.
  runtimeManager.learningService = learningService;
  // A method that took effect, was amended or stopped is in the runtimes of the account that is up without a restart (`RuntimeManager.refreshCapsuleMethods`):
  // told, never asked, so a runtime that cannot be refreshed keeps what it has. It is rewritten for the conversation it was last rewritten for,
  // so what an open conversation was shown is not taken from it by a method changing.
  if (learningService) learningService.onMountChange = (userId) => runtimeManager.refreshCapsuleMethods({ userId });
  // And what each launch mounted of it, for the loop's counters.
  runtimeManager.learningMetrics = learningMetrics;
  // The researcher's own 「记忆」 switches, which the memory page promises over everything a run is handed — the learned and
  // capsule methods a launch mounts and the resident profile a dispatch writes, not only the memory files
  // (`RuntimeManager.recallPausedFor`; 2026-10-10 review M-1, L-5). Unassigned, the manager reads "nothing paused".
  runtimeManager.memoryPause = (userId, projectId, sessionId) => memoryPausedFor(memorySettings, userId, projectId, sessionId);
  /**
   * What the conversations a native memory came out of were about, from the run ledger of the project each was held in: the title
   * the researcher or the platform gave it, else the question that began it. A conversation the researcher deleted answers `null`
   * (the memory page drops the link to it); one the ledger does not know, or a project that cannot be read, is simply not named.
   * @param {string} userId @param {import('./nativeMemoryStore.mjs').NativeConversationReference[]} refs @returns {Promise<Record<string, string | null>>}
   */
  async function nativeConversationTitles(userId, refs) {
    /** @type {Record<string, string | null>} */
    const titles = {};
    /** @type {Map<string, import('./nativeMemoryStore.mjs').NativeConversationReference[]>} */
    const byProject = new Map();
    for (const ref of refs) {
      const key = nativeConversationTitleKey({ ...ref, sessionId: '' });
      byProject.set(key, [...(byProject.get(key) ?? []), ref]);
    }
    const owner = byProject.size ? await store.userById(userId).catch(() => null) : null;
    if (!owner) return titles;
    for (const projectRefs of byProject.values()) {
      try {
        const { projectId, namespaceId, projectCreatedAt } = projectRefs[0];
        const sameIncarnation = async () => {
          if (!namespaceId) return true;
          const database = 'database' in store ? store.database : null;
          if (!projectCreatedAt || !database?.query) return false;
          const row = (await database.query('SELECT created_at::text AS created FROM evimed_control.projects WHERE user_id=$1 AND id=$2', [userId, projectId])).rows[0];
          return row?.created === projectCreatedAt;
        };
        // A historical namespace is preserved, but its public project id can
        // now name another project. Never read that replacement's ledger.
        if (!await sameIncarnation()) continue;
        const project = await store.requireProject(owner, projectId);
        const index = await agentRuns.conversationIndex(project);
        if (!await sameIncarnation()) continue;
        for (const ref of projectRefs) {
          const runs = index.get(ref.sessionId) ?? [];
          if (!runs.length) continue;
          const key = nativeConversationTitleKey(ref);
          if (runs.every((run) => run.deleted === true)) { titles[key] = null; continue; }
          // Newest first: the latest title anyone gave it, else the first question asked.
          const named = runs.find((run) => typeof run.title === "string" && run.title.trim());
          const title = String(named?.title ?? runs.at(-1)?.question ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
          if (title) titles[key] = title;
        }
      } catch { /* a project that cannot be read names nothing */ }
    }
    return titles;
  }
  /** Actual project-owned native inventory, independent of optional research-session metadata.
   * @param {any} user @param {any} project @param {string} sessionId */
  async function authorizeOwnedNativeSession(user, project, sessionId) {
    const current = await store.requireProject(user, project.id);
    if (current.userId !== user.id || current.userId !== project.userId) throw new HttpError(404, "project_not_found", "Project not found.");
    await assertPublicSessionPrompt(current, sessionId);
    const runtime = runtimeManager.runtimes.get(runtimeManager.key(current)), generation = runtimeManager.runtimeGeneration(current);
    if (!runtime || !generation) throw new HttpError(503, "product_state_unavailable", "The current native session inventory is unavailable.");
    const listed = await runtimeManager.callKernel(runtime, current, "session/list", { _request: {} }, AbortSignal.timeout(10000)).catch(() => { throw new HttpError(503, "product_state_unavailable", "The native session inventory is unavailable."); });
    if (runtimeManager.runtimes.get(runtimeManager.key(current)) !== runtime || runtimeManager.runtimeGeneration(current) !== generation) throw new HttpError(503, "product_state_unavailable", "The native session inventory changed.");
    if (!sessionListItems(listed).some(item => item.sessionId === sessionId)) throw new HttpError(404, "runtime_session_not_found", "The current native session is unavailable.");
  }
  /** This read-only association is written by the trusted module dispatcher
   * immediately before native forwarding, in its existing schedule mark. */
  async function recordGeoKnowledgeDispatch(project, geoId, run, request) {
    const policy = await sharedContextPolicies.forProject(project);
    // A one-person GEO project is an owned project like any other (owner ruling 2026-10-25): its run reads its owner's knowledge the ordinary way and
    // there is no shared context to prove. Until 2026-11-04 this refused it, so every programme step of a project with no member failed at dispatch.
    if (policy.kind === "owned") return;
    const launched = await runtimeManager.launchedContextReceipt(project);
    const current = (await agentRuns.list(project)).find(item => item.id === run.id);
    const binding = await researchSessions.get(project, request.sessionId);
    if (policy.kind !== "geo-project" || policy.geoProjectId !== geoId || !launched || current?.automated !== true
      || current.status !== "running" || current.sessionId !== request.sessionId || !current.kernelRequestIds?.includes(request.requestId)
      || binding?.mode !== "specialist" || binding.agentId !== current.effectiveAgentId || binding.agentVersion !== current.effectiveAgentVersion)
      throw new HttpError(409, "knowledge_scope_denied", "The module source context cannot be verified.");
    const proof = { version: 1, geoProjectId: geoId, runId: current.id, dispatchId: current.dispatchId, sessionId: current.sessionId,
      requestId: request.requestId, capabilityId: binding.agentId, capabilityVersion: binding.agentVersion,
      routeReason: current.effectiveRouteReason, policy: contextPolicyIdentity(policy),
      runtime: { generation: launched.generation, referenceId: launched.referenceId, digest: launched.digest } };
    await geoNativeAuthority.recordKnowledgeDispatch(project, geoId, current, binding, proof);
  }

  /** Inventory, association and generation are independently current even
   * when the canonical ledger is shared with other checks in this operation. */
  async function proveGeoRootCapture(identity, project, launched, sessionId, rootSessionId, snapshot) {
    try { await authorizeOwnedNativeSession(await store.userById(project.userId), project, rootSessionId); }
    catch (error) { if (error?.status === 404 && rootSessionId !== sessionId) return null; throw error; }
    const rootProofRefs = await geoNativeAuthority.proofReferences(identity, rootSessionId, snapshot);
    if (rootSessionId === sessionId && runtimeManager.runtimeGeneration(project) === launched.generation)
      return { rootSessionId, rootProofRefs, runtimeGeneration: launched.generation };
    const childAddress = await runtimeManager.subagentAddressFor(project, rootSessionId, sessionId);
    if (childAddress && runtimeManager.runtimeGeneration(project) === launched.generation)
      return { rootSessionId, rootProofRefs, runtimeGeneration: launched.generation, childAddress };
    return null;
  }

  /** Automated runs gain KB read association only, never memory capture,
   * learning input, a GPC association or delegated browser authority. */
  async function proveGeoKnowledgeSession(project, sessionId) {
    if (!geoNativeAuthority || typeof sessionId !== "string") return null;
    const policy = await sharedContextPolicies.forProject(project);
    if (policy.kind !== "geo-project") return null;
    const identity = await geoNativeAuthority.retainedIdentity(project, policy), canonicalProject = identity.project;
    const launched = await runtimeManager.launchedContextReceipt(canonicalProject);
    if (!launched) return null;
    return geoNativeAuthority.withRunSnapshot(identity, async snapshot => {
      const primary = await geoNativeAuthority.primary(identity, snapshot);
      if (primary) {
        const direct = await proveGeoRootCapture(identity, canonicalProject, launched, sessionId, primary, snapshot);
        if (direct) return direct;
      }
      const registry = await agentRegistry;
      for (const run of await geoNativeAuthority.runsInSnapshot(identity, snapshot)) {
        if (run.automated !== true || run.status !== "running" || !run.dispatchId || !run.sessionId) continue;
        const marks = await geoNativeAuthority.knowledgeDispatchMarks(project, policy.geoProjectId, run.dispatchId);
        if (marks.length !== 1) continue;
        const mark = marks[0], proof = mark.detail?.nativeKnowledgeDispatch;
        const binding = await researchSessions.get(canonicalProject, run.sessionId), agent = registry.get(run.effectiveAgentId);
        if (proof?.version !== 1 || proof.geoProjectId !== policy.geoProjectId || proof.runId !== run.id || proof.dispatchId !== run.dispatchId
          || proof.sessionId !== run.sessionId || !run.kernelRequestIds?.includes(proof.requestId)
          || mark.run_id && mark.run_id !== run.id || mark.session_id && mark.session_id !== run.sessionId
          || mark.detail.capabilityId !== proof.capabilityId || proof.capabilityId !== run.effectiveAgentId
          || proof.capabilityVersion !== run.effectiveAgentVersion || proof.routeReason !== run.effectiveRouteReason
          || !agent || agent.version !== proof.capabilityVersion || binding?.mode !== "specialist"
          || binding.agentId !== proof.capabilityId || binding.agentVersion !== proof.capabilityVersion
          || canonicalJson(proof.policy) !== canonicalJson(contextPolicyIdentity(policy))
          || proof.runtime?.generation !== launched.generation || proof.runtime.referenceId !== launched.referenceId || proof.runtime.digest !== launched.digest) continue;
        const retained = await runtimeManager.historicalContextReceipt(canonicalProject, proof.runtime.referenceId);
        if (!retained || canonicalJson(retained) !== canonicalJson(launched)) continue;
        await authorizeOwnedNativeSession(await store.userById(project.userId), canonicalProject, run.sessionId);
        const child = sessionId === run.sessionId ? null : await runtimeManager.subagentAddressFor(canonicalProject, run.sessionId, sessionId);
        if ((sessionId === run.sessionId || child) && runtimeManager.runtimeGeneration(canonicalProject) === launched.generation)
          return { rootSessionId: run.sessionId, runtimeGeneration: launched.generation };
      }
      return proveGeoCapture(canonicalProject, sessionId, snapshot);
    });
  }

  async function proveGeoCapture(project, sessionId, retainedSnapshot = null) {
    if (!geoNativeAuthority || typeof sessionId !== "string") return null;
    const policy = await sharedContextPolicies.forProject(project);
    if (policy.kind !== "geo-project") return null;
    const identity = await geoNativeAuthority.retainedIdentity(project, policy);
    const canonicalProject = identity.project;
    const launched = await runtimeManager.launchedContextReceipt(canonicalProject);
    if (!launched) return null;
    const verify = async snapshot => {
      const primary = await geoNativeAuthority.primary(identity, snapshot);
      if (primary) {
        const direct = await proveGeoRootCapture(identity, canonicalProject, launched, sessionId, primary, snapshot);
        if (direct) return direct;
      }
      // A newly opened secondary conversation already has a committed exact
      // association, but no run until the first prompt is acknowledged. Prove
      // that association and current inventory without waiting for a run row.
      if (config.memorySharedCaptureProofEnabled === true && sessionId !== primary) {
        let associated = false;
        try { await geoNativeAuthority.proveSession(identity, sessionId, snapshot); associated = true; }
        catch (error) { if (error?.status !== 404) throw error; }
        if (associated) {
          const direct = await proveGeoRootCapture(identity, canonicalProject, launched, sessionId, sessionId, snapshot);
          if (direct) return direct;
        }
      }
      const roots = new Set((await geoNativeAuthority.runsInSnapshot(identity, snapshot)).map(run => run.sessionId));
      roots.delete(primary);
      // An exact historical root need not wait behind unrelated conversations.
      const candidates = roots.has(sessionId) ? [sessionId, ...[...roots].filter(root => root !== sessionId)] : roots;
      for (const rootSessionId of candidates) {
        try { await geoNativeAuthority.proveSession(identity, rootSessionId, snapshot); }
        catch (error) { if (error?.status === 404) continue; throw error; }
        const proof = await proveGeoRootCapture(identity, canonicalProject, launched, sessionId, rootSessionId, snapshot);
        if (proof) return proof;
      }
      return null;
    };
    return retainedSnapshot === null ? geoNativeAuthority.withRunSnapshot(identity, verify) : verify(retainedSnapshot);
  }
  if (skillLibraryService && config.runtimeMode === "kernel") {
    skillLibraryService.nativeCatalogue = new NativeSkillCatalogue({ runtimeManager, authorizeSession: authorizeOwnedNativeSession });
    skillLibraryService.learnedMethods = user => learningService ? learningService.listMethods(user.id, { limit: 50 }) : [];
  }
  if (pluginService) pluginService.runtimeGeneration = project => runtimeManager.runtimeGeneration(project);
  const pluginApplyWorker = pluginService ? new PluginApplyWorker({
    service: pluginService, runtime: runtimeManager,
    resolveProject: sourceProject,
    ledgerBusy: async project => (await agentRuns.list(project)).some(run => run.status === "running"),
    // One `plugin.apply` line per finished apply: it restarts a project's
    // runtime, and the first production one left no trace of why it failed.
    audit: (event, status, details) => securityAudit(config, event, status, details),
  }) : null;
  // The independent reviewer (reviewService.mjs): composed when switched on and
  // a product database exists; otherwise the gateway answers `review_disabled`,
  // the routes `review_not_enabled`, and runtimes are not told to ask. Later
  // collaborators (run attribution, the web reader, the IM module) are reached
  // through closures because they are built further down this function.
  /** @type {{ service: ReviewService, worker: ReviewWorker } | null} */
  let review = null;
  if (config.reviewEnabled && productDatabase) {
    const service = new ReviewService({ evolutionSignals,
      // A 虚拟临床研究 study's conversation is held against the numbers its engine computed (vcrReplyCheck.mjs).
      vcrFacts: vcr?.service ? async (identity) => {
        if(!identity.runId || !identity.sessionId || !identity.studyId) return null;
        const project=await sourceProject(identity);
        const run=(await agentRuns.list(project)).find(item=>item.id===identity.runId);
        if(!run || run.sessionId!==identity.sessionId) return null;
        const transcript=await readRunTranscript(project,run.id);
        if(!await vcrReplyUsesStudy({selectRunHistory:runHistory,store:vcr.store,...identity,run,transcript,replySeq:identity.turnSeq ?? null,children:await agentRuns.childSessionsOf(project,run).catch(()=>[])})) return null;
        return vcr.service.replyCheckFacts({...identity,run});
      } : null,
      config, database: productDatabase, jobs: productJobs, usageLedger, judgeService, runtimeManager, store, agentRegistry,
      // The run's own notices carry the review's findings once it has landed (it is usually still running when the run finishes).
      onLanded: async ({ userId, projectId, runId }) => {
        const notices = await review?.service.reviewNoticesForRun(userId, projectId, runId);
        if (!notices?.length) return;
        await agentRuns.appendQualityNotices(await sourceProject({ userId, projectId }), runId, notices);
      },
      attributeRun: (input) => attributeRun(input),
      assertModelAccess: (caller, body) => assertVcrCloudAccess?.(caller, body) ?? Promise.resolve(),
      notifications: notificationService,
      imService: { sendRunCorrection: (userId, projectId, runId, text) => im?.service?.sendRunCorrection?.(userId, projectId, runId, text) },
      webReader: { read: (url, options) => webReader.read(url, options) },
      fetchImpl: overrides.reviewFetch ?? globalThis.fetch,
      ...(overrides.reviewReferenceResolver ? { referenceResolver: overrides.reviewReferenceResolver } : {}),
      report: (code) => process.stderr.write(`review: ${code}\n`),
    });
    const worker = new ReviewWorker({
      service, pollMs: config.reviewPollMs,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (code) => process.stderr.write(`review worker: ${code}\n`),
    });
    review = { service, worker };
  }
  if (vcr) vcr.review = createVcrReviewAdapter({ vcr, reviewService: review?.service ?? null });
  const reviewRoutes = createReviewRoutes({ store, service: review?.service ?? null, config });
  // 灵豆 settlement (evimedCreditsService.mjs, fusion plan §9.6): composed when
  // switched on and a product database exists. With it off the routes answer
  // `evimed_credits_not_enabled`, no start is refused and no run is charged —
  // the CNY usage ledger is unchanged either way, because this is an outbound
  // bridge to EviMed's currency rather than a second ledger.
  /** @type {{ service: EvimedCreditsService, worker: EvimedCreditsWorker } | null} */
  let credits = null;
  if (config.evimedCreditsEnabled && productDatabase) {
    // A configuration the billing module will not run under (a simulated wallet
    // beside a real wallet's address, a bad starting allowance) is named here
    // and the module comes up refusing: the platform boots either way.
    const refusal = evimedCreditsRefusal(config);
    // The platform's own wallet (evimedCreditsWallet.mjs, behind the simulated
    // top-up): in the control plane, in PostgreSQL, called in the settlement's own
    // transaction. EviMed's wallet is reached through the integer-only client.
    const simulator = config.evimedCreditsSimulated && !refusal
      ? new SimulatedWallet({
        database: productDatabase, startCredits: config.evimedCreditsSimulatedStartCredits,
        signupGiftDays: config.evimedCreditsSignupGiftDays, monthlyGift: config.evimedCreditsMonthlyGift,
      }) : null;
    const service = new EvimedCreditsService({
      config, database: productDatabase, usageLedger, refusal, simulator,
      // Whom EviMed charges: the EviMed user id the account row keeps, since
      // our account id is a hash EviMed cannot resolve (§14).
      evimedUserIdOf: (/** @type {string} */ userId) => store.evimedUserIdOf(userId),
      // The inbox, for the reminders before a gift ends. Absent, none is sent.
      notify: notificationService ? (/** @type {string} */ userId, /** @type {any} */ input) => notificationService.create(userId, input) : null,
      client: refusal || simulator ? null : createEvimedCreditsClient({
        deductUrl: config.evimedCreditsUrl,
        balanceUrl: config.evimedCreditsBalanceUrl,
        // The key EviMed already issued this deployment: the file is read per
        // call so a rotation is a file write, and the value config resolved at
        // start is the fallback for a deployment that sets the key directly.
        apiKeyFile: config.evimedCreditsApiKeyFile,
        apiKey: config.publicSourceCredentials?.evimedEvidence ?? "",
        timeoutMs: config.evimedCreditsTimeoutMs,
        fetchImpl: overrides.evimedCreditsFetch ?? globalThis.fetch,
      }),
      report: (code) => process.stderr.write(`evimed credits: ${code}\n`),
    });
    const worker = new EvimedCreditsWorker({
      service, pollMs: config.evimedCreditsPollMs,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (code) => process.stderr.write(`evimed credits worker: ${code}\n`),
    });
    credits = { service, worker };
  }
  const creditsRoutes = createEvimedCreditsRoutes({
    store, service: credits?.service ?? null, config,
    audit: (event, detail) => securityAudit(config, event, "completed", detail),
  });
  const allowanceRoutes = createResearchAllowanceRoutes({
    store, service: credits?.service ?? null, config, commerce: createResearchCommerce(config),
  });
  const simulatedWalletRoutes = createSimulatedWalletRoutes({ store, service: credits?.service ?? null, config });
  // What one question would do, answered before it is sent (fusion plan §9.5).
  // Advice, not a gate: it runs the same router the dispatch runs and decides
  // nothing. Composed after the credits service because the price half of the
  // composer's line is that service's estimate (§9.6); with credits off the
  // answer carries the duration alone.
  const routingDecisionRoutes = createRoutingDecisionRoutes({
    config,
    context,
    agentRegistry,
    classifier: specialistClassifier,
    estimateCredits: overrides.estimateRunCredits
      ?? (credits ? ({ capabilityId }) => credits.service.estimate(capabilityId) : null),
  });
  /**
   * The researcher's own stop of one run, in the one order every surface uses (review F4, F6): the intent is
   * recorded first, so the run's monitor — which can read the aborted turn and write the terminal before this
   * returns — cannot leave it unattributed; then the kernel's own session is stopped, so nothing goes on
   * spending; then the ledger is told, as the researcher's. A kernel that is there and cannot be reached leaves
   * the run running and says so (the error propagates): a ledger that says cancelled while the kernel keeps
   * spending is worse than an error the page can retry.
   * @param {any} project @param {any} run
   * @returns {Promise<{ root: "canceled" | "runtime-not-running" | "session-not-found", canceled: any }>}
   */
  async function stopRunForUser(project, run) {
    await agentRuns.noteStopRequest(project, { runId: run.id });
    /** @type {"canceled" | "runtime-not-running" | "session-not-found"} */
    let root = "canceled";
    try {
      if (!(await runtimeManager.cancelRuntimeSession(project, run.sessionId))) root = "runtime-not-running";
    } catch (error) {
      // A session the kernel no longer holds is not running either.
      if (/** @type {any} */ (error)?.code !== "runtime_session_not_found") throw error;
      root = "session-not-found";
    }
    return { root, canceled: await agentRuns.cancelRun(project, run.id, { by: "user" }) };
  }
  // The co-creation loop's pieces (composed after the run store, which asks the origins for the card a run began from).
  /** @type {{ origins: EvidenceOrigins, publisher: EvidenceCardFromResult | null, continuation: EvidenceContinuation, authors: EvidenceAuthors,
   *   verification: ReturnType<typeof createEvidenceSourceVerification> } | null} */
  let evidencePublish = null;
  /** 主动科研's long research goals (`researchGoalService.mjs`); composed further down, once what it acts through exists. @type {ResearchGoals | null} */
  let researchGoals = null;
  /** 「虚拟课题组」 (`researchTeamService.mjs`); composed with the goals, below. @type {ResearchTeams | null} */
  let researchTeams = null;
  /** The durable finish of runs (`runFinishedJobs.mjs`), composed just after the run store. @type {RunFinishedJobs | null} */
  let runFinished = null;
  agentRuns = new AgentRunStore(researchSessions, {
    ledgerRotationEnabled: config.agentRunLedgerRotationEnabled,
    onLedgerRotation: (project, segments) => securityAudit(config, "run_ledger.rotate", "completed", {
      userId: project.userId, detail: JSON.stringify({ projectId: project.id, ...segments }),
    }),
    authorizeReservation: (project, input) => {
      if (!isDataAnalysisProject(project)) return;
      if (!dataAnalysisService) throw new HttpError(503, "product_state_unavailable", "Analysis admission is unavailable.");
      return dataAnalysisService.authorizeReservation(project, input);
    },
    promptStops:new RuntimePromptStops({database:productDatabase}),
    // This hook is used only by AgentRuns.noteStopRequest, never by a prompt.
    withPromptAdmission:(project,sessionId,operation)=>withSessionPromptAdmission(runtimeManager,project,sessionId,operation,{stop:true}),
    nativeInputs: geoNativeInputs,
    judgeService,
    agentRegistry,
    // The register judge leaves the platform's own projects unread, and reads a bounded number of report lines per run.
    internalProject: (project) => internalFor(project.userId, project.id),
    registerJudgeMaxLines: config.jevRegisterMaxLines,
    // The evidence card a conversation was started from (「用这张卡继续研究」), recorded on its run and counted as a citation.
    originCardOf: (project, session) => evidencePublish?.origins.originCardOf(project, session) ?? Promise.resolve(null),
    onOriginCardRun: (project, run) => evidencePublish?.origins.runStarted(project, run),
    independentWork: independentProductWork,
    maxClinicalRepairAttempts: config.gateRepairRounds,
    model: `deepseek/${config.deepseekModel}`,
    // Both poll counts are periods of this interval. It was assumed rather than
    // passed, so the stall threshold silently meant a different amount of time
    // than its name suggested.
    monitorIntervalMs: AGENT_RUN_MONITOR_INTERVAL_MS,
    dispatchStepTimeoutMs: config.agentRunDispatchStepTimeoutMs,
    unseenDispatchGraceMs: config.agentRunUnseenDispatchGraceMs,
    // A run cancelled while its prompt was in flight: the turn the prompt began is stopped (the cancel route cannot reach what had not started).
    stopKernelTurn: (project, sessionId) => runtimeManager.cancelRuntimeSession(project, sessionId),
    monitorMaxPolls: Math.max(1, Math.ceil(config.agentRunMonitorTimeoutMs / AGENT_RUN_MONITOR_INTERVAL_MS)),
    // The same bound as a wall-clock deadline stored in each run (E2-liveness-1): the poll count above restarts with a restart.
    runDeadlineMs: config.agentRunMonitorTimeoutMs,
    // A question the run waits on the person for: one inbox item while it waits, settled when it is answered or the run ends.
    onQuestionPending: (project, run, question) => {
      if (!notificationService || internalFor(project.userId, project.id) || automatedRun(run)) return Promise.resolve();
      return question.waiting
        ? notificationService.create(project.userId, questionWaitingInboxItem(project, run, question.callId))
        : notificationService.settleQuestion(project.userId, questionWaitingKey(run.id, question.callId));
    },
    monitorStallPolls: Math.max(
      0,
      Math.ceil(Number(config.agentRunMonitorStallMs) / AGENT_RUN_MONITOR_INTERVAL_MS) || 0,
    ),
    // A read that must wake the runtime for a dispatch a person is waiting on
    // (`waitForRoom`), before the run is reserved: with every slot taken it stands
    // in line (`startWhenRoom`) rather than refusing them. A worker's dispatch does
    // not ask, and its refusal is its own deferral.
    readSessionHistory: async (project, sessionId, options) => {
      if (options?.wake === true && options?.waitForRoom === true) await runtimeManager.startWhenRoom(project);
      return runtimeManager.sessionMessages(project, sessionId, options);
    },
    readSessionStatus: (project, sessionId, options) => runtimeManager.sessionStatus(project, sessionId, options),
    readChildSessionActivity: (project, parentSessionId, childSessionIds, options) =>
      runtimeManager.childSessionActivity(project, parentSessionId, childSessionIds, options),
    // What the run has spent so far, for its progress aggregate (C5).
    readRunUsage: async (project, run) => (usageLedger
      ? runUsageFrom(await usageLedger.summaryRuns(project.userId, runUsageKeys(run)), run)
      : null),
    // rt: asked right before the delivery gate reads a run's files, so a
    // remote runtime's host copy is brought up to date first (plan §3.1 #4).
    runtimeWorkspaceRoot: (project) => runtimeManager.workspaceRootForDelivery(project),
    // The independent reviewer's findings, first in a finished run's notices.
    ...(review ? { reviewNotices: (project, runId) => review.service.reviewNoticesForRun(project.userId, project.id, runId) } : {}),
    runtimeGeneration: (project) => runtimeManager.runtimeGeneration(project),
    runtimeStartDegraded: (project) => runtimeManager.runtimeStartDegraded(project),
    runtimeStartupId: (project, observation) => runtimeManager.runtimeStartupId(project, observation),
    runtimeMethodReceipt: config.learningEnabled && config.methodTaskOutcomesEnabled ? async (project, sessionId, startedAt = null) => {
      const offered = runtimeManager.methodReceiptFor(project, sessionId, startedAt);
      if (!offered?.length) return null;
      const state = await memoryPausedFor(memorySettings, project.userId, project.id, sessionId).catch(() => null);
      return state && !state.trial ? offered : null;
    } : null,
    runtimePersonalSkills: (project, observation = {}) => {
      if (observation.nativeTurn) {
        const runtime = runtimeManager.runtimes.get(runtimeManager.key(project));
        // Recovered historical native turns predate this installation. Their
        // logged skill content remains authoritative; today's pins are not
        // retroactively attributed to an earlier conversation.
        const observedAt = Date.parse(observation.startedAt ?? ""), launchedAt = Date.parse(runtime?.startedAt ?? "");
        if (!Number.isFinite(observedAt) || !Number.isFinite(launchedAt) || observedAt < launchedAt) return null;
      }
      const generation = runtimeManager.runtimePersonalSkillGeneration(project);
      return generation?.reference ? { generationId: generation.reference.generationHash, pins: runtimeManager.runtimePersonalSkillPins(project),
        platformSkills: generation.platformSkills ?? { disabled: [] } } : null;
    },
    // Which workspace a run belongs to, re-derived rather than remembered. It is asked on recovery.
    resolveRunProject: (project, run) => sourceUnderstandingRuntime
      ? sourceUnderstandingRuntime.resolveRunProject(project, run) : Promise.resolve(project),
    // A run's own state changes ride the same stream as the kernel's events,
    // because from a user's point of view they are one story: "it is running",
    // "the second deliverable came back with three fixes", "it finished".
    onRunStateChanged: (project, run) => {
      if(sourceDeletion?.knownDeleted(project,run.sessionId))runEvents.revoke(run.id);
      runEvents.publish(run.id, "run/state", {
        state: run.status,
        artifactRoles: run.artifactRoles ?? {}, stepActions: run.stepActions ?? {}, availableActions: run.availableActions ?? [], stalled: run.stalled === true,
        // The nine-state projection (§7.1.1): `state` stays the ledger's own
        // four values so nothing that already reads it has to change; `phase`
        // is the added, richer read for whatever wants it — today's frontend
        // grouping among them.
        phase: run.phase ?? null,
        errorCode: run.errorCode ?? null,
        verification: run.verification ?? null,
        attempts: run.attempts ?? 0,
        // A rename, automatic or by hand, reaches every open surface on the
        // same frame as the state it belongs to.
        title: run.title ?? null,
        titleSource: run.titleSource ?? null,
      });
      // The event pump's own session map, kept current on the same signal:
      // a fresh run's session becomes routable the moment the ledger knows
      // it, and a finished run's stops being routed at all.
      runtimeEventPump.noteRun(project, run);
      // A run started or ended: which one a model request belongs to may
      // have changed.
      runAttribution.delete(`${project.userId}\0${project.id}`);
      // A researcher's new question, or a conversation deleted, is what
      // 与我相关 is read from: their profile is due at the next round.
      if (frontier && !internalFor(project.userId, project.id) && isResearcherOwnedWork(run)) frontier.profiles.noteConversation(project.userId, run);
    },
    // The run's own projection of itself — evidence counts and budget — read
    // off the monitor's existing cycle and forwarded on the same channel as
    // everything else about the run. Debounced on content by the store, so a
    // fixed-interval poll does not send the same frame forever.
    onRunProjection: (project, run, type, data) => {
      runEvents.publish(run.id, type, data);
    },
    // 灵豆 (design 2026-10-05): a commissioned run freezes its P90 estimate, or what is available if
    // less, the moment it exists — and the hold is let go when it ends, whatever way it ends
    // (`settleRun`), and swept after the run's own timeout if the process died. A plain question,
    // the platform's own work and an evaluation take none. Never throws: billing failing never
    // stops research.
    onRunReserved: async (project, run) => {
      if (!credits || internalFor(project.userId, project.id) || !isChargeableResearchRun(run)) return;
      await credits.service.holdForRun({
        userId: project.userId, runId: run.id, capabilityId: run.effectiveAgentId ?? run.agentId ?? null, startedAt: run.startedAt ?? run.createdAt ?? null,
      });
    },
    // The finish of a run is a durable job (`runFinishedJobs.mjs`, C-02): this hook is its fast path, and a process that dies
    // mid-way leaves the job to a worker that runs only the steps not yet attempted. Without a product database, as before.
    onRunFinished: (project, run) => (runFinished ? runFinished.runNow(project, run) : completeFinishedRun(project, run, new RunFinishedJournal())),
    onRunFinishedError: async (error, project, run) => {
      await securityAudit(config, "run.finished_hook", "failed", {
        userId: project.userId,
        projectId: project.id,
        runId: run.id,
        runStatus: run.status,
        code: typeof error?.code === "string" ? error.code : "memory_unavailable",
        // The code alone says a call was rejected, not which one. Six different
        // requests reach this handler under one code, so without the message
        // the only way to find the failing endpoint is to probe each by hand.
        detail: String(error?.message ?? "").slice(0, 300),
      });
    },
  });
  /**
   * The finishing steps of one run (the run ledger's `onRunFinished`), each journaled in `journal` so none runs twice.
   * @param {any} project @param {any} run @param {RunFinishedJournal} journal
   */
  async function completeFinishedRun(project, run, journal) {
      // 灵豆 settlement (§9.6): one charge per finished run, in EviMed's currency, from the CNY this run already
      // has recorded against it. It is idempotent on the run id and it never throws, so it can be asked for twice:
      // where it falls in the completion below, and in the `finally` that ends it. The platform's own background
      // work is left out for the same reason the usage caps leave it out: an evaluation cell and a lesson are not
      // the researcher's spend.
      //
      // A step of the completion that throws before the settlement (about twenty are awaited ahead of it) must
      // not leave the run uncharged with its hold frozen for the run's whole timeout (review F7): the `finally`
      // settles whatever has not been, and `settleRun` lets the hold go on every path of its own.
      let chargeAsked = false;
      const settleCharge = async () => {
        if (chargeAsked || !credits) return;
        chargeAsked = true;
        if (internalFor(project.userId, project.id)) return;
        await credits.service.settleRun({
          userId: project.userId, projectId: project.id, runId: run.id,
          dispatchId: run.dispatchId ?? null,
          status: run.status, dispatchStatus: run.dispatchStatus, errorCode: run.errorCode,
          // Who stopped a cancelled run: the researcher (charged for what had run) or the platform (not charged).
          // Absent when the stop cannot be attributed, and then it is not charged either.
          canceledBy: run.canceledBy ?? null,
          effectiveRouteReason: run.effectiveRouteReason,
          effectiveAgentId: run.effectiveAgentId ?? run.agentId ?? null,
          automated: run.automated === true,
          accountCreatedAt: run.accountCreatedAt ?? null,
          startedAt: run.startedAt ?? run.createdAt ?? null,
          finishedAt: run.finishedAt ?? null,
          capabilityId: run.effectiveAgentId ?? run.agentId ?? null,
          subject: run.title ?? run.question ?? null,
        });
      };
      // A step of this completion that throws costs that step and none of those behind it. About twenty are awaited before
      // the run's transcript is written, its memory extracted and its lessons queued, and only some of them guarded
      // themselves: a throw in any other went to `onRunFinishedError`, one audit line, and the run's transcript, memory
      // and lessons were skipped without a word (2026-10-10 review M-17). Each failure is audited under the step's name;
      // the credit settlement is still the `finally`'s.
      const stepOnce = async (/** @type {string} */ name, /** @type {() => unknown} */ work) => {
        try {
          return await work();
        } catch (error) {
          runMetrics.stepFailed(name);
          await securityAudit(config, "run.completion.step", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof /** @type {any} */ (error)?.code === "string" ? /** @type {any} */ (error).code : "run_completion_step_failed",
            detail: `${name}: ${String(/** @type {any} */ (error)?.message ?? "").slice(0, 200)}`,
          }).catch(() => {});
          return undefined;
        }
      };
      // Each effect is a step of the run's finish job (`runFinishedJobs.mjs`, C-02): journaled once attempted, so a process that takes
      // the job over after a crash runs only what had not been attempted. A read that only decides (`clinical.context`) is not an
      // effect and is asked again (`stepOnce`).
      const step = (/** @type {string} */ name, /** @type {() => unknown} */ work) => journal.once(name, () => stepOnce(name, work));
      // The person's turn is over: the conversation's engine session is committed once its quiet has passed, so a short
      // conversation reaches extraction while the runtime lives. Arms a timer and is not waited for (it never throws, and
      // its one settings read is not a reason for the rest of this completion to wait).
      await step("memory.native_turn_commit", () => { void nativeTurnCommit.noteRunFinished(project, run); });
      if (config.memoryClinicalSegmentsEnabled && config.memoryEngineEnabled && !isPlatformStartedRun(run)) {
        await step("memory.clinical_segments", () => clinicalSegments.capture(project, run));
      }
      try {
      const gapCode = evolutionLedger && !internalFor(project.userId, project.id) && run.status === "failed" ? evolutionRunGap(run) : null;
      if (gapCode) {
        await step("evolution.gap", () => evolutionLedger?.addLead({ source: "runtime-failure", track: "M", gapCode, code: gapCode,
          userId: project.userId, projectId: project.id, sourceEventId: `run-gap:${project.id}:${run.id}` }));
      }
      if (resultProvenance) {
        await step("results.drain", () => resultCaptureQueue.drain());
        await step("results.capture", async () => { try {
          // Every deliverable file the run left gets a version, receipt or not
          // (2026-10-04): the receipt labels what was graded, and the files a
          // researcher was handed are theirs to inspect, revise, replay and
          // export either way. Those the receipt does not vouch for are
          // captured as observed.
          const captured = await captureFinishedRun({ results: resultProvenance, project, run, readReceipt: readDeliveryReceipt,
            unreceipted: !internalFor(project.userId, project.id),
            transformationsFor: dataSemantics ? digests => dataSemantics.transformationsByCode(project.userId, project.id, digests) : null,
            runtimeImageId: async () => (await runtimeManager.inspectRuntimeImage().catch(() => null))?.imageId ?? null });
          for (const failure of captured?.failures ?? []) await securityAudit(config, "result.capture", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id, code: failure.code });
        } catch (error) {
          await securityAudit(config, "result.capture", "failed", { userId: project.userId, projectId: project.id,
            runId: run.id, code: error?.code ?? "result_capture_failed" });
        } });
      }
      // Import business metadata only after immutable bytes exist; even a cached import replays the idempotent result join.
      if (geo && !internalFor(project.userId, project.id)) await step("geo.import", () => geo.importDelivery(project, run));
      // The run's files, bindings and business links are captured: settle the corrections now.
      if (resultProvenance) {
        await step("results.corrections", async () => { try { await resultCorrections?.settle(project, run); } catch { /* the revision record stays as it was */ } });
      }
      await step("usage.late_attribution", () => attributeLateCalls(project, run));
      await step("run.events", () => {
        runEvents.publish(run.id, "run/state", {
          state: run.status,
          phase: run.phase ?? null,
          errorCode: run.errorCode ?? null,
          verification: run.verification ?? null,
          attempts: run.attempts ?? 0,
        });
        runtimeEventPump.noteRun(project, run);
      });
      await step("run.metrics", () => observeRunMetrics(project, run));
      // Join the run to what it used and produced, off the path: one job per run, never throws.
      await step("availability", () => availability.collector?.enqueueRun(project, run));
      if (sourceUnderstandingRuntime) await step("source.runtime.release", async () => {
        await sourceUnderstandingRuntime?.complete(project, run).catch(async error => {
          await securityAudit(config, "source.runtime.release", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "runtime_stop_failed",
          });
        });
      });
      // A finished learning step lets go of the runtime it held. `complete`
      // existed and nothing called it, so a distillation's bounded scope
      // outlived its run and the project answered 423 until someone stopped
      // the container by hand (2026-09-21, the first live distillations).
      if (learningRuntime) await step("learning.runtime.release", async () => {
        await learningRuntime?.complete(project, run).catch(async (error) => {
          await securityAudit(config, "learning.runtime.release", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "runtime_stop_failed",
          });
        });
      });
      // A 虚拟临床研究 run (dispatch id `vcr-…`): its bounded runtime is let go,
      // then the orchestrator folds it into the study's steps — the same order
      // a GEO run takes below. Released whether or not the orchestrator is
      // composed: the reservation belongs to the dispatch, not to the module.
      await step("vcr.complete", async () => {
      if (String(run.dispatchId ?? "").startsWith("vcr-")) {
        if (runtimeManager.boundedRuntimeScope(project)?.runId === run.dispatchId) {
          await runtimeManager.endBoundedRuntime(project, run.dispatchId).catch(error => securityAudit(config, "vcr.runtime.release", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "runtime_stop_failed",
          }));
        }
        // A step that ran in the study's own conversation lets go of it, before the programme's next step is sent into it (that
        // dispatch's revision replaces this one): what is typed there next is the conversation's, not the step's.
        if (isConversationTurnRun(run) && run.sessionId) {
          // A step the researcher stopped says so in the revision the conversation's next turn reads.
          const stopped = run.status === "canceled" && run.canceledBy === "user" ? vcrStoppedBlock(run.question ?? "") : "";
          if (!(await runtimeManager.releaseDispatchedSession(project, run.sessionId, { note: stopped }))) {
            await securityAudit(config, "vcr.conversation.release", "failed", { userId: project.userId, projectId: project.id, runId: run.id, code: "session_release_failed" }).catch(() => {});
          }
        }
        if (vcr?.orchestrator) {
          await vcr.orchestrator.onRunFinished(project, run).catch((/** @type {any} */ error) => securityAudit(config, "vcr.run.complete", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "vcr_run_completion_failed",
          }));
        }
      }
      if (vcr?.orchestrator && !String(run.dispatchId ?? "").startsWith("vcr-")) {
        await vcr.orchestrator.onRunFinished(project, run).catch(error => securityAudit(config, "vcr.intake.complete", "failed", {
          userId: project.userId, projectId: project.id, runId: run.id, code: error?.code ?? "vcr_run_completion_failed",
        }));
      }
      });
      // A GEO run (dispatch id `geo-…`): its bounded runtime is let go, then
      // the orchestrator folds it into the program's steps.
      if (geo?.orchestrator && String(run.dispatchId ?? "").startsWith("geo-")) await step("geo.complete", async () => {
        if (!geo?.orchestrator) return;
        if (runtimeManager.boundedRuntimeScope(project)?.runId === run.dispatchId) {
          await runtimeManager.endBoundedRuntime(project, run.dispatchId).catch(error => securityAudit(config, "geo.runtime.release", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "runtime_stop_failed",
          }));
        }
        await geo.orchestrator.onRunFinished(project, run).catch((/** @type {any} */ error) => securityAudit(config, "geo.run.complete", "failed", {
          userId: project.userId, projectId: project.id, runId: run.id,
          code: typeof error?.code === "string" ? error.code : "geo_run_completion_failed",
        }));
      });
      await step("credits.settle", () => settleCharge());
      // Background work is not a person's research: a lesson, a source being
      // read and an evaluation cell run in the account's internal projects,
      // and each reports where it belongs (the knowledge base's own row). On
      // 2026-09-21 their runs were 20 of the acceptance account's 24 unread
      // items — 「9月21日完成 8 项研究：从已完成运行中提炼可复用方法」,
      // 「研究运行已被平台终止」 for a lesson nobody asked for. Automated work
      // leaves no item either, not even a quiet one (plan 2026-09-23 §5.8):
      // an evaluation harness says so at dispatch (`automated`).
      // A goal's round: a person's stop, and the guard over rounds without progress and over the goal's spend. Never throws.
      await step("goals.round", () => researchGoals?.observeRound(project, run));
      // A 课题's round: its notebook decides the next one. Never throws.
      await step("teams.round", () => researchTeams?.observeRound(project, run));
      if (notificationService && runFinishedReachesInbox(run, {
        internalProject: internalFor(project.userId, project.id),
        automated: automatedRun(run),
      })) await step("inbox.run_finished", async () => {
        if (!notificationService) return;
        try {
          // Say what happened, in the notice itself. The mapping lives in
          // `notificationService.runFinishedInboxItem` so it is a tested pure
          // function rather than inline copy in a completion callback.
          const peers = (await agentRuns.list(project).catch(() => []))
            .filter((other) => other.id !== run.id && !automatedRun(other));
          await notificationService.create(project.userId, runFinishedInboxItem(project, run, { peers }));
        } catch (error) {
          await securityAudit(config, "notification.agent_run.create", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "notification_unavailable",
          });
        }
      });
      // Write the run down before anything else can decide not to.
      //
      // This is the only moment the conversation is still readable: the
      // container is alive because the terminal write has not released it yet,
      // and `sessionTranscript` starts answering `runtime_not_running` shortly
      // afterwards. It sits above the memory branch deliberately — that branch
      // returns early on a deployment with no memory store, and a deployment
      // without one is still a deployment whose runs should be learnable.
      //
      // Best effort, and it audits its own failure: a throw in this callback is
      // caught by `finishInternal` and then caught again, so a step that does
      // not report for itself fails invisibly.
      //
      // The privacy question comes first because everything that copies out of the conversation depends on its answer, and a
      // store that cannot answer is read as "no" - fail closed, as a privacy boundary must. That used to be a bare
      // `.catch(() => false)`: the run's evolution outcome, handbook observations, graph evidence and memory extraction were
      // skipped with no audit line and no number (2026-10-10 review D7). It is a step now, so the failure is audited under its
      // name and counted, and the run's own completion goes on.
      const reusableClinicalContext = (await stepOnce("clinical.context", () => canReuseRun(project, run))) === true;
      await step("run.transcript", () => trackLearningWrite((async () => {
        try {
          // A stop already read this one while its container was alive. That
          // snapshot is the whole conversation; a live read here would answer
          // `runtime_not_running` and record a gap that does not exist.
          // The children come from the run's own projection, not from the
          // parent's event log — see `collectRunTranscripts`. Read before the
          // capture so both the live path and the pre-stop path get them.
          const children = await agentRuns.childSessionsOf(project, run).catch(() => []);
          const sessions = preStopTranscripts.take(run.id)
            ?? await collectRunTranscripts(runtimeManager, project, run, { children });
          const receipt = await persistRunTranscript({ project, run, sessions, ownedChildSessionIds: children.map(child => child.sessionId) });
          await agentRuns.recordLearning(project, run.id, { transcript: receipt, recallTurn: recallTurn(run, sessions, receipt.completeness === 'complete') });
          await rsiOnline?.offerRun(project, run.id).catch(error => securityAudit(config, "rsi.incident.offer", "failed", { code: error?.code ?? "rsi_incident_unavailable" }));
          if (evolutionRunSignals && reusableClinicalContext) await evolutionRunSignals.record(project, run).catch(error => securityAudit(config, "evolution.outcome", "failed", { code: error?.code ?? "evolution_outcome_unavailable" }));
          // The web pages the run read (contract X5), off the same transcript:
          // each `web_read` result carries the gateway's receipt. A write of
          // its own, so a ledger at its ceiling costs this list and never the
          // transcript receipt above.
          const reading = pagesReadFromSessions(sessions);
          if (reading.pages.length) {
            await agentRuns.recordLearning(project, run.id, { pagesRead: reading.pages, pagesReadTotal: reading.total }).catch((error) => securityAudit(config, "run.pages_read.record", "failed", {
              userId: project.userId, projectId: project.id, runId: run.id,
              code: typeof error?.code === "string" ? error.code : "pages_read_unrecorded",
            }));
          }
          // A turn typed in the kernel's own composer was handed the project's card and the capsule's profile at its first step, before
          // there was a run to name them on: the conversation's state kept what they held, and the run says it recalled them.
          if (memorySettings.configured && run.sessionId && !run.dispatchId) {
            const state = await memorySettings.residentState(project.userId, project.id, String(run.sessionId)).catch(() => null);
            const held = nativeResidentMemos(run, state);
            if (state?.blockHash && recallRunAt(await agentRuns.list(project), run.sessionId, Date.parse(state.deliveredAt))?.id === run.id) {
              await agentRuns.recordLearning(project, run.id, { recallOperations: [residentOperation(run.sessionId, state.blockHash, state.deliveredAt)] });
            }
            if (held.length) await agentRuns.recordLearning(project, run.id, { recalledMemories: held }).catch((error) => securityAudit(config, "run.resident.record", "failed", {
              userId: project.userId, projectId: project.id, runId: run.id, code: typeof error?.code === "string" ? error.code : "resident_unrecorded",
            }));
          }
          // Which documents of the knowledge base the run used (N-16): a passage `kb_search` returned, or the parsed text read
          // directly — off the same transcript. A write of its own, and not for a background run (a document being read,
          // an evaluation cell): those are the platform working, not a conversation that used the document.
          await recordSourceUsesOfRun({ sourceUses, project, run, sessions, skip: internalFor(project.userId, project.id),
            onError: (error) => securityAudit(config, "run.source_uses.record", "failed", {
              userId: project.userId, projectId: project.id, runId: run.id,
              code: typeof error?.code === "string" ? error.code : "source_uses_unrecorded",
            }) });
          // Which received packs the run opened a method of, for the sharing funnel (`capsuleShareOutcomes.mjs`): off the same transcript, counted
          // in memory, and never a reason for anything else here to fail.
          await packOutcomes?.afterRun({ project, run, sessions, skip: internalFor(project.userId, project.id) });
          if (receipt.completeness !== "complete") {
            await securityAudit(config, "run.transcript.persist", "partial", {
              userId: project.userId, projectId: project.id, runId: run.id,
              code: receipt.missing[0]?.reason ?? "incomplete",
            });
          }
          // The counters of what each method was given and did: no text of the conversation, only which methods were in front of the run
          // and which it opened, so a conversation that read a patient record is counted like any other (2026-10-23: the early return
          // below used to take every such run out of the loop's counters, and a method the work of the study used daily looked unused).
          await recordMethodUse({ project, run, sessions });
          if (!reusableClinicalContext) return;
          // What actually fed what, and the order the work's tools ran in. Every edge in the capability tool graphs was `via: "schema"` — a
          // type that *could* flow — until the receipts below existed; they cost one pass over the transcript already in hand.
          try {
            const written = await persistExecutedToolEdges({ project, run, sessions });
            // The call sequence itself, not only the pairs it implies: what the learning loop's trajectory digest reads as the order of
            // the work's tools (`readToolTraces`, in `MethodDistillationRuns`).
            const traced = await persistToolTraces({ project, run, sessions });
            await securityAudit(config, "run.tool.edges", "ok", {
              userId: project.userId, projectId: project.id, runId: run.id,
              code: `edges:${written.edges} traces:${traced.traces} steps:${traced.steps}`,
            });
          } catch (error) {
            await securityAudit(config, "run.tool.edges", "failed", {
              userId: project.userId, projectId: project.id, runId: run.id,
              code: typeof error?.code === "string" ? error.code : "tool_edges_unavailable",
            });
          }
        } catch (error) {
          await securityAudit(config, "run.transcript.persist", "failed", {
            userId: project.userId, projectId: project.id, runId: run.id,
            code: typeof error?.code === "string" ? error.code : "run_transcript_unavailable",
          });
        }
      })()));
      // The platform's own projects (an evaluation harness's among them) must not
      // recursively distil benchmark answers or seed the researcher's memory.
      if (internalFor(project.userId, project.id)) { learningMetrics.observeTriggerRefused("internal_project"); return; }
      // Nor does the platform's own background work: a distillation, a
      // relations pass or a source being understood reads excerpts of the
      // researcher's runs, and extracting memory from it paid a model call to
      // re-read what was already extracted (the first live distillation,
      // 2026-09-21: 206 messages read, an empty-extraction notice on the run).
      const agentId = String(run.effectiveAgentId ?? run.agentId ?? "");
      if (agentId && (await agentRegistry)?.get?.(agentId)?.visibility === "internal") { learningMetrics.observeTriggerRefused("internal_agent"); return; }
      // The reply check (L1, reviewService.mjs): a finished answer that cites or
      // names a medicine is checked after it was shown — never held, never
      // rewritten — off the transcript persisted above. Queued, not awaited: a
      // check that fails is a row that says so, never a reason this hook stops.
      // It runs for a conversation that read a patient record too (2026-10-10, OpenMed review E-16): those are the answers that
      // report counts from that record, and the check is a notice that holds nothing back. What such a conversation must not do is
      // seed memory and lessons, which is the return below; the reviewer calls ask the privacy hook like every other provider path.
      if (review && run.status === "succeeded") await step("review.reply", () => {
        if (!review) return;
        void (async () => {
          const stored = await readRunTranscript(project, run.id);
          const reply = stored ? replyOfRun(stored.messages.filter((/** @type {any} */ message) => message.sessionId === run.sessionId), run) : null;
          // A reply in a 虚拟临床研究 study's own conversation is also held against the study's computed numbers.
          const scopedStudy=reply && vcr?.service?.allows({id:project.userId}) ? await resolveVcrReplyStudy({store:vcr.store,userId:project.userId,projectId:project.id,run}) : null;
          const study=scopedStudy && await vcrReplyUsesStudy({selectRunHistory:runHistory,store:vcr.store,userId:project.userId,projectId:project.id,run,studyId:scopedStudy.id,transcript:stored,replySeq:reply.turnSeq,children:await agentRuns.childSessionsOf(project,run).catch(()=>[])}) ? scopedStudy : null;
          if (reply) await review.service.considerReply({ userId: project.userId, projectId: project.id }, run, reply, { studyId: study?.id ?? null });
        })().catch((error) => process.stderr.write(`review reply check not queued: ${typeof error?.code === "string" ? error.code : error?.name ?? "error"}\n`));
      });
      // A conversation that read a clinical source seeds neither research memory nor lessons: its text is the study's, not the account's.
      // Counted, like every other refusal of the loop: a gate nobody counts looks like a loop with nothing to learn.
      if (!reusableClinicalContext) { learningMetrics.observeTriggerRefused("clinical_context"); return; }
      // Queue the lessons this run is evidence for — a finished delivery, a correction, a repeated routine (learningTriggers.mjs).
      // What the researcher said about how they work is the memory engine's to keep, from the turn's commit after it ends
      // (`nativeTurnCommit.mjs`); the learning loop reads its own evidence (`learningEvidence.mjs`) and does not wait for it.
      if (learningWorker && learningTriggers) await step("learning.triggers", () => learningTriggers?.afterRun(project, run).catch(() => null));
      } finally {
        await step("credits.settle", () => settleCharge());
      }
  }
  // The durable finish (C-02): the job ledger's `run-finished` jobs, their worker, and the sweep that finds terminal chargeable runs
  // a dead process left without a settlement.
  runFinished = new RunFinishedJobs({
    jobs: productJobs,
    complete: completeFinishedRun,
    resolveProject: async (userId, projectId) => {
      const owner = await store.userById(userId);
      return owner ? store.requireProject(owner, projectId).catch(() => null) : null;
    },
    readRuns: (project) => agentRuns.list(project),
    chargeable: (project, run) => !internalFor(project.userId, project.id) && isChargeableResearchRun(run),
    // Asked at each sweep: a settlement row is evidence only while the credits service is settling (it answers null otherwise).
    unsettledRunIds: credits ? (userId, runIds) => /** @type {any} */ (credits).service.unsettledRunIds(userId, runIds) : null,
    sweepWindowMs: config.runFinishedSweepWindowMs,
    report: (code) => process.stderr.write(`run finished: ${code}\n`),
  });
  const resultCaptureRepairRoutes = createResultCaptureRepairRoutes({ store, runs: agentRuns, config, maxJsonBytes: config.maxJsonBytes,
    refreshAndReconcile: geo && geoPlanContexts ? createGeoArtifactRefresh({ runs: agentRuns, results: resultProvenance, geo, contexts: geoPlanContexts }) : null,
    service: resultProvenance ? new ResultCaptureRepairService({ results: resultProvenance, runs: agentRuns }) : null });
  // The co-creation loop (evidence-flywheel plan §5.2, F05–F07): a result published as a card, research continued from a
  // card, the author page. All of it is the frontier's, so with the frontier off none of it is composed, no route
  // answers and no run asks which card it came from. The citation gift is the credits service's own grant entry
  // point and is off (`evidenceCitationGiftEnabled`, `evidenceCitationGiftAmount`).
  if (frontier && productDatabase) {
    const origins = new EvidenceOrigins({ database: productDatabase,
      cited: createCitationGift({ config, grant: credits ? (accountId, grant) => credits.service.operatorGrant(accountId, grant) : null,
        report: (event, detail) => { void securityAudit(config, event, "completed", detail).catch(() => {}); } }),
      report: (code) => process.stderr.write(`evidence origins: ${code}\n`) });
    evidencePublish = {
      origins,
      publisher: resultProvenance ? new EvidenceCardFromResult({ database: productDatabase, results: resultProvenance, zones: frontier.evidenceZones,
        runs: { list: (project) => agentRuns.list(project) } }) : null,
      // The write is the frontier's 「存入知识库」: the same library object, the same project creation as 「新建项目」.
      continuation: new EvidenceContinuation({ database: productDatabase, origins, library: frontier.actions.library,
        createProject: (user, name) => createResearcherProject(user, { name }),
        bindSession: (project, sessionId) => researchSessions.put(project, sessionId, { mode: "open-domain" }) }),
      // The author page carries the author's recent changes where the change log is composed (the upkeep's); without it the page has none.
      authors: new EvidenceAuthors({ database: productDatabase, platformPublisherUserId: PLATFORM_PUBLISHER_USER_ID, changeLog: evidenceUpkeep?.changeLog ?? null }),
      // A ✓ means the platform read the source: the owner's request to have it read, through the web read (robots.txt honoured, paced per site).
      verification: createEvidenceSourceVerification({ database: productDatabase, zones: frontier.evidenceZones,
        readSource: createEvidenceSourceReader({ readWeb: (url, options) => webReader.read(url, options), transport: (request) => webTransport(request), userAgent: webReadUserAgent(config) }),
        perDay: config.evidenceVerifyReadsPerDay,
        sourceChanges,
        report: (code) => process.stderr.write(`evidence source verification: ${code}\n`) }),
    };
  }
  const evidencePublishRoutes = createEvidencePublishRoutes({ store, frontier: frontier?.service ?? null, config, maxJsonBytes: config.maxJsonBytes,
    publisher: evidencePublish?.publisher ?? null, continuation: evidencePublish?.continuation ?? null, authors: evidencePublish?.authors ?? null,
    verification: evidencePublish?.verification ?? null,
    audit: (event, status, details) => securityAudit(config, event, status, details) });
  const personalSkillGenerations = productDatabase ? new PersonalSkillGenerationService(productDatabase, {
    config, skillService: skillLibraryService, pluginService, jobs: productJobs,
    resolveUser: async project => {
      const user = await store.userById(project.userId);
      if (!user) throw new HttpError(404, "project_not_found", "Project not found.");
      const current = await store.requireProject(user, project.id);
      if (current.userId !== project.userId) throw new HttpError(404, "project_not_found", "Project not found.");
      return user;
    },
    identities: overrides.personalSkillRuntimeIdentities ?? (() => personalSkillRuntimeIdentity(runtimeManager)),
    ledgerBusy: async project => (await agentRuns.list(project)).some(run => run.status === "running"),
  }) : null;
  runtimeManager.personalSkillGenerations = personalSkillGenerations;
  if (skillLibraryService && personalSkillGenerations) skillLibraryService.projectActivation = async (_user, project) => ({
    state: await personalSkillGenerations.current(project), runtimeGeneration: runtimeManager.runtimeGeneration(project),
    captured: runtimeManager.runtimePersonalSkillGeneration(project), builtins: runtimeManager.runtimes.get(runtimeManager.key(project))?.builtinPlugins,
    // A 循证 GEO project's runtime mounts its shared context generation, which carries neither the personal generation nor
    // the project's skill and integration choices: they are saved but do not apply there, and the page says so.
    sharedContext: await runtimeManager.contextPolicyFor(project).then(policy => policy?.kind === "geo-project", () => null),
  });
  if (productDatabase && config.runtimeMode === "kernel" && extensionDeployment.status === "configured"
    && typeof config.modelGatewaySigningSecret === "string" && config.modelGatewaySigningSecret.length >= 32) {
    hostedExtensions = extensionIntegrationFactory({ config, database: productDatabase, store, agentRuns, runtimeManager,
      controller: skillController, extensions: extensionService, plugins: pluginService, pluginWorker: pluginApplyWorker,
      deployment: extensionDeployment, resolveProject: sourceProject,
      audit: (event, status, details) => securityAudit(config, event, status, details),
    });
  }
  const personalSkillWorker = personalSkillGenerations ? new PersonalSkillGenerationWorker({
    service: personalSkillGenerations, runtime: runtimeManager, resolveProject: sourceProject,
    ledgerBusy: async project => (await agentRuns.list(project)).some(run => run.status === "running"),
  }) : null;
  // A dispatch's context. A shared GEO project's conversation reads its sources through the project's own knowledge context.
  const prepareOwnedResearchContext = createResearchDispatchContext({ config, sourceService, researchSessions,
    knowledgeContext: { forProject: project => sharedKnowledgeContext?.forProject(project) ?? null },
    // What the dispatch says the library holds is what the project's directory holds, so the directory is there before it counts.
    libraryViews: libraryService ? { ensure: (userId, projectId) => libraryService.ensureProjectView(userId, projectId, { onlyIfMissing: true }) } : null });
  // The route of an input typed in the kernel's own window, frozen when the prompt is prepared: the capsule plugin's run policy reads it (the
  // capability and the attendance proof), and the adoption of the turn files the run under it. Composed whatever the learning switch says: it is
  // the request's identity, and a 循证 GEO selection is admitted only with its frozen route (`nativeInputRoute.mjs`).
  nativeInputRoute = new NativeInputRoute({ route: routeAdoptedInput });
  if (sourceService) sourceUnderstandingRuntime = createSourceUnderstandingRuntime({
    config, store, sources: sourceService, agentRuns, runtimeManager, researchSessions,
    registry: agentRegistry, usageLedger, prepareContext: prepareResearchContext,
    cleanup: async (project, binding) => {
      const relative = binding.artifactDirectory;
      const match = /^knowledge-base\/\.evimed-derived\/(src_[a-f0-9]{32})\/generation-([1-9][0-9]*)-([A-Za-z0-9_-]+)-([a-f0-9]{24})$/.exec(relative ?? "");
      if (!match) throw new HttpError(409, "source_run_scope_unavailable", "The source cleanup scope is invalid.");
      await withProjectStorageMutation(project, () => removeSourceCopies({ projectRoot: project.baseDir,
        sourceId: match[1], generation: Number(match[2]), jobIds: [match[3]], attemptId: match[4] }));
    },
  });
  // 「知识页」: the service is always composed with the ledger, so what was compiled stays readable and editable with the engine
  // down or the compile off; compiling itself (the worker, every hook that queues a round) needs `OPEN_SCIENCE_OV_KNOWLEDGE_ENABLED`
  // and an engine to compile with.
  if (sourceService && knowledgeEntries && productDocuments && productJobs) {
    const knowledgeActive = config.ovKnowledgeEnabled === true && openVikingResources.configured;
    {
      sourceSync = new OpenVikingSourceSync({ config, sources: sourceService, resources: openVikingResources, jobs: productJobs, engine: openVikingEngine,
        library: libraryService,
        lifecycle: async job => {
          const event = job.payload;
          if (event.scope === "library") {
            const copies = await libraryService?.syncCopies({ userId: job.userId });
            if (copies?.failed) throw Object.assign(new Error("Library copies could not be synchronised."), { code: "library_copy_failed" });
            const record = await productDocuments.get(job.userId, "preferences", event.documentId);
            await knowledgePages?.noteLibraryChanged(job.userId, event.sourceId, record ? "changed" : "removed");
            return;
          }
          const runtimeReplica = await mirrorSourceRuntimeReplica({ documents: productDocuments, sources: sourceService, store, runtimeManager, config }, job);
          await libraryService?.refreshSourceCurrent(job.userId, event.sourceId, { strict: true });
          const current = await productDocuments.get(job.userId, "source", event.sourceId);
          await nativeMemoryWorker?.labelSource(job.userId, { type: "knowledge_source", id: event.sourceId },
            current && sourceReadable(current.payload) ? "current" : "removed");
          if (current && sourceReadable(current.payload)) {
            await knowledgePages?.noteSourceReady(job.userId, current.projectId, event.sourceId, { strict: true });
            if (config.documentMemoryEnabled && current.payload.currentUnderstandingId) {
              await libraryService?.publishSourceUnderstandingCurrent(job.userId, event.sourceId);
            }
          } else if (event.projectId) {
            await knowledgePages?.noteSourcesChanged(job.userId, event.projectId, [{ sourceId: event.sourceId, reason: "removed" }], { strict: true });
          }
          return { runtimeReplica };
        },
        report: code => { void securityAudit(config, "knowledge.sources.sync", "failed", { code }).catch(() => {}); } });
      sourceSyncWorker = new OpenVikingSourceSyncWorker({ jobs: productJobs, service: sourceSync, reconcileMs: config.knowledgeSourceSyncReconcileMs,
        projects: () => readableSourceProjects(productDatabase, { includeLibrary: true }) });
    }
    sharedKnowledgeContext = createSharedKnowledgeContext({ contextPolicies: sharedContextPolicies, store, sources: sourceService,
      documents: productDocuments, resources: openVikingResources, sourceSync,
      compileExecutionFor: overrides.sharedKnowledgeCompileExecutionFor ?? ((policy, request, options) => sharedKnowledgeCompileExecution.forRequest(policy, request, options)),
      sourceScope: async (identity, sessionId) => {
        const owner = await store.userById(identity.userId);
        const project = await store.requireProject(owner, identity.projectId);
        const proof = await proveGeoKnowledgeSession(project, sessionId);
        if (!proof?.rootSessionId) throw new HttpError(403, "knowledge_scope_denied", "The project source selection cannot be verified.");
        const selection = (await researchSessions.get(project, proof.rootSessionId))?.sourceScope ?? null;
        if (runtimeManager.runtimeGeneration(project) !== proof.runtimeGeneration)
          throw new HttpError(403, "knowledge_scope_denied", "The project source selection changed during verification.");
        return selection;
      },
      proveSession: (project, sessionId) => sharedKnowledgeSessionProof(project, sessionId),
    });
    knowledgePages = new KnowledgePageService({
      knowledgeContext: sharedKnowledgeContext,
      config, documents: productDocuments, jobs: productJobs, sources: sourceService, store, entries: knowledgeEntries,
      resources: openVikingResources, engine: openVikingEngine, sourceSync,
      // A page may cite a document of the account's library; its read-only copy there is the text the compile was given.
      // Read as the project reads it: an entry that does not apply to the project is not a document there.
      libraryText: async (userId, sourceId, projectId) => (libraryService && /^src_[a-f0-9]{32}$/.test(sourceId)
        ? libraryService.readCopyText(userId, sourceId, { projectId }) : null),
      libraryAppliesWhole: async (userId, projectId) => (libraryService ? libraryService.appliesWhole(userId, projectId) : false),
      report: code => { void securityAudit(config, "knowledge.pages", "failed", { code }).catch(() => {}); },
    });
    knowledgePageRoutes = createKnowledgePageRoutes({ store, service: knowledgePages, sources: sourceService, maxJsonBytes: config.maxJsonBytes });
    if (knowledgeActive) {
      knowledgePagesWorker = new KnowledgePageWorker({ jobs: productJobs, service: knowledgePages, pollMs: config.knowledgePagesPollMs, leaseMs: config.knowledgePagesLeaseMs,
        // The first round of a project whose documents were there before anything asked for one: the same projects and the same cadence as the engine's copy.
        projects: () => readableSourceProjects(productDatabase), catchUpMs: config.knowledgeSourceSyncReconcileMs });
    }
  }
  if (learningService && productJobs && config.learningEnabled) {
    const methodDescriber = new MethodDescriber(config, { usageLedger });
    learningRuntime = createLearningRuntime({
      config, store, agentRuns, runtimeManager, researchSessions,
      registry: agentRegistry, usageLedger, prepareContext: prepareResearchContext,
    });
    const dispatchLearningRun = (request) => learningRuntime.dispatch(request);
    const readLearningResult = (identity) => learningRuntime.readResult(identity);
    // What a learned method is close to, by the meaning of its text: the knowledge base's own embedder (one key, one price, the same pin) with the
    // shared words as the fallback when it is not configured or does not answer (`methodSimilarity.mjs`). Method text is the same data class as memory.
    const methodEmbedder = new KbEmbedder({
      apiKey: config.dashscopeApiKey, model: config.kbEmbeddingModel, dimension: config.kbEmbeddingDimension,
      apiBase: config.kbEmbeddingApiBase, timeoutMs: config.kbEmbeddingTimeoutMs,
    }, { fetchImpl: overrides.kbEmbeddingFetch ?? globalThis.fetch });
    const methodEmbed = overrides.methodEmbed ?? (methodEmbedder.configured ? (/** @type {string[]} */ texts) => methodEmbedder.embedDocuments(texts) : null);
    const methodSimilarity = overrides.methodSimilarity ?? createMethodSimilarity({
      embed: methodEmbed,
      logger: { warn: (message) => process.stderr.write(`${message}\n`) },
    });
    // The mount ranks the library by the same reading of "close" (`RuntimeManager.syncCapsuleMethods`).
    runtimeManager.methodSimilarity = methodSimilarity;
    // Python runs for the control plane in one place, the runtime controller's disposable container (`exec-verify`): the script detector asks it to normalise
    // the programs a run carried, and a method that carries code is written only once its scripts have run there (`MethodDistillationRuns.#verifiedCode`).
    const codeController = overrides.codeSkillController ?? new RuntimeControllerClient(config);
    const codeVerification = createEvolutionVerification({ execute: (body, options) => codeController.execVerify(body, options),
      prepareDependencies: (requests, options) => codeController.prepareEvolutionDependencies({ requests }, options) });
    const scriptUses = productDatabase ? new ScriptUses({ database: productDatabase, windowDays: config.transcriptRetentionDays }) : null;
    // The official tier in the learning loop (`OPEN_SCIENCE_METHOD_OFFICIAL_IN_LOOP_ENABLED`, off by default): the account's official methods as the
    // copies it holds (no copy is made for a lesson), read by distillation and consolidation as read-only documents, and pinnable in `depends_on`.
    const officialInLoop = config.methodOfficialInLoopEnabled === true && officialPacks
      ? (/** @type {string} */ userId) => /** @type {OfficialPacks} */ (officialPacks).methodsFor(userId, { ensure: false }) : null;
    learningService.officialMethods = officialInLoop;
    const correctionJudge = config.methodCorrectionPrecedenceEnabled ? new MethodCorrectionJudge(config, { usageLedger }) : null;
    if (correctionJudge && feedbackEvents) learningService.verifyLegacyCorrection = async (userId, document) => {
      const feedback = (await Promise.all((document.payload.provenance?.feedbackEventIds ?? []).slice(0, 20)
        .map(id => feedbackEvents.get(userId, id)))).filter(Boolean);
      return judgeCorrection(correctionJudge, correctionSources({ feedback }), document.payload,
        { userId, projectId: document.payload.provenance?.sourceProjectId ?? LEARNING_PROJECT_ID, runId: document.payload.provenance?.runId ?? document.id });
    };
    const distillation = new MethodDistillationRuns({
      readConfirmedRedo: (project, run, pointer) => learningEvidence?.readRedoLesson(project, run, pointer) ?? Promise.resolve(null),
      correctionJudge,
      contextProvenance,
      scriptUses, verifyCode: (candidate, options) => codeVerification.verify(candidate, options), onCodeSkill: (outcome) => learningMetrics.observeCodeSkill(outcome),
      dispatch: dispatchLearningRun,
      readResult: (identity) => readLearningResult({ ...identity, capabilityId: "method-distillation" }),
      learning: learningService, jobs: productJobs, notifications: notificationService,
      // Which learned methods the run this lesson is about read, and what became of the results produced under each.
      usedMethods: methodFeedback ? (project, run) => methodFeedback.usedForLesson(project, run) : null,
      // A routine's peer may have run in another of the researcher's projects;
      // resolved within the lesson's own account, never created.
      resolveProject: async (userId, projectId) => {
        const user = await store.userById(userId);
        return user ? store.requireProject(user, projectId) : null;
      },
      // A lesson from a conversation that was over before the account's last memory reset is not written (review M-11).
      resetInstant: memorySettings.configured ? (userId) => memorySettings.resetInstant(userId) : null,
      // The related methods are the nearest to the lesson by meaning, and a routine's peer is digested from its own ledger record.
      similarity: methodSimilarity,
      resolveRun: async (peerProject, runId) => (await agentRuns.list(peerProject).catch(() => [])).find((item) => item?.id === runId) ?? null,
      onEvidence: ({ kept, dropped }) => learningMetrics.observeEvidenceQuotes(kept, dropped),
      // The official tier among the related methods, read-only (`OPEN_SCIENCE_METHOD_OFFICIAL_IN_LOOP_ENABLED`, off by default).
      officialMethods: officialInLoop,
      // Lab switches, both off by default: the training camp's lesson and two-stage distillation.
      camp: config.learningCampEnabled === true,
      taskOutcomes: config.methodTaskOutcomesEnabled === true,
      inlineDetail: config.methodInlineDetailEnabled === true,
      twoStage: config.methodTwoStageDistillationEnabled === true,
      concise: config.methodConciseDistillationEnabled === true,
    });
    // A method that was just rewritten is read against up to five runs the person accepted, afterwards and never waited for (`methodReplay.mjs`),
    // inside the learning scope the method belongs to (a shared GEO project's runs for its methods, none of them for the account's own).
    const methodReplay = feedbackEvents ? new MethodReplay({
      learning: learningService, feedback: feedbackEvents, contextProvenance,
      readTrajectory: createTrajectoryReader({
        allowSource: (userId, value, projectId) => productDocuments.memoryForgetReader?.(userId, value, projectId) ?? Promise.resolve(true),
        resolveProject: async (userId, projectId) => {
          const user = await store.userById(userId);
          return user ? store.requireProject(user, projectId) : null;
        },
        listRuns: (project) => agentRuns.list(project),
      }),
      judge: new MethodReplayJudge(config, { usageLedger, fetchImpl: overrides.methodReplayFetch ?? globalThis.fetch }),
      enabled: async (userId) => config.learningEnabled && !(await memoryPausedFor(memorySettings, userId, null)).learning,
      onOutcome: (outcome) => learningMetrics.observeReplayOutcome(outcome),
      onVerdict: (verdict) => learningMetrics.observeReplayVerdict(verdict),
      onStopped: (code) => learningMetrics.observeRetirement(code),
    }) : null;
    const consolidation = new MethodConsolidation({
      contextProvenance,
      queueEnabled: config.methodConsolidationQueueEnabled,
      recallEnabled: config.methodConsolidationRecallEnabled,
      modelCalls: config.methodConsolidationModelCalls,
      // Report-only: with `OPEN_SCIENCE_LINK_CHECK_ENABLED`, the pass returns the library's broken-link counts as
      // `linkIssues` and never blocks on them.
      linkCheckEnabled: config.linkCheckEnabled,
      replay: methodReplay,
      // A card carried this many answered runs and never opened is stopped, with the count as the reason (`OPEN_SCIENCE_LEARNING_UNUSED_RETIRE_LOADS`);
      // each stop is counted by the branch that decided.
      unusedAfterLoads: config.learningUnusedRetireLoads, onRetirement: (code) => learningMetrics.observeRetirement(code),
      // The levels the pass stores read an abstract method's members (`OPEN_SCIENCE_METHOD_PYRAMID_ENABLED`, off by default).
      pyramid: config.methodPyramidEnabled === true,
      concise: config.methodConciseDistillationEnabled === true,
      // The official tier in the shortlist, the screen and DECIDE, read-only (`OPEN_SCIENCE_METHOD_OFFICIAL_IN_LOOP_ENABLED`, off by default).
      officialMethods: officialInLoop,
      // The shortlist is by embedding when there is one; every stage that did nothing, and every relation recorded, is counted.
      similarity: methodSimilarity,
      onNoop: (reason, times) => learningMetrics.observeConsolidateNoop(reason, times),
      onRelation: (type, times) => learningMetrics.observeRelation(type, times),
      judgeService,
      screenBaseline: createMethodScreenBaseline({ config, usageLedger }),
      dispatch: dispatchLearningRun,
      readResult: (identity) => readLearningResult({ ...identity, capabilityId: "method-relations" }),
      learning: learningService, jobs: productJobs,
      // A step waits for its run as long as the run monitor lets a run live.
      stepWaitMs: config.agentRunMonitorTimeoutMs,
      // The line a researcher reads for a method that came without one.
      describe: (document, owner) => methodDescriber.describe(document, owner),
      audit: (job, event, detail) => securityAudit(config, event, "recorded", {
        userId: job.userId, projectId: job.projectId,
        code: typeof detail?.verdict === "string" ? detail.verdict : "unknown",
        detail: `method=${detail?.methodId ?? ""}`,
      }),
    });
    // What the researcher did to a run is evidence: a steer, a follow-up read once on the next turn, a result corrected, or silence once the window
    // closes — and a routine is three clean runs of one scope and one shape (learningEvidence.mjs). Switched off with the loop; without the feedback
    // ledger (no database) there is nowhere to keep it.
    if (feedbackEvents) {
      learningEvidence = new LearningEvidence({
      contextProvenance,
        lateFollowUpEnabled: config.learningLateFollowUpEnabled,
        confirmedRedo: resultCorrections ? (project, run, use) => resultCorrections.confirmedRedo(project, run, use) : null,
        funnel: event => learningMetrics.observeFunnel(event),
        toolchainEnabled: config.learningToolchainRoutineEnabled,
        toolchainMinSimilarity: config.learningToolchainMinSimilarity,
        similarity: methodSimilarity,
        feedback: feedbackEvents, jobs: productJobs, agentRuns, triggers: () => learningTriggers,
        judge: new FollowUpJudge(config, { usageLedger, fetchImpl: overrides.followUpFetch ?? globalThis.fetch,
          onFailure: (reason, owner) => learningMetrics.observeFunnel({ ...owner, scope: "unknown", period: -1, reason }) }),
        // The few examples a reading is shown beside the judge's fixed contrasts, chosen by the meaning of the message with the methods' own
        // embedder, and by character n-grams when it is down (`followUpExamples.mjs`).
        examples: createFollowUpExamples({ embed: methodEmbed, logger: { warn: (message) => process.stderr.write(`${message}\n`) } }),
        observe: (outcome) => learningMetrics.observeFollowUpJudge(outcome),
        // A program a clean run carried is counted toward a script lesson (`scriptLessons.mjs`); the queue is the triggers', given late like the triggers themselves.
        scripts: scriptUses ? new ScriptLessons({ uses: scriptUses, execute: (body, options) => codeController.execVerify(body, options),
          queue: () => (project, run, lesson) => learningTriggers.queue(project, run, lesson), onOutcome: (outcome, times) => learningMetrics.observeScript(outcome, times) }) : null,
        // The learned methods the previous run opened, by title and when they apply: what a follow-up can be about.
        methodsOpened: methodFeedback ? async (project, run) => [
          ...(await methodFeedback.usedBy(project, run)).methods.map((method) => ({
            id: method.id, digest: method.digest,
            title: String(method.document?.payload?.display?.title ?? method.name),
            whenToUse: String(method.document?.payload?.frontmatter?.whenToUse ?? method.document?.payload?.frontmatter?.description ?? ""),
          })),
          // And the platform's official methods it opened, so that a reaction can be about one of them (`methodAppliedOutcomes.mjs`).
          ...await officialOpenedBy(project.userId, run),
        ] : null,
        resolveProject: async (userId, projectId) => {
          const user = await store.userById(userId);
          return user ? store.requireProject(user, projectId) : null;
        },
        report: (reason) => learningMetrics.observeEvidenceFailure(reason),
        periodDays: config.transcriptRetentionDays,
      });
    }
    if (feedbackEvents) methodApplied = createMethodAppliedOutcomes({
      learning: learningService, feedback: feedbackEvents,
      resolveProject: async (userId, projectId) => {
        const user = await store.userById(userId);
        return user ? store.requireProject(user, projectId).catch(() => null) : null;
      },
      runsOf: (project) => agentRuns.list(project),
      onNamedFailure: config.methodTaskOutcomesEnabled ? async (userId, projectId, run, methodId, digest) => {
        if (run.automated || run.terminalConflict || !Number.isFinite(Date.parse(run.finishedAt)) || !learningTriggers) return;
        const user = await store.userById(userId);
        const project = user && await store.requireProject(user, projectId);
        if (!project || internalFor(userId, projectId) || await learningTriggers.refusalFor(project, run)) return;
        await learningService.recordTaskOutcome(userId, methodId, digest, { runId: run.id, at: run.finishedAt,
          startedAt: run.startedAt ?? run.createdAt, opened: true, failed: true, corrected: true }, config.methodFailureStreak);
      } : null,
      onApplied: (outcome) => learningMetrics.observeApplied(outcome),
      audit: (event, detail) => securityAudit(config, event, "failed", detail),
      // The platform's official methods a run opened are counted in their own, platform-wide records (`OfficialPacks.recordApplied`), never in the account's.
      official: officialPacks ? {
        methods: async (userId, options) => (await officialPacks.methodsFor(userId, options)).map((method) => ({ key: method.key, name: method.name, sha: method.sha, digest: officialMethodDocument(method).digest })),
        recordApplied: (applied) => officialPacks.recordApplied(applied),
      } : null,
    });
    learningTriggers = new LearningTriggers({
      contextProvenance,
      jobs: productJobs, agentRuns, memory: memorySettings, canReuseRun, canReuseRuns,
      evidence: learningEvidence, onRefused: (reason) => learningMetrics.observeTriggerRefused(reason),
      funnel: (/** @type {any} */ event) => learningMetrics.observeFunnel(event),
      // A run that drew on a received pack no other account has vouched for still learns for its own account and is kept from
      // every platform-level consumer (capsuleShareTrust.mjs, plan §7).
      guestInfluence: productDatabase ? createGuestInfluence({ database: productDatabase, documents: productDocuments,
        minAccounts: config.capsuleShareCorroborationMinAccounts, keptDays: config.capsuleShareCorroborationKeptDays,
        minAccountAgeDays: config.capsuleShareCorroborationMinAccountAgeDays, minFinishedRuns: config.capsuleShareCorroborationMinFinishedRuns }) : null,
      // A conversation trying someone else's capsule teaches the loop nothing.
      sessionState: memorySettings.configured
        ? (userId, projectId, sessionId) => memorySettings.sessionState(userId, projectId, sessionId) : null,
      // The loop's own bounded runs and source understanding are internal
      // capabilities: a lesson distilled from a distillation is the loop
      // grading its own homework.
      internalAgent: async (agentId) => (await agentRegistry)?.get?.(agentId)?.visibility === "internal",
      audit: (event, detail) => securityAudit(config, event, "failed", detail),
      // The diagnostic period uses the retention duration. Routine settlement reads a rolling window from the owner's feedback ledger.
      routinePeriodDays: config.transcriptRetentionDays,
    });
    // What becomes of a published card goes back into learning (evidenceIncidents.mjs, flywheel F15): composed with its switch, the frontier whose change log it reads
    // and this loop, whose housekeeping tick drives it. The incidents belong to the platform's evidence project; the observation goes to the researcher's own methods.
    if (config.learningEvidenceOutcomesEnabled && frontier && productDatabase && productDocuments) {
      evidenceOutcomes = createEvidenceOutcomes({
        database: productDatabase, documents: productDocuments, ensureOwner: () => ensureEvidenceProject(store), methodFeedback,
        resolveProject: async (userId, projectId) => {
          const user = await store.userById(userId);
          return user ? store.requireProject(user, projectId) : null;
        },
        batch: config.learningEvidenceOutcomesBatch, report: (code) => process.stderr.write(`${code}\n`),
      });
    }
    learningWorker = new LearningWorker({
      jobs: productJobs, distillation, consolidation, evidence: learningEvidence,
      enabled: config.learningEnabled,
      window: config.learningWindow,
      windowTimeZone: config.learningWindowTimeZone,
      concurrency: Math.max(1, Math.min(8, Math.trunc(Number(config.learningConcurrency) || 1))),
      pollMs: config.learningPollMs,
      leaseMs: config.learningLeaseMs,
      // A correction whose run ended while the process was down is settled, and its lesson queued, on the loop's own housekeeping tick.
      sweep: async () => {
        await resultCorrections?.sweep({ resolveProject: async (userId, projectId) => {
          const user = await store.userById(userId);
          return user ? store.requireProject(user, projectId) : null;
        } });
        await evidenceOutcomes?.tick();
        await officialPromotion?.tick();
      },
      resolveProject: async (job) => {
        const user = await store.userById(job.userId);
        return user ? store.requireProject(user, job.projectId) : null;
      },
      resolveRun: async (project, job) => {
        if (!project) return null;
        const runId = String(job.payload?.runId ?? "");
        const listed = (await agentRuns.list(project)).find((run) => run.id === runId) ?? null;
        if (listed) return listed;
        // A lesson whose project was deleted while it waited: it moved to the
        // learning project with a copy of its run (learningPreservation.mjs).
        return project.id === LEARNING_PROJECT_ID ? archivedLessonRun(project, runId) : null;
      },
      // Transcript retention, which `config.transcriptRetentionDays` promised
      // and nothing delivered: `pruneRunTranscripts` had no caller, so the knob
      // read like a policy and behaved like a comment.
      maintain: async () => {
        await store.loadUsers();
        for (const user of [...store.users.values()]) {
          // One project's unreadable directory must not stop the sweep: the
          // point of a retention policy is that it runs, and a policy that
          // stops at the first awkward project is a policy that protects the
          // projects nobody looks at least of all.
          const projects = await store.listProjects(user).catch(() => []);
          for (const summary of projects) {
            try {
              const project = await store.requireProject(user, summary.id);
              const { removed } = await pruneRunTranscripts(project, { retentionDays: config.transcriptRetentionDays, beforeRemove: runId => invalidateRsiSource({ userId: project.userId, projectId: project.id, sourceRunId: runId }) });
              if (removed.length) {
                await securityAudit(config, "run.transcript.prune", "ok", {
                  userId: user.id, projectId: project.id, code: `removed:${removed.length}`,
                });
              }
            } catch (error) {
              noteIsolatedFailure("evimed_run_transcript_prune_failed_total", error);
            }
          }
        }
      },
    });
  }
  // IM: Feishu, the channel port and the own-app reservations (imService.mjs).
  const im = createImModule({
    judgeService,    config, database: productDatabase, credentials: connectorCredentials, notifications: notificationService,
    users: store, agentRuns, runtimeManager, usageLedger, maxJsonBytes: config.maxJsonBytes,
    audit: (event, status, details) => securityAudit(config, event, status, details),
    dispatchRun: ({ user, project, sessionId, dispatchId, text }) => dispatchChannelRun(user, project, sessionId, dispatchId, text),
    frontierDeliveryPolicy: (item) => frontier?.notifications.deliveryAllowed(item) ?? Promise.resolve(false),
    steerRun: ({ user, project, runId, text }) => steerChannelRun(user, project, runId, text),
    loadSdk: overrides.loadFeishuSdk,
  });
  // The memory gateway (`memoryGateway.mjs`): the unmodified OpenViking memory plugin in a runtime reaches the engine only
  // through here. Who is learned from and read for is one decision (`memoryAdmission.mjs`), asked per request.
  const memoryAdmission = createMemoryAdmission({
    config, memorySettings,
    sourceDeleted: async (project, sessionId, engineSessionId) => {
      if (!sourceDeletion) return false;
      if (sessionId) return Boolean(await sourceDeletion.ledger.get(project, sessionId));
      if (!engineSessionId?.startsWith('evimed-replay-')) return false;
      const replayContext = await nativeMemoryContexts.forProject(project);
      for (const commit of await nativeMemoryOverlay.commitsOfSession(project.userId, engineSessionId, { userRoot: replayContext.userRoot })) {
        const source = await nativeMemoryOverlay.conversationOf(project.userId, engineSessionId, commit.archiveUri);
        if (source && await sourceDeletion.ledger.get(project, source)) return true;
      }
      return false;
    },
    engineReady: openVikingEngine ? () => openVikingEngine.ready("nativeMemory") : null,
    conversations: {
      running: (project) => agentRuns.activeRuns(project),
      runsOf: (project, sessionId) => agentRuns.conversationRuns(project, sessionId),
      parentOf: (sessionId, running) => agentRuns.runIdForSession(sessionId, running),
    },
    internalAgent: async (agentId) => (await agentRegistry)?.get?.(agentId)?.visibility === "internal",
    clinicalContext: vcrPrivacyStore ? (userId, projectId, runs) => vcrPrivacyStore.hasClinicalContext(userId, projectId, runs) : null,
  });
  // The same memory-search tool may append dated original conversation context.
  // Its registry is metadata only; raw text stays in a private engine Resource
  // root, separate from KB sources/compilation and every capsule egress surface.
  const historyLedger = productDatabase ? new MemoryHistoryLedger({ database: productDatabase, overlay: nativeMemoryOverlay, client: openVikingClient }) : null;
  const memoryHistory = historyLedger && nativeMemoryContexts ? new MemoryHistory({ config, ledger: historyLedger, contexts: nativeMemoryContexts, usageLedger, rejectionJudge,
    ...createMemoryHistorySources({ config, store, productDatabase, nativeMemoryContexts, nativeMemoryOverlay,
      agentRuns, memorySettings, agentRegistry, vcrPrivacyStore, memoryAdmission }),
  }) : null;
  // Keep lifecycle fences active even when new history search is switched off.
  if (memoryHistory && nativeMemoryContexts && productDocuments) {
    memoryHistory.nativeRemovalSources = (userId, sources, memoryContext) => nativeMemoryWorker.verification.readRemovalSources(userId, sources, memoryContext);
    nativeMemoryOverlay.memoryForgetBody = async (userId, uri, body) =>
      memoryHistory.fenceNativeBody(await nativeMemoryContexts.forUri(userId, uri), uri, body);
    productDocuments.memoryForgetReader = createMemoryForgetReader({
      context: async (userId, projectId, value) => {
        const row = forgetRecord(value), payload = forgetRecord(row.payload ?? value);
        const binding = forgetRecord(forgetRecord(payload.provenance).contextPolicy);
        // An unavailable context answers from the authority still readable, never by failing the reader (forgetAuthorityView).
        /** @typedef {Awaited<ReturnType<typeof nativeMemoryContexts.all>>[number]} ForgetView */
        /** @type {() => Promise<ForgetView[]>} */
        const loadViews = () => nativeMemoryContexts.all(userId);
        /** @type {() => Promise<ForgetView[]>} */
        const loadOwned = () => nativeMemoryContexts.withOwner(userId, created => [nativeMemoryContexts.view(userId, created)]);
        /** @type {((candidate: ForgetView) => boolean) | null} */
        const bound = binding.kind === 'geo-project'
          ? candidate => candidate.kind === 'geo-project' && canonicalJson(contextPolicyIdentity(candidate.policy)) === canonicalJson(binding) : null;
        const view = await forgetAuthorityView(loadViews, loadOwned, bound);
        if (!view || view.kind === 'geo-project') return view;
        // A project label cannot move an old personal fact into a newly shared namespace.
        const owned = view;
        const stamp = projectId ? (await productDatabase.query(
          'SELECT created_at::text AS stamp FROM evimed_control.projects WHERE user_id=$1 AND id=$2', [userId, projectId])).rows[0]?.stamp : null;
        return { ...owned, projectId, projectCreatedAt: stamp ?? null };
      },
      externalSignalVisible: (userId, event) => visibleWorkSignal({ native:nativeMemory, learning:learningService }, userId, event),
      hasWithdrawals: memoryContext => historyLedger.hasWithdrawals(memoryContext),
      rejected: (memoryContext, texts) => historyLedger.rejected(memoryContext, texts),
      sourcesRejected: (memoryContext, refs) => historyLedger.derivedSourcesRejected(memoryContext, refs),
      conversationsDeleted: memoryContext => historyLedger.conversationsDeleted(memoryContext),
      resolveRun: (userId, projectId, runId) => projectId ? resolveLessonSourceRun(store, agentRuns, userId, projectId, runId) : Promise.resolve(null),
      // Raw provenance resolution is private to the fence; calling the filtered reader here would recurse.
      resolveMethod: async (userId, methodId) => (await productDatabase.query(
        `SELECT payload,project_id AS "projectId" FROM evimed_product.documents WHERE user_id=$1 AND kind='method' AND id=$2`,
        [userId, methodId])).rows[0] ?? null,
    });
  }
  if (feedbackEvents && productDocuments) feedbackEvents.memoryForgetReader = productDocuments.memoryForgetReader;
  const clinicalSegments = createClinicalSegments({ config, contexts: nativeMemoryContexts, admission: memoryAdmission,
    overlay: nativeMemoryOverlay, native: nativeMemory, store, runsOf: (project, sessionId) => agentRuns.conversationRuns(project, sessionId),
    transcript: (project, sessionId) => runtimeManager.sessionTranscript(project, sessionId, { wake: false }),
    firstRead: vcrPrivacyStore ? (userId, projectId, refs) => vcrPrivacyStore.firstClinicalRead(userId, projectId, refs) : null });
  nativeMemoryOverlay.externalAdmissionPolicy = async (userId, row) => {
    if (row.externalSource?.operation === 'clinical-segment') {
      const allowed = await clinicalSegments.authorize(userId, row);
      return { allowed, state: allowed ? null : 'suspended', reason: allowed ? null : 'segment_unavailable' };
    }
    if (!['ingest', 'remember'].includes(row.externalSource?.operation)) return { allowed: false, state: 'cancelled', reason: 'external_operation_unknown' };
    try {
      const user = await store.userById(userId);
      if (!user) return { allowed: false, state: 'cancelled', reason: 'account_unavailable' };
      const project = await store.requireProject(user, row.projectId ?? 'default');
      const rememberContext = await rememberAdmission({ native: nativeMemory, admission: memoryAdmission },
        { user, project, at: Date.parse(row.externalSource.saidAt), engineSessionId: row.externalSource.operation === 'ingest' ? row.engineSession : null });
      if ((rememberContext.projectCreatedAt ?? null) !== row.externalSource.projectCreatedAt) return { allowed: false, state: 'cancelled', reason: 'project_changed' };
      return { allowed: true, state: null, reason: null };
    } catch (error) {
      return { allowed: false, state: 'suspended', reason: error.details?.reason ?? error.code ?? 'memory_scope_denied' };
    }
  };
  nativeMemory.history = memoryHistory;
  if (memoryHistory) {
    memoryHistory.sweepMemory = scan => nativeMemory.sweepForgottenMemory(scan);
    // Withdrawal review is maintenance even when learning/new official promotion is disabled. This adapter never calls a model.
    const promotionReviews = officialPromotion ?? (officialPacks && productDocuments ? createOfficialPromotion({
      documents: productDocuments, officialPacks, facts: async () => ({}), judge: async () => null, established: async () => new Set(),
    }) : null);
    memoryHistory.reviewMethods = promotionReviews ? () => promotionReviews.reviewWithdrawnSources() : null;
  }
  nativeMemoryWorker.history = memoryHistory;
  nativeMemoryWorker.verification.history = memoryHistory;
  const sourceDeletionLedger = productDatabase ? new ConversationSourceDeletionLedger(productDatabase) : null;
  const sourceDeletion = sourceDeletionLedger ? new ConversationSourceDeletionService({ ledger: sourceDeletionLedger, runtime: runtimeManager,
    hostAdmission: (userId, id) => nativeMemoryOverlay.admission(userId, `host:${id}`, 1),
    recordIdForUri:nativeFileId,
    revisionSource:async(userId,revision)=>{
      const sessionId=await nativeMemoryOverlay.conversationOf(userId,revision.engineSession,revision.archiveUri);
      if(!sessionId)return revision.sourceProjectCreatedAt?{sessionId:null,projectId:revision.sourceProjectId??revision.projectId,projectCreatedAt:revision.sourceProjectCreatedAt}:null;
      const commit=revision.archiveUri?await nativeMemoryOverlay.commit(userId,revision.archiveUri):null;
      return {sessionId,projectId:revision.sourceProjectId??commit?.projectId??revision.projectId,projectCreatedAt:revision.sourceProjectCreatedAt??commit?.projectCreatedAt??null};
    },
    nativeRootsFor: async (project,frozen,identity)=>{
      if(!Array.isArray(frozen.copies))return null;
      const views=await nativeMemoryContexts.all(project.userId),roots=[];
      for(const copy of frozen.copies) {
        const view=copy.contextReference===null?views.find(item=>item.kind==='owned'):views.find(item=>item.namespaceId===copy.memoryNamespaceId);
        if(!view || view.ownerCreatedAt!==identity.accountCreatedAt || view.kind==='geo-project'&&(view.projectId!==project.id||view.policy.projectCreatedAt!==identity.projectCreatedAt))throw new HttpError(409,'memory_scope_denied','A proven source namespace cannot be resolved.');
        await nativeMemoryContexts.assertKnown(view);roots.push(view.userRoot);
      }
      return [...new Set(roots)];
    },
    contributionsFor: async row=>(await Promise.all((row.nativeRoots?.length?row.nativeRoots:row.memoryUserRoot?[row.memoryUserRoot]:[])
      .map(root=>nativeMemory.sourceHistoryContributions(row.userId,row.projectId,row.sessionIds,root,row.projectCreatedAt)))).flat(),
    prepareFence: async (project,sessionIds)=>{
      await nativeMemoryOverlay.migrate();
      if(memoryHistory) await memoryHistory.ensureSourceCopies(await nativeMemoryContexts.forProject(project));
      const runs=(await agentRuns.list(project)).filter(run=>sessionIds.includes(run.sessionId));
      return ()=>{for(const run of runs)runEvents.revoke(run.id);};
    },
    memoryRootFor: async project => nativeMemoryContexts ? (await nativeMemoryContexts.forProject(project)).userRoot : openVikingSessions.userRoot(project.userId),
    resolveProject: async row => store.requireProject(await store.userById(row.userId), row.projectId),
    removeHistory: async (project, row) => {
      sourceDeletion?.rememberFence(project,row.sessionIds);
      for(const run of await agentRuns.list(project))if(row.sessionIds.includes(run.sessionId))runEvents.revoke(run.id);
      if (nativeMemoryContexts && memoryHistory) {
        const deletionContext = await nativeMemoryContexts.forProject(project);
        for (const sessionId of row.sessionIds) await memoryHistory.removeConversation({ ...deletionContext, projectId: project.id, projectCreatedAt: row.projectCreatedAt }, sessionId);
        await productDatabase.withoutTransactionClient(() => memoryHistory.drainDeletes(project.userId));
        const owed = await productDatabase.query(`SELECT 1 FROM evimed_memory.history_chunks WHERE owner_id=$1 AND owner_created_at=$2
          AND project_id=$3 AND project_created_at=$4 AND session_id=ANY($5::text[]) AND state='withdrawn' AND cleaned_at IS NULL LIMIT 1`,
          [project.userId,row.accountCreatedAt,project.id,row.projectCreatedAt,row.sessionIds]);
        if (owed.rows.length) throw new HttpError(409,'memory_source_cleanup_busy','Conversation history cleanup is still pending.');
      }
      const history=await sourceDeletion.contributionsFor(row);
      await sourceDeletionLedger.rememberHistory(row,history);
      for(const contribution of history)await nativeMemoryOverlay.scrubLines(project.userId,contribution.uri,contribution.lines,{sourceDeleted:true});
      // Revoke private export bindings immediately, before the background cleanup can wait for an active project.
      if (capsuleTransferService) {
        const uris = await sourceDeletionLedger.hiddenMemoryUris(project.userId);
        const origins = await nativeMemoryOverlay.originsOf(project.userId, uris);
        const ids = history.flatMap(contribution=>contribution.recordIds);
        for (const uri of uris) {
          ids.push(nativeFileId(uri));
          for (const [print, origin] of origins.get(uri) ?? []) {
            if (origin.projectId !== project.id) continue;
            const source = await nativeMemoryOverlay.conversationOf(project.userId, origin.engineSession, origin.archiveUri);
            if (row.sessionIds.includes(source)) ids.push(`${nativeFileId(uri)}_${print.slice(0, 12)}`);
          }
        }
        await capsuleTransferService.revokeSourceRecords(project.userId, ids);
      }
    },
    removeDerived: async (project, row) => {
      if(!nativeMemory.configured)throw new HttpError(503,'memory_source_cleanup_unavailable','Native memory cleanup cannot be proved while the engine is unavailable.');
      // Idleness is looked at before the exclusive lease is taken: while that lease is live prompts are kept out, so a retry against an
      // account that is still working must not block it. It is looked at again under the lease, where it can no longer change by a prompt.
      const assertAccountIdle=async()=>{
        const owner=await store.userById(project.userId);
        if(!owner)throw new HttpError(409,'memory_source_cleanup_busy','The source owner cannot be verified.');
        for(const candidate of await store.listProjects(owner)) {
          const owned=await store.requireProject(owner,candidate.id);
          if(await runtimeManager.idleVerdict(owned)!=='idle' || await runtimeManager.hasRunningRuns(owned)!==false
            || await runtimeManager.pluginRuntimeBusy(owned)!==false || await runtimeManager.pluginService?.hasPendingPrompts(owned)!==false)throw new HttpError(409,'memory_source_cleanup_busy','Other account work is still using memory.');
        }
      };
      if (nativeMemory.configured) await assertAccountIdle();
      if (nativeMemory.configured) await withNativeMemoryWrite(productDatabase,project.userId,async()=>{
        await assertAccountIdle();
        const views=await nativeMemoryContexts.all(project.userId);
        for(const view of views)await nativeMemoryWorker.scanArchives(project.userId,{context:view});
        if((await productDatabase.query("SELECT 1 FROM evimed_memory.native_reset_tombstones WHERE user_id=$1 AND state IN ('open','unknown') LIMIT 1",[project.userId])).rows.length)throw new HttpError(409,'memory_source_cleanup_busy','A prior native reset has no terminal write proof.');
        if((await nativeMemoryOverlay.consolidationState(project.userId)).task)throw new HttpError(409,'memory_source_cleanup_busy','A native consolidation is still active or unknown.');
        if(await nativeMemoryOverlay.hasUnprovenNativeWrites(project.userId))throw new HttpError(409,'memory_source_cleanup_busy','A native extraction is still active or unknown.');
        const currentSource=await sourceDeletionLedger.get(project,row.rootSessionId);
        if(currentSource?.lineageRoots?.length)throw new HttpError(409,'memory_source_lineage_unverified','Native consolidation source lineage is unverified.');
        for(const nativeRoot of row.nativeRoots?.length?row.nativeRoots:row.memoryUserRoot?[row.memoryUserRoot]:[]) {
        const sourceView=views.find(view=>view.userRoot===nativeRoot);
        if(!sourceView)throw new HttpError(409,'memory_source_cleanup_busy','The frozen native namespace cannot be verified.');
        if(memoryHistory)await memoryHistory.ensureSourceCopies(sourceView);
        const commits=[];
        for(const sessionId of row.sessionIds)commits.push(...await nativeMemoryOverlay.commitsOfSession(project.userId,`dsh-${sessionId}`,{userRoot:nativeRoot}));
        const sourceScope=await nativeMemoryOverlay.conversationSourceScope(project.userId,project.id,row.sessionIds,nativeRoot,row.projectCreatedAt);
        for(const archiveUri of sourceScope.archiveUris){const copy=await nativeMemoryOverlay.commit(project.userId,archiveUri);if(copy)commits.push(copy);}
        const visited=new Set();
        for(let index=0;index<commits.length;index++) {
          const commit=commits[index];if(visited.has(commit.archiveUri))continue;visited.add(commit.archiveUri);
          // The replay chain is followed before a commit is judged; replayed and abandoned are terminal.
          if(commit.replayedAs){const replay=await nativeMemoryOverlay.commit(project.userId,commit.replayedAs);if(replay)commits.push(replay);}
          if((commit.state==='pending'||commit.state==='failed')&&!commit.nativeIngestedAt&&!commit.ingestedAt) {
            const task=commit.taskId?await sourceView.sessions.task(project.userId,commit.taskId):null;
            if(!task || !['completed','failed','cancelled','canceled'].includes(String(task.status).toLowerCase()))throw new HttpError(409,'memory_source_cleanup_busy','The source extraction has no terminal native proof.');
            // A task that ended failed or cancelled wrote no diff: there is nothing of it to remove, and it is terminal.
            // Only when it left no diff: a failed task that wrote one still needs its diff ingested (the worker does, as cleanup authority).
            if(['failed','cancelled','canceled'].includes(String(task.status).toLowerCase())&&await sourceView.sessions.read(project.userId,`${commit.archiveUri}/memory_diff.json`)===null)continue;
            throw new HttpError(409,'memory_source_lineage_unverified','The source extraction has no completed native ingestion receipt.');
          }
        }
        await nativeMemory.removeConversationSource(project.userId, project.id, row.sessionIds, { userRoot: nativeRoot,cleanedRevisionId:row.cleanedRevisionId,projectCreatedAt:row.projectCreatedAt });
        }
      },{exclusive:true});
      if (row.frozen.kind === 'host-admission') {
        await productDatabase.query(`DELETE FROM evimed_product.feedback_events WHERE user_id=$1 AND project_id=$2
          AND run_id=$3 AND trigger_kind='learning-evidence' AND detail ? 'externalTarget'`, [project.userId, project.id, row.rootSessionId]);
      }
      const owner = await store.userById(project.userId);
      for (const entry of await store.listProjects(owner)) await agentRuns.scrubWithdrawnRecall(await store.requireProject(owner, entry.id));
      const removedRuns = await agentRuns.removeConversationSource(project, row.sessionIds);
      for (const runId of removedRuns) preStopTranscripts.take(runId);
    },
  }) : null;
  runtimeManager.sourceDeletion = sourceDeletion;
  researchSessions.sourceDeletion = sourceDeletion;
  agentRuns.sourceDeletion = sourceDeletion;
  if (sourceDeletionLedger) agentRuns.recallCutoff = userId => sourceDeletionLedger.recallCutoff(userId);
  nativeMemory.sourceDeletion = sourceDeletion;
  nativeMemoryOverlay.sourceDeletion = sourceDeletion;
  const sourceDeletionRoutes = createConversationSourceDeletionRoutes({ store, service: sourceDeletion });

  // A runtime's recall of a subscribed zone is the frontier's too: an account outside its audience is offered nothing, as every zone route answers it.
  const recallSubscriptions = zoneSubscriptions?.enabled && frontier
    ? subscriptionsForAudience({ subscriptions: zoneSubscriptions, userById: userId => store.userById(userId), allows: user => frontier.service.allows(user) }) : null;
  async function acknowledgeResident(project, run, resident) {
    await resident.delivered();
    if (run.sessionId && resident.due && resident.text) {
      const operation = residentOperation(run.sessionId, recallDigest(resident.text), new Date().toISOString());
      await agentRuns.recordLearning(project, run.id, { recallOperations: [operation] }).catch(() =>
        securityAudit(config, 'run.resident.record', 'failed', { projectId: project.id, runId: run.id }));
    }
  }
  const memoryGatewayHandler = createMemoryGatewayHandler({
    config, runtimeManager, store, sessions: openVikingSessions, admission: memoryAdmission,
    personMessages: async (project, sessionId) => {
      const transcript = await runtimeManager.sessionTranscript(project, sessionId, { wake: false });
      return personDecisionMessages(transcript);
    },
    memoryContexts: nativeMemoryContexts, rememberJournal: nativeRememberJournal,
    historySecrets: memoryHistory?.secrets,
    historySearch: memoryHistory ? request => memoryHistory.search(request, { includeWithdrawn: true }) : null,
    sourceDeletion,
    recordDelivery: async ({ project, sessionId, startedAt, operation }) => {
      const run = recallRunAt(await agentRuns.list(project), sessionId, startedAt);
      if (run) await agentRuns.recordLearning(project, run.id, { recallOperations: [operation] });
    },
    sourceReceipt:async({user,project,sessionId,uris,context:sourceContext})=>{
      // Unbound/concurrent native reads remain an acceptance gap; never guess the latest run.
      if(!sessionId)return;
      const active=(await agentRuns.list(project)).filter(run=>run.sessionId===sessionId&&run.status==='running');
      if(active.length!==1)return;
      const files=await nativeMemory.files(user.id,{context:sourceContext,uris});
      const records=await nativeMemory.records(user.id,{files});
      const originalSources=records.map(record=>({id:record.id,contentDigest:record.contentHash,sourcePrivacy:record.sourcePrivacy,attribution:record.attribution}));
      if(originalSources.length)await agentRuns.recordLearning(project,active[0].id,{originalSources});
    },
    sourceReceiptFailed:async({project,sessionId})=>{
      if(!sessionId)return;
      const active=(await agentRuns.list(project)).filter(run=>run.sessionId===sessionId&&run.status==='running');
      if(active.length!==1)return;
      await agentRuns.recordLearning(project,active[0].id,{originalSources:[{id:'memory-receipt-unavailable',contentDigest:'0'.repeat(64),sourcePrivacy:{schemaVersion:1,classification:'unclassified',reasons:['source-receipt-unavailable']},attribution:{schemaVersion:1,origins:['unknown'],confirmed:false}}]});
    },
    overlay: nativeMemoryOverlay.configured ? nativeMemoryOverlay : null,
    // The capsule's half of a search (`memoryGateway.mjs`, item 9): the notes kept for the project, the packs in force, the zones it follows.
    capsuleSearch: capsuleService ? createNativeCapsuleSearch({ service: capsuleService, subscriptions: recallSubscriptions, contextItems }) : null,
    // The conversation's `forget` tool is the page's own deletion, by URI: the file, its revision, the rejection that keeps it away.
    memoryTool: nativeMemory,
  });
  // An attended turn of a native account is committed to the engine a few seconds after it ends (`nativeTurnCommit.mjs`):
  // the plugin commits only at a token threshold an ordinary conversation never reaches and when its session is disposed.
  // It goes through the gateway's own commit path, so the admission rule, the hourly bound and the ledger are the same.
  const engineDeferred = new NativeMemoryEngineDeferred({ config, overlay: nativeMemoryOverlay, sessions: openVikingSessions,
    admission: memoryAdmission, memorySettings, memoryContexts: nativeMemoryContexts, commit: memoryGatewayHandler.commitSession,
    project: async (userId, projectId) => {
      const user = await store.userById(userId);
      if (!user) return null;
      try { return await store.requireProject(user, projectId); }
      catch (error) { if (error instanceof HttpError && error.status === 404) return null; throw error; }
    },
    transcript: (project, sessionId) => runtimeManager.sessionTranscript(project, sessionId, { wake: false }),
  });
  nativeMemoryWorker.engineDeferred = engineDeferred;
  const nativeTurnCommit = new NativeTurnCommit({
    config, memorySettings, sessions: openVikingSessions, admission: memoryAdmission, memoryContexts: nativeMemoryContexts,
    conversations: { runsOf: (project, sessionId) => agentRuns.conversationRuns(project, sessionId) },
    commit: memoryGatewayHandler.commitSession,
    deferEngine: entry => engineDeferred.defer(entry),
    report: (line) => process.stderr.write(`${line}\n`),
  });
  const capsuleGatewayHandler = createCapsuleGatewayHandler({ sourceBound: config.memorySourceEnvelopeEnabled === true, contextPolicies: sharedContextPolicies, contextItems, runtimeManager, store, service: capsuleService,
    businessRateLimitsEnabled: config.businessRateLimitsEnabled,
    nativeRoutes: nativeInputRoute,
    // The recall tool answers with at most this many (review M6): five unless the model asks, and never more than the most.
    recallLimit: config.memoryRecallToolLimit, recallMaxLimit: config.memoryRecallToolMaxLimit,
    subscriptions: recallSubscriptions,
    // The resident block for a turn typed in the kernel's own composer, handed at the conversation's first step (`capsuleGateway.mjs`).
    // A turn the control plane dispatched carries the block in its prompt already, and a run it started itself is nobody's to be asked
    // a project card of: the ledger says which, by what the platform dispatched (`dispatchId`, `isPlatformStartedRun`).
    resident: memorySettings.configured ? nativeSessionResident({ residentProfiles, activeRuns: (project) => agentRuns.activeRuns(project), startedByPlatform: isPlatformStartedRun }) : null,
    clinicalContext: vcrPrivacyStore ? (identity, runs) => vcrPrivacyStore.hasClinicalContext(identity.userId, identity.projectId,
      runs.map(run => ({ sessionId: run.sessionId, runId: run.id }))) : null,
    // Whose conversation a runtime's recall is (capsuleGateway.mjs): the
    // project's running runs, each conversation's own state, and the run
    // ledger line that records what it was handed.
    sessions: memorySettings.configured ? {
      running: (_user, project) => agentRuns.activeRuns(project),
      state: (userId, projectId, sessionId) => memorySettings.sessionState(userId, projectId, sessionId),
      // The researcher's own switches, which the capsule half of a recall and a note honour as the records half does.
      paused: (userId, projectId, sessionId) => memoryPausedFor(memorySettings, userId, projectId, sessionId),
      // What a conversation's own state adds at its first step: the capability it is bound to (a conversation typed in the
      // kernel's frame passes through no dispatch, so this is where it learns the binding — `boundConversationNote`), and the
      // pack a 「试用一次」 conversation is trying. An unreadable scope must never
      // turn a selected library into permission to read the whole knowledge base.
      notes: async (userId, projectId, sessionId) => {
        /** @type {string[]} */
        let fromCard = [];
        const bound = await (async () => {
          const owner = await store.userById(userId);
          if (!owner) return null;
          const project = await store.requireProject(owner, projectId);
          // A turn the control plane dispatched already carries the instruction in its own context; said twice it is only longer.
          const dispatched = (await agentRuns.activeRuns(project)).some((/** @type {any} */ run) => run.sessionId === sessionId && run.dispatchId);
          const session = await researchSessions.get(project, sessionId);
          // A conversation that began from an evidence card is told, out of the researcher's sight, what the card's quote is
          // (`EVIDENCE_ORIGIN_NOTE`); the draft the researcher reads no longer says it.
          fromCard = await evidenceOriginNotes(evidencePublish?.origins, project, session ?? { sessionId });
          return [dispatched ? null : boundConversationNote(session, await agentRegistry),
            await sourceConversationContext(sourceService, project, session, true, (await sharedKnowledgeContext?.forProject(project)) ?? {})].filter(Boolean).join("\n") || null;
        })().catch(() => SOURCE_SCOPE_UNAVAILABLE_CONTEXT);
        return [...(bound ? [bound] : []), ...fromCard, ...await sessionDispatchNotes({ memorySettings, capsules: capsuleService }, userId, projectId, sessionId).catch(() => [])];
      },
      recordDelivery: (project, runId, operation) => agentRuns.recordLearning(project, runId, { recallOperations: [operation] }),
      recordRecall: (project, runId, items) => agentRuns.recordLearning(project, runId, {
        appendRecalledMemories: items.map((item) => (item.source === "capsule"
          ? { id: `capsule:${item.id}`, kind: item.factKind ?? "capsule", scope: "capsule" }
          : { id: item.id, kind: item.kind ?? "note", scope: item.scope ?? "user" })),
      }),
    } : null });
  // 「记忆地图」: one read-only document assembled from independent sources, the topics a model groups the memories into, and the
  // links the memory drawer shows. The account is drawn from its memory files; the compiled graph of the knowledge base comes from the ledger's mirror.
  // Without the memory engine there is nothing to draw of memory, and the map is its documents and methods.
  const accountMemoryRecords = config.memoryEngineEnabled ? async (/** @type {string} */ userId) => (await nativeMemory.mapMemories(userId)).records : null;
  const memoryTopics = memorySettings.configured ? new MemoryTopics(config, memorySettings, { usageLedger, accountRecords: accountMemoryRecords }) : null;
  const memoryMapRoutes = createMemoryMapRoutes({
    config, memorySettings, store, context, decodeRouteComponent, audit, topics: memoryTopics,
    isInternalProject: internalFor,
    sources: [
      createNativeMemorySource({ readMemories: config.memoryEngineEnabled ? (request) => request.memo("native-memories", () => nativeMemory.mapMemories(request.user.id)) : null }),
      // The documents the memories name that the listed page does not hold (`sources` of the same read the memory source made).
      createDocumentsSource({ sources: sourceService,
        namedSources: config.memoryEngineEnabled ? async (userId) => (await nativeMemory.mapMemories(userId)).sources : null }),
      createMethodsSource({ learning: learningService }),
      // The notes in the account's own capsule (what a conversation noted, each labelled with its project), memories to the person, for both engines.
      createCapsuleNotesSource({ capsules: capsuleService }),
      // The compiled graph and wiki of the project the map is drawn for, read from the ledger's mirror (knowledgePageService.fetchProducts).
      createKnowledgeGraphSource({ fetchProducts: (request) => (knowledgePages ? knowledgePages.fetchProducts(request) : Promise.resolve(null)) }),
      // The learned methods' events, which the dashboard's change chart counts beside the memories'.
      createActivitySource({ learning: learningService }),
      createTopicsSource({ topics: memoryTopics, accountRecords: accountMemoryRecords }),
    ],
    edgeCorrections: new MapEdgeCorrections({ database: productDatabase }),
    accountRecords: accountMemoryRecords,
    nativeLinks: config.memoryEngineEnabled ? createNativeRecordLinks({ nativeMemory }) : null,
  });
  const revisionGatewayHandler = createRevisionGatewayHandler({ runtimeManager, store, agentRuns });
  const resultGatewayHandler = createResultGateway({ runtimeManager, store, service: resultReplays, agentRuns, lineage: resultLineage,
    resolveSession: (project, sessionId) => runtimeEventPump.sessionOwner(project, sessionId) });
  // The run ledger lets a conversation's `researcher_confirmed` stand only on the researcher's own words (C-07).
  const dataSemanticsGatewayHandler = createDataSemanticsGateway({ config, runtimeManager, store, service: dataSemantics, agentRuns });
  const toolUniverseGatewayHandler = createToolUniverseGateway({ config, runtimeManager, store });
  const assertVcrCloudAccess = vcrPrivacyStore ? createVcrCloudEgress({ store: vcrPrivacyStore, destinations: () => vcrCloudDestinations(config),
    resolveSession: createVcrSessionResolver({ sourceProject, agentRuns }),
    deployment: () => deploymentCloudPermission(config),
  }) : null;
  const modelGatewayHandler = createModelGatewayHandler(config, runtimeManager, {
    pasteRangeIndex,
    fetchImpl: overrides.modelGatewayFetch ?? globalThis.fetch,
    assertModelAccess: assertVcrCloudAccess,
    usageLedger,
    attributeRun,
    runPurpose,
    serviceCaller: openVikingModelCaller,
    onModelCall: typeof overrides.modelGatewayOnCall === 'function' ? overrides.modelGatewayOnCall : null,
  });
  // A specialist engine's spend, reported by its adapter when a job ends (X1
  // purpose `engine`): the runtime calls engines directly, so this is the one
  // place the control plane hears that a job finished.
  const engineUsageHandler = createEngineUsageHandler({ config, usageLedger, attributeRun });
  // An engine job's credential for the model gateway, asked for by its
  // adapter at admission (gap E4; OPEN_SCIENCE_ENGINE_MODEL_GATEWAY_ENABLED).
  const engineModelTokenHandler = createEngineModelTokenHandler({ config, runtimeManager, attributeRun,
    resolveExecutionContext: createEngineExecutionContextResolver({ config, store, agentRuns, runtimeManager }),
  });
  // The evaluation corpus needs both arms to see byte-identical upstream
  // answers, so the gateway's fetch is replaceable by a fixture reader. Neither
  // knob is set in production, and setting the replay one makes a miss a named
  // failure rather than a live request.
  const gatewayFetch = resolveGatewayFetch(process.env, overrides.publicSourceFetch ?? globalThis.fetch);
  // Web reading (plan §3.5): the gateway's web-read mode, a browser behind it
  // for pages drawn in script (webRender.mjs picks the deployment's own or
  // AgentBay's), the parser for PDFs.
  // One transport for every page and document the gateway reads off an
  // arbitrary public host: pinned to checked addresses (webReadNetwork.mjs),
  // and the fixture reader in the evaluation corpus's modes.
  const webTransport = overrides.webReadTransport ?? webReadTransportFor(process.env, gatewayFetch);
  if (skillLibraryService) {
    const repositoryImport = new PersonalSkillRepositoryImport({ transport: webTransport, skills: skillLibraryService });
    skillLibraryService.repositoryPreview = (user, body) => repositoryImport.preview(user, body);
  }
  // DeepSeek's Search and Fetch (2026-10-17): one client for the process, because its pacers are the account's rate.
  // Search is the web-search gateway's engine; Fetch is web_read's second reader. Booked like a model call.
  const deepseekTools = createDeepSeekTools(config, {
    fetchImpl: overrides.deepseekToolsFetch ?? globalThis.fetch,
    usageLedger,
    attributeRun,
  });
  const webReader = createWebReader(config, {
    transport: webTransport,
    renderer: overrides.webRenderer ?? createConfiguredWebRenderer(config),
    documentParser,
    // An old Excel sheet, RTF or EPUB a run reads from the web: the knowledge engine's parsers, as the knowledge base reads them.
    engineParser: config.ovKnowledgeEnabled === true && openVikingResources.configured
      ? (userId, file) => openVikingResources.parseWithEngine(userId, file) : null,
  });
  const publicSourceGatewayHandler = createPublicSourceGatewayHandler(config, runtimeManager, {
    fetchImpl: gatewayFetch,
    // An open-access PDF sits on whichever publisher Unpaywall names, so it
    // is fetched like a web page: over the pinned transport.
    pdfTransport: webTransport,
    connectorCredentials,
    webReader,
    deepseekTools,
    documentParser,
    // What a run preserved becomes a knowledge-base source the way an upload
    // does (`writeProjectUpload`), re-verified against its capture manifest on
    // the way; off wherever source intake is (`sourceService`).
    sourceIntake: sourceService ? createSourceIntakeHandoff({
      context: async identity => {
        const user = await store.userById(identity.userId);
        if (!user) throw new HttpError(404, "project_not_found", "Project not found.");
        return { user, project: await store.requireProject(user, identity.projectId) };
      },
      read: (project, relativePath) => sourceCapture(project, relativePath, config.maxFileBytes),
      write: (ctx, rel, buffer) => writeProjectUpload({ config, ...ctx }, { root: "base", rel, buffer }),
    }) : null,
    preparePdfCapture: hostedExtensions ? async principal => {
      try { return await hostedExtensions.documents.prepareCapture(principal); }
      catch (error) {
        await securityAudit(config, "extension.document.prepare", "unavailable", { userId: principal.userId, projectId: principal.projectId, code: error?.code ?? "product_state_unavailable" });
        return null;
      }
    } : null,
    capturePdf: hostedExtensions ? async (principal, bytes, provenance, captured, validateCurrent) => {
      try { return await hostedExtensions.documents.capturePdf(principal, bytes, provenance, captured, validateCurrent); }
      catch (error) {
        await securityAudit(config, "extension.document.capture", "unavailable", { userId: principal.userId, projectId: principal.projectId, code: error?.code ?? "product_state_unavailable" });
        return null;
      }
    } : null,
  });
  const connectorCredentialGatewayHandler = createConnectorCredentialGatewayHandler({ runtimeManager, store: connectorCredentials });
  const webSearchService = createWebSearch(config, {
    fetchImpl: overrides.webSearchFetch ?? globalThis.fetch,
    // DeepSeek's search is paid per request, booked like the kernel's calls.
    usageLedger,
    attributeRun,
    deepseekTools,
  });
  webSearchRef.service = webSearchService;
  const webSearchGatewayHandler = createWebSearchGatewayHandler(config, runtimeManager, { service: webSearchService });
  const geoProbeGatewayHandler = createGeoProbeGatewayHandler(config, runtimeManager, {
    fetchImpl: overrides.geoProbeFetch ?? globalThis.fetch,
    // The module's own admission, as the GEO gateway below is given it.
    geo,
    // The tasks the host accepts for a runtime are recorded, and every task outcome is counted with the measurement queue's
    // (`open_science_geo_probe_tasks_total`; the state is set when the module's worker is composed, below).
    requests: geo?.probeRequests ?? null,
    onProbeTask: (outcome) => countProbeTask(geo?.measureState, outcome),
  });
  // rt: the same gateways at https://<domain>/runtime-gateway/… for a runtime
  // outside this host (plan §3.1 #5).
  const runtimeGatewayEntry = createRuntimeGatewayEntry({ config, runtimeManager });
  // Retraction and correction notices on cited sources (plan §3.9), for the
  // 「依据」 popover; off leaves the source cards without them.
  const sourceUpdates = config.sourceUpdatesEnabled === false ? null : createSourceUpdateLookup({
    userAgent: webReadUserAgent(config),
    timeoutMs: config.sourceUpdatesTimeoutMs,
    // Crossref's polite pool: the deployment's contact address, the one
    // Unpaywall already gets for the same courtesy.
    mailto: config.publicSourceCredentials?.unpaywall ?? null,
    fetchImpl: overrides.sourceUpdatesFetch ?? globalThis.fetch,
    // Every answer is written to the source-change record and read from it first.
    changes: sourceChanges,
  });
  sourceChanges?.useLookup(sourceUpdates);
  const resultSourceUpdatesRoutes = createResultSourceUpdatesRoutes({ store, results: resultProvenance,
    lookup: sourceUpdates, impacts: resultImpacts, maxJsonBytes: config.maxJsonBytes });
  const conversationSourceScope = async (identity, sessionId) => {
    // Only the native tool wrapper supplies session context. Missing context is never a route around a selected conversation.
    const user = await store.userById(identity.userId);
    const project = await store.requireProject(user, identity.projectId);
    return resolveConversationSourceScope(researchSessions, project, sessionId);
  };
  const knowledgeSearch = createKbSearchService(config, { index: kbIndex,
    goalStatus: async (identity, sessionId, query, limit) =>
      (await goalStatus(identity.userId,identity.projectId,sessionId,query,limit)).map(item => item.record),
    ...(sharedKnowledgeContext ? { contextFor: identity => sharedKnowledgeContext.forWorkload(identity) } : {}),
    sourceScope: conversationSourceScope,
  });
  const kbSearchGatewayHandler = createKbSearchGatewayHandler(config, runtimeManager, { index: kbIndex, search: knowledgeSearch });
  const kbSearchRoutes = createKbSearchRoutes({ store, search: knowledgeSearch });
  const kbBrowseGatewayHandler = createKbBrowseGatewayHandler(config, runtimeManager, { resources: openVikingResources,
    ...(sharedKnowledgeContext ? { contextFor: identity => sharedKnowledgeContext.forWorkload(identity) } : {}),
    sources: sourceService, library: libraryService, titleOf: (source) => projectSourceManifestRecord(source).display.title,
    sourceScope: conversationSourceScope,
    compiledScope: (identity, target) => knowledgePages.browseEligibility(identity.userId, identity.projectId, target.root, target.path),
  });
  // `frontier_search`: the page's own list, read for the runtime's account;
  // with the module off it answers `frontier_disabled` (frontierGateway.mjs).
  const frontierGatewayHandler = createFrontierGatewayHandler(config, runtimeManager, {
    service: frontier?.service ?? null,
    // Hot-event topics ride beside the items, as an index (c2-leads 2026-10-25).
    topics: frontier?.service ? ((/** @type {any} */ frontierService) => ({ search: (/** @type {any} */ user, /** @type {any} */ request) => frontierService.searchTopics(user, request) }))(frontier.service) : null,
    // A search may name a topic zone of 「证据专区」 (by id or slug) and read only its items.
    zones: evidenceZoneReads ? { resolve: (/** @type {any} */ user, /** @type {string} */ ref) => evidenceZoneReads.resolveZone(user, ref) } : null,
    report: (code) => process.stderr.write(`frontier search: ${code}\n`),
  });
  // `geo_read` / `geo_write` / `social_posts_search`: the GEO project the
  // runtime's own project is; off, they answer `geo_disabled` (geoGateway.mjs).
  // 「虚拟临床研究」's runtime channel: the token decides the account and the study,
  // a read answers aggregates and structure only, and a write refuses item by
  // item (build plan §11.2 layer 3).
  const vcrUploadReceipts = vcr && productDocuments ? createVcrUploadReceipts({ documents: productDocuments, sources: sourceService, resolveProject: sourceProject,
    write: (project, relative, bytes) => withProjectStorageMutation(project, async () => {
      const full = resolveScopedPath(project.baseDir, relative);
      await assertProjectCapacity(project, full, bytes.length, config);
      await writeFileAtomicNoFollow(project.baseDir, full, bytes, { mode: 0o600 });
    }),
    // The original of a large binary record is a clone of the file the upload just wrote (copy-on-write where the filesystem has it); the storage quota counts it as a file of its own.
    clone: (project, relative, source, size) => withProjectStorageMutation(project, async () => {
      const full = resolveScopedPath(project.baseDir, relative);
      await assertProjectCapacity(project, full, size, config);
      await cloneFileNoFollow(project.baseDir, source, full);
    }) }) : null;
  if (vcr?.recordsOriginals) vcr.recordsOriginals.receipts = vcrUploadReceipts;
  if (vcr && vcrUploadReceipts) vcr.dataIntake = createVcrDataIntake({ store: vcr.store, dataStore: vcr.dataStore, dataPlane: vcr.dataPlane,
    sources: vcrUploadReceipts, resolveProject: sourceProject, recordsImport: vcr.recordsImport,
    sourceScope: origin => conversationSourceScope(origin, origin.rootSessionId) });
  if (vcr) vcr.patientContext = createVcrPatientContext({ store:vcr.store,dataStore:vcr.dataStore,dataPlane:vcr.dataPlane,documents:vcr.documents,
    sources:sourceService, uploadReceipts:vcrUploadReceipts, documentJobs:vcr.patientDocuments, subjectKnown:vcr.subjectKnown,
    isHumanMessage: async (origin,message) => (await agentRuns.list(await sourceProject(origin))).some(run => run.sessionId === origin.rootSessionId
      && run.automated !== true && (Number.isSafeInteger(message.turnStartSeq) && run.nativeTurn?.startSeq === message.turnStartSeq
        || message.sourceRequestId && run.kernelRequestIds?.includes(message.sourceRequestId))),
    transcript:async (origin,options={}) => runtimeManager.sessionTranscript(await sourceProject(origin),origin.rootSessionId,{wake:false,...options}) });
  // A deployment owns the exact first-party release. An absent optional catalogue leaves generic work usable.
  let patientMatchingCatalogue = null;
  try { patientMatchingCatalogue = overrides.patientMatchingCatalogue ?? loadPatientMatchingDeployment(config); }
  catch { process.stderr.write('patient matching: patient_matching_catalogue_unavailable\n'); }
  const patientMatchingLifecycle = vcr && productDatabase && pluginService && patientMatchingCatalogue ? new PatientMatchingLifecycleService(productDatabase, {
    config, catalogue: patientMatchingCatalogue, runtime: runtimeManager, plugins: pluginService,
    access: (user, projectId, options) => extensionAccess.project(user, projectId, options),
    ledgerBusy: async project => (await agentRuns.list(project)).some(run => ['running','queued'].includes(run.status))
      || (await productDatabase.query("SELECT 1 FROM evimed_product.jobs WHERE user_id=$1 AND project_id=$2 AND kind='patient-matching-continuation' AND status IN ('queued','running') LIMIT 1",[project.userId,project.id])).rows.length>0,
    workerImageIdentity: async () => (await runtimeManager.inspectPatientMatchingWorker()).imageId,
  }) : null;
  const patientMatchingLifecycleWorker = patientMatchingLifecycle ? new PatientMatchingLifecycleWorker({service:patientMatchingLifecycle}) : null;
  // A runtime's start is where a project first meets matching: a project whose owner never chose gets the default release queued here
  // (applied once the project is idle), and this start mounts only what was already proven.
  const patientMatchingInternal = (/** @type {any} */ project) => isInternalProjectOf(config, project.userId, project.id);
  const ensurePatientMatchingDefault = (/** @type {any} */ project) => patientMatchingLifecycle?.ensureDefault(project, { internal: patientMatchingInternal })
    .catch((/** @type {any} */ error) => { process.stderr.write(`patient matching: default install ${error?.code ?? 'failed'}\n`); return false; }) ?? Promise.resolve(false);
  runtimeManager.patientMatchingGenerationResolver = patientMatchingLifecycle?.catalogue.size ? project => { void ensurePatientMatchingDefault(project); return patientMatchingLifecycle.selectForRuntime(project); } : null;
  /** @type {any} */ let patientMatchingAdapter = null;
  /** @type {PatientMatchingContinuation|null} */ let patientMatchingContinuation = null;
  const patientMatchingModels = createPatientMatchingModelPorts({config,usageLedger,
    authorize: async (envelope, action) => {
      if(!patientMatchingAdapter) throw new HttpError(503,'patient_matching_unavailable','Patient matching is unavailable.');
      const actor=await patientMatchingAdapter.authorizeModel(envelope,action);
      await assertVcrCloudAccess?.({...actor,sessionId:envelope.origin.rootSessionId},{input:envelope.input});
      await createVcrCloudEgress({store:vcr.store,resolveSession:async()=>envelope.origin.rootSessionId,destinations:()=>[action.destination],deployment:()=>deploymentCloudPermission(config)})({...actor,sessionId:envelope.origin.rootSessionId},{input:envelope.input});
      return actor;
    } });
  let patientMatchingIndex = overrides.patientMatchingIndex ?? null;
  if(!patientMatchingIndex && productDatabase && config.patientMatchingTrialIndexManifest) {
    const resourceReady=createPatientMatchingTrialResource({manifestPath:config.patientMatchingTrialIndexManifest,database:productDatabase,models:patientMatchingModels,
      authorize:envelope=>patientMatchingAdapter.authorizeModel(envelope)}).catch(()=>{process.stderr.write('patient matching: patient_matching_index_resource_unavailable\n');return null;});
    patientMatchingIndex={query:async envelope=>(await resourceReady)?.query(envelope)??{status:'unsupported',summary:'The matching index resource is unavailable.',data:{code:'patient_matching_index_resource_unavailable'},artifacts:[]}};
  }
  if(vcr && productDocuments) {
    const calculate=createPatientMatchingWorkerClient({socketPath:config.patientMatchingWorkerSocket,tokenFile:config.patientMatchingWorkerTokenFile});
    patientMatchingAdapter=createPatientMatchingHostAdapter({vcr,documents:productDocuments,config,modelPorts:patientMatchingModels,indexPorts:patientMatchingIndex,
      calculate:async(input,options)=>{await runtimeManager.inspectPatientMatchingWorker();return calculate(input,options);},
      knowledge:createPatientMatchingKnowledge({sources:sourceService,index:kbIndex,sourceScope:origin=>conversationSourceScope(origin,origin.rootSessionId)}),
      discover:joinableDiscovery(createPatientMatchingDiscovery({vcr,models:patientMatchingModels,index:patientMatchingIndex,jevEnabled:config.patientMatchingJevEnabled,depth:config.patientMatchingDiscoveryDepth,jevDepth:config.patientMatchingJevDepth,rankView:config.patientMatchingRankView,assertCurrent:envelope=>patientMatchingAdapter.authorizeModel(envelope)}),
        {waitMs:config.patientMatchingDiscoveryWaitMs,runMs:config.patientMatchingDiscoveryRunMs,report:outcome=>process.stderr.write(`patient matching discovery: ${outcome}\n`)}),
      onPending:(origin,taskId)=>patientMatchingContinuation?.enqueue(origin,taskId),
      onCancel:async(origin,taskId)=>runtimeManager.cancelPatientMatchingTask(await sourceProject(origin),taskId) });
    patientMatchingContinuation=new PatientMatchingContinuation({jobs:productJobs,documents:productDocuments,adapter:patientMatchingAdapter,
      allowed:async origin => {
        const project=await sourceProject(origin),descriptor=await patientMatchingDispatchDescriptor({lifecycle:patientMatchingLifecycle,runtime:runtimeManager,project});
        return descriptor?.generation===origin.pluginGeneration;
      },
      resolve:async origin=>{
        const user=await store.userById(origin.userId),project=await sourceProject(origin);
        if(!user || !await researchSessions.get(project,origin.rootSessionId))throw new HttpError(404,'patient_matching_origin_unavailable','The original conversation is unavailable.');
        return {user,project,sessionId:origin.rootSessionId};
      },runs:project=>agentRuns.list(project),
      dispatch:async(continuationContext,request)=>{
        const continuation=patientMatchingContinuationOptions({runs:await agentRuns.list(continuationContext.project),conversation:await researchSessions.get(continuationContext.project,request.sessionId),
          sessionId:request.sessionId,originRunId:request.options.originRunId,text:request.text});
        return dispatchChannelRun(continuationContext.user,continuationContext.project,request.sessionId,request.dispatchId,request.text,{...request.options,...continuation});
      },notify:async(origin,taskId)=>{await notificationService?.create(origin.userId,{noticeType:'notify',projectId:origin.projectId,title:'患者匹配需要继续',body:'已保存当前结果，可回到原对话继续。',source:{type:'thread',id:origin.rootSessionId},idempotencyKey:`matching-attention:${taskId}`});},
      report:code=>process.stderr.write(`patient matching continuation: ${code}\n`),
    });
    // Gate G1 (2026-11-08): a project-scoped study's matching runs on the plugin in the study's own conversation, as a conversation study's
    // does; only a deployment without the plugin's catalogue (no dispatch descriptor) keeps the batch judge.
    installPatientMatchingLegacyBridge({vcr,adapter:patientMatchingAdapter,documents:productDocuments,resolveOrigin:async study=>{
      const sessionId=study.scope==='conversation'?study.conversationSessionId:(await resolveStudyConversation(study,{create:true}).catch(()=>null))?.sessionId;
      if(!sessionId)return null;
      const project=await sourceProject({userId:study.userId,projectId:study.projectId});
      await ensurePatientMatchingDefault(project);
      const descriptor=await patientMatchingDispatchDescriptor({lifecycle:patientMatchingLifecycle,runtime:runtimeManager,project});
      const original=(await agentRuns.list(project)).find(run=>run.sessionId===sessionId);
      return descriptor?{userId:study.userId,projectId:study.projectId,rootSessionId:sessionId,pluginGeneration:descriptor.generation,runId:study.executionOrigin?.runId??original?.id??null}:null;
    }});
  }
  const patientMatchingGatewayHandler=createPatientMatchingGatewayHandler(config,runtimeManager,{vcr,adapter:patientMatchingAdapter,
    resolveInvocation:async(identity,request)=>{
      const project=await sourceProject(identity);return verifyPatientMatchingInvocation({request,project,runtimeManager,
        resolveSession:(ownedProject,id)=>runtimeEventPump.sessionOwner(ownedProject,id),runs:async()=>(await agentRuns.list(project)).filter(run=>run.status==='running'),
        resolveTool:async(ownedProject,name)=>patientMatchingLifecycle?.resolveTool(ownedProject,name),authenticatedUserId:String(identity.userId),adoptionWaitMs:config.vcrRunAdoptionWaitMs});
    },report:code=>process.stderr.write(`patient matching gateway: ${code}\n`)});
  const patientMatchingRoutes=createPatientMatchingRoutes({store,lifecycle:patientMatchingLifecycle,access:(user,projectId,options)=>extensionAccess.project(user,projectId,options)});
  const vcrGatewayHandler = createVcrGatewayHandler(config, runtimeManager, {
    vcr,
    resolveStudyConversation,
    resolveInvocation: async (identity, header, operation, body) => {
      const project = await sourceProject(identity);
      return verifyVcrInvocation({ header, operation, body, project, runtimeManager,
        assertResearchPluginSelection: async pluginId => {
          if (!hostedExtensions) throw new HttpError(403, 'extension_access_denied', 'The research extension is unavailable.');
          await hostedExtensions.generations.operationIdentity({ id: String(identity.userId) }, project.id, pluginId, identity.jti);
        },
        resolveSession: (ownedProject, sessionId) => runtimeEventPump.sessionOwner(ownedProject, sessionId),
        runs: async () => (await agentRuns.list(project)).filter(run=>run.status==="running"),adoptionWaitMs:config.vcrRunAdoptionWaitMs,readBenchmark:readVcrBenchmarkFile,authenticatedUserId:String(identity.userId) });
    },
    report: (code) => process.stderr.write(`vcr gateway: ${code}\n`),
    // Full authenticated originals, bounded to the native root conversation.
    readPersonMessages: async (study, sessionId) => {
      const project = await sourceProject({ userId: study.userId, projectId: study.projectId });
      const [transcript, runs] = await Promise.all([
        runtimeManager.sessionTranscript(project, sessionId, { wake: false, maxPages: 4 }),
        agentRuns.conversationRuns(project, sessionId),
      ]);
      return vcrOriginalHumanMessages({ sessionId, transcript, runs });
    },
    readProducerRun: async (study, runId) => {
      const project = await sourceProject({ userId: study.userId, projectId: study.projectId });
      const run = (await agentRuns.list(project)).find(row => row.id === runId);
      return run ? { id: run.id, sessionId: run.sessionId ?? null, agentId: run.agentId ?? null, model: run.model ?? null,
        personalSkills: run.personalSkillGeneration ?? null,
        methods: run.methodsLoaded ?? [] } : null;
    },
  });
  const geoGatewayHandler = createGeoGatewayHandler(config, runtimeManager, {
    geo, report: (code) => process.stderr.write(`geo gateway: ${code}\n`),
  });
  // 「循证 GEO」's moving parts, composed into the slots the routes read at
  // request time: the market's hooks (C), the orchestrator (F) that dispatches
  // runs inside the GEO project and enqueues the measurement's rounds (B), the
  // exporter, and one worker whose loops are B's, C's and F's ticks. Off, none
  // of it exists.
  if (geo && productDatabase) {
    const geoParts = geo;
    const geoTimeZone = String(config.geoTimeZone || "Asia/Shanghai");
    const geoAudit = (/** @type {string} */ event, /** @type {string} */ status, /** @type {Record<string, any>} */ details) => securityAudit(config, event, status, details);
    const notifier = createGeoNotifier({ notifications: notificationService, store: geoParts.store, config, audit: geoAudit });
    const marketClient = overrides.mediaMarketClient ?? createMediaMarketClient(config, overrides.mediaMarketFetch ? { fetchImpl: overrides.mediaMarketFetch } : {});
    const inclusion = inclusionEnabled(config, marketClient) ? new GeoInclusionClient({ market: marketClient, config }) : null;
    geoParts.service.inclusion = inclusion;
    /** The reviewed file behind an article, read from its project's workspace (what the market sends). @param {any} article @param {any} geoProject */
    const articleBody = async (article, geoProject) => {
      const owner = await store.userById(geoProject.userId);
      if (!owner || !article?.path) throw new HttpError(404, "geo_article_not_found", "The article's file is not available.");
      const project = await store.requireProject(owner, geoProject.projectId);
      if (article.currentResultVersionId && geoArticleResults) {
        const read = await geoArticleResults.readVersion(project, article.currentResultVersionId);
        if (read.version.digest !== article.contentSha256) throw new HttpError(409, "geo_article_bytes_changed", "Article version changed.");
        return { markdown: read.text, sourceDigest: read.version.digest };
      }
      const file = resolveScopedPath(project.workspaceDir, article.path);
      return { markdown: String(await readFileNoFollow(project.workspaceDir, file, "utf8")) };
    };
    const marketDeps = {
      judgeService,
      catalogueJudgeContext: () => ensureEvidenceProject(store),
      store: new GeoMarketStore(productDatabase), market: marketClient, webReader, articleBody, config, timeZone: geoTimeZone,
      // What a person's skips and swapped sources do to a plan: the project's derived actions' own verdicts, the page's.
      placementChoices: (/** @type {any} */ geoProject) => geoParts.service.spine.choiceEffects(geoProject),
      // The bytes the delivery gate graded for an article's file, to hold a send to them (M-10); null where the receipt cannot say.
      gradedSha256: (/** @type {any} */ article, /** @type {any} */ geoProject) => geoParts.gradedSha256(geoProject,
        { runId: article?.runId ?? null, deliverableId: article?.deliverableId ?? null, path: article?.path ?? "" }),
      notify: (/** @type {any} */ event) => notifier.textChanged(event),
      alertOperator: (/** @type {any} */ event) => notifier.alertOperator(event),
    };
    /** @type {GeoOrchestrator | null} */
    let orchestrator = null;
    const geoLearning = createGeoLearningSignals({ database: productDatabase, signals: () => evolutionSignalStore, sourceChanges });
    const measureDeps = {
      judgeService,
      store: new GeoMeasureStore(productDatabase, {policies:evolutionModulePolicies}), config, usageLedger, inclusion, state: geoMeasureState(),
      learning: geoLearning,
      notify: (/** @type {any} */ event) => notifier.measurement(event),
      alertOperator: (/** @type {any} */ event) => notifier.alertOperator(event),
      // A measured round moves its project on now rather than at the next tick.
      onRoundMeasured: (/** @type {{ geoProjectId: string }} */ round) => { void orchestrator?.advance(round.geoProjectId).catch(() => {}); },
      // Whether a link an answer cites exists, and the page's text (`OPEN_SCIENCE_GEO_LINK_CHECK_ENABLED`): a page read through the
      // web reader, which honours robots.txt and paces per site. Only a page that is gone is `exists: false`; any other failure is
      // unknown and leaves the citation unchecked.
      linkChecker: config.geoLinkCheckEnabled ? async (/** @type {string} */ link) => {
        try {
          const page = await webReader.read(link, { signal: AbortSignal.timeout(30_000) });
          return { exists: true, text: String(page?.text ?? "") };
        } catch (error) {
          if (/** @type {any} */ (error)?.code === "web_read_not_found") return { exists: false };
          throw error;
        }
      } : null,
    };
    geoParts.service.diagnosisReview = createGeoDiagnosisReview({ database: productDatabase, store: measureDeps.store, config, usageLedger, learning: geoLearning });
    geoParts.measureState = measureDeps.state;
    // What the monitoring view says of a paused measurement: the breaker and the host pause of this process's probe loop.
    geoParts.service.probeState = () => measureDeps.state;
    // The market's read-only ranking beside an action: the function the market places by, over the same rows (nothing is ordered by asking).
    geoParts.service.spine.placementPreview = (/** @type {any} */ input) => previewGeoOutlets(marketDeps, input);
    geoParts.service.recheckActionSource = (domain, beforeRead, signal) => recheckSelectedDomain(marketDeps, domain, beforeRead, signal);
    // The platform's own medication-question bank (flywheel F22): composed only with its lever on, beside the module. It is the module's
    // own daily loop (below) and the topic selector's observed errors; with the lever off there is nothing of it.
    if (config.geoQuestionBankEnabled) {
      geoParts.questionBank = createGeoQuestionBank({ store: geoParts.store, measureDeps, database: productDatabase, config, entityVocabulary,
        report: (code) => process.stderr.write(`geo question bank: ${code}\n`) });
      // The monthly figures page shows the bank's latest month under its three figures (evidencePublicMetrics.mjs).
      evidenceMetricSections.questionBank = (query) => geoParts.questionBank.summary(query);
    }
    // The value profiles' upkeep (geoValueUpkeep.mjs): the module's own loop, always composed with it.
    geoParts.valueUpkeep = createGeoValueUpkeep({ store: geoParts.store, sourceChanges, entityVocabulary, learning: geoLearning, config, report: (code) => process.stderr.write(`geo value upkeep: ${code}\n`) });
    if (geoParts.signals) {
      geoParts.signals.notify = (project, row) => notifier.signal(project, row);
      geoParts.signalDiscovery = new GeoSignalDiscovery({ store: geoParts.store, signals: geoParts.signals, report: code => process.stderr.write(`geo signals: ${code}\n`) });
    }
    orchestrator = new GeoOrchestrator({
      store: geoParts.store, config, notifier, policies:evolutionModulePolicies,
      dispatchRun: overrides.geoDispatchRun ?? dispatchGeoRun,
      // The ledger's run itself: the fold reads its status, and the import of what it delivered needs the rest of it.
      runStatus: async ({ userId, projectId, runId }) => {
        const owner = await store.userById(userId);
        if (!owner) return null;
        return (await agentRuns.list(await store.requireProject(owner, projectId))).find((entry) => entry.id === runId) ?? null;
      },
      // What a run delivered, imported before the fold reads it (geoDeliveryImport.mjs; the ledger's state change starts the same import).
      importRun: async ({ userId, projectId, run }) => {
        const owner = await store.userById(userId);
        if (!owner) return null;
        return geoParts.importDelivery(await store.requireProject(owner, projectId), run);
      },
      enqueueRound: (spec) => enqueueGeoRound(measureDeps, spec),
      noteCitation: (input) => noteGeoCitation(marketDeps, input),
      // A group a person set aside and an error whose correction they skipped are not given to a batch.
      placementChoices: (/** @type {any} */ geoProject) => geoParts.service.spine.choiceEffects(geoProject),
      report: (code) => process.stderr.write(`geo orchestrator: ${code}\n`),
    });
    const running = /** @type {GeoOrchestrator} */ (orchestrator);
    geoParts.orchestrator = running;
    geoParts.exporter = { export: (/** @type {any} */ user, /** @type {any} */ project, /** @type {string} */ kind) => running.requestExport(user, project, kind) };
    const marketOperations = new GeoMarketOperations({ database: productDatabase, ready: () => marketDeps.store.ready(), timeZone: geoTimeZone });
    geoParts.market = {
      orders: (/** @type {Record<string,string>} */ input) => marketOperations.orders(input),
      topups: (/** @type {Record<string,string>} */ input) => marketOperations.topups(input),
      settlement: (/** @type {Record<string,string>} */ input) => marketOperations.settlement(input),
      configured: () => marketClient.configured === true,
      balance: () => marketClient.balance(),
      status: async () => {
        const [status, counts] = await Promise.all([geoMarketStatus(marketDeps), marketOperations.counts()]);
        return { ...status, ...marketOperations.periodDefaults(), operationsAvailable: true, counts, problemOrders: counts.problemOrders };
      },
      setBudget: (/** @type {any} */ user, /** @type {any} */ project, /** @type {{ totalCny: number, dailyCny: number }} */ budget) =>
        setGeoBudget(marketDeps, { userId: String(user.id), geoProjectId: project.id, ...budget }),
      cancelOrder: (/** @type {any} */ user, /** @type {any} */ project, /** @type {string} */ orderId) =>
        cancelGeoOrder(marketDeps, { userId: String(user.id), geoProjectId: project.id, orderId }),
      confirmTopup: (/** @type {any} */ user, /** @type {string} */ topupId, /** @type {number | undefined} */ amountCny) =>
        confirmGeoTopup(marketDeps, { topupId, operatorId: String(user.id), ...(amountCny == null ? {} : { amountCny }) }),
      resolveUnknownOrder: (/** @type {any} */ user, /** @type {string} */ orderId, /** @type {{ created: boolean, vendorOrderNid?: string }} */ input) =>
        resolveGeoUnknownOrder(marketDeps, { orderId, operatorId: String(user.id), ...input }),
      markOrderLost: (/** @type {any} */ user, /** @type {string} */ orderId, /** @type {string} */ reason) =>
        markGeoOrderLost(marketDeps, { orderId, operatorId: String(user.id), reason }),
      clearStop: (/** @type {any} */ user, /** @type {string | undefined} */ note) => clearGeoMarketStop(marketDeps, { operatorId: String(user.id), note }),
    };
    geoParts.worker = new GeoWorker({
      pollMs: config.geoPollMs ?? 5_000, leaseMs: config.geoLeaseMs ?? 600_000, timeZone: geoTimeZone,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (loop, code) => process.stderr.write(`geo ${loop}: ${code}\n`),
      lease: (loop, work) => running.leaseLoop(loop, work),
      claimDay: (loop, day) => running.claimDay(loop, day),
      loops: {
        probe: () => tickGeoProbe(measureDeps),
        parse: async () => {
          await geoParts.service.diagnosisReview?.tick();
          return tickGeoParse(measureDeps);
        },
        metrics: () => tickGeoMetrics(measureDeps),
        errors: () => tickGeoErrors(measureDeps),
        ...(geoParts.questionBank ? { questionBank: () => geoParts.questionBank.tick() } : {}),
        valueUpkeep: () => geoParts.valueUpkeep.tick(),
        ...(geoParts.signalDiscovery ? { signals: () => geoParts.signalDiscovery.tick() } : {}),
        orchestrator: () => running.tick(),
        schedules: () => running.tickSchedules(),
        catalogue: () => tickGeoCatalogue(marketDeps),
        orders: () => tickGeoOrders(marketDeps),
        poll: () => tickGeoPoll(marketDeps),
        verify: () => tickGeoVerify(marketDeps),
        reconcile: () => tickGeoReconcile(marketDeps),
        topups: () => tickGeoTopups(marketDeps),
      },
    });
  }

  // 「虚拟临床研究」's orchestrator and worker, composed after the run dispatcher
  // exists. The division is GEO's and the reason is the same: the steps that
  // *think* are runs of the module's capabilities, and the steps that
  // *compute* are platform jobs, so a two-hour simulation never holds the
  // researcher's one run slot (build plan §11.2, attachment E §2.2).
  if (vcr) {
    const vcrAudit = (/** @type {string} */ event, /** @type {string} */ status, /** @type {any} */ details) =>
      securityAudit(config, event, status, details);
    vcr.notifier = notificationService
      ? createVcrNotifier({ notifications: notificationService, store: vcr.store, config, audit: vcrAudit })
      : null;
    vcr.jobs.notifier = vcr.notifier;
    const orchestrator = new VcrOrchestrator({
      store: vcr.store, jobs: vcr.jobs, config, notifier: vcr.notifier, seal: vcr.seal, longitudinal: vcr.longitudinal ?? null,
      modelExecution: (study, modelId, kind, scenario) => vcr.service.modelExecution({ id: study.userId }, study, modelId, kind, scenario),
      queueExport: documentExportService && vcrDocumentAdapter ? (user, study, row) => vcrDocumentAdapter.queue(documentExportService, user, study, row) : null,
      queueReviews: (studyId, options) => vcr.review?.queue(studyId, options) ?? Promise.resolve([]),
      dispatchRun: overrides.vcrDispatchRun ?? dispatchVcrRun,
      // The ledger's run: every pass folds the study's running marks against it (C-01), as GEO's does.
      runStatus: async ({ userId, projectId, runId }) => {
        const owner = await store.userById(userId);
        if (!owner) return null;
        return (await agentRuns.list(await store.requireProject(owner, projectId))).find((entry) => entry.id === runId) ?? null;
      },
      report: (code) => process.stderr.write(`vcr orchestrator: ${code}\n`),
    });
    vcr.orchestrator = orchestrator;
    vcr.exporter = { requestExport: (user, study, kind) => orchestrator.requestExport(user, study, kind) };
    vcr.service.attach({ jobs: vcr.jobs, seal: vcr.seal });
    // What the study page says of its work: the run ledger's record of the run that is out (its phase and counts), and the study's own
    // conversation (`resolveStudyConversation`).
    vcr.service.attach({
      runLedger: {
        read: async ({ userId, projectId, runId }) => {
          const owner = await store.userById(userId);
          if (!owner) return null;
          const project = await store.requireProject(owner, projectId);
          const run = (await agentRuns.withPlanProgress(project, await agentRuns.list(project))).find((item) => item.id === runId);
          return run ? { startedAt: run.startedAt ?? null, status: run.status, progress: run.progress ?? null } : null;
        },
      },
      conversations: { resolve: (study, options) => resolveStudyConversation(study, options) },
    });
    // Draft visibility and expiry share the same saved-input, research-object, source and run predicate.
    // Unreadable state keeps the draft: absence must be established, never guessed.
    const draftSpokenIn = createVcrDraftUsage({ store: vcr.store, projectUsed: async (study) => {
      const owner = await store.userById(study.userId);
      if (!owner) return true;
      const project = await store.requireProject(owner, study.projectId);
      if ((await agentRuns.list(project)).length > 0) return true;
      if (!productDocuments) return true;
      const activity = await productDocuments.get(owner.id, "preferences", `native-upload-attempt:${project.id}`);
      if (activity?.projectId === project.id && activity.payload?.recordType === "native-upload-attempt") return true;
      // Older native attachments left no product row. Binding is not proof of materials,
      // but makes emptiness unknown; keep the unfinished study reachable without claiming an upload.
      if (study.conversationSessionId) return true;
      if (!sourceService) return true;
      const sources = await sourceService.list(owner.id, { projectId: project.id, limit: 1 });
      return sources.items.length > 0;
    } });
    // A saved draft remains reachable even before the first AI conversation.
    vcr.service.attach({ draftSpokenIn });
    vcr.drafts = createVcrDraftSweeper({
      store: vcr.store, ttlMs: Number(config.vcrDraftTtlMinutes) > 0 ? Number(config.vcrDraftTtlMinutes) * 60_000 : undefined,
      spokenIn: draftSpokenIn,
      remove: async () => {
        // Automatic expiry has no shared exclusion with study/source/upload writes. It must never
        // remove a live project or stop its runtime: absence at a prior read cannot authorize deletion.
        // Explicit user deletion retains its existing behavior. Keep even apparently empty projects.
        return false;
      },
      report: (code) => process.stderr.write(`vcr drafts: ${code}\n`),
      audit: vcrAudit,
    });
    // The virtual lab's experiments and design-search campaigns: a unit at a time through the same queue, advanced by its finish hook.
    vcr.experiments = new VcrExperiments({ store: vcr.store, jobs: vcr.jobs, config, report: (code) => process.stderr.write(`vcr experiments: ${code}\n`) });
    vcr.service.attach({ experiments: vcr.experiments });
    vcr.completions = new VcrConversationCompletions({
      store: vcr.store, jobs:vcr.jobs, config,
      readOrigin:async (project,runId)=>(await agentRuns.list(project)).find(run=>run.id===runId) ?? null,
      readRuns:project=>agentRuns.list(project),
      readCurrentInput:async(project,sessionId)=>{
        const transcript=await runtimeManager.sessionTranscript(project,sessionId,{wake:false,currentTurn:true});
        const input=(transcript.messages ?? []).filter(message=>message.role==='user' && message.source==='user').at(-1);
        return input ? {requestId:input.sourceRequestId,turnStartSeq:input.turnStartSeq} : null;
      },
      resolve:createVcrCompletionResolver({accounts:store,studies:vcr.store,sessions:researchSessions,allows:user=>vcr.service.allows(user),
        adoptSession:async (project,sessionId)=>(await agentRuns.list(project)).some(run=>run.sessionId===sessionId) ? researchSessions.put(project,sessionId,{mode:'open-domain'}) : null}),
      inbox: async (project,sessionId) => {
        // A stopped runtime cannot be busy. Only a dispatch that passed the spend
        // guards starts it; probing a blocked continuation never keeps it warm.
        if (!runtimeManager.runtimes.has(runtimeManager.key(project))) return {running:false,queued:0};
        const state=await runtimeManager.sessionInbox(project,sessionId);
        if(!state) throw new HttpError(404,'research_session_not_found','The original native conversation is unavailable.');
        return state;
      },
      dispatch: async (user,project,sessionId,dispatchId,text,options) => {
        const original = (await agentRuns.list(project)).find(run => run.id === options.originRunId);
        if(!original || original.sessionId!==sessionId) throw new HttpError(404,'vcr_completion_origin_unavailable','The original research turn is unavailable.');
        return dispatchChannelRun(user,project,sessionId,dispatchId,text,{ ...options,originalQuestion:original.question ?? text,continuationRoute:{effectiveAgentId:original.effectiveAgentId ?? original.agentId ?? OPEN_DOMAIN_ANSWER_AGENT_ID,
          effectiveAgentVersion:original.effectiveAgentVersion ?? original.agentVersion ?? null} });
      },
      notify: (row,reason) => {
        if(!notificationService) throw new HttpError(503,'vcr_completion_notice_unavailable','Completion notifications are unavailable.');
        return notificationService.create(row.user_id,{ noticeType:'notify',projectId:row.project_id,
        title:'研究计算已结束',body:reason === 'unavailable' ? '原对话或研究已不可用，未自动继续。' : '计算结果已保存，可在原对话中继续查看。',
        source:{type:'thread',id:row.root_session_id},idempotencyKey:`${row.id}:unavailable` });
      },
      report: code => process.stderr.write(`vcr completion: ${code}\n`),
    });
    vcr.worker = new VcrWorker({
      pollMs: config.vcrPollMs ?? 5_000, leaseMs: config.vcrLeaseMs ?? 900_000,
      canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
      report: (/** @type {string} */ loop, /** @type {string} */ code) => process.stderr.write(`vcr ${loop}: ${code}\n`),
      // `matching` is the deferral recheck loop: a washout that ends is re-judged on
      // its own day, not when someone next opens the study.
      loops: createVcrWorkerLoops({ jobs: vcr.jobs, orchestrator, store: vcr.store, matching: vcr.matching, frontierEvents: vcr.frontierEvents, knowledge: vcr.knowledge, drafts: vcr.drafts, completions: vcr.completions, experiments: vcr.experiments, registryWatch: vcr.registryWatch }),
    });
    // The catalogue the 模型与方法 page reads: three reference simulators and
    // the engine's own method list, seeded once, idempotently.
    void seedVcrCatalogue({ store: vcr.store, engine: vcr.engine, methodValidationFile: config.vcrMethodValidationFile, report: (code) => process.stderr.write(`vcr catalogue: ${code}\n`) })
      .then((seeded) => { vcr.service.engineMismatch = seeded?.engineMismatch ?? null; })
      .catch(() => {});
  }

  /**
   * One 虚拟临床研究 run: the same dispatch as a GEO step — a bounded runtime, a
   * session bound to the capability, `automated` — in the study's own project,
   * so it shows under that project and takes that project's one run slot. A
   * deterministic step is not a run and does not come through here.
   * `products` are the contract kinds the run is sent for, when its capability produces several: the delivery gate holds the run to
   * those products' files and checks (`agentRegistry.get(id, { products })`) rather than to everything the capability can produce.
   * With `OPEN_SCIENCE_VCR_STEPS_IN_STUDY_SESSION` the run is a turn of the study's own conversation when the researcher's runtime is
   * open: the step's sentence is what they read there, the assistant's work and its result follow in the same conversation, and the
   * ledger records the run as a turn of the step's capability (`routedOverBinding`) although the conversation stays bound to the
   * analyst — what the person types there next is still the analyst's. A step nobody is present for keeps the hidden session.
   * @param {{ userId: string, projectId: string, studyId: string, capabilityId: string, dispatchId: string, reason: string, brief: string,
   *   question?: string | null, attended?: boolean, products?: string[] }} input `question`: what a person reads of the run (the step's
   *   sentence); `brief`: what the model works from. `attended`: a person asked for this just now, so the project's runtime is opened for
   *   them and the run takes place in it
   */
  async function dispatchVcrRun({ userId, projectId, studyId, capabilityId, dispatchId, reason, brief, question = null, attended = false, products = [] }) {
    const user = await store.userById(userId);
    if (!user) throw new HttpError(404, "vcr_study_not_found", "The study's account is unavailable.");
    const project = await store.requireProject(user, projectId);
    const ledger = await agentRuns.list(project);
    const replay = ledger.find((run) => run.dispatchId === dispatchId);
    /** Where a run of this dispatch took place: a runtime reserved for it alone, or the project's open one. */
    const placementOf = () => (runtimeManager.boundedRuntimeScope(project)?.runId === dispatchId ? "bounded" : "open-runtime");
    if (replay) return { runId: replay.id, sessionId: replay.sessionId ?? null, status: replay.status, placement: placementOf() };
    if (ledger.some((run) => run.status === "running")) throw new HttpError(409, "runtime_busy", "The project has a run in progress; the step waits.");
    if (config.runtimeMode === "kernel" && !config.deepseekProviderEnabled) {
      throw new HttpError(503, "model_provider_not_configured", "The research model provider is not configured on this EviMed server.");
    }
    const selected = (await agentRegistry)?.get?.(capabilityId) ?? null;
    if (!selected) throw new HttpError(503, "vcr_unavailable", "This 虚拟临床研究 capability is not installed on this deployment.");
    const budget = boundedRunBudget({ runLimitCny: 0, dailyLimitCny: 0, weeklyLimitCny: 0, purpose: "vcr", invalidCode: "vcr_unavailable" }, config);
    if (usageLedger) await assertBoundedRunAffordable(usageLedger, user.id, budget);
    // A programme step is researcher-owned work and is charged when it ends, so
    // it asks the same allowance question a chat run does. A refusal is not a
    // terminal dispatch code: the orchestrator leaves the step pending and asks
    // again on its next tick, so a top-up releases it. Nobody is watching a worker-started
    // step, so it needs its P90 and not only its P50.
    if (credits) await credits.service.assertBalanceForStart(user.id, capabilityId, { unattended: true });
    // A step a person asked for is a step they are present for: their project's runtime is opened first (the start the shell's own
    // frame makes), so the step runs in the runtime they are looking at and the project's conversation is not refused for it. A step
    // nobody asked for just now — the worker's pass — finds the runtime as it is and keeps the bounded one it has always reserved. A
    // runtime that cannot be opened for the person (no room, a quota) is no reason to refuse the step: the bounded path below is the
    // same start with the same refusals, and a step that waits for room waits there.
    if (attended && !runtimeManager.runtimes.has(runtimeManager.key(project))) {
      await runtimeManager.start(project, { opening: true }).catch(() => null);
    }
    const interactive = runtimeManager.runtimes.has(runtimeManager.key(project)) && !runtimeManager.boundedRuntimeScope(project);
    // The study's own conversation, when the step is to be a turn of it: the researcher's runtime is open (so they are the one it works
    // for) and the study has a conversation that exists in the kernel. Anything less keeps the hidden session below.
    const conversationId = config.vcrStepsInStudySession === true && interactive ? await vcrStudyConversationId(project, studyId) : null;
    const session = conversationId ? { id: conversationId } : interactive ? { id: randomId("session_") }
      : await runtimeManager.reserveBoundedRuntimeSession(project, { runId: dispatchId, ...budget.scope, reason: "module-step" });
    const placement = interactive ? "open-runtime" : "bounded";
    // What a person is shown of the run is the sentence of the step; the instruction the model works from is the brief, and it
    // reaches the model in the run's context (as a scheduled execution's does), never as the first thing anybody "said".
    const visible = typeof question === "string" && question.trim() ? question : brief;
    try {
      // A hidden session is bound to the step's capability, which is its whole life; the study's conversation keeps the binding it was
      // made with, and this run is a turn of the step's capability in it.
      if (!conversationId) await researchSessions.put(project, session.id, { mode: "specialist", agentId: selected.id, agentVersion: selected.version });
      const run = await agentRuns.dispatch(project, {
        sessionId: session.id, dispatchId, automated: true, question: visible, brief,
        effectiveAgentId: selected.id, effectiveAgentVersion: selected.version, effectiveRuntimeAgent: selected.runtimeAgent,
        effectiveRouteReason: conversationId ? conversationTurnRouteReason(reason) : reason,
        ...(conversationId ? { routedOverBinding: true } : {}),
        ...(products.length ? { effectiveProducts: products } : {}),
        ...(runEstimate(selected) ? { estimatedMinutes: runEstimate(selected) } : {}),
      }, async (binding, dispatchedRun, repairText = null) => {
        const promptText = typeof repairText === "string" && repairText.trim() ? repairText : visible;
        let resident;
        try { resident = await residentProfiles.forDispatch(user.id, { projectId: project.id, sessionId: session.id }); }
        catch (error) { throw memoryRecallRejection(error); }
        const prepared = await prepareResearchContext(project, binding, config, {
          query: brief, resident, specialists: [],
          routedSpecialist: { agentId: selected.id, agentVersion: selected.version, runtimeAgent: selected.runtimeAgent,
            skill: selected.skill, companionSkills: selected.companionSkills },
        });
        if (prepared.memories.length > 0) {
          await agentRuns.recordLearning(project, dispatchedRun.id, { recalledMemories: prepared.memories });
        }
        const marker = interactive ? null : issueModelGatewayBudgetMarker({
          secret: config.modelGatewaySigningSecret, userId: user.id, projectId: project.id, runId: dispatchId, ...budget.scope,
        });
        await runtimeManager.dispatchPrompt(project, session.id, {
          // The mark always, open runtime or not: a brief the orchestrator
          // wrote is never the researcher's words.
          text: `${promptText}\n\n<evimed-vcr-run>${vcrRunId(dispatchId)}</evimed-vcr-run>${marker ? `\n\n${marker}` : ""}`,
          // The instruction in the run's own context, beside the study's facts the socket injects: the model works from it, and
          // the first message of the session is the step's sentence.
          system: `${prepared.system}${vcrBriefBlock(brief)}`,
          routedCapability: prepared.routedCapability, memoryContext: prepared.memoryContext, agent: selected.runtimeAgent, strictContext: true,
          model: `deepseek/${config.deepseekModel}`, runId: dispatchedRun.id, allowBounded: !interactive,
          // A programme step: its context tells the model nobody will answer, and its signed attendance says the same.
          unattended: true,
          requestId: dispatchedRun.kernelRequestIds?.at(-1),
        });
        await acknowledgeResident(project, dispatchedRun, resident);
      });
      return { runId: run.id, sessionId: session.id, status: run.status, placement };
    } catch (error) {
      // Three states, not two (C-06): a ledger that could not be read is "unknown", never "no run", and the runtime a run may be
      // working in is not ended on it - the bounded runtime's own idle sweep lets it go if nothing is.
      const lookup = await agentRuns.findByDispatchId(project, dispatchId);
      const recorded = lookup.state === "found" ? lookup.run : null;
      if (recorded?.status === "running") return { runId: recorded.id, sessionId: recorded.sessionId ?? session.id, status: recorded.status, placement };
      // The run did not start, so nothing will ever finish it and release the
      // bounded runtime reserved for it: let it go here, as a GEO step does,
      // or the project's one runtime slot stays held until the idle sweep.
      if (!interactive && lookup.state === "absent") await runtimeManager.endBoundedRuntime(project, dispatchId).catch(() => {});
      if (recorded) return { runId: recorded.id, sessionId: recorded.sessionId ?? session.id, status: recorded.status, placement };
      throw error;
    }
  }

  /**
   * One GEO run, dispatched in a bounded runtime,
   * a session bound to the capability, `automated`) but in the GEO project
   * itself, so it shows under that project. A project whose runtime is
   * already open for the researcher takes the run in that runtime instead —
   * the conversation they are looking at — rather than waiting for it to go
   * idle. Any run already running in the project refuses with `runtime_busy`
   * (one GEO run per project; the orchestrator retries next tick), as does a
   * full runtime quota.
   * @param {{ userId: string, projectId: string, geoProjectId: string, capabilityId: string, dispatchId: string, reason: string, brief: string,
   *   question?: string | null }} input `question`: what a person reads of the run (the step's sentence); `brief`: what the model works from
   */
  async function dispatchGeoRun({ userId, projectId, geoProjectId, capabilityId, dispatchId, reason, brief, question = null }) {
    const user = await store.userById(userId);
    if (!user) throw new HttpError(404, "geo_project_not_found", "The GEO project's account is unavailable.");
    const project = await store.requireProject(user, projectId);
    const assertGeoProgramAuthority = async () => {
      const current = await geo.service.requireProject(user, geoProjectId);
      if (current.userId !== user.id || current.projectId !== project.id) throw new HttpError(404, "geo_project_not_found", "GEO project not found.");
      if (current.status !== "active") throw new HttpError(409, "geo_project_paused", "This GEO project is paused.");
      await store.requireProject(user, project.id);
    };
    const ledger = await agentRuns.list(project);
    const replay = ledger.find((run) => run.dispatchId === dispatchId);
    if (replay) return { runId: replay.id, sessionId: replay.sessionId ?? null, status: replay.status };
    await assertGeoProgramAuthority();
    if (ledger.some((run) => run.status === "running")) throw new HttpError(409, "runtime_busy", "The project has a run in progress; the GEO step waits.");
    if (config.runtimeMode === "kernel" && !config.deepseekProviderEnabled) {
      throw new HttpError(503, "model_provider_not_configured", "The research model provider is not configured on this EviMed server.");
    }
    const selected = (await agentRegistry)?.get?.(capabilityId) ?? null;
    if (!selected) throw new HttpError(503, "geo_unavailable", "This GEO capability is not installed on this deployment.");
    const budget = boundedRunBudget({ runLimitCny: 0, dailyLimitCny: 0, weeklyLimitCny: 0, purpose: "geo", invalidCode: "geo_unavailable" }, config);
    if (usageLedger) await assertBoundedRunAffordable(usageLedger, user.id, budget);
    // The same allowance question as a chat run's, for the same reason as the
    // 虚拟临床研究 step's: charged at its end, and a refusal leaves the step pending.
    if (credits) await credits.service.assertBalanceForStart(user.id, capabilityId, { unattended: true });
    const interactive = runtimeManager.runtimes.has(runtimeManager.key(project)) && !runtimeManager.boundedRuntimeScope(project);
    const session = interactive ? { id: randomId("session_") }
      : await runtimeManager.reserveBoundedRuntimeSession(project, { runId: dispatchId, ...budget.scope, reason: "module-step" });
    // What a person is shown of the run is the sentence of the step; the instruction the model works from is the brief, and it reaches
    // the model in the run's context (as a scheduled execution's does), never as the first thing anybody "said". A dispatch that
    // names no sentence is read from its route reason: the run's question is never the machine instruction.
    const visible = typeof question === "string" && question.trim() ? question : geoVisibleQuestionOfReason(reason);
    try {
      await researchSessions.put(project, session.id, { mode: "specialist", agentId: selected.id, agentVersion: selected.version });
      const run = await agentRuns.dispatch(project, {
        sessionId: session.id, dispatchId, automated: true, question: visible, brief,
        effectiveAgentId: selected.id, effectiveAgentVersion: selected.version, effectiveRuntimeAgent: selected.runtimeAgent, effectiveRouteReason: reason,
        ...(runEstimate(selected) ? { estimatedMinutes: runEstimate(selected) } : {}),
      }, async (binding, dispatchedRun, repairText = null) => {
        const promptText = typeof repairText === "string" && repairText.trim() ? repairText : visible;
        let resident;
        try { resident = await residentProfiles.forDispatch(user.id, { projectId: project.id, sessionId: session.id }); }
        catch (error) { throw memoryRecallRejection(error); }
        const prepared = await prepareOwnedResearchContext(project, binding, {
          query: brief, resident, specialists: [],
          routedSpecialist: { agentId: selected.id, agentVersion: selected.version, runtimeAgent: selected.runtimeAgent,
            skill: selected.skill, companionSkills: selected.companionSkills },
        }, dispatchedRun);
        // Recorded like a chat run's recall, for the reason the episode's is.
        if (prepared.memories.length > 0) {
          await agentRuns.recordLearning(project, dispatchedRun.id, { recalledMemories: prepared.memories });
        }
        const marker = interactive ? null : issueModelGatewayBudgetMarker({
          secret: config.modelGatewaySigningSecret, userId: user.id, projectId: project.id, runId: dispatchId, ...budget.scope,
        });
        await runtimeManager.dispatchPrompt(project, session.id, {
          recordPromptActor: async request => {
            await assertGeoProgramAuthority();
            await recordGeoKnowledgeDispatch(project, geoProjectId, dispatchedRun, request);
            await recordExtensionPromptActor(user, project, request);
          },
          // The sentence first: the kernel names a session after its first message. The GEO mark always, open runtime or not: what the
          // orchestrator sends is never the researcher's words. The instruction is in the run's own context, beside the facts the socket
          // injects: the model works from it, and the first message of the session is the step's sentence.
          text: `${promptText}\n\n<evimed-geo-run>${geoRunId(dispatchId)}</evimed-geo-run>${marker ? `\n\n${marker}` : ""}`,
          system: `${prepared.system}${geoBriefBlock(brief)}`, routedCapability: prepared.routedCapability, memoryContext: prepared.memoryContext, agent: selected.runtimeAgent, strictContext: true,
          model: `deepseek/${config.deepseekModel}`, runId: dispatchedRun.id, allowBounded: !interactive,
          // A programme step: its context tells the model nobody will answer, and its signed attendance says the same.
          unattended: true,
          requestId: dispatchedRun.kernelRequestIds?.at(-1),
        });
        await acknowledgeResident(project, dispatchedRun, resident);
      });
      return { runId: run.id, sessionId: session.id, status: run.status };
    } catch (error) {
      // Three states (C-06): an unreadable ledger never ends the runtime a run may be working in.
      const lookup = await agentRuns.findByDispatchId(project, dispatchId);
      const recorded = lookup.state === "found" ? lookup.run : null;
      if (recorded?.status === "running") return { runId: recorded.id, sessionId: recorded.sessionId ?? session.id, status: recorded.status };
      if (!interactive && lookup.state === "absent") await runtimeManager.endBoundedRuntime(project, dispatchId).catch(() => {});
      if (recorded) return { runId: recorded.id, sessionId: recorded.sessionId ?? session.id, status: recorded.status };
      throw error;
    }
  }
  // A submission's independent review: started, asked after, answered
  // (reviewGateway.mjs); off, it answers `review_disabled`.
  // 循证进化's closed-code signal store (`evolutionLedger.mjs`): what the offline lab's export reads (signals, leads), the retention of it and the prediction registry's filings.
  // Published tools are not served (deleted 2026-11-09), so there is no module to switch: the store exists wherever the product ledger does.
  if (productDocuments && productDatabase) {
    const ensureOwner = async () => {
      const owner = config.operatorUsers[0], user = owner && await store.userById(owner);
      if (!user) throw new HttpError(503, "evolution_owner_missing", "Evolution requires a configured platform operator.");
      await store.projectFor(user, EVOLUTION_PROJECT_ID, "EviMed 循证进化");
      return owner;
    };
    evolutionLedger = new EvolutionLedger({ documents: productDocuments, config, ensureOwner });
    evolutionSignalStore = createEvolutionSignals({ ledger: evolutionLedger, capabilityIds: async () => (await agentRegistry).list({ includeInternal: false }).map((/** @type {any} */ item) => item.id),
      operatorIds: () => config.operatorUsers ?? [], floors: evolutionAccountFloors(config) });
    evolutionRunSignals = createEvolutionRunSignals({ signals: evolutionSignalStore });
    // The day's claim is a record of the operator's, so a deployment with no operator runs no pass (it never did: the serving worker that ran it needed one too)
    // and says so once here instead of failing every poll.
    if (!config.operatorUsers?.[0]) process.stderr.write("evolution retention: no operator configured, no daily pass\n");
    else evolutionRetention = createEvolutionRetentionRunner({ database: productDatabase, ledger: evolutionLedger, config,
      canRun: () => maintenanceService ? maintenanceService.claimingAllowed() : Promise.resolve(true),
      logger: { error: (message, detail) => process.stderr.write(`${message} ${JSON.stringify(detail ?? {})}\n`) } });
    // A virtual study files a prediction here. Scoring a published result was an experiment and is gone, so a filing is filed and nothing more.
    if (config.predictionRegistryEnabled) predictionRegistry = createPredictionRegistry({ config, ledger: evolutionLedger });
  }
  /** @type {Promise<any>|null} */ let rsiInitialization = null;
  async function initializeRsiOnline() {
    if (rsiOnline || !productDocuments || !productJobs || !productDatabase) return rsiOnline;
    if (!rsiInitialization) rsiInitialization = (async () => {
      const report = (/** @type {string} */ code) => process.stderr.write(`rsi: ${code}\n`);
      // Opt-in: without the deployment file no serving adapter or importer exists and module policy reads keep their own path. The adapters
      // (and the source-graph reader and lockfile parser behind their dependency closure) are loaded only for a deployment that opted in.
      // The adapters read module policies under the first configured operator, as `scripts/ops/rsi-frontier-export.mjs` does.
      const servingAdapters = config.rsiOnlineConfigFile ? (await import("./rsiServingAdapters.mjs")).createRsiServingAdapters({ config, service: { owner: async () => config.operatorUsers[0] },
        documents: productDocuments, database: productDatabase, report }) : null;
      const online = await (overrides.rsiOnlineRuntimeFactory ?? createRsiOnlineRuntime)({ config, store, documents: productDocuments, jobs: productJobs, database: productDatabase,
        agentRuns, assertModelAccess: assertVcrCloudAccess, usageLedger, servingAdapters,
        canRun: () => maintenanceService ? maintenanceService.claimingAllowed() : !productDatabase, report });
      // Wired into policy reads only once the runtime that owns its importer exists.
      if (servingAdapters && online?.importer) {
        rsiServingAdapters = servingAdapters;
        evolutionModulePolicies.evaluateFrontierSelection = servingAdapters.evaluateFrontierSelection;
      }
      rsiOnline = online;
      return rsiOnline;
    })().catch(error => { rsiInitialization = null; throw error; });
    return rsiInitialization;
  }
  // The flywheel's own figures (evidenceFlywheelMetrics.mjs, plan §11): composed with their switch and the frontier whose tables they read; off, no
  // route, no family and no table read. The readers of the signals other packages add (a study's card reference, a question bank's citations) are
  // passed here when those modules exist; until then the figure says so instead of reading 0.
  if (config.evidenceFlywheelMetricsEnabled && frontier && productDatabase) {
    evidenceFlywheel = createEvidenceFlywheelMetrics({
      database: productDatabase, platformPublisherUserId: PLATFORM_PUBLISHER_USER_ID,
      citationReaders: { communication: geo ? createGeoCardCitationReader({ database: productDatabase }) : null },
      // The platform's question bank (循证 GEO, F22): this month's rounds and the share of the assistants' cited answers that cited an EviMed page.
      assistantCoverage: geo && config.geoQuestionBankEnabled ? async () => {
        const summary = await questionBankSummary(productDatabase, { publicUrl: config.publicUrl });
        if (!summary.available) return { rounds: null, citedShare: null };
        const rounds = Object.values(/** @type {any} */ (summary).coverage ?? {}).reduce((sum, /** @type {any} */ entry) => sum + (Number(entry?.rounds) || 0), 0);
        return { rounds: rounds || null, citedShare: summary.overall?.eviMedCitedShare ?? null };
      } : null,
      report: code => process.stderr.write(`${code}\n`),
    });
  }
  const reviewGatewayHandler = createReviewGatewayHandler({
    runtimeManager, service: review?.service ?? null, config,
    report: (code) => process.stderr.write(`review gateway: ${code}\n`),
  });
  const commands =createCommandRegistry({ config, runtimeManager, sourceUpdates, knowledgeBaseUploads, resultImpacts });
  const taskManager = new TaskManager(config, (command, args, ctx) => commands.invoke(command, args, ctx), {
    claimAllowed: () => maintenanceService ? maintenanceService.claimingAllowed() : !productDatabase,
  });
  const rateLimiter = new FixedWindowRateLimiter();
  const authRateLimiter = new FixedWindowRateLimiter();
  const commandRateLimiter = new FixedWindowRateLimiter();
  const operationalMetrics = new OperationalMetrics();
  const webVitals = new WebVitals();
  let activeCommands = 0;
  let startupRuntimeCleanup = null;
  let backgroundReady = false;
  let recurringWorkStarted = false;
  if (productDatabase) {
    maintenanceService = new MaintenanceService(productDatabase, {
      inspectActivity: async () => {
        const projects = await store.listStoredProjects();
        const runtimeStats = runtimeManager.statsAll();
        let runningAgentRuns = 0;
        let busy = 0;
        let idle = 0;
        let unknown = Number(runtimeStats.starting) || 0;
        // The platform's own background projects (learning, document understanding, evaluation cells) are scratch by
        // the platform's own rule (`excludedFromBackup`: what they produce is kept in the product database and a run
        // that is interrupted is retried), so they are counted apart: a release switch asks about work a researcher
        // started (`interactive`), and a drained maintenance window still asks about everything.
        let internalRuns = 0;
        let internalBusy = 0;
        const observations = await Promise.all(projects.map(async (project) => {
          const internal = isInternalProjectOf(config, project.userId, project.id);
          const running = (await agentRuns.list(project)).filter((run) => run.status === "running").length;
          if (!runtimeManager.runtimeGeneration(project)) return { running, busy: 0, idle: 0, unknown: 0, internal };
          try {
            const runtimeBusy = await runtimeManager.pluginRuntimeBusy(project);
            return { running, busy: runtimeBusy ? 1 : 0, idle: runtimeBusy ? 0 : 1, unknown: 0, internal };
          } catch { return { running, busy: 0, idle: 0, unknown: 1, internal }; }
        }));
        for (const observation of observations) {
          runningAgentRuns += observation.running;
          busy += observation.busy;
          idle += observation.idle;
          unknown += observation.unknown;
          if (observation.internal) { internalRuns += observation.running; internalBusy += observation.busy; }
        }
        const classified = busy + idle + Math.max(0, unknown - (Number(runtimeStats.starting) || 0));
        unknown += Math.max(0, (Number(runtimeStats.running) || 0) - classified);
        const backgroundOperations = [
          notificationRun,
          capsuleCleanupRun,
          pluginApplyWorker?.running,
          patientMatchingLifecycleWorker?.running,
          patientMatchingContinuation?.ticking,
          personalSkillWorker?.running,
          hostedExtensions?.preparation.running,
          hostedExtensions?.worker.running,
          memoryIndexWorker?.status?.().running,
          memoryIndexWorker?.reconciling,
          sourceWorker?.status?.().running,
          knowledgePagesWorker?.status?.().running,
          sourceSyncWorker?.status?.().running,
          learningWorker?.status?.().running,
          rsiOnline?.worker.status().running,
          evolutionRetention?.status().running,
          frontier?.worker.status().running,
          review?.worker.status().running,
          geo?.worker?.status?.().running,
          vcr?.worker?.status?.().running,
          documentExportWorker?.running, resultReplayWorker?.running,
        ].filter(Boolean).length;
        return {
          activeCommands,
          activeTasks: taskManager.statsAll().active,
          backgroundOperations,
          heavyWorkJobs: await heavyWorkBlockerCount(productDatabase),
          runningAgentRuns,
          runtimes: { busy, idle, unknown },
          interactive: { runningAgentRuns: runningAgentRuns - internalRuns, busyRuntimes: busy - internalBusy },
        };
      },
    });
    maintenanceService.subscribe((state) => {
      if (state === "open") {
        taskManager.resumeClaims();
        if (backgroundReady) {
          void startRecurringWork().catch(() => { process.stderr.write("background work did not resume after maintenance\n"); });
        }
      } else pauseRecurringWork();
    });
  }

  /**
   * The contract an adopted session should be graded against.
   *
   * The same decision a dispatch takes (`routeOpenDomain`: a slash command, the
   * model classifier, then the answer line for anything they do not claim) --
   * reading the question out of the session's own transcript instead of a
   * request body.
   * `input` is the native request a prompt preparation routes (`NativeInputRoute.prepare`): a verified GEO selection of that request is routed
   * on its original human text with the inputs it already supplied (`geoPlanContexts.routingInputForRequest`).
   * @param {Record<string, any>} project @param {string} sessionId @param {string} text @param {{ requestIds?: string[], request?: any } | null} [input]
   */
  async function routeAdoptedInput(project, sessionId, text, input = null) {
    if (!text) return {};
    const binding = await researchSessions.get(project, sessionId);
    await assertPublicSessionPrompt(project, sessionId, binding);
    const registry = await agentRegistry;
    const selected = input?.request && geoPlanContexts ? await geoPlanContexts.routingInputForRequest(project, input.request) : null;
    if (input?.request && geoPlanOwnWork.has(input.request) && (!selected || selected.referenceId !== geoPlanOwnWork.get(input.request))) {
      throw new HttpError(503, "geo_plan_context_unavailable", "The selected request route could not be preserved.");
    }
    const moduleInput = !selected && input?.request && geoNativeInputs ? await geoNativeInputs.routingScopeForRequest(project, input.request) : null;
    if (binding?.mode === "specialist" && !selected && !moduleInput) return {
      effectiveAgentId: binding.agentId, effectiveAgentVersion: binding.agentVersion,
      effectiveRuntimeAgent: binding.runtimeAgent, effectiveRouteReason: "session-binding",
      estimatedMinutes: runEstimate(registry.get(binding.agentId)),
    };
    const query = selected?.originalText ?? text;
    const supplied = new Set(Object.keys(selected?.suppliedInputs ?? moduleInput?.suppliedInputs ?? {}));
    // Inputs already supplied by the verified GEO project are not missing from a short native request.
    // Keep the human words and both classifier implementations unchanged; only this request's catalogue is qualified.
    // The module's own capabilities are module-only (`display.listed: false`, left out of every ordinary classification);
    // a verified selection is inside the module, so for this request they are candidates again.
    const routableAgents = registry.list().filter((agent) => agent.id !== OPEN_DOMAIN_ANSWER_AGENT_ID).map(agent => (selected || moduleInput) && agent.id.startsWith("geo-")
      ? { ...agent, listed: true, requiredInputs: (agent.requiredInputs ?? []).filter(key => !supplied.has(key)) } : agent);
    const classifierTrace = {};
    const { specialist } = await routeOpenDomain({
      query, agents: routableAgents, classifier: specialistClassifier, trace: classifierTrace,
      owner: { userId: project.userId, projectId: project.id },
    });
    const answerAgent = specialist ? null : registry.get(OPEN_DOMAIN_ANSWER_AGENT_ID);
    const effective = specialist ?? (answerAgent
      ? {
          agentId: answerAgent.id,
          agentVersion: answerAgent.version,
          runtimeAgent: answerAgent.runtimeAgent,
          reason: classifierTrace.failure ? classifierFailureReason("unrouted:open-domain", classifierTrace.failure) : "unrouted:open-domain",
        }
      : null);
    return {
      question: query,
      effectiveAgentId: effective?.agentId ?? null,
      effectiveAgentVersion: effective?.agentVersion ?? null,
      effectiveRuntimeAgent: effective?.runtimeAgent ?? null,
      effectiveRouteReason: effective?.reason ?? null,
      ...(selected ? { geoContextRef: selected.referenceId } : {}),
      ...(moduleInput ? { geoModuleScope: moduleInput.scope } : {}),
      ...(["analysis", "signal"].includes(selected?.mode) && effective?.agentId === OPEN_DOMAIN_ANSWER_AGENT_ID
        ? { geoInputRead: { referenceId: selected.referenceId, what: selected.mode } } : {}),
      estimatedMinutes: runEstimate(effective?.agentId ? registry.get(effective.agentId) : null),
    };
  }

  async function assertPublicAgent(agentId) {
    if ((await agentRegistry).get(agentId)?.visibility === "internal") {
      throw new HttpError(403, "agent_background_only", "Source understanding is managed from Sources; adjust or retry the source there.");
    }
  }

  async function assertPublicSessionPrompt(project, sessionId, knownBinding = undefined) {
    assertNotDataAnalysisProject(project);
    const binding = knownBinding ?? await researchSessions.get(project, sessionId);
    if (binding?.mode === "specialist") await assertPublicAgent(binding.agentId);
  }

  /**
   * The owner opened or downloaded a file of their workspace (the files routes the outputs list, the inbox link and the files page all
   * go through): when a finished run delivered it, that run was used (`LearningEvidence.noteFileUse`). Beside the answer, never in front
   * of it, and a failure is the evidence ledger's. Only the workspace root: the project's base directory holds no run's deliveries.
   * @param {any} req @param {{ project: any }} ctx @param {string} rel
   */
  function noteDeliveredFileUse(req, ctx, rel) {
    if (!learningEvidence) return;
    try {
      if (normalizeRoot(new URL(req.url ?? "/", "http://files.local").searchParams.get("root")) === "base") return;
    } catch { return; }
    void learningEvidence.noteFileUse(ctx.project, { path: rel }).catch(() => null);
  }

  /**
   * A person's message that reaches an existing conversation through the control plane's own dispatch — the page's dispatch route, a
   * messaging channel's question — is the answer to the run before it, read once for what it says about that run exactly as a turn adopted
   * from the kernel page is (`LearningEvidence.onNewTurn`). Beside the dispatch, never in front of it: the caller does not wait and a
   * failure is the evidence ledger's. A replay of a dispatch that already started is not read again, and the reservation this dispatch
   * makes is named so that it is the turn the message opens and not a run still going. Attended turns only: the callers never pass an
   * automated, scheduled, background, programme or continuation turn.
   * @param {any} project @param {{ sessionId: string, dispatchId: string, text: string }} turn
   */
  function readDispatchedTurn(project, { sessionId, dispatchId, text }) {
    if (!learningEvidence || !dispatchId) return;
    void (async () => {
      // Only a ledger that was read and holds no run of this dispatch makes it a new turn of the person's (C-06): an unreadable one
      // is unknown, and reading a platform turn as the person's would teach the loop something nobody said.
      const lookup = await agentRuns.findByDispatchId(project, dispatchId);
      if (lookup.state === "absent") await learningEvidence?.onNewTurn(project, { sessionId, text, requestId: dispatchId, dispatchId });
    })().catch(() => null);
  }

  /**
   * A question that arrived through a messaging channel (imService), dispatched
   * the way the page's own question is: the same provider and spend checks as
   * `POST /api/agent-runs/dispatch`, the same routing an adopted conversation
   * gets (`routeAdoptedInput`: named capability, classifier, net, answer line),
   * the same recall, context and `session/prompt`. Wired here
   * because this is where the kernel wire lives; the module itself
   * never reaches a kernel.
   * @param {any} user @param {any} project @param {string} sessionId @param {string} dispatchId @param {string} text
   */
  async function dispatchChannelRun(user, project, sessionId, dispatchId, text, options = /** @type {any} */ ({})) {
    if (options.nativeContinuation) {
      const existing=(await agentRuns.list(project)).find(run=>run.dispatchId===dispatchId);
      if(existing){
        if(existing.sessionId!==sessionId || existing.dispatchFingerprint!==options.dispatchFingerprint) throw new HttpError(409,'agent_run_dispatch_conflict','The completion dispatch identity changed.');
        return agentRuns.existingDispatch(project,existing);
      }
    }
    if (config.runtimeMode === "kernel" && !config.deepseekProviderEnabled) {
      throw new HttpError(503, "model_provider_not_configured", "The research model provider is not configured on this EviMed server.");
    }
    if (usageLedger) await usageLedger.assertWithinLimits(user.id, {
      dailyLimit: Number(config.userDailySpendLimit) || 0,
      weeklyLimit: Number(config.userWeeklySpendLimit) || 0,
    });
    else await assertSpendWithinLimits(config, user.id);
    if (!(await researchSessions.get(project, sessionId))) {
      if (options.nativeContinuation) throw new HttpError(404, 'research_session_not_found', 'The original conversation is unavailable.');
      await researchSessions.put(project, sessionId, { mode: "open-domain" });
    }
    // Only an attended human dispatch can teach from the previous turn.
    if (!options.nativeContinuation && !options.automated && !options.dispatchFingerprint) readDispatchedTurn(project, { sessionId, dispatchId, text });
    const registry = await agentRegistry;
    const originalAgentId=options.continuationRoute?.effectiveAgentId ?? OPEN_DOMAIN_ANSWER_AGENT_ID;
    const originalAgent=registry.get(originalAgentId);
    if(options.nativeContinuation && !originalAgent) throw new HttpError(404,'vcr_completion_origin_unavailable','The original research capability version is unavailable.');
    const explicitAgent = options.capabilityId ? registry.get(options.capabilityId) : null;
    if (options.capabilityId && !explicitAgent) throw new HttpError(503, "analysis_capability_unavailable", "The analysis capability is unavailable.");
    const route = explicitAgent ? { effectiveAgentId: explicitAgent.id, effectiveAgentVersion: explicitAgent.version,
      effectiveRuntimeAgent: explicitAgent.runtimeAgent, effectiveRouteReason: "data-analysis-api", estimatedMinutes: undefined } : options.nativeContinuation ? { effectiveAgentId:originalAgentId,
      effectiveAgentVersion:originalAgent.version, effectiveRuntimeAgent:originalAgent.runtimeAgent,
      effectiveRouteReason:'vcr-job-completion', estimatedMinutes:undefined } : await routeAdoptedInput(project,sessionId,text);
    // The same allowance question the page's own dispatch asks (§9.6), after
    // routing so the estimate is the capability's own and before a run exists.
    // A refusal reaches the channel as 「没有开始」 in the domain's sentence.
    if (credits) await credits.service.assertBalanceForStart(user.id, route.effectiveAgentId ?? null);
    const routed = route.effectiveAgentId && route.effectiveAgentId !== OPEN_DOMAIN_ANSWER_AGENT_ID
      ? registry.get(route.effectiveAgentId) : null;
    const answerAgent = routed ? null : registry.get(OPEN_DOMAIN_ANSWER_AGENT_ID);
    const routableAgents = registry.list().filter((agent) => agent.id !== OPEN_DOMAIN_ANSWER_AGENT_ID);
    const dispatch = async () => {
      return agentRuns.dispatch(project, {
      sessionId,
      dispatchId,
      ...(options.dispatchFingerprint ? { dispatchFingerprint: options.dispatchFingerprint } : { waitForRoom: true }),
      ...(route.estimatedMinutes ? { estimatedMinutes: route.estimatedMinutes } : {}),
      question: options.originalQuestion ?? text,
      ...(options.nativeContinuation ? { automated: true,routedOverBinding:true } : options.automated ? { automated: true } : {}),
      effectiveAgentId: route.effectiveAgentId ?? null,
      effectiveAgentVersion: route.effectiveAgentVersion ?? null,
      effectiveRuntimeAgent: route.effectiveRuntimeAgent ?? null,
      effectiveRouteReason: route.effectiveRouteReason ?? null,
    }, async (session, dispatchedRun, repairText = null) => {
      let promptAttempted = false;
      try {
        // A repair round is the gate's words in the researcher's conversation,
        // so it carries the gate's tag (see the chat route).
        const promptText = typeof repairText === "string" && repairText.trim()
          ? `${repairText}\n\n<evimed-repair>${dispatchedRun.id}</evimed-repair>`
          : text;
        if (options.beforeSend) await options.beforeSend(dispatchedRun);
        let resident;
        try {
          // A question that arrived through a messaging channel is one a person asked and waits for.
          resident = await residentProfiles.forDispatch(user.id, { projectId: project.id, sessionId: session.sessionId, attended: !options.nativeContinuation && !options.unattended });
        } catch (error) {
          throw memoryRecallRejection(error);
        }
        const contextSession=options.nativeContinuation ? {...session,
          mode:route.effectiveAgentId===OPEN_DOMAIN_ANSWER_AGENT_ID ? 'open-domain':'specialist',
          agentId:route.effectiveAgentId===OPEN_DOMAIN_ANSWER_AGENT_ID ? null:route.effectiveAgentId,
          agentVersion:route.effectiveAgentVersion,runtimeAgent:route.effectiveRuntimeAgent} : session;
        const prepared = await prepareOwnedResearchContext(project, contextSession, {
          query: text,
          resident,
          specialists: routableAgents,
          // A person sent this from their channel and reads the reply there.
          attended: !options.nativeContinuation && !options.unattended,
          routedSpecialist: routed
            ? { agentId: routed.id, agentVersion: routed.version, runtimeAgent: routed.runtimeAgent,
              skill: routed.skill, companionSkills: routed.companionSkills }
            : null,
        }, dispatchedRun);
        if (prepared.mountedSkills.length > 0 || prepared.memories.length > 0) {
          await agentRuns.recordLearning(project, dispatchedRun.id, {
            ...(prepared.mountedSkills.length > 0 ? { mountedSkills: prepared.mountedSkills } : {}),
            ...(prepared.memories.length > 0 ? { recalledMemories: prepared.memories } : {}),
          });
        }
        // A dispatch that finds every slot taken waits for one (`startWhenRoom`):
        // the run is reserved and the person is waiting on this answer, so a place in
        // line is the right shape and a refusal is the wrong one.
        if (options.dispatchFingerprint) await runtimeManager.start(project);
        else await runtimeManager.startWhenRoom(project);
        if (options.dispatchFingerprint) {
          const state = await runtimeManager.sessionInbox(project, session.sessionId);
          if (!state || state.running !== false || state.queued !== 0) throw new HttpError(409, "vcr_conversation_busy", "The study conversation is busy. Retry when it finishes.");
        }
        promptAttempted = true;
        await runtimeManager.dispatchPrompt(project, session.sessionId, {
          recordPromptActor: request => recordExtensionPromptActor(user, project, request),
          ...(options.beforePrompt ? {beforePrompt:options.beforePrompt} : {}),
          text: promptText,
          system: options.systemSupplement ? `${prepared.system ?? ""}\n\n${options.systemSupplement}` : prepared.system,
          routedCapability: prepared.routedCapability,
          memoryContext: prepared.memoryContext,
          agent: options.nativeContinuation ? route.effectiveRuntimeAgent : routed?.runtimeAgent ?? session.runtimeAgent ?? answerAgent?.runtimeAgent ?? null,
          model: `deepseek/${config.deepseekModel}`,
          runId: dispatchedRun.id,
          requestId: dispatchedRun.kernelRequestIds?.at(-1),
          strictContext: true,
          // Calculation completion resumes unattended; a person's channel message remains attended.
          unattended: options.nativeContinuation === true || options.unattended === true,
        });
        await acknowledgeResident(project, dispatchedRun, resident);
      } catch (error) {
        if (options.dispatchFingerprint && !promptAttempted) error.definitivelyRejected = true;
        throw error;
      }
    },{beforeReserve:options.beforeReserve ?? null});
    };
    return pluginService ? pluginService.withAdmission(project, dispatch) : dispatch();
  }

  /**
   * A project as the sidebar lists it, with how much it has been used (runs, the last moment anything happened in one) and when it
   * was last active (`lastActiveAt`): the latest of that, its conversations' own last moments and the moment it was made, so a
   * project made a minute ago sorts above one worked in last week. A ledger that cannot be read is reported as unknown activity for
   * that row, never as a failed list.
   * @param {any} user @param {{ id: string, createdAt?: string | null }} item
   */
  async function withProjectActivity(user, item) {
    const made = typeof item.createdAt === "string" ? item.createdAt : null;
    try {
      const project = await store.requireProject(user, item.id);
      const [summary, sessions] = await Promise.all([agentRuns.activitySummary(project), researchSessions.list(project).catch(() => [])]);
      const moments = [summary.lastActivityAt, made, ...sessions.map((entry) => entry.updatedAt)]
        .filter((at) => typeof at === "string" && Number.isFinite(Date.parse(at)));
      const latest = moments.reduce((best, at) => (best === null || Date.parse(at) > Date.parse(best) ? at : best), /** @type {string | null} */ (null));
      return { ...item, ...summary, lastActiveAt: latest === null ? null : new Date(latest).toISOString() };
    } catch {
      return { ...item, runCount: 0, lastActivityAt: null, lastActiveAt: made };
    }
  }

  /**
   * A chat message the model judged to add to the task already running: the
   * page's 「补充」 route, same run, same contract (`/api/agent-runs/:id/steer`).
   * @param {any} user @param {any} project @param {string} runId @param {string} text
   */
  async function steerChannelRun(user, project, runId, text) {
    const run = (await agentRuns.list(project)).find((item) => item.id === runId);
    if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
    const correctionRequestId = randomId("req_");
    const updated = await agentRuns.recordCorrection(project, runId, correctionRequestId, String(text));
    await runtimeManager.dispatchPrompt(project, run.sessionId, {
      recordPromptActor: request => recordExtensionPromptActor(user, project, request),
      text: `<evimed-correction>${String(text).slice(0, 4000)}</evimed-correction>`,
      runId,
      requestId: correctionRequestId,
      mode: "steer",
      strictContext: true,
      // A person's correction from their channel.
      unattended: false,
    });
    return { corrections: updated?.corrections ?? 0 };
  }

  // rt: warm the most recently used project's runtime at sign-in (plan §3.1 #8).
  // Kernel mode only: the mock runtime is the suite's fake, and a fake started
  // on every sign-in would be a runtime no test asked for. A password sign-in
  // warms only when it asks (`warm: true`, which the web app sends): scripts
  // sign in through the same route, and each of their sign-ins started a
  // runtime nobody opened — the smoke left one behind for CI's cleanup check,
  // and an acceptance lane's took one of its account's two runtime slots.
  function warmAfterSignIn(userId) {
    if (!config.runtimeWarmOnSignIn || config.runtimeMode !== "kernel") return;
    void (async () => {
      const user = await store.userById(String(userId));
      if (!user) return;
      const listed = (await store.listProjects(user)).filter((entry) => !entry.archivedAt && !hiddenFor(user.id, entry.id));
      await runtimeManager.warmMostRecent(await Promise.all(listed.map((entry) => store.requireProject(user, entry.id))));
    })().catch(() => {
      // isolated: a warm start is a head start, never a precondition.
    });
  }

  const dataAnalysisService = productDocuments ? new DataAnalysisService({
    config, documents: productDocuments, store,
    withDispatchLock: createDataAnalysisDispatchLock(config),
    createProject: (user, body) => createResearcherProject(user, body, true),
    deleteProject: deleteResearcherProject,
    upload: (user, project, rel, buffer) => writeProjectUpload({ user, project, config }, { root: "workspace", rel, buffer, register: false }),
    createSession: project => createDataAnalysisSession(project, { registry: agentRegistry, runtime: runtimeManager, sessions: researchSessions }),
    dispatch: dispatchChannelRun,
    listRuns: project => agentRuns.list(project),
    cancel: stopRunForUser,
  }) : null;
  const dataAnalysisRoutes = createDataAnalysisRoutes({ config, apiKeys: agentApiKeys, store, service: dataAnalysisService, mutation: maintenanceMutation, resolveAgentKey });

  async function context(req, res) {
    const user = await store.ensureUser(req, res);
    const project = await store.selectedProject(req, user);
    const tenant = { id: user.tenantId ?? user.id, model: "individual-account", role: "owner" };
    return { config, store, runtimeManager, commands, req, res, user, tenant, project };
  }

  async function handle(req, res) {
    // rt: a public gateway request is answered here or rewritten to the
    // internal gateway path the dispatch below knows (plan §3.1 #5).
    if (runtimeGatewayEntry.matches(req) && await runtimeGatewayEntry.handle(req, res)) return;
    if (req.method === "GET" && req.url?.startsWith(`${MOBILE_FRONTIER_ITEMS_PREFIX}/`)
        && (isFrontierItemsPath(routePath(req).slice(MOBILE_FRONTIER_ITEMS_PREFIX.length))
          || isFrontierItemDetailPath(routePath(req).slice(MOBILE_FRONTIER_ITEMS_PREFIX.length)))) {
      req.url = req.url.slice(MOBILE_FRONTIER_ITEMS_PREFIX.length);
    }
    const requestId = requestIdFor(req);
    const pathname = routePath(req);
    const operation = operationalMetrics.start(req, pathname);
    let operationErrorCode = null;
    let operationFinished = false;
    let releaseMutation = null;
    const finishOperation = (disconnected = false) => {
      if (operationFinished) return;
      operationFinished = true;
      operationalMetrics.finish(operation, {
        statusCode: disconnected && !res.headersSent ? 499 : res.statusCode,
        errorCode: operationErrorCode,
      });
    };
    res.once("finish", () => finishOperation(false));
    res.once("close", () => finishOperation(true));
    res.setHeader("X-Open-Science-Request-Id", requestId);
    applySecurityHeaders(res, config);
    applyCors(req, res, config);
    // The gateways answer before the try block below, so nothing they do
    // reaches errorAudit. Give them the same ledger and the same metric label
    // the API routes get, through the one funnel each of them already has.
    const recordGatewayFailure = (failure) => {
      operationErrorCode = typeof failure?.code === "string" ? failure.code : "gateway_failed";
      void appendErrorRecord(config, req, pathname, {
        status: Number.isSafeInteger(failure?.status) ? failure.status : 502,
        code: operationErrorCode,
        requestId,
        truncated: failure?.truncated === true,
        upstream: failure?.upstream ?? null,
        modelUpstream: pathname.startsWith('/internal/model/') ? safeModelUpstreamFailure(failure) : null,
        modelActivity: pathname.startsWith('/internal/model/') ? safeModelActivity(failure) : null,
      });
    };
    const gateway = pathname.startsWith(`${RESULT_GATEWAY_PATH}/`)
      ? resultGatewayHandler
      : pathname.startsWith(`${DATA_SEMANTICS_GATEWAY_PATH}/`)
      ? dataSemanticsGatewayHandler
      : pathname === TOOL_UNIVERSE_GATEWAY_PATH
      ? toolUniverseGatewayHandler
      : pathname === KB_BROWSE_GATEWAY_PATH
      ? kbBrowseGatewayHandler
      : pathname.startsWith(`${CAPSULE_GATEWAY_PATH}/`)
      ? capsuleGatewayHandler
      : pathname.startsWith(`${MEMORY_GATEWAY_PATH}/`)
      ? memoryGatewayHandler
      : isModelGatewayPath(pathname)
      ? modelGatewayHandler
      : pathname === REVISION_GATEWAY_PATH
        ? revisionGatewayHandler
      : pathname === PUBLIC_SOURCE_GATEWAY_PATH
        ? publicSourceGatewayHandler
      : pathname === CONNECTOR_CREDENTIAL_GATEWAY_PATH
        ? connectorCredentialGatewayHandler
      : pathname === ENGINE_USAGE_PATH
        ? engineUsageHandler
      : pathname === JUDGE_GATEWAY_PATH
        ? judgeGatewayHandler
      : pathname === ENGINE_MODEL_TOKEN_PATH
        ? engineModelTokenHandler
        : pathname === WEB_SEARCH_GATEWAY_PATH
          ? webSearchGatewayHandler
          : pathname === GEO_PROBE_GATEWAY_PATH
            ? geoProbeGatewayHandler
            : pathname === KB_SEARCH_GATEWAY_PATH
              ? kbSearchGatewayHandler
              : pathname === FRONTIER_GATEWAY_PATH
                ? frontierGatewayHandler
                : pathname.startsWith(REVIEW_GATEWAY_PREFIX)
                  ? reviewGatewayHandler
                  : pathname.startsWith(`${GEO_GATEWAY_PATH}/`)
                    ? geoGatewayHandler
                    : pathname === PATIENT_MATCHING_GATEWAY_PATH
                      ? patientMatchingGatewayHandler
                    : pathname.startsWith(`${VCR_GATEWAY_PATH}/`)
                      ? vcrGatewayHandler
                      : pathname.startsWith(`${EXTENSION_GATEWAY_PATH}/`)
                        ? (request, response) => {
                          if (!hostedExtensions) { sendError(response, new HttpError(503, "product_state_unavailable", "Extension execution is unavailable.")); return; }
                          return hostedExtensions.gateway(request, response);
                        }
                        : null;
    if (gateway) {
      try {
        await gateway(req, res, recordGatewayFailure);
      } catch (error) {
        // These handlers answer before the try below, so anything they throw
        // past their own catch used to land as an unhandled rejection on
        // `void handle(req, res)` — the process exiting rather than a 502.
        recordGatewayFailure({
          code: "gateway_handler_failed",
          status: 502,
          truncated: res.headersSent && !res.writableEnded,
        });
        if (res.headersSent || res.destroyed) {
          if (!res.destroyed) res.destroy();
        } else {
          sendJson(res, 502, { error: { code: "gateway_handler_failed", message: "The gateway failed." } });
        }
      }
      return;
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }
    try {
      await enforceRequestRateLimits(req, pathname);
      if (pathname === "/api/ops/maintenance" && ["GET", "POST"].includes(req.method)) {
        if (!maintenanceService) throw new HttpError(404, "not_found", "Route not found.");
        assertMaintenanceAccess(req, config);
        if (req.method === "GET") {
          // `?activity=1`: what is running, lease or not — read by the
          // release switch before it moves `current` (host-release-switch.sh).
          const withActivity = new URL(req.url ?? "/", "http://localhost").searchParams.get("activity") === "1";
          const status = await maintenanceService.status();
          sendJson(res, 200, { data: withActivity
            ? { ...status, activity: await maintenanceService.activity(), interactive: await maintenanceService.interactiveActivity() } : status });
          return;
        }
        const body = assertObject(await readJson(req, config.maxJsonBytes), "maintenance request");
        const action = assertString(body.action, "maintenance action", { max: 16 });
        let data;
        if (action === "request") {
          data = await maintenanceService.request({ requestId: body.requestId, ttlSeconds: body.ttlSeconds });
        } else if (action === "hold") {
          data = await maintenanceService.hold({ requestId: body.requestId });
        } else if (action === "release") {
          data = await maintenanceService.release({ requestId: body.requestId });
        } else {
          throw new HttpError(400, "maintenance_request_invalid", "Maintenance action must be request, hold or release.");
        }
        sendJson(res, 200, { data });
        return;
      }
      // Alertmanager's deliveries (alertReceiver.mjs), before the CSRF gate
      // and the maintenance admission for the same reason as the route below:
      // no cookie, a bearer credential of its own — and an alert raised while
      // the service drains is exactly one an operator must still receive.
      if (pathname === ALERT_RECEIVER_PATH) {
        await alertReceiver.handle(req, res);
        return;
      }
      // Before the CSRF gate, deliberately. This surface carries no cookie: it
      // is authenticated by an account API key in an Authorization header, and
      // a browser cannot be made to attach one cross-site the way it attaches
      // a cookie — so the attack CSRF defends against does not exist here,
      // while the gate itself would refuse every external agent with
      // "Authentication required" for want of a session it was never going to
      // have.
      if (await dataAnalysisRoutes(req, res)) return;
      if (await agentMemoryRoutes(req, res)) return;
      // The public evidence feed carries no session either: what it lists is what the platform published to be read.
      if (await evidenceFeedRoutes(req, res)) return;
      // The public evidence pages and their API: no session either, and nothing of them runs while their switch is off.
      if (await evidencePublicRoutes(req, res)) return;
      // Service access without a cookie: the public key set, and a service's own
      // calls (token introspection, audit delivery) under /internal/.
      if (await serviceAccessRoutes.gateway(req, res)) return;
      // Internal cross-DB evidence zone deduplication endpoint for the legacy Java service (Bearer token authenticated, no cookie/CSRF).
      if (await evidenceZoneDedupRoutes(req, res)) return;
      // A device token (own-app reservation, off by default) is read here, so
      // the store's session and CSRF checks below recognise the request.
      if (!req[DEVICE_REQUEST]) await im.authenticateDevice(req, pathname);
      // A closing page's beacon of frontier events cannot set the CSRF header: its token rides in the body and is moved into the
      // header here, before the one CSRF check (frontierRoutes.mjs `frontierEventsBeacon`). Every other request is untouched.
      await frontierEventsBeacon(req);
      await store.assertCsrf(req, pathname);
      if (maintenanceService && requestStartsMutation(req, pathname)) {
        releaseMutation = await maintenanceService.admitMutation();
      }
      if (await evimedAuthRoutes(req, res, operation.startedAt)) return;
      if (await evimedSearchRoutes(req, res)) return;
      if (await evimedEvidenceZoneRoutes(req, res)) return;
      if (await evimedEvidenceCardsRoutes(req, res)) return;
      if (await evimedMembershipRoutes(req, res)) return;
      if (await evidenceZoneLinkRoutes(req, res)) return;
      if (await evidenceZoneCreationRoutes(req, res)) return;
      if (await searchTopicsRoutes(req, res)) return;
      if (await authSessionRoutes(req, res)) return;
      if (await serviceAccessRoutes.routes(req, res)) return;
      if (await personalSkillTransferRoutes(req, res)) return;
      if (await skillLibraryRoutes(req, res)) return;
      if (await pluginRoutes(req, res)) return;
      if (await inventoryRoutes(req, res)) return;
      if (await extensionRoutes(req, res)) return;
      if (await capsuleRoutes(req, res)) return;
      if (await notificationRoutes(req, res)) return;
      if (await learningRoutes(req, res)) return;
      if (await kbSearchRoutes(req, res)) return;
      if (await sourceRoutes(req, res)) return;
      if (knowledgePageRoutes && await knowledgePageRoutes(req, res)) return;
      if (await personalLibraryRoutes(req, res)) return;
      if (await library.routes(req, res)) return;
      if (await researchDbRoutes(req, res)) return;
      if (await researchTeamRoutes(req, res)) return;
      if (await evidenceUpkeepRoutes(req, res)) return;
      if (await evidenceZoneRoutes(req, res)) return;
      if (await evidencePublishRoutes(req, res)) return;
      if (await frontierRoutes(req, res)) return;
      if (await researchHandoffRoutes(req, res)) return;
      if (await reviewRoutes(req, res)) return;
      if (await creditsRoutes(req, res)) return;
      if (await allowanceRoutes(req, res)) return;
      if (await simulatedWalletRoutes(req, res)) return;
      if (await geoRoutes(req, res)) return;
      if (await documentExportRoutes(req, res)) return;
      if (await resultRoutes(req, res)) return;
      if (await resultCaptureRepairRoutes(req, res)) return;
      if (await resultReuseRoutes(req, res)) return;
      if (await resultImpactRoutes(req, res)) return;
      if (await dataSemanticsRoutes(req, res)) return;
      if (await resultSourceUpdatesRoutes(req, res)) return;
      if (await resultReplayRoutes(req, res)) return;
      if (await availability.routes(req, res)) return;
      if (await patientMatchingRoutes(req, res)) return;
      if (await vcrRoutes(req, res)) return;
      if (await im.routes(req, res)) return;
      if (await routingDecisionRoutes(req, res)) return;

      if (pathname === "/api/health") {
        sendJson(res, 200, {
          data: {
            ok: true,
            runtimeMode: config.runtimeMode,
            runtimeControlPlane: config.runtimeControllerMode,
            releaseId: config.releaseManifest?.app.releaseId ?? null,
          },
        });
        return;
      }

      if (pathname === "/api/ready") {
        if (maintenanceService && (await maintenanceService.status()).state !== "open") {
          throw new HttpError(503, "maintenance_active", "The service is temporarily draining for maintenance.");
        }
        const readiness = await readinessStatus(config, store, runtimeManager, memorySettings, memoryIndexWorker, usageLedger, notificationService, documentParser, openListConnector, productDatabase, memoryIndexProvider, frontier, review, geo, vcr, credits, judgeService, capsuleService, { engine: openVikingEngine, modelCaller: openVikingModelCaller, nativeMemoryWorker, knowledge: knowledgeStatus }, researchDbRoutes);
        sendJson(res, readiness.ok ? 200 : 503, { data: readiness });
        return;
      }

      if (pathname === "/api/ops/metrics" && (req.method === "GET" || req.method === "HEAD")) {
        await sendOperatorMetrics(req, res, {
          judgeService,
          recallDecision,
          openViking: { engine: openVikingEngine, modelCaller: openVikingModelCaller, nativeMemoryWorker, knowledge: knowledgeStatus },
          config,
          store,
          taskManager,
          runtimeManager,
          memorySettings,
          memoryIndexProvider,
          capsuleService,
          memoryIndexWorker,
          usageLedger,
          notificationService,
          documentParser,
          openList: openListConnector,
          productDatabase,
          operationalMetrics,
          webVitals,
          activeCommands,
          runMetrics,
          imMetrics: im.service ? () => im.service.metrics() : null,
          webReader,
          deepseekTools,
          sourceUpdates,
          sourceChanges,
          frontier,
          review,
          geo,
          vcr,
          credits,
          learning: { enabled: Boolean(learningWorker), counters: learningMetrics },
          alertReceiver,
          availability,
          eventPump: runtimeEventPump,
          evolutionSignals: evolutionSignalStore,
          evolutionRetention,
          evidenceBudget,
          predictionRegistry,
          entityVocabulary,
          evidencePublish,
          evidenceUpkeep,
          evidenceFeed,
          evidencePublic: evidencePublicRoutes,
          evidenceFlywheel,
          evidenceOutcomes,
          officialPromotion,
          officialPacks,
          researchDb: researchDbRoutes,
          runLifecycle: { runs: agentRuns, finished: runFinished },
        });
        return;
      }

      // The evidence flywheel's figures (evidenceFlywheelMetrics.mjs): the north star, the five asset groups and the guardrails, from the tables that
      // already exist. Behind the scrape token like the usage report; off, the route answers by name once the token has been checked.
      if (pathname === "/api/ops/native-memory/consolidation" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        if (!productDatabase) throw new HttpError(503, "product_state_unavailable", "Native memory state is unavailable.");
        const query = new URL(req.url ?? "/", apiBaseFromRequest(req, config)).searchParams;
        const after = query.has("after") ? safeId(query.get("after"), "account cursor") : "";
        const { samples, more } = await productDatabase.transaction(async client => {
          await client.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
          const result = await client.query("SELECT id FROM evimed_control.users WHERE id > $1 ORDER BY id LIMIT 6", [after]);
          const page = [];
          for (const { id } of result.rows.slice(0, 5)) {
            // No engine call while the read-only snapshot holds a pool connection.
            page.push({ id, facts: await nativeMemoryWorker.consolidation.diagnosticFacts(client, id) });
          }
          return { samples: page, more: result.rows.length > page.length };
        });
        const rows = [];
        for (const { id, facts } of samples) {
          try { rows.push(await nativeMemoryWorker.consolidation.diagnose(id, facts)); }
          catch (error) {
            rows.push({ userId: id, eligible: null, blockers: ["unavailable"], code: safeLogId(error?.code) ?? "native_memory_diagnostic_failed" });
          }
        }
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: { rows, nextAfter: more ? rows.at(-1)?.userId : null } });
        return;
      }

      if (pathname === "/api/ops/evidence-flywheel" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        if (!evidenceFlywheel) throw new HttpError(404, "evidence_flywheel_not_enabled", "The evidence flywheel's figures are not enabled.");
        const url = new URL(req.url ?? "/", apiBaseFromRequest(req, config));
        const asked = url.searchParams.get("weeks");
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: await evidenceFlywheel.snapshot(asked === null ? {} : { weeks: /^\d+$/.test(asked) ? Number(asked) : Number.NaN }) });
        return;
      }

      // The feed's use and supply per day (frontierUsage.mjs): readers, item and event reads, stars, follows, the frontier's notices (inbox and Feishu),
      // sources by state, discovery, the paid providers and the model's spend. Behind the scrape token like the figures above; with the frontier off the
      // route answers by name once the token has been checked.
      if (pathname === "/api/ops/frontier-usage" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        if (!frontier?.usage) throw new HttpError(404, "frontier_not_enabled", "The frontier feed is not enabled.");
        const asked = new URL(req.url ?? "/", apiBaseFromRequest(req, config)).searchParams.get("days");
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: await frontier.usage.snapshot(asked === null ? {} : { days: /^\d+$/.test(asked) ? Number(asked) : Number.NaN }) });
        return;
      }

      // What readers do with what the feed serves them (frontierReadingMetrics.mjs): click-through by genre, slot, surface and position,
      // dwell, reach-end, D1/D7 return and onboarding, per day. Behind the scrape token; with the frontier off it answers by name.
      if (pathname === "/api/ops/frontier-reading" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        if (!frontier?.reading) throw new HttpError(404, "frontier_not_enabled", "The frontier feed is not enabled.");
        const asked = new URL(req.url ?? "/", apiBaseFromRequest(req, config)).searchParams.get("days");
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: await frontier.reading.snapshot(asked === null ? {} : { days: /^\d+$/.test(asked) ? Number(asked) : Number.NaN }) });
        return;
      }

      // What each purpose cost across every account (X1): the operator's cost
      // report, behind the scrape token the metrics above use. Money is read
      // from the ledger here rather than exported as a metric, because a price
      // summed in Prometheus would be summed again on every scrape window.
      if (pathname === "/api/ops/usage/by-purpose" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        if (!usageLedger) throw new HttpError(503, "usage_ledger_unavailable", "Durable usage accounting is unavailable.");
        const url = new URL(req.url ?? "/", apiBaseFromRequest(req, config));
        const days = Number(url.searchParams.get("days") ?? 7);
        if (!Number.isSafeInteger(days) || days < 1 || days > 366) {
          throw new HttpError(400, "usage_report_days_invalid", "days must be a whole number from 1 to 366.");
        }
        const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        sendJson(res, 200, { data: {
          days, since: since.toISOString(), currency: "CNY", rows: await usageLedger.usageByPurpose({ since }),
        } });
        return;
      }

      // What the deployment really did, for the release audit to cite beside what an outside probe saw (availabilityService.mjs
      // `export`): every operation record in full, with the run, dispatch, session and result-version references the
      // ordinary catalogue never shows. Behind the scrape token, like the usage report above.
      if (pathname === "/api/ops/availability" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: await availability.service.export() });
        return;
      }

      if (pathname === "/api/auth/methods" && req.method === "GET") {
        // Two login paths can be offered at once: a deployment migrating to the
        // EviMed shell keeps its own operator accounts signing in with a
        // password while the shell's researchers arrive through EviMed. With the
        // EviMed mode off this answers exactly what it answered before.
        const mode = config.authMode === "evimed" ? { mode: "evimed" } : oidcService.methods();
        const evimed = evimedAuth.enabled ? { ...evimedAuth.loginMethod().evimed, ...evimedAccount.loginMethod() } : null;
        sendJson(res, 200, { data: { ...mode, ...(evimed ? { evimed } : {}) } });
        return;
      }

      if (pathname === "/api/auth/oidc/start" && req.method === "GET") {
        try {
          await oidcService.start(req, res);
          await securityAudit(config, "auth.oidc.start", "completed", {});
        } catch (err) {
          await securityAudit(config, "auth.oidc.start", "failed", {
            code: err instanceof HttpError ? err.code : "internal_error",
          });
          throw err;
        }
        return;
      }

      if (pathname === "/api/auth/oidc/callback" && req.method === "GET") {
        try {
          const user = await oidcService.callback(req, res);
          await securityAudit(config, "auth.oidc.callback", "completed", { userId: user.id });
          warmAfterSignIn(user.id);
        } catch (err) {
          await securityAudit(config, "auth.oidc.callback", "failed", {
            code: err instanceof HttpError ? err.code : "internal_error",
          });
          throw err;
        }
        return;
      }

      if (pathname === "/api/auth/login" && req.method === "POST") {
        if (config.authMode !== "local") {
          throw new HttpError(404, "auth_method_disabled", "Local password authentication is disabled.");
        }
        let username = "";
        try {
          // Before there is a session there is no CSRF token to ask for: a page on another site must not be able to sign a visitor in as
          // someone else (a login CSRF). A script that posts with no browser headers is unaffected.
          assertSameSiteBrowserRequest(req, config);
          const body = await readJson(req, config.maxJsonBytes);
          username = assertString(body.username, "username", { max: 64 });
          const password = assertString(body.password, "password", { max: 4096 });
          const login = await store.login(username, password, req, res);
          await securityAudit(config, "auth.login", "completed", { username });
          sendJson(res, 200, { data: login });
          if (body.warm === true) warmAfterSignIn(login.user.id);
        } catch (err) {
          await securityAudit(config, "auth.login", "failed", {
            username,
            code: err instanceof HttpError ? err.code : "internal_error",
          });
          throw err;
        }
        return;
      }

      if (pathname === "/api/auth/register" && req.method === "POST") {
        // Registration exists only where a password is the credential. Under
        // OIDC the identity provider owns the account, and under development
        // auth there is nothing to register into.
        if (config.authMode !== "local") {
          throw new HttpError(404, "auth_method_disabled", "Local password authentication is disabled.");
        }
        if (!config.selfRegistrationEnabled) {
          throw new HttpError(403, "self_registration_disabled", "This deployment does not accept new accounts.");
        }
        let username = "";
        try {
          // Registration signs the new account in, so it is the same login CSRF as `/api/auth/login`.
          assertSameSiteBrowserRequest(req, config);
          const body = await readJson(req, config.maxJsonBytes);
          username = assertString(body.username, "username", { max: 64 });
          const password = assertString(body.password, "password", { max: 4096 });
          const name = body.name === undefined ? username : assertString(body.name, "name", { max: 64 });
          await store.createUser(username, password, name);
          // Signed in by the same call. A registration that leaves someone on
          // the login page has them type the credential they just chose, and
          // the first thing they learn about the product is that it did not
          // notice.
          const login = await store.login(username, password, req, res);
          await securityAudit(config, "auth.register", "completed", { username });
          sendJson(res, 201, { data: login });
          if (body.warm === true) warmAfterSignIn(login.user.id);
        } catch (err) {
          await securityAudit(config, "auth.register", "failed", {
            username,
            code: err instanceof HttpError ? err.code : "internal_error",
          });
          throw err;
        }
        return;
      }

      if (pathname === "/api/auth/logout" && req.method === "POST") {
        const { user } = await store.ensureSessionUser(req, res);
        await store.logout(req);
        await managedBrowser.closeOwner(user.id).catch(async () => { await securityAudit(config, "browser.cleanup", "pending", { userId: user.id }); });
        clearSessionCookie(res, config.sessionCookieName);
        await securityAudit(config, "auth.logout", "completed", { userId: user.id });
        sendJson(res, 200, { data: true });
        return;
      }

      if (pathname === "/api/auth/password" && req.method === "POST") {
        // The account's own password, changed by the account: the current
        // one proves it is the owner asking, as deletion does, and the CSRF
        // token proves the request is the shell's. Other browser sessions of
        // the account stay signed in; a password change is not a sign-out.
        const { user, session } = await store.ensureSessionUser(req, res);
        if (session?.csrfToken && req.headers["x-open-science-csrf"] !== session.csrfToken) {
          throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
        }
        const body = await readJson(req, config.maxJsonBytes);
        const currentPassword = assertString(body.currentPassword, "currentPassword", { max: 4096 });
        const nextPassword = assertString(body.newPassword, "newPassword", { max: 4096 });
        try {
          await store.changePassword(user.id, currentPassword, nextPassword);
          await securityAudit(config, "auth.password", "completed", { userId: user.id });
        } catch (err) {
          await securityAudit(config, "auth.password", "failed", {
            userId: user.id,
            code: err instanceof HttpError ? err.code : "internal_error",
          });
          throw err;
        }
        sendJson(res, 200, { data: true });
        return;
      }

      if (pathname === "/api/auth/dev-login" && req.method === "POST") {
        if (config.authMode !== "development") {
          throw new HttpError(404, "auth_method_disabled", "Development authentication is disabled.");
        }
        const ctx = await context(req, res);
        sendJson(res, 200, { data: { user: { id: ctx.user.id, name: ctx.user.name } } });
        warmAfterSignIn(ctx.user.id);
        return;
      }

      if (pathname === "/api/me" && req.method === "GET") {
        const { user, session } = await store.ensureSessionUser(req, res);
        // A browser remembers its project and sends it on every request,
        // including this one. Deleting that project — from another device, or
        // from this one with the tab still open — used to make this route 404,
        // and this route is what the shell asks before it renders anything: the
        // account became unopenable, and logging in again did not help because
        // the browser sent the same dead id. Falling back to the default here
        // is what lets the answer say which project was actually selected, so
        // the browser can correct itself.
        const project = await store.selectedProject(req, user).catch(async (error) => {
          if (error?.code !== "project_not_found") throw error;
          return store.defaultProject(user);
        });
        sendJson(res, 200, {
          data: {
            user: { ...store.publicUser(user),
              accountGeneration: geoAccountGeneration(user),
              ...(["local", "evimed", "oidc", "development"].includes(user.authType) ? { authType: user.authType } : {}) },
            tenant: { id: user.tenantId ?? user.id, model: "individual-account", role: "owner" },
            project: { id: project.id, name: project.name },
            projects: (await store.listProjects(user)).filter((item) => !hiddenFor(user.id, item.id)),
            // The conversation to reopen in this project (C4), or null when
            // the researcher has not worked here yet — or the ledger cannot be
            // read, which is not a reason the shell should fail to render.
            lastSessionId: await agentRuns.lastSessionId(project).catch(() => null),
            csrfToken: session.csrfToken,
            // Whether this account sees the operations page. Presentation
            // only: `config.operatorUsers` decides which menu the shell draws,
            // and every route the page calls keeps its own authorization, so a
            // browser that sets this to true by hand gains a link, not access.
            operator: config.operatorUsers.includes(user.id),
            // Which optional modules this account sees. Presentation too: the
            // module's own routes answer 404 to anyone it does not.
            // `openList`: whether 连接网盘 has anything to import — OpenList
            // configured AND a storage under its tenant root, from the probe
            // readiness uses. The last known answer is served at once and
            // refreshed behind it; an OpenList that cannot say is `false`.
            features: { loginSessions: session.device !== true, knowledgeSearch: Boolean(kbIndex), frontier: Boolean(frontier) && frontierAudienceAllows(config, user), review: Boolean(review),
              evimedSearch: evimedSearch.enabled,
              // 「知识页」: the compile is on for this deployment (the pages that exist are readable either way).
              knowledgePages: Boolean(knowledgePages?.enabled),
              // Sharing a capsule with other accounts, and subscribing a project to an evidence zone: each its own switch, and the
              // second the frontier's audience too. The panels are drawn only where the server says so.
              capsuleShare: Boolean(capsuleSharing),
              agentMemoryApi: agentMemoryAvailable(config, user),
              zoneSubscription: Boolean(zoneSubscriptions?.enabled) && Boolean(frontier) && frontierAudienceAllows(config, user),
              geo: Boolean(geo) && geoAudienceAllows(config, user),
              vcr: Boolean(vcr) && vcrAudienceAllows(config, user),
              // 「记忆地图」 (the memory page's 地图 tab): with the memory subsystem and its own switch, as the map's routes decide (memoryMap.mjs).
              memoryRecallRecords: config.memoryEnabled !== false,
              memoryMap: config.memoryEnabled !== false && config.memoryMapEnabled !== false,
              openList: openListConnector
                ? await openListConnector.storageStatus({ allowStale: true }).then((status) => status.storage === "mounted", () => false)
                : false },
            runtime: {
              kernel: RUNTIME_KERNEL_NAME,
              // Where the kernel's own browser application is served. Empty
              // when this deployment does not serve it, which is how the shell
              // knows to render its own session view instead of a frame.
              uiOrigin: config.runtimeUiProxyEnabled ? String(config.runtimeUiPublicOrigin ?? "") : "",
            },
          },
        });
        return;
      }

      // What a signed-in shell may fetch ahead of opening a conversation (`shellPreload.ts`): the kernel's content-addressed files
      // this process already holds. Empty until someone has opened one since it started, and a start is never asked for here.
      if (pathname === "/api/runtime-ui/preload" && req.method === "GET") {
        await store.ensureSessionUser(req, res, { allowDevAuth: false });
        const origin = config.runtimeUiProxyEnabled ? String(config.runtimeUiPublicOrigin ?? "").replace(/\/$/, "") : "";
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: { origin, paths: origin ? runtimeManager.preloadableUiAssets() : [] } });
        return;
      }

      if (pathname === "/api/runtime-ui/frames" && req.method === "POST") {
        if (!config.runtimeUiProxyEnabled) throw new HttpError(404, "runtime_ui_not_enabled", "The native UI is not enabled.");
        const { user, session } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
        if (req.headers["x-open-science-csrf"] !== session.csrfToken) throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
        const body = assertObject(await readJson(req, config.maxJsonBytes), "runtime UI frame");
        if (Object.keys(body).some((key) => !["projectId", "scope"].includes(key))) throw new HttpError(400, "runtime_ui_frame_payload_invalid", "The frame scope is invalid.");
        const projectId = assertString(body.projectId, "projectId", { max: 128 });
        assertClientProject(projectId);
        const resolved = body.scope ? await resolveGeoFrame(user, body.scope) : null;
        const project = resolved?.project ?? await store.requireProject(user, projectId);
        if (project.id !== projectId) throw new HttpError(403, "runtime_ui_frame_invalid", "The frame project changed.");
        const frame = issueRuntimeUiFrame({ config, req, user, session, project, delegation: resolved?.principal ?? null });
        // The capsule's workspace-level profile is gone (it is part of the conversation's own context now,
        // `ResidentProfiles`): empty any the project still holds, so a turn typed into this window is not handed a stale one.
        // Not awaited — opening the window must not wait on a write — and the window's own boot takes far longer.
        void runtimeManager.withdrawCapsuleProfileFile(project);
        // And the bindings of conversations opened before the binding file existed, so their next typed turn is a
        // session of their capability from its first request. Not awaited, for the same reason.
        void researchSessions.list(project).then((sessions) => runtimeManager.syncSessionBindings(project, sessions)).catch(() => {});
        res.setHeader("Set-Cookie", frame.cookie);
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 201, { data: { frameId: frame.frameId, frameUrl: frame.frameUrl, expiresAt: frame.expiresAt, renewalToken: frame.renewalToken } });
        return;
      }

      if (pathname.startsWith("/api/runtime-ui/frames/") && pathname.endsWith("/renew") && req.method === "POST") {
        if (!config.runtimeUiProxyEnabled) throw new HttpError(404, "runtime_ui_not_enabled", "The native UI is not enabled.");
        const { user, session } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
        if (req.headers["x-open-science-csrf"] !== session.csrfToken) throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
        const body = assertObject(await readJson(req, 8192), "runtime UI frame renewal");
        if (Object.keys(body).some((key) => key !== "renewalToken")) throw new HttpError(400, "runtime_ui_frame_payload_invalid", "Only the original renewal proof is accepted.");
        const frameId = pathname.slice("/api/runtime-ui/frames/".length, -"/renew".length);
        const renewalToken = assertString(body.renewalToken, "renewalToken", { max: 4096 });
        const frame = renewRuntimeUiFrame({ config, req, user, session, frameId, renewalToken });
        if (frame.claims.delegation) await resolveGeoFrame(user, { kind: "geo", geoProjectId: frame.claims.delegation.geoProjectId,
          sessionId: frame.claims.delegation.rootSessionId }, frame.claims.delegation);
        else await store.requireProject(user, frame.claims.projectId);
        runtimeUi.refreshFrameBinding(frame);
        res.setHeader("Set-Cookie", frame.cookie);
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, 200, { data: { frameId: frame.frameId, frameUrl: frame.frameUrl, expiresAt: frame.expiresAt, renewalToken: frame.renewalToken } });
        return;
      }

      if (pathname.startsWith("/api/runtime-ui/frames/") && req.method === "DELETE") {
        const { user, session } = await store.ensureSessionUser(req, res, { allowDevAuth: false });
        if (req.headers["x-open-science-csrf"] !== session.csrfToken) throw new HttpError(403, "csrf_required", "A valid CSRF token is required.");
        const frameId = pathname.slice("/api/runtime-ui/frames/".length);
        // This expires the browser's exact Path cookie, not the signed ticket:
        // logout stays the authority boundary, and other frames' cookies are
        // untouched. The frame's own connections are closed before the answer,
        // so a release the shell waits for has freed its runtime's slot by
        // the time the shell starts the next project (UI plan §2.2).
        const expired = releaseRuntimeUiFrameCookie(config, frameId);
        await runtimeUi.releaseFrame(frameId, user.id);
        res.setHeader("Set-Cookie", expired);
        sendJson(res, 200, { data: true });
        return;
      }

      if (pathname === "/api/agents" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        // The default open-domain answer handler is not a user-selectable specialist.
        const listed = (await agentRegistry).list().filter((agent) => agent.id !== OPEN_DOMAIN_ANSWER_AGENT_ID);
        // Each capability says what this deployment can truthfully claim about it. A label: a failure to compute it
        // leaves the catalogue exactly as it was, and no entry is ever left out for what it says.
        const states = await availability.service.capabilityStates(user).catch(() => null);
        sendJson(res, 200, { data: states ? listed.map((agent) => ({ ...agent, availability: states.get(agent.id) ?? null })) : listed });
        return;
      }

      if (await memoryMapRoutes(req, res)) return;
      if (await sourceDeletionRoutes(req, res)) return;
      if (await memoryRoutes(req, res)) return;
      if (await agentKeyRoutes(req, res)) return;
      if (await userFeedbackRoutes(req, res)) return;

      if (pathname === "/api/feedback/events" && req.method === "GET") {
        const ctx = await context(req, res);
        const service = requireFeedbackEvents();
        const url = new URL(req.url ?? "/", apiBaseFromRequest(req, config));
        const subjectType = url.searchParams.get("subjectType");
        const subjectId = url.searchParams.get("subjectId");
        sendJson(res, 200, { data: await service.list(ctx.user.id, {
          trigger: url.searchParams.get("trigger") || null,
          subject: subjectType && subjectId ? { type: subjectType, id: subjectId } : null,
          limit: Number(url.searchParams.get("limit") ?? 50) || 50,
          cursor: url.searchParams.get("cursor"),
        }) });
        return;
      }

      // Only the two deliverable triggers. The memory triggers are recorded by
      // the memory routes above from what actually changed, and a client that
      // could post "the user accepted this inference" could manufacture the
      // evidence the extractor is supposed to earn.
      if (pathname === "/api/feedback/events" && req.method === "POST") {
        const ctx = await context(req, res);
        const service = requireFeedbackEvents();
        const body = assertObject(await readJson(req, config.maxJsonBytes), "feedback event");
        const unknown = Object.keys(body).filter((field) => !["trigger", "runId", "path", "summary"].includes(field));
        if (unknown.length > 0) {
          throw new HttpError(400, "feedback_event_invalid", `Unknown feedback field(s): ${unknown.sort().join(", ")}.`);
        }
        const trigger = assertString(body.trigger, "trigger", { max: 64 });
        if (!["deliverable-adopted", "deliverable-edited"].includes(trigger)) {
          throw new HttpError(400, "feedback_event_invalid", "A client reports a deliverable adoption or a deliverable edit.");
        }
        const runId = safeId(assertString(body.runId, "runId", { max: 120 }), "runId");
        // The run is resolved from the caller's own project first, the way
        // every other run-addressed route here does it. This id is not
        // decoration: it is copied into the distillation payload, into the
        // `method` document the lesson becomes and into its rendered body, so
        // an id no run answers to would attribute a lesson to a run nobody can
        // open — and it is entirely client-chosen.
        const projectRuns = await agentRuns.list(ctx.project);
        if (!projectRuns.some((candidate) => candidate.id === runId)) {
          throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
        }
        const relative = normalizeWorkspaceRelativePath(body.path, "path");
        const summary = assertString(body.summary, "summary", { optional: true, max: 2_000 }) ?? "";
        // The content is the identity: the digest is computed here, from the
        // deliverable the workspace actually holds, so an edit that changed
        // nothing cannot be reported as one and the same edit reported twice is
        // one event.
        const opened = await openScopedFileNoFollow(ctx.project.workspaceDir, resolveScopedPath(ctx.project.workspaceDir, relative))
          .catch((error) => {
            if (error?.code !== "ENOENT") throw error;
            throw new HttpError(404, "file_not_found", "File not found.");
          });
        let contentSha256;
        try {
          if (opened.stat.size > config.maxFileBytes) throw new HttpError(413, "file_too_large", "file is too large.");
          contentSha256 = createHash("sha256").update(await opened.handle.readFile()).digest("hex");
        } finally { await opened.handle.close(); }
        const recorded = await service.record(ctx.user.id, {
          trigger,
          subject: { type: "deliverable", id: deliverableSubjectId(runId, relative) },
          identity: trigger === "deliverable-edited" ? [contentSha256] : [],
          projectId: ctx.project.id,
          runId,
          detail: { path: relative, runId, contentSha256, ...(summary ? { summary } : {}) },
        });
        await audit(ctx, "feedback.record", "completed", { target: recorded.event.id });
        sendJson(res, recorded.created ? 201 : 200, { data: {
          event: recorded.event, distillJobId: recorded.distillJob?.id ?? null,
        } });
        return;
      }

      if (pathname === "/api/research-sessions" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await researchSessions.list(ctx.project) });
        return;
      }

      const historyRoute = /^\/api\/research-sessions\/([^/]+)\/history$/.exec(pathname);
      if (historyRoute && req.method === "GET") {
        const ctx = await context(req, res);
        const sessionId = decodeRouteComponent(historyRoute[1], "research session id");
        const runId = new URL(req.url ?? "/", "http://localhost").searchParams.get("runId");
        const runs = await agentRuns.list(ctx.project);
        const include = new URL(req.url ?? "/", "http://localhost").searchParams.get("include");
        if (include === "tools") {
          if (!runId) throw new HttpError(400, "invalid_request", "Select an exact run for preserved tool evidence.");
          const run = runs.find(item => item.id === runId && item.sessionId === sessionId);
          if (!run) throw new HttpError(404, "run_not_found", "Run not found in this conversation.");
          sendJson(res, 200, { data: await preservedRunEvidence(ctx.project, sessionId, runId, runs) });
        } else {
          sendJson(res, 200, { data: await preservedConversationHistory(ctx.project, sessionId, runs, undefined, { runId }) });
        }
        return;
      }

      // The knowledge-base documents one conversation is limited to (design reference N-14): `kb_search` searches
      // only these, and the conversation's context lists only these. An empty list lifts the limit.
      const vcrReferenceRoute = /^\/api\/research-sessions\/([^/]+)\/vcr-reference$/.exec(pathname);
      if (vcrReferenceRoute && req.method === "POST") {
        const ctx = await context(req, res);
        const body = await readJson(req, 4096);
        const reference = await validateVcrConversationReference(vcr, ctx.user, ctx.project, decodeRouteComponent(vcrReferenceRoute[1], "session id"), body);
        sendJson(res, 200, { data: reference });
        return;
      }

      const originReferenceRoute = /^\/api\/research-sessions\/([^/]+)\/origin-reference$/.exec(pathname);
      if (originReferenceRoute && req.method === "PUT") {
        const ctx = await context(req, res);
        const body = await readJson(req, 4096);
        if (!["frontier-event", "frontier-item"].includes(body?.kind) || !/^[a-z0-9]{12,32}$/.test(body?.id ?? "") || !frontier?.service || !frontier.service.allows(ctx.user)) throw new HttpError(400, "invalid_request", "Invalid conversation reference.");
        // The title is the server's, read through the frontier service as the person's own page reads it: an item or an event they
        // cannot open is not an origin (c3-ask: an item opens a conversation as an event does).
        let reference;
        if (body.kind === "frontier-item") {
          let found;
          try { found = await frontier.service.getItem(ctx.user, body.id); } catch (error) {
            if (error?.code === "frontier_item_not_found") throw new HttpError(404, "frontier_item_not_found", "No such item.");
            throw error;
          }
          const item = found?.body?.item;
          if (!item?.title) throw new HttpError(404, "frontier_item_not_found", "No such item.");
          reference = { kind: "frontier-item", id: item.id, title: String(item.title).slice(0, 300) };
        } else {
          const found = await frontier.service.event(ctx.user, body.id);
          if (!found.event) throw new HttpError(404, "frontier_event_not_found", "No such event.");
          reference = { kind: "frontier-event", id: found.event.id, title: found.event.title };
        }
        sendJson(res, 200, { data: await researchSessions.setOriginReference(ctx.project, decodeRouteComponent(originReferenceRoute[1], "session id"), reference) });
        return;
      }
      const sourceScopeRoute = /^\/api\/research-sessions\/([^/]+)\/source-scope$/.exec(pathname);
      if (sourceScopeRoute && (req.method === "PUT" || req.method === "GET")) {
        const sessionId = decodeRouteComponent(sourceScopeRoute[1], "research session id");
        const ctx = await context(req, res);
        if (req.method === "GET") {
          const session = await researchSessions.get(ctx.project, sessionId);
          sendJson(res, 200, { data: { sourceScope: session?.sourceScope ?? null, sourceScopeMode: session?.sourceScope == null ? "project" : "selected", originReference: session?.originReference ?? null } });
          return;
        }
        const body = await readJson(req, config.maxJsonBytes);
        if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((key) => key !== "sourceIds" && key !== "sourceScopeMode")) {
          throw new HttpError(400, "invalid_research_session", "A source scope has one field, sourceIds.");
        }
        const ids = requestedSourceScope(body.sourceIds, body.sourceScopeMode);
        if (ids?.length && !sourceService) throw new HttpError(503, "product_state_unavailable", "Source storage is temporarily unavailable.");
        // Each is a document of this account that applies to this project — it holds it, or the library puts it here: the ones
        // `kb_search` can see.
        for (const id of ids ?? []) {
          const source = await sourceService.get(ctx.user.id, id).catch(() => null);
          const readable = source && source.deletedAt == null && await sourceService.appliesTo(ctx.user.id, source, ctx.project.id);
          if (!readable) throw new HttpError(404, "source_not_found", "This document is not in the knowledge base.");
        }
        sendJson(res, 200, { data: await researchSessions.setSourceScope(ctx.project, sessionId, ids, ids === null ? "project" : "selected") });
        return;
      }

      if (pathname.startsWith("/api/research-sessions/") && req.method === "PUT") {
        const rawSessionId = pathname.slice("/api/research-sessions/".length);
        if (!rawSessionId || rawSessionId.includes("/")) {
          throw new HttpError(404, "not_found", "Route not found.");
        }
        const sessionId = decodeRouteComponent(rawSessionId, "research session id");
        const ctx = await context(req, res);
        const body = await readJson(req, config.maxJsonBytes);
        if (body?.mode === "specialist") await assertPublicAgent(body.agentId);
        sendJson(res, 200, { data: await researchSessions.put(ctx.project, sessionId, body) });
        return;
      }

      // One conversation's binding (UX-8): `{ data: session }`, or `{ data: null }` for a conversation that is not bound. A request
      // that could not be answered is an error status, never a `null`: "not bound" and "could not read" are different facts, and the
      // page used to draw the second as the first when it read the whole list to find one row.
      const sessionRoute = /^\/api\/research-sessions\/([^/]+)$/.exec(pathname);
      if (sessionRoute && req.method === "GET") {
        const ctx = await context(req, res);
        const sessionId = decodeRouteComponent(sessionRoute[1], "research session id");
        sendJson(res, 200, { data: (await researchSessions.get(ctx.project, sessionId)) ?? null });
        return;
      }

      // One run by its id (UX-11): the run, or a named 404 `agent_run_not_found` - a run that is not in this project is an answer,
      // not an empty list a page has to guess the meaning of. A ledger that cannot be read is the 5xx it already raises.
      const runRoute = /^\/api\/agent-runs\/([^/]+)$/.exec(pathname);
      if (runRoute && req.method === "GET") {
        const ctx = await context(req, res);
        const runId = decodeRouteComponent(runRoute[1], "agent run id");
        const run = (await agentRuns.list(ctx.project)).find((item) => item.id === runId && !item.deleted);
        if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
        const role = runRoleOf(run);
        sendJson(res, 200, { data: role ? { ...run, role } : run });
        return;
      }

      // A researcher renames, shelves or removes a whole conversation in one request (UX-14): the same one-field body as the run
      // route below, applied to every run of the session. Idempotent - setting a label that is already set is a no-op - so a retry
      // after a failure in the middle finishes the rest.
      //   PATCH /api/agent-runs?sessionId=<id>   { title } | { archived } | { deleted: true }
      //   200 { data: { sessionId, runs: [run...] } } · 404 agent_run_not_found (no run in that conversation) · 400 invalid_payload
      if (pathname === "/api/agent-runs" && req.method === "PATCH") {
        const ctx = await context(req, res);
        const sessionId = new URL(req.url ?? "/", "http://localhost").searchParams.get("sessionId");
        if (!sessionId) throw new HttpError(400, "invalid_payload", "sessionId is required.");
        const body = assertObject(await readJson(req, config.maxJsonBytes), "conversation update");
        const fields = Object.keys(body);
        if (fields.length !== 1 || !["title", "archived", "deleted"].includes(fields[0])) {
          throw new HttpError(400, "invalid_payload", "One of title, archived or deleted per update.");
        }
        /** @type {{ title?: string, titleSource?: "user", archived?: boolean, deleted?: true }} */
        let labels;
        if ("title" in body) {
          if (typeof body.title !== "string") throw new HttpError(400, "invalid_payload", "title must be a string.");
          labels = { title: body.title, titleSource: "user" };
        } else if ("archived" in body) {
          if (typeof body.archived !== "boolean") throw new HttpError(400, "invalid_payload", "archived must be a boolean.");
          labels = { archived: body.archived };
        } else {
          if (body.deleted !== true) throw new HttpError(400, "invalid_payload", "deleted can only be set to true.");
          labels = { deleted: true };
        }
        const inSession = (await agentRuns.list(ctx.project)).filter((run) => run.sessionId === sessionId);
        if (inSession.length === 0) throw new HttpError(404, "agent_run_not_found", "No run of this conversation is available.");
        // A conversation still working is stopped first, as for one run: a hidden run that keeps spending is the one thing a reader could never find again.
        if (labels.deleted) for (const run of inSession) if (run.status === "running") await stopRunForUser(ctx.project, run);
        sendJson(res, 200, { data: { sessionId, runs: await agentRuns.recordSessionLabels(ctx.project, sessionId, labels) } });
        return;
      }

      if (pathname === "/api/agent-runs" && req.method === "GET") {
        const ctx = await context(req, res);
        let runs = await agentRuns.withPlanProgress(ctx.project, await agentRuns.recover(ctx.project));
        // The platform's own background runs — a source being understood, a
        // method being distilled — are not the researcher's conversations;
        // listed, they read as conversations nobody started (2026-09-21, the
        // first live distillations appeared in 「我的研究」).
        const registry = await agentRegistry;
        runs = runs.filter((run) => registry?.get?.(String(run.effectiveAgentId ?? run.agentId ?? ""))?.visibility !== "internal");
        // Put away or removed by the researcher: out of the lists, still in
        // the ledger for everything that reads a run by its id. `archived=1`
        // asks for the shelf instead of the desk.
        const shelf = new URL(req.url ?? "/", "http://evimed.local").searchParams.get("archived") === "1";
        runs = runs.filter((run) => !run.deleted && Boolean(run.archived) === shelf);
        // The platform's own back office in this ledger — the independent re-check of a scheduled task's claim — stays in the list,
        // because the task's page reads its progress from it, and says so: `role` is the one mark (`runRoleOf`, from the route
        // reason the control plane wrote at dispatch), and a list of the person's conversations leaves such a run out by it.
        runs = runs.map((run) => { const role = runRoleOf(run); return role ? { ...run, role } : run; });
        // Runs adopted before their first message could be read learn it in
        // the background; this answer does not wait for that (C3).
        agentRuns.backfillQuestions(ctx.project, runs);
        // What each run has spent (C3 `usage`), one query for the whole list.
        // A ledger that cannot be read leaves the runs without the field
        // rather than the list without its runs.
        if (usageLedger && runs.length > 0) {
          const summaries = await usageLedger.summaryRuns(ctx.project.userId, [...new Set(runs.flatMap(runUsageKeys))])
            .catch(() => null);
          if (summaries) runs = runs.map((run) => { const usage = runUsageFrom(summaries, run); return usage ? { ...run, usage } : run; });
        }
        // A conversation trying someone else's capsule is listed as one
        // (build spec §9.4 #8: 「试用 ·」). A memory store that cannot be read
        // leaves the titles as they are rather than the list without its runs.
        if (memorySettings.configured && runs.length > 0) {
          const trials = await (async () => memorySettings.trialSessions(ctx.user.id, ctx.project.id))().catch(() => null);
          if (trials) runs = withTrialTitles(runs, trials);
        }
        sendJson(res, 200, { data: runs });
        return;
      }

      // A researcher names a run (C3). Locked from then on: no automatic
      // title replaces it, and the next rename by hand does.
      if (pathname.startsWith("/api/agent-runs/") && req.method === "PATCH") {
        const rawRunId = pathname.slice("/api/agent-runs/".length);
        if (!rawRunId || rawRunId.includes("/")) throw new HttpError(404, "not_found", "Route not found.");
        const runId = decodeRouteComponent(rawRunId, "agent run id");
        const ctx = await context(req, res);
        const body = assertObject(await readJson(req, config.maxJsonBytes), "agent run update");
        // Three things a researcher does to a conversation from its row:
        // rename it, put it away, remove it (2026-09-22). One field per call.
        const fields = Object.keys(body);
        const unknown = fields.filter((field) => !["title", "archived", "deleted"].includes(field));
        if (unknown.length > 0) {
          throw new HttpError(400, "invalid_payload", `Unknown agent run field(s): ${unknown.sort().join(", ")}.`);
        }
        if (fields.length !== 1) throw new HttpError(400, "invalid_payload", "One agent run field per update.");
        if ("title" in body) {
          if (typeof body.title !== "string") throw new HttpError(400, "invalid_payload", "title must be a string.");
          sendJson(res, 200, { data: await agentRuns.recordRunLabels(ctx.project, runId, { title: body.title, titleSource: "user" }) });
          return;
        }
        if ("archived" in body) {
          if (typeof body.archived !== "boolean") throw new HttpError(400, "invalid_payload", "archived must be a boolean.");
          sendJson(res, 200, { data: await agentRuns.recordRunLabels(ctx.project, runId, { archived: body.archived }) });
          return;
        }
        if (body.deleted !== true) throw new HttpError(400, "invalid_payload", "deleted can only be set to true.");
        // A conversation still working is stopped first: a hidden run that
        // keeps spending is the one thing a reader could never find again.
        // Stopped the way the stop button stops it — the kernel's own session first, then the ledger — and
        // settled as the researcher's stop: the session must not go on spending, unseen and uncharged,
        // behind a conversation that has been hidden (review F6).
        const current = (await agentRuns.list(ctx.project)).find((run) => run.id === runId);
        if (current && current.status === "running") await stopRunForUser(ctx.project, current);
        sendJson(res, 200, { data: await agentRuns.recordRunLabels(ctx.project, runId, { deleted: true }) });
        return;
      }

      // The accepted version of a package, before the repair loop touched it.
      //
      // Read-only, and the only reader these snapshots have ever had. The
      // writer has existed since the repair loop was built; without this a run
      // that was accepted and then edited left its accepted bytes on disk with
      // no way to reach them, which is how 38 minutes of gate-clean work became
      // unrecoverable on 2026-08-31.
      if (pathname.startsWith("/api/agent-runs/") && pathname.endsWith("/repair-revisions") && req.method === "GET") {
        const rawRunId = pathname.slice("/api/agent-runs/".length, -"/repair-revisions".length);
        if (!rawRunId || rawRunId.includes("/")) throw new HttpError(404, "not_found", "Route not found.");
        const ctx = await context(req, res);
        const runId = decodeRouteComponent(rawRunId, "agent run id");
        sendJson(res, 200, { data: await agentRuns.listRepairRevisions(ctx.project, runId) });
        return;
      }

      if (pathname.startsWith("/api/agent-runs/") && pathname.includes("/repair-revisions/") && req.method === "GET") {
        const rest = pathname.slice("/api/agent-runs/".length);
        const [rawRunId, marker, rawDigest, ...extra] = rest.split("/");
        if (!rawRunId || marker !== "repair-revisions" || !rawDigest || extra.length > 0) {
          throw new HttpError(404, "not_found", "Route not found.");
        }
        const ctx = await context(req, res);
        const runId = decodeRouteComponent(rawRunId, "agent run id");
        const digest = decodeRouteComponent(rawDigest, "accepted digest");
        // The path is a query parameter, not a path segment: it contains
        // slashes by construction, and encoding them into one segment is the
        // shape every route in this file refuses.
        const relative = new URL(req.url ?? "/", "http://localhost").searchParams.get("path") ?? "";
        sendJson(res, 200, { data: await agentRuns.readRepairRevisionFile(ctx.project, runId, digest, relative) });
        return;
      }

      // A question, dispatched as a run.
      //
      //   POST /api/agent-runs/dispatch
      //     { sessionId, dispatchId?, text, automated?: boolean, line?: "answer" | "<capability id>", timeBudgetMinutes?: integer }
      //   202 { data: run }   run.estimatedMinutes says how long it usually takes (C3); where it went is the ledger's machine reason.
      //       Answered once the run is recorded (R-PERF A1, 2026-12-10): `status: "running"`, `dispatchStatus: "dispatching"` - the runtime
      //       is not necessarily up and the prompt not yet sent. What becomes of the start is read from the run (`dispatchStatus` leaves
      //       `dispatching`; a start that fails settles the run `failed` with its code: `runtime_capacity_full`, `runtime_unavailable`,
      //       `dispatch_timeout`, ...). A repeat of a known `dispatchId` is answered with the same run, before routing and any check.
      //   400 invalid_agent_run — an unknown field; a `line` that is neither `answer` nor a public
      //       capability id; a `line` on a conversation already bound to a capability; a `timeBudgetMinutes`
      //       that is not a whole number of minutes from 1 to 1440
      //
      // `timeBudgetMinutes` is an optional wall-clock budget for the run's turn (`RUN_TIME_BUDGET_MINUTES`). The run policy
      // tells the model the clock — at its first step and at 50%, 75% and 90% of the budget — and stops nothing. A dispatch
      // that states none gets none, except an unattended one under the deployment's `OPEN_SCIENCE_RUN_TIME_BUDGET_MINUTES`.
      //
      // `line` is the researcher's own choice and replaces the router and the
      // classifier: `answer` pins the answer line (「改为普通问答」), an id pins
      // that capability; the run records `choice:<line>`.
      //
      // (主动科研's research is a research team since 2026-11-30, started through /api/research-teams: no field of this route starts it.)
      if (pathname === "/api/agent-runs/dispatch" && req.method === "POST") {
        const ctx = await context(req, res);
        const body = assertObject(await readJson(req, config.maxJsonBytes), "agent run dispatch");
        const unknown = Object.keys(body).filter((field) => !["sessionId", "dispatchId", "text", "automated", "line", "timeBudgetMinutes"].includes(field));
        if (unknown.length > 0) {
          throw new HttpError(400, "invalid_agent_run", `Unknown agent run field(s): ${unknown.sort().join(", ")}.`);
        }
        // An evaluation or acceptance harness says so, and its run's completion
        // is then recorded in the inbox without notifying anyone (C1). 29 of the
        // 31 unread items the 2026-09-17 walk found were eval cells.
        if (body.automated != null && typeof body.automated !== "boolean") {
          throw new HttpError(400, "invalid_agent_run", "automated must be a boolean.");
        }
        // Context for the run's clock, never a limit: refused for this request when it is not minutes in range.
        if (body.timeBudgetMinutes != null && !runTimeBudgetMinutes(body.timeBudgetMinutes)) {
          throw new HttpError(400, "invalid_agent_run", `timeBudgetMinutes must be a whole number of minutes from ${RUN_TIME_BUDGET_MINUTES.min} to ${RUN_TIME_BUDGET_MINUTES.max}.`);
        }
        // The same statement as a request header (`AUTOMATED_REQUEST_HEADER`),
        // for a probe, audit or acceptance driver that sets it once for every
        // request rather than in each body. An automated run is never a lesson
        // (learningTriggers.mjs): on 2026-09-26 both methods production had
        // learnt came from the acceptance account's own traffic (L-G3).
        const automated = body.automated === true || automatedRequest(req);
        const text = assertString(body.text, "text", { max: config.maxJsonBytes });
        if (!text.trim()) throw new HttpError(400, "invalid_payload", "text must not be empty.");
        // A repeat of a request that already started is answered with the run that exists, before anything is decided again (UX-19).
        const replayed = await agentRuns.replayDispatch(ctx.project, body);
        if (replayed) { sendJson(res, 202, { data: replayed }); return; }
        const registry = await agentRegistry;
        const boundSession = await researchSessions.get(ctx.project, body.sessionId);
        await assertPublicSessionPrompt(ctx.project, body.sessionId, boundSession);
        if (config.runtimeMode === "kernel" && !config.deepseekProviderEnabled) {
          throw new HttpError(
            503,
            "model_provider_not_configured",
            "The research model provider is not configured on this EviMed server.",
          );
        }
        if (usageLedger) await usageLedger.assertWithinLimits(ctx.user.id, {
          dailyLimit: Number(config.userDailySpendLimit) || 0,
          weeklyLimit: Number(config.userWeeklySpendLimit) || 0,
        });
        else await assertSpendWithinLimits(config, ctx.user.id);
        // The default open-domain answer agent is the fallback handler, never
        // a routable specialist: exclude it from router/classifier candidates.
        const routableAgents = registry.list().filter((agent) => agent.id !== OPEN_DOMAIN_ANSWER_AGENT_ID);
        // The researcher's own choice of line (2026-09-18): `line: "answer"`
        // for the answer line — the shell's 「改为普通问答」 — or the id of a
        // public capability. A choice is an instruction, not a hint: it
        // replaces the router and the classifier outright, and is recorded as
        // `choice:<line>` so the ledger and the reader both see it was chosen.
        const chosenLine = chosenDispatchLine(body.line, boundSession, routableAgents);
        // Routing is a judgement about what deliverable the request commissions,
        // and a word list cannot make it. Deciding by regex first sent six real
        // requests for a clinical evidence review to other pipelines because
        // they mentioned meta-analyses, adverse reactions, or a dataset; keeping
        // the rules as a net under the model took a sales spreadsheet, a
        // message-queue comparison and a pull request into medical pipelines.
        //
        // So a structured choice routes by name, the model decides everything
        // else and its answer is final, and the only rule left is the data one:
        // a high-risk medicine from the pharmacists' list asked about in a
        // report request always reaches the clinical gate (specialistRouting.mjs).
        /** @type {{ agentId: string, agentVersion: string, runtimeAgent: string, reason: string } | null} */
        let routedSpecialist = chosenLine?.agent
          ? { agentId: chosenLine.agent.id, agentVersion: chosenLine.agent.version, runtimeAgent: chosenLine.agent.runtimeAgent, reason: `choice:${chosenLine.agent.id}` }
          : null;
        /** @type {{ failure?: string, verdict?: string }} */
        const classifierTrace = {};
        if (boundSession?.mode === "open-domain" && !chosenLine) {
          ({ specialist: routedSpecialist } = await routeOpenDomain({
            query: text, agents: routableAgents, classifier: specialistClassifier, trace: classifierTrace,
            owner: { userId: ctx.project.userId, projectId: ctx.project.id },
          }));
        }
        // Unrouted open-domain requests still run on a managed EviMed agent
        // (`open-domain-answer`, the conversation package: the general work
        // assistant's persona and tools) instead of the kernel's bare defaults.
        const answerAgent = boundSession?.mode === "open-domain" && !routedSpecialist
          ? registry.get(OPEN_DOMAIN_ANSWER_AGENT_ID)
          : null;
        const effectiveAgent = routedSpecialist ?? (answerAgent
          ? {
              agentId: answerAgent.id,
              agentVersion: answerAgent.version,
              runtimeAgent: answerAgent.runtimeAgent,
              // Falling through to the answer line is a routing outcome like any
              // other, and the one most often mistaken for a failure to route.
              // So when the classifier never got to decide, the ledger says so:
              // a batch cannot be read afterwards if a timed-out routing and a
              // genuinely open-domain question leave the same record.
              reason: chosenLine
                ? "choice:answer"
                : classifierTrace.failure
                  ? classifierFailureReason("unrouted:open-domain", classifierTrace.failure)
                  : "unrouted:open-domain",
            }
          : null);
        // How long the route taken should take (C3): the bound capability's, the
        // routed one's, or the answer line's own estimate.
        const estimate = runEstimate(boundSession?.mode === "specialist"
          ? registry.get(boundSession.agentId)
          : (routedSpecialist ? registry.get(routedSpecialist.agentId) : answerAgent));
        // 灵豆 (§9.6): a start this account cannot pay for is refused here —
        // after routing, so the estimate is the capability's own; before a run
        // exists, so nothing under way is ever interrupted; and never again. A
        // credits service that cannot be reached admits the start.
        // A replay of a dispatch that already started — the first answer was lost — is the run that exists, and
        // asks nothing: the allowance its own start used up must not refuse it (review F8).
        if (credits && !(await agentRuns.list(ctx.project)).some((existing) => existing.dispatchId === body.dispatchId)) {
          await credits.service.assertBalanceForStart(ctx.user.id, effectiveAgent?.agentId ?? null);
        }
        // A message a person typed into their conversation is the answer to the run before it, read beside the dispatch (never an automated one).
        if (!automated && typeof body.dispatchId === "string") readDispatchedTurn(ctx.project, { sessionId: body.sessionId, dispatchId: body.dispatchId, text });
        const dispatch = () => agentRuns.dispatch(ctx.project, {
          sessionId: body.sessionId,
          dispatchId: body.dispatchId,
          // A person is waiting on this answer: with every runtime slot taken it waits for one.
          waitForRoom: true,
          ...(automated ? { automated: true } : {}),
          ...(estimate ? { estimatedMinutes: estimate } : {}),
          question: text,
          effectiveAgentId: effectiveAgent?.agentId ?? null,
          effectiveAgentVersion: effectiveAgent?.agentVersion ?? null,
          effectiveRuntimeAgent: effectiveAgent?.runtimeAgent ?? null,
          effectiveRouteReason: effectiveAgent?.reason ?? null,
        }, async (session, dispatchedRun, repairText = null) => {
          // A repair round sends the delivery gate's findings into the
          // researcher's own conversation, in the slot they type into. Tagged,
          // so memory extraction never reads the gate's words as theirs — the
          // class of the GEO brief stored as 「你说的」 (2026-09-26 audit, M-2).
          const promptText = typeof repairText === "string" && repairText.trim()
            ? `${repairText}\n\n<evimed-repair>${dispatchedRun.id}</evimed-repair>`
            : text;
          // The profile read and the context's own reads (the library view, the source context) are independent, so they run
          // together (R-PERF B14); the context waits for the profile only where it uses it.
          const residentRead = Promise.resolve().then(() => residentProfiles.forDispatch(ctx.user.id, {
            projectId: ctx.project.id,
            sessionId: session.sessionId,
            // The project's card is for a turn a person is in; a probe, an audit or an evaluation harness is watched by nobody.
            attended: !automated,
          }));
          // One derived promise, whose failure is the refusal the run is settled with; observed here so that when preparation fails first
          // its rejection is not an unhandled one.
          const residentOrRefusal = residentRead.catch((error) => { throw memoryRecallRejection(error); });
          residentOrRefusal.catch(() => {});
          /** What a failed preparation step is told to be: nothing was sent yet, so the run is settled failed with the step's code. */
          const beforeSend = async (/** @type {() => Promise<any>} */ step) => {
            try { return await step(); } catch (error) { if (error && typeof error === "object") /** @type {any} */ (error).definitivelyRejected = true; throw error; }
          };
          const contextSpecialist = routedSpecialist
            ? registry.get(routedSpecialist.agentId)
            : session.mode === "specialist"
              ? registry.get(session.agentId)
              : null;
          const prepared = await beforeSend(() => prepareOwnedResearchContext(ctx.project, session, {
            query: text,
            // A promise: the context awaits it after its own reads (`createResearchDispatchContext`).
            resident: residentOrRefusal,
            specialists: session.mode === "open-domain" ? routableAgents : [],
            // A dispatch a person sent is a conversation they are in; one a probe,
            // an audit or an evaluation harness sent (`automated`) is watched by nobody.
            attended: !automated,
            routedSpecialist: contextSpecialist
              ? {
                  agentId: contextSpecialist.id,
                  agentVersion: contextSpecialist.version,
                  runtimeAgent: contextSpecialist.runtimeAgent,
                  skill: contextSpecialist.skill,
                  companionSkills: contextSpecialist.companionSkills,
                }
              : routedSpecialist,
          }, dispatchedRun));
          // A read that throws is the authoritative store being unreachable — it
          // is a schema of the control-plane database, so the run could not be
          // recorded anyway — and not a footnote to put in the prompt. A
          // deployment with no store at all never arrives here: an unconfigured
          // store has no profile to give instead of failing, which is why there
          // is no "answer anyway" branch left.
          const resident = await residentOrRefusal;
          // Before the prompt goes out, like the brief: a mount the ledger has
          // not recorded cannot be told apart from one that never happened.
          // The same rule for what was recalled: a memory this dispatch used
          // and the ledger never named is one the researcher cannot audit.
          if (prepared.mountedSkills.length > 0 || prepared.memories.length > 0) {
            await beforeSend(() => agentRuns.recordLearning(ctx.project, dispatchedRun.id, {
              ...(prepared.mountedSkills.length > 0 ? { mountedSkills: prepared.mountedSkills } : {}),
              ...(prepared.memories.length > 0 ? { recalledMemories: prepared.memories } : {}),
            }));
          }
          await beforeSend(() => runtimeManager.startWhenRoom(ctx.project));
          await runtimeManager.dispatchPrompt(ctx.project, session.sessionId, {
            recordPromptActor: request => recordExtensionPromptActor(ctx.user, ctx.project, request),
            text: promptText,
            // The capsule a 「试用一次」 conversation is trying reaches it through
            // the capsule plugin at its first step (memorySessions.mjs), for a
            // dispatch and a conversation typed in the kernel's own surface alike.
            system: prepared.system,
            routedCapability: prepared.routedCapability,
            memoryContext: prepared.memoryContext,
            agent: routedSpecialist?.runtimeAgent ?? session.runtimeAgent ?? answerAgent?.runtimeAgent ?? null,
            model: `deepseek/${config.deepseekModel}`,
            runId: dispatchedRun.id,
            requestId: dispatchedRun.kernelRequestIds?.at(-1),
            strictContext: true,
            // The same decision the context got (`attended: !automated`): a person's dispatch is attended, a probe's, an audit's
            // or an evaluation harness's is not, and the signed attendance says so.
            unattended: automated,
            // The clock the dispatch asked to be told, if any; an unattended one with none gets the deployment's, in the index.
            ...(body.timeBudgetMinutes != null ? { timeBudgetMinutes: body.timeBudgetMinutes } : {}),
          });
          // The profile is the conversation's from here: the next dispatch finds it there (`ResidentProfiles`).
          await acknowledgeResident(ctx.project, dispatchedRun, resident);
        }, { memoryInput: !automated && ctx.user.id === ctx.project.userId && (config.memoryHumanSegmentsEnabled || config.memoryClinicalSegmentsEnabled || config.memoryAccountPresentationEnabled || config.frontierSourcedInterestsEnabled)
          ? humanInputReceipt(text) : null,
          background: true,
          admit: pluginService ? (work) => pluginService.withDetachedAdmission(ctx.project, work) : null });
        // Answered once the run is recorded (R-PERF A1): the runtime's wake, the profile, the context and the prompt go on in the
        // run's own task - under the plugin admission the whole call used to hold - and are reported through the run. A person who
        // is told 「已开始」 is told something true; a start that then fails settles the run failed with its code.
        const run = pluginService ? await pluginService.withAdmission(ctx.project, dispatch) : await dispatch();
        sendJson(res, 202, { data: run });
        return;
      }

      // A correction to a run that is already going.
      //
      //   POST /api/agent-runs/:id/steer   { text: string }   (1–4000 chars, not blank; no other field)
      //   202 { data: { id, corrections } }                   corrections = how many this run has taken
      //   404 agent_run_not_found · 400 invalid_payload
      //   409 agent_run_not_running · 409 agent_run_correction_limit (MAX_RUN_CORRECTIONS per run)
      // The text reaches the running turn at its next step boundary (kernel
      // `steer` delivery), wrapped in <evimed-correction> so a compaction keeps it.
      //
      // Deliberately its own route rather than an exemption in the dispatch
      // rule. A dispatch creates a run, a run binds a deliverable contract, and
      // one research session may have one active run — so relaxing
      // `agent_run_active` would have produced two runs, two contracts and two
      // verdicts for one conversation. A correction is input to the run that is
      // already going: same run, same contract, same gate, and the ledger says
      // how many corrections it took.
      if (pathname.startsWith("/api/agent-runs/") && pathname.endsWith("/steer") && req.method === "POST") {
        const rawRunId = pathname.slice("/api/agent-runs/".length, -"/steer".length);
        if (!rawRunId || rawRunId.includes("/")) throw new HttpError(404, "not_found", "Route not found.");
        const runId = decodeRouteComponent(rawRunId, "agent run id");
        const ctx = await context(req, res);
        const body = assertObject(await readJson(req, config.maxJsonBytes), "agent run correction");
        const unknown = Object.keys(body).filter((field) => field !== "text");
        if (unknown.length > 0) {
          throw new HttpError(400, "invalid_payload", `Unknown correction field(s): ${unknown.sort().join(", ")}.`);
        }
        const text = assertString(body.text, "text", { max: 4000 });
        if (!text.trim()) throw new HttpError(400, "invalid_payload", "text must not be empty.");
        const run = (await agentRuns.list(ctx.project)).find((item) => item.id === runId);
        if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
        const correctionRequestId = randomId("req_");
        // Recorded before the kernel is told, like the repair path: a request
        // id the ledger has not seen cannot be matched to the run it belongs to.
        const updated = await agentRuns.recordCorrection(ctx.project, runId, correctionRequestId, text);
        await runtimeManager.dispatchPrompt(ctx.project, run.sessionId, {
          recordPromptActor: request => recordExtensionPromptActor(ctx.user, ctx.project, request),
          // Marked, so a compaction can carry it as a handle rather than
          // summarising away one half of a modified instruction — the failure
          // the published implementations of this feature all name.
          text: `<evimed-correction>${text}</evimed-correction>`,
          runId,
          requestId: correctionRequestId,
          mode: "steer",
          strictContext: true,
          // A person's correction of the run; a probe's or a harness's run (`automated`) stays a turn nobody attends.
          unattended: run.automated === true,
        });
        sendJson(res, 202, { data: { id: runId, corrections: updated?.corrections ?? 0 } });
        return;
      }

      // Stops a run (C3). A researcher who saw at minute three that a run was
      // going the wrong way had no way to stop it from the runs page (E §9.2).
      //
      // The kernel first, then the ledger, and in that order on purpose: a
      // ledger that says 「已取消」 while the kernel keeps spending is the one
      // outcome worse than no button. So a kernel that cannot be reached with
      // a runtime running is an error the caller can retry, and the run stays
      // running; with no runtime running there is nothing left to stop.
      //
      // What reaches a child. `session/cancel` stops the root's current turn;
      // the kernel refuses it for a subagent-owned session, and its
      // `subagents/interruptByParent` interrupts only continuable children
      // (every child the socket starts is one-shot, and the method is on the
      // seam manifest's deny list). A one-shot child ends with its owner: the
      // socket cancels the children a cancelled root turn orphans. The answer
      // lists the children this control plane knew of, marked `with-root`.
      if (pathname.startsWith("/api/agent-runs/") && pathname.endsWith("/cancel") && req.method === "POST") {
        const rawRunId = pathname.slice("/api/agent-runs/".length, -"/cancel".length);
        if (!rawRunId || rawRunId.includes("/")) throw new HttpError(404, "not_found", "Route not found.");
        const runId = decodeRouteComponent(rawRunId, "agent run id");
        const ctx = await context(req, res);
        const body = assertObject(await readJson(req, config.maxJsonBytes), "agent run cancellation");
        const unknown = Object.keys(body);
        if (unknown.length > 0) {
          throw new HttpError(400, "invalid_payload", `Unknown cancellation field(s): ${unknown.sort().join(", ")}.`);
        }
        const run = (await agentRuns.list(ctx.project)).find((item) => item.id === runId);
        if (!run) throw new HttpError(404, "agent_run_not_found", "The run is unavailable.");
        if (run.status !== "running") {
          sendJson(res, 200, { data: { run, cancellation: { root: "not-running", children: [] } } });
          return;
        }
        const children = agentRuns.knownChildSessions(run).map((childSessionId) => ({ childSessionId, stop: "with-root" }));
        const { root, canceled } = await stopRunForUser(ctx.project, run);
        await audit(ctx, "agent_run.cancel", "completed", { target: runId });
        sendJson(res, 200, { data: { run: canceled, cancellation: { root, children } } });
        return;
      }

      // A researcher's own credentials for the external data sources: which
      // connectors the deployment serves, which they have filled in, which are
      // waiting. Values travel one way — in — and are never read back.
      if (pathname === "/api/connectors" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        if (!connectorCredentials) throw new HttpError(503, "connector_credentials_unavailable", "Connector credentials are not available on this deployment.");
        sendJson(res, 200, { data: await connectorCredentials.status(user.id) });
        return;
      }
      if (pathname.startsWith("/api/connectors/") && (req.method === "PUT" || req.method === "DELETE")) {
        const user = await store.ensureUser(req, res);
        const connector = decodeRouteComponent(pathname.slice("/api/connectors/".length), "connector");
        if (!CONNECTOR_CREDENTIAL_IDS.has(connector)) throw new HttpError(404, "connector_unknown", "The connector is not one a credential can be held for.");
        if (!connectorCredentials) throw new HttpError(503, "connector_credentials_unavailable", "Connector credentials are not available on this deployment.");
        if (req.method === "PUT") {
          const body = await readJson(req, 16 * 1024);
          const saved = await connectorCredentials.set(user.id, connector, body?.value);
          // What the source said about it (verified / rejected / unreachable /
          // unchecked) is recorded; the value never is, and nor is anything the
          // source's own answer carried.
          await securityAudit(config, "connector.credential.set", "completed", { userId: user.id, connector, expiresAt: saved.expiresAt, check: saved.check ?? "unchecked" });
          sendJson(res, 200, { data: { connector, source: "user", expiresAt: saved.expiresAt, check: saved.check ?? "unchecked" } });
          return;
        }
        const removed = await connectorCredentials.remove(user.id, connector);
        await securityAudit(config, "connector.credential.removed", removed ? "completed" : "noop", { userId: user.id, connector });
        sendJson(res, 200, { data: { connector, removed } });
        return;
      }

      if (pathname === "/api/account/usage" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        // This month, because that is the period a person is asked to pay for
        // and the one they can still change their behaviour within.
        // 00:00 on the first of the month in Asia/Shanghai — the same window the
        // allowance page's month total and statements use.
        const since = accountMonthStart(new Date());
        if (usageLedger) {
          const summary = await usageLedger.summary(user.id, { since });
          sendJson(res, 200, { data: {
            ...summary,
            // The calls still open or never reported are the researcher's
            // own: the learning loop's are the platform's background work,
            // and 118 of its calls on 2026-09-21 that never settled read as
            // 「另有 118 次调用未回报用量」 on their page (audit L-G9).
            ...accountOpenUsage(summary, await usageLedger.summary(user.id, { since, purposes: ["learning"] })),
            calls: summary.settledCalls,
            cost: summary.actualCost,
            promptTokens: summary.cacheHitTokens + summary.cacheMissTokens,
          } });
        } else {
          const rows = await readServerUsageJsonl(config, user);
          sendJson(res, 200, { data: { since: since.toISOString(), ...summarizeUsage(rows, { userId: user.id, since }) } });
        }
        return;
      }

      // The same month, one row per research run: date, conversation, cost —
      // the settings page's 明细 (2026-09-23 plan §5.9). Read-only. A
      // deployment without the durable ledger has no run attribution, so all
      // of its spend is `other`.
      if (pathname === "/api/account/usage/runs" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        const since = accountMonthStart(new Date());
        if (!usageLedger) {
          const summary = summarizeUsage(await readServerUsageJsonl(config, user), { userId: user.id, since });
          sendJson(res, 200, { data: { since: since.toISOString(), currency: summary.currency, items: [], other: { calls: summary.calls, cost: summary.cost } } });
          return;
        }
        const groups = await usageLedger.runsSince(user.id, { since });
        const runs = [];
        if (groups.some((group) => group.runId)) {
          const registry = await agentRegistry;
          for (const listed of await store.listProjects(user)) {
            const project = await store.requireProject(user, listed.id);
            for (const run of await agentRuns.list(project)) {
              const agent = String(run.effectiveAgentId ?? run.agentId ?? "");
              runs.push({ run, projectId: project.id, internal: registry?.get?.(agent)?.visibility === "internal" });
            }
          }
        }
        sendJson(res, 200, { data: { since: since.toISOString(), currency: "CNY", ...accountUsageRuns(groups, runs) } });
        return;
      }

      if (pathname === "/api/account/export" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        assertNotPlatformAccount(user);
        const exportProjects = new Map();
        await withAccountExportSnapshot(productDatabase, user, config, async snapshot => {
          if(sourceDeletion) {
            if(snapshot)await snapshot.withDatabaseSnapshot(()=>sourceDeletion.assertAccountExportSafe(user.id));
            else await sourceDeletion.assertAccountExportSafe(user.id);
          }
          const projects = snapshot?.projects ?? await store.listProjects(user);
          // Written as `memory/memory.json`, from the store itself rather than
          // from the account-state snapshot: the export is the researcher's own
          // copy of their memory, and a deployment without a store has none to
          // carry rather than an empty one to claim.
          const memory = memorySettings.configured ? await memorySettings.exportUserMemory(user.id) : null;
          const recallCutoff = sourceDeletionLedger ? await sourceDeletionLedger.recallCutoff(user.id) : -Infinity;
          if (recallCutoff > -Infinity) {
            for (const entry of projects) await agentRuns.scrubWithdrawnRecall(await store.requireProject(user, entry.id), recallCutoff);
          }
          let entries = appendMemoryArchiveEntry(await collectUserArchiveEntries(user, projects, config), memory, config);
          // An account on the native engine also carries the engine's own pack of its memory files (a ZIP with a hash per file).
          if (await nativeMemoryHeldBy(user.id)) {
            const collectNative = () => nativeMemory.exportPack(user.id);
            const pack = snapshot ? await snapshot.withDatabaseSnapshot(collectNative) : await collectNative();
            entries = appendBinaryArchiveEntry(entries, "memory/native-memory.zip", pack, config);
          }
          if (snapshot) entries = appendAccountStateArchiveEntry(entries, snapshot.data, config);
          const receipt = { id: randomBytes(16).toString("hex"), files: entries.filter(entry => entry.type === "file").length };
          entries = addAccountArchiveManifest(entries, receipt.id, config);
          await sendUserArchive(res, user, entries);
          await securityAudit(config, "account.export", "completed", {
            userId: user.id, detail: JSON.stringify({ ...receipt, bytes: archiveEntryBytes(entries) }),
          });
        }, { skillArtifacts, memoryForgetReader: productDocuments?.memoryForgetReader, nativeMemory: { contexts: nativeMemoryContexts, sourceDeletion }, readResultReview: resultProvenance ? async (actor, row) => {
          if (!exportProjects.has(row.projectId)) exportProjects.set(row.projectId, resultProvenance.scope(actor.id, row.projectId));
          const project = await exportProjects.get(row.projectId);
          // Use this exact historical row, not the latest revision of its version.
          return (await resultProvenance.project(actor.id, project, row.payload)).review;
        } : undefined });
        return;
      }

      if (pathname === "/api/account" && req.method === "DELETE") {
        const user = await store.ensureUser(req, res);
        assertNotPlatformAccount(user);
        const body = await readJson(req, config.maxJsonBytes);
        const confirm = assertString(body.confirm, "confirm", { max: 64 });
        if (confirm !== user.id) {
          throw new HttpError(400, "account_delete_confirmation_required", "Account deletion requires an exact user id confirmation.");
        }
        if (user.passwordHash) {
          const password = assertString(body.password, "password", { max: 4096 });
          if (!store.verifyUserPassword(user, password)) {
            throw new HttpError(403, "invalid_password", "Current password is required to delete this account.");
          }
        }

        const listedProjects = await store.listProjects(user);
        const projects = [];
        for (const item of listedProjects) projects.push(await store.requireProject(user, item.id));
        for (const project of projects) {
          if (await taskManager.hasActiveProject(project)) {
            throw new HttpError(409, "account_busy", "Account has queued or running tasks.");
          }
        }
        // The account's own deletion of itself stops what was working in it: the researcher's stop. A runtime that a page of the account
        // was starting as the deletion began would otherwise register after the stop, for an account that no longer exists, and run until
        // the next release (2026-10-27, a walk's throwaway account): the owner is retired first, so such a start closes what it made.
        runtimeManager.retireOwner(user.id);
        let accountDeleted = false;
        /** @type {any} */
        let data;
        /** @type {any} */
        let subjectsDeleted;
        /** @type {any} */
        let memoryIndexPurge = null;
        /** @type {string[]} */
        let geoScreenshots = [];
        /** @type {import("./vcrStoreBase.mjs").VcrArtifacts | null} */
        let vcrArtifacts = null;
        try {
        await Promise.all(projects.map(async project => {
          // A start with no runtime never triggers onRuntimeStop. Drain its reservation while the ledger still exists.
          await agentRuns.cancelPendingStarts(project);
          await runtimeManager.stop(project, { by: "user" });
        }));
        await managedBrowser.closeOwner(user.id);
        // The accounts an integration key of this one made for the people
        // behind it go first: a subject's memory has no owner once its
        // institution is gone, and nothing else would ever delete it.
        subjectsDeleted = await deleteAgentSubjects(user.id);
        // What the memory engine holds of the account goes with it, before the rows that say it was there (a deletion that cannot
        // reach the engine fails here, named, and is asked again — never an account gone with its memory left behind).
        // Nothing of the account is committed to the engine from here, and its commits in flight finish first: a commit that reached
        // the engine as its deletion began left an extraction the deletion then waited on for ever (`nativeTurnCommit.forgetAccount`).
        await nativeTurnCommit.forgetAccount(user.id);
        await memoryHistory?.eraseAccount(user.id);
        if (await nativeMemoryHeldBy(user.id)) await nativeMemory.eraseAccount(user.id);
        // The memory tables reference the account with ON DELETE CASCADE, so `store.deleteUser` below removes them inside the
        // transaction that can still fail.
        // The derived copies are owed to the index inside the deletion's own
        // transaction (`memoryIndexing.prepareAccountDeletion`, below) and asked
        // for after it commits: the index holds no original data, every hit is
        // re-read from PostgreSQL, and an account whose erasure waited on the
        // index answering would fail on its first slow day. Without a ledger to
        // hand them to, one attempt, never waited on.
        await memoryWithdrawals?.migrate();
        // The engine's copies of the account's documents, and the wiki and graphs compiled from them: one attempt, never waited on.
        void sourceSync?.forgetAccount(user.id);
        await invalidateRsiSource({ userId: user.id });
        data = await store.deleteUser(user, {
          beforeLock: memoryIndexing ? (id, client) => memoryIndexing.lockAccountDeletion(id, client) : null,
          beforeDelete: async (id, client) => {
            if (client && hostedExtensions && !await productDatabase.withTransactionClient(client, () => hostedExtensions.joinAccount(id))) {
              throw new HttpError(409, "account_busy", "Extension execution is still stopping.");
            }
            if (client) { await documentExportService?.cancelProject(id, null, client); await resultReplays?.cancelProject(id, null, client); }
            if (client) await prepareResearchBillingAccountDeletion(client, id);
            if (memoryIndexing) {
              memoryIndexPurge = await memoryIndexing.prepareAccountDeletion(id, user.accountCreatedAt, client);
            }
            if (capsuleTransferService) await capsuleTransferService.prepareAccountDeletion(id, client);
            // The account's GEO rows, whether or not the module is on today.
            if (client) geoScreenshots = (await deleteGeoUserRows(client, id)).screenshots;
            // And its 虚拟临床研究 rows, on the same terms: the schema outlives the
            // switch, so an account deleted while the module is off still
            // leaves nothing behind. The audit rows stay — they are the record
            // that the studies existed (plan §11.3).
            if (client) vcrArtifacts = (await deleteVcrUserRows(client, id)).artifacts;
          },
        });
        accountDeleted = true;
        } finally { if (!accountDeleted) runtimeManager.retireOwner(user.id, { undo: true }); }
        // The data-analysis API keeps the bytes it preserved outside the account's directory; they are the account's and go with it.
        await removeAnalysisSnapshots(config, user.id).catch(() => process.stderr.write("data-analysis snapshot cleanup failed\n"));
        // The screenshots only those rows referenced, now that they are gone.
        await removeGeoScreenshotFiles(config.dataDir, geoScreenshots, (code) => process.stderr.write(`geo screenshot cleanup: ${code}\n`));
        // And the patient-level files and engine job directories the study rows
        // named, once the deletion has committed (best effort, reported).
        await removeVcrArtifacts({ dataPlaneDir: config.vcrDataPlaneDir, artifacts: vcrArtifacts, engineRemove: vcr?.removeEngineJob ?? null,
          report: (code) => process.stderr.write(`vcr deletion cleanup: ${code}\n`) });
        taskManager.purgeUser(user);
        // A job a specialist engine was running ends itself when it sees its directory gone, a heartbeat later, and may have written once more
        // first (2026-11-03: a report written 34 seconds after the deletion put the account's directory back). So the directory is looked at
        // again after the deletion. Not if the same name has registered since; a restart in between leaves it to the operator's audit.
        for (const delay of [60_000, 300_000]) {
          setTimeout(() => {
            void store.userById(user.id).then((again) => (again ? null : fsp.rm(path.join(config.dataDir, "users", user.id), { recursive: true, force: true })))
              .catch(() => process.stderr.write("account directory sweep failed\n"));
          }, delay).unref();
        }
        void memoryIndexWorker?.drainWithdrawals();
        clearSessionCookie(res, config.sessionCookieName);
        if (capsuleTransferService) await capsuleTransferService.finishAccountDeletion(user.id);
        await securityAudit(config, "account.delete", "completed", { userId: user.id, memoryIndexPurge, subjectsDeleted });
        sendJson(res, 200, { data });
        return;
      }

      if (pathname === "/api/projects" && req.method === "GET") {
        const user = await store.ensureUser(req, res);
        // With how much each has been used (C4): runs and the last moment
        // anything happened in one. A ledger that cannot be read is reported
        // as unknown activity for that row, never as a failed list.
        // The platform's own background projects are not the researcher's
        // (`internalProjects.mjs`).
        const projects = (await store.listProjects(user)).filter((item) => !hiddenFor(user.id, item.id));
        const data = await Promise.all(projects.map((item) => withProjectActivity(user, item)));
        sendJson(res, 200, { data });
        return;
      }

      if (pathname === "/api/projects" && req.method === "POST") {
        const user = await store.ensureUser(req, res);
        const body = assertObject(await readJson(req, config.maxJsonBytes), "project");
        const unknown = Object.keys(body).filter((field) => field !== "id" && field !== "name");
        if (unknown.length > 0) throw new HttpError(400, "invalid_payload", `Unknown project field(s): ${unknown.sort().join(", ")}.`);
        const data = await createResearcherProject(user, body);
        sendJson(res, 200, { data: { ...data, runCount: 0, lastActivityAt: null, lastActiveAt: data.createdAt ?? new Date().toISOString() } });
        return;
      }

      if (pathname.startsWith("/api/projects/")) {
        const [rawProjectId, action, ...extra] = pathname.slice("/api/projects/".length).split("/");
        if (!rawProjectId || extra.length > 0) throw new HttpError(404, "not_found", "Route not found.");
        const projectId = decodeRouteComponent(rawProjectId, "project id");
        assertNotDataAnalysisProject(projectId);
        // Renamed by its name only (C4); the id is a path and does not move.
        if (!action && req.method === "PATCH") {
          const user = await store.ensureUser(req, res);
          const body = assertObject(await readJson(req, config.maxJsonBytes), "project update");
          const unknown = Object.keys(body).filter((field) => field !== "name");
          if (unknown.length > 0) throw new HttpError(400, "invalid_payload", `Unknown project field(s): ${unknown.sort().join(", ")}.`);
          const data = await store.renameProject(user, projectId, body.name);
          const project = await store.requireProject(user, projectId);
          await audit({ config, user, project }, "project.rename", "completed", { target: projectId });
          sendJson(res, 200, { data: await withProjectActivity(user, data) });
          return;
        }
        // The project's instructions (owner, 2026-12-11): read and saved here, handed to the kernel's own instruction row
        // through the runtime's DSH home (projectInstructions.mjs). A save reaches the conversations that start after it.
        if (action === "instructions" && (req.method === "GET" || req.method === "PUT")) {
          const user = await store.ensureUser(req, res);
          const project = await store.requireProject(user, projectId);
          if (req.method === "GET") {
            sendJson(res, 200, { data: { ...(await readProjectInstructions(project)), maxBytes: PROJECT_INSTRUCTIONS_MAX_BYTES } });
            return;
          }
          const body = assertObject(await readJson(req, config.maxJsonBytes), "project instructions");
          const unknown = Object.keys(body).filter((field) => field !== "text");
          if (unknown.length > 0) throw new HttpError(400, "invalid_payload", `Unknown project instructions field(s): ${unknown.sort().join(", ")}.`);
          const saved = await saveProjectInstructions(project, body.text);
          // The running runtime's copy; a failure leaves the saved text, which the next bootstrap writes.
          const applied = await Promise.resolve(runtimeManager.refreshProjectInstructions?.(project) ?? "not_bootstrapped").catch((error) => {
            noteIsolatedFailure("evimed_project_instructions_runtime_sync_failures_total", error);
            return "deferred";
          });
          await audit({ config, user, project }, "project.instructions", "completed", { target: projectId });
          sendJson(res, 200, { data: { ...saved, maxBytes: PROJECT_INSTRUCTIONS_MAX_BYTES, applied } });
          return;
        }
        // Archived rather than deleted: out of the way, still whole and
        // exportable, and back with `{ archived: false }` (C4).
        if (action === "archive" && req.method === "POST") {
          const user = await store.ensureUser(req, res);
          const body = assertObject(await readJson(req, config.maxJsonBytes), "project archive");
          const unknown = Object.keys(body).filter((field) => field !== "archived");
          if (unknown.length > 0) throw new HttpError(400, "invalid_payload", `Unknown project field(s): ${unknown.sort().join(", ")}.`);
          if (body.archived != null && typeof body.archived !== "boolean") throw new HttpError(400, "invalid_payload", "archived must be a boolean.");
          const data = await store.archiveProject(user, projectId, body.archived !== false);
          const project = await store.requireProject(user, projectId);
          await audit({ config, user, project }, data.archivedAt ? "project.archive" : "project.unarchive", "completed", { target: projectId });
          sendJson(res, 200, { data: await withProjectActivity(user, data) });
          return;
        }
        if (action === "export" && req.method === "GET") {
          const user = await store.ensureUser(req, res);
          const project = await store.requireProject(user, projectId);
          await audit({ config, user, project }, "project.export", "completed", { target: project.id });
          const send=async()=>{await agentRuns.scrubWithdrawnRecall(project);const entries=await collectProjectArchiveEntries(project,config);await sendProjectArchive(res,project,entries);};
          if(sourceDeletion)await sourceDeletion.withProjectExport(project,send);else await send();
          return;
        }
        if (!action && req.method === "DELETE") {
          const user = await store.ensureUser(req, res);
          const body = await readJson(req, config.maxJsonBytes);
          if (projectId === "default") {
            throw new HttpError(400, "default_project_protected", "The default project cannot be deleted.");
          }
          const confirm = assertString(body.confirm, "confirm", { max: 64 });
          if (confirm !== projectId) {
            throw new HttpError(400, "delete_confirmation_required", "Project deletion requires an exact project id confirmation.");
          }
          const project = await store.requireProject(user, projectId);
          const data = await deleteResearcherProject(user, project);
          sendJson(res, 200, { data });
          return;
        }
      }

      if (pathname.startsWith("/api/commands/") && req.method === "POST") {
        const command = decodeRouteComponent(pathname.slice("/api/commands/".length), "command");
        const commandKey = commands.has(command) ? command : "unknown";
        const ctx = await context(req, res);
        const args = await readJson(req, commandJsonLimit(config, command));
        if (config.businessRateLimitsEnabled !== false) commandRateLimiter.check(`command:${ctx.user.id}:${ctx.project.id}:${commandKey}`, {
          max: config.commandRateLimitMaxRequests,
          windowMs: config.commandRateLimitWindowMs,
          code: "command_rate_limited",
          label: "command requests",
        });
        const data = await withCommandSlot(async () => {
          await audit(ctx, `command.${commandKey}`, "started", { command: commandKey });
          try {
            const result = await invokeWithTimeout(command, args, ctx);
            await audit(ctx, `command.${commandKey}`, "completed", { command: commandKey });
            await auditRuntimeLifecycle(ctx, command, "completed");
            return result;
          } catch (err) {
            await audit(ctx, `command.${commandKey}`, "failed", {
              command: commandKey,
              error: err instanceof HttpError ? err.code : "command_failed",
            });
            await auditRuntimeLifecycle(ctx, command, "failed", err);
            throw err;
          }
        });
        sendJson(res, 200, { data });
        return;
      }

      if (pathname === "/api/tasks" && req.method === "POST") {
        const ctx = await context(req, res);
        const { body, bytes } = await readJsonWithSize(req, uploadJsonLimit(config));
        const command = assertString(body.command, "command", { max: 128 });
        if (bytes > commandJsonLimit(config, command)) {
          throw new HttpError(413, "body_too_large", "Request body is too large.");
        }
        if (!commands.has(command)) {
          throw new HttpError(404, "unknown_command", `Command "${command}" is not available.`);
        }
        if (!commands.canEnqueue(command)) {
          throw new HttpError(403, "task_command_forbidden", `Command "${command}" cannot be queued as an async task.`);
        }
        const args = assertObject(body.args ?? {}, "args");
        const task = await taskManager.enqueue(command, args, ctx);
        await audit(ctx, "task.create", "completed", { command, target: task.id });
        sendJson(res, 202, { data: task });
        return;
      }

      if (pathname === "/api/tasks" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await taskManager.list(ctx) });
        return;
      }

      if (pathname === "/api/logs/audit" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await readProjectJsonl(req, ctx, "audit.jsonl") });
        return;
      }

      if (pathname === "/api/logs/tasks" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await readProjectJsonl(req, ctx, "tasks.jsonl") });
        return;
      }

      if (pathname === "/api/logs/runtime" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await readProjectJsonl(req, ctx, "runtime.jsonl") });
        return;
      }

      if (pathname === "/api/logs/errors" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await readServerErrorJsonl(req, ctx) });
        return;
      }

      if (pathname === "/api/logs/security" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await readServerSecurityJsonl(req, ctx) });
        return;
      }

      if (pathname === "/api/web-vitals" && req.method === "POST") {
        await context(req, res);
        webVitals.record(await readJson(req, 2048));
        res.writeHead(204); res.end(); return;
      }
      if (pathname === "/api/ops/web-vitals" && req.method === "GET") {
        assertOperatorMetricsAccess(req, config);
        sendJson(res, 200, { data: webVitals.snapshot() }); return;
      }
      if (pathname === "/api/metrics" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: await metricsSnapshot(ctx, taskManager) });
        return;
      }

      if (pathname.startsWith("/api/tasks/")) {
        const [rawTaskId, action, ...extra] = pathname.slice("/api/tasks/".length).split("/");
        if (!rawTaskId || extra.length > 0) throw new HttpError(404, "not_found", "Route not found.");
        const taskId = decodeRouteComponent(rawTaskId, "task id");
        const ctx = await context(req, res);
        if (!action && req.method === "GET") {
          sendJson(res, 200, { data: await taskManager.get(ctx, taskId) });
          return;
        }
        if (action === "cancel" && req.method === "POST") {
          const task = await taskManager.cancel(ctx, taskId);
          await audit(ctx, "task.cancel", "completed", { target: taskId, command: task.command });
          sendJson(res, 200, { data: task });
          return;
        }
      }

      if (pathname === "/api/commands" && req.method === "GET") {
        const ctx = await context(req, res);
        sendJson(res, 200, { data: ctx.commands.list() });
        return;
      }

      // The browser-to-kernel pass-through is gone. It was the one route that
      // put a kernel's own protocol in front of a user's browser, which meant
      // the frontend knew that kernel's message shapes and every kernel change
      // was a frontend change. Under the DSH kernel it would also have exposed
      // the host's settings and credentials methods, which are pinned to
      // loopback precisely because they are not for remote callers. A request
      // to it now says what replaced it rather than 404ing into silence.
      //
      // The path keeps the retired kernel's name on purpose. A URL is what an
      // already-deployed client types; renaming it would turn each of those
      // requests into an anonymous 404 and lose the one chance to name the
      // replacement. The vendor word survives here as a wire identifier, not
      // as a live dependency.
      // The kernel's own browser application, per project, behind this
      // session. `/api/opencode/` above is the retired route that let a browser
      // talk to a kernel directly and answers 410; this is not that. It is the
      // control plane forwarding, with the caller's project resolved here, the
      // browser-session cookie minted here, and the same quota accounting,
      // deadlines and response-header sanitising every runtime call gets. It is
      // off unless the deployment turns it on.
      // The path form of this surface is retired, and by name rather than by
      // 404: it was linked to, and a bookmark that opens it should say what
      // happened. It could serve the document and every asset and still not
      // work, because the application's plugin bundles and method calls are
      // absolute paths built from `location.origin` — under a prefix they
      // arrived here and were answered with this control plane's own page, so
      // the application died at boot while every request read 200. It is
      // served on an origin of its own now; `/api/me` names it.
      if (pathname.startsWith("/api/runtime-ui/")) {
        throw new HttpError(
          410,
          "runtime_ui_path_retired",
          "The kernel browser application is served on its own origin; read runtime.uiOrigin from /api/me.",
        );
      }

      if (pathname.startsWith("/api/opencode/")) {
        throw new HttpError(
          410,
          "runtime_passthrough_retired",
          "The runtime pass-through route has been retired. Subscribe to GET /api/runs/:id/events instead.",
        );
      }

      // Creating a run session is the control plane's job. The browser used to
      // POST straight through to the kernel; that route is gone, and this is
      // what replaced it — one shape whatever kernel is running.
      if (pathname === "/api/runtime/sessions" && req.method === "POST") {
        const ctx = await context(req, res);
        const created = await runtimeManager.createRuntimeSession(ctx.project, { waitForAdmission: true });
        if (!created.id) throw new HttpError(502, "runtime_session_create_failed", "The runtime returned no session id.");
        sendJson(res, 200, { data: created });
        return;
      }

      if (pathname.startsWith("/api/runtime/sessions/") && pathname.endsWith("/transcript") && req.method === "GET") {
        const ctx = await context(req, res);
        // `safeId` after decoding, not before: a percent-encoded separator is
        // exactly how a caller smuggles one past a route match.
        const sessionId = safeId(
          decodeRouteComponent(pathname.slice("/api/runtime/sessions/".length, -"/transcript".length), "session id"),
          "session id",
        );
        sendJson(res, 200, { data: await runtimeManager.sessionTranscript(ctx.project, sessionId, { wake: false }) });
        return;
      }

      if (pathname.startsWith("/api/runs/") && pathname.includes("/interactions/") && req.method === "POST") {
        const ctx = await context(req, res);
        const tail = pathname.slice("/api/runs/".length);
        const split = tail.indexOf("/interactions/");
        const runId = decodeRouteComponent(tail.slice(0, split), "run id");
        const eventId = decodeRouteComponent(tail.slice(split + "/interactions/".length), "interaction id");
        // The run is proved from the caller's own project before the pump is
        // asked anything: the event id is the kernel's, so without this a
        // caller could answer a question raised in a project they cannot see.
        const runs = await agentRuns.list(ctx.project);
        if (!runs.some((candidate) => candidate.id === runId)) {
          throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
        }
        const body = assertObject(await readJson(req, config.maxJsonBytes), "interaction answer");
        await runtimeEventPump.answerInteraction(ctx.project, {
          runId,
          eventId,
          outcome: interactionOutcome(body),
        });
        sendJson(res, 202, { data: { eventId, accepted: true } });
        return;
      }

      // What one run cost, for the person or the harness that ran it.
      //
      // `usageLedger.summaryRun` existed and had no route, so the only way to
      // join a cost to a run was to export the whole account and match by id
      // offline. The paired evaluation did exactly that and reported "cost
      // unavailable" whenever nobody had exported anything, which is most of
      // the time. Scoped to the caller's own project like every other run
      // route, so it discloses nothing an account holder cannot already read.
      if (pathname.startsWith("/api/runs/") && pathname.endsWith("/usage") && req.method === "GET") {
        const ctx = await context(req, res);
        const runId = decodeRouteComponent(pathname.slice("/api/runs/".length, -"/usage".length), "run id");
        const run = (await agentRuns.list(ctx.project)).find((candidate) => candidate.id === runId);
        if (!run) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
        if (!usageLedger) throw new HttpError(503, "usage_ledger_unavailable", "The usage ledger is unavailable.");
        // Under both ids a run's calls can carry: its own, which the gateway
        // stamps on an interactive run's calls, and its dispatch id, which a
        // bounded runtime (a verification) was minted for.
        const summaries = await Promise.all([...new Set(runUsageKeys(run))]
          .map((id) => usageLedger.summaryRun(ctx.project.userId, id)));
        const total = (field) => summaries.reduce((sum, item) => sum + (Number(item[field]) || 0), 0);
        const models = [...new Set(summaries.map((item) => item.modelId).filter(Boolean))];
        sendJson(res, 200, { data: {
          runId: run.id,
          cost: Math.round(total("actualCost") * 1e6) / 1e6,
          openCost: Math.round(total("openCost") * 1e6) / 1e6,
          currency: summaries[0]?.currency ?? "CNY",
          calls: total("settledCalls"),
          uncertain: total("uncertain"),
          cacheHitTokens: null,
          cacheMissTokens: null,
          inputTokens: total("inputTokens"),
          outputTokens: total("outputTokens"),
          modelId: models.length === 1 ? models[0] : null,
        } });
        return;
      }
      if (pathname.startsWith("/api/runs/") && pathname.endsWith("/events") && req.method === "GET") {
        const ctx = await context(req, res);
        const runId = decodeRouteComponent(
          pathname.slice("/api/runs/".length, -"/events".length),
          "run id",
        );
        const runs = await agentRuns.list(ctx.project);
        const run = runs.find((candidate) => candidate.id === runId);
        if (!run) throw new HttpError(404, "agent_run_not_found", "Agent run not found.");
        await sourceDeletion?.assertAvailable(ctx.project,run.sessionId);
        const channel = runEvents.channel(runId);
        // The current state goes out before anything else, so a tab that
        // attaches to a finished run sees its outcome rather than an empty
        // stream that never speaks again.
        channel.publish("run/state", {
          state: run.status,
          artifactRoles: run.artifactRoles ?? {}, stepActions: run.stepActions ?? {}, availableActions: run.availableActions ?? [], stalled: run.stalled === true,
          phase: run.phase ?? null,
          errorCode: run.errorCode ?? null,
          verification: run.verification ?? null,
          attempts: run.attempts ?? 0,
        });
        // A reconnecting browser sends Last-Event-ID; a client managing its own
        // connection sends ?since=. Both are read, so neither has to know which
        // the other uses.
        const streamUrl = new URL(req.url ?? "/", apiBaseFromRequest(req, config));
        attachRunStream(res, channel, { since: resumePosition(req, streamUrl) });
        return;
      }

      if (pathname.startsWith("/api/files/preview/") && req.method === "GET") {
        const ctx = await context(req, res);
        const rel = decodeTail(pathname, "/api/files/preview/");
        await sendWorkspaceFile(req, res, ctx, rel, false);
        noteDeliveredFileUse(req, ctx, rel);
        return;
      }

      if (pathname.startsWith("/api/files/download/") && req.method === "GET") {
        const ctx = await context(req, res);
        const rel = decodeTail(pathname, "/api/files/download/");
        await sendWorkspaceFile(req, res, ctx, rel, true);
        noteDeliveredFileUse(req, ctx, rel);
        return;
      }

      if (pathname === "/api/files/upload" && req.method === "POST") {
        const ctx = await context(req, res);
        const args = await readJson(req, uploadJsonLimit(config));
        const root = normalizeRoot(args.root);
        const rel = normalizeWorkspaceRelativePath(args.path ?? args.filename, "filename");
        const data = assertString(args.data, "data", { max: Math.ceil(config.maxFileBytes * 1.4) });
        const encoding = args.encoding === "base64" ? "base64" : "utf8";
        const buffer = encoding === "base64" ? Buffer.from(data, "base64") : Buffer.from(data, "utf8");
        const registered = await writeProjectUpload(ctx, { root, rel, buffer });
        // This index is best effort: an unavailable ledger cannot undo a file the workspace already stored.
        // The id is returned only once its server-created binding is durable; it is not a file-access grant.
        let fileId, ownershipWarning;
        if (!registered && uploadOwnership) {
          try { fileId = await uploadOwnership.recordWorkspace(ctx.project, { root, path: rel, bytes: buffer }); }
          catch (error) {
            ownershipWarning = { code: "upload_ownership_unavailable", message: "File uploaded but ownership registration is temporarily unavailable." };
            await reportUploadOwnershipFailure(() => audit(ctx, "file.upload_ownership", "failed", { error: error?.code ?? "upload_ownership_unavailable" }));
          }
        }
        let vcrInputWarning;
        const vcrInput = !registered ? await vcrUploadReceipts?.record(ctx.project, { name: rel, bytes: buffer, cloneFrom: resolveScopedPath(root === "base" ? ctx.project.baseDir : ctx.project.workspaceDir, rel) }).catch(async error => {
          vcrInputWarning = { code: 'vcr_upload_original_unavailable', message: 'The file was uploaded. Virtual clinical research could not retain its original; upload it again to retry.' };
          await audit(ctx, 'vcr.upload_original.record', 'failed', { error: error?.code ?? vcrInputWarning.code }).catch(() => {});
          return null;
        }) : null;
        sendJson(res, 200, { data: { path: rel, ...(fileId ? { fileId } : {}), ...(ownershipWarning ? { ownershipWarning } : {}), ...(vcrInput ? { vcrInput } : {}), ...(vcrInputWarning ? { vcrInputWarning } : {}), ...(registered
          ? { ...registered, source: projectSourceManifestRecord(registered.source) } : {}) } });
        return;
      }

      if ((req.method === "GET" || req.method === "HEAD") && config.staticDir) {
        // The single-page fallback is for the application's own addresses. An
        // API or gateway path that nothing above served is a missing route:
        // answered with index.html (200, text/html) it handed a JSON client a
        // page of markup and read as healthy to anything counting statuses.
        // `/evolution/` is the knowledge plugin's source-request address, which the platform no longer files anything at: a JSON 404, on which the plugin defers.
        if (/^\/(?:api|internal|evolution)(?:\/|$)/.test(pathname)) throw new HttpError(404, "not_found", "Route not found.");
        await serveStatic(req, res, config, pathname);
        return;
      }

      throw new HttpError(404, "not_found", "Route not found.");
    } catch (err) {
      operationErrorCode = err instanceof HttpError ? err.code : "internal_error";
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      await errorAudit(config, req, pathname, err, { requestId });
      sendError(res, err, { requestId });
    } finally {
      releaseMutation?.();
    }
  }

  async function withCommandSlot(fn) {
    if (activeCommands >= config.maxConcurrentCommands) {
      throw new HttpError(429, "too_many_commands", "Too many commands are running.");
    }
    activeCommands++;
    try {
      return await fn();
    } finally {
      activeCommands--;
    }
  }

  async function enforceRequestRateLimits(req, pathname) {
    if (!pathname.startsWith("/api/") || pathname === "/api/health" || pathname === "/api/ready") return;
    if (config.businessRateLimitsEnabled === false && req.method === "GET" && (isFrontierItemsPath(pathname) || isFrontierItemDetailPath(pathname))) return;
    const ip = clientAddress(req, config);
    const checkIp = () => rateLimiter.check(`ip:${ip}`, {
      max: config.rateLimitMaxRequests,
      windowMs: config.rateLimitWindowMs,
      code: "rate_limited",
      label: "API requests",
    });
    const authPath = (
      (pathname === "/api/auth/login" && req.method === "POST") ||
      // Registration is the other way an anonymous caller reaches the account
      // store, and the cheaper one to abuse: a login attempt costs a hash, a
      // registration costs a user directory.
      (pathname === "/api/auth/register" && req.method === "POST") ||
      // The EviMed session exchange is the third way an anonymous caller
      // reaches the account store: it introspects a credential upstream and
      // can create a user, so it is bounded like the other two. Its sign-out
      // is not here — that one already needs a session and its CSRF token.
      (pathname === "/api/auth/evimed/session" && req.method === "POST") ||
      // Captcha, SMS and recovery are anonymous upstream operations too. They
      // share the same auth budget, captcha's request included.
      isEvimedAccountPath(pathname) ||
      (pathname.startsWith("/api/auth/oidc/") && req.method === "GET")
    );
    // Operator and integration APIs use their own credentials. An unrelated browser
    // cookie must not exempt requests to those authentication boundaries.
    const integrationApi = pathname === DATA_ANALYSIS_PATH || pathname.startsWith(`${DATA_ANALYSIS_PATH}/`) ||
      pathname === AGENT_MEMORY_PATH || pathname.startsWith(`${AGENT_MEMORY_PATH}/`);
    if (config.businessRateLimitsEnabled !== false || authPath || pathname.startsWith("/api/ops/")) {
      checkIp();
    } else if (integrationApi) {
      // A browser session must not authenticate an unrelated integration key. The route reuses this request's verified key,
      // then independently checks the account and scope. Invalid or unavailable credentials retain the anonymous IP guard.
      let verified = false;
      try {
        const token = /^Bearer ([^\s]+)$/.exec(String(req.headers.authorization ?? ""))?.[1];
        if (token?.startsWith("evk_") && token.length >= 20 && token.length <= 200 && agentApiKeys) {
          const identity = await resolveAgentKey(req, token);
          const user = await store.userById(identity.userId);
          verified = Boolean(user && !isPlatformAccount(user));
        }
      } catch { /* The route returns the credential error; its IP remains limited. */ }
      if (!verified) checkIp();
    } else {
      // Device credentials are accepted only on their own routes. A forged credential
      // or an expired session still consumes the anonymous IP budget.
      if (config.appApiEnabled && req.headers.authorization && deviceTokenRouteAllowed(req.method, pathname)) {
        try { await im.authenticateDevice(req, pathname); }
        catch (error) { checkIp(); throw error; }
      }
      if (!await store.hasAuthenticatedHttpSession(req)) checkIp();
    }
    if (authPath) {
      authRateLimiter.check(`auth:${ip}`, {
        max: config.authRateLimitMaxRequests,
        windowMs: config.authRateLimitWindowMs,
        code: "auth_rate_limited",
        label: "login attempts",
      });
    }
  }

  const server = createServer((req, res) => {
    void handle(req, res);
  });

  // The kernel's browser application, on an origin of its own. It is a
  // listener rather than a route because the application builds every URL it
  // fetches from `location.origin`; see `runtimeUiServer.mjs`.
  const geoFrameResolver = createGeoFrameResolver({
    resolve: (user, scope, claims) => geoNativeAuthority.resolve(user, scope, { claims }),
    // What a verified context stays verified for: the runtime that launched it, and the policy's revision it was launched under.
    contextStamp: async resolved => canonicalJson([runtimeManager.runtimeGeneration(resolved.project),
      contextPolicyIdentity(await sharedContextPolicies.forProject(resolved.project))]),
    verifyContext: async resolved => {
      await runtimeManager.assertContextPolicyGeneration(resolved.project);
      await authorizeOwnedNativeSession(await store.userById(resolved.project.userId), resolved.project, resolved.principal.rootSessionId);
    },
  });
  /** @param {any} user @param {any} scope @param {any} [claims] @param {{ recheck?: any }} [options] */
  async function resolveGeoFrame(user, scope, claims = null, options = {}) {
    if (!geoNativeAuthority || !sharedContextPolicies) throw new HttpError(404, "geo_not_enabled", "The GEO conversation is unavailable.");
    return geoFrameResolver(user, scope, claims, options);
  }
  const geoNativeSelectionRequests = new WeakSet();
  const runtimeUi = createRuntimeUiServer({
    pasteRangeIndex,
    // What each tool can do for this account, as a label on its card (UX-3); asked per bootstrap, under a deadline.
    capabilityStates: (user) => availability.service.capabilityStates(user),
    onGoalBarAction: (project, sessionId, op) => researchGoals?.noteBarAction(project, sessionId, op) ?? Promise.resolve(),
    resolveDelegatedFrame: (user, delegation, options) => resolveGeoFrame(user, { kind: "geo", geoProjectId: delegation.geoProjectId, sessionId: delegation.rootSessionId }, delegation, options),
    createDelegatedPolicy: async ({ user, project, claims }) => new GeoNativeFramePolicy({ authority: geoNativeAuthority,
      runtimeManager, config, user, project, claims, acceptInput: null, nativeInputs: geoNativeInputs }),
    prepareSelections: async (user, project, request, pasted) => {
      if ((config.memoryHumanSegmentsEnabled || config.memoryClinicalSegmentsEnabled || config.memoryAccountPresentationEnabled || config.frontierSourcedInterestsEnabled)
        && user.id === project.userId && request?.content?.length === 1 && request.content[0]?.type === 'text' && typeof request.content[0].text === 'string') {
        const text = request.content[0].text;
        const receipt = humanInputReceipt(text, Date.now(), pasted?.text === text ? pasted.spans : []);
        if (receipt) nativeInputRoute.originalInputs.set(request, receipt);
      }
      if (!geoNativeSelections) return;
      const policy = await sharedContextPolicies.forProject(project);
      if (policy.kind !== "geo-project") return;
      try { await geoNativeAuthority.resolve(user, { kind: "geo", geoProjectId: policy.geoProjectId, sessionId: request.sessionId }); }
      catch (error) {
        // An owner's ordinary unrelated native conversation keeps the existing
        // path. A member or an explicit selected input may never fall through.
        if (user.id !== project.userId || request.geoPlanContext !== undefined || request.evimedResultRevision !== undefined || error?.status !== 404) throw error;
        return;
      }
      await geoNativeSelections.prepare(user, project, request);
      geoNativeSelectionRequests.add(request);
    },
    config,
    store,
    runtimeManager,
    agentRegistry,
    usageLedger,
    managedBrowser,
    sourceDeletion,
    authorizeOpenSession: authorizeOwnedNativeSession,
    recordUploadSuccess: vcrUploadReceipts ? (project, upload) => vcrUploadReceipts.record(project, upload) : null,
    recordUploadOwnership: uploadOwnership ? (project, upload) => uploadOwnership.record(project, upload) : null,
    recordUploadAttempt: productDocuments ? (project) => recordNativeUploadAttempt(productDocuments, project) : null,
    // A file the researcher opens in the kernel's own file panel is a use of the run that delivered it (`LearningEvidence.noteFileUse`).
    noteFileRead: (project, opened) => learningEvidence?.noteFileUse(project, opened) ?? null,
    authorizePrompt: assertPublicSessionPrompt,
    // A turn begun in the kernel's own application never passes through the
    // dispatch route, so the allowance is asked here too (§9.6). The capability
    // is the one the conversation is bound to; a free conversation asks only
    // whether anything is left.
    balanceGate: credits ? async (project, payload) => {
      const sessionId = payload?.args?.request?.sessionId;
      const binding = typeof sessionId === "string" ? await researchSessions.get(project, sessionId).catch(() => null) : null;
      // A follow-up typed into a conversation a run is working in is asked against what that run does not itself hold.
      const working = typeof sessionId === "string"
        ? (await agentRuns.list(project).catch(() => [])).find((run) => run.sessionId === sessionId && run.status === "running") : null;
      await credits.service.assertBalanceForStart(project.userId, binding?.mode === "specialist" ? binding.agentId : null, { ignoreHoldOf: working?.id ?? null });
    } : null,
    // Best effort and counted inside (`open_science_attendance_receipt_write_failures_total{origin="native"}`): a receipt that could
    // not be written makes the turn read as unattended at worst, and never refuses the person's message.
    recordPromptAttendance: async (_user, project, request) => {
      await runtimeManager.writePromptAttendance(project, request, { unattended: false, origin: "native" });
    },
    recordPromptActor: recordExtensionPromptActor,
    bindVcrReference: (user, project, request) => bindVcrConversationReference(vcr, user, project, request),
    prepareGeoPlan: async (user, project, request) => {
      if (!geoPlanContexts) throw new HttpError(503, "geo_plan_context_unavailable", "Planning is unavailable.");
      nativeInputRoute?.assertRequestIdentity(request);
      await geoPlanContexts.prepare(user, project, request);
    },
    bindGeoPlan: async (user, project, request) => {
      if (!geoPlanContexts) throw new HttpError(503, "geo_plan_context_unavailable", "Planning is unavailable.");
      const planInput = await geoPlanContexts.bind(user, project, request);
      geoPlanOwnWork.set(request, planInput?.id);
      if (geoNativeSelectionRequests.has(request)) return;
      const existing = (planInput?.actions ?? []).filter(action => action.work?.mode === "modify_existing");
      if (existing.length === 1) geoPlanRevisionInputs.set(request, { versionId: existing[0].work.resultVersionId, digest: existing[0].work.digest,
        target: { kind: "geo-article", geoProjectId: planInput.geoId, articleId: existing[0].work.articleId }, expectedHeadVersionId: existing[0].work.resultVersionId });
    },
    bindResultRevision: resultRevisions ? async (user, project, request) => {
      if (geoNativeSelectionRequests.has(request)) return geoNativeSelections.bindResult(user, project, request);
      if (geoPlanRevisionInputs.has(request) && request.evimedResultRevision === undefined) return resultRevisions.bindConversation(user.id, project, request, geoPlanRevisionInputs.get(request));
      if (geoPlanOwnWork.has(request) && request.evimedResultRevision === undefined) return null;
      if (geoArticleResults) {
        const bound = await geoArticleResults.bind(user, project, request);
        if (bound || request.evimedResultRevision === undefined) return bound;
      }
      return resultRevisions.bind(user.id, project, request);
    } : null,
    // A conversation typed in the kernel's own window: the route of its input is frozen before the prompt goes, and so is what the runtime carries of
    // the researcher's methods, chosen by what it asks (`RuntimeManager.refreshCapsuleMethods`). Neither refuses the prompt, except a selected GEO
    // request whose route could not be preserved (`definitivelyRejected`, `prepareNativeContext`).
    preparePrompt: async (project, request) => {
      try {
        let prepared = null;
        /** @type {{ error: unknown } | null} */
        let failed = null;
        if (nativeInputRoute) {
          try { prepared = await nativeInputRoute.prepare(project, request); } catch (error) { failed = { error }; }
        }
        if (request?.mode !== "steer") {
          await runtimeManager.refreshCapsuleMethods({ userId: project.userId, projectId: project.id, sessionId: String(request?.sessionId ?? ""),
            query: nativeInputText(request?.content),
            ...(prepared?.route ? { scopeId: runScopeOf(prepared.route.effectiveAgentId, OPEN_DOMAIN_ANSWER_AGENT_ID) } : {}) }).catch(() => null);
        }
        if (failed) throw failed.error;
        if (geoPlanOwnWork.has(request) && request.mode !== "steer" && (!prepared
          || prepared.route?.geoContextRef !== geoPlanOwnWork.get(request)
          || ![prepared.route?.effectiveAgentId, prepared.route?.effectiveAgentVersion, prepared.route?.effectiveRuntimeAgent]
            .every(value => typeof value === "string" && value.length > 0))) {
          throw new HttpError(503, "geo_plan_context_unavailable", "The selected request route could not be preserved.");
        }
        return prepared;
      }
      catch (error) {
        if (geoPlanOwnWork.has(request)) {
          const refused = error instanceof HttpError ? error : new HttpError(503, "geo_plan_context_unavailable", "The selected request route could not be preserved.");
          refused.definitivelyRejected = true;
          throw refused;
        }
        throw error;
      }
    },
    authorizeMutation: maintenanceService ? (operation) => maintenanceService.withMutation(operation) : null,
    // A message steered into a running turn from the kernel's window is counted
    // on that run — the learning loop's in-run correction signal.
    agentRuns,
    audit: (event, detail) => securityAudit(config, event, "failed", detail),
  });

  // No `upgrade` handler here on purpose. The only WebSocket this deployment
  // serves belongs to the kernel's browser application, and that application
  // has an origin of its own; a handshake arriving on the control plane's
  // origin has nowhere to go, and node's default -- close the socket -- is the
  // right answer rather than one worth writing.

  async function runStartupRuntimeCleanup() {
    if (startupRuntimeCleanup) return startupRuntimeCleanup;
    startupRuntimeCleanup = (async () => {
      try {
        const projects = await store.listStoredProjects();
        const summary = await runtimeManager.cleanupOrphanedRuntimes(projects);
        // After the sweep, not before: these monitors read the world the sweep
        // is done rearranging. Each one either resumes a live run or walks the
        // durable bridge for a dead one; without this, a restart left every
        // in-flight run "running" forever with its container gone.
        const adoption = await agentRuns.adoptRunningRuns(projects);
        return { ...summary, adoptedRuns: adoption.adopted };
      } catch (err) {
        const summary = {
          scanned: 0,
          skipped: 0,
          cleaned: 0,
          missing: 0,
          failed: 1,
          error: err instanceof HttpError ? err.code : "startup_runtime_cleanup_failed",
          completedAt: new Date().toISOString(),
        };
        runtimeManager.lastOrphanCleanup = summary;
        return summary;
      }
    })();
    return startupRuntimeCleanup;
  }

  /**
   * Enqueue one night's consolidation per project that has methods to consolidate.
   *
   * New methods without unresolved conflicts take effect during distillation (`LearningService`, `promotionVerdict`).
   * This pass relates existing methods, rechecks promotion after revisions and proposes retirements.
   *
   * One pass per researcher per `learningConsolidationIntervalMs` (an hour),
   * plus the one distillation queues after every method it writes. It was
   * once a night per project, inside the learning window, and in production
   * it never ran: a method learnt at noon could not be related, promoted or
   * retired until the next night (2026-09-21, owner: 「你当然得触发整理呀」).
   *
   * Per researcher rather than per project, since a researcher's methods follow
   * them across projects (`selectLearnedMethods`): `sleep` reads the whole
   * library. The job is filed under the account's learning project, which is
   * where its model steps run (`learningRuntime.dispatch`). It used to be filed
   * under the project whose method changed last, and read only methods that
   * had a project — every method is the account's since 2026-09-27, and that
   * read would have found none (L-G1).
   */
  const scheduleConsolidation = async () => {
    if (!learningService || !productJobs || !config.learningEnabled || consolidationScheduleRun) {
      return consolidationScheduleRun;
    }
    const schedule = async () => {
      // Every account with learning evidence in the settlement window, and every researcher holding at least one learned method
      // that is not already retired, in pages (`learningPassAccounts`). Only the second are consolidated: a library of nothing has
      // nothing to consolidate, and enqueueing for it would put a job on every account in the deployment every hour.
      const interval = Math.max(60_000, Number(config.learningConsolidationIntervalMs) || 3_600_000);
      const period = Math.floor(Date.now() / interval);
      const date = new Date(period * interval).toISOString();
      for await (const account of learningPassAccounts(productDatabase)) {
        try {
          const user = await store.userById(account.userId);
          if (!user) continue;
          // What the researcher did after the runs that opened a method since the last pass reaches the counters first, so the pass that
          // decides what to stop reads it (`methodAppliedOutcomes.mjs`): their own methods' and the official ones'. A failure of it is its
          // own and costs the pass nothing.
          await methodApplied?.settleUser(account.userId).catch(() => null);
          if (!account.library) continue;
          await ensureLearningProject(store, user);
          const pass = await productJobs.enqueue(account.userId, "consolidate", { action: "sleep", date }, {
            // One pass per researcher per interval however often this timer fires.
            idempotencyKey: `consolidate:sleep:${interval}:${period}`,
            projectId: LEARNING_PROJECT_ID,
          });
          // An earlier hour's pass still waiting — the account's learning budget was spent, and it waited — is
          // this one's work: one pass runs when the budget allows, not one per hour waited (2026-10-08, live: 23).
          await productJobs.supersedeQueued(account.userId, "consolidate", "sleep", pass.id);
        } catch (error) {
          await securityAudit(config, "learning.consolidate.enqueue", "failed", {
            userId: account.userId,
            code: typeof error?.code === "string" ? error.code : "learning_enqueue_failed",
          });
        }
      }
    };
    consolidationScheduleRun = maintenanceMutation(schedule)
      .catch((error) => {
        if (error?.code === "maintenance_active") return null;
        // This runs from a timer under `void`: a rejection here would be unhandled, which Node treats as fatal.
        process.stderr.write(`consolidation scheduling failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "consolidation_schedule_failed"}\n`);
        return null;
      })
      .finally(() => { consolidationScheduleRun = null; });
    return consolidationScheduleRun;
  };

  let usageReconcileTimer = null;
  let idleRuntimeSweepTimer = null;
  let runtimeCleanupTimer = null;
  /** The run lifecycle sweep's timer (E2-liveness-1, C-02, C-05, C-24). @type {ReturnType<typeof setInterval> | null} */
  let runLifecycleTimer = null;
  /** @type {Promise<void> | null} */
  let runLifecycleRun = null;
  let runFinishedSweptAt = 0;
  // Every project's running runs against their stored deadline, monitors for the runs that have none, unreadable ledgers read
  // again; and, less often, terminal chargeable runs with no settlement given their finish job. Independent of any monitor, so a
  // restart cannot reset what it enforces. One pass at a time.
  const sweepRunLifecycle = () => {
    if (runLifecycleRun) return runLifecycleRun;
    runLifecycleRun = (async () => {
      const projects = await store.listStoredProjects();
      await agentRuns.sweepLifecycle(projects);
      if (runFinished && Date.now() - runFinishedSweptAt >= config.runFinishedSweepMs) {
        runFinishedSweptAt = Date.now();
        await runFinished.sweep(projects);
      }
    })().catch(() => { agentRuns.lifecycle.sweepFailures += 1; }).finally(() => { runLifecycleRun = null; });
    return runLifecycleRun;
  };
  let usageReconcileRun = null;
  // A reservation whose settlement never arrived would otherwise stay 'reserved'
  // forever: nothing else in the system reads reservation_expires_at, so the row
  // simply falls out of the budget window and is never accounted for again.
  const reconcileUsageReservations = () => {
    if (!usageLedger) return Promise.resolve(null);
    if (usageReconcileRun) return usageReconcileRun;
    usageReconcileRun = maintenanceMutation(() => usageLedger.reconcileExpiredReservations({ limit: 200 }))
      .then(async (result) => {
        if (result?.reconciled) {
          await securityAudit(config, "usage.reservation.reconcile", "expired", {
            code: "reservation_expired", detail: `reconciled=${result.reconciled} remaining=${result.remaining}`,
          });
        }
        return result;
      })
      .catch((error) => {
        if (error?.code === "maintenance_active") return null;
        process.stderr.write(`usage reservation reconciliation failed: ${typeof error?.code === "string" ? error.code : "usage_reconcile_failed"}\n`);
        return null;
      })
      .finally(() => { usageReconcileRun = null; });
    return usageReconcileRun;
  };

  let sessionPurgeTimer = null;
  let sessionPurgeRun = null;
  // Expired sign-ins in the PostgreSQL session store: nothing else ever
  // deleted them (store.mjs `purgeExpiredSessions` says why). One bounded
  // batch per pass; the file store prunes its own on every load and save.
  const sessionPurger = "purgeExpiredSessions" in store ? store : null;
  const purgeExpiredSessions = () => {
    if (!sessionPurger) return Promise.resolve(null);
    if (sessionPurgeRun) return sessionPurgeRun;
    sessionPurgeRun = maintenanceMutation(() => sessionPurger.purgeExpiredSessions({ limit: config.authSessionPurgeBatch }))
      .catch((error) => {
        if (error?.code === "maintenance_active") return null;
        process.stderr.write(`expired session purge failed: ${typeof error?.code === "string" ? error.code : "auth_session_purge_failed"}\n`);
        return null;
      })
      .finally(() => { sessionPurgeRun = null; });
    return sessionPurgeRun;
  };

  const pauseRecurringWork = () => {
    recurringWorkStarted = false;
    void researchGoals?.stop();
    void researchTeams?.stop();
    void scheduleWakes?.stop();
    evolutionRetention?.stop();
    rsiOnline?.worker.stop();
    sourceSyncWorker?.pause();
    void Promise.resolve(managedBrowser.pause?.()).catch(() => {
      process.stderr.write("managed browser pause: cleanup remains unconfirmed\n");
    });
    for (const worker of [patientMatchingLifecycleWorker, patientMatchingContinuation, pluginApplyWorker, personalSkillWorker, hostedExtensions?.preparation, hostedExtensions?.worker, memoryIndexWorker, nativeMemoryWorker, sourceDeletion, sourceWorker, knowledgePagesWorker, sourceSyncWorker, learningWorker, im.worker, kbIndex, frontier?.worker, review?.worker,
      geo?.worker, vcr?.worker, credits?.worker, documentExportWorker, resultReplayWorker, availability.worker, runFinished]) {
      if (worker?.timer) clearInterval(worker.timer);
      if (worker) worker.timer = null;
    }
    availability.pause();
    for (const worker of [memoryIndexWorker, sourceWorker, learningWorker]) {
      if (worker?.reconcileTimer) clearInterval(worker.reconcileTimer);
      if (worker) worker.reconcileTimer = null;
    }
    if (capsuleCleanupTimer) clearInterval(capsuleCleanupTimer);
    if (consolidationScheduleTimer) clearInterval(consolidationScheduleTimer);
    if (notificationTimer) clearInterval(notificationTimer);
    if (usageReconcileTimer) clearInterval(usageReconcileTimer);
    if (sessionPurgeTimer) clearInterval(sessionPurgeTimer);
    if (idleRuntimeSweepTimer) clearInterval(idleRuntimeSweepTimer);
    if (runtimeCleanupTimer) clearInterval(runtimeCleanupTimer);
    if (runLifecycleTimer) clearInterval(runLifecycleTimer);
    runLifecycleTimer = null;
    capsuleCleanupTimer = null;
    consolidationScheduleTimer = null;
    notificationTimer = null;
    usageReconcileTimer = null;
    sessionPurgeTimer = null;
    idleRuntimeSweepTimer = null;
    runtimeCleanupTimer = null;
  };

  let capsuleFoldRun = false;
  let officialPublishRun = false;
  let legacyMemoryRetired = false;
  let legacySchedulerRetired = false;
  let handbookArmRetired = false;
  // A turn the control plane starts on a research goal: to take it up again, or to set it again. Automated (it teaches nothing and nobody is
  // waiting on it), on the answer line the goal was set on, kept under the goal's first question like LoopX's own rounds. It is charged to the
  // researcher, so the allowance is asked first: a refusal is the page's answer to 继续, and costs a taken-up goal one of its attempts.
  /** @param {any} project @param {{ sessionId: string, text: string, route: string, question: string, system?: string }} turn */
  async function dispatchResearchGoalTurn(project, turn) {
    const user = await store.userById(project.userId);
    const answerAgent = (await agentRegistry).get(OPEN_DOMAIN_ANSWER_AGENT_ID);
    if (credits) await credits.service.assertBalanceForStart(project.userId, answerAgent?.id ?? null, { unattended: true });
    const dispatch = () => agentRuns.dispatch(project, {
      sessionId: turn.sessionId, dispatchId: randomId("goal_"), waitForRoom: true, automated: true, question: turn.question,
      effectiveAgentId: answerAgent?.id ?? null, effectiveAgentVersion: answerAgent?.version ?? null,
      effectiveRuntimeAgent: answerAgent?.runtimeAgent ?? null, effectiveRouteReason: turn.route,
    }, async (/** @type {any} */ session, /** @type {any} */ dispatchedRun) => {
      const resident = await residentProfiles.forDispatch(project.userId, { projectId: project.id, sessionId: session.sessionId, attended: false });
      const prepared = await prepareOwnedResearchContext(project, session, { query: turn.text, resident, specialists: [], attended: false, routedSpecialist: null }, dispatchedRun);
      await runtimeManager.startWhenRoom(project);
      await runtimeManager.dispatchPrompt(project, session.sessionId, {
        recordPromptActor: (/** @type {any} */ request) => recordExtensionPromptActor(user, project, request),
        text: turn.text,
        system: `${prepared.system}${turn.system ?? ""}`,
        routedCapability: prepared.routedCapability,
        memoryContext: prepared.memoryContext,
        agent: session.runtimeAgent ?? answerAgent?.runtimeAgent ?? null,
        model: `deepseek/${config.deepseekModel}`,
        runId: dispatchedRun.id,
        requestId: dispatchedRun.kernelRequestIds?.at(-1),
        strictContext: true,
        unattended: true,
      });
      await acknowledgeResident(project, dispatchedRun, resident);
    });
    return pluginService ? pluginService.withAdmission(project, dispatch) : dispatch();
  }
  researchGoals = productDocuments && productDatabase && config.loopxEnabled !== false && config.researchGoalWatchEnabled !== false ? new ResearchGoals({
    documents: productDocuments, database: productDatabase, agentRuns, runtimeManager, store,
    dispatchTurn: dispatchResearchGoalTurn,
    // A note to a round at work, by the road a person's correction takes. The round is LoopX's, so nobody is attending it, and the words are the
    // platform's: under its own tag, so memory never reads them as the person's.
    steerRound: async (project, run, text) => {
      const requestId = randomId("req_");
      await agentRuns.recordCorrection(project, run.id, requestId, text);
      const user = await store.userById(project.userId);
      await runtimeManager.dispatchPrompt(project, run.sessionId, {
        recordPromptActor: (/** @type {any} */ request) => recordExtensionPromptActor(user, project, request),
        text: `<evimed-research-goal>${text}</evimed-research-goal>`, runId: run.id, requestId, mode: "steer", strictContext: true, unattended: true,
      });
    },
    // The next automatic round of a goal whose pause did not hold: stopped by the platform, so it is not charged to anyone's decision.
    cancelRound: async (project, run) => {
      await runtimeManager.cancelRuntimeSession(project, run.sessionId).catch(() => {});
      return agentRuns.cancelRun(project, run.id, { by: "platform" });
    },
    notify: notificationService ? (userId, item) => notificationService.create(userId, item) : undefined,
    claimingAllowed: () => !maintenanceService || maintenanceService.claimingAllowed(),
    limits: config.researchGoalLimits,
    log: (line) => process.stderr.write(`${line}\n`),
  }) : null;
  // A round of a 课题: on the answer line the conversation is on, the research team's context beside it. The first round and a note are
  // the person's own words and are attended; a round the platform starts is automated (it teaches nothing), and all are charged to the
  // researcher, so the allowance is asked first.
  /** @param {any} project @param {{ sessionId: string, text: string, route: string, question: string, system: string, attended: boolean, dispatchId: string }} round */
  async function dispatchResearchTeamRound(project, round) {
    const user = await store.userById(project.userId);
    const answerAgent = (await agentRegistry).get(OPEN_DOMAIN_ANSWER_AGENT_ID);
    const ledger = await agentRuns.list(project);
    const replay = ledger.find((run) => run.dispatchId === round.dispatchId);
    if (replay) return replay;
    // A round the platform sends asks for its P90; the person's own question or note, for a P50 like any turn they type.
    if (credits) await credits.service.assertBalanceForStart(project.userId, answerAgent?.id ?? null, round.attended ? {} : { unattended: true });
    if (!(await researchSessions.get(project, round.sessionId))) await researchSessions.put(project, round.sessionId, { mode: "open-domain" });
    if (round.attended) readDispatchedTurn(project, { sessionId: round.sessionId, dispatchId: round.dispatchId, text: round.text });
    const dispatch = () => agentRuns.dispatch(project, {
      sessionId: round.sessionId, dispatchId: round.dispatchId, waitForRoom: true, ...(round.attended ? {} : { automated: true }), question: round.question,
      effectiveAgentId: answerAgent?.id ?? null, effectiveAgentVersion: answerAgent?.version ?? null,
      effectiveRuntimeAgent: answerAgent?.runtimeAgent ?? null, effectiveRouteReason: round.route,
    }, async (/** @type {any} */ session, /** @type {any} */ dispatchedRun) => {
      const resident = await residentProfiles.forDispatch(project.userId, { projectId: project.id, sessionId: session.sessionId, attended: round.attended, projectCard: true });
      const prepared = await prepareOwnedResearchContext(project, session, { query: round.text, resident, specialists: [], attended: round.attended, routedSpecialist: null }, dispatchedRun);
      await runtimeManager.startWhenRoom(project);
      await runtimeManager.dispatchPrompt(project, session.sessionId, {
        recordPromptActor: (/** @type {any} */ request) => recordExtensionPromptActor(user, project, request),
        text: round.text,
        system: `${prepared.system}${round.system}`,
        routedCapability: prepared.routedCapability,
        memoryContext: prepared.memoryContext,
        agent: session.runtimeAgent ?? answerAgent?.runtimeAgent ?? null,
        model: `deepseek/${config.deepseekModel}`,
        runId: dispatchedRun.id,
        requestId: dispatchedRun.kernelRequestIds?.at(-1),
        strictContext: true,
        researchTeam: true,
        unattended: !round.attended,
      });
      await acknowledgeResident(project, dispatchedRun, resident);
    }, { memoryInput: round.attended && (config.memoryHumanSegmentsEnabled || config.memoryClinicalSegmentsEnabled || config.memoryAccountPresentationEnabled || config.frontierSourcedInterestsEnabled)
      ? humanInputReceipt(round.text) : null });
    return pluginService ? pluginService.withAdmission(project, dispatch) : dispatch();
  }
  researchTeams = productDocuments && productDatabase && config.researchTeamEnabled !== false ? new ResearchTeams({
    documents: productDocuments, database: productDatabase, agentRuns, store,
    dispatchRound: dispatchResearchTeamRound,
    // The kernel's own running bit for the session (`session/list`), without waking a runtime that is not up.
    sessionBusy: (project, sessionId) => runtimeManager.sessionStatus(project, sessionId, { wake: false }).then((state) => state === "busy", () => false),
    // What each round cost, from the usage ledger by run (the run ledger keeps none).
    runCosts: async (project, runs) => {
      if (!usageLedger || !runs.length) return new Map();
      const summaries = await usageLedger.summaryRuns(project.userId, [...new Set(runs.flatMap(runUsageKeys))]);
      return new Map(runs.map((run) => [run.id, runUsageFrom(summaries, run)?.costCny ?? 0]));
    },
    // The person's own words to a round at work: a correction, by the road every correction takes.
    steerRound: async (project, run, text) => {
      const requestId = randomId("req_");
      await agentRuns.recordCorrection(project, run.id, requestId, text);
      const user = await store.userById(project.userId);
      await runtimeManager.dispatchPrompt(project, run.sessionId, {
        recordPromptActor: (/** @type {any} */ request) => recordExtensionPromptActor(user, project, request),
        // Wrapped as every correction is, so a compaction keeps it and memory reads it as the researcher's own words.
        text: `<evimed-correction>${text}</evimed-correction>`, runId: run.id, requestId, mode: "steer", strictContext: true,
        // As the correction route says it: a round the platform sent stays a turn nobody attends; the person's own round does not.
        unattended: run.automated === true,
      });
    },
    cancelRound: async (project, run) => {
      await runtimeManager.cancelRuntimeSession(project, run.sessionId).catch(() => {});
      return agentRuns.cancelRun(project, run.id, { by: "user" });
    },
    // 持续跟踪: what was recorded for a cited source since the 课题 last looked, as short sentences for the update round.
    sourceChanges: sourceChanges?.getMany ? async (identifiers, since) => {
      const floor = Date.parse(String(since ?? "")) || 0;
      /** @type {string[]} */
      const found = [];
      for (const [identifier, fact] of await sourceChanges.getMany([...identifiers])) {
        for (const change of fact.changes ?? []) {
          if (Date.parse(change.firstSeenAt ?? "") > floor) found.push(`${identifier}: ${change.kind}${change.date ? ` (${change.date})` : ""}`);
        }
      }
      return found;
    } : undefined,
    notify: notificationService ? (userId, item) => notificationService.create(userId, item) : undefined,
    claimingAllowed: () => !maintenanceService || maintenanceService.claimingAllowed(),
    limits: config.researchTeamLimits,
    log: (line) => process.stderr.write(`${line}\n`),
  }) : null;
  // The assembled zone service, so a 课题's draft card reaches the upkeep and challenge callbacks every other card write reaches.
  const researchTeamRoutes = createResearchTeamRoutes({ store, teams: researchTeams, zones: frontier?.evidenceZones ?? null, maxJsonBytes: config.maxJsonBytes });
  scheduleWakes = productDatabase && config.scheduleWakeEnabled !== false ? new ScheduleWakes({
    database: productDatabase,
    runtimes: runtimeManager.scheduleWakeFace(),
    resolveProject: async (userId, projectId) => {
      const owner = await store.userById(userId);
      return owner ? store.requireProject(owner, projectId) : null;
    },
    assertBalance: async (userId) => { if (credits) await credits.service.assertBalanceForStart(userId, null, { unattended: true }); },
    notifyNoBalance: async (project) => {
      await notificationService?.create(project.userId, { noticeType: "notify", projectId: project.id,
        title: "定时任务没有运行", body: "余额不足，到点的定时任务没有运行。充值后会在下一次到点时继续。",
        idempotencyKey: `schedule-no-balance:${project.id}:${new Date().toISOString().slice(0, 10)}` });
    },
    canRun: () => !maintenanceService || maintenanceService.claimingAllowed(),
    restAfterMs: config.scheduleWakeRestAfterMs,
  }) : null;
  const startRecurringWork = async () => {
    if (recurringWorkStarted || (maintenanceService && !maintenanceService.claimingAllowed())) return;
    recurringWorkStarted = true;
    try {
      // Optional: a failure is said with a closed code and never keeps the other workers from starting.
      await initializeRsiOnline().catch(() => { process.stderr.write("rsi: rsi_online_initialization_failed\n"); });
      managedBrowser.start?.();
      pluginApplyWorker?.start();
      patientMatchingLifecycleWorker?.start();
      patientMatchingContinuation?.start();
      if (config.runtimeMode === "kernel") personalSkillWorker?.start();
      hostedExtensions?.preparation.start();
      hostedExtensions?.worker.start();
      memoryIndexWorker?.start();
      nativeMemoryWorker.start();
      sourceDeletion?.start();
      researchGoals?.start();
      researchTeams?.start();
      scheduleWakes?.start();
      openVikingEngine?.start();
      sourceWorker?.start();
      knowledgePagesWorker?.start();
      sourceSyncWorker?.start();
      kbIndex?.start();
      learningWorker?.start();
      evolutionRetention?.start();
      rsiOnline?.worker.start();
      im.worker?.start();
      frontier?.worker.start();
      // The typed follows of before become zones once, when the server starts serving (a marker keeps it once; not at composition,
      // where its migrations would race whatever the process does first); a failure is said and the next write does it.
      if (frontier?.zoneWrites) {
        void frontier.zoneWrites.ready().catch((/** @type {any} */ failure) => process.stderr.write(`evidence zones ready: ${typeof failure?.code === "string" ? failure.code : failure?.name ?? "error"}\n`));
      }
      // The per-project notes capsules and per-project lists of packs an earlier release made become the person's one capsule, once at start
      // (idempotent; `capsuleOneCapsule.mjs`): the index is told to forget the emptied capsules' copies through the withdrawal ledger. Said on
      // stderr, one line per account; a failure is said too and costs the start nothing.
      // The platform's official starter packs are published once at start (idempotent by their hash; `officialPacks.mjs`): said on stderr, one line per
      // pack, and a failure is said too and costs the start nothing.
      if (officialPacks && !officialPublishRun) {
        officialPublishRun = true;
        void officialPacks.publishAll()
          .then((results) => { for (const result of results) process.stderr.write(`official pack ${result.packId}: ${result.state}${result.version ? ` v${result.version}` : ""}\n`); })
          .catch((/** @type {any} */ error) => process.stderr.write(`official packs failed: ${error?.code ?? error?.name ?? "error"}\n`));
      }
      if (capsuleService && productDatabase && !capsuleFoldRun) {
        capsuleFoldRun = true;
        const withdrawIndex = memoryIndexing && memoryWithdrawals
          ? indexWithdrawalOfCapsules({ indexing: memoryIndexing, withdrawals: memoryWithdrawals, database: productDatabase, drain: () => memoryIndexWorker?.drainWithdrawals() }) : null;
        void foldAllIntoOneCapsule({ database: productDatabase, capsules: capsuleService, withdrawIndex, log: (line) => process.stderr.write(`${line}\n`) })
          .catch((/** @type {any} */ error) => process.stderr.write(`capsule one-capsule failed: ${error?.code ?? error?.name ?? "error"}\n`));
      }
      // What is left of the legacy memory engine — its tables when they hold nothing, and the index's copies of its records — is taken away
      // once at start (idempotent; `legacyMemoryRetirement.mjs`): said on stderr and counted, and a failure costs the start nothing.
      if (productDatabase && memorySettings.configured && !legacyMemoryRetired) {
        legacyMemoryRetired = true;
        void retireLegacyMemory({ database: productDatabase, withdrawals: memoryWithdrawals, report: (line) => process.stderr.write(`${line}\n`) })
          .then((retired) => { if (retired.withdrawn === "queued") void memoryIndexWorker?.drainWithdrawals(); })
          .catch(() => {});
      }
      // What is left of the platform's own scheduler in the product ledger — agendas, episodes, digests and their jobs — is taken away once at
      // start, and the kind CHECKs are narrowed after (idempotent; `legacySchedulerRetirement.mjs`): said on stderr, and a failure costs the start nothing.
      if (productDatabase && !legacySchedulerRetired) {
        legacySchedulerRetired = true;
        void retireLegacyScheduler({ database: productDatabase, report: (line) => process.stderr.write(`${line}\n`) }).catch(() => {});
      }
      // What is left of the capability-handbook arm — an account's handbooks and candidates, the jobs that applied them, the evolution module's records of the platform
      // handbook path — is taken away once at start (idempotent; `handbookArmRetirement.mjs`): said on stderr, and a failure costs the start nothing.
      if (productDatabase && !handbookArmRetired) {
        handbookArmRetired = true;
        void retireHandbookArm({ database: productDatabase, report: (line) => process.stderr.write(`${line}\n`) }).catch(() => {});
      }
      review?.worker.start();
      geo?.worker?.start?.();
      vcr?.worker?.start?.();
      documentExportWorker?.start();
      resultReplayWorker?.start();
      availability.start();
      credits?.worker.start();
      runFinished?.start();
      await retryCapsuleCleanup();
      if (maintenanceService && !maintenanceService.claimingAllowed()) { pauseRecurringWork(); return; }
      if (capsuleTransferService && !capsuleCleanupTimer) {
        capsuleCleanupTimer = setInterval(() => { void retryCapsuleCleanup(); }, 30_000);
        capsuleCleanupTimer.unref();
      }
      // Once per consolidation interval: the job it enqueues is idempotent per
      // researcher per interval, so a faster tick buys only queries.
      if (learningWorker && !consolidationScheduleTimer) {
        consolidationScheduleTimer = setInterval(() => { void scheduleConsolidation(); },
          Math.max(60_000, Number(config.learningConsolidationIntervalMs) || 3_600_000));
        consolidationScheduleTimer.unref();
        void scheduleConsolidation();
      }
      await applyNotificationDefaults();
      if (maintenanceService && !maintenanceService.claimingAllowed()) { pauseRecurringWork(); return; }
      if (notificationService && !notificationTimer) {
        notificationTimer = setInterval(() => { void applyNotificationDefaults(); }, 30_000);
        notificationTimer.unref();
      }
      await reconcileUsageReservations();
      if (maintenanceService && !maintenanceService.claimingAllowed()) { pauseRecurringWork(); return; }
      if (usageLedger && !usageReconcileTimer) {
        usageReconcileTimer = setInterval(() => { void reconcileUsageReservations(); }, 60_000);
        usageReconcileTimer.unref();
      }
      await purgeExpiredSessions();
      if (maintenanceService && !maintenanceService.claimingAllowed()) { pauseRecurringWork(); return; }
      if (sessionPurger && !sessionPurgeTimer) {
        sessionPurgeTimer = setInterval(() => { void purgeExpiredSessions(); },
          Math.max(60_000, Number(config.authSessionPurgeIntervalMs) || 3_600_000));
        sessionPurgeTimer.unref();
      }
      // Reclaiming runtimes nobody is using.
      //
      // The per-runtime idle timer only ever starts when the last connection
      // closes, and the session surface holds one for as long as its tab is
      // open, so a parked tab pinned the runtime — and with the deployment's
      // ceiling at one, pinned every other account out (2026-09-15 walk, B1').
      // This sweep measures the last request rather than the last connection,
      // and asks the kernel before stopping anything.
      if (!idleRuntimeSweepTimer) {
        idleRuntimeSweepTimer = setInterval(() => { void runtimeManager.sweepIdleRuntimes().catch(() => {}); }, 60_000);
        idleRuntimeSweepTimer.unref();
      }
      // A container removal that was not confirmed holds its project until it is; this
      // is what confirms it when nobody is asking to start (`reconcileFailedStops`).
      // Its own timer, not the sweep's: the sweep returns early when no idle timeout is set.
      if (!runtimeCleanupTimer) {
        runtimeCleanupTimer = setInterval(() => { void runtimeManager.reconcileFailedStops().catch(() => {}); },
          Math.max(1_000, Math.min(60_000, Number(config.runtimeCleanupRetryMs) || 15_000)));
        runtimeCleanupTimer.unref();
      }
      if (!runLifecycleTimer) {
        runLifecycleTimer = setInterval(() => { void sweepRunLifecycle(); }, config.agentRunLifecycleSweepMs);
        runLifecycleTimer.unref();
        void sweepRunLifecycle();
      }
    } catch (error) {
      recurringWorkStarted = false;
      throw error;
    }
  };

  return {
    config,
    store,
    drainModelCalls: modelGatewayHandler.drainModelCalls,
    runtimeManager,
    memorySettings,
    memoryIndexProvider,
    // What every dispatch site reads of the memory (the standing profile), returned so the composition can be asserted and a
    // test can decide what a run is handed.
    residentProfiles,
    memoryRerank,
    openVikingClient,
    memoryIndexing,
    memoryIndexWorker,
    nativeMemory,
    nativeMemoryWorker,
    memoryHistory,
    sourceDeletion,
    nativeTurnCommit,
    sharedContextPolicies, nativeMemoryContexts, nativeRememberJournal, geoNativeAuthority, geoNativeInputs, geoNativeSelections, contextItems, contextProvenance,
    sourceService,
    sourceWorker,
    knowledgePages,
    knowledgePagesWorker,
    sourceSync,
    sourceSyncWorker,
    openVikingResources,
    // The engine's readiness facts (`ready("knowledge")` is what a compile round asks first).
    openVikingEngine,
    // The one source-change record and the modules that read it (B5), returned so the composition can be asserted.
    sourceChanges,
    sourceUpdates,
    resultImpacts,
    knowledgeChange,
    kbIndex,
    sourceUses,
    libraryService,
    sourceUnderstandingRuntime,
    usageLedger,
    notificationService,
    feedbackEvents,
    // The only claimer of `distill` and `consolidate`. Returned for the same
    // reason as the line above it, and the absence was not theoretical: the
    // composition assertion that `distill` has at most one claimer read
    // `app.learningWorker`, got `undefined`, filtered it out and passed on an
    // empty list — a test of a collision that could not see either side of it.
    learningWorker,
    evolutionLedger,
    // The opt-in RSI layer's composition, as tests and operators read it; null pieces were never created.
    rsi: { status: () => ({ runtime: Boolean(rsiOnline), configured: Boolean(rsiOnline?.configured?.()), importer: Boolean(rsiOnline?.importer),
      servingAdapters: Boolean(rsiServingAdapters), frontierSelection: typeof evolutionModulePolicies.evaluateFrontierSelection === "function" }),
      invalidateSource: invalidateRsiSource },
    // 「前沿动态」: null when the module is off or there is no product database.
    frontier,
    frontierService: frontier?.service ?? null,
    frontierWorker: frontier?.worker ?? null,
    // The independent reviewer: null when the module is off or there is no product database.
    review,
    reviewService: review?.service ?? null,
    reviewWorker: review?.worker ?? null,
    // 「循证 GEO」: null when the module is off or there is no product database.
    geo,
    geoService: geo?.service ?? null,
    // 「虚拟临床研究」, on the same terms.
    vcr,
    vcrService: vcr?.service ?? null,
    patientMatchingAdapter,
    patientMatchingLifecycle,
    patientMatchingLifecycleWorker,
    patientMatchingContinuation,
    capsuleService,
    officialPacks,
    packOutcomes,
    pluginService,
    extensionService,
    skillLibraryService,
    personalSkillGenerations,
    personalSkillWorker,
    hostedExtensions,
    pluginApplyWorker,
    im,
    commands,
    taskManager,
    maintenanceService,
    operationalMetrics,
    agentRegistry,
    researchSessions,
    agentRuns,
    server,
    runtimeUi,
    runtimeEventPump,
    async listen(port = config.port, host = config.host) {
      await agentRegistry;
      if (productDatabase) await migrateProductStore(productDatabase);
      // Activate the immutable charging policy before any research can start.
      // A first completion must never establish its own retrospective cutoff.
      // Billing failing never stops research: a module that cannot migrate or
      // activate goes quiet — nothing is charged, no start is refused, the
      // allowance reads as unavailable — and readiness carries the named code.
      if (credits) {
        const failure = await credits.service.ensureReady();
        if (failure) process.stderr.write(`research billing is unavailable (${failure}); research continues and nothing is charged\n`);
      }
      if (skillArtifacts) {
        try {
          const directory = await openScopedDirectoryNoFollow(config.dataDir, skillRoot, { create: true });
          await directory.handle.close(); skillStorageReady = true;
        } catch { process.stderr.write("personal skill storage initialization failed\n"); }
      }
      // Optional module: a failed migration is named here and turns the
      // `frontier` readiness check red; it does not stop the control plane.
      if (frontier) {
        await frontier.service.ready().catch((error) => {
          process.stderr.write(`frontier migration failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "frontier_migration_failed"}\n`);
        });
      }
      // The same for 循证 GEO: a failed migration turns `geo` red.
      if (geo) {
        await geo.service.ready().catch((error) => {
          process.stderr.write(`geo migration failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "geo_migration_failed"}\n`);
        });
      }
      // The same for the reviewer: a failed migration turns `review` red.
      if (review) {
        await review.service.ready().catch((error) => {
          process.stderr.write(`review migration failed: ${typeof error?.code === "string" ? error.code : error?.name ?? "review_migration_failed"}\n`);
        });
      }
      await sourceDeletionLedger?.migrate();
      await connectorCredentials?.migrate();
      await maintenanceService?.initialize();
      await scheduleWakes?.migrate();
      if (researchDbStaging) {
        // The credential tables and the keyring's coverage of what is saved: a gap is reported here, and every route
        // answers research_db_keyring_incomplete until it is closed.
        await researchDbRoutes.prepare().catch((error) => {
          process.stderr.write(`research database not ready: ${typeof error?.code === "string" ? error.code : "research_db_unavailable"}\n`);
        });
        await researchDbStaging.migrate();
        if (!maintenanceService || maintenanceService.claimingAllowed()) await researchDbStaging.recover();
        researchDbCleanupTimer = setInterval(() => {
          if (maintenanceService && !maintenanceService.claimingAllowed()) return;
          researchDbCleanupRun = researchDbCleanupRun.then(() => researchDbStaging.recover()).catch(() => {
            void securityAudit(config, 'research_db.staging', 'failed', { code: 'research_db_staging_cleanup_failed' }).catch(() => {});
          });
        }, 60000);
        researchDbCleanupTimer.unref();
      }
      await retryCapsuleCleanup();
      await runStartupRuntimeCleanup();
      const address = await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => resolve(server.address()));
      });
      // After the control plane, and only if it came up: a listener that
      // survived a failed main listen would hold the port open and make the
      // restart look like a port conflict.
      await runtimeUi.listen();
      backgroundReady = true;
      await startRecurringWork();
      return address;
    },
    async close({ modelCallDrainTimeoutMs = 0 } = {}) {
      appClosing = true;
      // First, so a job the shutdown ends is handed back as a restart and not
      // counted against its three attempts.
      learningWorker?.interrupt();
      evolutionRetention?.stop();
      rsiOnline?.worker.stop();
      if (capsuleCleanupTimer) clearInterval(capsuleCleanupTimer);
      await capsuleCleanupRun;
      if (researchDbCleanupTimer) clearInterval(researchDbCleanupTimer);
      await researchGoals?.stop();
      await researchTeams?.stop();
      await scheduleWakes?.stop();
      await researchDbCleanupRun;
      // The pass that publishes the official packs at start writes into the database and the data directory: let it end first.
      await officialPacks?.idle();
      await patientMatchingContinuation?.stop();
      await patientMatchingLifecycleWorker?.close();
      await pluginApplyWorker?.close();
      await personalSkillWorker?.close();
      await hostedExtensions?.preparation.close();
      await hostedExtensions?.worker.close();
      await memoryIndexWorker?.close();
      await sourceDeletion?.stop();
      nativeMemoryWorker.close();
      nativeTurnCommit.close();
      openVikingEngine?.close();
      await sourceWorker?.close();
      await knowledgePagesWorker?.close();
      await sourceSyncWorker?.close();
      await kbIndex?.close();
      await learningWorker?.close();
      await evolutionRetention?.close();
      await rsiOnline?.worker.close();
      await im.worker?.close();
      await frontier?.worker.close();
      if (matchedEvidenceCards) await matchedEvidenceCards.close();
      else await evidenceMysql.adapter?.close();
      await review?.worker.close();
      await judgeService.close();
      jevTransport.close();
      await geo?.worker?.close?.();
      await vcr?.worker?.close?.();
      await vcr?.evidence?.closeTrialCorpus?.();
      await documentExportWorker?.close();
      await resultReplayWorker?.close();
      await availability.close();
      await runFinished?.close();
      await resultCaptureQueue.drain();
      await credits?.worker.close();
      if (consolidationScheduleTimer) clearInterval(consolidationScheduleTimer);
      await consolidationScheduleRun;
      if (notificationTimer) clearInterval(notificationTimer);
      await notificationRun;
      if (usageReconcileTimer) clearInterval(usageReconcileTimer);
      if (sessionPurgeTimer) clearInterval(sessionPurgeTimer);
      if (idleRuntimeSweepTimer) clearInterval(idleRuntimeSweepTimer);
      if (runtimeCleanupTimer) clearInterval(runtimeCleanupTimer);
      if (runLifecycleTimer) clearInterval(runLifecycleTimer);
      await runLifecycleRun;
      await usageReconcileRun;
      await sessionPurgeRun;
      await runtimeUi.close();
      await taskManager.close();
      // Before the runtimes, because stopping a runtime the pump is still
      // following makes it reconnect to a kernel that is going away.
      await runtimeEventPump.closeAll();
      await agentRuns.closeAll();
      // After the run store, before the runtimes — and that order is the whole
      // point rather than a detail.
      //
      // `onRunFinished` fires from the run store's own monitor, so draining
      // before `agentRuns.closeAll()` drains a set the producer is still adding
      // to: the wait finishes, the monitor delivers one more terminal hook, and
      // that write lands after the directory it writes into has been removed.
      // Looping over the set was not enough for the same reason. The store has
      // to stop first. It still has to happen before `runtimeManager.closeAll()`
      // because the write reads the run's sessions out of a live container.
      //
      // The bound ends a shutdown that cannot finish rather than holding it
      // forever; no new runs are accepted by this point, so reaching it means
      // something else is wrong.
      for (let drain = 0; learningWrites.size && drain < 100; drain += 1) {
        await Promise.allSettled([...learningWrites]);
      }
      await runtimeManager.closeAll();
      await maintenanceService?.close();
      // Releases the warm AgentBay browser session, if one is held.
      await webReader.close();
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      // Explicit benchmark shutdown: after admission closes, keep the ledger
      // alive until in-flight model callbacks and accounting have finished.
      // Ordinary production shutdown retains its existing behavior.
      const modelCallDrain = modelCallDrainTimeoutMs > 0
        ? await modelGatewayHandler.drainModelCalls({ timeoutMs: modelCallDrainTimeoutMs }).catch(() => ({ drained: false, pending: null })) : null;
      await flushLedgerWrites();
      await store.close();
      return { modelCallDrain };
    },
  };

  function invokeWithTimeout(command, args, ctx) {
    const timeoutMs = config.commandTimeoutMs;
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return commands.invoke(command, args, ctx);
    const controller = new AbortController();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        controller.abort();
        reject(new HttpError(504, "command_timeout", `Command exceeded ${timeoutMs}ms timeout.`));
      }, timeoutMs);
      Promise.resolve(commands.invoke(command, args, { ...ctx, signal: controller.signal })).then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }
}

async function sendProjectArchive(res, project, entries = null, config = null) {
  const archiveEntries = entries ?? await collectProjectArchiveEntries(project, config);
  res.writeHead(200, {
    "Content-Type": "application/gzip",
    "Content-Disposition": `attachment; filename="evimed-project-${safeDownloadFilename(project.id)}.tar.gz"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const gzip = createGzip();
  gzip.on("error", () => {
    if (!res.destroyed) res.destroy();
  });
  const completion=finished(res,{cleanup:true});
  void completion.catch(()=>{gzip.destroy();});
  gzip.pipe(res);
  try {
    await writeTarArchive(gzip, archiveEntries, project.rootDir);
    gzip.end();
    await completion;
  } catch (err) {
    gzip.destroy(err);
    await completion.catch(()=>{});
    throw err;
  }
}

async function sendUserArchive(res, user, entries = null, config = null) {
  const archiveEntries = entries ?? await collectUserArchiveEntries(user, null, config);
  res.writeHead(200, {
    "Content-Type": "application/gzip",
    "Content-Disposition": `attachment; filename="evimed-account-${safeDownloadFilename(user.id)}.tar.gz"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  const gzip = createGzip();
  gzip.on("error", () => {
    if (!res.destroyed) res.destroy();
  });
  const completion=finished(res,{cleanup:true});
  void completion.catch(()=>{gzip.destroy();});
  gzip.pipe(res);
  try {
    await writeTarArchive(gzip, archiveEntries, user.rootDir);
    gzip.end();
    await completion;
  } catch (err) {
    gzip.destroy(err);
    await completion.catch(()=>{});
    throw err;
  }
}

async function collectProjectArchiveEntries(project, config = null) {
  return collectScopedArchiveEntries(project.rootDir, "project", projectArchivePathType, config?.maxArchiveEntries, config?.maxArchiveBytes);
}

/** @param {string} relative @returns {"file" | "directory" | "content" | null} */
function projectArchivePathType(relative) {
  if (relative === "project.json") return "file";
  if (relative === "workspace") return "directory";
  if (relative.startsWith("workspace/")) return "content";
  if (relative === ".openscience") return "directory";
  if (/^\.openscience\/(?:runs|provenance|tasks|audit|usage)\.jsonl(?:\.[1-9]\d*)?$/.test(relative)
    || /^\.openscience\/runs\.\d{6}\.jsonl$/.test(relative)
    || relative === ".openscience/research-sessions.json"
    || relative === ".openscience/tasks-state.json") return "file";

  // Only session history belongs to the customer. The surrounding runtime home
  // holds credentials and image-managed profile/dependency symlinks; those
  // siblings must never be inspected, followed, or included in a customer export.
  const sessions = "runtime/container-runtime/dsh-home/sessions";
  if (relative === sessions || sessions.startsWith(`${relative}/`)) return "directory";
  if (relative.startsWith(`${sessions}/`)) return "content";
  return null;
}

async function collectUserArchiveEntries(user, projects = null, config = null) {
  const listedProjects = projects ?? [];
  const projectIds = new Set(listedProjects.map((project) => safeId(project.id, "project id")));
  const metadataData = Buffer.from(`${JSON.stringify({
    version: 1,
    exportedAt: new Date().toISOString(),
    user: { id: user.id, name: user.name },
    projects: listedProjects.map((project) => ({ id: project.id, name: project.name })),
    note: '忘记仅移除记忆，不删除对话；原始对话记录仍包含你说过的内容。',
    omitted: '记忆的临时工作区副本不在导出中，当前记忆见 memory。',
  }, null, 2)}\n`, "utf8");
  const metadata = {
    rel: "account.json",
    type: "file",
    data: metadataData,
    size: metadataData.length,
    mode: 0o600,
    mtime: new Date(),
  };
  const entries = await collectScopedArchiveEntries(user.rootDir, "account", (relative) => {
    if (relative === "projects") return "directory";
    const [container, projectId, ...parts] = relative.split("/");
    if (container !== "projects" || !projectIds.has(projectId)) return null;
    if (accountMemoryProjection(parts.join('/'))) return null;
    return parts.length === 0 ? "directory" : projectArchivePathType(parts.join("/"));
  }, config?.maxArchiveEntries, config?.maxArchiveBytes);
  assertArchiveEntryLimit(entries.length + 1, config?.maxArchiveEntries, "account");
  assertArchiveByteLimit(metadata.size + archiveEntryBytes(entries), config?.maxArchiveBytes, "account");
  return [
    metadata,
    ...entries,
  ];
}

function appendMemoryArchiveEntry(entries, memory, config = null) {
  if (memory == null) return entries;
  const data = Buffer.from(`${JSON.stringify({
    ...memory,
    exportedAt: new Date().toISOString(),
  }, null, 2)}\n`, "utf8");
  const entry = {
    rel: "memory/memory.json",
    type: "file",
    data,
    size: data.length,
    mode: 0o600,
    mtime: new Date(),
  };
  assertArchiveEntryLimit(entries.length + 1, config?.maxArchiveEntries, "account");
  assertArchiveByteLimit(archiveEntryBytes(entries) + entry.size, config?.maxArchiveBytes, "account");
  return [...entries, entry];
}

/** The manifest describes every other regular file in this exact archive plan. */
function addAccountArchiveManifest(entries, id, config) {
  const [account, ...rest] = entries;
  const files = rest.filter(entry => entry.type === "file").map(entry => ({ path: entry.rel, bytes: entry.size }));
  const data = Buffer.from(`${JSON.stringify({ ...JSON.parse(account.data.toString("utf8")), archive: { id, files } }, null, 2)}\n`);
  assertArchiveByteLimit(data.length + archiveEntryBytes(rest), config.maxArchiveBytes, "account");
  return [{ ...account, data, size: data.length }, ...rest];
}

/** One more file in an export archive, from bytes. */
function appendBinaryArchiveEntry(entries, rel, data, config = null) {
  const entry = { rel, type: "file", data, size: data.length, mode: 0o600, mtime: new Date() };
  assertArchiveEntryLimit(entries.length + 1, config?.maxArchiveEntries, "account");
  assertArchiveByteLimit(archiveEntryBytes(entries) + entry.size, config?.maxArchiveBytes, "account");
  return [...entries, entry];
}

function assertArchiveEntryLimit(count, limit, scope) {
  if (Number.isFinite(limit) && limit > 0 && count > limit) {
    throw new HttpError(413, "archive_too_large", `${scope} export exceeded ${Math.floor(limit)} entries.`);
  }
}

function assertArchiveByteLimit(bytes, limit, scope) {
  if (Number.isFinite(limit) && limit > 0 && bytes > limit) {
    throw new HttpError(413, "archive_too_large", `${scope} export exceeded ${Math.floor(limit)} bytes.`);
  }
}

function archiveEntryBytes(entries) {
  return entries.reduce((total, entry) => total + (Number.isSafeInteger(entry.size) ? entry.size : 0), 0);
}

/** @param {(relative: string) => "file" | "directory" | "content" | null} pathType */
async function collectScopedArchiveEntries(rootDir, scope, pathType, maxEntries = null, maxBytes = null) {
  const entries = [];
  let bytes = 0;

  async function walk(dir, rel = "") {
    const opened = await openScopedDirectoryNoFollow(rootDir, dir);
    try {
      if (rel) {
        const tarPath = rel.replace(/\\/g, "/");
        validateTarPath(`${tarPath}/`);
        assertArchiveEntryLimit(entries.length + 1, maxEntries, scope);
        entries.push({ full: dir, rel: tarPath, type: "directory", size: 0 });
      }
      const dirents = await fsp.readdir(opened.path, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of dirents) {
        const child = path.join(dir, entry.name);
        const childRel = rel ? `${rel}/${entry.name}` : entry.name;
        const allowedType = pathType(childRel);
        if (allowedType === null) continue;
        const stat = await fsp.lstat(path.join(opened.path, entry.name));
        if (stat.isSymbolicLink()) {
          throw new HttpError(403, "path_forbidden", `symbolic links are not allowed in ${scope} exports.`);
        }
        if (stat.isDirectory()) {
          if (allowedType === "file") {
            throw new HttpError(403, "path_forbidden", `${scope} export expected a regular file.`);
          }
          await walk(child, childRel);
          continue;
        }
        if (!stat.isFile() || allowedType === "directory") {
          throw new HttpError(403, "path_forbidden", `${scope} export supports only regular files and directories.`);
        }
        const tarPath = childRel.replace(/\\/g, "/");
        validateTarPath(tarPath);
        assertArchiveEntryLimit(entries.length + 1, maxEntries, scope);
        bytes += stat.size;
        assertArchiveByteLimit(bytes, maxBytes, scope);
        entries.push({ full: child, rel: tarPath, type: "file", size: stat.size });
      }
    } finally {
      await opened.handle.close();
    }
  }

  await walk(rootDir);
  return entries;
}

async function writeTarArchive(output, entries, rootDir) {
  for (const entry of entries) {
    if (entry.data != null) {
      const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data), "utf8");
      await writeTarChunk(output, tarHeader(entry.rel, {
        mode: entry.mode ?? 0o600,
        mtime: entry.mtime ?? new Date(),
        size: data.length,
        type: "file",
      }));
      await writeTarChunk(output, data);
      const padding = tarPadding(data.length);
      if (padding > 0) await writeTarChunk(output, Buffer.alloc(padding));
      continue;
    }

    if (entry.type === "directory") {
      const opened = await openScopedDirectoryNoFollow(rootDir, entry.full);
      try {
        const stat = opened.stat;
        await writeTarChunk(output, tarHeader(`${entry.rel}/`, {
          mode: stat.mode & 0o777,
          mtime: stat.mtime,
          size: 0,
          type: "directory",
        }));
      } finally {
        await opened.handle.close();
      }
      continue;
    }

    const opened = await openScopedFileNoFollow(rootDir, entry.full);
    const handle = opened.handle;
    try {
      const stat = opened.stat;
      if (!stat.isFile()) {
        throw new HttpError(403, "path_forbidden", "project export supports only regular files and directories.");
      }
      if (stat.size !== entry.size) {
        throw new HttpError(409, "archive_source_changed", "project export source changed while the archive was being created.");
      }
      await writeTarChunk(output, tarHeader(entry.rel, {
        mode: stat.mode & 0o777,
        mtime: stat.mtime,
        size: stat.size,
        type: "file",
      }));
      let written = 0;
      if (stat.size > 0) {
        for await (const chunk of handle.createReadStream({ start: 0, end: stat.size - 1, autoClose: false })) {
          written += chunk.length;
          await writeTarChunk(output, chunk);
        }
      }
      if (written !== stat.size) {
        throw new HttpError(409, "archive_source_changed", "project export source changed while the archive was being created.");
      }
      const padding = tarPadding(written);
      if (padding > 0) await writeTarChunk(output, Buffer.alloc(padding));
    } finally {
      await handle.close();
    }
  }
  await writeTarChunk(output, Buffer.alloc(1024));
}

async function writeTarChunk(output, chunk) {
  if (output.destroyed) throw new Error("archive stream closed");
  if (!output.write(chunk)) await once(output, "drain");
}

function tarPadding(size) {
  return (512 - (size % 512)) % 512;
}

function tarHeader(tarPath, { mode, mtime, size, type }) {
  if (!Number.isSafeInteger(size) || size < 0 || size > 0o77777777777) {
    throw new HttpError(413, "project_export_file_too_large", "Project export contains a file too large for the tar format.");
  }
  const header = Buffer.alloc(512);
  const { name, prefix } = splitTarPath(tarPath);
  writeTarString(header, 0, 100, name);
  writeTarOctal(header, 100, 8, mode || (type === "directory" ? 0o700 : 0o600));
  writeTarOctal(header, 108, 8, 0);
  writeTarOctal(header, 116, 8, 0);
  writeTarOctal(header, 124, 12, size);
  writeTarOctal(header, 136, 12, Math.floor(new Date(mtime).getTime() / 1000));
  header.fill(0x20, 148, 156);
  header[156] = type === "directory" ? "5".charCodeAt(0) : "0".charCodeAt(0);
  writeTarString(header, 257, 6, "ustar");
  writeTarString(header, 263, 2, "00");
  writeTarString(header, 265, 32, "open-science");
  writeTarString(header, 297, 32, "open-science");
  writeTarString(header, 345, 155, prefix);

  let checksum = 0;
  for (const byte of header) checksum += byte;
  const checksumText = checksum.toString(8).padStart(6, "0");
  writeTarString(header, 148, 6, checksumText);
  header[154] = 0;
  header[155] = 0x20;
  return header;
}

function writeTarString(header, offset, length, value) {
  const bytes = Buffer.from(String(value), "utf8");
  if (bytes.length > length) throw new HttpError(400, "project_export_path_too_long", "Project export contains a path too long for the tar format.");
  bytes.copy(header, offset);
}

function writeTarOctal(header, offset, length, value) {
  const text = Math.trunc(value).toString(8).padStart(length - 1, "0");
  writeTarString(header, offset, length - 1, text);
  header[offset + length - 1] = 0;
}

function validateTarPath(tarPath) {
  splitTarPath(tarPath);
}

function splitTarPath(tarPath) {
  const normalized = tarPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const base = normalized.replace(/\/+$/, "");
  if (!base || base.includes("\0")) {
    throw new HttpError(400, "invalid_path", "Project export path is invalid.");
  }
  const parts = base.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) {
    throw new HttpError(400, "invalid_path", "Project export path is invalid.");
  }
  if (Buffer.byteLength(normalized, "utf8") <= 100) return { name: normalized, prefix: "" };
  for (let i = 1; i < parts.length; i++) {
    const prefix = parts.slice(0, i).join("/");
    const name = `${parts.slice(i).join("/")}${normalized.endsWith("/") ? "/" : ""}`;
    if (Buffer.byteLength(prefix, "utf8") <= 155 && Buffer.byteLength(name, "utf8") <= 100) {
      return { name, prefix };
    }
  }
  throw new HttpError(400, "project_export_path_too_long", "Project export contains a path too long for the tar format.");
}

async function sendWorkspaceFile(req, res, ctx, rel, download, forcedRoot = null) {
  const url = new URL(req.url ?? "/", apiBaseFromRequest(req, ctx.config));
  const root = forcedRoot ?? normalizeRoot(url.searchParams.get("root"));
  const base = root === "base" ? ctx.project.baseDir : ctx.project.workspaceDir;
  const full = resolveScopedPath(base, rel);
  let opened;
  try {
    opened = await openScopedFileNoFollow(base, full).catch((err) => {
      if (err?.code === "ENOENT") throw new HttpError(404, "file_not_found", "File not found.");
      throw err;
    });
    const { stat } = opened;
    if (!stat.isFile()) throw new HttpError(400, "not_a_file", "path is not a file.");
    if (stat.size > ctx.config.maxFileBytes && !download) {
      throw new HttpError(413, "file_too_large", "file is too large to preview.");
    }
    const headers = {
      "Content-Type": mimeFor(full),
      "Content-Length": String(stat.size),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };
    if (download) {
      headers["Content-Disposition"] = attachmentDisposition(path.basename(full));
    } else {
      // A preview is shown in a frame of the shell, and only there: framed by
      // this origin and no other.
      headers["X-Frame-Options"] = "SAMEORIGIN";
      headers["Content-Security-Policy"] = previewContentSecurityPolicy(headers["Content-Type"]);
    }
    // The audit used to say "completed" here, before a single byte had moved,
    // and a read error further down answered with a bare res.destroy(). The
    // reader got a truncated report while the ledger and the audit both
    // recorded a successful delivery. Settle the audit on what actually left.
    const action = download ? "file.download" : "file.preview";
    let settled = false;
    let delivered = 0;
    const settle = (status, error = null) => {
      if (settled) return;
      settled = true;
      void audit(ctx, action, status, { target: rel, bytes: delivered, error });
    };
    res.writeHead(200, headers);
    if (stat.size === 0) {
      await opened.handle.close();
      opened = null;
      res.end();
      settle("completed");
      return;
    }
    const stream = opened.handle.createReadStream({ start: 0, end: stat.size - 1, autoClose: true });
    opened = null;
    stream.on("data", (chunk) => {
      delivered += chunk.length;
    });
    stream.on("error", (error) => {
      settle("failed", /** @type {NodeJS.ErrnoException} */ (error)?.code ?? "stream_error");
      res.destroy();
    });
    res.once("finish", () => {
      settle(delivered === stat.size ? "completed" : "failed", delivered === stat.size ? null : "short_read");
    });
    res.once("close", () => {
      settle("failed", "delivery_incomplete");
    });
    stream.pipe(res);
  } finally {
    await opened?.handle.close();
  }
}

/**
 * The policy a previewed file is served under.
 *
 * Everything but a PDF is sandboxed with no scripts, no requests and no
 * plugins: an uploaded or generated page renders as inert markup. A PDF
 * cannot be: the browser draws it with its own viewer, a plugin, and a
 * sandboxed document or one whose policy refuses plugins (`object-src`,
 * falling back to `default-src`) shows an empty frame instead — which is what
 * every PDF preview did until 2026-09-24. Its bytes are served as
 * `application/pdf` with `nosniff`, so it is never read as a page, and its
 * viewer runs outside this origin's documents.
 * @param {string} contentType
 */
function previewContentSecurityPolicy(contentType) {
  if (/^application\/pdf\b/i.test(String(contentType))) return "frame-ancestors 'self'";
  return [
    "sandbox",
    "default-src 'none'",
    "script-src 'none'",
    "connect-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "style-src 'unsafe-inline'",
    "frame-ancestors 'self'",
  ].join("; ");
}

function safeDownloadFilename(name) {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the intent
  const cleaned = name.replace(/[\x00-\x1f\x7f"\\]/g, "_").trim();
  return cleaned || "download";
}

/**
 * Where a deployment's central audit trail takes the events `audit()` writes to
 * a project's ledger, keyed by the config object of the app that set it so two
 * apps in one process (the test suites) never write into each other's trail.
 * @type {WeakMap<object, (event: Record<string, any>) => Promise<unknown>>}
 */
const centralAuditSinks = new WeakMap();

/** @param {string} status */
function centralAuditOutcome(status) {
  if (/^(ok|completed|success|succeeded|started|allowed)$/i.test(status)) return "success";
  if (/^(denied|forbidden|refused|rejected|unauthorized)$/i.test(status)) return "denied";
  return "failed";
}

/** @param {string} action */
function centralAuditAction(action) {
  const segments = String(action).toLowerCase().split(".")
    .map((segment) => segment.replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 40))
    .filter(Boolean);
  if (segments.length < 2) segments.unshift("project");
  if (segments.length === 1) segments.push("event");
  const [first, ...rest] = segments.slice(0, 5);
  return [first.replace(/_/g, "-"), ...rest].join(".").slice(0, 96);
}

async function audit(ctx, action, status, details = {}) {
  const record = {
    createdAt: new Date().toISOString(),
    userId: ctx.user.id,
    projectId: ctx.project.id,
    action,
    command: details.command ?? (action.startsWith("command.") ? action.slice("command.".length) : null),
    status,
    target: details.target ?? null,
    bytes: details.bytes ?? null,
    runtimeAction: details.runtimeAction ?? null,
    runtimeKind: details.runtimeKind ?? null,
    runtimeSandboxMode: details.runtimeSandboxMode ?? null,
    runtimeRunning: typeof details.runtimeRunning === "boolean" ? details.runtimeRunning : null,
    runtimeStale: typeof details.runtimeStale === "boolean" ? details.runtimeStale : null,
    error: details.error ?? null,
  };
  const file = path.join(ctx.project.metaDir, "audit.jsonl");
  await trackLedgerWrite(
    appendJsonLineNoFollow(ctx.project.rootDir, file, record, { maxBytes: ctx.config.maxLogFileBytes })
      .catch((error) => recordLedgerWriteFailure("audit", error)),
  );
  const sink = centralAuditSinks.get(ctx.config);
  if (sink) {
    await trackLedgerWrite(Promise.resolve().then(() => sink({
      id: randomUUID(),
      occurredAt: record.createdAt,
      action: centralAuditAction(action),
      outcome: centralAuditOutcome(String(status)),
      actorKind: "user",
      userId: ctx.user.id,
      resourceType: "project",
      resourceId: String(ctx.project.id).slice(0, 200),
      detail: { status: String(status).slice(0, 40), command: record.command, target: typeof record.target === "string" ? record.target.slice(0, 200) : null, error: typeof record.error === "string" ? record.error.slice(0, 200) : null },
    })).catch((error) => recordLedgerWriteFailure("central_audit", error)));
  }
}

async function auditRuntimeLifecycle(ctx, command, status, err = null) {
  const runtimeAction = runtimeLifecycleCommands.get(command);
  if (!runtimeAction) return;
  let runtime = null;
  try {
    runtime = await ctx.runtimeManager.status(ctx.project);
  } catch {
    runtime = null;
  }
  await audit(ctx, `runtime.${runtimeAction}`, status, {
    command,
    target: "runtime",
    runtimeAction,
    runtimeKind: runtime?.kind ?? null,
    runtimeSandboxMode: runtime?.sandboxMode ?? null,
    runtimeRunning: runtime?.running,
    runtimeStale: runtime?.stale,
    error: err ? (err instanceof HttpError ? err.code : "runtime_error") : null,
  });
}

// The three ledgers below each swallowed their own write failure. A full disk,
// a lost EACCES, a rotation that did not complete — the request succeeded, and
// the one failure the audit chain cannot record is its own. Count them and put
// the count where an operator already looks.
const ledgerWriteFailures = { audit: 0, security: 0, errors: 0, central_audit: 0 };
// A ledger append can outlive the request it describes -- a download is
// audited on what actually left, which is known only after the response ends.
// Shutdown must wait for those, or the last thing that happened is the one
// thing never recorded.
const pendingLedgerWrites = new Set();

function trackLedgerWrite(promise) {
  pendingLedgerWrites.add(promise);
  return promise.finally(() => pendingLedgerWrites.delete(promise));
}

async function flushLedgerWrites() {
  while (pendingLedgerWrites.size) {
    await Promise.allSettled([...pendingLedgerWrites]);
  }
}

function recordLedgerWriteFailure(ledger, error) {
  ledgerWriteFailures[ledger] += 1;
  const count = ledgerWriteFailures[ledger];
  // Loud once, then sparse: a failing disk would otherwise write the storm it
  // is failing to write.
  if (count === 1 || count % 100 === 0) {
    process.stderr.write(`${ledger}.jsonl write failed (${count} so far): ${error?.code ?? error?.message ?? "unknown"}\n`);
  }
}

export function ledgerWriteFailureCounts() {
  return { ...ledgerWriteFailures };
}

/**
 * One line in the security ledger.
 *
 * The record shape is fixed on purpose — this is an audit log, not a debug
 * stream — but it was fixed at six fields while call sites passed run ids,
 * project ids, counters and error text, all of which were silently dropped.
 * Every caller looked like it was recording context and none of it was written,
 * which is how `memory_upstream_error` stayed unattributable across six
 * different requests: the answer had been passed in and thrown away.
 *
 * `detail` is the one addition: bounded, and it must never carry a credential —
 * callers put the failing method, path and upstream status there, not headers.
 */
async function securityAudit(config, action, status, details = {}) {
  const detail = String(details.detail ?? "").slice(0, 300);
  const record = {
    createdAt: new Date().toISOString(),
    action,
    status,
    username: details.username ?? null,
    userId: details.userId ?? null,
    code: details.code ?? null,
    ...(action.startsWith("auth.sessions.") && Number.isSafeInteger(details.revoked) && details.revoked >= 0
      ? { revoked: details.revoked, current: details.current === true } : {}),
    ...(details.keyId ? { keyId: safeLogId(details.keyId) } : {}),
    ...(details.subjectAccountId ? { subjectAccountId: safeLogId(details.subjectAccountId) } : {}),
    ...(action === "agent-memory.request" ? { operation: details.operation } : {}),
    ...(detail ? { detail } : {}),
  };
  const file = path.join(config.dataDir, ".openscience", "security.jsonl");
  await trackLedgerWrite(
    appendJsonLineNoFollow(config.dataDir, file, record, { maxBytes: config.maxLogFileBytes })
      .catch((error) => recordLedgerWriteFailure("security", error)),
  );
}

function safeLogId(value) {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value) ? value : null;
}

export function safeModelUpstreamFailure(failure) {
  const status = failure?.upstreamStatus;
  if (!Number.isInteger(status) || status < 400 || status > 599) return null;
  const id = failure?.providerRequestId;
  return { status, ...(typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? { requestId: id } : {}) };
}

export function safeModelActivity(failure) {
  const projectId = safeLogId(failure?.verifiedProjectId);
  const run = failure?.verifiedRunId;
  const runId = typeof run === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(run) ? run : null;
  const value = failure?.progress;
  const valid = value && ['heartbeats', 'text', 'reasoning', 'tools'].every(key => Number.isSafeInteger(value[key]) && value[key] >= 0)
    && ['firstMs', 'lastMs'].every(key => value[key] === null || Number.isSafeInteger(value[key]) && value[key] >= 0)
    && ((value.firstMs === null && value.lastMs === null) || (Number.isSafeInteger(value.firstMs) && Number.isSafeInteger(value.lastMs) && value.firstMs <= value.lastMs))
    && (value.finishReason === null || ['stop', 'length', 'tool_calls', 'content_filter', 'insufficient_system_resource', 'end_turn', 'max_tokens', 'tool_use', 'stop_sequence'].includes(value.finishReason));
  if (!projectId && !runId && !valid) return null;
  return { ...(projectId ? { projectId } : {}), ...(runId ? { runId } : {}), ...(valid ? { progress: Object.fromEntries(['heartbeats', 'text', 'reasoning', 'tools', 'firstMs', 'lastMs', 'finishReason'].map(key => [key, value[key]])) } : {}) };
}

async function appendErrorRecord(config, req, pathname, { status, code, requestId = null, truncated = false, upstream = null, modelUpstream = null, modelActivity = null, cause = null }) {
  const projectHeader = req.headers["x-open-science-project"];
  const projectId = pathname.startsWith('/internal/model/') ? modelActivity?.projectId ?? null
    : safeLogId(Array.isArray(projectHeader) ? projectHeader[0] : projectHeader);
  const record = {
    createdAt: new Date().toISOString(),
    requestId,
    method: req.method ?? null,
    route: routePattern(pathname),
    status,
    code,
    projectId,
    // A stream that was cut after its 200 is the one failure a caller cannot
    // tell from success, so it is recorded as a property of the record rather
    // than left to be inferred from the status.
    ...(truncated ? { truncated: true } : {}),
    // Which outside service refused, for a gateway failure that was one: its
    // host and HTTP status, checked here because a ledger line is forever.
    ...(upstream && typeof upstream.host === "string" && /^[a-z0-9.-]{1,253}$/i.test(upstream.host)
      && Number.isSafeInteger(upstream.status)
      ? { upstream: { host: upstream.host.toLowerCase(), status: upstream.status } } : {}),
    ...(modelUpstream ? { modelUpstream } : {}),
    ...(modelActivity ? { modelActivity } : {}),
    // An error code or a fixed search-topics stage, never a message.
    ...(cause ? { cause } : {}),
  };
  const file = path.join(config.dataDir, ".openscience", "errors.jsonl");
  await trackLedgerWrite(
    appendJsonLineNoFollow(config.dataDir, file, record, { maxBytes: config.maxLogFileBytes })
      .catch((error) => recordLedgerWriteFailure("errors", error)),
  );
}

/**
 * The code underneath a failure that is not one of ours — a file system code
 * (ENOTEMPTY), a PostgreSQL state (40P01), an error's class name — and never
 * its message, which can carry a path, a value or a key. Until 2026-10-08 a 500
 * recorded only `internal_error`: a project deletion and two account deletions
 * failed that way and left nothing to tell why.
 * @param {unknown} err
 */
export function errorCause(err) {
  const value = /** @type {any} */ (err);
  for (const candidate of [value?.code, value?.cause?.code, value?.name]) {
    if (typeof candidate === "string" && /^[A-Za-z0-9_]{1,48}$/.test(candidate)) return candidate;
  }
  return "unknown";
}

async function errorAudit(config, req, pathname, err, details = {}) {
  if (!pathname.startsWith("/api/")) return;
  const classified = err instanceof HttpError;
  const cause = classified ? null : errorCause(err);
  // The process log too, so `docker logs` says it at the time it happened.
  if (cause) process.stderr.write(`request failed: ${req.method ?? "?"} ${routePattern(pathname)} ${cause}${details.requestId ? ` ${details.requestId}` : ""}\n`);
  await appendErrorRecord(config, req, pathname, {
    status: classified ? err.status : 500,
    code: classified ? err.code : "internal_error",
    requestId: details.requestId ?? null,
    cause: err instanceof SearchTopicsUnavailable ? err.stage : cause,
  });
}

async function metricsSnapshot(ctx, taskManager) {
  const projectStorage = await projectStorageSnapshot(ctx);
  const maxProjectBytes = Number.isFinite(ctx.project.maxBytes) && ctx.project.maxBytes > 0
    ? ctx.project.maxBytes
    : ctx.config.maxProjectBytes;
  const memory = process.memoryUsage();
  const cpu = process.resourceUsage();
  return {
    createdAt: new Date().toISOString(),
    server: {
      pid: process.pid,
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rssBytes: memory.rss,
        heapUsedBytes: memory.heapUsed,
        heapTotalBytes: memory.heapTotal,
        externalBytes: memory.external,
      },
      cpu: {
        userMicros: cpu.userCPUTime,
        systemMicros: cpu.systemCPUTime,
      },
      loadAverage: typeof os.loadavg === "function" ? os.loadavg() : [],
    },
    project: {
      id: ctx.project.id,
      name: ctx.project.name,
      storage: {
        usedBytes: projectStorage.usedBytes,
        maxBytes: Number.isFinite(maxProjectBytes) && maxProjectBytes > 0 ? maxProjectBytes : null,
        scanLimited: projectStorage.scanLimited,
        error: projectStorage.error,
      },
    },
    tasks: await taskManager.stats(ctx),
    runtime: await ctx.runtimeManager.status(ctx.project),
  };
}

async function projectStorageSnapshot(ctx) {
  try {
    return {
      usedBytes: await directorySize(ctx.project.baseDir, { maxEntries: ctx.config.maxProjectUsageScanEntries }),
      scanLimited: false,
      error: null,
    };
  } catch (err) {
    if (err instanceof HttpError && err.code === "project_scan_too_large") {
      return { usedBytes: null, scanLimited: true, error: err.code };
    }
    throw err;
  }
}

function headerString(req, name) {
  const value = req.headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

function operatorTokenFromRequest(req) {
  const authorization = headerString(req, "authorization");
  if (typeof authorization === "string") {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  const header = headerString(req, "x-open-science-operator-token");
  return typeof header === "string" ? header.trim() : "";
}

function tokenDigest(value) {
  return createHash("sha256").update(String(value)).digest();
}

function tokenMatches(expected, actual) {
  if (!expected || !actual) return false;
  return timingSafeEqual(tokenDigest(expected), tokenDigest(actual));
}

function assertOperatorMetricsAccess(req, config) {
  if (!config.operatorMetricsToken) {
    throw new HttpError(404, "not_found", "Route not found.");
  }
  if (!tokenMatches(config.operatorMetricsToken, operatorTokenFromRequest(req))) {
    throw new HttpError(401, "operator_metrics_unauthorized", "Operator metrics token is required.");
  }
}

function assertMaintenanceAccess(req, config) {
  assertOperatorMetricsAccess(req, config);
  const direct = normalizeClientAddress(req.socket?.remoteAddress);
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(direct)) {
    throw new HttpError(403, "maintenance_operator_forbidden", "Maintenance control is available only on loopback.");
  }
}

function prometheusLabelValue(value) {
  return String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/"/g, "\\\"");
}

function metricLine(name, value, labels = {}) {
  const numeric = Number.isFinite(value) ? value : 0;
  const labelEntries = Object.entries(labels).filter(([, labelValue]) => labelValue != null);
  const labelText = labelEntries.length
    ? `{${labelEntries.map(([key, labelValue]) => `${key}="${prometheusLabelValue(labelValue)}"`).join(",")}}`
    : "";
  return `${name}${labelText} ${numeric}`;
}

function addMetric(lines, name, help, type, samples) {
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} ${type}`);
  if (Array.isArray(samples)) {
    for (const sample of samples) lines.push(metricLine(name, sample.value, sample.labels));
  } else {
    lines.push(metricLine(name, samples.value, samples.labels));
  }
}

function addHistogramMetric(lines, name, help, series) {
  lines.push(`# HELP ${name} ${help}`);
  lines.push(`# TYPE ${name} histogram`);
  for (const item of series) {
    for (let index = 0; index < httpDurationBuckets.length; index++) {
      lines.push(metricLine(`${name}_bucket`, item.buckets[index], {
        ...item.labels,
        le: String(httpDurationBuckets[index]),
      }));
    }
    lines.push(metricLine(`${name}_bucket`, item.count, { ...item.labels, le: "+Inf" }));
    lines.push(metricLine(`${name}_sum`, item.sum, item.labels));
    lines.push(metricLine(`${name}_count`, item.count, item.labels));
  }
}

async function operatorMetricsText({ webVitals = null, judgeService = null, recallDecision = null, openViking = null, config, store, taskManager, runtimeManager, memorySettings, memoryIndexWorker, usageLedger, notificationService, documentParser, openList, productDatabase, operationalMetrics, activeCommands, memoryIndexProvider = null, runMetrics = null, imMetrics = null, webReader = null, deepseekTools = null, sourceUpdates = null, sourceChanges = null, frontier = null, review = null, geo = null, vcr = null, credits = null, learning = null, alertReceiver = null, availability = null, eventPump = null, evolutionSignals = null, evolutionRetention = null, evidenceBudget = null, entityVocabulary = null, evidencePublish = null, evidenceUpkeep = null, evidenceFeed = null, evidencePublic = null, predictionRegistry = null, evidenceFlywheel = null, evidenceOutcomes = null, officialPromotion = null, capsuleService = null, officialPacks = null, researchDb = null, runLifecycle = null }) {
  const readiness = await readinessStatus(config, store, runtimeManager, memorySettings, memoryIndexWorker, usageLedger, notificationService, documentParser, openList, productDatabase, memoryIndexProvider, frontier, review, geo, vcr, credits, judgeService, capsuleService, openViking, researchDb);
  const memory = process.memoryUsage();
  const cpu = process.resourceUsage();
  const loadAverage = typeof os.loadavg === "function" ? os.loadavg() : [];
  const taskStats = taskManager.statsAll();
  const runtimeStats = runtimeManager.statsAll();
  const httpStats = operationalMetrics.snapshot();
  const lines = [];

  if (webVitals) lines.push(...webVitals.metrics());
  addMetric(lines, "open_science_up", "EviMed Web API process liveness.", "gauge", { value: 1 });
  addMetric(lines, "open_science_ready", "EviMed Web API readiness status.", "gauge", {
    value: readiness.ok ? 1 : 0,
  });
  addMetric(
    lines,
    "open_science_readiness_check",
    "Readiness sub-check status by check name and result code.",
    "gauge",
    Object.entries(readiness.checks).map(([check, result]) => ({
      value: result.ok ? 1 : 0,
      labels: { check, code: result.ok ? "ok" : result.code ?? "check_failed" },
    })),
  );
  // The index answers its own health endpoint from its own process, so "up"
  // says nothing about whether it can embed. A wrong model id, a revoked key or
  // a vector of the wrong width fails every write while `/health` keeps saying
  // ok: readiness stays green, the deployment pays for an index and gets term
  // matching, and the only trace is a field of the readiness body that nothing
  // scrapes. These two scrape it. The alternative on offer was
  // `MEMORY_INDEX_STRICT`, which turns a ranking outage into a product outage.
  const memoryIndex = readiness.checks.memoryIndex ?? {};
  addMetric(lines, "open_science_memory_index_writing",
    "Whether the recall index accepted the work last given to it (0 when the index worker's last job failed).",
    "gauge", {
      value: memoryIndex.worker?.lastError ? 0 : 1,
      labels: { provider: String(memoryIndex.provider ?? "builtin"), code: String(memoryIndex.worker?.lastError ?? "ok") },
    });
  // What deletions still owe the index (`memoryIndexWithdrawals.mjs`): a project, a
  // reset or an account erased while the index was slow. Recall never reads them (every
  // hit is re-read from PostgreSQL), so this is how long deleted data's copies outlive it.
  const withdrawals = await memoryIndexWorker?.withdrawals?.pending?.().catch(() => null);
  if (withdrawals) {
    addMetric(lines, "open_science_memory_index_withdrawals_pending",
      "Deleted subtrees the recall index has not yet been told to forget; each is asked again by the index worker until it answers.",
      "gauge", { value: withdrawals.pending });
    addMetric(lines, "open_science_memory_index_withdrawals_oldest_seconds",
      "How long the oldest owed withdrawal has waited.", "gauge", { value: Math.round(withdrawals.oldestSeconds) });
    addMetric(lines, "open_science_memory_index_withdrawals_stalled",
      "Owed withdrawals that reached their attempt cap and are no longer tried: deleted memory still in the index.", "gauge", { value: withdrawals.stalled ?? 0 });
    addMetric(lines, "open_science_memory_index_withdrawals_most_attempts",
      "The most times one owed withdrawal has been tried and refused.", "gauge", { value: withdrawals.mostAttempts });
  }
  addMetric(lines, "open_science_memory_recall_degraded",
    "Whether the capsule's recall last had to fall back to the lexical search because the index could not answer (arm=\"capsule\").",
    "gauge", memoryIndex.provider === "openviking"
      // Only where the capsule half has an index to lose: the index provider is the one in use.
      ? [{ value: memoryIndex.capsuleRecall?.lastError ? 1 : 0, labels: { arm: "capsule", code: String(memoryIndex.capsuleRecall?.lastError ?? "none") } }]
      : []);
  // OpenList degraded is a green check (nothing mounted is the operator's
  // provisioning, not an outage), so the readiness gauge reads `ok` for it and
  // this is where the state is scraped. The counter is what the probe cache
  // bounds: probes that actually reached OpenList, by outcome.
  const openListCheck = readiness.checks.openList ?? {};
  if (openListCheck.storage) {
    addMetric(lines, "open_science_openlist_storage_mounted",
      "Whether OpenList's tenant root holds a storage to import from (0 while the check reports openlist_storage_missing).",
      "gauge", { value: openListCheck.storage === "mounted" ? 1 : 0 });
  }
  // The document reader's outage is a green check that reads from the local fallback, so it is scraped here: one gauge
  // for whether DeepSeek's OCR is usable and why not, one counter for what each parse came to (the OCR, the file read
  // first, the local reading that stood in for the OCR, or a failure by code), and the OCR's own requests and slots.
  const parserCheck = /** @type {any} */ (readiness.checks.documentParser ?? {});
  if (parserCheck.state) {
    addMetric(lines, "open_science_document_parser_usable",
      "Whether DeepSeek's OCR can read documents for this deployment (1), or why not (0, with the warning code); a PDF is read from its text layer and an Office file from the file itself while it is 0.",
      "gauge", { value: parserCheck.state === "ready" ? 1 : 0, labels: { reader: String(parserCheck.reader ?? ""), code: String(parserCheck.warning ?? "none") } });
  }
  if (documentParser?.counters?.().length) {
    addMetric(lines, "open_science_document_parser_parses_total",
      "Parses by outcome: ocr / ocr_empty (DeepSeek's OCR, by purpose), local (the file read first), local_empty (read first, no text: recognised next), local_fallback (read from the original bytes when the OCR could not, by its failure code), local_failed, engine, failed.",
      "counter", documentParser.counters().map((/** @type {any} */ row) => ({ value: row.value, labels: { outcome: row.outcome, code: row.code } })));
  }
  for (const family of deepseekOcrMetricFamilies(documentParser?.ocr?.stats())) addMetric(lines, family.name, family.help, family.type, family.series);
  const metadataOutcomes = documentParser?.metadata?.stats?.().outcomes;
  if (metadataOutcomes) {
    addMetric(lines, "open_science_document_metadata_requests_total",
      "Bibliographic labels written for a read document by one deepseek-flash call: written, empty (nothing the text states), failed (the document kept without one).",
      "counter", Object.entries(metadataOutcomes).map(([outcome, value]) => ({ value: Number(value), labels: { outcome } })));
  }
  if (openList?.probeCounts?.size) {
    addMetric(lines, "open_science_openlist_storage_probes_total",
      "Authenticated OpenList tenant-root listings made by the storage probe, by outcome (mounted, missing or an error code).",
      "counter", [...openList.probeCounts].map(([outcome, value]) => ({ value, labels: { outcome } })));
  }
  // The reranker fails open, so its outages cost nothing visible: the vector
  // order stands. Counted per call so a deployment can tell "reranking" from
  // "configured and never once succeeding" (audit 2026-09-26, M-14). Codes are
  // the closed set `MemoryRerank` fails with, so the series cannot grow.
  const rerankCounts = typeof memoryIndexProvider?.rerank?.counts === "function" ? memoryIndexProvider.rerank.counts() : null;
  if (rerankCounts) {
    addMetric(lines, "open_science_memory_rerank_total",
      "Recall rerank calls since process start, by outcome: succeeded reordered the candidates, failed kept the order they arrived in.",
      "counter", [
        { value: rerankCounts.succeeded, labels: { outcome: "succeeded", code: "none" } },
        ...Object.entries(rerankCounts.failed).map(([code, value]) => ({ value, labels: { outcome: "failed", code } })),
      ]);
  }
  if (recallDecision?.counts) {
    addMetric(lines, "open_science_memory_recall_decisions_total",
      "Memory searches J24 did not settle that DeepSeek Flash decided, since process start: decided named the related memories, failed decided nothing and the search left out nothing.",
      "counter", [
        { value: recallDecision.counts.decided, labels: { outcome: "decided" } },
        { value: recallDecision.counts.failed, labels: { outcome: "failed" } },
      ]);
  }
  addMetric(lines, "open_science_process_uptime_seconds", "EviMed Web API process uptime.", "gauge", {
    value: process.uptime(),
  });
  addMetric(
    lines,
    "open_science_process_memory_bytes",
    "EviMed Web API process memory usage by kind.",
    "gauge",
    [
      { value: memory.rss, labels: { kind: "rss" } },
      { value: memory.heapUsed, labels: { kind: "heap_used" } },
      { value: memory.heapTotal, labels: { kind: "heap_total" } },
      { value: memory.external, labels: { kind: "external" } },
    ],
  );
  addMetric(
    lines,
    "open_science_process_cpu_seconds_total",
    "EviMed Web API process CPU time by kind.",
    "counter",
    [
      { value: cpu.userCPUTime / 1_000_000, labels: { kind: "user" } },
      { value: cpu.systemCPUTime / 1_000_000, labels: { kind: "system" } },
    ],
  );
  addMetric(
    lines,
    "open_science_system_load_average",
    "Host load average visible to the Web API process.",
    "gauge",
    [
      { value: loadAverage[0] ?? 0, labels: { window: "1m" } },
      { value: loadAverage[1] ?? 0, labels: { window: "5m" } },
      { value: loadAverage[2] ?? 0, labels: { window: "15m" } },
    ],
  );
  addMetric(lines, "open_science_http_active_requests", "HTTP requests currently handled by this API process.", "gauge", {
    value: httpStats.activeRequests,
  });
  addMetric(
    lines,
    "open_science_http_requests_total",
    "Completed HTTP requests by normalized route, method, and status.",
    "counter",
    httpStats.requests,
  );
  addMetric(
    lines,
    "open_science_http_errors_total",
    "API errors by normalized route and stable error code.",
    "counter",
    httpStats.errors,
  );
  addHistogramMetric(
    lines,
    "open_science_http_request_duration_seconds",
    "HTTP request duration by normalized route and method.",
    httpStats.durations,
  );
  addMetric(
    lines,
    "open_science_ledger_write_failures_total",
    "Appends the audit, security, and error ledgers could not write. Nonzero means this process is no longer producing the record an operator would read to find out what went wrong.",
    "counter",
    Object.entries(ledgerWriteFailureCounts()).map(([ledger, value]) => ({ labels: { ledger }, value })),
  );
  addMetric(lines, "open_science_command_active", "Synchronous command requests currently running.", "gauge", {
    value: activeCommands,
  });
  // Web reading's outcomes and limits (webRead.mjs).
  for (const family of webReadMetricFamilies(webReader?.stats())) addMetric(lines, family.name, family.help, family.type, family.series);
  // DeepSeek's Search and Fetch: how each request ended, and the account's rate biting (deepseekTools.mjs).
  for (const family of deepseekToolMetricFamilies(deepseekTools?.stats())) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of alertReceiver?.metricFamilies() ?? []) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of sourceUpdateMetricFamilies(sourceUpdates?.stats())) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of sourceChangeMetricFamilies(sourceChanges?.stats())) addMetric(lines, family.name, family.help, family.type, family.series);
  addMetric(lines, "open_science_task_total", "Known task records in the current process.", "gauge", {
    value: taskStats.total,
  });
  addMetric(
    lines,
    "open_science_task_status_total",
    "Known task records by status in the current process.",
    "gauge",
    Object.entries(taskStats.byStatus).map(([status, value]) => ({ value, labels: { status } })),
  );
  addMetric(lines, "open_science_task_active", "Task runner active task count.", "gauge", {
    value: taskStats.active,
  });
  addMetric(lines, "open_science_task_queued", "Task runner queued task count.", "gauge", {
    value: taskStats.queued,
  });
  addMetric(
    lines,
    "open_science_task_concurrency_limit",
    "Configured task concurrency limits.",
    "gauge",
    [
      { value: taskStats.concurrency.maxGlobal, labels: { scope: "global" } },
      { value: taskStats.concurrency.maxPerProject, labels: { scope: "project" } },
    ],
  );
  addMetric(
    lines,
    "open_science_task_queue_limit",
    "Configured queued task limits. Zero means disabled.",
    "gauge",
    [
      { value: taskStats.queueLimits.maxGlobal ?? 0, labels: { scope: "global" } },
      { value: taskStats.queueLimits.maxPerProject ?? 0, labels: { scope: "project" } },
    ],
  );
  addMetric(lines, "open_science_runtime_running", "Runtime instances attached to the current Web API process.", "gauge", {
    value: runtimeStats.running,
  });
  addMetric(
    lines,
    "open_science_workload_token_refusals_total",
    "Workload tokens the control plane refused, by what the check was doing: the token itself, the runtime it names, whether it was the token the file holds now (superseded by a rewrite while in flight), or reading that file.",
    "counter",
    Object.entries(runtimeStats.workloadTokenRefusals ?? {}).map(([reason, value]) => ({ value: Number(value) || 0, labels: { reason } })),
  );
  addMetric(
    lines,
    "open_science_runtime_kernel_admission_retries_total",
    "Runtime requests the kernel refused at admission (HTTP 401) and that were sent again, by how it ended: recovered (a retry was admitted, the kernel's Connection was being rebuilt) or persisted (still 401: a credential the kernel does not take).",
    "counter",
    Object.entries(runtimeStats.kernelAdmissionRetries ?? {}).map(([outcome, value]) => ({ value: Number(value) || 0, labels: { outcome } })),
  );
  addMetric(
    lines,
    "open_science_attendance_receipt_write_failures_total",
    "Signed attendance receipts that could not be written (or mirrored to a remote runtime) before a prompt was forwarded, by where the prompt came from. The prompt is forwarded anyway; its turn reads as unattended unless its native route proves a person.",
    "counter",
    Object.entries(runtimeStats.attendanceReceiptWriteFailures ?? {}).map(([origin, value]) => ({ value: Number(value) || 0, labels: { origin } })),
  );
  addMetric(
    lines,
    "open_science_model_gateway_files_refused_total",
    "Provider-side image uploads the kernel's adapter tried and the model gateway refused by design (images travel inline); not a gateway failure.",
    "counter",
    { value: modelGatewayFilesRefusals() },
  );
  // OpenViking as an engine: its own model calls through the gateway (admitted, or refused by the module's day), the
  // day's budget and what is committed against it, and whether each fact the features built on it need is true.
  const modelPath = readiness.checks.memoryIndex?.modelPath ?? null;
  if (modelPath) {
    addMetric(
      lines,
      "open_science_openviking_model_requests_total",
      "Model calls the OpenViking service made through the model gateway since this process started, by purpose and by whether the module's daily budget admitted them.",
      "counter",
      ["memory-extraction", "knowledge"].flatMap((purpose) => [
        { value: Number(modelPath.admitted?.[purpose] ?? 0), labels: { purpose, outcome: "admitted" } },
        { value: Number(modelPath.refused?.[purpose] ?? 0), labels: { purpose, outcome: "budget_refused" } },
      ]),
    );
    addMetric(
      lines,
      "open_science_openviking_model_budget_cny",
      "The OpenViking service's own model money per rolling 24 hours (0 = no cap), for each purpose on its own, and what each has committed; committed is absent when the ledger could not be read.",
      "gauge",
      [
        { value: Number(modelPath.budgetCny ?? 0), labels: { kind: "budget" } },
        ...Object.entries(modelPath.spentCny ?? {}).filter(([, value]) => value != null)
          .map(([purpose, value]) => ({ value: Number(value), labels: { kind: "committed", purpose } })),
      ],
    );
  }
  // The engine volume's last verified copy (`openVikingBackupReadiness.mjs`): the notice readiness gives, as numbers an
  // alert can read. The age is absent when no copy is known.
  const engineBackup = /** @type {any} */ (readiness.checks.backup)?.openviking ?? null;
  if (engineBackup) {
    addMetric(
      lines,
      "open_science_openviking_backup_healthy",
      "Whether the OpenViking engine volume's last capture was verified and is within its maximum age (1) or not (0), with the code that says why.",
      "gauge",
      { value: engineBackup.healthy ? 1 : 0, labels: { code: String(engineBackup.code ?? "ok") } },
    );
    if (Number.isFinite(engineBackup.ageSeconds)) {
      addMetric(lines, "open_science_openviking_backup_age_seconds", "Seconds since the OpenViking engine volume's last verified capture.", "gauge",
        { value: Number(engineBackup.ageSeconds) });
    }
  }
  const engineFacts = readiness.checks.memoryIndex?.engine?.facts ?? null;
  if (engineFacts) {
    addMetric(
      lines,
      "open_science_openviking_engine_fact",
      "Whether each fact of the OpenViking engine that native memory and knowledge compile depend on is true (1) or not (0), with the code that says why.",
      "gauge",
      Object.entries(engineFacts).map(([fact, state]) => ({
        value: /** @type {any} */ (state)?.ok ? 1 : 0, labels: { fact, code: String(/** @type {any} */ (state)?.code ?? "ok") },
      })),
    );
  }
  // The knowledge module built on the engine: documents pushed as the files a compile reads, compile rounds and what
  // their mirror did, and where the module is stopped. Counters since this process started (`knowledgeStatus`).
  for (const family of await knowledgeQueueMetricFamilies(productDatabase)) addMetric(lines, family.name, family.help, family.type, family.series);
  const knowledge = readiness.checks.memoryIndex?.knowledge ?? null;
  if (knowledge?.sources) {
    addMetric(lines, "open_science_knowledge_source_sync_total",
      "Documents made to agree between PostgreSQL and the OpenViking engine since this process started, by what was done.", "counter",
      ["pushed", "removed", "unchanged", "failed", "reconciled"].map((outcome) => ({ value: Number(knowledge.sources[outcome] ?? 0), labels: { outcome } })));
  }
  if (knowledge?.pages) {
    addMetric(lines, "open_science_knowledge_compile_total",
      "What the knowledge-page scheduler did since this process started: rounds finished, compile tasks submitted and failed, steps postponed, wiki compiles asked again because they wrote only an index.", "counter",
      [["rounds", "round"], ["compiles", "submitted"], ["failed", "failed"], ["deferred", "deferred"], ["indexOnlyRetries", "index_only_retry"]]
        .map(([key, event]) => ({ value: Number(knowledge.pages[key] ?? 0), labels: { event } })));
    addMetric(lines, "open_science_knowledge_mirror_total",
      "Compiled files the product ledger mirrored from the engine since this process started, and what was laid on them: a person's blocks put back, write-backs (and those the engine refused because the page had changed), quotation labels.", "counter",
      [["pagesMirrored", "mirrored"], ["pagesRetired", "retired"], ["misplaced", "misplaced"], ["blocksRestored", "blocks_restored"], ["writeBacks", "write_back"], ["writeBackConflicts", "write_back_conflict"], ["quotationsPresent", "quotation_present"], ["quotationsAbsent", "quotation_absent"]]
        .map(([key, event]) => ({ value: Number(knowledge.pages[key] ?? 0), labels: { event } })));
    addMetric(lines, "open_science_knowledge_compile_tokens_total",
      "Tokens the engine reported for the compile tasks that ended since this process started.", "counter", { value: Number(knowledge.pages.tokens ?? 0) });
  }
  addMetric(
    lines,
    "open_science_usage_late_attributed_calls_total",
    "Model calls a native run's own session made before the run was known, attributed to it afterwards.",
    "counter",
    { value: usageLedger?.lateAttribution?.calls ?? 0 },
  );
  addMetric(lines, "open_science_usage_late_unattributed_calls_total",
    "Model calls a session made after its run had ended and before another began, left unattributed instead of charged to the next run.", "counter",
    { value: usageLedger?.lateAttribution?.outside ?? 0 });
  // Process counters: the isolated failures (isolatedFailure.mjs), event pump restarts, database lock and statement time-outs.
  for (const family of processCounterFamilies()) addMetric(lines, family.name, family.help, family.type, family.samples);
  addMetric(lines, "open_science_product_job_terminal_total",
    "Product jobs that ended failed since this process started, by kind and code (the retry bound and the terminal codes of productJobRetry.mjs).", "counter",
    productJobTerminalCounts().map(({ kind, code, count }) => ({ value: count, labels: { kind, code } })));
  addMetric(lines, "open_science_usage_overrun_calls_total",
    "Model settlements that cost more than the reservation they were admitted on.", "counter",
    { value: usageLedger?.overruns?.calls ?? 0 });
  addMetric(lines, "open_science_usage_overrun_cny_total",
    "CNY by which model settlements exceeded their reservations.", "counter",
    { value: usageLedger?.overruns?.cost ?? 0 });
  addMetric(lines, "open_science_runtime_starting", "Runtime start operations currently in flight.", "gauge", {
    value: runtimeStats.starting,
  });
  addMetric(
    lines,
    "open_science_runtime_quota_monitored",
    "Runtime instances with active project quota monitoring.",
    "gauge",
    { value: runtimeStats.quota?.monitored ?? 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_quota_monitor_interval_seconds",
    "Configured runtime project quota monitor interval in seconds. Zero means disabled.",
    "gauge",
    { value: (runtimeStats.quota?.intervalMs ?? 0) / 1000 },
  );
  addMetric(
    lines,
    "open_science_runtime_limit",
    "Configured attached runtime limits. Zero means disabled.",
    "gauge",
    [
      { value: runtimeStats.limits.maxGlobal ?? 0, labels: { scope: "global" } },
      { value: runtimeStats.limits.maxPerUser ?? 0, labels: { scope: "user" } },
    ],
  );
  // The platform's own work among those runtimes (learning, document
  // understanding, evaluation, acceptance): what it holds, what it may hold
  // while nobody needs the room, and how often a researcher's start took one
  // back (`RuntimeManager.makeRoomFor`).
  addMetric(
    lines,
    "open_science_runtime_background",
    "Runtime instances held by the platform's own background work, running or starting.",
    "gauge",
    { value: runtimeStats.background?.active ?? 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_background_limit",
    "How many runtimes background work may hold while no researcher needs the room. Zero means no ceiling.",
    "gauge",
    { value: runtimeStats.background?.limit ?? 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_background_yielded_total",
    "Background runtimes retired because a researcher's start found the deployment at its ceiling.",
    "counter",
    { value: runtimeStats.background?.yielded ?? 0 },
  );
  // Starts that found every slot taken (2026-10-05): how often a person waited
  // for a research environment and for how long — the number that says the host
  // is too small. A wait begins at the first refusal and ends at the project's
  // next start, or is given up on when nobody asked again for ten minutes.
  const roomWaits = runtimeStats.roomWaits ?? {};
  const roomAudiences = ["researcher", "background"];
  addMetric(
    lines,
    "open_science_runtime_start_waits_total",
    "Runtime starts that found every slot taken, by whose they were and how the wait ended: started, or given up on.",
    "counter",
    roomAudiences.flatMap((audience) => [
      { value: Number(roomWaits[audience]?.started) || 0, labels: { audience, outcome: "started" } },
      { value: Number(roomWaits[audience]?.gaveUp) || 0, labels: { audience, outcome: "gave_up" } },
    ]),
  );
  addMetric(
    lines,
    "open_science_runtime_start_wait_seconds_total",
    "Seconds spent waiting for a runtime slot, summed over the waits that ended; divide by the waits for the mean.",
    "counter",
    roomAudiences.map((audience) => ({ value: Number(roomWaits[audience]?.seconds) || 0, labels: { audience } })),
  );
  addMetric(
    lines,
    "open_science_runtime_start_wait_seconds_max",
    "The longest wait for a runtime slot that ended since this process started.",
    "gauge",
    roomAudiences.map((audience) => ({ value: Number(roomWaits[audience]?.maxSeconds) || 0, labels: { audience } })),
  );
  addMetric(
    lines,
    "open_science_runtime_start_waiting",
    "Projects waiting for a runtime slot right now: refused for want of room and asked again in the last two minutes.",
    "gauge",
    roomAudiences.map((audience) => ({ value: Number(roomWaits[audience]?.waiting) || 0, labels: { audience } })),
  );
  addMetric(
    lines,
    "open_science_runtime_background_yield_failures_total",
    "Background runtimes a researcher's start tried to retire and could not.",
    "counter",
    { value: runtimeStats.background?.yieldFailures ?? 0 },
  );
  // Background work in researchers' own projects holds at most one slot less than their ceiling (2026-10-08).
  addMetric(
    lines,
    "open_science_runtime_background_in_researcher_projects",
    "Runtimes started for background work (a programme step) in researchers' own projects, running or being reserved.",
    "gauge",
    { value: runtimeStats.background?.inResearcherProjects ?? 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_background_share_refusals_total",
    "Background starts told to wait because the account's background work already held its share: one slot less than the per-account ceiling.",
    "counter",
    { value: runtimeStats.background?.shareRefusals ?? 0 },
  );
  // A container removal that was not confirmed holds its project's start (`runtime_cleanup_required`)
  // until it is: how many are held, how long the oldest has been, and how the retries came out.
  const cleanup = runtimeStats.cleanup ?? {};
  addMetric(
    lines,
    "open_science_runtime_cleanup_pending",
    "Projects whose previous runtime's container removal is not confirmed, so their next start is refused until it is.",
    "gauge",
    { value: Number(cleanup.pending) || 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_cleanup_oldest_age_seconds",
    "How long the oldest unconfirmed container removal has been standing; zero when none is.",
    "gauge",
    { value: Number(cleanup.oldestAgeSeconds) || 0 },
  );
  addMetric(
    lines,
    "open_science_runtime_cleanup_retries_total",
    "Retries of an unconfirmed container removal, by how they ended: the removal succeeded, the runtime was found gone, or it failed again.",
    "counter",
    [
      { value: Number(cleanup.retries?.recovered) || 0, labels: { result: "recovered" } },
      { value: Number(cleanup.retries?.confirmedGone) || 0, labels: { result: "confirmed_gone" } },
      { value: Number(cleanup.retries?.failed) || 0, labels: { result: "failed" } },
    ],
  );
  const promptAdmission=runtimeStats.promptAdmissions ?? {};
  addMetric(lines,"open_science_runtime_prompt_admission_permits","Outer prompt database permits held or waiting.","gauge",[
    {labels:{state:"held"},value:promptAdmission.permitsHeld??0},
    {labels:{state:"waiting"},value:promptAdmission.permitsWaiting??0},
  ]);
  addMetric(lines,"open_science_runtime_prompt_admission_active","Same-session prompt admission RPCs in flight.","gauge",{value:promptAdmission.active ?? 0});
  addMetric(lines,"open_science_runtime_prompt_admission_total","Same-session prompt admission outcomes.","counter",['attempted','queued','admitted','failed','timedOut'].map(outcome=>({labels:{outcome},value:promptAdmission[outcome] ?? 0})));
  addMetric(lines, "open_science_runtime_proxy_active", "Active runtime proxy requests and streams.", "gauge", {
    value: runtimeStats.proxy?.active ?? 0,
  });
  addMetric(
    lines,
    "open_science_runtime_proxy_limit",
    "Configured runtime proxy connection limits. Zero means disabled.",
    "gauge",
    [
      { value: runtimeStats.proxy?.limits?.maxGlobal ?? 0, labels: { scope: "global" } },
      { value: runtimeStats.proxy?.limits?.maxPerProject ?? 0, labels: { scope: "project" } },
    ],
  );
  // The mounted-method byte budget (capsuleMethods.mjs,
  // OPEN_SCIENCE_MOUNTED_METHOD_PROMPT_BYTES): what launches spent of it on
  // what the methods put in front of the model, and how many methods it left
  // out — the number that was zero-and-invisible while `claim-verdict-audit`
  // went unmounted from 2026-09-26.
  addMetric(lines, "open_science_mounted_method_prompt_bytes_limit",
    "Configured bytes the mounted methods may put in every child prompt.", "gauge",
    { value: runtimeStats.methodMounts?.maxPromptBytes ?? 0 });
  addMetric(lines, "open_science_mounted_method_launches_total",
    "Runtime launches that materialized the project's methods.", "counter",
    { value: runtimeStats.methodMounts?.launches ?? 0 });
  addMetric(lines, "open_science_mounted_method_prompt_bytes_total",
    "Bytes the mounted methods put in front of the model (capsule entries whole, learned methods as cards), summed over launches.", "counter",
    { value: runtimeStats.methodMounts?.promptBytes ?? 0 });
  addMetric(lines, "open_science_mounted_methods_left_out_total",
    "Methods a launch left out because the prompt byte budget was spent, summed over launches.", "counter",
    { value: runtimeStats.methodMounts?.leftOut ?? 0 });
  // A release manifest that disagrees with the deployment is readiness's to
  // fail (`release` and `runtime` checks), not a reason to refuse a launch
  // (owner ruling 2026-10-04). This is how many launches went ahead anyway.
  addMetric(lines, "open_science_runtime_release_unverified_launches_total",
    "Runtime launches that went ahead although the deployment disagrees with its release manifest, by the manifest check's code.", "counter",
    (runtimeStats.unverifiedReleaseLaunches ?? []).map(({ code, launches }) => ({ value: launches, labels: { code } })));
  addMetric(
    lines,
    "open_science_server_info",
    "Static EviMed Web API configuration metadata.",
    "gauge",
    {
      value: 1,
      labels: {
        runtime_mode: config.runtimeMode,
        runtime_sandbox_mode: config.runtimeSandboxMode,
        runtime_control_plane: config.runtimeControllerMode,
        auth_mode: config.authMode,
        production: config.production ? "true" : "false",
        app_version: config.appVersion,
        release_id: config.releaseManifest?.app.releaseId ?? "untracked",
        source_revision: config.releaseManifest?.source.revision.slice(0, 12) ?? "untracked",
      },
    },
  );
  if (runMetrics) lines.push(...runMetrics.lines());
  // Kernel session records nobody has classified, by raw type. None of them is
  // shown to a reader (`dshEventPump.mjs`); this is how an operator sees which
  // one a new kernel started writing, to give it a RunEvent or name it as the
  // kernel's own bookkeeping (`sessionEventPlumbing` in the seam manifest).
  if (eventPump) {
    addMetric(lines, "open_science_runtime_session_records_unclassified_total",
      "Kernel session records the control plane has neither decoded nor classified as bookkeeping, by raw type since process start.",
      "counter", eventPump.unclassifiedCounts().map(([rawType, value]) => ({ value, labels: { raw_type: rawType } })));
  }
  // The IM module's counters (inbound, dispatches, card updates, pushes,
  // refusals), by kind. Absent when the module is not composed.
  if (imMetrics) {
    addMetric(lines, "open_science_im_events_total", "IM module events by kind (Feishu inbound, dispatches, card updates, pushes).",
      "counter", imMetrics());
  }
  // 「前沿动态」: pull results, lag, entries by state, today's items, the
  // number check's outcomes, the budget, unknown vocabulary, the plugin's
  // contract (frontierService.mjs `frontierMetricFamilies`).
  const frontierSnapshot = frontier ? await frontierMetricsSnapshot(frontier) : null;
  for (const family of frontierMetricFamilies(Boolean(frontier), frontierSnapshot)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The feed's use and supply by day, for the operator (frontierUsage.mjs): today's and yesterday's readers, reads, notices, source states,
  // discovery, provider calls and spend. A figure that cannot be read has no series.
  if (frontier?.usage) for (const family of await frontier.usage.metricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The readers' events and what each list served (frontierInteractions.mjs), and today's and yesterday's reading figures (frontierReadingMetrics.mjs).
  if (frontier?.interactions) for (const family of frontier.interactions.metricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  if (frontier?.reading) for (const family of await frontier.reading.metricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The evidence public pages' switches (evidenceBudget.mjs) and the readers' challenges' own day (their judging ceiling), read only where the upkeep is composed.
  const challengeReading = evidenceBudget && evidenceUpkeep ? await evidenceBudget.challengeBudget().catch(() => null) : null;
  for (const family of evidenceBudgetMetricFamilies(config, evidenceBudget, challengeReading)) addMetric(lines, family.name, family.help, family.type, family.series);
  // Sharing memory inside the platform (capsuleShareMetrics.mjs): shares, imports, trials, declines, take-downs, what the write-side
  // defences refused, zone subscriptions, and what learning did with runs that used a guest capsule.
  if (config.capsuleShareEnabled === true) for (const family of capsuleShareMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // And what bounds the capsule store itself (password derivations refused, snapshot files removed, an account's cleanup), sharing on or off.
  if (capsuleService) for (const family of capsuleStewardshipMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // What the memory does and refuses (memoryMetrics.mjs): conversations held against a reset, a deleted project's methods, a
  // deleted account's retired rows.
  for (const family of memoryMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // Memory on the native engine (nativeMemoryMetrics.mjs): what the memory gateway forwarded, withheld and refused, and what
  // the overlay's worker read, replayed and took back.
  if (config.memoryEngineEnabled === true) for (const family of nativeMemoryMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The prediction registry (predictionRegistry.mjs): the switch and the registrations.
  for (const family of predictionRegistryMetricFamilies(predictionRegistry, config)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The evidence card's guardrails (evidenceCardMetrics.mjs): cards without a producer (must be 0), writes refused by
  // origin, cards refused for a simulated value. Read from the zone service only while the frontier is composed.
  for (const family of evidenceCardMetricFamilies(frontier ? await frontier.evidenceZones.metrics().catch(() => null) : null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The co-creation loop (evidencePublishMetrics.mjs): results published as cards, research continued from a card, the runs a
  // card started, and the citation gift, which is off. Composed only with the frontier.
  if (evidencePublish) for (const family of evidencePublishMetricFamilies({ citationGiftEnabled: config.evidenceCitationGiftEnabled === true && Number(config.evidenceCitationGiftAmount) > 0 })) addMetric(lines, family.name, family.help, family.type, family.series);
  // The owner's request to have the platform read a card's sources (evidenceSourceVerification.mjs); nothing without the frontier.
  for (const family of evidenceSourceVerificationMetricFamilies(evidencePublish?.verification?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // Keeping the cards current (evidenceCurrency.mjs, evidenceChallenges.mjs, evidenceChangeLog.mjs): the loops' counters, the reader challenges and the public log.
  // With the upkeep off these are not exported at all.
  for (const family of [...evidenceUpkeepMetricFamilies(evidenceUpkeep?.upkeep.stats() ?? null), ...evidenceChallengeMetricFamilies(evidenceUpkeep?.challenges.stats() ?? null),
    ...evidenceChangeLogMetricFamilies(evidenceUpkeep?.changeLog.stats() ?? null)]) addMetric(lines, family.name, family.help, family.type, family.series);
  addMetric(lines, "open_science_evidence_upkeep_enabled", "Whether keeping the evidence cards current is switched on (OPEN_SCIENCE_EVIDENCE_UPKEEP_ENABLED).", "gauge", [{ value: config.evidenceUpkeepEnabled ? 1 : 0 }]);
  // Rule 2's guardrail: delivered reports that cite one of EviMed's own cards as a source (evidenceCitationMetrics.mjs).
  for (const family of platformContentCitedMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The public evidence feed the knowledge-source plugin reads (evidenceFeed.mjs).
  for (const family of evidenceFeedMetricFamilies(evidenceFeed?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The public evidence pages and their read-only API (evidencePublicRoutes.mjs): nothing is exported where they are off.
  for (const family of evidencePublicMetricFamilies(evidencePublic?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The evidence flywheel's figures (evidenceFlywheelMetrics.mjs): exported only with the switch on; a figure with no input has no series.
  addMetric(lines, "open_science_evidence_flywheel_enabled", "Whether the evidence flywheel's figures are switched on (OPEN_SCIENCE_EVIDENCE_FLYWHEEL_METRICS_ENABLED).", "gauge", [{ value: config.evidenceFlywheelMetricsEnabled ? 1 : 0 }]);
  for (const family of officialPromotionMetricFamilies(officialPromotion?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of officialPackMetricFamilies(officialPacks?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of evidenceOutcomeMetricFamilies(evidenceOutcomes?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  if (evidenceFlywheel) for (const family of await evidenceFlywheel.metricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The entity vocabulary the frontier, the zones, agendas, products and studies share: the glossary's size and what
  // the taggings found (entityVocabulary.mjs `entityVocabularyMetricFamilies`).
  for (const family of entityVocabularyMetricFamilies(entityVocabulary?.stats() ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // 循证 GEO: `open_science_geo_enabled 0` when off (geoService.mjs `geoMetricFamilies`).
  const geoSnapshot = geo ? await geoMetricsSnapshot(geo) : null;
  for (const family of geoMetricFamilies(Boolean(geo), geoSnapshot)) addMetric(lines, family.name, family.help, family.type, family.series);
  // This scrape is protected by the operator metrics token; readiness keeps counts only.
  const geoCapacity = geo?.worker?.marketCapacityDiagnostics?.();
  if (geoCapacity) {
    addMetric(lines, "open_science_geo_market_incomplete_project", "Projects whose latest market tick could not read a complete decision input.", "gauge",
      geoCapacity.projectIds.map((/** @type {string} */ id) => ({ labels: { geo_project_id: id }, value: 1 })));
    addMetric(lines, "open_science_geo_market_incomplete_projects_truncated", "Whether the project diagnostic list was truncated.", "gauge", [{ value: geoCapacity.truncated ? 1 : 0 }]);
  }
  // 虚拟临床研究: `open_science_vcr_enabled 0` when off; queue gauges (queued,
  // running, awaiting_budget — the second human stop), studies, the service's
  // and the job queue's counters, the worker's loops (vcrComposition.mjs).
  const vcrSnapshot = vcr ? await vcrMetricsSnapshot(vcr) : null;
  for (const family of vcrMetricFamilies(Boolean(vcr), vcrSnapshot)) addMetric(lines, family.name, family.help, family.type, family.series);
  // What this deployment can truthfully say it has run: subjects by state, operations folded, the collector's
  // backlog (availabilityService.mjs `availabilityMetricFamilies`). A scrape that cannot read it exports the
  // `enabled` gauge alone.
  const availabilitySnapshot = availability ? await availability.service.metrics().catch(() => null) : null;
  for (const family of availabilityMetricFamilies(Boolean(availability), availabilitySnapshot)) addMetric(lines, family.name, family.help, family.type, family.series);
  // 循证进化's limits (evolutionOpsMetrics.mjs): the signal groups held back below their floor and the retention pass.
  for (const family of evolutionOpsMetricFamilies({ signals: evolutionSignals, retention: evolutionRetention })) addMetric(lines, family.name, family.help, family.type, family.series);
  // The independent reviewer: reviews, findings by kind, answers, reply
  // checks and safety alerts (reviewService.mjs `reviewMetricFamilies`).
  for (const family of reviewMetricFamilies(Boolean(review), review ? review.service.stats() : null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // The method-learning loop: the library, the lessons by trigger and result,
  // uses, the day's spend, and what launches mounted (learningMetrics.mjs, §13).
  const learningLedger = learning?.enabled && productDatabase ? await learningLedgerCounts(productDatabase, { consolidationQueue: config.methodConsolidationQueueEnabled }).catch(() => null) : null;
  for (const family of learningMetricFamilies(Boolean(learning?.enabled), learningLedger, learning?.counters ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  // Refusals by model provider and status; 402 is an exhausted balance and
  // pages (providerRefusals.mjs, alert ModelProviderBalanceExhausted).
  const refusals = providerRefusalMetricFamily();
  addMetric(lines, refusals.name, refusals.help, refusals.type, refusals.series);
  // How each answered model stream ended, by what it carried: reasoning only with a normal finish is a turn with no
  // answer and no tool call (modelGateway.mjs, N5 — measured before any retry is built on it).
  const streamEndings = modelStreamEndingMetricFamily();
  addMetric(lines, streamEndings.name, streamEndings.help, streamEndings.type, streamEndings.series);
  // Runs that ended carrying a notice, by code, once per run (runNotices.mjs): among them a session that started without
  // the research tools (N8).
  const terminalNotices = terminalNoticeMetricFamily();
  addMetric(lines, terminalNotices.name, terminalNotices.help, terminalNotices.type, terminalNotices.series);
  // The consistency register's counters and gauges: the oldest unknown GEO order, refused moves, the knowledge leases
  // (consistencyMetrics.mjs).
  for (const family of consistencyMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // Public-source requests refused for a missing credential, by source and
  // whether the deployment's configured one could not be read
  // (publicSourceGateway.mjs; alerts PublicSourceCredentialUnusable,
  // EvimedEvidenceRefused).
  const credentialMissing = publicSourceCredentialMissingMetricFamily();
  addMetric(lines, credentialMissing.name, credentialMissing.help, credentialMissing.type, credentialMissing.series);
  // The cross-run public evidence cache: hits, misses, stores, bypasses, evictions and its size (publicSourceGateway.mjs).
  for (const family of publicSourceCacheMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // What the per-project limits of the public-source and web-search gateways held back: requests over a project's minute, and
  // buffered requests queued or refused behind its in-flight cap (projectGatewayLimit.mjs).
  const projectLimits = projectGatewayLimitMetricFamily();
  addMetric(lines, projectLimits.name, projectLimits.help, projectLimits.type, projectLimits.series);
  // The NCBI Gene Expression Omnibus workflow's six resource limits and its named downloads (geneExpressionMetrics.mjs;
  // two limits counted by the gateway as bytes arrive, four reported by the runtime's tool). Not 循证 GEO's.
  for (const family of geneExpressionMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The data-analysis API's own limits: inputs in flight per account and per server, and the analyses an account keeps (dataAnalysisMetrics.mjs).
  for (const family of dataAnalysisMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // The research-database connector's imports by outcome and its refusals and bitten limits by reason (researchDbMetrics.mjs).
  for (const family of researchDbMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // What the control plane did about long research goals, by event (researchGoalMetrics.mjs).
  for (const family of researchGoalMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of researchTeamMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of runLifecycleMetricFamilies(runLifecycle?.runs ?? null, runLifecycle?.finished ?? null)) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of keyedMutexMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of scheduleWakeMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  for (const family of schedulerRetirementMetricFamilies()) addMetric(lines, family.name, family.help, family.type, family.series);
  // Model requests booked uncertain, by why (usageLedger.mjs): a burst is a
  // provider or a caller losing calls, and shows here while it happens.
  const uncertain = usageUncertainMetricFamily();
  addMetric(lines, uncertain.name, uncertain.help, uncertain.type, uncertain.series);
  // Expired sign-ins the PostgreSQL session store deleted (store.mjs
  // `purgeExpiredSessions`); the file store prunes its own and has no series.
  if (typeof store.purgeExpiredSessions === "function") {
    addMetric(lines, "open_science_auth_sessions_purged_total",
      "Expired sign-ins this process deleted from the PostgreSQL session store. Flat while sign-ins expire means the purge is not running.",
      "counter", { value: Number(store.expiredSessionsPurged) || 0 });
  }

  for (const family of await judgeService?.metricFamilies?.().catch(() => []) ?? []) addMetric(lines, family.name, family.help, family.type, family.series);
  return `${lines.join("\n")}\n`;
}

async function sendOperatorMetrics(req, res, snapshotArgs) {
  assertOperatorMetricsAccess(req, snapshotArgs.config);
  const body = await operatorMetricsText(snapshotArgs);
  res.writeHead(200, {
    "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
    "Cache-Control": "no-store",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  res.end(body);
}

async function readProjectJsonl(req, ctx, filename) {
  const file = path.join(ctx.project.metaDir, filename);
  return readJsonlTail(req, ctx.config, ctx.project.rootDir, file);
}

async function readServerErrorJsonl(req, ctx) {
  const file = path.join(ctx.config.dataDir, ".openscience", "errors.jsonl");
  return (await readJsonlTail(req, ctx.config, ctx.config.dataDir, file)).filter(
    (row) => row.projectId == null || row.projectId === ctx.project.id,
  );
}

/**
 * This account's usage events.
 *
 * Read with the byte-bounded reader, not the log reader the other ledgers use:
 * that one keeps the last hundred rows, which is right for "show me recent
 * audit lines" and wrong for a total. A hundred rows is a hundred model calls
 * across every account on the deployment, so a month's spend would have been
 * understated by however much traffic the other accounts made — a partial sum
 * presented as a total, which is the kind of number people act on.
 *
 * Filtered by user here as well as in the summary: the file holds every
 * account's events, and a read that returned another account's rows would be
 * a leak whether or not the caller's arithmetic happened to drop them.
 */
async function readServerUsageJsonl(config, user) {
  return (await readUsageEvents(config)).filter((row) => row.userId === user.id);
}

async function readServerSecurityJsonl(req, ctx) {
  const file = path.join(ctx.config.dataDir, ".openscience", "security.jsonl");
  return (await readJsonlTail(req, ctx.config, ctx.config.dataDir, file)).filter(
    (row) => row.userId === ctx.user.id || row.username === ctx.user.id,
  );
}

async function readJsonlTail(req, config, rootDir, file) {
  const url = new URL(req.url ?? "/", apiBaseFromRequest(req, config));
  const requestedLimit = Number(url.searchParams.get("limit") ?? 100);
  const limit = Math.max(1, Math.min(Number.isFinite(requestedLimit) ? requestedLimit : 100, 500));
  const maxBytes = Number.isFinite(config.maxLogReadBytes) && config.maxLogReadBytes > 0
    ? Math.floor(config.maxLogReadBytes)
    : 1024 * 1024;
  const currentText = await readTailText(rootDir, file, maxBytes);
  const remainingBytes = Math.max(0, maxBytes - Buffer.byteLength(currentText));
  const rotatedText = remainingBytes > 0 ? await readTailText(rootDir, `${file}.1`, remainingBytes) : "";
  const joinedText = rotatedText && currentText && !rotatedText.endsWith("\n")
    ? `${rotatedText}\n${currentText}`
    : `${rotatedText}${currentText}`;
  return joinedText
    .split("\n")
    .filter(Boolean)
    .slice(-limit)
    .map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return null;
      }
    })
    .filter(Boolean)
    .reverse();
}

async function readTailText(rootDir, file, maxBytes) {
  const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 1024 * 1024;
  const opened = await openScopedFileNoFollow(rootDir, file).catch((err) => {
    if (err?.code === "ENOENT") return null;
    throw err;
  });
  if (!opened) return "";
  const { handle, stat } = opened;
  try {
    if (!stat.isFile()) {
      throw new HttpError(403, "path_forbidden", "log files must be regular files.");
    }
    if (stat.size <= limit) return await handle.readFile("utf8");
    const length = Math.min(stat.size, limit);
    const start = stat.size - length;
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, start);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function readinessStatus(config, store, runtimeManager, memorySettings = null, memoryIndexWorker = null, usageLedger = null, notificationService = null, documentParser = null, openList = null, productDatabase = null, memoryIndexProvider = null, frontier = null, review = null, geo = null, vcr = null, credits = null, judgeService = null, capsules = null, openViking = null, researchDb = null) {
  const checks = {
    dataDir: await readinessCheck(async () => readinessDataDir(config)),
    examples: await readinessCheck(async () => readinessExamples(config)),
    staticDir: config.staticDir
      ? await readinessCheck(async () => {
          const index = await staticFileCandidate(config.staticDir, "index.html");
          if (!index?.stat.isFile()) throw readinessFailure("static_asset_unavailable");
        })
      : { ok: true, skipped: true },
    publicUrl: await readinessCheck(() => readinessPublicUrl(config)),
    auth: await readinessCheck(async () => readinessAuth(config, store)),
    stateStore: await readinessCheck(async () => readinessStateStore(config, store)),
    memory: await readinessCheck(async () => readinessMemory(memorySettings, config, openViking?.nativeMemoryWorker ?? null)),
    memoryIndex: await readinessCheck(async () => readinessMemoryIndex(config, memoryIndexProvider, memoryIndexWorker, capsules, openViking)),
    usageLedger: await readinessCheck(async () => readinessUsageLedger(config, usageLedger)),
    inbox: await readinessCheck(async () => readinessInbox(config, notificationService)),
    documentParser: await readinessCheck(async () => readinessDocumentParser(config, documentParser)),
    openList: await readinessCheck(async () => readinessOpenList(config, openList)),
    terminology: await readinessCheck(() => readinessTerminology(config)),
    relationalIntegrity: await readinessCheck(async () => readinessRelationalIntegrity(config, productDatabase)),
    security: await readinessCheck(() => readinessSecurity(config)),
    observability: await readinessCheck(() => readinessObservability(config)),
    evimedAdapters: await readinessCheck(() => readinessEviMedAdapters(config)),
    scienceConnectors: await readinessCheck(() => readinessScienceConnectors(config)),
    publicSourceCredentials: await readinessCheck(() => publicSourceCredentialReadiness(config)),
    modelGateway: await readinessCheck(() => readinessModelGateway(config)),
    release: await readinessCheck(() => readinessRelease(config)),
    resources: await readinessCheck(() => readinessResources(config)),
    backup: await readinessCheck(async () => readinessBackup(config, productDatabase)),
    runtime: await readinessCheck(async () => readinessRuntime(config, runtimeManager)),
    // 「前沿动态」: red only for the module's own invariants; a plugin outside
    // the platform that cannot be reached is a warning on a green check.
    frontier: await readinessCheck(async () => frontierReadiness({ config, frontier, database: productDatabase })),
    // The independent reviewer: red only for its own invariants (reviewService.mjs).
    // The live service when there is one, so a site stood down by a changed prompt shows (`blockedBy`); else the configuration alone.
    jev: {required:false, ok:true, ...(typeof judgeService?.status === "function" ? judgeService : createJudgeService({config})).status()},
    review: await readinessCheck(async () => (review ? review.service.readiness() : config.reviewEnabled
      ? Promise.reject(readinessFailure("review_unavailable", { reason: productDatabase ? "not_composed" : "no_product_database" }))
      : { required: false, enabled: false })),
    // 循证 GEO: red only for its own invariants (geoService.mjs `geoReadiness`).
    geo: await readinessCheck(async () => withGeoWorkerWarnings(await geoReadiness({ config, geo, database: productDatabase }), geo?.worker ?? null)),
    // The research allowance's wallet: red only for its own invariants (the
    // schema, the policy's activation, a configuration it refused —
    // evimedCreditsService.mjs `creditsReadiness`); a wallet not answering is a
    // warning. Asking is also how a module that came up broken recovers.
    credits: await readinessCheck(async () => creditsReadiness({ config, credits, database: productDatabase })),
    // The research-database connector: off, or on with whether its keyring holds the key of every saved credential. A
    // warning on a green check, never red (researchDbRoutes.mjs `readiness`).
    researchDb: await readinessCheck(async () => (researchDb ? researchDb.readiness() : { required: false, enabled: false })),
    // 虚拟临床研究: red only for its own invariants (vcrService.mjs `vcrReadiness`).
    // A missing engine or data plane is a warning, not a failure — the module
    // runs the T0 journey end to end without either (plan §3.2).
    vcr: await readinessCheck(async () => withVcrEngineWarnings(
      withVcrWorkerWarnings(await vcrReadiness({ config, vcr, database: productDatabase }), vcr?.worker ?? null), config)),
  };
  checks.saasProfile = await readinessCheck(() => readinessSaasProfile(config, checks));
  return {
    ok: Object.values(checks).every((check) => check.ok),
    checks,
  };
}

/** The document reader's outage costs the text of pictures and scans and
 *  nothing else: a PDF is still read from its text layer and a Word file, a deck
 *  or a workbook from the file itself in the intake container
 *  (`documentLocalReader.mjs`), and text, code and data never needed it. So this
 *  check is green whatever DeepSeek's OCR does, and says what an operator needs
 *  on a green check: `state` `degraded` with a `warning` naming the cause — no
 *  key, the key refused, the balance spent (asked of `GET /user/balance`, which
 *  reads no document and costs nothing), or the failure the last real
 *  recognition met. `off` where there is no key at all: the model gateway's own
 *  check is the one that says the key is missing. */
async function readinessDocumentParser(config, parser) {
  const status = parser?.status() ?? { configured: false, localReader: false, lastFailure: null };
  const base = { configured: Boolean(status.configured), reader: "deepseek-ocr", localReader: Boolean(status.localReader) };
  if (!status.configured) return { ...base, state: "off" };
  const probe = await parser.probe().catch(() => ({ auth: "unknown", balance: "unknown" }));
  const warning = probe.auth === "rejected" ? "source_parser_auth_failed"
    : probe.balance === "insufficient" ? "source_parser_quota_exhausted"
      : status.lastFailure ?? null;
  return { ...base, auth: probe.auth, balance: probe.balance, ...(status.lastFailure ? { lastFailure: status.lastFailure } : {}),
    state: warning ? "degraded" : "ready", ...(warning ? { warning } : {}) };
}

/** Whether 连接网盘 can work, exercised rather than pinged: the connector's
 *  storage probe lists the configured tenant root with the deployment's own
 *  credential — the call the browse route makes. It used to request `/ping`,
 *  which OpenList answers with no credential and no storage, so production read
 *  `connected` over an empty `x_storages` while every browse answered 502
 *  (audit I3-4).
 *
 *  Red for what is the platform's own: OpenList unconfigured, unreachable, too
 *  slow, or refusing the credential the bootstrap derived. An OpenList that
 *  answers with nothing mounted under the tenant root is `degraded` on a green
 *  check, with `warning: openlist_storage_missing` and `namespaces: 0` — the
 *  precedent `frontier` and `geo` set for what lies outside the platform. Which
 *  drive to mount is the operator's provisioning, and the web container's
 *  healthcheck polls this route: red would mark the whole deployment unhealthy
 *  over one import entry, which the page hides on the same probe (`/api/me`
 *  `features.openList`). */
async function readinessOpenList(config, connector) {
  if (!config.requireOpenList) return { required: false, configured: Boolean(config.openListUrl && config.openListToken) };
  if (config.openListTokenError) throw readinessFailure(config.openListTokenError);
  if (!config.openListUrl || !config.openListToken || !connector) throw readinessFailure("openlist_unconfigured");
  const { storage, namespaces } = await connector.storageStatus();
  // `connected: true` only over a mounted storage: it is the field readers of
  // this check (the integration audit's among them) took to mean "the import
  // works", which is what it now says.
  return storage === "mounted"
    ? { required: true, state: "connected", connected: true, storage, namespaces }
    : { required: true, state: "degraded", storage, namespaces, warning: "openlist_storage_missing" };
}

async function readinessRelationalIntegrity(config, database) {
  if (!database) return { required: false, configured: false };
  // The audit registers the research-memory tables, and the store creates them
  // lazily on its first query. Migrating here means the audit meets a schema
  // that exists rather than a missing table it would have to be taught to
  // tolerate — a tolerance that then hides a genuinely dropped table.
  await migrateMemorySettings(database);
  await migrateAgentApiKeys(database);
  await new MemoryHistoryLedger({ database, overlay: null }).migrate();
  const status = await relationalIntegrity(database);
  if (config.production && !status.ok) {
    throw readinessFailure("relational_integrity_unverified", {
      orphanTotal: status.orphanTotal, missing: status.missing, unvalidated: status.unvalidated,
    });
  }
  return { required: config.production, configured: true, validated: status.ok, orphanTotal: status.orphanTotal };
}

async function readinessUsageLedger(config, ledger) {
  if (!config.requireDurableUsageLedger) return { required: false, configured: Boolean(ledger) };
  if (!ledger) throw readinessFailure("usage_ledger_unconfigured");
  return { required: true, ...(await ledger.health()) };
}

async function readinessInbox(config, service) {
  if (!service) {
    if (config.requireInbox) throw readinessFailure("notification_unconfigured");
    return { required: false, configured: false };
  }
  return { required: Boolean(config.requireInbox), ...(await service.health()) };
}

async function readinessStateStore(config, store) {
  const status = await store.readiness();
  if (config.requireSharedStateStore && status.mode !== "postgres") {
    throw readinessFailure("production_state_store_not_shared", { mode: status.mode });
  }
  return { ...status, required: Boolean(config.requireSharedStateStore) };
}

/** Whether the account-level memory store (the switches, the reset instant, a conversation's memory state) can be read and written,
 * and whether this deployment has a memory engine at all.
 *
 * There is no requirement flag any more: the store is a schema of the
 * control-plane database, so it exists exactly when that database does. A
 * deployment with none — local development on the file-backed state store — has
 * no memory at all, which is a configuration rather than a fault and
 * says so as `required: false`. A store that exists and cannot answer IS a
 * fault, because every dispatch asks it whether memory may be read.
 *
 * The recall switch (`OPEN_SCIENCE_MEMORY_RECALL_ENABLED`) and whether the memory engine is configured here (`engine`: OpenViking's
 * URL and key) are reported with the store rather than as checks of their own: an evaluation keeps `/api/ready` verbatim, and
 * "memory off" has to be readable there as a status, not inferred from runs that happened to recall nothing. A deployment without
 * the engine has memory off and its conversations go on (principle 18); there is no second engine to fall back to. */
async function readinessMemory(memorySettings, config, nativeMemoryWorker = null) {
  const recallEnabled = config?.memoryRecallEnabled !== false;
  const engine = config?.memoryEngineEnabled === true ? "on" : "off";
  if (!memorySettings?.configured) return { required: false, configured: false, recallEnabled, engine };
  const status = await memorySettings.status();
  if (!status.connected) {
    throw readinessFailure(status.code ?? "memory_unavailable", {
      configured: Boolean(status.configured),
      connected: false,
      recallEnabled,
      engine,
    });
  }
  // What the overlay's worker did on its last pass. Reported, never required: one account's failed pass must not take the product
  // offline, and the operator's counters carry the number.
  const native = engine === "on" && nativeMemoryWorker ? { worker: nativeMemoryWorker.status() } : null;
  return { required: true, connected: true, recallEnabled, engine, ...(native ? { native } : {}) };
}

/** Which component ranks the capsule's facts, whether it can be reached, what the
 *  capsule index worker is doing, and the memory engine's own facts.
 *
 * Reported, not required, by default. A deployment whose index is down still
 * answers — capsule recall falls back to the lexical search — so failing
 * readiness would take a working product offline over a degraded one.
 * `OPEN_SCIENCE_MEMORY_INDEX_STRICT` is the operator's statement that they
 * would rather see the failure, and it is the same switch that makes that
 * recall fail instead of degrade. */
async function readinessMemoryIndex(config, substrate, worker, capsules = null, openViking = null) {
  const required = Boolean(config.memoryIndexStrict);
  const status = substrate
    ? await substrate.status()
    : { provider: "builtin", configured: false, connected: false, code: "memory_index_client_missing" };
  // The reranker rides this check rather than one of its own: it improves the
  // order this provider produced, and it is off unless a key is configured.
  // Reported because "off" and "misconfigured" are indistinguishable from the
  // outside — an unreadable key file leaves recall working, in vector order,
  // with nothing anywhere saying the reranker was never asked.
  //
  // A reranker only ever runs behind a provider that ranks: the capsule recall
  // reranks inside the index arm, and on `builtin` the capsule index is not
  // built at all. So a key configured on a term-matcher deployment is reported
  // as not reached rather than as on, because a row that reads "configured"
  // where nothing reranks is exactly the third state this report exists to
  // keep out.
  const rerankStatus = typeof substrate?.rerank?.status === "function" ? substrate.rerank.status() : null;
  const rerank = !rerankStatus
    ? null
    : substrate?.active
      ? { configured: rerankStatus.configured, code: config.dashscopeApiKeyError ?? rerankStatus.code ?? null }
      : { configured: false, code: "memory_rerank_not_reached" };
  // Why this provider: every memory evaluation recorded `builtin` from a
  // deployment whose compose file said `openviking`, and the bare name could
  // not tell a pin from an accident (E §10.5). `indexConfigured` beside a
  // `builtin` provider is the pin, visible.
  const selection = substrate?.selection ?? null;
  const details = {
    required,
    provider: status.provider,
    ...(selection ? { providerSource: selection.source, indexConfigured: selection.indexConfigured } : {}),
    configured: Boolean(status.configured),
    connected: Boolean(status.connected),
    ...(status.code ? { code: status.code } : {}),
    ...(worker ? { worker: worker.status() } : {}),
    ...(rerank ? { rerank } : {}),
    // The same for the capsule half of a recall, which falls back to lexical search when the index cannot answer and said so
    // to nobody (2026-10-10 review M-7: `lastIndexError` was read only by a test). It clears when the index answers.
    ...(capsules?.lastIndexError ? { capsuleRecall: { lastError: capsules.lastIndexError } } : {}),
    // OpenViking as an engine (`openVikingEngine.mjs`): the facts native memory and knowledge compile need to be true,
    // which features a failed one degrades, and the engine's own model path (the key, the day's budget and what it has
    // committed). Reported, never required: a failed fact pauses the feature built on it, and no conversation.
    ...(openViking?.engine ? { engine: {
      ...openViking.engine.status(),
      features: { nativeMemory: config.memoryEngineEnabled === true, knowledge: config.ovKnowledgeEnabled === true },
    } } : {}),
    ...(openViking?.engine && openViking.modelCaller ? { modelPath: await openViking.modelCaller.status() } : {}),
    // What is built on the engine's Resources and Compile (`knowledgePageService.mjs`): counters of the document push, of the
    // compile rounds and of the mirror. Reported only; nothing here is required of a deployment that is ready.
    ...(openViking?.knowledge ? { knowledge: openViking.knowledge() } : {}),
  };
  if (required && !(status.configured && status.connected)) {
    throw readinessFailure(status.code ?? "memory_index_unavailable", details);
  }
  return details;
}

async function readinessExamples(config) {
  const root = path.resolve(config.examplesDir);
  let openedRoot;
  try {
    openedRoot = await openScopedDirectoryNoFollow(root, root);
    for (const [name, files] of Object.entries(BUNDLED_EXAMPLES)) {
      for (const relative of files) {
        const file = await openScopedFileNoFollow(root, resolveScopedPath(root, `${name}/${relative}`));
        try {
          if (!file.stat.isFile() || file.stat.size > config.maxFileBytes) {
            throw readinessFailure("example_bundle_invalid");
          }
        } finally {
          await file.handle.close();
        }
      }
    }
    return { bundles: Object.keys(BUNDLED_EXAMPLES).length };
  } catch (err) {
    if (err?.code === "example_bundle_invalid") throw err;
    throw readinessFailure("example_bundle_unavailable");
  } finally {
    await openedRoot?.handle.close();
  }
}

async function readinessCheck(fn) {
  try {
    const details = await fn();
    return { ok: true, ...(details && typeof details === "object" ? details : {}) };
  } catch (err) {
    return {
      ok: false,
      code: err?.code ?? "check_failed",
      ...(err?.details && typeof err.details === "object" ? err.details : {}),
    };
  }
}

/** @returns {Error & Record<string, any>} An Error carrying the extra fields its
 *  callers read; a bare Error type rejects every one of them. */
function readinessFailure(code, details = null) {
  /** @type {Error & Record<string, any>} */
  const err = new Error(code);
  err.code = code;
  if (details && typeof details === "object") err.details = details;
  return err;
}

async function readinessDataDir(config) {
  try {
    await fsp.mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    if (err?.code !== "EEXIST") throw readinessFailure("data_dir_unavailable");
  }
  let stat;
  try {
    stat = await fsp.lstat(config.dataDir);
  } catch {
    throw readinessFailure("data_dir_unavailable");
  }
  if (stat.isSymbolicLink()) throw readinessFailure("data_dir_symlink");
  if (!stat.isDirectory()) throw readinessFailure("data_dir_not_directory");
  try {
    await fsp.access(config.dataDir, fs.constants.R_OK | fs.constants.W_OK);
  } catch {
    throw readinessFailure("data_dir_unavailable");
  }
  return { symlink: false };
}

function readinessPublicUrl(config) {
  if (!config.production) {
    const origin = originFor(config.publicUrl);
    return origin ? { required: false, origin } : { required: false, skipped: true };
  }
  const value = typeof config.publicUrl === "string" ? config.publicUrl.trim() : "";
  if (!value) throw readinessFailure("public_url_missing");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw readinessFailure("public_url_invalid");
  }
  if (url.protocol !== "https:") throw readinessFailure("public_url_https_required");
  if (url.username || url.password || (url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw readinessFailure("public_url_origin_required");
  }
  return { required: true, origin: url.origin, secure: true };
}

async function readinessAuth(config, store) {
  const sessionTtlMs = Math.floor(Number(config.sessionTtlMs));
  if (!Number.isFinite(sessionTtlMs) || sessionTtlMs <= 0) {
    throw readinessFailure("session_ttl_invalid");
  }
  // The EviMed login path (§9.2) can be on under any mode, because a deployment
  // migrating to the shell keeps its own operator accounts. So its settings are
  // checked here and reported alongside whichever mode this deployment runs.
  let evimed = null;
  if (config.evimedAuthEnabled) {
    try {
      evimed = evimedAuthReadiness(config);
      if (config.evimedAccountApiBaseUrl) {
        const account = validateEvimedAccountSettings(config);
        evimed.account = { host: account.baseUrl.host };
      }
    } catch (error) {
      throw readinessFailure(error?.code ?? "evimed_auth_configuration_invalid");
    }
  } else if (config.authMode === "evimed") {
    // Selecting the mode turns the switch on by itself, so reaching here means
    // the deployment turned it off again and left the mode selected: there is
    // no way in at all.
    throw readinessFailure("evimed_auth_disabled");
  }
  const withEvimed = evimed ? { evimed } : {};
  if (config.authMode === "development") {
    if (config.production) throw readinessFailure("dev_auth_enabled");
    return { mode: "development", sessionTtlMs, ...withEvimed };
  }
  if (config.authMode === "evimed") return { mode: "evimed", sessionTtlMs, ...withEvimed };
  if (config.authMode === "oidc") {
    let settings;
    try {
      settings = validateOidcSettings(config);
    } catch (error) {
      throw readinessFailure(error?.code ?? "oidc_configuration_invalid");
    }
    return {
      mode: "oidc",
      sessionTtlMs,
      callbackPath: "/api/auth/oidc/callback",
      allowedGroups: settings.allowedGroups.length,
      allowedEmailDomains: settings.allowedEmailDomains.length,
      clientSecretSource: config.oidcClientSecretSource,
      flowSecretSource: config.oidcFlowSecretSource,
      ...withEvimed,
    };
  }
  if (config.authMode !== "local") throw readinessFailure("auth_mode_invalid");
  if (config.bootstrapPasswordError) throw readinessFailure(config.bootstrapPasswordError);
  if (config.production && config.bootstrapPasswordSource === "environment") {
    throw readinessFailure("bootstrap_password_environment_forbidden");
  }
  const bootstrapUser = await store.bootstrapUserState();
  if (config.production && config.bootstrapPassword) {
    if (config.bootstrapPassword !== config.bootstrapPassword.trim() || /[\r\n\0]/.test(config.bootstrapPassword)) {
      throw readinessFailure("bootstrap_password_invalid");
    }
    if (/^(?:replace(?:-with)?|change-?me|example|placeholder|test)(?:[-_ ]|$)/i.test(config.bootstrapPassword)) {
      throw readinessFailure("bootstrap_password_placeholder");
    }
    // New credentials share the same floor; existing accounts need no password reset.
    if (!["present", "deleted"].includes(bootstrapUser) && !meetsPasswordMinimum(config.bootstrapPassword)) {
      throw readinessFailure("bootstrap_password_too_short", { minimumCharacters: MIN_PASSWORD_LENGTH });
    }
  }
  const users = await store.loginUserCount();
  if (users === 0) throw readinessFailure("no_login_users");
  // A non-zero count is not the same as "the configured administrator can log
  // in". Production ran with three unrelated accounts and OPEN_SCIENCE_BOOTSTRAP_USER
  // naming one that had been deleted: seeding refuses to resurrect a deleted id,
  // by design, so the account never came back, every login as that user returned
  // invalid_credentials, and this check reported ok throughout. "absent" means
  // seeding should have created it and did not, which is a fault; "deleted"
  // means an operator removed it on purpose, which is not — but both have to be
  // visible, because either way the configured administrator does not exist.
  if (bootstrapUser === "absent") throw readinessFailure("bootstrap_user_missing", { bootstrapUser });
  return { mode: "local", sessionTtlMs, bootstrapPasswordSource: config.bootstrapPasswordSource, bootstrapUser, ...withEvimed };
}

function readinessSecurity(config) {
  const details = {
    securityHeaders: Boolean(config.securityHeaders),
    corsOriginCount: config.corsOrigins.length,
    hostShellAllowed: Boolean(config.allowHostShell),
    directShellAllowed: Boolean(config.allowDirectShell),
    persistentApprovalsAllowed: Boolean(config.allowPersistentApprovals),
    fullApprovalAllowed: Boolean(config.allowFullApproval),
    trustedProxy: Boolean(config.trustProxy),
  };
  if (!config.production) return { ...details, production: false };
  if (!config.securityHeaders) throw readinessFailure("security_headers_disabled");
  for (const origin of config.corsOrigins) {
    const value = typeof origin === "string" ? origin.trim() : "";
    if (!value || value === "*" || value.toLowerCase() === "null") {
      throw readinessFailure("cors_origin_forbidden");
    }
    let url;
    try {
      url = new URL(value);
    } catch {
      throw readinessFailure("cors_origin_invalid");
    }
    if (url.origin !== value) throw readinessFailure("cors_origin_not_exact");
    if (url.protocol !== "https:") throw readinessFailure("cors_origin_https_required");
    if (isLocalDevelopmentOrigin(value)) throw readinessFailure("cors_origin_local_forbidden");
  }
  if (config.allowHostShell) throw readinessFailure("host_shell_enabled");
  if (config.allowDirectShell) throw readinessFailure("direct_shell_enabled");
  if (config.allowPersistentApprovals) throw readinessFailure("persistent_approvals_enabled");
  if (config.allowFullApproval || config.approvalMode === "full") throw readinessFailure("full_approval_enabled");
  if (!config.trustProxy) throw readinessFailure("trusted_proxy_required");
  return { ...details, production: true };
}

function readinessObservability(config) {
  if (config.operatorMetricsTokenError) {
    throw readinessFailure(config.operatorMetricsTokenError);
  }
  const token = typeof config.operatorMetricsToken === "string" ? config.operatorMetricsToken : "";
  if (!config.production) {
    return {
      required: false,
      mode: token ? "protected" : "disabled",
      source: token ? config.operatorMetricsTokenSource : "none",
    };
  }
  if (!token) throw readinessFailure("operator_metrics_token_missing");
  if (token !== token.trim()) throw readinessFailure("operator_metrics_token_invalid");
  if (/^(?:replace(?:-with)?|change-?me|example)(?:[-_]|$)/i.test(token)) {
    throw readinessFailure("operator_metrics_token_placeholder");
  }
  if (Buffer.byteLength(token, "utf8") < 32) {
    throw readinessFailure("operator_metrics_token_too_short", { minimumBytes: 32 });
  }
  return { required: true, mode: "protected", source: config.operatorMetricsTokenSource };
}

function readinessEviMedAdapters(config) {
  try {
    const validation = validateEviMedAdapterConfig(config);
    return {
      enabled: validation.enabledAdapters,
      specialistAdaptersRequired: validation.specialistAdaptersRequired,
      workloadTokenRequired: validation.tokenRequired,
      signingSecretSource: config.evimedWorkloadSigningSecret
        ? config.evimedWorkloadSigningSecretSource
        : "none",
    };
  } catch (error) {
    throw readinessFailure(error?.code ?? "evimed_adapter_configuration_invalid");
  }
}

function readinessScienceConnectors(config) {
  if (config.materialsProjectApiKeyError && config.requireMaterialsProject) {
    throw readinessFailure(config.materialsProjectApiKeyError);
  }
  const key = String(config.materialsProjectApiKey ?? "");
  if (
    config.production
    && config.requireMaterialsProject
    && (!key || key !== key.trim() || /[\r\n\0]/.test(key))
  ) {
    throw readinessFailure("materials_project_api_key_missing");
  }
  if (config.production && key && config.materialsProjectApiKeySource === "environment") {
    throw readinessFailure("materials_project_api_key_environment_forbidden");
  }
  return {
    enabled: key ? 7 : 6,
    gateway: "server-managed",
    materialsProjectEnabled: Boolean(key),
    materialsProjectRequired: Boolean(config.requireMaterialsProject),
    materialsProjectKeySource: key ? config.materialsProjectApiKeySource : "none",
  };
}

function readinessModelGateway(config) {
  if (!config.deepseekProviderEnabled) return { enabled: false, skipped: true };
  // `runtimeMode` names the runtime's *shape* — a managed kernel container vs
  // the mock. The gateway's requirement is that a real runtime exists to hold a
  // workload token.
  if (config.runtimeMode === "mock") throw readinessFailure("model_gateway_runtime_mode_invalid");
  if (config.deepseekApiKeyError) throw readinessFailure(config.deepseekApiKeyError);
  if (config.modelGatewaySigningSecretError) throw readinessFailure(config.modelGatewaySigningSecretError);
  const apiKey = String(config.deepseekApiKey ?? "");
  if (!apiKey || apiKey !== apiKey.trim() || /[\r\n\0]/.test(apiKey)) {
    throw readinessFailure("deepseek_api_key_missing");
  }
  const signingSecret = String(config.modelGatewaySigningSecret ?? "");
  if (
    !signingSecret ||
    signingSecret !== signingSecret.trim() ||
    /[\r\n\0]/.test(signingSecret) ||
    Buffer.byteLength(signingSecret, "utf8") < 32
  ) throw readinessFailure("model_gateway_signing_secret_invalid");
  if (!supportedDeepSeekModels.has(config.deepseekModel)) throw readinessFailure("deepseek_model_invalid");
  let upstream;
  let internal;
  try {
    upstream = new URL(config.deepseekBaseUrl);
    internal = new URL(config.modelGatewayInternalUrl);
  } catch {
    throw readinessFailure("model_gateway_url_invalid");
  }
  if (
    !['http:', 'https:'].includes(upstream.protocol) ||
    upstream.username ||
    upstream.password ||
    upstream.search ||
    upstream.hash ||
    (config.production && (upstream.origin !== "https://api.deepseek.com" || upstream.pathname !== "/"))
  ) throw readinessFailure("deepseek_base_url_invalid");
  if (!['http:', 'https:'].includes(internal.protocol) || internal.username || internal.password) {
    throw readinessFailure("model_gateway_internal_url_invalid");
  }
  for (const [field, value, min, max] of [
    ["modelGatewayTimeoutMs", config.modelGatewayTimeoutMs, 100, 10 * 60_000],
    ["modelGatewayMaxBodyBytes", config.modelGatewayMaxBodyBytes, 1024, 16 * 1024 * 1024],
    ["modelGatewayMaxResponseBytes", config.modelGatewayMaxResponseBytes, 1024, 256 * 1024 * 1024],
    ["modelGatewayReservationMaxOutputTokens", config.modelGatewayReservationMaxOutputTokens, 1, 384_000],
  ]) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
      throw readinessFailure("model_gateway_limit_invalid", { field });
    }
  }
  if (config.production && config.runtimeSandboxMode === "docker") {
    const internalNetwork = String(config.runtimeInternalNetworkName ?? "").trim();
    if (!internalNetwork || String(config.runtimeNetworkMode ?? "").trim() !== internalNetwork) {
      throw readinessFailure("runtime_internal_network_required");
    }
  }
  let receiptFreshness = null;
  if (config.production) {
    let receipt;
    try {
      receipt = readDeepSeekReleaseReceiptFile(config.deepseekReleaseReceiptFile, {
        requireProduction: true,
        signingSecret: config.modelGatewaySigningSecret,
        maxAgeMs: config.deepseekReleaseReceiptMaxAgeMs,
        receiptId: config.deepseekReleaseReceiptId,
        sourceRevision: config.sourceRevision,
        configRevision: config.deepseekConfigRevision,
        model: config.deepseekModel,
      });
    } catch (error) {
      throw readinessFailure(error?.code ?? "deepseek_release_receipt_invalid");
    }
    // Reported while the receipt is still valid, which is the only time the
    // report is worth anything. The receipt attests what the model did when it
    // was probed, so it cannot be renewed by re-stamping — renewal means
    // running the gate again. What was missing was never the expiry: it was
    // that the first and only signal arrived at the moment it had already
    // expired, and production then sat red for eight days.
    const freshness = deepSeekReleaseReceiptFreshness(receipt, {
      nowMs: Date.now(),
      maxAgeMs: config.deepseekReleaseReceiptMaxAgeMs,
    });
    receiptFreshness = {
      receiptExpiresInMs: Math.max(0, freshness.remainingMs),
      receiptRenewalDue: freshness.renewalDue,
      ...(freshness.renewalDue ? { receiptRenewalCommand: DEEPSEEK_RECEIPT_RENEWAL_COMMAND } : {}),
    };
  }
  return {
    enabled: true,
    model: config.deepseekModel,
    keySource: config.deepseekApiKeySource,
    signingSecretSource: config.modelGatewaySigningSecretSource,
    ...(receiptFreshness ?? {}),
  };
}

function readinessRelease(config) {
  if (config.releaseManifestError) throw readinessFailure(config.releaseManifestError);
  const manifest = config.releaseManifest;
  if (!manifest) {
    if (config.production) throw readinessFailure("release_manifest_missing");
    return { required: false, tracked: false };
  }

  // One kernel, one manifest shape. This comparison and the one in
  // `releaseManifest.mjs` are parallel readings of the same rows: when the
  // manifest could name either of two kernels, only one of them had learned it,
  // and the other compared against `undefined` and failed
  // `release_manifest_mismatch` on every deployment of the newer kernel.
  //
  // A manifest from before the kernel change needs no guard here: its runtime
  // row has no `dshVersion`, and `releaseManifest.mjs` requires that key by
  // name, so it is refused at parse as `release_manifest_runtime_fields_invalid`
  // and never reaches this comparison. The rollback work added a check for it
  // here; it could not fire, and an unreachable guard reads as protection the
  // deployment does not get from it.
  const mismatches = [
    ["releaseId", config.releaseId, manifest.app.releaseId],
    ["appVersion", config.appVersion, manifest.app.version],
    ["sourceRevision", config.sourceRevision, manifest.source.revision],
    ["buildCreatedAt", config.buildCreatedAt, manifest.source.createdAt],
    ["webContainerImage", config.webContainerImage, manifest.web.image],
    ["runtimeContainerImage", config.runtimeContainerImage, manifest.runtime.image],
    ["dshVersion", config.dshVersion, manifest.runtime.dshVersion],
    ["socketBundleVersion", config.socketBundleVersion, manifest.runtime.socketVersion],
    ["uvVersion", config.uvVersion, manifest.runtime.uvVersion],
  ];
  const mismatch = mismatches.find(([, actual, expected]) => actual !== expected);
  if (mismatch) throw readinessFailure("release_manifest_mismatch", { field: mismatch[0] });
  const runtimePolicy = runtimeReleasePolicyError(config);
  if (runtimePolicy) throw readinessFailure(runtimePolicy.code, { field: runtimePolicy.field });

  return {
    required: Boolean(config.production),
    tracked: true,
    releaseId: manifest.app.releaseId,
    appVersion: manifest.app.version,
    revision: manifest.source.revision.slice(0, 12),
    createdAt: manifest.source.createdAt,
    skills: manifest.skills.length,
    images: 2,
    source: config.releaseManifestSource,
  };
}

function assertPositiveIntegerLimit(config, field) {
  const value = Number(config[field]);
  if (!Number.isFinite(value) || value <= 0 || !Number.isInteger(value)) {
    throw readinessFailure("resource_limit_invalid", { field });
  }
  return value;
}

function assertPositiveDockerCpuLimit(config, field) {
  const raw = String(config[field] ?? "").trim();
  const value = Number(raw);
  if (!raw || !Number.isFinite(value) || value <= 0) {
    throw readinessFailure("resource_limit_invalid", { field });
  }
  return raw;
}

function assertDockerMemoryLimit(config, field) {
  const raw = String(config[field] ?? "").trim();
  if (!/^[1-9]\d*[bBkKmMgG]?$/.test(raw)) {
    throw readinessFailure("resource_limit_invalid", { field });
  }
  return raw;
}

function readinessResources(config) {
  const summary = {
    production: Boolean(config.production),
    maxFileBytes: config.maxFileBytes,
    maxProjectBytes: config.maxProjectBytes,
    maxConcurrentTasks: config.maxConcurrentTasks,
    maxQueuedTasks: config.maxQueuedTasks,
    maxRuntimeProxyConnections: config.maxRuntimeProxyConnections,
    runtimeQuotaCheckIntervalMs: config.runtimeQuotaCheckIntervalMs,
  };
  if (!config.production) return summary;

  const positiveIntegerFields = [
    "maxJsonBytes",
    "maxFileBytes",
    "maxProjectBytes",
    "maxWorkspaceScanEntries",
    "maxArchiveEntries",
    "maxArchiveBytes",
    "maxProjectUsageScanEntries",
    "maxLogReadBytes",
    "maxLogFileBytes",
    "rateLimitWindowMs",
    "rateLimitMaxRequests",
    "authRateLimitWindowMs",
    "authRateLimitMaxRequests",
    "commandRateLimitWindowMs",
    "commandRateLimitMaxRequests",
    "maxConcurrentCommands",
    "maxConcurrentTasks",
    "maxConcurrentTasksPerProject",
    "maxQueuedTasks",
    "maxQueuedTasksPerProject",
    "commandTimeoutMs",
    "runtimeProxyConnectTimeoutMs",
    "runtimeProxyRequestTimeoutMs",
    "runtimeControllerTimeoutMs",
    "runtimeControllerPollMs",
    "runtimeIdleTimeoutMs",
    "runtimeIdleYieldAfterMs",
    "runtimeQuotaCheckIntervalMs",
    "maxRuntimeProxyConnections",
    "maxRuntimeProxyConnectionsPerProject",
    ...(config.runtimeCapacityMode === "adaptive" ? [] : ["maxRunningRuntimes", "maxRunningRuntimesPerUser"]),
  ];
  const values = Object.fromEntries(positiveIntegerFields.map((field) => [field, assertPositiveIntegerLimit(config, field)]));

  if (values.maxFileBytes > values.maxProjectBytes) {
    throw readinessFailure("resource_limit_inconsistent", { field: "maxFileBytes", maximum: "maxProjectBytes" });
  }
  if (values.maxQueuedTasksPerProject > values.maxQueuedTasks) {
    throw readinessFailure("resource_limit_inconsistent", { field: "maxQueuedTasksPerProject", maximum: "maxQueuedTasks" });
  }
  if (values.maxRuntimeProxyConnectionsPerProject > values.maxRuntimeProxyConnections) {
    throw readinessFailure("resource_limit_inconsistent", {
      field: "maxRuntimeProxyConnectionsPerProject",
      maximum: "maxRuntimeProxyConnections",
    });
  }
  if (config.runtimeCapacityMode !== "adaptive" && values.maxRunningRuntimesPerUser > values.maxRunningRuntimes) {
    throw readinessFailure("resource_limit_inconsistent", { field: "maxRunningRuntimesPerUser", maximum: "maxRunningRuntimes" });
  }

  const usesDockerRuntime = config.runtimeMode === "kernel" && config.runtimeSandboxMode === "docker";
  if (usesDockerRuntime) {
    assertPositiveIntegerLimit(config, "runtimePidsLimit");
    assertPositiveDockerCpuLimit(config, "runtimeCpuLimit");
    assertDockerMemoryLimit(config, "runtimeMemoryLimit");
  }

  return summary;
}

function isPathInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function assertBackupPathNoSymlink(backupDir, options = {}) {
  const allowMissingTail = Boolean(options.allowMissingTail);
  const missingCode = options.missingCode ?? "backup_dir_unavailable";
  const symlinkCode = options.symlinkCode ?? "backup_dir_symlink";
  const full = path.resolve(backupDir);
  const parsed = path.parse(full);
  const parts = path.relative(parsed.root, full).split(path.sep).filter(Boolean);
  let current = parsed.root;
  for (const part of parts) {
    current = path.join(current, part);
    let stat;
    try {
      stat = await fsp.lstat(current);
    } catch (err) {
      if (err?.code === "ENOENT" && allowMissingTail) return;
      if (err?.code === "ENOENT") throw readinessFailure(missingCode);
      throw err;
    }
    if (stat.isSymbolicLink()) {
      throw readinessFailure(symlinkCode);
    }
  }
}

export async function readinessBackup(config, database = null) {
  const mode = String(config.backupMode ?? "disabled").trim().toLowerCase();
  const summary = {
    production: Boolean(config.production),
    mode,
    restoreDrill: Boolean(config.restoreDrillAck),
  };
  if (!config.production) return { ...summary, required: false };

  if (!mode || mode === "disabled") {
    throw readinessFailure("backup_not_configured");
  }
  if (!["local", "external"].includes(mode)) {
    throw readinessFailure("backup_mode_invalid", { mode });
  }

  if (mode === "external") {
    if (!config.backupExternalAck) throw readinessFailure("backup_external_unconfirmed");
    if (!config.restoreDrillAck) throw readinessFailure("restore_drill_unconfirmed");
    // The two acknowledgements say where the backups go; they are not evidence that one happened (E2 D4, 2026-12-11: this mode
    // was green on two flags). Where the data is in PostgreSQL, its host receipt is that evidence — the last successful backup
    // and the last restore drill, each within the allowed age, verified by postgresBackupReadiness — and an external deployment
    // without one is not known to be backed up.
    const postgres = await postgresBackupReadiness(config, database);
    if (postgres.required && postgres.configured === false) throw readinessFailure("backup_external_unverified");
    return { ...summary, external: true, postgres,
      ...(config.vcrEnabled ? { vcr: await vcrBackupReadiness(config) } : {}),
      ...(await openVikingBackupNotice(config)) };
  }

  const backupDir = String(config.backupDir ?? "").trim();
  if (!backupDir) throw readinessFailure("backup_dir_missing");
  if (!path.isAbsolute(backupDir)) throw readinessFailure("backup_dir_not_absolute");
  if (isPathInside(config.dataDir, backupDir)) throw readinessFailure("backup_dir_inside_data_dir");

  const retentionDays = Number(config.backupRetentionDays);
  if (!Number.isSafeInteger(retentionDays) || retentionDays <= 0) {
    throw readinessFailure("backup_retention_invalid");
  }
  if (!config.backupPassphraseConfigured) {
    throw readinessFailure("backup_encryption_missing");
  }
  if (!config.restoreDrillAck) throw readinessFailure("restore_drill_unconfirmed");

  await assertBackupPathNoSymlink(backupDir, { allowMissingTail: true });
  await assertBackupPathNoSymlink(backupDir);
  let stat;
  try {
    stat = await fsp.lstat(backupDir);
  } catch {
    throw readinessFailure("backup_dir_unavailable");
  }
  if (stat.isSymbolicLink()) throw readinessFailure("backup_dir_symlink");
  if (!stat.isDirectory()) throw readinessFailure("backup_dir_not_directory");
  try {
    await fsp.access(backupDir, fs.constants.R_OK);
  } catch {
    throw readinessFailure("backup_dir_unavailable");
  }

  const intervalSeconds = Number(config.backupIntervalSeconds);
  const graceSeconds = Number(config.backupHealthGraceSeconds);
  if (!Number.isSafeInteger(intervalSeconds) || intervalSeconds < 60) {
    throw readinessFailure("backup_interval_invalid");
  }
  if (!Number.isSafeInteger(graceSeconds) || graceSeconds < 60) {
    throw readinessFailure("backup_health_grace_invalid");
  }
  const stateFile = String(config.backupStateFile ?? "").trim();
  if (!stateFile || !path.isAbsolute(stateFile) || !isPathInside(backupDir, stateFile) || stateFile === backupDir) {
    throw readinessFailure("backup_state_path_invalid");
  }
  await assertBackupPathNoSymlink(stateFile, {
    missingCode: "backup_state_missing",
    symlinkCode: "backup_state_symlink",
  });
  let stateStat;
  try {
    stateStat = await fsp.lstat(stateFile);
  } catch {
    throw readinessFailure("backup_state_missing");
  }
  if (stateStat.isSymbolicLink()) throw readinessFailure("backup_state_symlink");
  if (!stateStat.isFile() || stateStat.size <= 0 || stateStat.size > 64 * 1024) {
    throw readinessFailure("backup_state_invalid");
  }
  const stateHandle = await fsp.open(stateFile, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!stateHandle) throw readinessFailure("backup_state_unavailable");
  let backupState;
  try {
    backupState = JSON.parse(await stateHandle.readFile("utf8"));
  } catch {
    throw readinessFailure("backup_state_invalid");
  } finally {
    await stateHandle.close();
  }
  if (!backupState || typeof backupState !== "object" || Array.isArray(backupState) || backupState.schemaVersion !== 1) {
    throw readinessFailure("backup_state_invalid");
  }
  if (backupState.status !== "healthy") throw readinessFailure("backup_scheduler_unhealthy");
  const lastSuccess = Date.parse(backupState.lastSuccessAt ?? "");
  const lastDrill = Date.parse(backupState.lastDrillAt ?? "");
  const now = Date.now();
  if (!Number.isFinite(lastSuccess) || lastSuccess > now + 5 * 60_000) {
    throw readinessFailure("backup_state_invalid");
  }
  if (now - lastSuccess > (intervalSeconds + graceSeconds) * 1000) {
    throw readinessFailure("backup_scheduler_stale");
  }
  if (!Number.isFinite(lastDrill) || lastDrill > now + 5 * 60_000) {
    throw readinessFailure("backup_restore_drill_missing");
  }

  // What the last cycle recorded about the data it copied, as counts: files that
  // changed while they were read and entries that went away (a product is never
  // quiescent), links a run made, entries an archive cannot carry. Information
  // for the operator, never a failure and never a name: this answers anyone who
  // asks `/api/ready`, and a number from a hand-edited or older state file that
  // is not one reads as unknown.
  const recorded = (/** @type {unknown} */ value) => (Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : null);
  return {
    ...summary,
    retentionDays,
    encrypted: true,
    schedulerHealthy: true,
    lastBackup: {
      changedRecorded: recorded(backupState.lastChangedRecorded),
      omittedRecorded: recorded(backupState.lastOmittedRecorded),
      linksRecorded: recorded(backupState.lastLinksRecorded),
    },
    postgres: await postgresBackupReadiness(config, database),
    ...(config.vcrEnabled ? { vcr: await vcrBackupReadiness(config) } : {}),
    ...(await openVikingBackupNotice(config)),
  };
}

/** The engine volume's copy (`openVikingBackupReadiness.mjs`), when the engine is this deployment's: a notice, never a
 *  failure of the backup check. @param {Record<string, any>} config */
async function openVikingBackupNotice(config) {
  return selectedMemoryIndexProvider(config) === "openviking" ? { openviking: await openVikingBackupReadiness(config) } : {};
}

async function inspectRuntimeImage(config, runtimeManager) {
  let imageId;
  let kernelVersion;
  let uvVersion;
  if (runtimeManager.usesRuntimeController()) {
    let image;
    try {
      image = await runtimeManager.inspectRuntimeImage();
    } catch (error) {
      throw readinessFailure(error?.code ?? "runtime_image_unavailable");
    }
    ({ imageId, kernelVersion, uvVersion } = image);
  } else {
    // The kernel-neutral label, which is the only one the runtime image
    // publishes. This used to read a kernel-specific one as well
    // (`io.open-science.opencode.version`), which the DSH image does not carry,
    // so production readiness failed `runtime_image_metadata_missing` on every
    // DSH deployment: a check that could not survive the kernel it was gating.
    const format = [
      "{{.Id}}",
      '{{index .Config.Labels "io.open-science.runtime.version"}}',
      '{{index .Config.Labels "io.open-science.uv.version"}}',
    ].join("|");
    const image = spawnSync(
      config.runtimeContainerBin,
      ["image", "inspect", "--format", format, config.runtimeContainerImage],
      { encoding: "utf8", timeout: 5_000 },
    );
    if (image.status !== 0) throw readinessFailure("runtime_image_unavailable");
    const [id, neutralVersion, uv] = image.stdout.trim().split("|");
    imageId = id;
    kernelVersion = neutralVersion;
    uvVersion = uv;
  }
  if (!config.production) return { imageLocal: true, imageVerified: false };

  if (!imageId || !kernelVersion || !uvVersion) {
    throw readinessFailure("runtime_image_metadata_missing");
  }
  const recorded = config.releaseManifest?.runtime;
  if (!recorded) throw readinessFailure("release_manifest_missing");
  const mismatch = [
    ["imageId", imageId, recorded.imageId],
    ["kernelVersion", kernelVersion, recorded.dshVersion],
    ["uvVersion", uvVersion, recorded.uvVersion],
  ].find(([, actual, expected]) => actual !== expected);
  if (mismatch) throw readinessFailure("runtime_image_provenance_mismatch", { field: mismatch[0] });
  return { imageLocal: true, imageVerified: true };
}

async function readinessRuntime(config, runtimeManager) {
  // Which kernel this deployment is on and at which version, reported on every
  // branch. There is one kernel now, but "what am I actually running" is still
  // a question an operator must be able to answer without reading env files.
  //
  // `capabilitySkillsDir` rides along because it is a setting a paired
  // evaluation declares about the deployment it ran on and cannot set over
  // HTTP. Without it in readiness the harness could only write the word
  // "declaredOnly" in its report, which reads like a result and is an
  // admission that nobody checked.
  // The threshold and the request-size guard are what a launched runtime is
  // given (runtimeCompactionSettings), read back here so a lever set in .env
  // can be seen to have reached the launch plan.
  const compaction = runtimeCompactionSettings(config);
  const kernel = {
    kernel: RUNTIME_KERNEL_NAME,
    kernelVersion: config.dshVersion,
    compactionThresholdRatio: compaction.config.thresholdRatio,
    compactionMaxRequestBytes: compaction.maxRequestBytes,
    capabilitySkillsDir: RUNTIME_CAPABILITY_SKILLS_DIR,
  };
  // The kernel's browser application is this product's session surface, so a
  // production deployment that switches it on and leaves it unaddressable has
  // no session surface at all -- and would say nothing about it. Both halves
  // are required: a listener on an arbitrary free port is unreachable from the
  // outside, and a page that cannot name the origin cannot frame it.
  if (config.production && config.runtimeUiProxyEnabled) {
    if (!Number(config.runtimeUiPort)) throw readinessFailure("runtime_ui_port_required");
    if (!originFor(config.runtimeUiPublicOrigin)) throw readinessFailure("runtime_ui_public_origin_required");
    assertRuntimeUiFrameConfiguration(config);
  }
  if (config.runtimeMode === "mock") {
    if (config.production && !config.allowMockRuntime) throw readinessFailure("runtime_mock_forbidden");
    return { mode: "mock", sandboxMode: "mock", explicit: Boolean(config.allowMockRuntime), ...kernel };
  }
  if (config.runtimeMode !== "kernel") {
    throw readinessFailure("runtime_mode_invalid");
  }
  // rt: an AgentBay deployment has no container on this host and no runtime
  // controller to ask; its provider states what it needs (plan §3.1 #1).
  if (config.runtimeProvider === "agentbay") {
    try {
      return { mode: "kernel", ...(await runtimeManager.provider.readiness()), ...kernel };
    } catch (error) {
      throw readinessFailure(error?.code ?? "agentbay_unconfigured");
    }
  }
  if (config.runtimeSandboxMode === "docker") {
    if (!config.runtimeContainerBin) throw readinessFailure("runtime_container_bin_missing");
    if (!config.runtimeContainerImage) throw readinessFailure("runtime_container_image_missing");
    const transport = String(config.runtimeTransport ?? "").trim().toLowerCase();
    if (transport !== "unix") throw readinessFailure("runtime_transport_invalid");
    try {
      runtimeManager.assertDockerControlBoundary();
    } catch (error) {
      throw readinessFailure(error?.code ?? "runtime_controller_required");
    }
    if (config.runtimeDataVolume) {
      try {
        assertDockerVolumeName(config.runtimeDataVolume);
      } catch {
        throw readinessFailure("runtime_data_volume_invalid");
      }
      if (transport !== "unix") throw readinessFailure("runtime_transport_volume_mismatch");
    }
    if (!config.allowRuntimeHostNetwork && runtimeNetworkUsesHostOrContainer(config.runtimeNetworkMode)) {
      throw readinessFailure("runtime_network_forbidden");
    }
    const networkRequiresEgress = runtimeNetworkRequiresEgressOptIn(
      config.runtimeNetworkMode,
      config.runtimeInternalNetworkName,
    );
    if (
      config.production &&
      networkRequiresEgress &&
      !config.allowRuntimeNetworkEgress
    ) {
      throw readinessFailure("runtime_network_egress_forbidden");
    }
    if (config.production && networkRequiresEgress && !config.runtimeNetworkEgressPolicyAck) {
      throw readinessFailure("runtime_network_egress_policy_unconfirmed");
    }
    const network = {
      networkMode: config.runtimeNetworkMode,
      networkEgress: networkRequiresEgress ? "explicitly_allowed" : "disabled",
      networkPolicy: networkRequiresEgress
        ? config.production
          ? "acknowledged"
          : "development_only"
        : "not_required",
    };
    try {
      await runtimeManager.assertDockerSupport();
    } catch (error) {
      throw readinessFailure(error?.code ?? "runtime_docker_unavailable");
    }
    // The controller builds its own launch plans from its own release
    // manifest. One with no manifest, or an unreadable one, no longer refuses
    // a launch (owner ruling 2026-10-04: a record is evidence, not a gate on a
    // user's work), so this is where it is reported: readiness fails with the
    // controller's own code, which is what holds `host-release-switch.sh`.
    const controllerRelease = runtimeManager.controllerReleaseManifest;
    if (controllerRelease && controllerRelease.ok === false) {
      throw readinessFailure(String(controllerRelease.code ?? "release_manifest_missing"));
    }
    const controlPlane = runtimeManager.usesRuntimeController() ? "controller_socket" : "direct_override";
    const capacity = config.runtimeCapacityMode === "adaptive"
      ? { capacityMode: "adaptive", hostCapacity: runtimeManager.controllerHostCapacity }
      : {};
    if (config.runtimeRequireImageLocal) {
      const image = await inspectRuntimeImage(config, runtimeManager);
      return {
        mode: "kernel",
        sandboxMode: "docker",
        controlPlane,
        ...capacity,
        transport,
        dataMount: config.runtimeDataVolume ? "volume" : "bind",
        ...kernel,
        ...image,
        ...network,
      };
    }
    return {
      mode: "kernel",
      sandboxMode: "docker",
      controlPlane,
      ...capacity,
      transport,
      dataMount: config.runtimeDataVolume ? "volume" : "bind",
      imageLocal: false,
      imageCheck: "skipped",
      ...kernel,
      ...network,
    };
  }
  // No host mode: the kernel's EviMed composition lives in the runtime image,
  // so a host binary would serve a runtime that can satisfy nothing (see
  // `buildRuntimeLaunchPlan`). Readiness says so rather than passing a
  // deployment that would refuse at the first run.
  throw readinessFailure("runtime_sandbox_invalid");
}

async function serveStatic(req, res, config, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let candidate = await staticFileCandidate(config.staticDir, rel);
  if (!candidate || candidate.stat.isDirectory()) {
    // A build file is that file or nothing. A release renames every hashed
    // chunk, and a tab opened before it still asks for the old names: answered
    // with index.html (200, text/html), the browser refused the page's code on
    // its MIME type and the router swapped the whole shell for its English
    // error page (2026-09-23 plan §2.1). A 404 is what the shell's reload-once
    // handler expects. Every other path keeps the single-page fallback, and the
    // rule is the directory rather than a file extension, because routes such
    // as /app/runs/:id/files/deliverables/report.md end in one.
    if (rel === "assets" || rel.startsWith("assets/")) {
      throw new HttpError(404, "not_found", "Static asset not found.");
    }
    candidate = await staticFileCandidate(config.staticDir, "index.html");
  }
  if (!candidate?.stat.isFile()) {
    throw new HttpError(404, "not_found", "Static asset not found.");
  }
  const { full, stat } = candidate;
  res.writeHead(200, {
    "Content-Type": mimeFor(full),
    "Content-Length": String(stat.size),
    "Cache-Control": path.basename(full) === "index.html" ? "no-cache" : "public, max-age=31536000, immutable",
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  fs.createReadStream(full).pipe(res);
}

async function staticFileCandidate(staticDir, rel) {
  const full = resolveScopedPath(staticDir, rel);
  try {
    await assertNoSymlinkPath(staticDir, full, {
      missingCode: "not_found",
      missingMessage: "Static asset not found.",
    });
    const stat = await fsp.stat(full);
    return { full, stat };
  } catch (err) {
    if (err instanceof HttpError && err.code === "not_found") return null;
    if (err?.code === "ENOENT") return null;
    throw err;
  }
}
