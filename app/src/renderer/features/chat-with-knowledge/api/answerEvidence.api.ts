import { sameAccess } from '@contracts/connection.contract';
import { isDocumentPath } from '@contracts/documents.contract';
import type {
  KnowledgeClaim,
  KnowledgeEntity,
  KnowledgeValue,
} from '@contracts/knowledge.contract';
import type {
  QuestionEvidence,
  QuestionSession,
} from '@contracts/questionRuns.contract';
import { awaitsJudgment, claimTitle } from '@renderer/domains/ontology';
import { documentsGateway } from '@renderer/platform/documents';
import { knowledgeGateway } from '@renderer/platform/knowledge';
import {
  invalidatesReadScope,
  ReadQueryError,
} from '@renderer/shared/lib/readQueries';
import { loadChatAccess } from './knowledgeChat.api';

type CitationPlace = { title?: string; start_line?: number; end_line?: number };
/** 근거를 펼칠 때에만 원문을 대조하고, 같은 판본에 한 번만 등장하는 인용의 줄 위치를 돌려줍니다. */
export async function citationPlaces(
  session: QuestionSession,
  items: readonly KnowledgeValue[],
  signal: AbortSignal,
): Promise<Record<number, CitationPlace>> {
  const places: Record<number, CitationPlace> = {};
  // 줄 위치를 아직 모르는 문서 인용만 문서별로 모읍니다.
  const pending = new Map<string, { index: number; quote: string }[]>();
  items.forEach((item: KnowledgeValue, index: number): void => {
    if (
      item.kind !== 'document' ||
      typeof item.document !== 'string' ||
      !isDocumentPath(item.document) ||
      typeof item.quote !== 'string' ||
      !item.quote ||
      item.start_line ||
      !item.source_revision
    )
      return;
    const entry = { index, quote: item.quote };
    const same = pending.get(item.document);
    if (same) same.push(entry);
    else pending.set(item.document, [entry]);
  });
  if (!pending.size) return places;
  const connection = await loadChatAccess();
  if (
    !sameAccess(session.expectedScope, connection.session.expectedScope) ||
    session.connectionId !== connection.session.connectionId
  )
    return places;
  for (const [path, quotes] of pending) {
    signal.throwIfAborted();
    const current = await documentsGateway.content({
      document: path,
      connectionId: session.connectionId,
    });
    if (!current.ok) continue;
    const doc = current.data;
    if (
      !sameAccess(session.expectedScope, doc.access) ||
      doc.connectionId !== session.connectionId ||
      doc.document !== path
    )
      return {};
    const title =
      (typeof doc.metadata?.title === 'string'
        ? doc.metadata.title.trim()
        : '') || doc.content.match(/^#\s+([^\r\n]+)$/mu)?.[1]?.trim();
    for (const { index, quote } of quotes) {
      if (items[index]?.source_revision !== doc.revision) continue;
      const at = doc.content.indexOf(quote);
      if (at < 0 || at !== doc.content.lastIndexOf(quote)) continue;
      const start =
        1 + (doc.content.slice(0, at).match(/\r\n?|\n/gu)?.length ?? 0);
      const end = start + (quote.match(/\r\n?|\n/gu)?.length ?? 0);
      places[index] = {
        ...(title ? { title } : {}),
        start_line: start,
        end_line: end,
      };
    }
  }
  const after = await loadChatAccess();
  return sameAccess(session.expectedScope, after.session.expectedScope) &&
    session.connectionId === after.session.connectionId
    ? places
    : {};
}

export type QuestionReview = {
  document: string;
  id: string;
  title: string;
  decision: string;
  /** 근거로 판단할 수 없어 사람의 판단을 기다립니다(D-199). */
  awaiting: boolean;
};
type QuestionReviewSummary = {
  rows: QuestionReview[];
  incomplete: boolean;
  awaiting: number;
  total: number;
};

/** 질문에서 고정한 원문·그래프·판단과 같은 판본의 공개 주장만 읽습니다. 판단 대기 수는 중단 사유와 구분합니다. */
export async function questionReviews(
  session: QuestionSession,
  documents: QuestionEvidence[],
  signal: AbortSignal,
): Promise<QuestionReviewSummary> {
  const outcome: QuestionReviewSummary = {
    rows: [],
    incomplete: false,
    awaiting: 0,
    total: 0,
  };
  /** 업무 도중 연결이 바뀌면 먼저 읽은 다른 문서의 결과도 사용하지 않습니다. */
  async function checkAccess(): Promise<void> {
    signal.throwIfAborted();
    const access = await loadChatAccess();
    if (
      session.connectionId !== access.session.connectionId ||
      !sameAccess(session.expectedScope, access.session.expectedScope)
    )
      throw new ReadQueryError({
        code: 'scope_changed',
        message: '작업 공간이 변경되었습니다.',
      });
  }
  await checkAccess();
  for (const item of documents) {
    signal.throwIfAborted();
    if (!item.stateRevision || !item.graphRevision) {
      outcome.incomplete = true;
      continue;
    }
    const result = await knowledgeGateway.read({
      connectionId: session.connectionId,
      document: item.label,
    });
    if (!result.ok) {
      if (invalidatesReadScope(result.error))
        throw new ReadQueryError(result.error);
      outcome.incomplete = true;
      continue;
    }
    const value = result.data;
    if (
      value.connectionId !== session.connectionId ||
      value.document !== item.label ||
      !sameAccess(session.expectedScope, value.access)
    )
      throw new ReadQueryError({
        code: 'scope_changed',
        message: '작업 공간이 변경되었습니다.',
      });
    if (
      value.sourceRevision !== item.sourceRevision ||
      value.graphRevision !== item.graphRevision ||
      value.stateRevision !== item.stateRevision
    ) {
      outcome.incomplete = true;
      continue;
    }
    const labels = new Map(
      value.machineGraph.entities.map(
        (entity: KnowledgeEntity): [string, string] => [
          entity.id,
          entity.label,
        ],
      ),
    );
    const claims: KnowledgeClaim[] = value.currentClaims ?? value.claims;
    for (const claim of claims) {
      const awaiting = awaitsJudgment(claim);
      if (awaiting) outcome.awaiting++;
      outcome.total++;
      if (outcome.rows.length >= 50) continue;
      const { subject, object } = claim.reviewed_value;
      const { title } = claimTitle(claim, {
        subject_label:
          typeof subject === 'string' ? labels.get(subject) : undefined,
        object_label:
          typeof object === 'string' ? labels.get(object) : undefined,
      });
      outcome.rows.push({
        id: claim.claim_id,
        document: item.label,
        title,
        decision: claim.decision,
        awaiting,
      });
    }
  }
  await checkAccess();
  return outcome;
}
