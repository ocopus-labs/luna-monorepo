import { ForbiddenException } from '@nestjs/common';
import { BUSINESS_ROLES_KEY } from 'src/lib/common/decorators/business-roles.decorator';
import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { CatalogOverrideController } from './catalog-override.controller';
import { CatalogOverrideService } from './catalog-override.service';

/**
 * CAT-8a: outlet overrides. MANAGER+ at the outlet (never STAFF/ACCOUNTANT),
 * HQ through the franchise fallback refused at a franchisee outlet without
 * manager access, prices canonicalised before the policy check, and the
 * outlet told after commit.
 */

function setup(business: {
  franchiseRelation: string | null;
  hqAccess: string | null;
}) {
  const prisma = {
    business: { findUnique: jest.fn(() => Promise.resolve(business)) },
  };
  const brand = {
    writeOutletOverride: jest.fn(() =>
      Promise.resolve({ revision: 8, catalogId: 'brand' }),
    ),
    deleteOutletOverride: jest.fn(() =>
      Promise.resolve({ revision: undefined }),
    ),
  };
  const events: unknown[] = [];
  const audit = { create: jest.fn(() => Promise.resolve()) };
  const svc = new CatalogOverrideService(
    prisma as never,
    brand as never,
    { emit: (...a: unknown[]) => events.push(a) } as never,
    audit as never,
  );
  return { svc, brand, events, audit };
}

const hq = { role: 'franchise_owner', permissions: [], franchiseAccess: true };
const manager = { id: 'bu', role: 'manager', permissions: [] };

describe('CatalogOverrideService (CAT-8a)', () => {
  it('HQ via the franchise fallback is refused at a franchisee outlet on console access', async () => {
    const { svc, brand } = setup({
      franchiseRelation: 'franchisee',
      hqAccess: 'console',
    });
    await expect(
      svc.set('b', 'item', 'i', { price: 1 }, hq, 'u'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(svc.remove('b', 'item', 'i', hq, 'u')).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(brand.writeOutletOverride).not.toHaveBeenCalled();
    // The franchisee's own manager may.
    await svc.set('b', 'item', 'i', { price: 1 }, manager, 'u');
    expect(brand.writeOutletOverride).toHaveBeenCalled();
  });

  it('HQ may act at company outlets and franchisee outlets on manager access', async () => {
    for (const b of [
      { franchiseRelation: 'company', hqAccess: 'manager' },
      { franchiseRelation: 'franchisee', hqAccess: 'manager' },
    ]) {
      const { svc, brand } = setup(b);
      await svc.set('b', 'item', 'i', { hidden: true }, hq, 'u');
      expect(brand.writeOutletOverride).toHaveBeenCalled();
    }
  });

  it('canonicalises the price, passes only named fields, emits after the write', async () => {
    const { svc, brand, events, audit } = setup({
      franchiseRelation: 'company',
      hqAccess: 'manager',
    });
    await svc.set(
      'b',
      'option',
      'o',
      { price: 0.1 + 0.2, hidden: null },
      manager,
      'u',
    );
    expect(brand.writeOutletOverride).toHaveBeenCalledWith(
      'b',
      'option',
      'o',
      { price: '0.3', hidden: false },
      'u',
    );
    expect(events).toEqual([
      [
        'catalog.changed',
        expect.objectContaining({ businessId: 'b', revision: 8 }),
      ],
    ]);
    expect(audit.create).toHaveBeenCalled();
  });

  it('removing a missing override changes nothing (no event, no audit)', async () => {
    const { svc, events, audit } = setup({
      franchiseRelation: null,
      hqAccess: null,
    });
    expect(await svc.remove('b', 'item', 'i', manager, 'u')).toEqual({
      revision: null,
    });
    expect(events).toEqual([]);
    expect(audit.create).not.toHaveBeenCalled();
  });

  it('the routes are MANAGER+ only', () => {
    for (const handler of ['set', 'remove'] as const) {
      const roles = Reflect.getMetadata(
        BUSINESS_ROLES_KEY,
        Object.getOwnPropertyDescriptor(
          CatalogOverrideController.prototype,
          handler,
        )?.value as object,
      ) as string[];
      expect(roles).toEqual(
        expect.arrayContaining([
          USER_ROLES.MANAGER,
          USER_ROLES.RESTAURANT_OWNER,
        ]),
      );
      expect(roles).not.toContain(USER_ROLES.STAFF);
      expect(roles).not.toContain('accountant');
    }
  });
});
