import { Prisma } from '@prisma/client';
import { BalanceSheetService } from './balance-sheet.service';

/**
 * CS-1 characterization of the Books › Balance sheet response (in another
 * currency than the business's, so the control-account checks stay out).
 */
const D = (v: number) => new Prisma.Decimal(v);
/** A head: its code, [type, chart group], then debit and credit. */
const head = (
  code: string,
  [type, group_code]: [string, string],
  debit: number,
  credit: number,
) => ({
  id: `id-${code}`,
  code,
  name: code,
  type,
  group_code,
  debit: D(debit),
  credit: D(credit),
});

function service() {
  const prisma = {
    business: {
      findUnique: jest.fn().mockResolvedValue({
        currency: 'INR',
        timezone: 'Asia/Kolkata',
        settings: {},
        address: {},
      }),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ pending: 2, failing: 1 }]),
  };
  const ledger = {
    sums: jest.fn((_b: string, _c: string, day: string, from?: string) =>
      Promise.resolve(sumsAt(day, from)),
    ),
    periodLock: jest.fn().mockResolvedValue({ lockedThrough: '2026-08-31' }),
  };
  return {
    svc: new BalanceSheetService(
      prisma as never,
      ledger as never,
      {} as never,
      {} as never,
    ),
    ledger,
  };
}

/** The ledger sums: every head through `day`, or income only from `from`. */
const sumsAt = (day: string, from?: string) =>
  from
    ? [head('sales', ['income', 'sales'], 0, day === '2026-09-30' ? 40 : 90)]
    : [
        head('cash', ['asset', 'cash'], day === '2026-09-30' ? 140 : 190, 0),
        head('capital', ['equity', 'capital'], 0, 100),
        head('old', ['asset', 'current_assets'], 0, 0),
        head('sales', ['income', 'sales'], 0, day === '2026-09-30' ? 40 : 90),
      ];

describe('BalanceSheetService (response shape)', () => {
  it('with a comparison date', async () => {
    const { svc } = service();
    expect(
      await svc.balanceSheet('b-1', {
        asOf: '2026-10-27',
        compareAsOf: '2026-09-30',
        currency: 'USD',
      }),
    ).toMatchSnapshot();
  });

  it('without one', async () => {
    const { svc, ledger } = service();
    const res = await svc.balanceSheet('b-1', {
      asOf: '2026-10-27',
      currency: 'USD',
    });
    expect(res.comparisonTotals).toBeNull();
    expect(res.sections[0].comparison).toBeNull();
    expect(ledger.sums).toHaveBeenCalledTimes(2);
    expect(ledger.sums).toHaveBeenCalledWith(
      'b-1',
      'USD',
      '2026-10-27',
      '2026-04-01',
    );
  });

  it('refuses a malformed date', async () => {
    const { svc } = service();
    await expect(
      svc.balanceSheet('b-1', { asOf: '2026-02-30', currency: 'USD' }),
    ).rejects.toMatchObject({
      response: {
        code: 'LEDGER_RANGE_INVALID',
        details: { asOf: '2026-02-30', compareAsOf: null },
      },
    });
    await expect(
      svc.balanceSheet('b-1', { compareAsOf: 'x', currency: 'USD' }),
    ).rejects.toMatchObject({ response: { code: 'LEDGER_RANGE_INVALID' } });
  });
});
