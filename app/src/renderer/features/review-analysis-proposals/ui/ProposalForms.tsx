import { useEffect, useId } from 'react';
import type { JSX, ChangeEvent } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import type {
  DocumentKnowledge,
  KnowledgeClaim,
  KnowledgeValue,
  KnowledgeJson,
} from '@contracts/knowledge.contract';
import { Button } from '@renderer/shared/ui/Button';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import {
  parseObject,
  decisionFieldsSchema,
  completionFieldsSchema,
} from '../model/analysisProposal.schema';
import type {
  DecisionFields,
  CompletionFields,
  ProposalClaim,
} from '../model/analysisProposal.schema';
import styles from './ReviewAnalysisProposals.module.scss';
import { ProposalClaimSummary } from './ProposalClaimSummary';
import { ProposalClaimDetails } from './ProposalGraphDetails';
import type { ProposalFormDrafts } from '../model/ProposalFormDrafts';
import { evidenceLine, evidenceText } from '../model/proposalSentences';
import type {
  ProposalSentence,
  SentenceSelection,
} from '../model/proposalSentences';

type DecisionFormProps = {
  drafts: ProposalFormDrafts;
  canRestore: boolean;
  draftKey: string;
  claim: ProposalClaim;
  graph: KnowledgeValue | null;
  disabled: boolean;
  /** 이 관계 말고 아직 판단하지 않은 사라진 관계 수입니다. */
  restCount: number;
  sentences?: SentenceSelection;
  sentenceBlocked?: string | null;
  onDecide: (values: DecisionFields) => void;
};
type CompleteFormProps = {
  drafts: ProposalFormDrafts;
  draftKey: string;
  review: DocumentKnowledge;
  disabled: boolean;
  onComplete: (values: CompletionFields) => void;
};
type FormErrorsProps = { errors: unknown; id: string };

/** 폼 오류 본문만 읽고 DOM 참조를 따라가지 않습니다. */
function errorMessages(errors: unknown): string[] {
  if (!errors || typeof errors !== 'object') return [];
  return Object.entries(errors).flatMap(
    ([key, value]: [string, unknown]): string[] =>
      key === 'message' && typeof value === 'string'
        ? [value]
        : key !== 'ref' && key !== 'types'
          ? errorMessages(value)
          : [],
  );
}
/** 입력 오류를 폼 가까이에 접근 가능한 텍스트로 표시합니다. */
function FormErrors({ errors, id }: FormErrorsProps): JSX.Element | null {
  const messages = [...new Set(errorMessages(errors))];
  if (messages.length === 0) return null;
  return (
    <span className={styles.fieldErrors} id={id} role="alert">
      {messages.map((message: string): JSX.Element => (
        <span key={message}>{message}</span>
      ))}
    </span>
  );
}

