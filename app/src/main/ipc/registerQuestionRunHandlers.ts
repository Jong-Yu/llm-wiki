import type { BrowserWindow } from 'electron';
import type { QuestionRunService } from '@main/backend/QuestionRunService';
import {
  QUESTION_RUN_CHANNELS,
  questionCreateSchema,
  questionCreationReceiptSchema,
  questionListSchema,
  questionReadSchema,
  questionStartSchema,
  questionCancelSchema,
  questionResumableSchema,
  questionSearchTermsSchema,
  questionWebSearchSchema,
} from '@contracts/questionRuns.contract';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 질문 전용 채널만 등록하고 신뢰하는 앱 창과 엄격한 요청 스키마를 확인합니다. */
export function registerQuestionRunHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: QuestionRunService,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '질문 요청의 입력을 확인해 주세요.',
    unexpected: {
      code: 'invalid_request',
      message: '질문 요청의 입력 또는 실행 환경을 확인해 주세요.',
    },
  });
  register(
    QUESTION_RUN_CHANNELS.create,
    1,
    (value: unknown): Promise<unknown> =>
      service.create(questionCreateSchema.parse(value)),
  );
  register(
    QUESTION_RUN_CHANNELS.creationReceipt,
    1,
    (value: unknown): Promise<unknown> =>
      service.creationReceipt(questionCreationReceiptSchema.parse(value)),
  );
  register(QUESTION_RUN_CHANNELS.list, 1, (value: unknown): Promise<unknown> =>
    service.list(questionListSchema.parse(value)),
  );
  register(QUESTION_RUN_CHANNELS.read, 1, (value: unknown): Promise<unknown> =>
    service.read(questionReadSchema.parse(value)),
  );
  register(QUESTION_RUN_CHANNELS.readLocal, 1, (value: unknown): unknown =>
    service.readLocal(questionReadSchema.parse(value)),
  );
  register(QUESTION_RUN_CHANNELS.start, 1, (value: unknown): Promise<unknown> =>
    service.start(questionStartSchema.parse(value)),
  );
  register(
    QUESTION_RUN_CHANNELS.cancel,
    1,
    (value: unknown): Promise<unknown> =>
      service.cancel(questionCancelSchema.parse(value)),
  );
  // 사전 확인은 읽기 전용이며 실패해도 오류 없이 false로 응답합니다.
  register(
    QUESTION_RUN_CHANNELS.resumable,
    1,
    (value: unknown): Promise<unknown> =>
      service.resumable(questionResumableSchema.parse(value)),
  );
  register(
    QUESTION_RUN_CHANNELS.searchTerms,
    1,
    (value: unknown): Promise<unknown> =>
      service.searchTerms(questionSearchTermsSchema.parse(value)),
  );
  register(
    QUESTION_RUN_CHANNELS.webSearch,
    1,
    (value: unknown): Promise<unknown> =>
      service.webSearch(questionWebSearchSchema.parse(value)),
  );
}
