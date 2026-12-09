import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

const env = process.env;
const K6_IMAGE = 'grafana/k6:1.0.0';
const API_CONTAINER = 'inventory-load-api';
const API_PORT = env.LOAD_API_PORT ?? '3100';
const FIXTURES = resolve('reports', 'load', 'fixtures.json');
const RATES = (env.LOAD_RATES ?? '25,50,100').split(',').map(Number);
const HOT_RATE = Number(env.LOAD_HOT_RATE ?? 50);
const PROFILES = (env.LOAD_PROFILES ?? 'mixed,hot').split(',');
const REPEATS = Number(env.LOAD_REPEATS ?? 3);
const DURATION = env.LOAD_DURATION ?? '2m';
const WARMUP = env.LOAD_WARMUP ?? '30s';
const CPUS = env.LOAD_API_CPUS ?? '1';
const MEMORY = env.LOAD_API_MEMORY ?? '512m';

const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  }).trim();

const log = (message) => process.stdout.write(`[load] ${message}\n`);

const composeNetwork = () => {
  const postgres = run('docker', ['compose', 'ps', '-q', 'postgres']);
  if (!postgres) {
    throw new Error('PostgreSQL is not running: docker compose up -d');
  }
  return run('docker', [
    'inspect',
    '-f',
    '{{range $name, $_ := .NetworkSettings.Networks}}{{$name}}{{end}}',
    postgres,
  ]);
};

const containerDatabaseUrl = () => {
  const url = new URL(env.LOAD_DATABASE_URL ?? '');
  if (!url.pathname.endsWith('_load')) {
    throw new Error('LOAD_DATABASE_URL must point to the *_load database (see .env.example)');
  }
  url.hostname = 'postgres';
  url.port = '5432';
  return url.toString();
};

const startApi = (image, network) => {
  spawnSync('docker', ['rm', '-f', API_CONTAINER], { stdio: 'ignore' });
  run('docker', [
    'run',
    '-d',
    '--name',
    API_CONTAINER,
    '--network',
    network,
    '--cpus',
    CPUS,
    '--memory',
    MEMORY,
    '-p',
    `${API_PORT}:3000`,
    '-e',
    `DATABASE_URL=${containerDatabaseUrl()}`,
    '-e',
    'LOG_LEVEL=info',
    image,
  ]);
};

const stopApi = () => spawnSync('docker', ['rm', '-f', API_CONTAINER], { stdio: 'ignore' });

const waitUntilReady = async () => {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const ready = await fetch(`http://127.0.0.1:${API_PORT}/ready`).then(
      (response) => response.ok,
      () => false,
    );
    if (ready) {
      return;
    }
    await sleep(1000);
  }
  throw new Error(`API did not become ready: docker logs ${API_CONTAINER}`);
};

