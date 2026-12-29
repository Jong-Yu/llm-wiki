import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { TemplateSession } from '@contracts/templates.contract';
import { templateCatalogKey } from '@renderer/domains/templates';
import type { TemplateCatalog } from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { useReadQueries } from '@renderer/shared/lib/readQueries';

type TemplateStar = {
  /** 바꾸는 중인 템플릿 ID 목록입니다. */
  pending: ReadonlySet<string>;
  error: string;
  toggle: (templateId: string, starred: boolean) => Promise<void>;
};

/** 별표를 켜고 끕니다. 성공하면 목록 캐시의 별표만 고치고 다른 읽기는 다시 하지 않습니다. */
export function useTemplateStar(session: TemplateSession): TemplateStar {
  const client = useQueryClient();
  const { cache } = useReadQueries();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [error, setError] = useState('');
  const running = useRef(new Set<string>());
  async function toggle(templateId: string, starred: boolean): Promise<void> {
    if (running.current.has(templateId)) return;
    running.current.add(templateId);
    setPending(new Set(running.current));
    setError('');
    try {
      const result = await templatesGateway.star({
        ...session,
        templateId,
        starred,
      });
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      client.setQueryData(
        templateCatalogKey(cache, session),
        (value: TemplateCatalog | undefined): TemplateCatalog | undefined =>
          value && {
            ...value,
            items: value.items.map(
              (
                item: TemplateCatalog['items'][number],
              ): TemplateCatalog['items'][number] =>
                item.id === templateId
                  ? { ...item, starred: result.data.starred }
                  : item,
            ),
          },
      );
    } catch {
      setError('별표를 바꾸지 못했습니다. 다시 시도해 주세요.');
    } finally {
      running.current.delete(templateId);
      setPending(new Set(running.current));
    }
  }
  return { pending, error, toggle };
}
