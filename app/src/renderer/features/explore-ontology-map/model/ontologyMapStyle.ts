import type { MapEdge } from './ontologyMap.types';
import type { LucideIcon } from 'lucide-react';
import {
  Box,
  Building2,
  Check,
  CircleHelp,
  Cpu,
  FileText,
  FlaskConical,
  Lightbulb,
  MapPin,
  Shapes,
  Sparkles,
  User,
  Workflow,
} from 'lucide-react';
import type { MapRectangle } from './buildOntologyLayout';
import { ontologyTypes } from './ontologyLabels';
import type { CSSProperties } from 'react';

export type Direction = 'in' | 'out' | 'all';

export type Origin = MapEdge['origin'];

export const origins: Origin[] = ['machine', 'expert', 'candidate'];

export const originLabels: Record<Origin, string> = {
  machine: 'AI 추출',
  expert: '전문가 판단',
  candidate: '후보',
};

export const originIcons: Record<Origin, LucideIcon> = {
  machine: Sparkles,
  expert: Check,
  candidate: CircleHelp,
};

export const originStroke: Record<Origin, string> = {
  machine: 'var(--wiki-color-ui-info)',
  expert: 'var(--wiki-color-ui-expert)',
  candidate: 'var(--wiki-color-ui-candidate)',
};

export const originChip: Record<Origin, string> = {
  machine: 'border-info/40 bg-info-soft text-info',
  expert: 'border-expert/50 bg-expert-soft text-expert',
  candidate: 'border-candidate/50 bg-candidate-soft text-candidate',
};

/** 고정 9가지 유형은 정해진 색을, 그 밖의 이름은 이름에서 만든 색을 씁니다. 같은 종류끼리 같은 색 타일을 갖게 합니다. */
export function typeColor(type: string): string {
  const known = ontologyTypes.find(
    (item: { value: string }): boolean => item.value === type,
  );
  // 카드 제목의 작은 글자도 세 테마에서 읽히도록 유형 색에 현재 테마의 본문색을 섞습니다.
  const tint = known?.color ?? fallbackTypeHue(type);
  return `color-mix(in srgb, ${tint} 52%, var(--wiki-color-ui-foreground))`;
}

/** 종류가 추가되어도 이름에 따라 일정한 색을 냅니다. */
function fallbackTypeHue(type: string): string {
  let hash = 0;
  for (const char of type) hash = (hash * 31 + char.charCodeAt(0)) % 360;
  return `hsl(${hash} 55% 42%)`;
}

const typeIcons: Record<string, LucideIcon> = {
  person: User,
  organization: Building2,
  system: Cpu,
  physical_object: Box,
  substance: FlaskConical,
  place: MapPin,
  process: Workflow,
  concept: Lightbulb,
  document: FileText,
};

/** 유형은 색만으로 구분하지 않도록 아이콘과 글자를 함께 씁니다(시안 OE). */
export function typeIcon(type: string): LucideIcon {
  return typeIcons[type] ?? Shapes;
}

/** 표시 위치만 CSS로 전달하고 관계·원문 데이터는 변경하지 않습니다. */
export function rectangleStyle(rectangle: MapRectangle): CSSProperties {
  return {
    left: rectangle.x,
    top: rectangle.y,
    width: rectangle.width,
    height: rectangle.height,
  };
}
