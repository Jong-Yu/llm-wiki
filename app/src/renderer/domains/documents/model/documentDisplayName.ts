import { seenDocumentTitle } from '@renderer/shared/lib/routeTitle';

/** 경로는 그대로 보존하고 사람이 읽는 이름에서만 서버 식별자를 감춥니다. */
export function documentDisplayName(path: string, title?: string): string {
  const opaque =
    /^(?:(?:doc(?:ument)?|source|artifact|draft)[-_])?(?:[a-f0-9]{24,}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i;
  // 제목을 받지 못하면 목록·상세에서 본 제목을 씁니다(시안 OD·RC: 파일 이름 대신 문서 제목).
  const supplied = (title ?? seenDocumentTitle(path))?.trim();
  const extension = /\.(?:md|txt|pdf|docx|xlsx|png|jpe?g|webp|gif|bmp|tiff?)$/i;
  if (supplied && !opaque.test(supplied.replace(extension, '')))
    return supplied;
  const filename = path.split(/[\\/]/).at(-1)?.trim() ?? '';
  const name = filename.replace(extension, '');
  return name && !opaque.test(name) ? name : '제목 없는 문서';
}
