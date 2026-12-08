/* global process, console */
/**
 * `make test`: the whole test pyramid with an isolated, disposable PostgreSQL.
 *
 *   1. docker compose -p inventory-test up -d   (POSTGRES_PORT=5456, not the dev DB)
 *   2. wait until PostgreSQL accepts TCP connections (pg_isready -h 127.0.0.1)
 *   3. npx prisma migrate deploy
 *   4. unit + API (test/) -> integration (test-db/) -> E2E (test-e2e/)
 *   5. docker compose -p inventory-test down -v   ALWAYS, even if a step failed
 *
 * Exits with the exit code of the first failed step (0 when everything passed).
 */
import { spawnSync } from 'node:child_process';

const PROJECT = 'inventory-test';
const PORT = process.env.TEST_POSTGRES_PORT ?? '5456';
const DB_BASE = `postgresql://admin:password@localhost:${PORT}`;

const env = {
  ...process.env,
  POSTGRES_PORT: PORT,
  DATABASE_URL: `${DB_BASE}/inventory_db?schema=public`,
  TEST_DATABASE_URL: `${DB_BASE}/inventory_test?schema=public`,
  PRISMA_HIDE_UPDATE_MESSAGE: '1',
};

const run = (label, command) => {
  console.log(`\n=== ${label}: ${command}`);
  const result = spawnSync(command, { env, stdio: 'inherit', shell: true });
  return result.status ?? 1;
};

const compose = (args) => `docker compose -p ${PROJECT} ${args}`;

const waitForPostgres = () => {
  console.log('\n=== wait for PostgreSQL (pg_isready over TCP)');
  for (let attempt = 1; attempt <= 60; attempt += 1) {
    const ready = spawnSync(compose('exec -T postgres pg_isready -h 127.0.0.1 -U admin'), {
      env,
      stdio: 'ignore',
      shell: true,
    });
    if (ready.status === 0) {
      console.log(`PostgreSQL is ready (attempt ${attempt})`);
      return 0;
    }
    spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 1000)']);
  }
  console.error('PostgreSQL did not become ready within 60 s');
  return 1;
};

const steps = [
  ['start isolated PostgreSQL', () => run('docker', compose('up -d'))],
  ['wait for PostgreSQL', waitForPostgres],
  ['migrations', () => run('migrate', 'npx prisma migrate deploy')],
  ['unit + API tests', () => run('unit', 'npm run test')],
  ['integration tests', () => run('integration', 'npm run test:integration')],
  ['e2e tests', () => run('e2e', 'npm run test:e2e')],
];

let exitCode = 0;
let failedStep = '';
try {
  for (const [name, step] of steps) {
    exitCode = step();
    if (exitCode !== 0) {
      failedStep = name;
      break;
    }
  }
} finally {
  run('teardown', compose('down -v'));
}

console.log(
  exitCode === 0
    ? '\nmake test: all test levels passed'
    : `\nmake test: FAILED at "${failedStep}" (exit code ${exitCode})`,
);
process.exit(exitCode);
