import { useRef, useState } from 'react';
import type { ChangeEvent, JSX, SubmitEvent } from 'react';
import { CheckIcon, RefreshCwIcon, SendIcon } from 'lucide-react';
import {
  ActionFailed,
  Button,
  Checkbox,
  Textarea,
} from '@renderer/shared/ui/kit';
import {
  composeReport,
  reportAttachments,
  shortReceipt,
} from '../model/reportInfo';
import type { ReportFrom, ReportInfoItem } from '../model/reportInfo';
import { useErrorReport } from '../model/useErrorReport';
import { useReportInfo } from '../model/useReportInfo';

type ErrorReportFormProps = {
  connectionId: string;
  /** 도움말 메뉴에서 왔을 때의 출발 화면입니다. */
  from: ReportFrom | null;
  onReturn: (path: string) => void;
};

/** 오류 보고(시안 RP) — 쓴 글과 함께 보낼 정보를 보이고, 사용자가 뺄 것을 끕니다. */
export function ErrorReportForm({
  connectionId,
  from,
  onReturn,
}: ErrorReportFormProps): JSX.Element {
  const model = useErrorReport(connectionId);
  const info = useReportInfo(from);
  const screenshotId = from?.screenshot?.id;
  const [consentedId, setConsentedId] = useState<string | null>(null);
  const [off, setOff] = useState<ReadonlySet<ReportInfoItem['key']>>(
    (): ReadonlySet<ReportInfoItem['key']> => new Set(),
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const sending = model.state === 'sending';
  // 초안을 보존해도 사진이 바뀌거나 보고가 끝나면 이전 사진의 첨부 동의는 지웁니다.
  if (
    consentedId !== null &&
    (consentedId !== screenshotId || model.state === 'sent')
  )
    setConsentedId(null);
  const chosen = new Set(
    info.items
      .map((item: ReportInfoItem): ReportInfoItem['key'] => item.key)
      .filter((key: ReportInfoItem['key']): boolean =>
        key === 'screenshot' ? consentedId === screenshotId : !off.has(key),
      ),
  );

  if (model.state === 'sent')
    return (
      <div
        role="status"
        className="mx-auto grid w-full max-w-form place-items-center gap-3 py-16 text-center"
      >
        <span className="flex size-12 items-center justify-center rounded-full bg-success-soft">
          <CheckIcon className="size-6 text-success" />
        </span>
        <h2 className="m-0 text-xl font-semibold">보고했습니다</h2>
        {model.receipt ? (
          <p className="m-0 text-sm text-muted-foreground">
            접수 번호 {shortReceipt(model.receipt)} · 답이 오면 할 일 › 소식에
            알려 드립니다.
          </p>
        ) : null}
        {model.textOnly ? (
          <p className="m-0 text-sm text-muted-foreground">
            이 서버는 화면 사진을 받지 않아 글과 함께 보낼 정보만 보냈습니다.
          </p>
        ) : null}
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            variant="outline"
            onClick={(): void => onReturn(from?.path ?? '/documents')}
          >
            {from ? '원래 화면으로' : '문서 목록으로'}
          </Button>
          <Button variant="ghost" onClick={model.reset}>
            다른 보고 쓰기
          </Button>
        </div>
      </div>
    );

  const invalid = model.state !== 'failed' && model.error !== null;
  return (
    <form
      className="mx-auto grid w-full min-w-0 max-w-form gap-4"
      onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (!model.content.trim()) input.current?.focus();
        const attachments = reportAttachments(info.items, chosen);
        void model.submit(
          composeReport(
            model.content,
            info.items.filter(
              (item: ReportInfoItem): boolean => item.key !== 'screenshot',
            ),
            chosen,
          ),
          {
            ...(attachments ? { attachments } : {}),
            ...(screenshotId && chosen.has('screenshot')
              ? { screenshotId }
              : {}),
          },
        );
      }}
    >
      {model.state === 'failed' ? (
        <ActionFailed
          title="보고를 보내지 못했습니다"
          description={`${model.error ?? ''} 쓴 내용과 고른 정보는 그대로 있습니다.`}
        />
      ) : null}
      <div className="grid gap-1.5">
        <Textarea
          ref={input}
          aria-label="무엇이 잘못됐나요?"
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? 'error-report-invalid' : undefined}
          className="min-h-32"
          value={model.content}
          readOnly={sending}
          placeholder="무엇이 잘못됐나요? 어느 화면에서 무엇을 하다가 무엇이 보였는지 적어 주세요."
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
            model.changeContent(event.currentTarget.value)
          }
        />
        {invalid ? (
          <p
            id="error-report-invalid"
            role="alert"
            className="m-0 text-sm text-destructive"
          >
            {model.error}
          </p>
        ) : null}
      </div>
      <fieldset
        className="m-0 grid min-w-0 gap-2 rounded-lg border p-4 text-sm"
        disabled={sending}
      >
        <legend className="sr-only">함께 보낼 정보</legend>
        <span className="font-medium">
          함께 보낼 정보{' '}
          <span className="font-normal text-muted-foreground">
            · 빼고 싶은 것은 끄세요
          </span>
        </span>
        {info.items.length === 0 ? (
          <span className="text-muted-foreground">
            {info.loading
              ? '함께 보낼 정보를 모으는 중…'
              : '함께 보낼 정보가 없습니다. 쓴 글만 보냅니다.'}
          </span>
        ) : (
          info.items.map((item: ReportInfoItem): JSX.Element => (
            <label
              key={item.key}
              data-report-info={item.key}
              className="flex min-w-0 cursor-pointer items-start gap-3 py-1"
            >
              <Checkbox
                className="mt-0.5"
                checked={chosen.has(item.key)}
                onCheckedChange={(value: boolean | 'indeterminate'): void => {
                  if (item.key === 'screenshot') {
                    setConsentedId(
                      value === true && screenshotId ? screenshotId : null,
                    );
                    return;
                  }
                  setOff(
                    (
                      previous: ReadonlySet<ReportInfoItem['key']>,
                    ): Set<ReportInfoItem['key']> => {
                      const next = new Set(previous);
                      if (value === true) next.delete(item.key);
                      else next.add(item.key);
                      return next;
                    },
                  );
                }}
              />
              <span className="grid min-w-0 gap-1">
                <span>{item.label}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">
                  {item.summary}
                </span>
                {/* 시안 RP-01: 화면 사진은 처음에 꺼져 있고, 켰을 때만 미리 보기를 보입니다. */}
                {item.preview && chosen.has(item.key) ? (
                  <img
                    src={item.preview}
                    alt="함께 보낼 화면 사진 미리 보기"
                    className="w-40 rounded-sm border border-border"
                  />
                ) : null}
              </span>
            </label>
          ))
        )}
      </fieldset>
      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={sending || !model.content.trim()}
          aria-busy={sending}
        >
          {/* 세 이름을 한 칸에 겹쳐 두어 보내는 동안 단추 폭이 바뀌지 않습니다. */}
          <span className="inline-grid">
            {(['send', 'retry', 'sending'] as const).map(
              (label: 'send' | 'retry' | 'sending'): JSX.Element => {
                const shown =
                  label ===
                  (sending
                    ? 'sending'
                    : model.state === 'failed'
                      ? 'retry'
                      : 'send');
                return (
                  <span
                    key={label}
                    className="col-start-1 row-start-1 inline-flex items-center justify-center gap-2"
                    aria-hidden={shown ? undefined : true}
                    style={shown ? undefined : { visibility: 'hidden' }}
                  >
                    {label === 'sending' ? (
                      <RefreshCwIcon className="animate-spin" />
                    ) : (
                      <SendIcon />
                    )}
                    {label === 'send'
                      ? '보고하기'
                      : label === 'retry'
                        ? '다시 보내기'
                        : '보내는 중'}
                  </span>
                );
              },
            )}
          </span>
        </Button>
      </div>
    </form>
  );
}
