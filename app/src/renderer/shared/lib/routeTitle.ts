import { useEffect, useSyncExternalStore } from 'react';

/** 라우트 안의 화면이 알려 준 현재 제목을 키별로 보관하는 작은 외부 저장소입니다. */
type Entry = { owner: symbol; title: string };

let entries: ReadonlyMap<string, string> = new Map();
const owners = new Map<string, Entry>();
const listeners = new Set<() => void>();
/** 목록·상세에서 본 문서 제목입니다. 그 화면을 떠나도 온톨로지·관계 화면 머리에서 파일 이름 대신 씁니다. */
const seenDocumentTitles = new Map<string, string>();
/** 목록에서 확인한 제목 아래 표시 정보만 보존합니다. 쓰기 기준 판본과 원문은 포함하지 않습니다. */
type DocumentHeading = {
  versionCount?: number;
  sizeBytes?: number;
  sourceTitle?: string;
  updatedAt?: string;
  linked: boolean;
  graphStatus?: 'ready' | 'stale' | 'missing' | 'unknown';
};
export type DocumentRouteEntry = readonly [string, string, DocumentHeading?];
const documentHeadings = new Map<string, DocumentHeading>();

/** 현재 권한에서 마지막으로 본 목록의 정보로 본문을 기다리는 동안만 사용합니다. */
export function seenDocumentHeading(path: string): DocumentHeading | undefined {
  return documentHeadings.get(path);
}

function publish(): void {
  entries = new Map([
    ...[...seenDocumentTitles].map(
      ([path, title]: [string, string]): [string, string] => [
        documentTitleKey(path),
        title,
      ],
    ),
    ...[...owners].map(([key, entry]: [string, Entry]): [string, string] => [
      key,
      entry.title,
    ]),
  ]);
  listeners.forEach((listener: () => void): void => listener());
}

/** 다른 사용자나 작업 공간으로 이전 화면의 문서 이름을 전달하지 않습니다. */
export function clearDocumentTitles(): void {
  if (!seenDocumentTitles.size) return;
  seenDocumentTitles.clear();
  documentHeadings.clear();
  publish();
}

/** 문서 상세가 제목을 알리는 키입니다. 추출 비교도 같은 문서 키를 조회합니다. */
export function documentTitleKey(path: string): string {
  return `document:${path}`;
}

/** 같은 문서에서 최초 추출과 재추출의 제목이 섞이지 않도록 추출안별로 구분합니다. */
export function proposalTitleKey(path: string, proposalId: string): string {
  return `proposal:${path}:${proposalId}`;
}

/** 목록·상세에서 본 적 있는 문서 제목입니다. 없으면 undefined입니다. */
export function seenDocumentTitle(path: string): string | undefined {
  return seenDocumentTitles.get(path);
}

/** 본 문서 제목을 기억합니다(경로 → 제목). 바뀐 것이 있을 때만 알립니다. */
export function rememberDocumentTitles(
  titles: Iterable<DocumentRouteEntry>,
): void {
  let changed = false;
  for (const [path, title, heading] of titles) {
    const value = title.trim();
    if (!path || !value) continue;
    const sameTitle = seenDocumentTitles.get(path) === value;
    const previous = documentHeadings.get(path);
    if (
      sameTitle &&
      (!heading ||
        (previous?.linked === heading.linked &&
          previous.graphStatus === heading.graphStatus &&
          previous.versionCount === heading.versionCount &&
          previous.sizeBytes === heading.sizeBytes &&
          previous.sourceTitle === heading.sourceTitle &&
          previous.updatedAt === heading.updatedAt))
    )
      continue;
    if (heading) documentHeadings.set(path, heading);
    else documentHeadings.delete(path);
    seenDocumentTitles.set(path, value);
    changed = true;
  }
  if (changed) publish();
}

/** 템플릿 상세와 편집이 같은 대상 이름을 알리는 키입니다. */
export function templateTitleKey(templateId: string): string {
  return `template:${templateId}`;
}

/** 원본 상세가 제목을 알리는 키입니다. */
export function sourceTitleKey(sourceId: string): string {
  return `source:${sourceId}`;
}

/** 산출물이 제목을 알리는 키입니다. */
export function artifactTitleKey(artifactId: string): string {
  return `artifact:${artifactId}`;
}

/** 관리자 영역의 공간 상세가 공간 이름을 알리는 키입니다. */
export function adminWorkspaceTitleKey(workspaceId: string): string {
  return `admin-workspace:${workspaceId}`;
}

/** 관리자 영역의 사람 상세가 표시 이름을 알리는 키입니다. */
export function adminUserTitleKey(userId: string): string {
  return `admin-user:${userId}`;
}

/** 개념 탐색이 지금 보는 것(‘…중심’, ‘구조’, ‘‘검색어’ 검색’)을 알리는 키입니다. 시안 OE의 둘째 위치입니다. */
export const ontologyViewTitleKey = 'ontology:view';

/** AI 채팅이 지금 연 대화 제목을 알리는 키입니다. 시안 CH의 ‘AI 채팅 › 대화 제목’입니다. */
export const chatTitleKey = 'chat:title';

/** 화면 쪽: 제목이 있을 때만 알리고, 언마운트·키 변경 때 자기 항목만 해제합니다. */
export function useRouteTitle(key: string, title: string | null): void {
  useEffect((): (() => void) | undefined => {
    if (!title) return undefined;
    const owner = Symbol(key);
    owners.set(key, { owner, title });
    publish();
    return (): void => {
      // 같은 키를 나중에 알린 다른 화면의 제목은 지우지 않습니다.
      if (owners.get(key)?.owner !== owner) return;
      owners.delete(key);
      publish();
    };
  }, [key, title]);
}

/** 앱 틀 쪽: 알려진 제목 전체를 읽습니다. 현재 주소의 키만 조회해 숨겨진 화면이 덮어쓰지 않게 합니다. */
export function useRouteTitles(): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    (listener: () => void): (() => void) => {
      listeners.add(listener);
      return (): void => {
        listeners.delete(listener);
      };
    },
    (): ReadonlyMap<string, string> => entries,
  );
}
