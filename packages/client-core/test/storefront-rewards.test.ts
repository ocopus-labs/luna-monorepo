import { describe, expect, it, vi } from 'vitest';
import {
  createCustomerClient,
  createStaffClient,
  fetchLoyalty,
  parseLoyalty,
  parseReservationPage,
  updateReservation,
} from '../src';

/** CX13: the guest's rewards read, and STAFF booking contact masking. */

const row = {
  businessId: 'b1',
  name: 'Apla Adda',
  slug: 'apla-adda',
  logo: null,
  currency: 'INR',
  active: true,
  showOnGuestPages: true,
  points: 1234,
  pointsValue: 123.4,
  lifetimePoints: 1500,
  tier: { name: 'Silver', minPoints: 0, multiplier: 1 },
  nextTier: { name: 'Gold', minPoints: 2000, pointsToGo: 500 },
  progress: 0.75,
  expiring: { points: 200, on: '2026-12-31' },
  earn: { pointsPerUnit: 1, multiplier: 1 },
  redeem: {
    enabled: true,
    rate: 0.1,
    minimumPoints: 100,
    maxPctOfBill: 50,
    oncePerDay: false,
    canRedeemNow: true,
    pointsToMinimum: 0,
  },
  recent: [
    { id: 't1', at: '2026-10-21T10:00:00.000Z', kind: 'earned', points: 250, orderNumber: 'ON-42' },
    {
      id: 't2',
      at: '2026-10-20T10:00:00.000Z',
      kind: 'something-new',
      points: 5,
      orderNumber: null,
    },
  ],
  restaurantName: 'Apla Adda',
  restaurantSlug: 'apla-adda',
  tierName: 'Silver',
};

function json(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('parseLoyalty', () => {
  it('reads the `{ loyalty }` envelope with every server figure as given', () => {
    const [p] = parseLoyalty({ loyalty: [row] });
    expect(p).toMatchObject({
      slug: 'apla-adda',
      name: 'Apla Adda',
      points: 1234,
      pointsValue: 123.4,
      tier: { name: 'Silver' },
      nextTier: { name: 'Gold', pointsToGo: 500 },
      progress: 0.75,
      expiring: { points: 200, on: '2026-12-31' },
      redeem: { canRedeemNow: true, minimumPoints: 100, maxPctOfBill: 50 },
    });
    expect(p.recent[0]).toEqual({
      id: 't1',
      at: '2026-10-21T10:00:00.000Z',
      kind: 'earned',
      points: 250,
      orderNumber: 'ON-42',
    });
    // An unknown kind reads as a plain adjustment, never crashes the page.
    expect(p.recent[1].kind).toBe('adjusted');
  });

  it('reads an older server row (CX3 shape) without the new fields', () => {
    const [p] = parseLoyalty({
      loyalty: [{ restaurantName: 'Old', restaurantSlug: 'old', points: 40, tier: 'Silver' }],
    });
    expect(p).toMatchObject({ name: 'Old', slug: 'old', points: 40, recent: [], progress: null });
  });

  it('drops rows without a business, and clamps progress', () => {
    expect(parseLoyalty({ loyalty: [{ points: 1 }] })).toEqual([]);
    expect(parseLoyalty({ loyalty: [{ ...row, progress: 3 }] })[0].progress).toBe(1);
  });

  it('fetchLoyalty passes one business when asked', async () => {
    const fetch = vi.fn(async (_req: Request) => json({ loyalty: [row] }));
    const client = createCustomerClient({ baseUrl: 'https://guest.test', fetch });
    const list = await fetchLoyalty(client, { business: 'apla-adda' });
    expect(list).toHaveLength(1);
    const url = new URL((fetch.mock.calls[0][0] as Request).url);
    expect(url.pathname).toBe('/api/v1/customer-auth/me/loyalty');
    expect(url.searchParams.get('business')).toBe('apla-adda');
  });
});

describe('reservation contact for STAFF (CX13)', () => {
  it('reads the masked phone beside a null full one', () => {
    const page = parseReservationPage({
      reservations: [
        {
          id: 'a',
          customerName: 'Priya',
          customerPhone: null,
          customerPhoneMasked: '•••• 3210',
          customerEmail: null,
          customerEmailMasked: 'p•••@example.test',
          partySize: 2,
          reservationDate: '2026-10-22',
          reservationTime: '19:00',
          status: 'pending',
        },
      ],
      total: 1,
    });
    expect(page.reservations[0]).toMatchObject({
      phone: null,
      phoneMasked: '•••• 3210',
      email: null,
      emailMasked: 'p•••@example.test',
    });
  });

  it('an update without a phone leaves it out of the body (keeps the stored one)', async () => {
    const fetch = vi.fn(async (_req: Request) => json({ reservation: { id: 'r1' } }));
    const client = createStaffClient({ baseUrl: 'https://api.test', fetch });
    await updateReservation(client, 'b1', 'r1', {
      customerName: 'Priya',
      reservationDate: '2026-10-22',
      reservationTime: '19:00',
      partySize: 2,
    });
    const body = JSON.parse(await (fetch.mock.calls[0][0] as Request).text());
    expect(body).not.toHaveProperty('customerPhone');
    expect(body).not.toHaveProperty('customerEmail');

    await updateReservation(client, 'b1', 'r1', {
      customerName: 'Priya',
      customerPhone: null,
      reservationDate: '2026-10-22',
      reservationTime: '19:00',
      partySize: 2,
    });
    const cleared = JSON.parse(await (fetch.mock.calls[1][0] as Request).text());
    expect(cleared.customerPhone).toBe('');
  });
});
