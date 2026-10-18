// Query counter for load runs (perf PR 2): preload into the API process
//   node -r ./test/load/qcount.cjs --env-file=.env.bench dist/main
// and it counts the pg queries each HTTP request issues (AsyncLocalStorage
// around the request; queries issued after the response, e.g. post-commit
// listeners and queue workers, count as background, not per route).
//   GET /__qstats          per-route totals, histogram (and SQL samples with QLOG=1)
//   GET /__qstats?reset=1  reset
// Never load it in production: /__qstats is unauthenticated.
const http = require('http');
const { AsyncLocalStorage } = require('async_hooks');
const path = require('path');
const als = new AsyncLocalStorage();
const api = process.cwd();
const pgPath = require.resolve('pg', { paths: [path.dirname(require.resolve('@prisma/adapter-pg', { paths: [api] }))] });
const pg = require(pgPath);
const stats = new Map();
let unattributed = 0; let late = 0;
const orig = pg.Client.prototype.query;
pg.Client.prototype.query = function (...args) {
  const s = als.getStore();
  if (s && s.done) late++;
  else if (s) { s.q++; if (process.env.QLOG && s.log) { const t = typeof args[0] === 'string' ? args[0] : args[0]?.text; s.log.push(String(t).slice(0, 160)); } }
  else unattributed++;
  return orig.apply(this, args);
};
const norm = (u) => u.split('?')[0].split('/').map((seg) => (/^[0-9a-f-]{20,}$/i.test(seg) || /^[a-z0-9]{20,}$/i.test(seg) || /^\d+$/.test(seg) ? ':id' : seg)).join('/');
const origEmit = http.Server.prototype.emit;
http.Server.prototype.emit = function (ev, req, res) {
  if (ev !== 'request') return origEmit.apply(this, arguments);
  if (req.url.startsWith('/__qstats')) {
    if (req.url.includes('reset=1')) { stats.clear(); unattributed = 0; late = 0; }
    const out = {}; for (const [k, v] of stats) out[k] = { n: v.n, q: v.q, avg: +(v.q / v.n).toFixed(2), hist: v.hist, samples: v.samples };
    res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ unattributed, late, routes: out }, null, 1)); return true;
  }
  const store = { q: 0, log: process.env.QLOG ? [] : null };
  const key = `${req.method} ${norm(req.url)}`;
  res.on('finish', () => {
    store.done = true;
    let v = stats.get(key); if (!v) stats.set(key, (v = { n: 0, q: 0, samples: [] }));
    v.n++; v.q += store.q; (v.hist ??= {})[store.q] = (v.hist[store.q] || 0) + 1;
    if (store.log && v.samples.length < 2) v.samples.push(store.log);
  });
  return als.run(store, () => origEmit.apply(this, arguments));
};
