import type { BrowserWindow } from 'electron';
import {
  DOCUMENT_TASK_CHANNELS,
  documentTaskCreateSchema,
  documentTaskSessionSchema,
  documentTaskReadSchema,
  documentTaskResultSchema,
  documentTaskListResultSchema,
  documentTaskDetailResultSchema,
} from '@contracts/documentTasks.contract';
import type {
  DocumentTaskResult,
  DocumentTaskListResult,
  DocumentTaskDetailResult,
} from '@contracts/documentTasks.contract';
import type { DocumentTaskService } from '@main/backend/DocumentTaskService';
import { createIpcRegistrar } from './registerIpcHandlers';

/** 허용 창·단일 인자·업무 스키마를 검사한 뒤 보호된 문서 작업만 공개합니다. */
export function registerDocumentTaskHandlers(
  getWindow: () => BrowserWindow | null,
  rendererLocation: string,
  service: DocumentTaskService,
): void {
  const { register } = createIpcRegistrar(getWindow, rendererLocation, {
    invalidRequest: '작업 조회 입력을 확인해 주세요.',
    unexpected: {
      code: 'task_unavailable',
      message: '작업 기록을 확인할 수 없습니다. 기존 기록은 보존됩니다.',
    },
  });
  register(
    DOCUMENT_TASK_CHANNELS.create,
    1,
    async (value: unknown): Promise<DocumentTaskResult> =>
      documentTaskResultSchema.parse(
        await service.create(documentTaskCreateSchema.parse(value)),
      ),
  );
  register(
    DOCUMENT_TASK_CHANNELS.list,
    1,
    async (value: unknown): Promise<DocumentTaskListResult> =>
      documentTaskListResultSchema.parse(
        await service.list(documentTaskSessionSchema.parse(value)),
      ),
  );
  register(
    DOCUMENT_TASK_CHANNELS.read,
    1,
    async (value: unknown): Promise<DocumentTaskDetailResult> =>
      documentTaskDetailResultSchema.parse(
        await service.read(documentTaskReadSchema.parse(value)),
      ),
  );
}
