jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

import { UpiService } from 'src/modules/payment/upi/upi.service';
import { TaxService } from 'src/modules/tax/tax.service';
import { LoyaltyService } from 'src/modules/loyalty/loyalty.service';
import { readSettingsForUpdate } from './business-settings.util';

/**
 * Lost settings writes: parallel saves of different sections of
 * `Restaurant.settings` must all survive.
 *
 * The fake models Postgres closely enough to reproduce the bug: reads yield to
 * the event loop (so two requests interleave), each transaction runs its own
 * callback, and `SELECT … FOR UPDATE` on the business row blocks until the
 * transaction holding it ends.
 */
function fakeDb(initial: Record<string, unknown>) {
  const row = { id: 'r-1', settings: initial };
  let lockHeld: Promise<void> | null = null;
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const writes: string[] = [];

  const makeClient = (onLock?: () => Promise<void>) => ({
    $queryRawUnsafe: jest.fn(async (sql: string) => {
      expect(sql).toContain('FOR UPDATE');
      await onLock?.();
      return [{ id: 'r-1' }];
    }),
    business: {
      findUnique: jest.fn(async () => {
        await tick();
        return { settings: structuredClone(row.settings) };
      }),
      update: jest.fn(
        async ({ data }: { data: { settings: Record<string, unknown> } }) => {
          await tick();
          row.settings = structuredClone(data.settings);
          writes.push(Object.keys(data.settings).sort().join(','));
          return { ...row };
        },
      ),
    },
    auditLog: { create: jest.fn().mockResolvedValue({}) },
    // Turning loyalty on seeds the default tiers when there are none.
    loyaltyTier: {
      count: jest.fn().mockResolvedValue(0),
      createMany: jest.fn().mockResolvedValue({ count: 3 }),
    },
  });

  const prisma = {
    ...makeClient(),
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      let release: () => void = () => undefined;
      let mine = false;
      const tx = makeClient(async () => {
        while (lockHeld) await lockHeld;
        lockHeld = new Promise<void>((r) => (release = r));
        mine = true;
      });
      try {
        return await cb(tx);
      } finally {
        if (mine) {
          lockHeld = null;
          release();
        }
      }
    }),
  };
  return { row, prisma, writes };
}

describe('Restaurant.settings writers merge under the row lock', () => {
  it('parallel UPI, tax and loyalty saves all survive', async () => {
    const { row, prisma } = fakeDb({
      timezone: 'Asia/Kolkata',
      paymentMethods: ['cash'],
    });
    const qr = new UpiService(prisma as never);
    const tax = new TaxService(prisma as never);
    const loyalty = new LoyaltyService(prisma as never);

    await Promise.all([
      qr.updateUpiSettings('r-1', { upiId: 'shop@okhdfc' } as never, 'u-1'),
      tax.updateSettings(
        'r-1',
        { enabled: true, gstConfig: { gstin: '29ABCDE1234F1Z5' } } as never,
        'u-1',
      ),
      loyalty.updateSettings('r-1', { enabled: true } as never, 'u-1'),
    ]);

    const s = row.settings as Record<string, any>;
    expect(s.upi).toMatchObject({ upiId: 'shop@okhdfc' });
    expect(s.tax).toMatchObject({ enabled: true });
    expect(s.tax.gstConfig).toMatchObject({ gstin: '29ABCDE1234F1Z5' });
    expect(s.loyalty).toMatchObject({ enabled: true });
    // Untouched keys survive too.
    expect(s).toMatchObject({
      timezone: 'Asia/Kolkata',
      paymentMethods: ['cash'],
    });
  });

  it('emits settings.changed after commit with section versions only (BE-READ-03)', async () => {
    const { prisma } = fakeDb({ versions: { tax: 3 } });
    const emitted: unknown[] = [];
    let committed = false;
    const tx = prisma.$transaction;
    prisma.$transaction = jest.fn(
      async (cb: (t: unknown) => Promise<unknown>) => {
        const out = await tx(cb);
        committed = true;
        return out;
      },
    ) as never;
    const emitter = {
      emit: jest.fn((event: string, payload: unknown) => {
        expect(committed).toBe(true);
        emitted.push([event, payload]);
      }),
    };
    const tax = new TaxService(prisma as never, emitter as never);
    await tax.updateSettings(
      'r-1',
      { enabled: true, gstConfig: { gstin: '29ABCDE1234F1Z5' } } as never,
      'u-1',
    );
    expect(emitted).toEqual([
      [
        'settings.changed',
        expect.objectContaining({
          businessId: 'r-1',
          versions: { tax: 4 },
          sections: ['tax'],
        }),
      ],
    ]);
    // Never a setting's value (the GSTIN stays on the server).
    expect(JSON.stringify(emitted)).not.toContain('29ABCDE');
  });

  it('without the lock the same interleaving loses writes (the old bug)', async () => {
    const { row, prisma } = fakeDb({});
    // Read-modify-write with no lock, as every writer used to do.
    const naive = async (key: string) => {
      const { settings } = await prisma.business.findUnique();
      await prisma.business.update({
        data: { settings: { ...settings, [key]: true } },
      });
    };
    await Promise.all([naive('a'), naive('b'), naive('c')]);
    expect(Object.keys(row.settings)).not.toEqual(['a', 'b', 'c']);
  });

  it('readSettingsForUpdate locks before reading and 404s a missing business', async () => {
    const order: string[] = [];
    const tx = {
      $queryRawUnsafe: jest.fn(async () => {
        order.push('lock');
        return [];
      }),
      business: {
        findUnique: jest.fn(async () => {
          order.push('read');
          return null;
        }),
      },
    };
    await expect(readSettingsForUpdate(tx as never, 'r-9')).rejects.toThrow(
      'Business not found',
    );
    expect(order).toEqual(['lock', 'read']);
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(
      'SELECT id FROM "businesses" WHERE id = $1 FOR UPDATE',
      'r-9',
    );
  });
});
