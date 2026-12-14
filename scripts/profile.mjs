import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import pg from 'pg';
import { summarizeCpuProfile } from './lib/cpu-profile.mjs';
import {
  API_CONTAINER,
  CPUS,
  K6_IMAGE,
  MEMORY,
  assertVersion,
  checkCpu,
  durationSeconds,
  env,
  loadDatabaseUrl,
  logger,
  ms,
  prepareRun,
  removeApi,
  run,
  runK6,
  startApi,
  stopApi,
  waitUntilReady,
} from './lib/load-runner.mjs';

const RATE = Number(env.PROFILE_RATE ?? 25);
const DURATION = env.PROFILE_DURATION ?? '1m';
const WARMUP = env.PROFILE_WARMUP ?? '20s';
const PROFILE_NAME = 'api.cpuprofile';
const log = logger('profile');

const MEBIBYTES = { B: 1 / 1048576, KiB: 1 / 1024, MiB: 1, GiB: 1024 };

const parseMemory = (value) => {
  const match = /^([\d.]+)\s*([KMG]?i?B)/.exec(value.trim());
  return match ? Number(match[1]) * (MEBIBYTES[match[2]] ?? 1) : 0;
};

const sampleStats = (containers) => {
  const samples = [];
  const child = spawn('docker', ['stats', '--format', '{{json .}}', ...containers]);
  let buffer = '';
  child.stdout.on('data', (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const json = /\{.*\}/.exec(line);
      if (!json) {
        continue;
      }
      const row = JSON.parse(json[0]);
      samples.push({
        name: row.Name,
        cpu: Number.parseFloat(row.CPUPerc),
        memMiB: parseMemory(row.MemUsage.split('/')[0]),
      });
    }
  });
  return {
    stop: () => {
      child.kill();
      return samples;
    },
  };
};

const statsOf = (samples, name) => {
  const rows = samples.filter((sample) => sample.name === name && sample.cpu > 0);
  if (rows.length === 0) {
    return null;
  }
  const cpu = rows.map((row) => row.cpu);
  return {
    samples: rows.length,
    cpuAvg: cpu.reduce((sum, value) => sum + value, 0) / cpu.length,
    cpuMax: Math.max(...cpu),
    memMaxMiB: Math.max(...rows.map((row) => row.memMiB)),
  };
};

const TOP_STATEMENTS = `
  SELECT calls, total_exec_time AS "totalMs", mean_exec_time AS "meanMs", rows,
         left(regexp_replace(query, '\\s+', ' ', 'g'), 160) AS query
    FROM pg_stat_statements
   WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
     AND query NOT ILIKE '%pg_stat_statements%'
   ORDER BY total_exec_time DESC
   LIMIT 12`;

const percent = (value) => `${(value * 100).toFixed(1)}%`;

const toMarkdown = ({ meta, k6, api, db, statements, cpu, balance }) => {
  const lines = [
    `# Profile run ${meta.startedAt}`,
    '',
    `- version (/version): \`${meta.version}\`${meta.dirty ? ' (working tree dirty)' : ''}`,
    `- API: \`${meta.image}\` with \`node --cpu-prof\`, --cpus=${CPUS}, --memory=${MEMORY}, LOG_LEVEL=info`,
    `- load: k6 \`${K6_IMAGE}\`, mixed profile @ ${RATE} rps, warmup run ${WARMUP}, measured ${DURATION}`,
    `- CPU check (2e8-iteration loop in the API image): before ${meta.cpu.before} ms, after ${meta.cpu.after} ms`,
    `- result: ${k6.overall.requests} req, ${k6.overall.rps.toFixed(1)} rps, avg ${ms(k6.overall.avg)} ms, p50 ${ms(k6.overall.p50)} ms, p95 ${ms(k6.overall.p95)} ms, p99 ${ms(k6.overall.p99)} ms, ok ${k6.overall.outcomes.ok}, 5xx ${k6.overall.outcomes.server_error}, no response ${k6.overall.outcomes.no_response}, dropped ${k6.overall.dropped} (latency over successful responses)`,
    '',
    '## CPU vs waiting (per request, measured phase)',
    '',
    '| Avg latency ms | API CPU ms | DB execution ms | Rest (queueing, I/O, pool) ms |',
    '| --- | --- | --- | --- |',
    `| ${ms(balance.latencyMs)} | ${ms(balance.apiCpuMs)} | ${ms(balance.dbMs)} | ${ms(balance.restMs)} |`,
    '',
    '## Containers (docker stats during the measured phase)',
    '',
    '| Container | Samples | CPU avg | CPU max | Memory max MiB |',
    '| --- | --- | --- | --- | --- |',
    ...[
      ['api', api],
      ['postgres', db],
    ]
      .filter(([, stats]) => stats)
      .map(
        ([name, s]) =>
          `| ${name} | ${s.samples} | ${s.cpuAvg.toFixed(1)}% | ${s.cpuMax.toFixed(1)}% | ${s.memMaxMiB.toFixed(1)} |`,
      ),
    '',
    '## Top statements (pg_stat_statements, measured phase)',
    '',
    '| Calls | Total ms | Mean ms | Rows | Query |',
    '| --- | --- | --- | --- | --- |',
    ...statements.map(
      (s) =>
        `| ${s.calls} | ${ms(s.totalMs)} | ${s.meanMs.toFixed(2)} | ${s.rows} | \`${s.query.replace(/\|/g, '\\|')}\` |`,
    ),
    '',
    `## CPU profile: self time by category (${cpu.samples} samples, ${ms(cpu.totalMs)} ms incl. warmup)`,
    '',
    '| Category | Self ms | Share |',
    '| --- | --- | --- |',
    ...cpu.categories.map((c) => `| ${c.name} | ${ms(c.selfMs)} | ${percent(c.share)} |`),
    '',
    '## CPU profile: top functions by self time',
    '',
    '| Function | Self ms | Share |',
    '| --- | --- | --- |',
    ...cpu.functions.map(
      (f) => `| \`${f.name.replace(/\|/g, '\\|')}\` | ${ms(f.selfMs)} | ${percent(f.share)} |`,
    ),
  ];
  return `${lines.join('\n')}\n`;
};

