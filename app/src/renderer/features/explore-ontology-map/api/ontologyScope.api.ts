import { selectedMembership, sessionScope } from '@contracts/access.contract';
import { sameAccess } from '@contracts/connection.contract';
import type { ConnectionResult } from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import type {
  OntologyFailure,
  OntologyOutcome,
  OntologyScope,
} from '../model/ontologyMap.types';

/** 연결에서 실제 허용된 공간·관점만 추려 요청 기준으로 고정합니다. */
export function readScope(result: ConnectionResult): OntologyScope | null {
  if (!result.ok || result.data.status !== 'connected') return null;
  const current = result.data;
  const selection = current.selection;
  if (!selection) return null;
  const membership = selectedMembership(
    current.workspaces,
    selection,
  )?.workspace;
  if (!membership?.permissions.includes('read')) return null;
  return {
    connectionId: current.connectionId,
    displayName: current.displayName,
    ...sessionScope(current, selection),
    permissions: membership.permissions,
  };
}

/** 전역 검색도 기존 지도와 같은 연결·권한 기준을 고정합니다. */
export async function readOntologyScope(): Promise<
  OntologyOutcome<OntologyScope>
> {
  try {
    const scope = readScope(await connectionGateway.getState());
    return scope
      ? { ok: true, data: scope }
      : failure(
          'selection_required',
          '연결 화면에서 작업 공간을 선택해 주세요.',
        );
  } catch {
    return failure(
      'bridge_unavailable',
      '현재 연결 범위를 확인하지 못했습니다.',
    );
  }
}

/** 연결 ID 외에 사용자·정책·관점 변경도 다른 조회 범위로 취급합니다. */
export function sameScope(
  left: OntologyScope,
  right: OntologyScope | null,
): boolean {
  return (
    !!right &&
    left.connectionId === right.connectionId &&
    sameAccess(left, right)
  );
}

/** 공개 안내만 반환하고 원격 예외나 인증정보는 노출하지 않습니다. */
export function failure(
  code: string,
  message: string,
): { ok: false; error: OntologyFailure } {
  return { ok: false, error: { code, message } };
}

/** 권한 오류에는 이전 그래프와 초안도 현재 화면에서 숨겨야 합니다. */
export function invalidatesScope(error: OntologyFailure): boolean {
  return (
    error.status === 401 ||
    error.status === 403 ||
    [
      'scope_changed',
      'access_unavailable',
      'subject_changed',
      'connection_changed',
      'selection_required',
      'not_connected',
      'forbidden',
      'unauthorized',
    ].includes(error.code)
  );
}

/** 창 재활성화 시 저장된 그래프가 여전히 허용된 범위인지 재확인합니다. */
export async function validateOntologyScope(
  scope: OntologyScope,
): Promise<OntologyOutcome<null>> {
  try {
    const result = await connectionGateway.getState();
    if (!result.ok) return result;
    return sameScope(scope, readScope(result))
      ? { ok: true, data: null }
      : failure(
          'scope_changed',
          '연결 또는 작업 공간이 변경되었습니다. 현재 범위에서 다시 불러와 주세요.',
        );
  } catch {
    return failure(
      'bridge_unavailable',
      '현재 연결 범위를 확인하지 못했습니다.',
    );
  }
}
