// brand-seed (scripts/seed-brand.ts, docs/runbooks/brand-seed.md): the
// guards, and the purge's scope on a REAL database (pos_test).
//
// - the target guard: pos_test by default; `pos` refused unless BOTH
//   `--target=pos` and `--i-have-a-backup` AND DATABASE_URL names `pos`;
//   any other database, or a DIRECT_DATABASE_URL elsewhere, refused;
// - the email fence matches only the seed's own staff addresses;
// - pos_test: a small copy of the brand (own key `nvtest`: DC + 2 stores,
//   4 styles, 3 days) seeded for an existing owner, re-run as a no-op,
//   then purged: zero rows left in any table for its outlets, franchise
//   and staff, while the owner, the owner's own business and look-alike
//   rows the seed didn't make (same slug prefix, same email pattern) stay;
// - the seed refuses to start when the guard throws (nothing written) and
//   when the owner doesn't exist.
//
// The guard tests always run; the database part only on pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/brand-seed.e2e-spec.ts --forceExit
import { randomBytes, randomUUID } from 'crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import dotenv from 'dotenv';

{
  const url = process.env.DATABASE_URL;
  const file = process.env.RETAIL_DEMO_ENV || join(__dirname, '..', '.env');
  if (existsSync(file)) dotenv.config({ path: file, quiet: true });
  process.env.DATABASE_URL = url;
  delete process.env.DIRECT_DATABASE_URL;
  process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
}

import { Logger } from '@nestjs/common';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  assertBrandTarget,
  brandTargetFromProcess,
} from '../scripts/retail-demo/guard';
import {
  BRAND,
  staffEmail,
  staffEmailPattern,
} from '../scripts/retail-demo/brand-data';
import {
  brandRun,
  findOwner,
  purgeBrand,
  seedBrand,
} from '../scripts/retail-demo/brand-plan';
import { outletIdOf, seededUsers, userIdOf } from '../scripts/retail-demo/spec';
import { purgeBusinesses } from './helpers/golden-cleanup';

const at = (db: string) =>
  `postgresql://u:p@localhost:5432/${db}?schema=public`;
const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

type Column = 'business_id' | 'franchise_id' | 'user_id';

