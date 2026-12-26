import { z } from 'zod';
import { sameAccessRevision } from '@contracts/connection.contract';
import { MAX_CHOSEN_SOURCES } from '@contracts/sources.contract';
import type {
  ConnectionResult,
  WorkspaceMembership,
  WorkspaceProfile,
} from '@contracts/connection.contract';
import type { SourceConversionScope } from '@contracts/sourceConversion.contract';
import type {
  ChooseSourceFileResult,
  SourceFile,
  SourceRegistrationRequest,
  SourceRegistrationResult,
  SourceVersions,
} from '@contracts/sources.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import { sourcesGateway } from '@renderer/platform/sources';
import { workspaceGateway } from '@renderer/platform/workspace';

export type ImportScope = SourceConversionScope & {
  canRegister: boolean;
  canPrepare: boolean;
  canExtract: boolean;
};
export type ImportScopeResult =
  | { status: 'ready'; scope: ImportScope }
  | { status: 'unselected' }
  | { status: 'error'; message: string };

/** 기존에 확인된 tenant/profile 선택만 사용하고 임의 기본 공간을 고르지 않습니다. */
function scopeFromConnection(result: ConnectionResult): ImportScope | null {
  if (
    !result.ok ||
    result.data.status !== 'connected' ||
    !result.data.selection
  )
    return null;
  const connection = result.data;
  const selection = connection.selection;
  if (!selection) return null;
  const workspace = connection.workspaces.find(
    (item: WorkspaceMembership): boolean => item.id === selection.tenant,
  );
  if (!workspace?.permissions.includes('read')) return null;
  if (
    !workspace.profiles.some(
      (item: WorkspaceProfile): boolean => item.id === selection.profile,
    )
  )
    return null;
  return {
    connectionId: connection.connectionId,
    userId: connection.userId,
    tenant: selection.tenant,
    profileId: selection.profile,
    policyRevision: connection.policyRevision,
    ...(connection.accessRevision
      ? { accessRevision: connection.accessRevision }
      : {}),
    canRegister: ['write', 'source_write', 'ontology_write'].every(
      (permission: string): boolean =>
        workspace.permissions.includes(permission),
    ),
    canPrepare: ['write', 'source_write', 'ontology_write'].every(
      (permission: string): boolean =>
        workspace.permissions.includes(permission),
    ),
    canExtract: workspace.permissions.includes('ontology_write'),
  };
}

export type ImportReplacement = {
  sourceId: string;
  sourceVersion: string;
  expectedRegistrationRevision: string;
  title: string;
};
export type ImportReplacementResult =
  | { ok: true; data: ImportReplacement }
  | { ok: false; message: string };

/** 교체할 판본이 현재 판본인지 조회하고 서버의 CAS 기준만 고정합니다. */
export async function readImportReplacement(
  scope: ImportScope,
  sourceId: string,
  sourceVersion: string,
): Promise<ImportReplacementResult> {
  if (!/^[a-f0-9]{32}$/.test(sourceId) || !/^[a-f0-9]{32}$/.test(sourceVersion))
    return { ok: false, message: '교체할 문서 주소를 확인해 주세요.' };
  if (!(await confirmImportScope(scope)))
    return { ok: false, message: '현재 작업 공간을 다시 확인해 주세요.' };
  try {
    const result = await sourcesGateway.versions({
      connectionId: scope.connectionId,
      sourceId,
    });
    if (!result.ok) return { ok: false, message: result.error.message };
    const data: SourceVersions = result.data;
    if (
      !(await confirmImportScope(scope)) ||
      data.connectionId !== scope.connectionId ||
      data.sourceId !== sourceId ||
      data.access.userId !== scope.userId ||
      data.access.tenant !== scope.tenant ||
      data.access.profileId !== scope.profileId ||
      !sameAccessRevision(data.access, scope)
    )
      return {
        ok: false,
        message:
          '문서의 작업 범위가 바뀌었습니다. 문서 목록에서 다시 열어 주세요.',
      };
    if (data.currentVersion !== sourceVersion)
      return {
        ok: false,
        message:
          '이미 새 파일이 등록되었습니다. 문서 목록에서 최신 진행 상태를 확인해 주세요.',
      };
    return {
      ok: true,
      data: {
        sourceId,
        sourceVersion,
        expectedRegistrationRevision: data.registrationRevision,
        title: data.title,
      },
    };
  } catch {
    return {
      ok: false,
      message: '교체할 원본을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.',
    };
  }
}

