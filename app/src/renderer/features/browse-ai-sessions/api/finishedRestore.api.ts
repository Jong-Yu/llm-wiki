import type { AnalysisJob } from '@contracts/analysis.contract';
import { questionRunsGateway } from '@renderer/platform/questionRuns';
import { analysisGateway } from '@renderer/platform/analysis';
import { finishedScopeKey, restoreFinished } from '../model/finishedActivities';
import { assertSessionScope, readSessionScope } from './aiSessions.api';

/** 복원을 위해 읽는 작업 페이지의 상한입니다(페이지당 20건). */
const maxPages = 20;
/** 현재 연결의 사용자·공간 단위 확인 기록 키를 알려 줍니다. 연결이 없으면 던집니다. */
export async function readFinishedScope(): Promise<{
  connectionId: string;
  key: string;
}> {
  const scope = await readSessionScope();
  // 같은 연결에서도 작업 공간을 바꿀 수 있으므로 매번 현재 선택을 사용합니다.
  const key = finishedScopeKey(
    scope.expectedScope.userId,
    scope.expectedScope.tenant,
  );
  return { connectionId: scope.connectionId, key };
}

/**
 * 서버의 내 분석 작업 기록을 읽어, 앱이 꺼진 사이 끝난 작업을 확인 목록에 복원합니다.
 * 읽기만 하며 새 실행을 만들지 않습니다.
 */
export async function restoreFinishedFromServer(): Promise<void> {
  const scope = await readSessionScope();
  const key = finishedScopeKey(
    scope.expectedScope.userId,
    scope.expectedScope.tenant,
  );
  const startedAt = new Date().toISOString();
  const jobs: AnalysisJob[] = [];
  let complete = true;
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await analysisGateway.list({
      connectionId: scope.connectionId,
      sourceId: null,
      cursor,
    });
    if (!result.ok) {
      complete = false;
      break;
    }
    const value = result.data;
    if (value.truncated || value.skippedCount > 0 || value.requiresRefresh)
      complete = false;
    jobs.push(...value.items);
    cursor = value.nextCursor;
    if (cursor === null) break;
    if (page === maxPages - 1) complete = false;
  }
  // 조회 중 다른 계정·공간으로 바뀐 응답은 기록하지 않습니다.
  await assertSessionScope(scope);
  restoreFinished(key, jobs, startedAt, complete);
}

/** 트레이가 열려 있는 동안에만 최근 작업의 질문 이름을 읽습니다. 기기 기록에는 남기지 않습니다. */
export async function readFinishedQuestionTitles(
  key: string,
  wanted: ReadonlySet<string>,
): Promise<ReadonlyMap<string, string>> {
  const names = new Map<string, string>();
  const scope = await readSessionScope();
  if (
    finishedScopeKey(scope.expectedScope.userId, scope.expectedScope.tenant) !==
    key
  )
    return names;
  let cursor: string | null = null;
  // 확인 전 기록은 기기당 50개까지이며 질문 목록은 한 쪽에 20개입니다.
  for (let page = 0; page < 3 && names.size < wanted.size; page += 1) {
    const result = await questionRunsGateway.list({ ...scope, cursor });
    if (!result.ok) return new Map();
    for (const item of result.data.items) {
      if (!wanted.has(item.id)) continue;
      const first = item.title.split(/[\r\n]/u, 1)[0]?.trim();
      if (first) names.set(item.id, Array.from(first).slice(0, 90).join(''));
    }
    cursor = result.data.nextCursor;
    if (!cursor) break;
  }
  await assertSessionScope(scope);
  return names;
}
