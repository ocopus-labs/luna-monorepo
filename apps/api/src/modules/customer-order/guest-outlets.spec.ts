/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- jest mock calls */
jest.mock('src/modules/prisma/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/inventory/stock-availability.service', () => ({
  StockAvailabilityService: class StockAvailabilityService {},
}));

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { GuestStorefrontService } from './guest-storefront.service';
import { publicBrand, publicOutlets, type OutletRow } from './guest-outlets';

/**
 * MAP-4 "Outlets near you": a brand outlet's page lists the brand's active
 * outlets, each with only what its own guest page shows (city when the
 * address is shown, pin when the map is shown). Nothing for a business
 * outside a brand; closed for a suspended or deleted one.
 */

const LIVE = { name: 'Chai Point', status: 'active', incomplete: false };

const hidden = (part: 'address' | 'map') => ({
  storefront: {
    contactVisibility: {
      phone: true,
      email: true,
      address: part !== 'address',
      map: part !== 'map',
      hours: true,
    },
  },
});

const row = (
  slug: string,
  name: string,
  settings: unknown = {},
): OutletRow & { phone?: string } => ({
  slug,
  name,
  settings,
  address: {
    street: '12 MG Road',
    city: 'Pune',
    postalCode: '411001',
    coordinates: { lat: 18.52, lng: 73.85 },
  },
});

function setup(here: Record<string, unknown> | null, rows: OutletRow[] = []) {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue(here),
      findMany: jest.fn().mockResolvedValue(rows),
    },
  };
  return { service: new GuestStorefrontService(prisma as never), prisma };
}

describe('publicOutlets', () => {
  it('city only with the address shown, pin only with the map shown; no street', () => {
    const out = publicOutlets(
      [
        row('b-baner', 'Baner'),
        row('a-aundh', 'Aundh', hidden('address')),
        row('c-camp', 'Camp', hidden('map')),
      ],
      'c-camp',
    );
    expect(out).toEqual([
      { slug: 'c-camp', name: 'Camp', city: 'Pune', pin: null, current: true },
      {
        slug: 'a-aundh',
        name: 'Aundh',
        city: null,
        pin: { lat: 18.52, lng: 73.85 },
        current: false,
      },
      {
        slug: 'b-baner',
        name: 'Baner',
        city: 'Pune',
        pin: { lat: 18.52, lng: 73.85 },
        current: false,
      },
    ]);
    expect(JSON.stringify(out)).not.toContain('MG Road');
    expect(JSON.stringify(out)).not.toContain('411001');
  });
});

describe('publicBrand', () => {
  it('only a live, finished brand', () => {
    expect(publicBrand(LIVE)).toEqual({ name: 'Chai Point' });
    expect(publicBrand(null)).toBeNull();
    expect(publicBrand({ ...LIVE, status: 'suspended' })).toBeNull();
    expect(publicBrand({ ...LIVE, incomplete: true })).toBeNull();
  });
});

describe('GuestStorefrontService.outlets', () => {
  it('a brand outlet: the brand’s active outlets, keyed on its franchise only', async () => {
    const { service, prisma } = setup(
      {
        status: 'active',
        franchiseId: 'f-1',
        franchise: LIVE,
        ...row('camp', 'Camp'),
      },
      [row('baner', 'Baner')],
    );
    const res = await service.outlets('camp');
    expect(res.brand).toEqual({ name: 'Chai Point' });
    expect(res.outlets.map((o) => [o.slug, o.current])).toEqual([
      ['camp', true],
      ['baner', false],
    ]);
    const args = prisma.business.findMany.mock.calls[0][0];
    // Stores only (no warehouse), live and set up, never the asking outlet
    // (it comes from the first read, so a brand past the cap keeps it).
    expect(args.where).toEqual({
      franchiseId: 'f-1',
      status: 'active',
      onboardingCompletedAt: { not: null },
      slug: { not: 'camp' },
      NOT: { businessKind: 'warehouse' },
    });
    // Never a contact, owner or id column.
    expect(Object.keys(args.select as object).sort()).toEqual([
      'address',
      'name',
      'settings',
      'slug',
    ]);
    expect(args.take).toBe(99);
  });

  it('not a brand outlet (or the brand is not live): empty, one query', async () => {
    const solo = setup({
      status: 'active',
      franchiseId: null,
      franchise: null,
    });
    expect(await solo.service.outlets('solo')).toEqual({
      brand: null,
      outlets: [],
    });
    expect(solo.prisma.business.findMany).not.toHaveBeenCalled();

    const draft = setup({
      status: 'active',
      franchiseId: 'f-1',
      franchise: { ...LIVE, incomplete: true },
    });
    expect((await draft.service.outlets('x')).outlets).toEqual([]);
    expect(draft.prisma.business.findMany).not.toHaveBeenCalled();
  });

  it('suspended or unknown: closed, like every guest route', async () => {
    await expect(
      setup({
        status: 'suspended',
        franchiseId: 'f-1',
        franchise: LIVE,
      }).service.outlets('x'),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(setup(null).service.outlets('x')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
