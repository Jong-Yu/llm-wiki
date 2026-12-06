import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { FileClockIcon } from 'lucide-react';
import type { AnalysisJob } from '@contracts/analysis.contract';
import type { DocumentTask } from '@contracts/documentTasks.contract';
import { documentTaskApi } from '@renderer/features/browse-document-tasks';
import {
  importScopeKey,
  useImportScope,
} from '@renderer/features/import-document-content';
import type { ImportScope } from '@renderer/features/import-document-content';
import { EmptyState, ErrorState, LoadingRows } from '@renderer/shared/ui/kit';
import { TaskDetail } from '../documents/DocumentProgressPage';
import { RemoteDocumentProgress } from '../documents/RemoteDocumentProgress';
import { documentTaskScope } from '../tasks/documentTaskScope';

type DocumentRegistrationTabProps = {
  document: string;
  sourceId: string | null;
};
type Found =
  | { kind: 'task'; taskId: string }
  | { kind: 'job'; jobId: string }
  | { kind: 'none'; complete: boolean };

/** 작업 목록은 쪽마다 20개라 이 정도까지만 찾아봅니다. */
const MAX_JOB_PAGES = 5;

/**
 * 이 문서(또는 원본)를 만든 등록 작업을 찾습니다.
 * 이 PC의 등록 기록을 먼저 보고, 없으면 내 서버 작업에서 같은 원본을 찾습니다. 찾기만 하고 실행하지 않습니다.
 */
async function findRegistration(
  scope: ImportScope,
  document: string,
  sourceId: string | null,
): Promise<Found> {
  let complete = true;
  const tasks = await documentTaskApi.list(documentTaskScope(scope));
  if (tasks.ok) {
    const task = tasks.data.items
      .filter(
        (item: DocumentTask): boolean =>
          item.targetDocument === document ||
          (sourceId !== null && item.source.sourceId === sourceId),
      )
      .sort((left: DocumentTask, right: DocumentTask): number =>
        right.createdAt.localeCompare(left.createdAt),
      )[0];
    if (task) return { kind: 'task', taskId: task.taskId };
  } else complete = false;
  if (sourceId === null) return { kind: 'none', complete };
  let cursor: string | null = null;
  let newest: AnalysisJob | null = null;
  for (let page = 0; page < MAX_JOB_PAGES; page += 1) {
    const result = await documentTaskApi.listAnalyses({
      connectionId: scope.connectionId,
      sourceId,
      cursor,
    });
    if (!result.ok) throw new Error(result.error.message);
    for (const job of result.data.items)
      if (!newest || job.created_at > newest.created_at) newest = job;
    if (!result.data.complete) complete = false;
    cursor = result.data.nextCursor;
    if (cursor === null) break;
    if (page === MAX_JOB_PAGES - 1) complete = false;
  }
  return newest
    ? { kind: 'job', jobId: newest.job_id }
    : { kind: 'none', complete };
}

/** 범위가 확인된 뒤 등록 작업을 찾아 등록 진행 화면을 그대로 보여 줍니다. */
function Registration({
  scope,
  document,
  sourceId,
}: DocumentRegistrationTabProps & { scope: ImportScope }): JSX.Element {
  const [found, setFound] = useState<Found | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect((): (() => void) => {
    let active = true;
    findRegistration(scope, document, sourceId).then(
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
  }, [scope, document, sourceId, attempt]);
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
    return <TaskDetail scope={scope} taskId={found.taskId} history={false} />;
  if (found.kind === 'job')
    return <RemoteDocumentProgress scope={scope} jobId={found.jobId} />;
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
      key={importScopeKey(model.state.scope)}
      scope={model.state.scope}
      document={document}
      sourceId={sourceId}
    />
  );
}
