import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { readSourceDetail } from '../api/sourceDetail.api';
import type { SourceDetail } from '../api/sourceDetail.api';

type SourceFileNameProps = {
  sourceId: string;
  version: string;
  fallback: string;
  prefix?: string;
};

/** 주소에서 선택한 판본의 실제 파일 이름을 제목과 구분합니다. */
export function SourceFileName({
  sourceId,
  version,
  fallback,
  prefix = '원본 ',
}: SourceFileNameProps): JSX.Element {
  const [name, setName] = useState<string | null>(null);
  useEffect((): (() => void) => {
    let live = true;
    readSourceDetail(sourceId, version).then(
      (value: SourceDetail): void => {
        if (!live) return;
        const selected = value.versions.versions.find(
          (item: SourceDetail['versions']['versions'][number]): boolean =>
            item.sourceVersion === value.item.sourceVersion,
        );
        setName(selected?.filename ?? value.item.title);
      },
      (): void => {
        if (live) setName(null);
      },
    );
    return (): void => {
      live = false;
    };
  }, [sourceId, version]);
  return <>{name ? prefix + name : fallback}</>;
}
