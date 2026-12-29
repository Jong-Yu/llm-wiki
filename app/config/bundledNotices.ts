import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

const modules = resolve(import.meta.dirname, '../node_modules');
/** 자바스크립트 묶음 목록에 나오지 않는 내장 엔진과 글꼴의 고지입니다. */
const notices = [
  '@silurus/ooxml/LICENSE',
  '@silurus/ooxml/THIRD_PARTY_NOTICES.md',
  'pretendard/dist/LICENSE.txt',
];
/** 앱에 함께 넣은 문서 보기 도구와 글꼴의 저작권 고지를 화면 묶음 옆에 둡니다. */
export function bundledNotices(): Plugin {
  return {
    name: 'wiki-bundled-notices',
    async generateBundle(): Promise<void> {
      const texts = await Promise.all(
        notices.map(
          async (file: string): Promise<string> =>
            `## ${file}\n\n${await readFile(resolve(modules, file), 'utf8')}`,
        ),
      );
      this.emitFile({
        type: 'asset',
        fileName: 'third-party-notices.md',
        source: texts.join('\n\n'),
      });
    },
  };
}
