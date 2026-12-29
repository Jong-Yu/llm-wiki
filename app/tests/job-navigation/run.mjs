import { mkdtemp, rm } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import electron from 'electron';
import { buildCheck, buildScreen } from '../testRuntime.mjs';
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-job-ia-');
try {
  await buildScreen({
    appRoot,
    suite: 'job-navigation',
    outDir: join(temporary, 'renderer'),
    development: true,
  });
  await buildCheck({
    appRoot,
    entry: 'tests/job-navigation/verify.ts',
    outDir: temporary,
  });
  const child = spawn(electron, [join(temporary, 'verify.mjs')], {
    env: {
      ...process.env,
      WIKI_JOB_IA_ROOT: temporary,
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: 'inherit',
  });
  const outcome = await new Promise((resolveExit) =>
    child.once('exit', (code, signal) => resolveExit({ code, signal })),
  );
  if (outcome.code !== 0)
    throw new Error(
      'Analysis job IA verification failed: ' + JSON.stringify(outcome),
    );
} finally {
  await rm(temporary, { recursive: true, force: true });
}
