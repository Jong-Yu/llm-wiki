import { z } from 'zod';
import { sameAccess } from './connection.contract';
import type {
  WorkspaceMembership,
  WorkspaceProfile,
} from './connection.contract';
import type { WorkspaceScope } from './workspace.contract';

/** 서버가 비워 보낸 접근 기준은 값이 없는 것으로 통일합니다. */
export const serverAccessRevisionSchema = z
  .string()
  .min(1)
  .nullish()
  .transform(
    (value: string | null | undefined): string | undefined =>
      value ?? undefined,
  );

/** 서버 응답에 함께 오는 사용자·작업 공간·관점과 접근 기준입니다. */
export const serverAccessSchema = z.object({
  user_id: z.string(),
  tenant: z.string(),
  profile_id: z.string(),
  policy_revision: z.string(),
  access_revision: serverAccessRevisionSchema,
});

/** 관점의 업무 영역까지 밝히는 응답입니다. */
export const serverScopeSchema = serverAccessSchema.extend({
  domain: z.string().nullable(),
  viewpoint: z.string().nullable(),
});

type ServerAccess = {
  user_id: string;
  tenant: string;
  profile_id: string;
  policy_revision: string;
  access_revision?: string | null;
};
type ScopePerspective = { domain: string | null; viewpoint: string | null };

/** 서버의 밑줄 이름을 앱 이름으로 바꿉니다. */
export function toAccess(access: ServerAccess): WorkspaceScope {
  return {
    userId: access.user_id,
    tenant: access.tenant,
    profileId: access.profile_id,
    policyRevision: access.policy_revision,
    ...(access.access_revision
      ? { accessRevision: access.access_revision }
      : {}),
  };
}

/** 업무 영역까지 포함한 화면용 범위로 바꿉니다. */
export function toScope(
  access: ServerAccess & ScopePerspective,
): WorkspaceScope & ScopePerspective {
  return {
    ...toAccess(access),
    domain: access.domain,
    viewpoint: access.viewpoint,
  };
}

/** 응답이 요청 당시와 같은 사용자·작업 공간·관점·접근 기준의 것인지 봅니다. */
export function matchesAccess(
  access: ServerAccess,
  expected: WorkspaceScope,
): boolean {
  return sameAccess(toAccess(access), expected);
}

/** 화면 상태 등에 섞인 값에서 요청에 붙일 범위만 꺼냅니다. */
export function pickScope(scope: WorkspaceScope): WorkspaceScope {
  return {
    userId: scope.userId,
    tenant: scope.tenant,
    profileId: scope.profileId,
    policyRevision: scope.policyRevision,
    ...(scope.accessRevision ? { accessRevision: scope.accessRevision } : {}),
  };
}

type Session = Pick<
  WorkspaceScope,
  'userId' | 'policyRevision' | 'accessRevision'
>;
type Selection = { tenant: string; profile: string };

/** 연결한 사용자와 고른 작업 공간·관점을 요청 범위로 만듭니다. */
export function sessionScope(
  session: Session,
  selection: Selection,
): WorkspaceScope {
  return pickScope({
    ...session,
    tenant: selection.tenant,
    profileId: selection.profile,
  });
}

/** 고른 작업 공간과 관점이 모두 허용 목록에 있을 때만 돌려줍니다. */
export function selectedMembership(
  workspaces: WorkspaceMembership[],
  selection: Selection,
): { workspace: WorkspaceMembership; profile: WorkspaceProfile } | null {
  const workspace = workspaces.find(
    (item: WorkspaceMembership): boolean => item.id === selection.tenant,
  );
  const profile = workspace?.profiles.find(
    (item: WorkspaceProfile): boolean => item.id === selection.profile,
  );
  return workspace && profile ? { workspace, profile } : null;
}
