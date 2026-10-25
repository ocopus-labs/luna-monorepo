// RX-23 (retail-erp-plan §6 lane D) against a REAL database (pos_test): the
// series guard on Settings › Tax save. Outlets on one GSTIN share its
// invoice / credit note / debit note / challan series, so one owner's two
// outlets on a GSTIN can't take the same prefix in a FY, while another
// owner's outlet with the same GSTIN and prefix is never compared or named.
//
// Opt-in, and it refuses any database but pos_test:
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/gstin-series.e2e-spec.ts
jest.mock('@thallesp/nestjs-better-auth', () => {
  const noopDecorator = () => () => undefined;
  return {
    AllowAnonymous: noopDecorator,
    OptionalAuth: noopDecorator,
    Session: noopDecorator,
    Roles: noopDecorator,
    AuthGuard: class {},
    AuthService: class {},
    AuthModule: class {},
  };
});
jest.mock('better-auth/node', () => ({
  fromNodeHeaders: () => new Headers(),
  toNodeHandler: () => () => undefined,
}));

import { randomUUID } from 'crypto';
import { ConflictException } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  TaxService,
  financialYearFor,
  sameGstinBusinesses,
} from 'src/modules/tax';
import { deleteTestAuditRows } from './helpers/audit-maintenance';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const gstin = (first14: string) => first14 + gstinCheckCharacter(first14);
const G = gstin('27AAPFU0939F1Z');
const G2 = gstin('29AAPFU0939F1Z');
const G3 = gstin('27AAACB1234C1Z');
const TZ = 'Asia/Kolkata';

