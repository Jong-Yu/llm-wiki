import { Spinner } from '@renderer/shared/ui/Spinner';
import { Button } from '@renderer/shared/ui/Button';
import { documentDisplayName } from '@renderer/domains/documents';
import { Icon } from '@renderer/shared/ui/Icon';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import { ConnectionNotice } from '@renderer/shared/ui/PageNotice';
import { useAiConnection } from '@renderer/platform/aiConnection';
import {
  formatTimestamp,
  formatTimestampWithZone,
} from '@renderer/shared/lib/formatTimestamp';
import { availableExportFormats } from '@renderer/platform/fileExports';
import { exportFormatSchema } from '@contracts/fileExports.contract';
import type { ExportFormat } from '@contracts/fileExports.contract';
import { sourceTitleKey, useRouteTitle } from '@renderer/shared/lib/routeTitle';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { ChangeEvent, JSX } from 'react';
import { Link, useSearchParams } from 'react-router';
import {
  exportLinkedDocument,
  readSourceDetail,
  readSourceDocuments,
} from '../api/sourceDetail.api';
import type {
  SourceDetail as SourceDetailValue,
  LinkedSourceDocuments,
} from '../api/sourceDetail.api';
import { SourceVisualPreview } from './SourceVisualPreview';
import { useLibrarySourcePreview } from '../model/useLibrarySourcePreview';
import { useSourceAnalysis } from '../model/useSourceAnalysis';
import type { SourceAnalysisStarter } from '../model/documentLibrary.types';
import {
  SkeletonBar,
  SkeletonList,
  SkeletonText,
} from '@renderer/shared/ui/Skeleton';
import styles from './DocumentLibrary.module.scss';

type SourceDetailProps = {
  sourceId: string;
  version: string;
  /** 이미 등록된 원본의 분석 시작입니다. 다른 feature의 후처리를 페이지가 연결합니다. */
  analysisStarter: SourceAnalysisStarter;
  /** 문서 상세의 ‘원본’ 탭 안에 넣을 때: 머리줄 단추를 그리지 않고 판본 변경을 호출자에게 넘깁니다. */
  embedded?: { onVersionChange: (version: string) => void };
};

/** 문서 내보내기 형식의 화면 이름입니다. 표·슬라이드를 새로 만드는 xlsx·pptx는 산출물 화면에서만 고릅니다. */
const EXPORT_FORMAT_LABELS: Partial<Record<ExportFormat, string>> = {
  md: 'Markdown (.md)',
  txt: '텍스트 (.txt)',
  docx: 'Word (.docx)',
  pdf: 'PDF (.pdf)',
};

/** 보관 시각만 사람이 읽는 형식으로 바꾸고 유효하지 않은 값은 추정하지 않습니다. */
function versionTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '등록 시각 미기록'
    : formatTimestamp(value);
}

