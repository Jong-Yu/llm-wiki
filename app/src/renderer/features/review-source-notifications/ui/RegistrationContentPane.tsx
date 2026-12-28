import type { RegistrationUnit } from '../model/registrationUnits';
import type { NotificationDetail } from '../model/notificationView';
import type { JSX, InputEvent } from 'react';
import { Hint, Button, Textarea } from '@renderer/shared/ui/kit';
import { RotateCcwIcon } from 'lucide-react';

type RegistrationContentPaneProps = {
  referenceUnit: boolean;
  mixedDrafts: boolean;
  pendingUnitKeys: string[];
  selected: RegistrationUnit | undefined;
  writable: boolean;
  discardUnitDraft: () => void;
  detail: NotificationDetail | null;
  blankChecked: boolean;
  displayedContent: (unit: RegistrationUnit) => string;
  changeContent: (value: string) => void;
  error: string | null;
};

/** 고른 쪽에서 읽은 내용을 확인하고 고칩니다. */
export function RegistrationContentPane({
  referenceUnit,
  mixedDrafts,
  pendingUnitKeys,
  selected,
  writable,
  discardUnitDraft,
  detail,
  blankChecked,
  displayedContent,
  changeContent,
  error,
}: RegistrationContentPaneProps): JSX.Element {
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col"
      aria-label="등록할 내용"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4 text-sm">
        <label htmlFor="registration-content" className="font-medium">
          등록할 내용
        </label>
        {referenceUnit && (
          <span className="text-xs text-muted-foreground">
            구간별 내용은 참고용입니다. 수정은 문서 전체에서 이어가세요.
          </span>
        )}
        {referenceUnit &&
          mixedDrafts &&
          selected &&
          pendingUnitKeys.includes(selected.key) && (
            <Hint label="이 구간의 초안 취소">
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label="이 구간의 초안 취소"
                disabled={!writable}
                onClick={discardUnitDraft}
              >
                <RotateCcwIcon />
              </Button>
            </Hint>
          )}
      </div>
      {detail && selected ? (
        blankChecked ? (
          <div className="m-4 grid flex-1 place-items-center rounded-md border border-dashed border-border text-sm text-muted-foreground">
            이 {selected.page ? '쪽' : '구간'}은 ‘빈 쪽’으로 등록합니다.
          </div>
        ) : (
          <Textarea
            id="registration-content"
            className="m-4 w-auto min-h-0 flex-1 resize-none font-mono text-sm leading-6"
            value={displayedContent(selected)}
            readOnly={!writable || referenceUnit}
            aria-label={`${selected.label} 등록할 내용`}
            placeholder="변환된 문자가 없습니다. 원본을 보며 등록할 내용을 입력해 주세요. 그림·도표가 있다면 필요한 내용을 글로 적어 주세요."
            // 같은 문자를 다시 입력한 것도 명시 입력으로 기록하려고 값이 같아도 오는 input 사건을 씁니다.
            onChange={(): void => {}}
            onInput={(event: InputEvent<HTMLTextAreaElement>): void => {
              changeContent(event.currentTarget.value);
            }}
          />
        )
      ) : (
        <div
          className="m-4 grid flex-1 place-items-center rounded-md border border-dashed border-border p-4 text-center text-sm text-muted-foreground"
          role="status"
        >
          {detail
            ? '표시할 변환 내용이 없습니다. 위의 원인과 다음 행동을 확인해 주세요.'
            : error
              ? '문서 접근 상태를 다시 확인해 주세요.'
              : '등록할 내용을 불러오고 있습니다…'}
        </div>
      )}
    </section>
  );
}
