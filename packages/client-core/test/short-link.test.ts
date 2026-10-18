import { describe, expect, it } from 'vitest';
import { createCustomerClient } from '../src';
import { resolveShortLink, shortLinkMenuPath } from '../src/storefront/api';

/** Printed short links (`/t/<code>`, PR D1). */
describe('short links', () => {
  it('builds the same menu URL a long printed code carries', () => {
    expect(shortLinkMenuPath({ slug: 'cafe-one', tableNumber: 'T 1', token: 'a-b_c' })).toBe(
      '/order/cafe-one/T%201?t=a-b_c',
    );
    expect(shortLinkMenuPath({ slug: 'cafe-one', tableNumber: '4', token: null })).toBe(
      '/order/cafe-one/4',
    );
  });

  it('resolves through the public endpoint and maps a 404 to ApiError', async () => {
    const calls: string[] = [];
    const client = createCustomerClient({
      baseUrl: 'http://api.test',
      fetch: async (req: Request) => {
        calls.push(new URL(req.url).pathname);
        return new URL(req.url).pathname.endsWith('/K7Q2M9XD')
          ? Response.json({ slug: 'cafe-one', tableNumber: 'T1', token: 'tok' })
          : Response.json({ code: 'QR_CODE_NOT_FOUND', message: 'x' }, { status: 404 });
      },
    });
    await expect(resolveShortLink(client, 'K7Q2M9XD')).resolves.toEqual({
      slug: 'cafe-one',
      tableNumber: 'T1',
      token: 'tok',
    });
    await expect(resolveShortLink(client, 'ZZZZZZZZ')).rejects.toMatchObject({ status: 404 });
    expect(calls).toEqual(['/api/v1/public/qr/K7Q2M9XD', '/api/v1/public/qr/ZZZZZZZZ']);
  });
});
