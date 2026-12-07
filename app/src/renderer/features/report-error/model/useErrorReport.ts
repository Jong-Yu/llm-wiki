import { useEffect, useRef, useState } from 'react';
import type { VocAttachments } from '@contracts/voc.contract';
import { submitErrorReport } from '@renderer/platform/voc';

type ReportState = 'idle' | 'sending' | 'sent' | 'failed';
type ErrorReportModel = {
  content: string;
  state: ReportState;
  error: string | null;
  /** 서버가 돌려준 접수 번호입니다. 보낸 뒤에만 있습니다. */
  receipt: string | null;
  /** 옛 서버라 정보 칸·화면 사진 없이 글만 보냈을 때 true입니다. */
  textOnly: boolean;
  changeContent: (value: string) => void;
  /** 함께 보낼 정보를 붙인 글을 보냅니다. 비어 있는지는 쓴 글로만 판단합니다. */
  submit: (
    composed: string,
    extra?: { attachments?: VocAttachments; screenshotId?: string },
  ) => Promise<void>;
  reset: () => void;
};

/** 보고 초안과 전송 상태를 보관하며 저장 확인 뒤에만 입력을 비웁니다. */
export function useErrorReport(connectionId: string): ErrorReportModel {
  const [content, setContent] = useState('');
  const [state, setState] = useState<ReportState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<string | null>(null);
  const [textOnly, setTextOnly] = useState(false);
  const sending = useRef(false);
  const active = useRef(false);
  useEffect((): (() => void) => {
    active.current = true;
    return (): void => {
      // 계정 전환으로 내려간 화면에는 이전 전송 결과를 반영하지 않습니다.
      active.current = false;
    };
  }, []);

  /** 새 입력은 이전 완료·실패 표시를 해제하며 전송 중 내용은 고정합니다. */
  const changeContent = (value: string): void => {
    if (sending.current) return;
    setContent(value);
    setState('idle');
    setError(null);
  };

  /** 연속 제출을 막고 서버가 확인한 성공과 전송 실패를 구별합니다. */
  const submit = async (
    composed: string,
    extra: { attachments?: VocAttachments; screenshotId?: string } = {},
  ): Promise<void> => {
    if (sending.current) return;
    if (!content.trim()) {
      setError('오류 내용을 입력해 주세요.');
      return;
    }
    sending.current = true;
    setState('sending');
    setError(null);
    try {
      const result = await submitErrorReport({
        connectionId,
        content: composed,
        ...extra,
      });
      if (!active.current) return;
      if (result.ok) {
        setContent('');
        setReceipt(result.data.report_id);
        setTextOnly(result.data.text_only === true);
        setState('sent');
      } else {
        setError(result.error.message);
        setState('failed');
      }
    } catch {
      if (!active.current) return;
      setError('보고 전송을 확인하지 못했습니다. 연결 상태를 확인해 주세요.');
      setState('failed');
    } finally {
      sending.current = false;
    }
  };
  /** 보낸 뒤 새 보고를 쓸 때 완료 화면을 닫습니다. */
  const reset = (): void => {
    setState('idle');
    setReceipt(null);
    setError(null);
  };
  return {
    content,
    state,
    error,
    receipt,
    textOnly,
    changeContent,
    submit,
    reset,
  };
}
