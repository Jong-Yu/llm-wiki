import type { JSX, ReactNode } from 'react';
import type {
  RuntimeRequest,
  CliConnection,
  DiagnosticReport,
} from '@contracts/runtime.contract';
import type { AiConnectionLevel } from '@renderer/shared/lib/useAiConnection';
import {
  formatTimestamp,
  formatTimestampWithZone,
} from '@renderer/shared/lib/formatTimestamp';
import { Check } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { Badge, Button as KitButton } from '@renderer/shared/ui/kit';

type AiStatusCardProps = {
  level: AiConnectionLevel;
  providerName: string;
  /** 이름 자리(제공자 고르기 단추)입니다. 없으면 이름 글자만 보입니다. */
  name?: ReactNode;
  connection?: CliConnection;
  busy: boolean;
  issue: boolean;
  onRequest: (request: RuntimeRequest) => Promise<void>;
  /** Windows의 Claude 호출 실패에서만 진단 보고서 버튼을 보입니다. */
  canDiagnose: boolean;
  diagnosing: boolean;
  diagnosticReport?: DiagnosticReport;
  /** 시안 ST-01: 카드 아래쪽 선 밑에 바로 보이는 계정 한도 막대입니다. */
  usage?: ReactNode;
};
const DOT: Record<AiConnectionLevel, string> = {
  verified: 'bg-success',
  login: 'bg-info',
  required: 'bg-destructive',
  waiting: 'bg-warning',
  checking: 'bg-info',
  error: 'bg-destructive',
  unknown: 'bg-warning',
};

/** 오늘 확인한 호출은 시각만 짧게 보이고, 지난 호출은 날짜까지 보존합니다. */
function verifiedTimeLabel(value: string): string {
  const timestamp = formatTimestamp(value);
  return new Date(value).toDateString() === new Date().toDateString()
    ? `오늘 ${timestamp.slice(-5)}`
    : timestamp;
}

/** 연결 상태와 사유에 맞는 복구 동작을 제공합니다. */
export function AiStatusCard({
  level,
  providerName,
  name,
  connection,
  busy,
  issue,
  onRequest,
  canDiagnose,
  diagnosing,
  diagnosticReport,
  usage,
}: AiStatusCardProps): JSX.Element {
  const code = connection?.code;
  const callFailed = code?.startsWith('ai_') === true;
  const verifiedAt = connection?.verifiedAt;
  // 시안 ST-01~04: 상태 줄은 ‘점 · 짧은 상태’ 한 줄입니다.
  const title = {
    verified: '연결됨',
    login: '로그인만 확인 — 실제 호출은 아직',
    required: '로그인 필요',
    waiting: '브라우저에서 로그인 기다리는 중…',
    checking: '확인하는 중…',
    error: callFailed
      ? '호출 실패 — 프로그램이 응답하지 않음'
      : '연결 오류 — 프로그램이 응답하지 않음',
    unknown: '로그인 필요',
  }[level];
  const detail =
    level === 'verified' && verifiedAt ? (
      <time dateTime={verifiedAt} title={formatTimestampWithZone(verifiedAt)}>
        {verifiedTimeLabel(verifiedAt)} 확인
      </time>
    ) : level === 'error' &&
      connection?.message &&
      !/^(?:Codex|Claude(?: Code)?) 호출에 실패했습니다\.?$/u.test(
        connection.message,
      ) ? (
      connection.message
    ) : null;

  /** 명시한 동작만 실행하며 저장 설정 오류가 있으면 로그인·호출을 제한합니다. */
  function button(
    label: string,
    request: RuntimeRequest,
    variant: 'default' | 'outline' | 'ghost',
    blocked: boolean = false,
  ): JSX.Element {
    return (
      <KitButton
        variant={variant}
        className="h-auto min-h-8 max-w-full py-1 whitespace-normal"
        size="sm"
        disabled={busy || blocked}
        onClick={(): void => {
          void onRequest(request);
        }}
      >
        {label}
      </KitButton>
    );
  }

  const action = {
    verified: button('다시 확인', { operation: 'test-ai' }, 'ghost', issue),
    login: button('호출 확인', { operation: 'test-ai' }, 'default', issue),
    required: button('로그인', { operation: 'connect-cli' }, 'default', issue),
    waiting: button('취소', { operation: 'cancel-cli-login' }, 'outline'),
    checking: undefined,
    unknown: button('로그인', { operation: 'connect-cli' }, 'default', issue),
    error: button(
      '다시 연결',
      { operation: callFailed ? 'test-ai' : 'connect-cli' },
      'default',
      issue,
    ),
  }[level];
  return (
    // 시안 ST-01: 쓰는 AI는 주황 테두리 카드 한 장에 이름 · 상태 줄 · 오른쪽 행동을 둡니다.
    <div
      data-level={level}
      role={level === 'error' ? 'alert' : 'status'}
      className="grid min-w-0 grid-cols-1 gap-2 rounded-lg border border-primary/50 bg-primary-soft/20 p-3 sm:px-4"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <span
          aria-hidden="true"
          className="flex size-4 shrink-0 items-center justify-center rounded-full border border-primary bg-primary text-primary-foreground"
        >
          <Check className="size-3" />
        </span>
        <div className="grid min-w-0 flex-1 basis-24 grid-cols-1">
          <p className="m-0 flex flex-wrap items-center gap-2 font-medium">
            {name ?? providerName}
            <Badge variant="soft">쓰는 중</Badge>
          </p>
          <p
            className="m-0 flex min-w-0 items-center gap-2 text-sm text-muted-foreground"
            title={code ? `오류 코드: ${code}` : undefined}
          >
            <span
              aria-hidden="true"
              className={cn('size-2 shrink-0 rounded-full', DOT[level])}
            />
            <span className="min-w-0 wrap-anywhere sm:truncate">
              {title}
              {detail && <> · {detail}</>}
            </span>
          </p>
        </div>
        {action}
      </div>
      {usage && (
        <div className="grid min-w-0 grid-cols-1 gap-2 border-t pt-2 sm:ml-7">
          {usage}
        </div>
      )}
      {level === 'verified' && code === 'ai_verification_not_saved' && (
        <p role="status" className="m-0 ml-7 text-sm">
          {connection?.message}
        </p>
      )}
      {/* Windows의 Claude 호출 실패에서만 진단 보고서를 만들 수 있게 둡니다. */}
      {level === 'error' && canDiagnose && (
        <div className="ml-7 grid gap-2 text-sm">
          <p className="m-0 text-muted-foreground">
            진단 보고서는 Claude를 한 번 호출해 실행 단계와 메시지 종류만
            기록합니다. 경로·계정·응답 내용은 남기지 않습니다.
          </p>
          <KitButton
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={busy}
            onClick={(): void => {
              void onRequest({ operation: 'diagnose-claude' });
            }}
          >
            {diagnosing ? '진단하는 중…' : '진단 보고서 만들기'}
          </KitButton>
          {diagnosticReport && !diagnosing && (
            <p className="m-0" role="status">
              {diagnosticReport.message}
              {diagnosticReport.path && (
                <>
                  {' '}
                  <code>{diagnosticReport.path}</code>
                </>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
