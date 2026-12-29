import type { ReactNode, JSX } from 'react';
import type {
  OntologyDepth,
  OntologyLayout,
  LayoutNode,
} from '../model/buildOntologyLayout';
import type { Direction } from '../model/ontologyMapStyle';
import { Button, ToggleGroup, ToggleGroupItem } from '@renderer/shared/ui/kit';
import { Minus, Plus, X } from 'lucide-react';

/** 검색 중심 탐색: 여러 시작점을 같은 지도에 두고 필요할 때 범위를 넓힙니다. */
export type ExplorationView = {
  seeds: string[];
  onExpand: () => void;
  loading: boolean;
  canExpand: boolean;
  incomplete: boolean;
  /** 끝 ×: 중심을 풀고 처음 찾기 화면으로 돌아갑니다(시안 OE-02 ‘중심 풀기’). */
  onClear: () => void;
};
/**
 * 문서 지도(시안 OD-01 · 02): overview면 중심 없이 문서 개념을 모두 펼치고 중심 막대를 숨기며,
 * 중심이 있으면 막대의 ×(onLeaveFocus)로 전체 보기로 돌아갑니다.
 */
export type DocumentMapView = { overview: boolean; onLeaveFocus: () => void };

type OntologyMapToolbarProps = {
  coveredRight: number;
  heading: ReactNode;
  depth: OntologyDepth;
  changeDepth: (next: OntologyDepth) => void;
  exploration: ExplorationView | undefined;
  direction: Direction;
  changeDirection: (next: Direction) => void;
  layout: OntologyLayout;
  hiddenCount: number;
  documentMap: DocumentMapView | undefined;
};

/** 지도 왼쪽 위에서 중심 개념과 펼친 단계·방향을 바꿉니다. */
export function OntologyMapToolbar({
  coveredRight,
  heading,
  depth,
  changeDepth,
  exploration,
  direction,
  changeDirection,
  layout,
  hiddenCount,
  documentMap,
}: OntologyMapToolbarProps): JSX.Element {
  return (
    <div
      className="absolute left-4 top-4 flex flex-wrap items-start gap-2"
      style={{
        right: 16 + coveredRight,
        display: documentMap?.overview ? 'none' : undefined,
      }}
    >
      <div
        className="flex max-w-full flex-wrap items-center gap-2 rounded-lg border bg-popover p-1.5 pl-3 text-sm shadow-md"
        aria-label="지도 중심"
        role="group"
      >
        {/* 사용자 결정(12-17): ‘중심’ 글자 없이 이름만 둡니다(묶음 이름 ‘지도 중심’은 읽기 도구용으로 남김). */}
        <span className="flex min-w-0 items-center">{heading}</span>
        {/* 사용자 요청(12-17): 높이를 옆의 진입 · 진출 · 모두 전환(p-0.5 · 단추 24px)과 같게 둡니다. */}
        <span
          className="flex items-center rounded-md border p-0.5"
          role="group"
          aria-label="보이는 범위"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 rounded-sm"
            aria-label="한 단계 줄이기"
            disabled={depth <= 1}
            onClick={(): void => changeDepth(1)}
          >
            <Minus />
          </Button>
          <span className="w-14 text-center tabular-nums" aria-live="polite">
            {depth}단계
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 rounded-sm"
            aria-label="한 단계 넓히기"
            disabled={depth >= 2 || !!exploration?.loading}
            onClick={(): void => changeDepth(2)}
          >
            <Plus />
          </Button>
        </span>
        <ToggleGroup
          type="single"
          variant="segmented"
          className="[&>*]:text-xs"
          aria-label="관계 방향"
          value={direction}
          onValueChange={(value: string): void => {
            if (value === 'in' || value === 'out' || value === 'all')
              changeDirection(value);
          }}
        >
          <ToggleGroupItem value="in">진입</ToggleGroupItem>
          <ToggleGroupItem value="out">진출</ToggleGroupItem>
          <ToggleGroupItem value="all">모두</ToggleGroupItem>
        </ToggleGroup>
        {depth === 2 && exploration?.loading ? (
          <span className="text-xs text-muted-foreground" role="status">
            연결 불러오는 중…
          </span>
        ) : depth === 2 && exploration?.incomplete ? (
          <span className="text-xs text-muted-foreground" role="status">
            2단계 일부만 표시
          </span>
        ) : depth === 2 &&
          layout.nodes.some((node: LayoutNode): boolean => !!node.far) ? (
          <span className="text-xs text-muted-foreground">2단계는 흐리게</span>
        ) : (
          hiddenCount > 0 && (
            <span className="text-xs text-muted-foreground">
              나머지 {hiddenCount}개 숨김
            </span>
          )
        )}
        {exploration && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="중심 풀기"
            title="중심 풀기"
            onClick={exploration.onClear}
          >
            <X />
          </Button>
        )}
        {documentMap && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="중심 풀고 문서 전체 보기"
            title="문서 전체 보기"
            onClick={documentMap.onLeaveFocus}
          >
            <X />
          </Button>
        )}
      </div>
    </div>
  );
}