d('GSTIN registry + series guard on pos_test (RX-23)', () => {
  let prisma: PrismaService;
  let tax: TaxService;

  const run = randomUUID().slice(0, 8);
  const ownerA = randomUUID();
  const ownerB = randomUUID();
  const manager = randomUUID();
  const ownerC = randomUUID();
  const ownerD = randomUUID();
  const franchiseId = randomUUID();
  // One franchise on G3: company outlets c1 (ownerA) and c2 (ownerC);
  // franchisee outlets f1 (recorded owner ownerA, the latent case) and f2.
  const c1 = randomUUID();
  const c2 = randomUUID();
  const f1 = randomUUID();
  const f2 = randomUUID();
  const a1 = randomUUID();
  const a2 = randomUUID();
  const a3 = randomUUID();
  const b1 = randomUUID();
  const businesses = [a1, a2, a3, b1, c1, c2, f1, f2];
  const fy = financialYearFor(4, new Date(), TZ);
  const fy4 = fy.replace(/^\d\d(\d\d)-(\d\d)$/, '$1$2');
  const lastFy4 = `${Number(fy4.slice(0, 2)) - 1}${fy4.slice(0, 2)}`;
  let n = 0;

  const taxOf = (registrationNumber: string, invoicePrefix: string) => ({
    tax: {
      enabled: true,
      regime: 'gst_india',
      registrationNumber,
      invoicePrefix,
      financialYearStart: 4,
    },
  });

  async function invoice(businessId: string, invoiceNumber: string) {
    await prisma.order.create({
      data: {
        orderNumber: `GST-${run}-${++n}`,
        status: 'completed',
        paymentStatus: 'paid',
        businessId,
        orderType: 'takeaway',
        orderChannel: 'pos',
        customerInfo: {},
        items: [],
        pricing: { subtotal: 100, taxAmount: 0, total: 100 },
        timestamps: {},
        currency: 'INR',
        invoiceNumber,
        invoicedAt: new Date(),
      } as never,
    });
  }

  async function refusal(p: Promise<unknown>) {
    const err = await p.then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(ConflictException);
    return (err as ConflictException).getResponse() as {
      code: string;
      message: string;
      details: Record<string, unknown>;
    };
  }

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    tax = new TaxService(prisma);
    for (const [id, who] of [
      [ownerA, 'a'],
      [ownerB, 'b'],
      [manager, 'm'],
      [ownerC, 'c'],
      [ownerD, 'd'],
    ] as const) {
      await prisma.user.create({
        data: { id, email: `gst-${who}-${run}@example.test`, name: who },
      });
    }
    await prisma.franchise.create({
      data: {
        id: franchiseId,
        name: `Brand ${run}`,
        slug: `gst-brand-${run}`,
        ownerId: ownerA,
      },
    });
    for (const [id, name, ownerId, settings, relation] of [
      [a1, 'Andheri', ownerA, taxOf(G, 'AND')],
      [a2, 'Bandra', ownerA, taxOf(G, 'BAN')],
      [a3, 'Bengaluru', ownerA, taxOf(G2, 'BLR')],
      // Another owner typed the same GSTIN and uses PUN.
      [b1, 'Rival', ownerB, taxOf(G, 'PUN')],
      [c1, 'Company one', ownerA, taxOf(G3, 'CMP'), 'company'],
      [c2, 'Company two', ownerC, taxOf(G3, 'CMQ'), 'company'],
      [f1, 'Franchisee one', ownerA, taxOf(G3, 'FRA'), 'franchisee'],
      [f2, 'Franchisee two', ownerD, taxOf(G3, 'FRB'), 'franchisee'],
    ] as Array<[string, string, string, object, ('company' | 'franchisee')?]>) {
      await prisma.business.create({
        data: {
          id,
          name: `${name} ${run}`,
          slug: `gst-${id.slice(0, 8)}-${run}`,
          ownerId,
          address: { country: 'India' },
          contact: {},
          businessInfo: {},
          settings,
          currency: 'INR',
          timezone: TZ,
          ...(relation ? { franchiseId, franchiseRelation: relation } : {}),
        } as never,
      });
    }
    await prisma.businessUser.create({
      data: {
        businessId: a1,
        userId: manager,
        role: 'manager',
        status: 'active',
      } as never,
    });
    // Bandra printed OLD numbers this FY and XYZ numbers last FY, then
    // moved to BAN.
    await invoice(a2, `OLD${fy4}/000001`);
    await invoice(a2, `XYZ${lastFy4}/000009`);
    await invoice(b1, `RIV${fy4}/000001`);
  });

  afterAll(async () => {
    if (!prisma) return;
    await deleteTestAuditRows(prisma, businesses);
    await prisma.order.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.businessUser.deleteMany({
      where: { businessId: { in: businesses } },
    });
    await prisma.business.deleteMany({ where: { id: { in: businesses } } });
    await prisma.franchise.deleteMany({ where: { id: franchiseId } });
    await prisma.user.deleteMany({
      where: { id: { in: [ownerA, ownerB, manager, ownerC, ownerD] } },
    });
    await prisma.$disconnect();
  });

  it('lists only the same owner’s outlets on the GSTIN', async () => {
    const same = await sameGstinBusinesses(prisma, a1);
    expect(same.map((b) => b.id)).toEqual([a2]);
    expect((await sameGstinBusinesses(prisma, b1)).map((b) => b.id)).toEqual(
      [],
    );
  });

  it('refuses a sibling’s current prefix, without case, naming it to its owner', async () => {
    const body = await refusal(
      tax.updateSettings(a1, { invoicePrefix: 'ban' }, ownerA),
    );
    expect(body.code).toBe('SERIES_PREFIX_TAKEN');
    expect(body.details).toEqual({
      prefix: 'BAN',
      financialYear: fy,
      outlet: `Bandra ${run}`,
    });
  });

  it('does not name the sibling to a manager who is not a member of it', async () => {
    const body = await refusal(
      tax.updateSettings(a1, { invoicePrefix: 'BAN' }, manager),
    );
    expect(body.details).toEqual({ prefix: 'BAN', financialYear: fy });
    expect(body.message).not.toContain('Bandra');
  });

  it('refuses a prefix a sibling issued numbers under this FY, not last FY', async () => {
    const body = await refusal(
      tax.updateSettings(a1, { invoicePrefix: 'OLD' }, ownerA),
    );
    expect(body.details.prefix).toBe('OLD');
    await expect(
      tax.updateSettings(a1, { invoicePrefix: 'XYZ' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'XYZ' });
  });

  it('never compares another owner’s outlet, even with the same GSTIN and prefix', async () => {
    await expect(
      tax.updateSettings(a1, { invoicePrefix: 'PUN' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'PUN' });
    await expect(
      tax.updateSettings(a1, { invoicePrefix: 'RIV' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'RIV' });
    // …and the rival can't learn about Andheri either.
    await expect(
      tax.updateSettings(b1, { invoicePrefix: 'RIV' }, ownerB),
    ).resolves.toMatchObject({ invoicePrefix: 'RIV' });
  });

  it('allows the same prefix on a different GSTIN of the same owner', async () => {
    await expect(
      tax.updateSettings(a3, { invoicePrefix: 'BAN' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'BAN' });
  });

  it('refuses moving an outlet onto a GSTIN whose sibling has its prefix', async () => {
    const body = await refusal(
      tax.updateSettings(a3, { registrationNumber: G }, ownerA),
    );
    expect(body.code).toBe('SERIES_PREFIX_TAKEN');
    expect(body.details.outlet).toBe(`Bandra ${run}`);
  });

  it('stores the GSTIN normalised', async () => {
    const saved = await tax.updateSettings(
      a3,
      {
        registrationNumber: ` ${G2.slice(0, 5)} ${G2.slice(5)} `.toLowerCase(),
      },
      ownerA,
    );
    expect(saved.registrationNumber).toBe(G2);
  });

  it('compares company outlets of one franchise across owners', async () => {
    const body = await refusal(
      tax.updateSettings(c2, { invoicePrefix: 'CMP' }, ownerC),
    );
    expect(body.code).toBe('SERIES_PREFIX_TAKEN');
    // ownerC neither owns nor belongs to c1: not named.
    expect(body.details).toEqual({ prefix: 'CMP', financialYear: fy });
  });

  it('never compares a franchisee with a company outlet, even under one recorded owner', async () => {
    await expect(
      tax.updateSettings(f1, { invoicePrefix: 'CMP' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'CMP' });
    await expect(
      tax.updateSettings(c1, { invoicePrefix: 'FRB' }, ownerA),
    ).resolves.toMatchObject({ invoicePrefix: 'FRB' });
    expect((await sameGstinBusinesses(prisma, f1)).map((b) => b.id)).toEqual(
      [],
    );
  });

  it('never compares two franchisees of one franchise', async () => {
    await expect(
      tax.updateSettings(f2, { invoicePrefix: 'CMP' }, ownerD),
    ).resolves.toMatchObject({ invoicePrefix: 'CMP' });
  });
});
