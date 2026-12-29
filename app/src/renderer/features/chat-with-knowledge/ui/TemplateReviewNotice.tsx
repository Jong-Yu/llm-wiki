import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { QueryFunctionContext } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ArrowRight, Circle, CircleCheck, FileText } from 'lucide-react';
import { isDocumentPath } from '@contracts/documents.contract';
import type {
  QuestionEvidence,
  QuestionSession,
} from '@contracts/questionRuns.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import { Button } from '@renderer/shared/ui/kit';
import { questionReviews } from '../api/answerEvidence.api';
import type { QuestionReview } from '../api/answerEvidence.api';
import { chatRunUnanswered } from '../model/chatState';
import type { ChatTurn } from '../model/chatState';
import { splitQuestion } from '../model/externalMaterial';
import type { KnowledgeChatModel } from '../model/useKnowledgeChat';
import { AssistantMessage } from './AssistantMessage';

const reviewLabels = new Map([
  ['unreviewed', 'AI 추출'],
  ['accept', '승인'],
  ['edit', '수정'],
  ['reject', '반려'],
  ['defer', '보류'],
  ['policy', '정책'],
]);

type TemplateReviewNoticeProps = {
  session: QuestionSession;
  model: KnowledgeChatModel;
  disabled: boolean;
};
/** 검토 읽기 제한은 미판단 수와 다릅니다. 실제 질문에 쓰인 문서에서 검토할 수 있게 합니다. */
export function TemplateReviewNotice({
  session,
  model,
  disabled,
}: TemplateReviewNoticeProps): JSX.Element {
  const run = model.run;
  const question = model.turns.find(
    (item: ChatTurn): boolean =>
      item.id === run?.questionTurnId && item.role === 'user',
  );
  const template = question
    ? splitQuestion(question.content).registeredTemplate
    : null;
  const documents =
    run?.evidence.filter(
      (entry: QuestionEvidence): boolean =>
        entry.kind === 'document' && isDocumentPath(entry.label),
    ) ?? [];
  const { cache, snapshot } = useReadQueries();
  const reviews = useQuery({
    queryKey: cache.key('chat-question-reviews', session, run?.id, documents),
    enabled: documents.length > 0 && !snapshot.failure,
    retry: false,
    queryFn: ({
      signal,
    }: QueryFunctionContext): ReturnType<typeof questionReviews> =>
      questionReviews(session, documents, signal),
  });
  const summary =
    reviews.isError || snapshot.failure ? undefined : reviews.data;
  const canRepeat =
    !!template &&
    !!run &&
    run.id === model.thread.runId &&
    run.questionTurnId === model.thread.questionTurnId &&
    chatRunUnanswered(run);
  return (
    <AssistantMessage>
      <div className="grid gap-3" data-chat-run-failure>
        <p role="alert">
          {template
            ? `‘${template.template.name}’ 양식에 적용할`
            : '자료에 적용된'}{' '}
          검토 판단을 모두 확인하지 못해 작성을 멈췄습니다. 질문과 첨부는 남아
          있습니다.
        </p>
        <section
          className="grid gap-2 rounded-lg border p-4"
          aria-label="답변 전 검토"
        >
          <div className="flex items-center justify-between gap-2 text-sm">
            <h3 className="m-0 font-semibold">답변 전에 확인할 관계</h3>
            {summary && summary.total > 0 && (
              <span className="rounded-full bg-warning-soft px-2 py-0.5 text-xs">
                {summary.incomplete ? '조회한 관계 중 ' : ''}판단 대기{' '}
                {summary.awaiting}
              </span>
            )}
          </div>
          {reviews.isFetching && !summary && (
            <span role="status" className="text-xs text-muted-foreground">
              질문에 쓰인 자료를 확인하고 있습니다.
            </span>
          )}
          {!!summary?.rows.length && (
            <ul className="m-0 grid max-h-32 list-none gap-0.5 overflow-auto p-0">
              {summary.rows.map((item: QuestionReview): JSX.Element => {
                const decision = item.awaiting
                  ? '판단 대기'
                  : (reviewLabels.get(item.decision) ?? '검토 기록');
                return (
                  <li key={JSON.stringify([item.document, item.id])}>
                    <Link
                      className="focus-ring flex items-center gap-2 rounded-md px-1 py-0.5 text-sm text-foreground! no-underline! hover:underline!"
                      title={documentDisplayName(item.document)}
                      to={
                        '/ontology?' +
                        new URLSearchParams({
                          path: item.document,
                          document: item.document,
                          view: 'detail',
                          claim: item.id,
                        })
                      }
                    >
                      {item.awaiting ? (
                        <Circle
                          aria-hidden
                          className="size-3.5 shrink-0 text-warning"
                        />
                      ) : (
                        <CircleCheck
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span className="min-w-0 flex-1 break-words">
                        {item.title}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {decision}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          {summary && summary.total > summary.rows.length && (
            <p className="text-xs text-muted-foreground">
              확인한 {summary.total}건 중 {summary.rows.length}건을 표시합니다.
            </p>
          )}
          {documents.length > 0 && (
            <details open={!summary?.rows.length && !reviews.isFetching}>
              <summary className="cursor-pointer text-sm text-muted-foreground">
                질문에 쓰인 문서 {documents.length}개
              </summary>
              <ul className="m-0 grid max-h-36 list-none gap-1 overflow-auto p-0">
                {documents.map((item: QuestionEvidence): JSX.Element => (
                  <li key={item.label}>
                    <Link
                      data-slot="question-evidence-link"
                      className="focus-ring flex items-center gap-2 rounded-md py-1 text-sm text-foreground no-underline underline-offset-4 hover:underline"
                      to={`/ontology?${new URLSearchParams({ path: item.label, document: item.label, view: 'reviews' })}`}
                    >
                      <FileText className="size-4 shrink-0 text-muted-foreground" />
                      {documentDisplayName(item.label)}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {(summary?.incomplete || reviews.isError) && (
            <p className="text-xs text-muted-foreground">
              일부 문서는 질문 당시의 판단을 확인할 수 없습니다.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button asChild size="sm">
              <Link
                to={
                  documents.length === 1
                    ? `/review?document=${encodeURIComponent(documents[0].label)}`
                    : '/review'
                }
              >
                할 일에서 판단 <ArrowRight />
              </Link>
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled}
              onClick={(): void => {
                void model.retry();
              }}
            >
              다시 묻기
            </Button>
          </div>
        </section>
        {canRepeat && (
          <Button
            className="w-fit"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={(): void => {
              void model.askWithoutTemplate();
            }}
          >
            템플릿 없이 답하기
          </Button>
        )}
      </div>
    </AssistantMessage>
  );
}
