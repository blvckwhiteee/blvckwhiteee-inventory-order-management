import http from 'k6/http';
import { check } from 'k6';
import { SharedArray } from 'k6/data';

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

const submetrics = ['http_req_duration', 'http_req_failed', 'http_reqs', 'dropped_iterations'];
const thresholds = {};
for (const metric of submetrics) {
  thresholds[`${metric}{phase:measure}`] = [];
  for (const name of Object.keys(measuredShares)) {
    thresholds[`${metric}{scenario:${name}}`] = [];
  }
}

export const options = {
  scenarios,
  thresholds,
  discardResponseBodies: true,
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const pick = (list) => list[Math.floor(Math.random() * list.length)];

const expectStatus = (response, status) =>
  check(response, { [`${response.request.method} status ${status}`]: (r) => r.status === status });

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

const summarize = (data, selector) => {
  const duration = data.metrics[`http_req_duration{${selector}}`];
  const failed = data.metrics[`http_req_failed{${selector}}`];
  const requests = data.metrics[`http_reqs{${selector}}`];
  if (!duration || !requests) {
    return null;
  }
  return {
    requests: requests.values.count,
    rps: requests.values.count / durationSeconds(DURATION),
    errorRate: failed ? failed.values.rate : 0,
    dropped: data.metrics[`dropped_iterations{${selector}}`]?.values.count ?? 0,
    avg: duration.values.avg,
    p50: duration.values.med,
    p90: duration.values['p(90)'],
    p95: duration.values['p(95)'],
    p99: duration.values['p(99)'],
    max: duration.values.max,
  };
};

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
  return {
    [OUT]: JSON.stringify(result, null, 2),
    stdout: `${PROFILE} @ ${RATE} rps: ${overall.requests} req, p50 ${overall.p50.toFixed(1)} ms, p95 ${overall.p95.toFixed(1)} ms, p99 ${overall.p99.toFixed(1)} ms, errors ${(overall.errorRate * 100).toFixed(2)}%, dropped ${overall.dropped}\n`,
  };
}
