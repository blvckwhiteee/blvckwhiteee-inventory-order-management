/* global process, console, URL */
/**
 * Reproduces the audit findings from DEFENSE-task2.md on the real commits.
 *
 * For each finding it checks out a temporary git worktree and runs one test:
 *   before: the commit before the fix (+ the test or file from the fix commit) -> exactly
 *           the tests listed in expectFailing must fail, nothing else;
 *   after:  the fix commit itself                                             -> must PASS.
 * Tests run against a fresh database "<TEST_DATABASE_URL db>_audit", so neither
 * DATABASE_URL nor TEST_DATABASE_URL data is touched.
 *
 * Usage: npm run audit:repro            (all findings)
 *        npm run audit:repro -- 2       (one finding)
 * Needs: docker compose up -d, TEST_DATABASE_URL in .env or the environment.
 */
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';

const FINDINGS = {
  1: {
    title: 'N+1 in GET /orders',
    before: {
      commit: '9b407d2',
      overlay: { from: 'beff46d', files: ['src/modules/orders/orders.prisma-repository.ts'] },
      note: 'DB query logging was added in the fix commit, so the V1 repository from beff46d is run on 9b407d2',
    },
    after: { commit: '9b407d2' },
    test: 'test-db/query-logging.db.test.ts',
    filter: 'one DB operation',
    expectFailing: [
      'GET /orders loads orders with items in one DB operation regardless of order count',
    ],
  },
  2: {
    title: 'ACID: overselling, duplicate Idempotency-Key, partial decrement',
    before: {
      commit: 'beff46d',
      overlay: { from: '49eabf8', files: ['test-db/transactions.db.test.ts'] },
    },
    after: { commit: '49eabf8' },
    test: 'test-db/transactions.db.test.ts',
    expectFailing: [
      'never oversells when many orders compete for the same stock',
      'creates exactly one order for concurrent requests with the same Idempotency-Key',
      'rolls back all decrements when one item of the order is short',
    ],
  },
  3: {
    title: 'DB failures: unknown user (FK) answered with 500',
    before: {
      commit: '49eabf8',
      overlay: { from: 'd4df562', files: ['test-db/errors.db.test.ts'] },
    },
    after: { commit: 'd4df562' },
    test: 'test-db/errors.db.test.ts',
    expectFailing: ['maps a foreign key violation for an unknown user to 404 USER_NOT_FOUND'],
  },
};

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}
const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) {
  console.error('TEST_DATABASE_URL is not set (see .env.example)');
  process.exit(1);
}

const auditUrl = new URL(testUrl);
const auditDb = `${auditUrl.pathname.slice(1)}_audit`;
auditUrl.pathname = `/${auditDb}`;
const adminUrl = new URL(testUrl);
adminUrl.pathname = '/postgres';
adminUrl.search = '';

const worktree = join(tmpdir(), 'inventory-order-audit-repro');
const git = (...args) => execFileSync('git', args, { stdio: 'pipe' }).toString().trim();
const inWorktree = (...args) => git('-C', worktree, ...args);
const env = { ...process.env, DATABASE_URL: auditUrl.toString(), NO_COLOR: '1', FORCE_COLOR: '0' };
const nodeBin = (...parts) => join(worktree, 'node_modules', ...parts);

const admin = async (sql) => {
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  await client.query(sql);
  await client.end();
};

const resetAuditDatabase = async () => {
  await admin(`DROP DATABASE IF EXISTS "${auditDb}" WITH (FORCE)`);
  await admin(`CREATE DATABASE "${auditDb}"`);
};

const removeWorktree = () => {
  spawnSync('git', ['worktree', 'remove', '--force', worktree], { stdio: 'ignore' });
  rmSync(worktree, { recursive: true, force: true });
  spawnSync('git', ['worktree', 'prune'], { stdio: 'ignore' });
};

