/**
 * The seed's people, brand and outlets, written directly (no service takes
 * them as input): seeded users with a Better Auth credential, the franchise
 * and its owner, every outlet with its tax, inventory and branding
 * settings, the memberships, area managers (RX-34) and Enterprise coverage
 * (RX-36 pilot comp grant). A pre-existing owner is only referenced.
 */
import { hashPassword as betterAuthHash } from 'better-auth/crypto';
import { Prisma } from '@prisma/client';
import { runCoverageGrants } from 'src/lib/billing/franchise-coverage-grants';
import { oid, uid, type Ctx } from './context';
import { DAY_MS } from './time-shift';
import {
  outletSlugOf,
  seededUsers,
  userIdOf,
  type DemoOutlet,
  type DemoUser,
} from './spec';

const DAYS = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
];
const hours = (open: string, close: string) =>
  Object.fromEntries(DAYS.map((d) => [d, { open, close, isClosed: false }]));
/** While seeding (at any hour of the day): open all day. */
const OPEN_ALL_DAY = hours('00:00', '23:59');
/** After seeding: the stores' real hours. */
export const STORE_HOURS = hours('10:30', '21:30');

/** Better Auth's own scrypt hash, as sign-up stores it. */
const hashPassword = betterAuthHash as unknown as (
  p: string,
) => Promise<string>;

async function seedCredential(ctx: Ctx, u: DemoUser): Promise<void> {
  const password = ctx.run.password(u);
  if (password === null) return;
  const id = userIdOf(ctx.spec, u);
  const hash = await hashPassword(password);
  await ctx.prisma.account.upsert({
    where: { userId_providerId: { userId: id, providerId: 'credential' } },
    create: {
      id: ctx.spec.id(`account:${u.key}`),
      accountId: id,
      providerId: 'credential',
      userId: id,
      password: hash,
    },
    update: { password: hash },
  });
}

async function seedUsers(ctx: Ctx): Promise<void> {
  for (const u of seededUsers(ctx.spec)) {
    const id = userIdOf(ctx.spec, u);
    await ctx.prisma.user.upsert({
      where: { id },
      create: { id, email: u.email, name: u.name, emailVerified: true },
      update: { name: u.name, emailVerified: true },
    });
    await seedCredential(ctx, u);
  }
}

async function seedFranchise(ctx: Ctx): Promise<void> {
  const { prisma, spec } = ctx;
  const branding = spec.franchise.branding as Prisma.InputJsonValue;
  await prisma.franchise.create({
    data: {
      id: spec.franchise.id,
      name: spec.franchise.name,
      slug: spec.franchise.slug,
      ownerId: ctx.owner.id,
      description: spec.franchise.description,
      ...(branding ? { branding } : {}),
      // Incomplete until the last step writes `demoSeed.complete`.
      settings: { seededBy: spec.marker, demoSeed: { complete: false } },
      createdAt: daysBefore(ctx, spec.historyDays + 30),
    },
  });
  await prisma.franchiseUser.create({
    data: {
      franchiseId: spec.franchise.id,
      userId: ctx.owner.id,
      role: 'franchise_owner',
      status: 'active',
    },
  });
}

const daysBefore = (ctx: Ctx, days: number) =>
  new Date(ctx.now.getTime() - days * DAY_MS);

function taxSettings(ctx: Ctx, o: DemoOutlet) {
  return {
    enabled: true,
    regime: 'gst_india',
    registrationNumber: o.gstin,
    legalName: ctx.spec.legalName,
    regionCode: o.gstin.slice(0, 2),
    regionName: o.state,
    defaultTaxRate: 5,
    invoicePrefix: o.prefix,
    financialYearStart: 4,
    // Tags are MRP-inclusive (TAX-2); the apparel slab is TAX-1.
    pricesIncludeTax: true,
    // A chain over ₹10 crore: B2B invoices need an IRN in 30 days.
    gstConfig: { eInvoiceEnabled: true, einvoice: { aatoBand: '10cr_plus' } },
  };
}

function outletSettings(ctx: Ctx, o: DemoOutlet) {
  const color = ctx.spec.franchise.branding?.color as string | undefined;
  return {
    seededBy: ctx.spec.marker,
    businessHours: OPEN_ALL_DAY,
    ...(color ? { branding: { color } } : {}),
    tax: taxSettings(ctx, o),
    inventory: {
      deductFromSales: true,
      poApprovalThreshold: 150000,
      receiptCostTolerancePct: 2,
    },
    staffReturnLimit: 3000,
  };
}

