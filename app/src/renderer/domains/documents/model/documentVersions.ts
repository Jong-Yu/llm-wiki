import { z } from 'zod';
const revision = z.string().regex(/^[a-f0-9]{64}$/);
/** 현재 문서와 결과물의 근거를 대조할 때 같은 전체 버전 응답을 검사합니다. */
const versionSchema = z.object({
  history_id: z.string(),
  revision,
  size_bytes: z.number().int().nonnegative(),
  archived_at: z.string().nullable(),
  author: z
    .union([
      z.string(),
      z
        .object({ user_id: z.string(), display_name: z.string().optional() })
        .catchall(z.json()),
    ])
    .nullable(),
  origin: z.object({ kind: z.string() }).catchall(z.json()).optional(),
  reason: z.string().nullable(),
});
export const historySchema = z.object({
  document: z.string(),
  current: z.object({ revision }),
  items: z.array(versionSchema),
  catalog_revision: revision,
  next_cursor: z.string().nullable(),
  complete: z.boolean(),
  truncated: z.boolean(),
  skipped: z.array(z.object({ history_id: z.string(), code: z.string() })),
  requires_refresh: z.boolean(),
});
export const historicalSchema = versionSchema.extend({
  document: z.string(),
  content: z.string(),
});
