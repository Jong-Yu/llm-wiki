import { useRouteTitle } from '@renderer/shared/lib/routeTitle';
import { documentDisplayName } from '@renderer/domains/documents';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { Check, InfoIcon, RefreshCwIcon, TriangleAlert } from 'lucide-react';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  formatTimestamp,
  formatTimestampWithZone,
} from '@renderer/shared/lib/formatTimestamp';
import type {
  AnalysisDetail,
  AnalysisExecutionInspection,
  AnalysisDetailResult,
  AnalysisReceipt,
} from '@contracts/analysis.contract';
import type { QuestionSession } from '@contracts/questionRuns.contract';
import { analysisGateway } from '@renderer/platform/analysis';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  EmptyState,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@renderer/shared/ui/kit';
import {
  analysisStatus,
  assertSessionScope,
  type AnalysisSource,
  readAnalysisSource,
  readSessionScope,
  SessionScopeError,
  throwIfScopeError,
} from '../api/aiSessions.api';
import { AnalysisJobSkeleton } from './AnalysisJobSkeleton';
import styles from './AiSessions.module.scss';
import { KnowledgeComparisons } from './KnowledgeComparisons';
import {
  AnalysisJobContext,
  AnalysisReceiptDetails,
} from './AnalysisReceiptDetails';

/** 자주 나오는 작업 막힘 사유의 쉬운 말입니다. 모르는 사유는 원래 이름을 보입니다. */
const BLOCKER_LABELS: Record<string, string> = {
  input_revalidation_required: '원본이 바뀌었는지 다시 확인해야 합니다',
  personal_ai_execution_required: '이 PC의 AI로 다시 실행해야 합니다',
};
type AnalysisJobWorkspaceProps = {
  jobId: string | null;
  embedded?: boolean;
  workflowReturnTo?: string;
  onDetailChange?: (detail: AnalysisDetail) => void;
  allowExecution?: boolean;
};
type JobOperation = 'prepare' | 'execute' | 'stop' | 'cancel';

/** 같은 분석 기준의 저장 요청과 영수증을 맞춰 문서별 필수 결과를 확인합니다. */
function outputStatus({ job, receipts }: AnalysisDetail): string {
  const required = new Set<string>();
  for (const target of job.targets)
    for (const output of job.outputs)
      required.add(`${output}:${target.document}`);
  const byRequest = new Map(
    receipts.map((entry: AnalysisReceipt): [string, AnalysisReceipt] => [
      entry.request_id,
      entry,
    ]),
  );
  const current = new Set<string>();
  for (const result of job.result_summary.results) {
    const entry = byRequest.get(result.request_id);
    if (
      result.current_scope === false ||
      (result.basis_current !== undefined && result.basis_current !== true) ||
      result.state !== 'complete' ||
      !result.saved ||
      entry?.state !== 'complete' ||
      !entry.saved
    )
      continue;
    const output = result.stage === 'prepare_wiki' ? 'wiki' : 'ontology';
    const key = `${output}:${result.document}`;
    if (!required.has(key)) continue;
    if (entry.current_output?.status === 'changed')
      return '저장 후 문서가 바뀌었습니다';
    if (entry.current_output?.status === 'current') current.add(key);
  }
  return required.size > 0 &&
    required.size === job.result_summary.required_count &&
    current.size === required.size
    ? '지금 문서에 반영된 결과'
    : '현재 반영 여부 확인 필요';
}

