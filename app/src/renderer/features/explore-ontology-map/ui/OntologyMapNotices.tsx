import type { DocumentKnowledge } from '@contracts/knowledge.contract';
import type { JSX } from 'react';
import {
  PermissionNotice,
  Alert,
  AlertTitle,
  AlertActions,
  Button as KitButton,
  Spinner,
  AlertDescription,
} from '@renderer/shared/ui/kit';
import {
  CircleHelpIcon,
  TriangleAlertIcon,
  RefreshCwIcon,
  CircleAlertIcon,
  InfoIcon,
} from 'lucide-react';
import type { OntologyMapModel } from '../model/useOntologyMap';
import type { QuickNotice } from '../model/useOntologyJudgment';

type OntologyMapNoticesProps = {
  readOnly: boolean;
  quickNotice: QuickNotice | null;
  quickAccept: () => Promise<void>;
  model: OntologyMapModel;
  outdated: DocumentKnowledge[];
  scopedEmpty: boolean;
  incomplete: boolean;
};

/** 지도의 권한·저장·조회 안내를 한곳에 모아 보입니다. */
export function OntologyMapNotices({
  readOnly,
  quickNotice,
  quickAccept,
  model,
  outdated,
  scopedEmpty,
  incomplete,
}: OntologyMapNoticesProps): JSX.Element {
  return (
    <>
      {readOnly && <PermissionNotice what="관계 판단 · 정리" />}
      {quickNotice?.phase === 'checking' && (
        <Alert variant="warning" role="status">
          <CircleHelpIcon />
          <AlertTitle>판단 저장 결과를 서버에서 확인하고 있습니다</AlertTitle>
          <AlertActions>
            <KitButton size="sm" variant="outline" disabled>
              <Spinner />
              확인하는 중
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      {quickNotice?.phase === 'failed' && (
        <Alert variant="destructive">
          <TriangleAlertIcon />
          <AlertTitle>판단을 저장하지 못했습니다</AlertTitle>
          <AlertDescription role="alert">
            {quickNotice.message} 입력한 판단과 이유는 그대로 두었습니다.
          </AlertDescription>
          <AlertActions>
            <KitButton
              size="sm"
              variant="outline"
              onClick={(): void => void quickAccept()}
            >
              <RefreshCwIcon />
              다시 저장
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      {model.error && model.snapshot && (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>온톨로지를 불러오지 못했습니다</AlertTitle>
          <AlertDescription role="alert">
            {model.error.message} 이전 그래프를 표시하고 있습니다.
          </AlertDescription>
          <AlertActions>
            <KitButton
              size="sm"
              variant="outline"
              onClick={model.reload}
              disabled={model.loading}
            >
              <RefreshCwIcon />
              다시 불러오기
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      {outdated.length > 0 && !scopedEmpty && (
        <Alert variant="warning" role="status">
          <TriangleAlertIcon />
          <AlertTitle>
            문서 {outdated.length}개의 관계가 최신이 아니거나 검토가 필요합니다
          </AlertTitle>
        </Alert>
      )}
      {model.snapshot && incomplete && (
        <Alert variant="info" role="status">
          <InfoIcon />
          <AlertDescription>
            현재 읽은 문서 {model.snapshot.documents.length}개 안에서
            탐색합니다.
            {model.snapshot.nextCursor
              ? ' 다음 문서 범위가 있습니다.'
              : ' 누락된 자료가 있어 전체 결과가 아닙니다.'}
            {model.snapshot.skipped.length > 0 && (
              <details>
                <summary>
                  읽지 못한 항목 {model.snapshot.skipped.length}개
                </summary>
                {model.snapshot.skipped.map(
                  (item: string, index: number): JSX.Element => (
                    <p key={`${item}:${index}`}>{item}</p>
                  ),
                )}
              </details>
            )}
          </AlertDescription>
        </Alert>
      )}
    </>
  );
}
