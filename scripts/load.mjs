import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  CPUS,
  K6_IMAGE,
  MEMORY,
  assertVersion,
  env,
  logger,
  ms,
  prepareRun,
  removeApi,
  runK6,
  startApi,
  waitUntilReady,
} from './lib/load-runner.mjs';

const RATES = (env.LOAD_RATES ?? '25,50,100').split(',').map(Number);
const HOT_RATE = Number(env.LOAD_HOT_RATE ?? 50);
const PROFILES = (env.LOAD_PROFILES ?? 'mixed,hot').split(',');
const REPEATS = Number(env.LOAD_REPEATS ?? 3);
const DURATION = env.LOAD_DURATION ?? '2m';
const WARMUP = env.LOAD_WARMUP ?? '30s';
const log = logger('load');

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
  const { sha, dirty, startedAt, runDir, image, network } = prepareRun('load');

  log(`starting ${image} (${CPUS} CPU, ${MEMORY}) on ${network}`);
  startApi({ image, network });
  try {
    await waitUntilReady();
    const version = await assertVersion(sha);
    log(`/version ${version}`);

    const plan = PROFILES.flatMap((profile) =>
      (profile === 'hot' ? [HOT_RATE] : RATES).map((rate) => ({ profile, rate })),
    );
    const results = [];
    for (const { profile, rate } of plan) {
      const summaries = [];
      for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
        log(`${profile} @ ${rate} rps, repeat ${repeat}/${REPEATS}`);
        summaries.push(
          runK6({
            network,
            runDir,
            profile,
            rate,
            duration: DURATION,
            warmup: WARMUP,
            name: `${profile}-${rate}rps-${repeat}.json`,
          }),
        );
      }
      results.push({ profile, rate, ...aggregate(summaries) });
    }

    const meta = { startedAt, version, dirty, image };
    writeFileSync(join(runDir, 'report.json'), JSON.stringify({ meta, results }, null, 2));
    const markdown = toMarkdown(meta, results);
    writeFileSync(join(runDir, 'report.md'), markdown);
    process.stdout.write(`\n${markdown}\nreport: ${runDir}\n`);
  } finally {
    removeApi();
  }
};

main().catch((err) => {
  process.stderr.write(`[load] ${err.message}\n`);
  removeApi();
  process.exit(1);
});
