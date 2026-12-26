import { useLayoutEffect, useRef } from 'react';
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
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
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
import { SkeletonList, SkeletonText } from '@renderer/shared/ui/Skeleton';
import {
  Badge,
  Button as KitButton,
  ErrorState,
  LoadingRows,
  PermissionNotice,
} from '@renderer/shared/ui/kit';
import { cn } from '@renderer/shared/lib/cn';
import { shortAgo } from '@renderer/shared/lib/shortAgo';
import { TemplateList } from './TemplateList';
import { TemplateThumb } from './TemplateThumb';
import { useTemplateStar } from '../model/useTemplateStar';
import { TemplateEditor } from './TemplateEditor';
import { templateBlanks, templateTags } from '../model/templateBlanks';
import type { TemplateBlank, TemplateTag } from '../model/templateBlanks';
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
  const active = useWorkspaceActivity();
  const activeRef = useRef(active);
  // 저장을 시작한 뒤 화면을 옮겨도 완료 시점의 활성 여부로 이동을 판단합니다.
  useLayoutEffect((): void => {
    activeRef.current = active;
  }, [active]);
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
  /** 저장한 지침을 바로 표시하고 이전 읽기가 그 판본을 덮지 않도록 합니다. */
  const saved = (value: TemplateDetail): void => {
    if (cache.getSnapshot() !== snapshot || snapshot.failure) return;
    const queryKey = cache.key(
      'template',
      session,
      value.template.id,
      undefined,
    );
    void cache.client.cancelQueries({ queryKey, exact: true });
    cache.client.setQueryData(queryKey, value);
    notifyReadChange();
    if (activeRef.current) open(value.template.id);
  };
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
          <div className="mb-5">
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
            initial={detail.data}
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
};

/** 지침은 읽기 본문, 파일은 기존 속성 칩에 두고 원본 내려받기를 제공합니다. */
function TemplateReader({
  session,
  detail,
  summary,
  canWrite,
  onEdit,
  onUse,
}: TemplateReaderProps): JSX.Element {
  const { template, generation } = detail;
  const blanks = templateBlanks(generation, template.instructions);
  const tags = templateTags(generation);
  const tables = tags.filter(
    (tag: TemplateTag): boolean => tag.kind === 'table',
  ).length;
  const star = useTemplateStar(session);
  return (
    <section className={styles.root} aria-label="템플릿 등록 및 관리">
      <HeaderActions>
        {canWrite && !template.archived && (
          <KitButton variant="outline" onClick={onEdit}>
            <Pencil />
            편집
          </KitButton>
        )}
        <KitButton
          onClick={(): void => onUse()}
          disabled={template.archived || !generation.supported}
        >
          <MessageSquare />
          AI 채팅에서 사용
        </KitButton>
      </HeaderActions>
      {star.error && <StatusNotice tone="error">{star.error}</StatusNotice>}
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
              // 시안 TP-06: 분류 · 쓰인 횟수 · 등록한 사람(D-186).
              template.author?.displayName ?? '',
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
      {!generation.supported && (
        <StatusNotice tone="warning">
          {generation.reason ??
            '이 파일 형식은 등록·보관할 수 있지만 산출물 생성은 지원하지 않습니다.'}
        </StatusNotice>
      )}
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="grid content-start gap-2 rounded-xl bg-muted/50 p-6">
          <TemplateThumb
            session={session}
            template={template}
            fields={generation.fields}
            highlightBlanks={blanks.length > 0 || tags.length > 0}
            large
          />
          <p className="text-center text-xs text-muted-foreground">
            {template.filename} ·{' '}
            {blanks.length || tables
              ? [
                  blanks.length ? `빈칸 ${blanks.length}` : '',
                  tables ? `반복 표 ${tables}` : '',
                ]
                  .filter(Boolean)
                  .join(' · ')
              : template.thumbnail
                ? '첫 장'
                : generation.fields.length
                  ? `작성 칸 ${generation.fields.length}개`
                  : templateFileType(template.filename)}{' '}
            ·{' '}
            {template.sizeBytes < 1024
              ? template.sizeBytes.toLocaleString() + ' B'
              : (template.sizeBytes / 1024).toLocaleString('ko-KR', {
                  maximumFractionDigits: 1,
                }) + ' KB'}
          </p>
        </div>
        <aside className="grid content-start gap-4">
          {blanks.length === 0 && (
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
          )}
          {blanks.length > 0 && (
            <section className={styles.blanks} aria-label="양식 빈칸">
              <h2>
                빈칸 {blanks.length}
                <small>
                  {templateFileType(template.filename)} 양식에서 찾은 자리
                </small>
              </h2>
              <ul>
                {blanks.map((blank: TemplateBlank): JSX.Element => (
                  <li
                    key={blank.name}
                    data-explained={blank.explained ? 'true' : 'false'}
                  >
                    <code>{blank.placeholder}</code>
                    <span
                      title={blank.instruction ?? undefined}
                      className="line-clamp-2"
                    >
                      {blank.instruction ?? '채우는 법이 지침에 없습니다'}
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
                    onClick={onEdit}
                  >
                    <Wand2 aria-hidden="true" />
                    {((): string => {
                      const missing = blanks.filter(
                        (blank: TemplateBlank): boolean => !blank.explained,
                      );
                      return missing.length === 1
                        ? `지침에 ‘${missing[0]?.placeholder}’ 채우는 법 넣기`
                        : `지침에 빈칸 ${missing.length}개 채우는 법 넣기`;
                    })()}
                  </KitButton>
                )}
            </section>
          )}
          {tags.length > 0 && (
            <section className={styles.blanks} aria-label="반복 표와 조건">
              <h2>반복 표와 조건</h2>
              <ul>
                {tags.map((tag: TemplateTag): JSX.Element => (
                  <li key={`${tag.kind}-${tag.name}`}>
                    <strong className="text-sm font-medium">{tag.name}</strong>
                    <span>
                      {tag.kind === 'table'
                        ? `행마다 ${tag.columns.join(', ')}`
                        : '예일 때만 내용 포함'}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {blanks.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">
                {template.instructions.trim()
                  ? '작성 지침 전체'
                  : '지침이 없습니다'}
              </summary>
              <p className="mt-2 rounded-md border bg-background p-3 whitespace-pre-wrap">
                {template.instructions.trim() ||
                  '편집에서 이 양식에 함께 적용할 지침을 작성할 수 있습니다.'}
              </p>
            </details>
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
                    disabled={template.archived || !generation.supported}
                    onClick={(): void => onUse(question)}
                  >
                    <MessageSquare aria-hidden="true" className="size-4" />
                    {question}
                  </KitButton>
                ),
              )}
            </section>
          )}
          {summary?.lastUsedAt && (
            // 시안 TP-06: ‘최근 쓴 대화 · ‘센서 점검 주간 보고’ 어제’. 이름 없는 대화는 날만 보입니다.
            <p className="m-0 text-xs text-muted-foreground">
              {summary.lastTitle
                ? `최근 쓴 대화 · ‘${summary.lastTitle}’ ${shortAgo(summary.lastUsedAt)}`
                : `최근 씀 · ${shortAgo(summary.lastUsedAt)}`}
            </p>
          )}
        </aside>
      </div>
    </section>
  );
}
