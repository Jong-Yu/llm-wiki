import { splitExactLines } from '@renderer/shared/lib/lineComparison';
import type { JSX } from 'react';
import { LineComparison } from '@renderer/shared/ui/LineComparison';
import { documentMetadataPreview } from '../model/documentMetadata';
import styles from './ManageDocumentContent.module.scss';

type DocumentComparisonProps = {
  leftTitle: string;
  left: string;
  rightTitle: string;
  right: string;
  metadata?: boolean;
  hideSummary?: boolean;
  showFull?: boolean;
};
/** 서버가 메타정보 문서로 확인한 경우에만 원문 헤더를 본문과 분리합니다. */
function parts(
  value: string,
  metadata: boolean,
): { header: string; body: string } {
  const header = metadata
    ? (/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(value)?.[0] ?? '')
    : '';
  return { header, body: value.slice(header.length) };
}
/** 제목·태그·설명의 변경을 보입니다. 셋이 같으면 원본 연결 같은 관리 정보만 바뀐 것입니다. */
function MetadataComparison({
  leftTitle,
  left,
  rightTitle,
  right,
}: Pick<
  DocumentComparisonProps,
  'leftTitle' | 'left' | 'rightTitle' | 'right'
>): JSX.Element {
  return (
    <section aria-label="문서 정보 비교">
      <h3>제목·태그·설명 바뀜</h3>
      <details>
        <summary>제목·태그·설명 비교</summary>
        {left !== right ? (
          <LineComparison
            key={`${left.length}:${left}${right}`}
            left={left}
            right={right}
            leftTitle={leftTitle}
            rightTitle={rightTitle}
          />
        ) : (
          <pre>{left}</pre>
        )}
      </details>
      {left === right && (
        <p>원본 연결 또는 문서 관리 정보에 변경이 있습니다.</p>
      )}
    </section>
  );
}
/** 저장용 문자열을 수정하지 않고 메타정보와 본문 변경을 각각 표시합니다. */
export function DocumentComparison({
  leftTitle,
  left,
  rightTitle,
  right,
  metadata = false,
  hideSummary = false,
  showFull = false,
}: DocumentComparisonProps): JSX.Element {
  const before = parts(left, metadata),
    after = parts(right, metadata);
  return (
    <div className={styles.comparisonSections}>
      {/* 시안 DH-05·07: 본문 비교만 보이고, 문서 정보는 바뀐 때만 따로 보입니다. */}
      {before.header !== after.header && (
        <MetadataComparison
          leftTitle={leftTitle}
          left={documentMetadataPreview(before.header)}
          rightTitle={rightTitle}
          right={documentMetadataPreview(after.header)}
        />
      )}
      <section aria-label="본문 비교">
        <LineComparison
          key={`${before.body.length}:${before.body}${after.body}`}
          left={before.body}
          leftOffset={splitExactLines(before.header).length}
          rightOffset={splitExactLines(after.header).length}
          right={after.body}
          leftTitle={leftTitle}
          rightTitle={rightTitle}
          hideSummary={hideSummary}
          showFull={showFull}
        />
      </section>
    </div>
  );
}
