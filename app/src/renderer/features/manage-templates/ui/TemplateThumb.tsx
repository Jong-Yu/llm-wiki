import type { JSX } from 'react';
import { FileText } from 'lucide-react';
import type {
  TemplateMetadata,
  TemplateSession,
} from '@contracts/templates.contract';
import {
  templateFileType,
  useTemplateThumbnailQuery,
} from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { cn } from '@renderer/shared/lib/cn';
import { Skeleton } from '@renderer/shared/ui/kit';

type TemplateThumbProps = {
  session: TemplateSession;
  template: Pick<
    TemplateMetadata,
    'id' | 'revision' | 'thumbnail' | 'filename'
  >;
  /** 상세 화면의 큰 미리보기입니다. */
  large?: boolean;
};

/** 양식 첫 장 그림. 그림이 없거나 읽지 못하면 파일 형식만 보입니다. */
export function TemplateThumb({
  session,
  template,
  large = false,
}: TemplateThumbProps): JSX.Element {
  const image = useTemplateThumbnailQuery(session, template, templatesGateway);
  const frame = cn(
    'overflow-hidden rounded-md border border-border bg-card',
    large ? 'w-full' : 'aspect-[4/3]',
  );
  if (template.thumbnail !== null && image.isPending)
    return <Skeleton className={cn(frame, large && 'aspect-[4/3]')} />;
  if (image.data)
    return (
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
