import type { MapEdge } from './ontologyMap.types';
import type { LucideIcon } from 'lucide-react';
import { Sparkles, Check, CircleHelp } from 'lucide-react';
import type { MapRectangle } from './buildOntologyLayout';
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

/** 표시 위치만 CSS로 전달하고 관계·원문 데이터는 변경하지 않습니다. */
export function rectangleStyle(rectangle: MapRectangle): CSSProperties {
  return {
    left: rectangle.x,
    top: rectangle.y,
    width: rectangle.width,
    height: rectangle.height,
  };
}
