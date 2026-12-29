import { useState, useMemo } from 'react';
import type { JSX } from 'react';
import { compareLines } from '@renderer/shared/lib/lineComparison';
import { ArrowLeftIcon, RotateCcwIcon } from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import {
  Badge as KitBadge,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import {
  formatTimestamp,
  formatTimestampWithZone,
} from '@renderer/shared/lib/formatTimestamp';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import type { DocumentContent } from '@contracts/documents.contract';
import type {
  HistoricalContent,
  HistoryPage,
} from '../api/documentContent.api';
import type { DocumentHistoryModel } from '../model/useDocumentHistory';
import { hasHistoryGaps } from '../model/useDocumentHistory';
import { DocumentComparison } from './DocumentComparison';
import { describeChange } from '../model/versionChange';
import styles from './ManageDocumentContent.module.scss';

type VersionComparisonTarget = 'previous' | 'current';
type VersionItem = HistoryPage['items'][number];

/** 목록을 끝까지 읽었을 때만 오래된 순서로 버전 번호를 매기며, 일부만 읽었으면 번호를 추정하지 않습니다. */
function versionNumber(page: HistoryPage | null, id: string): number | null {
  if (!page?.complete) return null;
  const index = page.items.findIndex(
    (item: VersionItem): boolean => item.history_id === id,
  );
  return index < 0 ? null : page.items.length - index;
}

/** 서버가 기록한 작성자와 생성 경로만 표시하며 과거 미기록 값은 추정하지 않습니다. */
function historyAuthor(item: VersionItem): string {
  const author =
    typeof item.author === 'object' ? item.author?.display_name : null;
  const origin =
    item.origin?.kind === 'ai'
      ? 'AI 작성'
      : item.origin?.kind === 'human'
        ? '사람 수정'
        : null;
  return [origin, author].filter(Boolean).join(' · ');
}
/** 이력에 기록된 시각을 읽기 쉽게 표시하고 잘못된 시각은 미기록으로 남깁니다. */
function historyTime(value: string | null, prefix: string = ''): string {
  if (!value) return '보관 시각 미기록';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '보관 시각 미기록'
    : prefix + formatTimestamp(value);
}

type DocumentVersionMenuProps = {
  model: DocumentHistoryModel;
  /** 현재 버전 줄에 ‘시각 · 바뀐 내용’을 적을 서버 작성 기록입니다. */
  authorship?: DocumentContent['authorship'];
  selectedId: string | null;
  onSelect: (historyId: string | null) => void;
};
type DocumentVersionViewProps = {
  current: DocumentContent;
  model: DocumentHistoryModel;
  selectedId: string;
  against: VersionComparisonTarget;
  onAgainst: (value: VersionComparisonTarget) => void;
  onClose: () => void;
  restoreDisabledReason: string | null;
  onRestore: (historical: HistoricalContent) => Promise<void>;
};
/** 숫자 뒤 ‘로/으로’: 끝자리가 0·3·6이면 ‘으로’, 나머지는 ‘로’(일로·이로·칠로·팔로). */
function withRo(value: number): string {
  return [0, 3, 6].includes(value % 10) ? '으로' : '로';
}
/** 본문 자리에서 선택한 버전의 변경을 보여 주며 복원은 기존 규칙을 따릅니다. */
export function DocumentVersionView({
  current,
  model,
  selectedId,
  against,
  onAgainst,
  onClose,
  restoreDisabledReason,
  onRestore,
}: DocumentVersionViewProps): JSX.Element {
  const selected =
    model.selected?.history_id === selectedId ? model.selected : null;
  const previous = selected ? model.previous : null;
  const canPrevious = previous !== null && previous.status !== 'unavailable';
  const selectedNumber = versionNumber(model.page, selectedId);
  const previousNumber =
    selectedNumber !== null && selectedNumber > 1 ? selectedNumber - 1 : null;
  const selectedLabel =
    selectedNumber !== null ? `버전 ${selectedNumber}` : '선택한 버전';
  const currentNumber = model.page?.complete
    ? model.page.items.length + 1
    : null;
  const mode: VersionComparisonTarget =
    against === 'previous' && canPrevious ? 'previous' : 'current';
  const leftText =
    mode === 'previous'
      ? previous?.status === 'content'
        ? previous.content
        : ''
      : (selected?.content ?? '');
  const rightText =
    mode === 'previous' ? (selected?.content ?? '') : current.content;
  const [showFull, setShowFull] = useState(false);
  const changedLines = useMemo((): number => {
    if (!selected) return 0;
    const diff = compareLines(leftText, rightText);
    return diff.added + diff.removed;
  }, [selected, leftText, rightText]);
  return (
    <section aria-label="버전 변경 보기" aria-busy={model.busy}>
      {/* 시안 DH-05: 한 줄 머리(비교 대상 배지 · 바뀐 줄 수 · 되돌리기) 아래에 한 줄 흐름 비교를 둡니다. */}
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <KitBadge variant="outline">
          {!selected
            ? '버전을 불러오는 중'
            : mode === 'previous'
              ? `${previousNumber !== null ? `버전 ${previousNumber}` : '바로 앞 버전'} → ${selectedLabel}`
              : `${selectedLabel} → 현재${currentNumber !== null ? `(버전 ${currentNumber})` : ''}`}
        </KitBadge>
        {selected && (
          // 시안 DH-05 간단 비교: 배지 옆에 바뀐 줄 수만 둡니다. 비교 대상·보관 시각은 ‘자세히’에 있습니다.
          <span className="text-muted-foreground">
            {changedLines > 0 ? `${changedLines}줄 바뀜` : '바뀐 줄 없음'}
          </span>
        )}
        <span className="ml-auto" />
        <KitButton
          size="sm"
          variant="outline"
          data-version-restore=""
          disabled={!selected || model.busy || restoreDisabledReason !== null}
          title={restoreDisabledReason ?? undefined}
          onClick={(): void => {
            if (selected) void onRestore(selected);
          }}
        >
          <RotateCcwIcon />
          {selectedNumber !== null
            ? `버전 ${selectedNumber}${withRo(selectedNumber)} 되돌리기`
            : '이 버전으로 되돌리기'}
        </KitButton>
      </div>
      {model.page && model.page.current.revision !== current.revision && (
        <StatusNotice tone="warning" title="현재 본문이 변경되었습니다">
          아래 비교는 화면에서 읽은 본문 기준입니다. 저장 전 최신 본문을 다시
          확인해 주세요.
        </StatusNotice>
      )}
      {!selected ? (
        !model.error && (
          <p role="status" aria-busy="true" className={styles.hint}>
            선택한 버전을 불러오고 있습니다.
          </p>
        )
      ) : (
        <>
          {previous?.status === 'none' && mode === 'previous' && (
            <p className={styles.hint}>
              가장 오래된 버전이라 비교할 앞 버전이 없습니다. 전체가 추가된
              내용으로 표시합니다.
            </p>
          )}
          {previous?.status === 'unavailable' && (
            <p className={styles.hint}>
              바로 앞 버전을 확인하지 못해 현재 본문과 비교합니다.
            </p>
          )}
          <DocumentComparison
            metadata={!!current.documentId}
            leftTitle={
              mode === 'previous'
                ? previousNumber !== null
                  ? `버전 ${previousNumber}`
                  : '바로 앞 버전'
                : selectedNumber !== null
                  ? `버전 ${selectedNumber}`
                  : '선택한 버전'
            }
            left={leftText}
            rightTitle={
              mode === 'previous'
                ? selectedNumber !== null
                  ? `버전 ${selectedNumber}`
                  : '선택한 버전'
                : '현재 본문'
            }
            right={rightText}
            hideSummary
            showFull={showFull}
          />
          {/* 시안 DH-05: 비교 대상 바꾸기·보관 시각·되돌리기 안내는 펼쳐서 봅니다(D-186). */}
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer text-muted-foreground">
              자세히
            </summary>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <KitButton
                variant="outline"
                size="sm"
                aria-pressed={showFull}
                onClick={(): void => setShowFull(!showFull)}
              >
                {showFull ? '변경 주변만 보기' : '전체 줄 보기'}
              </KitButton>
              {selected && (
                <span className="text-muted-foreground">
                  {historyTime(selected.archived_at, '보관 시각 ')} · 원래 저장
                  시각 확인 불가
                </span>
              )}
              <div
                className="inline-flex max-w-full flex-wrap rounded-md border"
                role="group"
                aria-label="비교 대상"
              >
                <KitButton
                  size="sm"
                  variant="ghost"
                  className="rounded-r-none aria-pressed:bg-primary-soft aria-pressed:text-primary"
                  aria-pressed={mode === 'previous'}
                  disabled={!selected || !canPrevious}
                  onClick={(): void => onAgainst('previous')}
                >
                  {previousNumber !== null
                    ? `버전 ${previousNumber}과 비교`
                    : '바로 앞 버전과 비교'}
                </KitButton>
                <KitButton
                  size="sm"
                  variant="ghost"
                  className="rounded-l-none border-l aria-pressed:bg-primary-soft aria-pressed:text-primary"
                  aria-pressed={mode === 'current'}
                  disabled={!selected}
                  onClick={(): void => onAgainst('current')}
                >
                  현재 본문과 비교
                </KitButton>
              </div>
              <KitButton size="sm" variant="ghost" onClick={onClose}>
                <ArrowLeftIcon />
                현재 본문으로 돌아가기
              </KitButton>
            </div>
            <p className={styles.hint}>
              복원하면 선택한 버전이 새 저장이 되고 지금 본문은 버전으로
              남습니다. 제목·태그·원본 연결은 당시 정보로 돌아갑니다. 과거
              관계와 검토 승인은 복원하지 않습니다.
            </p>
          </details>
        </>
      )}
    </section>
  );
}

/** 문서 정보 칸의 버전 목록(시안 DH-04): 현재 버전을 칠하고 이전 버전마다 ‘비교’를 둡니다. */
export function DocumentVersionList({
  model,
  authorship,
  selectedId,
  onSelect,
}: DocumentVersionMenuProps): JSX.Element {
  const page = model.page;
  if (!page)
    return (
      <p className="text-sm text-muted-foreground">
        {model.error
          ? '버전을 확인하지 못했습니다'
          : '버전을 확인하고 있습니다'}
      </p>
    );
  const latest = page.items[0];
  // 시안 DH-04: 현재 버전도 ‘19:52 · 본문 2줄 수정’처럼 마지막 저장 시각과 바뀐 내용을 적습니다.
  const updated = authorship?.status === 'recorded' ? authorship.updated : null;
  const updatedAt =
    updated && typeof updated.recorded_at === 'string'
      ? updated.recorded_at
      : null;
  const currentSub = updatedAt
    ? [
        historyTime(updatedAt),
        describeChange(
          typeof updated?.reason === 'string' ? updated.reason : null,
          updated?.origin,
        ),
      ]
        .filter(Boolean)
        .join(' · ')
    : latest
      ? `${historyTime(latest.archived_at)} 이후`
      : '';
  return (
    <div className="grid gap-1">
      <h3 className="m-0 text-sm font-semibold">
        {page.complete ? `버전 ${page.items.length + 1}` : '버전'}
      </h3>
      {hasHistoryGaps(page) && (
        <p role="status" className="text-sm text-warning">
          일부 버전을 확인하지 못했습니다. 보관 시각으로 표시합니다.
        </p>
      )}
      <ul className="m-0 grid list-none gap-1 p-0" aria-label="버전">
        <li
          className={cn(
            'flex items-center gap-3 rounded-md px-2 py-2',
            selectedId === null && 'bg-primary-soft/60',
          )}
          aria-current={selectedId === null}
        >
          <span className="grid flex-1">
            <span className="text-sm font-medium">현재 버전</span>
            {currentSub && (
              <span className="text-xs text-muted-foreground">
                {currentSub}
              </span>
            )}
          </span>
          {selectedId !== null && (
            <KitButton
              size="sm"
              variant="ghost"
              onClick={(): void => onSelect(null)}
            >
              보기
            </KitButton>
          )}
        </li>
        {page.items.map((item: VersionItem, index: number): JSX.Element => {
          const number = page.complete ? page.items.length - index : null;
          // 시안 DH-04: ‘시각 · 바뀐 내용’. 가장 처음 버전은 ‘처음 등록’, 작성자는 마우스를 올리면 보입니다.
          const change =
            number === 1 && !item.reason?.trim()
              ? '처음 등록'
              : describeChange(item.reason, item.origin);
          const sub = [historyTime(item.archived_at), change]
            .filter(Boolean)
            .join(' · ');
          const author = historyAuthor(item);
          const on = selectedId === item.history_id;
          return (
            <li
              key={item.history_id}
              className={cn(
                'flex items-center gap-3 rounded-md px-2 py-2',
                on && 'bg-primary-soft/60',
              )}
              aria-current={on}
            >
              <span className="grid min-w-0 flex-1">
                <span className="text-sm font-medium">
                  {number !== null
                    ? `버전 ${number}`
                    : historyTime(item.archived_at)}
                </span>
                <span
                  className="truncate text-xs text-muted-foreground"
                  title={
                    [
                      item.archived_at
                        ? formatTimestampWithZone(item.archived_at)
                        : '',
                      author,
                    ]
                      .filter(Boolean)
                      .join(' · ') || undefined
                  }
                >
                  {sub}
                </span>
              </span>
              {!on && (
                <KitButton
                  size="sm"
                  variant="ghost"
                  aria-label={`${number !== null ? `버전 ${number}` : historyTime(item.archived_at)} 비교`}
                  onClick={(): void => onSelect(item.history_id)}
                >
                  비교
                </KitButton>
              )}
            </li>
          );
        })}
      </ul>
      {page.next_cursor && (
        <KitButton
          size="sm"
          variant="outline"
          disabled={model.busy || page.requires_refresh}
          onClick={(): void => {
            void model.load(page.next_cursor);
          }}
        >
          이전 버전 더 보기
        </KitButton>
      )}
    </div>
  );
}
