import type { BrowserWindow } from 'electron';
import {
  ANALYSIS_CHANNELS,
  analysisReadRequestSchema,
  analysisExecuteRequestSchema,
} from '@contracts/analysis.contract';
import type {
  AnalysisDetailResult,
  AnalysisExecutionInspectionResult,
  AnalysisExecuteRequest,
} from '@contracts/analysis.contract';
import type { AnalysisService } from '@main/backend/AnalysisService';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 기존 AnalysisService와 동일한 수명으로 조회·명시 실행·로컬 중단 채널만 추가합니다. */
export function registerAnalysisExecutionHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  analysis: AnalysisService,
  execute: (request: AnalysisExecuteRequest) => Promise<AnalysisDetailResult>,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '실행 요청의 입력을 확인해 주세요.',
    unexpected: {
      code: 'invalid_request',
      message:
        '실행 요청을 확인하지 못했습니다. 기존 작업 상태를 조회해 주세요.',
    },
  });
  register(
    ANALYSIS_CHANNELS.inspectExecution,
    1,
    (value: unknown): Promise<AnalysisExecutionInspectionResult> =>
      analysis.inspectExecution(analysisReadRequestSchema.parse(value)),
  );
  register(
    ANALYSIS_CHANNELS.execute,
    1,
    (value: unknown): Promise<AnalysisDetailResult> =>
      execute(analysisExecuteRequestSchema.parse(value)),
  );
  register(
    ANALYSIS_CHANNELS.stopLocal,
    1,
    (value: unknown): Promise<AnalysisDetailResult> =>
      analysis.stopLocal(analysisReadRequestSchema.parse(value)),
  );
}
