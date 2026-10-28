import { Logger } from '@nestjs/common';
import { DodoService } from './dodo.service';

/**
 * CH-2b: Dodo reads a cart line's `amount` in the smallest unit of the order
 * product's price currency, whatever the order's. An order in any other
 * currency is never sent (no gateway call is made in these tests).
 */

function service(env: Record<string, string | undefined>) {
  const config = { get: (key: string) => env[key] };
  const dodo = new DodoService(config as never);
  const create = jest.fn(() =>
    Promise.resolve({ checkout_url: 'https://dodo/x', session_id: 's-1' }),
  );
  Object.assign(dodo as unknown as Record<string, unknown>, {
    client: { checkoutSessions: { create } },
  });
  return { dodo, create };
}

const params = (
  o: { currency?: string; amountInSmallestUnit?: number } = {},
) => ({
  orderId: 'o-1',
  orderNumber: 'ORD-1',
  trackingToken: 'tok',
  businessId: 'r-1',
  amountInSmallestUnit: 45000,
  currency: 'INR',
  customerName: 'Meera',
  customerPhone: '+919876543210',
  returnUrl: 'http://localhost:5199/order/track/tok',
  ...o,
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('Dodo order checkout currency (CH-2b)', () => {
  it('the order product currency is DODO_ORDER_CURRENCY, INR by default', () => {
    expect(service({}).dodo.orderPaymentCurrency()).toBe('INR');
    expect(
      service({ DODO_ORDER_CURRENCY: 'jpy' }).dodo.orderPaymentCurrency(),
    ).toBe('JPY');
  });

  it('an order in the product currency is sent with its amount and currency in the metadata', async () => {
    const { dodo, create } = service({ DODO_ORDER_PRODUCT_ID: 'prod_1' });
    await expect(dodo.createOrderPaymentCheckout(params())).resolves.toEqual({
      checkoutUrl: 'https://dodo/x',
      sessionId: 's-1',
    });
    const [sent] = create.mock.calls[0] as unknown as [
      { product_cart: unknown; metadata: Record<string, string> },
    ];
    expect(sent.product_cart).toEqual([
      { product_id: 'prod_1', quantity: 1, amount: 45000 },
    ]);
    expect(sent.metadata).toMatchObject({
      amount_minor: '45000',
      currency: 'INR',
    });
  });

  it('an order in another currency is refused (null) without calling Dodo', async () => {
    const { dodo, create } = service({ DODO_ORDER_PRODUCT_ID: 'prod_1' });
    await expect(
      dodo.createOrderPaymentCheckout(
        params({ currency: 'JPY', amountInSmallestUnit: 1200 }),
      ),
    ).resolves.toBeNull();
    expect(create).not.toHaveBeenCalled();
  });
});
