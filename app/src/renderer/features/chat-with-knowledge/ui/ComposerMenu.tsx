import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent } from 'react';
import {
  ChevronRightIcon,
  ClipboardPasteIcon,
  LayoutTemplateIcon,
  PaperclipIcon,
} from 'lucide-react';
import { Icon } from '@renderer/shared/ui/Icon';
import { ANSWER_TEMPLATES, templateById } from '../model/answerTemplates';
import type { TemplateSummary } from '@contracts/templates.contract';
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
  template: string;
  registeredTemplates?: readonly TemplateSummary[];
  templateNotice?: string;
  onTemplate: (id: string) => void;
  onPasteText: (text: string, name?: string) => AddResult;
  onPickFile?: () => void;
  /** 있으면 템플릿을 메뉴 안 목록 대신 옆 칸(시안 CH-06)에서 고릅니다. */
  onOpenTemplates?: () => void;
};
type Panel = 'main' | 'template';
type Choice = { id: string; name: string; description?: string };
const builtinTemplates: readonly Choice[] = [
  { id: '', name: '기본 답변', description: 'AI가 알아서 씁니다' },
  ...ANSWER_TEMPLATES,
];

/** ＋ 메뉴에서 질문 옵션을 고릅니다. 붙여넣기 패널의 초안은 메뉴를 다시 열어도 보존합니다. */
export function ComposerMenu({
  disabled,
  template,
  registeredTemplates = [],
  templateNotice,
  onTemplate,
  onOpenTemplates,
  onPasteText,
  onPickFile,
}: ComposerMenuProps): JSX.Element {
  const [panel, setPanel] = useState<Panel | null>(null);
  const [pasteText, setPasteText] = useState('');
  const [pasteName, setPasteName] = useState('');
  // 시안 CH-07: 자료 붙여넣기는 메뉴 안 칸이 아니라 가운데 대화상자입니다.
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteFull, setPasteFull] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const popupId = useId();
  const templates: readonly Choice[] = [
    builtinTemplates[0] ?? { id: '', name: '기본 답변' },
    ...registeredTemplates.map((item: TemplateSummary): Choice => ({
      id: `tpl-${item.id}`,
      name: item.name,
      description: item.filename,
    })),
    ...builtinTemplates.slice(1),
  ];
  const selectedTemplate =
    templates.find(
      (item: Choice): boolean => item.id === template && item.id !== '',
    ) ?? templateById(template);

  // 첨부 읽기나 응답 생성으로 잠기면 열려 있던 메뉴만 닫고 붙여넣기 초안은 남깁니다.
  if (disabled && panel !== null) setPanel(null);

  useLayoutEffect((): void => {
    const target =
      popup.current?.querySelector<HTMLElement>(
        'textarea, [aria-checked="true"]',
      ) ??
      popup.current?.querySelector<HTMLButtonElement>('button:not(:disabled)');
    target?.focus();
  }, [panel]);

  useEffect((): (() => void) | void => {
    if (!panel) return;
    const dismissOutside = (event: Event): void => {
      if (
        event.target instanceof Node &&
        !anchor.current?.contains(event.target)
      )
        setPanel(null);
    };
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return (): void => {
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [panel]);

  /** 메뉴 닫기와 선택을 마치면 열기 버튼에 초점을 돌려줍니다. */
  function close(): void {
    setPanel(null);
    trigger.current?.focus();
  }

  /** 편집 중에는 기본 글 이동 키를 유지하고 메뉴 항목 사이에서만 방향키를 씁니다. */
  function navigate(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key === 'Escape' && panel && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    if (!panel) {
      if (event.key === 'ArrowDown' && !disabled) {
        event.preventDefault();
        setPanel('main');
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

  /** 양식·모델의 현재 선택과 후보를 같은 키보드 동작으로 표시합니다. */
  function choices(
    title: string,
    items: readonly Choice[],
    value: string,
    select: (id: string) => void,
  ): JSX.Element {
    return (
      <>
        <button
          type="button"
          role="menuitem"
          tabIndex={-1}
          className={styles.back}
          onClick={(): void => setPanel('main')}
        >
          <Icon name="chevron-left" size={12} /> {title}
        </button>
        {items.map((item: Choice): JSX.Element => (
          <button
            key={item.id}
            type="button"
            role="menuitemradio"
            tabIndex={-1}
            aria-checked={value === item.id}
            className={`${styles.item} ${value === item.id ? styles.picked : ''}`}
            onClick={(): void => {
              select(item.id);
              close();
            }}
          >
            <span>{item.name}</span>
            {item.description && <small>{item.description}</small>}
          </button>
        ))}
      </>
    );
  }

  return (
    <div ref={anchor} className={styles.plus} onKeyDown={navigate}>
      <button
        ref={trigger}
        type="button"
        className={styles.plusButton}
        aria-label="옵션 열기"
        aria-haspopup="menu"
        aria-controls={panel ? popupId : undefined}
        aria-expanded={!!panel}
        disabled={disabled}
        onClick={(): void => setPanel(panel ? null : 'main')}
      >
        <Icon name="plus" size={16} />
      </button>
      {panel && !disabled && (
        <div
          ref={popup}
          id={popupId}
          className={styles.menu}
          role="menu"
          aria-label="질문 옵션"
        >
          {panel === 'main' && (
            <>
              <button
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={`${styles.menuRow} ${selectedTemplate ? styles.picked : ''}`}
                onClick={(): void => {
                  if (!onOpenTemplates) return setPanel('template');
                  close();
                  onOpenTemplates();
                }}
              >
                <LayoutTemplateIcon aria-hidden="true" />
                <span>템플릿</span>
                <small>
                  {selectedTemplate?.name ?? '기본 답변'}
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
            </>
          )}
          {panel === 'template' && (
            <>
              {choices('템플릿', templates, template, onTemplate)}
              {templateNotice && <p role="status">{templateNotice}</p>}
            </>
          )}
        </div>
      )}
      <Dialog
        open={pasteOpen && !disabled}
        onOpenChange={(open: boolean): void => {
          setPasteOpen(open);
          if (!open) trigger.current?.focus();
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
