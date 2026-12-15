import { Button } from '@renderer/shared/ui/Button';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ClipboardCopyIcon, RefreshCw, SendIcon } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import type { JSX, ReactNode } from 'react';
import type {
  AiProvider,
  RuntimeCheck,
  RuntimeRequest,
  RuntimeSnapshot,
} from '@contracts/runtime.contract';
import { levelFromSnapshot } from '@renderer/shared/lib/useAiConnection';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { AiStatusCard } from './AiStatusCard';
import { RuntimeDiagnostics } from './RuntimeDiagnostics';
import type { ToolsFailure } from '../model/workspaceToolsState';
import styles from './WorkspaceTools.module.scss';

type PersonalAiSettingsProps = {
  state: RuntimeSnapshot | null;
  pending: RuntimeRequest['operation'] | null;
  error: ToolsFailure | null;
  onRequest: (request: RuntimeRequest) => Promise<void>;
  accountUsage?: ReactNode;
  usageLinkKey: string | null;
  /** 설정 페이지의 ‘진단 · 프로그램 위치’ 칸입니다. 프로그램 위치와 진단은 이 칸에 그립니다. */
  diagnosticsHost: HTMLElement | null;
};

/** 진단 결과를 붙여 넣기 좋은 글로 만듭니다. 경로는 사용자가 이미 보는 값만 담습니다. */
export function diagnosticsText(state: RuntimeSnapshot): string {
  return [
    `AI: ${state.settings.provider} · ${state.activeModel}`,
    `운영체제: ${state.platform}`,
    ...state.checks.map(
      (check: RuntimeCheck): string =>
        `${check.name}: ${check.status}${check.detail ? ` · ${check.detail}` : ''}`,
    ),
  ].join('\n');
}
const providers: Record<AiProvider, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
};

