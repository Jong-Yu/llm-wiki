import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ChangeEvent, InputEvent, JSX, SubmitEvent } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'react-router';
import { isDocumentPath } from '@contracts/documents.contract';
import { notificationLocation } from '@contracts/notifications.contract';
import { registrationContentOriginsSchema } from '@contracts/registrationDrafts.contract';
import type { RegistrationContentOrigins } from '@contracts/registrationDrafts.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { formatTimestamp } from '@renderer/shared/lib/formatTimestamp';
import { LineComparison } from '@renderer/shared/ui/LineComparison';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { useRouteTitle } from '@renderer/shared/lib/routeTitle';
import { conversionFailureExplanation } from '@renderer/shared/lib/sourceConversionFailure';
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CircleCheckIcon,
  CircleHelpIcon,
  ExternalLinkIcon,
  InfoIcon,
  Maximize2Icon,
  Minimize2Icon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@renderer/shared/lib/cn';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  Alert,
  AlertTitle,
  AlertDescription,
  AlertActions,
  ErrorState,
  Button,
  Hint,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
  Switch,
  Textarea,
} from '@renderer/shared/ui/kit';
import { MetadataPopover } from '@renderer/shared/ui/MetadataPopover';
import {
  contentText,
  originalContentText,
  notificationSession,
} from '../model/notificationView';
import type { NotificationDetail } from '../model/notificationView';
import {
  registrationUnits,
  originalPreviewPage,
} from '../model/registrationUnits';
import type { RegistrationUnit } from '../model/registrationUnits';
import { imageRecoveryUnits } from '../model/imageRecovery';
import { useNotificationWorkflow } from '../model/useNotificationWorkflow';
import { canUseRegistrationContent } from '../model/RegistrationContentSubmission';
import type { ContentDraft } from '../model/RegistrationContentSubmission';
import { OriginalPage } from './OriginalPage';
import { OriginalContent } from './OriginalContent';
import styles from './Notifications.module.scss';

export type NotificationWorkflowProps = {
  scope: SourceConversionScope & { canPrepare: boolean };
  workflowId: string;
  backPath?: string;
  initialTargetDocument?: string;
  onContinued?: (jobId: string) => void;
};
const contentSchema = z.object({
  contents: z.record(z.string(), z.string()),
  blanks: z.array(z.string()),
  target: z.string(),
  contentOrigins: registrationContentOriginsSchema,
});
type ContentValues = z.infer<typeof contentSchema>;

/** 계정·원본이 바뀌는 즉시 이전 폼과 비동기 수명을 분리합니다. */
export function NotificationWorkflow(
  props: NotificationWorkflowProps,
): JSX.Element {
  const key = JSON.stringify([
    notificationSession(props.scope),
    props.workflowId,
  ]);
  return <NotificationWorkflowContent key={key} {...props} />;
}

/** 좁은 칸에서는 원본과 등록할 내용을 위아래로 쌓습니다(시안 CR은 넓은 화면의 좌우 배치). */
const NARROW_WIDTH = 768;

