import type { JSX } from 'react';
import { useRelationTodo } from '@renderer/features/browse-review-queue';
import { OntologyExplorationWorkspace } from '@renderer/features/explore-ontology-map';

/** 현재 앱 연결 범위의 개념 탐색 화면을 신규 라우트에 제공합니다. */
export function OntologyMapPage(): JSX.Element {
  // 판단 끝 화면(시안 OD-07)의 ‘할 일 전체 (N)’과 다음 문서는 할 일 목록에서 읽습니다.
  return <OntologyExplorationWorkspace useRelationTodo={useRelationTodo} />;
}
