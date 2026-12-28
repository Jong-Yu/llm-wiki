import type {
  DocumentRelationRow,
  DocumentRelations,
  DocumentRelationStatus,
} from '../api/documentContent.api';
import type { JSX } from 'react';
import {
  TabsContent,
  Button as KitButton,
  EmptyState,
  Badge as KitBadge,
} from '@renderer/shared/ui/kit';
import { Link } from 'react-router';
import { NetworkIcon } from 'lucide-react';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { relationPredicateLabel } from '@renderer/shared/lib/relationPredicateLabels';

/** 관계 탭의 판단 표시입니다. 원문 근거가 있는 관계는 승인 없이 쓰므로 ‘AI 추출’로 표시합니다(D-199). */
export function decisionBadge(row: DocumentRelationRow): {
  label: string;
  variant: 'success' | 'neutral' | 'info' | 'destructive' | 'outline';
} {
  switch (row.decision) {
    case 'accept':
      return { label: '승인', variant: 'success' };
    case 'edit':
      return { label: '수정', variant: 'success' };
    case 'defer':
      return { label: '보류', variant: 'neutral' };
    case 'reject':
      return { label: '반려', variant: 'destructive' };
    default:
      return row.candidate
        ? { label: '판단 대기', variant: 'info' }
        : { label: 'AI 추출', variant: 'outline' };
  }
}

type DocumentRelationsTabProps = {
  relationValue: DocumentRelations | undefined;
  pendingCount: number;
  relationChecked: boolean;
  query: string;
  relationStatus: DocumentRelationStatus;
  refreshRelations: () => void;
};

/** 문서에서 추출한 관계를 찾아보고 최신이 아니면 알립니다. */
export function DocumentRelationsTab({
  relationValue,
  pendingCount,
  relationChecked,
  query,
  relationStatus,
  refreshRelations,
}: DocumentRelationsTabProps): JSX.Element {
  return (
    <TabsContent value="relations" className="mt-0 grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-muted-foreground">
          {relationValue
            ? `개념 ${relationValue.entityCount} · 관계 ${relationValue.rows.length} · 판단 대기 ${pendingCount}`
            : !relationChecked && '관계를 확인하고 있습니다'}
        </span>
        <KitButton size="sm" variant="outline" className="ml-auto" asChild>
          <Link to={`/ontology${query}`}>
            <NetworkIcon />
            지도에서 보기
          </Link>
        </KitButton>
        <KitButton size="sm" variant="outline" asChild>
          <Link to="/review">할 일에서 판단</Link>
        </KitButton>
      </div>
      {relationChecked && relationStatus === 'unknown' ? (
        <StatusNotice tone="warning" title="관계를 불러오지 못했습니다">
          <KitButton size="sm" variant="outline" onClick={refreshRelations}>
            관계 다시 확인
          </KitButton>
        </StatusNotice>
      ) : relationValue && relationValue.rows.length === 0 ? (
        <EmptyState
          icon={NetworkIcon}
          title={
            relationValue.status === 'missing'
              ? '아직 관계를 추출하지 않았습니다'
              : '관계가 없습니다'
          }
          description="‘관계 추출’을 실행하면 본문에서 개념과 관계를 찾습니다."
        />
      ) : (
        <ul aria-label="이 문서의 관계" className="divide-y rounded-lg border">
          {relationValue?.rows.map((row: DocumentRelationRow): JSX.Element => {
            const decision = decisionBadge(row);
            return (
              <li key={row.key} className="flex items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {row.subject} → {relationPredicateLabel(row.predicate)} →{' '}
                  {row.object}
                </span>
                <KitBadge variant={decision.variant}>{decision.label}</KitBadge>
              </li>
            );
          })}
        </ul>
      )}
    </TabsContent>
  );
}
