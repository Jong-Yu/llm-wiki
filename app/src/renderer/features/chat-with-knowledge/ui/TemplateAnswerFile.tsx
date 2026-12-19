import { useEffect, useId, useMemo, useState } from 'react';
import type { JSX } from 'react';
import type {
  TemplatePreparedResult,
  TemplateSession,
} from '@contracts/templates.contract';
import { templatesGateway } from '@renderer/platform/templates';
import { AlertTriangle, Download, FileText, RefreshCw } from 'lucide-react';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
} from '@renderer/shared/ui/kit';
import { ChatAnswer } from './ChatAnswer';
import { splitTemplateResult } from '../model/templateSnapshot';
import type { TemplateSnapshot } from '../model/templateSnapshot';
import styles from './KnowledgeChat.module.scss';

type TemplateAnswerFileProps = {
  session: TemplateSession;
  snapshot: TemplateSnapshot;
  content: string;
  /** 이 답변의 대화 이름입니다. 템플릿의 ‘최근 쓴 대화’로 남습니다(D-186). */
  conversation?: string;
};

/** 실제 고정판 렌더가 성공한 파일만 완료 카드로 보여 줍니다. */
export function TemplateAnswerFile({
  session,
  snapshot,
  content,
  conversation,
}: TemplateAnswerFileProps): JSX.Element {
  // 이름 없는 대화(‘새 대화’·‘AI 답변’)는 최근 쓴 대화로 남기지 않습니다.
  const named = useMemo(
    (): { conversation?: string } =>
      conversation && !['새 대화', 'AI 답변'].includes(conversation)
        ? { conversation }
        : {},
    [conversation],
  );
  const [file, setFile] = useState<TemplatePreparedResult | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [downloading, setDownloading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const previewId = useId();
  const plan = splitTemplateResult(content);
  const templateId = snapshot.template.id;
  const revision = snapshot.template.revision;
  useEffect((): (() => void) => {
    let active = true;
    async function prepare(): Promise<void> {
      try {
        const result = await templatesGateway.prepareResult({
          ...session,
          templateId,
          revision,
          content,
          ...named,
        });
        if (!active) return;
        if (result.ok) setFile(result.data);
        else setError(result.error.message);
      } catch {
        if (active)
          setError('결과 파일을 준비하지 못했습니다. 다시 시도해 주세요.');
      }
    }
    void prepare();
    return (): void => {
      active = false;
    };
  }, [session, templateId, revision, content, attempt, named]);

  /** 메모리에서 만료된 파일도 같은 원본 판본과 답변으로 다시 만듭니다. */
  async function download(): Promise<void> {
    if (!file || downloading) return;
    setDownloading(true);
    setError('');
    try {
      let result = await templatesGateway.downloadResult({
        ...session,
        resultId: file.resultId,
      });
      if (!result.ok && result.error.code === 'result_expired') {
        const prepared = await templatesGateway.prepareResult({
          ...session,
          templateId,
          revision,
          content,
          ...named,
        });
        if (!prepared.ok) {
          setError(prepared.error.message);
          return;
        }
        setFile(prepared.data);
        result = await templatesGateway.downloadResult({
          ...session,
          resultId: prepared.data.resultId,
        });
      }
      if (!result.ok) setError(result.error.message);
      else if (result.data.warning) setError(result.data.warning);
    } catch {
      setError('파일을 내려받지 못했습니다. 다시 시도해 주세요.');
    } finally {
      setDownloading(false);
    }
  }

  return (
    <>
      {!file && !error && (
        <p role="status" className={styles.scopeNote}>
          템플릿에 내용을 적용하고 파일을 확인하고 있습니다.
        </p>
      )}
      {file && (
        <div className="flex max-w-md min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-3">
          <span
            className="flex size-10 shrink-0 items-center justify-center rounded-md bg-background text-primary"
            aria-hidden="true"
          >
            <FileText className="size-5" />
          </span>
          <span className="grid min-w-0 flex-1">
            <button
              type="button"
              data-slot="file-preview"
              className="truncate text-left font-medium hover:underline"
              aria-expanded={expanded}
              aria-controls={previewId}
              onClick={(): void => setExpanded(!expanded)}
            >
              {file.filename}
            </button>
            <span className="truncate text-xs text-muted-foreground">
              {snapshot.template.name} 템플릿 ·{' '}
              {Math.max(1, Math.ceil(file.sizeBytes / 1024)).toLocaleString()}{' '}
              KB
            </span>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={downloading}
            onClick={(): void => {
              void download();
            }}
          >
            <Download />
            {downloading ? '내려받는 중…' : '내려받기'}
          </Button>
        </div>
      )}
      {file && expanded && (
        <div id={previewId} className={styles.filePreview}>
          <ChatAnswer content={plan.preview} />
        </div>
      )}
      {error && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>
            {file
              ? '내려받기를 확인해 주세요'
              : '템플릿 파일을 만들지 못했습니다'}
          </AlertTitle>
          <AlertDescription>
            {error.replace(/^템플릿 파일을 만들지 못했습니다\.?\s*/, '') ||
              error}
          </AlertDescription>
          {!file && (
            <AlertActions>
              <Button
                size="sm"
                onClick={(): void => {
                  setError('');
                  setAttempt(attempt + 1);
                }}
              >
                <RefreshCw />
                파일 다시 만들기
              </Button>
            </AlertActions>
          )}
        </Alert>
      )}
    </>
  );
}
