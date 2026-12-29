import { Spinner } from '@renderer/shared/ui/Spinner';
import { useRef, useState } from 'react';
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
import type { ScopeCatalogue } from '../api/knowledgeChat.api';
import { X } from 'lucide-react';
import { DOCUMENT_SCOPE_LIMIT, QUESTION_LIMIT } from '../model/chatState';
import { ComposerModel, providerLabel } from './ComposerModel';
import { ComposerScope } from './ComposerScope';
import type { ComposerScopeProps } from './ComposerScope';
import { useDocumentMention } from './useDocumentMention';
import type { DocumentMention } from './useDocumentMention';

type ChatComposerProps = {
  draft: string;
  onDraft: (value: string) => void;
  attachments: readonly ChatAttachment[];
  onAddAttachment: (text: string, name?: string) => AddResult;
  /** 파일 선택 대화상자를 열어 읽고 첨부합니다. 사용자에게 보일 안내 문장을 돌려주며, 없으면 파일 첨부 항목을 숨깁니다. */
  onPickFile?: () => Promise<string | null>;
  /** 놓은 파일을 한 번에 첨부하고 표시할 안내를 돌려줍니다. */
  onDropFiles?: (files: File[]) => Promise<string | null>;
  onRemoveAttachment: (id: string) => void;
  template: string;
  registeredTemplates: readonly TemplateSummary[];
  onTemplate: (id: string) => void;
  onOpenTemplates: () => void;
  webEnabled: boolean;
  onWebEnabled: (value: boolean) => void;
  provider: AiProvider | null;
  providerStatus: string;
  effort: AiEffort;
  onProvider: (value: AiProvider) => void;
  onEffort: (value: AiEffort) => void;
  modelDisabled: boolean;
  /** 질문 범위가 고정된 경우의 문서 이름과 해제 동작입니다. */
  scope: ComposerScopeProps;
  mention: DocumentMention;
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
  onDraft,
  attachments,
  onAddAttachment,
  onPickFile,
  onDropFiles,
  onRemoveAttachment,
  template,
  registeredTemplates,
  onTemplate,
  onOpenTemplates,
  webEnabled,
  onWebEnabled,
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
  const mentions = useDocumentMention(mention, draft, onDraft, textareaRef);
  /** 후보가 열려 있으면 위·아래·Enter·Tab·Esc는 후보 고르기에 씁니다. */
  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (!mentions.handleKey(event)) onKeyDown(event);
  }
  const [notice, setNotice] = useState<string | null>(null);
  const [reading, setReading] = useState(false);
  const readInFlight = useRef(false);
  const optionsDisabled = disabled || running || locked || reading;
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

  // 시안 CH-10 · CH-25: 답변 중이거나 실패 뒤에도 ‘이어서 질문하세요’로 안내합니다.
  const placeholder = locked
    ? '질문을 입력하세요'
    : attachments.length > 0 && !running && !afterError
      ? '첨부한 자료에 대해 질문하세요'
      : running || afterError || inConversation
        ? '이어서 질문하세요'
        : '문서에 대해 질문하세요';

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
          maxLength={QUESTION_LIMIT}
          rows={1}
          placeholder={placeholder}
          disabled={disabled || reading}
          role="combobox"
          aria-expanded={mentions.open}
          aria-controls="knowledge-chat-mentions"
          aria-autocomplete="list"
          aria-activedescendant={
            mentions.open
              ? `knowledge-chat-mention-${mentions.index}`
              : undefined
          }
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void => {
            onDraft(event.currentTarget.value);
            mentions.read(
              event.currentTarget.value,
              event.currentTarget.selectionStart,
            );
          }}
          onPaste={paste}
          onKeyDown={keyDown}
          onBlur={(): void => {
            // 후보를 눌러 고를 시간을 두고 닫습니다.
            window.setTimeout(mentions.close, 150);
          }}
        />
        <ul
          id="knowledge-chat-mentions"
          role="listbox"
          aria-label="질문 범위에 더할 문서"
          className={styles.mentions}
          hidden={!mentions.open}
        >
          {mentions.open && (
            <li role="presentation" className={styles.mentionHeading}>
              ‘{mentions.query}’ · 문서 이름과 본문에서 찾음
              {mentions.results?.partial ? ' (일부 결과)' : ''}
            </li>
          )}
          {mentions.results?.paths.map(
            (document: string, index: number): JSX.Element => {
              const item = scope.info?.items.find(
                (entry: ScopeCatalogue['items'][number]): boolean =>
                  entry.path === document &&
                  entry.revision === mentions.results?.revisions?.get(document),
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
                  aria-selected={index === mentions.index}
                  onMouseDown={(event: {
                    preventDefault: () => void;
                  }): void => {
                    event.preventDefault();
                    mentions.pick(document);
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
        {reading && (
          <p className={styles.reading} role="status">
            <Spinner size={13} /> 파일을 읽는 중이에요…
          </p>
        )}
        {mentions.full && scope.names.length === DOCUMENT_SCOPE_LIMIT && (
          <p className={styles.notice} role="status">
            질문 범위에는 문서를 최대 {DOCUMENT_SCOPE_LIMIT}개까지 추가할 수
            있어요.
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
            templateName={selectedTemplate?.name}
            onOpenTemplates={onOpenTemplates}
            onPasteText={addText}
            onPickFile={
              onPickFile &&
              ((): void => {
                void readFiles(onPickFile);
              })
            }
          />
          {scope.names.length > 0 && (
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
          {!locked && <ComposerScope {...scope} />}
          {!locked && (
            <ComposerWebSearch
              enabled={webEnabled}
              disabled={optionsDisabled}
              onEnabledChange={onWebEnabled}
            />
          )}
          <ComposerModel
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
              aria-label="질문 보내기"
              disabled={!canSend || reading}
            >
              <Icon name="arrow-up" size={16} />
            </button>
          )}
        </div>
      </form>
      <p
        id="knowledge-chat-hint"
        // 시안 CH-10~20: 입력창 아래 안내 줄은 화면에 두지 않고 화면 읽기 프로그램에만 전합니다.
        className={styles.srOnly}
      >
        {sessionHint ??
          (running
            ? '중단 버튼으로 멈출 수 있어요'
            : locked
              ? '연결하면 입력창이 열려요'
              : attachments.length > 0
                ? attachmentHint
                : fileHint
                  ? '파일이 필요하면 원하는 형식을 말해 주세요'
                  : `Enter 전송 · Shift+Enter 줄바꿈 · ${providerLabel(provider)}`)}
      </p>
    </div>
  );
}
