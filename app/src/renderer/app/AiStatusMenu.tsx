import type { JSX } from 'react';
import { useNavigate } from 'react-router';
import { BotIcon, SettingsIcon } from 'lucide-react';
import { useAiConnection } from '@renderer/platform/aiConnection';
import { getAiConnectionPresentation } from '@renderer/shared/lib/useAiConnection';
import { cn } from '@renderer/shared/lib/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';

type Tone = ReturnType<typeof getAiConnectionPresentation>['tone'];

const dotClass: Record<Tone, string> = {
  ok: 'bg-success',
  info: 'bg-info',
  warn: 'bg-warning',
  bad: 'bg-destructive',
};

/** 상태 점 옆 설명입니다. 연결 단계 판단은 useAiConnection 한 곳을 따릅니다. */
const detailOf: Record<Tone, string> = {
  ok: '답변을 받을 수 있습니다',
  info: '로그인은 확인했고 실제 호출은 아직 확인하지 않았습니다',
  warn: 'AI 연결 설정을 확인해 주세요',
  bad: 'AI 프로그램이 응답하지 않습니다',
};

/** 상태줄의 AI 단추입니다. 지금 AI 상태를 같은 점·말로 보이고 세션·설정으로 보냅니다. */
export function AiStatusMenu(): JSX.Element {
  const navigate = useNavigate();
  const connection = useAiConnection();
  const provider =
    connection.provider === 'claude'
      ? 'Claude'
      : connection.provider === 'codex'
        ? 'Codex'
        : 'AI';
  const label =
    connection.model && connection.model !== 'default'
      ? `${provider} · ${connection.model}`
      : provider;
  const display = getAiConnectionPresentation(connection.level, label);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-slot="ai-status-trigger"
          className="focus-ring inline-flex h-6 items-center gap-2 rounded-full px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              dotClass[display.tone],
            )}
          />
          {display.word}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="end" className="w-64">
        <DropdownMenuLabel className="flex items-center gap-2">
          <span
            aria-hidden="true"
            className={cn(
              'size-2 shrink-0 rounded-full',
              dotClass[display.tone],
            )}
          />
          {detailOf[display.tone]}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={(): void => void navigate('/sessions')}>
          <BotIcon />
          AI 세션
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(): void => void navigate('/settings?section=ai')}
        >
          <SettingsIcon />
          AI 연결 설정
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
