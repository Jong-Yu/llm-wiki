import type { ConnectionBridge } from '@contracts/connection.contract';
import type { DocumentsBridge } from '@contracts/documents.contract';
import type { SourcesBridge } from '@contracts/sources.contract';
import type { ArtifactsBridge } from '@contracts/artifacts.contract';
import type { KnowledgeComparisonsBridge } from '@contracts/knowledgeComparisons.contract';
import type { AiSessionsBridge } from '@contracts/aiSessions.contract';
import type { AnalysisBridge } from '@contracts/analysis.contract';
import type { WorkspaceBridge } from '@contracts/workspace.contract';
import type { KnowledgeBridge } from '@contracts/knowledge.contract';
import { createNativeNotificationDelivery } from '@main/windows/notificationDelivery';
import { NotificationService } from '@main/backend/NotificationService';
import { loadNotificationDevice } from '@main/backend/notificationDevice';
import { registerNotificationHandlers } from './registerNotificationHandlers';
import { registerVocHandlers } from './registerVocHandlers';
import { registerAdminHandlers } from './registerAdminHandlers';
import { RegistrationDraftService } from '@main/backend/RegistrationDraftService';
import { registerRegistrationDraftHandlers } from './registerRegistrationDraftHandlers';
import type { AnalysisContext } from '@main/backend/ConnectionService';
import type { DocumentTask } from '@contracts/documentTasks.contract';
import type { SourceConversionRun } from '@contracts/sourceConversion.contract';
import { KnowledgeComparisonService } from '@main/backend/KnowledgeComparisonService';
import { MarkdownExportService } from '@main/backend/MarkdownExportService';
import { registerFileExportHandlers } from './registerFileExportHandlers';
import { registerAttachmentHandlers } from './registerAttachmentHandlers';
import { AttachmentReader } from '@main/backend/AttachmentReader';
import { SourceVisualPreviewService } from '@main/backend/SourceVisualPreviewService';
import { registerSourceVisualPreviewHandlers } from './registerSourceVisualPreviewHandlers';
import {
  KNOWLEDGE_COMPARISON_CHANNELS,
  knowledgeComparisonListSchema,
  knowledgeComparisonReadSchema,
  knowledgeComparisonRestartSchema,
} from '@contracts/knowledgeComparisons.contract';
import type {
  KnowledgeComparisonPageResult,
  KnowledgeComparisonDetailResult,
} from '@contracts/knowledgeComparisons.contract';
import { TopicWikiService } from '@main/backend/TopicWikiService';
import { AiSessionsService } from '@main/backend/AiSessionsService';
import {
  AI_SESSIONS_CHANNELS,
  aiSessionsRequestSchema,
  topicWikiStopSchema,
} from '@contracts/aiSessions.contract';
import type { AiSessionsResult } from '@contracts/aiSessions.contract';
import { AccountPreferencesStore } from '@main/backend/AccountPreferencesStore';
import { ProposalExecutionService } from '@main/backend/ProposalExecutionService';
import { registerProposalExecutionHandlers } from './registerProposalExecutionHandlers';
import { join } from 'node:path';
import {
  RecoveryService,
  logoutWithRecovery,
} from '@main/backend/RecoveryService';
import { ProtectedRecoveryStore } from '@main/backend/ProtectedRecoveryStore';
import { registerRecoveryHandlers } from './registerRecoveryHandlers';
import { QuestionRunService } from '@main/backend/QuestionRunService';
import { AnalysisProposalsApi } from '@main/backend/AnalysisProposalsApi';
import { registerQuestionRunHandlers } from './registerQuestionRunHandlers';
import { registerAnalysisProposalHandlers } from './registerAnalysisProposalHandlers';
import { registerSourceConversionHandlers } from './sourceConversionIpc';
import { app } from 'electron';
import {
  createConnectionProtection,
  createConnectionCipher,
} from '@main/backend/connectionProtection';
import { ResultDraftService } from '@main/backend/ResultDraftService';
import { registerAnalysisExecutionHandlers } from './registerAnalysisExecutionHandlers';
import { registerResultDraftHandlers } from './registerResultDraftHandlers';
import { AnalysisService } from '@main/backend/AnalysisService';
import { DocumentTaskService } from '@main/backend/DocumentTaskService';
import { createSourceContentCheck } from '../backend/SourceContentCheck';
import { SourceConversionService } from '@main/backend/SourceConversionService';
import { SourcePageOcrService } from '@main/backend/SourcePageOcrService';
import { SourceImageRecoveryService } from '@main/backend/SourceImageRecoveryService';
import { registerDocumentTaskHandlers } from './registerDocumentTaskHandlers';
import type { SourceConversionReadRequest } from '@contracts/sourceConversion.contract';
import type {
  AnalysisReadRequest,
  AnalysisJob,
} from '@contracts/analysis.contract';
import { ArtifactService } from '@main/backend/ArtifactService';
import { TemplateService } from '@main/backend/TemplateService';
import { TemplateThumbnailService } from '@main/backend/TemplateThumbnailService';
import { registerTemplateHandlers } from './registerTemplateHandlers';
import {
  ARTIFACTS_CHANNELS,
  chooseArtifactFileRequestSchema,
  artifactUploadRequestSchema,
  artifactDownloadRequestSchema,
} from '@contracts/artifacts.contract';
import type {
  ChooseArtifactFileResult,
  ArtifactUploadResult,
  ArtifactDownloadResult,
} from '@contracts/artifacts.contract';
import {
  ANALYSIS_CHANNELS,
  analysisListRequestSchema,
  analysisStartRequestSchema,
  analysisReadRequestSchema,
  analysisCancelRequestSchema,
} from '@contracts/analysis.contract';
import type {
  AnalysisDetailResult,
  AnalysisPageResult,
} from '@contracts/analysis.contract';
import type { BrowserWindow } from 'electron';
import {
  CONNECTION_CHANNELS,
  parseConnectRequest,
  parseAccountRequest,
  parseRememberedAccount,
  parseSelectWorkspaceRequest,
} from '@contracts/connection.contract';
import type {
  ConnectionResult,
  RememberedAccount,
} from '@contracts/connection.contract';
import {
  DOCUMENT_CHANNELS,
  parseDocumentContentRequest,
  parseDocumentListRequest,
  parseSourcePreviewRequest,
} from '@contracts/documents.contract';
import type {
  DocumentContentResult,
  DocumentListResult,
  SourcePreviewResult,
} from '@contracts/documents.contract';
import { ConnectionService } from '@main/backend/ConnectionService';
import { createIpcRegistrar } from './registerIpcHandlers';
import type { IpcMethods } from './registerIpcHandlers';
import { WorkspaceApiService } from '@main/backend/WorkspaceApiService';
import {
  WORKSPACE_CHANNELS,
  parseWorkspaceRequest,
} from '@contracts/workspace.contract';
import type { WorkspaceResult } from '@contracts/workspace.contract';
import {
  KNOWLEDGE_CHANNELS,
  parseDocumentKnowledgeRequest,
} from '@contracts/knowledge.contract';
import type { DocumentKnowledgeResult } from '@contracts/knowledge.contract';
import {
  SOURCE_CHANNELS,
  sourceChooseRequestSchema,
  sourceReceiptRequestSchema,
  sourceRegistrationRequestSchema,
  sourceVersionsRequestSchema,
} from '@contracts/sources.contract';
import type {
  ChooseSourceFileResult,
  SourceRegistrationResult,
  SourceVersionsResult,
  SourceDownloadResult,
} from '@contracts/sources.contract';

