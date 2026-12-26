import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import {
  CheckIcon,
  FileCogIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  SquareIcon,
  XIcon,
} from 'lucide-react';
import type { AiActivity } from '@contracts/aiSessions.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import {
  Button,
  Popover,
  PopoverClose,
  PopoverContent,
  PopoverTrigger,
} from '@renderer/shared/ui/kit';
import { useSessionActivity } from '../model/useSessionActivity';
import { useFinishedActivities } from '../model/useFinishedActivities';
import { readFinishedQuestionTitles } from '../api/finishedRestore.api';
import { activityKey, recordFinished } from '../model/finishedActivities';
import type { FinishedActivity } from '../model/finishedActivities';
import {
  activityLocation,
  kindLabel,
  primaryUsageWindow,
} from '../model/sessionPresentation';

type TaskTrayProps = { connectionId: string | null };

/** 실행 시작부터 지난 시간을 "n분 n초째"로 줄여 보여 줍니다. 시각을 읽지 못하면 비웁니다. */
function elapsedLabel(startedAt: string, now: number): string {
  const started = Date.parse(startedAt);
  if (Number.isNaN(started)) return '';
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  const minutes = Math.floor(seconds / 60);
  return minutes > 0 ? `${minutes}분 ${seconds % 60}초째` : `${seconds}초째`;
}

/** 실행 중 작업의 표시 이름입니다. 대상 문서가 있으면 문서 이름을 씁니다. */
function activityTitle(item: {
  kind: AiActivity['kind'];
  document?: string;
  title?: string;
}): string {
  if (item.title?.trim()) return item.title;
  return item.document
    ? documentDisplayName(item.document)
    : kindLabel(item.kind);
}

/** 실제로 보고한 진행 단계가 있는 항목만 단계 이름을 붙입니다. */
function activitySubtitle(item: AiActivity): string {
  const phases = {
    preparing: '답변 준비 중',
    answering: '답변 작성 중',
    checking: '저장 확인 중',
    read_source: '원본 읽는 중',
    prepare_wiki: '본문 정리 중',
    extract_ontology: '관계 찾는 중',
  };
  return item.activityPhase
    ? kindLabel(item.kind) + ' · ' + phases[item.activityPhase]
    : kindLabel(item.kind);
}

/** 끝난 작업에서 다시 열 주소를 만듭니다(실행 중 작업과 같은 규칙). */
function finishedLocation(item: FinishedActivity): string | null {
  return activityLocation({
    ...item,
    connectionId: '',
    status: 'running',
    startedAt: item.endedAt,
  });
}

/**
 * 상태줄의 작업 트레이입니다. 진행 중·막 끝난 작업을 한 자리에서 보고 멈추거나 열며,
 * 상태줄이 항상 떠 있으므로 사라진 실행을 "끝난 작업"으로 기록하는 일도 맡습니다.
 */
