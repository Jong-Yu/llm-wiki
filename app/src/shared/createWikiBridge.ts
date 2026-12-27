import {
  VOC_CHANNELS,
  vocCaptureResultSchema,
  vocCaptureSchema,
  vocSubmitSchema,
  vocSubmitResultSchema,
} from '@contracts/voc.contract';
import {
  ADMIN_CHANNELS,
  adminCallResultSchema,
  adminCallSchema,
} from '@contracts/admin.contract';
import type { AdminCall, AdminCallResult } from '@contracts/admin.contract';
import type {
  VocCaptureRequest,
  VocCaptureResult,
  VocSubmitRequest,
  VocSubmitResult,
} from '@contracts/voc.contract';
import {
  SOURCE_VISUAL_PREVIEW_CHANNELS,
  sourceVisualPreviewRequestSchema,
  sourceVisualPreviewReleaseSchema,
  sourceVisualPreviewResultSchema,
  sourceVisualPreviewReleaseResultSchema,
} from '@contracts/sourceVisualPreviews.contract';
import type {
  SourceVisualPreviewRequest,
  SourceVisualPreviewResult,
  SourceVisualPreviewReleaseRequest,
  SourceVisualPreviewReleaseResult,
} from '@contracts/sourceVisualPreviews.contract';
import {
  REGISTRATION_DRAFT_CHANNELS,
  registrationDraftGetSchema,
  registrationDraftSaveSchema,
  registrationDraftClearSchema,
  registrationDraftResultSchema,
} from '@contracts/registrationDrafts.contract';
import type {
  RegistrationDraftGetRequest,
  RegistrationDraftSaveRequest,
  RegistrationDraftClearRequest,
  RegistrationDraftResult,
} from '@contracts/registrationDrafts.contract';
import {
  NOTIFICATION_CHANNELS,
  notificationApproveSchema,
  notificationContinueResultSchema,
  notificationContinueSchema,
  notificationDecideSchema,
  notificationDetailResultSchema,
  notificationInspectionResultSchema,
  notificationListResultSchema,
  notificationListSchema,
  notificationMarkReadSchema,
  notificationDismissSchema,
  notificationMutationResultSchema,
  notificationPageResultSchema,
  notificationPageSchema,
  notificationReadSchema,
  notificationReadStateResultSchema,
  notificationCorrectSchema,
  notificationRetryPageSchema,
  notificationRetryPageResultSchema,
  notificationRecoverImagesSchema,
  notificationRecoverImagesResultSchema,
  notificationCancelRetrySchema,
  notificationCancelRetryResultSchema,
} from '@contracts/notifications.contract';
import type {
  NotificationApproveRequest,
  NotificationContinueRequest,
  NotificationContinueResult,
  NotificationDecideRequest,
  NotificationDetailResult,
  NotificationInspectionResult,
  NotificationListRequest,
  NotificationListResult,
  NotificationMarkReadRequest,
  NotificationDismissRequest,
  NotificationMutationResult,
  NotificationPageRequest,
  NotificationPageResult,
  NotificationReadRequest,
  NotificationReadStateResult,
  NotificationCorrectRequest,
  NotificationRetryPageRequest,
  NotificationRetryPageResult,
  NotificationRecoverImagesRequest,
  NotificationRecoverImagesResult,
  NotificationCancelRetryRequest,
  NotificationCancelRetryResult,
} from '@contracts/notifications.contract';
import {
  DOCUMENT_TASK_CHANNELS,
  documentTaskCreateSchema,
  documentTaskSessionSchema,
  documentTaskReadSchema,
  documentTaskResultSchema,
  documentTaskListResultSchema,
  documentTaskDetailResultSchema,
} from '@contracts/documentTasks.contract';
import type {
  DocumentTaskCreateRequest,
  DocumentTaskSession,
  DocumentTaskReadRequest,
  DocumentTaskResult,
  DocumentTaskListResult,
  DocumentTaskDetailResult,
} from '@contracts/documentTasks.contract';
import {
  UPDATE_CHANNELS,
  updateResultSchema,
} from '@contracts/update.contract';
import {
  TEMPLATES_CHANNELS,
  templateListRequestSchema,
  templateChooseFileSchema,
  templateDropFileSchema,
  templateReadRequestSchema,
  templateSaveRequestSchema,
  templateArchiveRequestSchema,
  templateOriginalRequestSchema,
  templatePrepareResultRequestSchema,
  templateDownloadResultRequestSchema,
  templateListResultSchema,
  templateDetailResultSchema,
  templateFileResultSchema,
  templatePreparedResultResultSchema,
  templateDownloadResultSchema,
  templateStarRequestSchema,
  templateStarResultSchema,
  templateThumbnailResultSchema,
} from '@contracts/templates.contract';
import type {
  TemplateListRequest,
  TemplateChooseFileRequest,
  TemplateDropFileRequest,
  TemplateReadRequest,
  TemplateSaveRequest,
  TemplateArchiveRequest,
  TemplateOriginalRequest,
  TemplatePrepareResultRequest,
  TemplateDownloadResultRequest,
  TemplateListResult,
  TemplateDetailResult,
  TemplateFileResult,
  TemplatePreparedResultResult,
  TemplateDownloadResult,
  TemplateStarRequest,
  TemplateStarResult,
  TemplateThumbnailResult,
} from '@contracts/templates.contract';
import type { UpdateResult } from '@contracts/update.contract';
import {
  FILE_EXPORT_CHANNELS,
  markdownExportRequestSchema,
  markdownExportResultSchema,
} from '@contracts/fileExports.contract';
import type {
  MarkdownExportRequest,
  MarkdownExportResult,
} from '@contracts/fileExports.contract';
import {
  KNOWLEDGE_COMPARISON_CHANNELS,
  parseKnowledgeComparisonPageResult,
  parseKnowledgeComparisonDetailResult,
} from '@contracts/knowledgeComparisons.contract';
import type {
  KnowledgeComparisonListRequest,
  KnowledgeComparisonReadRequest,
  KnowledgeComparisonRestartRequest,
  KnowledgeComparisonPageResult,
  KnowledgeComparisonDetailResult,
} from '@contracts/knowledgeComparisons.contract';
import {
  AI_SESSIONS_CHANNELS,
  parseAiSessionsResult,
} from '@contracts/aiSessions.contract';
import type {
  AiSessionsRequest,
  AiSessionsResult,
  TopicWikiStopRequest,
} from '@contracts/aiSessions.contract';
import {
  RECOVERY_CHANNELS,
  parseRecoveryResult,
} from '@contracts/recovery.contract';
import type {
  RecoveryRequest,
  RecoveryResult,
} from '@contracts/recovery.contract';
import {
  PROPOSAL_EXECUTION_CHANNELS,
  parseProposalExecutionResult,
} from '@contracts/proposalExecution.contract';
import type {
  ProposalExecutionStart,
  ProposalExecutionRead,
  ProposalExecutionCancel,
  ProposalExecutionResult,
} from '@contracts/proposalExecution.contract';
import {
  RUNTIME_CHANNELS,
  parseRuntimeResult,
} from '@contracts/runtime.contract';
import type {
  RuntimeRequest,
  RuntimeResult,
} from '@contracts/runtime.contract';
import {
  ANALYSIS_PROPOSALS_CHANNELS,
  parseAnalysisProposalResult,
} from '@contracts/analysisProposals.contract';
import type {
  AnalysisProposalRequest,
  AnalysisProposalResult,
} from '@contracts/analysisProposals.contract';
import {
  QUESTION_RUN_CHANNELS,
  parseQuestionDetailResult,
  parseQuestionLocalResult,
  parseQuestionPageResult,
  parseQuestionResumableResult,
  parseQuestionSearchTermsResult,
  parseQuestionWebSearchResult,
} from '@contracts/questionRuns.contract';
import type {
  QuestionCreateRequest,
  QuestionCreationReceiptRequest,
  QuestionListRequest,
  QuestionReadRequest,
  QuestionStartRequest,
  QuestionCancelRequest,
  QuestionDetailResult,
  QuestionLocalResult,
  QuestionPageResult,
  QuestionResumableRequest,
  QuestionResumableResult,
  QuestionSearchTermsRequest,
  QuestionSearchTermsResult,
  QuestionWebSearchRequest,
  QuestionWebSearchResult,
} from '@contracts/questionRuns.contract';
import {
  SOURCE_CONVERSION_CHANNELS,
  parseSourceConversionResult,
} from '@contracts/sourceConversion.contract';
import type {
  SourceConversionStartRequest,
  SourceConversionReadRequest,
  SourceConversionCancelRequest,
  SourceConversionResult,
} from '@contracts/sourceConversion.contract';
import {
  RESULT_DRAFT_CHANNELS,
  parseResultDraftResult,
} from '@contracts/resultDrafts.contract';
import type {
  ResultDraftRequest,
  ResultDraftResult,
} from '@contracts/resultDrafts.contract';
import {
  ARTIFACTS_CHANNELS,
  parseChooseArtifactFileResult,
  parseArtifactUploadResult,
  parseArtifactDownloadResult,
} from '@contracts/artifacts.contract';
import type {
  ChooseArtifactFileRequest,
  ChooseArtifactFileResult,
  ArtifactUploadRequest,
  ArtifactUploadResult,
  ArtifactDownloadRequest,
  ArtifactDownloadResult,
} from '@contracts/artifacts.contract';
import {
  KNOWLEDGE_CHANNELS,
  parseDocumentKnowledgeResult,
} from '@contracts/knowledge.contract';
import type {
  DocumentKnowledgeRequest,
  DocumentKnowledgeResult,
} from '@contracts/knowledge.contract';
import {
  WORKSPACE_CHANNELS,
  parseWorkspaceResult,
} from '@contracts/workspace.contract';
import type {
  WorkspaceRequest,
  WorkspaceResult,
} from '@contracts/workspace.contract';
import {
  ANALYSIS_CHANNELS,
  parseAnalysisDetailResult,
  parseAnalysisExecutionInspectionResult,
  parseAnalysisPageResult,
} from '@contracts/analysis.contract';
import type {
  AnalysisCancelRequest,
  AnalysisExecuteRequest,
  AnalysisExecutionInspectionResult,
  AnalysisDetailResult,
  AnalysisListRequest,
  AnalysisPageResult,
  AnalysisReadRequest,
  AnalysisStartRequest,
} from '@contracts/analysis.contract';
import {
  SOURCE_CHANNELS,
  parseChooseSourceFileResult,
  parseSourceRegistrationResult,
  parseSourceVersionsResult,
  parseSourceDownloadResult,
} from '@contracts/sources.contract';
import type {
  SourcesBridge,
  SourceChooseRequest,
  SourceRegistrationRequest,
  SourceReceiptRequest,
  ChooseSourceFileResult,
  SourceRegistrationResult,
  SourceVersionsRequest,
  SourceVersionsResult,
  SourceDownloadRequest,
  SourceDownloadResult,
} from '@contracts/sources.contract';
import {
  IPC_CHANNELS,
  parseGetAppInfoResult,
  parseRelaunchAppResult,
} from '@contracts/app.contract';
import type {
  GetAppInfoResult,
  RelaunchAppResult,
  WikiBridge,
} from '@contracts/app.contract';
import {
  ATTACHMENT_CHANNELS,
  attachmentPickRequestSchema,
  attachmentPickResultSchema,
} from '@contracts/attachments.contract';
import type {
  AttachmentBridge,
  AttachmentPickRequest,
  AttachmentPickResult,
} from '@contracts/attachments.contract';
import type {
  ConnectRequest,
  AccountRequest,
  ConnectionResult,
  RememberedAccount,
  AccountHint,
  WorkspaceCounts,
  SelectWorkspaceRequest,
} from '@contracts/connection.contract';
import {
  CONNECTION_CHANNELS,
  parseConnectionResult,
  parseRememberedAccount,
} from '@contracts/connection.contract';
import {
  DOCUMENT_CHANNELS,
  parseDocumentContentResult,
  parseDocumentListResult,
  parseSourcePreviewResult,
} from '@contracts/documents.contract';
import type {
  DocumentContentRequest,
  DocumentContentResult,
  DocumentListRequest,
  DocumentListResult,
  SourcePreviewRequest,
  SourcePreviewResult,
} from '@contracts/documents.contract';

