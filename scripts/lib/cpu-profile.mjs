const SPECIAL = new Set(['(idle)', '(program)', '(garbage collector)', '(root)']);

const packageOf = (url) => {
  const path = url.split('/node_modules/').pop() ?? '';
  const parts = path.split('/');
  return parts[0].startsWith('@') ? `${parts[0]}/${parts[1]}` : parts[0];
};

const appFileOf = (url) => url.slice(url.indexOf('/dist/') + '/dist/'.length);

export const categoryOf = ({ functionName, url }) => {
  if (SPECIAL.has(functionName)) {
    return functionName;
  }
  if (url.includes('/node_modules/')) {
    return `npm:${packageOf(url)}`;
  }
  if (url.includes('/dist/')) {
    return `app:${appFileOf(url)}`;
  }
  return 'node internals';
};

const locationOf = ({ url, lineNumber }) => {
  if (!url) {
    return '';
  }
  const short = url.includes('/node_modules/')
    ? `${packageOf(url)}/${url.split('/').pop()}`
    : url.includes('/dist/')
      ? appFileOf(url)
      : url.replace(/^file:\/\//, '');
  return `${short}:${lineNumber + 1}`;
};

const ranked = (totals, totalMs, top) =>
  [...totals.entries()]
    .map(([name, selfMs]) => ({ name, selfMs, share: totalMs > 0 ? selfMs / totalMs : 0 }))
    .sort((a, b) => b.selfMs - a.selfMs)
    .slice(0, top);

export const summarizeCpuProfile = (profile, top = 20) => {
  const hits = new Map();
  for (const id of profile.samples) {
    hits.set(id, (hits.get(id) ?? 0) + 1);
  }
  const totalMs = (profile.endTime - profile.startTime) / 1000;
  const sampleMs = profile.samples.length > 0 ? totalMs / profile.samples.length : 0;

  const byFunction = new Map();
  const byCategory = new Map();
  for (const node of profile.nodes) {
    const count = hits.get(node.id);
    if (!count) {
      continue;
    }
    const selfMs = count * sampleMs;
    const frame = node.callFrame;
    const name = `${frame.functionName || '(anonymous)'} ${locationOf(frame)}`.trim();
    byFunction.set(name, (byFunction.get(name) ?? 0) + selfMs);
    const category = categoryOf(frame);
    byCategory.set(category, (byCategory.get(category) ?? 0) + selfMs);
  }

  return {
    totalMs,
    samples: profile.samples.length,
    categories: ranked(byCategory, totalMs, top),
    functions: ranked(byFunction, totalMs, top),
  };
};
