import { useEffect, useState } from 'react';
import type { JSX } from 'react';
import { queryLibrarySourcePreview } from '../api/documentLibrary.queries';
import { readSourceDetail } from '../api/sourceDetail.api';
import { hasMaskMark } from '../model/maskMark';

type MaskedSourceNoticeProps = {
  sourceId: string;
  version: string;
};

/** 보관한 원본의 가림 표시를 읽어 알리므로 앱을 다시 켜거나 다른 PC에서 열어도 같습니다. */
export function MaskedSourceNotice({
  sourceId,
  version,
}: MaskedSourceNoticeProps): JSX.Element | null {
  const [masked, setMasked] = useState(false);
  useEffect((): (() => void) => {
    let live = true;
    /** 가린 원본은 항상 글 형식이라 다른 형식의 내용은 읽지 않습니다. */
    async function check(): Promise<void> {
      const { item, scope } = await readSourceDetail(sourceId, version);
      if (!live || (item.format !== 'md' && item.format !== 'txt')) return;
      const result = await queryLibrarySourcePreview(item, scope);
      if (live && result.ok) setMasked(hasMaskMark(result.data.content));
    }
    // 안내는 보조 정보라 읽지 못하면 생략합니다. 원본 탭은 읽기 오류를 그대로 보입니다.
    check().catch((): void => undefined);
    return (): void => {
      live = false;
    };
  }, [sourceId, version]);
  if (!masked) return null;
  return (
    <p className="m-0 rounded-md bg-info-soft px-3 py-2 text-sm" role="status">
      비밀번호·인증키·주민등록번호 값을 가린 글을 원본으로 등록했습니다.
    </p>
  );
}
