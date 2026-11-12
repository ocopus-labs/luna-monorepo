/**
 * The brand seed's entry points (the CLI `scripts/seed-brand.ts` and the
 * e2e call these): find the owner, refuse anything that isn't ours, seed,
 * dry-run counts, purge, and the logins file.
 */
import type { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  BRAND,
  staffEmailPattern,
  type BrandSpecOptions,
  brandSpec,
} from './brand-data';
import { brandExtras } from './extras';
import { verifyBooks, verifyGst } from './verify';
import {
  purgeSeed,
  seedChain,
  seedCounts,
  type SeedOptions,
  type SeedRun,
  type SeedSummary,
} from './seed';
import {
  outletIdOf,
  outletSlugOf,
  seededUsers,
  styleVariantCount,
  userIdOf,
} from './spec';

export { BRAND } from './brand-data';
export { purgeLeftovers as leftovers } from './verify';

/** Books (every month, every outlet), the closed month, GST returns, counts. */
export async function verifyBrand(prisma: PrismaService, run: SeedRun) {
  const ids = run.spec.outlets.map((o) => outletIdOf(run.spec, o.key));
  const books = await verifyBooks(prisma, run);
  const gst = await verifyGst(prisma, run);
  return {
    ok: books.clean && gst.ok,
    books,
    gst,
    counts: await seedCounts(prisma, run.spec, ids),
  };
}

/** The owner by email (never created), or a clear refusal. */
export async function findOwner(
  prisma: PrismaService,
  email: string,
): Promise<{ id: string; name: string; email: string }> {
  const u = await prisma.user.findFirst({
    where: { email: { equals: email.trim(), mode: 'insensitive' } },
    select: { id: true, name: true, email: true },
  });
  if (!u) {
    throw new Error(
      'seed-brand: no account with that owner email in this database. The brand seed never creates the owner; sign up first or pass --owner-email.',
    );
  }
  return { id: u.id, name: u.name ?? 'Owner', email: u.email };
}

export async function brandRun(
  prisma: PrismaService,
  email: string,
  guard: () => unknown,
  opts: BrandSpecOptions = {},
): Promise<SeedRun> {
  guard();
  const owner = await findOwner(prisma, email);
  const spec = brandSpec(owner.email, opts);
  const run: SeedRun = {
    spec,
    owner: {
      key: '__owner__',
      name: owner.name,
      email: owner.email,
      id: owner.id,
    },
    password: () => null,
    guard: () => void guard(),
    extras: brandExtras(),
  };
  await assertNoClash(prisma, run);
  return run;
}

/**
 * Refuse when a slug or email the seed would write belongs to a row it
 * didn't make (a different id): the seed never updates someone else's row.
 */
export async function assertNoClash(
  prisma: PrismaService,
  run: SeedRun,
): Promise<void> {
  const { spec } = run;
  const problems = [
    (await slugTaken(prisma, run)) &&
      'a business with one of the seed’s slugs already exists and isn’t the seed’s own',
    (await franchiseTaken(prisma, run)) &&
      'a franchise with the seed’s slug already exists and isn’t the seed’s own',
    (await emailTaken(prisma, run)) &&
      'a staff email the seed uses belongs to another account',
    seededUsers(spec).some(
      (u) => !staffEmailPattern(spec.prefix).test(u.email),
    ) && 'a seeded email is outside the staff+<brand>-…@example.test fence',
  ].filter(Boolean);
  if (problems.length) throw new Error(`seed-brand: ${problems.join('; ')}.`);
}

async function slugTaken(
  prisma: PrismaService,
  run: SeedRun,
): Promise<boolean> {
  const { spec } = run;
  const ids = new Set(spec.outlets.map((o) => outletIdOf(spec, o.key)));
  const rows = await prisma.business.findMany({
    where: { slug: { in: spec.outlets.map((o) => outletSlugOf(spec, o.key)) } },
    select: { id: true },
  });
  return rows.some((b) => !ids.has(b.id));
}

async function franchiseTaken(
  prisma: PrismaService,
  run: SeedRun,
): Promise<boolean> {
  const f = await prisma.franchise.findUnique({
    where: { slug: run.spec.franchise.slug },
    select: { id: true },
  });
  return !!f && f.id !== run.spec.franchise.id;
}

async function emailTaken(
  prisma: PrismaService,
  run: SeedRun,
): Promise<boolean> {
  const people = seededUsers(run.spec);
  const want = new Map(people.map((u) => [u.email, userIdOf(run.spec, u)]));
  const rows = await prisma.user.findMany({
    where: { email: { in: [...want.keys()] } },
    select: { id: true, email: true },
  });
  return rows.some((u) => want.get(u.email) !== u.id);
}

export async function seedBrand(
  prisma: PrismaService,
  run: SeedRun,
  password: string,
  opts: Omit<SeedOptions, 'variants'> = {},
): Promise<SeedSummary> {
  return seedChain(prisma, { ...run, password: () => password }, opts);
}

/** What a seed would create, and what is there now. Writes nothing. */
export async function dryRun(prisma: PrismaService, run: SeedRun) {
  const { spec } = run;
  const ids = spec.outlets.map((o) => outletIdOf(spec, o.key));
  const stores = spec.outlets.filter((o) => o.kind === 'store');
  const variants = spec.styles.reduce((a, s) => a + styleVariantCount(s), 0);
  const weight = stores.reduce((a, o) => a + o.weight, 0);
  return {
    brand: spec.franchise.name,
    version: spec.version,
    wouldCreate: {
      franchise: 1,
      outlets: spec.outlets.length,
      stores: stores.length,
      warehouses: spec.outlets.length - stores.length,
      states: new Set(spec.outlets.map((o) => o.state)).size,
      gstins: new Set(spec.outlets.map((o) => o.gstin)).size,
      staffUsers: seededUsers(spec).length,
      ownerMemberships: spec.outlets.length + 1,
      styles: spec.styles.length,
      variants,
      stockItems: variants * spec.outlets.length,
      suppliers: Object.keys(spec.suppliers).length,
      b2bBuyers: spec.buyers.length,
      customers: stores.length * spec.customers.perStore + spec.buyers.length,
      historyDays: spec.historyDays,
      approxBills: Math.round(
        spec.billsPerDay * weight * 1.25 * spec.historyDays,
      ),
    },
    existing: await seedCounts(prisma, spec, ids),
  };
}

export async function purgeBrand(prisma: PrismaService, run: SeedRun) {
  return purgeSeed(prisma, run, {
    users: true,
    emailFence: (e) => staffEmailPattern(run.spec.prefix).test(e),
  });
}

/** The staff logins (one shared password per seed), for the logins file. */
export function loginsText(
  run: SeedRun,
  password: string,
  target: string,
): string {
  const { spec } = run;
  const lines = [
    `${BRAND.name} staff logins (${target}). Emails receive nothing. Keep this file private.`,
    `Password for every staff account: ${password}`,
    `Owner: ${run.owner.email} (your own password)`,
    '',
  ];
  for (const { user } of spec.areaManagers)
    lines.push(`Area manager (all outlets)\t${user.name}\t${user.email}`);
  for (const o of spec.outlets) {
    const t = spec.outletTeam(o);
    lines.push(`${o.name}: manager\t${t.manager.name}\t${t.manager.email}`);
    for (const a of t.accountants)
      lines.push(`${o.name}: accountant\t${a.name}\t${a.email}`);
    for (const c of t.cashiers)
      lines.push(`${o.name}: staff (salesperson)\t${c.name}\t${c.email}`);
  }
  return `${lines.join('\n')}\n`;
}
