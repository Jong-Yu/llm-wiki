import { useId, useMemo, useState } from 'react';
import type { JSX } from 'react';
import { ChevronDown, Download, FileSpreadsheet, FileText } from 'lucide-react';
import { ChatAnswer } from './ChatAnswer';
import styles from './KnowledgeChat.module.scss';
import type { ExportFormat } from '@contracts/fileExports.contract';
import {
  EXPORT_FORMAT_NAMES,
  availableExportFormats,
} from '@renderer/platform/fileExports';
import { markdownExportFilename } from '@contracts/fileExports.contract';
import { fileComposition } from '../model/fileSummary';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
  DropdownMenuTrigger,
} from '@renderer/shared/ui/kit';

type AnswerFileCardProps = {
  format: ExportFormat;
  body: string;
  title: string;
  sources: number;
  preview: boolean;
  /** 다른 형식 메뉴의 맨 위에 둘 형식입니다. */
  recommended?: ExportFormat;
  downloading: boolean;
  onDownload: (format: ExportFormat) => void;
};
/** 시안 CH-17·18: 요청한 형식으로 바로 받는 파일 카드와, 같은 카드의 다른 형식 메뉴입니다. */
export function AnswerFileCard({
  format,
  body,
  title,
  sources,
  preview,
  recommended,
  downloading,
  onDownload,
}: AnswerFileCardProps): JSX.Element {
  const previewId = useId();
  const [expanded, setExpanded] = useState(false);
  const composition = useMemo(
    (): string => fileComposition(format, body),
    [format, body],
  );
  const available = availableExportFormats();
  const usable = available.includes(format);
  const standard: ExportFormat[] = ['docx', 'pdf', 'xlsx', 'md'];
  const preferred = usable ? format : recommended;
  if (preferred && !standard.includes(preferred)) standard.unshift(preferred);
  const supported = standard.filter((item: ExportFormat): boolean =>
    available.includes(item),
  );
  const extra = available.filter(
    (item: ExportFormat): boolean => !standard.includes(item),
  );
  const size = useMemo(
    (): number =>
      Math.max(1, Math.ceil(new TextEncoder().encode(body).byteLength / 1024)),
    [body],
  );
  /** 각 형식은 내려받기 시점에 변환하므로 여기서는 원래 답변의 크기를 표시합니다. */
  function option(item: ExportFormat): JSX.Element {
    return (
      <DropdownMenuItem key={item} asChild>
        <button
          type="button"
          className="w-full"
          onClick={(): void => onDownload(item)}
        >
          {EXPORT_FORMAT_NAMES[item]}
        </button>
      </DropdownMenuItem>
    );
  }
  const filename = markdownExportFilename(title, format);
  const Glyph = format === 'xlsx' ? FileSpreadsheet : FileText;
  return (
    <>
      <div className="flex max-w-md min-w-0 items-center gap-3 rounded-lg border bg-muted/40 p-3">
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-md bg-background text-primary"
          aria-hidden="true"
        >
          <Glyph className="size-5" />
        </span>
        <span className="grid min-w-0 flex-1">
          {preview ? (
            <button
              type="button"
              data-slot="file-preview"
              className="truncate text-left font-medium hover:underline"
              aria-label={filename + ' 내용 미리 보기'}
              title="내용 미리 보기"
              aria-expanded={expanded}
              aria-controls={expanded ? previewId : undefined}
              onClick={(): void => setExpanded(!expanded)}
            >
              {filename}
            </button>
          ) : (
            <span className="truncate font-medium">{filename}</span>
          )}
          <span
            className="truncate text-xs text-muted-foreground"
            title={[composition, sources > 0 ? `근거 문서 ${sources}개` : '']
              .filter(Boolean)
              .join(' · ')}
          >
            {usable
              ? `저장된 AI 답변 · 본문 ${size.toLocaleString()} KB`
              : '이 환경에서는 이 형식으로 저장할 수 없어요. 다른 형식을 골라 주세요.'}
          </span>
        </span>
        {/* 시안 CH-18: ‘내려받기 ▾’ 하나에서 형식을 고릅니다. 네 가지 기본 형식은 항상 같은 순서를 유지합니다. */}
        {(supported.length > 0 || extra.length > 0) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="outline" disabled={downloading}>
                <Download />
                {downloading ? '내려받는 중…' : '내려받기'}
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" aria-label="내려받을 형식">
              <DropdownMenuLabel>파일 형식</DropdownMenuLabel>
              {supported.map(option)}
              {extra.length > 0 && (
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>다른 형식</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    {extra.map(option)}
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {preview && expanded && (
        <div id={previewId} className={styles.filePreview}>
          <ChatAnswer content={body} />
        </div>
      )}
    </>
  );
}
