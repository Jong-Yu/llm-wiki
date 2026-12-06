import type { ElementType, JSX, ReactNode } from 'react';
import { FileQuestionMarkIcon, InfoIcon, SearchXIcon } from 'lucide-react';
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

export type InvalidAddressProps = {
  /** 찾지 못한 대상의 이름(예: 문서, 템플릿) */
  what: string;
  backLabel: string;
  onBack: () => void;
};

/** 잘못된 주소 — 등록 진행·원본·템플릿·분석 작업·없는 주소 공통 */
export function InvalidAddress({
  what,
  backLabel,
  onBack,
}: InvalidAddressProps): JSX.Element {
  return (
    <EmptyState
      icon={FileQuestionMarkIcon}
      title={`${what}을 찾을 수 없습니다`}
      description="주소가 바뀌었거나 삭제되었을 수 있습니다. 목록에서 다시 골라 주세요."
    >
      <Button variant="outline" onClick={onBack}>
        {backLabel}
      </Button>
    </EmptyState>
  );
}
