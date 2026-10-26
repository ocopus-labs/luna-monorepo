// Samples the API's Postgres connections during a load run (RX-41): every
// INTERVAL seconds, the `luna-api-<pid>` backends on DATABASE_URL's database
// by state (active / idle in transaction / idle) and how many wait on a lock.
// Bench databases only (pos_test or a name containing "bench").
//
//   API_PIDS=1234,5678 node test/load/pg-activity.cjs <out.csv> [seconds=180] [interval=2]
// API_PIDS limits it to those API processes (other agents' APIs may share
// the database); unset = every `luna-api-*` backend.
const path = require('path');
const { writeFileSync, appendFileSync } = require('fs');
const { Client } = require(
  require.resolve('pg', { paths: [path.dirname(require.resolve('@prisma/adapter-pg'))] }),
);

const [out, seconds = '180', interval = '2'] = process.argv.slice(2);
if (!out) {
  console.error('usage: node test/load/pg-activity.cjs <out.csv> [seconds] [interval]');
  process.exit(2);
}
if (!/bench|\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('Refusing: DATABASE_URL is not a bench database.');
  process.exit(1);
}

(async () => {
  const db = new Client({ connectionString: process.env.DATABASE_URL, application_name: 'rx41-sampler' });
  await db.connect();
  const apps = (process.env.API_PIDS ?? '')
    .split(',')
    .filter(Boolean)
    .map((p) => `luna-api-${p.trim()}`);
  writeFileSync(out, 't,total,active,idle_in_tx,idle,lock_waits,longest_active_ms\n');
  const end = Date.now() + Number(seconds) * 1000;
  for (let t = 0; Date.now() < end; t += Number(interval)) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE state = 'active')::int AS active,
              count(*) FILTER (WHERE state LIKE 'idle in transaction%')::int AS idle_in_tx,
              count(*) FILTER (WHERE state = 'idle')::int AS idle,
              count(*) FILTER (WHERE wait_event_type = 'Lock')::int AS lock_waits,
              COALESCE(max(EXTRACT(EPOCH FROM now() - query_start) * 1000) FILTER (WHERE state = 'active'), 0)::int AS longest
         FROM pg_stat_activity
        WHERE datname = current_database()
          AND (cardinality($1::text[]) = 0 AND application_name LIKE 'luna-api-%'
               OR application_name = ANY($1::text[]))`,
      [apps],
    );
    const r = rows[0];
    appendFileSync(out, `${t},${r.total},${r.active},${r.idle_in_tx},${r.idle},${r.lock_waits},${r.longest}\n`);
    await new Promise((res) => setTimeout(res, Number(interval) * 1000));
  }
  await db.end();
})().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
