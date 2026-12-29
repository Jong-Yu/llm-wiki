import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, buildScreen } from '../testRuntime.mjs';
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-continuity-');
try {
  await buildScreen({
    appRoot,
    suite: 'session-continuity',
    outDir: join(temporary, 'renderer'),
  });
  await buildCheck({
    appRoot,
    entry: 'tests/session-continuity/verify.ts',
    outDir: temporary,
  });
  const child = spawn(electron, [join(temporary, 'verify.mjs')], {
    env: {
      ...process.env,
      WIKI_CONTINUITY_ROOT: temporary,
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: 'inherit',
  });
  const code = await new Promise((accept, reject) => {
    child.once('error', reject);
    child.once('exit', accept);
  });
  if (code !== 0) throw new Error('Session continuity UI checks failed');
} finally {
  await rm(temporary, { recursive: true, force: true });
}
