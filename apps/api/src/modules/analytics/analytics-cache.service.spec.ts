/**
 * The range cache's invalidation, wired the way the app wires it
 * (BE-ANA-11): `EventEmitterModule.forRoot({ wildcard: true })` as in
 * `app.module.ts`, the real `order.money_changed` event a refund emits, and
 * the listener's `@OnEvent('order.*')`. A refund after a cached read makes
 * the next read recompute; another business's events never touch it.
 */
import { Test } from '@nestjs/testing';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import {
  ORDER_MONEY_CHANGED_EVENT,
  OrderMoneyChangedEvent,
} from 'src/lib/events/order.events';
import { TABLE_UPDATED_EVENT, TableUpdatedEvent } from 'src/lib/events';
import { AnalyticsCacheService } from './analytics-cache.service';

function memoryCache() {
  const store = new Map<string, unknown>();
  return {
    get: jest.fn((k: string) => Promise.resolve(store.get(k))),
    set: jest.fn((k: string, v: unknown) => {
      store.set(k, v);
      return Promise.resolve();
    }),
  };
}

async function setup() {
  const cacheManager = memoryCache();
  const mod = await Test.createTestingModule({
    imports: [EventEmitterModule.forRoot({ wildcard: true })],
    providers: [
      AnalyticsCacheService,
      { provide: CACHE_MANAGER, useValue: cacheManager },
    ],
  }).compile();
  await mod.init();
  return {
    mod,
    cache: mod.get(AnalyticsCacheService),
    events: mod.get(EventEmitter2),
  };
}

const RANGE = { from: '2026-10-01', to: '2026-10-31' };

describe('AnalyticsCacheService (BE-ANA-11)', () => {
  it('a refund (order.money_changed) invalidates the business’s cached figures', async () => {
    const { mod, cache, events } = await setup();
    let net = 1000;
    const compute = jest.fn((now: Date) =>
      Promise.resolve({ asOf: now.toISOString(), net }),
    );
    const first = await cache.remember(
      'r-1',
      'sales',
      'manager',
      RANGE,
      compute,
    );
    const again = await cache.remember(
      'r-1',
      'sales',
      'manager',
      RANGE,
      compute,
    );
    expect(again).toEqual(first);
    expect(compute).toHaveBeenCalledTimes(1);

    net = 700;
    await events.emitAsync(
      ORDER_MONEY_CHANGED_EVENT,
      new OrderMoneyChangedEvent('r-1', 'o-1', 'refund'),
    );
    const after = await cache.remember(
      'r-1',
      'sales',
      'manager',
      RANGE,
      compute,
    );
    expect(after).toMatchObject({ net: 700 });
    expect(compute).toHaveBeenCalledTimes(2);
    await mod.close();
  });

  it('another business’s event leaves this one’s cache alone', async () => {
    const { mod, cache, events } = await setup();
    const compute = jest.fn(() => Promise.resolve({ ok: true }));
    await cache.remember('r-1', 'trend', 'manager', RANGE, compute);
    await events.emitAsync(
      ORDER_MONEY_CHANGED_EVENT,
      new OrderMoneyChangedEvent('r-2', 'o-9', 'refund'),
    );
    await cache.remember('r-1', 'trend', 'manager', RANGE, compute);
    expect(compute).toHaveBeenCalledTimes(1);
    await mod.close();
  });

  it('a request without explicit keys ("today") is never cached', async () => {
    const { mod, cache } = await setup();
    const compute = jest.fn(() => Promise.resolve({ ok: true }));
    await cache.remember('r-1', 'heatmap', 'manager', {}, compute);
    await cache.remember('r-1', 'heatmap', 'manager', {}, compute);
    expect(compute).toHaveBeenCalledTimes(2);
    await mod.close();
  });
});

describe('AnalyticsCacheService: coalesced bumps and the local generation (perf PR 2)', () => {
  it('a burst of events costs at most two version writes, and the last one starts after the last event', async () => {
    const { mod, cache } = await setup();
    const cm = (cache as unknown as { cache: { set: jest.Mock } }).cache;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const order: string[] = [];
    cm.set.mockImplementation(async () => {
      order.push('write-start');
      if (order.filter((x) => x === 'write-start').length === 1) await gate;
    });
    const first = cache.bump('r-1');
    // Three more events while the first write is still in flight.
    const rest = [cache.bump('r-1'), cache.bump('r-1'), cache.bump('r-1')];
    order.push('events-done');
    release();
    await Promise.all([first, ...rest]);
    expect(cm.set).toHaveBeenCalledTimes(2);
    // The second write began after every event of the burst.
    expect(order).toEqual(['write-start', 'events-done', 'write-start']);
    await mod.close();
  });

  it('every event moves this instance’s generation synchronously', async () => {
    const { mod, cache, events } = await setup();
    expect(cache.localGeneration('r-1')).toBe('0.0');
    events.emit(
      ORDER_MONEY_CHANGED_EVENT,
      new OrderMoneyChangedEvent('r-1', 'o-1', 'refund'),
    );
    // Before any await: the next read on this instance already misses.
    expect(cache.localGeneration('r-1')).toBe('0.1');
    expect(cache.localGeneration('r-2')).toBe('0.0');
    await mod.close();
  });

  it('a table change bumps the version too (the home shows occupancy)', async () => {
    const { mod, cache, events } = await setup();
    const before = await cache.version('r-1');
    await events.emitAsync(
      TABLE_UPDATED_EVENT,
      new TableUpdatedEvent('r-1', 't-1', 'occupied', 'session_started'),
    );
    expect(await cache.version('r-1')).not.toBe(before);
    expect(cache.localGeneration('r-1')).toBe('0.1');
    await mod.close();
  });
});
