import type { JSX } from 'react';
import { LoadingRows } from '@renderer/shared/ui/kit';

/** 시안 JB-02에서 작업을 확인하기 전에는 실제 결과나 단계 이름을 표시하지 않습니다. */
export function AnalysisJobSkeleton(): JSX.Element {
  return (
    <div role="status" aria-label="작업 상태를 불러오는 중">
      <LoadingRows rows={4} media={false} />
    </div>
  );
}
