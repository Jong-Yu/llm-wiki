import { useEffect, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import type { WorkspaceMembership } from '@contracts/connection.contract';
import { cn } from '@renderer/shared/lib/cn';
import { LogOut } from 'lucide-react';
import { Button as KitButton, PageSection } from '@renderer/shared/ui/kit';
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

/** 설정 한 칸입니다. 주소로 고른 칸은 왼쪽 줄로 표시합니다. */
/** 시안 ST-01 ‘· 편집·검토 권한’처럼 지금 작업 공간의 쓰기 권한을 짧게 붙입니다. */
function roleLabel(permissions: string[] | undefined): string {
  if (!permissions) return '';
  const edit = permissions.includes('write');
  const review = permissions.includes('ontology_review');
  return edit && review
    ? ' · 편집·검토 권한'
    : edit
      ? ' · 편집 권한'
      : review
        ? ' · 검토 권한'
        : ' · 읽기 권한';
}

function SettingsSection({
  id,
  title,
  description,
  highlighted,
  busy,
  children,
}: SettingsSectionProps): JSX.Element {
  return (
    <PageSection
      id={`settings-${id}`}
      data-settings-section={id}
      titleId={`settings-${id}-title`}
      title={title}
      description={description}
      highlighted={highlighted}
      aria-busy={busy}
      // 시안 ST-01: 첫 칸도 위아래 24px 여백을 둡니다.
      className="first:pt-6"
    >
      {children}
    </PageSection>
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
      // 시안 ST-02~05: 이미 보이는 칸은 움직이지 않고, 진단 칸은 끝까지 보이게 내립니다.
      ?.scrollIntoView({ block: focus === 'diagnostics' ? 'end' : 'nearest' });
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
      <div className={cn(styles.main, 'mx-auto w-full max-w-page')}>
        <SettingsSection
          id="account"
          title="계정"
          highlighted={false}
          busy={busy}
        >
          {connected ? (
            // 시안 ST-01: 머리글자 · 이름 · 주소와 연결 상태 한 줄, 오른쪽에 연결 확인 · 로그아웃입니다.
            <div className="grid gap-3">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <span
                  className="grid size-9 shrink-0 place-items-center rounded-full bg-primary-soft text-sm font-medium text-primary"
                  aria-hidden="true"
                >
                  {Array.from(connected.displayName ?? '사')[0]}
                </span>
                <div className="grid min-w-0 flex-1 basis-28 grid-cols-1 gap-0.5">
                  <strong className="truncate font-medium">
                    {connected.displayName ?? '로그인한 사용자'}
                    {roleLabel(
                      connected.workspaces.find(
                        (item: WorkspaceMembership): boolean =>
                          item.id === connected.selection?.tenant,
                      )?.permissions,
                    )}
                  </strong>
                  <span className="text-sm wrap-anywhere text-muted-foreground sm:truncate">
                    {connected.serverUrl.replace(/api\/v1\/$/, '')} ·{' '}
                    <span className="text-success">
                      {busy ? '확인 중' : '연결됨'}
                    </span>
                  </span>
                </div>
                <KitButton
                  variant="ghost"
                  disabled={busy}
                  onClick={(): void => {
                    void tools.disconnect();
                  }}
                >
                  <LogOut />
                  로그아웃
                </KitButton>
              </div>
              {/* 시안 ST-01: 계정은 한 줄입니다. 작업 공간 전환은 사이드바가 맡고, 아직 고르지 않았을 때만 여기서 고릅니다. */}
              <div className="grid gap-2 empty:hidden">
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
          title="AI 프로그램"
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
