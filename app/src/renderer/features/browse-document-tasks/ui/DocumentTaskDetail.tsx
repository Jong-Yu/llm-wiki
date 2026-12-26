import type { JSX, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { Icon } from '@renderer/shared/ui/Icon';
import { IconButton } from '@renderer/shared/ui/IconButton';
import type {
  DocumentTaskAction,
  DocumentTaskStep,
  DocumentTaskStepState,
  DocumentTaskView,
} from '../model/documentTask.types';
import {
  AlertTriangle,
  Check,
  CircleAlert,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import {
  Badge,
  Button as KitButton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { DocumentTaskTabs } from './DocumentTaskTabs';
import styles from './DocumentTasks.module.scss';

export type DocumentTaskDetailProps = {
  task: DocumentTaskView;
  busy?: boolean;
  error?: string | null;
  onAction: (action: DocumentTaskAction) => void;
  onBack?: () => void;
  historyPath?: string;
  currentViewPath?: string;
  executionContent?: ReactNode;
  textReviewPath?: string;
  /** 문서 상세의 ‘등록 진행’ 탭 안: 제목·탭 없이 파일 한 줄부터 보입니다(시안 DH-13). */
  embedded?: boolean;
  sourceName?: ReactNode;
  /** 보관한 원본을 읽어야 알 수 있는 안내입니다. */
  sourceNotice?: ReactNode;
  showSavedResult?: boolean;
};
const stepLabels: Record<DocumentTaskStepState, string> = {
  complete: '완료',
  current: '진행 중',
  failed: '중단',
  waiting: '대기',
  ready: '대기',
  unconfirmed: '확인 필요',
  review: '내용 확인',
  stopped: '중단',
  unavailable: '기존 입력',
};

const sensitiveNotice = 'm-0 rounded-md bg-warning-soft/60 px-3 py-2 text-sm';

/** 결과 열람은 저장이나 재실행을 호출하지 않습니다. */
function documentPath(document: string): string {
  return `/document?${new URLSearchParams({ path: document })}`;
}

/** 현재 판본이 확인된 문서는 그 문서의 원본 탭에서 분석한 버전을 엽니다. */
function resultDocumentSourcePath(task: DocumentTaskView): string | null {
  const saved = task.results.find(
    (item: DocumentTaskView['results'][number]): boolean => item.current,
  );
  return saved
    ? `/document?${new URLSearchParams({ path: saved.document, view: 'source', sourceVersion: task.sourceVersion })}`
    : null;
}

/** 현재 문서의 등록 단계와 필요한 행동을 표시하며 읽기·복귀는 실행과 분리합니다. */
export function DocumentTaskDetail({
  task,
  busy = false,
  error = null,
  onAction,
  onBack,
  historyPath,
  currentViewPath,
  executionContent,
  textReviewPath,
  embedded = false,
  sourceName,
  sourceNotice,
  showSavedResult,
}: DocumentTaskDetailProps): JSX.Element {
  const navigate = useNavigate();
  const resultReturnState = {
    workflowReturnTo: currentViewPath ?? task.detailPath,
  };
  const sourcePath =
    resultDocumentSourcePath(task) ??
    `/source?${new URLSearchParams({ sourceId: task.sourceId, version: task.sourceVersion })}`;
  const recordPath =
    historyPath ??
    (task.jobId
      ? `/jobs?${new URLSearchParams({ jobId: task.jobId, view: 'history' })}`
      : `/documents?${new URLSearchParams({ taskId: task.id, view: 'history' })}`);
  const result =
    task.results.find(
      (item: DocumentTaskView['results'][number]): boolean => item.current,
    ) ?? task.results[0];
  const action = task.primaryAction;
  const done = task.state === 'complete' && !!result;
  const review =
    task.textReviewScopes.length > 0 ||
    (!!textReviewPath &&
      task.state === 'partial' &&
      task.steps[0]?.state === 'review');
  return (
    <div
      className={`${styles.root} ${styles.detail}`}
      // 문서 상세 탭 안에서는 탭 폭을 그대로 씁니다(시안 DH-13).
      style={embedded ? { maxWidth: 'none' } : undefined}
      data-task-detail={task.id}
    >
      {embedded ? (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">
            {sourceName ?? task.fileName}
            {task.format === 'pdf' && task.measurement?.total
              ? ` · ${task.measurement.total}쪽`
              : ''}
          </span>
          {task.format === 'docx' && !review && (
            <span className="text-sm text-muted-foreground">
              Word는 변환한 글을 원본과 직접 대조하는 단계가 없습니다
            </span>
          )}
          <Link
            className="ml-auto text-sm text-primary hover:underline"
            to={recordPath}
            state={resultReturnState}
          >
            처리 기록
          </Link>
        </div>
      ) : (
        <>
          <div className={styles.progressHeader}>
            {onBack && (
              <IconButton
                icon="arrow-left"
                label="문서 목록"
                onClick={onBack}
              />
            )}
            <span data-completed-steps>{task.completionLabel}</span>
          </div>
          <header className={styles.progressTitle}>
            <h1 className="flex items-center gap-2">
              {task.title}
              {done && (
                // 시안 JB-01: 끝난 작업은 제목 옆에 ‘✓ 완료’ 배지를 둡니다.
                <Badge variant="success">
                  <Check aria-hidden="true" />
                  완료
                </Badge>
              )}
            </h1>
            <p className={styles.meta}>
              {task.fileName} ·{' '}
              <time dateTime={task.updatedAt}>
                {formatTimestamp(task.updatedAt)}
              </time>
            </p>
          </header>
          <DocumentTaskTabs
            value="now"
            nowPath={currentViewPath ?? task.detailPath}
            logPath={recordPath}
            state={resultReturnState}
          />
        </>
      )}
      {sourceNotice}
      {task.maskedInConversion && (
        <p className={sensitiveNotice} role="status">
          변환한 글에서 비밀번호·인증키·주민등록번호 값을 가렸습니다. 보관한
          원본 파일에는 값이 남아 있을 수 있습니다.
        </p>
      )}
      {task.hasUnreadParts && (
        <p className={sensitiveNotice} role="status">
          읽지 못한 부분에는 비밀번호·인증키·주민등록번호 값이 있는지 확인하지
          못했습니다. 원본에서 직접 확인해 주세요.
        </p>
      )}
      {done ? (
        // 시안 JB-01 ‘현재 작업’: 끝난 작업은 결과·저장한 문서·분석한 원본·반영을 한 표로 보입니다.
        <section
          aria-label="현재 작업"
          data-progress-focus
          className="grid gap-4"
        >
          <dl className="m-0 grid grid-cols-[7rem_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">결과</dt>
            <dd className="m-0">
              {task.status}
              {task.results.length > 0 &&
                ` · 결과 ${task.results.filter((item: DocumentTaskView['results'][number]): boolean => item.current).length} / ${task.results.length} 저장`}
            </dd>
            {result && (
              <>
                <dt className="text-muted-foreground">저장한 문서</dt>
                <dd className="m-0">
                  <Link
                    className="text-primary hover:underline"
                    to={documentPath(result.document)}
                    state={resultReturnState}
                  >
                    {result.title}
                  </Link>
                </dd>
              </>
            )}
            <dt className="text-muted-foreground">분석한 원본</dt>
            <dd className="m-0">
              {task.fileName} · {formatTimestamp(task.updatedAt)}
            </dd>
            {result && (
              <>
                <dt className="text-muted-foreground">반영</dt>
                <dd className="m-0">
                  {result.current
                    ? '지금 문서에 반영된 결과'
                    : '이전 저장본 · 현재 판본 확인 필요'}
                </dd>
              </>
            )}
          </dl>
          <div className="flex gap-2">
            <KitButton variant="outline" size="sm" asChild>
              <Link to={sourcePath} state={resultReturnState}>
                분석 당시 원본 열기
              </Link>
            </KitButton>
          </div>
        </section>
      ) : (
        <RegistrationSteps
          task={task}
          busy={busy}
          error={error}
          review={review}
          action={action}
          onAction={onAction}
          reviewPath={textReviewPath ?? sourcePath}
          textReviewPath={textReviewPath}
          returnState={resultReturnState}
        />
      )}
      {!!task.cleanupWarningCount && (
        <p className="m-0 rounded-md bg-warning-soft p-3 text-sm" role="status">
          저장은 완료됐지만 임시 파일 정리 경고가 {task.cleanupWarningCount}건
          있습니다. 저장을 다시 실행하지 마세요.
        </p>
      )}
      {task.authorshipPending && (
        <p className="m-0 rounded-md bg-warning-soft p-3 text-sm" role="status">
          본문은 저장되었으며 작성 기록은 확인 대기 중입니다. 다시 저장하지
          마세요.
        </p>
      )}
      {executionContent}
      {!done && (
        <footer className={styles.progressFooter}>
          <div className={styles.savedLink}>
            {/* 문서 상세 탭 안에서는 지금 문서·원본 탭이 이미 있어 이동 링크를 두지 않습니다. */}
            {(!embedded || (showSavedResult && result)) && (
              <Link
                className={styles.textLink}
                to={result ? documentPath(result.document) : sourcePath}
                state={resultReturnState}
              >
                <Icon name={result ? 'file-text' : 'files'} />
                {result ? '저장된 문서 열기' : '원본 보기'}
              </Link>
            )}
            {result && !result.current && (
              <small>이전 저장본 · 현재 판본 확인 필요</small>
            )}
          </div>
          <div className={styles.progressTools}>
            <IconButton
              icon="upload"
              label="파일 교체"
              onClick={(): void => {
                void navigate(
                  `/register?${new URLSearchParams({ replaceSourceId: task.sourceId, version: task.sourceVersion })}`,
                  { state: resultReturnState },
                );
              }}
              style={{
                visibility:
                  (task.activeStep === 'convert' || task.inputLimited) &&
                  !['running', 'complete'].includes(task.state)
                    ? 'visible'
                    : 'hidden',
              }}
              tabIndex={
                (task.activeStep === 'convert' || task.inputLimited) &&
                !['running', 'complete'].includes(task.state)
                  ? undefined
                  : -1
              }
              aria-hidden={
                (task.activeStep !== 'convert' && !task.inputLimited) ||
                ['running', 'complete'].includes(task.state)
              }
            />
            {action?.id !== 'refresh' && (
              <IconButton
                icon="refresh-cw"
                label="새로고침"
                disabled={busy}
                onClick={(): void => onAction('refresh')}
              />
            )}
          </div>
        </footer>
      )}
    </div>
  );
}

type StepTone = 'done' | 'active' | 'wait' | 'failed' | 'review';
const stepTones: Record<DocumentTaskStepState, StepTone> = {
  complete: 'done',
  current: 'active',
  failed: 'failed',
  stopped: 'failed',
  review: 'review',
  unconfirmed: 'review',
  waiting: 'wait',
  ready: 'wait',
  unavailable: 'wait',
};
const attemptLabels: Readonly<
  Record<
    string,
    {
      label: string;
      variant: 'success' | 'destructive' | 'warning' | 'info' | 'neutral';
    }
  >
> = {
  running: { label: '진행 중', variant: 'info' },
  cancelling: { label: '중단 중', variant: 'warning' },
  complete: { label: '완료', variant: 'success' },
  partial: { label: '일부 변환', variant: 'warning' },
  failed: { label: '실패', variant: 'destructive' },
  cancelled: { label: '중단', variant: 'neutral' },
  stopped: { label: '중단', variant: 'destructive' },
  report_unconfirmed: { label: '저장 확인 필요', variant: 'warning' },
  '문자 확인 필요': { label: '내용 확인 필요', variant: 'warning' },
};

type RegistrationStep = Omit<DocumentTaskStep, 'id'> & {
  id: DocumentTaskStep['id'] | 'review';
};

/** PDF·프레젠테이션·이미지의 내용 확인은 사람이 할 일이 있는지와 실제 입력 준비 여부로만 표시합니다. */
function registrationSteps(
  task: DocumentTaskView,
  review: boolean,
): readonly RegistrationStep[] {
  const [conversion, ...other] = task.steps;
  if (
    !conversion ||
    (!review &&
      ![
        'pdf',
        'ppt',
        'pptx',
        'png',
        'jpg',
        'jpeg',
        'tiff',
        'tif',
        'webp',
        'bmp',
        'gif',
      ].includes(task.format ?? ''))
  )
    return task.steps;
  const needsReview =
    review && (task.state === 'review' || conversion.state === 'review');
  return [
    needsReview ? { ...conversion, state: 'complete' } : conversion,
    {
      id: 'review',
      title: '내용 확인',
      state: needsReview
        ? 'review'
        : conversion.state === 'complete'
          ? 'complete'
          : 'waiting',
      note: '',
    },
    ...other.map((step: DocumentTaskStep): DocumentTaskStep =>
      needsReview && step.state === 'review'
        ? { ...step, state: 'waiting' }
        : step,
    ),
  ];
}

/** 단계 아래 한 줄. 문자 변환은 처리한 쪽수를 그대로 보입니다. */
function stepDetail(
  step: RegistrationStep,
  measure: DocumentTaskView['measurement'],
): string {
  if (step.state === 'unavailable')
    return step.id === 'convert'
      ? '기록 없음'
      : step.id === 'wiki'
        ? '기존 문서'
        : '요청 없음';
  if (step.id === 'convert' && measure && measure.total !== null) {
    const count = `${measure.completed.toLocaleString('ko-KR')} / ${measure.total.toLocaleString('ko-KR')} ${measure.unit}`;
    if (step.state === 'current') return count;
    if (step.state === 'failed' || step.state === 'stopped')
      return `${count}에서 멈춤`;
  }
  return stepLabels[step.state];
}

type ExecutionRow = Pick<
  DocumentTaskView['attempts'][number],
  'id' | 'title' | 'state' | 'startedAt'
>;

/** 변환 횟수와 저장 단계별 결과를 구분합니다. 아직 실행하지 않은 단계와 추정 상태는 넣지 않습니다. */
function executionRows(
  task: DocumentTaskView,
  steps: readonly RegistrationStep[],
): ExecutionRow[] {
  const rows: ExecutionRow[] = [...task.attempts];
  for (const step of steps) {
    if (
      (step.id === 'wiki' || step.id === 'ontology') &&
      (step.state === 'complete' ||
        step.state === 'failed' ||
        step.state === 'stopped')
    ) {
      rows.push({
        id: step.id,
        title: step.title,
        state: step.state,
        startedAt: step.recordedAt ?? null,
      });
    }
  }
  return rows;
}

type RegistrationStepsProps = {
  task: DocumentTaskView;
  busy: boolean;
  error: string | null;
  review: boolean;
  action: DocumentTaskView['primaryAction'];
  onAction: (action: DocumentTaskAction) => void;
  reviewPath: string;
  textReviewPath?: string;
  returnState: { workflowReturnTo: string };
};

/** 시안 DH-13·DH-15 등록 진행: 단계 막대, 지금 할 일 한 줄, 실행 기록 표만 둡니다. */
function RegistrationSteps({
  task,
  busy,
  error,
  review,
  action,
  onAction,
  reviewPath,
  textReviewPath,
  returnState,
}: RegistrationStepsProps): JSX.Element {
  const measure = task.measurement;
  const steps = registrationSteps(task, review);
  const rows = executionRows(task, steps);
  const tone: 'destructive' | 'warning' | 'info' =
    error ||
    steps.some((step: RegistrationStep): boolean => step.state === 'failed') ||
    task.state === 'failed' ||
    task.state === 'stopped'
      ? 'destructive'
      : ['partial', 'review', 'unconfirmed'].includes(task.state) || review
        ? 'warning'
        : 'info';
  return (
    <section aria-label="현재 작업" className="grid gap-4">
      <ol
        className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-4 p-0"
        aria-label="문서 등록 단계"
      >
        {steps.map((step: RegistrationStep, index: number): JSX.Element => {
          const state = stepTones[step.state];
          return (
            <li
              key={step.id}
              className="grid gap-3"
              data-stage={step.id}
              data-state={step.state}
              aria-current={
                (step.id === 'review'
                  ? state === 'review'
                  : step.id === task.activeStep &&
                    state !== 'done' &&
                    !steps.some(
                      (entry: RegistrationStep): boolean =>
                        entry.id === 'review' && entry.state === 'review',
                    )) && task.state !== 'complete'
                  ? 'step'
                  : undefined
              }
            >
              <div
                className={cn(
                  'h-1 rounded-full bg-border',
                  state === 'done' && 'bg-success',
                  state === 'active' && 'bg-primary',
                  state === 'failed' && 'bg-destructive',
                  state === 'review' && 'bg-warning',
                )}
              />
              <div className="flex items-start gap-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-medium',
                    state === 'done' &&
                      'border-transparent bg-success-soft text-success',
                    state === 'active' && 'border-primary text-primary',
                    state === 'failed' &&
                      'border-transparent bg-destructive-soft text-destructive',
                    state === 'review' &&
                      'border-transparent bg-warning-soft text-warning',
                    state === 'wait' && 'text-muted-foreground',
                  )}
                >
                  {state === 'done' ? (
                    <Check className="size-4" />
                  ) : state === 'active' ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : state === 'failed' ? (
                    <X className="size-4" />
                  ) : state === 'review' ? (
                    <AlertTriangle className="size-4" />
                  ) : (
                    index + 1
                  )}
                </span>
                <div className="grid min-w-0">
                  <h2 className="m-0 text-base font-medium">{step.title}</h2>
                  <span
                    className={cn(
                      'text-sm text-muted-foreground',
                      state === 'failed' && 'text-destructive',
                      state === 'review' && 'text-warning',
                    )}
                  >
                    {stepDetail(step, measure)}
                  </span>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <div
        data-progress-focus
        className={cn(
          'flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm',
          tone === 'destructive' && 'bg-destructive-soft',
          tone === 'warning' && 'bg-warning-soft/60',
          tone === 'info' && 'bg-info-soft',
        )}
      >
        <CircleAlert
          aria-hidden="true"
          className={cn(
            'size-4 shrink-0',
            tone === 'destructive' && 'text-destructive',
            tone === 'warning' && 'text-warning',
            tone === 'info' && 'text-info',
          )}
        />
        <div className="grid min-w-0 flex-1">
          <h2
            className="m-0 text-sm font-medium"
            aria-live="polite"
            aria-atomic="true"
          >
            {task.status}
          </h2>
          <p className="m-0" role={error ? 'alert' : undefined}>
            {error ?? task.explanation.body}
          </p>
          {measure && (
            <div className="mt-2 grid gap-1" data-progress-measure>
              {measure.total !== null && (
                <progress
                  className="h-1.5 w-full accent-primary"
                  max={measure.total}
                  value={measure.completed}
                  aria-label="문자 변환 처리량"
                />
              )}
              <span className="tabular-nums text-muted-foreground">
                {measure.completed.toLocaleString('ko-KR')}
                {measure.total !== null &&
                  ` / ${measure.total.toLocaleString('ko-KR')}`}{' '}
                {measure.unit}
                {measure.percent !== null && ` · ${measure.percent}%`}
                {measure.remaining !== null &&
                  ` · 남은 ${measure.remaining.toLocaleString('ko-KR')} ${measure.unit}`}
              </span>
            </div>
          )}
        </div>
        <span className="flex shrink-0 items-center gap-1">
          {!review && textReviewPath && (
            <KitButton variant="ghost" size="sm" asChild>
              <Link to={textReviewPath} state={returnState}>
                내용 직접 입력
              </Link>
            </KitButton>
          )}
          {review && action?.id !== 'refresh' ? (
            <KitButton size="sm" asChild>
              <Link to={reviewPath} state={returnState}>
                등록할 내용 확인
              </Link>
            </KitButton>
          ) : action ? (
            <KitButton
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={(): void => onAction(action.id)}
            >
              {action.id === 'stop-conversion' ? null : <RefreshCw />}
              {action.label}
            </KitButton>
          ) : null}
        </span>
      </div>
      {rows.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead>실행</TableHead>
              <TableHead>결과</TableHead>
              <TableHead>시각</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((attempt: ExecutionRow): JSX.Element => {
              const result = attemptLabels[attempt.state] ?? {
                label: '상태 확인 필요',
                variant: 'warning' as const,
              };
              return (
                <TableRow key={attempt.id}>
                  <TableCell className="font-medium">{attempt.title}</TableCell>
                  <TableCell>
                    <Badge variant={result.variant}>{result.label}</Badge>
                  </TableCell>
                  <TableCell className="tabular-nums text-muted-foreground">
                    {attempt.startedAt ? (
                      <time dateTime={attempt.startedAt}>
                        {formatTimestamp(attempt.startedAt)}
                      </time>
                    ) : (
                      '기록 없음'
                    )}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

export type DocumentTaskDetailLoadingProps = {
  onBack?: () => void;
  error?: string | null;
  onRetry?: () => void;
  embedded?: boolean;
};

/** 최초 조회도 같은 배치를 유지하며 로딩 표시를 실제 처리 단계로 오인하지 않게 합니다. */
export function DocumentTaskDetailLoading({
  onBack,
  error = null,
  onRetry,
  embedded = false,
}: DocumentTaskDetailLoadingProps): JSX.Element {
  return (
    <div className={`${styles.root} ${styles.detail}`} data-task-loading>
      {embedded ? (
        <span aria-hidden="true" className={styles.loadingText}>
          단계 확인 중
        </span>
      ) : (
        <>
          <div className={styles.progressHeader}>
            {onBack && (
              <IconButton
                icon="arrow-left"
                label="문서 목록"
                onClick={onBack}
              />
            )}
            <span aria-hidden="true" className={styles.loadingText}>
              단계 확인 중
            </span>
          </div>
          <header className={styles.progressTitle}>
            <h1>등록 진행</h1>
            <p className={styles.meta}>문서 정보를 확인하고 있습니다.</p>
          </header>
          <DocumentTaskTabs value="now" nowPath="" logPath="" disabled />
        </>
      )}
      <section aria-label="진행 정보 조회" className="grid gap-4">
        <ol
          className="m-0 grid list-none grid-cols-3 gap-4 p-0"
          aria-label="문서 등록 단계"
          aria-hidden="true"
        >
          {['문자 변환', 'Wiki 생성', '관계 추출'].map(
            (title: string, index: number): JSX.Element => (
              <li key={title} className="grid gap-3">
                <div className="h-1 rounded-full bg-border" />
                <div className="flex items-start gap-3">
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-medium text-muted-foreground">
                    {index + 1}
                  </span>
                  <div className="grid min-w-0">
                    <span className="text-base font-medium">{title}</span>
                    <span className="text-sm text-muted-foreground">
                      확인 중
                    </span>
                  </div>
                </div>
              </li>
            ),
          )}
        </ol>
        <div
          data-progress-focus
          className={cn(
            'flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm',
            error ? 'bg-destructive-soft' : 'bg-info-soft',
          )}
        >
          <CircleAlert
            aria-hidden="true"
            className={cn(
              'size-4 shrink-0',
              error ? 'text-destructive' : 'text-info',
            )}
          />
          <div className="grid min-w-0 flex-1">
            <h2
              className="m-0 text-sm font-medium"
              aria-live="polite"
              aria-atomic="true"
            >
              {error
                ? '진행 정보를 확인하지 못했습니다'
                : '진행 정보를 읽고 있습니다'}
            </h2>
            <p className="m-0" role={error ? 'alert' : undefined}>
              {error ??
                '저장된 작업과 결과를 확인하고 있습니다. 다시 조회해도 문서 처리를 새로 실행하지 않습니다.'}
            </p>
          </div>
          {error && onRetry && (
            <KitButton size="sm" variant="outline" onClick={onRetry}>
              <RefreshCw />
              다시 조회
            </KitButton>
          )}
        </div>
      </section>
    </div>
  );
}
