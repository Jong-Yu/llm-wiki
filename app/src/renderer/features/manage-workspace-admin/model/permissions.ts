import type { AdminEvent, AdminPermission } from '@contracts/admin.contract';

/** 권한의 화면 이름입니다(접근 설계 문서의 표와 같은 말). */
export const PERMISSION_LABELS: Readonly<Record<AdminPermission, string>> = {
  read: '자료 읽기',
  source_write: '원본 등록',
  write: '위키 편집',
  ontology_write: '관계 생성·갱신',
  ontology_review: '원문 주장 검토',
  ontology_policy: '전문가 판단',
  conversation_write: '대화 저장',
  result_write: '결과물 저장',
  comparison_write: '대조 기록 저장',
};

/** 권한을 업무별로 묶어 고르게 합니다. 읽기는 늘 켜져 있습니다. */
export const PERMISSION_GROUPS: readonly {
  title: string;
  permissions: readonly AdminPermission[];
}[] = [
  { title: '문서', permissions: ['source_write', 'write'] },
  {
    title: '온톨로지',
    permissions: ['ontology_write', 'ontology_review', 'ontology_policy'],
  },
  {
    title: '내 기록',
    permissions: ['conversation_write', 'result_write', 'comparison_write'],
  },
];

/** 서버가 준 권한 문자열 중 화면이 아는 것만 이름으로 바꿉니다. */
export function permissionLabel(permission: string): string {
  return permission in PERMISSION_LABELS
    ? PERMISSION_LABELS[permission as AdminPermission]
    : permission;
}

/** 아는 권한만 남깁니다(편집 시작값). */
export function knownPermissions(values: readonly string[]): AdminPermission[] {
  return values.filter(
    (value: string): value is AdminPermission => value in PERMISSION_LABELS,
  );
}

/** 시각을 ‘12월 7일 14:05’처럼 짧게 씁니다. */
export function shortTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('ko-KR', {
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** ID로 화면 이름을 찾는 표입니다. */
export function displayNames(
  items: readonly { id: string; display_name: string }[],
): ReadonlyMap<string, string> {
  return new Map(
    items.map(
      (item: { id: string; display_name: string }): [string, string] => [
        item.id,
        item.display_name,
      ],
    ),
  );
}

export type AdminNames = {
  users: ReadonlyMap<string, string>;
  workspaces: ReadonlyMap<string, string>;
};

/** 변경 기록 한 줄을 사람이 읽는 문장으로 씁니다. ID는 아는 이름으로 바꿉니다. */
export function describeEvent(
  event: AdminEvent,
  names: AdminNames,
): { who: string; what: string; change: string | null } {
  const userName = (id: string | undefined): string =>
    names.users.get(id ?? '') ?? id ?? '알 수 없는 사람';
  const workspaceName = (id: string | undefined): string =>
    names.workspaces.get(id ?? '') ?? id ?? '알 수 없는 공간';
  const list = (values: readonly string[] | null | undefined): string =>
    values && values.length > 0
      ? values.map(permissionLabel).join(', ')
      : '없음';
  const who = userName(event.actor);
  switch (event.kind) {
    case 'workspace_created':
      return {
        who,
        what: `공간 ‘${event.display_name ?? workspaceName(event.tenant)}’을 만들었습니다`,
        change: null,
      };
    case 'workspace_renamed':
      return {
        who,
        what: `공간 이름을 바꿨습니다`,
        change: `${typeof event.before === 'string' ? event.before : ''} → ${event.display_name ?? ''}`,
      };
    case 'membership_added':
      return {
        who,
        what: `${userName(event.user_id)}님을 ‘${workspaceName(event.tenant)}’에 넣었습니다`,
        change: list(event.permissions),
      };
    case 'membership_changed': {
      const before = Array.isArray(event.before) ? event.before : [];
      const after = event.permissions ?? [];
      const added = after.filter(
        (value: string): boolean => !before.includes(value),
      );
      const removed = before.filter(
        (value: string): boolean => !after.includes(value),
      );
      return {
        who,
        what: `${userName(event.user_id)}님의 ‘${workspaceName(event.tenant)}’ 권한을 바꿨습니다`,
        change:
          [
            added.length > 0 ? `더함: ${list(added)}` : null,
            removed.length > 0 ? `뺌: ${list(removed)}` : null,
          ]
            .filter(Boolean)
            .join(' · ') || '바뀐 권한 없음',
      };
    }
    case 'membership_removed':
      return {
        who,
        what: `${userName(event.user_id)}님을 ‘${workspaceName(event.tenant)}’에서 뺐습니다`,
        change: `있던 권한: ${list(Array.isArray(event.before) ? event.before : [])}`,
      };
  }
}
