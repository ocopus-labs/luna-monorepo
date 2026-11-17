// CQ-23 (PD-14): what the settle-close reads for a paid takeaway: its lines,
// and whether the business runs a kitchen screen (switched on AND on its plan).
const granted = jest.fn();
jest.mock('src/lib/billing/guest-feature', () => ({
  loadGuestFeatureState: jest.fn().mockResolvedValue({ tier: 'GROWTH' }),
  businessFeatureGranted: (...a: unknown[]) => granted(...a),
}));

import { closesOnSettle } from '@ocopus/domain';
import { kitchenDisplayInUse, settleCloseFacts } from './settle-close-facts';

const base = {
  id: 'o-1',
  tableId: null,
  timestamps: {},
  invoicedAt: null,
  suppliedAt: null,
  createdAt: new Date('2026-11-17T10:00:00Z'),
};

function dbWith(enabledFeatures: string[]) {
  return {
    business: { findUnique: jest.fn().mockResolvedValue({ enabledFeatures }) },
    table: { findFirst: jest.fn() },
    delivery: { findFirst: jest.fn() },
    subscription: { findMany: jest.fn() },
    subscriptionPlan: { findUnique: jest.fn() },
  };
}

beforeEach(() => granted.mockReset());

describe('kitchenDisplayInUse', () => {
  it('is false when the KDS is switched off, without reading the plan', async () => {
    const db = dbWith(['tables']);
    expect(await kitchenDisplayInUse(db as never, 'b-1' as never)).toBe(false);
    expect(granted).not.toHaveBeenCalled();
    expect(db.business.findUnique).toHaveBeenCalledWith({
      where: { id: 'b-1' },
      select: { enabledFeatures: true },
    });
  });
  it('switched on, the plan decides', async () => {
    granted.mockReturnValue(true);
    expect(
      await kitchenDisplayInUse(dbWith(['kds']) as never, 'b-1' as never),
    ).toBe(true);
    granted.mockReturnValue(false);
    expect(
      await kitchenDisplayInUse(dbWith(['kds']) as never, 'b-1' as never),
    ).toBe(false);
  });
});

describe('settleCloseFacts for a paid takeaway', () => {
  const pending = [{ status: 'pending' }];
  it('with a granted kitchen screen and a line cooking, it waits', async () => {
    granted.mockReturnValue(true);
    const order = {
      ...base,
      orderType: 'takeaway',
      status: 'active',
      items: pending,
    };
    const facts = await settleCloseFacts(
      dbWith(['kds']) as never,
      'b-1' as never,
      order,
    );
    expect(facts).toMatchObject({ items: pending, kitchenDisplay: true });
    expect(closesOnSettle({ status: 'active', balanceDue: 0, ...facts })).toBe(
      false,
    );
  });
  it('with the KDS on but not on the plan, it closes at once', async () => {
    granted.mockReturnValue(false);
    const order = {
      ...base,
      orderType: 'takeaway',
      status: 'active',
      items: pending,
    };
    const facts = await settleCloseFacts(
      dbWith(['kds']) as never,
      'b-1' as never,
      order,
    );
    expect(facts.kitchenDisplay).toBe(false);
    expect(closesOnSettle({ status: 'active', balanceDue: 0, ...facts })).toBe(
      true,
    );
  });
  it('kitchen done: no kitchen-screen read at all', async () => {
    const db = dbWith(['kds']);
    const order = {
      ...base,
      orderType: 'online',
      status: 'ready',
      items: pending,
    };
    const facts = await settleCloseFacts(db as never, 'b-1' as never, order);
    expect(facts).not.toHaveProperty('kitchenDisplay');
    expect(db.business.findUnique).not.toHaveBeenCalled();
  });
  it('a delivery or a table order never reads the kitchen screen', async () => {
    const db = dbWith(['kds']);
    db.delivery.findFirst.mockResolvedValue(null);
    await settleCloseFacts(db as never, 'b-1' as never, {
      ...base,
      orderType: 'delivery',
      status: 'active',
      items: pending,
    });
    expect(db.business.findUnique).not.toHaveBeenCalled();
  });
});