/** AI 선택·연결 상태와 사용자가 명시적으로 연 진단/사용량만 표시합니다. */
export function PersonalAiSettings({
  state,
  pending,
  error,
  onRequest,
  accountUsage,
  usageLinkKey,
  diagnosticsHost,
}: PersonalAiSettingsProps): JSX.Element {
  const navigate = useNavigate();
  const [copied, setCopied] = useState<'done' | 'failed' | null>(null);
  const titleId = useId();
  const advancedId = useId();
  const pathButton = useRef<HTMLButtonElement>(null);
  const selected = state?.settings.provider;
  const level =
    pending === 'connect-cli' ||
    pending === 'check-cli-login' ||
    pending === 'test-ai' ||
    pending === 'select-provider'
      ? 'checking'
      : state
        ? levelFromSnapshot(state)
        : 'unknown';
  const busy = pending !== null || level === 'checking';
  const connection = state?.cliConnection;
  const connected = level === 'verified' || level === 'login';
  const showUsage =
    Boolean(accountUsage) &&
    (level === 'verified' || (level === 'login' && usageLinkKey !== null));
  const pathsNeeded = Boolean(
    state && (!state.settings.root || !state.settings.python),
  );

  useEffect((): void => {
    // 사용량 링크로 들어오면 카드 안의 한도 막대를 보이게 합니다.
    if (usageLinkKey !== null && showUsage)
      document
        .getElementById('account-usage')
        ?.scrollIntoView({ block: 'center' });
  }, [usageLinkKey, showUsage]);

  /** ‘위치 바꾸기’는 아래 진단 칸으로 옮겨 지금 AI의 위치 선택 단추에 초점을 둡니다. */
  function openPaths(): void {
    diagnosticsHost?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    pathButton.current?.focus({ preventScroll: true });
  }

  async function copyDiagnostics(): Promise<void> {
    if (!state) return;
    try {
      await navigator.clipboard.writeText(diagnosticsText(state));
      setCopied('done');
    } catch {
      setCopied('failed');
    }
  }

  return (
    <section className={styles.aiSettings} aria-labelledby={titleId}>
      <h3 id={titleId} className={styles.visuallyHidden}>
        사용할 AI
      </h3>
      {error && (
        <StatusNotice tone="error" title={error.title}>
          {error.detail}
        </StatusNotice>
      )}
      {state?.issue && (
        <StatusNotice tone="warning" title="저장된 설정을 확인해 주세요">
          {state.issue}
        </StatusNotice>
      )}
      {!state && (
        <div className={styles.utilityActions}>
          <p className={styles.note} role="status">
            {busy
              ? '연결 정보를 읽고 있습니다…'
              : '연결 정보를 읽지 못했습니다.'}
          </p>
          <Button
            variant="surface"
            type="button"
            className={styles.button}
            disabled={busy}
            onClick={(): void => {
              void onRequest({ operation: 'read' });
            }}
          >
            다시 읽기
          </Button>
        </div>
      )}
      {/* 시안 ST-01: AI마다 카드 한 장. 쓰는 AI는 상태·행동까지, 다른 AI는 누르면 바꿉니다. */}
      <div className="grid gap-2" role="group" aria-label="연결할 AI 선택">
        {(selected === 'codex'
          ? (['codex', 'claude'] as const)
          : (['claude', 'codex'] as const)
        ).map((provider: AiProvider): JSX.Element => {
          const pick = (
            <button
              type="button"
              data-slot="provider-pick"
              aria-pressed={selected === provider}
              disabled={busy || !state}
              className="rounded-sm bg-transparent p-0 text-left font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-100"
              onClick={(): void => {
                if (provider !== selected)
                  void onRequest({ operation: 'select-provider', provider });
              }}
            >
              {providers[provider]}
            </button>
          );
          if (state && provider === selected)
            return (
              <AiStatusCard
                key={provider}
                level={level}
                providerName={providers[selected]}
                name={pick}
                connection={
                  connection?.provider === selected ? connection : undefined
                }
                busy={busy}
                issue={Boolean(state.issue)}
                onRequest={onRequest}
                onChangePath={openPaths}
                advancedId={advancedId}
                canDiagnose={
                  selected === 'claude' && state.platform === 'win32'
                }
                diagnosing={pending === 'diagnose-claude'}
                diagnosticReport={state.diagnosticReport}
                usage={showUsage ? accountUsage : undefined}
              />
            );
          return (
            <div
              key={provider}
              className="relative flex items-center gap-3 rounded-lg border p-3 hover:bg-accent/40"
            >
              <span
                aria-hidden="true"
                className="size-4 shrink-0 rounded-full border border-input"
              />
              <div className="grid min-w-0 flex-1 gap-0.5 text-sm font-medium [&>button]:after:absolute [&>button]:after:inset-0">
                {pick}
                <span className="text-xs font-normal text-muted-foreground">
                  고르면 이 AI로 질문과 문서 분석을 합니다
                </span>
              </div>
            </div>
          );
        })}
      </div>
      {state && selected && (
        <>
          {connected && pathsNeeded && (
            <StatusNotice
              tone="warning"
              title="문서 처리 프로그램을 선택해 주세요"
            >
              아래 ‘진단 · 프로그램 위치’에서 프로그램 폴더와 Python 실행 파일을
              선택하세요.
            </StatusNotice>
          )}
          {state.restartRequired && (
            <p className={styles.restart} role="status">
              변경한 위치를 적용하려면 앱을 종료한 뒤 다시 열어 주세요.
            </p>
          )}
          {diagnosticsHost
            ? createPortal(
                <div
                  id={advancedId}
                  className="grid gap-3"
                  data-runtime-diagnostics
                >
                  <RuntimeDiagnostics
                    state={state}
                    pending={pending}
                    disabled={busy || level === 'waiting'}
                    providerName={providers[selected]}
                    providerPathRef={pathButton}
                    onRequest={onRequest}
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <KitButton
                      size="sm"
                      variant="outline"
                      onClick={(): void => {
                        void copyDiagnostics();
                      }}
                    >
                      <ClipboardCopyIcon />
                      진단 정보 복사
                    </KitButton>
                    <KitButton
                      size="sm"
                      variant="ghost"
                      onClick={(): void =>
                        void navigate('/report', {
                          state: {
                            reportFrom: {
                              path: '/settings?section=diagnostics',
                              screen: '설정 · 진단',
                            },
                          },
                        })
                      }
                    >
                      <SendIcon />
                      오류 보고에 붙여 열기
                    </KitButton>
                    {/* 시안 ST-01: 진단 칸 맨 아래 한 줄에 복사 · 오류 보고 · 다시 점검을 둡니다. */}
                    <KitButton
                      size="sm"
                      variant="ghost"
                      disabled={busy || level === 'waiting'}
                      onClick={(): void => {
                        void onRequest({ operation: 'diagnose' });
                      }}
                    >
                      <RefreshCw />
                      {pending === 'diagnose' ? '점검하는 중…' : '다시 점검'}
                    </KitButton>
                    {copied ? (
                      <span
                        role="status"
                        className="text-sm text-muted-foreground"
                      >
                        {copied === 'done'
                          ? '진단 정보를 복사했습니다.'
                          : '복사하지 못했습니다.'}
                      </span>
                    ) : null}
                  </div>
                </div>,
                diagnosticsHost,
              )
            : null}
        </>
      )}
    </section>
  );
}
