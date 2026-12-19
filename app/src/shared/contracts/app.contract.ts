import type { KnowledgeComparisonsBridge } from './knowledgeComparisons.contract';
import type { SourceVisualPreviewsBridge } from './sourceVisualPreviews.contract';
import type { DocumentTasksBridge } from './documentTasks.contract';
import type { RegistrationDraftsBridge } from './registrationDrafts.contract';
import type { NotificationsBridge } from './notifications.contract';
import type { VocBridge } from './voc.contract';
import type { AdminBridge } from './admin.contract';
import type { AiSessionsBridge } from './aiSessions.contract';
import type { RecoveryBridge } from './recovery.contract';
import type { ProposalExecutionBridge } from './proposalExecution.contract';
import type { RuntimeBridge } from './runtime.contract';
import type { SourceConversionBridge } from './sourceConversion.contract';
import type { AnalysisProposalsBridge } from './analysisProposals.contract';
import type { ResultDraftBridge } from './resultDrafts.contract';
import type { QuestionRunsBridge } from './questionRuns.contract';
import type { ConnectionBridge } from './connection.contract';
import type { DocumentsBridge } from './documents.contract';
import type { SourcesBridge } from './sources.contract';
import type { KnowledgeBridge } from './knowledge.contract';
import type { WorkspaceBridge } from './workspace.contract';
import type { AnalysisBridge } from './analysis.contract';
import type { ArtifactsBridge } from './artifacts.contract';
import type { FileExportsBridge } from './fileExports.contract';
import type { AttachmentBridge } from './attachments.contract';
import type { UpdateBridge } from './update.contract';
import type { TemplatesBridge } from './templates.contract';

/** 공개 앱 정보와 제한된 연결 작업만 노출하는 IPC 계약입니다. */
export const IPC_CHANNELS = {
  appGetInfo: 'app:get-info',
  /** 저장한 프로그램 위치를 적용하려고 앱을 다시 엽니다(설정 · 진단). */
  appRelaunch: 'app:relaunch',
} as const;

/** 다시 시작 요청 결과입니다. 성공하면 앱이 곧 닫힙니다. */
export type RelaunchAppResult =
  | { ok: true }
  | {
      ok: false;
      error: { code: 'forbidden' | 'invalid_request'; detail: string };
    };

/** 다시 시작 응답을 검사합니다. */
export function parseRelaunchAppResult(value: unknown): RelaunchAppResult {
  return typeof value === 'object' &&
    value !== null &&
    'ok' in value &&
    value.ok === true
    ? { ok: true }
    : {
        ok: false,
        error: { code: 'forbidden', detail: '앱을 다시 시작하지 못했습니다.' },
      };
}

export type GetAppInfoResponse = {
  name: string;
  version: string;
  electronVersion: string;
  platform: string;
};

export type GetAppInfoResult =
  | { ok: true; data: GetAppInfoResponse }
  | {
      ok: false;
      error: { code: 'forbidden' | 'invalid_request'; detail: string };
    };

export type WikiBridge = {
  voc?: VocBridge;
  admin?: AdminBridge;
  sourceVisualPreviews?: SourceVisualPreviewsBridge;
  registrationDrafts?: RegistrationDraftsBridge;
  notifications?: NotificationsBridge;
  documentTasks?: DocumentTasksBridge;
  templates?: TemplatesBridge;
  knowledgeComparisons?: KnowledgeComparisonsBridge;
  aiSessions?: AiSessionsBridge;
  fileExports?: FileExportsBridge;
  attachments?: AttachmentBridge;
  update?: UpdateBridge;
  runtime: RuntimeBridge;
  recovery?: RecoveryBridge;
  proposalExecution: ProposalExecutionBridge;
  app: {
    getInfo: () => Promise<GetAppInfoResult>;
    relaunch?: () => Promise<RelaunchAppResult>;
  };
  connection: ConnectionBridge;
  documents: DocumentsBridge;
  sources: SourcesBridge;
  knowledge: KnowledgeBridge;
  workspace: WorkspaceBridge;
  analysis: AnalysisBridge;
  artifacts: ArtifactsBridge;
  resultDrafts: ResultDraftBridge;
  questionRuns: QuestionRunsBridge;
  sourceConversion: SourceConversionBridge;
  analysisProposals: AnalysisProposalsBridge;
};

/** IPC 경계에서 외부 입력을 검사하며 타입 단언으로 응답을 신뢰하지 않습니다. */
export function parseGetAppInfoResult(value: unknown): GetAppInfoResult {
  if (typeof value === 'object' && value !== null && 'ok' in value) {
    if (value.ok === true && 'data' in value) {
      const data = value.data;
      if (
        typeof data === 'object' &&
        data !== null &&
        'name' in data &&
        typeof data.name === 'string' &&
        'version' in data &&
        typeof data.version === 'string' &&
        'electronVersion' in data &&
        typeof data.electronVersion === 'string' &&
        'platform' in data &&
        typeof data.platform === 'string'
      ) {
        return {
          ok: true,
          data: {
            name: data.name,
            version: data.version,
            electronVersion: data.electronVersion,
            platform: data.platform,
          },
        };
      }
    }
    if (value.ok === false && 'error' in value) {
      const error = value.error;
      if (
        typeof error === 'object' &&
        error !== null &&
        'code' in error &&
        (error.code === 'forbidden' || error.code === 'invalid_request') &&
        'detail' in error &&
        typeof error.detail === 'string'
      ) {
        return { ok: false, error: { code: error.code, detail: error.detail } };
      }
    }
  }
  throw new Error('앱 정보 응답을 확인할 수 없습니다.');
}
