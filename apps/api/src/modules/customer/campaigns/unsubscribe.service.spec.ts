/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-call, @typescript-eslint/require-await, @typescript-eslint/no-explicit-any -- hand-built Prisma mocks are untyped */
import { signUnsubscribeToken } from 'src/lib/customers';
import { CustomerConsentService } from '../customer-consent.service';
import { UnsubscribeService } from './unsubscribe.service';

/**
 * The public unsubscribe (customers-brief §5.8): the token is the credential;
 * GET never acts; POST records `unsubscribed` with an append-only event
 * (source `unsubscribe_link`, the campaign, an IP hash), idempotently; a bad
 * token is UNSUBSCRIBE_TOKEN_INVALID; it works with the feature off.
 */
const BIZ = '00000000-0000-4000-8000-0000000000b1';
const CUS = '00000000-0000-4000-8000-0000000000a1';
const SURVIVOR = '00000000-0000-4000-8000-0000000000a2';
const CAMP = '00000000-0000-4000-8000-0000000000c1';

function setup(customer: Record<string, unknown>, state: string | null) {
  const consents = new Map<string, { state: string; noticeVersion: string }>();
  if (state)
    consents.set(String(customer.id), {
      state,
      noticeVersion: 'email-marketing-v1',
    });
  const events: Record<string, unknown>[] = [];
  const customers = new Map<string, Record<string, unknown>>([
    [String(customer.id), customer],
  ]);
  const prisma: any = {
    customer: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.restaurantId === BIZ ? (customers.get(where.id) ?? null) : null,
      ),
    },
    restaurant: {
      findUnique: jest.fn(async () => ({
        name: 'Cafe Uno',
        timezone: 'Asia/Kolkata',
        settings: {},
        enabledFeatures: [],
        address: null,
        logo: null,
      })),
    },
    campaign: { findFirst: jest.fn(async () => ({ id: CAMP })) },
    customerConsent: {
      findFirst: jest.fn(
        async ({ where }: any) => consents.get(where.customerId) ?? null,
      ),
      findUnique: jest.fn(async ({ where }: any) => {
        const k = where.restaurantId_customerId_channel_purpose;
        const c = consents.get(k.customerId);
        return c ? { ...c } : null;
      }),
      upsert: jest.fn(async ({ where, create, update }: any) => {
        const id = where.restaurantId_customerId_channel_purpose.customerId;
        consents.set(
          id,
          consents.has(id) ? { ...consents.get(id)!, ...update } : create,
        );
      }),
    },
    customerConsentEvent: {
      create: jest.fn(async ({ data }: any) => events.push(data)),
    },
    $transaction: jest.fn(async (cb: (tx: unknown) => unknown) => cb(prisma)),
  };
  const service = new UnsubscribeService(
    prisma,
    new CustomerConsentService(prisma),
  );
  return { service, prisma, consents, events, customers };
}

const token = (customerId = CUS) =>
  signUnsubscribeToken({
    restaurantId: BIZ,
    customerId,
    channel: 'email',
    campaignId: CAMP,
  });

