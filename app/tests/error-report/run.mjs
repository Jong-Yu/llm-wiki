import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, buildScreen } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-error-report-');
try {
  await buildScreen({
    appRoot,
    suite: 'error-report',
    outDir: join(temporary, 'renderer'),
    development: true,
  });
  await buildCheck({
    appRoot,
    entry: 'tests/error-report/verify.ts',
    outDir: temporary,
  });
  const child = spawn(electron, [join(temporary, 'verify.mjs')], {
    cwd: appRoot,
    env: {
      ...process.env,
      WIKI_VOC_UI_ROOT: temporary,
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: 'inherit',
  });
  const outcome = await new Promise((resolveCode, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolveCode({ code, signal }));
  });
  if (outcome.code !== 0)
    throw new Error(
      'Error report UI checks failed: ' + JSON.stringify(outcome),
    );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
