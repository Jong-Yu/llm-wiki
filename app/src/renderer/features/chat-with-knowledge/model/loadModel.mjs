import assert from 'node:assert/strict';
import { build } from 'vite';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../../../..', import.meta.url));
/** 이 폴더를 기준으로 TypeScript 파일을 묶어 시험에서 바로 읽습니다. */
export async function load(file) {
  const built = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    resolve: { alias: { '@contracts': resolve(root, 'src/shared/contracts') } },
    ssr: { noExternal: true },
    build: {
      write: false,
      ssr: fileURLToPath(new URL(file, import.meta.url)),
      rolldownOptions: { output: { format: 'es' } },
    },
  });
  const chunk = (Array.isArray(built) ? built[0].output : built.output).find(
    (item) => item.type === 'chunk' && item.isEntry,
  );
  assert.ok(chunk);
  return await import(
    `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
  );
}
