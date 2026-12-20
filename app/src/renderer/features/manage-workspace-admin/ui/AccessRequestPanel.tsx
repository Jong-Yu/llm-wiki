import { useEffect, useState } from 'react';
import type { ChangeEvent, JSX, ReactNode } from 'react';
import { BellRingIcon, SendIcon } from 'lucide-react';
import type { MyAccessRequest } from '@contracts/admin.contract';
import { Button, Textarea } from '@renderer/shared/ui/kit';
import { readMyAccessRequest, requestAccess } from '../api/admin.api';
import { asAdminError } from '../model/useAdminOverview';
import { shortTime } from '../model/permissions';

type PanelState =
  | { status: 'loading' }
  | { status: 'hidden' }
  | { status: 'ready'; value: MyAccessRequest };

type AccessRequestPanelProps = {
  children: (request: ReactNode, actions: ReactNode) => JSX.Element;
};

/**
 * 배정 대기 화면의 ‘관리자에게 배정 요청’(D-176). 요청은 10분에 한 번만 다시 알릴 수 있고,
 * 배정 요청을 모르는 옛 서버에서는 이 칸을 숨깁니다.
 */
export function AccessRequestPanel({
  children,
}: AccessRequestPanelProps): JSX.Element {
  const [state, setState] = useState<PanelState>({ status: 'loading' });
  const [note, setNote] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState<number>((): number => Date.now());
  useEffect((): (() => void) => {
    let active = true;
    readMyAccessRequest().then(
      (value: MyAccessRequest): void => {
        if (active) setState({ status: 'ready', value });
      },
      (): void => {
        // 지원하지 않거나 읽지 못하면 대기 화면의 기존 안내만 남깁니다.
        if (active) setState({ status: 'hidden' });
      },
    );
    const timer = window.setInterval((): void => setNow(Date.now()), 15_000);
    return (): void => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);
  if (state.status !== 'ready') return children(null, null);
  const { request, admin_count: admins, renotify_after: after } = state.value;
  const waitUntil = after ? Date.parse(after) : null;
  const tooSoon = waitUntil !== null && waitUntil > now;
  const send = (): void => {
    setSending(true);
    setError(null);
    requestAccess(note)
      .then(
        (value: MyAccessRequest): void => {
          setState({ status: 'ready', value });
          setNote('');
          setNow(Date.now());
        },
        (reason: unknown): void => setError(asAdminError(reason).message),
      )
      .finally((): void => setSending(false));
  };
  const minutes = request
    ? Math.max(0, Math.floor((now - Date.parse(request.notified_at)) / 60000))
    : 0;
  const elapsed =
    minutes < 1
      ? '방금'
      : minutes < 60
        ? minutes + '분 전'
        : request
          ? shortTime(request.notified_at)
          : '';
  const summary = (
    <section
      aria-label="배정 요청"
      className="grid min-w-0 gap-1"
      data-access-request
    >
      {admins === 0 ? (
        <span className="text-muted-foreground">
          아직 관리자가 정해지지 않았습니다. 서버 운영자에게 배정을 부탁해
          주세요.
        </span>
      ) : request ? (
        <span role="status" title={shortTime(request.notified_at)}>
          관리자 {admins}명에게 보냄 · {elapsed}
          {request.count > 1 ? ' 다시 알림' : ''}
        </span>
      ) : (
        <>
          <span>관리자 {admins}명에게 배정을 요청할 수 있습니다.</span>
          <Textarea
            aria-label="관리자에게 남길 말(선택)"
            placeholder="남길 말(선택)"
            maxLength={500}
            rows={2}
            value={note}
            disabled={sending}
            onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
              setNote(event.target.value)
            }
          />
        </>
      )}
      {tooSoon && waitUntil !== null && admins > 0 && (
        <span className="text-xs text-muted-foreground">
          {shortTime(new Date(waitUntil).toISOString())}부터 다시 알릴 수
          있습니다
        </span>
      )}
      {error && (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      )}
    </section>
  );
  const action =
    admins > 0 ? (
      <Button
        size="sm"
        variant={request ? 'outline' : 'default'}
        disabled={sending || tooSoon}
        onClick={send}
      >
        {request ? <BellRingIcon /> : <SendIcon />}
        {sending
          ? '보내는 중…'
          : request
            ? '관리자에게 다시 알리기'
            : '관리자에게 배정 요청'}
      </Button>
    ) : null;
  return children(summary, action);
}
