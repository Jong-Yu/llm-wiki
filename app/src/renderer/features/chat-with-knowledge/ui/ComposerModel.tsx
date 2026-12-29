import type { JSX } from 'react';
import { ChevronDown } from 'lucide-react';
import type { AiEffort, AiProvider } from '@contracts/runtime.contract';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';

type ComposerModelProps = {
  /** 지금 답하는 AI입니다. 아직 모르면 null입니다. */
  provider: AiProvider | null;
  /** 지금 AI의 연결 상태 말(예: 연결됨)입니다. */
  status: string;
  /** 고른 생각 깊이입니다. 고르지 않았으면 도구 기본값을 보입니다. */
  effort: AiEffort;
  onProvider: (value: AiProvider) => void;
  onEffort: (value: AiEffort) => void;
  disabled: boolean;
  locked: boolean;
};
type ProviderOption = { value: AiProvider; label: string };
const PROVIDERS: ProviderOption[] = [
  { value: 'codex', label: 'Codex' },
  { value: 'claude', label: 'Claude Code' },
];
type EffortOption = { value: AiEffort; label: string; hint?: string };
const EFFORTS: EffortOption[] = [
  { value: 'low', label: '빠르게' },
  { value: 'medium', label: '보통' },
  { value: 'high', label: '깊게', hint: '토큰 더 씀' },
];
/** 답할 AI의 이름입니다. 아직 모르면 ‘AI’입니다. */
export function providerLabel(provider: AiProvider | null): string {
  return (
    PROVIDERS.find((item: ProviderOption): boolean => item.value === provider)
      ?.label ?? 'AI'
  );
}
/** 시안 CH-09: 입력칸 도구 줄의 ‘● Codex ⌄’에서 답할 AI와 생각 깊이를 고릅니다(D-186). */
export function ComposerModel({
  provider,
  status,
  effort,
  onProvider,
  onEffort,
  disabled,
  locked,
}: ComposerModelProps): JSX.Element {
  const providerName = providerLabel(provider);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 gap-1 px-2 text-muted-foreground"
          aria-label={`답할 AI 고르기 · ${providerName}`}
          disabled={disabled}
        >
          <span
            aria-hidden="true"
            className={`size-2 rounded-full ${locked ? 'bg-muted-foreground' : 'bg-success'}`}
          />
          {providerName}
          <ChevronDown className="!size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuLabel>답할 AI</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={provider ?? ''}
          onValueChange={(value: string): void => {
            if (value === 'codex' || value === 'claude') onProvider(value);
          }}
        >
          {PROVIDERS.map((option: ProviderOption): JSX.Element => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
              <DropdownMenuShortcut>
                {option.value === provider ? status : '미확인'}
              </DropdownMenuShortcut>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>생각 깊이</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={effort}
          onValueChange={(value: string): void => {
            if (value === 'low' || value === 'medium' || value === 'high')
              onEffort(value);
          }}
        >
          {EFFORTS.map((option: EffortOption): JSX.Element => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
              {option.hint && (
                <DropdownMenuShortcut>{option.hint}</DropdownMenuShortcut>
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
