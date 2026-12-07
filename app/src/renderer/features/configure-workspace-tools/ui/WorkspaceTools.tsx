import { Button } from '@renderer/shared/ui/Button';
import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import type { WorkspaceMembership } from '@contracts/connection.contract';
import { cn } from '@renderer/shared/lib/cn';
import type { JSX, ReactNode } from 'react';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { useWorkspaceTools } from '../model/useWorkspaceTools';
import { describeToolsProtection } from '../model/workspaceToolsState';
import { ServerAccessForm } from './ServerAccessForm';
import { WorkspaceAccessForm } from './WorkspaceAccessForm';
import { PersonalAiSettings } from './PersonalAiSettings';
import styles from './WorkspaceTools.module.scss';

/** 서버 계정과 개인 AI의 연결 설정을 조립합니다. */
type WorkspaceToolsProps = {
  accountUsage?: ReactNode;
  /** 화면(테마) 칸 내용입니다. 없으면 칸을 표시하지 않습니다. */
  appearance?: ReactNode;
};
type SectionId = 'account' | 'ai' | 'appearance' | 'diagnostics';

type SettingsSectionProps = {
  id: SectionId;
  title: ReactNode;
  description?: string;
  highlighted: boolean;
  busy?: boolean;
  children: ReactNode;
};

