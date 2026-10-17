import { monitorEventLoopDelay } from 'node:perf_hooks';

/** The parts of a pg `Pool` the probe reads. */
export interface ProbedPool {
  readonly totalCount: number;
  readonly idleCount: number;
  readonly waitingCount: number;
  on(event: 'connect' | 'remove' | 'error', listener: () => void): unknown;
}

export interface PoolSample {
  /** Clients the pool holds: checked out + idle + still connecting. */
  total: number;
  idle: number;
  /** Callers queued for a client. */
  waiting: number;
  max: number;
  /** New physical connections since the previous sample. */
  connects: number;
  /** Connections closed (idle timeout, lifetime, error) since the previous sample. */
  removes: number;
  errors: number;
  /** Event-loop delay over the interval, ms. */
  eventLoopP99Ms: number;
  eventLoopMaxMs: number;
}

export interface PoolProbeOptions {
  /** Sample interval; 0 turns the probe off. */
  intervalMs: number;
  /** Degraded when this many callers wait for a connection. */
  waitingThreshold: number;
  /** Degraded when the event loop's p99 delay reaches this. */
  eventLoopThresholdMs: number;
  /** Log every sample (bench runs), not just degraded ones. */
  logAll: boolean;
  max: number;
}

export interface ProbeLogger {
  log(message: string): void;
  warn(message: string): void;
}

/**
 * Reads the probe's settings from the environment.
 *
 * | Env | Default | |
 * |---|---|---|
 * | `DB_POOL_PROBE_MS` | 5000 | Sample interval. `0` = off. |
 * | `DB_POOL_PROBE_WAITING` | 10 | Waiters that count as degraded. |
 * | `DB_POOL_PROBE_EVENT_LOOP_MS` | 200 | Event-loop p99 that counts as degraded. |
 * | `DB_POOL_PROBE_LOG` | (unset) | `all` logs every sample. |
 */
export function poolProbeOptions(
  max: number,
  env: NodeJS.ProcessEnv = process.env,
): PoolProbeOptions {
  const num = (raw: string | undefined, def: number) => {
    const n = Number(raw);
    return raw !== undefined &&
      raw.trim() !== '' &&
      Number.isFinite(n) &&
      n >= 0
      ? n
      : def;
  };
  return {
    intervalMs: num(env.DB_POOL_PROBE_MS, 5_000),
    waitingThreshold: num(env.DB_POOL_PROBE_WAITING, 10),
    eventLoopThresholdMs: num(env.DB_POOL_PROBE_EVENT_LOOP_MS, 200),
    logAll: (env.DB_POOL_PROBE_LOG ?? '').toLowerCase() === 'all',
    max,
  };
}

/**
 * Samples a pg pool's counters and the event-loop delay on an interval and
 * logs a `pool degraded` warning (at most every 10 s) while callers queue
 * for connections or the loop stalls, then one `pool recovered` line.
 * Without it the §5 lock-up was invisible until requests timed out.
 *
 * Log lines are JSON after the prefix, so they can be grepped and parsed.
 * They carry counters only: no SQL, no parameters.
 */
export class PoolProbe {
  private timer: NodeJS.Timeout | null = null;
  private histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
  private connects = 0;
  private removes = 0;
  private errors = 0;
  private degraded = false;
  private lastWarnAt = 0;
  private last: PoolSample | null = null;

  constructor(
    private readonly pool: ProbedPool,
    private readonly logger: ProbeLogger,
    private readonly options: PoolProbeOptions,
    private readonly now: () => number = Date.now,
  ) {}

  start(): void {
    if (this.timer || this.options.intervalMs <= 0) return;
    this.pool.on('connect', () => this.connects++);
    this.pool.on('remove', () => this.removes++);
    this.pool.on('error', () => this.errors++);
    this.histogram = monitorEventLoopDelay({ resolution: 20 });
    this.histogram.enable();
    this.timer = setInterval(() => this.tick(), this.options.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.histogram?.disable();
    this.histogram = null;
  }

  /** The most recent sample, or null before the first tick. */
  latest(): PoolSample | null {
    return this.last;
  }

  /** Takes one sample and logs it if needed. Public for tests. */
  tick(): PoolSample {
    const h = this.histogram;
    const sample: PoolSample = {
      total: this.pool.totalCount,
      idle: this.pool.idleCount,
      waiting: this.pool.waitingCount,
      max: this.options.max,
      connects: this.connects,
      removes: this.removes,
      errors: this.errors,
      eventLoopP99Ms: h ? Math.round(h.percentile(99) / 1e6) : 0,
      eventLoopMaxMs: h ? Math.round(h.max / 1e6) : 0,
    };
    h?.reset();
    this.connects = 0;
    this.removes = 0;
    this.errors = 0;
    this.last = sample;

    const bad =
      sample.waiting >= this.options.waitingThreshold ||
      (this.options.eventLoopThresholdMs > 0 &&
        sample.eventLoopP99Ms >= this.options.eventLoopThresholdMs);
    const line = JSON.stringify(sample);
    if (bad) {
      const at = this.now();
      if (!this.degraded || at - this.lastWarnAt >= 10_000) {
        this.logger.warn(`pool degraded ${line}`);
        this.lastWarnAt = at;
      } else if (this.options.logAll) {
        this.logger.log(`pool sample ${line}`);
      }
      this.degraded = true;
    } else {
      if (this.degraded) this.logger.log(`pool recovered ${line}`);
      else if (this.options.logAll) this.logger.log(`pool sample ${line}`);
      this.degraded = false;
    }
    return sample;
  }
}
