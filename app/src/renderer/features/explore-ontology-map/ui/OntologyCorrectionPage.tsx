import { Icon } from '@renderer/shared/ui/Icon';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Button,
} from '@renderer/shared/ui/kit';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { SubmitEvent, JSX } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { Link } from 'react-router';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import {
  buildCorrection,
  correctionDefaults,
  evidenceRange,
  ontologyCorrectionSchema,
  sourceSlice,
} from '../model/ontologyCorrection.schema';
import { documentDisplayName } from '@renderer/domains/documents';
import { XIcon } from 'lucide-react';
import { Badge, Input } from '@renderer/shared/ui/kit';
import type { OntologyCorrectionValues } from '../model/ontologyCorrection.schema';
import type {
  CorrectionBasis,
  CorrectionReceipt,
  OntologyFailure,
} from '../model/ontologyMap.types';
import { invalidatesScope } from '../api/ontologyScope.api';
import { saveOntologyCorrection } from '../api/ontologyMap.api';
import { valueObject } from '../model/buildOntologyGraph';
import { OntologyAssertionDetails } from './OntologyAssertionDetails';
import { OntologyCorrectionSource } from './OntologyCorrectionSource';
import styles from './OntologyMapWorkspace.module.scss';
import { useOntologyTaskFocus } from '../model/useOntologyTaskFocus';

type OntologyCorrectionPageProps = {
  basis: CorrectionBasis;
  open: boolean;
  onClose: () => void;
  onSaved: (receipt: CorrectionReceipt) => void;
  onInvalidate: () => void;
  onDiscard: () => void;
  onRestart: () => void;
};
type SaveState =
  | { phase: 'idle' | 'saving' }
  | { phase: 'error'; error: OntologyFailure }
  | { phase: 'saved'; receipt: CorrectionReceipt };

