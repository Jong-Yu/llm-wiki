import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button as KitButton,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  PermissionNotice,
  toast,
} from '@renderer/shared/ui/kit';
import { documentDisplayName } from '@renderer/domains/documents';
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { ChangeEvent, JSX, ReactNode } from 'react';
import type {
  CleanupItem,
  CleanupReceipt,
} from '@contracts/ontologyCleanup.contract';
import type {
  DocumentKnowledge,
  KnowledgeClaim,
} from '@contracts/knowledge.contract';
import { WorkspacePage } from '@renderer/shared/ui/WorkspacePage';
import type { OntologyScope } from '../model/ontologyMap.types';
import { useOntologyCleanup } from '../model/useOntologyCleanup';
import { OntologyCleanupItem, relationTitle } from './OntologyCleanupItem';
import styles from './OntologyCleanupPage.module.scss';
import { useOntologyTaskFocus } from '../model/useOntologyTaskFocus';

type OntologyCleanupPageProps = {
  scope: OntologyScope;
  documents: DocumentKnowledge[];
  incomplete: boolean;
  selectedDocument: string | null;
  onDocumentChange: (document: string) => void;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onInvalidate: () => void;
};
/** 시안 OD-08은 이유 칸이 없어 반영 · 되돌림의 이유를 정해진 문구로 기록합니다. */
const APPLY_REASON = '관계 정리';
const UNDO_REASON = '반영 직후 되돌림';
/** 서버가 한 번에 받는 정리 항목 수입니다. */
const APPLY_LIMIT = 50;
const CLEANUP_NOTICE = 'ontology-cleanup:';

