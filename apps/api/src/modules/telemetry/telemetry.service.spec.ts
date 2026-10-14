import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { ClientMetricsBatchDto } from './dto/client-metrics.dto';
import { TelemetryService } from './telemetry.service';

const batch = (over: Record<string, unknown> = {}) =>
  plainToInstance(ClientMetricsBatchDto, {
    shell: 'tauri',
    boot: 'warm',
    memory: 'mid',
    metrics: [
      { name: 'boot.pos_menu_visible_ms', value: 640 },
      { name: 'img.cache_hits', value: 12 },
    ],
    ...over,
  });

describe('TelemetryService (BE-READ-04)', () => {
  it('keeps aggregates per metric and tag set, nothing else', () => {
    const svc = new TelemetryService();
    svc.record(batch());
    svc.record(
      batch({ metrics: [{ name: 'boot.pos_menu_visible_ms', value: 900 }] }),
    );
    const snap = svc.snapshot();
    expect(snap.batches).toBe(2);
    const boot = snap.metrics.find(
      (m) => m.name === 'boot.pos_menu_visible_ms',
    );
    expect(boot).toEqual({
      name: 'boot.pos_menu_visible_ms',
      shell: 'tauri',
      boot: 'warm',
      memory: 'mid',
      count: 2,
      sum: 1540,
      min: 640,
      max: 900,
    });
  });

  it('writes one log line per window and resets', () => {
    const svc = new TelemetryService();
    const log = jest
      .spyOn(
        (svc as unknown as { logger: { log: (m: string) => void } }).logger,
        'log',
      )
      .mockImplementation(() => undefined);
    svc.flush();
    expect(log).not.toHaveBeenCalled();
    svc.record(batch());
    svc.flush();
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/^client-telemetry \{/);
    expect(svc.snapshot()).toEqual({ batches: 0, metrics: [] });
  });
});

describe('ClientMetricsBatchDto', () => {
  it('accepts a well-formed batch', async () => {
    expect(await validate(batch())).toHaveLength(0);
  });

  it('refuses unknown metric names, tags and out-of-range values', async () => {
    const bad = [
      batch({ metrics: [{ name: 'img.url', value: 1 }] }),
      batch({ metrics: [{ name: 'rc.writes', value: -1 }] }),
      batch({ metrics: [{ name: 'rc.writes', value: 1e11 }] }),
      batch({ shell: 'ios-safari' }),
      batch({ boot: 'hot' }),
      batch({ memory: '16GB' }),
      batch({
        metrics: Array.from({ length: 41 }, () => ({
          name: 'rc.writes',
          value: 1,
        })),
      }),
    ];
    for (const b of bad) expect((await validate(b)).length).toBeGreaterThan(0);
  });
});
