import type { JSX } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ArrowRight,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  ClipboardCheck,
  Clock,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Files,
  FolderOpen,
  Globe,
  History,
  Info,
  Link,
  LoaderCircle,
  Maximize2,
  Ellipsis,
  Menu,
  Network,
  PanelLeft,
  Pause,
  Pencil,
  Plus,
  RefreshCw,
  Save,
  Search,
  Square,
  Trash2,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';

const icons = {
  'arrow-left': ArrowLeft,
  'arrow-up': ArrowUp,
  'arrow-right': ArrowRight,
  bot: Bot,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-left': ChevronLeft,
  'chevron-right': ChevronRight,
  'circle-alert': CircleAlert,
  'circle-check': CircleCheck,
  'circle-help': CircleHelp,
  'clipboard-check': ClipboardCheck,
  clock: Clock,
  copy: Copy,
  download: Download,
  'external-link': ExternalLink,
  'file-text': FileText,
  files: Files,
  'folder-open': FolderOpen,
  globe: Globe,
  history: History,
  info: Info,
  link: Link,
  'loader-circle': LoaderCircle,
  'maximize-2': Maximize2,
  menu: Menu,
  ellipsis: Ellipsis,
  network: Network,
  'panel-left': PanelLeft,
  pause: Pause,
  pencil: Pencil,
  plus: Plus,
  'refresh-cw': RefreshCw,
  save: Save,
  search: Search,
  square: Square,
  'trash-2': Trash2,
  'triangle-alert': TriangleAlert,
  upload: Upload,
  x: X,
};
export type IconName = keyof typeof icons;
type IconProps = { name: IconName; size?: number; className?: string };

/** 표준 Lucide 아이콘의 크기와 선 두께를 맞춥니다. 접근성 이름은 부모 컨트롤이 소유합니다. */
export function Icon({ name, size = 16, className }: IconProps): JSX.Element {
  const Glyph = icons[name];
  return (
    <Glyph
      aria-hidden="true"
      focusable="false"
      size={size}
      strokeWidth={1.75}
      className={className}
    />
  );
}
