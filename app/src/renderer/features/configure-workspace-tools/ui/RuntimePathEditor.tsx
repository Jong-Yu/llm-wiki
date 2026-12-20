import { CircleAlert, FolderOpen } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent } from 'react';
import type {
  RuntimePathCandidate,
  RuntimePathOptions,
  RuntimeRequest,
} from '@contracts/runtime.contract';
import { cn } from '@renderer/shared/lib/cn';
import {
  Button,
  Input,
  RadioGroup,
  RadioGroupItem,
} from '@renderer/shared/ui/kit';

type RuntimePathEditorProps = {
  label: string;
  description: string;
  current: string;
  options: RuntimePathOptions;
  disabled: boolean;
  pending: RuntimeRequest['operation'] | null;
  onCancel: () => void;
  onRequest: (request: RuntimeRequest) => Promise<void>;
};

/** 표시하는 설치 정보는 로컬에서 읽은 버전과 언어만 사용합니다. */
function descriptionOf(item: RuntimePathCandidate, current: string): string {
  return [
    item.version,
    item.languages?.join('·'),
    item.path === current ? '현재 위치' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** 후보 선택·경로 확인은 저장과 분리하고, 적용할 때에는 확인받은 식별자만 보냅니다. */
export function RuntimePathEditor({
  options,
  label,
  description,
  current,
  disabled,
  pending,
  onCancel,
  onRequest,
}: RuntimePathEditorProps): JSX.Element {
  const { kind, candidates, selected, message } = options;
  const editor = useRef<HTMLDivElement>(null);
  const initial =
    selected ??
    candidates.find(
      (item: RuntimePathCandidate): boolean => item.path === current,
    )?.id ??
    candidates.find((item: RuntimePathCandidate): boolean => item.recommended)
      ?.id ??
    candidates[0]?.id ??
    '';
  const [draft, setDraft] = useState({ options, choice: initial, hint: '' });
  // 직접 입력에 실패하면 해당 입력을 유지하고 성공한 새 후보만 선택합니다.
  const hasResponse = options !== draft.options;
  const choice = hasResponse && selected ? selected : draft.choice;
  const hint = hasResponse && selected ? '' : draft.hint;
  const feedback = hasResponse ? message : undefined;
  useEffect((): void => {
    if (
      disabled ||
      (document.activeElement !== document.body &&
        !editor.current?.contains(document.activeElement))
    )
      return;
    const box = editor.current;
    const radio = box?.querySelector<HTMLButtonElement>(
      '[role="radio"][aria-checked="true"]',
    );
    const input = box?.querySelector('input[type="text"], input:not([type])');
    const focusTarget = radio ?? input;
    if (focusTarget instanceof HTMLElement) focusTarget.focus();
  }, [disabled, options]);
  const chosen = candidates.find(
    (item: RuntimePathCandidate): boolean => item.id === choice,
  );
  const count = candidates.length;
  const summary =
    count === 0
      ? '직접 경로를 입력하거나 찾아보세요'
      : count === 1
        ? '한 개를 찾음 — 위치를 확인해 주세요'
        : (count === 2 ? '두' : String(count)) +
          ' 개를 찾음 — 하나를 골라 주세요';

  /** 직접 입력한 값은 기존 후보이거나 OS에서 확인한 뒤에만 고를 수 있습니다. */
  function check(): void {
    const path = hint.trim() || chosen?.path;
    if (!path || disabled) return;
    setDraft({ options, choice, hint });
    void onRequest({ operation: 'browse-path', kind, hint: path });
  }

  return (
    <div
      ref={editor}
      className="grid min-w-0 gap-2"
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'Escape' && !disabled) {
          event.preventDefault();
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <CircleAlert
          className="size-4 shrink-0 text-warning"
          aria-hidden="true"
        />
        <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
        <span>{summary}</span>
      </div>
      <div className="grid min-w-0 gap-2 sm:ml-6">
        {count > 0 && (
          <RadioGroup
            aria-label={label + ' 위치 후보'}
            value={choice}
            disabled={disabled}
            onValueChange={(id: string): void => {
              setDraft({ options, choice: id, hint: '' });
            }}
          >
            {candidates.map((item: RuntimePathCandidate): JSX.Element => (
              <label
                key={item.id}
                className={cn(
                  'flex min-w-0 cursor-pointer flex-wrap items-center gap-x-2 gap-y-1 rounded-md border bg-background px-3 py-2 text-xs',
                  choice === item.id ? 'border-primary/60' : 'border-border',
                )}
              >
                <RadioGroupItem aria-label={item.path} value={item.id} />
                <code
                  className="min-w-0 flex-1 basis-28 truncate font-mono"
                  title={item.path}
                >
                  {item.path}
                </code>
                <span className="text-muted-foreground">
                  {descriptionOf(item, current)}
                </span>
                {item.recommended && <span className="text-success">추천</span>}
              </label>
            ))}
          </RadioGroup>
        )}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input
            aria-label={label + ' 직접 경로 입력'}
            className="h-8 min-w-0 flex-1 basis-40 font-mono text-xs"
            value={hint}
            disabled={disabled}
            maxLength={4096}
            onChange={(event: ChangeEvent<HTMLInputElement>): void => {
              setDraft({ options, choice: '', hint: event.target.value });
            }}
            onKeyDown={(event: KeyboardEvent<HTMLInputElement>): void => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                check();
              }
            }}
            placeholder={
              '직접 경로 입력' +
              (candidates[0] ? ' — 예: ' + candidates[0].path : '')
            }
            title={description}
          />
          <Button
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={(): void => {
              setDraft({ options, choice, hint });
              void onRequest({ operation: 'browse-path', kind });
            }}
          >
            <FolderOpen />
            찾아보기
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || (!hint.trim() && !chosen)}
            onClick={check}
          >
            {pending === 'browse-path' ? '점검 중…' : '점검'}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className="min-w-0 flex-1 basis-32 text-muted-foreground"
            role="status"
          >
            {feedback ||
              (hint.trim()
                ? '새 위치는 점검할 때 선택 창에서 확인해 주세요.'
                : !count
                  ? description
                  : '')}
          </span>
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={onCancel}
          >
            취소
          </Button>
          <Button
            size="sm"
            disabled={
              disabled || !chosen || chosen.path === current || !!hint.trim()
            }
            onClick={(): void => {
              if (chosen)
                void onRequest({
                  operation: 'save-path',
                  kind,
                  candidateId: chosen.id,
                });
            }}
          >
            {pending === 'save-path' ? '저장 중…' : '이 프로그램 쓰기'}
          </Button>
        </div>
      </div>
    </div>
  );
}
