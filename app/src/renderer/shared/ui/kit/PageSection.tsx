import type { ComponentProps, JSX, ReactNode } from 'react';
import { cn } from '../../lib/cn';

export type PageSectionProps = Omit<
  ComponentProps<'section'>,
  'title' | 'children'
> & {
  /** 제목 요소의 id입니다. 칸의 접근 이름이 됩니다. */
  titleId: string;
  title: ReactNode;
  description?: ReactNode;
  /** 주소로 고른 칸처럼 눈에 띄게 할 때 왼쪽에 줄을 긋습니다. */
  highlighted?: boolean;
  children: ReactNode;
};

/**
 * 설정·관리 화면의 한 칸입니다. 넓은 화면에서는 왼쪽에 이름과 설명, 오른쪽에 내용을 두고
 * 칸 사이를 가는 선으로 나눕니다.
 */
export function PageSection({
  titleId,
  title,
  description,
  highlighted = false,
  className,
  children,
  ...props
}: PageSectionProps): JSX.Element {
  return (
    <section
      aria-labelledby={titleId}
      className={cn(
        'relative grid scroll-mt-4 gap-4 border-b border-border py-6 first:pt-0 last:border-b-0 md:grid-cols-[220px_minmax(0,1fr)] md:gap-8',
        highlighted &&
          'before:absolute before:inset-y-4 before:-left-4 before:w-1 before:rounded-full before:bg-primary',
        className,
      )}
      {...props}
    >
      <div className="grid content-start gap-1">
        <h2 id={titleId} className="m-0 text-base font-semibold">
          {title}
        </h2>
        {description ? (
          <p className="m-0 text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      <div className="grid min-w-0 content-start gap-3">{children}</div>
    </section>
  );
}
