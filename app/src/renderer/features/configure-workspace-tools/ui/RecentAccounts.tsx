import type { JSX } from 'react';
import {
  ChevronRightIcon,
  EllipsisIcon,
  Loader2Icon,
  TriangleAlertIcon,
} from 'lucide-react';
import type { RememberedAccount } from '@contracts/connection.contract';
import { cn } from '@renderer/shared/lib/cn';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';
import type { ToolsFailure } from '../model/workspaceToolsState';

type RecentAccountsProps = {
  accounts: readonly RememberedAccount[];
  /** 지금 기억한 계정입니다. 이 계정은 목록에서 뺄 수 없습니다. */
  remembered: RememberedAccount | undefined;
  /** 방금 누른 계정입니다. 로그인 중 표시와 실패 안내를 그 줄에 붙입니다. */
  tried: RememberedAccount | null;
  busy: boolean;
  connecting: boolean;
  error: ToolsFailure | null;
  onLogin: (account: RememberedAccount) => void;
  onForget: (account: RememberedAccount) => void;
  onOther: () => void;
};

function sameAccount(
  left: RememberedAccount | null | undefined,
  right: RememberedAccount,
): boolean {
  return left?.name === right.name && left.serverUrl === right.serverUrl;
}

/** 계정 목록의 최근 접속 시각은 로컬 시간으로 표시합니다. */
function loginTime(value: string): string {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const time = date.toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  if (date.toDateString() === today.toDateString()) return '오늘 ' + time;
  if (date.toDateString() === yesterday.toDateString()) return '어제 ' + time;
  return date.toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
}
function serverLabel(serverUrl: string): string {
  return serverUrl.replace(/\/api\/v1\/?$/, '').replace(/^https?:\/\//, '');
}

/** 로그인 기록이 있을 때 먼저 보이는 ‘계정 고르기’(시안 LG A-13~15). 줄을 누르면 바로 로그인합니다. */
export function RecentAccounts({
  accounts,
  remembered,
  tried,
  busy,
  connecting,
  error,
  onLogin,
  onForget,
  onOther,
}: RecentAccountsProps): JSX.Element {
  return (
    <section aria-labelledby="recent-accounts-title" className="grid gap-3">
      <div className="grid gap-1">
        <h2 id="recent-accounts-title" className="m-0 text-base font-semibold">
          계정 고르기
        </h2>
        <p className="m-0 text-sm text-muted-foreground">
          이 PC에서 로그인했던 계정입니다.
        </p>
      </div>
      <ul aria-label="최근 계정" className="m-0 grid list-none gap-2 p-0">
        {accounts.map((account: RememberedAccount): JSX.Element => {
          const isTried = sameAccount(tried, account);
          const failed = isTried && !connecting && error !== null;
          const label = `${account.name} · ${serverLabel(account.serverUrl)}`;
          return (
            <li
              key={`${account.name}\u0000${account.serverUrl}`}
              className="grid gap-2"
              data-recent-account={account.name}
            >
              <div
                className={cn(
                  'flex items-center gap-3 rounded-lg border border-border bg-background p-3',
                  failed && 'border-destructive/60',
                )}
              >
                <button
                  type="button"
                  className="focus-ring flex min-w-0 flex-1 cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left text-foreground"
                  aria-label={`${label}로 로그인`}
                  disabled={busy}
                  onClick={(): void => onLogin(account)}
                >
                  <span
                    aria-hidden="true"
                    className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary-soft font-medium text-primary"
                  >
                    {Array.from(account.name)[0]}
                  </span>
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-medium">{account.name}</span>
                    <span className="truncate text-sm text-muted-foreground">
                      {serverLabel(account.serverUrl)}
                      {account.lastLoginAt && (
                        <time
                          dateTime={account.lastLoginAt}
                          title={new Date(account.lastLoginAt).toLocaleString(
                            'ko-KR',
                          )}
                        >
                          {' '}
                          · {loginTime(account.lastLoginAt)}
                        </time>
                      )}
                    </span>
                  </span>
                </button>
                {sameAccount(remembered, account) ? null : (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`${account.name} 더보기`}
                        disabled={busy}
                      >
                        <EllipsisIcon />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem
                        onSelect={(): void => onForget(account)}
                      >
                        목록에서 빼기
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {/* 시안 LG-01·LG-02: 더보기 뒤 맨 오른쪽에 이동 표시(로그인 중이면 도는 표시)를 둡니다. */}
                {isTried && connecting ? (
                  <Loader2Icon
                    className="size-4 shrink-0 animate-spin text-primary"
                    aria-label="로그인 중"
                  />
                ) : (
                  <ChevronRightIcon
                    className="size-4 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
              </div>
              {failed ? (
                <Alert variant="destructive">
                  <TriangleAlertIcon />
                  <AlertTitle>{error.title}</AlertTitle>
                  <AlertDescription>
                    {error.detail} 서버 주소가 바뀌었다면 ‘다른 계정으로
                    로그인’에서 새 주소를 넣으세요.
                  </AlertDescription>
                  <AlertActions>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={(): void => onLogin(account)}
                    >
                      다시 시도
                    </Button>
                  </AlertActions>
                </Alert>
              ) : null}
            </li>
          );
        })}
      </ul>
      <Button
        variant="outline"
        className="w-full"
        disabled={busy}
        onClick={onOther}
      >
        다른 계정으로 로그인
      </Button>
    </section>
  );
}
