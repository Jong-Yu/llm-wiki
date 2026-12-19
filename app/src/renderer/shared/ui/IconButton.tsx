import type { JSX } from 'react';
import { Button as KitButton } from './kit/Button';
import type { ButtonProps } from './Button';
import { Icon } from './Icon';
import type { IconName } from './Icon';
import { Tooltip } from './Tooltip';

export type IconButtonProps = Omit<ButtonProps, 'children' | 'aria-label'> & {
  icon: IconName;
  label: string;
  description?: string;
};

/** 익숙한 보조 행동을 같은 크기의 아이콘과 접근 가능한 이름·설명으로 제공합니다. */
export function IconButton({
  icon,
  label,
  description,
  size = 'small',
  variant = 'surface',
  className,
  ...props
}: IconButtonProps): JSX.Element {
  return (
    <Tooltip label={description ?? label}>
      {(descriptionId: string | undefined): JSX.Element => (
        <KitButton
          {...props}
          type={props.type ?? 'button'}
          size={size === 'small' ? 'icon-sm' : 'icon'}
          variant={
            variant === 'primary'
              ? 'default'
              : variant === 'ghost'
                ? 'ghost'
                : 'outline'
          }
          className={className}
          aria-label={label}
          aria-describedby={descriptionId}
        >
          <Icon name={icon} />
        </KitButton>
      )}
    </Tooltip>
  );
}
