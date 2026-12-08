/* global process, console, setTimeout */
/**
 * `make test`: full check plus the whole test pyramid on a disposable PostgreSQL.
 *
 *   0. preflight: node_modules must exist (run `npm ci` first)
 *   1. lint, build
 *   2. docker compose -p inventory-test up -d   (POSTGRES_PORT=5456, not the dev DB)
 *   3. wait until PostgreSQL accepts TCP connections (pg_isready -h 127.0.0.1)
 *   4. unit + API with coverage thresholds (test/) -> integration (test-db/) -> E2E (test-e2e/)
 *   5. docker compose -p inventory-test down -v   ALWAYS: after success, failure,
 *      or Ctrl+C / SIGTERM
 *
 * No separate `prisma migrate deploy` step: test-db/global-setup.ts and
 * test-e2e/global-setup.ts create and migrate their own databases.
 *
 * Exit code: the first failed step's code, 130 when interrupted, 0 on success.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

const PROJECT = 'inventory-test';
const PORT = process.env.TEST_POSTGRES_PORT ?? '5456';
const DB_BASE = `postgresql://admin:password@localhost:${PORT}`;

const env = {
  ...process.env,
  POSTGRES_PORT: PORT,
  TEST_DATABASE_URL: `${DB_BASE}/inventory_test?schema=public`,
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
};

let interruptedBy = null;
let currentChild = null;

const onSignal = (signal) => {
  if (interruptedBy) {
    return;
  }
  interruptedBy = signal;
  console.error(
    `\n${signal} received: stopping the current step and removing the test database...`,
  );
  currentChild?.kill(signal);
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

/** Runs a shell command asynchronously, so signal handlers keep working. */
const run = (label, command, { quiet = false } = {}) =>
  new Promise((resolve) => {
    if (!quiet) {
      console.log(`\n=== ${label}: ${command}`);
    }
    const child = spawn(command, { env, stdio: quiet ? 'ignore' : 'inherit', shell: true });
    currentChild = child;
    child.on('error', () => resolve(1));
    child.on('exit', (code) => {
      currentChild = null;
      resolve(code ?? 1);
    });
  });

const compose = (args) => `docker compose -p ${PROJECT} ${args}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const preflight = async () => {
  if (!existsSync('node_modules')) {
    console.error('node_modules not found: run `npm ci` first, then `make test`.');
    return 1;
  }
  return 0;
};

const waitForPostgres = async () => {
  console.log('\n=== wait for PostgreSQL (pg_isready over TCP)');
  for (let attempt = 1; attempt <= 60 && !interruptedBy; attempt += 1) {
    const code = await run('', compose('exec -T postgres pg_isready -h 127.0.0.1 -U admin'), {
      quiet: true,
    });
    if (code === 0) {
      console.log(`PostgreSQL is ready (attempt ${attempt})`);
      return 0;
    }
    await sleep(1000);
  }
  console.error('PostgreSQL did not become ready within 60 s');
  return 1;
};

const steps = [
  ['preflight', preflight],
  ['lint', () => run('lint', 'npm run lint')],
  ['build', () => run('build', 'npm run build')],
  ['start isolated PostgreSQL', () => run('docker', compose('up -d'))],
  ['wait for PostgreSQL', waitForPostgres],
  // test/ with branch/line thresholds for the critical logic (fails the run below them)
  [
    'unit + API tests with coverage',
    () => run('unit + API + coverage', 'npm run test:coverage:all'),
  ],
  ['OrdersService 100% coverage', () => run('unit coverage', 'npm run test:coverage')],
  ['integration tests', () => run('integration', 'npm run test:integration')],
  ['e2e tests', () => run('e2e', 'npm run test:e2e')],
];

let exitCode = 0;
let failedStep = '';
try {
  for (const [name, step] of steps) {
    exitCode = await step();
    if (interruptedBy) {
      exitCode = 130;
      failedStep = `${name} (interrupted by ${interruptedBy})`;
      break;
    }
    if (exitCode !== 0) {
      failedStep = name;
      break;
    }
  }
} finally {
  await run('teardown', compose('down -v'));
}

console.log(
  exitCode === 0
    ? '\nmake test: all checks and test levels passed'
    : `\nmake test: FAILED at "${failedStep}" (exit code ${exitCode})`,
);
process.exit(exitCode);
