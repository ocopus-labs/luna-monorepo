import { BadRequestException, Injectable, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  AfterCommitEffects,
  ORDER_LIFECYCLE_HOOKS,
  type OrderLifecycleHook,
  type OrderSettleContext,
} from 'src/lib/orders/order-lifecycle';
import { OrderLifecycleHooks } from './order-lifecycle-hooks';
import { TableModule } from 'src/modules/table/table.module';
import { TableOrderLifecycle } from 'src/modules/table/table-order.lifecycle';
import { DeliveryModule } from 'src/modules/delivery/delivery.module';
import { DeliveryOrderLifecycle } from 'src/modules/delivery/delivery-order.lifecycle';
import { TABLE_STATS_READER } from 'src/lib/packs/table-stats.port';
import { TableService } from 'src/modules/table/table.service';

// ORD-2: the order core's hook runner. The packs' hooks run in one fixed
// order, inside the caller's transaction, one after another; a hook that
// throws stops the rest and rejects (the caller's transaction rolls back),
// and what they queued for after the commit is dropped with it.

const tx = { marker: 'tx' } as never;

function settleCtx(effects: AfterCommitEffects): OrderSettleContext {
  return {
    businessId: 'b-1',
    order: { id: 'o-1', orderSource: 'pos', tableId: 't-1' },
    status: 'completed',
    trigger: 'status',
    recalledBefore: false,
    afterCommit: effects.add,
  };
}

function recorder(log: string[]) {
  return (
    name: string,
    order: number,
    extra: Partial<OrderLifecycleHook> = {},
  ) =>
    ({
      name,
      order,
      onSettle(t: unknown, ctx: OrderSettleContext) {
        log.push(`${name}:${t === tx ? 'tx' : 'other'}`);
        ctx.afterCommit(() => {
          log.push(`${name}:after-commit`);
        });
        return Promise.resolve();
      },
      ...extra,
    }) satisfies OrderLifecycleHook;
}

describe('OrderLifecycleHooks', () => {
  it('runs hooks by ascending order, then name, whatever the registration order', async () => {
    const log: string[] = [];
    const hook = recorder(log);
    const runner = OrderLifecycleHooks.of([
      hook('zeta', 200),
      hook('delivery', 200),
      hook('table', 100),
      hook('alpha', 300),
    ]);
    expect(runner.list().map((h) => h.name)).toEqual([
      'table',
      'delivery',
      'zeta',
      'alpha',
    ]);
    const effects = new AfterCommitEffects();
    await runner.onSettle(tx, settleCtx(effects));
    // Inside the transaction, with the caller's client, nothing after-commit
    // yet.
    expect(log).toEqual(['table:tx', 'delivery:tx', 'zeta:tx', 'alpha:tx']);
    await effects.run();
    expect(log.slice(4)).toEqual([
      'table:after-commit',
      'delivery:after-commit',
      'zeta:after-commit',
      'alpha:after-commit',
    ]);
  });

  it('a hook that throws stops the later hooks and rejects, so the order transaction rolls back', async () => {
    const log: string[] = [];
    const hook = recorder(log);
    const runner = OrderLifecycleHooks.of([
      hook('table', 100),
      hook('broken', 150, {
        onSettle() {
          log.push('broken:tx');
          return Promise.reject(
            new BadRequestException('Table is out of service'),
          );
        },
      }),
      hook('delivery', 200),
    ]);
    const effects = new AfterCommitEffects();
    await expect(runner.onSettle(tx, settleCtx(effects))).rejects.toThrow(
      'Table is out of service',
    );
    expect(log).toEqual(['table:tx', 'broken:tx']);
    // The caller never runs the effects of a rolled-back operation; the queue
    // still holds only what ran before the failure.
    expect(log).not.toContain('table:after-commit');
  });

  it('runs each hook to completion before starting the next (no interleaving)', async () => {
    const log: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const runner = OrderLifecycleHooks.of([
      {
        name: 'slow',
        order: 1,
        async onSettle() {
          log.push('slow:start');
          await gate;
          log.push('slow:end');
        },
      },
      {
        name: 'fast',
        order: 2,
        onSettle() {
          log.push('fast');
          return Promise.resolve();
        },
      },
    ]);
    const run = runner.onSettle(tx, settleCtx(new AfterCommitEffects()));
    await Promise.resolve();
    expect(log).toEqual(['slow:start']);
    release();
    await run;
    expect(log).toEqual(['slow:start', 'slow:end', 'fast']);
  });

  it('with no hooks every point is a no-op, a delivery fee is refused and a KOT adds nothing', async () => {
    const runner = OrderLifecycleHooks.of([]);
    const ctx = settleCtx(new AfterCommitEffects());
    await runner.onSettle(tx, ctx);
    expect(ctx.table).toBeUndefined();
    expect(() =>
      runner.deliveryCharge({
        businessId: 'b-1',
        subtotal: 100,
        outletAddress: null,
        actorRole: 'restaurant_owner',
      }),
    ).toThrow(BadRequestException);
    await expect(
      runner.kotExtras({
        businessId: 'b-1',
        order: { tableId: 't-1', orderType: 'dine_in' },
      }),
    ).resolves.toEqual({});
  });

  it('the first hook that prices delivery answers; KOT extras merge in hook order', async () => {
    const charge = {
      fee: 40,
      source: 'zone' as const,
      zoneId: 'z-1',
      zoneName: 'Near',
      bandId: null,
      bandMaxKm: null,
      distanceKm: null,
      estimatedMinutes: 20,
      minOrderAmount: null,
    };
    const runner = OrderLifecycleHooks.of([
      {
        name: 'b',
        order: 2,
        deliveryCharge: () => Promise.resolve({ ...charge, fee: 99 }),
        kotExtras: () => Promise.resolve({ tableQrPin: '2222' }),
      },
      {
        name: 'a',
        order: 1,
        deliveryCharge: () => Promise.resolve(charge),
        kotExtras: () => Promise.resolve({ tableQrPin: '1111' }),
      },
    ]);
    await expect(
      runner.deliveryCharge({
        businessId: 'b-1',
        subtotal: 100,
        outletAddress: null,
        actorRole: null,
      }),
    ).resolves.toEqual(charge);
    await expect(
      runner.kotExtras({
        businessId: 'b-1',
        order: { tableId: null, orderType: 'takeaway' },
      }),
    ).resolves.toEqual({ tableQrPin: '2222' });
  });
});

