import { useLayoutEffect, useRef, useState } from 'react';
import type { ChangeEvent, SubmitEvent, JSX } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useLocation, useNavigate } from 'react-router';
import { RefreshCwIcon, TriangleAlertIcon } from 'lucide-react';
import {
  ADMIN_PERMISSIONS,
  adminDisplayNameSchema,
  adminWorkspaceIdSchema,
} from '@contracts/admin.contract';
import type {
  AdminChange,
  AdminOverview,
  AdminPermission,
} from '@contracts/admin.contract';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import {
  Alert,
  AlertActions,
  AlertDescription,
  AlertTitle,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Field,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@renderer/shared/ui/kit';
import {
  createWorkspace,
  removeMembership,
  renameWorkspace,
  setMembership,
} from '../api/admin.api';
import type { AdminError } from '../api/admin.api';
import { adminWorkspacePath } from '../model/adminPaths';
import { useAdminChange } from '../model/useAdminOverview';
import {
  PERMISSION_GROUPS,
  PERMISSION_LABELS,
  knownPermissions,
  permissionLabel,
} from '../model/permissions';

type User = AdminOverview['users'][number];
type Workspace = AdminOverview['tenants'][number];

type ChangeErrorProps = {
  error: AdminError | null;
  onAcknowledgeHistory?: () => void;
  onReload: () => void;
};

/** 저장 실패를 보입니다. 다른 관리자가 먼저 바꿨으면 입력을 남긴 채 새로 읽기를 권합니다. */
export function ChangeError({
  error,
  onAcknowledgeHistory,
  onReload,
}: ChangeErrorProps): JSX.Element | null {
  if (onAcknowledgeHistory)
    return (
      <Alert variant="warning" role="status">
        <TriangleAlertIcon />
        <AlertTitle>저장했지만 변경 기록은 남기지 못했습니다</AlertTitle>
        <AlertDescription>
          바뀐 내용은 이미 적용되었습니다. 같은 저장을 다시 하지 않아도 됩니다.
        </AlertDescription>
        <AlertActions>
          <Button size="sm" variant="outline" onClick={onAcknowledgeHistory}>
            기록 누락 확인
          </Button>
        </AlertActions>
      </Alert>
    );
  if (!error) return null;
  const conflict = error.code === 'conflict';
  return (
    <Alert variant="destructive" role="alert">
      <TriangleAlertIcon />
      <AlertTitle>
        {conflict ? '다른 관리자가 먼저 바꿨습니다' : '저장하지 못했습니다'}
      </AlertTitle>
      <AlertDescription>
        {conflict
          ? '입력한 내용은 그대로 있습니다. 새로 불러와 지금 상태를 확인한 뒤 다시 저장해 주세요.'
          : error.message}
      </AlertDescription>
      {conflict ? (
        <AlertActions>
          <Button size="sm" variant="outline" onClick={onReload}>
            <RefreshCwIcon />
            새로 불러오기
          </Button>
        </AlertActions>
      ) : null}
    </Alert>
  );
}

const newWorkspaceSchema = z.object({
  displayName: adminDisplayNameSchema,
  workspaceId: adminWorkspaceIdSchema,
});
type NewWorkspaceFields = z.infer<typeof newWorkspaceSchema>;

type AdminDialogProps = {
  overview: AdminOverview;
  /** 창을 닫을 때(취소·저장 뒤) 돌아갈 주소입니다. */
  closeTo: string;
  onReload: (change?: AdminChange) => void;
};

type NewWorkspaceDialogProps = AdminDialogProps & {
  onBackgroundCreated: (workspace: string) => void;
};

/** 새 공간 만들기 창입니다. 빈 공간이 생기고 사람은 상세에서 따로 넣습니다. */
export function NewWorkspaceDialog({
  overview,
  closeTo,
  onReload,
  onBackgroundCreated,
}: NewWorkspaceDialogProps): JSX.Element {
  const navigate = useNavigate();
  return (
    <Dialog
      open
      onOpenChange={(open: boolean): void => {
        if (!open) void navigate(closeTo, { replace: true });
      }}
    >
      <DialogContent aria-describedby="admin-new-workspace-description">
        <DialogHeader>
          <DialogTitle>새 공간</DialogTitle>
          <DialogDescription id="admin-new-workspace-description">
            빈 공간을 만듭니다. 사람은 만든 뒤 공간 상세에서 넣습니다.
          </DialogDescription>
        </DialogHeader>
        <NewWorkspaceForm
          overview={overview}
          closeTo={closeTo}
          onReload={onReload}
          onBackgroundCreated={onBackgroundCreated}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 새 공간 창의 입력칸입니다. 창이 닫히면 함께 사라져 다음에 빈칸으로 열립니다. */
function NewWorkspaceForm({
  overview,
  closeTo,
  onReload,
  onBackgroundCreated,
}: NewWorkspaceDialogProps): JSX.Element {
  const navigate = useNavigate();
  const { key } = useLocation();
  const active = useWorkspaceActivity();
  const currentRoute = useRef<string | null>(null);
  // 주소가 같아도 다시 연 창은 다른 작업입니다. 닫거나 숨긴 창은 완료 후 이동하지 않습니다.
  useLayoutEffect((): (() => void) => {
    currentRoute.current = active ? key : null;
    return (): void => {
      currentRoute.current = null;
    };
  }, [active, key]);
  const change = useAdminChange(onReload);
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<NewWorkspaceFields>({
    resolver: zodResolver(newWorkspaceSchema),
    defaultValues: { displayName: '', workspaceId: '' },
  });
  const submit = async (fields: NewWorkspaceFields): Promise<void> => {
    const saved = await change.run((): ReturnType<typeof createWorkspace> =>
      createWorkspace(
        overview.revision,
        fields.workspaceId,
        fields.displayName.trim(),
      ),
    );
    if (!saved) return;
    if (currentRoute.current !== key) {
      onBackgroundCreated(`${fields.displayName}(${fields.workspaceId})`);
      return;
    }
    void navigate(adminWorkspacePath(fields.workspaceId));
  };
  return (
    <form
      className="grid gap-4"
      aria-label="새 공간"
      onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
        void handleSubmit(submit)(event);
      }}
    >
      <Field
        label="공간 이름"
        htmlFor="admin-workspace-name"
        error={
          errors.displayName ? '이름을 160자 안으로 적어 주세요.' : undefined
        }
      >
        <Input
          id="admin-workspace-name"
          autoComplete="off"
          aria-invalid={errors.displayName ? true : undefined}
          {...register('displayName')}
          disabled={change.pending}
        />
      </Field>
      <Field
        label="공간 ID"
        htmlFor="admin-workspace-id"
        description="영문 소문자로 시작하고 소문자·숫자·-·_만 씁니다. 자료 폴더 이름이 되며 나중에 바꿀 수 없습니다."
        error={
          errors.workspaceId
            ? '영문 소문자로 시작하는 64자 안의 ID를 적어 주세요.'
            : undefined
        }
      >
        <Input
          id="admin-workspace-id"
          autoComplete="off"
          spellCheck={false}
          aria-invalid={errors.workspaceId ? true : undefined}
          {...register('workspaceId')}
          disabled={change.pending}
        />
      </Field>
      <ChangeError error={change.error} onReload={onReload} />
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={(): void => {
            void navigate(closeTo, { replace: true });
          }}
        >
          취소
        </Button>
        <Button type="submit" disabled={change.pending}>
          {change.pending ? '만드는 중…' : '공간 만들기'}
        </Button>
      </DialogFooter>
    </form>
  );
}

type RenameWorkspaceDialogProps = AdminDialogProps & { workspace: Workspace };

/** 공간 이름 바꾸기 창입니다. ID와 자료 폴더는 그대로입니다. */
export function RenameWorkspaceDialog({
  overview,
  workspace,
  closeTo,
  onReload,
}: RenameWorkspaceDialogProps): JSX.Element {
  const navigate = useNavigate();
  return (
    <Dialog
      open
      onOpenChange={(open: boolean): void => {
        if (!open) void navigate(closeTo, { replace: true });
      }}
    >
      <DialogContent aria-describedby="admin-rename-description">
        <DialogHeader>
          <DialogTitle>공간 이름 바꾸기</DialogTitle>
          <DialogDescription id="admin-rename-description">
            ID({workspace.id})와 자료 폴더는 그대로입니다.
          </DialogDescription>
        </DialogHeader>
        <RenameForm
          overview={overview}
          workspace={workspace}
          closeTo={closeTo}
          onReload={onReload}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 이름 바꾸기 창의 입력칸입니다. 지금 이름에서 시작합니다. */
function RenameForm({
  overview,
  workspace,
  closeTo,
  onReload,
}: RenameWorkspaceDialogProps): JSX.Element {
  const navigate = useNavigate();
  const [name, setName] = useState<string>(workspace.display_name);
  const [basis, setBasis] = useState({
    revision: overview.revision,
    name: workspace.display_name,
  });
  const change = useAdminChange(onReload);
  const stale = basis.revision !== overview.revision;
  const valid = adminDisplayNameSchema.safeParse(name).success;
  const canSave =
    valid && !stale && !change.pending && change.error?.code !== 'conflict';
  return (
    <form
      className="grid gap-4"
      aria-label="공간 이름 바꾸기"
      onSubmit={(event: SubmitEvent<HTMLFormElement>): void => {
        event.preventDefault();
        if (!canSave) return;
        void change
          .run((): ReturnType<typeof renameWorkspace> =>
            renameWorkspace(basis.revision, workspace.id, name.trim()),
          )
          .then((saved: boolean): void => {
            if (saved) void navigate(closeTo, { replace: true });
          });
      }}
    >
      <Field
        label="새 이름"
        htmlFor="admin-rename"
        error={valid ? undefined : '이름을 160자 안으로 적어 주세요.'}
      >
        <Input
          id="admin-rename"
          value={name}
          disabled={change.pending}
          autoComplete="off"
          aria-invalid={valid ? undefined : true}
          onChange={(event: ChangeEvent<HTMLInputElement>): void =>
            setName(event.target.value)
          }
        />
      </Field>
      {stale ? (
        <Alert variant="warning" role="alert">
          <TriangleAlertIcon />
          <AlertTitle>공간 이름을 다시 확인해 주세요</AlertTitle>
          <AlertDescription>
            <p>편집을 시작할 때 이름은 ‘{basis.name}’입니다.</p>
            <p>
              최신 이름은 ‘{workspace.display_name}’입니다. 위에 입력한 이름으로
              바꿀지 확인해 주세요.
            </p>
          </AlertDescription>
          <AlertActions>
            <Button
              size="sm"
              variant="outline"
              disabled={change.pending}
              onClick={(): void => {
                setBasis({
                  revision: overview.revision,
                  name: workspace.display_name,
                });
                change.clear();
              }}
            >
              최신 이름을 확인했습니다
            </Button>
          </AlertActions>
        </Alert>
      ) : (
        <ChangeError error={change.error} onReload={onReload} />
      )}
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          onClick={(): void => {
            void navigate(closeTo, { replace: true });
          }}
        >
          취소
        </Button>
        <Button type="submit" disabled={!canSave}>
          {change.pending ? '저장 중…' : '저장'}
        </Button>
      </DialogFooter>
    </form>
  );
}

type PermissionPickerProps = {
  value: readonly AdminPermission[];
  onChange: (next: AdminPermission[]) => void;
  disabled?: boolean;
};

/** 권한을 업무별로 고릅니다. 자료 읽기는 늘 켜져 있고 끌 수 없습니다. */
function PermissionPicker({
  value,
  onChange,
  disabled = false,
}: PermissionPickerProps): JSX.Element {
  const toggle = (permission: AdminPermission, on: boolean): void => {
    const next = new Set<AdminPermission>([...value, 'read']);
    if (on) next.add(permission);
    else next.delete(permission);
    onChange(
      ADMIN_PERMISSIONS.filter((item: AdminPermission): boolean =>
        next.has(item),
      ),
    );
  };
  return (
    <fieldset className="m-0 grid gap-2 border-0 p-0" disabled={disabled}>
      <legend className="mb-2 text-sm font-medium">권한</legend>
      <div className="grid divide-y divide-border rounded-lg border border-border">
        <div className="grid gap-2 px-4 py-3 sm:grid-cols-[88px_minmax(0,1fr)]">
          <p className="m-0 text-sm text-muted-foreground">기본</p>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked disabled aria-describedby="admin-read-note" />
            {PERMISSION_LABELS.read}
            <span
              id="admin-read-note"
              className="text-xs text-muted-foreground"
            >
              늘 함께 줍니다
            </span>
          </label>
        </div>
        {PERMISSION_GROUPS.map(
          (group: (typeof PERMISSION_GROUPS)[number]): JSX.Element => (
            <div
              key={group.title}
              className="grid gap-2 px-4 py-3 sm:grid-cols-[88px_minmax(0,1fr)]"
            >
              <p className="m-0 text-sm text-muted-foreground">{group.title}</p>
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {group.permissions.map(
                  (permission: AdminPermission): JSX.Element => (
                    <label
                      key={permission}
                      className="flex items-center gap-2 text-sm"
                    >
                      <Checkbox
                        checked={value.includes(permission)}
                        onCheckedChange={(
                          checked: boolean | 'indeterminate',
                        ): void => toggle(permission, checked === true)}
                      />
                      {PERMISSION_LABELS[permission]}
                    </label>
                  ),
                )}
              </div>
            </div>
          ),
        )}
      </div>
    </fieldset>
  );
}

type MembershipDialogProps = AdminDialogProps & {
  /** 고정된 대상입니다. 공간에서 왔으면 공간, 사람에게서 왔으면 사람이 정해져 있습니다. */
  fixedWorkspace: Workspace | null;
  fixedUser: User | null;
};

/** 소속 편집 창의 제목입니다. 이미 있는 소속이면 권한 바꾸기입니다. */
function membershipTitle(
  fixedWorkspace: Workspace | null,
  fixedUser: User | null,
): string {
  if (fixedWorkspace && fixedUser?.memberships[fixedWorkspace.id])
    return '권한 바꾸기';
  return fixedWorkspace ? '사람 넣기' : '공간에 넣기';
}

/** 한 사람의 한 공간 소속을 정하는 창입니다. */
export function MembershipDialog(props: MembershipDialogProps): JSX.Element {
  const navigate = useNavigate();
  const { fixedWorkspace, fixedUser, closeTo } = props;
  return (
    <Dialog
      open
      onOpenChange={(open: boolean): void => {
        if (!open) void navigate(closeTo, { replace: true });
      }}
    >
      <DialogContent
        className="max-w-xl"
        aria-describedby="admin-membership-description"
      >
        <DialogHeader>
          <DialogTitle>
            {membershipTitle(fixedWorkspace, fixedUser)}
          </DialogTitle>
          <DialogDescription id="admin-membership-description">
            {fixedWorkspace && fixedUser
              ? `‘${fixedWorkspace.display_name}’에서 ${fixedUser.display_name}님이 할 수 있는 일을 고릅니다.`
              : fixedWorkspace
                ? `‘${fixedWorkspace.display_name}’에 넣을 사람과 권한을 고릅니다.`
                : `${fixedUser?.display_name ?? ''}님을 넣을 공간과 권한을 고릅니다.`}
          </DialogDescription>
        </DialogHeader>
        <MembershipForm {...props} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * 소속 편집 창의 내용입니다. 새로 넣을 때는 읽기만 골라 둔 채 시작하고,
 * 이미 있는 소속이면 지금 권한에서 시작해 저장하거나 공간에서 뺍니다.
 */
function MembershipForm({
  overview,
  fixedWorkspace,
  fixedUser,
  closeTo,
  onReload,
}: MembershipDialogProps): JSX.Element {
  const navigate = useNavigate();
  const [workspaceId, setWorkspaceId] = useState<string>(
    fixedWorkspace?.id ?? '',
  );
  const [userId, setUserId] = useState<string>(fixedUser?.id ?? '');
  const user = overview.users.find((item: User): boolean => item.id === userId);
  const current = user?.memberships[workspaceId];
  const [draft, setDraft] = useState<{
    revision: string;
    original: string[] | null;
    permissions: AdminPermission[];
  } | null>(null);
  const stale = draft !== null && draft.revision !== overview.revision;
  const permissions =
    draft?.permissions ??
    knownPermissions(current?.permissions ?? overview.default_permissions);
  const [confirmRemove, setConfirmRemove] = useState<boolean>(false);
  const change = useAdminChange(onReload);
  const workspace = overview.tenants.find(
    (item: Workspace): boolean => item.id === workspaceId,
  );
  const ready = Boolean(user && workspace);
  const close = (): void => {
    void navigate(closeTo, { replace: true });
  };
  const save = (): void => {
    if (!user || !workspace || stale) return;
    void change
      .run((): ReturnType<typeof setMembership> =>
        setMembership(
          draft?.revision ?? overview.revision,
          user.id,
          workspace.id,
          permissions,
        ),
      )
      .then((saved: boolean): void => {
        if (saved) close();
      });
  };
  const remove = (): void => {
    if (!user || !workspace || stale) return;
    void change
      .run((): ReturnType<typeof removeMembership> =>
        removeMembership(overview.revision, user.id, workspace.id),
      )
      .then((saved: boolean): void => {
        if (saved) close();
      });
  };
  const choosingUser = fixedWorkspace !== null && fixedUser === null;
  const choosingWorkspace = fixedWorkspace === null;
  return (
    <div className="grid gap-4">
      {choosingUser || choosingWorkspace ? (
        <Field
          label={choosingUser ? '넣을 사람' : '넣을 공간'}
          htmlFor="admin-member-target"
          description={
            (choosingUser ? overview.users : overview.tenants).length === 0
              ? choosingUser
                ? '가입한 사람이 없습니다.'
                : '공간이 없습니다. 먼저 공간을 만들어 주세요.'
              : undefined
          }
        >
          <Select
            value={choosingUser ? userId : workspaceId}
            onValueChange={(next: string): void => {
              if (choosingUser) setUserId(next);
              else setWorkspaceId(next);
              setDraft(null);
              setConfirmRemove(false);
              change.clear();
            }}
          >
            <SelectTrigger
              id="admin-member-target"
              aria-label={choosingUser ? '넣을 사람' : '넣을 공간'}
            >
              <SelectValue placeholder="고르기" />
            </SelectTrigger>
            <SelectContent>
              {choosingUser
                ? overview.users.map((item: User): JSX.Element => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.display_name}
                      {fixedWorkspace && item.memberships[fixedWorkspace.id]
                        ? ' (이미 있음)'
                        : ''}
                    </SelectItem>
                  ))
                : overview.tenants.map((item: Workspace): JSX.Element => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.display_name}
                      {fixedUser?.memberships[item.id] ? ' (이미 있음)' : ''}
                    </SelectItem>
                  ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <p className="m-0 text-sm text-muted-foreground">
        {current
          ? '이미 이 공간에 있습니다. 지금 권한에서 시작합니다.'
          : '새로 넣는 사람은 읽기만 골라 둡니다. 필요한 권한만 더해 주세요.'}
      </p>
      <PermissionPicker
        value={permissions}
        onChange={(next: AdminPermission[]): void => {
          if (stale) return;
          setDraft({
            revision: overview.revision,
            original: current?.permissions ?? null,
            permissions: next,
          });
        }}
        disabled={!ready || change.pending || stale}
      />
      {stale ? (
        <Alert variant="warning" role="alert">
          <TriangleAlertIcon />
          <AlertTitle>권한을 다시 확인해 주세요</AlertTitle>
          <AlertDescription>
            <p>
              위 선택은 저장 전 초안입니다. 편집을 시작할 때의 권한은{' '}
              {draft.original?.map(permissionLabel).join(', ') ?? '소속 없음'}
              입니다.
            </p>
            <p>
              최신 권한은{' '}
              {current?.permissions.map(permissionLabel).join(', ') ??
                '소속 없음'}
              입니다.
            </p>
          </AlertDescription>
          <AlertActions>
            <Button
              size="sm"
              variant="outline"
              onClick={(): void => {
                setDraft(null);
                setConfirmRemove(false);
                change.clear();
              }}
            >
              최신 권한에서 다시 선택
            </Button>
          </AlertActions>
        </Alert>
      ) : (
        <ChangeError error={change.error} onReload={onReload} />
      )}
      {confirmRemove && !stale ? (
        <Alert variant="destructive" role="alert">
          <TriangleAlertIcon />
          <AlertTitle>공간에서 뺄까요?</AlertTitle>
          <AlertDescription>
            계정과 이 공간의 자료는 그대로 남습니다. 다시 넣으면 권한을 새로
            골라야 합니다.
          </AlertDescription>
          <AlertActions>
            <Button
              size="sm"
              variant="destructive"
              disabled={change.pending}
              onClick={remove}
            >
              빼기
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={(): void => setConfirmRemove(false)}
            >
              그만두기
            </Button>
          </AlertActions>
        </Alert>
      ) : null}
      <DialogFooter className="sm:justify-between">
        {current && !confirmRemove && !stale ? (
          <Button
            variant="ghost"
            className="text-destructive hover:text-destructive"
            onClick={(): void => setConfirmRemove(true)}
          >
            공간에서 빼기
          </Button>
        ) : (
          <span />
        )}
        <span className="flex flex-col-reverse gap-2 sm:flex-row">
          <Button variant="outline" onClick={close}>
            취소
          </Button>
          <Button disabled={!ready || change.pending || stale} onClick={save}>
            {change.pending ? '저장 중…' : current ? '권한 저장' : '넣기'}
          </Button>
        </span>
      </DialogFooter>
    </div>
  );
}
