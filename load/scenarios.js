import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';
import { Counter } from 'k6/metrics';

const FIXTURES = '/data/fixtures.json';
const BASE_URL = __ENV.BASE_URL;
const RATE = Number(__ENV.RATE || 50);
const DURATION = __ENV.DURATION || '2m';
const WARMUP = __ENV.WARMUP || '30s';
const PROFILE = __ENV.PROFILE || 'mixed';
const OUT = __ENV.OUT || '/out/summary.json';

const customers = new SharedArray('customers', () => JSON.parse(open(FIXTURES)).customers);
const inventory = new SharedArray('inventory', () => JSON.parse(open(FIXTURES)).inventory);
const ownOrders = new SharedArray('orders', () => JSON.parse(open(FIXTURES)).orders);

const MIXED_SHARES = { catalog: 0.4, my_orders: 0.25, order_details: 0.15, new_order: 0.2 };
const EXEC = {
  catalog: 'catalog',
  my_orders: 'myOrders',
  order_details: 'orderDetails',
  new_order: 'newOrder',
  hot_sku: 'hotSku',
};

const perMinute = (rps) => Math.max(1, Math.round(rps * 60));

const arrival = (rps, duration, startTime, exec, tags) => ({
  executor: 'constant-arrival-rate',
  rate: perMinute(rps),
  timeUnit: '1m',
  duration,
  startTime,
  preAllocatedVUs: Math.max(10, Math.ceil(rps * 2)),
  maxVUs: Math.max(50, Math.ceil(rps * 20)),
  exec,
  tags,
});

const measuredShares = PROFILE === 'hot' ? { hot_sku: 1 } : MIXED_SHARES;

const durationSeconds = (value) => {
  const match = /^(\d+)(ms|s|m)$/.exec(value);
  const amount = Number(match[1]);
  return match[2] === 'm' ? amount * 60 : match[2] === 's' ? amount : amount / 1000;
};

const scenarios = {};
if (durationSeconds(WARMUP) > 0) {
  scenarios.warmup = arrival(RATE, WARMUP, '0s', PROFILE === 'hot' ? 'hotSku' : 'mixed', {
    phase: 'warmup',
  });
}
for (const [name, share] of Object.entries(measuredShares)) {
  scenarios[name] = arrival(RATE * share, DURATION, WARMUP, EXEC[name], { phase: 'measure' });
}

const OUTCOMES = ['ok', 'client_error', 'server_error', 'no_response'];
const outcomeCounters = Object.fromEntries(
  OUTCOMES.map((outcome) => [outcome, new Counter(`outcome_${outcome}`)]),
);

const selectors = [
  'phase:measure',
  ...Object.keys(measuredShares).map((name) => `scenario:${name}`),
];
const submetrics = [
  'http_req_failed',
  'http_reqs',
  'dropped_iterations',
  ...OUTCOMES.map((outcome) => `outcome_${outcome}`),
];
const thresholds = {};
for (const selector of selectors) {
  thresholds[`http_req_duration{${selector},expected_response:true}`] = [];
  for (const metric of submetrics) {
    thresholds[`${metric}{${selector}}`] = [];
  }
}

