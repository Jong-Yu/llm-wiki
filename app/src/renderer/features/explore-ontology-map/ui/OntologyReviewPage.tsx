import { useId, useState } from 'react';
import type { JSX } from 'react';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import {
  ActionFailed,
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
  SaveUnknown,
} from '@renderer/shared/ui/kit';
import { CheckCircle2, TriangleAlert } from 'lucide-react';
import { Tabs } from '@renderer/shared/ui/Tabs';
import type { CorrectionBasis } from '../model/ontologyMap.types';
import type { DecisionSaved } from '../model/useOntologyDecision';
import { useOntologyDecision } from '../model/useOntologyDecision';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import { OntologyReferencePane } from './OntologyReferencePane';
import {
  OntologySourceReviewForm,
  OntologyExpertPolicyForm,
} from './OntologyReviewForms';
import { OntologyReviewHistory } from './OntologyReviewHistory';
import type { ReviewStart } from '../model/ontologyDraft';
import styles from './OntologyMapWorkspace.module.scss';
import { useOntologyTaskFocus } from '../model/useOntologyTaskFocus';
import { documentDisplayName } from '@renderer/domains/documents';

type OntologyReviewPageProps = {
  basis: CorrectionBasis;
  open: boolean;
  onClose: () => void;
  onSaved: DecisionSaved;
  onInvalidate: () => void;
  onDiscard: () => void;
  initialAction?: ReviewStart;
};

