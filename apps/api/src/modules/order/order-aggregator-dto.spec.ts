import { ValidationPipe } from '@nestjs/common';
import { CreateOrderDto } from './dto';

/**
 * AG-02: the tax treatment is never the client's. The order routes validate
 * with `whitelist: true`, so a body naming `taxRegime` (or any other field
 * the DTO doesn't declare) loses it before the service runs; `orderSource`
 * accepts only the two staff sources.
 */
const pipe = new ValidationPipe({ transform: true, whitelist: true });
const meta = { type: 'body' as const, metatype: CreateOrderDto };

const base = {
  orderType: 'takeaway',
  items: [{ menuItemId: 'm-1', name: 'Biryani', quantity: 1, basePrice: 300 }],
};

describe('CreateOrderDto and the app-order fields', () => {
  it('strips a client-sent taxRegime and leaves a till order regular', async () => {
    const out = (await pipe.transform(
      { ...base, taxRegime: 'ecom_9_5', paymentStatus: 'paid' },
      meta,
    )) as Record<string, unknown>;
    expect(out).not.toHaveProperty('taxRegime');
    expect(out).not.toHaveProperty('paymentStatus');
  });

  it('accepts an app order body', async () => {
    const out = (await pipe.transform(
      {
        ...base,
        orderType: 'delivery',
        orderSource: 'aggregator',
        channel: 'zomato',
        externalOrderId: '#991',
      },
      meta,
    )) as Record<string, unknown>;
    expect(out).toMatchObject({
      orderSource: 'aggregator',
      channel: 'zomato',
      externalOrderId: '#991',
    });
  });

  it.each([
    [{ orderSource: 'customer_qr' }],
    [{ orderSource: 'online' }],
    [{ orderSource: 'appointment' }],
    [{ orderSource: 'aggregator', channel: 'ubereats' }],
  ])('refuses a source or app it does not know: %j', async (extra) => {
    await expect(pipe.transform({ ...base, ...extra }, meta)).rejects.toThrow();
  });
});
