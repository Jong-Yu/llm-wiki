import { useEffect, useRef, useState } from 'react';
import type { JSX } from 'react';
import { MessageSquare, Pencil, Star, Wand2 } from 'lucide-react';
import type {
  TemplateDetail,
  TemplateSession,
  TemplateSummary,
} from '@contracts/templates.contract';
import {
  useTemplateCatalogQuery,
  useTemplateQuery,
  templateFileType,
} from '@renderer/domains/templates';
import { templatesGateway } from '@renderer/platform/templates';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  templateTitleKey,
  useRouteTitle,
} from '@renderer/shared/lib/routeTitle';
import {
  notifyReadChange,
  useReadQueries,
} from '@renderer/shared/lib/readQueries';
import { Button } from '@renderer/shared/ui/Button';
import { Icon } from '@renderer/shared/ui/Icon';
import { StatusNotice } from '@renderer/shared/ui/StatusNotice';
import { MetadataPopover } from '@renderer/shared/ui/MetadataPopover';
import { PropertyItem } from '@renderer/shared/ui/PropertyItem';
import { PropertyList } from '@renderer/shared/ui/PropertyList';
import { SkeletonList, SkeletonText } from '@renderer/shared/ui/Skeleton';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Badge,
  Button as KitButton,
  ErrorState,
  LoadingRows,
  PermissionNotice,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { TemplateList } from './TemplateList';
import { TemplateThumb } from './TemplateThumb';
import { useTemplateStar } from '../model/useTemplateStar';
import { TemplateEditor } from './TemplateEditor';
import { templateBlanks } from '../model/templateBlanks';
import type { TemplateBlank } from '../model/templateBlanks';
import styles from './TemplateWorkspace.module.scss';

export type TemplateLocation = {
  templateId: string | null;
  mode: 'list' | 'detail' | 'edit' | 'register';
};
type TemplateWorkspaceProps = {
  session: TemplateSession;
  canWrite: boolean;
  location: TemplateLocation;
  onNavigate: (location: TemplateLocation) => void;
  /** AI 채팅으로 갑니다. 예시 질문을 눌렀으면 그 질문을 입력창에 넣습니다. */
  onUse: (templateId: string, question?: string) => void;
};