const runPhase = async (finding, phase) => {
  const { commit, overlay } = finding[phase];
  inWorktree('checkout', '--force', '--detach', commit);
  inWorktree('clean', '-fdq');
  if (overlay) {
    inWorktree('checkout', overlay.from, '--', ...overlay.files);
  }
  execFileSync(process.execPath, [nodeBin('prisma', 'build', 'index.js'), 'generate'], {
    cwd: worktree,
    env,
    stdio: 'ignore',
  });
  await resetAuditDatabase();
  execFileSync(process.execPath, [nodeBin('prisma', 'build', 'index.js'), 'migrate', 'deploy'], {
    cwd: worktree,
    env,
    stdio: 'ignore',
  });

  // The JSON reporter lists every test with its status; console output does not
  // reliably print a line per failed test.
  const reportFile = join(worktree, 'vitest-report.json');
  rmSync(reportFile, { force: true });
  const args = [
    nodeBin('vitest', 'vitest.mjs'),
    'run',
    '--dir',
    'test-db',
    '--no-file-parallelism',
    '--reporter=json',
    `--outputFile=${reportFile}`,
    finding.test,
  ];
  if (finding.filter) {
    args.push('-t', finding.filter);
  }
  const result = spawnSync(process.execPath, args, { cwd: worktree, env, encoding: 'utf8' });
  if (!existsSync(reportFile)) {
    return {
      passed: false,
      summary: 'no report',
      failures: [`vitest did not run: ${result.stderr.trim().split('\n')[0]}`],
      assertions: [],
    };
  }

  const report = JSON.parse(readFileSync(reportFile, 'utf8'));
  const tests = report.testResults.flatMap((file) => file.assertionResults);
  const failed = tests.filter((test) => test.status === 'failed');
  // A file that fails to load (import error, wrong constructor) has no failed
  // tests but must still count as an unexpected failure.
  const suiteErrors = report.testResults
    .filter(
      (file) =>
        file.status === 'failed' && file.assertionResults.every((t) => t.status !== 'failed'),
    )
    .map((file) => `suite error: ${file.message.split('\n')[0]}`);
  const count = (status) => tests.filter((test) => test.status === status).length;
  return {
    passed: result.status === 0,
    summary: `${count('failed')} failed | ${count('passed')} passed | ${count('skipped') + count('pending')} skipped`,
    failures: [...failed.map((test) => test.title), ...suiteErrors],
    assertions: failed.map((test) => (test.failureMessages[0] ?? '').split('\n')[0]),
  };
};

/**
 * Strict verdict: before the fix exactly the expected tests fail (and nothing
 * else, e.g. an import error or a changed constructor), after the fix all pass.
 */
const judge = (finding, before, after) => {
  const unexpected = before.failures.filter((name) => !finding.expectFailing.includes(name));
  const missing = finding.expectFailing.filter((name) => !before.failures.includes(name));
  if (before.passed || unexpected.length > 0 || missing.length > 0) {
    const details = [
      before.passed ? 'nothing failed before the fix' : '',
      ...unexpected.map((name) => `unexpected failure: ${name}`),
      ...missing.map((name) => `expected to fail but did not: ${name}`),
    ].filter(Boolean);
    return {
      reproduced: false,
      text: `NOT REPRODUCED (unexpected failure)\n     ${details.join('\n     ')}`,
    };
  }
  if (!after.passed) {
    return { reproduced: false, text: 'NOT REPRODUCED (tests still fail after the fix)' };
  }
  return {
    reproduced: true,
    text: `REPRODUCED: exactly the ${finding.expectFailing.length} expected test(s) fail before the fix, all pass after`,
  };
};

const describeOverlay = ({ commit, overlay }) =>
  overlay ? `${commit} + ${overlay.files.join(', ')} from ${overlay.from}` : commit;

const main = async () => {
  const selected = process.argv[2] ? [process.argv[2]] : Object.keys(FINDINGS);
  removeWorktree();
  git('worktree', 'add', '--detach', worktree, FINDINGS[selected[0]].before.commit);
  console.log(`worktree: ${worktree}\ninstalling dependencies (npm ci)...`);
  execSync('npm ci --no-audit --no-fund', { cwd: worktree, stdio: 'ignore' });

  let ok = true;
  for (const id of selected) {
    const finding = FINDINGS[id];
    console.log(`\n#${id} ${finding.title}`);
    if (finding.before.note) {
      console.log(`  note: ${finding.before.note}`);
    }
    const before = await runPhase(finding, 'before');
    console.log(`  before (${describeOverlay(finding.before)}): ${before.summary}`);
    before.failures.forEach((line) => console.log(`    x ${line}`));
    before.assertions.forEach((line) => console.log(`      ${line}`));
    const after = await runPhase(finding, 'after');
    console.log(`  after  (${describeOverlay(finding.after)}): ${after.summary}`);
    const verdict = judge(finding, before, after);
    console.log(`  => ${verdict.text}`);
    const reproduced = verdict.reproduced;
    ok &&= reproduced;
  }

  removeWorktree();
  await admin(`DROP DATABASE IF EXISTS "${auditDb}" WITH (FORCE)`);
  process.exit(ok ? 0 : 1);
};

main().catch((error) => {
  console.error(error);
  removeWorktree();
  process.exit(1);
});