describe('AfterCommitEffects', () => {
  it('runs effects once, in order, and stops at the first that throws', async () => {
    const log: string[] = [];
    const effects = new AfterCommitEffects();
    effects.add(() => {
      log.push('one');
    });
    effects.add(async () => {
      await Promise.resolve();
      log.push('two');
    });
    effects.add(() => {
      throw new Error('boom');
    });
    effects.add(() => {
      log.push('never');
    });
    await expect(effects.run()).rejects.toThrow('boom');
    expect(log).toEqual(['one', 'two']);
    // Already drained: a second run does nothing.
    await effects.run();
    expect(log).toEqual(['one', 'two']);
  });
});

// The multi-provider registration as the app does it: each pack module adds
// `{ provide: ORDER_LIFECYCLE_HOOKS, useExisting: TheHook }`; the core module
// imports neither pack and still finds both, once each, in run order.
@Injectable()
class PackAHook implements OrderLifecycleHook {
  readonly name = 'pack-a';
  readonly order = 200;
}
@Injectable()
class PackBHook implements OrderLifecycleHook {
  readonly name = 'pack-b';
  readonly order = 100;
}
@Module({
  providers: [
    PackAHook,
    { provide: ORDER_LIFECYCLE_HOOKS, useExisting: PackAHook },
  ],
})
class PackAModule {}
@Module({
  providers: [
    PackBHook,
    { provide: ORDER_LIFECYCLE_HOOKS, useExisting: PackBHook },
  ],
})
class PackBModule {}
@Module({
  imports: [DiscoveryModule],
  providers: [OrderLifecycleHooks],
  exports: [OrderLifecycleHooks],
})
class CoreModule {}

describe('ORDER_LIFECYCLE_HOOKS registration', () => {
  it('collects every pack module’s hook, once each, without the core importing a pack', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule, PackAModule, PackBModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    const runner = app.get(OrderLifecycleHooks);
    expect(runner.list().map((h) => h.name)).toEqual(['pack-b', 'pack-a']);
    expect(runner.list()[0]).toBe(app.get(PackBHook));
    await app.close();
  });

  it('a core alone (no pack loaded) boots with no hooks', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CoreModule],
    }).compile();
    const app = moduleRef.createNestApplication();
    await app.init();
    expect(app.get(OrderLifecycleHooks).list()).toEqual([]);
    await app.close();
  });
});

// The real packs register themselves: without these providers dine-in orders
// would stop seating and freeing tables and delivery orders would be refused.
describe('the table and delivery packs register their order hooks', () => {
  const providersOf = (mod: object) =>
    Reflect.getMetadata('providers', mod) as unknown[];

  it('TableModule provides ORDER_LIFECYCLE_HOOKS and the table stats reader', () => {
    expect(providersOf(TableModule)).toEqual(
      expect.arrayContaining([
        TableOrderLifecycle,
        { provide: ORDER_LIFECYCLE_HOOKS, useExisting: TableOrderLifecycle },
        { provide: TABLE_STATS_READER, useExisting: TableService },
      ]),
    );
  });

  it('DeliveryModule provides ORDER_LIFECYCLE_HOOKS', () => {
    expect(providersOf(DeliveryModule)).toEqual(
      expect.arrayContaining([
        DeliveryOrderLifecycle,
        { provide: ORDER_LIFECYCLE_HOOKS, useExisting: DeliveryOrderLifecycle },
      ]),
    );
  });

  it('runs tables before delivery', () => {
    const table = new TableOrderLifecycle(
      {} as never,
      {} as never,
      {} as never,
    );
    const delivery = new DeliveryOrderLifecycle({} as never, {} as never);
    expect(
      OrderLifecycleHooks.of([delivery, table])
        .list()
        .map((h) => h.name),
    ).toEqual(['table', 'delivery']);
  });
});
