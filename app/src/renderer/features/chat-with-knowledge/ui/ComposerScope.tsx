import type { JSX } from 'react';
import { BookOpen, ChevronDown } from 'lucide-react';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';
import type { ScopeCatalogue } from '../api/knowledgeChat.api';
import { DOCUMENT_SCOPE_LIMIT } from '../model/chatState';

export type ComposerScopeProps = {
  names: string[];
  selected: boolean;
  candidates: number;
  info?: ScopeCatalogue;
  onOpen: () => void;
  onRemove: (index: number) => void;
  onSelect: () => void;
  onClear: () => void;
  clearDisabled: boolean;
};
/** 답을 찾을 문서를 위키 전체와 이 대화의 문서 중에서 고릅니다. */
export function ComposerScope({
  names,
  selected,
  candidates,
  info,
  onOpen,
  onSelect,
  onClear,
  clearDisabled,
}: ComposerScopeProps): JSX.Element {
  const selectable = candidates > 0 && candidates <= DOCUMENT_SCOPE_LIMIT;
  return (
    <DropdownMenu
      onOpenChange={(open: boolean): void => {
        if (open) onOpen();
      }}
    >
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          type="button"
          disabled={clearDisabled}
          aria-label={`찾을 범위 · ${selected ? '이 대화의 문서' : '위키 전체'}`}
          className="h-8 gap-1 px-2 text-muted-foreground"
        >
          <BookOpen className="!size-3.5" />
          <span className="hidden @md:inline">
            {selected ? `문서 ${names.length}개` : '위키 전체'}
          </span>
          <ChevronDown className="!size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        sideOffset={12}
        align="start"
        className="w-64"
      >
        <DropdownMenuLabel>찾을 범위</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={selected ? 'selected' : 'workspace'}
          onValueChange={(value: string): void => {
            if (value === 'selected') onSelect();
            if (value === 'workspace') onClear();
          }}
        >
          <DropdownMenuRadioItem value="workspace">
            위키 전체
            {info?.count !== undefined && (
              <DropdownMenuShortcut>문서 {info.count}</DropdownMenuShortcut>
            )}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="selected" disabled={!selectable}>
            이 대화의 문서
            <DropdownMenuShortcut>{candidates}개</DropdownMenuShortcut>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {(!selectable || names.length > 0) && (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            {candidates > DOCUMENT_SCOPE_LIMIT
              ? `대화의 문서가 ${DOCUMENT_SCOPE_LIMIT}개를 넘습니다. @로 검색할 문서를 골라 주세요.`
              : candidates === 0
                ? '@로 문서를 고르거나 답변에 문서가 인용되면 선택할 수 있습니다.'
                : '이 대화의 문서로 좁히면 @로 고른 문서에서만 찾습니다.'}
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
