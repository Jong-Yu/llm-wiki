import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { ArrowRightIcon, FolderOpenIcon, Loader2Icon } from 'lucide-react';
import type {
  WorkspaceCounts,
  WorkspaceMembership,
} from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Checkbox,
  Label,
} from '@renderer/shared/ui/kit';
import { shortAgo } from '@renderer/shared/lib/shortAgo';

type WorkspacePickerProps = {
  connectionId: string;
  /** 마지막으로 쓴 작업 공간을 사용자마다 따로 기억합니다. */
  userId: string;
  description: string;
  workspaces: readonly WorkspaceMembership[];
};

type Usage = { last: string | null; at: Record<string, string>; auto: boolean };
const usageKey = (userId: string): string => `wiki.workspaceUsage.${userId}`;

/** 이 PC에 남긴 작업 공간 사용 기록입니다. 읽지 못하면 빈 기록으로 둡니다. */
function readUsage(userId: string): Usage {
  try {
    const value: unknown = JSON.parse(
      window.localStorage.getItem(usageKey(userId)) ?? 'null',
    );
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const data = value as Partial<Usage>;
      const at: Record<string, string> = {};
      if (data.at && typeof data.at === 'object')
        for (const [key, time] of Object.entries(data.at))
          if (typeof time === 'string') at[key] = time;
      return {
        last: typeof data.last === 'string' ? data.last : null,
        at,
        auto: data.auto === true,
      };
    }
  } catch {
    // 기록을 읽지 못해도 목록은 그대로 고를 수 있습니다.
  }
  return { last: null, at: {}, auto: false };
}

function writeUsage(userId: string, usage: Usage): void {
  try {
    window.localStorage.setItem(usageKey(userId), JSON.stringify(usage));
  } catch {
    // 저장하지 못하면 다음에 다시 고르게 됩니다.
  }
}

/** 시안 CH-30: ‘마지막으로 쓴 곳 · 어제’, 그 밖에는 ‘11.28’처럼 마지막으로 쓴 날입니다. */
function usedLabel(time: string | undefined, last: boolean): string {
  if (!time) return '';
  if (last) return `마지막으로 쓴 곳 · ${shortAgo(time)}`;
  const date = new Date(time);
  return Number.isNaN(date.getTime())
    ? ''
    : `${date.getMonth() + 1}.${String(date.getDate()).padStart(2, '0')}`;
}

/** 작업 공간을 연 시각을 남깁니다. 다른 화면에서 공간을 바꿀 때도 부릅니다. */
export function rememberWorkspaceUse(userId: string, tenant: string): void {
  const usage = readUsage(userId);
  writeUsage(userId, {
    ...usage,
    last: tenant,
    at: { ...usage.at, [tenant]: new Date().toISOString() },
  });
}

/**
 * 시안 FR-05: 작업 공간이 정해지지 않았으면 본문에서 바로 고르게 합니다.
 * 고르면 main이 접근 범위를 확인하고, 실패하면 이 목록을 그대로 둡니다.
 */
