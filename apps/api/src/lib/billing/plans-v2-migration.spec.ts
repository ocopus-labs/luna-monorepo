import { isGatewayBilled, retiredToV2 } from './plans-v2-migration';

/**
 * Plans v2 subscription mapping (`scripts/migrate-plans-v2.ts`): old Free ->
 * Free, old Pro -> Pro, old Enterprise -> Enterprise; versions of a family
 * follow it; a live custom version and the new Starter/Growth rows are never
 * a source; gateway-billed rows stay where the gateway bills them.
 */
const plans = [
  { id: 'free-old', slug: 'free-v1', status: 'archived' },
  { id: 'pro-old', slug: 'pro-v1', status: 'archived' },
  { id: 'pro-old2', slug: 'pro-v2', status: 'archived' },
  { id: 'pro-live-custom', slug: 'pro-v4', status: 'active' },
  { id: 'ent-old', slug: 'enterprise-v1', status: 'archived' },
  { id: 'free', slug: 'free', status: 'active' },
  { id: 'starter', slug: 'starter', status: 'active' },
  { id: 'growth', slug: 'growth', status: 'active' },
  { id: 'pro', slug: 'pro', status: 'active' },
  { id: 'enterprise', slug: 'enterprise', status: 'active' },
];

describe('retiredToV2', () => {
  const map = retiredToV2(plans);

  it('maps each retired row to its family’s v2 row', () => {
    expect(map.get('free-old')?.id).toBe('free');
    expect(map.get('pro-old')?.id).toBe('pro');
    expect(map.get('pro-old2')?.id).toBe('pro');
    expect(map.get('ent-old')?.id).toBe('enterprise');
  });

  it('never moves a live version or a v2 row', () => {
    expect(map.has('pro-live-custom')).toBe(false);
    for (const id of ['free', 'starter', 'growth', 'pro', 'enterprise']) {
      expect(map.has(id)).toBe(false);
    }
    expect(map.size).toBe(4);
  });

  it('maps nothing for a family whose v2 row is missing (migration not applied)', () => {
    const before = retiredToV2(plans.filter((p) => p.id !== 'pro'));
    expect(before.has('pro-old')).toBe(false);
    expect(before.get('free-old')?.id).toBe('free');
  });
});

describe('isGatewayBilled', () => {
  it('a row with a Dodo subscription stays on its plan', () => {
    expect(
      isGatewayBilled({ source: 'dodo', dodoSubscriptionId: 'sub_1' }),
    ).toBe(true);
    expect(isGatewayBilled({ source: 'trial', dodoSubscriptionId: null })).toBe(
      false,
    );
    expect(isGatewayBilled({ source: 'comp', dodoSubscriptionId: null })).toBe(
      false,
    );
  });
});
