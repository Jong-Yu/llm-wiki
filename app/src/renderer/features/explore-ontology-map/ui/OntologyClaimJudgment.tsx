import { claimTitle } from '@renderer/domains/ontology';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { useEffect, useId, useRef, useState } from 'react';
import type { JSX, ReactNode, SubmitEvent } from 'react';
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
} from '@renderer/shared/ui/kit';
import { valueObject } from '../model/buildOntologyGraph';
import { ontologyEndpointLabel } from '../model/ontologyLabels';
import type {
  CorrectionBasis,
  CorrectionReceipt,
} from '../model/ontologyMap.types';
import { relationPredicateLabel } from '../model/ontologyRelation.schema';
import {
  claimJudgmentSchema,
  editedValue,
  initialReviewValues,
  reviewInput,
  reviewLeaves,
} from '../model/ontologyReviewForm';
import type { ReviewFormValues } from '../model/ontologyReviewForm';
import { useOntologyDecision } from '../model/useOntologyDecision';
import { OntologyAssertionFields } from './OntologyAssertionFields';

type Judgment = ReviewFormValues['action'];
type OntologyClaimJudgmentProps = {
  basis: CorrectionBasis;
  onChoose: () => void;
  checking: boolean;
  readError: string | null;
  changed: boolean;
  onRestart: () => void;
  onDecided: (receipt: CorrectionReceipt) => void;
  onInvalidate: () => void;
  onSavingChange?: (saving: boolean) => void;
  /** 판단하지 않고 다음으로 넘깁니다(없으면 ‘건너뛰기’를 숨김). */
  onSkip?: () => void;
  /** 같은 목록에 남은 관계 판단 수 */
  remaining?: number;
  displayNumber?: string;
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

/** 이유를 따로 받지 않는 판단은 어디서 했는지를 기록의 이유로 남깁니다(지도의 바로 승인과 같은 방식). */
const recordedReasons: Partial<Record<Judgment, string>> = {
  accept: '할 일에서 승인',
  edit: '할 일에서 수정',
};

/** 근거 줄 아래에서 승인·수정·보류·반려를 골라 저장합니다. 이유는 보류·반려에서만 받습니다. */
export function OntologyClaimJudgment({
  basis,
  onChoose,
  checking,
  readError,
  changed,
  onRestart,
  onDecided,
  onInvalidate,
  onSavingChange,
  onSkip,
  remaining,
  displayNumber,
  source,
}: OntologyClaimJudgmentProps): JSX.Element | null {
  const active = useWorkspaceActivity();
  const errorId = useId();
  const base = reviewInput(basis);
  const leaves = reviewLeaves(base);
  const form = useForm<ReviewFormValues>({
    resolver: zodResolver(claimJudgmentSchema),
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
  const saving =
    model.state.phase === 'checking' || model.state.phase === 'saving';
  useEffect((): (() => void) | undefined => {
    if (!saving || !onSavingChange) return;
    onSavingChange(true);
    return (): void => onSavingChange(false);
  }, [saving, onSavingChange]);
  if (!active) return null;
  if (checking && !readError)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        원문을 다시 확인하고 있습니다…
      </p>
    );
  const claim = basis.assertion.claim;
  const knowledge = basis.assertion.knowledge;
  const permissions = basis.scope.permissions;
  const hasReviewPermission = permissions.includes('ontology_review');
  const canReview =
    !checking &&
    !changed &&
    hasReviewPermission &&
    !!claim &&
    !claim.ambiguous &&
    knowledge.status === 'ready' &&
    knowledge.machineGraph.needs_reextraction !== true &&
    !model.blocked;
  const entities = knowledge.machineGraph.entities;
  const value = basis.assertion.value;
  const subject = ontologyEndpointLabel(value.subject, entities);
  const description = claim && claimTitle(claim, {});
  const object =
    claim?.collection === 'attributes' && description?.object
      ? description.object
      : ontologyEndpointLabel(value.object, entities);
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

  /** 보류·반려를 고르면 같은 자리에서 이유 입력이 열리고, 이미 쓴 이유는 유지합니다. */
  function choose(action: Judgment): void {
    onChoose();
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
        reason: recordedReasons[chosen] ?? values.reason,
        action: chosen,
        replacement,
      },
    });
  }

  const candidate =
    claim?.collection === 'relation_candidates' ? claim.value : null;
  // 원문 인용이 없는 후보는 서버가 그대로 승인하지 않으므로(D-028) 저장 전에 막고 방법을 알립니다.
  const needsQuote = candidate !== null && !valueObject(candidate.evidence);
  const needsReason = chosen === 'defer' || chosen === 'reject';
  const reasonError = form.formState.errors.reason;
  return (
    <div className="grid gap-4" aria-label="판단">
      {/* 시안 TD-10: 판단 권한이 없다는 안내는 할 일 화면 맨 위(목록과 판 위 전체 폭)에서 한 번 보입니다. */}
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        {displayNumber && (
          <span title="현재 목록 순번" className="tabular-nums">
            {displayNumber}
          </span>
        )}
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
        {description?.context && (
          <span className="text-sm font-normal text-muted-foreground">
            ({description.context})
          </span>
        )}
      </h2>
      {candidate &&
        (typeof candidate.question === 'string' ||
          typeof candidate.reason === 'string') && (
          <div
            role="note"
            aria-label="확인이 필요한 이유"
            className="grid gap-1 text-sm leading-6"
          >
            {typeof candidate.question === 'string' && (
              <p className="font-medium">{candidate.question}</p>
            )}
            {typeof candidate.reason === 'string' && (
              <p className="text-muted-foreground">{candidate.reason}</p>
            )}
          </div>
        )}
      {readError && (
        <p role="alert" className="text-sm text-destructive">
          {readError}
        </p>
      )}
      {source}
      {changed && (
        <div role="alert" className="grid gap-2 text-sm text-warning">
          원문 또는 판단 기준이 바뀌었습니다. 이전 판본에서 작성한 초안은 저장할
          수 없습니다.
          {!model.blocked && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onRestart}
            >
              초안 버리고 최신 판본에서 다시 작성
            </Button>
          )}
        </div>
      )}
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
            const option = judgments.find(
              (entry: (typeof judgments)[number]): boolean =>
                entry.action === value,
            );
            if (canReview && option) choose(option.action);
          }}
        >
          {judgments.map((item: (typeof judgments)[number]): JSX.Element => {
            const JudgmentIcon = item.icon;
            return (
              <ToggleGroupItem
                key={item.action}
                disabled={
                  !canReview || (needsQuote && item.action === 'accept')
                }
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
        {needsQuote && (
          <p className="text-sm text-muted-foreground">
            원문 근거가 없어 바로 승인할 수 없습니다. 근거가 있으면 ‘수정’에서
            원문 인용을 넣고, 없으면 보류하거나 반려해 주세요.
          </p>
        )}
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
          {needsReason && (
            <Textarea
              {...form.register('reason')}
              rows={3}
              disabled={!canReview}
              placeholder="이유 (필수)"
              aria-label="이유"
              aria-invalid={!!reasonError}
              aria-describedby={reasonError ? errorId : undefined}
            />
          )}
          {needsReason && reasonError && (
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
            {/* 시안 TD-01: 새 관계 추가는 온톨로지 화면의 ‘새 관계’에서만 엽니다. */}
            {onSkip && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!canReview}
                onClick={onSkip}
              >
                건너뛰기
              </Button>
            )}
            <Button type="submit" size="sm" disabled={!canReview || !chosen}>
              판단 저장 · 다음
            </Button>
          </div>
        </fieldset>
      </form>
      {saving && !onSavingChange && (
        <p
          role="status"
          className="rounded-md bg-warning-soft p-3 text-sm text-foreground"
        >
          판단이 저장됐는지 확인하는 중입니다.
        </p>
      )}
      {model.state.phase === 'error' && (
        <p role="alert" className="text-sm text-destructive">
          {model.state.error.message}
        </p>
      )}
    </div>
  );
}
