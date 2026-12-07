import type { JSX, ReactNode } from 'react';
import { FolderIcon, RefreshCwIcon, LoaderCircleIcon } from 'lucide-react';
import { ADMIN_PERMISSIONS } from '@contracts/admin.contract';
import {
  Avatar,
  AvatarFallback,
  Badge,
  Button,
  Hint,
} from '@renderer/shared/ui/kit';
import { permissionLabel } from '../model/permissions';

type PermissionBadgesProps = { permissions: readonly string[] };

/** 권한 목록을 작은 표시로 보입니다. */
export function PermissionBadges({
  permissions,
}: PermissionBadgesProps): JSX.Element {
  // 아홉 가지를 모두 가졌으면 한 표시로 줄여 행이 길어지지 않게 합니다.
  if (
    ADMIN_PERMISSIONS.every((item: string): boolean =>
      permissions.includes(item),
    )
  )
    return <Badge variant="soft">모든 권한</Badge>;
  if (permissions.length === 1 && permissions[0] === 'read')
    return <Badge variant="neutral">읽기만</Badge>;
  return (
    <span className="flex flex-wrap gap-1">
      {permissions.map((permission: string): JSX.Element => (
        <Badge
          key={permission}
          variant={permission === 'read' ? 'neutral' : 'soft'}
        >
          {permissionLabel(permission)}
        </Badge>
      ))}
    </span>
  );
}

type PersonMarkProps = { name: string };

/** 사람 행 앞의 머리글자 동그라미입니다(설정의 계정 표시와 같은 모양). */
export function PersonMark({ name }: PersonMarkProps): JSX.Element {
  return (
    <Avatar aria-hidden="true">
      <AvatarFallback>{name.trim().slice(0, 1) || '?'}</AvatarFallback>
    </Avatar>
  );
}

/** 공간 행 앞의 아이콘 칸입니다(문서 목록의 아이콘 칸과 같은 모양). */
export function WorkspaceMark(): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground"
    >
      <FolderIcon className="size-4" />
    </span>
  );
}

type RowTitleProps = {
  media: ReactNode;
  title: string;
  subtitle?: ReactNode;
  /** 있으면 이름을 눌러 상세로 갑니다. */
  onOpen?: () => void;
  extra?: ReactNode;
};

/** 목록 행의 첫 칸: 아이콘·이름·한 줄 설명입니다. 문서 목록 행과 같은 배치입니다. */
export function RowTitle({
  media,
  title,
  subtitle,
  onOpen,
  extra,
}: RowTitleProps): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      {media}
      <div className="grid min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          {onOpen ? (
            <button
              type="button"
              data-slot="row-title"
              className="focus-ring truncate rounded-sm text-left font-medium hover:underline"
              onClick={onOpen}
            >
              {title}
            </button>
          ) : (
            <span className="truncate font-medium">{title}</span>
          )}
          {extra}
        </span>
        {subtitle ? (
          <span className="truncate text-sm text-muted-foreground">
            {subtitle}
          </span>
        ) : null}
      </div>
    </div>
  );
}

type RefreshButtonProps = { loading: boolean; onClick: () => void };

/** 문서 목록과 같은 새로고침 아이콘 단추입니다. */
export function RefreshButton({
  loading,
  onClick,
}: RefreshButtonProps): JSX.Element {
  return (
    <Hint label={loading ? '새로 불러오는 중' : '새로고침'}>
      <Button
        variant="outline"
        size="icon"
        aria-label="새로고침"
        disabled={loading}
        onClick={onClick}
      >
        {loading ? (
          <LoaderCircleIcon className="animate-spin" />
        ) : (
          <RefreshCwIcon />
        )}
      </Button>
    </Hint>
  );
}