/** 문장 실행과 여러 항목의 요청 기록을 구분하고 고정된 원문의 실제 위치만 선택합니다. */
export function MissingClaimDecisionForm({
  drafts,
  canRestore,
  draftKey,
  claim,
  graph,
  disabled,
  restCount,
  sentences,
  sentenceBlocked,
  onDecide,
}: DecisionFormProps): JSX.Element {
  const errorId = useId();
  const {
    register,
    handleSubmit,
    getValues,
    setValue,
    control,
    formState: { errors },
  } = useForm<DecisionFields>({
    resolver: zodResolver(decisionFieldsSchema),
    defaultValues: drafts.decision.get(draftKey) ?? {
      action: sentences ? 'sentence' : 'reextract',
      sentenceStart:
        sentences?.match === 'unique'
          ? String(sentences.options[0]?.start)
          : '',
      reason: '',
      evidence: '',
      replacement: JSON.stringify(claim.value),
      checkedWhole: false,
    },
  });
  const action = useWatch({ control, name: 'action' });
  const sentenceStart = useWatch({ control, name: 'sentenceStart' });
  const chosen = sentences?.options.find(
    (item: ProposalSentence): boolean => String(item.start) === sentenceStart,
  );
  const onlySentence = action === 'sentence';
  const evidence = useWatch({ control, name: 'evidence' });
  const replacementText = useWatch({ control, name: 'replacement' });
  const replacement = parseObject(replacementText) ?? claim.value;
  const entities = Array.isArray(graph?.entities) ? graph.entities : [];
  useEffect((): void => {
    if (action !== 'keep') return;
    const current = parseObject(getValues('replacement')) ?? claim.value;
    if (current.evidence !== evidence)
      setValue('replacement', JSON.stringify({ ...current, evidence }), {
        shouldDirty: true,
      });
  }, [action, evidence, claim.value, getValues, setValue]);
  /** 이름 선택을 내부 참조에 연결하고 기존 조건·한정어를 보존합니다. */
  function changeReplacement(key: string, value: string): void {
    setValue(
      'replacement',
      JSON.stringify({ ...replacement, [key]: value, evidence }),
      { shouldDirty: true },
    );
    drafts.decision.set(draftKey, getValues());
    drafts.changed();
  }
  /** 현재 후보의 개념 이름으로 복구 대상을 선택합니다. */
  function endpointOptions(): JSX.Element[] {
    return entities.flatMap((item: KnowledgeJson): JSX.Element[] => {
      if (
        item === null ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        typeof item.id !== 'string' ||
        typeof item.label !== 'string'
      )
        return [];
      return [
        <option key={item.id} value={item.id}>
          {item.label}
        </option>,
      ];
    });
  }
  useEffect(
    (): (() => void) => (): void => {
      // 열어 보기만 한 기본값으로 아직 확인하지 못한 보호 초안을 덮지 않습니다.
      if (!drafts.decision.has(draftKey)) return;
      drafts.decision.set(draftKey, getValues());
      drafts.changed();
    },
    [draftKey, getValues, drafts],
  );
  return (
    <form
      className={styles.form}
      onChange={(): void => {
        drafts.decision.set(draftKey, getValues());
        drafts.changed();
      }}
      onSubmit={handleSubmit(onDecide)}
    >
      <fieldset className={styles.choices} disabled={disabled}>
        <legend className="sr-only">이번 비교의 판단</legend>
        <label>
          <input
            type="radio"
            value="keep"
            disabled={!canRestore || disabled}
            {...register('action')}
          />
          복구
        </label>
        <label>
          <input
            type="radio"
            value={sentences ? 'sentence' : 'reextract'}
            {...register('action')}
          />
          {sentences ? '이 문장만 다시 추출' : '재추출 요청 기록'}
        </label>
        <label>
          <input type="radio" value="exclude" {...register('action')} />
          제외
        </label>
      </fieldset>
      {onlySentence && sentences && (
        <>
          {sentences.match === 'unique' ? (
            <input type="hidden" {...register('sentenceStart')} />
          ) : (
            sentences.options.length > 0 && (
              <label>
                {sentences.match === 'multiple'
                  ? '인용에 해당하는 문장이 여러 개입니다. 한 문장을 선택해 주세요.'
                  : '이전 인용을 찾지 못했습니다. 현재 본문에서 한 문장을 선택해 주세요.'}
                <select
                  {...register('sentenceStart')}
                  disabled={disabled || !!sentenceBlocked}
                  aria-invalid={!!errors.sentenceStart}
                  aria-describedby={
                    errors.sentenceStart ? `${errorId}-sentence` : undefined
                  }
                >
                  <option value="">현재 문장 선택</option>
                  {sentences.options.map(
                    (item: ProposalSentence, index: number): JSX.Element => (
                      <option key={item.start} value={String(item.start)}>
                        {index + 1}. {item.line}행 · {item.text}
                      </option>
                    ),
                  )}
                </select>
                <FormErrors
                  id={`${errorId}-sentence`}
                  errors={errors.sentenceStart}
                />
              </label>
            )
          )}
          {chosen &&
            (sentences.match !== 'unique' ||
              chosen.text !== evidenceText(claim) ||
              chosen.line !== evidenceLine(claim)) && (
              <blockquote className={styles.claimQuote}>
                현재 {chosen.line}행 · {chosen.text}
              </blockquote>
            )}
        </>
      )}
      <label>
        <span className="sr-only">판단 이유</span>
        <textarea
          placeholder={onlySentence ? '판단 이유 (선택)' : '판단 이유 (필수)'}
          {...register('reason')}
          rows={1}
          disabled={disabled}
          aria-invalid={!!errors.reason}
          aria-describedby={errors.reason ? `${errorId}-reason` : undefined}
        />
        <FormErrors id={`${errorId}-reason`} errors={errors.reason} />
      </label>
      {!onlySentence && (
        <details
          className={styles.evidence}
          open={action === 'keep' || !!errors.evidence || !!evidence}
        >
          <summary>원문 인용 {action === 'keep' ? '(필수)' : '(선택)'}</summary>
          <label>
            현재 전체 원문의 정확한 인용{' '}
            {action === 'keep' ? '(필수)' : '(선택)'}
            <textarea
              {...register('evidence')}
              rows={3}
              disabled={disabled}
              aria-invalid={!!errors.evidence}
              aria-describedby={
                errors.evidence ? `${errorId}-evidence` : undefined
              }
            />
            <FormErrors id={`${errorId}-evidence`} errors={errors.evidence} />
          </label>
        </details>
      )}
      {action === 'exclude' && (
        <label className={styles.check}>
          <input
            type="checkbox"
            {...register('checkedWhole')}
            aria-invalid={!!errors.checkedWhole}
            aria-describedby={
              errors.checkedWhole ? `${errorId}-checkedWhole` : undefined
            }
            disabled={disabled}
          />
          <span>
            현재 전체 원문을 확인했습니다. 제외는 과거 사실의 삭제·부정이
            아닙니다.
            <FormErrors
              id={`${errorId}-checkedWhole`}
              errors={errors.checkedWhole}
            />
          </span>
        </label>
      )}
      {action === 'keep' && (
        <section>
          <h4>복구할 관계</h4>
          <input type="hidden" {...register('replacement')} />
          <label>
            주체
            <select
              value={
                typeof replacement.subject === 'string'
                  ? replacement.subject
                  : ''
              }
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                changeReplacement('subject', event.target.value)
              }
            >
              <option value="">개념 선택</option>
              {endpointOptions()}
            </select>
          </label>
          <label>
            {claim.collection === 'attributes' ? '속성' : '관계'}
            <input
              value={
                typeof replacement.predicate === 'string'
                  ? replacement.predicate
                  : typeof replacement.property === 'string'
                    ? replacement.property
                    : ''
              }
              disabled={disabled}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                changeReplacement(
                  claim.collection === 'attributes' ? 'property' : 'predicate',
                  event.target.value,
                )
              }
            />
          </label>
          {replacement.object !== undefined && (
            <label>
              대상
              <select
                value={
                  typeof replacement.object === 'string'
                    ? replacement.object
                    : ''
                }
                disabled={disabled}
                onChange={(event: ChangeEvent<HTMLSelectElement>): void =>
                  changeReplacement('object', event.target.value)
                }
              >
                <option value="">개념 선택</option>
                {endpointOptions()}
              </select>
            </label>
          )}
          <ProposalClaimDetails value={replacement} graph={graph} />
          <FormErrors
            id={`${errorId}-replacement`}
            errors={errors.replacement}
          />
        </section>
      )}
      {action === 'reextract' && (
        <p className="text-xs text-muted-foreground">
          이번에는 재추출 요청만 기록합니다. AI를 실행하지 않습니다.
        </p>
      )}
      {action === 'keep' && (
        <p>복구 초안을 전체 적용한 뒤 새 버전의 실제 검토가 필요합니다.</p>
      )}
      {!onlySentence && action !== 'keep' && restCount > 0 && (
        <label className={styles.check}>
          <input
            type="checkbox"
            {...register('applyToRest')}
            disabled={disabled}
          />
          <span>
            아직 판단하지 않은 나머지 {restCount}건에도 같은 판단과 이유를
            남깁니다(인용은 이 관계에만).
          </span>
        </label>
      )}
      <div className={styles.decisionActions}>
        <KitButton
          type="submit"
          size="sm"
          variant="outline"
          className="self-start"
          disabled={
            disabled || (onlySentence && (!!sentenceBlocked || !chosen))
          }
        >
          {onlySentence ? '다시 추출' : '미발견 판단 기록'}
        </KitButton>
        {onlySentence && (
          <span className="text-xs text-muted-foreground" role="status">
            {sentenceBlocked ||
              '개인 AI가 이 문장만 읽습니다. 결과는 검토 후 반영할 수 있습니다.'}
          </span>
        )}
      </div>
      {sentences && restCount > 0 && onlySentence && (
        <KitButton
          type="button"
          size="sm"
          variant="ghost"
          className="self-start"
          disabled={disabled}
          onClick={(): void => {
            setValue('action', 'reextract');
            setValue('applyToRest', false);
            drafts.decision.set(draftKey, getValues());
            drafts.changed();
          }}
        >
          여러 관계에 재추출 요청만 남기기
        </KitButton>
      )}
    </form>
  );
}

