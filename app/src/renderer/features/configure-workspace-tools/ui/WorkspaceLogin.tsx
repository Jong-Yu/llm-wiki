import { ReadQueriesProvider } from '@renderer/shared/lib/readQueries';
import { connectionGateway } from '@renderer/platform/connection';
import { useEffect, useState } from 'react';
import type { JSX, ReactNode, ComponentType } from 'react';
import { Link } from 'react-router';
import { BrandMark } from '@renderer/shared/ui/BrandMark';
import { useWorkspaceTools } from '../model/useWorkspaceTools';
import type {
  AccountRequest,
  RememberedAccount,
} from '@contracts/connection.contract';
import {
  ArrowLeftIcon,
  ArrowUpRight,
  Loader2,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import { RecentAccounts } from './RecentAccounts';
import { AssignmentWaiting } from './AssignmentWaiting';
import { ServerAccessForm } from './ServerAccessForm';
import styles from './WorkspaceTools.module.scss';

/** 서버 주소에서 사람이 알아볼 호스트 이름만 꺼냅니다. 주소가 아니면 그대로 둡니다. */
function serverHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

type WorkspaceLoginProps = {
  children: ReactNode;
  publicContent?: ReactNode;
  /** 소속 공간이 없는 관리자가 관리자 영역을 열 때 보일 화면입니다. */
  adminContent?: ReactNode;
  /** 배정 대기 화면에 덧붙일 칸(관리자에게 배정 요청)입니다. */
  waitingRequest?: ComponentType<{
    children: (request: ReactNode, actions: ReactNode) => JSX.Element;
  }>;
};

/** 인증이 없는 동안 자료 화면을 내리고 로그인 또는 공개 가이드를 표시합니다. */
export function WorkspaceLogin({
  children,
  publicContent,
  adminContent,
  waitingRequest: RequestPanel,
}: WorkspaceLoginProps): JSX.Element {
  const tools = useWorkspaceTools(false);
  // 최근 계정이 있으면 계정 고르기를 먼저 보이고, ‘다른 계정으로 로그인’을 누르면 입력 화면으로 갑니다.
  const [loginName, setLoginName] = useState('');
  const [hint, setHint] = useState<RememberedAccount | null>(null);
  const checkingSaved = !tools.connection && tools.connectionPending !== null;
  // 접속이 지연될 때에도 인증 정보가 없는 계정 힌트만 독립적으로 읽습니다.
  useEffect((): (() => void) | undefined => {
    if (!checkingSaved) return;
    let live = true;
    void connectionGateway
      .accountHint?.()
      .then((result: RememberedAccount | null): void => {
        if (live) setHint(result);
      })
      // 지난 계정 표시는 입력을 돕는 정보라 없어도 로그인할 수 있습니다.
      .catch((): void => {});
    return (): void => {
      live = false;
    };
  }, [checkingSaved]);
  const [other, setOther] = useState(false);
  const [tried, setTried] = useState<RememberedAccount | null>(null);
  // 시안 LG-11: 저장한 로그인에 주의가 있으면 먼저 ‘다시 로그인 / 로그아웃’만 묻고, 고르면 입력 칸을 엽니다.
  const [relogin, setRelogin] = useState(false);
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
  const checkingAccount = checkingSaved ? hint : account;
  const recent = tools.connection?.recentAccounts ?? [];
  const askRelogin = !waiting && !!tools.connection?.warning && !relogin;
  // 시안 LG-10: 로그인 상태를 읽지 못하면 상자 하나에 새로고침을 둡니다.
  // ‘다른 계정으로 로그인’을 누르면 상태를 못 읽었어도 입력 화면을 엽니다.
  const loadFailed =
    !waiting && !tools.connection && tools.connectionPending === null && !other;
  const choosing = !waiting && !other && recent.length > 0;
  const inlineError = choosing && tried !== null;
  const formShown =
    !waiting && !choosing && (!!tools.connection || other) && !askRelogin;
  // 시안 LG-07: 로그인 실패는 붉은 알림 칸이며, 입력 화면에서는 탭 바로 아래에 둡니다.
  const errorAlert = tools.connectionError ? (
    <Alert variant="destructive">
      <TriangleAlert />
      <AlertTitle>{tools.connectionError.title}</AlertTitle>
      <AlertDescription>
        {formShown &&
        loginName &&
        tools.connectionError.title === '로그인하지 못했습니다'
          ? `‘${loginName}’ 계정을 이 서버에서 찾을 수 없습니다. 이름을 확인하거나 회원가입하세요.`
          : tools.connectionError.detail}
      </AlertDescription>
    </Alert>
  ) : null;
  /** 배정 요청 요약과 행동을 상태 표와 하단으로 분리합니다. */
  function waitingCard(request: ReactNode, actions: ReactNode): JSX.Element {
    return (
      <AssignmentWaiting
        account={account}
        checking={tools.connectionPending === 'refresh'}
        failure={tools.connectionError?.title}
        loggingOut={tools.connectionPending === 'disconnect'}
        onCheck={(): void => {
          void tools.refresh();
        }}
        onLogout={(): void => {
          void tools.disconnect();
        }}
        admin={admin}
        request={request}
        actions={actions}
      />
    );
  }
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
        {tools.connectionError &&
          !waiting &&
          !inlineError &&
          !formShown &&
          !loadFailed &&
          errorAlert}
        {tools.connection?.warning && (
          <Alert variant="warning">
            <TriangleAlert />
            <AlertTitle>로그인 상태를 확인해 주세요</AlertTitle>
            <AlertDescription>{tools.connection.warning}</AlertDescription>
            {askRelogin && (
              <AlertActions>
                <KitButton size="sm" onClick={(): void => setRelogin(true)}>
                  다시 로그인
                </KitButton>
                <KitButton
                  size="sm"
                  variant="ghost"
                  disabled={tools.connectionPending !== null}
                  onClick={(): void => {
                    void tools.disconnect();
                  }}
                >
                  로그아웃
                </KitButton>
              </AlertActions>
            )}
          </Alert>
        )}
        {askRelogin ? null : waiting ? (
          RequestPanel && !admin ? (
            <RequestPanel
              key={
                tools.connection?.status === 'connected'
                  ? tools.connection.connectionId
                  : undefined
              }
            >
              {waitingCard}
            </RequestPanel>
          ) : (
            waitingCard(null, null)
          )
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
              void tools.connect({
                name: next.name,
                serverUrl: next.serverUrl,
                mode: 'login',
              });
            }}
            onForget={(next: RememberedAccount): void => {
              void tools.forgetRecent({
                name: next.name,
                serverUrl: next.serverUrl,
              });
            }}
            onOther={(): void => {
              tools.clearConnectionError();
              setOther(true);
            }}
          />
        ) : tools.connection || other ? (
          <>
            <ServerAccessForm
              remembered
              name={account?.name ?? ''}
              serverUrl={account?.serverUrl ?? ''}
              busy={tools.connectionPending !== null}
              isConnecting={tools.connectionPending === 'connect'}
              onConnect={(request: AccountRequest): Promise<void> => {
                setLoginName(request.mode === 'login' ? request.name : '');
                return tools.connect(request);
              }}
              onModeChange={tools.clearConnectionError}
              notice={errorAlert}
              nameRejected={
                tools.connectionError?.title === '로그인하지 못했습니다'
              }
            />
          </>
        ) : loadFailed ? (
          <Alert variant="destructive">
            <TriangleAlert />
            <AlertTitle>로그인 상태를 불러오지 못했습니다</AlertTitle>
            <AlertDescription>
              {tools.connectionError?.detail ??
                '서버에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도하세요.'}
            </AlertDescription>
            <AlertActions>
              <KitButton
                size="sm"
                onClick={(): void => {
                  void tools.refresh();
                }}
              >
                <RefreshCw />
                새로고침
              </KitButton>
              {/* 시안 LG-10: 새로고침 옆에 다른 계정으로 로그인 */}
              <KitButton
                size="sm"
                variant="outline"
                onClick={(): void => {
                  tools.clearConnectionError();
                  setOther(true);
                }}
              >
                다른 계정으로 로그인
              </KitButton>
            </AlertActions>
          </Alert>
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
            {tools.connectionPending !== null ? (
              // 시안 LG-09: 안내 아래에 확인 중인 계정 · 서버를 한 줄로 보입니다.
              <span className="grid min-w-0 gap-0.5">
                <span>저장한 로그인 상태를 확인하고 있습니다</span>
                {checkingAccount && (
                  <span className="truncate text-xs text-muted-foreground">
                    {[
                      checkingAccount.name,
                      serverHost(checkingAccount.serverUrl),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                )}
              </span>
            ) : (
              '로그인 상태를 불러오지 못했습니다.'
            )}
          </div>
        )}
        {/* 시안 CardFooter: 내용과 바닥글 사이 24 */}
        <div className="mt-6 flex flex-wrap items-center gap-3">
          {waiting || askRelogin || !tools.connection ? null : (
            <KitButton asChild variant="link" size="sm">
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