/** 전송 방식과 무관하게 기존 채널·응답 검사를 유지하는 공개 연결 함수를 만듭니다. */
export function createWikiBridge(
  invoke: (channel: string, ...args: unknown[]) => Promise<unknown>,
  drop?: AttachmentBridge['drop'],
): WikiBridge {
  return {
    admin: {
      call: async (request: AdminCall): Promise<AdminCallResult> =>
        adminCallResultSchema.parse(
          await invoke(ADMIN_CHANNELS.call, adminCallSchema.parse(request)),
        ),
    },
    voc: {
      submit: async (request: VocSubmitRequest): Promise<VocSubmitResult> =>
        vocSubmitResultSchema.parse(
          await invoke(VOC_CHANNELS.submit, vocSubmitSchema.parse(request)),
        ),
      capture: async (request: VocCaptureRequest): Promise<VocCaptureResult> =>
        vocCaptureResultSchema.parse(
          await invoke(VOC_CHANNELS.capture, vocCaptureSchema.parse(request)),
        ),
    },
    templates: {
      list: async (request: TemplateListRequest): Promise<TemplateListResult> =>
        templateListResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.list,
            templateListRequestSchema.parse(request),
          ),
        ),
      read: async (
        request: TemplateReadRequest,
      ): Promise<TemplateDetailResult> =>
        templateDetailResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.read,
            templateReadRequestSchema.parse(request),
          ),
        ),
      chooseFile: async (
        request: TemplateChooseFileRequest,
      ): Promise<TemplateFileResult> =>
        templateFileResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.chooseFile,
            templateChooseFileSchema.parse(request),
          ),
        ),
      dropFile: async (
        request: TemplateDropFileRequest,
      ): Promise<TemplateFileResult> =>
        templateFileResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.dropFile,
            templateDropFileSchema.parse(request),
          ),
        ),
      save: async (
        request: TemplateSaveRequest,
      ): Promise<TemplateDetailResult> =>
        templateDetailResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.save,
            templateSaveRequestSchema.parse(request),
          ),
        ),
      archive: async (
        request: TemplateArchiveRequest,
      ): Promise<TemplateDetailResult> =>
        templateDetailResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.archive,
            templateArchiveRequestSchema.parse(request),
          ),
        ),
      downloadOriginal: async (
        request: TemplateOriginalRequest,
      ): Promise<TemplateDownloadResult> =>
        templateDownloadResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.downloadOriginal,
            templateOriginalRequestSchema.parse(request),
          ),
        ),
      prepareResult: async (
        request: TemplatePrepareResultRequest,
      ): Promise<TemplatePreparedResultResult> =>
        templatePreparedResultResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.prepareResult,
            templatePrepareResultRequestSchema.parse(request),
          ),
        ),
      downloadResult: async (
        request: TemplateDownloadResultRequest,
      ): Promise<TemplateDownloadResult> =>
        templateDownloadResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.downloadResult,
            templateDownloadResultRequestSchema.parse(request),
          ),
        ),
      star: async (request: TemplateStarRequest): Promise<TemplateStarResult> =>
        templateStarResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.star,
            templateStarRequestSchema.parse(request),
          ),
        ),
      thumbnail: async (
        request: TemplateOriginalRequest,
      ): Promise<TemplateThumbnailResult> =>
        templateThumbnailResultSchema.parse(
          await invoke(
            TEMPLATES_CHANNELS.thumbnail,
            templateOriginalRequestSchema.parse(request),
          ),
        ),
    },
    update: {
      /** 업데이트 진행 상태를 조회하며 설치를 시작하지 않습니다. */
      getStatus: async (): Promise<UpdateResult> =>
        updateResultSchema.parse(await invoke(UPDATE_CHANNELS.status)),
      /** 이미 내려받은 업데이트만 설치하며 경로나 주소를 받지 않습니다. */
      install: async (): Promise<UpdateResult> =>
        updateResultSchema.parse(await invoke(UPDATE_CHANNELS.install)),
    },
    attachments: {
      ...(drop && { drop }),
      /** 파일 경로 없이 한도만 보내고, 파일은 앱이 연 선택 대화상자로만 고릅니다. */
      pick: async (
        request: AttachmentPickRequest,
      ): Promise<AttachmentPickResult> =>
        attachmentPickResultSchema.parse(
          await invoke(
            ATTACHMENT_CHANNELS.pick,
            attachmentPickRequestSchema.parse(request),
          ),
        ),
    },
    fileExports: {
      formats: ['md', 'txt', 'docx', 'pdf', 'xlsx', 'pptx'],
      /** 파일 경로 없이 현재 편집본과 접근 범위만 전달합니다. */
      exportMarkdown: async (
        request: MarkdownExportRequest,
      ): Promise<MarkdownExportResult> =>
        markdownExportResultSchema.parse(
          await invoke(
            FILE_EXPORT_CHANNELS.markdown,
            markdownExportRequestSchema.parse(request),
          ),
        ),
    },
    knowledgeComparisons: {
      /** 보관된 실행을 조회하며 새 대조를 시작하지 않습니다. */
      list: async (
        request: KnowledgeComparisonListRequest,
      ): Promise<KnowledgeComparisonPageResult> =>
        parseKnowledgeComparisonPageResult(
          await invoke(KNOWLEDGE_COMPARISON_CHANNELS.list, request),
        ),
      /** 후보·제외 근거와 현재 판본 상태를 확인합니다. */
      read: async (
        request: KnowledgeComparisonReadRequest,
      ): Promise<KnowledgeComparisonDetailResult> =>
        parseKnowledgeComparisonDetailResult(
          await invoke(KNOWLEDGE_COMPARISON_CHANNELS.read, request),
        ),
      /** 확인한 실행을 기준으로 검색·대조만 새로 시작합니다. */
      restart: async (
        request: KnowledgeComparisonRestartRequest,
      ): Promise<KnowledgeComparisonDetailResult> =>
        parseKnowledgeComparisonDetailResult(
          await invoke(KNOWLEDGE_COMPARISON_CHANNELS.restart, request),
        ),
      /** 선택한 로컬 실행만 중단하고 저장 이력은 유지합니다. */
      stopLocal: async (
        request: KnowledgeComparisonReadRequest,
      ): Promise<KnowledgeComparisonDetailResult> =>
        parseKnowledgeComparisonDetailResult(
          await invoke(KNOWLEDGE_COMPARISON_CHANNELS.stopLocal, request),
        ),
    },
    aiSessions: {
      /** 현재 범위의 실행 상태와 계정 한도를 읽기만 합니다. */
      read: async (request: AiSessionsRequest): Promise<AiSessionsResult> =>
        parseAiSessionsResult(await invoke(AI_SESSIONS_CHANNELS.read, request)),
      /** 사용자가 고른 위키 정리만 멈춥니다. */
      stopTopicWiki: async (request: TopicWikiStopRequest): Promise<boolean> =>
        (await invoke(AI_SESSIONS_CHANNELS.stopTopicWiki, request)) === true,
    },
    recovery: {
      /** 현재 인증 범위의 보호 복구 자료만 전달합니다. */
      execute: async (request: RecoveryRequest): Promise<RecoveryResult> =>
        parseRecoveryResult(await invoke(RECOVERY_CHANNELS.execute, request)),
    },
    proposalExecution: {
      /** 명시한 현재 후보 기준으로 개인 재추출을 실행합니다. */
      start: async (
        request: ProposalExecutionStart,
      ): Promise<ProposalExecutionResult> =>
        parseProposalExecutionResult(
          await invoke(PROPOSAL_EXECUTION_CHANNELS.start, request),
        ),
      /** 기존 실행의 결과만 조회합니다. */
      read: async (
        request: ProposalExecutionRead,
      ): Promise<ProposalExecutionResult> =>
        parseProposalExecutionResult(
          await invoke(PROPOSAL_EXECUTION_CHANNELS.read, request),
        ),
      /** 지정한 실행만 중단합니다. */
      cancel: async (
        request: ProposalExecutionCancel,
      ): Promise<ProposalExecutionResult> =>
        parseProposalExecutionResult(
          await invoke(PROPOSAL_EXECUTION_CHANNELS.cancel, request),
        ),
    },
    runtime: {
      /** 한정된 환경 설정 요청만 전달합니다. */
      execute: async (request: RuntimeRequest): Promise<RuntimeResult> =>
        parseRuntimeResult(await invoke(RUNTIME_CHANNELS.execute, request)),
    },
    analysisProposals: {
      /** 조회·전체 추출 결과 제출·검증·명시 적용을 한정된 채널로 전달합니다. */
      execute: async (
        request: AnalysisProposalRequest,
      ): Promise<AnalysisProposalResult> =>
        parseAnalysisProposalResult(
          await invoke(ANALYSIS_PROPOSALS_CHANNELS.execute, request),
        ),
    },
    questionRuns: {
      /** 저장한 질문의 고정 기준으로 실행 요청만 만듭니다. */
      create: async (
        request: QuestionCreateRequest,
      ): Promise<QuestionDetailResult> =>
        parseQuestionDetailResult(
          await invoke(QUESTION_RUN_CHANNELS.create, request),
        ),
      /** 요청 결과 미확인은 재전송하지 않고 영수증으로 확인합니다. */
      creationReceipt: async (
        request: QuestionCreationReceiptRequest,
      ): Promise<QuestionDetailResult> =>
        parseQuestionDetailResult(
          await invoke(QUESTION_RUN_CHANNELS.creationReceipt, request),
        ),
      /** 실행 이력을 읽기만 합니다. */
      list: async (request: QuestionListRequest): Promise<QuestionPageResult> =>
        parseQuestionPageResult(
          await invoke(QUESTION_RUN_CHANNELS.list, request),
        ),
      /** 진행 표시와 실제 저장 답변을 분리해 조회합니다. */
      read: async (
        request: QuestionReadRequest,
      ): Promise<QuestionDetailResult> =>
        parseQuestionDetailResult(
          await invoke(QUESTION_RUN_CHANNELS.read, request),
        ),
      /** 실행 중 본문은 서버 재조회 없이 main의 현재 미저장 상태만 읽습니다. */
      readLocal: async (
        request: QuestionReadRequest,
      ): Promise<QuestionLocalResult> =>
        parseQuestionLocalResult(
          await invoke(QUESTION_RUN_CHANNELS.readLocal, request),
        ),
      /** 명시 동작에서만 개인 CLI를 시작합니다. */
      start: async (
        request: QuestionStartRequest,
      ): Promise<QuestionDetailResult> =>
        parseQuestionDetailResult(
          await invoke(QUESTION_RUN_CHANNELS.start, request),
        ),
      /** 현재 질문 실행의 취소 의도를 전달합니다. */
      cancel: async (
        request: QuestionCancelRequest,
      ): Promise<QuestionDetailResult> =>
        parseQuestionDetailResult(
          await invoke(QUESTION_RUN_CHANNELS.cancel, request),
        ),
      /** 이 PC에 이어 갈 AI 세션이 있는지 읽기만 확인합니다. */
      resumable: async (
        request: QuestionResumableRequest,
      ): Promise<QuestionResumableResult> =>
        parseQuestionResumableResult(
          await invoke(QUESTION_RUN_CHANNELS.resumable, request),
        ),
      /** 질문 문장을 검색어로 풀어 오며 실패하면 빈 목록입니다. */
      searchTerms: async (
        request: QuestionSearchTermsRequest,
      ): Promise<QuestionSearchTermsResult> =>
        parseQuestionSearchTermsResult(
          await invoke(QUESTION_RUN_CHANNELS.searchTerms, request),
        ),
      /** 선택한 질문의 외부 검색어만 조사하고 읽은 근거를 반환합니다. */
      webSearch: async (
        request: QuestionWebSearchRequest,
      ): Promise<QuestionWebSearchResult> =>
        parseQuestionWebSearchResult(
          await invoke(QUESTION_RUN_CHANNELS.webSearch, request),
        ),
    },
    sourceVisualPreviews: {
      read: async (
        request: SourceVisualPreviewRequest,
      ): Promise<SourceVisualPreviewResult> =>
        sourceVisualPreviewResultSchema.parse(
          await invoke(
            SOURCE_VISUAL_PREVIEW_CHANNELS.read,
            sourceVisualPreviewRequestSchema.parse(request),
          ),
        ),
      release: async (
        request: SourceVisualPreviewReleaseRequest,
      ): Promise<SourceVisualPreviewReleaseResult> =>
        sourceVisualPreviewReleaseResultSchema.parse(
          await invoke(
            SOURCE_VISUAL_PREVIEW_CHANNELS.release,
            sourceVisualPreviewReleaseSchema.parse(request),
          ),
        ),
    },
    notifications: {
      recoverImages: async (
        request: NotificationRecoverImagesRequest,
      ): Promise<NotificationRecoverImagesResult> =>
        notificationRecoverImagesResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.recoverImages,
            notificationRecoverImagesSchema.parse(request),
          ),
        ),
      correct: async (
        request: NotificationCorrectRequest,
      ): Promise<NotificationMutationResult> =>
        notificationMutationResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.correct,
            notificationCorrectSchema.parse(request),
          ),
        ),
      retryPage: async (
        request: NotificationRetryPageRequest,
      ): Promise<NotificationRetryPageResult> =>
        notificationRetryPageResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.retryPage,
            notificationRetryPageSchema.parse(request),
          ),
        ),
      cancelRetry: async (
        request: NotificationCancelRetryRequest,
      ): Promise<NotificationCancelRetryResult> =>
        notificationCancelRetryResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.cancelRetry,
            notificationCancelRetrySchema.parse(request),
          ),
        ),
      list: async (
        request: NotificationListRequest,
      ): Promise<NotificationListResult> =>
        notificationListResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.list,
            notificationListSchema.parse(request),
          ),
        ),
      read: async (
        request: NotificationReadRequest,
      ): Promise<NotificationDetailResult> =>
        notificationDetailResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.read,
            notificationReadSchema.parse(request),
          ),
        ),
      markRead: async (
        request: NotificationMarkReadRequest,
      ): Promise<NotificationReadStateResult> =>
        notificationReadStateResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.markRead,
            notificationMarkReadSchema.parse(request),
          ),
        ),
      dismiss: async (
        request: NotificationDismissRequest,
      ): Promise<NotificationReadStateResult> =>
        notificationReadStateResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.dismiss,
            notificationDismissSchema.parse(request),
          ),
        ),
      decide: async (
        request: NotificationDecideRequest,
      ): Promise<NotificationMutationResult> =>
        notificationMutationResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.decide,
            notificationDecideSchema.parse(request),
          ),
        ),
      approve: async (
        request: NotificationApproveRequest,
      ): Promise<NotificationMutationResult> =>
        notificationMutationResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.approve,
            notificationApproveSchema.parse(request),
          ),
        ),
      inspect: async (
        request: NotificationReadRequest,
      ): Promise<NotificationInspectionResult> =>
        notificationInspectionResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.inspect,
            notificationReadSchema.parse(request),
          ),
        ),
      continue: async (
        request: NotificationContinueRequest,
      ): Promise<NotificationContinueResult> =>
        notificationContinueResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.continue,
            notificationContinueSchema.parse(request),
          ),
        ),
      page: async (
        request: NotificationPageRequest,
      ): Promise<NotificationPageResult> =>
        notificationPageResultSchema.parse(
          await invoke(
            NOTIFICATION_CHANNELS.page,
            notificationPageSchema.parse(request),
          ),
        ),
    },
    registrationDrafts: {
      get: async (
        request: RegistrationDraftGetRequest,
      ): Promise<RegistrationDraftResult> =>
        registrationDraftResultSchema.parse(
          await invoke(
            REGISTRATION_DRAFT_CHANNELS.get,
            registrationDraftGetSchema.parse(request),
          ),
        ),
      save: async (
        request: RegistrationDraftSaveRequest,
      ): Promise<RegistrationDraftResult> =>
        registrationDraftResultSchema.parse(
          await invoke(
            REGISTRATION_DRAFT_CHANNELS.save,
            registrationDraftSaveSchema.parse(request),
          ),
        ),
      clear: async (
        request: RegistrationDraftClearRequest,
      ): Promise<RegistrationDraftResult> =>
        registrationDraftResultSchema.parse(
          await invoke(
            REGISTRATION_DRAFT_CHANNELS.clear,
            registrationDraftClearSchema.parse(request),
          ),
        ),
    },
    documentTasks: {
      create: async (
        request: DocumentTaskCreateRequest,
      ): Promise<DocumentTaskResult> =>
        documentTaskResultSchema.parse(
          await invoke(
            DOCUMENT_TASK_CHANNELS.create,
            documentTaskCreateSchema.parse(request),
          ),
        ),
      list: async (
        request: DocumentTaskSession,
      ): Promise<DocumentTaskListResult> =>
        documentTaskListResultSchema.parse(
          await invoke(
            DOCUMENT_TASK_CHANNELS.list,
            documentTaskSessionSchema.parse(request),
          ),
        ),
      read: async (
        request: DocumentTaskReadRequest,
      ): Promise<DocumentTaskDetailResult> =>
        documentTaskDetailResultSchema.parse(
          await invoke(
            DOCUMENT_TASK_CHANNELS.read,
            documentTaskReadSchema.parse(request),
          ),
        ),
    },
    sourceConversion: {
      /** 개인 변환을 명시 실행하고 원본 경로와 바이트는 공개하지 않습니다. */
      start: async (
        request: SourceConversionStartRequest,
      ): Promise<SourceConversionResult> =>
        parseSourceConversionResult(
          await invoke(SOURCE_CONVERSION_CHANNELS.start, request),
        ),
      /** 기존 변환과 저장 영수증만 읽습니다. */
      read: async (
        request: SourceConversionReadRequest,
      ): Promise<SourceConversionResult> =>
        parseSourceConversionResult(
          await invoke(SOURCE_CONVERSION_CHANNELS.read, request),
        ),
      /** 해당 변환 실행만 중단하고 저장된 보고는 유지합니다. */
      cancel: async (
        request: SourceConversionCancelRequest,
      ): Promise<SourceConversionResult> =>
        parseSourceConversionResult(
          await invoke(SOURCE_CONVERSION_CHANNELS.cancel, request),
        ),
    },
    resultDrafts: {
      /** 초안 편집과 명시 반영의 결과를 검증한 뒤 전달합니다. */
      execute: async (
        request: ResultDraftRequest,
      ): Promise<ResultDraftResult> =>
        parseResultDraftResult(
          await invoke(RESULT_DRAFT_CHANNELS.execute, request),
        ),
    },
    artifacts: {
      /** 파일 경로와 바이너리는 main에 두고 선택 결과만 받습니다. */
      chooseFile: async (
        request: ChooseArtifactFileRequest,
      ): Promise<ChooseArtifactFileResult> =>
        parseChooseArtifactFileResult(
          await invoke(ARTIFACTS_CHANNELS.chooseFile, request),
        ),
      /** 고정한 작업·추출 판본과 선택 파일을 한 번만 전송합니다. */
      upload: async (
        request: ArtifactUploadRequest,
      ): Promise<ArtifactUploadResult> =>
        parseArtifactUploadResult(
          await invoke(ARTIFACTS_CHANNELS.upload, request),
        ),
      /** 원본 바이트는 main에서 검사하고 사용자가 선택한 새 파일로 저장합니다. */
      download: async (
        request: ArtifactDownloadRequest,
      ): Promise<ArtifactDownloadResult> =>
        parseArtifactDownloadResult(
          await invoke(ARTIFACTS_CHANNELS.download, request),
        ),
    },
    knowledge: {
      /** 선택한 위키의 검증된 지식만 공개합니다. */
      read: async (
        request: DocumentKnowledgeRequest,
      ): Promise<DocumentKnowledgeResult> =>
        parseDocumentKnowledgeResult(
          await invoke(KNOWLEDGE_CHANNELS.read, request),
        ),
    },
    workspace: {
      /** 허용된 작업 이름과 입력만 전달하고 범용 HTTP 호출은 노출하지 않습니다. */
      execute: async (request: WorkspaceRequest): Promise<WorkspaceResult> =>
        parseWorkspaceResult(await invoke(WORKSPACE_CHANNELS.execute, request)),
    },
    analysis: {
      /** 기존 작업의 최신 실행 기준을 조회하며 실행은 하지 않습니다. */
      inspectExecution: async (
        request: AnalysisReadRequest,
      ): Promise<AnalysisExecutionInspectionResult> =>
        parseAnalysisExecutionInspectionResult(
          await invoke(ANALYSIS_CHANNELS.inspectExecution, request),
        ),
      /** 사용자가 확인한 작업 판본으로만 실행 또는 재개합니다. */
      execute: async (
        request: AnalysisExecuteRequest,
      ): Promise<AnalysisDetailResult> =>
        parseAnalysisDetailResult(
          await invoke(ANALYSIS_CHANNELS.execute, request),
        ),
      /** 기존 저장 결과를 유지하고 소유 로컬 프로세스만 중단합니다. */
      stopLocal: async (
        request: AnalysisReadRequest,
      ): Promise<AnalysisDetailResult> =>
        parseAnalysisDetailResult(
          await invoke(ANALYSIS_CHANNELS.stopLocal, request),
        ),
      /** 작업 목록은 조회만 하며 새 분석을 시작하지 않습니다. */
      list: async (request: AnalysisListRequest): Promise<AnalysisPageResult> =>
        parseAnalysisPageResult(await invoke(ANALYSIS_CHANNELS.list, request)),
      /** 사용자가 요청한 분석만 main의 제한된 실행기에 전달합니다. */
      start: async (
        request: AnalysisStartRequest,
      ): Promise<AnalysisDetailResult> =>
        parseAnalysisDetailResult(
          await invoke(ANALYSIS_CHANNELS.start, request),
        ),
      /** CLI 출력과 별도로 서버 저장 상태를 확인합니다. */
      read: async (
        request: AnalysisReadRequest,
      ): Promise<AnalysisDetailResult> =>
        parseAnalysisDetailResult(
          await invoke(ANALYSIS_CHANNELS.read, request),
        ),
      /** 저장된 결과를 지우지 않고 후속 실행만 중단합니다. */
      cancel: async (
        request: AnalysisCancelRequest,
      ): Promise<AnalysisDetailResult> =>
        parseAnalysisDetailResult(
          await invoke(ANALYSIS_CHANNELS.cancel, request),
        ),
    },
    sources: {
      /** 원본 저장 결과만 검증해 전달합니다. */
      download: async (
        request: SourceDownloadRequest,
      ): Promise<SourceDownloadResult> =>
        parseSourceDownloadResult(
          await invoke(SOURCE_CHANNELS.download, request),
        ),
      /** 현재 원본의 전체 불변 판본을 읽습니다. */
      versions: async (
        request: SourceVersionsRequest,
      ): Promise<SourceVersionsResult> =>
        parseSourceVersionsResult(
          await invoke(SOURCE_CHANNELS.versions, request),
        ),
      /** 파일 경로 대신 main이 발급한 선택 참조만 전달합니다. */
      chooseFile: async (
        request: SourceChooseRequest,
      ): Promise<ChooseSourceFileResult> =>
        parseChooseSourceFileResult(
          await invoke(SOURCE_CHANNELS.chooseFile, request),
        ),
      /** 원본 등록은 지정된 채널로 한 번만 전송하고 응답을 검사합니다. */
      register: async (
        request: SourceRegistrationRequest,
      ): Promise<SourceRegistrationResult> =>
        parseSourceRegistrationResult(
          await invoke(SOURCE_CHANNELS.register, request),
        ),
      /** 응답이 불확실할 때 원본을 다시 보내지 않고 본인 영수증을 조회합니다. */
      receipt: async (
        request: SourceReceiptRequest,
      ): Promise<SourceRegistrationResult> =>
        parseSourceRegistrationResult(
          await invoke(SOURCE_CHANNELS.receipt, request),
        ),
    } satisfies SourcesBridge,
    app: {
      /** 공개 앱 정보 응답을 검사한 뒤 renderer에 전달합니다. */
      getInfo: async (): Promise<GetAppInfoResult> => {
        const result: unknown = await invoke(IPC_CHANNELS.appGetInfo);
        return parseGetAppInfoResult(result);
      },
      /** 앱을 다시 엽니다. main이 같은 창의 요청인지 확인합니다. */
      relaunch: async (): Promise<RelaunchAppResult> =>
        parseRelaunchAppResult(await invoke(IPC_CHANNELS.appRelaunch)),
    },
    connection: {
      /** 가입·이름 로그인 입력만 main에 넘기고 토큰 없는 결과를 검사합니다. */
      authenticate: async (
        request: AccountRequest,
      ): Promise<ConnectionResult> =>
        parseConnectionResult(
          await invoke(CONNECTION_CHANNELS.authenticate, request),
        ),
      /** 사용자가 요청한 경우에만 저장 연결의 현재 권한을 다시 확인합니다. */
      restoreSaved: async (): Promise<ConnectionResult> =>
        parseConnectionResult(await invoke(CONNECTION_CHANNELS.restoreSaved)),
      /** 활성 연결과 별도로 OS 보호 저장의 자격증명을 삭제합니다. */
      forgetSaved: async (): Promise<ConnectionResult> =>
        parseConnectionResult(await invoke(CONNECTION_CHANNELS.forgetSaved)),
      /** 최근 계정 목록에서 이름·주소 한 쌍만 뺍니다. */
      forgetRecent: async (
        account: RememberedAccount,
      ): Promise<ConnectionResult> =>
        parseConnectionResult(
          await invoke(CONNECTION_CHANNELS.forgetRecent, account),
        ),
      /** 확인 중 표시에는 토큰 없는 계정 이름과 주소만 허용합니다. */
      accountHint: async (): Promise<AccountHint> => {
        const value: unknown = await invoke(CONNECTION_CHANNELS.accountHint);
        return value === null ? null : parseRememberedAccount(value);
      },
      /** 공간별 문서 수만 받습니다. 형식이 맞지 않는 값은 버립니다. */
      workspaceCounts: async (): Promise<WorkspaceCounts> => {
        const value: unknown = await invoke(
          CONNECTION_CHANNELS.workspaceCounts,
        );
        if (typeof value !== 'object' || value === null) return {};
        return Object.fromEntries(
          Object.entries(value).filter(
            ([key, count]: [string, unknown]): boolean =>
              key.length <= 64 &&
              Number.isSafeInteger(count) &&
              (count as number) >= 0,
          ),
        ) as WorkspaceCounts;
      },
      /** 서버 연결 요청과 비밀 없는 응답만 지정된 채널로 전달합니다. */
      connect: async (request: ConnectRequest): Promise<ConnectionResult> =>
        parseConnectionResult(
          await invoke(CONNECTION_CHANNELS.connect, request),
        ),
      /** main에 보관된 현재 연결의 공개 상태를 조회합니다. */
      getState: async (): Promise<ConnectionResult> =>
        parseConnectionResult(await invoke(CONNECTION_CHANNELS.getState)),
      /** 현재 토큰으로 소속을 다시 확인하고 비밀 없는 연결 상태만 전달합니다. */
      refreshAccess: async (): Promise<ConnectionResult> =>
        parseConnectionResult(await invoke(CONNECTION_CHANNELS.refreshAccess)),
      /** 선택한 공간·관점의 서버 재확인 결과를 전달합니다. */
      selectWorkspace: async (
        request: SelectWorkspaceRequest,
      ): Promise<ConnectionResult> =>
        parseConnectionResult(
          await invoke(CONNECTION_CHANNELS.selectWorkspace, request),
        ),
      /** main의 토큰과 선택 상태를 해제합니다. */
      disconnect: async (): Promise<ConnectionResult> =>
        parseConnectionResult(await invoke(CONNECTION_CHANNELS.disconnect)),
    },
    documents: {
      /** 현재 연결에서 선택한 범위의 목록만 검증된 응답으로 전달합니다. */
      list: async (request: DocumentListRequest): Promise<DocumentListResult> =>
        parseDocumentListResult(await invoke(DOCUMENT_CHANNELS.list, request)),
      /** 현재 선택 범위의 본문을 검사하고 원문의 공백과 개행을 보존합니다. */
      content: async (
        request: DocumentContentRequest,
      ): Promise<DocumentContentResult> =>
        parseDocumentContentResult(
          await invoke(DOCUMENT_CHANNELS.content, request),
        ),
      /** 불변 원본의 검증된 텍스트만 renderer에 공개합니다. */
      sourcePreview: async (
        request: SourcePreviewRequest,
      ): Promise<SourcePreviewResult> =>
        parseSourcePreviewResult(
          await invoke(DOCUMENT_CHANNELS.sourcePreview, request),
        ),
    },
  };
}
