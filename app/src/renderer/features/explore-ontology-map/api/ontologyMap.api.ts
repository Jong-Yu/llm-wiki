import { pickScope } from '@contracts/access.contract';
import { sameAccess } from '@contracts/connection.contract';
import { z } from 'zod';
import type {
  DocumentKnowledge,
  KnowledgeClaim,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { documentsGateway } from '@renderer/platform/documents';
import { knowledgeGateway } from '@renderer/platform/knowledge';
import { workspaceGateway } from '@renderer/platform/workspace';
import { notifyReadChange } from '@renderer/shared/lib/readQueries';
import type {
  CorrectionBasis,
  CorrectionReceipt,
  MapAssertion,
  OntologyOutcome,
  OntologyScope,
  OntologySnapshot,
} from '../model/ontologyMap.types';
import { reviewAssertion } from '../model/reviewTargets';
import { failure, readScope, sameScope } from './ontologyScope.api';

async function readGraph(
  scope: OntologyScope,
  document: string,
): Promise<OntologyOutcome<DocumentKnowledge>> {
  const result = await knowledgeGateway.read({
    connectionId: scope.connectionId,
    document,
  });
  if (
    result.ok &&
    (result.data.document !== document ||
      !sameAccess(scope, result.data.access))
  )
    return failure('scope_changed', '그래프의 조회 범위를 확인할 수 없습니다.');
  return result;
}

/** 실제 목록 cursor로 한 페이지씩 읽으며 동명 개념을 문서 사이에서 병합하지 않습니다. */
export async function loadOntologyPage(
  cursor: string | null,
  expected?: OntologyScope,
  document?: string | null,
  /** 기다리는 동안 새 조회로 대체됐으면 문서를 읽지 않고 끝냅니다. 결과는 버려집니다. */
  isCurrent: () => boolean = (): boolean => true,
): Promise<OntologyOutcome<OntologySnapshot>> {
  try {
    const scope = readScope(await connectionGateway.getState());
    if (!scope)
      return failure(
        'selection_required',
        '연결 화면에서 작업 공간을 선택해 주세요.',
      );
    if (expected && !sameScope(expected, scope))
      return failure(
        'scope_changed',
        '연결이나 작업 공간이 변경되었습니다. 새로 불러와 주세요.',
      );
    if (!isCurrent())
      return failure('superseded', '새 조회가 시작되어 이 조회를 마칩니다.');
    if (document) {
      const result = await reloadOntologyDocument(document, scope);
      if (!result.ok) return result;
      return {
        ok: true,
        data: {
          scope,
          documents: [result.data],
          nextCursor: null,
          incomplete: false,
          skipped: [],
        },
      };
    }
    const page = await documentsGateway.list({
      connectionId: scope.connectionId,
      cursor,
      limit: 20,
    });
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure(
        'scope_changed',
        '문서 목록을 읽는 동안 연결 또는 작업 공간이 변경되었습니다.',
      );
    if (!page.ok) return page;
    if (!sameAccess(scope, page.data.access))
      return failure(
        'scope_changed',
        '문서 목록의 조회 범위가 변경되었습니다.',
      );
    const documents: DocumentKnowledge[] = [];
    // 한 번에 전체 저장소를 읽지 않고 서버가 반환한 페이지의 Wiki만 조회합니다.
    const paths = page.data.items.flatMap(
      (item: (typeof page.data.items)[number]): string[] =>
        item.kind === 'wiki' ? [item.document] : [],
    );
    for (let offset = 0; offset < paths.length; offset += 4) {
      const results = await Promise.all(
        paths
          .slice(offset, offset + 4)
          .map((path: string): Promise<OntologyOutcome<DocumentKnowledge>> =>
            readGraph(scope, path),
          ),
      );
      // 실패 응답에서도 범위를 먼저 확인해야 이전 tenant 그래프를 보존하지 않습니다.
      if (!sameScope(scope, readScope(await connectionGateway.getState())))
        return failure(
          'scope_changed',
          '그래프를 읽는 동안 연결 또는 작업 공간이 변경되었습니다.',
        );
      for (const result of results) {
        if (!result.ok) return result;
        documents.push(result.data);
      }
    }
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure(
        'scope_changed',
        '조회 중 연결 또는 작업 공간이 변경되었습니다.',
      );
    return {
      ok: true,
      data: {
        scope,
        documents,
        nextCursor: page.data.nextCursor,
        incomplete:
          !page.data.complete ||
          page.data.truncated ||
          page.data.skipped.length > 0,
        skipped: page.data.skipped.map(
          (item: (typeof page.data.skipped)[number]): string =>
            `${item.document}: ${item.code}`,
        ),
      },
    };
  } catch {
    return failure(
      'bridge_unavailable',
      '온톨로지를 불러오지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
    );
  }
}

const reviewBasisChanged =
  '원문 또는 그래프가 변경되었습니다. 그래프를 다시 불러와 대조한 뒤 수정해 주세요.';

type BasisMessages = { changed: string; unverified: string; conflict: string };

/** 지식과 원문을 함께 읽어 같은 범위·문서·원문 판본인지 대조합니다. */
async function readKnowledgeAndBody(
  scope: OntologyScope,
  document: string,
  messages: BasisMessages,
  claimId?: string,
): Promise<OntologyOutcome<{ knowledge: DocumentKnowledge; body: string }>> {
  const { connectionId } = scope;
  const [knowledge, body] = await Promise.all([
    knowledgeGateway.read({
      connectionId,
      document,
      ...(claimId === undefined ? {} : { claimId }),
    }),
    documentsGateway.content({ connectionId, document }),
  ]);
  if (!sameScope(scope, readScope(await connectionGateway.getState())))
    return failure('scope_changed', messages.changed);
  if (!knowledge.ok) return knowledge;
  if (!body.ok) return body;
  if (
    !sameAccess(scope, knowledge.data.access) ||
    !sameAccess(scope, body.data.access)
  )
    return failure('scope_changed', messages.unverified);
  if (
    knowledge.data.document !== document ||
    body.data.document !== document ||
    knowledge.data.sourceRevision !== body.data.revision
  )
    return failure('conflict', messages.conflict);
  return {
    ok: true,
    data: { knowledge: knowledge.data, body: body.data.content },
  };
}

/** 수정 시작 시 실제 원문과 현재 주장·판본을 읽고 기존 그래프 기준과 대조합니다. */
export async function loadCorrectionBasis(
  assertion: MapAssertion,
  scope: OntologyScope,
  mode: 'correction' | 'review',
  /** 이 주장 하나만 볼 때 넘깁니다. 문서 전체의 그래프와 이력은 받지 않습니다. */
  claimId?: string,
): Promise<OntologyOutcome<CorrectionBasis>> {
  try {
    const current = readScope(await connectionGateway.getState());
    if (!sameScope(scope, current))
      return failure('scope_changed', '연결 또는 작업 공간이 변경되었습니다.');
    if (
      mode === 'correction' &&
      !current?.permissions.includes('ontology_review')
    )
      return failure(
        'review_not_allowed',
        '현재 작업 공간에는 원문 근거 정정 권한이 없습니다.',
      );
    if (
      mode === 'correction' &&
      (assertion.origin === 'candidate' ||
        assertion.claim?.collection === 'relation_candidates')
    )
      return failure(
        'candidate_edit_unsupported',
        '현재 API는 후보 문구 수정 시 관계로 확정합니다. 미확정 상태를 유지하기 위해 이 화면에서는 후보 저장을 지원하지 않습니다.',
      );
    if (
      mode === 'correction' &&
      (!assertion.claim || assertion.claim.decision === 'policy')
    )
      return failure(
        'policy_edit_unsupported',
        '전문가 정책은 별도 판단입니다. 원문 근거 정정으로 덮어쓸 수 없습니다.',
      );
    const read = await readKnowledgeAndBody(
      scope,
      assertion.document,
      {
        changed: '수정 기준을 읽는 동안 권한 범위가 변경되었습니다.',
        unverified: '수정 기준의 권한 범위를 확인할 수 없습니다.',
        conflict: reviewBasisChanged,
      },
      claimId,
    );
    if (!read.ok) return read;
    const { knowledge: data, body } = read.data;
    if (data.stateRevision !== assertion.knowledge.stateRevision)
      return failure('conflict', reviewBasisChanged);
    const claim = data.claims.find(
      (item: KnowledgeClaim): boolean =>
        item.claim_id === assertion.claim?.claim_id,
    );
    const version = data.machineGraph.schema_version;
    if (
      mode === 'correction' &&
      (data.status !== 'ready' ||
        data.machineGraph.needs_reextraction === true ||
        ![3, 4, 5, 6].includes(typeof version === 'number' ? version : 0) ||
        !claim ||
        claim.ambiguous)
    )
      return failure(
        'review_basis_unavailable',
        '현재 원문 기준의 수정 대상을 확인할 수 없습니다. 문서의 추출 상태를 확인해 주세요.',
      );
    return {
      ok: true,
      data: {
        scope,
        assertion: {
          ...assertion,
          claim: claim ?? assertion.claim,
          knowledge: data,
          value: claim?.reviewed_value ?? assertion.value,
        },
        body,
      },
    };
  } catch {
    return failure(
      'bridge_unavailable',
      '수정 기준과 원문을 읽지 못했습니다. 기존 그래프를 유지합니다.',
    );
  }
}

/** 할 일에서 고른 주장 하나의 판단 기준과 원문을 한 번에 읽습니다. 현재 목록에 없으면 null입니다. */
export async function loadClaimBasis(
  document: string,
  claimId: string,
): Promise<OntologyOutcome<CorrectionBasis | null>> {
  try {
    const scope = readScope(await connectionGateway.getState());
    if (!scope)
      return failure(
        'selection_required',
        '연결 화면에서 작업 공간을 선택해 주세요.',
      );
    const read = await readKnowledgeAndBody(
      scope,
      document,
      {
        changed:
          '판단할 내용을 읽는 동안 연결 또는 작업 공간이 변경되었습니다.',
        unverified: '판단할 내용의 권한 범위를 확인할 수 없습니다.',
        conflict:
          '읽는 동안 원문이 변경되었습니다. 목록을 새로고침한 뒤 다시 골라 주세요.',
      },
      claimId,
    );
    if (!read.ok) return read;
    const { knowledge: data, body } = read.data;
    const claim = (data.currentClaims ?? data.claims).find(
      (item: KnowledgeClaim): boolean => item.claim_id === claimId,
    );
    // 목록을 읽은 뒤 다른 사람이 처리한 항목은 새 판본으로 다시 판단하지 않습니다.
    if (
      !claim?.needs_review ||
      (claim.decision !== 'unreviewed' && claim.decision !== 'defer')
    )
      return { ok: true, data: null };
    return {
      ok: true,
      data: {
        scope,
        assertion: reviewAssertion(data, claim),
        body,
      },
    };
  } catch {
    return failure(
      'bridge_unavailable',
      '판단할 관계와 원문을 읽지 못했습니다. 연결을 확인하고 다시 시도해 주세요.',
    );
  }
}

const receiptSchema = z.object({
  document: z.string(),
  event_id: z.string().regex(/^[a-f0-9]{32}$/),
  state_revision: z.string().regex(/^[a-f0-9]{64}$/),
  changed: z.literal(true),
  cleanup_failures: z.array(z.json()),
});

const relationReceiptSchema = receiptSchema.extend({
  changed: z.boolean(),
  saved: z.literal(true),
  replayed: z.boolean(),
  request_id: z.string().regex(/^[a-f0-9]{32}$/),
});

/** 읽은 상태 판본을 그대로 보내며 저장 결과가 불명확하면 재전송을 막습니다. */
export async function saveOntologyDecision(
  basis: CorrectionBasis,
  command: Extract<
    WorkspaceRequest,
    {
      operation:
        | 'review'
        | 'policy'
        | 'reviewUndo'
        | 'policyUndo'
        | 'relationCreate'
        | 'relationUndo'
        | 'relationRequest';
    }
  >,
): Promise<OntologyOutcome<CorrectionReceipt>> {
  try {
    const { scope, assertion } = basis;
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure(
        'scope_changed',
        '연결 또는 작업 공간이 변경되어 저장을 중단했습니다.',
      );
    const result = await workspaceGateway.execute({
      ...command,
      connectionId: scope.connectionId,
      expectedScope: pickScope(scope),
    });
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure(
        'scope_changed',
        '저장 중 연결 또는 작업 공간이 변경되었습니다. 해당 범위에서 이력을 확인해 주세요.',
      );
    if (!result.ok) {
      if (
        result.error.retry === 'read_again' ||
        (result.error.status &&
          result.error.status >= 500 &&
          result.error.retry !== 'same_basis')
      )
        return {
          ok: false,
          error: {
            ...result.error,
            code: 'outcome_unknown',
            message:
              '저장 결과를 확인하지 못했습니다. 수정안은 보존했습니다. 문서 이력을 확인하기 전에는 다시 적용하지 마세요.',
          },
        };
      return result;
    }
    const parsed = (
      command.operation.startsWith('relation')
        ? relationReceiptSchema
        : receiptSchema
    ).safeParse(result.data.data);
    if (
      !sameAccess(scope, result.data.access) ||
      result.data.operation !== command.operation ||
      !parsed.success ||
      parsed.data.document !== assertion.document ||
      ('request_id' in command.input &&
        result.data.data.request_id !== command.input.request_id)
    )
      return failure(
        'outcome_unknown',
        '저장 영수증을 확인하지 못했습니다. 문서 이력을 먼저 확인해 주세요.',
      );
    if (command.operation === 'review' || command.operation === 'reviewUndo')
      notifyReadChange();
    return {
      ok: true,
      data: {
        eventId: parsed.data.event_id,
        stateRevision: parsed.data.state_revision,
        cleanupWarningCount: parsed.data.cleanup_failures.length,
      },
    };
  } catch {
    return failure(
      'outcome_unknown',
      '저장 응답을 받지 못했습니다. 수정안은 보존했습니다. 문서 이력을 확인하기 전에는 다시 적용하지 마세요.',
    );
  }
}

/** 단순 정정도 검토 공통 전송의 판본·영수증 검사를 사용합니다. */
export async function saveOntologyCorrection(
  basis: CorrectionBasis,
  replacement: KnowledgeValue,
  reason: string,
): Promise<OntologyOutcome<CorrectionReceipt>> {
  const claim = basis.assertion.claim;
  if (
    !claim ||
    claim.collection === 'relation_candidates' ||
    claim.decision === 'policy'
  )
    return failure(
      'unsupported_correction',
      '이 대상에는 원문 근거 정정을 적용할 수 없습니다.',
    );
  return saveOntologyDecision(basis, {
    connectionId: basis.scope.connectionId,
    operation: 'review',
    input: {
      document: basis.assertion.document,
      claim_id: claim.claim_id,
      expected_state_revision: basis.assertion.knowledge.stateRevision,
      action: 'edit',
      replacement,
      reason,
    },
  });
}

/** 저장한 문서 하나만 다시 읽어 기존 페이지 범위와 선택을 보존합니다. */
export async function reloadOntologyDocument(
  document: string,
  scope: OntologyScope,
): Promise<OntologyOutcome<DocumentKnowledge>> {
  try {
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure('scope_changed', '연결 또는 작업 공간이 변경되었습니다.');
    const result = await knowledgeGateway.read({
      connectionId: scope.connectionId,
      document,
    });
    if (!sameScope(scope, readScope(await connectionGateway.getState())))
      return failure(
        'scope_changed',
        '조회 중 연결 또는 작업 공간이 변경되었습니다.',
      );
    if (!result.ok) return result;
    if (
      result.data.document !== document ||
      !sameAccess(scope, result.data.access)
    )
      return failure('scope_changed', '조회 범위를 확인하지 못했습니다.');
    return result;
  } catch {
    return failure(
      'bridge_unavailable',
      '저장 후 문서를 읽지 못했습니다. 저장을 반복하지 말고 새로 조회해 주세요.',
    );
  }
}