/** 원본과 등록할 내용을 나란히 보며 누락 입력·빈 페이지 확인과 일반 수정을 함께 처리합니다. */
function NotificationWorkflowContent({
  scope,
  workflowId,
  backPath = '/documents',
  initialTargetDocument,
  onContinued,
}: NotificationWorkflowProps): JSX.Element {
  const model = useNotificationWorkflow(scope, workflowId);
  const {
    detail,
    inspection,
    error,
    uncertain,
    phase,
    submitted,
    resuming,
    basis,
    draft,
    restoreDraft,
    scheduleDraft,
  } = model;
  const active = useWorkspaceActivity();
  const continueHere =
    useRef<NotificationWorkflowProps['onContinued']>(undefined);
  // 제출과 초안 정리 중 화면이 바뀌어도 작업 번호는 제출 모델에 남기고 자동 이동만 막습니다.
  useLayoutEffect((): (() => void) => {
    continueHere.current =
      active && detail?.workflow.workflow_id === workflowId
        ? onContinued
        : undefined;
    return (): void => {
      continueHere.current = undefined;
    };
  }, [active, detail?.workflow.workflow_id, workflowId, onContinued]);
  const [compareConflict, setCompareConflict] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const [range, setRange] = useState<'review' | 'all'>('review');
  const [position, setPosition] = useState('');
  const [previewPage, setPreviewPage] = useState(1);
  const [inputError, setInputError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(false);
  const [imageShown, setImageShown] = useState(false);
  const [narrow, setNarrow] = useState(false);
  const frame = useRef<HTMLElement>(null);
  const restoredOnce = useRef(false);
  const formId = useId();
  const helpText =
    '수정한 내용을 포함해 문서 전체를 등록합니다. 그림·도표가 있다면 필요한 내용을 글로 입력해 주세요.';
  const verifiedTarget =
    initialTargetDocument && isDocumentPath(initialTargetDocument)
      ? initialTargetDocument
      : null;
  const form = useForm<ContentValues>({
    resolver: zodResolver(contentSchema),
    defaultValues: {
      contents: {},
      blanks: [],
      target: verifiedTarget ?? '',
      contentOrigins: {},
    },
  });
  const contents = useWatch({ control: form.control, name: 'contents' });
  const blanks = useWatch({ control: form.control, name: 'blanks' });
  const target = useWatch({ control: form.control, name: 'target' });
  const contentOrigins = useWatch({
    control: form.control,
    name: 'contentOrigins',
  });
  const units = useMemo(
    (): RegistrationUnit[] => (detail ? registrationUnits(detail) : []),
    [detail],
  );
  const wholeUnit = units.find(
    (unit: RegistrationUnit): boolean => !!unit.whole_document,
  );
  const pendingUnitKeys = units
    .filter(
      (unit: RegistrationUnit): boolean =>
        !unit.whole_document &&
        (Object.hasOwn(contents, unit.key) || blanks.includes(unit.key)),
    )
    .map((unit: RegistrationUnit): string => unit.key);
  const wholeCorrection = detail?.workflow.pages.some(
    (unit: NotificationDetail['workflow']['pages'][number]): boolean =>
      !!unit.whole_document && !!unit.correction_ref,
  );
  const mixedDrafts =
    !!wholeUnit &&
    (Object.hasOwn(contents, wholeUnit.key) || !!wholeCorrection) &&
    pendingUnitKeys.length > 0;
  // 전체와 구간 초안이 공존할 때, 실제 마지막 수정 정보가 있는 초안만 최근 구간으로 복원합니다.
  const latestDraftKey = draft.restored?.lastEditedUnit;
  const fixedMixedDrafts = mixedDrafts && (submitted || resuming);
  const dirty = !!basis;
  useRouteTitle(`workflow:${workflowId}`, detail?.workflow.title ?? null);

  useEffect((): (() => void) | undefined => {
    if (!draft.ready || restoredOnce.current) return;
    restoredOnce.current = true;
    const restored = draft.restored;
    if (!restored) return;
    let live = true;
    queueMicrotask((): void => {
      if (!live) return;
      form.reset({
        contents: restored.contents,
        blanks: restored.blankUnits,
        target: restored.targetDocument,
        contentOrigins: restored.contentOrigins ?? {},
      });
      const last = restored.lastEditedUnit;
      if (
        last &&
        Object.hasOwn(restored.contents, 'whole_document') &&
        (Object.keys(restored.contents).length > 1 ||
          restored.blankUnits.length > 0) &&
        !restored.submission &&
        (Object.hasOwn(restored.contents, last) ||
          restored.blankUnits.includes(last))
      ) {
        setSelection(last);
        setRange('all');
      }
      restoreDraft(restored);
    });
    return (): void => {
      live = false;
    };
  }, [draft.ready, draft.restored, form, restoreDraft]);

  /** 화면 칸 너비에 따라 좌우/위아래 배치를 고릅니다. 숨긴 화면(너비 0)은 배치를 바꾸지 않습니다. */
  useEffect((): (() => void) | undefined => {
    const node = frame.current;
    if (!node) return;
    const observer = new ResizeObserver((): void => {
      const width = node.clientWidth;
      if (width > 0) setNarrow(width < NARROW_WIDTH);
    });
    observer.observe(node);
    return (): void => observer.disconnect();
  }, []);

  useEffect((): (() => void) | undefined => {
    return scheduleDraft({ contents, blanks, target, contentOrigins });
  }, [contents, blanks, target, contentOrigins, scheduleDraft]);

  /** 빈 페이지는 명시 확인하며, 실제 누락 내용을 비운 채 등록하지 않습니다. */
  async function submit(values: ContentValues): Promise<void> {
    if (!detail) return;
    setInputError(null);
    if (mixedDrafts && !fixedMixedDrafts) return;
    const selectedDrafts: ContentDraft[] = [];
    for (const unit of units) {
      const content =
        values.contents[unit.key] ?? contentText(detail, unit) ?? '';
      const blank = values.blanks.includes(unit.key);
      if (blank)
        selectedDrafts.push({
          ...notificationLocation(unit),
          content: '',
          method: 'blank',
          warnings: values.contentOrigins[unit.key]?.warnings ?? [],
        });
      else if (
        Object.hasOwn(values.contents, unit.key) &&
        (unit.inputRequired ||
          content !== (basis?.contents[unit.key] ?? contentText(detail, unit)))
      )
        selectedDrafts.push({
          ...notificationLocation(unit),
          content,
          method: values.contentOrigins[unit.key]?.method ?? 'manual',
          warnings: values.contentOrigins[unit.key]?.warnings ?? [],
        });
      if (
        unit.needsReview &&
        (!content.trim() ||
          (unit.inputRequired && !Object.hasOwn(values.contents, unit.key))) &&
        !blank &&
        !resuming &&
        !submitted
      ) {
        setInputError(
          `${unit.label}의 내용을 입력하거나 실제로 빈 페이지인지 확인해 주세요.`,
        );
        setSelection(unit.key);
        return;
      }
    }
    const targetDocument =
      detail.workflow.target_document ?? verifiedTarget ?? values.target.trim();
    const jobId = await model.submit(
      selectedDrafts,
      targetDocument,
      values,
      (message: string): void => {
        setInputError(`${message} 입력을 수정하거나 다시 시도해 주세요.`);
      },
    );
    if (jobId) {
      try {
        // 이전 버전의 고정 제출에 포함되지 않은 구간 초안은 완료 뒤에도 지우지 않습니다.
        if (!fixedMixedDrafts) await model.clearDraft('registered');
      } catch {
        setInputError(
          '등록은 이어지고 있습니다. 이 기기의 초안 정리는 다시 확인해 주세요.',
        );
      }
      continueHere.current?.(jobId);
    }
  }

  const workflow = detail?.workflow;
  const visible =
    range === 'all'
      ? units
      : units.filter((unit: RegistrationUnit): boolean => unit.needsReview);
  const selected =
    units.find((unit: RegistrationUnit): boolean => unit.key === selection) ??
    visible[0] ??
    units[0];
  const wholePreview = !!selected?.whole_document && !!detail?.sourcePageCount;
  const referenceUnit = !!wholeUnit && !!selected && !selected.whole_document;
  const previewTotal = detail?.sourcePageCount ?? 0;
  const visualFormat = detail?.source_format;
  const visualPreview =
    !!visualFormat && !['pdf', 'md', 'txt'].includes(visualFormat);
  const visualPage =
    detail && selected ? originalPreviewPage(detail, selected) : undefined;
  const index = visible.findIndex(
    (unit: RegistrationUnit): boolean => unit.key === selected?.key,
  );
  const reviewing = workflow?.state === 'review' && !workflow.blocked_reason;
  const resumable =
    !!workflow &&
    !workflow.blocked_reason &&
    (['approved', 'failed', 'stopped'].includes(workflow.state) ||
      (workflow.state === 'claimed' &&
        workflow.execution?.device_id === inspection?.deviceId));
  const changed =
    !!basis &&
    basis.revision !== workflow?.revision &&
    (model.conflict || (!submitted && !resuming));
  const supported = !!detail && canUseRegistrationContent(detail);
  const writable =
    !!reviewing &&
    scope.canPrepare &&
    draft.ready &&
    !phase &&
    !submitted &&
    !resuming &&
    !uncertain &&
    !error &&
    !changed &&
    supported;
  const targetDocument =
    workflow?.target_document ?? verifiedTarget ?? target.trim();
  const recoveryUnits = imageRecoveryUnits(detail);
  const recoveryBlockedByDraft =
    Object.keys(contents).length > 0 || blanks.length > 0;
  const canRecoverImages =
    writable &&
    !draft.pending &&
    !recoveryBlockedByDraft &&
    recoveryUnits.length > 0 &&
    !!inspection?.ready;
  const lastFailure =
    workflow && ['failed', 'stopped'].includes(workflow.state)
      ? detail?.events.findLast(
          (event: NotificationDetail['events'][number]): boolean =>
            event.kind === 'failed' || event.kind === 'stopped',
        )
      : undefined;
  const conversionIssue = conversionFailureExplanation([
    ...(reviewing ? (detail?.conversion?.manifest.warnings ?? []) : []),
    ...(lastFailure?.details?.diagnostic_codes ?? []),
  ]);
  const missingContent = !!detail && units.length === 0;
  const contentIssue = conversionIssue
    ? `${conversionIssue.body} ${conversionIssue.next}`
    : missingContent
      ? '보관된 변환 내용이 없습니다. 이 기록에는 구체적인 원인이 남아 있지 않습니다. 원본과 실행 기록을 확인해 주세요.'
      : workflow?.state === 'failed'
        ? '문서 등록이 중단됐지만 이 기록에는 구체적인 실패 원인이 없습니다. 보관된 내용은 유지했습니다. 실행 기록을 확인해 주세요.'
        : workflow?.state === 'stopped'
          ? '문서 등록이 중단된 상태입니다. 보관된 내용을 확인하고 등록을 이어갈 수 있습니다.'
          : reviewing &&
              detail?.conversion?.manifest.warnings.includes(
                'picture_content_not_read',
              )
            ? '그림의 내용을 문자로 읽지 못했습니다. 변환된 문자는 아래에 표시했습니다. 원본과 대조해 누락된 내용을 보완해 주세요.'
            : reviewing && detail?.conversion?.manifest.complete === false
              ? '원본의 일부만 문자로 변환됐습니다. 보관된 내용을 원본과 대조해 누락된 부분을 보완해 주세요.'
              : null;
  const lastPosition = units.reduce(
    (last: number, unit: RegistrationUnit): number =>
      Math.max(last, unit.page ?? unit.position),
    0,
  );
  const canContinue =
    scope.canPrepare &&
    draft.ready &&
    !phase &&
    !uncertain &&
    !error &&
    !changed &&
    (!mixedDrafts || fixedMixedDrafts) &&
    isDocumentPath(targetDocument) &&
    !!inspection?.ready &&
    ((reviewing && supported) || (resumable && !missingContent));
  // 단추가 왜 눌리지 않는지 항상 보이는 줄에 밝힙니다. 이전에는 화면 아래에 가려 이유 없이 막힌 것처럼 보였습니다.
  const readinessBlocker =
    model.readinessError ??
    (inspection && !inspection.ready ? inspection.blockers.join(' ') : null);
  const continueBlocker =
    canContinue ||
    phase ||
    submitted ||
    resuming ||
    !detail ||
    error ||
    changed ||
    mixedDrafts ||
    !((reviewing && supported) || (resumable && !missingContent))
      ? null
      : !scope.canPrepare
        ? '문서 쓰기 권한이 없어 등록을 이어갈 수 없습니다.'
        : readinessBlocker
          ? readinessBlocker
          : !inspection
            ? 'AI 실행 준비를 확인하고 있습니다. 잠시 뒤에도 그대로면 오른쪽 위 새로고침을 눌러 주세요.'
            : !draft.ready
              ? '이 기기의 초안을 확인하고 있습니다. 잠시 뒤에도 그대로면 오른쪽 위 새로고침을 눌러 주세요.'
              : (reviewing || resumable) && !isDocumentPath(targetDocument)
                ? '아래에 문서 저장 이름(.md)을 입력해 주세요.'
                : null;
  const status =
    inputError ??
    error ??
    (fixedMixedDrafts
      ? workflow?.state === 'complete'
        ? '문서 등록이 완료되었습니다. 이전에 제출하지 않은 개별 구간 초안은 이 기기에 보존되어 있습니다.'
        : '이전에 제출한 문서 전체 내용으로 등록을 이어갑니다. 개별 구간 초안은 제출 내용을 바꾸지 않으며 완료 뒤에도 이 기기에 보존합니다.'
      : mixedDrafts
        ? latestDraftKey &&
          (latestDraftKey === wholeUnit?.key ||
            pendingUnitKeys.includes(latestDraftKey))
          ? `가장 최근에 고친 ${latestDraftKey === wholeUnit?.key ? '전체' : '구간'} 초안${draft.restoredAt ? ' (' + formatTimestamp(draft.restoredAt) + ')' : ''}을 열었습니다. 두 초안을 확인해 주세요.`
          : '문서 전체와 개별 구간의 초안이 함께 저장됐습니다. 구간 수정을 전체에 반영한 뒤 구간 초안을 취소해 주세요.'
        : workflow?.blocked_reason
          ? '원본 또는 변환 내용이 바뀌었습니다. 입력은 보존되어 있습니다.'
          : changed
            ? '편집 중 다른 변경이 저장되었습니다. 초안을 보존했으니 최신 내용과 비교해 주세요.'
            : phase === 'saving'
              ? '수정한 내용을 저장하고 있습니다…'
              : phase === 'confirming'
                ? '등록할 내용을 확인하고 있습니다…'
                : phase === 'continuing'
                  ? '문서 등록을 이어가고 있습니다…'
                  : phase === 'recovering'
                    ? '개인 AI가 그림 속 문자를 복구하고 있습니다…'
                    : reviewing
                      ? (model.recoveryMessage ??
                        contentIssue ??
                        '원본과 등록할 내용을 대조하고 필요한 부분을 수정해 주세요.')
                      : workflow?.state === 'complete'
                        ? '문서 등록이 완료되었습니다.'
                        : (contentIssue ??
                          '완료되지 않은 작업부터 문서 등록을 이어갑니다.'));

  /** 위치 선택은 화면만 바꾸고 실행이나 저장을 시작하지 않습니다. */
  function select(unit: RegistrationUnit | undefined): void {
    if (unit) {
      setSelection(unit.key);
      setPosition('');
    }
  }

  /** 전체 입력을 시작하기 전에는 남아 있는 구간 초안도 원래 위치에 합쳐 보여줍니다. */
  function displayedContent(unit: RegistrationUnit): string {
    if (Object.hasOwn(contents, unit.key)) return contents[unit.key] ?? '';
    if (!detail) return '';
    const overrides = { ...contents };
    for (const key of blanks) overrides[key] = '';
    return (
      contentText(detail, unit, unit.whole_document ? overrides : undefined) ??
      ''
    );
  }

  /** 화면에 합친 구간 초안은 첫 전체 편집 때만 전체 초안으로 옮깁니다. */
  function changeContent(value: string): void {
    if (!selected || referenceUnit || !writable) return;
    model.beginEdit(selected);
    if (
      selected.whole_document &&
      !Object.hasOwn(contents, selected.key) &&
      !wholeCorrection
    ) {
      const nextContents = { ...contents, [selected.key]: value };
      for (const key of pendingUnitKeys) delete nextContents[key];
      form.setValue('contents', nextContents, { shouldDirty: true });
      form.setValue(
        'blanks',
        blanks.filter((key: string): boolean => !pendingUnitKeys.includes(key)),
        { shouldDirty: true },
      );
    } else {
      form.setValue(`contents.${selected.key}`, value, { shouldDirty: true });
    }
    const origin = contentOrigins[selected.key];
    if (origin)
      form.setValue(
        `contentOrigins.${selected.key}`,
        { ...origin, method: 'manual' },
        { shouldDirty: true },
      );
    setInputError(null);
  }

  /** 명시적으로 받은 복구 결과를 초안에만 반영하고 사용자의 수정이나 빈 구간 선택은 덮지 않습니다. */
  async function recoverImages(): Promise<void> {
    if (!canRecoverImages || !detail) return;
    const before = JSON.stringify(form.getValues());
    const result = await model.recoverImages();
    if (!result) return;
    if (
      JSON.stringify(form.getValues()) !== before ||
      result.units.some(
        (unit: (typeof result.units)[number]): boolean =>
          !recoveryUnits.includes(unit.unit_id),
      )
    ) {
      setInputError(
        '편집 내용 또는 복구 대상이 바뀌어 결과를 적용하지 않았습니다. 기존 내용은 유지했습니다.',
      );
      return;
    }
    const nextContents = { ...form.getValues('contents') };
    const nextOrigins: RegistrationContentOrigins = {
      ...form.getValues('contentOrigins'),
    };
    for (const unit of result.units) {
      const key = `unit:${unit.unit_id}`;
      const warnings = [
        ...new Set([
          ...result.warnings,
          ...unit.warnings,
          `ai_image_recovery_provider=${result.provider};model=${result.model ?? 'unspecified'}`,
        ]),
      ];
      if (warnings.length > 100) {
        setInputError(
          '복구 결과의 확인 사항이 저장 한도를 넘어 적용하지 않았습니다. 기존 내용은 유지했습니다.',
        );
        return;
      }
      nextContents[key] = unit.content;
      nextOrigins[key] = { method: 'ocr', warnings };
    }
    model.beginEdit(undefined);
    form.setValue('contents', nextContents, { shouldDirty: true });
    form.setValue('contentOrigins', nextOrigins, { shouldDirty: true });
    setSelection(result.units[0] ? `unit:${result.units[0].unit_id}` : null);
    setRange('review');
    setInputError(null);
  }

  /** 사용자가 전체 초안에 반영한 것을 확인한 뒤 해당 구간의 로컬 초안만 취소합니다. */
  function discardUnitDraft(): void {
    if (!selected || !referenceUnit || !mixedDrafts || !writable) return;
    model.beginEdit(selected);
    const nextContents = { ...contents };
    delete nextContents[selected.key];
    const nextOrigins = { ...contentOrigins };
    delete nextOrigins[selected.key];
    form.setValue('contentOrigins', nextOrigins, { shouldDirty: true });
    form.setValue('contents', nextContents, { shouldDirty: true });
    form.setValue(
      'blanks',
      blanks.filter((key: string): boolean => key !== selected.key),
      { shouldDirty: true },
    );
  }

  const confirming =
    phase === 'confirming' || (uncertain && phase === 'loading');
  const showConflict = changed && !!detail && !!selected;
  const canRewrite =
    showConflict &&
    compareConflict &&
    model.conflict &&
    reviewing &&
    scope.canPrepare &&
    !uncertain &&
    !error;
  // 저장 상태는 위쪽 배너에서 알립니다. 아래쪽에는 대조 안내와 입력 오류만 남깁니다.
  const showGuide =
    (confirming || showConflict) && !inputError && !workflow?.blocked_reason;
  const statusError =
    !showGuide &&
    (!!inputError || !!error || changed || !!workflow?.blocked_reason);
  const tone = statusError
    ? 'bg-destructive-soft'
    : phase && !showGuide
      ? 'bg-muted'
      : reviewing && contentIssue
        ? 'bg-info-soft'
        : 'bg-muted/60';
  const blankChecked = !!selected && blanks.includes(selected.key);
  const showBlank = !!selected?.canBeBlank && !referenceUnit;
  const reviewCount = units.filter(
    (unit: RegistrationUnit): boolean => unit.needsReview,
  ).length;
  const recoveryControl =
    recoveryUnits.length > 0 || phase === 'recovering' ? (
      <div className="pointer-events-none absolute inset-x-0 bottom-7 flex justify-center">
        {phase === 'recovering' ? (
          <Button
            size="sm"
            variant="outline"
            className="pointer-events-auto bg-background shadow-md"
            onClick={(): void => {
              void model.cancelRecovery();
            }}
          >
            그림 문자 복구 취소
          </Button>
        ) : (
          <Hint
            label={
              recoveryBlockedByDraft
                ? '편집한 내용이 있어 복구를 시작하지 않습니다. 현재 초안을 먼저 확인해 주세요.'
                : '문제가 있는 그림을 사용 중인 개인 AI에 전달합니다. 결과는 초안에만 반영됩니다.'
            }
          >
            <span className="pointer-events-auto">
              <Button
                size="sm"
                variant="outline"
                className="bg-background shadow-md"
                disabled={!canRecoverImages}
                onClick={(): void => {
                  void recoverImages();
                }}
              >
                <SparklesIcon />
                그림 글자 AI로 읽기
              </Button>
            </span>
          </Hint>
        )}
      </div>
    ) : null;
  const remoteRun =
    (workflow?.state === 'claimed' || workflow?.state === 'running') &&
    !!workflow.execution?.device_id &&
    !!inspection?.deviceId &&
    workflow.execution.device_id !== inspection.deviceId;
  const originalHref = workflow
    ? `/source?${new URLSearchParams({ sourceId: workflow.source_ref.source_id, version: workflow.source_ref.source_version })}`
    : undefined;
  const savedDraft =
    draft.status === '수정한 내용은 이 기기에 자동 저장됩니다.' ||
    draft.status === '이 기기에 초안 저장됨';
  const footer = !workflow?.target_document && !verifiedTarget && reviewing;
  const originalPane = (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col bg-muted/50"
      aria-label="원본"
    >
      <div className="flex h-11 shrink-0 items-center gap-3 border-b px-4 text-sm">
        <span className="min-w-0 truncate font-medium">
          원본{selected ? ` · ${selected.label}` : ''}
        </span>
        <span className="ml-auto flex items-center gap-1">
          {showBlank && selected ? (
            <span className="mr-2 flex items-center gap-2">
              <Switch
                id="registration-blank"
                aria-label={
                  selected.page
                    ? '원본에서 빈 페이지입니다'
                    : '내용이 없는 구간입니다'
                }
                checked={blankChecked}
                disabled={!writable}
                onCheckedChange={(checked: boolean): void => {
                  model.beginEdit(selected);
                  form.setValue(
                    'blanks',
                    checked
                      ? [...blanks, selected.key]
                      : blanks.filter(
                          (key: string): boolean => key !== selected.key,
                        ),
                    { shouldDirty: true },
                  );
                }}
              />
              <Label htmlFor="registration-blank" className="font-normal">
                {selected.page ? '빈 쪽' : '빈 구간'}
              </Label>
            </span>
          ) : null}
          {originalHref && (
            <Hint label="원본 열기">
              <Button
                variant="ghost"
                size="icon-sm"
                className="text-muted-foreground"
                asChild
              >
                <Link
                  to={originalHref}
                  aria-label="원본 열기"
                  state={{
                    workflowReturnTo: `/documents?workflowId=${workflowId}`,
                  }}
                >
                  <ExternalLinkIcon />
                </Link>
              </Button>
            </Hint>
          )}
          <Hint label={zoom ? '너비 맞춤' : '크게 보기'}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={zoom ? '너비 맞춤' : '크게 보기'}
              aria-pressed={zoom}
              disabled={!imageShown}
              onClick={(): void => setZoom(!zoom)}
            >
              {zoom ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          </Hint>
        </span>
      </div>
      <div className="relative m-4 min-h-0 flex-1">
        {blankChecked ? (
          <div className="grid h-full place-items-center rounded-md border border-border bg-background text-sm text-muted-foreground shadow-sm">
            (빈 쪽으로 표시함)
          </div>
        ) : visualPreview && visualFormat ? (
          <OriginalContent
            scope={scope}
            workflowId={workflowId}
            sourceFormat={visualFormat}
            page={visualPage}
            zoom={zoom}
            onAvailable={setImageShown}
            onAccessLost={model.invalidate}
          />
        ) : selected?.page || wholePreview ? (
          <OriginalPage
            key={`${selected?.key}:${wholePreview ? previewPage : selected?.page}`}
            scope={scope}
            workflowId={workflowId}
            page={wholePreview ? previewPage : (selected?.page ?? 1)}
            zoom={zoom}
            onAvailable={setImageShown}
            onAccessLost={model.invalidate}
          />
        ) : (
          <div className="h-full overflow-auto rounded-md border border-border bg-background p-6 shadow-sm">
            <p className="mb-3 text-xs font-medium text-muted-foreground">
              {selected?.whole_document ? '원본 문서' : '변환 당시 내용'}
            </p>
            <pre className="font-mono text-sm leading-6 break-words whitespace-pre-wrap">
              {selected && detail
                ? (originalContentText(detail, selected) ??
                  '문자로 변환하지 못했습니다. 원본을 확인하고 등록할 내용을 입력해 주세요.')
                : detail
                  ? '보관된 변환 내용이 없습니다. 원본 파일을 열어 확인할 수 있습니다.'
                  : '원본을 불러오고 있습니다…'}
            </pre>
          </div>
        )}
        {recoveryControl}
      </div>
    </section>
  );
  const contentPane = (
    <section
      className="flex h-full min-h-0 min-w-0 flex-col"
      aria-label="등록할 내용"
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b px-4 text-sm">
        <label htmlFor="registration-content" className="font-medium">
          등록할 내용
        </label>
        {referenceUnit && (
          <span className="text-xs text-muted-foreground">
            구간별 내용은 참고용입니다. 수정은 문서 전체에서 이어가세요.
          </span>
        )}
        {referenceUnit &&
          mixedDrafts &&
          pendingUnitKeys.includes(selected.key) && (
            <Hint label="이 구간의 초안 취소">
              <Button
                variant="ghost"
                size="icon-sm"
                className="ml-auto"
                aria-label="이 구간의 초안 취소"
                disabled={!writable}
                onClick={discardUnitDraft}
              >
                <RotateCcwIcon />
              </Button>
            </Hint>
          )}
      </div>
      {detail && selected ? (
        blankChecked ? (
          <div className="m-4 grid flex-1 place-items-center rounded-md border border-dashed border-border text-sm text-muted-foreground">
            이 {selected.page ? '쪽' : '구간'}은 ‘빈 쪽’으로 등록합니다.
          </div>
        ) : (
          <Textarea
            id="registration-content"
            className="m-4 w-auto min-h-0 flex-1 resize-none font-mono text-sm leading-6"
            value={displayedContent(selected)}
            readOnly={!writable || referenceUnit}
            aria-label={`${selected.label} 등록할 내용`}
            placeholder="변환된 문자가 없습니다. 원본을 보며 등록할 내용을 입력해 주세요. 그림·도표가 있다면 필요한 내용을 글로 적어 주세요."
            // 같은 문자를 다시 입력한 것도 명시 입력으로 기록하려고 값이 같아도 오는 input 사건을 씁니다.
            onChange={(): void => {}}
            onInput={(event: InputEvent<HTMLTextAreaElement>): void => {
              changeContent(event.currentTarget.value);
            }}
          />
        )
      ) : (
        <div
          className="m-4 grid flex-1 place-items-center rounded-md border border-dashed border-border p-4 text-center text-sm text-muted-foreground"
          role="status"
        >
          {detail
            ? '표시할 변환 내용이 없습니다. 위의 원인과 다음 행동을 확인해 주세요.'
            : error
              ? '문서 접근 상태를 다시 확인해 주세요.'
              : '등록할 내용을 불러오고 있습니다…'}
        </div>
      )}
    </section>
  );
  if (!detail && error)
    return (
      <div
        className="p-6"
        data-workflow-detail={workflowId}
        aria-label="문서 내용 확인"
        role="region"
      >
        <ErrorState
          title="내용 확인 정보를 불러오지 못했습니다"
          description={error}
          onRetry={(): void => {
            void model.load();
            void model.inspect();
          }}
        />
      </div>
    );
  return (
    <section
      ref={frame}
      className="flex h-full min-h-0 flex-col overflow-hidden bg-background"
      aria-label="문서 내용 확인"
      aria-busy={!!phase}
      data-workflow-detail={workflowId}
    >
      <h1 className="sr-only">{workflow?.title ?? '문서 내용 확인'}</h1>
      <HeaderActions>
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label="이 화면 설명">
              <CircleHelpIcon />
            </Button>
          </PopoverTrigger>
          <PopoverContent className="grid gap-2 text-sm">
            <p>
              원본 일부만 글자로 바뀌었습니다. 원본과 비교해 빠진 부분을 채우면
              문서 전체를 등록합니다.
            </p>
            <p className="text-muted-foreground">{helpText}</p>
            {visualFormat &&
            ['docx', 'xlsx', 'pptx', 'ppt'].includes(visualFormat) ? (
              <p className="text-muted-foreground">
                원본 미리보기의 글꼴·배치는 원본 앱과 다를 수 있습니다.
              </p>
            ) : null}
          </PopoverContent>
        </Popover>
        {(reviewing || resumable || remoteRun) && !missingContent ? (
          <Button
            type="submit"
            form={formId}
            disabled={!canContinue}
            aria-description={helpText}
          >
            {fixedMixedDrafts
              ? '제출한 전체 내용으로 등록 계속'
              : '이 내용으로 등록 계속'}
          </Button>
        ) : missingContent ? (
          <Button variant="outline" asChild>
            <Link to={backPath}>실행 상태 확인</Link>
          </Button>
        ) : null}
      </HeaderActions>
      <form
        id={formId}
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
          void form.handleSubmit(submit)(event);
        }}
      >
        {detail &&
          (showConflict || confirming || uncertain || !scope.canPrepare) && (
            <div className="max-h-[40%] shrink-0 overflow-auto px-4 py-3">
              {showConflict ? (
                <Alert variant="destructive">
                  <TriangleAlertIcon />
                  <AlertTitle>
                    다른 변경이 먼저 등록할 내용을 수정했습니다
                  </AlertTitle>
                  <AlertDescription>
                    {error ?? '편집 중 다른 변경이 저장되었습니다.'} 내 입력은
                    그대로 남아 있습니다.
                    {canRewrite && (
                      <p>
                        다시 작성하면 이 문서의 모든 구간 초안을 이 기기에서
                        지우고 최신 내용을 엽니다. 필요한 입력은 먼저 복사해
                        주세요.
                      </p>
                    )}
                  </AlertDescription>
                  <AlertActions>
                    <Button
                      size="sm"
                      aria-expanded={compareConflict}
                      onClick={(): void => setCompareConflict(!compareConflict)}
                    >
                      {compareConflict ? '비교 닫기' : '최신 내용과 비교'}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={(): void => {
                        void navigator.clipboard
                          .writeText(displayedContent(selected))
                          .catch((): void =>
                            setInputError(
                              '입력을 복사하지 못했습니다. 등록할 내용을 직접 복사해 주세요.',
                            ),
                          );
                      }}
                    >
                      내 입력 복사
                    </Button>
                  </AlertActions>
                </Alert>
              ) : !scope.canPrepare ? (
                <Alert>
                  <InfoIcon />
                  <AlertTitle>등록할 내용 수정 권한이 없습니다</AlertTitle>
                  <AlertDescription>
                    읽기만 할 수 있습니다. 설정에서 권한을 확인해 주세요.
                  </AlertDescription>
                  <AlertActions>
                    <Button variant="outline" size="sm" asChild>
                      <Link to="/settings">설정 열기</Link>
                    </Button>
                  </AlertActions>
                </Alert>
              ) : (
                <Alert variant="warning">
                  <InfoIcon />
                  <AlertTitle>
                    {confirming
                      ? '등록할 내용 저장 결과를 서버에서 확인하고 있습니다'
                      : '등록할 내용의 저장 결과를 확인해야 합니다'}
                  </AlertTitle>
                  <AlertActions>
                    <Button
                      size="sm"
                      disabled={!!phase}
                      variant="outline"
                      onClick={(): void => {
                        void model.load();
                      }}
                    >
                      <RefreshCwIcon
                        className={confirming ? 'animate-spin' : undefined}
                      />
                      {confirming ? '확인하는 중' : '결과 다시 확인'}
                    </Button>
                  </AlertActions>
                </Alert>
              )}
              {compareConflict && showConflict && (
                <LineComparison
                  key={selected.key}
                  left={contentText(detail, selected) ?? ''}
                  right={displayedContent(selected)}
                  leftTitle="최신 내용"
                  rightTitle="내 입력"
                />
              )}
            </div>
          )}
        <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-1">
          <nav
            className="flex items-center rounded-md border border-border shadow-sm"
            aria-label="문서 내용 탐색"
          >
            <Button
              variant="ghost"
              size="icon-sm"
              className="rounded-r-none"
              aria-label="이전 확인 페이지"
              disabled={
                (wholePreview ? previewPage <= 1 : index <= 0) || !!phase
              }
              onClick={(): void => {
                if (wholePreview) setPreviewPage(previewPage - 1);
                else select(visible[index - 1]);
              }}
            >
              <ChevronLeftIcon />
            </Button>
            <MetadataPopover
              control
              segment
              prefix={
                range === 'review' && !wholePreview && reviewCount > 0 ? (
                  <>
                    <TriangleAlertIcon className="size-4 shrink-0 text-warning" />
                    <span>
                      확인 필요{' '}
                      <b className="tabular-nums">
                        {index + 1} / {visible.length}
                      </b>
                    </span>
                  </>
                ) : undefined
              }
              label={
                wholePreview
                  ? `원본 ${previewPage} / ${previewTotal}페이지`
                  : (selected?.label ?? '불러오는 중')
              }
              popoverLabel="페이지 선택"
              disabled={!!phase || !selected}
            >
              {(close: () => void): JSX.Element => (
                <div className={styles.pagePicker}>
                  <div className={styles.pickerHeading}>
                    <strong>위치 선택</strong>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="페이지 선택 닫기"
                      onClick={close}
                    >
                      <XIcon />
                    </Button>
                  </div>
                  <label>
                    {selected?.page || wholePreview
                      ? '페이지 번호'
                      : '내용 순서'}
                    <div className={styles.pickerJump}>
                      <input
                        type="number"
                        min={1}
                        max={wholePreview ? previewTotal : lastPosition}
                        aria-label="이동할 위치"
                        value={position}
                        placeholder={String(
                          wholePreview
                            ? previewPage
                            : (selected?.page ?? selected?.position ?? 1),
                        )}
                        onChange={(
                          event: ChangeEvent<HTMLInputElement>,
                        ): void => setPosition(event.target.value)}
                      />
                      <span>
                        / {wholePreview ? previewTotal : lastPosition}
                      </span>
                      <Button
                        size="sm"
                        disabled={
                          !position ||
                          (wholePreview
                            ? !(
                                Number.isInteger(Number(position)) &&
                                Number(position) >= 1 &&
                                Number(position) <= previewTotal
                              )
                            : !units.some(
                                (unit: RegistrationUnit): boolean =>
                                  (unit.page ?? unit.position) ===
                                  Number(position),
                              ))
                        }
                        onClick={(): void => {
                          if (wholePreview) {
                            setPreviewPage(Number(position));
                            setPosition('');
                            close();
                            return;
                          }
                          const unit = units.find(
                            (entry: RegistrationUnit): boolean =>
                              (entry.page ?? entry.position) ===
                              Number(position),
                          );
                          if (unit) {
                            setRange('all');
                            select(unit);
                            close();
                          }
                        }}
                      >
                        이동
                      </Button>
                    </div>
                  </label>
                  {!wholePreview && units.length > 1 && (
                    <label>
                      탐색 범위
                      <select
                        aria-label="탐색 범위"
                        value={range}
                        onChange={(
                          event: ChangeEvent<HTMLSelectElement>,
                        ): void => {
                          setRange(
                            event.target.value === 'all' ? 'all' : 'review',
                          );
                          setSelection(null);
                        }}
                      >
                        <option value="review">확인 필요</option>
                        <option value="all">전체</option>
                      </select>
                    </label>
                  )}
                  <span>
                    {wholePreview ? previewTotal : visible.length}개{' '}
                    {range === 'review' ? '확인 대상' : '내용 구간'}
                  </span>
                </div>
              )}
            </MetadataPopover>
            <Button
              variant="ghost"
              size="icon-sm"
              className="rounded-l-none"
              aria-label="다음 확인 페이지"
              disabled={
                (wholePreview
                  ? previewPage >= previewTotal
                  : index < 0 || index >= visible.length - 1) || !!phase
              }
              onClick={(): void => {
                if (wholePreview) setPreviewPage(previewPage + 1);
                else select(visible[index + 1]);
              }}
            >
              <ChevronRightIcon />
            </Button>
          </nav>
          <span className="ml-auto flex items-center gap-2 text-sm text-muted-foreground">
            {phase === 'discarding' ? (
              <span>수정 취소 중…</span>
            ) : !writable && detail && !phase && savedDraft ? (
              <span>읽기 전용</span>
            ) : savedDraft ? (
              <>
                <CircleCheckIcon className="size-4 text-success" />
                <span>
                  {draft.status === '이 기기에 초안 저장됨'
                    ? draft.status
                    : '자동 저장됨'}
                </span>
              </>
            ) : (
              <span>{draft.status}</span>
            )}
            {dirty && ((!submitted && !resuming) || canRewrite) && (
              <Button
                variant="outline"
                size="sm"
                disabled={!!phase}
                onClick={(): void => {
                  void model
                    .clearDraft('discarded')
                    .then((): void => {
                      setCompareConflict(false);
                      setInputError(null);
                      form.reset({
                        contents: {},
                        blanks: [],
                        target,
                        contentOrigins: {},
                      });
                    })
                    .catch((cause: unknown): void =>
                      setInputError(
                        cause instanceof Error
                          ? cause.message
                          : '초안 취소를 확인하지 못했습니다.',
                      ),
                    );
                }}
              >
                {canRewrite ? '초안 버리고 다시 작성' : '수정 취소'}
              </Button>
            )}
            <Hint label={uncertain ? '저장 결과 확인' : '상태 다시 확인'}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={uncertain ? '저장 결과 확인' : '상태 다시 확인'}
                disabled={!!phase}
                onClick={(): void => {
                  void model.load();
                  void model.inspect();
                  if (!draft.ready) draft.reload();
                }}
              >
                <RefreshCwIcon />
              </Button>
            </Hint>
          </span>
        </div>
        {(!blankChecked ||
          inputError ||
          error ||
          mixedDrafts ||
          remoteRun ||
          phase ||
          changed ||
          workflow?.blocked_reason) && (
          <div
            className={cn(
              'flex min-h-10 shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2 text-sm',
              remoteRun && 'bg-info-soft',
              tone,
            )}
            role="status"
            aria-live="polite"
            data-error={statusError}
          >
            <InfoIcon className="size-4 shrink-0" />
            <span className="min-w-0">
              {remoteRun && !inputError && !error
                ? '다른 PC에서 등록을 실행 중이라 읽기만 할 수 있습니다.'
                : showGuide
                  ? (contentIssue ?? '원본과 등록할 내용을 대조해 주세요.')
                  : detail
                    ? status
                    : (error ?? '원본과 보관한 내용을 불러오고 있습니다.')}
            </span>
            {mixedDrafts && wholeUnit && (
              <Button
                size="sm"
                className="ml-auto"
                variant="outline"
                onClick={(): void => {
                  const unit = referenceUnit
                    ? wholeUnit
                    : units.find((candidate: RegistrationUnit): boolean =>
                        pendingUnitKeys.includes(candidate.key),
                      );
                  setRange('all');
                  select(unit);
                }}
              >
                {referenceUnit ? '전체 초안 보기' : '구간 초안 보기'}
              </Button>
            )}
            {recoveryUnits.length > 0 &&
              phase !== 'recovering' &&
              !mixedDrafts && (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  disabled={!canRecoverImages}
                  onClick={(): void => {
                    void recoverImages();
                  }}
                >
                  AI로 나머지 읽기
                </Button>
              )}
          </div>
        )}
        {continueBlocker && scope.canPrepare && (
          <p
            role="alert"
            className="flex min-h-10 shrink-0 items-center gap-2 border-b bg-destructive-soft px-4 py-2 text-sm"
          >
            <TriangleAlertIcon className="size-4 shrink-0 text-destructive" />
            <span className="min-w-0">
              ‘이 내용으로 등록 계속’을 아직 누를 수 없습니다. {continueBlocker}{' '}
              {readinessBlocker && (
                <Link className="underline" to="/settings">
                  AI 연결 설정
                </Link>
              )}
            </span>
          </p>
        )}
        <ResizablePanelGroup
          key={narrow ? 'vertical' : 'horizontal'}
          orientation={narrow ? 'vertical' : 'horizontal'}
          className="min-h-0 flex-1"
        >
          <ResizablePanel defaultSize="50%" minSize="20%">
            {originalPane}
          </ResizablePanel>
          <ResizableHandle className={narrow ? 'h-px w-full' : undefined} />
          <ResizablePanel defaultSize="50%" minSize="20%">
            {contentPane}
          </ResizablePanel>
        </ResizablePanelGroup>
        {footer && (
          <div className="flex shrink-0 flex-wrap items-center gap-3 border-t px-4 py-3 text-sm">
            {!workflow?.target_document && !verifiedTarget && reviewing && (
              <label className="flex items-center gap-2">
                문서 저장 이름
                <Input
                  {...form.register('target')}
                  className="h-8 w-56"
                  disabled={!writable}
                  placeholder="문서 이름.md"
                  onChange={(event: ChangeEvent<HTMLInputElement>): void => {
                    model.beginEdit(undefined);
                    form.setValue('target', event.target.value, {
                      shouldDirty: true,
                    });
                  }}
                />
              </label>
            )}
          </div>
        )}
      </form>
    </section>
  );
}