/** 최신 실제 accept/edit 주장만 선택하고 그 검토 버전으로 명시 범위를 완료합니다. */
export function ProposalCompletionForm({
  drafts,
  draftKey,
  review,
  disabled,
  onComplete,
}: CompleteFormProps): JSX.Element {
  const errorId = useId();
  const {
    register,
    handleSubmit,
    getValues,
    formState: { errors },
  } = useForm<CompletionFields>({
    resolver: zodResolver(completionFieldsSchema),
    defaultValues: drafts.completion.get(draftKey) ?? {
      reason: '',
      reviewed: [],
      confirmed: false,
    },
  });
  useEffect(
    (): (() => void) => (): void => {
      if (!drafts.completion.has(draftKey)) return;
      drafts.completion.set(draftKey, getValues());
      drafts.changed();
    },
    [draftKey, getValues, drafts],
  );
  return (
    <form
      className={styles.form}
      onChange={(): void => {
        drafts.completion.set(draftKey, getValues());
        drafts.changed();
      }}
      onSubmit={handleSubmit(onComplete)}
    >
      <h2>실제 검토한 명시 범위 완료</h2>
      <p>
        복구·재추출 관계의 실제 새 버전 검토는 서버가 함께 확인합니다. 미선택
        주장과 문서 전체는 승인되지 않습니다.
      </p>
      {review.claims.map((claim: KnowledgeClaim): JSX.Element => (
        <label className={styles.check} key={claim.claim_id}>
          <input
            type="checkbox"
            {...register('reviewed')}
            aria-invalid={!!errors.reviewed}
            aria-describedby={
              errors.reviewed ? `${errorId}-reviewed` : undefined
            }
            value={claim.claim_id}
            disabled={disabled || !['accept', 'edit'].includes(claim.decision)}
          />
          <span>
            {claim.decision === 'accept'
              ? '확인됨'
              : claim.decision === 'edit'
                ? '정정됨'
                : claim.decision === 'reject'
                  ? '기각'
                  : claim.decision === 'defer'
                    ? '보류'
                    : '미검토'}{' '}
            ·{' '}
            <ProposalClaimSummary
              value={claim.reviewed_value}
              graph={review.effectiveGraph}
            />
          </span>
        </label>
      ))}
      <FormErrors id={`${errorId}-reviewed`} errors={errors.reviewed} />
      <label>
        완료 이유
        <textarea
          {...register('reason')}
          rows={3}
          disabled={disabled}
          aria-invalid={!!errors.reason}
          aria-describedby={errors.reason ? `${errorId}-reason` : undefined}
        />
        <FormErrors id={`${errorId}-reason`} errors={errors.reason} />
      </label>
      <label className={styles.check}>
        <input
          type="checkbox"
          {...register('confirmed')}
          disabled={disabled}
          aria-invalid={!!errors.confirmed}
          aria-describedby={
            errors.confirmed ? `${errorId}-confirmed` : undefined
          }
        />
        <span>
          이번 미발견 처리와 위 선택 범위만 완료합니다.
          <FormErrors id={`${errorId}-confirmed`} errors={errors.confirmed} />
        </span>
      </label>
      <Button type="submit" disabled={disabled}>
        명시 범위 완료 기록
      </Button>
    </form>
  );
}
