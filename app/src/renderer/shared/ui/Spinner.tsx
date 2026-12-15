import type { JSX } from 'react';
import { LoaderCircleIcon } from 'lucide-react';

type SpinnerProps = { size?: number };

/**
 * 처리 중임을 나타내는 장식 아이콘입니다. 상태 이름은 옆 문구가 전달합니다.
 * 모양은 시안 공통 회전 표시(kit Spinner)와 같게 그립니다.
 */
export function Spinner({ size }: SpinnerProps): JSX.Element {
  return (
    <LoaderCircleIcon
      aria-hidden="true"
      size={size ?? 16}
      className="shrink-0 animate-spin"
    />
  );
}
