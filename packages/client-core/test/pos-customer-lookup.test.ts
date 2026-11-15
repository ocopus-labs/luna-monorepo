import { describe, expect, it, vi } from 'vitest';
import { createStaffClient, findCustomerByPhone } from '../src';

// CQ-22: an unknown phone at the till is `200 { customer: null }`, not a 404.

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const lookup = (response: Response) => {
  const fetch = vi.fn(async () => response);
  return {
    fetch,
    run: () => findCustomerByPhone(createStaffClient({ baseUrl: 'https://api.test', fetch }), 'b-1', '9876543210'),
  };
};

describe('findCustomerByPhone', () => {
  it('200 { customer: null } is nobody', async () => {
    await expect(lookup(json(200, { customer: null })).run()).resolves.toBeNull();
  });

  it('a 404 from an older API is nobody too', async () => {
    await expect(
      lookup(json(404, { statusCode: 404, code: 'CUSTOMER_NOT_FOUND', message: 'Customer not found' })).run(),
    ).resolves.toBeNull();
  });

  it('a match is the customer, the phone sent in the body only', async () => {
    const l = lookup(json(200, { customer: { id: 'c-1', name: 'Asha', status: 'active', phone: '+919876543210', phoneMasked: '••3210' } }));
    await expect(l.run()).resolves.toEqual({ id: 'c-1', name: 'Asha', phone: '+919876543210' });
    const req = (l.fetch.mock.calls[0] as unknown as [Request])[0];
    expect(req.url).not.toContain('9876');
  });

  it('any other failure still throws', async () => {
    await expect(lookup(json(500, { statusCode: 500, message: 'x' })).run()).rejects.toBeTruthy();
  });
});
