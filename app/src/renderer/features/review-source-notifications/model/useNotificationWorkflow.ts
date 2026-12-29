import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  NotificationInspectionResult,
  NotificationRecoverImagesResult,
} from '@contracts/notifications.contract';
import type { RegistrationPreview } from '@contracts/analysis.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import { registrationDraftSchema } from '@contracts/registrationDrafts.contract';
import type {
  RegistrationDraft,
  RegistrationContentOrigins,
} from '@contracts/registrationDrafts.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  notificationsApi,
  registrationPreviewApi,
} from '../api/notifications.api';
import {
  notificationAccessLost,
  notificationSession,
  contentText,
  notificationRequestId,
} from './notificationView';
import type { NotificationDetail } from './notificationView';
import type { RegistrationUnit } from './registrationUnits';
import { useRegistrationDraft } from './useRegistrationDraft';
import {
  RegistrationContentSubmission,
  RegistrationRevisionConflict,
} from './RegistrationContentSubmission';
import type {
  ContentDraft,
  SubmissionPhase,
  RegistrationSubmissionSnapshot,
  UpdateConfirmation,
} from './RegistrationContentSubmission';

type Inspection = Extract<NotificationInspectionResult, { ok: true }>['data'];
export type Phase =
  | 'loading'
  | 'recovering'
  | 'discarding'
  | SubmissionPhase
  | null;
type ImageRecoveryData = Extract<
  NotificationRecoverImagesResult,
  { ok: true }
>['data'];
type DraftBasis = { revision: string; contents: Record<string, string> };
type EditValues = {
  contents: Record<string, string>;
  blanks: string[];
  target: string;
  contentOrigins: RegistrationContentOrigins;
};
export type WorkflowModel = {
  detail: NotificationDetail | null;
  /** 이어 쓸 문서의 비교입니다. 답을 받을 때까지 제출이 멈춰 있습니다. */
  update: RegistrationPreview | null;
  settleUpdate: (answer: UpdateConfirmation) => void;
  inspection: Inspection | null;
  readinessError: string | null;
  error: string | null;
  uncertain: boolean;
  conflict: boolean;
  submitted: boolean;
  resuming: boolean;
  basis: DraftBasis | null;
  draft: ReturnType<typeof useRegistrationDraft>;
  phase: Phase;
  recoveryMessage: string | null;
  recoverImages: () => Promise<ImageRecoveryData | null>;
  cancelRecovery: () => Promise<void>;
  restoreDraft: (restored: RegistrationDraft) => void;
  beginEdit: (selected: RegistrationUnit | undefined) => void;
  scheduleDraft: (values: EditValues) => (() => void) | undefined;
  clearDraft: (reason: 'registered' | 'discarded') => Promise<void>;
  invalidate: () => void;
  load: () => Promise<void>;
  inspect: () => Promise<void>;
  submit: (
    drafts: ContentDraft[],
    targetDocument: string,
    values: EditValues,
    onUnsentFailure?: (message: string) => void,
  ) => Promise<string | null>;
};

