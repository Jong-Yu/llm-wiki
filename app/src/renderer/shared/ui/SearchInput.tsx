import type { JSX } from 'react';
import { Icon } from './Icon';
import { TextInput } from './TextInput';
import type { TextInputProps } from './TextInput';
import styles from './SearchInput.module.scss';

export type SearchInputProps = Omit<TextInputProps, 'type' | 'aria-label'> & {
  label: string;
};

/** 검색 아이콘과 입력의 초점 테두리를 묶고 검색 시점은 호출 화면에 맡깁니다. */
export function SearchInput({
  label,
  ...props
}: SearchInputProps): JSX.Element {
  return (
    <label className={styles.root}>
      <Icon name="search" />
      <TextInput {...props} aria-label={label} />
    </label>
  );
}