/** 원본의 판본·미리보기·파생 문서를 주소가 있는 일반 상세 화면으로 표시합니다. */
export function SourceDetail({
  sourceId,
  version,
  analysisStarter,
  embedded,
}: SourceDetailProps): JSX.Element {
  const [, setParameters] = useSearchParams();
  const [detail, setDetail] = useState<SourceDetailValue | null>(null);
  const [linked, setLinked] = useState<LinkedSourceDocuments | null>(null);
  const [error, setError] = useState('');
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('md');
  const preview = useLibrarySourcePreview();
  const aiRequired = useAiConnection().status === 'required';
  const analysis = useSourceAnalysis(
    detail?.scope ?? null,
    detail ? [detail.item] : [],
    analysisStarter,
  );
  const analysisView = detail ? analysis.viewOf(detail.item) : null;
  // 원본 제목을 위치 경로·탭 제목에 알립니다.
  useRouteTitle(
    sourceTitleKey(sourceId),
    detail ? documentDisplayName(detail.item.title) : null,
  );
  const generation = useRef(0);
  const loadSource = useEffectEvent(async (request: number): Promise<void> => {
    try {
      const value = await readSourceDetail(sourceId, version);
      if (request !== generation.current) return;
      setDetail(value);
      preview.open(value.item, value.scope);
      const documents = await readSourceDocuments(value, null);
      if (request === generation.current) setLinked(documents);
    } catch (reason: unknown) {
      if (request === generation.current) {
        setDetail(null);
        preview.close();
        setError(
          reason instanceof Error
            ? reason.message
            : '원본을 확인하지 못했습니다.',
        );
      }
    }
  });
  const clearSource = useEffectEvent((): void => {
    setDetail(null);
    setLinked(null);
    setError('');
    preview.close();
    setRefresh((value: number): number => value + 1);
  });
  useEffect((): (() => void) => {
    const request = ++generation.current;
    void loadSource(request);
    const invalidate = (): void => clearSource();
    window.addEventListener('wiki-connection-changed', invalidate);
    return (): void => {
      generation.current += 1;
      window.removeEventListener('wiki-connection-changed', invalidate);
    };
  }, [sourceId, version, refresh]);
  /** 같은 원본 판본의 다음 문서 범위만 이어 읽습니다. */
  async function loadMore(): Promise<void> {
    if (!detail || !linked?.nextCursor || loadingLinks) return;
    const request = generation.current;
    setLoadingLinks(true);
    try {
      const next = await readSourceDocuments(detail, linked.nextCursor);
      if (request === generation.current)
        setLinked({
          ...next,
          documents: [...linked.documents, ...next.documents],
          incomplete: next.incomplete || linked.omitted,
          omitted: next.omitted || linked.omitted,
        });
    } catch (reason: unknown) {
      if (request === generation.current)
        setError(
          reason instanceof Error
            ? reason.message
            : '문서 목록을 확인하지 못했습니다.',
        );
    } finally {
      if (request === generation.current) setLoadingLinks(false);
    }
  }
  const state = preview.state;
  const selected = detail?.versions.versions.find(
    (item: SourceDetailValue['versions']['versions'][number]): boolean =>
      item.sourceVersion === detail.item.sourceVersion,
  );
  const progressPath =
    analysisView?.progressPath ??
    (analysisView?.jobId
      ? `/documents?${new URLSearchParams({ jobId: analysisView.jobId })}`
      : null);
  const firstLinked = linked?.documents[0];
  const exportFormats = availableExportFormats().filter(
    (item: ExportFormat): boolean => item in EXPORT_FORMAT_LABELS,
  );
  const canExport =
    !!detail && !!firstLinked && exportFormats.includes(exportFormat);
  // 원본 서식이 표·셀·그림인 형식은 변환된 문서로 대신하지 않고 원본 내려받기로 안내합니다.
  const restoresPoorly =
    detail?.item.format === 'xlsx' ||
    !!detail?.item.format.match(/^(png|jpe?g|gif|webp|bmp|tiff?)$/);
  /** 원본에서 만든 문서의 현재 본문을 내려받습니다. 중복 요청은 막습니다. */
  async function exportCurrent(): Promise<void> {
    if (!detail || !firstLinked || exporting) return;
    setExporting(true);
    setExportMessage('');
    const result = await exportLinkedDocument(
      detail,
      firstLinked.document,
      documentDisplayName(
        firstLinked.document,
        typeof firstLinked.metadata?.title === 'string'
          ? firstLinked.metadata.title
          : undefined,
      ),
      exportFormat,
    );
    setExporting(false);
    setExportMessage(result.message);
  }
  return (
    <section
      className={`${styles.library} ${styles.sourceDetail}`}
      aria-label="등록 원본 상세"
    >
      {!embedded && (
        <HeaderActions>
          {detail && analysisView?.progressPath && (
            <Link
              className={styles.primary}
              to={analysisView.progressPath}
              state={{
                workflowReturnTo: `/source?${new URLSearchParams({ sourceId, version })}`,
              }}
            >
              작업 보기
            </Link>
          )}
          {detail &&
            analysisView?.kind === 'none' &&
            !analysisView.progressPath && (
              <Button
                variant="primary"
                type="submit"

                disabled={aiRequired}
                onClick={(): void => {
                  void analysis.start(detail.item);
                }}
              >
                분석 시작
              </Button>
            )}
          {detail && analysisView?.jobId && !analysisView.progressPath && (
            <Link
              className={styles.primary}
              to={`/jobs?jobId=${encodeURIComponent(analysisView.jobId)}`}
            >
              작업 보기
            </Link>
          )}
        </HeaderActions>
      )}
      {aiRequired && detail && (
        <ConnectionNotice
          kind="ai-required"
          action={
            <Link className={styles.primary} to="/settings?section=ai">
              AI 연결하기
            </Link>
          }
        />
      )}
      {analysis.message && <p role="alert">{analysis.message}</p>}
      {error && (
        <div role="alert">
          <p>{error}</p>
          <Button
            variant="surface"
            type="submit"

            onClick={(): void => {
              setError('');
              setDetail(null);
              preview.close();
              setRefresh(refresh + 1);
            }}
          >
            다시 확인
          </Button>
        </div>
      )}
      {!detail && !error && (
        <SkeletonList
          label="원본을 불러오는 중"
          className={styles.sourceSkeleton}
        >
          <div className={styles.sourceToolbar} aria-hidden="true">
            {[0, 1, 2, 3, 4].map((index: number): JSX.Element => (
              <span className={styles.chip} key={index}>
                <SkeletonBar shape="badge" />
              </span>
            ))}
          </div>
          <div className={styles.sourcePreview}>
            <SkeletonText lines={8} />
          </div>
        </SkeletonList>
      )}
      {detail && (
        <>
          <div className={styles.sourceLayout}>
            <aside className={styles.sourceDetails} aria-label="원본 정보">
              <div className="grid gap-1">
                <strong className="font-medium">
                  {selected?.filename ?? detail.item.title}
                </strong>
                <span className="text-sm text-muted-foreground">
                  {detail.item.format.toUpperCase()} ·{' '}
                  {detail.item.sizeBytes < 1024
                    ? `${detail.item.sizeBytes.toLocaleString('ko-KR')} B`
                    : `${(detail.item.sizeBytes / 1024).toLocaleString('ko-KR', { maximumFractionDigits: 1 })} KB`}
                  {analysisView?.pageCount
                    ? ` · ${analysisView.pageCount}쪽`
                    : ''}
                </span>
              </div>
              <label className={styles.sourceVersionChoice}>
                <span className="text-sm text-muted-foreground">버전</span>
                <select
                  aria-label="버전"
                  value={detail.item.sourceVersion}
                  onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
                    if (embedded) embedded.onVersionChange(event.target.value);
                    else
                      setParameters({ sourceId, version: event.target.value });
                  }}
                >
                  {detail.versions.versions.map(
                    (
                      item: SourceDetailValue['versions']['versions'][number],
                      index: number,
                    ): JSX.Element => (
                      <option
                        key={item.sourceVersion}
                        value={item.sourceVersion}
                      >
                        버전 {index + 1} · {versionTime(item.createdAt)}
                        {item.sourceVersion === detail.versions.currentVersion
                          ? ' · 최신'
                          : ''}
                      </option>
                    ),
                  )}
                </select>
              </label>
              <button
                className={`${styles.chip} ${styles.linkChip}`}
                disabled={!state || state.downloading}
                aria-busy={state?.downloading}
                onClick={(): void => {
                  void preview.download();
                }}
              >
                {state?.downloading ? (
                  <Spinner size={14} />
                ) : (
                  <Icon name="download" size={14} />
                )}
                {state?.downloading ? '내려받는 중…' : '내려받기'}
              </button>
              <div className="grid min-w-0 gap-1">
                <span className="text-sm text-muted-foreground">
                  이 원본으로 만든 문서
                </span>
                {!linked ? (
                  <span
                    className={styles.chip}
                    role="status"
                    aria-label="생성된 문서를 불러오는 중"
                  >
                    <SkeletonBar shape="badge" />
                  </span>
                ) : linked.documents.length === 0 ? (
                  <span className={`${styles.chip} ${styles.mutedChip}`}>
                    생성된 문서 없음
                  </span>
                ) : (
                  linked.documents.map(
                    (
                      item: LinkedSourceDocuments['documents'][number],
                    ): JSX.Element => (
                      <Link
                        key={item.document}
                        className="flex min-w-0 items-center gap-1 py-1 text-primary hover:underline"
                        to={`/document?${new URLSearchParams({ path: item.document })}`}
                      >
                        <Icon name="file-text" size={14} />
                        <span className={styles.srOnly}>생성된 문서: </span>
                        {documentDisplayName(
                          item.document,
                          typeof item.metadata?.title === 'string'
                            ? item.metadata.title
                            : undefined,
                        )}
                      </Link>
                    ),
                  )
                )}
                {linked?.nextCursor && (
                  <Button
                    variant="surface"
                    type="submit"

                    disabled={loadingLinks}
                    onClick={(): void => {
                      void loadMore();
                    }}
                  >
                    {loadingLinks && <Spinner />}
                    {loadingLinks ? '조회 중…' : '다음 문서 범위 확인'}
                  </Button>
                )}
              </div>
              <div className="grid gap-1">
                <span className="text-sm text-muted-foreground">등록</span>
                {selected && (
                  <time
                    dateTime={selected.createdAt}
                    title={formatTimestampWithZone(selected.createdAt)}
                  >
                    {versionTime(selected.createdAt)}
                  </time>
                )}
                {analysisView?.label && <span>{analysisView.label}</span>}
                {progressPath && (
                  <Link
                    className="w-fit py-1 text-primary hover:underline"
                    to={progressPath}
                  >
                    등록 진행 보기
                  </Link>
                )}
              </div>
              {canExport && (
                <label className={styles.sourceVersionChoice}>
                  <span className={styles.srOnly}>내보내기 형식</span>
                  <select
                    aria-label="내보내기 형식"
                    value={exportFormat}
                    disabled={exporting}
                    onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
                      const next = exportFormatSchema.safeParse(
                        event.target.value,
                      );
                      if (next.success) setExportFormat(next.data);
                    }}
                  >
                    {exportFormats.map((item: ExportFormat): JSX.Element => (
                      <option key={item} value={item}>
                        {EXPORT_FORMAT_LABELS[item]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {canExport && (
                <Button
                  variant="surface"
                  type="submit"

                  disabled={exporting}
                  aria-busy={exporting}
                  onClick={(): void => {
                    void exportCurrent();
                  }}
                >
                  {exporting ? <Spinner /> : <Icon name="download" />}
                  {exporting ? '내보내는 중…' : '내보내기'}
                </Button>
              )}
              {state?.downloadMessage && (
                <p role={state.downloadFailed ? 'alert' : 'status'}>
                  {state.downloadMessage}
                </p>
              )}
              {exportMessage && <p role="status">{exportMessage}</p>}
              {canExport && restoresPoorly && (
                <p className={styles.notice}>
                  내보내기는 변환된 문서를 저장합니다. 원본 표·서식·그림은
                  ‘내려받기’로 받아 주세요.
                </p>
              )}
              {linked?.incomplete && (
                <p className={styles.notice} role="status">
                  생성된 문서 목록의 일부만 확인했습니다.
                </p>
              )}
            </aside>
            <section className={styles.sourcePreview} aria-label="원본 내용">
              {!state?.result ? (
                <SkeletonList
                  label="원본 미리보기를 불러오는 중"
                  className={styles.sourceSkeleton}
                >
                  <SkeletonText lines={8} />
                </SkeletonList>
              ) : !state.result.ok ? (
                <div role="alert">
                  <p>{state.result.error.message}</p>
                  <Button
                    variant="surface"
                    type="submit"

                    onClick={(): void =>
                      preview.open(detail.item, detail.scope)
                    }
                  >
                    미리보기 다시 확인
                  </Button>
                </div>
              ) : state.result.data.previewStatus === 'text' ? (
                <>
                  {/\[(?:비밀번호|인증키|주민등록번호) 가림\]/.test(
                    state.result.data.content ?? '',
                  ) && (
                    <p className={styles.notice} role="status">
                      비밀번호·인증키·주민등록번호 값을 가려서 등록한
                      원본입니다.
                    </p>
                  )}
                  <pre>
                    {state.result.data.content || '본문이 비어 있습니다.'}
                  </pre>
                </>
              ) : (
                <SourceVisualPreview
                  key={`${detail.item.sourceId}:${detail.item.sourceVersion}`}
                  item={detail.item}
                  scope={detail.scope}
                  downloading={state.downloading}
                  onDownload={(): void => {
                    void preview.download();
                  }}
                />
              )}
            </section>
          </div>
        </>
      )}
    </section>
  );
}
