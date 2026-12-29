import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  AnalysisDetail,
  AnalysisExecutionInspection,
  AnalysisDetailResult,
} from '@contracts/analysis.contract';
import type { QuestionSession } from '@contracts/questionRuns.contract';
import { analysisGateway } from '@renderer/platform/analysis';
import {
  analysisStatus,
  assertSessionScope,
  readAnalysisSource,
  readSessionScope,
  SessionScopeError,
  unwrapSessionResult,
} from '../api/aiSessions.api';
import type { AnalysisSource } from '../api/aiSessions.api';

type JobOperation = 'prepare' | 'execute' | 'stop' | 'cancel';
type AnalysisJobState = {
  /** 작업 번호의 모양이 맞는지입니다. */
  valid: boolean;
  detail: AnalysisDetail | null;
  inspection: AnalysisExecutionInspection | null;
  /** 분석 당시 원본의 판본 번호와 등록 시각이며 완료된 작업에서만 읽습니다. */
  source: AnalysisSource | null;
  /** 화면에 보일 상태 이름이며 읽기 전에는 비어 있습니다. */
  status: string;
  finished: boolean;
  running: boolean;
  error: string | null;
  busy: boolean;
  confirmCancel: boolean;
  setConfirmCancel: (open: boolean) => void;
  read: () => Promise<void>;
  /** 요청한 동작의 결과를 확인해 화면에 반영했으면 true입니다. */
  operate: (operation: JobOperation) => Promise<boolean>;
};

/** 분석 작업 하나의 조회·실행 준비·실행·중단·취소를 같은 접근 범위와 잠금으로 관리합니다. */
export function useAnalysisJob(
  jobId: string | null,
  active: boolean,
): AnalysisJobState {
  const [detail, setDetail] = useState<AnalysisDetail | null>(null);
  const [inspection, setInspection] =
    useState<AnalysisExecutionInspection | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [source, setSource] = useState<{
    detail: AnalysisDetail;
    meta: AnalysisSource;
  } | null>(null);
  const scope = useRef<QuestionSession | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const valid = jobId !== null && /^[a-f0-9]{32}$/.test(jobId);

  /** 접근 범위 오류는 이전 판본의 상세·실행 준비까지 폐기합니다. */
  const dropAccess = useCallback((): void => {
    scope.current = null;
    setDetail(null);
    setInspection(null);
    setConfirmCancel(false);
  }, []);

  const read = useCallback((): Promise<void> => {
    if (!jobId || !valid || pending.current) return Promise.resolve();
    const request = ++generation.current;
    const current = (): boolean =>
      mounted.current && request === generation.current;
    pending.current = true;
    return readSessionScope()
      .then(async (session: QuestionSession): Promise<void> => {
        if (!current()) return;
        setBusy(true);
        setError(null);
        setInspection(null);
        const result = await analysisGateway.read({
          connectionId: session.connectionId,
          jobId,
        });
        await assertSessionScope(session);
        if (!current()) return;
        const next = unwrapSessionResult(result);
        if (next.job.job_id !== jobId)
          throw new Error('요청한 작업의 응답을 확인할 수 없습니다.');
        scope.current = session;
        setDetail(next);
        setInspection(null);
      })
      .catch((cause: unknown): void => {
        if (!current()) return;
        if (cause instanceof SessionScopeError) dropAccess();
        setError(
          cause instanceof Error ? cause.message : '작업을 읽지 못했습니다.',
        );
      })
      .finally((): void => {
        if (!current()) return;
        pending.current = false;
        setBusy(false);
      });
  }, [dropAccess, jobId, valid]);

  useEffect((): (() => void) => {
    mounted.current = true;
    return (): void => {
      mounted.current = false;
      generation.current += 1;
      pending.current = false;
    };
  }, []);
  useEffect((): void => {
    if (active) void read();
  }, [active, read]);

  const running =
    detail?.local.status === 'running' || detail?.job.lease_status === 'active';
  useEffect((): (() => void) | undefined => {
    if (!active || !running || error) return;
    const timer = window.setInterval((): void => {
      void read();
    }, 1500);
    return (): void => window.clearInterval(timer);
  }, [active, running, error, read]);

  /** 조회한 작업 판본을 고정하고 오류 뒤에는 실행 준비를 다시 요구합니다. */
  async function operate(operation: JobOperation): Promise<boolean> {
    const session = scope.current;
    if (!session || !detail || !jobId || pending.current) return false;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await assertSessionScope(session);
      const request = { connectionId: session.connectionId, jobId };
      if (operation === 'prepare') {
        const result = await analysisGateway.inspectExecution(request);
        await assertSessionScope(session);
        if (!mounted.current) return false;
        const prepared = unwrapSessionResult(result);
        if (prepared.detail.job.job_id !== jobId)
          throw new Error('요청한 작업의 실행 준비를 확인할 수 없습니다.');
        setInspection(prepared);
        setDetail(prepared.detail);
        return true;
      }
      let result: AnalysisDetailResult;
      if (operation === 'execute') {
        if (!inspection?.mode || inspection.blockers.length) return false;
        result = await analysisGateway.execute({
          ...request,
          expectedJobRevision: inspection.detail.job.job_revision,
          mode: inspection.mode,
        });
      } else if (operation === 'stop')
        result = await analysisGateway.stopLocal(request);
      else
        result = await analysisGateway.cancel({
          ...request,
          expectedJobRevision: detail.job.job_revision,
        });
      await assertSessionScope(session);
      if (!mounted.current) return false;
      setInspection(null);
      const next = unwrapSessionResult(result);
      if (next.job.job_id !== jobId)
        throw new Error('요청한 작업의 처리 결과를 확인할 수 없습니다.');
      setDetail(next);
      setConfirmCancel(false);
      return true;
    } catch (cause: unknown) {
      if (mounted.current) {
        setInspection(null);
        if (cause instanceof SessionScopeError) dropAccess();
        setError(
          `${cause instanceof Error ? cause.message : '요청 결과를 확인하지 못했습니다.'} 작업 상태를 다시 읽은 뒤 확인해 주세요.`,
        );
      }
      return false;
    } finally {
      pending.current = false;
      if (mounted.current) setBusy(false);
    }
  }

  const status = !detail
    ? ''
    : detail.job.result_summary.status === 'complete' &&
        detail.local.status === 'running'
      ? '저장 완료 · 후속 AI 작업 진행 중'
      : analysisStatus(detail.job);
  const finished = status === '완료';
  useEffect((): (() => void) | undefined => {
    const session = scope.current;
    if (
      !active ||
      !detail ||
      !session ||
      !finished ||
      detail.job.job_id !== jobId
    )
      return;
    let current = true;
    void readAnalysisSource(session, detail.job.source_ref).then(
      (meta: AnalysisSource | null): void => {
        if (current && meta && scope.current === session)
          setSource({ detail, meta });
      },
      (cause: unknown): void => {
        if (!current || scope.current !== session) return;
        if (cause instanceof SessionScopeError) {
          dropAccess();
          setError(cause.message);
        }
      },
    );
    return (): void => {
      current = false;
    };
  }, [active, detail, dropAccess, finished, jobId]);

  return {
    valid,
    detail,
    inspection,
    source: source && source.detail === detail ? source.meta : null,
    status,
    finished,
    running,
    error,
    busy,
    confirmCancel,
    setConfirmCancel,
    read,
    operate,
  };
}
