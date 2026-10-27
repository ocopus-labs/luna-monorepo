/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-argument -- fake-db rows and jest mock args are untyped */
// QA-F2 (POS-1): the till finds a return credit by the short number printed
// on the exchange slip (the id's first 8 hex digits, any case), resolved
// within the business only; the full id still works; two credits of one
// business sharing the short number are refused, never guessed.
import { ConflictException } from '@nestjs/common';
import {
  readReturnCredit,
  resolveReturnCreditId,
  SHORT_CREDIT_NUMBER_PATTERN,
} from './return-credit';

const ID = 'e72084d6-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const BUSINESS = 'biz-1';

interface Row {
  id: string;
  businessId: string;
  orderId: string;
  currency: string;
  creditAmount: number | null;
  creditBalance: number | null;
  creditExpiresAt: Date | null;
}

/** A `salesReturn` delegate over rows, honouring the filters these helpers use. */
function fakeDb(rows: Row[]) {
  const matches = (r: Row, where: any) =>
    r.businessId === where.businessId &&
    (where.creditBalance?.not !== null || r.creditBalance !== null) &&
    (where.creditBalance?.gt === undefined ||
      (r.creditBalance ?? 0) > where.creditBalance.gt) &&
    (typeof where.id === 'string'
      ? r.id === where.id
      : where.id?.startsWith
        ? r.id.startsWith(where.id.startsWith)
        : true);
  const findMany = jest.fn(({ where, take }: any) =>
    Promise.resolve(
      rows
        .filter((r) => matches(r, where))
        .slice(0, take ?? undefined)
        .map((r) => ({ id: r.id })),
    ),
  );
  const findFirst = jest.fn(({ where }: any) =>
    Promise.resolve(rows.find((r) => matches(r, where)) ?? null),
  );
  return { salesReturn: { findMany, findFirst } } as any;
}

const credit = (over: Partial<Row> = {}): Row => ({
  id: ID,
  businessId: BUSINESS,
  orderId: 'order-1',
  currency: 'INR',
  creditAmount: 1619.1,
  creditBalance: 1619.1,
  creditExpiresAt: null,
  ...over,
});

describe('return credit short number (QA-F2 POS-1)', () => {
  it('recognises 8 hex digits in any case, nothing else', () => {
    expect(SHORT_CREDIT_NUMBER_PATTERN.test('E72084D6')).toBe(true);
    expect(SHORT_CREDIT_NUMBER_PATTERN.test('e72084d6')).toBe(true);
    expect(SHORT_CREDIT_NUMBER_PATTERN.test('E72084D')).toBe(false);
    expect(SHORT_CREDIT_NUMBER_PATTERN.test('E72084D6X')).toBe(false);
    expect(SHORT_CREDIT_NUMBER_PATTERN.test(ID)).toBe(false);
  });

  it('resolves the printed short number (upper or lower case) to the full id', async () => {
    const db = fakeDb([credit()]);
    await expect(resolveReturnCreditId(db, BUSINESS, 'E72084D6')).resolves.toBe(
      ID,
    );
    await expect(
      resolveReturnCreditId(db, BUSINESS, ' e72084d6 '),
    ).resolves.toBe(ID);
    // Scoped by business, only credits, prefix lower-cased, at most two read.
    expect(db.salesReturn.findMany).toHaveBeenLastCalledWith({
      where: {
        businessId: BUSINESS,
        creditBalance: { not: null },
        id: { startsWith: 'e72084d6' },
      },
      select: { id: true },
      take: 2,
    });
  });

  it("never finds another business's credit by its short number", async () => {
    const db = fakeDb([credit({ businessId: 'biz-other' })]);
    await expect(
      resolveReturnCreditId(db, BUSINESS, 'E72084D6'),
    ).resolves.toBeNull();
    await expect(
      readReturnCredit(db, BUSINESS, 'E72084D6'),
    ).resolves.toBeNull();
  });

  it('refuses a short number two credits of the business share (409 RETURN_CREDIT_AMBIGUOUS)', async () => {
    const db = fakeDb([
      credit(),
      credit({ id: 'e72084d6-0000-4000-8000-000000000000' }),
    ]);
    const err = await resolveReturnCreditId(db, BUSINESS, 'E72084D6').catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(ConflictException);
    expect(err.getResponse()).toMatchObject({
      code: 'RETURN_CREDIT_AMBIGUOUS',
    });
  });

  it('a spent credit sharing the short number never hides the one with a balance', async () => {
    const live = 'e72084d6-0000-4000-8000-000000000000';
    const db = fakeDb([
      credit({ creditBalance: 0 }),
      credit({ id: live, creditBalance: 200 }),
    ]);
    await expect(resolveReturnCreditId(db, BUSINESS, 'E72084D6')).resolves.toBe(
      live,
    );
  });

  it('passes a full id through without a prefix search', async () => {
    const db = fakeDb([credit()]);
    await expect(resolveReturnCreditId(db, BUSINESS, ID)).resolves.toBe(ID);
    expect(db.salesReturn.findMany).not.toHaveBeenCalled();
    await expect(
      resolveReturnCreditId(db, BUSINESS, '   '),
    ).resolves.toBeNull();
  });

  it('reads the credit by its short number with the full id in the view', async () => {
    const db = fakeDb([credit({ creditBalance: 500 })]);
    const view = await readReturnCredit(
      db,
      BUSINESS,
      'e72084d6',
      new Date('2026-10-27'),
    );
    expect(view).toMatchObject({
      creditId: ID,
      creditAmount: 1619.1,
      creditBalance: 500,
      usable: true,
    });
    expect(db.salesReturn.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: ID, businessId: BUSINESS, creditBalance: { not: null } },
      }),
    );
  });

  it('a return without credit is not found by its short number', async () => {
    const db = fakeDb([credit({ creditBalance: null, creditAmount: null })]);
    await expect(
      readReturnCredit(db, BUSINESS, 'E72084D6'),
    ).resolves.toBeNull();
  });
});