/** 범위별 실제 목록·상세를 연결하고 자료가 없거나 읽지 못한 상태를 구별합니다. */
export function TemplateWorkspace({
  session,
  canWrite,
  location,
  onNavigate,
  onUse,
}: TemplateWorkspaceProps): JSX.Element {
  const catalog = useTemplateCatalogQuery(session, templatesGateway);
  const detail = useTemplateQuery(
    session,
    location.templateId,
    templatesGateway,
  );
  const { snapshot, cache } = useReadQueries();
  const template = detail.data?.template;
  useRouteTitle(
    templateTitleKey(location.templateId ?? ''),
    template?.name ?? null,
  );
  const register = (): void =>
    onNavigate({ templateId: null, mode: 'register' });
  const list = (): void => onNavigate({ templateId: null, mode: 'list' });
  const open = (templateId: string): void =>
    onNavigate({ templateId, mode: 'detail' });
  const saved = (value: TemplateDetail): void => open(value.template.id);
  if (snapshot.failure)
    return (
      <section className={styles.root}>
        <StatusNotice
          tone="error"
          action={
            <Button variant="surface" onClick={cache.clear}>
              다시 확인
            </Button>
          }
        >
          {snapshot.failure.message}
        </StatusNotice>
      </section>
    );
  if (location.mode === 'list')
    return (
      <section className={styles.root} aria-label="템플릿 등록 및 관리">
        {/* 시안 TP-10: 등록 권한이 없어도 단추 자리는 두고 잠그며, 맨 위에서 이유를 알립니다. */}
        <HeaderActions>
          <Button onClick={register} disabled={!canWrite}>
            <Icon name="plus" />
            템플릿 등록
          </Button>
        </HeaderActions>
        {!canWrite && (
          <div className="mb-6">
            <PermissionNotice what="템플릿 등록" />
          </div>
        )}
        {catalog.error && !catalog.data && (
          // 시안 TP-05: 목록을 못 읽으면 가운데 오류 칸을 둡니다.
          <ErrorState
            title="템플릿을 불러오지 못했습니다"
            description={catalog.error.message}
            retryLabel="다시 불러오기"
            onRetry={(): void => {
              void catalog.refetch();
            }}
          />
        )}
        {catalog.error && catalog.data && (
          <StatusNotice
            tone="error"
            action={
              <Button
                variant="surface"
                onClick={(): void => {
                  void catalog.refetch();
                }}
              >
                다시 불러오기
              </Button>
            }
          >
            {catalog.error.message}
          </StatusNotice>
        )}
        {!catalog.data && catalog.isPending ? (
          // 시안 TP-04: 줄 모양 뼈대입니다.
          <LoadingRows rows={4} />
        ) : (
          catalog.data && (
            <>
              {(!catalog.data.complete || catalog.data.truncated) && (
                <StatusNotice tone="warning">
                  일부 템플릿만 확인했습니다.
                </StatusNotice>
              )}
              <TemplateList
                session={session}
                items={catalog.data.items}
                onOpen={open}
                onRegister={canWrite ? register : undefined}
                refreshing={catalog.isFetching}
                onRefresh={(): void => {
                  void catalog.refetch();
                }}
              />
            </>
          )
        )}
      </section>
    );
  if (location.mode === 'register')
    return (
      <section className={styles.root} aria-label="템플릿 등록 및 관리">
        {canWrite ? (
          <TemplateEditor session={session} onSaved={saved} onCancel={list} />
        ) : (
          <StatusNotice tone="warning">
            템플릿을 등록할 권한이 없습니다.
          </StatusNotice>
        )}
      </section>
    );
  if (!template || !detail.data)
    return (
      <section className={styles.root}>
        {detail.error ? (
          <StatusNotice
            tone="error"
            action={
              <Button
                variant="surface"
                onClick={(): void => {
                  void detail.refetch();
                }}
              >
                다시 불러오기
              </Button>
            }
          >
            {detail.error.message}
          </StatusNotice>
        ) : (
          <SkeletonList label="템플릿을 불러오는 중">
            <SkeletonText lines={4} />
          </SkeletonList>
        )}
        <Button variant="surface" onClick={list}>
          템플릿 목록으로
        </Button>
      </section>
    );
  if (location.mode === 'edit')
    return (
      <section className={styles.root} aria-label="템플릿 등록 및 관리">
        {canWrite && !template.archived ? (
          <TemplateEditor
            session={session}
            initial={template}
            onSaved={saved}
            onCancel={(): void => open(template.id)}
          />
        ) : (
          <StatusNotice tone="warning">
            이 템플릿을 편집할 수 없습니다.
          </StatusNotice>
        )}
      </section>
    );
  return (
    <TemplateReader
      session={session}
      detail={detail.data}
      summary={catalog.data?.items.find(
        (item: TemplateSummary): boolean => item.id === template.id,
      )}
      canWrite={canWrite}
      onEdit={(): void => onNavigate({ templateId: template.id, mode: 'edit' })}
      onUse={(question?: string): void => onUse(template.id, question)}
      onArchived={list}
    />
  );
}

type TemplateReaderProps = {
  session: TemplateSession;
  detail: TemplateDetail;
  /** 목록에서 온 쓰인 횟수·별표(목록에 없으면 표시하지 않음)입니다. */
  summary: TemplateSummary | undefined;
  canWrite: boolean;
  onEdit: () => void;
  onUse: (question?: string) => void;
  onArchived: () => void;
};

