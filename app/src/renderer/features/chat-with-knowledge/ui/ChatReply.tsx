import { useMemo, useState } from 'react';
import { Check, ShieldQuestion, X } from 'lucide-react';
import { Button } from '@renderer/shared/ui/kit';
import type { JSX } from 'react';
import type { ChatTurn } from '../model/chatState';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import styles from './KnowledgeChat.module.scss';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { Icon } from '@renderer/shared/ui/Icon';
import type { ExportFormat } from '@contracts/fileExports.contract';
import { splitOutputDirective } from '../model/outputIntent';
import {
  answerFileTitle,
  leadSentence,
  countTables,
} from '../model/fileSummary';
import {
  citationChip,
  citationLineSummary,
  citationText,
  webBasisSummary,
} from '../model/chatCitations';
import { validUses } from '../model/citationUses';
import {
  BookOpen,
  ChevronRight,
  FileText,
  Globe,
  TriangleAlert,
} from 'lucide-react';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import { AssistantMessage } from './AssistantMessage';
import { ChatAnswer } from './ChatAnswer';
import { AnswerActions } from './AnswerActions';
import { AnswerFileCard } from './AnswerFileCard';
import { TemplateAnswerFile } from './TemplateAnswerFile';
import { splitTemplateResult } from '../model/templateSnapshot';
import type { TemplateSnapshot } from '../model/templateSnapshot';
import type { TemplateSession } from '@contracts/templates.contract';
type SupportNoticeProps = {
  support: NonNullable<ChatTurn['support']>;
};
/** AI가 자료에서 답을 찾지 못했다고 밝힌 부분을 답변 바로 아래에 알립니다(D-180). */
function SupportNotice({ support }: SupportNoticeProps): JSX.Element {
  const none = support.level === 'none';
  return (
    <StatusNotice variant="box" tone={none ? 'warning' : 'info'}>
      <p className={styles.supportTitle}>
        {none
          ? '자료에서 이 질문의 답을 찾지 못했어요.'
          : '질문의 일부는 자료에서 확인되지 않았어요.'}
      </p>
      {support.gaps.length > 0 && (
        <ul className={styles.supportGaps}>
          {support.gaps.map((gap: string, index: number): JSX.Element => (
            <li key={index}>{gap}</li>
          ))}
        </ul>
      )}
    </StatusNotice>
  );
}
type WebPermissionProps = {
  disabled: boolean;
  onAllow: () => void;
};
/** 시안 C-16 ‘거부 / 이번만 허락’: 자료로 답하지 못한 질문을 웹을 켜고 한 번 다시 물을지 묻습니다(D-186). */
function WebPermission({ disabled, onAllow }: WebPermissionProps): JSX.Element {
  const [decided, setDecided] = useState<'approved' | 'denied' | null>(null);
  return (
    <div
      role="group"
      aria-label="웹 검색 허락"
      className="flex items-start gap-3 rounded-lg border bg-warning-soft/60 p-3 text-sm"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-warning">
        <ShieldQuestion aria-hidden="true" className="size-4" />
      </span>
      <div className="grid flex-1 gap-1">
        <span className="font-medium">웹에서 더 찾아볼까요?</span>
        <span className="text-muted-foreground">
          질문 문장만 웹 검색에 보내 위키 밖 페이지를 읽고, 웹 근거는 따로
          표시합니다. 거부하면 위키 문서로만 답한 지금 답을 둡니다.
        </span>
      </div>
      {decided ? (
        <span className="text-sm text-muted-foreground">
          {decided === 'approved' ? '허락함' : '거부함'}
        </span>
      ) : (
        <div className="flex shrink-0 gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={(): void => setDecided('denied')}
          >
            <X />
            거부
          </Button>
          <Button
            size="sm"
            disabled={disabled}
            onClick={(): void => {
              setDecided('approved');
              onAllow();
            }}
          >
            <Check />
            이번만 허락
          </Button>
        </div>
      )}
    </div>
  );
}
type ChatReplyProps = {
  turn: ChatTurn;
  citations: KnowledgeValue[];
  noWiki: boolean;
  partialSearch: boolean;
  title: string;
  suggested?: ExportFormat;
  disabled: boolean;
  downloading: boolean;
  onAsk: () => void;
  /** 근거 패널에 연 본문 인용 번호의 순번입니다. */
  selectedUse?: number;
  onEvidence: (index: number, use?: number) => void;
  onDownload: (format: ExportFormat) => void;
  onCopyError: () => void;
  templateSnapshot?: TemplateSnapshot;
  templateSession?: TemplateSession;
  /** 최근 답에만 줍니다. 근거가 부족하고 웹을 쓰지 않은 답에서만 카드가 보입니다(D-186). */
  onAllowWeb?: () => void;
};
/** 저장된 답변 하나에 본문, 실제 근거, 요청한 파일, 가능한 동작만 붙입니다. */
export function ChatReply({
  turn,
  citations,
  noWiki,
  partialSearch,
  title,
  suggested,
  disabled,
  downloading,
  onAsk,
  selectedUse,
  onEvidence,
  onDownload,
  onCopyError,
  templateSnapshot,
  templateSession,
  onAllowWeb,
}: ChatReplyProps): JSX.Element {
  const ordinary = splitOutputDirective(turn.content);
  const plan = templateSnapshot ? splitTemplateResult(turn.content) : null;
  const format = templateSnapshot ? null : ordinary.format;
  const body = plan?.body ?? ordinary.body;
  const recommended = useMemo(
    (): ExportFormat => suggested ?? (countTables(body) > 0 ? 'xlsx' : 'docx'),
    [body, suggested],
  );
  const summary = format ? leadSentence(body) : '';
  // 저장 위치는 저장된 본문 기준이므로 본문을 그대로 보여 줄 때만 인용 번호를 누를 수 있게 합니다.
  const uses =
    !summary && body === turn.content
      ? validUses(turn.content, turn.citation_uses, citations.length)
      : [];
  const webSummary = webBasisSummary(turn.basis);
  const webIncluded = webSummary !== null;
  const showEvidence = !noWiki || webIncluded;
  // 형식 표시 없이 저장된 예전 답변도 원문을 보존한다. 명시적인 확인 한계 문단만 보조 색으로 읽는다.
  const lastParagraph =
    body
      .trimEnd()
      .split(/\n\s*\n/)
      .at(-1) ?? '';
  const endsWithLimitation =
    /(?:문서|위키|자료|근거)[^\n.!?。]{0,160}(?:확인되지 않|확인(?:할 수|하기) (?:없|어렵)|명시되지 않)/u.test(
      lastParagraph,
    );
  const sources = new Set(
    citations
      .map(
        (item: KnowledgeValue): string =>
          citationText(item, 'document') || citationText(item, 'url'),
      )
      .filter(Boolean),
  ).size;
  // 시안 CH-12·13 Sources: 같은 문서의 근거를 한 줄로 묶고, 펼치면 근거마다 눌러 원문을 엽니다.
  const groups = new Map<string, { web: boolean; items: number[] }>();
  citations.forEach((item: KnowledgeValue, index: number): void => {
    const web = citationText(item, 'kind') === 'web';
    const name = citationChip(item).split(' · ')[web ? 1 : 0] || '근거 자료';
    const key = (web ? 'web:' : '') + name;
    const group = groups.get(key) ?? { web, items: [] };
    group.items.push(index);
    groups.set(key, group);
  });
  const evidence = citations.length ? (
    <Collapsible className="grid gap-2">
      <CollapsibleTrigger
        data-chat-sources
        className="group flex w-fit items-center gap-2 rounded-sm text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <BookOpen className="size-4" aria-hidden="true" />
        {webIncluded && groups.size === 1
          ? '웹 자료'
          : `문서 ${groups.size}개`}{' '}
        · 근거 {citations.length}개
        <ChevronRight
          className="size-3.5 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="grid gap-2">
        {[...groups].map(
          ([key, group]: [
            string,
            { web: boolean; items: number[] },
          ]): JSX.Element => {
            const Glyph = group.web ? Globe : FileText;
            const first = group.items[0] ?? 0;
            const lines = citationLineSummary(
              group.items.map(
                (index: number): KnowledgeValue => citations[index],
              ),
            );
            // 시안 CH-13: 문서마다 카드 하나(이름 · ‘3·4·8행 외’ · 근거 수). 누르면 첫 근거부터 오른쪽에 엽니다.
            return (
              <button
                key={key}
                type="button"
                data-slot="citation-card"
                data-chat-evidence-trigger={turn.id + ':' + first}
                aria-label={`근거 ${first + 1} 확인 · ${citationChip(citations[first])} · 근거 ${group.items.length}개`}
                title="인용문과 출처 보기"
                className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-3 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(): void => onEvidence(first)}
              >
                <span
                  className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground"
                  aria-hidden="true"
                >
                  <Glyph className="size-4" />
                </span>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">
                    {key.replace(/^web:/, '')}
                  </span>
                  {lines && (
                    <span className="truncate text-xs text-muted-foreground">
                      {lines}
                    </span>
                  )}
                </span>
                <Badge variant="outline">근거 {group.items.length}</Badge>
              </button>
            );
          },
        )}
      </CollapsibleContent>
    </Collapsible>
  ) : (
    // 시안 CH-14: 제목이 있는 주의 상자입니다.
    <Alert variant="warning">
      <TriangleAlert />
      <AlertTitle>근거 없는 답변입니다</AlertTitle>
      <AlertDescription>
        문서에서 확인한 내용이 아니므로 결정에 쓰기 전에 원문을 확인하세요.
      </AlertDescription>
    </Alert>
  );
  const file = !!format && !!body.trim() && turn.status !== 'failed';
  return (
    <AssistantMessage saved>
      {webSummary && (
        <p className={styles.scopeNote}>
          <Icon name="globe" />
          <span>{webSummary}</span>
        </p>
      )}
      {noWiki && (
        <p className={styles.scopeNote}>
          <Icon name="files" />
          <span>
            {partialSearch
              ? '일부 범위만 검색했으며 관련 위키 근거를 찾지 못했습니다.'
              : '관련 위키 근거 없음'}
          </span>
        </p>
      )}
      <ChatAnswer
        content={summary || body}
        secondaryEnding={(noWiki && !webIncluded) || endsWithLimitation}
        hideCitationNumbers={citations.length}
        citationUses={uses}
        selectedUse={selectedUse}
        citationLabel={(citation: number): string =>
          citations[citation - 1]
            ? (citationChip(citations[citation - 1]).split(' · ')[
                citationText(citations[citation - 1], 'kind') === 'web' ? 1 : 0
              ] ?? `근거 ${citation}`)
            : `근거 ${citation}`
        }
        citationPreview={(
          citation: number,
        ): {
          quote: string;
          place: string;
        } => {
          const item = citations[citation - 1];
          const chip = item ? citationChip(item) : '';
          return {
            quote: item ? citationText(item, 'quote') : '',
            // 웹 자료는 줄 위치가 없으므로 ‘근거에서 열기’로 둡니다.
            place:
              item &&
              citationText(item, 'kind') !== 'web' &&
              chip.includes(' · ')
                ? chip.split(' · ').slice(1).join(' · ')
                : '',
          };
        }}
        triggerPrefix={turn.id}
        onCitation={(use: number): void =>
          onEvidence(uses[use].citation - 1, use)
        }
      />
      {turn.support && turn.support.level !== 'full' && (
        <SupportNotice support={turn.support} />
      )}
      {onAllowWeb &&
        !webIncluded &&
        turn.status !== 'failed' &&
        // Claude는 근거 충분 정도를 밝히고(D-180), 밝히지 않는 도구는 끝 문단의 ‘확인되지 않음’으로 판단합니다.
        (noWiki ||
          (turn.support
            ? turn.support.level !== 'full'
            : endsWithLimitation)) && (
          <WebPermission disabled={disabled} onAllow={onAllowWeb} />
        )}
      {turn.status === 'failed' && (
        <StatusNotice variant="box" tone="warning">
          이 답변은 실패 상태로 저장되었어요.
        </StatusNotice>
      )}
      {!noWiki && partialSearch && (
        <p className={styles.scopeNote}>
          <Icon name="info" />
          <span>검색 범위 일부만 확인했어요.</span>
        </p>
      )}
      {showEvidence && !file && evidence}
      {file && (
        <AnswerFileCard
          format={format}
          body={body}
          title={answerFileTitle(body, title)}
          sources={sources}
          preview={Boolean(summary)}
          recommended={recommended}
          downloading={downloading}
          onDownload={onDownload}
        />
      )}
      {templateSnapshot &&
        templateSession &&
        plan?.hasPlan &&
        turn.status !== 'failed' && (
          <TemplateAnswerFile
            session={templateSession}
            snapshot={templateSnapshot}
            content={turn.content}
            conversation={title}
          />
        )}
      {(showEvidence || file) && !templateSnapshot && (
        <AnswerActions
          body={body}
          canAsk={!disabled}
          onAsk={onAsk}
          onCopyError={onCopyError}
        />
      )}
      {showEvidence && file && evidence}
      {templateSnapshot && (
        <details className={styles.templateRequest}>
          <summary>이 요청에 적용한 템플릿·지침</summary>
          <p>
            {templateSnapshot.template.name} ·{' '}
            {templateSnapshot.template.filename}
          </p>
          <p className={styles.templateInstructions}>
            {templateSnapshot.template.instructions ||
              '등록한 지침이 없습니다.'}
          </p>
          <KitButton
            variant="outline"
            size="sm"
            type="button"

            disabled={disabled}
            onClick={onAsk}
          >
            다시 묻기
          </KitButton>
        </details>
      )}
    </AssistantMessage>
  );
}