const main = async () => {
  const { imageCommit, dirty, startedAt, runDir, image, network } = prepareRun('profile');
  const cpuBefore = checkCpu(image, 'before the run');
  log(`CPU check before the run: ${cpuBefore} ms`);
  chmodSync(runDir, 0o777);
  const postgresContainer = run('docker', ['compose', 'ps', '--format', '{{.Name}}', 'postgres']);

  const db = new pg.Client({ connectionString: loadDatabaseUrl().toString() });
  await db.connect();
  try {
    await db.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');

    log(`starting ${image} with --cpu-prof (${CPUS} CPU, ${MEMORY})`);
    startApi({
      image,
      network,
      dockerArgs: ['-v', `${runDir}:/prof`, '--entrypoint', 'node'],
      command: [
        '--cpu-prof',
        '--cpu-prof-dir=/prof',
        `--cpu-prof-name=${PROFILE_NAME}`,
        'dist/src/index.js',
      ],
    });
    await waitUntilReady();
    const version = await assertVersion(imageCommit);
    log(`/version ${version}`);

    log(`warmup run ${WARMUP} @ ${RATE} rps`);
    runK6({
      network,
      runDir,
      profile: 'mixed',
      rate: RATE,
      duration: WARMUP,
      warmup: '0s',
      name: 'k6-warmup.json',
    });

    await db.query('SELECT pg_stat_statements_reset()');
    const sampler = sampleStats([API_CONTAINER, postgresContainer]);
    log(`measured run ${DURATION} @ ${RATE} rps`);
    const k6 = runK6({
      network,
      runDir,
      profile: 'mixed',
      rate: RATE,
      duration: DURATION,
      warmup: '0s',
      name: 'k6-measured.json',
    });
    const samples = sampler.stop();
    const statements = (await db.query(TOP_STATEMENTS)).rows.map((row) => ({
      ...row,
      calls: Number(row.calls),
      rows: Number(row.rows),
    }));
    const dbTotalMs = Number(
      (
        await db.query(
          `SELECT coalesce(sum(total_exec_time), 0) AS total FROM pg_stat_statements
            WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
              AND query NOT ILIKE '%pg_stat_statements%'`,
        )
      ).rows[0].total,
    );

    const cpuAfter = checkCpu(image, 'after the run');
    log(`CPU check after the run: ${cpuAfter} ms`);
    log('stopping the API (SIGTERM) to flush the CPU profile');
    stopApi();
    const profilePath = join(runDir, PROFILE_NAME);
    if (!existsSync(profilePath)) {
      throw new Error(`CPU profile was not written: ${profilePath}`);
    }
    const cpu = summarizeCpuProfile(JSON.parse(readFileSync(profilePath, 'utf8')));

    const api = statsOf(samples, API_CONTAINER);
    const postgres = statsOf(samples, postgresContainer);
    const requests = k6.overall.requests;
    const apiCpuMs = api ? ((api.cpuAvg / 100) * durationSeconds(DURATION) * 1000) / requests : 0;
    const dbMs = dbTotalMs / requests;
    const latencyMs = k6.overall.avg ?? 0;
    const balance = {
      latencyMs,
      apiCpuMs,
      dbMs,
      restMs: Math.max(0, latencyMs - apiCpuMs - dbMs),
    };

    const meta = { startedAt, version, dirty, image, cpu: { before: cpuBefore, after: cpuAfter } };
    const report = { meta, k6, api, db: postgres, statements, cpu, balance };
    writeFileSync(join(runDir, 'report.json'), JSON.stringify(report, null, 2));
    const markdown = toMarkdown(report);
    writeFileSync(join(runDir, 'report.md'), markdown);
    process.stdout.write(
      `\n${markdown}\nreport: ${runDir}\nCPU profile (open in Chrome DevTools > Performance): ${profilePath}\n`,
    );
  } finally {
    await db.end();
    removeApi();
  }
};

main().catch((err) => {
  process.stderr.write(`[profile] ${err.message}\n`);
  removeApi();
  process.exit(1);
});