/** Rows any table holds for these ids (by business_id / franchise_id / user_id). */
async function rowsIn(
  prisma: PrismaService,
  column: Column,
  ids: string[],
): Promise<Record<string, number>> {
  const tables = await prisma.$queryRaw<{ table_name: string }[]>`
    SELECT c.table_name FROM information_schema.columns c
      JOIN information_schema.tables t
        ON t.table_schema = c.table_schema AND t.table_name = c.table_name
     WHERE c.table_schema = 'public' AND c.column_name = ${column}
       AND t.table_type = 'BASE TABLE'`;
  const out: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [{ n }] = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM "${table_name}" WHERE ${column} = ANY($1::text[])`,
      ids,
    );
    if (n) out[table_name] = n;
  }
  return out;
}

/** An existing account with a business of its own (the seed must not touch it). */
async function existingOwner(
  prisma: PrismaService,
  o: { id: string; email: string; businessId: string; slug: string },
): Promise<void> {
  await prisma.user.create({
    data: { id: o.id, email: o.email, name: 'E2E Owner' },
  });
  await prisma.business.create({
    data: {
      id: o.businessId,
      name: 'Owner’s own cafe',
      slug: o.slug,
      type: 'cafe',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      ownerId: o.id,
      address: {},
      contact: {},
      businessInfo: {},
      settings: {},
    } as never,
  });
  await prisma.businessUser.create({
    data: { businessId: o.businessId, userId: o.id, role: 'restaurant_owner' },
  });
}

describe('brand-seed target guard', () => {
  it('defaults to pos_test and refuses pos without both flags', () => {
    expect(assertBrandTarget({ url: at('pos_test') })).toBe('pos_test');
    expect(() => assertBrandTarget({ url: at('pos') })).toThrow(
      /refuses the dev database `pos`/,
    );
    expect(() => assertBrandTarget({ url: at('pos'), backup: true })).toThrow(
      /refuses the dev database `pos`/,
    );
    expect(() => assertBrandTarget({ url: at('pos'), target: 'pos' })).toThrow(
      /--i-have-a-backup/,
    );
    expect(
      assertBrandTarget({ url: at('pos'), target: 'pos', backup: true }),
    ).toBe('pos');
  });

  it('--target=pos needs DATABASE_URL to really name pos', () => {
    for (const db of ['pos_test', 'pos2', 'postgres', 'pos_prod']) {
      expect(() =>
        assertBrandTarget({ url: at(db), target: 'pos', backup: true }),
      ).toThrow(/names another database/);
    }
    expect(() =>
      assertBrandTarget({ url: 'not a url', target: 'pos', backup: true }),
    ).toThrow(/no valid database/);
  });

  it('refuses other targets, other databases and a split DIRECT_DATABASE_URL', () => {
    expect(() =>
      assertBrandTarget({ url: at('pos_test'), target: 'prod' }),
    ).toThrow(/--target must be/);
    for (const db of ['pos_test2', 'postgres', 'staging']) {
      expect(() => assertBrandTarget({ url: at(db) })).toThrow(
        /must name pos_test/,
      );
    }
    expect(() => assertBrandTarget({ url: '' })).toThrow(/no valid/);
    expect(() =>
      assertBrandTarget({ url: at('pos_test'), directUrl: at('pos') }),
    ).toThrow(/DIRECT_DATABASE_URL/);
    expect(() =>
      assertBrandTarget({
        url: at('pos'),
        directUrl: at('pos_test'),
        target: 'pos',
        backup: true,
      }),
    ).toThrow(/DIRECT_DATABASE_URL/);
  });

  it('reads argv: both flags, in any order', () => {
    const env = { DATABASE_URL: at('pos') } as NodeJS.ProcessEnv;
    expect(() => brandTargetFromProcess(['node', 's'], env)).toThrow();
    expect(() =>
      brandTargetFromProcess(['node', 's', '--target=pos'], env),
    ).toThrow(/--i-have-a-backup/);
    expect(() =>
      brandTargetFromProcess(['node', 's', '--i-have-a-backup'], env),
    ).toThrow(/refuses/);
    expect(
      brandTargetFromProcess(
        ['node', 's', '--i-have-a-backup', '--target=pos'],
        env,
      ),
    ).toBe('pos');
  });

  it('the email fence matches only the seed’s own staff addresses', () => {
    const fence = staffEmailPattern();
    expect(fence.test(staffEmail({ role: 'manager', n: 1 }))).toBe(true);
    expect(fence.test(`staff+${BRAND.key}-staff-10@example.test`)).toBe(true);
    for (const e of [
      'technicalrohit06@gmail.com',
      `staff+${BRAND.key}-manager-1@example.in`,
      `staff+${BRAND.key}x-manager-1@example.test`,
      `xstaff+${BRAND.key}-manager-1@example.test`,
      `staff+${BRAND.key}-manager-1@example.test.evil.com`,
      `staff+${BRAND.key}-Manager-1@example.test`,
    ]) {
      expect({ e, ok: fence.test(e) }).toEqual({ e, ok: false });
    }
  });
});

d('brand-seed on pos_test: seed, re-run, purge scope', () => {
  jest.setTimeout(900_000);
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = `bs-e2e-owner-${run}`;
  const ownerEmail = `bs-e2e-owner-${run}@example.test`;
  const ownBiz = `bs-e2e-own-${run}`;
  const decoyBiz = `bs-e2e-decoy-${run}`;
  const decoyUser = `bs-e2e-decoy-user-${run}`;
  const KEY = 'nvtest';
  const opts = {
    key: KEY,
    outletKeys: ['dc', 'lower-parel', 'indiranagar'],
    styleIds: ['nv-oxford', 'nv-kurta', 'nv-anarkali', 'nv-socks'],
    historyDays: 3,
    extras: false,
  };
  const ok = () => assertBrandTarget({ url: process.env.DATABASE_URL });

  const rowsFor = (column: Column, ids: string[]) =>
    rowsIn(prisma, column, ids);

  beforeAll(async () => {
    Logger.overrideLogger(['error']);
    prisma = new PrismaService();
    await prisma.$connect();
    await existingOwner(prisma, {
      id: ownerId,
      email: ownerEmail,
      businessId: ownBiz,
      slug: `bs-e2e-own-${run}`,
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    try {
      await purgeBrand(prisma, await brandRun(prisma, ownerEmail, ok, opts));
    } catch {
      // Nothing seeded (the owner went first): nothing to purge.
    }
    await purgeBusinesses(prisma, [ownBiz, decoyBiz]);
    await prisma.user.deleteMany({
      where: { id: { in: [ownerId, decoyUser] } },
    });
    await prisma.$disconnect();
  });

  it('refuses a missing owner, and writes nothing when the guard throws', async () => {
    await expect(
      findOwner(prisma, `nobody-${run}@example.test`),
    ).rejects.toThrow(/never creates the owner/);
    const refuse = () => {
      throw new Error('refused');
    };
    await expect(brandRun(prisma, ownerEmail, refuse, opts)).rejects.toThrow(
      'refused',
    );
    const r = await brandRun(prisma, ownerEmail, ok, opts);
    await expect(
      seedBrand(prisma, { ...r, guard: refuse }, 'x'),
    ).rejects.toThrow('refused');
    expect(
      await prisma.franchise.count({ where: { id: r.spec.franchise.id } }),
    ).toBe(0);
  });

  it('seeds the small copy for the owner, and a re-run is a no-op', async () => {
    const r = await brandRun(prisma, ownerEmail, ok, opts);
    const first = await seedBrand(prisma, r, `Nv-${run}`);
    expect(first.seeded).toBe(true);
    expect(first.counts.outlets).toBe(3);
    expect(first.counts.orders).toBeGreaterThan(10);
    const ids = r.spec.outlets.map((o) => outletIdOf(r.spec, o.key));
    // The owner: owner of every outlet and of the brand, through the
    // normal membership tables.
    expect(
      await prisma.businessUser.count({
        where: {
          userId: ownerId,
          businessId: { in: ids },
          role: 'restaurant_owner',
        },
      }),
    ).toBe(3);
    expect(
      await prisma.franchiseUser.count({
        where: {
          userId: ownerId,
          franchiseId: r.spec.franchise.id,
          role: 'franchise_owner',
        },
      }),
    ).toBe(1);
    const again = await seedBrand(
      prisma,
      await brandRun(prisma, ownerEmail, ok, opts),
      'y',
    );
    expect(again.seeded).toBe(false);
    expect(again.counts).toEqual(first.counts);
  });

  it('purge removes exactly the seed: zero rows left, the owner and look-alikes stay', async () => {
    const r = await brandRun(prisma, ownerEmail, ok, opts);
    const ids = r.spec.outlets.map((o) => outletIdOf(r.spec, o.key));
    const staff = seededUsers(r.spec).map((u) => userIdOf(r.spec, u));
    // Look-alikes the seed didn't make: same slug prefix, same email shape.
    await prisma.business.create({
      data: {
        id: decoyBiz,
        name: 'Decoy',
        slug: `${KEY}-decoy-${run}`,
        type: 'retail',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: { seededBy: `brand-seed:${KEY}` },
      } as never,
    });
    await prisma.user.create({
      data: {
        id: decoyUser,
        email: `staff+${KEY}-staff-99@example.test`,
        name: 'Decoy',
      },
    });
    const ownBefore = await prisma.business.findUniqueOrThrow({
      where: { id: ownBiz },
    });
    expect(
      Object.keys(await rowsFor('business_id', ids)).length,
    ).toBeGreaterThan(20);

    const out = await purgeBrand(prisma, r);
    expect(out).toMatchObject({ outlets: 3, franchise: true, kept: 0 });
    expect(out.users).toBe(staff.length);

    // Everything but the platform audit rows (the coverage grants): those
    // stay, as the platform-wide hash chain needs them; ids only.
    const { platform_audit_logs: kept, ...left } = await rowsFor(
      'business_id',
      ids,
    );
    expect(left).toEqual({});
    expect(kept).toBeGreaterThan(0);
    const franchiseLeft = await rowsFor('franchise_id', [r.spec.franchise.id]);
    expect(franchiseLeft).toEqual({});
    expect(await rowsFor('user_id', staff)).toEqual({});
    expect(await prisma.business.count({ where: { id: { in: ids } } })).toBe(0);
    expect(
      await prisma.franchise.count({ where: { id: r.spec.franchise.id } }),
    ).toBe(0);
    expect(await prisma.user.count({ where: { id: { in: staff } } })).toBe(0);
    // What stays: the owner, the owner's own business and membership, the
    // look-alikes.
    expect(
      await prisma.user.count({ where: { id: { in: [ownerId, decoyUser] } } }),
    ).toBe(2);
    expect(
      await prisma.business.findUniqueOrThrow({ where: { id: ownBiz } }),
    ).toEqual(ownBefore);
    expect(
      await prisma.businessUser.count({
        where: { businessId: ownBiz, userId: ownerId },
      }),
    ).toBe(1);
    expect(await prisma.business.count({ where: { id: decoyBiz } })).toBe(1);
    // A second purge finds nothing.
    expect(await purgeBrand(prisma, r)).toEqual({
      outlets: 0,
      franchise: false,
      users: 0,
      kept: 0,
    });
  });
});
