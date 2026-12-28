import type { Phase } from '../model/useNotificationWorkflow';
import type { SetStateAction } from 'react';
import type { RegistrationUnit } from '../model/registrationUnits';
import type { JSX, ChangeEvent } from 'react';
import { Button } from '@renderer/shared/ui/kit';
import {
  ChevronLeftIcon,
  TriangleAlertIcon,
  XIcon,
  ChevronRightIcon,
} from 'lucide-react';
import { MetadataPopover } from '@renderer/shared/ui/MetadataPopover';
import styles from './Notifications.module.scss';

import type { Dispatch } from 'react';

type RegistrationPageNavProps = {
  wholePreview: boolean;
  previewPage: number;
  index: number;
  phase: Phase;
  setPreviewPage: Dispatch<SetStateAction<number>>;
  select: (unit: RegistrationUnit | undefined) => void;
  visible: RegistrationUnit[];
  range: 'review' | 'all';
  reviewCount: number;
  previewTotal: number;
  selected: RegistrationUnit | undefined;
  lastPosition: number;
  position: string;
  setPosition: Dispatch<SetStateAction<string>>;
  units: RegistrationUnit[];
  setRange: Dispatch<SetStateAction<'review' | 'all'>>;
  setSelection: Dispatch<SetStateAction<string | null>>;
};

/** 쪽을 앞뒤로 넘기거나 번호로 바로 찾아갑니다. */
export function RegistrationPageNav({
  wholePreview,
  previewPage,
  index,
  phase,
  setPreviewPage,
  select,
  visible,
  range,
  reviewCount,
  previewTotal,
  selected,
  lastPosition,
  position,
  setPosition,
  units,
  setRange,
  setSelection,
}: RegistrationPageNavProps): JSX.Element {
  return (
    <nav
      className="flex items-center rounded-md border border-border shadow-sm"
      aria-label="문서 내용 탐색"
    >
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-r-none"
        aria-label="이전 확인 페이지"
        disabled={(wholePreview ? previewPage <= 1 : index <= 0) || !!phase}
        onClick={(): void => {
          if (wholePreview) setPreviewPage(previewPage - 1);
          else select(visible[index - 1]);
        }}
      >
        <ChevronLeftIcon />
      </Button>
      <MetadataPopover
        control
        segment
        prefix={
          range === 'review' && !wholePreview && reviewCount > 0 ? (
            <>
              <TriangleAlertIcon className="size-4 shrink-0 text-warning" />
              <span>
                확인 필요{' '}
                <b className="tabular-nums">
                  {index + 1} / {visible.length}
                </b>
              </span>
            </>
          ) : undefined
        }
        label={
          wholePreview
            ? `원본 ${previewPage} / ${previewTotal}페이지`
            : (selected?.label ?? '불러오는 중')
        }
        popoverLabel="페이지 선택"
        disabled={!!phase || !selected}
      >
        {(close: () => void): JSX.Element => (
          <div className={styles.pagePicker}>
            <div className={styles.pickerHeading}>
              <strong>위치 선택</strong>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="페이지 선택 닫기"
                onClick={close}
              >
                <XIcon />
              </Button>
            </div>
            <label>
              {selected?.page || wholePreview ? '페이지 번호' : '내용 순서'}
              <div className={styles.pickerJump}>
                <input
                  type="number"
                  min={1}
                  max={wholePreview ? previewTotal : lastPosition}
                  aria-label="이동할 위치"
                  value={position}
                  placeholder={String(
                    wholePreview
                      ? previewPage
                      : (selected?.page ?? selected?.position ?? 1),
                  )}
                  onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                    setPosition(event.target.value)
                  }
                />
                <span>/ {wholePreview ? previewTotal : lastPosition}</span>
                <Button
                  size="sm"
                  disabled={
                    !position ||
                    (wholePreview
                      ? !(
                          Number.isInteger(Number(position)) &&
                          Number(position) >= 1 &&
                          Number(position) <= previewTotal
                        )
                      : !units.some(
                          (unit: RegistrationUnit): boolean =>
                            (unit.page ?? unit.position) === Number(position),
                        ))
                  }
                  onClick={(): void => {
                    if (wholePreview) {
                      setPreviewPage(Number(position));
                      setPosition('');
                      close();
                      return;
                    }
                    const unit = units.find(
                      (entry: RegistrationUnit): boolean =>
                        (entry.page ?? entry.position) === Number(position),
                    );
                    if (unit) {
                      setRange('all');
                      select(unit);
                      close();
                    }
                  }}
                >
                  이동
                </Button>
              </div>
            </label>
            {!wholePreview && units.length > 1 && (
              <label>
                탐색 범위
                <select
                  aria-label="탐색 범위"
                  value={range}
                  onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
                    setRange(event.target.value === 'all' ? 'all' : 'review');
                    setSelection(null);
                  }}
                >
                  <option value="review">확인 필요</option>
                  <option value="all">전체</option>
                </select>
              </label>
            )}
            <span>
              {wholePreview ? previewTotal : visible.length}개{' '}
              {range === 'review' ? '확인 대상' : '내용 구간'}
            </span>
          </div>
        )}
      </MetadataPopover>
      <Button
        variant="ghost"
        size="icon-sm"
        className="rounded-l-none"
        aria-label="다음 확인 페이지"
        disabled={
          (wholePreview
            ? previewPage >= previewTotal
            : index < 0 || index >= visible.length - 1) || !!phase
        }
        onClick={(): void => {
          if (wholePreview) setPreviewPage(previewPage + 1);
          else select(visible[index + 1]);
        }}
      >
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}