/** 지침은 읽기 본문, 파일은 기존 속성 칩에 두고 원본 내려받기를 제공합니다. */
function TemplateReader({
  session,
  detail,
  summary,
  canWrite,
  onEdit,
  onUse,
  onArchived,
}: TemplateReaderProps): JSX.Element {
  const { template, generation } = detail;
  const blanks = templateBlanks(generation, template.instructions);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const alive = useRef(true);
  const lock = useRef(false);
  const archiveRequest = useRef<string | null>(null);
  const star = useTemplateStar(session);
  useEffect((): (() => void) => {
    alive.current = true;
    return (): void => {
      alive.current = false;
    };
  }, []);
  /** 사용자가 선택한 고정 판본만 내려받고 실제 저장 여부를 확인합니다. */
  async function download(): Promise<void> {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await templatesGateway.downloadOriginal({
        ...session,
        templateId: template.id,
        revision: template.revision,
      });
      if (!alive.current) return;
      if (!result.ok) setError(result.error.message);
      else if (result.data.started)
        setNotice(result.data.warning ?? '원본 파일을 저장했습니다.');
    } catch {
      if (alive.current) setError('원본 파일을 내려받지 못했습니다.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  /** 보관은 새 선택에서만 제외하며 과거 요청에 연결된 판본은 삭제하지 않습니다. */
  async function archive(): Promise<void> {
    if (lock.current) return;
    archiveRequest.current ??= crypto.randomUUID().replaceAll('-', '');
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      const result = await templatesGateway.archive({
        ...session,
        templateId: template.id,
        expectedRevision: template.revision,
        requestId: archiveRequest.current,
      });
      if (!alive.current) return;
      if (!result.ok) {
        setError(result.error.message);
        return;
      }
      notifyReadChange();
      onArchived();
    } catch {
      if (alive.current)
        setError('보관 결과를 확인하지 못했습니다. 다시 확인해 주세요.');
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return (
    <section className={styles.root} aria-label="템플릿 등록 및 관리">
      <HeaderActions>
        {canWrite && !template.archived && (
          <KitButton variant="outline" onClick={onEdit} disabled={busy}>
            <Pencil />
            편집
          </KitButton>
        )}
        <KitButton
          onClick={(): void => onUse()}
          disabled={template.archived || !generation.supported || busy}
        >
          <MessageSquare />
          AI 채팅에서 사용
        </KitButton>
      </HeaderActions>
      {(error || star.error) && (
        <StatusNotice tone="error">{error || star.error}</StatusNotice>
      )}
      {notice && <p role="status">{notice}</p>}
      {/* 시안 TP-06: 이름·형식 배지·쓰임 줄과 오른쪽 별표입니다. */}
      <div className="flex items-start gap-3">
        <div className="grid min-w-0 flex-1 gap-1">
          <h1 className="m-0 flex items-center gap-2 text-2xl font-semibold">
            <span className="truncate">{template.name}</span>
            <Badge variant="neutral">
              {templateFileType(template.filename)}
            </Badge>
          </h1>
          <p className="m-0 text-xs text-muted-foreground">
            {[
              template.category.trim(),
              summary
                ? summary.usageCount > 0
                  ? `${summary.usageCount}번 쓰임`
                  : '아직 안 씀'
                : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        {summary && !template.archived && (
          <button
            type="button"
            className={`${styles.starButton} ${styles.starPlain}`}
            aria-pressed={summary.starred}
            aria-label={summary.starred ? '별표 빼기' : '별표'}
            disabled={star.pending.has(template.id)}
            onClick={(): void => {
              void star.toggle(template.id, !summary.starred);
            }}
          >
            <Star
              aria-hidden="true"
              className={cn(
                'size-5',
                summary.starred
                  ? 'fill-warning text-warning'
                  : 'text-muted-foreground',
              )}
            />
          </button>
        )}
      </div>
      {template.archived && (
        <StatusNotice tone="info">
          보관된 템플릿입니다. 이전 요청의 파일과 지침은 유지됩니다.
        </StatusNotice>
      )}
      <div className={styles.chipRow}>
        <MetadataPopover
          icon="info"
          label="템플릿 정보"
          popoverLabel="템플릿 정보"
        >
          {(): JSX.Element => (
            <>
              <PropertyList>
                <PropertyItem label="파일명">{template.filename}</PropertyItem>
                <PropertyItem label="형식">
                  {templateFileType(template.filename)}
                </PropertyItem>
                <PropertyItem label="크기">
                  {(template.sizeBytes / 1024).toLocaleString('ko-KR', {
                    maximumFractionDigits: 1,
                  })}{' '}
                  KB
                </PropertyItem>
              </PropertyList>
              <div className={styles.actions}>
                <Button
                  variant="surface"
                  disabled={busy}
                  onClick={(): void => {
                    void download();
                  }}
                >
                  원본 내려받기
                </Button>
              </div>
            </>
          )}
        </MetadataPopover>
        {canWrite && !template.archived && (
          <MetadataPopover
            icon="ellipsis"
            label="더보기"
            popoverLabel="템플릿 관리"
          >
            {(close: () => void): JSX.Element => (
              <Button
                variant="surface"
                disabled={busy}
                onClick={(): void => {
                  close();
                  setConfirmArchive(true);
                }}
              >
                템플릿 보관
              </Button>
            )}
          </MetadataPopover>
        )}
      </div>
      {!generation.supported && (
        <StatusNotice tone="warning">
          {generation.reason ??
            '이 파일 형식은 등록·보관할 수 있지만 산출물 생성은 지원하지 않습니다.'}
        </StatusNotice>
      )}
      {confirmArchive && (
        <Alert variant="warning" role="alertdialog">
          <AlertTitle>이 템플릿을 보관할까요?</AlertTitle>
          <AlertDescription>
            새 요청의 목록에서 제외됩니다. 이전 요청의 파일과 지침은 유지됩니다.
          </AlertDescription>
          <AlertActions>
            <KitButton
              disabled={busy}
              onClick={(): void => {
                void archive();
              }}
            >
              보관
            </KitButton>
            <KitButton
              variant="outline"
              disabled={busy}
              onClick={(): void => setConfirmArchive(false)}
            >
              취소
            </KitButton>
          </AlertActions>
        </Alert>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid content-start gap-2 rounded-xl bg-muted/50 p-6">
          <TemplateThumb session={session} template={template} large />
          <p className="text-center text-xs text-muted-foreground">
            {template.filename} · 첫 장 ·{' '}
            {(template.sizeBytes / 1024).toLocaleString('ko-KR', {
              maximumFractionDigits: 1,
            })}{' '}
            KB
          </p>
        </div>
        <aside className="grid content-start gap-4">
          <article className="grid gap-1" aria-label="지침">
            <h2 className="m-0 text-xs font-medium text-muted-foreground">
              {template.instructions.trim() ? '지침' : '지침이 없습니다'}
            </h2>
            <p className="m-0 whitespace-pre-wrap rounded-md border bg-background p-3 text-sm">
              {template.instructions.trim()
                ? template.instructions
                : '편집에서 이 양식에 함께 적용할 지침을 작성할 수 있습니다.'}
            </p>
          </article>
          {blanks.length > 0 && (
            <section className={styles.blanks} aria-label="양식 빈칸">
              <h2>
                빈칸 {blanks.length}
                <small>Word 양식의 [ ] 자리</small>
              </h2>
              <ul>
                {blanks.map((blank: TemplateBlank): JSX.Element => (
                  <li
                    key={blank.name}
                    data-explained={blank.explained ? 'true' : 'false'}
                  >
                    <code>[{blank.name}]</code>
                    <span>
                      {blank.explained
                        ? '지침에 채우는 법이 있습니다'
                        : '채우는 법이 지침에 없습니다'}
                    </span>
                  </li>
                ))}
              </ul>
              {blanks.some(
                (blank: TemplateBlank): boolean => !blank.explained,
              ) &&
                canWrite &&
                !template.archived && (
                  // 시안 TP-07: 안내 문장 대신 바로 편집으로 가는 단추입니다.
                  <KitButton
                    variant="outline"
                    size="sm"
                    className="w-fit"
                    disabled={busy}
                    onClick={onEdit}
                  >
                    <Wand2 aria-hidden="true" />
                    {((): string => {
                      const missing = blanks.filter(
                        (blank: TemplateBlank): boolean => !blank.explained,
                      );
                      return missing.length === 1
                        ? `지침에 ‘[${missing[0]?.name}]’ 채우는 법 넣기`
                        : `지침에 빈칸 ${missing.length}개 채우는 법 넣기`;
                    })()}
                  </KitButton>
                )}
            </section>
          )}
          {template.exampleQuestions.length > 0 && (
            <section className="grid gap-1" aria-label="이렇게 물어보세요">
              <h2 className="m-0 text-xs font-medium text-muted-foreground">
                이렇게 물어보세요
              </h2>
              {template.exampleQuestions.map(
                (question: string): JSX.Element => (
                  <KitButton
                    key={question}
                    variant="outline"
                    className="h-auto justify-start py-2 text-left font-normal whitespace-normal"
                    disabled={
                      template.archived || !generation.supported || busy
                    }
                    onClick={(): void => onUse(question)}
                  >
                    <MessageSquare aria-hidden="true" className="size-4" />
                    {question}
                  </KitButton>
                ),
              )}
            </section>
          )}
        </aside>
      </div>
    </section>
  );
}
