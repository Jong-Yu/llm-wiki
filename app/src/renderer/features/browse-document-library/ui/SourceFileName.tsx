import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { readSourceDetail } from '../api/sourceDetail.api';
import type { SourceDetail } from '../api/sourceDetail.api';

/** 문서 머리줄의 ‘원본 센서-점검-기준.pdf’처럼 연결된 원본의 파일 이름만 보입니다(시안 DH-01, D-186). */
export function SourceFileName({
  sourceId,
  version,
  fallback,
}: {
  sourceId: string;
  version: string;
  /** 이름을 읽기 전이나 읽지 못했을 때 보일 글입니다. */
  fallback: string;
}): JSX.Element {
  const [name, setName] = useState<string | null>(null);
  useEffect((): (() => void) => {
    let live = true;
    readSourceDetail(sourceId, version).then(
      (value: SourceDetail): void => {
        if (!live) return;
        const { title, format } = value.item;
        const extension = `.${format.toLowerCase()}`;
        setName(
          title.toLowerCase().endsWith(extension) ? title : title + extension,
        );
      },
      (): void => {
        if (live) setName(null);
      },
    );
    return (): void => {
      live = false;
    };
  }, [sourceId, version]);
  return <>{name ? `원본 ${name}` : fallback}</>;
}
