import { Fragment, useEffect, useState, useSyncExternalStore } from 'react';
import type { JSX, ReactNode } from 'react';
import { Link, useNavigate } from 'react-router';
import {
  ArrowRightIcon,
  CheckIcon,
  CircleAlertIcon,
  FileTextIcon,
  RefreshCwIcon,
  UploadIcon,
  XIcon,
} from 'lucide-react';
import type { SourceFormat } from '@contracts/documents.contract';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { cn } from '@renderer/shared/lib/cn';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  PermissionNotice,
  Spinner,
} from '@renderer/shared/ui/kit';
import { importBatch, resetImportBatch } from '../model/ImportBatch';
import type { BatchRow, ImportBatch } from '../model/ImportBatch';
import type { ImportScope } from '../api/importRegistration.api';
import { importProcessingSession } from '../model/importProcessingSessions';
import { RegisteredTask } from './RegisteredTask';

type ImportBatchFormProps = {
  scope: ImportScope;
  onRefreshScope: () => void;
};

/** 형식마다 거칠 단계입니다. Word는 구조를 그대로 읽어 내용 확인을 건너뜁니다. */
function stepsFor(
  format: SourceFormat,
  extract: boolean,
): { steps: string[]; skip?: string } {
  const tail = extract ? ['Wiki 생성', '관계 추출'] : ['Wiki 생성'];
  if (format === 'md' || format === 'txt') return { steps: tail };
  if (format === 'xlsx') return { steps: ['표 읽기', ...tail] };
  if (format === 'docx')
    return { steps: ['구조 읽기', '내용 확인', ...tail], skip: '내용 확인' };
  return { steps: ['문자 변환', '내용 확인', ...tail] };
}

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${(bytes / 1024).toFixed(1)} KB`;
}

/** 숫자 뒤 ‘로/으로’를 읽는 소리에 맞춥니다(3 → 3으로, 2 → 2로). */
function withRo(value: number): string {
  const last = value % 10;
  const tens = value % 100 === 10 || (last === 0 && value > 0);
  return `${value}${last === 3 || last === 6 || tens ? '으로' : '로'}`;
}

/** ‘11월 20일’처럼 날짜만 짧게 씁니다. */
function shortDay(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

function StepChain({
  steps,
  skip,
}: {
  steps: string[];
  skip?: string;
}): JSX.Element {
  return (
    <span
      className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground"
      role="group"
      aria-label={`거칠 단계: ${steps.filter((step: string): boolean => step !== skip).join(', ')}`}
    >
      {steps.map((step: string, index: number): JSX.Element => (
        <Fragment key={step}>
          {index > 0 ? <ArrowRightIcon className="size-3" /> : null}
          <span
            className={cn(
              'rounded-sm px-1',
              step === skip ? 'line-through opacity-60' : 'bg-muted',
            )}
          >
            {step}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

/** 줄 안의 짧은 알림입니다. 행동 단추를 오른쪽에 둡니다. */
function InlineNotice({
  tone,
  children,
  action,
}: {
  tone: 'warning' | 'destructive';
  children: ReactNode;
  action?: ReactNode;
}): JSX.Element {
  return (
    <div
      role={tone === 'destructive' ? 'alert' : 'status'}
      className={cn(
        'ml-7 flex flex-wrap items-center gap-2 rounded-md px-3 py-2 text-sm',
        tone === 'destructive'
          ? 'bg-destructive-soft text-foreground'
          : 'bg-warning-soft text-foreground',
      )}
    >
      <CircleAlertIcon
        className={cn(
          'size-4 shrink-0',
          tone === 'destructive' ? 'text-destructive' : 'text-warning',
        )}
      />
      <span className="min-w-0 flex-1">{children}</span>
      {action ? (
        <span className="flex items-center gap-1">{action}</span>
      ) : null}
    </div>
  );
}

function FileRow({
  batch,
  row,
  extract,
  busy,
}: {
  batch: ImportBatch;
  row: BatchRow;
  extract: boolean;
  busy: boolean;
}): JSX.Element {
  const { steps, skip } = stepsFor(row.file.format, extract);
  const conflict = row.check.state === 'conflict' ? row.check : null;
  const locked =
    row.phase === 'uploading' ||
    row.phase === 'done' ||
    row.phase === 'unknown';
  return (
    <li
      aria-label={row.file.filename}
      className={cn(
        'grid gap-2 rounded-lg border p-3',
        conflict && row.phase === 'idle' && 'border-warning/60',
        row.phase === 'failed' && 'border-destructive/50',
      )}
    >
      <div className="flex items-center gap-3">
        <FileTextIcon className="size-4 shrink-0 text-info" />
        <span className="grid min-w-0 flex-1">
          <span className="truncate font-medium">{row.file.filename}</span>
          <span className="text-xs text-muted-foreground">
            {sizeLabel(row.file.sizeBytes)}
          </span>
        </span>
        {row.phase === 'uploading' || row.check.state === 'checking' ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Spinner className="size-3.5" />
            {row.phase === 'uploading'
              ? '내용 확인하고 올리는 중'
              : '같은 이름 확인 중'}
          </span>
        ) : row.phase === 'done' ? (
          <span className="flex items-center gap-1 text-xs text-success">
            <CheckIcon className="size-3.5" />
            등록함
          </span>
        ) : null}
        {locked ? null : (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`${row.file.filename} 빼기`}
            disabled={busy}
            onClick={(): void => batch.remove(row.key)}
          >
            <XIcon />
          </Button>
        )}
      </div>
      <div className="ml-7">
        <StepChain steps={steps} skip={skip} />
      </div>
      {row.phase === 'failed' ? (
        <InlineNotice
          tone="destructive"
          action={
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={busy}
              onClick={(): void => {
                void batch.retry(row.key);
              }}
            >
              <RefreshCwIcon />이 파일만 다시
            </Button>
          }
        >
          {row.error ?? '서버에 저장하지 못했습니다'}
        </InlineNotice>
      ) : null}
      {row.phase === 'unknown' ? (
        <InlineNotice
          tone="warning"
          action={
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              disabled={busy}
              onClick={(): void => {
                void batch.retry(row.key);
              }}
            >
              결과 확인
            </Button>
          }
        >
          {row.error ??
            '등록 결과를 확인하지 못했습니다. 다시 올리지 않고 결과를 확인합니다.'}
        </InlineNotice>
      ) : null}
      {(row.check.state === 'unknown' || (conflict && !conflict.numbered)) &&
      row.phase === 'idle' ? (
        <InlineNotice
          tone="warning"
          action={
            <Button
              size="sm"
              variant="outline"
              className="h-7"
              onClick={(): void => batch.recheck(row.key)}
            >
              다시 확인
            </Button>
          }
        >
          {conflict
            ? '같은 이름의 문서가 있고 붙일 번호를 찾지 못했습니다'
            : '같은 이름의 문서가 있는지 확인하지 못했습니다'}
        </InlineNotice>
      ) : null}
      {conflict?.numbered &&
      (row.phase === 'idle' || row.phase === 'failed') ? (
        <InlineNotice
          tone="warning"
          action={
            <>
              {conflict.existing ? (
                <Button
                  size="sm"
                  variant="outline"
                  aria-pressed={row.choice === 'version'}
                  className={cn(
                    'h-7',
                    row.choice === 'version' && 'border-primary text-primary',
                  )}
                  onClick={(): void => batch.setChoice(row.key, 'version')}
                >
                  버전 {withRo(conflict.existing.versionCount + 1)} 올리기
                </Button>
              ) : null}
              <Button
                size="sm"
                variant={row.choice === 'rename' ? 'outline' : 'ghost'}
                aria-pressed={row.choice === 'rename'}
                className={cn(
                  'h-7',
                  row.choice === 'rename' &&
                    conflict.existing &&
                    'border-primary text-primary',
                )}
                onClick={(): void => batch.setChoice(row.key, 'rename')}
              >
                다른 이름으로
                {row.choice === 'rename'
                  ? ` (${conflict.numbered.replace(/\.md$/, '')})`
                  : ''}
              </Button>
            </>
          }
        >
          {conflict.existing
            ? `같은 이름의 문서가 있습니다 · 버전 ${conflict.existing.versionCount}${
                shortDay(conflict.existing.updatedAt)
                  ? ` · ${shortDay(conflict.existing.updatedAt)}`
                  : ''
              }${
                row.choice === 'version' && conflict.existing.document
                  ? ' · 저장하기 전에 바뀐 곳을 보여 드립니다'
                  : ''
              }`
            : '같은 이름의 문서가 있습니다 · 번호를 붙여 따로 등록합니다'}
        </InlineNotice>
      ) : null}
    </li>
  );
}

/** 모두 올린 뒤의 이동입니다. 한 개면 그 진행 화면으로, 여러 개면 문서 목록으로 갑니다. */
function Finished({
  batch,
  onReset,
}: {
  batch: ImportBatch;
  onReset: () => void;
}): JSX.Element {
  const state = useSyncExternalStore(batch.subscribe, batch.getSnapshot);
  const navigate = useNavigate();
  const active = useWorkspaceActivity();
  const single = state.completed.length === 1 ? state.completed[0] : null;
  useEffect((): void => {
    if (!active || (single && batch.scope.canPrepare)) return;
    void navigate('/documents', { replace: true });
    onReset();
  }, [active, navigate, onReset, single, batch.scope.canPrepare]);
  if (single && batch.scope.canPrepare)
    return (
      <RegisteredTask
        session={importProcessingSession(
          batch.scope,
          single.completed,
          single.draft,
        )}
        onLeave={onReset}
      />
    );
  return (
    <p role="status" className="text-sm text-muted-foreground">
      등록을 마쳤습니다. 문서 목록으로 이동합니다…
    </p>
  );
}

/** 문서 등록(시안 RG) — 여러 파일을 고르고 파일마다 거칠 단계·같은 이름·실패를 그 줄에서 처리합니다. */
export function ImportBatchForm({
  scope,
  onRefreshScope,
}: ImportBatchFormProps): JSX.Element {
  const [batch, setBatch] = useState<ImportBatch>((): ImportBatch =>
    importBatch(scope),
  );
  const state = useSyncExternalStore(batch.subscribe, batch.getSnapshot);
  const aiRequired = useAiConnection().status === 'required';
  const allowed = scope.canRegister && scope.canPrepare;
  const rows = state.rows;
  const pending = rows.filter((row: BatchRow): boolean => row.phase === 'idle');
  const done = rows.filter((row: BatchRow): boolean => row.phase === 'done');
  const unresolved = rows.some(
    (row: BatchRow): boolean =>
      row.phase === 'failed' ||
      row.phase === 'unknown' ||
      row.phase === 'uploading',
  );
  const busy = state.uploading || state.choosing || state.scopeInvalid;
  if (rows.length > 0 && done.length === rows.length && !state.uploading)
    return (
      <Finished
        batch={batch}
        onReset={(): void => setBatch(resetImportBatch(scope))}
      />
    );
  return (
    // 시안 RG-05: 등록 권한이 없으면 안내 상자가 본문 폭 전체를 씁니다.
    <div className={`mx-auto grid w-full gap-4 ${allowed ? 'max-w-form' : ''}`}>
      {allowed ? null : <PermissionNotice what="문서 등록" />}
      {aiRequired ? (
        <Alert variant="info" role="status">
          <CircleAlertIcon />
          <AlertTitle>AI가 연결되어 있지 않습니다</AlertTitle>
          <AlertDescription>
            원본과 Wiki 문서는 저장됩니다. 관계 추출은 AI를 연결한 뒤에
            이어집니다.{' '}
            <Link className="text-primary underline" to="/settings?section=ai">
              AI 연결하기
            </Link>
          </AlertDescription>
        </Alert>
      ) : null}
      {state.scopeInvalid ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>작업 범위를 다시 확인해 주세요</AlertTitle>
          <AlertDescription>
            {state.error} 고른 파일과 등록 요청은 원래 범위에 남아 있습니다.{' '}
            <button
              type="button"
              className="text-primary underline"
              onClick={(): void => {
                void batch.revalidateScope().then(onRefreshScope);
              }}
            >
              현재 연결 확인
            </button>
          </AlertDescription>
        </Alert>
      ) : state.error ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>파일을 고르지 못했습니다</AlertTitle>
          <AlertDescription>{state.error}</AlertDescription>
        </Alert>
      ) : null}
      {allowed ? (
        <button
          type="button"
          data-slot="dropzone"
          disabled={busy}
          title="파일당 최대 20 MiB"
          onClick={(): void => {
            void batch.choose();
          }}
          className="grid w-full cursor-pointer place-items-center gap-1 rounded-lg border-2 border-dashed bg-transparent py-6 text-center text-sm text-muted-foreground transition-colors hover:border-primary/50 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {state.choosing ? (
            <Spinner className="size-5" />
          ) : (
            <UploadIcon className="size-5" />
          )}
          <span>
            {state.choosing ? (
              '파일을 고르는 중…'
            ) : (
              <>
                끌어다 놓거나 <span className="text-primary">파일 고르기</span>
              </>
            )}
          </span>
          <span className="text-xs">
            PDF · DOCX · XLSX · PPTX · 그림 · 여러 개 한 번에
          </span>
        </button>
      ) : null}
      {state.rejected.length > 0 ? (
        <Alert variant="warning" role="status">
          <CircleAlertIcon />
          <AlertTitle>{state.rejected.length}개는 받지 못했습니다</AlertTitle>
          <AlertDescription>
            <ul className="list-disc pl-4">
              {state.rejected.map(
                (item: { filename: string; message: string }): JSX.Element => (
                  <li key={item.filename}>
                    {item.filename} · {item.message}
                  </li>
                ),
              )}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
      {rows.length === 0 ? (
        allowed && (
          <p className="m-0 text-sm">
            <Link
              className="text-primary no-underline hover:underline"
              to="?input=text"
            >
              글 붙여넣기
            </Link>
          </p>
        )
      ) : (
        <ul aria-label="등록할 파일" className="m-0 grid list-none gap-2 p-0">
          {rows.map((row: BatchRow): JSX.Element => (
            <FileRow
              key={row.key}
              batch={batch}
              row={row}
              extract={scope.canExtract}
              busy={busy}
            />
          ))}
        </ul>
      )}
      {allowed && (
        <div className="flex items-center gap-3 border-t pt-4">
          <span role="status" className="text-sm text-muted-foreground">
            {state.uploading
              ? `파일마다 비밀번호·주민등록번호를 확인하고 올립니다 · ${done.length} / ${rows.length}`
              : done.length > 0 && unresolved
                ? `${done.length}개는 등록을 이어 갑니다 · 남은 파일을 처리해 주세요`
                : ''}
          </span>
          {done.length > 0 && !state.uploading ? (
            <Button variant="ghost" asChild>
              <Link to="/documents">문서 목록</Link>
            </Button>
          ) : null}
          <Button
            className="ml-auto"
            disabled={!allowed || !batch.ready()}
            onClick={(): void => {
              void batch.submitAll();
            }}
          >
            {state.uploading ? (
              <>
                <RefreshCwIcon className="animate-spin" />
                올리는 중
              </>
            ) : (
              `${pending.length || rows.length}개 등록`
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
