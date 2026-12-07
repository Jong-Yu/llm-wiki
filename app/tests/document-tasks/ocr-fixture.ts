import type { DocumentTask } from '@contracts/documentTasks.contract';
import type { SourceConversionRun } from '@contracts/sourceConversion.contract';
import {
  notificationDetailResultSchema,
  type NotificationDetailResult,
  type NotificationReadRequest,
  type NotificationsBridge,
} from '@contracts/notifications.contract';

type RecordedTask = {
  task: DocumentTask;
  conversion: SourceConversionRun | null;
};
type Access = NotificationReadRequest['expectedScope'];

/** 작업 bridge의 현재 원본·실제 변환 보고에서만 확인 화면의 합성 응답을 만듭니다. */
export function createOcrNotifications(
  current: () => RecordedTask | null,
): NotificationsBridge {
  const writes: string[] = [];
  Reflect.set(window, '__ocrWrites', writes);
  function unexpected(name: string): () => Promise<never> {
    return async (): Promise<never> => {
      writes.push(name);
      throw new Error(`조회 중 예상하지 못한 검토 변경: ${name}`);
    };
  }
  function access(
    scope: Access,
  ): Extract<NotificationDetailResult, { ok: true }>['data']['access'] {
    return {
      user_id: scope.userId,
      tenant: scope.tenant,
      profile_id: scope.profileId,
      policy_revision: scope.policyRevision,
      ...(scope.accessRevision ? { access_revision: scope.accessRevision } : {}),
    };
  }
  return {
    list: async ({ expectedScope }) => ({
      ok: true,
      data: {
        items: [],
        next_cursor: null,
        unread_count: 0,
        approval_count: 0,
        latest_sequence: 0,
        access: access(expectedScope),
      },
    }),
    read: async ({ workflowId, expectedScope }) => {
      const record = current();
      const report = record?.conversion?.report;
      const ref = record?.conversion?.reference;
      if (!record || !report || !ref || ref.conversionId !== workflowId)
        return {
          ok: false,
          error: {
            code: 'not_found',
            message: '합성 작업의 변환 참조가 없습니다.',
          },
        };
      const { task } = record;
      const source = {
        source_id: task.source.sourceId,
        source_version: task.source.sourceVersion,
        source_sha256: task.source.sourceSha256,
        registration_revision: task.source.registrationRevision,
      };
      const pages = report.unread_ranges.map((range: string) => {
        const match = /^(page|frame) (\d+): /.exec(range);
        const page = Number(match?.[2]);
        if (
          !match ||
          (match[1] === 'frame' &&
            !report.units.some(
              (unit) =>
                unit.unit_id === `frame-${page}` &&
                unit.location.kind === 'pages' &&
                unit.location.start === page &&
                unit.location.end === page,
            ))
        )
          return {
            whole_document: true,
            state: 'pending',
            input_required: true,
          };
        const text = report.units.find(
          (unit) =>
            unit.location.kind === 'pages' &&
            unit.location.start === page &&
            unit.location.end === page,
        )?.content;
        return { page, state: 'pending', input_required: !text?.trim() };
      });
      const components = Object.fromEntries(
        report.units.map((unit) => [unit.unit_id, unit.content]),
      );
      return notificationDetailResultSchema.parse({
        ok: true,
        data: {
          source_format: task.item.format,
          sourcePageCount: task.item.format === 'pdf' ? 170 : null,
          access: access(expectedScope),
          corrections: [],
          events: [],
          workflow: {
            workflow_id: workflowId,
            revision: ref.conversionRevision,
            source_ref: source,
            conversion_ref: {
              conversion_id: workflowId,
              conversion_revision: ref.conversionRevision,
            },
            title: task.item.title,
            target_document: task.targetDocument,
            state: 'review',
            pages,
            approval: null,
            execution: null,
            resume_request_id: task.registration.requestId,
            created_at: task.createdAt,
            updated_at: task.updatedAt,
          },
          conversion: {
            revision: ref.conversionRevision,
            components,
            manifest: {
              id: workflowId,
              source_ref: source,
              method: report.method,
              complete: report.complete,
              unread_ranges: report.unread_ranges,
              warnings: report.warnings,
              units: report.units.map(({ unit_id, location }) => ({
                unit_id,
                location,
              })),
            },
          },
        },
      });
    },
    page: async ({ page, workflowId }) => {
      const record = current();
      if (
        record?.conversion?.reference?.conversionId !== workflowId ||
        record.task.item.format !== 'pdf'
      )
        return {
          ok: false,
          error: { code: 'not_found', message: '이 참조에 PDF 쪽이 없습니다.' },
        };
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 400;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('합성 미리보기를 만들 수 없습니다.');
      ctx.fillStyle = 'white';
      ctx.fillRect(0, 0, 320, 400);
      ctx.fillStyle = 'black';
      ctx.fillText(`합성 원본 ${page}쪽`, 16, 32);
      return {
        ok: true,
        data: { page, dataUrl: canvas.toDataURL('image/png') },
      };
    },
    inspect: async () => ({
      ok: true,
      data: {
        ready: true,
        blockers: [],
        deviceId: '2'.repeat(32),
        deviceName: '시험 PC',
        checkedAt: '2026-11-23T04:00:00Z',
      },
    }),
    markRead: unexpected('markRead'),
    dismiss: unexpected('dismiss'),
    recoverImages: unexpected('recoverImages'),
    correct: unexpected('correct'),
    retryPage: unexpected('retryPage'),
    cancelRetry: unexpected('cancelRetry'),
    decide: async (request) => {
      Reflect.set(window, '__ocrDecisions', request.decisions);
      return unexpected('decide')();
    },
    approve: unexpected('approve'),
    continue: unexpected('continue'),
  };
}
