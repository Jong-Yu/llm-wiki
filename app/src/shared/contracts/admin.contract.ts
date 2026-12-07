import { z } from 'zod';

/** 관리자 영역(관리자 표시가 있는 계정만)과 배정 대기 본인의 배정 요청 채널입니다(D-176). */
export const ADMIN_CHANNELS = {
  call: 'admin:call',
} as const;

/** 서버가 정한 권한 순서입니다. 화면도 이 순서로 보입니다. */
export const ADMIN_PERMISSIONS = [
  'read',
  'source_write',
  'write',
  'ontology_write',
  'ontology_review',
  'ontology_policy',
  'conversation_write',
  'result_write',
  'comparison_write',
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

const connectionId = z.string().min(1).max(256);
const revision = z.string().regex(/^[a-f0-9]{64}$/);
/** 공간 ID는 영문 소문자로 시작하고 소문자·숫자·`-`·`_`만 씁니다. */
export const adminWorkspaceIdSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_-]{0,63}$/);
const userId = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const adminDisplayNameSchema = z.string().trim().min(1).max(160);
const permission = z.enum(ADMIN_PERMISSIONS);

export const adminCallSchema = z.discriminatedUnion('operation', [
  z.strictObject({ connectionId, operation: z.literal('overview') }),
  z.strictObject({
    connectionId,
    operation: z.literal('history'),
    input: z.strictObject({
      workspaceId: adminWorkspaceIdSchema.nullable(),
      userId: userId.nullable(),
      limit: z.number().int().min(1).max(200),
    }),
  }),
  z.strictObject({
    connectionId,
    operation: z.literal('createWorkspace'),
    input: z.strictObject({
      expectedRevision: revision,
      workspaceId: adminWorkspaceIdSchema,
      displayName: adminDisplayNameSchema,
    }),
  }),
  z.strictObject({
    connectionId,
    operation: z.literal('renameWorkspace'),
    input: z.strictObject({
      expectedRevision: revision,
      workspaceId: adminWorkspaceIdSchema,
      displayName: adminDisplayNameSchema,
    }),
  }),
  z.strictObject({
    connectionId,
    operation: z.literal('setMembership'),
    input: z.strictObject({
      expectedRevision: revision,
      userId,
      workspaceId: adminWorkspaceIdSchema,
      permissions: z.array(permission).min(1).max(ADMIN_PERMISSIONS.length),
    }),
  }),
  z.strictObject({
    connectionId,
    operation: z.literal('removeMembership'),
    input: z.strictObject({
      expectedRevision: revision,
      userId,
      workspaceId: adminWorkspaceIdSchema,
    }),
  }),
  z.strictObject({
    connectionId,
    operation: z.literal('requestAccess'),
    input: z.strictObject({ note: z.string().max(500) }),
  }),
  z.strictObject({ connectionId, operation: z.literal('myRequest') }),
]);
export type AdminCall = z.infer<typeof adminCallSchema>;
export type AdminOperation = AdminCall['operation'];

const time = z.string().min(1).max(64);
/** 배정 대기 중인 사람이 보낸 요청입니다. */
export const accessRequestSchema = z.object({
  requested_at: time,
  notified_at: time,
  count: z.number().int().min(1),
  note: z.string().max(500),
});
const membershipSchema = z.object({
  permissions: z.array(z.string().min(1).max(64)).max(16),
  profiles: z.array(z.string().min(1).max(64)).max(64),
  default_profile: z.string().min(1).max(64),
});
export const adminOverviewSchema = z.object({
  revision,
  tenants: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        display_name: z.string().min(1).max(160),
        profiles: z.array(z.string().min(1).max(64)).max(64),
        member_count: z.number().int().min(0),
      }),
    )
    .max(1000),
  users: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        display_name: z.string().min(1).max(160),
        admin: z.boolean(),
        default_tenant: z.string().min(1).max(64).nullable().optional(),
        memberships: z.record(z.string().min(1).max(64), membershipSchema),
        request: accessRequestSchema.nullable(),
      }),
    )
    .max(1000),
  permissions: z.array(z.string().min(1).max(64)).max(16),
  default_permissions: z.array(z.string().min(1).max(64)).max(16),
});
/** 관리 변경 기록 한 줄입니다. 종류마다 붙는 칸이 다릅니다. */
export const adminEventSchema = z.object({
  kind: z.enum([
    'workspace_created',
    'workspace_renamed',
    'membership_added',
    'membership_changed',
    'membership_removed',
  ]),
  actor: z.string().min(1).max(64),
  at: time,
  revision,
  tenant: z.string().min(1).max(64).optional(),
  user_id: z.string().min(1).max(64).optional(),
  display_name: z.string().max(160).optional(),
  before: z
    .union([z.string().max(160), z.array(z.string())])
    .nullable()
    .optional(),
  permissions: z.array(z.string()).optional(),
});
export const adminHistorySchema = z.object({
  events: z.array(adminEventSchema).max(200),
});
export const adminChangeSchema = z.object({
  revision,
  history_recorded: z.boolean(),
  workspace_id: z.string().optional(),
});
export const myAccessRequestSchema = z.object({
  request: accessRequestSchema.nullable(),
  admin_count: z.number().int().min(0),
  renotify_after: time.optional(),
});
export type AccessRequestInfo = z.infer<typeof accessRequestSchema>;
export type AdminOverview = z.infer<typeof adminOverviewSchema>;
export type AdminEvent = z.infer<typeof adminEventSchema>;
export type AdminHistory = z.infer<typeof adminHistorySchema>;
export type AdminChange = z.infer<typeof adminChangeSchema>;
export type MyAccessRequest = z.infer<typeof myAccessRequestSchema>;

/** 각 동작의 성공 응답 모양입니다. main이 서버 응답을 이 모양으로 검사합니다. */
export const adminResultDataSchemas = {
  overview: adminOverviewSchema,
  history: adminHistorySchema,
  createWorkspace: adminChangeSchema,
  renameWorkspace: adminChangeSchema,
  setMembership: adminChangeSchema,
  removeMembership: adminChangeSchema,
  requestAccess: myAccessRequestSchema,
  myRequest: myAccessRequestSchema,
} as const satisfies Record<AdminOperation, z.ZodType>;

export const adminCallResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    data: z.union([
      adminOverviewSchema,
      adminHistorySchema,
      adminChangeSchema,
      myAccessRequestSchema,
    ]),
  }),
  z.object({
    ok: z.literal(false),
    error: z.object({
      code: z.string().min(1).max(128),
      message: z.string().max(4096),
      status: z.number().optional(),
      traceId: z.string().optional(),
    }),
  }),
]);
export type AdminCallResult = z.infer<typeof adminCallResultSchema>;
export type AdminBridge = {
  call: (request: AdminCall) => Promise<AdminCallResult>;
};