/** 시안 OD-08: 정리할 항목을 보이고 ‘반영’ 한 번으로 모두 정리합니다. 반영 뒤 알림에서 되돌릴 수 있습니다. */
export function OntologyCleanupPage({
  scope,
  documents,
  incomplete,
  selectedDocument,
  onDocumentChange,
  open,
  onClose,
  onChanged,
  onInvalidate,
}: OntologyCleanupPageProps): JSX.Element {
  const focusAnchor = useOntologyTaskFocus(open);
  const model = useOntologyCleanup(
    scope,
    selectedDocument || documents[0]?.document || '',
    onChanged,
    onInvalidate,
  );
  const knowledge = documents.find(
    (item: DocumentKnowledge): boolean => item.document === model.document,
  );
  const canWrite = scope.permissions.includes('ontology_review');
  const blocked = model.busy || !!model.pending;
  const preview = model.preview;
  const items = preview?.items ?? [];
  const incompletePreview =
    !!preview &&
    (!preview.complete ||
      preview.truncated ||
      preview.skipped.length > 0 ||
      preview.requires_refresh);

  // 열려 있는 동안 미리보기가 비면(처음 · 반영 뒤) 바로 다시 읽습니다. 오류가 나면 안내의 단추로만 다시 읽습니다.
  useEffect((): void => {
    if (!open || !model.document) return;
    if (model.preview || model.busy || model.pending || model.error) return;
    void model.previewPage();
  }, [open, model]);

  // 반영 · 되돌림이 저장되면 알림으로 알리고, 반영 알림에는 ‘되돌리기’를 둡니다(시안 OD-05와 같은 방식).
  const announced = useRef<CleanupReceipt | null>(null);
  useEffect((): void => {
    const receipt = model.receipt;
    if (!receipt || announced.current === receipt) return;
    announced.current = receipt;
    // 되돌리기로 닫히는 알림이 다음 문서의 반영 알림까지 지우지 않게 매번 새 ID를 받습니다.
    const id = CLEANUP_NOTICE + receipt.event_id;
    for (const notice of toast.getToasts()) {
      if (
        typeof notice.id === 'string' &&
        notice.id.startsWith(CLEANUP_NOTICE) &&
        notice.id !== id
      )
        toast.dismiss(notice.id);
    }
    const warning =
      receipt.cleanup_failures.length > 0
        ? `저장은 완료됐지만 임시 파일 정리 ${receipt.cleanup_failures.length}건을 확인해야 합니다. 다시 반영하지 마세요.`
        : undefined;
    if (receipt.event.action === 'cleanup_undo') {
      toast.success('정리를 되돌렸습니다', {
        id,
        description: warning,
      });
      return;
    }
    toast.success(`관계 ${receipt.event.items.length}개를 정리했습니다`, {
      id,
      description:
        warning ??
        `${documentDisplayName(receipt.document)} · 원문과 판단 기록은 그대로 남습니다.`,
      action: canWrite
        ? {
            label: '되돌리기',
            onClick: (): void => {
              void model.undoReceipt(receipt, UNDO_REASON);
            },
          }
        : undefined,
    });
  }, [model, canWrite]);

  // ‘그대로인 관계’: 현재 관계 중 이번 정리 대상이 아닌 것입니다.
  const cleaning = new Set(
    items.map((item: CleanupItem): string => item.claim_id),
  );
  const entities = knowledge?.effectiveGraph.entities ?? [];
  const kept = (knowledge?.currentClaims ?? knowledge?.claims ?? []).filter(
    (claim: KnowledgeClaim): boolean =>
      claim.collection === 'relations' && !cleaning.has(claim.claim_id),
  );

  const notices: ReactNode[] = [];
  if (!canWrite)
    notices.push(<PermissionNotice key="permission" what="관계 판단 · 정리" />);
  if (model.error)
    notices.push(
      <Alert key="error" variant="destructive">
        <AlertTitle>
          {model.pending
            ? '저장 결과 확인 필요'
            : model.error.status === 409
              ? '자료가 변경되었습니다'
              : '처리하지 못했습니다'}
        </AlertTitle>
        <AlertDescription>
          {model.error.message}
          {model.error.cleanupWarningCount
            ? ` 임시 파일 정리 경고 ${model.error.cleanupWarningCount}건.`
            : ''}
        </AlertDescription>
        {!model.pending && (
          <AlertActions>
            <KitButton
              variant="outline"
              size="sm"
              type="button"
              disabled={blocked}
              onClick={(): void => {
                void model.previewPage();
              }}
            >
              다시 확인
            </KitButton>
          </AlertActions>
        )}
      </Alert>,
    );
  if (model.pending)
    notices.push(
      <Alert key="pending" variant="warning" role="status">
        <AlertDescription>
          {model.phase === 'apply' || model.phase === 'undo'
            ? '반영 중입니다. 다른 화면으로 이동해도 저장이 취소되지는 않습니다.'
            : '결과를 확인할 때까지 다시 반영하지 않습니다.'}
        </AlertDescription>
        <AlertActions>
          <KitButton
            variant="outline"
            size="sm"
            type="button"
            disabled={model.busy}
            onClick={(): void => {
              void model.checkReceipt();
            }}
          >
            저장 결과 확인
          </KitButton>
        </AlertActions>
      </Alert>,
    );
  if (incompletePreview && preview)
    notices.push(
      <Alert key="partial" variant="info" role="status">
        <AlertDescription>
          일부 결과입니다. 현재 {items.length}개 / 전체 {preview.total_items}개
          {preview.requires_refresh
            ? ' · 자료가 바뀌어 다시 확인해야 합니다.'
            : ''}
          {preview.skipped.length > 0
            ? ` · 읽지 못한 항목 ${preview.skipped.length}개`
            : ''}
        </AlertDescription>
        {preview.requires_refresh && (
          <AlertActions>
            <KitButton
              variant="outline"
              size="sm"
              type="button"
              disabled={blocked}
              onClick={(): void => {
                void model.previewPage();
              }}
            >
              다시 확인
            </KitButton>
          </AlertActions>
        )}
      </Alert>,
    );

  return (
    <WorkspacePage
      hidden={!open}
      onBack={onClose}
      title="관계 정리"
      backLabel={
        model.document ? documentDisplayName(model.document) : undefined
      }
      actions={
        canWrite ? (
          <KitButton
            type="button"
            disabled={
              blocked || items.length === 0 || !!preview?.requires_refresh
            }
            onClick={(): void => {
              void model.apply(
                APPLY_REASON,
                items
                  .slice(0, APPLY_LIMIT)
                  .map((item: CleanupItem): string => item.item_id),
              );
            }}
          >
            반영
          </KitButton>
        ) : undefined
      }
      notices={notices.length > 0 ? notices : undefined}
      className={styles.page}
    >
      <div ref={focusAnchor} className="mx-auto grid max-w-page gap-4">
        {/* 문서 하나의 지도에서 열면 대상이 정해져 있어 고르기 칸을 두지 않습니다(시안 OD-08). */}
        {documents.length > 1 && (
          <label className={styles.scope}>
            대상 문서
            <select
              aria-label="정리할 문서"
              value={model.document}
              disabled={blocked}
              onChange={(event: ChangeEvent<HTMLSelectElement>): void => {
                onDocumentChange(event.target.value);
              }}
            >
              {documents.map((item: DocumentKnowledge): JSX.Element => (
                <option key={item.document} value={item.document}>
                  {item.document}
                </option>
              ))}
            </select>
          </label>
        )}
        {incomplete && (
          <p className="text-sm text-muted-foreground">
            현재 불러온 문서만 고를 수 있습니다. 다른 문서는 이전 목록에서 다음
            문서 범위를 읽어 주세요.
          </p>
        )}
        {preview && (
          <>
            <p className="text-sm text-muted-foreground">
              {items.length > 0
                ? `지우기 ${preview.total_items} — 판단할 것 없음`
                : '정리할 것 없음'}
            </p>
            {items.length > 0 && (
              <section className="grid gap-2">
                <h2 className="text-sm font-medium text-muted-foreground">
                  판단할 것 0 · 바로 반영할 수 있습니다
                </h2>
                {items.map((item: CleanupItem): JSX.Element => (
                  <OntologyCleanupItem key={item.item_id} item={item} />
                ))}
                {items.length > APPLY_LIMIT && (
                  <p className="text-sm text-muted-foreground">
                    한 번에 {APPLY_LIMIT}개까지 반영합니다. 나머지는 반영 뒤
                    다시 보입니다.
                  </p>
                )}
              </section>
            )}
            {preview.next_cursor && (
              <KitButton
                variant="outline"
                size="sm"
                type="button"
                className="w-fit"
                disabled={blocked}
                onClick={(): void => {
                  void model.previewPage(true);
                }}
              >
                다음 정리 대상 읽기
              </KitButton>
            )}
            <Collapsible>
              <CollapsibleTrigger asChild>
                <KitButton
                  variant="ghost"
                  size="sm"
                  className="group -ml-3 w-fit"
                >
                  <ChevronRight className="transition-transform group-data-[state=open]:rotate-90" />
                  그대로인 관계 {kept.length}
                </KitButton>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="grid gap-1 pl-6 text-sm">
                  {kept.map((claim: KnowledgeClaim): JSX.Element => (
                    <li key={claim.claim_id}>
                      {relationTitle(claim.value, entities)}
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </div>
    </WorkspacePage>
  );
}
