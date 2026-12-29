import { pickScope } from '@contracts/access.contract';
import type { AnalysisJob } from '@contracts/analysis.contract';
import type { DocumentTask } from '@contracts/documentTasks.contract';
import { analysisGateway } from '@renderer/platform/analysis';
import {
  documentTasksGateway,
  hasDocumentTaskBridge,
} from '@renderer/platform/documentTasks';
import { documentTaskPath } from '@renderer/shared/lib/workflowNavigation';
import type { LibraryScope } from '../model/documentLibrary.types';

/** 원본 목록 행에 보이는 분석 상태입니다. none은 이 판본에 접수된 작업이 없다는 뜻입니다. */
export type SourceAnalysisKind =
  | 'none'
  | 'running'
  | 'pending'
  | 'complete'
  | 'attention';
export type SourceAnalysis = {
  kind: Exclude<SourceAnalysisKind, 'none'>;
  jobId: string;
  label?: string;
  progressPath: string;
  pageCount?: number;
};
export type SourceAnalysisIndex = {
  /** `sourceId:sourceVersion` 키별 대표 작업입니다. */
  bySource: Map<string, SourceAnalysis>;
  /** 모든 작업 페이지를 읽었는지 여부입니다. 아니면 "분석 전"을 단정하지 않습니다. */
  complete: boolean;
};

/** 읽는 작업 페이지의 상한입니다(페이지당 20건). 초과하면 불완전으로 표시합니다. */
const maxPages = 20;

export function sourceAnalysisKey(
  sourceId: string,
  sourceVersion: string,
): string {
  return `${sourceId}:${sourceVersion}`;
}

/** 서버 영수증과 실행 보고를 목록용 네 가지 상태로 줄입니다. 저장 완료만 "완료"로 봅니다. */
export function sourceAnalysisKind(job: AnalysisJob): SourceAnalysis['kind'] {
  const result = job.result_summary.status;
  if (result === 'complete') return 'complete';
  if (result === 'pending_reconcile' || result === 'rejected')
    return 'attention';
  if (
    job.state === 'cancelled' ||
    job.reported_status === 'failed' ||
    job.reported_status === 'stopped' ||
    job.reported_status === 'blocked'
  )
    return 'attention';
  if (job.lease_status === 'active') return 'running';
  if (job.state === 'awaiting_cli' && result === 'not_started')
    return 'pending';
  // 실행권이 끝났는데 저장이 일부뿐이거나 진행이 멈춘 작업은 사용자가 확인해야 합니다.
  return 'attention';
}

const stageLabels = {
  extract_ontology: { running: '관계 추출 중', stopped: '관계 추출 중단' },
  read_source: { running: '내용 확인 중', stopped: '내용 확인 필요' },
  prepare_wiki: { running: 'Wiki 생성 중', stopped: 'Wiki 중단' },
} as const;

/** 서버가 알린 현재 단계와 저장 상태만 목록의 한 상태로 표시합니다. */
function jobLabel(job: AnalysisJob): string {
  const kind = sourceAnalysisKind(job);
  if (kind === 'complete') return '등록 완료';
  if (job.result_summary.status === 'pending_reconcile')
    return '저장 확인 필요';
  if (kind === 'pending') return 'Wiki 생성 대기';
  const stage = job.active_input_ref?.stage;
  const labels =
    stage === 'extract_ontology' || stage === 'read_source'
      ? stageLabels[stage]
      : stageLabels.prepare_wiki;
  return kind === 'running' ? labels.running : labels.stopped;
}

