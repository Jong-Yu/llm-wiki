import { useState } from 'react';
import type { JSX } from 'react';
import { Link } from 'react-router';
import { ChevronRight, CircleAlertIcon } from 'lucide-react';
import type { RegistrationPreview } from '@contracts/analysis.contract';
import {
  Alert,
  AlertDescription,
  AlertTitle,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@renderer/shared/ui/kit';
import { LineComparison } from '@renderer/shared/ui/LineComparison';

type RegistrationUpdateReviewProps = {
  preview: RegistrationPreview;
  busy: boolean;
  onConfirm: () => void;
  /** 다른 화면 위에 띄웠을 때만 저장하지 않고 닫는 단추를 둡니다. */
  onCancel?: () => void;
};
type SectionChange = RegistrationPreview['changes'][number];

/** 바뀐 곳이 많으면 처음 몇 곳만 펼쳐 화면이 한꺼번에 길어지지 않게 합니다. */
const OPEN_LIMIT = 5;
const kinds: Record<
  SectionChange['kind'],
  { label: string; variant: 'info' | 'success' | 'destructive' }
> = {
  changed: { label: '바뀜', variant: 'info' },
  added: { label: '새로 생김', variant: 'success' },
  removed: { label: '없어짐', variant: 'destructive' },
};

/** 바뀐 절 하나의 전후 글입니다. 펼쳤을 때만 비교를 그립니다. */
function ChangedSection({
  change,
  initiallyOpen,
}: {
  change: SectionChange;
  initiallyOpen: boolean;
}): JSX.Element {
  const [open, setOpen] = useState(initiallyOpen);
  const kind = kinds[change.kind];
  return (
    <li className="min-w-0 rounded-lg border">
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="group flex w-full items-center gap-2 px-3 py-2 text-left text-sm"
          >
            <ChevronRight className="size-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
            <Badge variant={kind.variant}>{kind.label}</Badge>
            <span className="min-w-0 truncate font-medium">{change.title}</span>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent className="grid min-w-0 gap-2 px-3 pb-3">
          <LineComparison
            left={ended(change.before)}
            right={ended(change.after)}
            leftTitle="지금 문서"
            rightTitle="새 파일"
            leftOffset={change.before_line}
            rightOffset={change.after_line}
            hideSummary
            showFull
          />
          {change.truncated && (
            <p className="m-0 text-xs text-muted-foreground">
              바뀐 글이 길어 앞부분만 보입니다. 저장할 때는 전체가 들어갑니다.
            </p>
          )}
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

/** 절의 끝 줄바꿈은 비교에서 빼고 받으므로, 줄바꿈이 없다는 안내가 뜨지 않게 되붙입니다. */
function ended(text: string): string {
  return text && `${text}\n`;
}

/** 같은 문서를 새 파일로 이어 저장하기 전에 바뀐 곳과 함께 달라지는 것을 보이고 확인을 받습니다. */
export function RegistrationUpdateReview({
  preview,
  busy,
  onConfirm,
  onCancel,
}: RegistrationUpdateReviewProps): JSX.Element {
  const total = preview.changed + preview.added + preview.removed;
  const title = preview.document.replace(/\.md$/, '');
  return (
    <section aria-label="바뀐 곳 확인" className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="grid min-w-0 flex-1">
          <h2 className="m-0 text-base font-medium">
            {total > 0 ? `바뀐 곳 ${total}개` : '본문은 그대로입니다'}
          </h2>
          <p className="m-0 text-sm text-muted-foreground">
            {total > 0
              ? `바뀜 ${preview.changed} · 새로 생김 ${preview.added} · 없어짐 ${preview.removed} · 그대로 ${preview.unchanged}`
              : '저장하면 연결된 원본만 새 버전으로 바뀝니다.'}
          </p>
        </div>
        {onCancel && (
          <Button variant="ghost" disabled={busy} onClick={onCancel}>
            나중에
          </Button>
        )}
        <Button disabled={busy} onClick={onConfirm}>
          ‘{title}’에 저장
        </Button>
      </div>
      {preview.edited && (
        <Alert variant="warning" role="status">
          <CircleAlertIcon />
          <AlertTitle>앱에서 고친 글이 새 파일의 글로 바뀝니다</AlertTitle>
          <AlertDescription>
            새 파일에 없는 수정은 지금 문서에서 빠집니다. 고친 글은 문서의 이전
            버전에 남습니다.
          </AlertDescription>
        </Alert>
      )}
      {preview.reviewed_count > 0 && (
        <Alert variant="warning" role="status">
          <CircleAlertIcon />
          <AlertTitle>
            직접 판단한 관계 {preview.reviewed_count}개를 다시 확인해야 합니다
          </AlertTitle>
          <AlertDescription>
            관계를 새로 추출하므로 이전 승인·보류·반려가 이어지지 않습니다.
            반려한 관계가 다시 나올 수 있습니다. 이전 판단은 기록에 남습니다.
          </AlertDescription>
        </Alert>
      )}
      {preview.other_documents.length > 0 && (
        <Alert variant="info" role="status">
          <CircleAlertIcon />
          <AlertTitle>같은 파일로 만든 다른 문서가 있습니다</AlertTitle>
          <AlertDescription>
            <span>
              그대로 두면 채팅이 예전 내용을 함께 인용할 수 있습니다. 필요
              없으면 문서에서 지워 주세요.
            </span>
            <span className="flex flex-wrap gap-2">
              {preview.other_documents.map((document: string): JSX.Element => (
                <Link
                  key={document}
                  className="text-primary underline"
                  to={`/document?${new URLSearchParams({ path: document })}`}
                >
                  {document.replace(/\.md$/, '')}
                </Link>
              ))}
            </span>
          </AlertDescription>
        </Alert>
      )}
      {total > 0 && (
        <ul
          aria-label="바뀐 곳"
          className="m-0 grid min-w-0 list-none gap-2 p-0"
        >
          {preview.changes.map(
            (change: SectionChange, index: number): JSX.Element => (
              <ChangedSection
                key={`${change.kind}:${change.before_line}:${change.after_line}`}
                change={change}
                initiallyOpen={index < OPEN_LIMIT}
              />
            ),
          )}
        </ul>
      )}
      {preview.truncated && (
        <p className="m-0 text-sm text-muted-foreground">
          바뀐 곳이 많아 앞의 {preview.changes.length}개만 보입니다.
        </p>
      )}
    </section>
  );
}