describe('UnsubscribeService', () => {
  beforeAll(() => {
    process.env.UNSUBSCRIBE_TOKEN_KEY = 'test-unsubscribe-key-0123456789';
  });

  const live = {
    id: CUS,
    status: 'active',
    email: 'asha@gmail.com',
    mergedIntoId: null,
    erasedAt: null,
  };

  it('GET shows the business and the masked address, and changes nothing', async () => {
    const w = setup(live, 'granted');
    await expect(w.service.view(token())).resolves.toEqual({
      businessName: 'Cafe Uno',
      logoUrl: null,
      accent: null,
      palette: 'ledger',
      emailMasked: 'a•••@gmail.com',
      state: 'subscribed',
      channel: 'email',
    });
    expect(w.events).toHaveLength(0);
    expect(w.consents.get(CUS)?.state).toBe('granted');
  });

  it('POST unsubscribes once, with an event that proves it (no raw IP), then says "already"', async () => {
    const w = setup(live, 'granted');
    const first = await w.service.unsubscribe(token(), {
      ip: '203.0.113.9',
      userAgent: 'Mozilla Chrome/130',
    });
    expect(first).toMatchObject({
      state: 'unsubscribed',
      alreadyUnsubscribed: false,
      emailMasked: 'a•••@gmail.com',
    });
    expect(w.consents.get(CUS)?.state).toBe('unsubscribed');
    expect(w.events).toHaveLength(1);
    expect(w.events[0]).toMatchObject({
      fromState: 'granted',
      toState: 'unsubscribed',
      source: 'unsubscribe_link',
      campaignId: CAMP,
      actorUserId: null,
      userAgentFamily: 'chrome',
    });
    expect(String(w.events[0].ipHash)).not.toContain('203.0.113.9');

    const again = await w.service.unsubscribe(token(), {
      ip: null,
      userAgent: null,
    });
    expect(again.alreadyUnsubscribed).toBe(true);
    expect(w.events).toHaveLength(1);
  });

  it('with no consent row it still records the unsubscribe (the stricter state)', async () => {
    const w = setup(live, null);
    await w.service.unsubscribe(token(), {});
    expect(w.consents.get(CUS)?.state).toBe('unsubscribed');
    expect(w.events[0]).toMatchObject({
      fromState: null,
      toState: 'unsubscribed',
    });
  });

  it('a tampered token is UNSUBSCRIBE_TOKEN_INVALID and reveals nothing', async () => {
    const w = setup(live, 'granted');
    const t = token();
    await expect(w.service.view(`${t.slice(0, -3)}abc`)).rejects.toMatchObject({
      response: { code: 'UNSUBSCRIBE_TOKEN_INVALID' },
    });
    await expect(w.service.unsubscribe('junk', {})).rejects.toMatchObject({
      response: { code: 'UNSUBSCRIBE_TOKEN_INVALID' },
    });
    expect(w.events).toHaveLength(0);
  });

  it('a token for another business finds nobody', async () => {
    const w = setup(live, 'granted');
    const other = signUnsubscribeToken({
      restaurantId: '00000000-0000-4000-8000-0000000000ff',
      customerId: CUS,
      channel: 'email',
      campaignId: null,
    });
    await expect(w.service.unsubscribe(other, {})).rejects.toMatchObject({
      response: { code: 'UNSUBSCRIBE_TOKEN_INVALID' },
    });
  });

  it('a merged customer is unsubscribed on the survivor', async () => {
    const w = setup(
      { ...live, status: 'merged', mergedIntoId: SURVIVOR },
      null,
    );
    w.customers.set(SURVIVOR, { ...live, id: SURVIVOR });
    w.consents.set(SURVIVOR, {
      state: 'granted',
      noticeVersion: 'email-marketing-v1',
    });
    await w.service.unsubscribe(token(), {});
    expect(w.consents.get(SURVIVOR)?.state).toBe('unsubscribed');
  });

  it('follows a merge chain A → B → C to the live survivor', async () => {
    const B = '00000000-0000-4000-8000-0000000000a3';
    const w = setup({ ...live, status: 'merged', mergedIntoId: B }, null);
    w.customers.set(B, {
      ...live,
      id: B,
      status: 'merged',
      mergedIntoId: SURVIVOR,
    });
    w.customers.set(SURVIVOR, { ...live, id: SURVIVOR });
    w.consents.set(SURVIVOR, {
      state: 'granted',
      noticeVersion: 'email-marketing-v1',
    });
    await w.service.unsubscribe(token(), {});
    expect(w.consents.get(SURVIVOR)?.state).toBe('unsubscribed');
    expect(w.consents.has(B)).toBe(false);
  });

  it('an erased customer reads as already unsubscribed, with no address', async () => {
    const w = setup(
      { ...live, status: 'erased', email: null, erasedAt: new Date() },
      null,
    );
    await expect(w.service.unsubscribe(token(), {})).resolves.toMatchObject({
      alreadyUnsubscribed: true,
      emailMasked: '',
    });
    expect(w.events).toHaveLength(0);
  });
});
