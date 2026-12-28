import type { JSX } from 'react';
import { useNavigate, Link } from 'react-router';
import { HeaderActions } from '@renderer/shared/lib/headerActions';
import {
  ToggleGroup,
  ToggleGroupItem,
  Button as KitButton,
} from '@renderer/shared/ui/kit';
import { Icon } from '@renderer/shared/ui/Icon';
import type { MapConcept } from '../model/ontologyMap.types';
import { documentDisplayName } from '@renderer/domains/documents';
import styles from './OntologyMapWorkspace.module.scss';
import type { OntologyMapModel } from '../model/useOntologyMap';

type OntologyMapActionsProps = {
  scopeDocument: string | null;
  model: OntologyMapModel;
  navigateTo: (
    values: Record<string, string | null>,
    replace?: boolean,
  ) => void;
  relationDefaultDocument: string | null;
};

/** 앱 머리줄 오른쪽의 보기 바꾸기와 새 관계 단추입니다. 정리·문서별 검토는 직접 주소로만 열립니다. */
export function OntologyMapActions({
  scopeDocument,
  model,
  navigateTo,
  relationDefaultDocument,
}: OntologyMapActionsProps): JSX.Element {
  const navigate = useNavigate();
  return (
    <HeaderActions>
      {/* 시안 OD-01: 문서 지도 머리의 ‘지도 | 구조’. 구조는 온톨로지 전체 구조 화면입니다. */}
      {scopeDocument && (
        <ToggleGroup
          type="single"
          variant="segmented"
          className="text-sm"
          aria-label="보기 바꾸기"
          value="map"
          onValueChange={(value: string): void => {
            if (value === 'structure')
              void navigate('/ontology?view=structure');
          }}
        >
          <ToggleGroupItem value="map">지도</ToggleGroupItem>
          <ToggleGroupItem value="structure">구조</ToggleGroupItem>
        </ToggleGroup>
      )}
      <KitButton
        variant="outline"
        disabled={model.loading || !model.snapshot}
        onClick={(): void => {
          navigateTo({
            view: 'relation-new',
            document: scopeDocument || relationDefaultDocument,
            claim: null,
            concept: null,
            mode: null,
            saved: null,
          });
        }}
      >
        <Icon name="plus" />
        새 관계
      </KitButton>
    </HeaderActions>
  );
}

type OntologyMapHeaderProps = {
  indexOpen: boolean;
  focus: MapConcept | undefined;
  setIndexOpen: (value: boolean) => void;
  scopeDocument: string | null;
  fromMap: boolean;
};

/** 지도 위에서 문서 범위를 밝히고 접힌 개념 목록을 여닫습니다. */
export function OntologyMapHeader({
  indexOpen,
  focus,
  setIndexOpen,
  scopeDocument,
  fromMap,
}: OntologyMapHeaderProps): JSX.Element {
  return (
    <div className={styles.header}>
      <div>
        <KitButton
          variant="ghost"
          size="icon-sm"
          type="button"
          // 개념 목록 열기 버튼은 목록이 접히는 1200px 미만에서만 보입니다.
          className="hidden @max-[1200px]/ontology:inline-flex"
          aria-expanded={indexOpen}
          disabled={!focus}
          aria-label={indexOpen ? '개념 목록 닫기' : '개념 목록 열기'}
          title={indexOpen ? '개념 목록 닫기' : '개념 목록 열기'}
          onClick={(): void => setIndexOpen(!indexOpen)}
        >
          <Icon name="panel-left" />
        </KitButton>
        {scopeDocument && (
          <span className={styles.scopeChip}>
            <Icon name="file-text" size={14} />
            문서별 지도 · {documentDisplayName(scopeDocument)}
          </span>
        )}
        {scopeDocument && (
          <Link to="/ontology">
            {fromMap ? '여러 문서 지도로 돌아가기' : '여러 문서 지도'}
          </Link>
        )}
      </div>
    </div>
  );
}
