import { useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent, JSX, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useWorkspaceActivity } from '@renderer/shared/lib/workspaceActivity';
import { Icon } from '@renderer/shared/ui/Icon';
import type { IconName } from '@renderer/shared/ui/Icon';
import { useAnchoredOverlay } from './useAnchoredOverlay';
import styles from './MetadataPopover.module.scss';
import properties from './PropertyList.module.scss';

export type MetadataPopoverProps = {
  icon?: IconName;
  label: string;
  popoverLabel: string;
  disabled?: boolean;
  active?: boolean;
  accent?: boolean;
  control?: boolean;
  /** 이전·다음 단추 사이에 끼우는 칸처럼 테두리 없이 그립니다. */
  segment?: boolean;
  /** 이름 앞에 덧붙이는 표시(예: 확인 필요 1 / 3). 단추의 접근 이름은 label만 씁니다. */
  prefix?: ReactNode;
  children: (close: () => void) => ReactNode;
};

/** 칩을 눌러 여는 말풍선: 밖을 누르거나 Esc로 닫고 초점을 칩으로 돌려줍니다. */
export function MetadataPopover({
  icon,
  label,
  popoverLabel,
  disabled = false,
  active = false,
  accent = false,
  control = false,
  segment = false,
  prefix,
  children,
}: MetadataPopoverProps): JSX.Element {
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const activePage = useWorkspaceActivity();
  const shown = open && !disabled && activePage;
  const panel = useAnchoredOverlay<HTMLDivElement>(
    trigger,
    shown,
    control ? 'end' : 'start',
  );
  useEffect((): (() => void) | undefined => {
    if (!shown) return;
    // portal의 DOM 위치와 무관하게 키보드로 바로 선택창 내용을 조작합니다.
    const firstInput =
      panel.current?.querySelector<HTMLElement>(
        'input:not(:disabled), select:not(:disabled), textarea:not(:disabled)',
      ) ??
      panel.current?.querySelector<HTMLElement>(
        'button:not(:disabled), a[href]',
      );
    (firstInput ?? panel.current)?.focus({ preventScroll: true });
    /** 말풍선 밖의 누름은 초점을 옮기지 않고 닫기만 합니다. */
    const outside = (event: MouseEvent): void => {
      if (
        event.target instanceof Node &&
        !root.current?.contains(event.target) &&
        !panel.current?.contains(event.target)
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', escape);
    return (): void => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [shown, panel]);
  return (
    <div className={styles.popoverRoot} ref={root}>
      <button
        ref={trigger}
        id={`${id}-trigger`}
        type="button"
        className={styles.chip}
        data-control={control}
        data-segment={segment || undefined}
        data-active={active || shown}
        data-accent={accent && !disabled}
        disabled={disabled}
        aria-expanded={shown}
        aria-controls={shown ? id : undefined}
        aria-label={prefix ? label : undefined}
        onClick={(): void => setOpen(!open)}
      >
        {icon && <Icon name={icon} size={16} />}
        {prefix}
        <span className={styles.label} data-muted={prefix ? true : undefined}>
          {prefix ? `· ${label}` : label}
        </span>
        <Icon name="chevron-down" size={14} className={styles.chevron} />
      </button>
      {shown &&
        createPortal(
          <div
            ref={panel}
            id={id}
            className={`${styles.popover} ${properties.container}`}
            data-control={control}
            role="group"
            tabIndex={-1}
            aria-label={popoverLabel}
            onBlur={(event: FocusEvent<HTMLDivElement>): void => {
              if (
                event.relatedTarget instanceof Node &&
                !panel.current?.contains(event.relatedTarget) &&
                !root.current?.contains(event.relatedTarget)
              )
                setOpen(false);
            }}
          >
            {children((): void => {
              setOpen(false);
              // 닫힌 뒤 초점을 칩으로 돌려줍니다(렌더 중 ref 접근을 피해 id로 찾음).
              document.getElementById(`${id}-trigger`)?.focus();
            })}
          </div>,
          document.body,
        )}
    </div>
  );
}
