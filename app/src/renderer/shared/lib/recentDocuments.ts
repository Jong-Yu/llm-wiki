import { z } from 'zod';

/**
 * 이 기기에서 최근 연 Wiki 문서입니다. ‘찾을 수 없음’ 화면에서 이어서 열 곳을 보여 줄 때만 씁니다.
 * 연결 ID는 연결마다 바뀌므로 사용자·작업 공간 단위로 localStorage에 둡니다.
 */
const entrySchema = z.object({ document: z.string(), openedAt: z.string() });
export type RecentDocument = z.infer<typeof entrySchema>;
const keyPrefix = 'wiki.recent-documents.v1:';
const maxEntries = 10;

function storageKey(userId: string, tenant: string): string {
  return keyPrefix + JSON.stringify([userId, tenant]);
}

/** 저장소가 막혀 있거나 값이 깨져 있으면 빈 목록으로 다룹니다. */
export function readRecentDocuments(
  userId: string,
  tenant: string,
): RecentDocument[] {
  try {
    const raw: unknown = JSON.parse(
      window.localStorage.getItem(storageKey(userId, tenant)) ?? '[]',
    );
    const parsed = z.array(entrySchema).safeParse(raw);
    return parsed.success ? parsed.data.slice(0, maxEntries) : [];
  } catch {
    return [];
  }
}

/** 연 문서를 맨 앞에 두고 같은 주소는 한 번만 남깁니다. 저장 실패는 화면 동작을 막지 않습니다. */
export function recordRecentDocument(
  userId: string,
  tenant: string,
  document: string,
): void {
  const next = [
    { document, openedAt: new Date().toISOString() },
    ...readRecentDocuments(userId, tenant).filter(
      (entry: RecentDocument): boolean => entry.document !== document,
    ),
  ].slice(0, maxEntries);
  try {
    window.localStorage.setItem(
      storageKey(userId, tenant),
      JSON.stringify(next),
    );
  } catch {
    // 저장소가 막힌 환경에서는 최근 목록 없이 동작합니다.
  }
}
