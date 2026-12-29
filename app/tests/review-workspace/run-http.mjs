import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, stopProcess, waitForReady } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const project = resolve(appRoot, '..');
const temporary = await mkdtemp('/private/tmp/wiki-review-ui-');
await writeFile(
  join(temporary, 'review-test-root'),
  'isolated-review-ui-only',
  { flag: 'wx' },
);
const server = spawn(
  join(project, '.venv/bin/python'),
  [
    '-u',
    join(appRoot, 'tests/ontology-review/server.py'),
    join(temporary, 'server'),
  ],
  {
    cwd: project,
    env: { ...process.env, PYTHONPATH: project },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
let serverError = '';
server.stderr.on('data', (data) => {
  serverError += data.toString();
});
try {
  const url = await waitForReady(server, {
    timeoutMessage: () => serverError || 'Isolated server startup timeout',
    stoppedMessage: () => serverError || 'Isolated server stopped',
  });
  await buildCheck({
    appRoot,
    entry: 'tests/review-workspace/verify-http.ts',
    outDir: temporary,
  });
  const child = spawn(electron, [join(temporary, 'verify.mjs')], {
    cwd: appRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      WIKI_REVIEW_HTTP_URL: url,
      WIKI_REVIEW_HTTP_ROOT: temporary,
      WIKI_REVIEW_HTTP_APP: appRoot,
      ELECTRON_RUN_AS_NODE: '',
    },
  });
  let timedOut = false;
  const outcome = await new Promise((done, reject) => {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, 45000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      done({ code, signal });
    });
  });
  if (timedOut || outcome.code !== 0)
    throw new Error(
      'Review workspace HTTP verification failed: ' +
        JSON.stringify({ ...outcome, timedOut }),
    );
} finally {
  await stopProcess(server);
  await rm(temporary, { recursive: true, force: true });
}
