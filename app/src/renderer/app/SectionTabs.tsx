import type { JSX } from 'react';
import { Link } from 'react-router';
import { cn } from '@renderer/shared/lib/cn';

type SectionTabsProps = { pathname: string; search: string };
type Section = { path: string; label: string };

/**
 * 한 메뉴 아래 모인 기존 화면을 머리줄에서 오가는 구간 탭입니다.
 * 새 할 일 화면(작업 1)·문서 목록 탭(작업 3)이 생기면 그 화면 안의 탭으로 옮기고 이 부품을 지웁니다.
 */
const groups: readonly (readonly Section[])[] = [
  [
    { path: '/review', label: '처리할 일' },
    { path: '/notifications', label: '소식' },
  ],
  [
    { path: '/documents', label: '문서' },
    { path: '/documents/trash', label: '휴지통' },
  ],
];

/** 지금 주소가 묶음의 첫 화면일 때만 구간 탭을 보입니다(등록 진행처럼 조건이 붙은 주소는 제외). */
export function SectionTabs({
  pathname,
  search,
}: SectionTabsProps): JSX.Element | null {
  const group = groups.find((sections: readonly Section[]): boolean =>
    sections.some((section: Section): boolean => section.path === pathname),
  );
  if (!group || (pathname === '/documents' && search !== '')) return null;
  return (
    <nav
      data-slot="section-tabs"
      aria-label="구간"
      className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-muted p-1"
    >
      {group.map((section: Section): JSX.Element => (
        <Link
          key={section.path}
          to={section.path}
          aria-current={section.path === pathname ? 'page' : undefined}
          className={cn(
            'focus-ring inline-flex h-6 items-center rounded-md px-3 text-sm text-muted-foreground hover:text-foreground',
            section.path === pathname &&
              'bg-background font-medium text-foreground shadow-sm',
          )}
        >
          {section.label}
        </Link>
      ))}
    </nav>
  );
}
