import { cp, mkdtemp, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electron from 'electron';
import { buildCheck, stopProcess, waitForReady } from '../testRuntime.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const project = resolve(appRoot, '..');
const temporary = await mkdtemp('/private/tmp/wiki-navigation-ui-');
const product = join(temporary, 'product');
await cp(join(appRoot, 'out'), join(product, 'out'), { recursive: true });
const server = spawn(
  join(project, '.venv/bin/python'),
  ['-u', join(appRoot, 'tests/poc-ui/server.py'), join(temporary, 'server')],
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
    timeoutMessage: () => 'Isolated server startup timeout',
    stoppedMessage: () => serverError || 'Isolated server stopped',
  });
  await buildCheck({
    appRoot,
    entry: 'tests/navigation/verify.ts',
    outDir: temporary,
  });
  for (const phase of ['verify']) {
    const child = spawn(electron, [join(temporary, 'verify.mjs')], {
      cwd: appRoot,
      env: {
        ...process.env,
        WIKI_UI_TEST_PHASE: phase,
        WIKI_UI_TEST_URL: url,
        WIKI_UI_TEST_ROOT: temporary,
        WIKI_UI_APP_ROOT: product,
        WIKI_CLIENT_ROOT: project,
        WIKI_PYTHON: join(project, '.venv/bin/python'),
        ELECTRON_RUN_AS_NODE: '',
      },
      stdio: 'inherit',
    });
    const code = await new Promise((done) => child.once('exit', done));
    if (code !== 0)
      throw new Error(`Navigation checks failed (${phase}: ${code})`);
  }
} finally {
  await stopProcess(server);
  await rm(temporary, { recursive: true, force: true });
}