/** 저장된 분석 작업을 직접 열고 조회·실행 준비·명시 실행·결과 확인을 같은 화면에서 처리합니다. */
export function AnalysisJobWorkspace({
  jobId,
  embedded = false,
  workflowReturnTo,
  onDetailChange,
  allowExecution = true,
}: AnalysisJobWorkspaceProps): JSX.Element {
  const active = useWorkspaceActivity();
  const [detail, setDetail] = useState<AnalysisDetail | null>(null);
  const [inspection, setInspection] =
    useState<AnalysisExecutionInspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const cancelConfirmationId = useId();
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const cancelHeading = useRef<HTMLHeadingElement>(null);
  const statusHeading = useRef<HTMLHeadingElement>(null);
  const scope = useRef<QuestionSession | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const valid = jobId !== null && /^[a-f0-9]{32}$/.test(jobId);
  useEffect((): void => {
    if (detail) onDetailChange?.(detail);
  }, [detail, onDetailChange]);
  const resultState = workflowReturnTo ? { workflowReturnTo } : undefined;

  const read = useCallback((): Promise<void> => {
    if (!jobId || !/^[a-f0-9]{32}$/.test(jobId) || pending.current)
      return Promise.resolve();
    const request = ++generation.current;
    pending.current = true;
    return readSessionScope()
      .then(async (session: QuestionSession): Promise<void> => {
        if (!mounted.current || request !== generation.current) return;
        setBusy(true);
        setError(null);
        setInspection(null);
        const result = await analysisGateway.read({
          connectionId: session.connectionId,
          jobId,
        });
        await assertSessionScope(session);
        if (!mounted.current || request !== generation.current) return;
        if (!result.ok) {
          throwIfScopeError(result.error);
          throw new Error(result.error.message);
        }
        if (result.data.job.job_id !== jobId)
          throw new Error('요청한 작업의 응답을 확인할 수 없습니다.');
        scope.current = session;
        setDetail(result.data);
        setInspection(null);
      })
      .catch((cause: unknown): void => {
        if (mounted.current && request === generation.current) {
          // 접근 범위 오류는 이전 판본의 상세·실행 준비까지 폐기합니다.
          if (cause instanceof SessionScopeError) {
            scope.current = null;
            setDetail(null);
            setInspection(null);
            setConfirmCancel(false);
          }
          setError(
            cause instanceof Error ? cause.message : '작업을 읽지 못했습니다.',
          );
        }
      })
      .finally((): void => {
        if (mounted.current && request === generation.current) {
          pending.current = false;
          setBusy(false);
        }
      });
  }, [jobId]);

  useEffect((): (() => void) => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
      generation.current += 1;
      pending.current = false;
    };
  }, []);
  useEffect((): void => {
    if (active) void read();
  }, [active, read]);

  const running =
    detail?.local.status === 'running' || detail?.job.lease_status === 'active';
  useEffect((): (() => void) | undefined => {
    if (!active || !running || error) return;
    const timer = window.setInterval((): void => {
      void read();
    }, 1500);
    return (): void => window.clearInterval(timer);
  }, [active, running, error, read]);

  // 같은 화면의 확인 영역으로 이동하고 닫을 때 원래 행동으로 돌아갑니다.
  useEffect((): void => {
    if (confirmCancel && active) cancelHeading.current?.focus();
  }, [confirmCancel, active]);

  /** 조회한 작업 판본을 고정하고 오류 뒤에는 실행 준비를 다시 요구합니다. */
  async function operate(operation: JobOperation): Promise<void> {
    if (!allowExecution) return;
    const session = scope.current;
    if (!session || !detail || !jobId || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await assertSessionScope(session);
      const request = { connectionId: session.connectionId, jobId };
      if (operation === 'prepare') {
        const result = await analysisGateway.inspectExecution(request);
        await assertSessionScope(session);
        if (!mounted.current) return;
        if (!result.ok) {
          throwIfScopeError(result.error);
          throw new Error(result.error.message);
        }
        if (result.data.detail.job.job_id !== jobId)
          throw new Error('요청한 작업의 실행 준비를 확인할 수 없습니다.');
        setInspection(result.data);
        setDetail(result.data.detail);
      } else {
        let result: AnalysisDetailResult;
        if (operation === 'execute') {
          if (!inspection?.mode || inspection.blockers.length) return;
          result = await analysisGateway.execute({
            ...request,
            expectedJobRevision: inspection.detail.job.job_revision,
            mode: inspection.mode,
          });
        } else if (operation === 'stop')
          result = await analysisGateway.stopLocal(request);
        else
          result = await analysisGateway.cancel({
            ...request,
            expectedJobRevision: detail.job.job_revision,
          });
        await assertSessionScope(session);
        if (!mounted.current) return;
        setInspection(null);
        if (!result.ok) {
          throwIfScopeError(result.error);
          throw new Error(result.error.message);
        }
        if (result.data.job.job_id !== jobId)
          throw new Error('요청한 작업의 처리 결과를 확인할 수 없습니다.');
        setDetail(result.data);
        setConfirmCancel(false);
        if (operation === 'cancel' && active)
          requestAnimationFrame((): void => statusHeading.current?.focus());
      }
    } catch (cause: unknown) {
      if (mounted.current) {
        setInspection(null);
        if (cause instanceof SessionScopeError) {
          scope.current = null;
          setDetail(null);
          setConfirmCancel(false);
        }
        setError(
          `${cause instanceof Error ? cause.message : '요청 결과를 확인하지 못했습니다.'} 작업 상태를 다시 읽은 뒤 확인해 주세요.`,
        );
      }
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const status = detail
    ? detail.job.result_summary.status === 'complete' &&
      detail.local.status === 'running'
      ? '저장 완료 · 후속 AI 작업 진행 중'
      : analysisStatus(detail.job)
    : '';
  const tone: 'success' | 'destructive' | 'info' | 'warning' | 'neutral' =
    !detail
      ? 'neutral'
      : status === '완료'
        ? 'success'
        : ['실패', '결과 거부됨'].includes(status)
          ? 'destructive'
          : status === '취소됨'
            ? 'neutral'
            : status === '실행 중' || status.startsWith('저장 완료')
              ? 'info'
              : 'warning';
  const title = detail?.job.targets[0]
    ? `${documentDisplayName(detail.job.targets[0].document)} · 문서 분석`
    : '분석 작업';
  const finished = status === '완료';
  const [source, setSource] = useState<{
    detail: AnalysisDetail;
    meta: AnalysisSource;
  } | null>(null);
  const original = source && source.detail === detail ? source.meta : null;
  const day = original && formatTimestamp(original.createdAt).split(' ')[0];
  useEffect((): (() => void) | undefined => {
    const session = scope.current;
    if (
      !active ||
      !detail ||
      !session ||
      !finished ||
      detail.job.job_id !== jobId
    )
      return;
    let current = true;
    void readAnalysisSource(session, detail.job.source_ref).then(
      (meta: AnalysisSource | null): void => {
        if (current && meta && scope.current === session)
          setSource({ detail, meta });
      },
      (cause: unknown): void => {
        if (!current || scope.current !== session) return;
        if (cause instanceof SessionScopeError) {
          scope.current = null;
          setDetail(null);
          setInspection(null);
          setConfirmCancel(false);
          setError(cause.message);
        }
      },
    );
    return (): void => {
      current = false;
    };
  }, [active, detail, finished, jobId]);
  useRouteTitle(
    `job:${jobId}`,
    !embedded && detail
      ? `분석 작업 · ${detail.job.registration?.title ?? documentDisplayName(detail.job.targets[0]?.document ?? '')}`
      : null,
  );
  return (
    <div className="mx-auto box-border grid w-full max-w-page gap-4">
      {valid && !embedded && !finished && (error || detail) ? (
        <HeaderActions>
          <Button
            variant="outline"
            disabled={busy}
            onClick={(): void => {
              void read();
            }}
          >
            <RefreshCwIcon />
            새로고침
          </Button>
        </HeaderActions>
      ) : null}
      {!valid ? (
        <EmptyState
          icon={InfoIcon}
          title="이 작업을 찾을 수 없습니다"
          description="작업 주소에는 번호만 있어 무엇이었는지 알 수 없습니다. 등록 진행에서 다시 열어 주세요."
        >
          <Button variant="outline" asChild>
            <Link to="/documents">문서 목록</Link>
          </Button>
        </EmptyState>
      ) : (
        <>
          {!embedded && detail ? (
            <div className="grid gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="m-0 text-2xl font-semibold">{title}</h1>
                <Badge variant={tone}>
                  {finished && <Check aria-hidden="true" />}
                  {status}
                </Badge>
              </div>
              <p
                className="m-0 text-sm text-muted-foreground"
                title={`분석 시작 · ${formatTimestampWithZone(detail.job.created_at)}`}
              >
                {original
                  ? `버전 ${original.version} 원본 · ${day}`
                  : `분석 시작 · ${formatTimestampWithZone(detail.job.created_at)}`}
              </p>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {busy && !detail ? <AnalysisJobSkeleton /> : null}
          {detail ? (
            <Tabs defaultValue="now">
              <TabsList>
                <TabsTrigger value="now">현재 작업</TabsTrigger>
                <TabsTrigger value="log">처리 기록</TabsTrigger>
              </TabsList>
              <TabsContent value="now" className="grid gap-4">
                <h3
                  className="sr-only"
                  ref={statusHeading}
                  tabIndex={-1}
                  aria-live="polite"
                  aria-atomic="true"
                >
                  {status}
                </h3>
                <dl className="m-0 grid grid-cols-[96px_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                  <dt className="text-muted-foreground">결과</dt>
                  <dd className="m-0">
                    {detail.local.message} · 결과{' '}
                    {detail.job.result_summary.saved_count} /{' '}
                    {detail.job.result_summary.required_count} 저장
                  </dd>
                  <dt className="text-muted-foreground">
                    {finished ? '저장한 문서' : '대상 문서'}
                  </dt>
                  <dd className="m-0 flex flex-wrap gap-x-3 gap-y-1">
                    {detail.job.targets.map(
                      (
                        target: AnalysisDetail['job']['targets'][number],
                      ): JSX.Element => (
                        <Link
                          key={target.document}
                          className="text-primary hover:underline"
                          to={`/document?path=${encodeURIComponent(target.document)}`}
                          state={resultState}
                        >
                          {documentDisplayName(target.document)}
                        </Link>
                      ),
                    )}
                  </dd>
                  <dt className="text-muted-foreground">분석한 원본</dt>
                  <dd className="m-0">
                    {original
                      ? `버전 ${original.version} · ${day}`
                      : (detail.job.registration?.title ?? '분석 당시 판본')}
                  </dd>
                  {finished && (
                    <>
                      <dt className="text-muted-foreground">반영</dt>
                      <dd className="m-0">{outputStatus(detail)}</dd>
                    </>
                  )}
                </dl>
                <div>
                  <Button variant="outline" size="sm" asChild>
                    <Link
                      to={`/source?sourceId=${detail.job.source_ref.source_id}&version=${detail.job.source_ref.source_version}`}
                      state={resultState}
                    >
                      분석 당시 원본 열기
                    </Link>
                  </Button>
                </div>
                {!finished && (
                  <div className="flex flex-wrap gap-2 [&>button]:inline-flex [&>button]:h-8 [&>button]:items-center [&>button]:rounded-md [&>button]:border [&>button]:px-3 [&>button]:text-sm disabled:[&>button]:opacity-50">
                    <Button
                      variant="outline"
                      size="sm"
                      type="button"
                      disabled={
                        busy ||
                        !allowExecution ||
                        detail.job.state === 'cancelled'
                      }
                      onClick={(): void => {
                        void operate('prepare');
                      }}
                    >
                      실행 가능 여부 확인
                    </Button>
                    {allowExecution && detail.local.status === 'running' && (
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        disabled={busy}
                        onClick={(): void => {
                          void operate('stop');
                        }}
                      >
                        이 기기의 실행 중단
                      </Button>
                    )}
                    {allowExecution &&
                      detail.job.state !== 'cancelled' &&
                      detail.job.result_summary.status !== 'complete' && (
                        <Button
                          variant="outline"
                          size="sm"
                          ref={cancelTrigger}
                          type="button"
                          disabled={busy}
                          aria-expanded={confirmCancel}
                          aria-controls={
                            confirmCancel ? cancelConfirmationId : undefined
                          }
                          onClick={(): void => setConfirmCancel(true)}
                        >
                          작업 취소 검토
                        </Button>
                      )}
                  </div>
                )}
                {detail.job.blockers.length > 0 &&
                  detail.job.result_summary.status !== 'complete' && (
                    <Alert variant="warning" aria-label="필요한 작업">
                      <TriangleAlert />
                      <AlertTitle>필요한 작업</AlertTitle>
                      <AlertDescription>
                        <ul className="m-0 grid list-disc gap-1 pl-4">
                          {detail.job.blockers.map(
                            (blocker: string): JSX.Element => (
                              <li key={blocker}>
                                {BLOCKER_LABELS[blocker] ?? blocker}
                              </li>
                            ),
                          )}
                        </ul>
                      </AlertDescription>
                    </Alert>
                  )}
                {allowExecution && inspection && (
                  <section
                    className={styles.resultGroup}
                    aria-label="실행 준비 결과"
                  >
                    <h3>실행 준비 결과</h3>
                    {inspection.blockers.length ? (
                      <ul className={styles.checkList}>
                        {inspection.blockers.map(
                          (blocker: string): JSX.Element => (
                            <li key={blocker}>{blocker}</li>
                          ),
                        )}
                      </ul>
                    ) : (
                      <p>
                        {inspection.mode === 'resume'
                          ? '기존 작업의 미완료 단계를 이어갈 수 있습니다.'
                          : inspection.mode === 'start'
                            ? '현재 기준으로 실행할 수 있습니다.'
                            : '현재 시작할 실행이 없습니다.'}
                      </p>
                    )}
                    {inspection.mode && (
                      <Button
                        variant="default"
                        size="sm"
                        type="button"

                        disabled={busy || inspection.blockers.length > 0}
                        onClick={(): void => {
                          void operate('execute');
                        }}
                      >
                        {inspection.mode === 'resume'
                          ? '이 작업 이어서 실행'
                          : '이 작업 실행'}
                      </Button>
                    )}
                  </section>
                )}
                {allowExecution && confirmCancel && (
                  <section
                    id={cancelConfirmationId}
                    className={styles.resultGroup}
                    aria-label="작업 취소 확인"
                  >
                    <h3 ref={cancelHeading} tabIndex={-1}>
                      작업 취소 확인
                    </h3>
                    <p>
                      이 분석 작업의 진행을 취소합니다. 이미 저장된 문서와
                      결과는 보존됩니다.
                    </p>
                    <div className={styles.actions}>
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        disabled={busy}
                        onClick={(): void => {
                          void operate('cancel');
                        }}
                      >
                        이 작업 취소
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        type="button"
                        onClick={(): void => {
                          setConfirmCancel(false);
                          cancelTrigger.current?.focus();
                        }}
                      >
                        돌아가기
                      </Button>
                    </div>
                  </section>
                )}
              </TabsContent>
              <TabsContent value="log" className="grid gap-4">
                <KnowledgeComparisons
                  key={jobId}
                  jobId={jobId}
                  documentPath={null}
                  watch={
                    detail.local.status === 'running' ||
                    detail.job.lease_status === 'active'
                  }
                />
                <section aria-label="저장 결과" className="grid gap-2">
                  <h2 className="text-sm font-semibold">저장 결과</h2>
                  {detail.receiptErrors.map(
                    (
                      failure: AnalysisDetail['receiptErrors'][number],
                    ): JSX.Element => (
                      <p role="alert" key={failure.requestId}>
                        {failure.message}
                      </p>
                    ),
                  )}
                  {detail.receipts.length === 0 && (
                    <p>확인된 저장 기록이 없습니다.</p>
                  )}
                  {detail.receipts.map(
                    (
                      receipt: AnalysisDetail['receipts'][number],
                    ): JSX.Element => (
                      <article
                        className={styles.receipt}
                        key={receipt.request_id}
                      >
                        <p>
                          {receipt.saved === true
                            ? '저장됨'
                            : receipt.saved === false
                              ? '저장되지 않음'
                              : '저장 여부 미확인'}
                        </p>
                        {receipt.receipt && (
                          <Link
                            to={`/document?path=${encodeURIComponent(receipt.receipt.document)}`}
                            state={resultState}
                          >
                            {documentDisplayName(receipt.receipt.document)}
                          </Link>
                        )}
                        {receipt.cleanup_failures.length > 0 && (
                          <p>
                            저장은 완료됐지만 임시 파일 정리 경고가 있습니다.
                            저장을 반복하지 마세요.
                          </p>
                        )}
                        <AnalysisReceiptDetails receipt={receipt} />
                      </article>
                    ),
                  )}
                </section>
                <AnalysisJobContext job={detail.job} />
              </TabsContent>
            </Tabs>
          ) : null}
        </>
      )}
    </div>
  );
}
