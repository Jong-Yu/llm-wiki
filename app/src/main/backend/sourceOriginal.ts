import { extname } from 'node:path';
import { sourceFormatSchema } from '@contracts/documents.contract';
import type { SourceFormat } from '@contracts/documents.contract';

/** 서버가 허용한 원본 확장자만 사용하며 파일 내용을 실행하지 않습니다. */
export function sourceFileFormat(filename: string): SourceFormat | null {
  const parsed = sourceFormatSchema.safeParse(
    extname(filename).slice(1).toLowerCase(),
  );
  return parsed.success ? parsed.data : null;
}
/** UTF-8 검사와 문자열 미리보기는 텍스트 원본에만 적용합니다. */
export function isTextSource(format: SourceFormat): format is 'md' | 'txt' {
  return format === 'md' || format === 'txt';
}
const OPEN_XML = 'application/vnd.openxmlformats-officedocument';
const MEDIA_TYPES: Record<SourceFormat, string> = {
  md: 'text/markdown',
  txt: 'text/plain',
  pdf: 'application/pdf',
  xlsx: `${OPEN_XML}.spreadsheetml.sheet`,
  docx: `${OPEN_XML}.wordprocessingml.document`,
  pptx: `${OPEN_XML}.presentationml.presentation`,
  ppt: 'application/vnd.ms-powerpoint',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};
/** 서버 다운로드와 업로드에서 동일한 원본 MIME을 사용합니다. */
export function sourceMediaType(format: SourceFormat): string {
  return MEDIA_TYPES[format];
}
/** 텍스트에만 명시 UTF-8 charset이 있는 서버 파일 응답을 대조합니다. */
export function sourceContentType(format: SourceFormat): string {
  const media = sourceMediaType(format);
  return isTextSource(format) ? `${media}; charset=utf-8` : media;
}
// OOXML 패키지 내부 검증은 서버가 수행합니다. 이미지는 최소 서명만 확인합니다.
const ZIP = ['PK\x03\x04'];
const JPEG = ['\xff\xd8\xff'];
const TIFF = ['II*\0', 'MM\0*'];
const SIGNATURES: Record<Exclude<SourceFormat, 'md' | 'txt'>, string[]> = {
  pdf: ['%PDF-'],
  xlsx: ZIP,
  docx: ZIP,
  pptx: ZIP,
  ppt: ['\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1'],
  png: ['\x89PNG\r\n\x1a\n'],
  jpg: JPEG,
  jpeg: JPEG,
  gif: ['GIF87a', 'GIF89a'],
  webp: ['RIFF'],
  bmp: ['BM'],
  tif: TIFF,
  tiff: TIFF,
};
/** 서버와 같은 최소 파일 서명을 확인하며 PDF·압축·문서 코드는 해석하거나 실행하지 않습니다. */
export function sourceSignatureMatches(
  format: SourceFormat,
  bytes: Uint8Array,
): boolean {
  if (isTextSource(format)) return true;
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1');
  return (
    SIGNATURES[format].some((signature: string): boolean =>
      head.startsWith(signature),
    ) &&
    (format !== 'webp' || head.slice(8) === 'WEBP')
  );
}
/** BOM·CRLF도 원문 바이트의 일부이므로 자동 제거하거나 줄바꿈을 바꾸지 않습니다. */
export function sourceText(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    bytes,
  );
}