/** 전체 사용자·연결·정책 기준으로 초안의 수명을 격리합니다. */
export function importScopeKey(scope: SourceConversionScope): string {
  return JSON.stringify([
    scope.connectionId,
    scope.userId,
    scope.tenant,
    scope.profileId,
    scope.accessRevision ?? scope.policyRevision,
  ]);
}

/** 페이지 진입과 현재 선택 재확인에만 사용하는 읽기입니다. */
export async function readImportScope(): Promise<ImportScopeResult> {
  try {
    const result = await connectionGateway.getState();
    if (!result.ok) return { status: 'error', message: result.error.message };
    const scope = scopeFromConnection(result);
    return scope ? { status: 'ready', scope } : { status: 'unselected' };
  } catch {
    return {
      status: 'error',
      message:
        '연결 상태를 확인하지 못했습니다. 데스크톱 연결을 확인하고 다시 시도해 주세요.',
    };
  }
}

/** 전후 scope 검사로 다른 공간의 응답과 파일 선택을 현재 초안에 섞지 않습니다. */
export async function confirmImportScope(scope: ImportScope): Promise<boolean> {
  const current = await readImportScope();
  return (
    current.status === 'ready' &&
    importScopeKey(scope) === importScopeKey(current.scope)
  );
}

/** 전송 도중 범위가 바뀐 경우도 저장 결과를 단정하지 않습니다. */
function changedScope(
  beforeWrite: boolean = false,
): Extract<SourceRegistrationResult, { ok: false }> {
  return {
    ok: false,
    error: {
      code: beforeWrite ? 'scope_changed_before_write' : 'scope_changed',
      message:
        '연결·사용자·작업 공간을 다시 확인해 주세요. 원래 범위의 입력과 등록 요청은 보존했습니다.',
    },
  };
}

const discarded = new Map<string, string[]>();

/** 화면에서 뺀 파일만 다음 선택 때 반환하며 다른 등록 초안은 건드리지 않습니다. */
export function discardImportFile(scope: ImportScope, file: SourceFile): void {
  const key = importScopeKey(scope);
  const ids = [...(discarded.get(key) ?? []), file.fileId];
  discarded.set(key, ids.slice(-MAX_CHOSEN_SOURCES));
}

/** 선택을 취소하거나 응답을 잃은 경우에도 다음 선택 때 같은 해제 목록을 전달합니다. */
async function pickImportFiles(
  scope: ImportScope,
  multiple: boolean,
): Promise<ChooseSourceFileResult> {
  const key = importScopeKey(scope);
  const ids = discarded.get(key);
  const result = await sourcesGateway.chooseFile({
    connectionId: scope.connectionId,
    ...(multiple ? { multiple } : {}),
    ...(ids ? { discardedFileIds: ids } : {}),
  });
  if (result.ok && (result.data || result.files) && discarded.get(key) === ids)
    discarded.delete(key);
  return result;
}

/** 실제 파일은 main의 네이티브 선택기를 통해서만 선택합니다. */
export async function chooseImportFile(
  scope: ImportScope,
): Promise<ChooseSourceFileResult> {
  if (!(await confirmImportScope(scope))) return changedScope(true);
  try {
    const result = await pickImportFiles(scope, false);
    return (await confirmImportScope(scope)) ? result : changedScope(true);
  } catch {
    return {
      ok: false,
      error: {
        code: 'file_unavailable',
        message: '파일을 선택하지 못했습니다. 파일과 연결을 확인해 주세요.',
      },
    };
  }
}

/** 쓰기 응답이 유실되면 같은 요청의 조회만 허용하는 오류를 반환합니다. */
export async function submitImport(
  scope: ImportScope,
  request: SourceRegistrationRequest,
): Promise<SourceRegistrationResult> {
  if (!(await confirmImportScope(scope))) return changedScope(true);
  try {
    const result = await sourcesGateway.register(request);
    return (await confirmImportScope(scope)) ? result : changedScope();
  } catch {
    return {
      ok: false,
      error: {
        code: 'outcome_unknown',
        message:
          '원본 등록 응답을 확인하지 못했습니다. 다시 업로드하지 않고 같은 요청의 등록 상태를 확인해 주세요.',
      },
    };
  }
}

