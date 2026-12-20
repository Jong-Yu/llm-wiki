import { useState, useEffect } from 'react';
import type { JSX } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  RotateCcw,
} from 'lucide-react';
import { Button, Hint } from '@renderer/shared/ui/kit';

type AnswerActionsProps = {
  body: string;
  versions?: string[];
  currentId: string;
  onVersion: (id: string) => void;
  canAsk: boolean;
  onAsk: () => void;
  onCopyError: () => void;
};
/** 시안 CH-12: 답변 아래 행동은 아이콘만 두고 이름은 말풍선 도움말로 보입니다. */
export function AnswerActions({
  body,
  versions,
  currentId,
  onVersion,
  canAsk,
  onAsk,
  onCopyError,
}: AnswerActionsProps): JSX.Element {
  const [copied, setCopied] = useState(false);
  useEffect((): (() => void) | undefined => {
    if (!copied) return;
    const timer = window.setTimeout((): void => setCopied(false), 1600);
    return (): void => window.clearTimeout(timer);
  }, [copied]);
  async function copyAnswer(): Promise<void> {
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
    } catch {
      onCopyError();
    }
  }
  const position = versions?.indexOf(currentId) ?? -1;
  const copyLabel = copied ? '복사됨' : '복사';
  return (
    <div className="-ml-2 flex items-center gap-0.5">
      <Hint label={copyLabel}>
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-foreground"
          aria-label={copyLabel}
          disabled={!body.trim()}
          onClick={(): void => {
            void copyAnswer();
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </Hint>
      <Hint label="다시 묻기">
        <Button
          variant="ghost"
          size="icon-sm"
          className="text-muted-foreground hover:text-foreground"
          aria-label="다시 묻기"
          disabled={!canAsk}
          onClick={(): void => onAsk()}
        >
          <RotateCcw />
        </Button>
      </Hint>
      {versions && position >= 0 && (
        <div
          role="group"
          aria-label="같은 질문의 답변"
          className="ml-1 flex items-center text-xs text-muted-foreground"
        >
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={position === 0}
            aria-label="이전 답변"
            onClick={(): void => onVersion(versions[position - 1])}
          >
            <ChevronLeft />
          </Button>
          <span aria-live="polite">
            {position + 1} / {versions.length}
          </span>
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={position === versions.length - 1}
            aria-label="다음 답변"
            onClick={(): void => onVersion(versions[position + 1])}
          >
            <ChevronRight />
          </Button>
        </div>
      )}
    </div>
  );
}
