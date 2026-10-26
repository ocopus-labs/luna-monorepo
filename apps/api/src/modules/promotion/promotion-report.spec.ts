/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-return, @typescript-eslint/require-await -- hand-built prisma mocks */
jest.mock('src/modules/prisma', () => ({
  PrismaService: class PrismaService {},
}));
jest.mock('src/modules/franchise', () => ({
  FranchiseService: class FranchiseService {},
}));

import { Prisma } from '@prisma/client';
import { groupOfferRows, offerReportSql } from 'src/lib/promotions';
import { isBrandWriteScoped, isCatalogScoped } from 'src/modules/catalog';
import { PromotionService } from './promotion.service';
import {
  brandTargetLabelsSql,
  outletTargetLabelsSql,
  targetIds,
} from './promotion-labels';

/**
 * RX-22: the offers report (outlet) and the names of a scheme's picks.
 * The SQL itself runs on pos_test in the retail golden (Playwright: create
 * a BOGO → sell → the report shows the use).
 */

const now = new Date('2026-10-25T10:00:00.000Z');
const row = (over: Record<string, any> = {}) => ({
  id: 'p-1',
  name: 'Tee B1G1',
  kind: 'buy_x_get_y',
  rule: {
    buyQty: 1,
    getQty: 1,
    target: { menuItemIds: ['i-tee'], variantIds: ['v-xl', 'v-gone'] },
  },
  stackable: false,
  priority: 0,
  startsOn: null,
  endsOn: null,
  days: [],
  fromTime: null,
  toTime: null,
  businessId: 'b-1',
  franchiseId: null,
  active: true,
  version: 1,
  updatedAt: now,
  ...over,
});

function setup(opts: { rows?: any[]; raw?: (sql: Prisma.Sql) => any[] } = {}) {
  const calls: Prisma.Sql[] = [];
  const prisma = {
    promotion: {
      findMany: jest.fn(async (args: any) =>
        args?.where?.id?.in && args.where.franchiseId === 'f-1'
          ? [{ id: 'p-brand' }]
          : (opts.rows ?? []),
      ),
    },
    business: {
      findUnique: jest.fn(async () => ({
        timezone: 'Asia/Kolkata',
        franchiseId: 'f-1',
      })),
    },
    $queryRaw: jest.fn(async (sql: Prisma.Sql) => {
      calls.push(sql);
      return opts.raw ? opts.raw(sql) : [];
    }),
  };
  const franchises = {
    validateFranchiseAccess: jest.fn(),
    assertHqWritable: jest.fn(),
  };
  const service = new PromotionService(
    prisma as never,
    { create: jest.fn() } as never,
    franchises as never,
  );
  return { service, prisma, calls, franchises };
}

describe('scheme pick names (RX-22)', () => {
  it('an outlet list names its picks inside its own catalog scope; a missing id has no name', async () => {
    const { service, calls } = setup({
      rows: [row()],
      raw: () => [
        { kind: 'item', id: 'i-tee', name: 'Crew tee', hint: 'CT-1' },
        {
          kind: 'variant',
          id: 'v-xl',
          name: 'Crew tee · XL / Navy',
          hint: 'CT-1-XL-NAVY',
        },
      ],
    });
    const [p] = await service.listForBusiness('b-1');
    expect(calls).toHaveLength(1);
    expect(isCatalogScoped(calls[0], 'b-1')).toBe(true);
    expect(p.targetLabels).toEqual([
      { kind: 'item', id: 'i-tee', name: 'Crew tee', hint: 'CT-1' },
      {
        kind: 'variant',
        id: 'v-xl',
        name: 'Crew tee · XL / Navy',
        hint: 'CT-1-XL-NAVY',
      },
    ]);
  });

  it('no picks, no read', async () => {
    const { service, calls } = setup({
      rows: [row({ rule: { value: 10 }, kind: 'percent_off' })],
    });
    const [p] = await service.listForBusiness('b-1');
    expect(calls).toHaveLength(0);
    expect(p.targetLabels).toBeUndefined();
  });

  it('a brand list checks HQ access first and reads the brand catalog only', async () => {
    const { service, calls, franchises } = setup({
      rows: [row({ businessId: null, franchiseId: 'f-1' })],
    });
    await service.listForFranchise('f-1', 'u-1');
    expect(franchises.validateFranchiseAccess).toHaveBeenCalledWith(
      'u-1',
      'f-1',
      expect.anything(),
    );
    expect(isBrandWriteScoped(calls[0], 'f-1')).toBe(true);
  });

  it('the label statements bind the ids, never interpolate them', () => {
    const ids = targetIds([
      { categoryIds: ["c'1"] },
      { menuItemIds: ['i-1'], variantIds: ['v-1'] },
    ]);
    for (const sql of [
      outletTargetLabelsSql('b-1', ids),
      brandTargetLabelsSql('f-1', ids),
    ]) {
      expect(sql.sql).not.toContain("c'1");
      expect(sql.values).toEqual(
        expect.arrayContaining([["c'1"], ['i-1'], ['v-1']]),
      );
    }
  });
});

