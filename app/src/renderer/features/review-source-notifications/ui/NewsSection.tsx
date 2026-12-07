import { useCallback, useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { Button } from '@renderer/shared/ui/Button';
import { Icon } from '@renderer/shared/ui/Icon';
import { IconButton } from '@renderer/shared/ui/IconButton';
import {
  NewsError,
  dismissNews,
  markNewsSeen,
  readNews,
} from '../api/news.api';
import type { NewsItem, NewsPage } from '../api/news.api';
import styles from './Notifications.module.scss';

type NewsSectionProps = { scope: SourceConversionScope };

/** 파일 이름만 보입니다(폴더는 뺍니다). */
function fileName(path: string): string {
  return (path.split('/').at(-1) ?? path).replace(/\.md$/, '');
}

/** 소식 한 줄의 제목과 설명입니다. */
export function newsText(item: NewsItem): { title: string; meta: string } {
  if (item.kind === 'relations_ready')
    return {
      title: `관계 ${item.count}개를 할 일에 올림`,
      meta: `${fileName(item.document)} · 관계 추출 결과`,
    };
  const who =
    item.origin === 'ai'
      ? `${item.actor_name ?? '누군가'}(AI)`
      : (item.actor_name ?? '누군가');
  return {
    title: item.actor_name
      ? `${who}님이 새 버전 저장`
      : '새 버전 저장(저장한 사람 모름)',
    meta: [
      fileName(item.document),
      item.count > 1 ? `7일 동안 ${item.count}번 저장` : '',
      item.reason ?? '',
    ]
      .filter(Boolean)
      .join(' · '),
  };
}

/** 소식: 최근 7일 안에 다른 사람이 저장한 문서와 관계 추출 요약. 7일이 지나면 저절로 빠집니다. */
export function NewsSection({ scope }: NewsSectionProps): JSX.Element {
  const navigate = useNavigate();
  const active = useWorkspaceActivity();
  const [page, setPage] = useState<NewsPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unsupported, setUnsupported] = useState(false);
  const live = useRef(true);
  const load = useCallback(async (): Promise<void> => {
    try {
      const value = await readNews(scope);
      if (!live.current) return;
      setPage(value);
      setError(null);
    } catch (cause: unknown) {
      if (!live.current) return;
      if (cause instanceof NewsError && cause.unsupported) {
        setUnsupported(true);
        return;
      }
      setError(
        cause instanceof Error ? cause.message : '소식을 읽지 못했습니다.',
      );
    }
  }, [scope]);
  useEffect((): (() => void) => {
    live.current = true;
    queueMicrotask((): void => {
      if (live.current) void load();
    });
    return (): void => {
      live.current = false;
    };
  }, [load]);
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    const timer = window.setInterval((): void => {
      void load();
    }, 60000);
    return (): void => window.clearInterval(timer);
  }, [active, load]);

  async function act(run: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await run();
      await load();
    } catch (cause: unknown) {
      if (live.current)
        setError(
          cause instanceof Error ? cause.message : '소식을 바꾸지 못했습니다.',
        );
    } finally {
      if (live.current) setBusy(false);
    }
  }

  // 소식 조회가 없는 옛 서버에서는 칸을 숨깁니다.
  if (unsupported) return <></>;
  return (
    <section aria-label="소식" className="grid gap-2">
      <div className={styles.heading}>
        <div>
          <h2>소식</h2>
          <p>
            최근 {page?.window_days ?? 7}일 동안 다른 사람이 저장한 문서와 관계
            추출 결과입니다. 7일이 지나면 저절로 빠집니다.
          </p>
        </div>
        <div className={styles.actions}>
          <IconButton
            size="small"
            icon="check-check"
            label="소식 모두 읽음"
            disabled={busy || !page?.unread_count}
            onClick={(): void => {
              void act((): Promise<void> => markNewsSeen(scope));
            }}
          />
        </div>
      </div>
      {error && (
        // 알림 목록의 오류 안내와 겹치지 않게 소식 오류는 한 줄 글로만 둡니다.
        <p className={styles.receipt}>소식을 확인하지 못했습니다. {error}</p>
      )}
      {page && (
        <div className={styles.notificationList}>
          {!page.items.length && (
            <p className={styles.empty}>최근 7일 동안 새 소식이 없습니다.</p>
          )}
          {page.items.map((item: NewsItem): JSX.Element => {
            const text = newsText(item);
            return (
              <article
                key={item.key}
                className={styles.notification}
                data-news-row
              >
                <span className={styles.eventIcon} data-complete="true">
                  <Icon
                    name={
                      item.kind === 'relations_ready' ? 'network' : 'pencil'
                    }
                    size={16}
                  />
                </span>
                <div className={styles.notificationBody}>
                  <h2>
                    <span className={styles.notificationTitle}>
                      {text.title}
                    </span>
                  </h2>
                  <div className={styles.notificationMeta}>
                    <span>{text.meta}</span>
                    {item.unread && (
                      <span className={styles.unread}>읽지 않음</span>
                    )}
                  </div>
                </div>
                <time className={styles.notificationTime} dateTime={item.time}>
                  {formatTimestamp(item.time)}
                </time>
                <div className={styles.notificationActions}>
                  <Button
                    size="small"
                    variant="secondary"
                    onClick={(): void => {
                      void navigate(
                        item.kind === 'relations_ready'
                          ? '/review'
                          : `/document?path=${encodeURIComponent(item.document)}`,
                      );
                    }}
                  >
                    {item.kind === 'relations_ready'
                      ? '할 일 보기'
                      : '문서 보기'}
                  </Button>
                  <IconButton
                    size="small"
                    icon="trash-2"
                    disabled={busy}
                    label={`${text.title} 소식 지우기`}
                    onClick={(): void => {
                      void act((): Promise<void> =>
                        dismissNews(scope, item.key),
                      );
                    }}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
