import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import {
  CPUS,
  CPU_CHECK_MAX_MS,
  K6_IMAGE,
  MEMORY,
  REPEAT_SLACK_SECONDS,
  assertVersion,
  checkCpu,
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

const BUDGET = {
  rate: Number(env.LOAD_BUDGET_RATE ?? 50),
  p95: Number(env.LOAD_BUDGET_P95 ?? 200),
  p99: Number(env.LOAD_BUDGET_P99 ?? 500),
  failedShare: Number(env.LOAD_BUDGET_FAILED ?? 0.01),
};

const checkBudget = (results) => {
  const result = results.find((r) => r.profile === 'mixed' && r.rate === BUDGET.rate);
  if (!result) {
    return { status: 'SKIPPED', lines: [`mixed @ ${BUDGET.rate} rps was not run`] };
  }
  const r = result.overall;
  const attempted = r.requests + r.dropped;
  const failedShare = attempted > 0 ? (attempted - r.ok) / attempted : 1;
  const checks = [
    [`p95 ${ms(r.p95)} ms <= ${BUDGET.p95} ms`, r.p95 !== null && r.p95 <= BUDGET.p95],
    [`p99 ${ms(r.p99)} ms <= ${BUDGET.p99} ms`, r.p99 !== null && r.p99 <= BUDGET.p99],
    [
      `failed ${(failedShare * 100).toFixed(2)}% (5xx, 4xx, no response, dropped) < ${BUDGET.failedShare * 100}%`,
      failedShare < BUDGET.failedShare,
    ],
  ];
  return {
    status: checks.every(([, ok]) => ok) ? 'PASS' : 'FAIL',
    lines: checks.map(([text, ok]) => `${ok ? 'ok  ' : 'FAIL'} ${text}`),
  };
};

const budgetMarkdown = (budget) =>
  [
    `## Budget (spec-task5.md §3, mixed @ ${BUDGET.rate} rps): ${budget.status}`,
    '',
    ...budget.lines.map((line) => `- ${line}`),
    '',
  ].join('\n');

const median = (all) => {
  const values = all.filter((value) => value !== null);
  if (values.length === 0) {
    return null;
  }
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
    const p95 = runs.map((r) => r.p95).filter((value) => value !== null);
    const total = (pickValue) => runs.reduce((sum, r) => sum + pickValue(r), 0);
    return {
      requests: total((r) => r.requests),
      ok: total((r) => r.outcomes.ok),
      serverErrors: total((r) => r.outcomes.server_error),
      clientErrors: total((r) => r.outcomes.client_error),
      noResponse: total((r) => r.outcomes.no_response),
      rps: median(runs.map((r) => r.rps)),
      okRps: median(runs.map((r) => r.okRps)),
      errorRate: Math.max(...runs.map((r) => r.errorRate)),
      dropped: runs.reduce((sum, r) => sum + r.dropped, 0),
      p50: median(runs.map((r) => r.p50)),
      p95: median(p95),
      p95Min: p95.length ? Math.min(...p95) : null,
      p95Max: p95.length ? Math.max(...p95) : null,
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
    `- run validity: CPU check (2e8-iteration loop in the API image) before ${meta.cpu.before} ms, after ${meta.cpu.after} ms, limit ${CPU_CHECK_MAX_MS} ms; repeat wall time ${meta.wall.min}-${meta.wall.max} s, limit warmup + measured + 30 s + ${REPEAT_SLACK_SECONDS} s`,
    '- latency (p50/p95/p99) is over successful responses only, median of repeats; p95 range: min-max of repeats; OK RPS: successful responses per second, median; outcomes and dropped iterations (k6 could not start them: saturation) are summed over repeats; no response: the request got no HTTP response (k6 60 s timeout or still in flight when the run ended)',
    '',
    '| Profile | Target RPS | Scenario | Requests | RPS | OK RPS | OK | 5xx | 4xx | No response | Dropped | p50 ms | p95 ms | p95 range ms | p99 ms |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const result of results) {
    const rows = [['all', result.overall], ...Object.entries(result.scenarios)];
    for (const [name, r] of rows) {
      if (r) {
        lines.push(
          `| ${result.profile} | ${result.rate} | ${name} | ${r.requests} | ${r.rps.toFixed(1)} | ${r.okRps.toFixed(1)} | ${r.ok} | ${r.serverErrors} | ${r.clientErrors} | ${r.noResponse} | ${r.dropped} | ${ms(r.p50)} | ${ms(r.p95)} | ${ms(r.p95Min)}-${ms(r.p95Max)} | ${ms(r.p99)} |`,
        );
      }
    }
  }
  return `${lines.join('\n')}\n`;
};

const main = async () => {
  const { imageCommit, dirty, startedAt, runDir, image, network } = prepareRun('load');
  const cpuBefore = checkCpu(image, 'before the run');
  log(`CPU check before the run: ${cpuBefore} ms`);

  log(`starting ${image} (${CPUS} CPU, ${MEMORY}) on ${network}`);
  startApi({ image, network });
  try {
    await waitUntilReady();
    const version = await assertVersion(imageCommit);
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
      results.push({
        profile,
        rate,
        wallSeconds: summaries.map((summary) => summary.wallSeconds),
        ...aggregate(summaries),
      });
    }

    const cpuAfter = checkCpu(image, 'after the run');
    log(`CPU check after the run: ${cpuAfter} ms`);
    const walls = results.flatMap((result) => result.wallSeconds);
    const meta = {
      startedAt,
      version,
      dirty,
      image,
      cpu: { before: cpuBefore, after: cpuAfter },
      wall: { min: Math.min(...walls), max: Math.max(...walls) },
    };
    const budget = checkBudget(results);
    writeFileSync(join(runDir, 'report.json'), JSON.stringify({ meta, results, budget }, null, 2));
    const markdown = `${toMarkdown(meta, results)}\n${budgetMarkdown(budget)}`;
    writeFileSync(join(runDir, 'report.md'), markdown);
    process.stdout.write(`\n${markdown}\nreport: ${runDir}\n`);
    if (budget.status === 'FAIL') {
      process.exitCode = 1;
    }
  } finally {
    removeApi();
  }
};

main().catch((err) => {
  process.stderr.write(`[load] ${err.message}\n`);
  removeApi();
  process.exit(1);
});
