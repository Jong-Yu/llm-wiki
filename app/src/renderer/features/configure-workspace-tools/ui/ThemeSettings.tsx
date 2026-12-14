import { useId } from 'react';
import type { JSX } from 'react';
import { designThemes } from '../../../shared/theme/tokens';
import type { DesignTheme } from '../../../shared/theme/tokens';
import type { ThemePreference } from '../../../shared/theme/useThemePreference';
import styles from './WorkspaceTools.module.scss';

export type ThemePreferenceValue = ThemePreference;
type ThemeSettingsProps = {
  preference: ThemePreferenceValue;
  onChange: (next: ThemePreferenceValue) => void;
};
type ThemeOption = {
  value: ThemePreferenceValue;
  label: string;
};
const options: ThemeOption[] = [
  ...designThemes.map((theme: DesignTheme): ThemeOption => ({
    value: theme.value,
    label: theme.label,
  })),
  { value: 'system', label: '시스템 따르기' },
];

/** 화면 테마 선택만 표시하며 저장은 호출자가 맡습니다. */
export function ThemeSettings({
  preference,
  onChange,
}: ThemeSettingsProps): JSX.Element {
  const name = useId();
  return (
    <section className={styles.section} aria-labelledby={`${name}-title`}>
      <h3 id={`${name}-title`} className={styles.visuallyHidden}>
        화면 테마
      </h3>
      {/* 시안 ST-01: 화이트 · 크림 · 다크 · 시스템 따르기를 한 줄 탭 모양으로 고릅니다. */}
      <fieldset className="m-0 grid gap-2 border-0 p-0">
        <legend className={styles.visuallyHidden}>화면 테마 선택</legend>
        <div className="inline-flex w-fit gap-0.5 rounded-lg bg-muted p-0.5">
          {options.map((option: ThemeOption): JSX.Element => (
            <label
              key={option.value}
              className="cursor-pointer rounded-md px-3 py-1 text-sm text-muted-foreground has-[:checked]:bg-background has-[:checked]:font-medium has-[:checked]:text-foreground has-[:checked]:shadow-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring"
            >
              <input
                type="radio"
                className="sr-only"
                name={name}
                value={option.value}
                checked={preference === option.value}
                onChange={(): void => onChange(option.value)}
              />
              {option.label}
            </label>
          ))}
        </div>
        <p className="m-0 text-xs text-muted-foreground">
          선택한 테마는 이 기기에 저장됩니다.
        </p>
      </fieldset>
    </section>
  );
}