/** 조회는 실행하지 않고 현재 내용의 명시 제출만 저장 확인 뒤 기존 등록을 이어갑니다. */
export function useNotificationWorkflow(
  scope: SourceConversionScope,
  workflowId: string,
): WorkflowModel {
  const {
    connectionId,
    userId,
    tenant,
    profileId,
    policyRevision,
    accessRevision,
  } = scope;
  // 창 복귀의 동일 범위 재조회가 고정된 제출의 수명을 바꾸지 않도록 요청 기준을 안정화합니다.
  const requestScope = useMemo(
    (): SourceConversionScope => ({
      connectionId,
      userId,
      tenant,
      profileId,
      policyRevision,
      ...(accessRevision ? { accessRevision } : {}),
    }),
    [connectionId, userId, tenant, profileId, policyRevision, accessRevision],
  );
  const active = useWorkspaceActivity();
  const [detail, setDetail] = useState<NotificationDetail | null>(null);
  const [inspection, setInspection] = useState<Inspection | null>(null);
  const [readinessError, setReadinessError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const [submissionState, setSubmissionState] = useState<
    'editing' | 'restored' | 'submitted'
  >('editing');
  const submitted = submissionState === 'submitted';
  const resuming = submissionState === 'restored';
  const [basis, setBasis] = useState<DraftBasis | null>(null);
  const savedSubmission = useRef<unknown>(null);
  const currentDraft = useRef<RegistrationDraft | null>(null);
  const unsaved = useRef(false);
  const editSequence = useRef(0);
  const lastEditedUnit = useRef<string | undefined>(undefined);
  const autoSaveTimer = useRef<number | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);
  const recovery = useRef<{ requestId: string; cancelled: boolean } | null>(
    null,
  );
  const pending = useRef<
    'loading' | 'recovering' | 'submitting' | 'discarding' | null
  >(null);
  const live = useRef(true);
  const accessGeneration = useRef(0);
  const accessBlocked = useRef(false);
  const submission = useRef<RegistrationContentSubmission | null>(null);
  const [update, setUpdate] = useState<RegistrationPreview | null>(null);
  const answerUpdate = useRef<((answer: UpdateConfirmation) => void) | null>(
    null,
  );
  const draft = useRegistrationDraft(
    detail
      ? {
          ...notificationSession(requestScope),
          workflowId,
          sourceRef: detail.workflow.source_ref,
          conversionRef: detail.workflow.conversion_ref,
        }
      : null,
  );
  const { save: saveDraft, clear: clearSavedDraft } = draft;

  /** 보호 초안의 편집 기준과 고정 제출을 같은 전이로 복원합니다. 폼 값은 UI가 표시합니다. */
  const restoreDraft = useCallback((restored: RegistrationDraft): void => {
    setBasis({
      revision: restored.basisRevision,
      contents: restored.basisContents,
    });
    currentDraft.current = restored;
    lastEditedUnit.current = restored.lastEditedUnit;
    savedSubmission.current = restored.submission;
    setSubmissionState(restored.submission === null ? 'editing' : 'restored');
  }, []);

  /** 처음 편집한 보고 판본은 서버 자동 재조회로 교체하지 않습니다. */
  function beginEdit(selected: RegistrationUnit | undefined): void {
    unsaved.current = true;
    editSequence.current += 1;
    if (selected) lastEditedUnit.current = selected.key;
    if (!detail) return;
    if (basis && (!selected || Object.hasOwn(basis.contents, selected.key)))
      return;
    setBasis({
      revision: basis?.revision ?? detail.workflow.revision,
      contents: {
        ...basis?.contents,
        ...(selected
          ? { [selected.key]: contentText(detail, selected) ?? '' }
          : {}),
      },
    });
  }

  /** 편집 중에만 자동 저장하며 고정 제출·복원 대기 중에는 요청을 덮지 않습니다. */
  const scheduleDraft = useCallback(
    (values: EditValues): (() => void) | undefined => {
      if (!basis || !draft.ready || submissionState !== 'editing') return;
      const value: RegistrationDraft = {
        basisRevision: basis.revision,
        basisContents: basis.contents,
        contents: values.contents,
        contentOrigins: values.contentOrigins,
        blankUnits: values.blanks,
        ...(lastEditedUnit.current &&
        (Object.hasOwn(values.contents, lastEditedUnit.current) ||
          values.blanks.includes(lastEditedUnit.current))
          ? { lastEditedUnit: lastEditedUnit.current }
          : {}),
        targetDocument: values.target,
        submission: null,
      };
      currentDraft.current = value;
      // 취소 직전 입력의 effect가 늦게 실행돼도 삭제 뒤에 자동 저장을 예약하지 않습니다.
      if (pending.current === 'discarding') return;
      const sequence = editSequence.current;
      const timer = window.setTimeout((): void => {
        // 저장 실패는 초안 상태 문구로 알리고 입력은 화면에 그대로 둡니다.
        void saveDraft(value)
          .then((): void => {
            if (editSequence.current === sequence) unsaved.current = false;
          })
          .catch((): void => {});
      }, 250);
      autoSaveTimer.current = timer;
      return (): void => window.clearTimeout(timer);
    },
    [basis, draft.ready, saveDraft, submissionState],
  );

  /** 보호 저장이 확인된 뒤에만 편집 기준을 비웁니다. 등록 뒤에는 고정 제출을 유지합니다. */
  async function clearDraft(reason: 'registered' | 'discarded'): Promise<void> {
    if (reason === 'discarded' && pending.current)
      throw new Error('진행 중인 작업이 끝난 뒤 다시 시도해 주세요.');
    if (autoSaveTimer.current !== null)
      window.clearTimeout(autoSaveTimer.current);
    if (reason === 'registered') return clearSavedDraft(reason);
    // 취소 결과를 기다리는 동안 새 입력이나 제출이 초기화되지 않도록 막습니다.
    pending.current = 'discarding';
    setPhase('discarding');
    try {
      await clearSavedDraft(reason);
      // 충돌을 비교하고 초안을 취소한 뒤에는 이전 제출을 이어서 보내지 않습니다.
      submission.current = null;
      savedSubmission.current = null;
      setSubmissionState('editing');
      setBasis(null);
      setConflict(false);
      currentDraft.current = null;
      lastEditedUnit.current = undefined;
      unsaved.current = false;
    } finally {
      pending.current = null;
      if (live.current) setPhase(null);
    }
  }

  useEffect((): (() => void) | undefined => {
    if (!basis && !draft.pending) return;
    const warn = (event: BeforeUnloadEvent): void => {
      if (unsaved.current || draft.pending) event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return (): void => window.removeEventListener('beforeunload', warn);
  }, [basis, draft.pending, draft.status]);

  // 화면을 떠나는 순간에도 마지막 입력을 저장하고 이전 보호 초안은 실패 시 유지합니다.
  useEffect(
    (): (() => void) => (): void => {
      if (unsaved.current && currentDraft.current)
        void saveDraft(currentDraft.current).catch((): void => {});
    },
    [saveDraft],
  );

  /** 원본 보기에서 접근이 거부되면 보관 문자와 후속 쓰기를 함께 차단합니다. */
  const invalidate = useCallback((): void => {
    accessGeneration.current += 1;
    accessBlocked.current = true;
    setDetail(null);
    setInspection(null);
    setError('이 자료에 대한 접근 권한을 다시 확인해 주세요.');
  }, []);

  /** 미확정 저장 뒤 재조회해도 초안이나 최초 제출 요청을 새 기준으로 바꾸지 않습니다. */
  const load = useCallback(async (): Promise<void> => {
    if (pending.current) return;
    pending.current = 'loading';
    setPhase('loading');
    const access = accessGeneration.current;
    try {
      const result = await notificationsApi.read({
        ...notificationSession(requestScope),
        workflowId,
      });
      if (!live.current || access !== accessGeneration.current) return;
      if (!result.ok) {
        if (notificationAccessLost(result.error)) invalidate();
        throw new Error(result.error.message);
      }
      setDetail(result.data);
      accessBlocked.current = false;
      setUncertain(false);
      setError(null);
    } catch (cause: unknown) {
      if (live.current && access === accessGeneration.current)
        setError(
          cause instanceof Error
            ? cause.message
            : '작업 상태를 확인하지 못했습니다.',
        );
    } finally {
      pending.current = null;
      if (live.current) setPhase(null);
    }
  }, [invalidate, requestScope, workflowId]);

  /** 준비 검사는 화면 안에서 수행하며 사용자에게 별도 실행권 확보를 요구하지 않습니다. */
  const inspect = useCallback(async (): Promise<void> => {
    const access = accessGeneration.current;
    try {
      const result = await notificationsApi.inspect({
        ...notificationSession(requestScope),
        workflowId,
      });
      if (!live.current || access !== accessGeneration.current) return;
      if (!result.ok) {
        if (notificationAccessLost(result.error)) invalidate();
        throw new Error(result.error.message);
      }
      setInspection(result.data);
      setReadinessError(null);
    } catch (cause: unknown) {
      if (live.current && access === accessGeneration.current) {
        setInspection(null);
        setReadinessError(
          cause instanceof Error
            ? cause.message
            : 'AI 실행 준비를 확인하지 못했습니다.',
        );
      }
    }
  }, [invalidate, requestScope, workflowId]);

  useEffect((): (() => void) => {
    live.current = true;
    queueMicrotask((): void => {
      if (live.current) {
        void load();
        void inspect();
      }
    });
    return (): void => {
      live.current = false;
      accessGeneration.current += 1;
      const request = recovery.current;
      if (request) {
        request.cancelled = true;
        recovery.current = null;
        void notificationsApi
          .cancelRetry({
            ...notificationSession(requestScope),
            workflowId,
            requestId: request.requestId,
          })
          // 화면을 떠난 뒤의 취소입니다. 닿지 않아도 이미 보낸 요청의 결과는 다음 조회에서 확인합니다.
          .catch((): void => {});
      }
    };
  }, [inspect, load, requestScope, workflowId]);
  useEffect((): (() => void) | undefined => {
    if (!active) return;
    const refresh = (): void => {
      void load();
    };
    const timer = window.setInterval(refresh, 15000);
    window.addEventListener('focus', refresh);
    return (): void => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [active, load]);

  /** 명시 실행한 그림 복구 결과만 돌려주며 저장·승인·등록은 시작하지 않습니다. */
  async function recoverImages(): Promise<ImageRecoveryData | null> {
    if (
      !active ||
      !detail ||
      pending.current ||
      uncertain ||
      error ||
      accessBlocked.current ||
      submitted ||
      resuming ||
      detail.workflow.state !== 'review'
    )
      return null;
    const request = { requestId: notificationRequestId(), cancelled: false };
    recovery.current = request;
    pending.current = 'recovering';
    setPhase('recovering');
    setRecoveryMessage(null);
    const access = accessGeneration.current;
    const edits = editSequence.current;
    try {
      const result = await notificationsApi.recoverImages({
        ...notificationSession(requestScope),
        workflowId,
        requestId: request.requestId,
        expectedRevision: detail.workflow.revision,
      });
      if (
        !live.current ||
        request.cancelled ||
        recovery.current !== request ||
        access !== accessGeneration.current ||
        edits !== editSequence.current
      )
        return null;
      if (!result.ok) {
        if (notificationAccessLost(result.error)) invalidate();
        // 실패 원인을 전달받을 수 있도록 원인 코드를 문구 뒤에 함께 보여 줍니다.
        throw new Error(
          `${result.error.message} (원인 코드: ${result.error.code})`,
        );
      }
      // 요청과 대조하려고 그대로 돌려받은 슬라이드는 AI 보정 초안으로 저장하지 않습니다.
      const units: ImageRecoveryData['units'] = [];
      const skipped: number[] = [];
      const report = detail.conversion;
      for (const unit of result.data.units) {
        if (report?.components[unit.unit_id] !== unit.content) {
          units.push(unit);
          continue;
        }
        const location = report.manifest.units.find(
          (item: (typeof report.manifest.units)[number]): boolean =>
            item.unit_id === unit.unit_id,
        )?.location;
        if (location?.kind === 'slides' && location.start)
          skipped.push(location.start);
      }
      if (!units.length) {
        setRecoveryMessage(
          '그림에서 복구한 문자가 없습니다. 기존 내용은 유지했습니다.',
        );
        return null;
      }
      setRecoveryMessage(
        skipped.length
          ? `${units.length}개 슬라이드의 문자를 복구했습니다. 슬라이드 ${skipped.join(', ')}에서는 다시 읽을 그림을 특정할 수 없어 기존 문자를 유지했습니다. 원본과 대조해 주세요.`
          : `${units.length}개 슬라이드의 복구 문자를 받았습니다. 원본과 대조한 뒤 등록을 이어가세요.`,
      );
      return { ...result.data, units };
    } catch (cause: unknown) {
      if (
        live.current &&
        !request.cancelled &&
        access === accessGeneration.current
      )
        setRecoveryMessage(
          cause instanceof Error
            ? cause.message
            : '그림 문자를 복구하지 못했습니다. 기존 내용은 유지했습니다.',
        );
      return null;
    } finally {
      if (recovery.current === request && !request.cancelled) {
        recovery.current = null;
        pending.current = null;
        if (live.current) setPhase(null);
      }
    }
  }

  /** 취소 뒤 도착하는 후보는 적용하지 않으며 기존 초안·원보고는 보존합니다. */
  const cancelRecovery = useCallback(async (): Promise<void> => {
    const request = recovery.current;
    if (!request) return;
    request.cancelled = true;
    try {
      const result = await notificationsApi.cancelRetry({
        ...notificationSession(requestScope),
        workflowId,
        requestId: request.requestId,
      });
      if (!result.ok) {
        if (notificationAccessLost(result.error)) invalidate();
        throw new Error(result.error.message);
      }
      if (live.current)
        setRecoveryMessage(
          '복구 결과 적용을 취소했습니다. 기존 내용은 유지됩니다.',
        );
    } catch (cause: unknown) {
      if (live.current)
        setRecoveryMessage(
          cause instanceof Error
            ? cause.message
            : '복구 취소 요청을 확인하지 못했습니다. 늦게 도착한 결과는 적용하지 않습니다.',
        );
    } finally {
      if (recovery.current === request) {
        recovery.current = null;
        pending.current = null;
        if (live.current) setPhase(null);
      }
    }
  }, [invalidate, requestScope, workflowId]);

  useEffect((): void => {
    const request = recovery.current;
    if (!active && request) {
      request.cancelled = true;
      queueMicrotask((): void => {
        if (recovery.current === request) void cancelRecovery();
      });
    }
  }, [active, cancelRecovery]);

  /** 비교 화면의 답을 기다리던 제출에 한 번만 전달합니다. */
  const settleUpdate = useCallback((answer: UpdateConfirmation): void => {
    const settle = answerUpdate.current;
    answerUpdate.current = null;
    if (live.current) setUpdate(null);
    settle?.(answer);
  }, []);
  // 화면을 떠나면 확인하지 않은 것으로 끝내 저장을 시작하지 않습니다.
  useEffect(
    (): (() => void) => (): void => {
      answerUpdate.current?.(false);
      answerUpdate.current = null;
    },
    [],
  );

  /** 저장할 문서가 이미 있으면 바뀔 곳을 띄우고 사용자의 답을 기다립니다. */
  async function confirmUpdate(
    workflow: NotificationDetail['workflow'],
    targetDocument: string,
  ): Promise<UpdateConfirmation> {
    const shown = await readUpdate(workflow, targetDocument);
    if (!shown) return live.current ? null : false;
    const answer = await new Promise<UpdateConfirmation>(
      (resolve: (value: UpdateConfirmation) => void): void => {
        answerUpdate.current = resolve;
        setUpdate(shown);
      },
    );
    if (answer === false || !live.current) return false;
    // 비교를 오래 열어 둔 사이의 본문 수정과 관계 판단을 모르고 바꾸지 않게 한 번 더 읽습니다.
    const latest = await readUpdate(workflow, targetDocument);
    if (!live.current) return false;
    if (
      latest?.base_revision !== shown.base_revision ||
      latest?.reviewed_count !== shown.reviewed_count
    )
      return confirmUpdate(workflow, targetDocument);
    return answer;
  }

  /** 이어 쓸 문서가 있으면 지금 문서와의 비교를, 새 문서면 null을 읽습니다. */
  async function readUpdate(
    workflow: NotificationDetail['workflow'],
    targetDocument: string,
  ): Promise<RegistrationPreview | null> {
    const source = workflow.source_ref;
    const result = await registrationPreviewApi.previewRegistration({
      connectionId: requestScope.connectionId,
      sourceId: source.source_id,
      sourceVersion: source.source_version,
      sourceSha256: source.source_sha256,
      registrationRevision: source.registration_revision,
      targetDocument,
      title: workflow.title.slice(0, 200),
      ...(workflow.conversion_ref
        ? {
            conversionRef: {
              conversionId: workflow.conversion_ref.conversion_id,
              conversionRevision: workflow.conversion_ref.conversion_revision,
            },
          }
        : {}),
    });
    if (!live.current) return null;
    if (!result.ok) {
      if (notificationAccessLost(result.error)) invalidate();
      throw new Error(result.error.message);
    }
    if (result.data.status === 'occupied')
      throw new Error(
        `‘${targetDocument}’은 다른 자료로 만든 문서가 쓰는 이름이라 저장하지 않았습니다. 그 문서의 이름을 바꾼 뒤 다시 시도해 주세요.`,
      );
    return result.data.status === 'update' ? result.data : null;
  }

  /** 최초 내용·판본을 고정한 조정기를 재사용해 중간 실패 후 성공한 저장을 반복하지 않습니다. */
  async function submit(
    drafts: ContentDraft[],
    targetDocument: string,
    values: EditValues,
    onUnsentFailure?: (message: string) => void,
  ): Promise<string | null> {
    if (
      !detail ||
      pending.current ||
      uncertain ||
      error ||
      accessBlocked.current
    )
      return null;
    pending.current = 'submitting';
    const access = accessGeneration.current;
    let readAfterConflict = false;
    const basisRevision = basis?.revision ?? detail.workflow.revision;
    const saved = savedSubmission.current;
    /** 동일 제출의 요청 ID와 처리 위치를 서버 쓰기 전에 보호 저장합니다. */
    async function persist(
      snapshot: RegistrationSubmissionSnapshot,
    ): Promise<void> {
      const value = registrationDraftSchema.parse({
        basisRevision,
        basisContents: basis?.contents ?? {},
        contents: values.contents,
        contentOrigins: values.contentOrigins,
        blankUnits: values.blanks,
        targetDocument: snapshot.targetDocument,
        submission: snapshot,
      });
      savedSubmission.current = snapshot;
      currentDraft.current = value;
      if (autoSaveTimer.current !== null)
        window.clearTimeout(autoSaveTimer.current);
      await saveDraft(value);
      unsaved.current = false;
    }
    try {
      if (!submission.current) {
        if (!saved && basisRevision !== detail.workflow.revision)
          throw new Error(
            '편집 중 다른 변경이 저장되었습니다. 입력을 보존했으니 최신 내용과 비교해 주세요.',
          );
        const options = {
          scope: requestScope,
          detail,
          drafts,
          targetDocument,
          api: notificationsApi,
          isCurrent: (): boolean =>
            live.current &&
            !accessBlocked.current &&
            access === accessGeneration.current,
          onAccessLost: invalidate,
          onDetail: setDetail,
          onPhase: setPhase,
          confirmUpdate,
          persist,
        };
        submission.current = saved
          ? RegistrationContentSubmission.restore(options, saved)
          : new RegistrationContentSubmission(options);
        setSubmissionState('submitted');
      }
      const jobId = await submission.current.submit();
      if (!live.current || access !== accessGeneration.current) return null;
      setError(null);
      setUncertain(false);
      return jobId;
    } catch (cause: unknown) {
      if (live.current && access === accessGeneration.current) {
        if (cause instanceof RegistrationRevisionConflict) {
          setConflict(true);
          readAfterConflict = true;
        }
        if (submission.current?.canEditBeforeSending() && onUnsentFailure) {
          submission.current = null;
          savedSubmission.current = null;
          setSubmissionState('editing');
          if (currentDraft.current)
            currentDraft.current = {
              ...currentDraft.current,
              submission: null,
            };
          unsaved.current = true;
          setUncertain(false);
          setError(null);
          onUnsentFailure(
            cause instanceof Error
              ? cause.message
              : '등록 준비 내용을 저장하지 못했습니다. 입력을 수정한 뒤 다시 시도해 주세요.',
          );
          return null;
        }
        setUncertain(true);
        setError(
          cause instanceof Error
            ? cause.message
            : '저장 결과를 확인하지 못했습니다. 입력은 보존되어 있습니다.',
        );
      }
      return null;
    } finally {
      pending.current = null;
      if (live.current) setPhase(null);
      // 비교에만 쓸 최신 내용을 읽습니다. 최초 제출과 초안은 새 판본으로 덮지 않습니다.
      if (
        readAfterConflict &&
        live.current &&
        access === accessGeneration.current
      )
        await load();
    }
  }

  return {
    detail,
    update,
    settleUpdate,
    conflict,
    inspection,
    readinessError,
    error,
    uncertain,
    submitted,
    resuming,
    basis,
    draft,
    phase,
    recoveryMessage,
    recoverImages,
    cancelRecovery,
    restoreDraft,
    beginEdit,
    scheduleDraft,
    clearDraft,
    invalidate,
    load,
    inspect,
    submit,
  };
}
