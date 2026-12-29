import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { isDocumentPath } from '@contracts/documents.contract';
import type { QuestionSession } from '@contracts/questionRuns.contract';
import { documentDisplayName } from '@renderer/domains/documents';
import { useReadQueries } from '@renderer/shared/lib/readQueries';
import {
  findMentionDocuments,
  readScopeCatalogue,
} from '../api/knowledgeChat.api';
import type { MentionSearch } from '../api/knowledgeChat.api';
import type { ChatMessage } from '../model/chatTranscript';
import type { KnowledgeChatModel } from '../model/useKnowledgeChat';
import type { ComposerScopeProps } from './ComposerScope';
import type { DocumentMention } from './useDocumentMention';

type QuestionScopeOptions = {
  session: QuestionSession;
  model: KnowledgeChatModel;
  transcript: readonly ChatMessage[];
  active: boolean;
  disabled: boolean;
};
type QuestionScope = { mention: DocumentMention; scope: ComposerScopeProps };

/** 답을 찾을 문서의 후보와 선택입니다. 문서 목록은 메뉴나 ‘@’를 쓸 때 처음 읽습니다. */
export function useQuestionScope({
  session,
  model,
  transcript,
  active,
  disabled,
}: QuestionScopeOptions): QuestionScope {
  const { addDocumentScope } = model;
  const [catalogueRequested, setCatalogueRequested] = useState(false);
  const { cache, snapshot } = useReadQueries();
  const catalogue = useQuery({
    queryKey: cache.key('chat-scope-catalogue', session),
    queryFn: (): ReturnType<typeof readScopeCatalogue> =>
      readScopeCatalogue(session),
    enabled:
      active && catalogueRequested && !snapshot.failure && !model.invalidScope,
    retry: false,
  });
  const scopeInfo =
    snapshot.failure || catalogue.isError || !active || model.invalidScope
      ? undefined
      : catalogue.data;
  const mention = useMemo(
    (): DocumentMention => ({
      find: (query: string): Promise<MentionSearch> => {
        setCatalogueRequested(true);
        return findMentionDocuments(session, query);
      },
      onPick: addDocumentScope,
      disabled,
    }),
    [session, addDocumentScope, disabled],
  );
  // 직접 고른 문서를 우선합니다. 없으면 이 대화에 실제로 인용한 위키 경로만 후보로 씁니다.
  const scopeCandidates = useMemo((): string[] => {
    if (model.thread.documents.length) return model.thread.documents;
    const paths = new Set<string>();
    for (const message of transcript)
      for (const citation of message.citations) {
        if (
          typeof citation.document === 'string' &&
          isDocumentPath(citation.document) &&
          citation.kind !== 'web'
        )
          paths.add(citation.document);
      }
    return [...paths];
  }, [model.thread.documents, transcript]);
  return {
    mention,
    scope: {
      names: model.thread.documents.map((path: string): string =>
        documentDisplayName(path),
      ),
      info: scopeInfo,
      onOpen: (): void => setCatalogueRequested(true),
      onRemove: (index: number): void =>
        model.clearDocumentScope(model.thread.documents[index]),
      candidates: scopeCandidates.length,
      selected: model.thread.retrievalScope === 'selected',
      onSelect: (): void => model.setDocumentScope(scopeCandidates),
      onClear: model.clearDocumentScope,
      clearDisabled: disabled,
    },
  };
}
