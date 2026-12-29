import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import electron from 'electron';
import { officeViewerFixes } from '../../config/officeViewerFixes.ts';

// 앱과 같은 코드·창 화면으로 합성 문서를 그립니다. 다른 파일을 눈으로 볼 때:
// WIKI_OFFICE_OUTPUT=<폴더> node tests/office-viewer/run.mjs <파일>...
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp(
  join(await realpath(tmpdir()), 'wiki-office-viewer-'),
);
const alias = {
  '@main': join(appRoot, 'src/main'),
  '@contracts': join(appRoot, 'src/shared/contracts'),
  '@renderer': join(appRoot, 'src/renderer'),
};
try {
  await mkdir(join(temporary, 'profile'));
  await Promise.all([
    build({
      configFile: false,
      root: join(appRoot, 'src/renderer'),
      base: './',
      logLevel: 'error',
      resolve: { alias },
      plugins: [officeViewerFixes()],
      build: {
        outDir: join(temporary, 'renderer'),
        rolldownOptions: {
          input: join(appRoot, 'src/renderer/office-viewer/index.html'),
        },
      },
    }),
    build({
      configFile: false,
      root: appRoot,
      logLevel: 'error',
      define: { __WIKI_DEV__: 'false' },
      resolve: { alias },
      ssr: { noExternal: true, external: ['electron'] },
      build: {
        ssr: join(appRoot, 'tests/office-viewer/verify.ts'),
        outDir: join(temporary, 'main'),
        rolldownOptions: {
          external: ['electron'],
          output: { entryFileNames: 'verify.mjs', format: 'es' },
        },
      },
    }),
  ]);
  // Windows는 빈 값도 Node 모드로 읽으므로 변수를 지웁니다.
  const { ELECTRON_RUN_AS_NODE: _nodeMode, ...environment } = process.env;
  const child = spawn(
    electron,
    [
      join(temporary, 'main/verify.mjs'),
      ...process.argv.slice(2).map((file) => resolve(file)),
    ],
    {
      cwd: appRoot,
      env: { ...environment, WIKI_OFFICE_TEST_ROOT: temporary },
      stdio: 'inherit',
    },
  );
  const timeout = setTimeout(() => child.kill('SIGKILL'), 90_000);
  process.exitCode = await new Promise((done, reject) => {
    child.once('error', reject);
    child.once('exit', (code) => done(code ?? 1));
  });
  clearTimeout(timeout);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
