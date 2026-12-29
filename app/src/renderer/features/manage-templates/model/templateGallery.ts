import type { TemplateSummary } from '@contracts/templates.contract';

export const ALL_CATEGORIES = '__all__';
const NO_CATEGORY = '__none__';

export type TemplateGallery = {
  counts: ReadonlyMap<string, number>;
  /** 이름이 있는 분류이며 템플릿이 많은 순서, 같으면 가나다순입니다(시안 TP-01). */
  categories: string[];
  /** 고른 분류가 사라졌으면 전체로 돌아갑니다. */
  activeCategory: string;
  matches: TemplateSummary[];
  /** 별표한 것만 많이 쓴 순서로 모읍니다. */
  starred: TemplateSummary[];
};

function categoryOf(item: TemplateSummary): string {
  return item.category.trim() || NO_CATEGORY;
}

/** 서버가 지침에서 찾은 것과 이름·파일명·분류가 맞는 것을 고른 분류 안에서 모읍니다. */
export function templateGallery(
  items: readonly TemplateSummary[],
  keyword: string,
  found: readonly TemplateSummary[],
  category: string,
): TemplateGallery {
  const foundIds = new Set(
    found.map((item: TemplateSummary): string => item.id),
  );
  const counts = new Map<string, number>();
  for (const item of items) {
    const name = categoryOf(item);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const categories = [...counts]
    .filter(([name]: [string, number]): boolean => name !== NO_CATEGORY)
    .sort(
      (a: [string, number], b: [string, number]): number =>
        b[1] - a[1] || a[0].localeCompare(b[0], 'ko'),
    )
    .map(([name]: [string, number]): string => name);
  const activeCategory = counts.has(category) ? category : ALL_CATEGORIES;
  const matches = items.filter(
    (item: TemplateSummary): boolean =>
      (activeCategory === ALL_CATEGORIES ||
        categoryOf(item) === activeCategory) &&
      (!keyword ||
        foundIds.has(item.id) ||
        `${item.name}\n${item.filename}\n${item.category}`
          .toLocaleLowerCase()
          .includes(keyword)),
  );
  const starred = matches
    .filter((item: TemplateSummary): boolean => item.starred)
    .sort(
      (a: TemplateSummary, b: TemplateSummary): number =>
        b.usageCount - a.usageCount,
    );
  return { counts, categories, activeCategory, matches, starred };
}
