import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { readSourceDetail, readSourceDocuments } from '../api/sourceDetail.api';
import type {
  LinkedSourceDocuments,
  SourceDetail,
} from '../api/sourceDetail.api';
import { useLibrarySourcePreview } from './useLibrarySourcePreview';

type SourceDetailModel = {
  detail: SourceDetail | null;
  /** 이 판본에서 만든 문서입니다. 아직 읽지 못했으면 null입니다. */
  linked: LinkedSourceDocuments | null;
  error: string;
  loadingLinks: boolean;
  preview: ReturnType<typeof useLibrarySourcePreview>;
  reload: () => void;
  loadMore: () => Promise<void>;
};

/** 원본 판본·미리보기·파생 문서를 함께 읽고, 대상이나 연결이 바뀌면 늦은 응답을 버립니다. */
export function useSourceDetail(
  sourceId: string,
  version: string,
): SourceDetailModel {
  const [detail, setDetail] = useState<SourceDetail | null>(null);
  const [linked, setLinked] = useState<LinkedSourceDocuments | null>(null);
  const [error, setError] = useState('');
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const preview = useLibrarySourcePreview();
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
  /** 원본을 다시 읽습니다. 연결 문서 목록은 새 목록이 올 때까지 그대로 둡니다. */
  function reload(): void {
    setDetail(null);
    setError('');
    setLoadingLinks(false);
    preview.close();
    setRefresh((value: number): number => value + 1);
  }
  const connectionChanged = useEffectEvent((): void => {
    setLinked(null);
    reload();
  });
  useEffect((): (() => void) => {
    const request = ++generation.current;
    void loadSource(request);
    const invalidate = (): void => connectionChanged();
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
  return { detail, linked, error, loadingLinks, preview, reload, loadMore };
}
