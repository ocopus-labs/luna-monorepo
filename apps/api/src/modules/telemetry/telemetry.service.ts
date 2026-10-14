import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ClientMetricsBatchDto } from './dto/client-metrics.dto';

/** One aggregate: a metric under one set of tags. */
export interface MetricAggregate {
  readonly name: string;
  readonly shell: string;
  readonly boot: string;
  readonly memory: string;
  count: number;
  sum: number;
  min: number;
  max: number;
}

/** How often the aggregates are written out and reset. */
export const TELEMETRY_FLUSH_MS = 60_000;

/**
 * BE-READ-04 (read-layer-brief §10.3): the client read-layer metrics sink.
 * Stores aggregates only (count, sum, min, max per metric and tag set), never
 * a batch or who sent it: nothing in a batch is personal (enum tags and
 * numbers, validated by the DTO), and no user or business id is kept beside
 * it. Each instance writes its window to the log every minute as one
 * structured line (`client-telemetry {...}`) and starts again, so the log
 * pipeline is the store and a dashboard query sums the lines.
 */
@Injectable()
export class TelemetryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ClientTelemetry');
  private readonly buckets = new Map<string, MetricAggregate>();
  private batches = 0;
  private timer: ReturnType<typeof setInterval> | null = null;

  onModuleInit(): void {
    this.timer = setInterval(() => this.flush(), TELEMETRY_FLUSH_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.flush();
  }

  /** Fold one validated batch into the current window. */
  record(batch: ClientMetricsBatchDto): void {
    this.batches += 1;
    for (const m of batch.metrics) {
      const key = `${m.name}|${batch.shell}|${batch.boot}|${batch.memory}`;
      const agg = this.buckets.get(key);
      if (agg) {
        agg.count += 1;
        agg.sum += m.value;
        agg.min = Math.min(agg.min, m.value);
        agg.max = Math.max(agg.max, m.value);
      } else {
        this.buckets.set(key, {
          name: m.name,
          shell: batch.shell,
          boot: batch.boot,
          memory: batch.memory,
          count: 1,
          sum: m.value,
          min: m.value,
          max: m.value,
        });
      }
    }
  }

  /** The current window (tests and the flush). */
  snapshot(): { batches: number; metrics: MetricAggregate[] } {
    return {
      batches: this.batches,
      metrics: [...this.buckets.values()].map((a) => ({ ...a })),
    };
  }

  /** Write the window out and reset it; nothing is written for an empty one. */
  flush(): void {
    if (this.batches === 0) return;
    const window = this.snapshot();
    this.buckets.clear();
    this.batches = 0;
    this.logger.log(`client-telemetry ${JSON.stringify(window)}`);
  }
}
