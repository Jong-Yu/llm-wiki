import { z } from 'zod';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import type { WorkspaceResult } from '@contracts/workspace.contract';
import { workspaceGateway } from '@renderer/platform/workspace';
import { notificationSession } from '../model/notificationView';

const newsItemSchema = z.discriminatedUnion('kind', [
  z.object({
    key: z.string(),
    kind: z.literal('document_saved'),
    document: z.string(),
    time: z.string(),
    count: z.number().int().min(1),
    actor_name: z.string().nullable(),
    origin: z.enum(['human', 'ai', 'unknown']),
    reason: z.string().nullable(),
    unread: z.boolean(),
  }),
  z.object({
    key: z.string(),
    kind: z.literal('relations_ready'),
    document: z.string(),
    time: z.string(),
    count: z.number().int().min(1),
    unread: z.boolean(),
  }),
]);
const newsSchema = z.object({
  items: z.array(newsItemSchema),
  total_count: z.number().int(),
  unread_count: z.number().int(),
  window_days: z.number().int(),
  complete: z.boolean(),
});
export type NewsItem = z.infer<typeof newsItemSchema>;
export type NewsPage = z.infer<typeof newsSchema>;

/** 소식 요청 실패입니다. 화면은 알림 목록과 따로 오류를 보여 줍니다. */
export class NewsError extends Error {
  /** 소식 조회가 없는 옛 서버입니다. 화면은 소식 칸을 숨깁니다. */
  readonly unsupported: boolean;
  readonly code?: string;
  readonly retry?: string;

  constructor(
    message: string,
    error?: Extract<WorkspaceResult, { ok: false }>['error'],
  ) {
    super(message);
    this.name = 'NewsError';
    this.unsupported = error?.status === 404 || error?.status === 405;
    this.code = error?.code;
    this.retry = error?.retry;
  }
}

async function run(
  scope: SourceConversionScope,
  request:
    | { operation: 'newsQuery'; input: { limit: number } }
    | { operation: 'newsSeen'; input: Record<string, never> }
    | { operation: 'newsDismiss'; input: { keys: string[] } },
): Promise<unknown> {
  const result = await workspaceGateway.execute({
    ...notificationSession(scope),
    ...request,
  });
  if (!result.ok) throw new NewsError(result.error.message, result.error);
  return result.data.data;
}

/** 최근 7일 소식을 읽습니다. 모양이 다르면 보여 주지 않습니다. */
export async function readNews(
  scope: SourceConversionScope,
): Promise<NewsPage> {
  const parsed = newsSchema.safeParse(
    await run(scope, { operation: 'newsQuery', input: { limit: 50 } }),
  );
  if (!parsed.success)
    throw new NewsError('소식 응답을 읽지 못했습니다. 새로고침해 주세요.');
  return parsed.data;
}

/** 지금까지의 소식을 이 사람만 읽음으로 둡니다. */
export async function markNewsSeen(
  scope: SourceConversionScope,
): Promise<void> {
  await run(scope, { operation: 'newsSeen', input: {} });
}

/** 고른 소식을 이 사람의 목록에서만 뺍니다. */
export async function dismissNews(
  scope: SourceConversionScope,
  key: string,
): Promise<void> {
  await run(scope, { operation: 'newsDismiss', input: { keys: [key] } });
}
