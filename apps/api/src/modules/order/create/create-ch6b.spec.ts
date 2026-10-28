// CH-6b: the create steps' own fixes, step by step (the end-to-end ones are
// in order-create-characterization.spec.ts).
import type {
  CreateBasis,
  CreateOrderDeps,
  CreateOrderTxParams,
  Tx,
} from '../interfaces/order-create.interface';
import { createClashOf } from './create-clash';
import { writeItemRows } from './create-persist';
import { deliveryChargeOf } from './create-promotions';
import { saleTimeOf } from './create-request';
import { taxCreateLines } from './create-tax';

const NOW = new Date('2026-10-28T09:15:00.000Z');

/** A line sold tax-inclusive at 120 against an MRP of 100. */
function basis(req: Record<string, unknown>): CreateBasis {
  return {
    req: { businessId: 'r-1', now: NOW, lenient: false, ...req },
    ctx: { outlet: null },
    lines: {
      menu: { items: [] },
      priced: [{ menuItem: { id: 'm-1', mrp: 100 } }],
    },
    place: { dto: { orderType: 'takeaway' } },
    start: {
      orderNumber: 'ORD-1',
      now: NOW.toISOString(),
      items: [
        { menuItemId: 'm-1', name: 'Shampoo', quantity: 1, totalPrice: 120 },
      ],
    },
    app: null,
  } as unknown as CreateBasis;
}

function taxDeps(captureAt: Date | null = null) {
  return {
    taxAtCapture: jest.fn().mockResolvedValue(null),
    appOrderRates: jest.fn().mockReturnValue({ taxRate: 18 }),
    pricingSettings: jest.fn().mockReturnValue({}),
    resolveTax: jest.fn().mockResolvedValue({
      context: { mode: 'flat' },
      regimeDefaultRate: 18,
      rateFor: () => ({ taxRate: 18, taxInclusive: true }),
      priceInclusion: null,
    }),
    trustedCaptureAt: jest.fn().mockReturnValue(captureAt),
  } as unknown as CreateOrderDeps;
}

/** The rows `createMany` was called with. */
type Rows = { data: Record<string, unknown>[] };
const rowsOf = (fn: jest.Mock) => (fn.mock.calls[0] as [Rows])[0].data;

const onlineCapture = { online: true, flags: new Set(), notes: {} };

describe('CH-6b (1): the MRP ceiling on every server-priced line', () => {
  it('a command captured online through the outbox is refused above MRP', async () => {
    const b = basis({ offline: onlineCapture, lenient: false });
    await expect(taxCreateLines(b, taxDeps())).rejects.toMatchObject({
      response: { code: 'ORDER_ITEM_INVALID' },
    });
  });

  it('a till order without an outbox is refused too (unchanged)', async () => {
    await expect(taxCreateLines(basis({}), taxDeps())).rejects.toMatchObject({
      response: { code: 'ORDER_ITEM_INVALID' },
    });
  });

  it('a sale captured offline (lenient) is not refused: the money was taken', async () => {
    const b = basis({ offline: { online: false }, lenient: true });
    await expect(taxCreateLines(b, taxDeps())).resolves.toBeDefined();
  });
});

describe('CH-6b (4): one date for the sale', () => {
  it("the create's own clock reading, unless a trusted capture says otherwise", () => {
    const req = basis({}).req;
    expect(saleTimeOf(req, taxDeps())).toBe(NOW);
    const captured = new Date('2026-10-27T20:00:00Z');
    expect(saleTimeOf(req, taxDeps(captured))).toBe(captured);
  });
});

describe('CH-6b (5): the delivery minimum is judged on the net subtotal', () => {
  it('after line discounts and schemes, before the bill discount', async () => {
    const deliveryChargeFor = jest.fn().mockResolvedValue({ fee: 30 });
    const b = basis({ context: { actorRole: 'staff' } });
    b.place.dto = {
      orderType: 'delivery',
      discount: { type: 'fixed', value: 50 },
    } as never;
    b.start.items = [
      {
        menuItemId: 'm-1',
        name: 'Thali',
        quantity: 2,
        totalPrice: 200,
        lineDiscount: { type: 'percentage', value: 10 },
      },
      { menuItemId: 'm-2', name: 'Lassi', quantity: 1, totalPrice: 60 },
    ] as never;
    await deliveryChargeOf(b, { deliveryChargeFor } as never);
    // 200 − 10 % + 60 = 240 (it was the gross 260); the 50 off the bill
    // isn't taken off the basis.
    expect((deliveryChargeFor.mock.calls[0] as unknown[])[2]).toBe(240);
  });
});

describe('CH-6b (6): the relational line copy', () => {
  it('keeps a zero quantity and a zero price as zero (`??`, not `||`)', async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 2 });
    const tx = { orderItem: { createMany } } as unknown as Tx;
    const p = {
      businessId: 'r-1',
      orderItems: [
        { name: 'Comp water', quantity: 1, basePrice: 0, totalPrice: 0 },
        { name: 'Voided', quantity: 0, basePrice: 50, totalPrice: 0 },
      ],
    } as unknown as CreateOrderTxParams;
    await writeItemRows(tx, p, 'o-1');
    const rows = rowsOf(createMany);
    expect(rows[0]).toMatchObject({ quantity: 1, unitPrice: 0, totalPrice: 0 });
    expect(rows[1]).toMatchObject({
      quantity: 0,
      unitPrice: 50,
      totalPrice: 0,
    });
  });

  it('still fills a missing quantity with 1 and a missing total from the unit price', async () => {
    const createMany = jest.fn().mockResolvedValue({ count: 1 });
    const tx = { orderItem: { createMany } } as unknown as Tx;
    const p = {
      businessId: 'r-1',
      orderItems: [{ name: 'Old shape', price: 40 }],
    } as unknown as CreateOrderTxParams;
    await writeItemRows(tx, p, 'o-1');
    expect(rowsOf(createMany)[0]).toMatchObject({
      quantity: 1,
      unitPrice: 40,
      totalPrice: 40,
    });
  });
});

describe('CH-6b (2): the clash is read from the index name', () => {
  const clash = (index: string) => ({
    code: 'P2002',
    meta: { driverAdapterError: { cause: { constraint: { index } } } },
  });

  it.each([
    ['orders_business_id_idempotency_key_key', 'request_key'],
    // A database not yet through the FND-1b rename.
    ['orders_restaurant_id_idempotency_key_key', 'request_key'],
    ['orders_restaurant_id_channel_external_order_id_key', 'app_order'],
    ['payments_restaurant_id_idempotency_key_key', 'client_id'],
    ['orders_order_number_key', 'minted_number'],
    ['payments_payment_number_key', 'minted_number'],
    ['coupon_redemptions_order_id_live_key', 'coupon'],
    ['sync_commands_pkey', 'command'],
    ['orders_business_id_invoice_number_key', 'other'],
  ])('%s → %s', (index, kind) => {
    expect(createClashOf(clash(index))).toBe(kind);
  });

  it('no index name (an older error shape) is unknown', () => {
    expect(createClashOf({ code: 'P2002', meta: { target: ['id'] } })).toBe(
      'unknown',
    );
  });
});