function outletAddress(o: DemoOutlet) {
  return {
    street: o.street,
    city: o.city,
    state: o.state,
    postalCode: o.postalCode,
    country: 'IN',
    ...(o.lat === undefined ? {} : { coordinates: { lat: o.lat, lng: o.lng } }),
  };
}

async function seedOutlet(
  ctx: Ctx,
  o: DemoOutlet,
  index: number,
): Promise<void> {
  const { spec } = ctx;
  const joined = daysBefore(ctx, spec.historyDays + 20);
  await ctx.prisma.business.create({
    data: {
      id: oid(ctx, o.key),
      name: o.name,
      slug: outletSlugOf(spec, o.key),
      type: 'retail',
      timezone: spec.tz,
      currency: 'INR',
      ownerId: ctx.owner.id,
      createdAt: daysBefore(ctx, spec.historyDays + 30),
      address: outletAddress(o),
      contact: spec.contact(o, index),
      businessInfo: {
        type: 'retail',
        legalName: spec.legalName,
        tradeName: spec.tradeName,
        gstin: o.gstin,
        pan: spec.pan,
      },
      enabledFeatures: spec.features(o),
      // QA DSH-3: live outlets with a sales history, so setup is done.
      onboardingCompletedAt: joined,
      franchiseId: spec.franchise.id,
      franchiseRelation: 'company',
      franchiseJoinedAt: joined,
      businessKind: o.kind,
      settings: outletSettings(ctx, o),
    },
  });
  await ctx.prisma.businessUser.createMany({ data: outletMembers(ctx, o) });
}

function outletMembers(ctx: Ctx, o: DemoOutlet) {
  const businessId = oid(ctx, o.key);
  const team = ctx.spec.outletTeam(o);
  const member = (u: DemoUser, role: string) => ({
    businessId,
    userId: uid(ctx, u),
    role,
  });
  return [
    member(ctx.owner, 'restaurant_owner'),
    ...ctx.spec.chainUsers.map((c) => member(c.user, c.role)),
    member(team.manager, 'manager'),
    ...team.accountants.map((a) => member(a, 'accountant')),
    ...team.cashiers.map((c) => ({
      ...member(c, 'staff'),
      commissionType: 'percentage',
      commissionValue: 1,
    })),
  ];
}

/** Area managers: MANAGER at their outlets through the franchise (RX-34). */
async function seedAreaManagers(ctx: Ctx): Promise<void> {
  const { prisma, spec } = ctx;
  for (const { user, area } of spec.areaManagers) {
    const fu = await prisma.franchiseUser.create({
      data: {
        franchiseId: spec.franchise.id,
        userId: uid(ctx, user),
        role: 'area_manager',
        status: 'active',
      },
    });
    await prisma.franchiseUserOutlet.createMany({
      data: spec.outlets
        .filter((o) => o.area === area)
        .map((o) => ({
          franchiseId: spec.franchise.id,
          franchiseUserId: fu.id,
          businessId: oid(ctx, o.key),
        })),
    });
  }
}

export async function seedPeople(ctx: Ctx): Promise<void> {
  await seedUsers(ctx);
  await seedFranchise(ctx);
  // The spec's own outlet objects (Trendz finds a team by identity).
  for (const [index, o] of ctx.spec.outlets.entries()) {
    await seedOutlet(ctx, o, index);
  }
  await seedAreaManagers(ctx);
  // RX-36: every outlet on Enterprise coverage (the pilot comp grant).
  const report = await runCoverageGrants(ctx.prisma, {
    apply: true,
    pilotFranchiseIds: [ctx.spec.franchise.id],
    onlyFranchiseIds: [ctx.spec.franchise.id],
    now: ctx.now,
  });
  if (report.failed.length) {
    throw new Error(
      `coverage grants failed for ${report.failed.length} outlets`,
    );
  }
}

/** Real opening hours now the seeding (at any hour) is done. */
export async function openStoreHours(ctx: Ctx): Promise<void> {
  for (const o of ctx.stores) {
    const where = { id: oid(ctx, o.key) };
    const b = await ctx.prisma.business.findUniqueOrThrow({
      where,
      select: { settings: true },
    });
    await ctx.prisma.business.update({
      where,
      data: {
        settings: { ...(b.settings as object), businessHours: STORE_HOURS },
      },
    });
  }
}
