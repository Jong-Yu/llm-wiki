import { useState } from 'react';
import type { JSX, ReactNode } from 'react';
import { FileText } from 'lucide-react';
import type {
  TemplateMetadata,
  TemplateDetail,
  TemplateSession,
} from '@contracts/templates.contract';
import {
  templateFileType,
  TemplateFormatGraphic,
  useTemplateThumbnailQuery,
} from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { cn } from '@renderer/shared/lib/cn';
import { Button, Skeleton } from '@renderer/shared/ui/kit';
import { PLACEHOLDER, templateTag } from '../model/templateBlanks';
import type { TemplateTag } from '../model/templateBlanks';

/** 양식에서 읽은 원문 순서를 지키며 실제 자리표시만 강조합니다. */
function highlightFields(text: string): ReactNode {
  const parts: ReactNode[] = [];
  let position = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    if (!(match[1] ?? match[2]).trim()) continue;
    parts.push(text.slice(position, match.index));
    parts.push(
      <mark
        key={match.index}
        className="rounded-sm bg-primary/15 px-1 font-medium text-primary"
      >
        {match[0]}
      </mark>,
    );
    position = match.index + match[0].length;
  }
  parts.push(text.slice(position));
  return parts;
}

/** 조건과 반복 표는 내부 표기 대신 채워질 모양과 뜻을 보여 줍니다. */
function TagPreview({ tag }: { tag: TemplateTag }): JSX.Element {
  if (tag.kind === 'choice')
    return (
      <p className="my-3 text-muted-foreground">
        ‘{tag.name}’ 조건이 ‘예’일 때만 들어가는 내용이 있습니다.
      </p>
    );
  return (
    <figure className="mx-0 my-4 grid gap-2" data-slot="template-table">
      <figcaption className="text-xs text-muted-foreground">
        반복 표 · {tag.name} · 찾은 항목 수만큼 행이 늘어납니다
      </figcaption>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {tag.columns.map((column: string): JSX.Element => (
                <th
                  key={column}
                  scope="col"
                  className="border bg-muted px-3 py-2 text-left font-medium"
                >
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              {tag.columns.map((column: string): JSX.Element => (
                <td key={column} className="border px-3 py-2">
                  <span aria-hidden="true">…</span>
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
    </figure>
  );
}

type TemplateThumbProps = {
  session: TemplateSession;
  template: Pick<
    TemplateMetadata,
    'id' | 'revision' | 'thumbnail' | 'filename'
  >;
  /** 상세 화면의 큰 미리보기입니다. */
  large?: boolean;
  highlightBlanks?: boolean;
  fields?: TemplateDetail['generation']['fields'];
};

/** 첫 장 그림을 우선하고, 상세에는 해당 판본에서 실제로 읽은 칸만 대체 표시합니다. */
export function TemplateThumb({
  session,
  template,
  large = false,
  highlightBlanks = false,
  fields,
}: TemplateThumbProps): JSX.Element {
  const [original, setOriginal] = useState(false);
  const image = useTemplateThumbnailQuery(session, template, templatesGateway);
  const frame = cn(
    'overflow-hidden rounded-md border border-border bg-card',
    large ? 'w-full' : 'aspect-[4/3]',
  );
  const annotated = !!(large && highlightBlanks && fields?.length);
  const viewControl =
    annotated && image.data ? (
      <Button
        className="justify-self-end"
        variant="ghost"
        size="sm"
        onClick={(): void => setOriginal(!original)}
      >
        {original ? '빈칸 보기' : '첫 장 그림 보기'}
      </Button>
    ) : null;
  if (template.thumbnail !== null && image.isPending && !annotated)
    return <Skeleton className={cn(frame, large && 'aspect-[4/3]')} />;
  if (image.data && (!annotated || original))
    return (
      <>
        {viewControl}
        <div className={frame}>
          <img
            src={image.data}
            alt={large ? '양식 첫 장' : ''}
            className={cn(
              'block w-full',
              large ? 'h-auto' : 'h-full object-cover object-top',
            )}
          />
        </div>
      </>
    );
  if (!large)
    return (
      <div className={frame} title="첫 장 이미지가 없어 파일 형식을 표시합니다">
        <TemplateFormatGraphic format={templateFileType(template.filename)} />
      </div>
    );
  if (fields?.length)
    return (
      <>
        {viewControl}
        <div
          className={cn(
            frame,
            'min-h-64 max-h-[54vh] overflow-y-auto p-6 text-sm sm:p-10',
          )}
          role="region"
          aria-label="양식에서 읽은 내용"
          tabIndex={0}
        >
          <p className="mb-6 text-xs text-muted-foreground">
            양식에서 읽은 내용 · 서식 제외
          </p>
          {fields.map(
            (
              field: TemplateDetail['generation']['fields'][number],
              index: number,
            ): JSX.Element => {
              const tag = templateTag(field);
              if (tag) return <TagPreview key={field.id} tag={tag} />;
              return (
                <p
                  className={cn(
                    'my-3 break-words whitespace-pre-wrap',
                    index === 0 && 'text-lg font-semibold',
                    index > 0 &&
                      /^\d+[.)]\s/u.test(field.text) &&
                      'mt-5 font-semibold',
                  )}
                  key={field.id}
                >
                  {annotated ? highlightFields(field.text) : field.text}
                </p>
              );
            },
          )}
        </div>
      </>
    );
  return (
    <div
      className={cn(
        frame,
        'grid place-content-center justify-items-center gap-1 text-muted-foreground',
        large && 'aspect-[4/3]',
      )}
    >
      <FileText aria-hidden="true" className={large ? 'size-8' : 'size-6'} />
      <span className="text-xs font-medium">
        {templateFileType(template.filename)}
      </span>
      {large && (
        <span className="text-xs">
          {template.thumbnail === null
            ? '첫 장 그림이 없습니다'
            : '첫 장 그림을 불러오지 못했습니다'}
        </span>
      )}
    </div>
  );
}
