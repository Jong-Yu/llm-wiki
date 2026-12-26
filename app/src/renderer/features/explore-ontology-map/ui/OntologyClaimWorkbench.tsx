import { useEffect, useEffectEvent, useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { documentDisplayName } from '@renderer/domains/documents';
import { sameScope } from '../api/ontologyMap.api';
import { valueObject } from '../model/buildOntologyGraph';
import type { CorrectionBasis } from '../model/ontologyMap.types';
import { useClaimBasis } from '../model/useClaimBasis';
import { OntologyClaimJudgment } from './OntologyClaimJudgment';

export type OntologyClaimWorkbenchProps = {
  document: string;
  claimId: string;
  onDecided: () => void;
  onMissing?: () => void;
  onSavingChange?: (saving: boolean) => void;
  /** 판단하지 않고 다음 항목으로 넘깁니다. */
  onSkip?: () => void;
  /** 같은 목록에 남은 관계 판단 수 */
  remaining?: number;
  displayNumber?: string;
};
type LineRange = { start: number; end: number };

/** 저장된 근거의 시작·끝 줄을, 없으면 인용문이 처음 나오는 줄을 찾습니다. */
function evidenceRange(basis: CorrectionBasis, lines: string[]): LineRange {
  const claim = basis.assertion.claim;
  const evidence = valueObject(
    claim?.reviewed_value.evidence ?? claim?.value.evidence,
  );
  const start = evidence?.start_line;
  const end = evidence?.end_line;
  if (
    typeof start === 'number' &&
    Number.isInteger(start) &&
    start >= 1 &&
    start <= lines.length
  )
    return {
      start,
      end:
        typeof end === 'number' && end >= start
          ? Math.min(end, lines.length)
          : start,
    };
  const quote =
    typeof evidence?.quote === 'string' ? evidence.quote.trim() : '';
  const first = quote.split('\n')[0]?.trim() ?? '';
  const index = first
    ? lines.findIndex((line: string): boolean => line.includes(first))
    : -1;
  return index < 0
    ? { start: 0, end: 0 }
    : { start: index + 1, end: index + 1 + quote.split('\n').length - 1 };
}

/** 맨 앞의 `---`로 둘러싼 문서 정보(앞머리)가 끝나는 줄 번호를 찾고, 없으면 0입니다. */
function frontMatterEnd(lines: string[]): number {
  if (lines[0]?.trim() !== '---') return 0;
  const closing = lines.findIndex(
    (line: string, index: number): boolean =>
      index > 0 && line.trim() === '---',
  );
  return closing < 0 ? 0 : closing + 1;
}

/** 상태 한 줄(불러오는 중 · 없음 · 실패)을 판단 칸 자리에 보입니다. */
function WorkbenchState({
  alert,
  children,
}: {
  alert?: boolean;
  children: string;
}): JSX.Element {
  return (
    <p
      role={alert ? 'alert' : 'status'}
      className={
        alert ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'
      }
    >
      {children}
    </p>
  );
}

/**
 * 할 일 오른쪽 판단 칸(시안 TD-01) — 출처 · 남은 판단, 관계 제목, 근거 줄과 앞뒤 한 줄, 고르기 폼.
 * 원문 전체는 ‘문서 열기’로 봅니다.
 */
export function OntologyClaimWorkbench({
  document,
  claimId,
  onDecided,
  onMissing,
  onSavingChange,
  onSkip,
  remaining,
  displayNumber,
}: OntologyClaimWorkbenchProps): JSX.Element {
  const state = useClaimBasis(document, claimId);
  const [draft, setDraft] = useState<CorrectionBasis | null>(null);
  const [scopeLost, setScopeLost] = useState(false);
  // 처리된 항목은 저장 완료 안내를 띄우지 않고 목록만 갱신합니다.
  const refreshMissing = useEffectEvent((): void => onMissing?.());
  useEffect((): void => {
    if (state.phase === 'missing') refreshMissing();
  }, [state.phase]);

  if (state.phase === 'missing')
    return (
      <WorkbenchState>
        이미 처리되었거나 현재 목록에 없는 항목입니다. 목록을 새로고침해 주세요.
      </WorkbenchState>
    );
  if (state.phase === 'error' && (!draft || state.invalidatesScope))
    return <WorkbenchState alert>{state.message}</WorkbenchState>;
  const latest = state.phase === 'ready' ? state.basis : null;
  if (scopeLost || (draft && latest && !sameScope(draft.scope, latest.scope)))
    return (
      <WorkbenchState alert>
        연결 또는 작업 공간이 변경되었습니다. 목록을 새로고침해 주세요.
      </WorkbenchState>
    );

  const basis = draft ?? latest;
  if (!basis) return <WorkbenchState>원문을 불러오고 있습니다…</WorkbenchState>;
  const changed =
    latest !== null &&
    (basis.assertion.knowledge.stateRevision !==
      latest.assertion.knowledge.stateRevision ||
      basis.assertion.knowledge.sourceRevision !==
        latest.assertion.knowledge.sourceRevision);
  const lines = basis.body.split('\n');
  const range = evidenceRange(basis, lines);
  const hasQuote = !!valueObject(
    basis.assertion.claim?.reviewed_value.evidence ??
      basis.assertion.claim?.value.evidence,
  );
  // 문서 정보(앞머리)는 근거 앞뒤 줄로 보이지 않게 건너뜁니다.
  const infoEnd = frontMatterEnd(lines);
  const before =
    range.start > infoEnd + 1 ? (lines[range.start - 2] ?? null) : null;
  const after = range.end > 0 ? (lines[range.end] ?? null) : null;
  const evidence =
    range.start > 0 ? lines.slice(range.start - 1, range.end) : [];
  const location =
    range.start === 0
      ? null
      : range.end > range.start
        ? `${range.start}–${range.end}행`
        : `${range.start}행`;
  return (
    <OntologyClaimJudgment
      key={JSON.stringify([
        basis.assertion.knowledge.stateRevision,
        basis.assertion.knowledge.sourceRevision,
      ])}
      basis={basis}
      onChoose={(): void => setDraft(basis)}
      checking={!latest}
      readError={state.phase === 'error' ? state.message : null}
      changed={changed}
      onRestart={(): void => setDraft(null)}
      displayNumber={displayNumber}
      remaining={remaining}
      onDecided={onDecided}
      onSavingChange={onSavingChange}
      onSkip={onSkip}
      onInvalidate={(): void => setScopeLost(true)}
      source={
        <div
          role="region"
          aria-label="원문"
          className="grid gap-1 rounded-lg bg-muted/50 p-3 text-sm leading-6"
        >
          <span className="text-xs text-muted-foreground">
            {documentDisplayName(document)}
            {location ? ` · ${location}` : ''}{' '}
            <Link
              to={`/document?path=${encodeURIComponent(document)}`}
              className="text-primary hover:underline"
            >
              문서 열기
            </Link>
          </span>
          {before !== null && before.trim() !== '' && (
            <p className="text-muted-foreground">{before}</p>
          )}
          {evidence.length > 0 ? (
            <p
              data-evidence=""
              className="-mx-1 whitespace-pre-wrap rounded-sm bg-warning-soft px-1"
            >
              {evidence.join('\n')}
            </p>
          ) : (
            <p className="text-muted-foreground">
              {hasQuote
                ? '근거 줄을 원문에서 찾지 못했습니다. 문서를 열어 확인해 주세요.'
                : '이 관계를 뒷받침하는 원문 구절이 없습니다.'}
            </p>
          )}
          {after !== null && after.trim() !== '' && (
            <p className="text-muted-foreground">{after}</p>
          )}
        </div>
      }
    />
  );
}
