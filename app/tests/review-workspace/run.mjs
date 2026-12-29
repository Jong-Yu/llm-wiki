import { mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, buildScreen } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const temporary = await mkdtemp('/private/tmp/wiki-review-workspace-');
const captureDirectory =
  process.env.WIKI_REVIEW_CAPTURE_DIR ??
  (await mkdtemp('/private/tmp/wiki-review-workspace-captures-'));
try {
  await buildScreen({
    appRoot,
    suite: 'review-workspace',
    outDir: join(temporary, 'renderer'),
    development: true,
  });
  await buildCheck({
    appRoot,
    entry: 'tests/review-workspace/verify.ts',
    outDir: temporary,
  });
  const child = spawn(electron, [join(temporary, 'verify.mjs')], {
    env: {
      ...process.env,
      WIKI_REVIEW_ROOT: temporary,
      WIKI_REVIEW_CAPTURE_DIR: captureDirectory,
      ELECTRON_RUN_AS_NODE: '',
    },
    stdio: 'inherit',
  });
  let timedOut = false;
  const result = await new Promise((done, reject) => {
    const timer = setTimeout(
      () => {
        timedOut = true;
        child.kill('SIGKILL');
      },
      process.env.WIKI_A11Y === '1' ? 180000 : 45000,
    );
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      done({ code, signal });
    });
  });
  if (timedOut || result.code !== 0)
    throw new Error(
      'Review workspace verification failed: ' +
        JSON.stringify({ ...result, timedOut }),
    );
  console.log('Captures: ' + captureDirectory);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