export function WorkspacePicker({
  connectionId,
  userId,
  description,
  workspaces,
}: WorkspacePickerProps): JSX.Element {
  const [opening, setOpening] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [usage, setUsage] = useState<Usage>((): Usage => readUsage(userId));
  const autoTried = useRef(false);
  // 시안 LG: 카드 아래 줄에 ‘문서 N · 마지막으로 쓴 곳’. 세지 못한 공간은 숫자 없이 둡니다(D-186).
  const [counts, setCounts] = useState<WorkspaceCounts>({});
  useEffect((): (() => void) => {
    let live = true;
    void connectionGateway
      .workspaceCounts()
      .then((value: WorkspaceCounts): void => {
        if (live) setCounts(value);
      })
      // 문서 수를 읽지 못하면 숫자 없이 이름만 보입니다.
      .catch((): void => undefined);
    return (): void => {
      live = false;
    };
  }, [connectionId]);

  const open = async (workspace: WorkspaceMembership): Promise<void> => {
    setOpening(workspace.id);
    setFailed(null);
    let ok = false;
    try {
      const result = await connectionGateway.selectWorkspace({
        connectionId,
        tenant: workspace.id,
        profile: workspace.defaultProfile,
      });
      ok = result.ok;
    } catch {
      ok = false;
    }
    setOpening(null);
    if (ok) rememberWorkspaceUse(userId, workspace.id);
    else setFailed(workspace.displayName || '이름 없는 작업 공간');
  };
  // ‘다음부터 마지막 작업 공간을 바로 열기’를 켜 두었으면 한 번만 바로 엽니다.
  useEffect((): void => {
    if (autoTried.current || !usage.auto || !usage.last) return;
    autoTried.current = true;
    const last = workspaces.find(
      (item: WorkspaceMembership): boolean => item.id === usage.last,
    );
    // 그리는 도중에 상태를 바꾸지 않도록 다음 차례에 엽니다.
    if (last) void Promise.resolve().then((): Promise<void> => open(last));
  });
  // 마지막으로 쓴 공간을 맨 위에 둡니다.
  const ordered = [...workspaces].sort(
    (a: WorkspaceMembership, b: WorkspaceMembership): number =>
      Number(b.id === usage.last) - Number(a.id === usage.last),
  );

  return (
    <section
      className="mx-auto grid w-full max-w-md gap-4 pt-10"
      aria-labelledby="workspace-picker-title"
    >
      <div className="grid gap-1">
        <h1 id="workspace-picker-title" className="m-0 text-xl font-semibold">
          어느 작업 공간을 열까요?
        </h1>
        <p className="m-0 text-sm text-muted-foreground">{description}</p>
      </div>
      {failed && (
        <Alert variant="destructive" role="alert">
          <AlertTitle>‘{failed}’을 열지 못했습니다</AlertTitle>
          <AlertDescription>잠시 뒤 다시 골라 주세요.</AlertDescription>
        </Alert>
      )}
      <ul className="m-0 grid list-none gap-2 p-0">
        {ordered.map((workspace: WorkspaceMembership): JSX.Element => {
          const last = workspace.id === usage.last;
          const used = [
            counts[workspace.id] === undefined
              ? ''
              : `문서 ${counts[workspace.id]}`,
            usedLabel(usage.at[workspace.id], last),
          ]
            .filter(Boolean)
            .join(' · ');
          return (
            <li key={workspace.id}>
              <button
                type="button"
                data-slot="workspace-card"
                className={`focus-ring flex w-full items-center gap-3 rounded-lg border bg-card px-4 py-3 text-left hover:border-primary hover:bg-primary-soft/40 disabled:opacity-60${last ? ' border-primary/50 bg-primary-soft/40' : ''}`}
                disabled={opening !== null}
                onClick={(): void => void open(workspace)}
              >
                <FolderOpenIcon
                  className="size-5 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
                <span className="grid min-w-0 flex-1">
                  <span className="truncate text-sm font-medium">
                    {workspace.displayName || '이름 없는 작업 공간'}
                  </span>
                  {used && (
                    <span className="truncate text-xs text-muted-foreground">
                      {used}
                    </span>
                  )}
                </span>
                {opening === workspace.id ? (
                  <Loader2Icon
                    className="size-4 animate-spin text-muted-foreground"
                    aria-label="여는 중"
                  />
                ) : last ? (
                  <Badge variant="soft">이어서</Badge>
                ) : (
                  <ArrowRightIcon
                    className="size-4 text-muted-foreground"
                    aria-hidden="true"
                  />
                )}
              </button>
            </li>
          );
        })}
      </ul>
      <Label className="flex items-center gap-2 font-normal text-muted-foreground">
        <Checkbox
          checked={usage.auto}
          onCheckedChange={(value: boolean | 'indeterminate'): void => {
            const next = { ...readUsage(userId), auto: value === true };
            writeUsage(userId, next);
            setUsage(next);
          }}
        />
        다음부터 마지막 작업 공간을 바로 열기
      </Label>
    </section>
  );
}
