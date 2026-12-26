import { Spinner } from '@renderer/shared/ui/Spinner';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { documentDisplayName } from '@renderer/domains/documents';
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  JSX,
  KeyboardEvent,
  RefObject,
  SubmitEvent,
} from 'react';
import { Icon } from '@renderer/shared/ui/Icon';
import type { AiEffort, AiProvider } from '@contracts/runtime.contract';
import { templateFileType } from '@renderer/domains/templates';
import { templateById } from '../model/answerTemplates';
import type { TemplateSummary } from '@contracts/templates.contract';
import {
  ATTACHMENT_FULL_MESSAGE,
  ATTACHMENT_ITEM_LIMIT,
  ATTACHMENT_TOTAL_LIMIT,
  shouldBecomeChip,
  totalCharacters,
} from '../model/attachments';
import type { AddResult, ChatAttachment } from '../model/attachments';
import { AttachmentChips } from './AttachmentChips';
import { ComposerMenu } from './ComposerMenu';
import { ComposerWebSearch } from './ComposerWebSearch';
import styles from './ChatComposer.module.scss';
import type { MentionSearch, ScopeCatalogue } from '../api/knowledgeChat.api';
import { BookOpen, ChevronDown, X } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';

type ComposerModelProps = {
  providerName: string;
  /** 지금 답하는 AI입니다. 아직 모르면 null입니다. */
  provider: AiProvider | null;
  /** 지금 AI의 연결 상태 말(예: 연결됨)입니다. */
  status: string;
  /** 고른 생각 깊이입니다. 고르지 않았으면 도구 기본값을 보입니다. */
  effort: AiEffort;
  onProvider: (value: AiProvider) => void;
  onEffort: (value: AiEffort) => void;
  disabled: boolean;
  locked: boolean;
};
const PROVIDERS: { value: AiProvider; label: string }[] = [
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude Code' },
];
const EFFORTS: { value: AiEffort; label: string; hint?: string }[] = [
  { value: 'low', label: '빠르게' },
  { value: 'medium', label: '보통' },
  { value: 'high', label: '깊게', hint: '토큰 더 씀' },
];
/** 시안 CH-09: 입력칸 도구 줄의 ‘● Codex ⌄’에서 답할 AI와 생각 깊이를 고릅니다(D-186). */
function ComposerModel({
  providerName,
  provider,
  status,
  effort,
  onProvider,
  onEffort,
  disabled,
  locked,
}: ComposerModelProps): JSX.Element {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2 text-muted-foreground"
          aria-label={`답할 AI 고르기 · ${providerName}`}
          disabled={disabled}
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${locked ? 'bg-muted-foreground' : 'bg-success'}`}
          />
          {providerName}
          <ChevronDown className="!size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuLabel>답할 AI</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={provider ?? ''}
          onValueChange={(value: string): void => {
            if (value === 'codex' || value === 'claude') onProvider(value);
          }}
        >
          {PROVIDERS.map(
            (option: { value: AiProvider; label: string }): JSX.Element => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
                <DropdownMenuShortcut>
                  {option.value === provider ? status : '미확인'}
                </DropdownMenuShortcut>
              </DropdownMenuRadioItem>
            ),
          )}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>생각 깊이</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={effort}
          onValueChange={(value: string): void => {
            if (value === 'low' || value === 'medium' || value === 'high')
              onEffort(value);
          }}
        >
          {EFFORTS.map(
            (option: {
              value: AiEffort;
              label: string;
              hint?: string;
            }): JSX.Element => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.label}
                {option.hint && (
                  <DropdownMenuShortcut>{option.hint}</DropdownMenuShortcut>
                )}
              </DropdownMenuRadioItem>
            ),
          )}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type ChatComposerProps = {
  draft: string;
  answeringClarification?: boolean;
  onDraft: (value: string) => void;
  attachments: readonly ChatAttachment[];
  onAddAttachment: (text: string, name?: string) => AddResult;
  /** 파일 선택 대화상자를 열어 읽고 첨부합니다. 사용자에게 보일 안내 문장을 돌려주며, 없으면 파일 첨부 항목을 숨깁니다. */
  onPickFile?: () => Promise<string | null>;
  /** 놓은 파일을 한 번에 첨부하고 표시할 안내를 돌려줍니다. */
  onDropFiles?: (files: File[]) => Promise<string | null>;
  onRemoveAttachment: (id: string) => void;
  template: string;
  registeredTemplates?: readonly TemplateSummary[];
  templateNotice?: string;
  onTemplate: (id: string) => void;
  onOpenTemplates?: () => void;
  webEnabled: boolean;
  onWebEnabled: (value: boolean) => void;
  /** AI 이름(예: Claude Code)과 선택한 모델입니다. 안내 문구와 ＋ 메뉴에 보입니다. */
  providerName: string;
  provider: AiProvider | null;
  providerStatus: string;
  effort: AiEffort;
  onProvider: (value: AiProvider) => void;
  onEffort: (value: AiEffort) => void;
  modelDisabled: boolean;
  /** 질문 범위가 고정된 경우의 문서 이름과 해제 동작입니다. */
  scope: {
    names: string[];
    selected: boolean;
    candidates: number;
    info?: ScopeCatalogue;
    onOpen: () => void;
    onRemove: (index: number) => void;
    onSelect: () => void;
    onClear: () => void;
    clearDisabled: boolean;
  } | null;
  /** 입력창의 ‘@문서이름’으로 질문 범위에 문서를 더합니다(시안 CH-03). 없으면 @를 글자로만 씁니다. */
  mention?: {
    find: (query: string) => Promise<MentionSearch>;
    onPick: (document: string) => 'added' | 'full' | 'rejected';
    disabled: boolean;
  };
  /** 입력을 막는 이유(연결 필요·준비 중 등)입니다. 막혀 있으면 문구를 바꾸고 옵션을 숨깁니다. */
  locked: boolean;
  disabled: boolean;
  canSend: boolean;
  running: boolean;
  /** 이미 오간 대화가 있는지입니다. 있으면 "이어서 질문하세요"로 안내합니다. */
  inConversation: boolean;
  /** 마지막 오류 뒤인지입니다. 시안대로 "이어서 질문하세요"로 안내합니다. */
  afterError: boolean;
  /** 마지막 답변이 파일 형식 요청에 답한 것이면 형식 추천 안내를 보입니다. */
  fileHint: boolean;
  /** 부모가 현재 대화 상태에 맞게 고른 하단 안내입니다. */
  sessionHint: string | null;
  stopping: boolean;
  onSend: () => void;
  onStop: () => void;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
};

/**
 * 질문·첨부와 보내기를 조합하고, 답변 양식·모델·웹 설정은 각 도구에 맡깁니다.
 * 긴 글을 붙여넣으면 입력창에 풀지 않고 첨부 칩으로 접습니다.
 */
export function ChatComposer({
  draft,
  answeringClarification = false,
  onDraft,
  attachments,
  onAddAttachment,
  onPickFile,
  onDropFiles,
  onRemoveAttachment,
  template,
  registeredTemplates = [],
  templateNotice,
  onTemplate,
  onOpenTemplates,
  webEnabled,
  onWebEnabled,
  providerName,
  provider,
  providerStatus,
  effort,
  onProvider,
  onEffort,
  modelDisabled,
  scope,
  locked,
  disabled,
  canSend,
  running,
  inConversation,
  afterError,
  fileHint,
  sessionHint,
  stopping,
  onSend,
  onStop,
  textareaRef,
  onKeyDown,
  mention,
}: ChatComposerProps): JSX.Element {
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const [results, setResults] = useState<MentionSearch | null>(null);
  const mentionOptions = results?.paths ?? [];
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionFull, setMentionFull] = useState(false);
  // 고를 문서는 글자가 멈춘 뒤(0.2초) 한 번 찾고, 늦게 온 이전 응답은 버립니다.
  const findMention = useEffectEvent((query: string): Promise<MentionSearch> =>
    mention
      ? mention.find(query)
      : Promise.resolve({ paths: [], partial: false }),
  );
  useEffect((): (() => void) | undefined => {
    if (mentionQuery === null || mentionQuery === '') return;
    let live = true;
    const timer = window.setTimeout((): void => {
      findMention(mentionQuery).then(
        (found: MentionSearch): void => {
          if (!live) return;
          setResults(found);
          setMentionIndex(0);
        },
        (): void => {
          if (live) setResults(null);
        },
      );
    }, 200);
    return (): void => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [mentionQuery]);
  const mentionOpen =
    !!mention &&
    !mention.disabled &&
    mentionQuery !== null &&
    mentionQuery !== '' &&
    mentionOptions.length > 0;

  /** 커서 앞 글자가 ‘@이름’이면 그 이름으로 문서를 찾습니다. */
  function readMention(value: string, caret: number): void {
    if (!mention || mention.disabled) return;
    const match = /(?:^|\s)@([^\s@]{0,40})$/.exec(value.slice(0, caret));
    const next = match ? match[1] : null;
    setMentionFull(false);
    setMentionQuery(next);
    if (next !== mentionQuery) setResults(null);
  }
  /** 문서가 범위에 추가됐을 때만 입력한 ‘@이름’을 지웁니다. */
  function pickMention(document: string): void {
    const result = mention?.onPick(document);
    setMentionFull(result === 'full');
    if (result !== 'added') return;
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? draft.length;
    const before = draft.slice(0, caret).replace(/(^|\s)@[^\s@]{0,40}$/, '$1');
    onDraft(before + draft.slice(caret));
    setMentionQuery(null);
    setResults(null);
    requestAnimationFrame((): void => {
      element?.focus();
      element?.setSelectionRange(before.length, before.length);
    });
  }
  /** 후보가 열려 있으면 위·아래·Enter·Tab·Esc는 후보 고르기에 씁니다. */
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (mentionOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const step = event.key === 'ArrowDown' ? 1 : -1;
        setMentionIndex(
          (index: number): number =>
            (index + step + mentionOptions.length) % mentionOptions.length,
        );
        return;
      }
      if (
        (event.key === 'Enter' && !event.nativeEvent.isComposing) ||
        event.key === 'Tab'
      ) {
        event.preventDefault();
        pickMention(mentionOptions[mentionIndex] ?? mentionOptions[0]);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        setMentionQuery(null);
        setResults(null);
        return;
      }
    }
    onKeyDown(event);
  }
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const readInFlight = useRef(false);
  const optionsDisabled =
    disabled || running || locked || reading || answeringClarification;
  const total = totalCharacters(attachments);
  const selectedTemplate =
    registeredTemplates.find(
      (item: TemplateSummary): boolean => `tpl-${item.id}` === template,
    ) ?? templateById(template);

  const fileActions = [onPickFile && '＋', onDropFiles && '끌어다 놓기']
    .filter(Boolean)
    .join(' 또는 ');
  const attachmentHint =
    '긴 글은 붙여넣으면 자동으로 칩이 됩니다' +
    (fileActions ? ` · 파일은 ${fileActions}` : '');

  /** 파일 선택과 드롭이 겹쳐 같은 첨부 한도를 동시에 쓰지 않도록 한 번에 하나만 읽습니다. */
  async function readFiles(read: () => Promise<string | null>): Promise<void> {
    if (optionsDisabled || readInFlight.current) return;
    readInFlight.current = true;
    setReading(true);
    setNotice(null);
    try {
      setNotice(await read());
    } catch {
      setNotice('파일을 첨부하지 못했어요.');
    } finally {
      readInFlight.current = false;
      setReading(false);
    }
  }

  /** 파일을 놓을 때만 브라우저가 파일을 여는 기본 동작을 막습니다. */
  function dragFiles(event: DragEvent<HTMLFormElement>): void {
    if (!onDropFiles || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = optionsDisabled ? 'none' : 'copy';
  }

  /** 보호 모드가 풀린 drop 시점에 전체 파일 목록을 복사합니다. */
  function dropFiles(event: DragEvent<HTMLFormElement>): void {
    if (!onDropFiles || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const files = Array.from(event.dataTransfer.files);
    if (files.length)
      void readFiles((): Promise<string | null> => onDropFiles(files));
  }

  /** 붙여넣은 자료의 한도를 확인한 결과를 같은 위치에 표시합니다. */
  function addText(text: string, name?: string): AddResult {
    const result = onAddAttachment(text, name);
    setNotice(
      result === 'full'
        ? ATTACHMENT_FULL_MESSAGE
        : result === 'truncated'
          ? `너무 길어 앞부분만 담았어요 (한 번에 최대 ${ATTACHMENT_ITEM_LIMIT.toLocaleString()}자).`
          : null,
    );
    return result;
  }
  /** 짧은 텍스트는 기본 붙여넣기를 사용해 커서 위치와 선택 범위를 보존합니다. */
  function paste(event: ClipboardEvent<HTMLTextAreaElement>): void {
    if (answeringClarification) return;
    const text = event.clipboardData.getData('text');
    if (!shouldBecomeChip(text)) return;
    event.preventDefault();
    addText(text);
  }

  return (
    <div className={styles.wrap}>
      <form
        onDragOver={dragFiles}
        onDrop={dropFiles}
        className={`${styles.composer} ${locked ? styles.locked : ''}`}
        onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
          event.preventDefault();
          if (canSend && !readInFlight.current) onSend();
        }}
      >
        {(attachments.length > 0 || selectedTemplate) && (
          <div className={styles.chipRow}>
            {selectedTemplate && (
              <span className={styles.option}>
                <span className="grid min-w-0 text-left">
                  <strong className="truncate">{selectedTemplate.name}</strong>
                  <span className="truncate text-xs text-muted-foreground">
                    {'filename' in selectedTemplate
                      ? templateFileType(selectedTemplate.filename)
                      : selectedTemplate.suggestedFormat.toUpperCase()}{' '}
                    · 답변 양식
                  </span>
                </span>
                <button
                  type="button"
                  aria-label="답변 양식 지우기"
                  disabled={optionsDisabled}
                  onClick={(): void => onTemplate('')}
                >
                  <Icon name="x" size={12} />
                </button>
              </span>
            )}
            <AttachmentChips
              items={attachments}
              onRemove={onRemoveAttachment}
              removeDisabled={reading}
              className={styles.attachments}
            />
          </div>
        )}
        <label htmlFor="knowledge-chat-question" className={styles.srOnly}>
          질문
        </label>
        <textarea
          ref={textareaRef}
          id="knowledge-chat-question"
          aria-describedby="knowledge-chat-hint"
          className={styles.input}
          value={draft}
          maxLength={16000}
          rows={1}
          placeholder={
            locked
              ? '질문을 입력하세요'
              : answeringClarification
                ? '답변을 입력하세요'
                : // 시안 CH-10 · CH-25: 답변 중이거나 실패 뒤에도 ‘이어서 질문하세요’로 안내합니다.
                  running || afterError
                  ? '이어서 질문하세요'
                  : attachments.length > 0
                    ? '첨부한 자료에 대해 질문하세요'
                    : inConversation
                      ? '이어서 질문하세요'
                      : '문서에 대해 질문하세요'
          }
          disabled={disabled || reading}
          role={mention ? 'combobox' : undefined}
          aria-expanded={mention ? mentionOpen : undefined}
          aria-controls={mention ? 'knowledge-chat-mentions' : undefined}
          aria-autocomplete={mention ? 'list' : undefined}
          aria-activedescendant={
            mentionOpen ? `knowledge-chat-mention-${mentionIndex}` : undefined
          }
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
            onDraft(event.currentTarget.value);
            readMention(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            );
          }}
          onPaste={paste}
          onKeyDown={keyDown}
          onBlur={(): void => {
            // 후보를 눌러 고를 시간을 두고 닫습니다.
            window.setTimeout((): void => setMentionQuery(null), 150);
          }}
        />
        {mention && (
          <ul
            id="knowledge-chat-mentions"
            role="listbox"
            aria-label="질문 범위에 더할 문서"
            className={styles.mentions}
            hidden={!mentionOpen}
          >
            {mentionOpen && (
              <li role="presentation" className={styles.mentionHeading}>
                ‘{mentionQuery}’ · 문서 이름과 본문에서 찾음
                {results?.partial ? ' (일부 결과)' : ''}
              </li>
            )}
            {mentionOptions.map(
              (document: string, index: number): JSX.Element => {
                const item = scope?.info?.items.find(
                  (entry: ScopeCatalogue['items'][number]): boolean =>
                    entry.path === document &&
                    entry.revision === results?.revisions?.get(document),
                );
                const detail = [
                  item?.version ? '버전 ' + item.version : '',
                  item?.modified,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <li
                    key={document}
                    id={`knowledge-chat-mention-${index}`}
                    role="option"
                    aria-selected={index === mentionIndex}
                    onMouseDown={(event: {
                      preventDefault: () => void;
                    }): void => {
                      event.preventDefault();
                      pickMention(document);
                    }}
                  >
                    <Icon name="file-text" size={14} />
                    <span className={styles.mentionName} title={document}>
                      {item?.title ?? documentDisplayName(document)}
                    </span>
                    {detail && (
                      <span className={styles.mentionDetail}>{detail}</span>
                    )}
                  </li>
                );
              },
            )}
          </ul>
        )}
        {reading && (
          <p className={styles.reading} role="status">
            <Spinner size={13} /> 파일을 읽는 중이에요…
          </p>
        )}
        {mentionFull && scope?.names.length === 8 && (
          <p className={styles.notice} role="status">
            질문 범위에는 문서를 최대 8개까지 추가할 수 있어요.
          </p>
        )}
        {notice && !reading && (
          <p className={styles.notice} role="status">
            {notice}
          </p>
        )}
        <div className={styles.toolbar}>
          <ComposerMenu
            disabled={optionsDisabled}
            template={template}
            registeredTemplates={registeredTemplates}
            templateNotice={templateNotice}
            onTemplate={onTemplate}
            onOpenTemplates={onOpenTemplates}
            onPasteText={addText}
            onPickFile={
              onPickFile &&
              ((): void => {
                void readFiles(onPickFile);
              })
            }
          />
          {scope && scope.names.length > 0 && (
            <div className={styles.scope}>
              <span className={styles.srOnly}>
                {scope.selected ? '이 문서에서만 찾기' : '질문 범위'}:{' '}
                {scope.names.join(', ')}
              </span>
              {scope.names.map((name: string, index: number): JSX.Element => (
                <button
                  type="button"
                  key={index}
                  className={styles.scopeChip}
                  title={name}
                  aria-label={name + ' 범위에서 빼기'}
                  disabled={scope.clearDisabled}
                  onClick={(): void => scope.onRemove(index)}
                >
                  <Icon name="file-text" size={13} />
                  <span>{name}</span>
                  <X aria-hidden size={12} />
                </button>
              ))}
            </div>
          )}
          {scope && !locked && (
            <DropdownMenu
              onOpenChange={(open: boolean): void => {
                if (open) scope.onOpen();
              }}
            >
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  type="button"
                  disabled={scope.clearDisabled}
                  aria-label={`찾을 범위 · ${scope.selected ? '이 대화의 문서' : '위키 전체'}`}
                  className="h-8 gap-1 px-2 text-muted-foreground"
                >
                  <BookOpen className="!size-3.5" />
                  <span className="hidden @md:inline">
                    {scope.selected
                      ? `문서 ${scope.names.length}개`
                      : '위키 전체'}
                  </span>
                  <ChevronDown className="!size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                side="top"
                sideOffset={12}
                align="start"
                className="w-64"
              >
                <DropdownMenuLabel>찾을 범위</DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={scope.selected ? 'selected' : 'workspace'}
                  onValueChange={(value: string): void => {
                    if (value === 'selected') scope.onSelect();
                    if (value === 'workspace') scope.onClear();
                  }}
                >
                  <DropdownMenuRadioItem value="workspace">
                    위키 전체
                    {scope.info?.count !== undefined && (
                      <DropdownMenuShortcut>
                        문서 {scope.info.count}
                      </DropdownMenuShortcut>
                    )}
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem
                    value="selected"
                    disabled={scope.candidates === 0 || scope.candidates > 8}
                  >
                    이 대화의 문서
                    <DropdownMenuShortcut>
                      {scope.candidates}개
                    </DropdownMenuShortcut>
                  </DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
                {(scope.candidates === 0 ||
                  scope.candidates > 8 ||
                  scope.names.length > 0) && (
                  <p className="px-2 py-1.5 text-xs text-muted-foreground">
                    {scope.candidates > 8
                      ? '대화의 문서가 8개를 넘습니다. @로 검색할 문서를 골라 주세요.'
                      : scope.candidates === 0
                        ? '@로 문서를 고르거나 답변에 문서가 인용되면 선택할 수 있습니다.'
                        : '이 대화의 문서로 좁히면 @로 고른 문서에서만 찾습니다.'}
                  </p>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {!locked && (
            <ComposerWebSearch
              enabled={webEnabled}
              disabled={optionsDisabled}
              onEnabledChange={onWebEnabled}
            />
          )}
          <ComposerModel
            providerName={providerName}
            provider={provider}
            status={providerStatus}
            effort={effort}
            onProvider={onProvider}
            onEffort={onEffort}
            disabled={modelDisabled || optionsDisabled}
            locked={locked}
          />
          {attachments.length > 0 && (
            <span
              className={
                total >= ATTACHMENT_TOTAL_LIMIT * 0.8
                  ? styles.counter
                  : styles.srOnly
              }
            >
              합계 {total.toLocaleString()} /{' '}
              {ATTACHMENT_TOTAL_LIMIT.toLocaleString()}자
            </span>
          )}
          {running ? (
            <button
              type="button"
              className={`${styles.send} ${styles.stop}`}
              aria-label="응답 중단"
              disabled={stopping}
              onClick={onStop}
            >
              <Icon name="square" size={12} />
            </button>
          ) : (
            <button
              type="submit"
              className={styles.send}
              aria-label={
                answeringClarification ? '답변 보내기' : '질문 보내기'
              }
              disabled={!canSend || reading}
            >
              <Icon name="arrow-up" size={16} />
            </button>
          )}
        </div>
      </form>
      <p
        id="knowledge-chat-hint"
        // 시안 CH-10~20: 입력창 아래 안내 줄은 화면에 두지 않고 화면 읽기 프로그램에만 전합니다(되물음 답변만 보임).
        className={answeringClarification ? styles.hint : styles.srOnly}
      >
        {answeringClarification
          ? '답변을 보내면 이어서 진행해요. 자료·양식 변경은 새 대화에서 해 주세요.'
          : (sessionHint ??
            (running
              ? '중단 버튼으로 멈출 수 있어요'
              : locked
                ? '연결하면 입력창이 열려요'
                : attachments.length > 0
                  ? attachmentHint
                  : fileHint
                    ? '파일이 필요하면 원하는 형식을 말해 주세요'
                    : `Enter 전송 · Shift+Enter 줄바꿈 · ${providerName}`))}
      </p>
    </div>
  );
}
