import type { JSX, SubmitEvent, ChangeEvent } from 'react';
import { useNavigate, Link } from 'react-router';
import { useState } from 'react';
import {
  InputGroup,
  EmptyState as KitEmptyState,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import { SearchIcon } from 'lucide-react';
import { EmptyState } from '@renderer/shared/ui/PageNotice';
import styles from './OntologyMapWorkspace.module.scss';
import type { OntologyMapModel } from '../model/useOntologyMap';

type OntologyMapEmptyProps = {
  model: OntologyMapModel;
  scopeDocument: string | null;
  incomplete: boolean;
};

/** 개념이 없는 지도에서 다음에 할 일을 안내합니다. 문서 하나의 지도는 그 문서의 관계 추출로 바로 보냅니다(시안 OD-09). */
export function OntologyMapEmpty({
  model,
  scopeDocument,
  incomplete,
}: OntologyMapEmptyProps): JSX.Element {
  const navigate = useNavigate();
  const [emptySearch, setEmptySearch] = useState('');
  return (
    <>
      {scopeDocument && !incomplete ? (
        <div className="grid min-h-0 flex-1 content-start gap-4 overflow-auto rounded-xl bg-background p-6">
          <form
            role="search"
            className="w-full max-w-sm"
            onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
              event.preventDefault();
              const asked = emptySearch.trim();
              if (asked)
                void navigate(`/ontology?q=${encodeURIComponent(asked)}`);
            }}
          >
            <InputGroup
              icon={SearchIcon}
              aria-label="개념이나 문서 찾기"
              placeholder="개념이나 문서 이름으로 찾기"
              value={emptySearch}
              onChange={(event: ChangeEvent<HTMLInputElement>): void =>
                setEmptySearch(event.target.value)
              }
            />
          </form>
          <KitEmptyState
            title="이 문서는 아직 관계를 추출하지 않았습니다"
            description="관계를 추출하면 지도와 판단할 관계가 생깁니다."
          >
            <KitButton asChild>
              <Link to={`/document?path=${encodeURIComponent(scopeDocument)}`}>
                관계 추출
              </Link>
            </KitButton>
          </KitEmptyState>
        </div>
      ) : (
        <EmptyState
          framed
          icon="network"
          title={
            incomplete
              ? '현재 불러온 문서에 개념이 없습니다'
              : '아직 추출된 개념이 없습니다'
          }
          description={
            incomplete
              ? '문서를 더 불러오거나 조회 상태를 확인해 주세요.'
              : '문서를 등록하고 관계를 추출해 주세요.'
          }
          action={
            <div className={styles.actions}>
              <Link to="/documents">문서에서 추출 확인</Link>
              <Link to="/register">문서 추가</Link>
              {model.snapshot?.nextCursor && (
                <KitButton
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={model.loadMore}
                >
                  다음 문서 범위 읽기
                </KitButton>
              )}
            </div>
          }
        />
      )}
    </>
  );
}
