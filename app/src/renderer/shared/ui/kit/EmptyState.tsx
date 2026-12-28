import type { ElementType, JSX, ReactNode } from 'react';
import { InfoIcon, SearchXIcon } from 'lucide-react';
import { Button } from './Button';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from './Empty';

export type EmptyStateProps = {
  title: string;
  description?: ReactNode;
  icon?: ElementType;
  /** 아래 행동 단추 */
  children?: ReactNode;
  className?: string;
};

/** 비어 있음 */
export function EmptyState({
  icon: Icon = InfoIcon,
  title,
  description,
  children,
  className,
}: EmptyStateProps): JSX.Element {
  return (
    <Empty data-slot="empty-state" className={className}>
      <EmptyMedia>
        <Icon />
      </EmptyMedia>
      <EmptyHeader>
        <EmptyTitle>{title}</EmptyTitle>
        {description ? (
          <EmptyDescription>{description}</EmptyDescription>
        ) : null}
      </EmptyHeader>
      {children ? <EmptyContent>{children}</EmptyContent> : null}
    </Empty>
  );
}

export type NoResultsProps = {
  query?: string;
  onClear?: () => void;
  clearLabel?: string;
};

/** 검색·필터 결과 없음 */
export function NoResults({
  query,
  onClear,
  clearLabel = '검색어 지우기',
}: NoResultsProps): JSX.Element {
  return (
    <EmptyState
      icon={SearchXIcon}
      title={
        query
          ? `‘${query}’와 맞는 결과가 없습니다`
          : '조건에 맞는 항목이 없습니다'
      }
      description="다른 낱말로 찾거나 조건을 바꿔 보세요."
    >
      {onClear ? (
        <Button variant="outline" onClick={onClear}>
          {clearLabel}
        </Button>
      ) : null}
    </EmptyState>
  );
}
