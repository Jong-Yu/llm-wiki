import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type {
  TemplateSession,
  TemplateSummary,
} from '@renderer/domains/templates';
import {
  templateFileType,
  TemplateFormatGraphic,
  useTemplateThumbnailQuery,
} from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { cn } from '@renderer/shared/lib/cn';
import {
  Button,
  Input,
  Skeleton,
  ToggleGroup,
  ToggleGroupItem,
} from '@renderer/shared/ui/kit';
import { ANSWER_TEMPLATES } from '../model/answerTemplates';

const ALL = '__all__';
const BUILTIN = '__builtin__';
type Choice = {
  id: string;
  name: string;
  detail: string;
  category: string;
  template?: TemplateSummary;
};

type TemplatePickerProps = {
  session: TemplateSession;
  templates: readonly TemplateSummary[];
  /** 지금 고른 템플릿 id(`tpl-…`, 기본 형식 id, 기본 답변은 빈 값)입니다. */
  value: string;
  notice?: string;
  onChoose: (id: string) => void;
  onClose: () => void;
};

const FRAME =
  'aspect-[4/3] w-20 shrink-0 overflow-hidden rounded-md border bg-card';
type TypeThumbProps = { type: string };
/** 목록과 같은 형식별 아이콘을 표시합니다. */
function TypeThumb({ type }: TypeThumbProps): JSX.Element {
  return (
    <span className={FRAME}>
      <TemplateFormatGraphic format={type} />
    </span>
  );
}
/** 등록한 양식의 첫 장 작은 그림입니다. 그림이 없거나 읽지 못하면 파일 형식만 보입니다. */
function RegisteredThumb({
  session,
  template,
}: {
  session: TemplateSession;
  template: TemplateSummary;
}): JSX.Element {
  const image = useTemplateThumbnailQuery(session, template, templatesGateway);
  if (template.thumbnail && image.isPending)
    return <Skeleton className={FRAME} />;
  if (image.data)
    return (
      <span className={FRAME}>
        <img
          src={image.data}
          alt=""
          className="block h-full w-full object-cover object-top"
        />
      </span>
    );
  return <TypeThumb type={templateFileType(template.filename)} />;
}
/** 받침에 따라 ‘으로/로’를 고릅니다(ㄹ 받침은 ‘로’). 한글이 아니면 ‘(으)로’입니다. */
function withRo(name: string): string {
  const code = name.charCodeAt(name.length - 1) - 0xac00;
  if (code < 0 || code > 11171) return `‘${name}’(으)로`;
  const last = code % 28;
  return `‘${name}’${last === 0 || last === 8 ? '로' : '으로'}`;
}

/** 시안 CH-06: 채팅에서 템플릿을 옆 칸에서 찾아 고른 뒤 아래 단추로 확정합니다. */
export function TemplatePicker({
  session,
  templates,
  value,
  notice,
  onChoose,
  onClose,
}: TemplatePickerProps): JSX.Element {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState(ALL);
  const [picked, setPicked] = useState(value);
  const search = useRef<HTMLInputElement>(null);
  useEffect((): void => search.current?.focus(), []);
  const choices: Choice[] = [
    ...templates.map((item: TemplateSummary): Choice => ({
      id: `tpl-${item.id}`,
      name: item.name,
      detail: `${templateFileType(item.filename)} · ${item.usageCount}번 쓰임`,
      category: item.category.trim(),
      template: item,
    })),
    ...ANSWER_TEMPLATES.map(
      (item: (typeof ANSWER_TEMPLATES)[number]): Choice => ({
        id: item.id,
        name: item.name,
        detail: item.description,
        category: BUILTIN,
      }),
    ),
  ];
  const categories = [
    ...new Set(
      templates
        .map((item: TemplateSummary): string => item.category.trim())
        .filter(Boolean),
    ),
  ].sort((a: string, b: string): number => a.localeCompare(b, 'ko'));
  const keyword = query.trim().toLocaleLowerCase();
  const shown = choices.filter(
    (item: Choice): boolean =>
      (category === ALL || item.category === category) &&
      (!keyword ||
        item.name.toLocaleLowerCase().includes(keyword) ||
        item.detail.toLocaleLowerCase().includes(keyword)),
  );
  const pickedChoice =
    shown.find((item: Choice): boolean => item.id === picked) ?? shown[0];
  function escape(event: KeyboardEvent<HTMLElement>): void {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  }

  return (
    <aside
      role="dialog"
      aria-label="템플릿 고르기"
      data-chat-template-picker
      onKeyDown={escape}
      className="absolute top-3 right-3 bottom-3 z-30 flex w-96 max-w-[calc(100%-1.5rem)] flex-col rounded-xl border bg-background shadow-lg"
    >
      <div className="flex items-center gap-2 border-b p-4">
        <h2 className="m-0 text-lg font-semibold">템플릿 고르기</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto"
          aria-label="닫기"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4">
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={search}
            type="search"
            aria-label="템플릿 찾기"
            className="h-8 pl-9"
            placeholder="템플릿 찾기"
            value={query}
            onChange={(event: ChangeEvent<HTMLInputElement>): void =>
              setQuery(event.currentTarget.value)
            }
          />
        </div>
        {categories.length > 0 && (
          <ToggleGroup
            type="single"
            variant="outline"
            aria-label="분류 거르기"
            className="flex-wrap"
            value={category}
            onValueChange={(next: string): void => {
              if (next) setCategory(next);
            }}
          >
            <ToggleGroupItem value={ALL}>전체</ToggleGroupItem>
            {categories.map((item: string): JSX.Element => (
              <ToggleGroupItem key={item} value={item}>
                {item}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        )}
        {notice && (
          <p role="status" className="m-0 text-xs text-muted-foreground">
            {notice}
          </p>
        )}
        <div role="radiogroup" aria-label="템플릿" className="grid gap-2">
          {shown.map((item: Choice): JSX.Element => {
            const selected = item === pickedChoice;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={selected}
                className={cn(
                  'focus-ring flex gap-3 rounded-lg border p-2 text-left hover:bg-accent',
                  selected && 'border-primary/50 bg-primary-soft/30',
                )}
                onClick={(): void => setPicked(item.id)}
                onDoubleClick={(): void => onChoose(item.id)}
              >
                {item.template ? (
                  <RegisteredThumb session={session} template={item.template} />
                ) : (
                  <TypeThumb
                    type={
                      ANSWER_TEMPLATES.find(
                        (builtIn: (typeof ANSWER_TEMPLATES)[number]): boolean =>
                          builtIn.id === item.id,
                      )?.suggestedFormat.toUpperCase() ?? '기본'
                    }
                  />
                )}
                <span className="grid min-w-0 content-center gap-0.5">
                  <span className="truncate text-sm font-medium">
                    {item.name}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {item.detail}
                  </span>
                </span>
                {selected && (
                  <ChevronRight
                    aria-hidden="true"
                    className="ml-auto size-4 shrink-0 self-center text-primary"
                  />
                )}
              </button>
            );
          })}
          {shown.length === 0 && (
            <p className="m-0 py-6 text-center text-sm text-muted-foreground">
              찾는 템플릿이 없습니다.
            </p>
          )}
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t p-4">
        <Button
          className="w-full min-w-0 truncate"
          disabled={!pickedChoice}
          onClick={(): void => {
            if (pickedChoice) onChoose(pickedChoice.id);
          }}
        >
          {pickedChoice && pickedChoice.id
            ? `${withRo(pickedChoice.name)} 질문하기`
            : '템플릿 고르기'}
        </Button>
      </div>
    </aside>
  );
}
