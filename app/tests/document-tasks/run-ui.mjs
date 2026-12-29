import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, buildScreen } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-document-task-ui-');
try {
  await buildScreen({
    appRoot,
    suite: 'document-tasks',
    outDir: join(temporary, 'renderer'),
  });
  await buildCheck({
    appRoot,
    entry: 'tests/document-tasks/verify-ui.ts',
    outDir: temporary,
    fileName: 'verify-ui.mjs',
  });
  const child = spawn(electron, [join(temporary, 'verify-ui.mjs')], {
    cwd: appRoot,
    env: {
      ...process.env,
      WIKI_DOCUMENT_TASK_UI_ROOT: temporary,
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: 'inherit',
  });
  const code = await new Promise((resolveCode, reject) => {
    child.once('error', reject);
    child.once('exit', resolveCode);
  });
  if (code !== 0) throw new Error('Document workflow UI checks failed');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
