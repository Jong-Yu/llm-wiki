import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent } from 'react';
import {
  ChevronRightIcon,
  ClipboardPasteIcon,
  LayoutTemplateIcon,
  PaperclipIcon,
} from 'lucide-react';
import { Icon } from '@renderer/shared/ui/Icon';
import styles from './ComposerMenu.module.scss';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Button as KitButton,
  Textarea,
} from '@renderer/shared/ui/kit';
import {
  ATTACHMENT_FULL_MESSAGE,
  ATTACHMENT_ITEM_LIMIT,
} from '../model/attachments';
import type { AddResult } from '../model/attachments';

type ComposerMenuProps = {
  disabled: boolean;
  /** 고른 답변 양식의 이름입니다. 고르지 않았으면 기본 답변입니다. */
  templateName?: string;
  onPasteText: (text: string, name?: string) => AddResult;
  onPickFile?: () => void;
  /** 템플릿은 옆 칸(시안 CH-06)에서 고릅니다. */
  onOpenTemplates: () => void;
};
/** ＋ 메뉴에서 질문 옵션을 고릅니다. 붙여넣기 패널의 초안은 메뉴를 다시 열어도 보존합니다. */
export function ComposerMenu({
  disabled,
  templateName,
  onOpenTemplates,
  onPasteText,
  onPickFile,
}: ComposerMenuProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [pasteName, setPasteName] = useState('');
  // 시안 CH-07: 자료 붙여넣기는 메뉴 안 칸이 아니라 가운데 대화상자입니다.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteFull, setPasteFull] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const popupId = useId();
  // 첨부 읽기나 응답 생성으로 잠기면 열려 있던 메뉴만 닫고 붙여넣기 초안은 남깁니다.
  if (disabled && open) setOpen(false);

  useLayoutEffect((): void => {
    popup.current
      ?.querySelector<HTMLButtonElement>('button:not(:disabled)')
      ?.focus();
  }, [open]);

  useEffect((): (() => void) | void => {
    if (!open) return;
    const dismissOutside = (event: Event): void => {
      if (
        event.target instanceof Node &&
        !anchor.current?.contains(event.target)
      )
        setOpen(false);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return (): void => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [open]);

  /** 메뉴 닫기와 선택을 마치면 열기 버튼에 초점을 돌려줍니다. */
  function close(): void {
    setOpen(false);
    trigger.current?.focus();
  }

  /** 편집 중에는 기본 글 이동 키를 유지하고 메뉴 항목 사이에서만 방향키를 씁니다. */
  function navigate(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && open && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    if (!open) {
      if (event.key === 'ArrowDown' && !disabled) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    const items = Array.from(
      popup.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)',
      ) ?? [],
    );
    if (!items.length) return;
    event.preventDefault();
    const current = items.findIndex(
      (item: HTMLButtonElement): boolean => item === event.target,
    );
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
            items.length;
    items[next]?.focus();
  }

  return (
    <div ref={anchor} className={styles.plus} onKeyDown={navigate}>
      <button
        ref={trigger}
        type="button"
        className={styles.plusButton}
        aria-label="옵션 열기"
        aria-haspopup="menu"
        aria-controls={open ? popupId : undefined}
        aria-expanded={open}
        disabled={disabled}
        onClick={(): void => setOpen(!open)}
      >
        <Icon name="plus" size={16} />
      </button>
      {open && !disabled && (
        <div
          ref={popup}
          id={popupId}
          className={styles.menu}
          role="menu"
          aria-label="질문 옵션"
        >
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={`${styles.menuRow} ${templateName ? styles.picked : ''}`}
            onClick={(): void => {
              close();
              onOpenTemplates();
            }}
          >
            <LayoutTemplateIcon aria-hidden="true" />
            <span>템플릿</span>
            <small>
              {templateName ?? '기본 답변'}
              <ChevronRightIcon aria-hidden="true" />
            </small>
          </button>
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className={styles.menuRow}
            onClick={(): void => {
              close();
              setPasteFull(false);
              setPasteOpen(true);
            }}
          >
            <ClipboardPasteIcon aria-hidden="true" />
            <span>자료 붙여넣기</span>
            <small>외부 글 참고</small>
          </button>
          {onPickFile && (
            <button
              type="button"
              role="menuitem"
              tabIndex={-1}
              className={styles.menuRow}
              onClick={(): void => {
                close();
                onPickFile();
              }}
            >
              <PaperclipIcon aria-hidden="true" />
              <span>파일 첨부</span>
              <small>DOCX·XLSX·PDF·그림</small>
            </button>
          )}
        </div>
      )}
      <Dialog
        open={pasteOpen && !disabled}
        onOpenChange={(next: boolean): void => {
          setPasteOpen(next);
          if (!next) trigger.current?.focus();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>자료 붙여넣기</DialogTitle>
            <DialogDescription>
              위키 밖의 글을 이번 질문에만 참고합니다. 위키에는 저장하지
              않습니다.
            </DialogDescription>
          </DialogHeader>
          <Field label="자료 이름" htmlFor={`${popupId}-paste-name`}>
            <Input
              id={`${popupId}-paste-name`}
              value={pasteName}
              maxLength={80}
              placeholder="예: 협력사 회의록"
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setPasteName(event.currentTarget.value)
              }
            />
          </Field>
          <Field
            label="내용"
            htmlFor={`${popupId}-paste`}
            description={`최대 ${ATTACHMENT_ITEM_LIMIT.toLocaleString()}자`}
          >
            <Textarea
              id={`${popupId}-paste`}
              className="min-h-40"
              value={pasteText}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
                setPasteText(event.currentTarget.value)
              }
            />
          </Field>
          {pasteFull && <p role="alert">{ATTACHMENT_FULL_MESSAGE}</p>}
          <DialogFooter>
            <KitButton
              variant="outline"
              type="button"
              onClick={(): void => setPasteOpen(false)}
            >
              취소
            </KitButton>
            <KitButton
              type="button"
              disabled={!pasteText.trim()}
              onClick={(): void => {
                if (
                  onPasteText(pasteText, pasteName.trim() || undefined) ===
                  'full'
                ) {
                  setPasteFull(true);
                  return;
                }
                setPasteText('');
                setPasteName('');
                setPasteOpen(false);
              }}
            >
              질문에 붙이기
            </KitButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
