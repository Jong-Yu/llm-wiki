// 실제 제품 컴포넌트와 토큰을 묶어 서버 없이 열 수 있는 HTML 목록을 만듭니다.
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { build } from 'vite';
import react from '@vitejs/plugin-react';

const directory = import.meta.dirname;
const appRoot = resolve(directory, '../..');
const destination = process.argv[2]
  ? resolve(process.argv[2])
  : join(appRoot, 'test-results/atomic-ui.html');
const result = await build({
  configFile: false,
  root: appRoot,
  plugins: [react()],
  resolve: { alias: { '@renderer': join(appRoot, 'src/renderer') } },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  build: {
    write: false,
    lib: {
      entry: join(directory, 'Preview.tsx'),
      formats: ['iife'],
      name: 'AtomicCatalog',
    },
  },
});
const { output } = Array.isArray(result) ? result[0] : result;
const js = output.find((file) => file.type === 'chunk' && file.isEntry);
const css = output.find(
  (file) => file.type === 'asset' && file.fileName.endsWith('.css'),
);
if (!js || !css || output.length !== 2)
  throw new Error('독립 HTML에 필요한 JS와 CSS를 확인하세요.');
await mkdir(dirname(destination), { recursive: true });
await writeFile(
  destination,
  [
    '<!doctype html><html lang="ko"><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>LLM Wiki · 화면 요소 목록</title>',
    '<style>',
    css.source,
    '</style><body class="wiki-theme" data-wiki-theme="light"><div id="root"></div><script>',
    js.code.replaceAll(/<\/script/gi, '<\\/script'),
    '</script></body></html>',
  ].join(''),
);
console.log(destination);
