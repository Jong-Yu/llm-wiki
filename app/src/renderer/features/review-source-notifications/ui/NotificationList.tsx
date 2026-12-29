import { useState } from 'react';
import type { ChangeEvent, JSX, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  ArrowRightIcon,
  BellIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleXIcon,
  FileWarningIcon,
  NetworkIcon,
  PencilIcon,
  RefreshCwIcon,
  SearchIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { NotificationItem } from '@contracts/notifications.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { cn } from '@renderer/shared/lib/cn';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { friendlyError } from '@renderer/shared/lib/friendlyError';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { IconButton } from '@renderer/shared/ui/IconButton';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  EmptyState,
  ErrorState,
  InputGroup,
  LoadingRows,
} from '@renderer/shared/ui/kit';
import { Tooltip } from '@renderer/shared/ui/Tooltip';
import type { NewsItem } from '../api/news.api';
import {
  notificationEventLabel,
  notificationWorkflowPath,
  workflowStateLabel,
} from '../model/notificationView';
import { newsText, useNews } from '../model/useNews';
import { useNotificationFeed } from '../model/useNotificationFeed';

type NotificationListProps = {
  scope: SourceConversionScope;
  /** 할 일 머리(처리할 일 | 소식) — 도구줄 왼쪽에 둡니다(시안 TD-05). */
  tabs?: (unread: boolean) => ReactNode;
};
/** 알림과 소식을 한 목록의 줄로 맞춥니다(시안 TD-05). */
type FeedRow = {
  key: string;
  time: string;
  unread: boolean;
  title: string;
  meta: string;
  icon: LucideIcon;
  tone: string;
  openLabel: string;
  open: () => void;
  deleteLabel: string;
  remove: () => void;
} & ({ source: 'notification'; notificationId: string } | { source: 'news' });

/** 등록 알림의 아이콘과 색: 완료=초록 체크, 실패·중단=빨간 X, 확인 필요=경고. */
function notificationLook(item: NotificationItem): [LucideIcon, string] {
  if (item.kind === 'completed') return [CheckIcon, 'text-success'];
  if (item.kind === 'failed' || item.kind === 'stopped')
    return [CircleXIcon, 'text-destructive'];
  if (item.state === 'review') return [FileWarningIcon, 'text-warning'];
  return [BellIcon, 'text-muted-foreground'];
}

