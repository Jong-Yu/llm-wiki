import { useEffect, useEffectEvent, useState } from 'react';
import type { JSX } from 'react';
import { FileClockIcon } from 'lucide-react';
import type { AnalysisJob } from '@contracts/analysis.contract';
import type { DocumentTask } from '@contracts/documentTasks.contract';
import {
  buildDocumentTaskView,
  documentTaskApi,
} from '@renderer/features/browse-document-tasks';
import type { DocumentTaskState } from '@renderer/features/browse-document-tasks';
import {
  importScopeKey,
  useImportScope,
} from '@renderer/features/import-document-content';
import type { ImportScope } from '@renderer/features/import-document-content';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  Badge,
  EmptyState,
  ErrorState,
  LoadingRows,
} from '@renderer/shared/ui/kit';
import { TaskDetail } from '../documents/DocumentProgressPage';
import { RemoteDocumentProgress } from '../documents/RemoteDocumentProgress';
import { documentTaskScope } from '../tasks/documentTaskScope';

type DocumentRegistrationTabProps = {
  document: string;
  sourceId: string | null;
  sourceVersion: string | null;
};
type Found =
  | { kind: 'task'; taskId: string; task: DocumentTask }
  | { kind: 'job'; jobId: string; job: AnalysisJob }
  | { kind: 'none'; complete: boolean };

/** 작업 목록은 쪽마다 20개라 이 정도까지만 찾아봅니다. */
const MAX_JOB_PAGES = 5;

/**
 * 이 문서를 만든 등록 작업을 찾습니다. 연결된 원본이 있으면 판본까지 대조합니다.
 * 이 PC의 등록 기록을 먼저 보고, 없으면 내 서버 작업에서 같은 원본을 찾습니다. 찾기만 하고 실행하지 않습니다.
 */
async function findRegistration(
  scope: ImportScope,
  document: string,
  sourceId: string | null,
  sourceVersion: string | null,
): Promise<Found> {
  let complete = true;
  const tasks = await documentTaskApi.list(documentTaskScope(scope));
  if (tasks.ok) {
    const task = tasks.data.items
      .filter(
        (item: DocumentTask): boolean =>
          item.targetDocument === document &&
          (sourceId === null ||
            (item.source.sourceId === sourceId &&
              item.source.sourceVersion === sourceVersion)),
      )
      .sort((left: DocumentTask, right: DocumentTask): number =>
        right.createdAt.localeCompare(left.createdAt),
      )[0];
    if (task) return { kind: 'task', taskId: task.taskId, task };
  } else complete = false;
  if (sourceId === null) return { kind: 'none', complete };
  let cursor: string | null = null;
  let newest: AnalysisJob | null = null;
  for (let page = 0; page < MAX_JOB_PAGES; page += 1) {
    const result = await documentTaskApi.listAnalyses({
      connectionId: scope.connectionId,
      sourceId,
      targetDocument: document,
      cursor,
    });
    if (!result.ok) throw new Error(result.error.message);
    for (const job of result.data.items)
      if (
        job.source_ref.source_id === sourceId &&
        job.source_ref.source_version === sourceVersion &&
        job.targets.length === 1 &&
        job.targets[0].document === document &&
        (!newest || job.created_at > newest.created_at)
      )
        newest = job;
    if (!result.data.complete) complete = false;
    cursor = result.data.nextCursor;
    if (cursor === null) break;
    if (page === MAX_JOB_PAGES - 1) complete = false;
  }
  return newest
    ? { kind: 'job', jobId: newest.job_id, job: newest }
    : { kind: 'none', complete };
}

/** 범위가 확인된 뒤 등록 작업을 찾아 등록 진행 화면을 그대로 보여 줍니다. */
function Registration({
  scope,
  document,
  sourceId,
  sourceVersion,
}: DocumentRegistrationTabProps & { scope: ImportScope }): JSX.Element {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect((): (() => void) => {
    let active = true;
    findRegistration(scope, document, sourceId, sourceVersion).then(
      (value: Found): void => {
        if (active) setFound(value);
      },
      (cause: unknown): void => {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : '등록 작업을 찾지 못했습니다.',
          );
      },
    );
    return (): void => {
      active = false;
    };
  }, [scope, document, sourceId, sourceVersion, attempt]);
  if (error)
    return (
      <ErrorState
        title="등록 작업을 찾지 못했습니다"
        description={error}
        onRetry={(): void => {
          setError('');
          setFound(null);
          setAttempt((value: number): number => value + 1);
        }}
      />
    );
  if (!found) return <LoadingRows rows={3} />;
  if (found.kind === 'task')
    return (
      <TaskDetail
        scope={scope}
        taskId={found.taskId}
        history={false}
        embedded
      />
    );
  if (found.kind === 'job')
    return (
      <RemoteDocumentProgress scope={scope} jobId={found.jobId} embedded />
    );
  return (
    <EmptyState
      icon={FileClockIcon}
      title="등록 기록이 없습니다"
      description={
        found.complete
          ? '직접 만든 문서이거나, 다른 사람이 등록한 문서입니다.'
          : '최근 작업까지만 찾아봤습니다. 오래전에 등록한 문서일 수 있습니다.'
      }
    />
  );
}

