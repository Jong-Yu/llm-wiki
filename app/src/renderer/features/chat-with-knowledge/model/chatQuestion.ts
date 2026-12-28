import type { QuestionSession } from '@contracts/questionRuns.contract';
import type { WorkspaceRequest } from '@contracts/workspace.contract';
import { templatesGateway } from '@renderer/platform/templates';
import { chatRunsApi, requestChat } from '../api/knowledgeChat.api';
import { templateById } from './answerTemplates';
import type { ChatAttachment } from './attachments';
import { partialSearch, webBasisSummary } from './chatCitations';
import type { ChatThread } from './chatState';
import { composeQuestion, splitQuestion } from './externalMaterial';
import { freezeTemplate, registeredTemplateId } from './templateSnapshot';
import type { TemplateSnapshot } from './templateSnapshot';

/** 질문 문장·첨부·템플릿을 한도 안에서 저장할 질문 한 건으로 묶습니다. */
export async function buildQuestion(
  session: QuestionSession,
  question: string,
  attachments: readonly ChatAttachment[],
  templateId: string,
  webEnabled: boolean,
): Promise<{
  content: string;
  snapshot: TemplateSnapshot | null;
  registeredId: string | null;
}> {
  // 저장·전송하는 질문은 붙여넣은 자료를 구분 표지와 함께 포함하고, 제목과 검색에는 질문 문장을 씁니다.
  const template = templateById(templateId);
  const registeredId = registeredTemplateId(templateId);
  const selected = registeredId
    ? await templatesGateway.read({ ...session, templateId: registeredId })
    : null;
  if (selected && !selected.ok) throw new Error(selected.error.message);
  const snapshot = selected?.ok ? freezeTemplate(selected.data) : null;
  const content = composeQuestion(
    question,
    attachments,
    template,
    false,
    webEnabled,
    snapshot,
  );
  if (content.length > 65536)
    throw new Error(
      '템플릿과 첨부를 합친 내용이 질문 한도를 넘습니다. 지침이나 첨부를 줄여 주세요.',
    );
  return { content, snapshot, registeredId };
}

type QuestionContext = Extract<
  WorkspaceRequest,
  { operation: 'questionContext' }
>['input'];
type QuestionBasisOptions = {
  webEnabled: boolean;
  retrievalScope: ChatThread['retrievalScope'];
  documents: string[];
  onPhase: (phase: string) => void;
  /** 문서 찾기를 시작할 때 한 번 부릅니다. */
  onSearch: () => void;
  onFound: (count: number, notice: string) => void;
};

/** 웹 조사·검색어 풀기·근거 준비를 차례로 하고, 모두 준비된 질문 범위만 돌려줍니다. */
export async function prepareQuestionBasis(
  session: QuestionSession,
  question: string,
  {
    webEnabled,
    retrievalScope,
    documents,
    onPhase,
    onSearch,
    onFound,
  }: QuestionBasisOptions,
): Promise<QuestionContext> {
  if (webEnabled) onPhase('외부 웹 자료와 출처를 확인하고 있어요');
  // 토글이 켜진 질문 문장만 조사하며 첨부·위키·이전 대화는 외부 입력에 포함하지 않습니다.
  const web = webEnabled
    ? (await chatRunsApi.webSearch({ ...session, question })).web
    : null;
  const restricted = retrievalScope === 'selected';
  if (restricted && documents.length === 0)
    throw new Error('선택한 문서가 없습니다. 찾을 범위를 다시 골라 주세요.');
  if (!restricted) onPhase('질문을 문서에 쓰인 말로 바꾸고 있어요');
  // 일상어 질문도 정답 문서를 찾도록 질문 문장만 AI에 보내 검색어로 풀어 옵니다(D-182).
  // 실패·시간 초과는 빈 목록이며, 그때는 원래 질문으로 서버 색인이 문서를 고릅니다.
  const terms =
    !restricted && question.trim().length <= 2000
      ? (
          await chatRunsApi
            .searchTerms({ ...session, question })
            .catch((): { terms: string[] } => ({ terms: [] }))
        ).terms
      : [];
  const searchTerms = terms.join(' ').slice(0, 2000).trim();
  onPhase('관련 문서와 연결된 근거를 찾고 있어요');
  onSearch();
  const context: QuestionContext = {
    mode: 'on_demand',
    retrieval_scope: retrievalScope,
    lookup_question: question,
    ...(searchTerms ? { search_terms: searchTerms } : {}),
    documents,
    required_documents: documents,
    allow_empty: !restricted,
    ...(web ? { web } : {}),
  };
  const basis = await requestChat({
    ...session,
    operation: 'questionContext',
    input: context,
  });
  if (
    basis.can_prepare !== true ||
    basis.complete !== true ||
    basis.truncated !== false ||
    !Array.isArray(basis.skipped) ||
    basis.skipped.length !== 0
  )
    throw new Error(
      '관련 문서의 근거를 모두 준비하지 못했습니다. 질문을 보존했습니다. 범위를 좁혀 다시 질문해 주세요.',
    );
  const preparedCount = Array.isArray(basis.documents)
    ? basis.documents.length
    : 0;
  const partialRetrieval = partialSearch(basis);
  onFound(
    preparedCount,
    `${partialRetrieval ? '검색 범위 일부만 확인했습니다. ' : ''}${restricted ? '선택한 문서에서' : '허용된 공간에서'} 관련 문서 ${preparedCount}개와 검토 근거를 준비했습니다.${web ? ` ${webBasisSummary({ web }) ?? ''}` : ''}`,
  );
  return context;
}

/** 저장 확인을 기다리는 동안 입력창의 초안이 보낸 질문 그대로인지 봅니다. */
export function draftStillSent(
  current: ChatThread,
  sent: string,
  clarification: boolean,
): boolean {
  const registeredId = registeredTemplateId(current.template);
  const snapshot = splitQuestion(sent).registeredTemplate;
  // 전송 당시 판본으로 다시 조합하면 기기에서만 쓰는 첨부 ID는 비교에 들어가지 않습니다.
  if (clarification) return sent === current.draft;
  return (
    registeredId === (snapshot?.template.id ?? null) &&
    [false, true].some(
      (noEvidence: boolean): boolean =>
        composeQuestion(
          current.draft.trim(),
          current.attachments,
          templateById(current.template),
          noEvidence,
          current.webEnabled,
          snapshot,
        ) === sent,
    )
  );
}
