import { workspaceScopeForOntology } from '../api/ontologyMap.api';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { JSX, SubmitEvent } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import type { ControllerRenderProps } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { documentDisplayName } from '@renderer/domains/documents';
import {
  documentTitleKey,
  useRouteTitles,
} from '@renderer/shared/lib/routeTitle';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import type { KnowledgeEntity } from '@contracts/knowledge.contract';
import type { CorrectionBasis } from '../model/ontologyMap.types';
import type { DecisionSaved } from '../model/useOntologyDecision';
import {
  relationSchema,
  relationDefaults,
  relationInput,
  relationPredicateLabel,
  relationPredicates,
} from '../model/ontologyRelation.schema';
import type { RelationValues } from '../model/ontologyRelation.schema';
import { useOntologyDecision } from '../model/useOntologyDecision';
import { ConceptPicker } from './ConceptPicker';
import type { ConceptOption } from './ConceptPicker';
import styles from './OntologyMapWorkspace.module.scss';
import { Button as KitButton } from '@renderer/shared/ui/kit';
import { Network } from 'lucide-react';
import panelStyles from './OntologyRelationPanel.module.scss';

type Sentence = { line: number; text: string };

/** 머리 정보·제목·빈 줄을 뺀 원문 줄에서 두 개념이 함께(없으면 하나라도) 나온 문장을 최대 5개 찾습니다. */
function relationSentences(
  body: string,
  names: string[],
): { both: boolean; items: Sentence[] } {
  const wanted = names.filter((name: string): boolean => name.trim() !== '');
  if (wanted.length === 0) return { both: false, items: [] };
  const lines = body.split('\n');
  let start = 0;
  if (lines[0]?.trim() === '---') {
    const closing = lines.findIndex(
      (line: string, index: number): boolean =>
        index > 0 && line.trim() === '---',
    );
    if (closing > 0) start = closing + 1;
  }
  const rows: Sentence[] = [];
  lines.forEach((text: string, index: number): void => {
    const trimmed = text.trim();
    if (index < start || !trimmed || trimmed.startsWith('#')) return;
    rows.push({ line: index + 1, text: trimmed });
  });
  const all = rows.filter((row: Sentence): boolean =>
    wanted.every((name: string): boolean => row.text.includes(name)),
  );
  if (all.length > 0 || wanted.length < 2)
    return { both: wanted.length >= 2, items: all.slice(0, 5) };
  return {
    both: false,
    items: rows
      .filter((row: Sentence): boolean =>
        wanted.some((name: string): boolean => row.text.includes(name)),
      )
      .slice(0, 5),
  };
}