/** 등록 작업 한 건의 현재 단계를 목록에 보일 상태와 이름으로 바꿉니다. */
function taskAnalysis(
  task: DocumentTask,
): Pick<SourceAnalysis, 'kind' | 'label'> {
  const conversion = task.conversions.at(-1);
  const summary = task.analysisSummary;
  if (task.registration.state === 'unconfirmed')
    return { kind: 'attention', label: '저장 확인 필요' };
  if (conversion && ['running', 'cancelling'].includes(conversion.state))
    return { kind: 'running', label: '문자 변환 중' };
  if (conversion?.state === 'partial')
    return { kind: 'attention', label: '내용 확인 필요' };
  if (conversion && conversion.state !== 'complete')
    return { kind: 'attention', label: '문자 변환 중단' };
  if (summary?.resultStatus === 'complete')
    return { kind: 'complete', label: '등록 완료' };
  if (
    summary?.reportedStatus === 'failed' ||
    summary?.reportedStatus === 'stopped' ||
    summary?.state === 'cancelled' ||
    task.registration.state === 'rejected' ||
    task.registration.jobId
  )
    return { kind: 'attention', label: '진행 확인 필요' };
  return { kind: 'pending', label: 'Wiki 생성 대기' };
}

type BestAnalyses = Map<string, { entry: SourceAnalysis; createdAt: string }>;

/** 이 기기의 등록 작업 한 건을 대표 작업과 대조합니다. 같은 서버 작업이면 서버 상태를 그대로 둡니다. */
function mergeDocumentTask(best: BestAnalyses, task: DocumentTask): void {
  const key = sourceAnalysisKey(
    task.source.sourceId,
    task.source.sourceVersion,
  );
  const current = best.get(key);
  const sameJob = current?.entry.jobId === task.registration.jobId;
  if (current && !sameJob && current.createdAt > task.createdAt) return;
  const { kind, label } =
    current && sameJob ? current.entry : taskAnalysis(task);
  const progress = task.conversions.at(-1)?.progress;
  best.set(key, {
    createdAt: task.createdAt,
    entry: {
      kind,
      label,
      jobId: task.registration.jobId ?? '',
      progressPath: documentTaskPath(task.taskId),
      pageCount:
        task.item.format === 'pdf' && progress?.stage === 'convert'
          ? (progress.total ?? undefined)
          : undefined,
    },
  });
}

/** 기기 작업까지 반영했는지 알립니다. 읽지 못하면 목록이 불완전합니다. */
async function mergeDocumentTasks(
  best: BestAnalyses,
  connectionId: string,
  scope: LibraryScope,
): Promise<boolean> {
  try {
    const records = await documentTasksGateway.list({
      connectionId,
      expectedScope: pickScope(scope),
    });
    if (!records.ok) return false;
    for (const task of records.data.items) mergeDocumentTask(best, task);
    return true;
  } catch {
    return false;
  }
}

/** 작업 목록을 모두 읽어 원본 판본별 대표 작업을 정합니다. 조회는 새 실행을 만들지 않습니다. */
export async function readSourceAnalysisIndex(
  connectionId: string,
  scope?: LibraryScope,
): Promise<SourceAnalysisIndex> {
  const best: BestAnalyses = new Map();
  let cursor: string | null = null;
  let complete = true;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await analysisGateway.list({
      connectionId,
      sourceId: null,
      cursor,
    });
    if (!result.ok) throw new Error(result.error.message);
    const value = result.data;
    if (value.truncated || value.skippedCount > 0 || value.requiresRefresh)
      complete = false;
    for (const job of value.items) {
      const key = sourceAnalysisKey(
        job.source_ref.source_id,
        job.source_ref.source_version,
      );
      const entry: SourceAnalysis = {
        kind: sourceAnalysisKind(job),
        jobId: job.job_id,
        label: jobLabel(job),
        progressPath: `/documents?${new URLSearchParams({ jobId: job.job_id })}`,
      };
      const current = best.get(key);
      if (!current || job.created_at > current.createdAt)
        best.set(key, { entry, createdAt: job.created_at });
    }
    cursor = value.nextCursor;
    if (cursor === null) break;
    if (page === maxPages - 1) complete = false;
  }
  if (
    scope &&
    hasDocumentTaskBridge() &&
    !(await mergeDocumentTasks(best, connectionId, scope))
  )
    complete = false;
  return {
    bySource: new Map(
      [...best].map(
        ([key, value]: [
          string,
          { entry: SourceAnalysis; createdAt: string },
        ]): [string, SourceAnalysis] => [key, value.entry],
      ),
    ),
    complete,
  };
}
