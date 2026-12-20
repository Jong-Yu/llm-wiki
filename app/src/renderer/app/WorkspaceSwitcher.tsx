import { rememberWorkspaceUse } from './WorkspacePicker';
import { useEffect, useRef, useState } from 'react';
import type { JSX, KeyboardEvent } from 'react';
import type {
  ConnectionResult,
  WorkspaceMembership,
} from '@contracts/connection.contract';
import { connectionGateway } from '@renderer/platform/connection';
import { CheckIcon, ChevronsUpDownIcon, FolderOpenIcon } from 'lucide-react';
import { Icon } from '@renderer/shared/ui/Icon';
import { toast, Button as KitButton } from '@renderer/shared/ui/kit';
import styles from './WorkspaceSwitcher.module.scss';

type WorkspaceSwitcherProps = {
  connectionId: string;
  workspaces: readonly WorkspaceMembership[];
  currentId: string | null;
  onNavigate: () => void;
  /** 전환 시작·종료를 알려 본문에 진행 표시를 보이게 합니다. */
  onSwitchingChange: (switching: boolean) => void;
};

/** 보존된 화면에 내용이 있는 입력란이 있으면 작성 중인 초안으로 봅니다. */
function hasDraft(): boolean {
  return Array.from(
    document.querySelectorAll<HTMLTextAreaElement>(
      '[data-workspace-route] textarea',
    ),
  ).some((field: HTMLTextAreaElement): boolean => field.value.trim() !== '');
}

/** 조회 가능한 작업 공간이 둘 이상일 때만 그 자리에서 목록을 열어 전환합니다. */
export function WorkspaceSwitcher({
  connectionId,
  workspaces,
  currentId,
  onNavigate,
  onSwitchingChange,
}: WorkspaceSwitcherProps): JSX.Element {
  const [open, setOpen] = useState<boolean>(false);
  const [switching, setSwitching] = useState<boolean>(false);
  const [failed, setFailed] = useState<boolean>(false);
  const [pendingDraft, setPendingDraft] = useState<WorkspaceMembership | null>(
    null,
  );
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const alive = useRef<boolean>(true);
  const current = workspaces.find(
    (item: WorkspaceMembership): boolean => item.id === currentId,
  );
  const name = !currentId
    ? '작업 공간 선택'
    : current?.displayName || '이름 없는 작업 공간';
  const selectable = workspaces.length > 1;

  useEffect((): (() => void) => {
    alive.current = true;
    return (): void => {
      alive.current = false;
    };
  }, []);
  // 바깥을 누르면 목록을 닫습니다.
  useEffect((): (() => void) | undefined => {
    if (!open) return undefined;
    const close = (event: PointerEvent): void => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return (): void => document.removeEventListener('pointerdown', close);
  }, [open]);

  /** 접근 범위 확인은 main이 하며 실패하면 현재 작업 공간을 그대로 둡니다. */
  const choose = async (workspace: WorkspaceMembership): Promise<void> => {
    setPendingDraft(null);
    if (workspace.id === currentId) {
      setOpen(false);
      return;
    }
    setSwitching(true);
    onSwitchingChange(true);
    setFailed(false);
    setOpen(false);
    let result: ConnectionResult | null = null;
    try {
      result = await connectionGateway.selectWorkspace({
        connectionId,
        tenant: workspace.id,
        profile: workspace.defaultProfile,
      });
    } catch {
      result = null;
    }
    onSwitchingChange(false);
    if (!alive.current) return;
    setSwitching(false);
    if (result?.ok) {
      if (result.data.status === 'connected')
        rememberWorkspaceUse(result.data.userId, workspace.id);
      onNavigate();
      return;
    }
    // 시안 FR-04: 목록은 그대로 두고 오른쪽 아래 알림 + 작업 공간 칸의 빨간 점으로 알립니다.
    setFailed(true);
    toast.error(
      `‘${workspace.displayName || '이름 없는 작업 공간'}’로 바꾸지 못했습니다`,
      {
        description:
          result?.error.message ||
          '사용할 수 있는 작업 공간을 다시 확인해 주세요.',
        action: {
          label: '다시 시도',
          onClick: (): void => void choose(workspace),
        },
      },
    );
  };

  /** 작성 중인 초안이 있으면 전환 전에 한 번 확인합니다. */
  const request = (workspace: WorkspaceMembership): void => {
    if (workspace.id !== currentId && hasDraft()) {
      setPendingDraft(workspace);
      setOpen(false);
      return;
    }
    void choose(workspace);
  };

  if (!selectable)
    return (
      <div
        className={styles.single}
        role="group"
        title={name}
        aria-label={`작업 공간 ${name}`}
      >
        <Icon name="folder-open" />
        <span className={styles.text}>{name}</span>
      </div>
    );
  return (
    <div
      className={styles.switcher}
      ref={root}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>): void => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        type="button"
        ref={trigger}
        className={styles.trigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`작업 공간 ${name} · 바꾸기`}
        title={name}
        disabled={switching}
        data-failed={failed}
        onClick={(): void => setOpen(!open)}
      >
        <FolderOpenIcon className={styles.icon} aria-hidden="true" />
        <span className={styles.label}>
          <span className={styles.caption}>작업 공간</span>
          <span
            className={styles.text}
            data-placeholder={!currentId || undefined}
          >
            {switching ? '전환 중…' : name}
          </span>
        </span>
        <ChevronsUpDownIcon className={styles.arrow} aria-hidden="true" />
        {failed && <span className={styles.failedDot} aria-hidden="true" />}
      </button>
      {open && (
        // 시안 FR-03: 고르기 칸 아래에 떠 있는 목록(제목 · 폴더 아이콘 · 오른쪽 ✓)입니다.
        <div className={styles.popup}>
          <p className={styles.popupTitle}>작업 공간</p>
          <ul className={styles.list} role="listbox" aria-label="작업 공간">
            {workspaces.map((item: WorkspaceMembership): JSX.Element => (
              <li key={item.id} role="presentation">
                <button
                  type="button"
                  role="option"
                  aria-selected={item.id === currentId}
                  className={styles.option}
                  onClick={(): void => request(item)}
                >
                  <FolderOpenIcon className={styles.icon} aria-hidden="true" />
                  <span className={styles.text}>
                    {item.displayName || '이름 없는 작업 공간'}
                  </span>
                  {item.id === currentId && (
                    <CheckIcon className={styles.check} aria-hidden="true" />
                  )}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {pendingDraft && (
        <div
          className={styles.confirm}
          role="alertdialog"
          aria-label="작업 공간 전환 확인"
        >
          <p>작성 중인 초안은 이 작업 공간으로 옮겨지지 않습니다.</p>
          <div className={styles.confirmActions}>
            <KitButton
              variant="outline"
              size="sm"
              type="button"
              onClick={(): void => setPendingDraft(null)}
            >
              취소
            </KitButton>
            <KitButton
              variant="default"
              size="sm"
              type="button"
              onClick={(): void => void choose(pendingDraft)}
            >
              전환
            </KitButton>
          </div>
        </div>
      )}
    </div>
  );
}
