import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import { useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { Link } from 'react-router';
import { BrandMark } from '@renderer/shared/ui/BrandMark';
import { useWorkspaceTools } from '../model/useWorkspaceTools';
import type { RememberedAccount } from '@contracts/connection.contract';
import {
  ArrowLeftIcon,
  ArrowUpRight,
  Loader2,
  TriangleAlert,
} from 'lucide-react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import { RecentAccounts } from './RecentAccounts';
import { AssignmentWaiting } from './AssignmentWaiting';
import { ServerAccessForm } from './ServerAccessForm';
import styles from './WorkspaceTools.module.scss';

type WorkspaceLoginProps = {
  children: ReactNode;
  publicContent?: ReactNode;
  /** 소속 공간이 없는 관리자가 관리자 영역을 열 때 보일 화면입니다. */
  adminContent?: ReactNode;
  /** 배정 대기 화면에 덧붙일 칸(관리자에게 배정 요청)입니다. */
  waitingExtra?: ReactNode;
};

/** 인증이 없는 동안 자료 화면을 내리고 로그인 또는 공개 가이드를 표시합니다. */
export function WorkspaceLogin({
  children,
  publicContent,
  adminContent,
  waitingExtra,
}: WorkspaceLoginProps): JSX.Element {
  const tools = useWorkspaceTools(false);
  // 최근 계정이 있으면 계정 고르기를 먼저 보이고, ‘다른 계정으로 로그인’을 누르면 입력 화면으로 갑니다.
  const [other, setOther] = useState(false);
  const [tried, setTried] = useState<RememberedAccount | null>(null);
  const waiting =
    tools.connection?.status === 'connected' &&
    tools.connection.workspaces.length === 0;
  if (tools.connection?.status === 'connected' && !waiting) {
    const connection = tools.connection;
    // 보관된 페이지와 초안을 다른 주체·관점·권한에서 재사용하지 않습니다.
    const scope = JSON.stringify([
      connection.connectionId,
      connection.serverUrl,
      connection.userId,
      connection.selection,
      connection.accessRevision ?? connection.policyRevision,
      connection.workspaces,
    ]);
    return (
      <ReadQueriesProvider key={scope} identity={scope}>
        {children}
      </ReadQueriesProvider>
    );
  }
  if (publicContent) return <>{publicContent}</>;
  const admin =
    waiting && tools.connection?.status === 'connected'
      ? tools.connection.isAdmin === true
      : false;
  // 첫 관리자는 아직 어느 공간에도 없으므로 배정 대기 화면에서 관리자 영역을 바로 엽니다.
  if (admin && adminContent) return <>{adminContent}</>;
  const account = tools.connection?.rememberedAccount;
  const recent = tools.connection?.recentAccounts ?? [];
  const choosing = !waiting && !other && recent.length > 0;
  const inlineError = choosing && tried !== null;
  const formShown = !waiting && !choosing && !!tools.connection;
  // 시안 LG-07: 로그인 실패는 붉은 알림 칸이며, 입력 화면에서는 탭 바로 아래에 둡니다.
  const errorAlert = tools.connectionError ? (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertTitle>{tools.connectionError.title}</AlertTitle>
      <AlertDescription>{tools.connectionError.detail}</AlertDescription>
    </Alert>
  ) : null;
  return (
    <main className={`wiki-theme ${styles.loginPage}`} data-wiki-theme="light">
      <section
        className={`${styles.section} ${styles.login}${waiting ? ` ${styles.waiting}` : ''}`}
        aria-labelledby="account-title"
      >
        {/* 시안 LG-04: 입력 화면의 ‘← 최근 계정’은 로고 위에 둡니다. */}
        {formShown && recent.length > 0 ? (
          <KitButton
            variant="ghost"
            size="sm"
            className="-ml-2 w-fit text-muted-foreground"
            disabled={tools.connectionPending !== null}
            onClick={(): void => {
              tools.clearConnectionError();
              setTried(null);
              setOther(false);
            }}
          >
            <ArrowLeftIcon />
            최근 계정
          </KitButton>
        ) : null}
        <h1 id="account-title" className={styles.loginBrand}>
          {/* 시안 WT: 배정 대기 카드는 표시 없이 글자만 둡니다. */}
          {waiting ? null : <BrandMark className={styles.loginMark} />}
          LLM Wiki
        </h1>
        {tools.connectionError && !inlineError && !formShown && errorAlert}
        {tools.connection?.warning && (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>로그인 상태를 확인해 주세요</AlertTitle>
            <AlertDescription>{tools.connection.warning}</AlertDescription>
          </Alert>
        )}
        {waiting ? (
          <AssignmentWaiting
            account={account}
            checking={tools.connectionPending === 'refresh'}
            failed={tools.connectionError !== null}
            loggingOut={tools.connectionPending === 'disconnect'}
            onCheck={(): void => {
              void tools.refresh();
            }}
            onLogout={(): void => {
              void tools.disconnect();
            }}
            admin={admin}
            extra={waitingExtra}
          />
        ) : tools.connection && choosing ? (
          <RecentAccounts
            accounts={recent}
            remembered={account}
            tried={tried}
            busy={tools.connectionPending !== null}
            connecting={tools.connectionPending === 'connect'}
            error={tools.connectionError}
            onLogin={(next: RememberedAccount): void => {
              setTried(next);
              void tools.connect({ ...next, mode: 'login' });
            }}
            onForget={(next: RememberedAccount): void => {
              void tools.forgetRecent(next);
            }}
            onOther={(): void => {
              tools.clearConnectionError();
              setOther(true);
            }}
          />
        ) : tools.connection ? (
          <>
            <ServerAccessForm
              remembered
              name={account?.name ?? ''}
              serverUrl={account?.serverUrl ?? ''}
              busy={tools.connectionPending !== null}
              isConnecting={tools.connectionPending === 'connect'}
              onConnect={tools.connect}
              onModeChange={tools.clearConnectionError}
              notice={errorAlert}
            />
          </>
        ) : (
          // 시안 LG-09: 회색 칸 안의 돌아가는 표시와 한 줄 안내입니다.
          <div
            role={tools.connectionPending !== null ? 'status' : undefined}
            className="flex items-center gap-3 rounded-lg border bg-muted/40 p-3 text-sm"
          >
            {tools.connectionPending !== null ? (
              <Loader2
                aria-hidden="true"
                className="size-4 shrink-0 animate-spin text-primary"
              />
            ) : (
              <TriangleAlert
                aria-hidden="true"
                className="size-4 shrink-0 text-destructive"
              />
            )}
            {tools.connectionPending !== null
              ? '저장한 로그인 상태를 확인하고 있습니다…'
              : '로그인 상태를 불러오지 못했습니다.'}
          </div>
        )}
        <div className="mt-2 flex flex-wrap items-center gap-3">
          {tools.connectionError && !waiting && !inlineError && (
            <KitButton
              variant="link"
              size="sm"
              className="h-auto px-0"
              disabled={tools.connectionPending !== null}
              onClick={(): void => {
                void tools.refresh();
              }}
            >
              연결 다시 확인
            </KitButton>
          )}
          {waiting ? null : (
            <KitButton asChild variant="link" size="sm" className="h-auto px-0">
              <Link to="/guide">
                사용자 가이드
                <ArrowUpRight />
              </Link>
            </KitButton>
          )}
        </div>
      </section>
    </main>
  );
}
