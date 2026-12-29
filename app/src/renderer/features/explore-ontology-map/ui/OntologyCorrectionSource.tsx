import { useEffect, useRef } from 'react';
import type { JSX, MouseEvent } from 'react';
import { cn } from '@renderer/shared/lib/cn';
import { frontMatterEnd } from '../model/frontMatter';
import styles from './OntologyMapWorkspace.module.scss';

type OntologyCorrectionSourceProps = {
  /** 머리 정보를 포함한 원문 전체 줄입니다. */
  lines: string[];
  title: string;
  /** 고른 근거 줄 범위입니다. */
  range: [number, number] | null;
  /** 원문 줄을 누르면 근거 범위를 고릅니다. extend는 Shift를 누른 채 누른 경우이며, 없으면 읽기만 합니다. */
  onPickLine?: (line: number, extend: boolean) => void;
};

/** 정정 화면 왼쪽의 원문입니다. 줄 번호는 원문 그대로 두고 앞의 머리 정보만 빼고 근거 줄을 강조합니다(시안 OD-03). */
export function OntologyCorrectionSource({
  lines,
  title,
  range,
  onPickLine,
}: OntologyCorrectionSourceProps): JSX.Element {
  const hidden = frontMatterEnd(lines);
  const listRef = useRef<HTMLOListElement>(null);
  // 근거 줄이 보이도록 원문 칸 안에서만 스크롤합니다.
  useEffect((): void => {
    const list = listRef.current;
    const first = list?.querySelector<HTMLElement>('[data-evidence]');
    if (list && first)
      list.scrollTop = Math.max(0, first.offsetTop - list.clientHeight / 3);
  }, [lines]);
  return (
    <section
      className={styles.referencePane}
      aria-label="정정 기준 원문"
      data-ontology-reference
    >
      <h2>{title}</h2>
      {onPickLine && (
        <p className="-mt-2 mb-2 text-sm text-muted-foreground">
          줄을 누르면 한 줄을, Shift를 누른 채 누르면 범위를 고릅니다.
          {hidden > 0 && hidden < lines.length && (
            <span className="block text-xs">
              원문 전체 기준 줄 번호입니다. 머리 정보 {hidden}줄은 접었습니다.
            </span>
          )}
        </p>
      )}
      <ol
        ref={listRef}
        className={cn(
          'relative m-0 max-h-[60vh] list-none overflow-auto rounded-lg border bg-card p-2',
          onPickLine ? 'text-md leading-8' : 'text-sm leading-7',
        )}
        tabIndex={0}
        aria-label="정정 기준 원문 본문"
      >
        {lines.slice(hidden).map((text: string, index: number): JSX.Element => {
          const number = hidden + index + 1;
          const marked =
            range !== null && number >= range[0] && number <= range[1];
          return (
            <li
              key={number}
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
                {number}
              </span>
              {onPickLine ? (
                <button
                  type="button"
                  data-slot="evidence-line"
                  aria-pressed={marked}
                  aria-label={`${number}행 ${text}`}
                  className="whitespace-pre-wrap break-words rounded-sm bg-transparent p-0 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={(event: MouseEvent<HTMLButtonElement>): void =>
                    onPickLine(number, event.shiftKey)
                  }
                >
                  {text || '\u00a0'}
                </button>
              ) : (
                <span className="whitespace-pre-wrap break-words">
                  {text || '\u00a0'}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
