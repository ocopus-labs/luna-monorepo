import { ConflictException, ForbiddenException } from '@nestjs/common';
import type { BusinessId } from '@ocopus/domain';
import type { CashTransaction } from 'src/modules/cash-drawer';
import { assertDrawerReadyForCash, cashIntoDrawer } from './cash-tender';
import type { CashDrawerPort, Tx } from './payment-tx.types';

/**
 * CQ-3 (QA R-3, A-7, RE-5): cash needs an open drawer from the very first
 * sale. Before, `usesDrawers` meant "has ever opened a drawer", so a
 * brand-new business took cash into no drawer and its first close balanced
 * on the float alone (₹1,591 missing, "Balanced"). The port is the real
 * contract `CashDrawerService` implements; its rule (setting, default
 * required) is covered in `cash-drawer.service.spec.ts`.
 */

const BIZ = 'b-1' as BusinessId;
const tx = {} as Tx;
const entry = { id: 'p-1', type: 'payment', amount: 100 } as CashTransaction;

function drawer(
  o: {
    open?: boolean;
    required?: boolean;
    history?: boolean;
    late?: 'open' | 'late' | 'none';
  } = {},
) {
  return {
    hasOpenSession: jest.fn().mockResolvedValue(o.open ?? false),
    usesDrawers: jest.fn().mockResolvedValue(o.required ?? true),
    hasDrawerHistory: jest.fn().mockResolvedValue(o.history ?? false),
    recordTransaction: jest.fn().mockResolvedValue(o.open ?? false),
    recordLateCash: jest
      .fn()
      .mockResolvedValue(
        o.late === 'late'
          ? { outcome: 'late', sessionId: 's-1' }
          : { outcome: o.late ?? 'none' },
      ),
    recordOfflineCash: jest.fn(),
  } satisfies Record<keyof CashDrawerPort, jest.Mock>;
}

const staff = { actorRole: 'staff' };
const manager = { actorRole: 'manager' };

async function refusal(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    if (e instanceof ConflictException || e instanceof ForbiddenException) {
      return e.getResponse() as {
        code: string;
        details?: { canRecordLate: boolean };
      };
    }
    throw e;
  }
  return null;
}

describe('assertDrawerReadyForCash (CQ-3)', () => {
  it('required + no drawer open + NO history: 409 CASH_DRAWER_CLOSED (a brand-new business)', async () => {
    const d = drawer({ required: true, history: false });
    const r = await refusal(
      assertDrawerReadyForCash(d, {
        businessId: BIZ,
        lateCash: undefined,
        context: staff,
      }),
    );
    expect(r).toMatchObject({
      code: 'CASH_DRAWER_CLOSED',
      details: { canRecordLate: false },
    });
    expect(d.usesDrawers).toHaveBeenCalledWith(BIZ);
  });

  it('a manager is offered late cash only when there is a session to put it in', async () => {
    const none = await refusal(
      assertDrawerReadyForCash(drawer({ history: false }), {
        businessId: BIZ,
        lateCash: undefined,
        context: manager,
      }),
    );
    expect(none?.details?.canRecordLate).toBe(false);
    const some = await refusal(
      assertDrawerReadyForCash(drawer({ history: true }), {
        businessId: BIZ,
        lateCash: undefined,
        context: manager,
      }),
    );
    expect(some?.details?.canRecordLate).toBe(true);
  });

  it('a drawer open: passes without reading the rule', async () => {
    const d = drawer({ open: true });
    await expect(
      assertDrawerReadyForCash(d, {
        businessId: BIZ,
        lateCash: undefined,
        context: staff,
      }),
    ).resolves.toBeUndefined();
    expect(d.usesDrawers).not.toHaveBeenCalled();
  });

  it('opted out: cash with no drawer passes', async () => {
    await expect(
      assertDrawerReadyForCash(drawer({ required: false, history: true }), {
        businessId: BIZ,
        lateCash: undefined,
        context: staff,
      }),
    ).resolves.toBeUndefined();
  });

  it('STAFF asking for late cash is still refused (403)', async () => {
    const r = await refusal(
      assertDrawerReadyForCash(drawer(), {
        businessId: BIZ,
        lateCash: true,
        context: staff,
      }),
    );
    expect(r?.code).toBe('LATE_CASH_REQUIRES_MANAGER');
  });
});

describe('cashIntoDrawer (CQ-3)', () => {
  it('an open drawer takes the cash', async () => {
    await expect(
      cashIntoDrawer(
        drawer({ open: true }),
        tx,
        { businessId: BIZ, lateCash: undefined, context: staff },
        entry,
      ),
    ).resolves.toEqual({ recorded: true });
  });

  it('required + none open + no history: refused in the transaction (rolls the payment back)', async () => {
    const d = drawer({ required: true, history: false });
    const r = await refusal(
      cashIntoDrawer(
        d,
        tx,
        { businessId: BIZ, lateCash: undefined, context: staff },
        entry,
      ),
    );
    expect(r?.code).toBe('CASH_DRAWER_CLOSED');
    expect(d.usesDrawers).toHaveBeenCalledWith(BIZ, tx);
  });

  it('opted out: no drawer recorded, no refusal', async () => {
    const d = drawer({ required: false });
    await expect(
      cashIntoDrawer(
        d,
        tx,
        { businessId: BIZ, lateCash: undefined, context: staff },
        entry,
      ),
    ).resolves.toEqual({ recorded: false });
    expect(d.recordLateCash).not.toHaveBeenCalled();
  });

  it('history path unchanged: a manager late cash lands in the last session', async () => {
    await expect(
      cashIntoDrawer(
        drawer({ history: true, late: 'late' }),
        tx,
        { businessId: BIZ, lateCash: true, context: manager },
        entry,
      ),
    ).resolves.toEqual({ recorded: true, lateSessionId: 's-1' });
  });

  it('a manager late cash with no session anywhere is refused without offering late cash again', async () => {
    const r = await refusal(
      cashIntoDrawer(
        drawer({ history: false, late: 'none' }),
        tx,
        { businessId: BIZ, lateCash: true, context: manager },
        entry,
      ),
    );
    expect(r).toMatchObject({
      code: 'CASH_DRAWER_CLOSED',
      details: { canRecordLate: false },
    });
  });

  it('rider COD unchanged: money already taken is never refused', async () => {
    await expect(
      cashIntoDrawer(
        drawer({ history: false, late: 'none' }),
        tx,
        {
          businessId: BIZ,
          lateCash: undefined,
          context: { riderCollection: { deliveryId: 'd-1', driverId: null } },
        },
        entry,
      ),
    ).resolves.toEqual({ recorded: false });
  });
});