/** 알림 설명: 사건 · 쪽 확인 · 현재 상태(사건과 다를 때만). */
function notificationMeta(item: NotificationItem): string {
  const event = notificationEventLabel(item.kind);
  const state = workflowStateLabel(item.state, item.blocked_reason);
  return [
    event,
    item.warning_count > 0 ? `${item.warning_count}쪽 확인` : '',
    state !== event ? state : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 서버 알림을 현재 허용 범위에서 읽으며 읽음 처리와 승인을 분리합니다. */
export function NotificationList({
  scope,
  tabs,
}: NotificationListProps): JSX.Element {
  const navigate = useNavigate();
  const news = useNews(scope);
  const [query, setQuery] = useState('');
  const {
    data,
    busy,
    error,
    readFailure,
    receivedAt,
    load,
    markRead,
    dismiss,
  } = useNotificationFeed(scope);
  const notificationRows: FeedRow[] = (data?.items ?? []).map(
    (item: NotificationItem): FeedRow => {
      const [icon, tone] = notificationLook(item);
      return {
        key: `n:${item.notification_id}`,
        time: item.created_at,
        unread: !item.read_at,
        title: item.title,
        meta: notificationMeta(item),
        icon,
        tone,
        openLabel: item.state === 'review' ? '내용 확인' : '열기',
        open: (): void => {
          if (!item.read_at) void markRead([item.notification_id]);
          void navigate(notificationWorkflowPath(item.workflow_id));
        },
        deleteLabel: `${item.title} 알림 삭제`,
        remove: (): void => {
          void dismiss(item);
        },
        source: 'notification',
        notificationId: item.notification_id,
      };
    },
  );
  const newsRows: FeedRow[] = (news.page?.items ?? []).map(
    (item: NewsItem): FeedRow => {
      const text = newsText(item);
      return {
        key: `s:${item.key}`,
        time: item.time,
        unread: item.unread,
        title: text.title,
        meta: text.meta,
        icon: item.kind === 'relations_ready' ? NetworkIcon : PencilIcon,
        tone: 'text-muted-foreground',
        openLabel: '열기',
        open: (): void => {
          void navigate(
            item.kind === 'relations_ready'
              ? '/review'
              : `/document?path=${encodeURIComponent(item.document)}`,
          );
        },
        deleteLabel: `${text.title} 소식 지우기`,
        remove: (): void => {
          void news.dismiss(item.key);
        },
        source: 'news',
      };
    },
  );
  const needle = query.trim().toLocaleLowerCase('ko-KR');
  const rows = [...notificationRows, ...newsRows]
    .filter(
      (row: FeedRow): boolean =>
        !needle ||
        `${row.title} ${row.meta}`.toLocaleLowerCase('ko-KR').includes(needle),
    )
    .sort((a: FeedRow, b: FeedRow): number => b.time.localeCompare(a.time));
  const working = busy || news.busy;
  const incomplete = news.page?.complete === false;
  const emptyTitle = needle ? '찾는 소식이 없습니다' : '새 소식이 없습니다';
  const unreadIds = rows.flatMap((row: FeedRow): string[] =>
    row.source === 'notification' && row.unread ? [row.notificationId] : [],
  );
  // 소식의 읽음 처리는 전체에 적용되므로 미독 소식이 모두 보일 때만 보냅니다.
  const visibleNews = rows.filter(
    (row: FeedRow): boolean => row.source === 'news' && row.unread,
  ).length;
  const canMarkNews =
    !!data &&
    !news.needsRefresh &&
    !news.error &&
    news.page?.complete &&
    visibleNews > 0 &&
    visibleNews === news.page.unread_count;
  const refresh = (): void => {
    void load();
    void news.reload();
  };

  return (
    <section aria-label="알림" className="grid content-start gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {tabs?.(!!data?.unread_count || !!news.page?.unread_count)}
        {!!news.page?.unread_count && (
          <Button
            variant="outline"
            size="sm"
            disabled={working || !canMarkNews}
            onClick={(): void => {
              void news.markSeen();
            }}
          >
            문서 소식 모두 읽음
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          <InputGroup
            icon={SearchIcon}
            type="search"
            aria-label="소식 찾기"
            placeholder="개념 · 문서로 찾기"
            containerClassName="h-8 w-64"
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setQuery(event.target.value)
            }
          />
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="표시된 알림 읽음"
            title="표시된 알림 읽음"
            disabled={working || !unreadIds.length}
            onClick={(): void => {
              void markRead(unreadIds);
            }}
          >
            <CheckCheckIcon />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            aria-label="새로고침"
            title="새로고침"
            disabled={working}
            onClick={refresh}
          >
            <RefreshCwIcon className={cn(working && 'animate-spin')} />
          </Button>
        </div>
      </div>
      {error && data && (
        <Alert variant="destructive">
          <AlertTitle>소식을 새로 확인하지 못했습니다</AlertTitle>
          <AlertDescription>
            {friendlyError(error)} 아래는 마지막으로 받은 기록입니다.
          </AlertDescription>
        </Alert>
      )}
      {readFailure && (
        <Alert variant="destructive">
          <AlertTitle>알림 읽음 처리 미완료</AlertTitle>
          <AlertDescription>
            {friendlyError(readFailure.message)}{' '}
            {readFailure.saved > 0 && `${readFailure.saved}건은 저장했습니다. `}
            {readFailure.ids.length}건의 읽음 상태를 확인한 뒤 다시 시도해
            주세요.
          </AlertDescription>
        </Alert>
      )}
      {news.error && (
        <p className="text-sm text-muted-foreground">
          다른 사람의 저장 소식을 확인하지 못했습니다. {news.error}
        </p>
      )}
      {incomplete && (
        <Alert variant="warning">
          <AlertTitle>일부 문서의 소식을 확인하지 못했습니다</AlertTitle>
          <AlertDescription>
            목록과 검색 결과에 빠진 소식이 있을 수 있습니다.
          </AlertDescription>
          <AlertActions>
            <Button
              variant="outline"
              size="sm"
              disabled={news.busy}
              onClick={(): void => {
                void news.reload();
              }}
            >
              소식 다시 불러오기
            </Button>
          </AlertActions>
        </Alert>
      )}
      {!data && error ? (
        <ErrorState
          title="소식을 불러오지 못했습니다"
          description={friendlyError(error)}
          onRetry={refresh}
          retryLabel="다시 불러오기"
        />
      ) : !data ? (
        <LoadingRows rows={5} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={BellIcon}
          title={incomplete ? `확인한 범위에는 ${emptyTitle}` : emptyTitle}
          description={
            needle
              ? '다른 말로 찾아 보세요.'
              : '등록 완료 · 답변 완료 · 멈춘 작업 같은 알림이 여기에 쌓입니다.'
          }
        />
      ) : (
        <ul className="m-0 grid list-none gap-1 p-0">
          {rows.map((row: FeedRow): JSX.Element => {
            const RowIcon = row.icon;
            return (
              <li
                key={row.key}
                {...(row.source === 'notification'
                  ? { 'data-notification-row': '' }
                  : { 'data-news-row': '' })}
                className={cn(
                  'group flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-muted/50',
                  !row.unread && 'opacity-70',
                )}
              >
                <span className="w-2 shrink-0">
                  {row.unread && (
                    <span
                      className="block size-2 rounded-full bg-primary"
                      role="img"
                      aria-label="읽지 않음"
                    />
                  )}
                </span>
                <RowIcon
                  className={cn('size-4 shrink-0', row.tone)}
                  aria-hidden="true"
                />
                <span className="grid min-w-0 flex-1">
                  <h2 className="m-0 truncate text-sm font-medium">
                    <Tooltip label={row.title}>
                      {(descriptionId: string | undefined): JSX.Element => (
                        <span tabIndex={0} aria-describedby={descriptionId}>
                          {row.title}
                        </span>
                      )}
                    </Tooltip>
                  </h2>
                  <span className="truncate text-xs text-muted-foreground">
                    {row.meta}
                  </span>
                </span>
                <time
                  className="shrink-0 text-xs text-muted-foreground"
                  dateTime={row.time}
                  title={formatTimestamp(row.time)}
                >
                  {shortAgo(row.time)}
                </time>
                <Button size="sm" variant="ghost" onClick={row.open}>
                  {row.openLabel}
                  <ArrowRightIcon />
                </Button>
                {/* 시안 TD-05: 지우기는 줄에 마우스를 올리거나 초점이 갈 때만 보입니다. */}
                <span className="opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                  <IconButton
                    icon="trash-2"
                    variant="ghost"
                    disabled={
                      working || (row.source === 'news' && news.needsRefresh)
                    }
                    label={row.deleteLabel}
                    onClick={row.remove}
                  />
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {data?.next_cursor && (
        <Button
          variant="outline"
          className="justify-self-center"
          disabled={working}
          onClick={(): void => {
            void load(data.next_cursor);
          }}
        >
          이전 알림 더 보기
        </Button>
      )}
      <p
        className={cn('text-xs text-muted-foreground', !data && 'sr-only')}
        role="status"
      >
        {busy
          ? '알림을 확인하고 있습니다…'
          : receivedAt
            ? `마지막 수신 ${formatTimestamp(receivedAt)} · 읽은 소식은 7일 뒤 정리됩니다.`
            : error
              ? '수신 상태 미확인'
              : '알림을 불러오고 있습니다…'}
      </p>
    </section>
  );
}