/** 본인 요청의 영수증 GET만 재시도하며 POST는 반복하지 않습니다. */
export async function checkImport(
  scope: ImportScope,
  requestId: string,
): Promise<SourceRegistrationResult> {
  if (!(await confirmImportScope(scope))) return changedScope();
  try {
    const result = await sourcesGateway.receipt({
      connectionId: scope.connectionId,
      requestId,
    });
    return (await confirmImportScope(scope)) ? result : changedScope();
  } catch {
    return {
      ok: false,
      error: {
        code: 'outcome_unknown',
        message:
          '등록 상태를 아직 확인하지 못했습니다. 입력과 원래 요청을 유지합니다.',
      },
    };
  }
}

/** 저장 경로의 문서 존재 여부입니다. 'unknown'은 확인하지 못한 경우입니다. */
export type TargetExistence = 'exists' | 'free' | 'unknown';

/** 저장 전에 같은 이름의 문서가 있는지 읽기로만 확인합니다. 최종 덮어쓰기 방지는 서버가 맡습니다. */
export async function checkTargetExistence(
  scope: ImportScope,
  document: string,
): Promise<TargetExistence> {
  try {
    const result = await documentsGateway.content({
      connectionId: scope.connectionId,
      document,
    });
    if (result.ok) return 'exists';
    return result.error.code === 'not_found' ? 'free' : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** 겹치지 않는 첫 번호 경로를 찾습니다. `taken`은 같은 묶음에서 이미 쓰기로 한 이름입니다. 확인이 어려우면 null입니다. */
export async function findFreeTarget(
  scope: ImportScope,
  base: string,
  numbered: (base: string, number: number) => string,
  taken: ReadonlySet<string> = new Set(),
): Promise<string | null> {
  for (let number = 2; number < 50; number += 1) {
    const candidate = numbered(base, number);
    if (taken.has(candidate)) continue;
    const state = await checkTargetExistence(scope, candidate);
    if (state === 'free') return candidate;
    if (state === 'unknown') return null;
  }
  return null;
}

/** 여러 파일 고르기의 결과입니다. 받지 못한 파일은 이름과 이유만 남깁니다. */
export type ChosenImportFiles =
  | {
      ok: true;
      files: readonly SourceFile[];
      rejected: readonly { filename: string; message: string }[];
    }
  | { ok: false; message: string; scopeChanged: boolean };

/** 네이티브 창에서 여러 파일을 한 번에 고릅니다. 고르지 않으면 빈 목록입니다. */
export async function chooseImportFiles(
  scope: ImportScope,
): Promise<ChosenImportFiles> {
  if (!(await confirmImportScope(scope)))
    return {
      ok: false,
      message: '현재 작업 공간을 다시 확인해 주세요.',
      scopeChanged: true,
    };
  try {
    const result = await pickImportFiles(scope, true);
    if (!(await confirmImportScope(scope)))
      return {
        ok: false,
        message: '현재 작업 공간을 다시 확인해 주세요.',
        scopeChanged: true,
      };
    if (!result.ok)
      return { ok: false, message: result.error.message, scopeChanged: false };
    return {
      ok: true,
      files: result.files ?? (result.data ? [result.data] : []),
      rejected: result.rejected ?? [],
    };
  } catch {
    return {
      ok: false,
      message: '파일을 선택하지 못했습니다. 파일과 연결을 확인해 주세요.',
      scopeChanged: false,
    };
  }
}

/** 같은 이름 문서의 원본입니다. 새 버전으로 올릴 때 쓰는 교체 기준과 현재 버전 수를 담습니다. */
export type ExistingSource = {
  replacement: ImportReplacement;
  versionCount: number;
  updatedAt: string;
};
export type TargetInspection =
  | { state: 'free' }
  | { state: 'unknown' }
  | { state: 'exists'; source: ExistingSource | null };

const titleMatchSchema = z.object({
  truncated: z.boolean(),
  matches: z.array(
    z.object({
      source_id: z.string().regex(/^[a-f0-9]{32}$/),
      title: z.string(),
      current_version: z.string().regex(/^[a-f0-9]{32}$/),
      registration_revision: z.string().regex(/^[a-f0-9]{64}$/),
      version_count: z.number().int().min(1),
      updated_at: z.string(),
    }),
  ),
});

/** 같은 제목의 등록 원본이 하나뿐일 때만 새 버전으로 올릴 대상으로 씁니다. 여럿이면 어느 것인지 정할 수 없어 고르지 않습니다. */
async function findSourceByTitle(
  scope: ImportScope,
  title: string,
): Promise<ExistingSource | null> {
  if (!title.trim()) return null;
  try {
    const result = await workspaceGateway.execute({
      connectionId: scope.connectionId,
      expectedScope: {
        userId: scope.userId,
        tenant: scope.tenant,
        profileId: scope.profileId,
        policyRevision: scope.policyRevision,
        ...(scope.accessRevision
          ? { accessRevision: scope.accessRevision }
          : {}),
      },
      operation: 'sourcesByTitle',
      input: { title: title.trim().slice(0, 200), limit: 2 },
    });
    if (
      !result.ok ||
      result.data.connectionId !== scope.connectionId ||
      result.data.access.userId !== scope.userId ||
      result.data.access.tenant !== scope.tenant ||
      result.data.access.profileId !== scope.profileId ||
      !sameAccessRevision(result.data.access, scope)
    )
      return null;
    const { matches, truncated } = titleMatchSchema.parse(result.data.data);
    const only = !truncated && matches.length === 1 ? matches[0] : undefined;
    if (!only) return null;
    return {
      replacement: {
        sourceId: only.source_id,
        sourceVersion: only.current_version,
        expectedRegistrationRevision: only.registration_revision,
        title: only.title,
      },
      versionCount: only.version_count,
      updatedAt: only.updated_at,
    };
  } catch {
    return null;
  }
}

/** 저장 이름의 문서가 있는지와, 있으면 그 문서를 만든 원본(새 버전으로 올릴 대상)을 읽기로만 확인합니다.
 * 문서에 원본 기록이 없으면 같은 제목의 등록 원본을 서버에 물어 찾습니다. */
export async function inspectTarget(
  scope: ImportScope,
  document: string,
  title: string = '',
): Promise<TargetInspection> {
  let source: unknown;
  try {
    const result = await documentsGateway.content({
      connectionId: scope.connectionId,
      document,
    });
    if (!result.ok)
      return result.error.code === 'not_found'
        ? { state: 'free' }
        : { state: 'unknown' };
    source = result.data.metadata?.source;
  } catch {
    return { state: 'unknown' };
  }
  if (
    !source ||
    typeof source !== 'object' ||
    Array.isArray(source) ||
    !('id' in source) ||
    typeof source.id !== 'string' ||
    !/^[a-f0-9]{32}$/.test(source.id)
  )
    return { state: 'exists', source: await findSourceByTitle(scope, title) };
  try {
    const result = await sourcesGateway.versions({
      connectionId: scope.connectionId,
      sourceId: source.id,
    });
    if (
      !result.ok ||
      !(await confirmImportScope(scope)) ||
      result.data.connectionId !== scope.connectionId ||
      result.data.access.userId !== scope.userId ||
      result.data.access.tenant !== scope.tenant ||
      result.data.access.profileId !== scope.profileId ||
      !sameAccessRevision(result.data.access, scope)
    )
      return { state: 'exists', source: null };
    const data: SourceVersions = result.data;
    const current = data.versions.find(
      (item: SourceVersions['versions'][number]): boolean =>
        item.sourceVersion === data.currentVersion,
    );
    return {
      state: 'exists',
      source: {
        replacement: {
          sourceId: data.sourceId,
          sourceVersion: data.currentVersion,
          expectedRegistrationRevision: data.registrationRevision,
          title: data.title,
        },
        versionCount: data.versions.length,
        updatedAt: current?.createdAt ?? '',
      },
    };
  } catch {
    return { state: 'exists', source: null };
  }
}
