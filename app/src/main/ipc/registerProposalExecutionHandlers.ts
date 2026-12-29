import type { BrowserWindow } from 'electron';
import type { ProposalExecutionService } from '@main/backend/ProposalExecutionService';
import {
  PROPOSAL_EXECUTION_CHANNELS,
  proposalExecutionStartSchema,
  proposalExecutionReadSchema,
  proposalExecutionCancelSchema,
} from '@contracts/proposalExecution.contract';
import type { ProposalExecutionResult } from '@contracts/proposalExecution.contract';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 고정된 추출 결과 실행 채널과 허용된 최상위 앱 프레임만 연결합니다. */
export function registerProposalExecutionHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: ProposalExecutionService,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '추출 결과 실행 요청을 확인해 주세요.',
    unexpected: {
      code: 'invalid_request',
      message: '추출 결과 실행 입력·환경을 확인해 주세요.',
    },
  });
  register(
    PROPOSAL_EXECUTION_CHANNELS.start,
    1,
    (value: unknown): Promise<ProposalExecutionResult> =>
      service.start(proposalExecutionStartSchema.parse(value)),
  );
  register(
    PROPOSAL_EXECUTION_CHANNELS.read,
    1,
    (value: unknown): Promise<ProposalExecutionResult> =>
      service.read(proposalExecutionReadSchema.parse(value)),
  );
  register(
    PROPOSAL_EXECUTION_CHANNELS.cancel,
    1,
    (value: unknown): Promise<ProposalExecutionResult> =>
      service.cancel(proposalExecutionCancelSchema.parse(value)),
  );
}
