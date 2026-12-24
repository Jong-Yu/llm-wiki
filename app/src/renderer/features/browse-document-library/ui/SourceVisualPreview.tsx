import { useEffect, useState } from 'react';
import type { ChangeEvent, JSX, KeyboardEvent } from 'react';
import type { SourceVisualPreviewResult } from '@contracts/sourceVisualPreviews.contract';
import { sourceVisualPreviewsGateway } from '@renderer/platform/sourceVisualPreviews';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { Button } from '@renderer/shared/ui/Button';
import { Icon } from '@renderer/shared/ui/Icon';
import { IconButton } from '@renderer/shared/ui/IconButton';
import { Spinner } from '@renderer/shared/ui/Spinner';
import type {
  LibraryScope,
  LibrarySourceItem,
} from '../model/documentLibrary.types';

type SourceVisualPreviewProps = {
  item: LibrarySourceItem;
  scope: LibraryScope;
  downloading: boolean;
  onDownload: () => void;
};
type Preview = Extract<SourceVisualPreviewResult, { ok: true }>['data'];

/** 형식마다 사용자가 아는 위치 단위로 부릅니다. */
function unitOf(format: LibrarySourceItem['format']): string {
  if (format === 'pptx' || format === 'ppt') return '슬라이드';
  if (format === 'xlsx') return '인쇄 페이지';
  return format === 'docx' || format === 'pdf' ? '페이지' : '이미지';
}

/** 고른 원본 판본을 이 PC에서 그림으로 바꿔 한 쪽씩 표시합니다. 원본·서버 자료는 바꾸지 않습니다. */
export function SourceVisualPreview({
  item,
  scope,
  downloading,
  onDownload,
}: SourceVisualPreviewProps): JSX.Element {
  const active = useWorkspaceActivity();
  const [previewId] = useState((): string =>
    crypto.randomUUID().replaceAll('-', ''),
  );
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState('1');
  const [retry, setRetry] = useState(0);
  const [zoom, setZoom] = useState(false);
  const [data, setData] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const unit = unitOf(item.format);
  const office = ['pptx', 'ppt', 'docx', 'xlsx'].includes(item.format);
  const count = data?.pageCount ?? 0;
  const loading = !failure && data?.page !== page;
  const request = JSON.stringify({
    connectionId: scope.connectionId,
    expectedScope: {
      userId: scope.userId,
      tenant: scope.tenant,
      profileId: scope.profileId,
      policyRevision: scope.policyRevision,
      ...(scope.accessRevision ? { accessRevision: scope.accessRevision } : {}),
    },
    source: {
      connectionId: scope.connectionId,
      sourceId: item.sourceId,
      sourceVersion: item.sourceVersion,
      sourceSha256: item.sourceSha256,
      sizeBytes: item.sizeBytes,
      format: item.format,
    },
  });

  // 화면을 떠나면 이 PC의 임시 사본을 지우고 이전 그림도 남기지 않습니다.
  useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    return (): void => {
      setData(null);
      setFailure(null);
      void sourceVisualPreviewsGateway
        .release({ previewId })
        .catch((): void => {});
    };
  }, [active, previewId, request]);

  useEffect((): (() => void) | undefined => {
    if (!active) return undefined;
    let live = true;
    void sourceVisualPreviewsGateway
      .read({ ...JSON.parse(request), previewId, page })
      .then((result: SourceVisualPreviewResult): void => {
        if (!live) return;
        if (result.ok && result.data.page === page) {
          setFailure(null);
          setData(result.data);
        } else {
          setData(null);
          setFailure(
            result.ok
              ? '요청한 위치와 다른 원본이 반환되었습니다. 다시 시도해 주세요.'
              : result.error.message,
          );
        }
      })
      .catch((): void => {
        if (!live) return;
        setData(null);
        setFailure('원본 미리보기를 불러오지 못했습니다.');
      });
    return (): void => {
      live = false;
    };
  }, [active, page, previewId, request, retry]);

  /** 범위를 벗어난 번호는 현재 위치로 되돌립니다. */
  function move(next: number): void {
    const target =
      Number.isInteger(next) && next >= 1 && next <= count ? next : page;
    setPage(target);
    setTyped(String(target));
  }

  if (failure)
    return (
      <div
        role="alert"
        className="grid justify-items-center gap-3 px-4 py-10 text-center text-sm"
      >
        <Icon name="file-text" size={24} />
        <p>{failure}</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            variant="surface"
            onClick={(): void => {
              setFailure(null);
              setRetry(retry + 1);
            }}
          >
            다시 시도
          </Button>
          <Button variant="surface" disabled={downloading} onClick={onDownload}>
            <Icon name="download" />
            원본 내려받기
          </Button>
        </div>
      </div>
    );
  if (!data)
    return (
      <div
        role="status"
        className="grid justify-items-center gap-3 px-4 py-10 text-center text-sm text-muted-foreground"
      >
        <Spinner size={24} />
        <p>원본 미리보기를 준비하고 있습니다…</p>
        {office && (
          <p>쪽이 많은 문서는 처음 열 때 30초 이상 걸릴 수 있습니다.</p>
        )}
      </div>
    );
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>{unit}</span>
        <IconButton
          icon="chevron-left"
          label={`이전 ${unit}`}
          disabled={page <= 1}
          onClick={(): void => {
            move(page - 1);
          }}
        />
        <input
          aria-label={`${unit} 번호`}
          type="number"
          min={1}
          max={count}
          value={typed}
          className="h-8 w-18 rounded-md border border-border bg-background px-2 text-center"
          onChange={(event: ChangeEvent<HTMLInputElement>): void => {
            setTyped(event.target.value);
          }}
          onBlur={(): void => {
            move(Number(typed));
          }}
          onKeyDown={(event: KeyboardEvent<HTMLInputElement>): void => {
            if (event.key === 'Enter') move(Number(typed));
          }}
        />
        <span className="whitespace-nowrap tabular-nums">/ {count}</span>
        <IconButton
          icon="chevron-right"
          label={`다음 ${unit}`}
          disabled={page >= count}
          onClick={(): void => {
            move(page + 1);
          }}
        />
        <IconButton
          icon="maximize-2"
          label={zoom ? '너비 맞춤' : '원본 확대'}
          aria-pressed={zoom}
          onClick={(): void => {
            setZoom(!zoom);
          }}
        />
        <span role="status" className="inline-flex items-center gap-1">
          {loading && (
            <>
              <Spinner size={14} />
              {page}번째 {unit} 불러오는 중…
            </>
          )}
        </span>
      </div>
      <div
        className="overflow-auto rounded-md border border-border bg-background"
        tabIndex={0}
        role="region"
        aria-label={`원본 ${unit} 보기`}
        aria-busy={loading}
      >
        <img
          src={data.dataUrl}
          alt={`원본 ${unit} ${data.page}`}
          className={`block h-auto ${
            zoom
              ? 'w-[1600px] max-w-none'
              : data.kind === 'image'
                ? 'mx-auto max-w-full'
                : 'w-full'
          } ${loading ? 'opacity-40' : ''}`}
        />
      </div>
      {office && (
        <p className="text-sm text-muted-foreground">
          {item.format === 'xlsx'
            ? '인쇄 영역 기준이며 수식은 저장된 값으로 표시합니다. '
            : ''}
          글꼴·배치는 원본 앱과 다를 수 있습니다.
          {data.limited ? ' 외부 연결과 실행 개체는 표시하지 않습니다.' : ''}
        </p>
      )}
    </div>
  );
}