describe('the offers report (RX-22)', () => {
  it('reads the business’s own invoices over its days, per currency, brand schemes marked', async () => {
    const { service, calls } = setup({
      raw: () => [
        {
          rid: 'b-1',
          currency: 'INR',
          pid: 'p-own',
          name: 'Tee B1G1',
          bills: 2,
          units: '4',
          discount: '1198.00',
          sales: '1198.00',
        },
        {
          rid: 'b-1',
          currency: 'INR',
          pid: 'p-brand',
          name: 'Brand 10%',
          bills: 5,
          units: '5',
          discount: '450.50',
          sales: '4054.50',
        },
      ],
    });
    const out = await service.reportForBusiness('b-1', { period: 'week' }, now);
    expect([out.from, out.to]).toEqual(['2026-10-19', '2026-10-25']);
    expect(out.money).toBe(true);
    // Scoped on the one business; the window is its own days (IST midnight).
    const sql = calls[0];
    expect(sql.values).toContain('b-1');
    expect(sql.values).toContainEqual(new Date('2026-10-18T18:30:00.000Z'));
    expect(out.currencies).toEqual([
      {
        currency: 'INR',
        discount: 1648.5,
        rows: [
          {
            promotionId: 'p-own',
            name: 'Tee B1G1',
            scope: 'outlet',
            bills: 2,
            units: 4,
            discount: 1198,
            sales: 1198,
          },
          {
            promotionId: 'p-brand',
            name: 'Brand 10%',
            scope: 'brand',
            bills: 5,
            units: 5,
            discount: 450.5,
            sales: 4054.5,
          },
        ],
      },
    ]);
  });

  it('a bad range is a 400 before anything is read', async () => {
    const { service, calls } = setup();
    await expect(
      service.reportForBusiness(
        'b-1',
        { from: '2026-10-25', to: '2026-10-01' },
        now,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'FINANCE_RANGE_INVALID' }),
    });
    expect(calls).toHaveLength(0);
  });

  it('offerReportSql: every part filtered on its own business (and its currency at HQ)', () => {
    const w = {
      start: new Date('2026-10-01T00:00:00Z'),
      end: new Date('2026-10-02T00:00:00Z'),
    };
    const sql = offerReportSql([
      { businessId: 'b-1', window: w, currency: 'INR' },
      { businessId: 'b-2', window: w, currency: 'AED' },
    ]);
    expect(sql.values).toEqual(
      expect.arrayContaining(['b-1', 'INR', 'b-2', 'AED']),
    );
    expect(sql.sql.match(/FROM orders o/g)).toHaveLength(2);
    expect(() => offerReportSql([])).toThrow();
  });

  it('groupOfferRows: never sums across currencies, exact in paise, money hidden when not allowed', () => {
    const rows = [
      {
        rid: 'b-1',
        currency: 'INR',
        pid: 'p',
        name: 'X',
        bills: 1,
        units: '1',
        discount: '0.10',
        sales: '0.20',
      },
      {
        rid: 'b-2',
        currency: 'INR',
        pid: 'p',
        name: 'X',
        bills: 1,
        units: '1',
        discount: '0.20',
        sales: '0.10',
      },
      {
        rid: 'b-3',
        currency: 'AED',
        pid: 'p',
        name: 'X',
        bills: 1,
        units: '1',
        discount: '5',
        sales: '5',
      },
    ];
    const out = groupOfferRows(rows, { money: true, brandIds: new Set() });
    expect(out.map((c) => [c.currency, c.discount, c.rows[0].sales])).toEqual([
      ['AED', 5, 5],
      ['INR', 0.3, 0.3],
    ]);
    const hidden = groupOfferRows(rows, {
      money: false,
      brandIds: new Set(),
      outletNames: new Map([['b-1', 'A']]),
    });
    expect(
      hidden.every(
        (c) => c.discount === null && c.rows.every((r) => r.sales === null),
      ),
    ).toBe(true);
    expect(hidden[1].rows[0].outlets.every((o) => o.discount === null)).toBe(
      true,
    );
  });
  it('groupOfferRows: without revenue visibility the order never ranks by money', () => {
    const r = (pid: string, bills: number, discount: string) => ({
      rid: 'b-1',
      currency: 'INR',
      pid,
      name: pid,
      bills,
      units: String(bills),
      discount,
      sales: discount,
    });
    const rows = [r('big', 1, '9000'), r('busy', 5, '10')];
    const seen = (money: boolean) =>
      groupOfferRows(rows, { money, brandIds: new Set() })[0].rows.map(
        (x) => x.promotionId,
      );
    expect(seen(true)).toEqual(['big', 'busy']);
    expect(seen(false)).toEqual(['busy', 'big']);
  });
});