/** 닫기와 실패에도 초안·CAS 기준을 유지하고 확인된 저장만 그래프 재조회로 연결합니다. */
export function OntologyCorrectionPage({
  basis,
  open,
  onClose,
  onSaved,
  onInvalidate,
  onDiscard,
  onRestart,
}: OntologyCorrectionPageProps): JSX.Element {
  const focusAnchor = useOntologyTaskFocus(open);
  const errorId = useId();
  const formId = `${errorId}-form`;
  const [state, setState] = useState<SaveState>({ phase: 'idle' });
  const mounted = useRef(true);
  const saving = useRef(false);
  const defaults = correctionDefaults(basis);
  const form = useForm<OntologyCorrectionValues>({
    resolver: zodResolver(ontologyCorrectionSchema),
    defaultValues: defaults,
  });
  useEffect((): (() => void) => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
    };
  }, []);
  const blocked =
    state.phase === 'saving' ||
    state.phase === 'saved' ||
    (state.phase === 'error' &&
      (state.error.code === 'outcome_unknown' ||
        state.error.code === 'conflict' ||
        state.error.status === 409 ||
        state.error.retry === 'reconcile'));
  const attribute = basis.assertion.collection === 'attributes';
  // 시안 OD-03: 원문 줄을 눌러 근거 범위를 고릅니다. 처음 값은 저장된 근거입니다.
  const original = evidenceRange(basis);
  const [range, setRange] = useState<[number, number] | null>(original);
  const rangeChanged =
    range !== null &&
    (original === null || range[0] !== original[0] || range[1] !== original[1]);
  /** 한 줄을 누르면 그 줄만, Shift를 누르면 처음 줄부터 누른 줄까지 고릅니다. */
  function pickLine(line: number, extend: boolean): void {
    setRange((current: [number, number] | null): [number, number] => {
      if (!extend || !current) return [line, line];
      const anchor = current[0];
      return [Math.min(anchor, line), Math.max(anchor, line)];
    });
  }
  const rangeLabel = (value: [number, number]): string =>
    value[0] === value[1] ? `${value[0]}행` : `${value[0]}–${value[1]}행`;

  const extending =
    original && range && range[0] === original[0] && range[1] > original[1];
  const lines = useMemo(
    (): string[] => basis.body.split(/\r?\n/),
    [basis.body],
  );
  const condition = defaults.condition.trim();
  const conditionLine =
    condition && range
      ? lines.findIndex(
          (line: string, index: number): boolean =>
            index + 1 >= range[0] &&
            index + 1 <= range[1] &&
            line.includes(condition),
        ) + 1
      : 0;

  /** 명시 적용만 전송하며 중복 클릭과 응답 미확인 뒤 재전송을 막습니다. */
  async function submit(values: OntologyCorrectionValues): Promise<void> {
    if (saving.current || blocked) return;
    let replacement;
    try {
      replacement = buildCorrection(
        basis,
        values,
        rangeChanged && range
          ? sourceSlice(basis.body, range[0], range[1])
          : undefined,
      );
    } catch (error: unknown) {
      setState({
        phase: 'error',
        error: {
          code: 'invalid_input',
          message:
            error instanceof Error ? error.message : '입력을 확인해 주세요.',
        },
      });
      return;
    }
    saving.current = true;
    setState({ phase: 'saving' });
    const result = await saveOntologyCorrection(
      basis,
      replacement,
      // 예전에 보관한 초안은 이유가 비어 있을 수 있어 정해진 이유로 채웁니다.
      values.reason.trim() || '근거 정정',
    );
    saving.current = false;
    if (!mounted.current) return;
    if (!result.ok) {
      if (invalidatesScope(result.error)) {
        onInvalidate();
        return;
      }
      setState({ phase: 'error', error: result.error });
    } else {
      setState({ phase: 'saved', receipt: result.data });
      onSaved(result.data);
    }
  }

  return (
    <WorkspacePage
      hidden={!open}
      onBack={onClose}
      title="원문 근거 정정"
      backLabel={documentDisplayName(basis.assertion.document)}
      className={styles.taskPage}
      // 시안 OD-03: 머리줄 오른쪽에 ‘초안 보관하고 닫기’와 ‘정정 저장’을 둡니다.
      actions={
        <>
          <Button variant="ghost" onClick={onClose}>
            초안 보관하고 닫기
          </Button>
          <Button type="submit" form={formId} disabled={blocked}>
            {state.phase === 'saving'
              ? '저장 중…'
              : state.phase === 'error'
                ? '같은 기준으로 다시 저장'
                : '정정 저장'}
          </Button>
        </>
      }
    >
      <div
        ref={focusAnchor}
        tabIndex={-1}
        className={`${styles.taskComparison} ${styles.correctionComparison}`}
        data-ontology-comparison
      >
        <OntologyCorrectionSource
          lines={lines}
          range={range}
          onPickLine={blocked ? undefined : pickLine}
          title={`${documentDisplayName(basis.assertion.document)} · 본문`}
        />
        <section
          className={`${styles.editorPane} grid content-start gap-4`}
          aria-label="수정할 내용"
          data-ontology-editor
        >
          <OntologyAssertionDetails
            assertion={basis.assertion}
            section="chain"
          />
          <form
            id={formId}
            className="m-0 grid gap-4 border-0 p-0"
            onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
              void form.handleSubmit(submit)(event);
            }}
          >
            {state.phase === 'error' && (
              <Alert variant="destructive" role="alert">
                <AlertTitle>정정을 저장하지 못했습니다</AlertTitle>
                <AlertDescription>
                  <p>{state.error.message}</p>
                  <p>작성한 값과 이전 그래프를 유지했습니다.</p>
                  {state.error.cleanupWarningCount ? (
                    <p>
                      임시 파일 정리 경고 {state.error.cleanupWarningCount}건
                    </p>
                  ) : null}
                  {blocked && (
                    <Link
                      to={`/document?path=${encodeURIComponent(basis.assertion.document)}`}
                    >
                      현재 문서와 이력 확인{' '}
                      <Icon name="external-link" size={14} />
                    </Link>
                  )}
                  {state.error.code === 'conflict' && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={onRestart}
                    >
                      초안 버리고 다시 시작
                    </Button>
                  )}
                </AlertDescription>
              </Alert>
            )}
            {state.phase === 'saved' && (
              <Alert variant="success" role="status">
                <AlertTitle>원문 근거 정정을 저장했습니다</AlertTitle>
                <AlertDescription>
                  {state.receipt.cleanupWarningCount > 0 && (
                    <p>
                      저장은 완료됐지만 임시 파일 정리{' '}
                      {state.receipt.cleanupWarningCount}건을 확인해야 합니다.
                      다시 적용하지 마세요.
                    </p>
                  )}
                  <Button variant="outline" size="sm" onClick={onDiscard}>
                    완료
                  </Button>
                </AlertDescription>
              </Alert>
            )}
            <div className="grid gap-2">
              <span className="text-sm font-medium">근거 범위</span>
              <div className="flex flex-wrap items-center gap-2">
                {range ? (
                  <Badge variant="soft" className="h-8 gap-2 pl-3 pr-1 text-sm">
                    {rangeLabel(range)}
                    <button
                      type="button"
                      data-slot="range-reset"
                      aria-label="처음 근거로 되돌리기"
                      title="처음 근거로 되돌리기"
                      disabled={blocked || !rangeChanged}
                      className="rounded-sm bg-transparent p-0.5 hover:bg-primary/10 disabled:opacity-40"
                      onClick={(): void => setRange(original)}
                    >
                      <XIcon className="size-3.5" />
                    </button>
                  </Badge>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    왼쪽 원문에서 줄을 눌러 고르세요.
                  </span>
                )}
                {rangeChanged && range && (
                  <span className="text-xs text-muted-foreground">
                    원래 {original ? rangeLabel(original) : '근거 없음'} →{' '}
                    {extending
                      ? `${range[1]}행${conditionLine === range[1] ? '(조건)' : ''}까지 넓힘`
                      : `${rangeLabel(range)}로 바꿈`}
                  </span>
                )}
              </div>
            </div>
            {valueObject(basis.assertion.value.qualifiers) && (
              <label className="grid gap-2 text-sm font-medium">
                조건
                <Input
                  disabled={blocked}
                  {...form.register('condition')}
                  aria-invalid={!!form.formState.errors.condition}
                  aria-describedby={
                    form.formState.errors.condition
                      ? `${errorId}-condition`
                      : `${errorId}-condition-hint`
                  }
                />
                <span
                  id={`${errorId}-condition-hint`}
                  className="text-xs font-normal text-muted-foreground"
                >
                  {conditionLine
                    ? `${conditionLine}행에 있는 조건입니다. `
                    : ''}
                  고칠 수 있습니다.
                </span>
              </label>
            )}
            {form.formState.errors.condition && (
              <p role="alert" id={`${errorId}-condition`}>
                {form.formState.errors.condition.message}
              </p>
            )}
            <details className="grid gap-3">
              <summary className="cursor-pointer text-sm text-muted-foreground">
                {attribute
                  ? '속성 이름 · 값 고치기'
                  : '주어 · 목적어 · 관계 고치기'}
              </summary>
              {(['subject', 'object'] as const).map(
                (field: 'subject' | 'object'): JSX.Element | null =>
                  typeof basis.assertion.value[field] === 'string' ? (
                    <label key={field}>
                      {field === 'subject' ? '주어' : '목적어'}
                      <select disabled={blocked} {...form.register(field)}>
                        {basis.assertion.knowledge.machineGraph.entities.map(
                          (
                            entity: (typeof basis.assertion.knowledge.machineGraph.entities)[number],
                          ): JSX.Element => (
                            <option key={entity.id} value={entity.id}>
                              {entity.label}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                  ) : null,
              )}
              <label>
                {attribute ? '속성 이름' : '관계'}
                <input
                  disabled={blocked}
                  {...form.register('label')}
                  aria-invalid={!!form.formState.errors.label}
                  aria-describedby={
                    form.formState.errors.label ? `${errorId}-label` : undefined
                  }
                />
              </label>
              {form.formState.errors.label && (
                <p role="alert" id={`${errorId}-label`}>
                  {form.formState.errors.label.message}
                </p>
              )}
              {attribute &&
                (typeof basis.assertion.value.value === 'number' ||
                  typeof basis.assertion.value.value === 'string') && (
                  <label>
                    속성 값
                    <input
                      disabled={blocked}
                      {...form.register('value')}
                      aria-invalid={!!form.formState.errors.value}
                      aria-describedby={
                        form.formState.errors.value
                          ? `${errorId}-value`
                          : undefined
                      }
                    />
                  </label>
                )}
            </details>
            {form.formState.errors.value && (
              <p role="alert" id={`${errorId}-value`}>
                {form.formState.errors.value.message}
              </p>
            )}
          </form>
        </section>
      </div>
    </WorkspacePage>
  );
}
