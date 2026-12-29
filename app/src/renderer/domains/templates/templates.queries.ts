import { useQuery } from '@tanstack/react-query';
import type {
  UseQueryResult,
  QueryFunctionContext,
} from '@tanstack/react-query';
import type {
  TemplateSession,
  TemplateDetail,
  TemplateListResult,
  TemplateMetadata,
  TemplatesBridge,
} from '@contracts/templates.contract';
import {
  ReadQueryError,
  useReadQueries,
} from '@renderer/shared/lib/readQueries';
import type { ReadQueryCache } from '@renderer/shared/lib/readQueries';

export type TemplateCatalog = Extract<TemplateListResult, { ok: true }>['data'];

/** 전체 목록의 캐시 자리이며 별표를 바꾼 뒤에도 같은 자리를 고칩니다. */
export function templateCatalogKey(
  cache: ReadQueryCache,
  session: TemplateSession,
): readonly unknown[] {
  return cache.key('templates', session);
}

/** 템플릿 최신 상세의 캐시 자리이며 저장한 결과도 같은 자리에 넣습니다. */
export function templateDetailKey(
  cache: ReadQueryCache,
  session: TemplateSession,
  templateId: string | null,
): readonly unknown[] {
  return cache.key('template', session, templateId);
}

/** 공개 범위와 접근 판본을 모두 키에 담아 다른 공간의 템플릿을 재사용하지 않습니다. */
export function useTemplateCatalogQuery(
  session: TemplateSession,
  gateway: TemplatesBridge,
  search?: string,
): UseQueryResult<TemplateCatalog, Error> {
  const { cache, snapshot } = useReadQueries();
  return useQuery({
    queryKey:
      search === undefined
        ? templateCatalogKey(cache, session)
        : [...templateCatalogKey(cache, session), 'search', search],
    enabled: !snapshot.failure && search !== '',
    queryFn: async ({
      signal,
    }: QueryFunctionContext): Promise<TemplateCatalog> => {
      const result = await gateway.list(
        search ? { ...session, search } : session,
      );
      signal.throwIfAborted();
      if (!result.ok) throw new ReadQueryError(result.error);
      return result.data;
    },
  });
}

/** 편집의 기준 판본은 폼이 별도로 보존하고 읽기 캐시는 최신 상세만 갱신합니다. */
export function useTemplateQuery(
  session: TemplateSession,
  templateId: string | null,
  gateway: TemplatesBridge,
): UseQueryResult<TemplateDetail, Error> {
  const { cache, snapshot } = useReadQueries();
  return useQuery({
    queryKey: templateDetailKey(cache, session, templateId),
    enabled: !!templateId && !snapshot.failure,
    queryFn: async ({
      signal,
    }: QueryFunctionContext): Promise<TemplateDetail> => {
      if (!templateId) throw new Error('템플릿을 선택해 주세요.');
      const result = await gateway.read({ ...session, templateId });
      signal.throwIfAborted();
      if (!result.ok) throw new ReadQueryError(result.error);
      return result.data;
    },
  });
}

/**
 * 판본의 첫 장 그림을 읽습니다. 판본마다 그림이 바뀌지 않으므로 오래 둡니다.
 * 그림이 없는 판본(thumbnail null)은 묻지 않습니다.
 */
export function useTemplateThumbnailQuery(
  session: TemplateSession,
  template: Pick<TemplateMetadata, 'id' | 'revision' | 'thumbnail'>,
  gateway: TemplatesBridge,
): UseQueryResult<string, Error> {
  const { cache, snapshot } = useReadQueries();
  return useQuery({
    queryKey: cache.key(
      'template-thumbnail',
      session,
      template.id,
      template.revision,
    ),
    enabled: template.thumbnail !== null && !snapshot.failure,
    staleTime: Infinity,
    retry: false,
    queryFn: async ({ signal }: QueryFunctionContext): Promise<string> => {
      const result = await gateway.thumbnail({
        ...session,
        templateId: template.id,
        revision: template.revision,
      });
      signal.throwIfAborted();
      if (!result.ok) throw new ReadQueryError(result.error);
      return result.data.dataUrl;
    },
  });
}

/** 목록과 채팅이 같은 파일 형식 이름을 표시합니다. */
export function templateFileType(filename: string): string {
  const extension = filename.includes('.') ? filename.split('.').pop() : '';
  return extension?.toLocaleUpperCase() || '파일';
}
