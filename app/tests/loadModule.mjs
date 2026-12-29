import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = 'virtual:tested-modules';

/** 제품의 TypeScript 모듈을 한 번에 묶어 시험에서 바로 읽습니다. 경로는 부른 시험 파일 기준입니다. */
export async function loadModule(testUrl, ...files) {
  const paths = files.map((file) => fileURLToPath(new URL(file, testUrl)));
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    root,
    plugins: [
      react(),
      {
        name: 'tested-modules',
        resolveId: (id) => (id === entry ? `\0${entry}` : undefined),
        load: (id) =>
          id === `\0${entry}`
            ? paths
                .map((path) => `export * from ${JSON.stringify(path)};`)
                .join('\n')
            : undefined,
      },
    ],
    resolve: {
      alias: {
        '@contracts': resolve(root, 'src/shared/contracts'),
        '@renderer': resolve(root, 'src/renderer'),
      },
    },
    ssr: { noExternal: true },
    build: {
      write: false,
      ssr: true,
      rolldownOptions: { input: entry, output: { format: 'es' } },
    },
  });
  const { output } = Array.isArray(result) ? result[0] : result;
  const chunk = output.find((item) => item.type === 'chunk' && item.isEntry);
  assert.ok(chunk);
  return import(
    `data:text/javascript;base64,${Buffer.from(chunk.code).toString('base64')}`
  );
}