const runK6 = ({ network, runDir, profile, rate, repeat }) => {
  const name = `${profile}-${rate}rps-${repeat}.json`;
  execFileSync(
    'docker',
    [
      'run',
      '--rm',
      '--network',
      network,
      '-v',
      `${resolve('reports', 'load')}:/data:ro`,
      '-v',
      `${resolve('load')}:/scripts:ro`,
      '-v',
      `${runDir}:/out`,
      K6_IMAGE,
      'run',
      '--quiet',
      '--no-color',
      '-e',
      `BASE_URL=http://${API_CONTAINER}:3000`,
      '-e',
      `RATE=${rate}`,
      '-e',
      `DURATION=${DURATION}`,
      '-e',
      `WARMUP=${WARMUP}`,
      '-e',
      `PROFILE=${profile}`,
      '-e',
      `OUT=/out/${name}`,
      '/scripts/scenarios.js',
    ],
    { stdio: 'inherit' },
  );
  return JSON.parse(readFileSync(join(runDir, name), 'utf8'));
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

const aggregate = (summaries) => {
  const series = (pick) => summaries.map(pick).filter((value) => value !== null);
  const combine = (pick) => {
    const runs = series(pick);
    if (runs.length === 0) {
      return null;
    }
    const p95 = runs.map((r) => r.p95);
    return {
      requests: runs.reduce((sum, r) => sum + r.requests, 0),
      rps: median(runs.map((r) => r.rps)),
      errorRate: Math.max(...runs.map((r) => r.errorRate)),
      dropped: runs.reduce((sum, r) => sum + r.dropped, 0),
      p50: median(runs.map((r) => r.p50)),
      p95: median(p95),
      p95Min: Math.min(...p95),
      p95Max: Math.max(...p95),
      p99: median(runs.map((r) => r.p99)),
    };
  };
  const scenarioNames = Object.keys(summaries[0].scenarios);
  return {
    overall: combine((s) => s.overall),
    scenarios: Object.fromEntries(
      scenarioNames.map((name) => [name, combine((s) => s.scenarios[name])]),
    ),
  };
};

const ms = (value) => value.toFixed(1);

const toMarkdown = (meta, results) => {
  const lines = [
    `# Load run ${meta.startedAt}`,
    '',
    `- version (/version): \`${meta.version}\`${meta.dirty ? ' (working tree dirty)' : ''}`,
    `- API: \`${meta.image}\`, --cpus=${CPUS}, --memory=${MEMORY}, LOG_LEVEL=info`,
    `- k6 \`${K6_IMAGE}\`, constant-arrival-rate, warmup ${WARMUP}, measured ${DURATION}, repeats ${REPEATS}`,
    '- p50/p95/p99: median of repeats; p95 range: min-max of repeats; errors: worst repeat; dropped: iterations k6 could not start (saturation), sum of repeats',
    '',
    '| Profile | Target RPS | Scenario | Requests | RPS | p50 ms | p95 ms | p95 range ms | p99 ms | Errors | Dropped |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const result of results) {
    const rows = [['all', result.overall], ...Object.entries(result.scenarios)];
    for (const [name, r] of rows) {
      if (r) {
        lines.push(
          `| ${result.profile} | ${result.rate} | ${name} | ${r.requests} | ${r.rps.toFixed(1)} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p95Min)}-${ms(r.p95Max)} | ${ms(r.p99)} | ${(r.errorRate * 100).toFixed(2)}% | ${r.dropped} |`,
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
};

const main = async () => {
  if (!existsSync(FIXTURES)) {
    throw new Error('reports/load/fixtures.json is missing: run npm run db:seed:load first');
  }
  const sha = run('git', ['rev-parse', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=no']) !== '';
  const image = env.LOAD_IMAGE ?? `inventory-api:${sha}`;
  const network = composeNetwork();
  const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = resolve('reports', 'load', 'runs', `${startedAt}-${sha.slice(0, 7)}`);
  mkdirSync(runDir, { recursive: true });

  log(`starting ${image} (${CPUS} CPU, ${MEMORY}) on ${network}`);
  startApi(image, network);
  try {
    await waitUntilReady();
    const { version } = await (await fetch(`http://127.0.0.1:${API_PORT}/version`)).json();
    if (version !== sha) {
      throw new Error(`/version is ${version}, expected HEAD ${sha}: rebuild with make image`);
    }
    log(`/version ${version}`);

    const plan = PROFILES.flatMap((profile) =>
      (profile === 'hot' ? [HOT_RATE] : RATES).map((rate) => ({ profile, rate })),
    );
    const results = [];
    for (const { profile, rate } of plan) {
      const summaries = [];
      for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
        log(`${profile} @ ${rate} rps, repeat ${repeat}/${REPEATS}`);
        summaries.push(runK6({ network, runDir, profile, rate, repeat }));
      }
      results.push({ profile, rate, ...aggregate(summaries) });
    }

    const meta = { startedAt, version, dirty, image };
    writeFileSync(join(runDir, 'report.json'), JSON.stringify({ meta, results }, null, 2));
    const markdown = toMarkdown(meta, results);
    writeFileSync(join(runDir, 'report.md'), markdown);
    process.stdout.write(`\n${markdown}\nreport: ${runDir}\n`);
  } finally {
    stopApi();
  }
};

main().catch((err) => {
  process.stderr.write(`[load] ${err.message}\n`);
  stopApi();
  process.exit(1);
});
