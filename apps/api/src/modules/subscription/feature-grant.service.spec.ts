import { Logger } from '@nestjs/common';
import { FeatureGrantService } from './feature-grant.service';
import { SubscriptionService } from './subscription.service';
import {
  createFakeBillingDb,
  PLANS,
  seedBusiness,
} from '../../../test/helpers/fake-billing-db';

/**
 * Pricing v3 §2.2: the platform admin's grants. Tenant-scoped, audited,
 * cache-invalidating; a revoke opens the read-only grace like a lapse.
 */
const NOW = new Date('2026-10-23T10:00:00Z');
const DAY = 86_400_000;
const ADMIN = { adminId: 'u-admin', ipAddress: '1.1.1.1', userAgent: 'jest' };

function setup() {
  const db = createFakeBillingDb({
    subscriptionPlan: [PLANS.free, PLANS.pro],
    user: [{ id: 'u-owner', emailVerified: true, createdAt: new Date('2026-01-01') }],
    restaurant: [
      seedBusiness('biz-1', 'u-owner', { enabledFeatures: ['pos', 'orders', 'kds'] }),
      seedBusiness('biz-2', 'u-owner'),
    ],
  });
  const subs = new SubscriptionService(db as any, {} as any);
  const invalidate = jest
    .spyOn(subs, 'invalidateBusiness')
    .mockResolvedValue(undefined);
  const svc = new FeatureGrantService(db as any, subs);
  return { db, svc, subs, invalidate };
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('FeatureGrantService.validate', () => {
  const ok = { slug: 'tier:PRO', source: 'comp', expiresAt: new Date(NOW.getTime() + 180 * DAY), reason: 'Launch comp' };
  const field = (input: object) => {
    try {
      FeatureGrantService.validate({ ...ok, ...input }, NOW);
      return null;
    } catch (e: any) {
      expect(e.response.code).toBe('FEATURE_GRANT_INVALID');
      return e.response.details.field;
    }
  };

  it('accepts a six-month Pro comp', () => {
    expect(field({})).toBeNull();
  });

  it.each([
    [{ slug: 'tier:FREE' }, 'slug'],
    [{ slug: 'no-such-feature' }, 'slug'],
    [{ source: 'gift' }, 'source'],
    [{ expiresAt: null }, 'expiresAt'],
    [{ expiresAt: new Date(NOW.getTime() - 1) }, 'expiresAt'],
    [{ expiresAt: new Date(NOW.getTime() + 800 * DAY) }, 'expiresAt'],
  ])('refuses %o on %s', (input, f) => {
    expect(field(input)).toBe(f);
  });

  it('an add-on may have no end date', () => {
    expect(field({ source: 'addon', slug: 'lan-hub', expiresAt: null })).toBeNull();
  });
});

describe('FeatureGrantService.grant / revoke', () => {
  it('grants, audits in both logs, and drops the cache for that business', async () => {
    const t = setup();
    const expiresAt = new Date(NOW.getTime() + 180 * DAY);
    const g = await t.svc.grant(
      'biz-1',
      { slug: 'tier:PRO', source: 'comp', expiresAt, reason: 'Launch comp' },
      ADMIN,
      NOW,
    );
    expect(g).toMatchObject({ slug: 'tier:PRO', source: 'comp', live: true });
    expect(t.db.tables.businessFeatureGrant).toEqual([
      expect.objectContaining({ restaurantId: 'biz-1', slug: 'tier:PRO', createdBy: 'u-admin' }),
    ]);
    expect(t.db.tables.platformAuditLog).toEqual([
      expect.objectContaining({
        action: 'admin.billing.feature_grant',
        restaurantId: 'biz-1',
        reason: 'Launch comp',
      }),
    ]);
    expect(t.db.tables.auditLog).toEqual([
      expect.objectContaining({ restaurantId: 'biz-1', action: 'billing.feature_grant' }),
    ]);
    expect(t.invalidate).toHaveBeenCalledWith('biz-1');
    // The grant now decides the entitlement.
    const e = await t.subs.getEntitlement('biz-1', NOW);
    expect(e.tier).toBe('PRO');
  });

  it('granting the same slug and source again renews the one row', async () => {
    const t = setup();
    const input = { slug: 'kds', source: 'grandfather', reason: 'v3 move' };
    await t.svc.grant('biz-1', { ...input, expiresAt: new Date(NOW.getTime() + 90 * DAY) }, ADMIN, NOW);
    const g = await t.svc.revoke('biz-1', t.db.tables.businessFeatureGrant[0].id, 'mistake', ADMIN, NOW);
    expect(g.live).toBe(false);
    const later = new Date(NOW.getTime() + 120 * DAY);
    await t.svc.grant('biz-1', { ...input, expiresAt: later }, ADMIN, NOW);
    expect(t.db.tables.businessFeatureGrant).toHaveLength(1);
    expect(t.db.tables.businessFeatureGrant[0]).toMatchObject({
      endedAt: null,
      endReason: null,
      expiresAt: later,
    });
  });

  it('a grant id from another business is a 404 and changes nothing', async () => {
    const t = setup();
    await t.svc.grant(
      'biz-2',
      { slug: 'kds', source: 'comp', expiresAt: new Date(NOW.getTime() + DAY), reason: 'test' },
      ADMIN,
      NOW,
    );
    const id = t.db.tables.businessFeatureGrant[0].id;
    await expect(t.svc.revoke('biz-1', id, 'cross-tenant', ADMIN, NOW)).rejects.toMatchObject({
      response: { code: 'FEATURE_GRANT_NOT_FOUND' },
    });
    expect(t.db.tables.businessFeatureGrant[0].endedAt).toBeNull();
  });

  it('revoking opens the read-only grace for what the grant gave', async () => {
    const t = setup();
    await t.db.$transaction((tx: any) => t.subs.createFreeRow(tx, 'biz-1', 'u-owner', null));
    await t.svc.grant(
      'biz-1',
      { slug: 'kds', source: 'comp', expiresAt: new Date(NOW.getTime() + 30 * DAY), reason: 'test' },
      ADMIN,
      NOW,
    );
    const id = t.db.tables.businessFeatureGrant[0].id;
    await t.svc.revoke('biz-1', id, 'ended early', ADMIN, NOW);
    expect(t.db.tables.businessFeatureGrant[0]).toMatchObject({
      endReason: 'revoked',
      endedBy: 'u-admin',
    });
    expect(t.db.tables.restaurant[0].featureGraceExpiresAt.getTime()).toBe(NOW.getTime() + 7 * DAY);
    await expect(t.svc.revoke('biz-1', id, 'again', ADMIN, NOW)).rejects.toMatchObject({
      response: { code: 'FEATURE_GRANT_ENDED' },
    });
  });

  it('needs a reason and a real business', async () => {
    const t = setup();
    const input = { slug: 'kds', source: 'comp', expiresAt: new Date(NOW.getTime() + DAY) };
    await expect(t.svc.grant('biz-1', { ...input, reason: ' ' }, ADMIN, NOW)).rejects.toMatchObject({
      response: { code: 'REASON_REQUIRED' },
    });
    await expect(t.svc.grant('nope', { ...input, reason: 'test' }, ADMIN, NOW)).rejects.toMatchObject({
      response: { code: 'BUSINESS_NOT_FOUND' },
    });
  });

  it('lists only this business\'s grants, live first', async () => {
    const t = setup();
    t.db.tables.businessFeatureGrant.push(
      { id: 'a', restaurantId: 'biz-1', slug: 'kds', source: 'comp', expiresAt: new Date(NOW.getTime() - DAY), endedAt: null, createdAt: new Date(NOW.getTime() - 1) },
      { id: 'b', restaurantId: 'biz-1', slug: 'lan-hub', source: 'comp', expiresAt: null, endedAt: null, createdAt: new Date(NOW.getTime() - 2) },
      { id: 'c', restaurantId: 'biz-2', slug: 'kds', source: 'comp', expiresAt: null, endedAt: null, createdAt: NOW },
    );
    const list = await t.svc.list('biz-1', NOW);
    expect(list.map((g) => [g.id, g.live])).toEqual([
      ['b', true],
      ['a', false],
    ]);
  });
});
