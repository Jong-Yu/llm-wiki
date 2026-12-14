import { useId, useRef, useState } from 'react';
import type { JSX, ReactNode, SubmitEvent } from 'react';
import { Link } from 'react-router';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type { KnowledgeValue } from '@contracts/knowledge.contract';
import {
  ArrowRightIcon,
  BanIcon,
  CheckIcon,
  PauseIcon,
  PencilIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import {
  Badge,
  Button,
  Textarea,
  ToggleGroup,
  ToggleGroupItem,
  toast,
  PermissionNotice,
} from '@renderer/shared/ui/kit';
import { valueObject } from '../model/buildOntologyGraph';
import { ontologyEndpointLabel } from '../model/ontologyLabels';
import type {
  CorrectionBasis,
  CorrectionReceipt,
} from '../model/ontologyMap.types';
import { relationPredicateLabel } from '../model/ontologyRelation.schema';
import {
  editedValue,
  initialReviewValues,
  reviewFormSchema,
  reviewInput,
  reviewLeaves,
} from '../model/ontologyReviewForm';
import type { ReviewFormValues } from '../model/ontologyReviewForm';
import { useOntologyDecision } from '../model/useOntologyDecision';
import { OntologyAssertionFields } from './OntologyAssertionFields';

type Judgment = ReviewFormValues['action'];
type OntologyClaimJudgmentProps = {
  basis: CorrectionBasis;
  onDecided: (receipt: CorrectionReceipt) => void;
  onInvalidate: () => void;
  /** 판단하지 않고 다음으로 넘깁니다(없으면 ‘건너뛰기’를 숨김). */
  onSkip?: () => void;
  /** 같은 목록에 남은 관계 판단 수 */
  remaining?: number;
  /** 관계 제목 아래에 놓을 근거(원문 줄) */
  source?: ReactNode;
};
const judgments: readonly {
  action: Judgment;
  label: string;
  icon: LucideIcon;
}[] = [
  { action: 'accept', label: '승인', icon: CheckIcon },
  { action: 'edit', label: '수정', icon: PencilIcon },
  { action: 'defer', label: '보류', icon: PauseIcon },
  { action: 'reject', label: '반려', icon: BanIcon },
];

/** 근거 줄 아래에서 승인·수정·보류·반려를 고르고 이유(모두 필수)와 함께 저장합니다. */
export function OntologyClaimJudgment({
  basis,
  onDecided,
  onInvalidate,
  onSkip,
  remaining,
  source,
}: OntologyClaimJudgmentProps): JSX.Element {
  const errorId = useId();
  const base = reviewInput(basis);
  const leaves = reviewLeaves(base);
  const form = useForm<ReviewFormValues>({
    resolver: zodResolver(reviewFormSchema),
    defaultValues: initialReviewValues(leaves),
  });
  const [chosen, setChosen] = useState<Judgment | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  /** 저장 알림에 쓸 ‘주체 → 관계 → 대상 · 판단’입니다. 보낼 때 정합니다. */
  const savedSummary = useRef('');
  const model = useOntologyDecision(
    basis,
    (receipt: CorrectionReceipt): void => {
      // 저장이 확인되면 무엇을 어떻게 판단했는지 짧은 알림으로 보입니다(시안 OD-05).
      toast.success('판단을 저장했습니다', {
        description: savedSummary.current,
      });
      onDecided(receipt);
    },
    onInvalidate,
  );
  const claim = basis.assertion.claim;
  const knowledge = basis.assertion.knowledge;
  const permissions = basis.scope.permissions;
  const hasReviewPermission = permissions.includes('ontology_review');
  const canReview =
    hasReviewPermission &&
    !!claim &&
    !claim.ambiguous &&
    knowledge.status === 'ready' &&
    knowledge.machineGraph.needs_reextraction !== true &&
    !model.blocked;
  const entities = knowledge.machineGraph.entities;
  const value = basis.assertion.value;
  const subject = ontologyEndpointLabel(value.subject, entities);
  const object = ontologyEndpointLabel(value.object, entities);
  const predicate =
    typeof value.predicate === 'string'
      ? relationPredicateLabel(value.predicate)
      : typeof value.property === 'string'
        ? value.property
        : '';
  const origin =
    basis.assertion.origin === 'candidate'
      ? '연결 후보'
      : basis.assertion.origin === 'expert'
        ? '전문가 의견'
        : 'AI 추출';

  /** 판단을 고르면 같은 자리에서 이유 입력이 열리고, 이미 쓴 이유는 유지합니다. */
  function choose(action: Judgment): void {
    setChosen(action);
    setInputError(null);
    form.setValue('action', action);
  }

  /** 읽은 판본과 이유를 그대로 보내고, 수정만 편집한 전체 값을 함께 보냅니다. */
  async function submit(values: ReviewFormValues): Promise<void> {
    if (!canReview || !claim || !chosen) return;
    let replacement: KnowledgeValue | null = null;
    if (chosen === 'edit') {
      try {
        replacement = valueObject(editedValue(base, leaves, values));
      } catch (caught: unknown) {
        setInputError(
          caught instanceof Error ? caught.message : '입력 값을 확인해 주세요.',
        );
        return;
      }
      if (!replacement) {
        setInputError('입력 형식을 확인해 주세요.');
        return;
      }
    }
    setInputError(null);
    savedSummary.current = [
      [subject, predicate, object].filter(Boolean).join(' → '),
      judgments.find(
        (item: { action: Judgment }): boolean => item.action === chosen,
      )?.label,
    ]
      .filter(Boolean)
      .join(' · ');
    await model.submit({
      connectionId: basis.scope.connectionId,
      operation: 'review',
      input: {
        document: basis.assertion.document,
        claim_id: claim.claim_id,
        expected_state_revision: knowledge.stateRevision,
        reason: values.reason,
        action: chosen,
        replacement,
      },
    });
  }

  const reasonError = form.formState.errors.reason;
  return (
    <div className="grid gap-4" aria-label="판단">
      {!hasReviewPermission && (
        // 시안 TD-10: 판단 권한이 없으면 판단 단추·이유 칸을 숨기고 맨 위에서 알립니다.
        <PermissionNotice what="관계 판단" />
      )}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Badge variant="info">{origin}</Badge>
        {remaining !== undefined && (
          <span className="ml-auto">남은 판단 {remaining}</span>
        )}
      </div>
      <h2 className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        {subject}
        <ArrowRightIcon className="size-4 text-primary" aria-hidden="true" />
        <span className="text-primary">{predicate}</span>
        <ArrowRightIcon className="size-4 text-primary" aria-hidden="true" />
        {object}
      </h2>
      {source}
      {hasReviewPermission && (
        <form
          className="grid gap-3"
          onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
            void form.handleSubmit(submit)(event);
          }}
        >
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            aria-label="판단 선택"
            className="w-full"
            value={chosen ?? ''}
            disabled={!canReview}
            onValueChange={(value: string): void => {
              if (value) choose(value as Judgment);
            }}
          >
            {judgments.map((item: (typeof judgments)[number]): JSX.Element => {
              const JudgmentIcon = item.icon;
              return (
                <ToggleGroupItem
                  key={item.action}
                  value={item.action}
                  data-action={item.action}
                  className="flex-1"
                >
                  <JudgmentIcon />
                  {item.label}
                </ToggleGroupItem>
              );
            })}
          </ToggleGroup>
          <fieldset
            disabled={!canReview}
            className="m-0 grid min-w-0 gap-3 border-0 p-0"
          >
            {chosen === 'edit' && (
              <OntologyAssertionFields
                leaves={leaves}
                form={form}
                entities={entities}
              />
            )}
            <Textarea
              {...form.register('reason')}
              rows={3}
              placeholder="이유"
              aria-label="이유"
              aria-invalid={!!reasonError}
              aria-describedby={reasonError ? errorId : undefined}
            />
            {reasonError && (
              <p role="alert" id={errorId} className="text-sm text-destructive">
                {reasonError.message}
              </p>
            )}
            {inputError && (
              <p role="alert" className="text-sm text-destructive">
                {inputError}
              </p>
            )}
            <div className="flex items-center justify-end gap-2">
              {permissions.includes('ontology_policy') && (
                <Link
                  className="mr-auto text-xs text-primary hover:underline"
                  to={`/ontology?view=relation-new&document=${encodeURIComponent(basis.assertion.document)}`}
                >
                  전문가 의견으로 추가
                </Link>
              )}
              {onSkip && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onSkip}
                >
                  건너뛰기
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                disabled={!chosen || model.state.phase === 'saving'}
              >
                판단 저장 · 다음
              </Button>
            </div>
          </fieldset>
        </form>
      )}
      {model.state.phase === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          {model.state.error.message}
        </p>
      )}
    </div>
  );
}