/** 읽은 근거·초안은 닫기와 탭 전환에도 유지하고 저장 후 새 검토는 다시 읽게 합니다. */
export function OntologyReviewPage({
  basis,
  open,
  onClose,
  onSaved,
  onInvalidate,
  onDiscard,
  initialAction,
}: OntologyReviewPageProps): JSX.Element {
  const focusAnchor = useOntologyTaskFocus(open);
  const reviewFormId = `${useId()}-review`;
  const [tab, setTab] = useState(
    basis.assertion.claim?.authored_event_id ? 'history' : 'review',
  );
  const model = useOntologyDecision(basis, onSaved, onInvalidate);
  const knowledge = basis.assertion.knowledge;
  const claim = basis.assertion.claim;
  const authored = !!claim?.authored_event_id;
  const canWrite =
    knowledge.status === 'ready' &&
    knowledge.machineGraph.needs_reextraction !== true &&
    !claim?.ambiguous &&
    !!knowledge.claims.find(
      (item: (typeof knowledge.claims)[number]): boolean =>
        item.claim_id === claim?.claim_id,
    );
  const hasNotice =
    (!canWrite && !authored) ||
    model.state.phase === 'checking' ||
    model.state.phase === 'error' ||
    model.state.phase === 'saved';
  const props = {
    basis,
    blocked: model.blocked || !canWrite,
    onSubmit: model.submit,
  };
  return (
    <WorkspacePage
      hidden={!open}
      onBack={onClose}
      title="관계 검토"
      backLabel={documentDisplayName(basis.assertion.document)}
      actions={
        tab === 'review' &&
        !authored &&
        claim?.collection !== 'relation_candidates' ? (
          <Button type="submit" form={reviewFormId} disabled={props.blocked}>
            판단 저장
          </Button>
        ) : undefined
      }
      // 시안 OD-04~06: 저장 확인 · 실패 · 완료 안내는 본문 맨 위 공통 자리에 둡니다.
      notices={
        hasNotice ? (
          <>
            {!canWrite && !authored && (
              <Alert variant="warning">
                <TriangleAlert />
                <AlertDescription>
                  현재 원문·추출 기준에서 저장할 수 없습니다. 과거 기록을
                  조회하고 최신 추출을 확인해 주세요.
                </AlertDescription>
              </Alert>
            )}
            {/* 시안 OD-04 · 06: 응답이 끊기면 앱이 바로 서버에 물어보고, 저장 안 됐으면 입력을 둔 채 다시 저장하게 합니다. */}
            {model.state.phase === 'checking' && (
              <SaveUnknown what="판단 저장" checking onCheck={(): void => {}} />
            )}
            {model.state.phase === 'error' &&
              (model.state.error.code === 'outcome_unknown' ? (
                <div role="alert">
                  {model.requestId ? (
                    <SaveUnknown
                      what="판단 저장"
                      description={model.state.error.message}
                      onCheck={(): void => {
                        if (model.requestId)
                          void model.reconcile(model.requestId);
                      }}
                    />
                  ) : (
                    // 요청 번호가 없는 예전 방식 저장은 물어볼 길이 없어 문서를 다시 읽게 합니다.
                    <SaveUnknown
                      what="판단 저장"
                      description="저장 여부를 확인할 수 없습니다. 검토 초안을 버리고 문서를 다시 읽어 결과를 확인해 주세요. 그 전에는 다시 저장하지 마세요."
                    />
                  )}
                </div>
              ) : (
                <div role="alert">
                  <ActionFailed
                    title="판단을 저장하지 못했습니다"
                    description={`${model.state.error.message} 입력한 판단과 이유는 그대로 두었습니다.`}
                  />
                </div>
              ))}
            {model.state.phase === 'saved' && (
              <Alert variant="success" role="status">
                <CheckCircle2 />
                <AlertTitle>판단이 저장되었습니다</AlertTitle>
                {model.state.receipt.cleanupWarningCount > 0 && (
                  <AlertDescription>
                    저장은 완료됐지만 임시 파일 정리 경고{' '}
                    {model.state.receipt.cleanupWarningCount}건이 있습니다. 다시
                    저장하지 마세요.
                  </AlertDescription>
                )}
              </Alert>
            )}
          </>
        ) : undefined
      }
      className={styles.taskPage}
    >
      <div ref={focusAnchor}>
        <OntologyAssertionDetails
          assertion={basis.assertion}
          section="heading"
        />
      </div>
      <Tabs
        label="관계 검토 내용"
        value={tab}
        onValueChange={setTab}
        items={[
          ...(authored
            ? [
                {
                  id: 'information',
                  label: '관계 정보',
                  content: (
                    <OntologyAssertionDetails
                      assertion={basis.assertion}
                      section="information"
                    />
                  ),
                },
              ]
            : [
                {
                  id: 'review',
                  label: '원문 근거 검토',
                  content: (
                    <div
                      className={`${styles.taskComparison} ${styles.reviewComparison}`}
                      data-ontology-comparison
                    >
                      <OntologyReferencePane basis={basis} />
                      {/* 시안 OD-04: 오른쪽 320px 칸 상자 안에 판단 단추와 이유만 둡니다. */}
                      <section
                        className={`${styles.editorPane} rounded-xl border p-4`}
                        aria-label="원문 근거 검토"
                        data-ontology-editor
                      >
                        <OntologySourceReviewForm
                          {...props}
                          formId={reviewFormId}
                          initialAction={initialAction}
                        />
                      </section>
                    </div>
                  ),
                },
                ...(claim?.collection !== 'relation_candidates'
                  ? [
                      {
                        id: 'policy',
                        label: '전문가 업무 판단',
                        content: (
                          <div
                            className={styles.taskComparison}
                            data-ontology-comparison
                          >
                            <OntologyReferencePane basis={basis} />
                            <section
                              className={styles.editorPane}
                              aria-label="전문가 업무 판단"
                              data-ontology-editor
                            >
                              <h2>업무 판단</h2>
                              <OntologyExpertPolicyForm {...props} />
                            </section>
                          </div>
                        ),
                      },
                    ]
                  : []),
              ]),
          {
            id: 'history',
            label: '검토 기록',
            content: (
              <OntologyReviewHistory
                assertion={basis.assertion}
                {...props}
                blocked={model.blocked}
              />
            ),
          },
        ]}
      />
      <div className={styles.actions}>
        <Button
          variant="outline"
          size="sm"
          type="button"
          disabled={model.state.phase === 'saving'}
          onClick={onDiscard}
        >
          {model.state.phase === 'saved' ? '검토 완료' : '검토 초안 버리기'}
        </Button>
      </div>
    </WorkspacePage>
  );
}
