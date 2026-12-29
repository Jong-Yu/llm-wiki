import type { JSX } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  MaskedSourceNotice,
  SourceDetail,
  SourceFileName,
} from '@renderer/features/browse-document-library';
import { DocumentTaskDetail } from '@renderer/features/browse-document-tasks';
import type {
  DocumentTaskDetailProps,
  DocumentTaskState,
  DocumentTaskView,
} from '@renderer/features/browse-document-tasks';
import {
  Badge,
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from '@renderer/shared/ui/kit';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { sourceAnalysisStarter } from './sourceAnalysisStarter';

const stageLabel: Record<DocumentTaskState, string> = {
  failed: '실패',
  partial: '확인 필요',
  stopped: '멈춤',
  unconfirmed: '확인 필요',
  ready: '대기',
  complete: '완료',
  review: '확인 필요',
  running: '진행 중',
};

type RegistrationDocumentProps = DocumentTaskDetailProps & {
  /** 문서 상세의 ‘등록 진행’ 탭 안: 제목·탭 없이 진행 내용만 보입니다(시안 DH-13). */
  embedded?: boolean;
};

/** Wiki 저장 전에도 원본과 등록 진행을 같은 문서 탭으로 열고, 저장된 결과가 있어야 본문으로 이동합니다. */
export function RegistrationDocument(
  props: RegistrationDocumentProps,
): JSX.Element {
  const { embedded, ...detail } = props;
  const { task } = detail;
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const saved = task.results.find(
    (item: DocumentTaskView['results'][number]): boolean => item.current,
  );
  const version = params.get('sourceVersion') ?? task.sourceVersion;
  const showingSource = params.get('view') === 'source';
  const resultPath = saved
    ? `/document?${new URLSearchParams({ path: saved.document })}`
    : null;
  const progress = (
    <DocumentTaskDetail
      {...detail}
      showSavedResult={!embedded}
      sourceName={
        <SourceFileName
          key={task.sourceVersion}
          sourceId={task.sourceId}
          version={task.sourceVersion}
          fallback={task.fileName}
          prefix=""
        />
      }
      sourceNotice={
        <MaskedSourceNotice
          key={task.sourceVersion}
          sourceId={task.sourceId}
          version={task.sourceVersion}
        />
      }
    />
  );
  if (embedded) return progress;

  /** 원본 판본 선택은 진행 중인 작업의 기준 판본을 바꾸지 않습니다. */
  function selectSource(nextVersion: string | null): void {
    const next = new URLSearchParams(params);
    if (nextVersion === null) {
      next.delete('view');
      next.delete('sourceVersion');
    } else {
      next.set('view', 'source');
      next.set('sourceVersion', nextVersion);
    }
    setParams(next);
  }
  /** 저장된 Wiki를 열 때는 그 문서의 권한과 현재 판본을 다시 확인합니다. */
  function changeTab(value: string): void {
    if (value === 'progress') selectSource(null);
    else if (value === 'source') selectSource(task.sourceVersion);
    else if (resultPath)
      void navigate(
        value === 'relations' ? resultPath + '&view=relations' : resultPath,
        { state: { workflowReturnTo: task.detailPath } },
      );
  }
  return (
    <div className="mx-auto grid w-full min-w-0 max-w-page grid-cols-1 gap-4">
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold" data-slot="title">
          {task.title}
        </h1>
        <p className="text-sm text-muted-foreground">
          {task.fileName} ·{' '}
          <time dateTime={task.updatedAt}>
            {formatTimestamp(task.updatedAt)}
          </time>
        </p>
      </header>
      <Tabs
        value={showingSource ? 'source' : 'progress'}
        onValueChange={changeTab}
        className="grid min-w-0 gap-4"
      >
        <TabsList className="max-w-full overflow-x-auto overflow-y-hidden [scrollbar-width:none]">
          <TabsTrigger value="body" disabled={!saved}>
            본문
          </TabsTrigger>
          <TabsTrigger value="source">원본</TabsTrigger>
          <TabsTrigger value="progress">
            등록 진행{' '}
            <Badge
              className="px-1"
              variant={
                task.state === 'complete'
                  ? 'success'
                  : task.state === 'failed'
                    ? 'destructive'
                    : task.state === 'running'
                      ? 'info'
                      : 'warning'
              }
            >
              {stageLabel[task.state]}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="relations" disabled={!saved}>
            관계
          </TabsTrigger>
        </TabsList>
        <TabsContent value="source" className="mt-0">
          {showingSource && (
            <SourceDetail
              key={version}
              sourceId={task.sourceId}
              version={version}
              embedded={{ onVersionChange: selectSource }}
              analysisStarter={sourceAnalysisStarter}
            />
          )}
        </TabsContent>
        <TabsContent value="progress" className="mt-0 grid gap-3">
          {progress}
        </TabsContent>
      </Tabs>
    </div>
  );
}