export function TaskTray({ connectionId }: TaskTrayProps): JSX.Element {
  const model = useSessionActivity(connectionId);
  const connection = useAiConnection();
  const finished = useFinishedActivities();
  const activities = model.snapshot?.activities;
  const running = activities ?? [];
  const runningKeys = new Set(running.map(activityKey));
  // 아직 돌고 있는 작업은 끝난 작업으로 세지 않습니다(AI 세션 화면과 같은 기준).
  const scopeKey = model.snapshot?.scopeKey;
  const ended = (scopeKey === finished.scopeKey ? finished.items : []).filter(
    (item: FinishedActivity): boolean => !runningKeys.has(activityKey(item)),
  );
  const previous = useRef<{ key: string; rows: AiActivity[] } | null>(null);
  useEffect((): void => {
    if (!activities || !scopeKey) {
      previous.current = null;
      return;
    }
    const before = previous.current;
    // 이전 공간에서 보던 실행을 새 공간에서 끝난 것으로 기록하지 않습니다.
    recordFinished(
      scopeKey,
      before?.key === scopeKey ? before.rows : [],
      activities,
    );
    previous.current = { key: scopeKey, rows: activities };
  }, [activities, scopeKey]);
  const [open, setOpen] = useState(false);
  const [titles, setTitles] = useState<ReadonlyMap<string, string> | null>(
    null,
  );
  useEffect((): (() => void) | undefined => {
    if (!open || !scopeKey || scopeKey !== finished.scopeKey) return;
    const questions = new Set(
      finished.items
        .filter((item: FinishedActivity): boolean => item.kind === 'question')
        .map((item: FinishedActivity): string => item.id),
    );
    if (!questions.size) return;
    let active = true;
    readFinishedQuestionTitles(scopeKey, questions).then(
      (values: ReadonlyMap<string, string>): void => {
        if (active) setTitles(values);
      },
      (): void => {
        if (active) setTitles(null);
      },
    );
    return (): void => {
      active = false;
    };
  }, [open, scopeKey, finished.scopeKey, finished.items]);
  // 열려 있는 동안에만 경과 시간을 1초마다 다시 그립니다.
  const [now, setNow] = useState((): number => Date.now());
  useEffect((): (() => void) | void => {
    if (!open) return;
    const timer = window.setInterval((): void => setNow(Date.now()), 1000);
    return (): void => window.clearInterval(timer);
  }, [open]);
  // 다른 제공자의 한도는 섞지 않습니다.
  const account = model.snapshot?.usage;
  const usage =
    connection.provider === null || connection.provider === account?.provider
      ? account
      : undefined;
  const usageWindow = model.error ? null : primaryUsageWindow(usage);
  const provider =
    (connection.provider ?? usage?.provider) === 'claude'
      ? 'Claude'
      : (connection.provider ?? usage?.provider) === 'codex'
        ? 'Codex'
        : 'AI';
  const triggerLabel = running.length
    ? `진행 중 ${running.length}`
    : ended.length
      ? `끝남 ${ended.length}`
      : '작업';

  return (
    <Popover
      open={open}
      onOpenChange={(next: boolean): void => {
        // 열 때 경과 시간을 지금 기준으로 맞춘 뒤 1초마다 다시 그립니다.
        if (next) setNow(Date.now());
        else setTitles(null);
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="task-tray-trigger"
          className="focus-ring inline-flex h-6 items-center gap-1.5 rounded-full px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
          aria-label={`작업 트레이 · ${triggerLabel}`}
        >
          {running.length ? (
            <LoaderCircleIcon className="size-3 animate-spin text-primary" />
          ) : ended.length ? (
            <span
              aria-hidden="true"
              className="size-2 rounded-full bg-success"
            />
          ) : null}
          {triggerLabel}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        side="top"
        className="w-[380px] max-w-[calc(100vw-1.5rem)] overflow-hidden p-0"
        aria-label="작업 트레이"
      >
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <span className="text-sm font-semibold">
            진행 중 {running.length}
          </span>
          <span className="text-xs text-muted-foreground">
            · 끝남 {ended.length}
          </span>
          <PopoverClose asChild>
            <Button
              size="icon-sm"
              variant="ghost"
              className="ml-auto"
              aria-label="닫기"
            >
              <XIcon />
            </Button>
          </PopoverClose>
        </div>
        {model.error ? (
          <p role="alert" className="px-3 py-2 text-sm text-destructive">
            {model.error}
          </p>
        ) : null}
        {running.length === 0 && ended.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            진행 중이거나 막 끝난 작업이 없습니다.
          </p>
        ) : (
          <ul className="grid max-h-80 divide-y overflow-auto">
            {running.map((item: AiActivity): JSX.Element => {
              const key = activityKey(item);
              const href = activityLocation(item);
              const title = activityTitle(item);
              const stopping =
                model.stopping === key || item.status === 'stopping';
              return (
                <li key={key} className="flex items-center gap-3 px-3 py-2">
                  <KindIcon kind={item.kind} />
                  <span className="grid min-w-0 flex-1">
                    {href ? (
                      <Link
                        to={href}
                        className="focus-ring truncate rounded-sm text-sm font-medium hover:underline"
                        onClick={(): void => setOpen(false)}
                      >
                        {title}
                      </Link>
                    ) : (
                      <span className="truncate text-sm font-medium">
                        {title}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {activitySubtitle(item)} ·{' '}
                      {item.status === 'starting'
                        ? '시작 중'
                        : stopping
                          ? '멈추는 중'
                          : elapsedLabel(item.startedAt, now)}
                    </span>
                  </span>
                  <LoaderCircleIcon className="size-4 shrink-0 animate-spin text-primary" />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    disabled={!!model.stopping || item.status === 'stopping'}
                    aria-label={`멈추기 · ${title}`}
                    onClick={(): void => {
                      void model.stop(item);
                    }}
                  >
                    <SquareIcon />
                  </Button>
                </li>
              );
            })}
            {ended.map((item: FinishedActivity): JSX.Element => {
              const href = finishedLocation(item);
              const title =
                (item.kind === 'question' ? titles?.get(item.id) : undefined) ??
                activityTitle(item);
              return (
                <li
                  key={activityKey(item)}
                  className="flex items-center gap-3 px-3 py-2"
                >
                  <KindIcon kind={item.kind} />
                  <span className="grid min-w-0 flex-1">
                    {href ? (
                      <Link
                        to={href}
                        className="focus-ring truncate rounded-sm text-sm font-medium hover:underline"
                        onClick={(): void => {
                          finished.dismiss(item);
                          setOpen(false);
                        }}
                      >
                        {title}
                      </Link>
                    ) : (
                      <span className="truncate text-sm font-medium">
                        {title}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground">
                      {kindLabel(item.kind)} · {item.result ?? '끝남'} ·{' '}
                      {formatTimestamp(item.endedAt)}
                    </span>
                  </span>
                  <CheckIcon className="size-4 shrink-0 text-success" />
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`목록에서 지우기 · ${title}`}
                    onClick={(): void => finished.dismiss(item)}
                  >
                    <XIcon />
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t px-3 py-2 text-xs text-muted-foreground">
          <Link
            className="focus-ring rounded-sm hover:text-foreground hover:underline"
            to="/notifications"
            onClick={(): void => setOpen(false)}
          >
            지난 기록은 할 일 › 소식
          </Link>
          <span className="basis-full truncate">
            {usageWindow
              ? `${provider} · ${usageWindow.name} 한도 ${Math.round(100 - usageWindow.remainingPercent)}% 사용${usage?.stale ? ' · 이전 조회' : ''}`
              : `${provider} · 한도 정보 없음`}
          </span>
          <Button
            asChild
            variant="link"
            size="sm"
            className="ml-auto h-auto p-0 text-xs"
          >
            <Link to="/sessions" onClick={(): void => setOpen(false)}>
              AI 세션 전체 보기
            </Link>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 시안 FR-06: 줄 앞에 작업 종류(AI 질문은 말풍선, 문서 분석·추출은 문서)를 보입니다. */
function KindIcon({ kind }: { kind: string }): JSX.Element {
  const Icon = kind === 'question' ? MessageSquareIcon : FileCogIcon;
  return (
    <Icon
      className="size-4 shrink-0 text-muted-foreground"
      aria-hidden="true"
    />
  );
}
