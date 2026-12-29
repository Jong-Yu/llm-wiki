import { useRouteTitle } from '@renderer/shared/lib/routeTitle';
import { documentDisplayName } from '@renderer/domains/documents';
import { useEffect, useId, useRef } from 'react';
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
  AnalysisReceipt,
} from '@contracts/analysis.contract';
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
import { useAnalysisJob } from '../model/useAnalysisJob';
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
type AnalysisJobWorkspaceProps = { jobId: string | null };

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

/** 완료·실패·진행 중을 배지 색으로 구분하며 확인이 필요한 상태는 주의색입니다. */
function statusTone(
  status: string,
): 'success' | 'destructive' | 'info' | 'warning' | 'neutral' {
  if (status === '' || status === '취소됨') return 'neutral';
  if (status === '완료') return 'success';
  if (status === '실패' || status === '결과 거부됨') return 'destructive';
  if (status === '실행 중' || status.startsWith('저장 완료')) return 'info';
  return 'warning';
}

/** 저장된 분석 작업을 직접 열고 조회·실행 준비·명시 실행·결과 확인을 같은 화면에서 처리합니다. */
export function AnalysisJobWorkspace({
  jobId,
}: AnalysisJobWorkspaceProps): JSX.Element {
  const active = useWorkspaceActivity();
  const {
    valid,
    detail,
    inspection,
    source: original,
    status,
    finished,
    running,
    error,
    busy,
    confirmCancel,
    setConfirmCancel,
    read,
    operate,
  } = useAnalysisJob(jobId, active);
  const cancelConfirmationId = useId();
  const cancelTrigger = useRef<HTMLButtonElement>(null);
  const cancelHeading = useRef<HTMLHeadingElement>(null);
  const statusHeading = useRef<HTMLHeadingElement>(null);
  // 같은 화면의 확인 영역으로 이동하고 닫을 때 원래 행동으로 돌아갑니다.
  useEffect((): void => {
    if (confirmCancel && active) cancelHeading.current?.focus();
  }, [confirmCancel, active]);

  /** 취소가 확인되면 바뀐 상태 글자로 초점을 옮깁니다. */
  async function cancel(): Promise<void> {
    if ((await operate('cancel')) && active)
      requestAnimationFrame((): void => statusHeading.current?.focus());
  }

  const title = detail?.job.targets[0]
    ? `${documentDisplayName(detail.job.targets[0].document)} · 문서 분석`
    : '분석 작업';
  const day = original && formatTimestamp(original.createdAt).split(' ')[0];
  useRouteTitle(
    `job:${jobId}`,
    detail
      ? `분석 작업 · ${detail.job.registration?.title ?? documentDisplayName(detail.job.targets[0]?.document ?? '')}`
      : null,
  );
  return (
    <div className="mx-auto box-border grid w-full max-w-page gap-4">
      {valid && !finished && (error || detail) ? (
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
          {detail ? (
            <div className="grid gap-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="m-0 text-2xl font-semibold">{title}</h1>
                <Badge variant={statusTone(status)}>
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
                      disabled={busy || detail.job.state === 'cancelled'}
                      onClick={(): void => {
                        void operate('prepare');
                      }}
                    >
                      실행 가능 여부 확인
                    </Button>
                    {detail.local.status === 'running' && (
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
                    {detail.job.state !== 'cancelled' &&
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
                {inspection && (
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
                {confirmCancel && (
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
                          void cancel();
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
                  watch={running}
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