export const options = {
  scenarios,
  thresholds,
  discardResponseBodies: true,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max', 'count'],
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const outcomeOf = (response, status) => {
  if (response.status === status) {
    return 'ok';
  }
  if (response.status === 0) {
    return 'no_response';
  }
  return response.status >= 500 ? 'server_error' : 'client_error';
};

const expectStatus = (response, status) => {
  outcomeCounters[outcomeOf(response, status)].add(1);
  check(response, { [`${response.request.method} status ${status}`]: (r) => r.status === status });
};

export function catalog() {
  expectStatus(http.get(`${BASE_URL}/inventory`, { tags: { name: 'GET /inventory' } }), 200);
}

export function myOrders() {
  const response = http.get(`${BASE_URL}/orders`, {
    headers: { 'x-user-id': pick(customers) },
    tags: { name: 'GET /orders' },
  });
  expectStatus(response, 200);
}

export function orderDetails() {
  const order = pick(ownOrders);
  const response = http.get(`${BASE_URL}/orders/${order.id}`, {
    headers: { 'x-user-id': order.userId },
    tags: { name: 'GET /orders/:id' },
  });
  expectStatus(response, 200);
}

const placeOrder = (items) =>
  http.post(`${BASE_URL}/orders`, JSON.stringify({ items }), {
    headers: {
      'content-type': 'application/json',
      'x-user-id': pick(customers),
      'idempotency-key': `load-${__VU}-${__ITER}-${Date.now()}`,
    },
    tags: { name: 'POST /orders' },
  });

export function newOrder() {
  const count = 1 + Math.floor(Math.random() * 3);
  const start = Math.floor(Math.random() * inventory.length);
  const items = Array.from({ length: count }, (_, k) => ({
    inventoryId: inventory[(start + k) % inventory.length],
    quantity: 1,
  }));
  expectStatus(placeOrder(items), 201);
}

export function hotSku() {
  expectStatus(placeOrder([{ inventoryId: inventory[0], quantity: 1 }]), 201);
}

const MIXED_HANDLERS = {
  catalog,
  my_orders: myOrders,
  order_details: orderDetails,
  new_order: newOrder,
};

export function mixed() {
  const roll = Math.random();
  let cumulative = 0;
  for (const [name, share] of Object.entries(MIXED_SHARES)) {
    cumulative += share;
    if (roll < cumulative) {
      return MIXED_HANDLERS[name]();
    }
  }
  return catalog();
}

const countOf = (data, metric, selector) =>
  data.metrics[`${metric}{${selector}}`]?.values.count ?? 0;

const summarize = (data, selector) => {
  const requests = data.metrics[`http_reqs{${selector}}`];
  if (!requests) {
    return null;
  }
  const duration = data.metrics[`http_req_duration{${selector},expected_response:true}`];
  const failed = data.metrics[`http_req_failed{${selector}}`];
  const outcomes = Object.fromEntries(
    OUTCOMES.map((outcome) => [outcome, countOf(data, `outcome_${outcome}`, selector)]),
  );
  const seconds = durationSeconds(DURATION);
  const ok = duration && duration.values.count > 0 ? duration.values : null;
  return {
    requests: requests.values.count,
    rps: requests.values.count / seconds,
    okRps: outcomes.ok / seconds,
    outcomes,
    errorRate: failed ? failed.values.rate : 0,
    dropped: countOf(data, 'dropped_iterations', selector),
    avg: ok ? ok.avg : null,
    p50: ok ? ok.med : null,
    p90: ok ? ok['p(90)'] : null,
    p95: ok ? ok['p(95)'] : null,
    p99: ok ? ok['p(99)'] : null,
    max: ok ? ok.max : null,
  };
};

const fixed = (value) => (value === null ? 'n/a' : value.toFixed(1));

export function handleSummary(data) {
  const result = {
    profile: PROFILE,
    targetRps: RATE,
    duration: DURATION,
    warmup: WARMUP,
    overall: summarize(data, 'phase:measure'),
    scenarios: Object.fromEntries(
      Object.keys(measuredShares).map((name) => [name, summarize(data, `scenario:${name}`)]),
    ),
  };
  const overall = result.overall;
  overall.dropped = Object.values(result.scenarios).reduce(
    (sum, scenario) => sum + (scenario ? scenario.dropped : 0),
    0,
  );
  const o = overall.outcomes;
  return {
    [OUT]: JSON.stringify(result, null, 2),
    stdout: `${PROFILE} @ ${RATE} rps: ${overall.requests} req, ok ${o.ok}, 5xx ${o.server_error}, 4xx ${o.client_error}, no response ${o.no_response}, dropped ${overall.dropped}; ok latency p50 ${fixed(overall.p50)} ms, p95 ${fixed(overall.p95)} ms, p99 ${fixed(overall.p99)} ms\n`,
  };
}
