import { useEffect, useState } from 'react';
import type { ChangeEvent, JSX } from 'react';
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

/**
 * 배정 대기 화면의 ‘관리자에게 배정 요청’(D-176). 요청은 10분에 한 번만 다시 알릴 수 있고,
 * 배정 요청을 모르는 옛 서버에서는 이 칸을 숨깁니다.
 */
export function AccessRequestPanel(): JSX.Element | null {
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
  if (state.status !== 'ready') return null;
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
  return (
    <section
      aria-label="배정 요청"
      className="grid gap-2 rounded-lg border border-border p-3 text-sm"
      data-access-request
    >
      {admins === 0 ? (
        <p className="m-0 text-muted-foreground">
          아직 관리자가 정해지지 않았습니다. 서버 운영자에게 배정을 부탁해
          주세요.
        </p>
      ) : request ? (
        <p className="m-0" role="status">
          관리자 {admins}명에게 보냄 · {shortTime(request.notified_at)}
          {request.count > 1 ? ` (${request.count}번째 알림)` : ''}
        </p>
      ) : (
        <p className="m-0 text-muted-foreground">
          기다리는 대신 관리자 {admins}명에게 배정을 요청할 수 있습니다.
        </p>
      )}
      {admins > 0 ? (
        <>
          {request ? null : (
            <Textarea
              aria-label="관리자에게 남길 말(선택)"
              placeholder="남길 말(선택) 예: 배터리 팀 문서를 봐야 합니다"
              maxLength={500}
              rows={2}
              value={note}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
                setNote(event.target.value)
              }
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={request ? 'outline' : 'default'}
              disabled={sending || tooSoon}
              onClick={send}
            >
              {request ? <BellRingIcon /> : <SendIcon />}
              {request ? '다시 알리기' : '관리자에게 배정 요청'}
            </Button>
            {tooSoon && waitUntil !== null ? (
              <span className="text-xs text-muted-foreground">
                {shortTime(new Date(waitUntil).toISOString())}부터 다시 알릴 수
                있습니다
              </span>
            ) : null}
          </div>
        </>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}
