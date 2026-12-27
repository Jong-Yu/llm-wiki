import { useQuery } from '@tanstack/react-query';
import type { QueryFunctionContext } from '@tanstack/react-query';
import { citationPlaces } from '../api/knowledgeChat.api';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import { useId, useMemo, useState } from 'react';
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
  citationLines,
  citationTitle,
  citationKind,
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
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@renderer/shared/ui/kit';
import { AssistantMessage } from './AssistantMessage';
import { ChatAnswer } from './ChatAnswer';
import { AnswerActions } from './AnswerActions';
import { AnswerFileCard } from './AnswerFileCard';
import { TemplateAnswerFile } from './TemplateAnswerFile';
import { TermQuestion } from './TermQuestion';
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
  denied: boolean;
  onAllow: () => void;
  onDeny: () => void;
};
/**
 * 자료로 답하지 못한 질문을 웹을 켜고 한 번 다시 물어도 되는지 승인받습니다(D-186).
 * 내용을 고르는 질문과 달리 누르면 바로 처리합니다.
 */
function WebPermission({
  disabled,
  denied,
  onAllow,
  onDeny,
}: WebPermissionProps): JSX.Element {
  const id = useId();
  if (denied)
    return (
      <div className={styles.answered}>
        <span role="status">웹에서 찾지 않고 지금 답을 둡니다</span>
      </div>
    );
  return (
    <div
      role="group"
      aria-label="웹 검색 승인"
      aria-describedby={id}
      className={styles.approval}
    >
      <div className={styles.approvalText}>
        <div className={styles.approvalTitle}>웹에서 더 찾아볼까요?</div>
        <div id={id} className={styles.approvalDescription}>
          이번 한 번만, 질문 문장만 웹 검색에 보냅니다.
        </div>
      </div>
      <div className={styles.approvalActions}>
        <Button
          size="sm"
          variant="outline"
          className="text-[13px]"
          onClick={onDeny}
        >
          거절
        </Button>
        <Button
          size="sm"
          className="text-[13px]"
          disabled={disabled}
          onClick={onAllow}
        >
          허락
        </Button>
      </div>
    </div>
  );
}
type ChatReplyProps = {
  turn: ChatTurn;
  elapsedMs?: number;
  versions?: string[];
  onVersion: (id: string) => void;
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
  /** 최근 답이고 답을 남길 권한이 있을 때만 두 말이 같은지 묻습니다. */
  asksTerms?: boolean;
};
/** 저장된 답변 하나에 본문, 실제 근거, 요청한 파일, 가능한 동작만 붙입니다. */
export function ChatReply({
  turn,
  elapsedMs,
  versions,
  onVersion,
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
  asksTerms = false,
}: ChatReplyProps): JSX.Element {
  const [expandedSources, setExpandedSources] = useState(false);
  const [webDenied, setWebDenied] = useState(false);
  const { cache, snapshot } = useReadQueries();
  const positions = useQuery({
    queryKey: cache.key('chat-citation-lines', templateSession, turn.id),
    enabled: expandedSources && !!templateSession && !snapshot.failure,
    retry: false,
    queryFn: ({
      signal,
    }: QueryFunctionContext): ReturnType<typeof citationPlaces> =>
      templateSession
        ? citationPlaces(templateSession, citations, signal)
        : Promise.resolve({}),
  });
  const linked = citations.map(
    (item: KnowledgeValue, index: number): KnowledgeValue => ({
      ...item,
      ...positions.data?.[index],
    }),
  );
  const ordinary = splitOutputDirective(turn.content);
  const plan = templateSnapshot ? splitTemplateResult(turn.content) : null;
  const format = templateSnapshot ? null : ordinary.format;
  const body = plan?.body ?? ordinary.body;
  const recommended = useMemo(
    (): ExportFormat => suggested ?? (countTables(body) > 0 ? 'xlsx' : 'docx'),
    [body, suggested],
  );
  // 짧은 파일 답변은 문단·목록까지 읽을 수 있게 두고 긴 본문만 카드에서 펼칩니다.
  const summary =
    format && (body.length > 650 || body.split('\n', 14).length > 12)
      ? leadSentence(body)
      : '';
  const uses =
    !summary && (body === turn.content || format)
      ? validUses(turn.content, turn.citation_uses, citations.length, body)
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
    const path = citationText(item, web ? 'url' : 'document');
    const key = path
      ? (web ? 'web:' : 'document:') + path
      : 'item:' + String(index);
    const group = groups.get(key) ?? { web, items: [] };
    group.items.push(index);
    groups.set(key, group);
  });
  const evidence = citations.length ? (
    <Collapsible className="grid gap-2" onOpenChange={setExpandedSources}>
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
            const name = citationTitle(linked[first]);
            const lines =
              group.items.length === 1
                ? citationLines(linked[first], '행')
                : citationLineSummary(
                    group.items.map(
                      (index: number): KnowledgeValue => linked[index],
                    ),
                  );
            const description =
              lines ||
              citationText(citations[first], 'quote') ||
              citationKind(citations[first]);
            // 시안 CH-13: 문서마다 카드 하나(이름 · ‘3·4·8행 외’ · 근거 수). 누르면 첫 근거부터 오른쪽에 엽니다.
            return (
              <button
                key={key}
                type="button"
                data-slot="citation-card"
                data-chat-evidence-trigger={turn.id + ':' + first}
                title="인용문과 출처 보기"
                className="flex min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-3 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={(): void => onEvidence(first)}
              >
                <span className="sr-only">{`근거 ${first + 1} 확인 · ${group.web ? '웹 · ' : ''}`}</span>
                <span
                  className="flex size-8 shrink-0 items-center justify-center rounded-md bg-background text-muted-foreground"
                  aria-hidden="true"
                >
                  <Glyph className="size-4" />
                </span>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate font-medium">{name}</span>{' '}
                  <span className="truncate text-xs text-muted-foreground">
                    {description}
                  </span>
                </span>{' '}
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
  // Claude는 근거 충분 정도를 밝히고(D-180), 밝히지 않는 도구는 끝 문단의 ‘확인되지 않음’으로 판단합니다.
  const asksWeb =
    !!onAllowWeb &&
    !webIncluded &&
    turn.status !== 'failed' &&
    (noWiki ||
      (turn.support ? turn.support.level !== 'full' : endsWithLimitation));
  return (
    <AssistantMessage saved>
      {elapsedMs !== undefined && (
        <details className="text-xs text-muted-foreground">
          <summary className="w-fit cursor-pointer rounded-sm hover:text-foreground">
            {citations.length > 0 && `근거 ${citations.length}개 · `}답변까지{' '}
            {elapsedMs < 1000
              ? '1초 미만'
              : Math.round(elapsedMs / 1000).toLocaleString() + '초'}
          </summary>
          <p className="mt-1 mb-0">
            질문이 저장된 후 이 답변이 저장되기까지 걸린 시간입니다.
            {versions ? ' 이전 답변과 재시도 사이의 시간도 포함합니다.' : ''}
          </p>
        </details>
      )}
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
            ? citationTitle(citations[citation - 1])
            : `근거 ${citation}`
        }
        citationPreview={(
          citation: number,
        ): {
          quote: string;
          place: string;
        } => {
          const item = citations[citation - 1];

          return {
            quote: item ? citationText(item, 'quote') : '',
            // 웹 자료는 줄 위치가 없으므로 ‘근거에서 열기’로 둡니다.
            place:
              item && citationText(item, 'kind') !== 'web'
                ? citationLines(item)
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
      {asksWeb && onAllowWeb && (
        <WebPermission
          disabled={disabled}
          denied={webDenied}
          onAllow={onAllowWeb}
          onDeny={(): void => setWebDenied(true)}
        />
      )}
      {/* 한 답변에서 승인 창과 질문 창은 한 번에 하나만 엽니다. */}
      {asksTerms &&
        (!asksWeb || webDenied) &&
        templateSession &&
        !templateSnapshot &&
        turn.status !== 'failed' && (
          <TermQuestion session={templateSession} turn={turn} />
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
      {(showEvidence || file || !!versions || !!templateSnapshot) && (
        <AnswerActions
          body={body || plan?.preview || ''}
          versions={versions}
          currentId={turn.id}
          onVersion={onVersion}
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
        </details>
      )}
    </AssistantMessage>
  );
}
