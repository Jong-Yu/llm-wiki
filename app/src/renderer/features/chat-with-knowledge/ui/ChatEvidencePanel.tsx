import type { JSX, Ref } from 'react';
import { documentEvidenceLink } from '@renderer/shared/lib/documentEvidence';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  citationText,
  citationKind,
  citationWebUrl,
  citationRetrievedAt,
  citationFacts,
} from '../model/chatCitations';
import { Icon } from '@renderer/shared/ui/Icon';
import { SectionHeader } from '@renderer/shared/ui/SectionHeader';
import { Link } from 'react-router';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import styles from './KnowledgeChat.module.scss';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { excerptRanges } from '../model/citationUses';
import type { CitationUse } from '../model/citationUses';
import { Button as KitButton } from '@renderer/shared/ui/kit';

type ChatEvidencePanelProps = {
  panelRef: Ref<HTMLElement>;
  returnTo: string;
  citationNumber?: number;
  visible: boolean;
  narrow: boolean;
  title: string;
  searchSummary: string;
  citations: KnowledgeValue[];
  all: boolean;
  total: number;
  loading: boolean;
  /** 답변 본문의 인용 번호로 열었을 때 그 자리의 구절과 서버 대조 결과입니다. */
  use?: CitationUse;
  onClose: () => void;
  onSelect: (index?: number) => void;
};
/** 서버가 찾은 구절만 칠합니다. 화면에서 다시 찾지 못하면 칠하지 않고 원문을 그대로 둡니다. */
function QuoteText({
  quote,
  excerpt,
}: {
  quote: string;
  excerpt: string | null;
}): JSX.Element {
  const ranges = excerpt ? excerptRanges(quote, excerpt) : [];
  if (!ranges.length) return <>{quote}</>;
  const parts: JSX.Element[] = [];
  let position = 0;
  ranges.forEach(
    (range: { start: number; end: number }, index: number): void => {
      parts.push(
        <span key={`t${index}`}>{quote.slice(position, range.start)}</span>,
      );
      parts.push(
        <mark key={`m${index}`}>{quote.slice(range.start, range.end)}</mark>,
      );
      position = range.end;
    },
  );
  parts.push(<span key="tail">{quote.slice(position)}</span>);
  return <>{parts}</>;
}
/** 구절 대조에 실패했거나 구절이 없을 때만 알립니다. 찾은 구절은 칠하기만 합니다. */
function ExcerptNotice({ use }: { use: CitationUse }): JSX.Element | null {
  if (use.match === 'no_quote') return null;
  // 시안 H-1: 찾은 구절은 칠했다고 짧게 알려 줍니다.
  if (use.match === 'verified')
    return (
      <StatusNotice
        variant="box"
        tone="success"
        title="이 문장을 뒷받침하는 구절을 칠했어요."
      />
    );
  return (
    <StatusNotice
      variant="box"
      tone="warning"
      title={
        use.match === 'not_found'
          ? 'AI가 적은 구절을 이 근거에서 찾지 못했어요'
          : 'AI가 이 문장의 근거 구절을 적지 않았어요'
      }
    >
      {use.match === 'not_found' && use.excerpt ? (
        <>
          <p className="m-0">AI가 적은 구절: “{use.excerpt}”</p>
          <p className="m-0">아래 원문과 직접 비교해 보세요.</p>
        </>
      ) : (
        '이 문장이 아래 근거와 맞는지 직접 확인해 주세요.'
      )}
    </StatusNotice>
  );
}
/** 주소에서 선택한 답변의 근거만 읽고 원문으로 이동합니다. */
export function ChatEvidencePanel({
  panelRef,
  returnTo,
  citationNumber,
  visible,
  narrow,
  title,
  searchSummary,
  citations,
  all,
  total,
  loading,
  use,
  onClose,
  onSelect,
}: ChatEvidencePanelProps): JSX.Element {
  return (
    <aside
      ref={panelRef}
      tabIndex={-1}
      hidden={!visible}
      className={styles.evidencePanel}
      aria-label="답변 근거"
      id="chat-evidence"
    >
      <SectionHeader
        className={styles.panelHeader}
        title={title}
        actions={
          <KitButton
            variant="ghost"
            size={narrow ? 'sm' : 'icon-sm'}

            type="button"
            aria-label={narrow ? '대화로 돌아가기' : '답변 근거 닫기'}
            title={narrow ? '대화로 돌아가기' : '답변 근거 닫기'}
            onClick={onClose}
          >
            <Icon name={narrow ? 'arrow-left' : 'x'} />
            {narrow && '대화로'}
          </KitButton>
        }
      />
      {searchSummary && <p className={styles.scopeNote}>{searchSummary}</p>}
      {!loading && citations.length === 0 && (
        <p role="status">
          이 답변의 저장된 근거를 찾을 수 없습니다. 다른 답변의 근거로 대신
          표시하지 않습니다.
        </p>
      )}
      {!all && total > 1 && (
        <KitButton
          variant="ghost"
          size="sm"

          type="button"
          onClick={(): void => onSelect()}
        >
          <Icon name="arrow-left" /> 답변의 모든 근거 {total}개
        </KitButton>
      )}
      {all && citations.length > 1 ? (
        <div className={styles.evidenceList}>
          {citations.map(
            (citation: KnowledgeValue, index: number): JSX.Element => (
              <button
                key={index}
                className={styles.evidenceListItem}
                type="button"
                onClick={(): void => onSelect(index)}
              >
                <span className={styles.citationNumber}>{index + 1}</span>
                <span>
                  <strong>
                    {citationText(citation, 'kind') === 'web'
                      ? citationText(citation, 'title') || '외부 웹 자료'
                      : citationText(citation, 'document')
                        ? documentDisplayName(
                            citationText(citation, 'document'),
                          )
                        : '근거 자료'}
                  </strong>
                  <small>{citationKind(citation)}</small>
                </span>
                <Icon name="chevron-right" />
              </button>
            ),
          )}
        </div>
      ) : (
        citations.map(
          (citation: KnowledgeValue, index: number): JSX.Element => (
            <section key={index} className={styles.evidenceCard}>
              <span className={styles.kind}>{citationKind(citation)}</span>
              <h3>
                {citationText(citation, 'kind') === 'web'
                  ? citationText(citation, 'title') || '외부 웹 자료'
                  : citationText(citation, 'document')
                    ? documentDisplayName(citationText(citation, 'document'))
                    : '근거 자료'}
              </h3>
              {citationText(citation, 'kind') !== 'policy' &&
                citationText(citation, 'kind') !== 'review' &&
                citationText(citation, 'quote') && (
                  <>
                    {!all && use && <ExcerptNotice use={use} />}
                    <blockquote>
                      <QuoteText
                        quote={citationText(citation, 'quote')}
                        excerpt={
                          !all && use?.match === 'verified' ? use.excerpt : null
                        }
                      />
                    </blockquote>
                  </>
                )}
              {(citationText(citation, 'start_line') ||
                citationText(citation, 'end_line')) && (
                <p className={styles.citationLocation}>
                  원문 위치 ·{' '}
                  {citationText(citation, 'start_line') ===
                  citationText(citation, 'end_line')
                    ? `${citationText(citation, 'start_line')}행`
                    : citationText(citation, 'start_line') &&
                        citationText(citation, 'end_line')
                      ? `${citationText(citation, 'start_line')}–${citationText(citation, 'end_line')}행`
                      : citationText(citation, 'start_line')
                        ? `${citationText(citation, 'start_line')}행부터`
                        : `${citationText(citation, 'end_line')}행까지`}
                </p>
              )}
              {citationText(citation, 'document') && (
                <KitButton asChild variant="outline" size="sm">
                  <Link
                    {...documentEvidenceLink(
                      citationText(citation, 'document'),
                      citationText(citation, 'source_revision'),
                      citation,
                      returnTo,
                      citationNumber,
                    )}
                  >
                    현재 문서 열기 <Icon name="external-link" />
                  </Link>
                </KitButton>
              )}
              {citationWebUrl(citation) && (
                <p>
                  <a
                    href={citationWebUrl(citation) ?? undefined}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    외부 출처 열기 <Icon name="external-link" />
                  </a>
                  <br />
                  <small>{citationWebUrl(citation)}</small>
                </p>
              )}
              {citationRetrievedAt(citation) && (
                <p className={styles.citationLocation}>
                  확인 시각 · {citationRetrievedAt(citation)}
                </p>
              )}
              {citationFacts(citation).map(
                (fact: { label: string; text: string }): JSX.Element => (
                  <p className={styles.citationLocation} key={fact.label}>
                    {fact.label} · {fact.text}
                  </p>
                ),
              )}
              {['policy', 'review'].includes(
                citationText(citation, 'kind'),
              ) && (
                <p className={styles.citationLocation}>
                  답변 당시의 판단 기록입니다. 사람의 승인을 의미하지 않습니다.
                </p>
              )}
              {citationText(citation, 'kind') === 'source' &&
                citationText(citation, 'source_id') &&
                citationText(citation, 'source_version') && (
                  <KitButton asChild variant="outline" size="sm">
                    <Link
                      to={`/source?${new URLSearchParams({ sourceId: citationText(citation, 'source_id'), version: citationText(citation, 'source_version') })}`}
                    >
                      인용 당시 원본 열기 <Icon name="external-link" />
                    </Link>
                  </KitButton>
                )}
            </section>
          ),
        )
      )}
    </aside>
  );
}