/** 문서 상세의 ‘등록 진행’ 탭(시안 DH). 문서 목록의 진행 상세와 같은 화면을 씁니다. */
export function DocumentRegistrationTab({
  document,
  sourceId,
  sourceVersion,
}: DocumentRegistrationTabProps): JSX.Element {
  const model = useImportScope();
  if (model.state.status === 'error')
    return (
      <ErrorState
        title="작업 공간을 확인하지 못했습니다"
        description={model.state.message}
      />
    );
  if (model.state.status !== 'ready') return <LoadingRows rows={3} />;
  return (
    <Registration
      key={JSON.stringify([
        importScopeKey(model.state.scope),
        document,
        sourceId,
        sourceVersion,
      ])}
      scope={model.state.scope}
      document={document}
      sourceId={sourceId}
      sourceVersion={sourceVersion}
    />
  );
}

/** 서버 작업 목록 항목만으로 읽는 등록 상태입니다. 상세 영수증까지는 보지 않습니다. */
function jobState(job: AnalysisJob): DocumentTaskState {
  if (job.result_summary.status === 'pending_reconcile') return 'unconfirmed';
  if (job.lease_status === 'active') return 'running';
  if (job.result_summary.status === 'complete') return 'complete';
  if (job.state === 'cancelled' || job.reported_status === 'stopped')
    return 'stopped';
  if (job.result_summary.status === 'partial') return 'partial';
  if (
    job.reported_status === 'failed' ||
    job.reported_status === 'blocked' ||
    job.blockers.length > 0 ||
    job.result_summary.status === 'rejected'
  )
    return 'failed';
  return 'ready';
}
const STATE_BADGE: Record<
  DocumentTaskState,
  {
    label: string;
    variant: 'success' | 'destructive' | 'warning' | 'info' | 'neutral';
  }
> = {
  complete: { label: '완료', variant: 'success' },
  failed: { label: '실패', variant: 'destructive' },
  stopped: { label: '멈춤', variant: 'neutral' },
  partial: { label: '확인 필요', variant: 'warning' },
  review: { label: '확인 필요', variant: 'warning' },
  unconfirmed: { label: '확인 필요', variant: 'warning' },
  running: { label: '진행 중', variant: 'info' },
  ready: { label: '대기', variant: 'neutral' },
};

type RegistrationBadgeProps = DocumentRegistrationTabProps & {
  /** 등록이 지금 돌고 있는지 바뀔 때마다 알립니다. 문서 화면이 관계 추출을 겹쳐 권하지 않게 합니다. */
  onRunningChange?: (running: boolean) => void;
};
/** 도는 동안 다시 읽는 간격입니다. */
const RUNNING_REFRESH_MS = 5_000;

/** 등록 기록의 지금 상태입니다. 이 PC의 기록이면 서버 작업까지 읽어 추출 중인지 가립니다. */
async function readRegistrationState(
  scope: ImportScope,
  found: Found,
): Promise<DocumentTaskState | null> {
  if (found.kind === 'none') return null;
  if (found.kind === 'job') return jobState(found.job);
  const detail = await documentTaskApi.read({
    ...documentTaskScope(scope),
    taskId: found.taskId,
  });
  return detail.ok
    ? buildDocumentTaskView(detail.data.task, {
        analysis: detail.data.analysis,
        conversion: detail.data.conversion,
      }).state
    : buildDocumentTaskView(found.task).state;
}

function RegistrationStateBadge({
  scope,
  document,
  sourceId,
  sourceVersion,
  onRunningChange,
}: RegistrationBadgeProps & { scope: ImportScope }): JSX.Element | null {
  const active = useWorkspaceActivity();
  const [state, setState] = useState<DocumentTaskState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const running = state === 'running';
  const report = useEffectEvent((value: boolean): void =>
    onRunningChange?.(value),
  );
  useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    let current = true;
    findRegistration(scope, document, sourceId, sourceVersion)
      .then((found: Found): Promise<DocumentTaskState | null> =>
        readRegistrationState(scope, found),
      )
      .then(
        (value: DocumentTaskState | null): void => {
          if (current) setState(value);
        },
        // 탭 표시는 보조 정보라 실패하면 표시만 생략합니다. 탭을 열면 오류를 그대로 보입니다.
        (): void => undefined,
      );
    return (): void => {
      current = false;
    };
  }, [active, scope, document, sourceId, sourceVersion, attempt]);
  useEffect((): (() => void) | undefined => {
    if (!active || !running) return undefined;
    const timer = window.setInterval((): void => {
      setAttempt((value: number): number => value + 1);
    }, RUNNING_REFRESH_MS);
    return (): void => window.clearInterval(timer);
  }, [active, running]);
  useEffect((): void => report(running), [running]);
  if (!state) return null;
  const badge = STATE_BADGE[state];
  return (
    <Badge variant={badge.variant} className="px-1">
      {badge.label}
    </Badge>
  );
}

/** 문서 상세의 ‘등록 진행’ 탭 이름 옆 상태(시안 DH: 완료 · 실패)입니다. 등록 기록이 없으면 비웁니다. */
export function DocumentRegistrationBadge({
  document,
  sourceId,
  sourceVersion,
  onRunningChange,
}: RegistrationBadgeProps): JSX.Element | null {
  const model = useImportScope();
  if (model.state.status !== 'ready') return null;
  return (
    <RegistrationStateBadge
      key={JSON.stringify([
        importScopeKey(model.state.scope),
        document,
        sourceId,
        sourceVersion,
      ])}
      scope={model.state.scope}
      document={document}
      sourceId={sourceId}
      sourceVersion={sourceVersion}
      onRunningChange={onRunningChange}
    />
  );
}
