import { z } from 'zod';
import {
  notificationReadSchema,
  notificationSessionSchema,
} from './notifications.contract';
import { sourcePreviewRequestSchema } from './documents.contract';

export const SOURCE_VISUAL_PREVIEW_CHANNELS = {
  read: 'source-visual-previews:read',
  release: 'source-visual-previews:release',
} as const;
const previewPosition = {
  previewId: z.string().regex(/^[a-f0-9]{32}$/),
  page: z.number().int().min(1).max(100000),
};
/** 등록 작업의 고정 원본 또는 원본 상세에서 고른 판본 하나를 요청합니다. */
export const sourceVisualPreviewRequestSchema = z.union([
  notificationReadSchema.extend(previewPosition),
  notificationSessionSchema.extend({
    ...previewPosition,
    source: sourcePreviewRequestSchema,
  }),
]);
export const sourceVisualPreviewReleaseSchema = z.strictObject({
  previewId: z.string().regex(/^[a-f0-9]{32}$/),
});
const failure = z.object({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    status: z.number().optional(),
  }),
});
export const sourceVisualPreviewResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.object({
      previewId: z.string().regex(/^[a-f0-9]{32}$/),
      page: z.number().int().min(1).max(100000),
      pageCount: z.number().int().min(1).max(100000),
      kind: z.enum(['office', 'image', 'pdf']),
      limited: z.boolean(),
      /** 엑셀 화면이 속한 시트 이름입니다. */
      label: z.string().optional(),
      dataUrl: z
        .string()
        .max(12 * 1024 * 1024)
        .startsWith('data:image/png;base64,'),
    }),
  }),
  failure,
]);
export const sourceVisualPreviewReleaseResultSchema = z.discriminatedUnion(
  'ok',
  [z.object({ ok: z.literal(true) }), failure],
);
export type SourceVisualPreviewRequest = z.infer<
  typeof sourceVisualPreviewRequestSchema
>;
export type SourceVisualPreviewReleaseRequest = z.infer<
  typeof sourceVisualPreviewReleaseSchema
>;
export type SourceVisualPreviewResult = z.infer<
  typeof sourceVisualPreviewResultSchema
>;
export type SourceVisualPreviewReleaseResult = z.infer<
  typeof sourceVisualPreviewReleaseResultSchema
>;
export type SourceVisualPreviewsBridge = {
  read: (
    request: SourceVisualPreviewRequest,
  ) => Promise<SourceVisualPreviewResult>;
  release: (
    request: SourceVisualPreviewReleaseRequest,
  ) => Promise<SourceVisualPreviewReleaseResult>;
};
