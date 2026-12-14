import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

if (existsSync('.env')) {
  process.loadEnvFile('.env');
}

export const env = process.env;
export const K6_IMAGE = 'grafana/k6:1.0.0';
export const API_CONTAINER = 'inventory-load-api';
export const API_PORT = env.LOAD_API_PORT ?? '3100';
export const CPUS = env.LOAD_API_CPUS ?? '1';
export const MEMORY = env.LOAD_API_MEMORY ?? '512m';
const FIXTURES = resolve('reports', 'load', 'fixtures.json');

export const run = (command, args, options = {}) =>
  execFileSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    ...options,
  }).trim();

export const logger = (prefix) => (message) => process.stdout.write(`[${prefix}] ${message}\n`);

export const composeNetwork = () => {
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

export const loadDatabaseUrl = () => {
  const url = new URL(env.LOAD_DATABASE_URL ?? '');
  if (!url.pathname.endsWith('_load')) {
    throw new Error('LOAD_DATABASE_URL must point to the *_load database (see .env.example)');
  }
  return url;
};

const containerDatabaseUrl = () => {
  const url = loadDatabaseUrl();
  url.hostname = 'postgres';
  url.port = '5432';
  return url.toString();
};

export const prepareRun = (kind) => {
  if (!existsSync(FIXTURES)) {
    throw new Error('reports/load/fixtures.json is missing: run npm run db:seed:load first');
  }
  const sha = run('git', ['rev-parse', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain', '--untracked-files=no']) !== '';
  const image = env.LOAD_IMAGE ?? `inventory-api:${sha}`;
  const imageCommit = image.split(':')[1] ?? sha;
  const startedAt = new Date().toISOString().replace(/[:.]/g, '-');
  const runDir = resolve('reports', kind, 'runs', `${startedAt}-${imageCommit.slice(0, 7)}`);
  mkdirSync(runDir, { recursive: true });
  return {
    sha,
    dirty,
    startedAt,
    runDir,
    image,
    imageCommit,
    network: composeNetwork(),
  };
};

export const startApi = ({ image, network, dockerArgs = [], command = [] }) => {
  removeApi();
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
    ...dockerArgs,
    image,
    ...command,
  ]);
};

export const stopApi = () =>
  spawnSync('docker', ['stop', '-t', '30', API_CONTAINER], { stdio: 'ignore' });

export const removeApi = () =>
  spawnSync('docker', ['rm', '-f', API_CONTAINER], { stdio: 'ignore' });

export const waitUntilReady = async () => {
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

export const assertVersion = async (expected) => {
  const { version } = await (await fetch(`http://127.0.0.1:${API_PORT}/version`)).json();
  if (version !== expected) {
    throw new Error(`/version is ${version}, expected ${expected}: rebuild with make image`);
  }
  return version;
};

const K6_GRACEFUL_STOP_SECONDS = 30;
export const REPEAT_SLACK_SECONDS = Number(env.LOAD_REPEAT_SLACK_SECONDS ?? 60);
export const CPU_CHECK_MAX_MS = Number(env.LOAD_CPU_CHECK_MAX_MS ?? 2500);
const CPU_CHECK_SCRIPT =
  'const s=performance.now();let x=0;for(let i=0;i<2e8;i++)x+=i;process.stdout.write(String(Math.round(performance.now()-s)))';

export const durationSeconds = (value) => {
  const match = /^(\d+)(ms|s|m)$/.exec(value);
  if (!match) {
    throw new Error(`Unsupported duration "${value}", expected e.g. 30s or 2m`);
  }
  const amount = Number(match[1]);
  return match[2] === 'm' ? amount * 60 : match[2] === 's' ? amount : amount / 1000;
};

export const checkCpu = (image, when) => {
  const elapsedMs = Number(
    run('docker', [
      'run',
      '--rm',
      '--cpus',
      CPUS,
      '--entrypoint',
      'node',
      image,
      '-e',
      CPU_CHECK_SCRIPT,
    ]),
  );
  if (!(elapsedMs <= CPU_CHECK_MAX_MS)) {
    throw new Error(
      `CPU check ${when}: the 2e8-iteration loop took ${elapsedMs} ms (limit ${CPU_CHECK_MAX_MS} ms); the host is throttled, so the results would not be comparable`,
    );
  }
  return elapsedMs;
};

export const runK6 = ({ network, runDir, profile, rate, duration, warmup, name }) => {
  const plannedSeconds =
    durationSeconds(warmup) +
    durationSeconds(duration) +
    K6_GRACEFUL_STOP_SECONDS +
    REPEAT_SLACK_SECONDS;
  const startedAt = performance.now();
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
      `DURATION=${duration}`,
      '-e',
      `WARMUP=${warmup}`,
      '-e',
      `PROFILE=${profile}`,
      '-e',
      `OUT=/out/${name}`,
      '/scripts/scenarios.js',
    ],
    { stdio: 'inherit' },
  );
  const wallSeconds = Math.round((performance.now() - startedAt) / 1000);
  if (wallSeconds > plannedSeconds) {
    throw new Error(
      `${name} took ${wallSeconds} s, planned at most ${plannedSeconds} s: the host was suspended or throttled, so the repeat is discarded`,
    );
  }
  return { ...JSON.parse(readFileSync(join(runDir, name), 'utf8')), wallSeconds };
};

export const ms = (value) => (value === null || value === undefined ? 'n/a' : value.toFixed(1));
