import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp(
  join(await realpath(tmpdir()), 'wiki-markdown-export-'),
);
try {
  await writeFile(
    join(temporary, 'index.html'),
    '<!doctype html><title>Export checks</title>',
  );
  // 인수로 하나만 고를 수 있습니다. 예: node tests/markdown-export/run.mjs diagrams
  const only = process.argv[2];
  const chosen = ['verify', 'diagrams'].filter(
    (name) => !only || name === only,
  );
  for (const [entry, filename, format] of [
    ['verify.ts', 'verify.mjs', 'es'],
    ['diagrams.ts', 'diagrams.mjs', 'es'],
    ['preload.ts', 'preload.cjs', 'cjs'],
  ]) {
    // preload는 verify 창만 씁니다.
    if (
      !chosen.includes(entry === 'preload.ts' ? 'verify' : entry.slice(0, -3))
    )
      continue;
    await buildCheck({
      appRoot,
      entry: `tests/markdown-export/${entry}`,
      outDir: temporary,
      fileName: filename,
      format,
    });
  }
  for (const name of chosen) {
    // Windows는 빈 값도 Node 모드로 읽으므로 변수를 지웁니다.
    const { ELECTRON_RUN_AS_NODE: _nodeMode, ...environment } = process.env;
    const child = spawn(electron, [join(temporary, `${name}.mjs`)], {
      cwd: appRoot,
      env: {
        ...environment,
        WIKI_EXPORT_TEST_ROOT: temporary,
      },
      stdio: 'inherit',
    });
    let timedOut = false;
    const result = await new Promise((done, reject) => {
      let forceStop;
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
        forceStop = setTimeout(() => child.kill('SIGKILL'), 1500);
      }, 45000);
      const clear = () => {
        clearTimeout(timeout);
        if (forceStop) clearTimeout(forceStop);
      };
      child.once('error', (error) => {
        clear();
        reject(error);
      });
      child.once('exit', (code, signal) => {
        clear();
        done({ code, signal });
      });
    });
    if (timedOut || result.code !== 0)
      throw new Error(
        `Markdown export checks failed (code=${result.code}, signal=${result.signal}, timedOut=${timedOut})`,
      );
  }
} finally {
  await rm(temporary, { recursive: true, force: true });
}
