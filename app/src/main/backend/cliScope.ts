import type { AnalysisContext } from './ConnectionService';

/** 개인 실행기가 접속할 서버와 현재 작업 범위입니다. 토큰은 보호된 파일로만 전달합니다. */
export function cliScopeArguments(context: AnalysisContext): string[] {
  return [
    '--server',
    context.active.serverUrl.replace(/\/api\/v1\/$/, ''),
    '--tenant',
    context.selection.tenant,
    '--profile',
    context.selection.profile,
  ];
}
