import { ConflictException } from '@nestjs/common';
import { gstinCheckCharacter } from '@ocopus/domain';
import { assertSeriesPrefixFree, sameGstinBusinesses } from './gstin-registry';

/**
 * RX-23: the same-GSTIN helper is scoped to one owner (or one franchise
 * company), and the series guard refuses a prefix a sibling uses or issued
 * under this FY, naming the sibling only to someone who can see it.
 */

const G = '27AAPFU0939F1Z' + gstinCheckCharacter('27AAPFU0939F1Z');
const G2 = '29AAPFU0939F1Z' + gstinCheckCharacter('29AAPFU0939F1Z');
const tax = (registrationNumber: string, invoicePrefix?: string) => ({
  tax: { regime: 'gst_india', registrationNumber, invoicePrefix },
});

function mocks(opts: {
  acting?: Record<string, unknown> | null;
  candidates?: Array<Record<string, unknown>>;
  issued?: Array<{ business_id: string }>;
  member?: boolean;
}) {
  return {
    business: {
      findUnique: jest.fn().mockResolvedValue(
        opts.acting === undefined
          ? {
              ownerId: 'owner-a',
              franchiseId: null,
              franchiseRelation: null,
              settings: tax(G, 'AND'),
            }
          : opts.acting,
      ),
      findMany: jest.fn().mockResolvedValue(opts.candidates ?? []),
    },
    businessUser: {
      findFirst: jest
        .fn()
        .mockResolvedValue(opts.member ? { id: 'bu-1' } : null),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue(opts.issued ?? []),
  };
}

describe('sameGstinBusinesses', () => {
  it('asks only for the same owner’s businesses and keeps those on the GSTIN', async () => {
    const m = mocks({
      candidates: [
        { id: 'b2', name: 'Bandra', ownerId: 'owner-a', settings: tax(G) },
        { id: 'b3', name: 'Blr', ownerId: 'owner-a', settings: tax(G2) },
        {
          id: 'b4',
          name: 'Lower',
          ownerId: 'owner-a',
          settings: tax(G.toLowerCase()),
        },
        {
          id: 'b5',
          name: 'VAT',
          ownerId: 'owner-a',
          settings: { tax: { regime: 'vat_eu', registrationNumber: G } },
        },
      ],
    });
    const out = await sameGstinBusinesses(m as never, 'b1');
    expect(out.map((b) => b.id)).toEqual(['b2', 'b4']);
    expect(m.business.findMany.mock.calls[0][0].where).toEqual({
      id: { not: 'b1' },
      OR: [
        {
          ownerId: 'owner-a',
          OR: [
            { franchiseRelation: null },
            { franchiseRelation: { not: 'franchisee' } },
          ],
        },
      ],
    });
  });

  it('adds the franchise company only for a company-owned outlet', async () => {
    const company = mocks({
      acting: {
        ownerId: 'owner-a',
        franchiseId: 'f1',
        franchiseRelation: 'company',
        settings: tax(G),
      },
    });
    await sameGstinBusinesses(company as never, 'b1');
    expect(company.business.findMany.mock.calls[0][0].where.OR).toEqual([
      {
        ownerId: 'owner-a',
        OR: [
          { franchiseRelation: null },
          { franchiseRelation: { not: 'franchisee' } },
        ],
      },
      { franchiseId: 'f1', franchiseRelation: 'company' },
    ]);

    const franchisee = mocks({
      acting: {
        ownerId: 'owner-a',
        franchiseId: 'f1',
        franchiseRelation: 'franchisee',
        settings: tax(G),
      },
    });
    await sameGstinBusinesses(franchisee as never, 'b1');
    // A franchisee is a separate legal entity: only the same owner's
    // franchisee outlets in that franchise, never company or own outlets.
    expect(franchisee.business.findMany.mock.calls[0][0].where.OR).toEqual([
      {
        ownerId: 'owner-a',
        franchiseId: 'f1',
        franchiseRelation: 'franchisee',
      },
    ]);
  });

  it('returns nothing without a valid GSTIN and never lists candidates then', async () => {
    const m = mocks({
      acting: {
        ownerId: 'owner-a',
        franchiseId: null,
        franchiseRelation: null,
        settings: tax('27AAPFU0939F1ZX'),
      },
    });
    expect(await sameGstinBusinesses(m as never, 'b1')).toEqual([]);
    expect(m.business.findMany).not.toHaveBeenCalled();
    expect(
      await sameGstinBusinesses(mocks({ acting: null }) as never, 'b1'),
    ).toEqual([]);
  });
});

describe('assertSeriesPrefixFree', () => {
  const input = {
    businessId: 'b1',
    userId: 'owner-a',
    gstin: G,
    prefix: 'BAN',
    financialYear: '2026-27',
  };
  const bandra = {
    id: 'b2',
    name: 'Bandra',
    ownerId: 'owner-a',
    settings: tax(G, 'ban'),
  };

  async function refusal(p: Promise<unknown>) {
    const err = await p.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    return (err as ConflictException).getResponse() as Record<string, any>;
  }

  it('locks the GSTIN first, then passes with no siblings', async () => {
    const m = mocks({});
    await expect(assertSeriesPrefixFree(m as never, input)).resolves.toBe(
      undefined,
    );
    expect(m.$executeRaw).toHaveBeenCalledTimes(1);
    expect(m.$executeRaw.mock.calls[0].slice(1)).toEqual([`gstin-series:${G}`]);
    expect(m.$queryRaw).not.toHaveBeenCalled();
  });

  it('refuses a sibling’s current prefix (any case) and names it to its owner', async () => {
    const body = await refusal(
      assertSeriesPrefixFree(mocks({ candidates: [bandra] }) as never, input),
    );
    expect(body).toMatchObject({
      code: 'SERIES_PREFIX_TAKEN',
      details: { prefix: 'BAN', financialYear: '2026-27', outlet: 'Bandra' },
    });
  });

  it('keeps the sibling anonymous for a caller who neither owns nor belongs to it', async () => {
    const body = await refusal(
      assertSeriesPrefixFree(mocks({ candidates: [bandra] }) as never, {
        ...input,
        userId: 'manager-x',
      }),
    );
    expect(body.details).toEqual({ prefix: 'BAN', financialYear: '2026-27' });
    expect(body.message).not.toContain('Bandra');
  });

  it('names it to an active member of the sibling', async () => {
    const m = mocks({ candidates: [bandra], member: true });
    const body = await refusal(
      assertSeriesPrefixFree(m as never, { ...input, userId: 'manager-x' }),
    );
    expect(body.details.outlet).toBe('Bandra');
    expect(m.businessUser.findFirst).toHaveBeenCalledWith({
      where: { userId: 'manager-x', businessId: 'b2', status: 'active' },
      select: { id: true },
    });
  });

  it('compares the compact prefix the numbers print (INV-KOL ≡ INVK, empty ≡ INV)', async () => {
    const kol = { ...bandra, settings: tax(G, 'INV-KOL') };
    await refusal(
      assertSeriesPrefixFree(mocks({ candidates: [kol] }) as never, {
        ...input,
        prefix: 'invk',
      }),
    );
    const none = { ...bandra, settings: tax(G) };
    await refusal(
      assertSeriesPrefixFree(mocks({ candidates: [none] }) as never, {
        ...input,
        prefix: '',
      }),
    );
  });

  it('refuses a prefix a sibling issued numbers under this FY, scoped to the siblings', async () => {
    const m = mocks({
      candidates: [{ ...bandra, settings: tax(G, 'NEW') }],
      issued: [{ business_id: 'b2' }],
    });
    const body = await refusal(
      assertSeriesPrefixFree(m as never, { ...input, prefix: 'Old' }),
    );
    expect(body.details).toMatchObject({ prefix: 'OLD', outlet: 'Bandra' });
    const sql = m.$queryRaw.mock.calls[0][0];
    expect(sql.values).toEqual([['b2'], ['OLD2627/%', 'OLD/2026-27/%']]);
    expect(sql.sql).toContain('"orders"');
    expect(sql.sql).toContain('"invoice_number"');
  });

  it('checks every series column and passes when none has the head', async () => {
    const m = mocks({ candidates: [{ ...bandra, settings: tax(G, 'NEW') }] });
    await expect(
      assertSeriesPrefixFree(m as never, { ...input, prefix: 'OLD' }),
    ).resolves.toBe(undefined);
    const tables = m.$queryRaw.mock.calls.map((c) => c[0].sql as string);
    expect(tables.some((s) => s.includes('"refunds"'))).toBe(true);
    expect(tables.some((s) => s.includes('"credit_note_number"'))).toBe(true);
  });

  it('escapes LIKE wildcards in a legacy prefix', async () => {
    const m = mocks({ candidates: [{ ...bandra, settings: tax(G, 'NEW') }] });
    await assertSeriesPrefixFree(m as never, { ...input, prefix: 'A_B%' });
    expect(m.$queryRaw.mock.calls[0][0].values[1]).toEqual([
      'AB2627/%',
      'A\\_B\\%/2026-27/%',
    ]);
  });
});
