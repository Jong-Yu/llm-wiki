import {
  CircleDashedIcon,
  FileSearchIcon,
  FileWarningIcon,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { TodoKind } from '../model/reviewQueue.types';

type TodoKindLook = {
  label: string;
  icon: LucideIcon;
  /** 목록 줄 앞 둥근 아이콘의 색입니다(시안 K). */
  rowTone: string;
  /** 종류 거르기 단추의 아이콘 색입니다. */
  toggleTone: string;
  badge: 'info' | 'warning' | 'neutral';
};

/** 할 일 종류의 이름·아이콘·색입니다. 적힌 순서대로 거르기 단추에 보입니다. */
export const todoKindLooks: Record<TodoKind, TodoKindLook> = {
  relation: {
    label: '관계 판단',
    icon: CircleDashedIcon,
    rowTone: 'bg-info-soft text-info',
    toggleTone: 'text-info',
    badge: 'info',
  },
  content: {
    label: '내용 확인',
    icon: FileWarningIcon,
    rowTone: 'bg-warning-soft text-warning',
    toggleTone: 'text-warning',
    badge: 'warning',
  },
  extract: {
    label: '추출 상태',
    icon: FileSearchIcon,
    rowTone: 'bg-muted text-muted-foreground',
    toggleTone: '',
    badge: 'neutral',
  },
};
