import { useState, useEffect } from 'react';
import type { JSX } from 'react';
import { Check, Copy, RotateCcw } from 'lucide-react';
import { Button, Hint } from '@renderer/shared/ui/kit';

type AnswerActionsProps = {
  body: string;
  canAsk: boolean;
  onAsk: () => void;
  onCopyError: () => void;
};
/** 시안 CH-12: 답변 아래 행동은 아이콘만 두고 이름은 말풍선 도움말로 보입니다. */
export function AnswerActions({
  body,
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
    </div>
  );
}
