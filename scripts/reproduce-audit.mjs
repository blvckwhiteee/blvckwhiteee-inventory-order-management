/* global process, console, URL */
/**
 * Reproduces the audit findings from DEFENSE-task2.md on the real commits.
 *
 * For each finding it checks out a temporary git worktree and runs one test:
 *   before: the commit before the fix (+ the test or file from the fix commit) -> must FAIL;
 *   after:  the fix commit itself                                             -> must PASS.
 * Tests run against a fresh database "<TEST_DATABASE_URL db>_audit", so neither
 * DATABASE_URL nor TEST_DATABASE_URL data is touched.
 *
 * Usage: npm run audit:repro            (all findings)
 *        npm run audit:repro -- 2       (one finding)
 * Needs: docker compose up -d, TEST_DATABASE_URL in .env or the environment.
 */
import { execFileSync, execSync, spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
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
  },
  2: {
    title: 'ACID: overselling, duplicate Idempotency-Key, partial decrement',
    before: {
      commit: 'beff46d',
      overlay: { from: '49eabf8', files: ['test-db/transactions.db.test.ts'] },
    },
    after: { commit: '49eabf8' },
    test: 'test-db/transactions.db.test.ts',
  },
  3: {
    title: 'DB failures: unknown user (FK) answered with 500',
    before: {
      commit: '49eabf8',
      overlay: { from: 'd4df562', files: ['test-db/errors.db.test.ts'] },
    },
    after: { commit: 'd4df562' },
    test: 'test-db/errors.db.test.ts',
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

  const args = [
    nodeBin('vitest', 'vitest.mjs'),
    'run',
    '--dir',
    'test-db',
    '--no-file-parallelism',
    finding.test,
  ];
  if (finding.filter) {
    args.push('-t', finding.filter);
  }
  const result = spawnSync(process.execPath, args, { cwd: worktree, env, encoding: 'utf8' });
  const output = `${result.stdout}\n${result.stderr}`;
  const summary = output.match(/Tests\s+(.+?)\s*\(\d+\)/)?.[1] ?? 'no summary';
  const failures = [...output.matchAll(/^\s*×\s+(.+?)(?:\s+\d+ms)?$/gm)].map((match) =>
    match[1].trim(),
  );
  const assertions = [...output.matchAll(/^AssertionError: (.+)$/gm)].map((match) =>
    match[1].trim(),
  );
  return { passed: result.status === 0, summary, failures, assertions };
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
    const reproduced = !before.passed && after.passed;
    console.log(
      `  => ${reproduced ? 'REPRODUCED: fails before the fix, passes after' : 'NOT REPRODUCED'}`,
    );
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