/** 문장 안의 개념 이름을 칠합니다(시안 OD-02). */
function Marked({
  text,
  names,
}: {
  text: string;
  names: string[];
}): JSX.Element {
  const wanted = names.filter((name: string): boolean => name.trim() !== '');
  if (wanted.length === 0) return <>{text}</>;
  const pattern = new RegExp(
    `(${wanted
      .map((name: string): string =>
        name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      )
      .join('|')})`,
  );
  return (
    <>
      {text.split(pattern).map((part: string, index: number): JSX.Element =>
        wanted.includes(part) ? (
          <mark
            key={index}
            className="rounded-sm bg-primary/15 px-0.5 text-inherit"
          >
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </>
  );
}

type OntologyRelationPanelProps = {
  container?: HTMLDivElement | null;
  basis: CorrectionBasis;
  open: boolean;
  /** 열려 있는 동안 지도·목록에서 누른 개념을 빈 주체·대상 칸에 채우는 함수를 알립니다. */
  onPickerChange: (picker: ((entityId: string) => void) | null) => void;
  onSaved: DecisionSaved;
  onInvalidate: () => void;
  onDiscard: () => void;
  onChooseDocument?: () => void;
};

/** 새 관계는 주체·관계·대상·이유만 받아 전문가 의견으로 저장하며 원문 인용은 만들지 않습니다. 지도 오른쪽 패널에 들어갑니다. */
export function OntologyRelationPanel({
  container,
  basis,
  open,
  onPickerChange,
  onSaved,
  onInvalidate,
  onChooseDocument,
}: OntologyRelationPanelProps): JSX.Element | null {
  const errorId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const workspaceActive = useWorkspaceActivity();
  const form = useForm<RelationValues>({
    resolver: zodResolver(relationSchema),
    defaultValues: relationDefaults(),
  });
  const [subject, predicate, object, reason] = useWatch({
    control: form.control,
    name: ['subject', 'predicate', 'object', 'reason'],
  });
  // 시안 OD-02: 주체·대상이 정해지면 두 개념이 함께 나온 원문 문장을 근거로 고릅니다.
  const [manual, setManual] = useState(false);
  const [changingSubject, setChangingSubject] = useState(false);
  const manualReason = useRef('');
  const [selection, setSelection] = useState<{
    subject: string;
    object: string;
    line: number;
  } | null>(null);
  const names = useMemo((): string[] => {
    const entities = basis.assertion.knowledge.machineGraph.entities;
    const labelOf = (id: string): string =>
      entities.find((entity: KnowledgeEntity): boolean => entity.id === id)
        ?.label ?? '';
    return [labelOf(subject), labelOf(object)];
  }, [basis.assertion.knowledge.machineGraph.entities, subject, object]);
  const sentences = useMemo(
    (): ReturnType<typeof relationSentences> =>
      relationSentences(basis.body, names),
    [basis.body, names],
  );
  const choosing = !manual && sentences.items.length > 0;
  const picked =
    choosing && selection?.subject === subject && selection.object === object
      ? selection.line
      : null;
  // 양끝이나 입력 방식이 바뀌면 선택한 문장을 버리고 직접 쓰던 이유만 복원합니다.
  if (selection && picked === null) setSelection(null);
  useEffect((): void => {
    if (picked !== null) return;
    form.setValue('reason', manualReason.current, { shouldDirty: true });
  }, [picked, form]);
  /** 고른 문장을 ‘N행: 문장’으로 근거 칸에 넣습니다. */
  function pick(sentence: Sentence): void {
    if (!selection) manualReason.current = reason;
    setSelection({ subject, object, line: sentence.line });
    form.setValue('reason', `${sentence.line}행: ${sentence.text}`, {
      shouldDirty: true,
      shouldValidate: true,
    });
  }
  // 주체·관계·대상·이유가 모두 채워졌을 때만 저장할 수 있습니다.
  const filled =
    !!subject &&
    !!predicate &&
    !!object &&
    (choosing ? picked !== null : reason.trim() !== '');
  // 패널이 새로 열리면 초점을 패널로 옮기고, 닫히면 숨긴 초안으로 입력을 받지 않습니다.
  useEffect((): void => {
    if (open && workspaceActive) panelRef.current?.focus();
  }, [open, workspaceActive, container]);
  // 열려 있는 동안만 개념을 눌러 주체, 그다음 대상 순서로 비어 있는 칸을 채웁니다.
  useEffect((): (() => void) | void => {
    if (!open) return;
    const fill = (entityId: string): void => {
      const { subject: currentSubject, object: currentObject } =
        form.getValues();
      const options = { shouldDirty: true, shouldValidate: false };
      if (!currentSubject) form.setValue('subject', entityId, options);
      else if (!currentObject && entityId !== currentSubject)
        form.setValue('object', entityId, options);
    };
    onPickerChange(fill);
    return (): void => onPickerChange(null);
  }, [open, form, onPickerChange]);
  const model = useOntologyDecision(basis, onSaved, onInvalidate);
  const knowledge = basis.assertion.knowledge;
  // 열어 본 문서면 제목, 아니면 파일 이름을 보입니다.
  const knownTitle = useRouteTitles().get(
    documentTitleKey(basis.assertion.knowledge.document),
  );
  const documentLabel = documentDisplayName(knowledge.document, knownTitle);
  // 사람이 추가하는 관계는 전문가 의견으로만 기록합니다.
  const allowed =
    basis.scope.permissions.includes('ontology_policy') &&
    knowledge.status === 'ready' &&
    knowledge.machineGraph.needs_reextraction !== true;
  /** 명시 제출 때만 요청 식별자를 만들고 같은 요청의 결과를 나중에 조회합니다. */
  async function submit(values: RelationValues): Promise<void> {
    if (!allowed || model.blocked || (choosing && picked === null)) return;
    const requestId = crypto.randomUUID().replaceAll('-', '');
    const { connectionId } = basis.scope;
    const expectedScope = workspaceScopeForOntology(basis.scope);
    await model.submit({
      connectionId,
      expectedScope,
      operation: 'relationCreate',
      input: {
        document: knowledge.document,
        request_id: requestId,
        expected_state_revision: knowledge.stateRevision,
        kind: values.kind,
        replacement: relationInput(basis, values),
        reason: values.reason,
      },
    });
  }
  const documentName = documentDisplayName(knowledge.document);
  // 주체·대상 후보는 같은 목록을 쓰므로 문서가 바뀔 때만 만듭니다.
  const concepts = useMemo(
    (): ConceptOption[] =>
      knowledge.machineGraph.entities.map(
        (entity: KnowledgeEntity): ConceptOption => ({
          id: entity.id,
          label: entity.label,
        }),
      ),
    [knowledge.machineGraph.entities],
  );
  if (container === null) return null;
  const panel = (
    <div
      ref={panelRef}
      tabIndex={-1}
      className={panelStyles.panel}
      hidden={!open}
    >
      {/* 시안 OD-02: 문서 지도에서는 머리줄에 문서가 보이므로 여러 문서 지도에서만 대상 문서를 보입니다. */}
      {onChooseDocument && (
        <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
          <span className="min-w-0 truncate">{documentLabel}</span>
          <KitButton
            variant="link"
            size="sm"
            type="button"
            className="h-auto px-0"
            onClick={onChooseDocument}
            disabled={model.state.phase === 'saving'}
          >
            대상 문서 변경
          </KitButton>
        </div>
      )}
      {model.state.phase === 'error' && (
        <div role="alert" className={styles.error}>
          <p>{model.state.error.message}</p>
          {model.requestId && model.state.error.code === 'outcome_unknown' && (
            <KitButton
              variant="outline"
              size="sm"
              type="button"
              onClick={(): void => {
                if (model.requestId) void model.reconcile(model.requestId);
              }}
            >
              추가 요청 저장 여부 확인
            </KitButton>
          )}
        </div>
      )}
      {model.state.phase === 'saved' && (
        <div role="status" className={styles.notice}>
          <strong>새 관계가 저장되었습니다.</strong>
          {model.state.receipt.cleanupWarningCount > 0 && (
            <p>
              저장은 완료됐지만 임시 파일 정리 경고{' '}
              {model.state.receipt.cleanupWarningCount}건이 있습니다.
            </p>
          )}
        </div>
      )}
      <form
        className={styles.form}
        onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
          void form.handleSubmit(submit)(event);
        }}
      >
        <fieldset disabled={model.blocked}>
          <Controller
            control={form.control}
            name="subject"
            render={({
              field,
            }: {
              field: ControllerRenderProps<RelationValues, 'subject'>;
            }): JSX.Element =>
              // 시안 OD-02: 고른 주체는 ‘개념 · 지도에서 고른 개념 · 바꾸기’ 한 줄로 보입니다.
              field.value && !changingSubject ? (
                <div className="grid gap-2">
                  <span className="text-sm font-medium">주체</span>
                  <div className="flex items-center gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    <Network
                      aria-hidden="true"
                      className="size-4 shrink-0 text-primary"
                    />
                    <span className="min-w-0 truncate">
                      {concepts.find(
                        (item: ConceptOption): boolean =>
                          item.id === field.value,
                      )?.label ?? field.value}
                    </span>
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      지도에서 고른 개념
                    </span>
                    <KitButton
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto shrink-0 px-0 text-xs"
                      onClick={(): void => setChangingSubject(true)}
                    >
                      바꾸기
                    </KitButton>
                  </div>
                </div>
              ) : (
                <ConceptPicker
                  name="subject"
                  value={field.value}
                  options={concepts}
                  documentName={documentName}
                  invalid={!!form.formState.errors.subject}
                  describedBy={
                    form.formState.errors.subject
                      ? `${errorId}-subject`
                      : undefined
                  }
                  onChange={(value: string): void => {
                    field.onChange(value);
                    if (value) setChangingSubject(false);
                  }}
                />
              )
            }
          />
          {/* 시안 OD-02: 관계와 대상은 한 줄에 나란히 둡니다. */}
          <div className="grid grid-cols-2 gap-3">
            <label>
              관계
              <select
                {...form.register('predicate')}
                aria-invalid={!!form.formState.errors.predicate}
                aria-describedby={
                  form.formState.errors.predicate
                    ? `${errorId}-predicate`
                    : undefined
                }
              >
                <option value="">관계 선택</option>
                {relationPredicates.map((predicate: string): JSX.Element => (
                  <option key={predicate} value={predicate}>
                    {relationPredicateLabel(predicate)}
                  </option>
                ))}
              </select>
            </label>
            <Controller
              control={form.control}
              name="object"
              render={({
                field,
              }: {
                field: ControllerRenderProps<RelationValues, 'object'>;
              }): JSX.Element => (
                <ConceptPicker
                  name="object"
                  value={field.value}
                  options={concepts}
                  documentName={documentName}
                  invalid={!!form.formState.errors.object}
                  describedBy={
                    form.formState.errors.object
                      ? `${errorId}-object`
                      : undefined
                  }
                  onChange={field.onChange}
                />
              )}
            />
          </div>
          {choosing ? (
            <div className="grid gap-2">
              <span id={`${errorId}-sentences`}>
                근거{' '}
                <span className="font-normal text-muted-foreground">
                  · {sentences.both ? '두 개념이 함께' : '개념이'} 나온 문장{' '}
                  {sentences.items.length}개
                </span>
              </span>
              <div
                role="radiogroup"
                aria-labelledby={`${errorId}-sentences`}
                className="grid gap-2"
              >
                {sentences.items.map((sentence: Sentence): JSX.Element => (
                  <button
                    key={sentence.line}
                    type="button"
                    role="radio"
                    data-slot="relation-sentence"
                    aria-checked={picked === sentence.line}
                    className={
                      picked === sentence.line
                        ? 'flex gap-3 rounded-lg border border-primary/50 bg-primary-soft/30 p-3 text-left leading-6'
                        : 'flex gap-3 rounded-lg border bg-transparent p-3 text-left leading-6 hover:bg-accent/40'
                    }
                    onClick={(): void => pick(sentence)}
                  >
                    <span
                      aria-hidden="true"
                      className={
                        picked === sentence.line
                          ? 'mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border border-primary'
                          : 'mt-1 size-4 shrink-0 rounded-full border border-input'
                      }
                    >
                      {picked === sentence.line && (
                        <span className="size-2 rounded-full bg-primary" />
                      )}
                    </span>
                    <span>
                      <span className="mr-1 font-mono text-xs text-muted-foreground">
                        {sentence.line}행
                      </span>
                      <Marked text={sentence.text} names={names} />
                    </span>
                  </button>
                ))}
              </div>
              <KitButton
                type="button"
                variant="link"
                size="sm"
                className="h-auto w-fit px-0"
                onClick={(): void => setManual(true)}
              >
                직접 쓰기
              </KitButton>
            </div>
          ) : (
            <>
              <label>
                근거
                <textarea
                  {...form.register('reason')}
                  rows={4}
                  placeholder="두 개념이 이렇게 이어진다는 문장이나 자료를 적어 주세요."
                  aria-invalid={!!form.formState.errors.reason}
                  aria-describedby={
                    form.formState.errors.reason
                      ? `${errorId}-reason`
                      : undefined
                  }
                />
              </label>
              {manual && sentences.items.length > 0 && (
                <KitButton
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto w-fit px-0"
                  onClick={(): void => setManual(false)}
                >
                  원문 문장에서 고르기
                </KitButton>
              )}
            </>
          )}
          {Object.entries(form.formState.errors).map(
            ([key, error]: [string, { message?: string }]): JSX.Element => (
              <p key={key} role="alert" id={`${errorId}-${key}`}>
                {error.message}
              </p>
            ),
          )}
          {/* 시안 OD-02: 아래 단추는 ‘관계 저장’ 하나이고 패널 맨 아래에 붙습니다. 닫기는 머리의 ×입니다. */}
          <div className="sticky bottom-0 -mx-4 mt-auto flex justify-end gap-2 border-t bg-background p-4">
            <KitButton type="submit" disabled={!allowed || !filled}>
              관계 저장
            </KitButton>
          </div>
        </fieldset>
      </form>
    </div>
  );
  return container ? createPortal(panel, container) : panel;
}