/** 설정 한 칸입니다. 왼쪽에 이름, 오른쪽에 내용을 두고 주소로 고른 칸은 왼쪽 줄로 표시합니다. */
function SettingsSection({
  id,
  title,
  description,
  highlighted,
  busy,
  children,
}: SettingsSectionProps): JSX.Element {
  return (
    <section
      id={`settings-${id}`}
      data-settings-section={id}
      aria-labelledby={`settings-${id}-title`}
      aria-busy={busy}
      className={cn(
        'relative grid scroll-mt-4 gap-4 border-b border-border py-6 last:border-b-0 md:grid-cols-[220px_minmax(0,1fr)] md:gap-8',
        highlighted &&
          'before:absolute before:inset-y-4 before:-left-4 before:w-1 before:rounded-full before:bg-primary',
      )}
    >
      <div className="grid content-start gap-1">
        <h2 id={`settings-${id}-title`} className="m-0 text-base font-semibold">
          {title}
        </h2>
        {description ? (
          <p className="m-0 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="grid min-w-0 content-start gap-3">{children}</div>
    </section>
  );
}

export function WorkspaceTools({
  accountUsage,
  appearance,
}: WorkspaceToolsProps): JSX.Element {
  const tools = useWorkspaceTools();
  const location = useLocation();
  const [search] = useSearchParams();
  const section = search.get('section');
  const focus: SectionId | null =
    section === 'ai' || section === 'appearance' || section === 'diagnostics'
      ? section
      : null;
  const [diagnosticsHost, setDiagnosticsHost] = useState<HTMLElement | null>(
    null,
  );
  // 주소로 고른 칸(예: 상태줄의 AI 설정)으로 내려 줍니다. 위쪽 칸 내용이 읽힌 뒤에도 한 번 더 맞춥니다.
  const runtimeLoaded = tools.runtime !== null;
  useEffect((): void => {
    if (!focus) return;
    document
      .getElementById(`settings-${focus}`)
      ?.scrollIntoView({ block: 'start' });
  }, [focus, location.key, runtimeLoaded]);
  const connected =
    tools.connection?.status === 'connected' ? tools.connection : null;
  const protection = tools.connection?.protection;
  const protectionNotice = describeToolsProtection(protection);
  const busy = tools.connectionPending !== null;
  const accountForm = tools.connection ? (
    <ServerAccessForm
      key={connected?.connectionId ?? 'disconnected'}
      serverUrl={
        connected?.serverUrl ??
        tools.connection.rememberedAccount?.serverUrl ??
        ''
      }
      name={
        connected?.displayName ?? tools.connection.rememberedAccount?.name ?? ''
      }
      busy={busy}
      isConnecting={tools.connectionPending === 'connect'}
      onConnect={tools.connect}
      onModeChange={tools.clearConnectionError}
    />
  ) : (
    <p className={styles.note}>
      {busy
        ? '현재 연결을 읽고 있습니다…'
        : '현재 연결 상태를 확인하지 못했습니다.'}
    </p>
  );

  return (
    <div className={styles.layout}>
      <div className={cn(styles.main, 'mx-auto w-full max-w-page px-4')}>
        <SettingsSection
          id="account"
          title="계정"
          highlighted={false}
          busy={busy}
        >
          {connected ? (
            <div className={styles.card}>
              <span className={styles.avatar} aria-hidden="true">
                {Array.from(connected.displayName ?? '사')[0]}
              </span>
              <div>
                <strong>{connected.displayName ?? '로그인한 사용자'}</strong>
                <div className={styles.note}>
                  {connected.serverUrl.replace(/api\/v1\/$/, '')}
                </div>
              </div>
              <div className={styles.cardActions}>
                <span className={styles.goodBadge}>
                  {busy ? '확인 중' : '연결됨'}
                </span>
                <button
                  type="button"
                  className={styles.textButton}
                  disabled={busy}
                  onClick={(): void => {
                    void tools.refresh();
                  }}
                >
                  연결 확인
                </button>
                <Button
                  variant="surface"
                  type="button"
                  className={styles.button}
                  disabled={busy}
                  onClick={(): void => {
                    void tools.disconnect();
                  }}
                >
                  로그아웃
                </Button>
              </div>
              <div className={styles.cardFooter}>
                <p className={styles.note}>
                  현재 작업 공간{' '}
                  <strong>
                    {connected.workspaces.find(
                      (item: WorkspaceMembership): boolean =>
                        item.id === connected.selection?.tenant,
                    )?.displayName ?? '선택 안 함'}
                  </strong>
                </p>
                {/* 전환은 사이드바가 맡고, 아직 고르지 않았을 때만 여기서 고릅니다. */}
                {!connected.selection?.tenant && (
                  <WorkspaceAccessForm
                    key={`${connected.connectionId}:${connected.policyRevision}`}
                    connection={connected}
                    busy={busy}
                    onSelect={tools.select}
                  />
                )}
              </div>
            </div>
          ) : (
            <div className={styles.connectionSummary}>
              <div className={styles.connectionState}>
                <span>연결 상태</span>
                <span className={connected ? styles.goodBadge : styles.badge}>
                  {busy ? '확인 중' : connected ? '연결됨' : '연결 전'}
                </span>
              </div>
              <div className={styles.utilityActions}>
                <button
                  type="button"
                  className={styles.textButton}
                  disabled={busy}
                  onClick={(): void => {
                    void tools.refresh();
                  }}
                >
                  연결 다시 확인
                </button>
                {protection?.saved && (
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={busy}
                    onClick={(): void => {
                      void tools.restore();
                    }}
                  >
                    저장한 연결 복원
                  </button>
                )}
                {(connected || protection?.saved) && (
                  <button
                    type="button"
                    className={styles.textButton}
                    disabled={busy}
                    onClick={(): void => {
                      void tools.disconnect();
                    }}
                  >
                    로그아웃
                  </button>
                )}
              </div>
            </div>
          )}
          {tools.connectionError && (
            <StatusNotice tone="error" title={tools.connectionError.title}>
              {tools.connectionError.detail}
            </StatusNotice>
          )}
          {tools.connection?.warning && (
            <StatusNotice tone="warning" title="연결 처리 안내">
              {tools.connection.warning}
            </StatusNotice>
          )}
          {protectionNotice && (
            <StatusNotice tone="warning" title={protectionNotice.title}>
              {protectionNotice.detail}
            </StatusNotice>
          )}
          {/* 다른 서버·계정은 로그아웃한 뒤 다시 로그인합니다. */}
          {!connected && accountForm}
        </SettingsSection>
        <SettingsSection
          id="ai"
          title={
            tools.runtime?.restartRequired
              ? 'AI 프로그램 · 재시작 필요'
              : 'AI 프로그램'
          }
          description="질문과 문서 처리에 쓸 AI를 고르고 연결합니다."
          highlighted={focus === 'ai'}
        >
          <PersonalAiSettings
            state={tools.runtime}
            pending={tools.runtimePending}
            error={tools.runtimeError}
            onRequest={tools.runRuntime}
            accountUsage={accountUsage}
            usageLinkKey={
              focus === 'ai' && location.hash === '#account-usage'
                ? location.key
                : null
            }
            diagnosticsHost={diagnosticsHost}
          />
        </SettingsSection>
        {appearance ? (
          <SettingsSection
            id="appearance"
            title="화면"
            highlighted={focus === 'appearance'}
          >
            {appearance}
          </SettingsSection>
        ) : null}
        <SettingsSection
          id="diagnostics"
          title="진단 · 프로그램 위치"
          description="문서 처리에 쓰는 프로그램의 위치와 확인 결과입니다."
          highlighted={focus === 'diagnostics'}
        >
          <div ref={setDiagnosticsHost} />
          {tools.runtime ? null : (
            <p className={styles.note}>
              {tools.runtimePending
                ? '프로그램 정보를 읽고 있습니다…'
                : '프로그램 정보를 읽지 못했습니다.'}
            </p>
          )}
        </SettingsSection>
      </div>
    </div>
  );
}