type RegisteredMethods = IpcMethods<
  ConnectionBridge,
  typeof CONNECTION_CHANNELS
> &
  IpcMethods<DocumentsBridge, typeof DOCUMENT_CHANNELS> &
  IpcMethods<SourcesBridge, typeof SOURCE_CHANNELS> &
  IpcMethods<ArtifactsBridge, typeof ARTIFACTS_CHANNELS> &
  IpcMethods<KnowledgeComparisonsBridge, typeof KNOWLEDGE_COMPARISON_CHANNELS> &
  IpcMethods<AiSessionsBridge, typeof AI_SESSIONS_CHANNELS> &
  IpcMethods<AnalysisBridge, typeof ANALYSIS_CHANNELS> &
  IpcMethods<WorkspaceBridge, typeof WORKSPACE_CHANNELS> &
  IpcMethods<KnowledgeBridge, typeof KNOWLEDGE_CHANNELS>;

export type ConnectionShutdown = (() => Promise<void>) & {
  activeCount: () => number;
};

/** 허용 창의 연결 의도만 받고 외부 입력 오류를 비밀 없는 결과로 변환합니다. */
export async function registerConnectionHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
): Promise<ConnectionShutdown> {
  const service = new ConnectionService(
    createConnectionProtection(app.getPath('userData')),
    new AccountPreferencesStore(
      join(app.getPath('userData'), 'connection-protection'),
    ),
    createSourceContentCheck({
      workRoot: join(app.getPath('userData'), 'source-checks'),
    }),
  );
  // 저장한 서버가 응답하지 않아도 창은 먼저 엽니다. 아래 요청은 계정 힌트와 로그아웃을 빼고 복원이 끝난 뒤 처리합니다.
  const restored = service.initialize().then(
    (): void => {},
    (error: unknown): void => {
      console.error('저장한 연결을 복원하지 못했습니다.', error);
    },
  );
  registerVocHandlers(getWindow, rendererLocation, service);
  registerAdminHandlers(getWindow, rendererLocation, service);
  registerFileExportHandlers(
    getWindow,
    rendererLocation,
    new MarkdownExportService(service),
  );
  registerAttachmentHandlers(
    getWindow,
    rendererLocation,
    new AttachmentReader(),
  );
  const recovery = new RecoveryService(
    service,
    new ProtectedRecoveryStore(
      join(app.getPath('userData'), 'work-recovery'),
      createConnectionCipher(),
    ),
  );
  registerRecoveryHandlers(getWindow, rendererLocation, recovery);
  // 초안은 로그아웃으로 삭제하지 않고 같은 사용자의 재인증 후에만 다시 엽니다.
  registerRegistrationDraftHandlers(
    getWindow,
    rendererLocation,
    new RegistrationDraftService(
      new RecoveryService(
        service,
        new ProtectedRecoveryStore(
          join(app.getPath('userData'), 'registration-drafts'),
          createConnectionCipher(),
          4096,
        ),
      ),
    ),
  );
  const workspace = new WorkspaceApiService(service);
  const templateThumbnails = new TemplateThumbnailService({
    workRoot: join(app.getPath('userData'), 'template-thumbnails'),
  });
  const artifacts = new ArtifactService(service);
  registerTemplateHandlers(
    getWindow,
    rendererLocation,
    new TemplateService(
      service,
      (filename: string, bytes: Uint8Array): Promise<Uint8Array | null> =>
        templateThumbnails.make(filename, bytes),
    ),
  );
  const taskRecovery = new RecoveryService(
    service,
    new ProtectedRecoveryStore(
      join(app.getPath('userData'), 'document-task-history'),
      createConnectionCipher(),
      4096,
    ),
  );
  const documentTasks = new DocumentTaskService(service, taskRecovery);
  const analysis = new AnalysisService(
    service,
    recovery,
    undefined,
    documentTasks,
  );
  const notifications = new NotificationService(
    service,
    analysis,
    await loadNotificationDevice(
      join(app.getPath('userData'), 'notification-device.json'),
    ),
    recovery,
    new SourcePageOcrService(service, {
      workRoot: join(app.getPath('userData'), 'source-page-ocr'),
    }),
    new SourceImageRecoveryService(service, {
      workRoot: join(app.getPath('userData'), 'source-image-recovery'),
    }),
  );
  analysis.connectExecutionGuard(
    (
      context: AnalysisContext,
      job: AnalysisJob,
      claimId: string | undefined,
    ): ReturnType<NotificationService['validateExecution']> =>
      notifications.validateExecution(context, job, claimId),
  );
  documentTasks.connectNotifications(
    (
      context: AnalysisContext,
      task: DocumentTask,
      run: SourceConversionRun,
    ): Promise<void> => notifications.observeConversion(context, task, run),
  );
  registerNotificationHandlers(getWindow, rendererLocation, notifications);
  const sourceVisualPreviews = new SourceVisualPreviewService(
    service,
    notifications,
    { workRoot: join(app.getPath('userData'), 'source-previews') },
  );
  registerSourceVisualPreviewHandlers(
    getWindow,
    rendererLocation,
    sourceVisualPreviews,
  );
  const notificationDelivery = createNativeNotificationDelivery(
    service,
    notifications,
    recovery,
    getWindow,
    rendererLocation,
  );
  void restored.then((): void => notificationDelivery.start());
  const conversion = new SourceConversionService(
    service,
    { workRoot: join(app.getPath('userData'), 'source-conversions') },
    recovery,
    documentTasks,
  );
  documentTasks.connect({
    conversion: (
      request: SourceConversionReadRequest,
    ): ReturnType<SourceConversionService['read']> => conversion.read(request),
    analysis: (
      request: AnalysisReadRequest,
    ): ReturnType<AnalysisService['read']> => analysis.read(request),
  });
  registerDocumentTaskHandlers(getWindow, rendererLocation, documentTasks);
  const questions = new QuestionRunService(service, undefined, recovery);
  registerQuestionRunHandlers(getWindow, rendererLocation, questions);
  const proposals = new AnalysisProposalsApi(service);
  const proposalExecution = new ProposalExecutionService(
    service,
    proposals,
    undefined,
    recovery,
  );
  const comparisons = new KnowledgeComparisonService(service, recovery);
  const topicWiki = new TopicWikiService(
    service,
    (): boolean => analysis.activeCount > 0,
  );
  analysis.connectSaved((context: AnalysisContext): void =>
    topicWiki.refresh(context),
  );
  const sessions = new AiSessionsService(service, [
    analysis,
    questions,
    proposalExecution,
    comparisons,
    topicWiki,
  ]);
  registerAnalysisProposalHandlers(getWindow, rendererLocation, proposals);
  registerProposalExecutionHandlers(
    getWindow,
    rendererLocation,
    proposalExecution,
  );
  const stopConversions = registerSourceConversionHandlers(
    service,
    getWindow,
    rendererLocation,
    recovery,
    conversion,
  );
  registerAnalysisExecutionHandlers(
    getWindow,
    rendererLocation,
    analysis,
    notifications.execute.bind(notifications),
  );
  registerResultDraftHandlers(
    getWindow,
    rendererLocation,
    new ResultDraftService(service, recovery),
  );
  const registrar = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '앱 요청의 입력을 확인해 주세요.',
    unexpected: {
      code: 'invalid_request',
      message: '앱 요청의 입력을 확인해 주세요.',
    },
  });
  /** 채널마다 공개 bridge의 인자 수와 결과 타입을 확인합니다. */
  const register = <Channel extends keyof RegisteredMethods>(
    channel: Channel,
    count: Parameters<RegisteredMethods[Channel]>['length'],
    operation: (
      value: unknown,
    ) =>
      | Awaited<ReturnType<RegisteredMethods[Channel]>>
      | Promise<Awaited<ReturnType<RegisteredMethods[Channel]>>>,
  ): void => {
    registrar.register(
      channel,
      count,
      channel === CONNECTION_CHANNELS.accountHint ||
        channel === CONNECTION_CHANNELS.disconnect
        ? operation
        : async (
            value: unknown,
          ): Promise<Awaited<ReturnType<RegisteredMethods[Channel]>>> => {
            await restored;
            return operation(value);
          },
    );
  };
  register(
    CONNECTION_CHANNELS.authenticate,
    1,
    (value: unknown): Promise<ConnectionResult> =>
      service.authenticate(parseAccountRequest(value)),
  );
  register(
    CONNECTION_CHANNELS.connect,
    1,
    (value: unknown): Promise<ConnectionResult> =>
      service.connect(parseConnectRequest(value)),
  );
  // 확인 중 화면에는 이미 공개 가능한 기억된 이름·서버 외에는 전달하지 않습니다.
  register(CONNECTION_CHANNELS.accountHint, 0, (): RememberedAccount | null => {
    const state = service.getState();
    const item = state.ok ? state.data.rememberedAccount : undefined;
    return item ? { name: item.name, serverUrl: item.serverUrl } : null;
  });
  register(CONNECTION_CHANNELS.getState, 0, (): ConnectionResult =>
    service.getState(),
  );
  register(
    CONNECTION_CHANNELS.refreshAccess,
    0,
    (): Promise<ConnectionResult> => service.refreshAccess(),
  );
  register(
    CONNECTION_CHANNELS.selectWorkspace,
    1,
    (value: unknown): Promise<ConnectionResult> =>
      service.selectWorkspace(parseSelectWorkspaceRequest(value)),
  );
  register(CONNECTION_CHANNELS.disconnect, 0, (): Promise<ConnectionResult> =>
    logoutWithRecovery(service, recovery),
  );
  register(CONNECTION_CHANNELS.restoreSaved, 0, (): Promise<ConnectionResult> =>
    service.restoreSaved(),
  );
  register(CONNECTION_CHANNELS.forgetSaved, 0, (): Promise<ConnectionResult> =>
    service.forgetSaved(),
  );
  register(
    CONNECTION_CHANNELS.workspaceCounts,
    0,
    (): Promise<Record<string, number>> => service.workspaceCounts(),
  );
  register(
    CONNECTION_CHANNELS.forgetRecent,
    1,
    (value: unknown): Promise<ConnectionResult> =>
      service.forgetRecent(parseRememberedAccount(value)),
  );
  register(
    DOCUMENT_CHANNELS.list,
    1,
    (value: unknown): Promise<DocumentListResult> =>
      service.listDocuments(parseDocumentListRequest(value)),
  );
  register(
    DOCUMENT_CHANNELS.content,
    1,
    (value: unknown): Promise<DocumentContentResult> =>
      service.readDocumentContent(parseDocumentContentRequest(value)),
  );
  register(
    DOCUMENT_CHANNELS.sourcePreview,
    1,
    (value: unknown): Promise<SourcePreviewResult> =>
      service.readSourcePreview(parseSourcePreviewRequest(value)),
  );
  register(
    SOURCE_CHANNELS.chooseFile,
    1,
    (
      value: unknown,
    ): Promise<ChooseSourceFileResult> | ChooseSourceFileResult => {
      const parent = getWindow();
      if (!parent)
        return {
          ok: false,
          error: {
            code: 'unavailable',
            message: '앱 창을 확인할 수 없습니다.',
          },
        };
      return service.chooseSourceFile(
        sourceChooseRequestSchema.parse(value),
        parent,
      );
    },
  );
  register(
    SOURCE_CHANNELS.register,
    1,
    (value: unknown): Promise<SourceRegistrationResult> =>
      service.registerSource(sourceRegistrationRequestSchema.parse(value)),
  );
  register(
    SOURCE_CHANNELS.receipt,
    1,
    (value: unknown): Promise<SourceRegistrationResult> =>
      service.checkSourceRegistration(sourceReceiptRequestSchema.parse(value)),
  );
  register(
    SOURCE_CHANNELS.versions,
    1,
    (value: unknown): Promise<SourceVersionsResult> =>
      service.readSourceVersions(sourceVersionsRequestSchema.parse(value)),
  );
  register(
    SOURCE_CHANNELS.download,
    1,
    (value: unknown): Promise<SourceDownloadResult> | SourceDownloadResult => {
      const parent = getWindow();
      if (!parent)
        return {
          ok: false,
          error: {
            code: 'unavailable',
            message: '앱 창을 확인할 수 없습니다.',
          },
        };
      return service.downloadSource(parseSourcePreviewRequest(value), parent);
    },
  );
  register(
    KNOWLEDGE_CHANNELS.read,
    1,
    (value: unknown): Promise<DocumentKnowledgeResult> =>
      service.readDocumentKnowledge(parseDocumentKnowledgeRequest(value)),
  );
  register(
    WORKSPACE_CHANNELS.execute,
    1,
    (value: unknown): Promise<WorkspaceResult> =>
      workspace.execute(parseWorkspaceRequest(value)),
  );
  register(
    ARTIFACTS_CHANNELS.chooseFile,
    1,
    (value: unknown): Promise<ChooseArtifactFileResult> =>
      artifacts.chooseFile(
        chooseArtifactFileRequestSchema.parse(value),
        getWindow() ?? undefined,
      ),
  );
  register(
    ARTIFACTS_CHANNELS.upload,
    1,
    (value: unknown): Promise<ArtifactUploadResult> =>
      artifacts.upload(artifactUploadRequestSchema.parse(value)),
  );
  register(
    ARTIFACTS_CHANNELS.download,
    1,
    (value: unknown): Promise<ArtifactDownloadResult> =>
      artifacts.download(
        artifactDownloadRequestSchema.parse(value),
        getWindow() ?? undefined,
      ),
  );
  register(
    KNOWLEDGE_COMPARISON_CHANNELS.list,
    1,
    (value: unknown): Promise<KnowledgeComparisonPageResult> =>
      comparisons.list(knowledgeComparisonListSchema.parse(value)),
  );
  register(
    KNOWLEDGE_COMPARISON_CHANNELS.read,
    1,
    (value: unknown): Promise<KnowledgeComparisonDetailResult> =>
      comparisons.read(knowledgeComparisonReadSchema.parse(value)),
  );
  register(
    KNOWLEDGE_COMPARISON_CHANNELS.restart,
    1,
    (value: unknown): Promise<KnowledgeComparisonDetailResult> =>
      comparisons.restart(knowledgeComparisonRestartSchema.parse(value)),
  );
  register(
    KNOWLEDGE_COMPARISON_CHANNELS.stopLocal,
    1,
    (value: unknown): Promise<KnowledgeComparisonDetailResult> =>
      comparisons.stopLocal(knowledgeComparisonReadSchema.parse(value)),
  );
  register(
    AI_SESSIONS_CHANNELS.read,
    1,
    (value: unknown): Promise<AiSessionsResult> =>
      sessions.read(aiSessionsRequestSchema.parse(value)),
  );
  register(
    AI_SESSIONS_CHANNELS.stopTopicWiki,
    1,
    (value: unknown): Promise<boolean> => {
      const request = topicWikiStopSchema.parse(value);
      return topicWiki.stop(request.connectionId, request.id);
    },
  );
  register(
    ANALYSIS_CHANNELS.list,
    1,
    (value: unknown): Promise<AnalysisPageResult> =>
      analysis.list(analysisListRequestSchema.parse(value)),
  );
  register(
    ANALYSIS_CHANNELS.start,
    1,
    (value: unknown): Promise<AnalysisDetailResult> =>
      analysis.start(analysisStartRequestSchema.parse(value)),
  );
  register(
    ANALYSIS_CHANNELS.read,
    1,
    (value: unknown): Promise<AnalysisDetailResult> =>
      analysis.read(analysisReadRequestSchema.parse(value)),
  );
  register(
    ANALYSIS_CHANNELS.cancel,
    1,
    (value: unknown): Promise<AnalysisDetailResult> =>
      analysis.cancel(analysisCancelRequestSchema.parse(value)),
  );
  return Object.assign(
    async (): Promise<void> => {
      notificationDelivery.dispose();
      service.disconnect();
      await Promise.all([
        notifications.stop(),
        sourceVisualPreviews.stop(),
        analysis.stop(),
        questions.stop(),
        stopConversions(),
        proposalExecution.shutdown(),
        comparisons.shutdown(),
        topicWiki.shutdown(),
      ]);
    },
    {
      activeCount: (): number => sessions.activeCount + conversion.activeCount,
    },
  );
}
