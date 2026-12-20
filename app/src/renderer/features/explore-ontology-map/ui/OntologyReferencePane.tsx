import { useEffect, useRef } from 'react';
import type { JSX, MouseEvent } from 'react';
import { cn } from '@renderer/shared/lib/cn';
import type { CorrectionBasis } from '../model/ontologyMap.types';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import styles from './OntologyMapWorkspace.module.scss';

type OntologyReferencePaneProps = {
  basis: CorrectionBasis;
  fullSource?: boolean;
  /** 정정 화면에서 고른 근거 줄 범위입니다(없으면 저장된 근거). */
  range?: [number, number] | null;
  /** 원문 줄을 누르면 근거 범위를 고릅니다. extend는 Shift를 누른 채 누른 경우입니다. */
  onPickLine?: (line: number, extend: boolean) => void;
  /** 원문 위 제목(예: ‘문서 · 본문’)입니다. */
  sourceTitle?: string;
};

type SourceLine = { number: number; text: string };

/** 원문 줄 번호(머리 정보 포함)를 그대로 두고, 앞의 머리 정보(--- … ---)만 빼고 보입니다. */
function sourceLines(body: string): SourceLine[] {
  const lines = body.split(/\r?\n/);
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const end = lines.findIndex(
      (line: string, index: number): boolean =>
        index > 0 && line.trim() === '---',
    );
    if (end > 0) start = end + 1;
  }
  return lines
    .map((text: string, index: number): SourceLine => ({
      number: index + 1,
      text,
    }))
    .slice(start);
}

/** 근거의 시작·끝 줄(1부터)을 읽습니다. 없으면 강조하지 않습니다. */
export function evidenceRange(basis: CorrectionBasis): [number, number] | null {
  const evidence = basis.assertion.value.evidence;
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence))
    return null;
  const start = evidence.start_line;
  const end = evidence.end_line ?? start;
  return typeof start === 'number' && typeof end === 'number'
    ? [start, end]
    : null;
}

/** 판단 입력 옆에 고정 판본의 근거를 두고 전체 원문과 조건도 같은 위치에서 확인합니다. */
export function OntologyReferencePane({
  basis,
  fullSource = false,
  range: chosen,
  onPickLine,
  sourceTitle,
}: OntologyReferencePaneProps): JSX.Element {
  const range = chosen === undefined ? evidenceRange(basis) : chosen;
  const lines = sourceLines(basis.body);
  const listRef = useRef<HTMLOListElement>(null);
  // 근거 줄이 보이도록 원문 칸 안에서만 스크롤합니다.
  useEffect((): void => {
    const list = listRef.current;
    const first = list?.querySelector<HTMLElement>('[data-evidence]');
    if (list && first)
      list.scrollTop = Math.max(0, first.offsetTop - list.clientHeight / 3);
  }, [basis]);
  return (
    <section
      className={styles.referencePane}
      aria-label={fullSource ? '정정 기준 원문' : '검토할 근거'}
      data-ontology-reference
    >
      {fullSource ? (
        <>
          <h2>{sourceTitle ?? '정정 기준 원문'}</h2>
          {onPickLine && (
            <p className="-mt-2 mb-2 text-sm text-muted-foreground">
              줄을 누르면 한 줄을, Shift를 누른 채 누르면 범위를 고릅니다.
              {lines[0] && lines[0].number > 1 && (
                <span className="block text-xs">
                  원문 전체 기준 줄 번호입니다. 머리 정보 {lines[0].number - 1}
                  줄은 접었습니다.
                </span>
              )}
            </p>
          )}
          {/* 시안 OD-03: 줄 번호가 붙은 원문에서 근거 줄을 강조합니다. */}
          <ol
            ref={listRef}
            className={cn(
              'relative m-0 max-h-[60vh] list-none overflow-auto rounded-lg border bg-card p-2',
              onPickLine ? 'text-md leading-8' : 'text-sm leading-7',
            )}
            tabIndex={0}
            aria-label="정정 기준 원문 본문"
          >
            {lines.map((line: SourceLine): JSX.Element => {
              const marked =
                range !== null &&
                line.number >= range[0] &&
                line.number <= range[1];
              return (
                <li
                  key={line.number}
                  data-evidence={marked || undefined}
                  className={cn(
                    'grid grid-cols-[2.5rem_minmax(0,1fr)] rounded-sm px-1',
                    marked && 'bg-primary-soft/60 text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'select-none pr-2 text-right font-mono text-muted-foreground',
                      onPickLine ? 'text-sm leading-8' : 'text-xs leading-7',
                      marked && 'text-primary',
                    )}
                  >
                    {line.number}
                  </span>
                  {onPickLine ? (
                    <button
                      type="button"
                      data-slot="evidence-line"
                      aria-pressed={marked}
                      aria-label={`${line.number}행 ${line.text}`}
                      className="whitespace-pre-wrap break-words rounded-sm bg-transparent p-0 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(event: MouseEvent<HTMLButtonElement>): void =>
                        onPickLine(line.number, event.shiftKey)
                      }
                    >
                      {line.text || '\u00a0'}
                    </button>
                  ) : (
                    <span className="whitespace-pre-wrap break-words">
                      {line.text || '\u00a0'}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </>
      ) : (
        <OntologyAssertionDetails
          assertion={basis.assertion}
          section="evidence"
          headingLevel={2}
        />
      )}
      {/* 시안 OD-03: 정정 화면은 원문 줄 목록만 둡니다. */}
      {!fullSource && (
        <details className={styles.referenceDisclosure}>
          <summary>조건과 적용 범위</summary>
          <OntologyAssertionDetails
            assertion={basis.assertion}
            section="context"
          />
        </details>
      )}
      {!fullSource && (
        <details className={styles.referenceDisclosure}>
          <summary>검토 기준 원문 전체</summary>
          <pre
            className={styles.referenceText}
            role="region"
            tabIndex={0}
            aria-label="검토 기준 원문 본문"
          >
            {basis.body}
          </pre>
        </details>
      )}
    </section>
  );
}
