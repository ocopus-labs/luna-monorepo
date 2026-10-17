import { AsyncResource } from 'node:async_hooks';

/**
 * Runs at most `limit` of the scheduled tasks at once; the rest wait their
 * turn in order. A task's result (or rejection) is returned to its own caller
 * only; one failing task never stops the others.
 *
 * Use it around a per-request `Promise.all` of database reads, so one request
 * can't check out a whole pool's worth of connections:
 *
 *   const run = limitConcurrency(DB_FANOUT_LIMIT);
 *   const [a, b, c] = await Promise.all([run(() => qa()), run(() => qb()), run(() => qc())]);
 *
 * Make one limiter per request and never keep it beyond the request. Each
 * task runs in its caller's async context (bound at schedule time), so the
 * tenant context (AsyncLocalStorage) of the request that scheduled it holds
 * even when it starts from another task's completion. Never schedule a task
 * that itself waits on a task of the same limiter: with every slot taken that
 * would deadlock.
 */
export function limitConcurrency(
  limit: number,
): <T>(task: () => Promise<T> | T) => Promise<T> {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 1;
  let active = 0;
  const queue: Array<() => void> = [];
  const next = () => {
    active--;
    const run = queue.shift();
    if (run) run();
  };
  return <T>(task: () => Promise<T> | T): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const bound = AsyncResource.bind(task);
      const run = () => {
        active++;
        let p: Promise<T>;
        try {
          p = Promise.resolve(bound());
        } catch (err) {
          p = Promise.reject(err as Error);
        }
        p.then(resolve, reject).finally(next);
      };
      if (active < max) run();
      else queue.push(run);
    });
}

/**
 * How many database reads one request may run in parallel
 * (`DB_FANOUT_LIMIT`, default 4). The dashboard reads (home, owner-home,
 * analytics overview, sync-state) used to start 7–14 at once, so a dozen
 * concurrent dashboards queued ~200 checkouts on a 20-connection pool
 * (throughput-tuning §5). Four keeps one request's latency close to fully
 * parallel on a warm pool while leaving room for everyone else.
 */
export function dbFanoutLimit(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.DB_FANOUT_LIMIT);
  return Number.isInteger(n) && n > 0 ? n : 4;
}
