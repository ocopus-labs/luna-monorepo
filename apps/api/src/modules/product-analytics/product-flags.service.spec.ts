import { PRODUCT_FLAGS, defaultProductFlags } from '@ocopus/domain';
import { ProductAnalyticsService } from './product-analytics.service';
import {
  PRODUCT_FLAGS_MEMO_MS,
  ProductFlagsService,
  type ProductFlagsSubject,
} from './product-flags.service';

/**
 * PostHog plan §1.6: defaults until definitions load, catalog keys only,
 * local evaluation only, memoised 60 s per (user, business).
 */

const subject = (
  over: Partial<ProductFlagsSubject> = {},
): ProductFlagsSubject => ({
  userId: 'u1',
  businessId: 'b1',
  businessType: 'restaurant',
  planTier: 'pro',
  role: 'manager',
  ...over,
});

function make(env: Record<string, string | undefined>, ready = true) {
  let t = 1_000;
  const now = () => t;
  const client = {
    capture: jest.fn(),
    captureException: jest.fn(),
    shutdown: jest.fn(),
    isLocalEvaluationReady: jest.fn(() => ready),
    getAllFlags: jest.fn(() =>
      Promise.resolve({
        replay_android: true,
        not_in_catalog: true,
      }),
    ),
  };
  const analytics = new ProductAnalyticsService({
    env,
    now,
    createClient: () => client,
  });
  const flags = new ProductFlagsService(analytics, { now });
  return { flags, client, advance: (ms: number) => (t += ms) };
}

const KEYED = {
  NODE_ENV: 'development',
  POSTHOG_KEY: 'phc_x',
  POSTHOG_FLAGS_KEY: 'phs_x',
};

describe('ProductFlagsService', () => {
  it('gives every flag its default with analytics off', async () => {
    const analytics = new ProductAnalyticsService();
    const flags = new ProductFlagsService(analytics);
    await expect(flags.forUser(subject())).resolves.toEqual(
      defaultProductFlags(),
    );
  });

  it('gives defaults without a flags key, without asking the client', async () => {
    const { flags, client } = make({
      NODE_ENV: 'development',
      POSTHOG_KEY: 'phc_x',
    });
    await expect(flags.forUser(subject())).resolves.toEqual(
      defaultProductFlags(),
    );
    expect(client.isLocalEvaluationReady).not.toHaveBeenCalled();
    expect(client.getAllFlags).not.toHaveBeenCalled();
  });

  it('gives defaults until definitions load, then the evaluated values', async () => {
    const { flags, client } = make(KEYED, false);
    await expect(flags.forUser(subject())).resolves.toEqual(
      defaultProductFlags(),
    );
    expect(client.getAllFlags).not.toHaveBeenCalled();
    // Defaults weren't kept: the next request after loading evaluates.
    client.isLocalEvaluationReady.mockReturnValue(true);
    await expect(flags.forUser(subject())).resolves.toEqual({
      replay_android: true,
    });
  });

  it('returns only catalog keys, of the right kind', async () => {
    const { flags, client } = make(KEYED);
    client.getAllFlags.mockResolvedValueOnce({
      replay_android: 'yes',
      other: true,
    } as never);
    const out = await flags.forUser(subject());
    expect(Object.keys(out).sort()).toEqual(Object.keys(PRODUCT_FLAGS).sort());
    expect(out.replay_android).toBe(false);
  });

  it('evaluates locally with the business group and allowlisted properties', async () => {
    const { flags, client } = make(KEYED);
    await flags.forUser(subject());
    expect(client.getAllFlags).toHaveBeenCalledWith('u1', {
      groups: { business: 'b1' },
      groupProperties: {
        business: { business_type: 'restaurant', plan_tier: 'pro' },
      },
      personProperties: { role: 'manager' },
      flagKeys: Object.keys(PRODUCT_FLAGS),
      onlyEvaluateLocally: true,
      disableGeoip: true,
    });
  });

  it('memoises 60 s per (user, business)', async () => {
    const { flags, client, advance } = make(KEYED);
    await flags.forUser(subject());
    await flags.forUser(subject());
    expect(client.getAllFlags).toHaveBeenCalledTimes(1);
    await flags.forUser(subject({ businessId: 'b2' }));
    await flags.forUser(subject({ userId: 'u2' }));
    expect(client.getAllFlags).toHaveBeenCalledTimes(3);
    advance(PRODUCT_FLAGS_MEMO_MS);
    await flags.forUser(subject());
    expect(client.getAllFlags).toHaveBeenCalledTimes(4);
  });

  it('falls back to defaults when evaluation fails', async () => {
    const { flags, client } = make(KEYED);
    client.getAllFlags.mockRejectedValueOnce(new Error('inconclusive'));
    await expect(flags.forUser(subject())).resolves.toEqual(
      defaultProductFlags(),
    );
  });
});
