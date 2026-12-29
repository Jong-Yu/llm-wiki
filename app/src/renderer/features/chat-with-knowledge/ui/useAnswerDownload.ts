import { useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { ExportFormat } from '@contracts/fileExports.contract';
import { downloadAnswerMarkdown } from '../api/knowledgeChat.api';
import type { ChatAccess } from '../api/knowledgeChat.api';
import type { ChatTurn } from '../model/chatState';
import { answerFileTitle, downloadTitle } from '../model/fileSummary';
import { splitOutputDirective } from '../model/outputIntent';
import type { KnowledgeChatModel } from '../model/useKnowledgeChat';

type AnswerDownload = {
  downloadError: string;
  setDownloadError: Dispatch<SetStateAction<string>>;
  downloading: boolean;
  downloadAnswer: (turn: ChatTurn, format: ExportFormat) => Promise<void>;
};

/**
 * 답변을 고른 형식의 파일로 내려받습니다. 내 폴더의 결과물은 이때 처음 한 번 만들고 다시 씁니다.
 * 결과물 저장을 확인하지 못해도 답변 본문으로 파일을 만들고 확인이 필요하다고 알립니다.
 */
export function useAnswerDownload(
  access: ChatAccess,
  model: KnowledgeChatModel,
): AnswerDownload {
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState(false);
  async function downloadAnswer(
    turn: ChatTurn,
    format: ExportFormat,
  ): Promise<void> {
    if (downloading) return;
    setDownloading(true);
    setDownloadError('');
    try {
      const saved = await model.ensureAnswerArtifact(turn);
      const canSave = access.permissions.includes('result_write');
      const answer = splitOutputDirective(saved?.content ?? turn.content);
      const result = await downloadAnswerMarkdown(
        access.session,
        answer.format
          ? answerFileTitle(answer.body, downloadTitle(model.thread.title))
          : downloadTitle(saved?.title ?? model.thread.title),
        answer.body,
        format,
      );
      const notices: string[] = [];
      if (!result.ok) notices.push(result.error.message);
      else {
        if (!result.data.started) notices.push('파일 저장을 취소했습니다.');
        if (result.data.warning) notices.push(result.data.warning);
      }
      if (!saved && canSave)
        notices.push(
          notices.length
            ? '내 폴더의 결과물 저장 확인이 필요합니다.'
            : '파일은 저장했지만 내 폴더의 결과물 저장 확인이 필요합니다.',
        );
      setDownloadError(notices.join(' '));
    } catch {
      setDownloadError('답변을 내려받지 못했습니다.');
    } finally {
      setDownloading(false);
    }
  }
  return { downloadError, setDownloadError, downloading, downloadAnswer };
}
