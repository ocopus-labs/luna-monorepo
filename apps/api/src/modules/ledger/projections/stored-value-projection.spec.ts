import { dec } from '../journal-math';
import {
  paymentMethodAccount,
  refundMethodAccount,
} from '../chart-of-accounts';
import {
  projectGiftVoucher,
  projectWalletEntry,
  type GiftVoucherSnapshot,
} from './stored-value-projection';

const ctx = { currency: 'INR', timeZone: 'Asia/Kolkata' };

/** Account code → signed amount (debit +, credit −) of one entry. */
function net(
  lines: Array<{ account: { code: string }; debit: unknown; credit: unknown }>,
) {
  const out: Record<string, number> = {};
  for (const l of lines) {
    out[l.account.code] =
      (out[l.account.code] ?? 0) + Number(dec(l.debit).minus(dec(l.credit)));
  }
  return out;
}
const balanced = (lines: Array<{ debit: unknown; credit: unknown }>) =>
  lines.reduce((s, l) => s + Number(l.debit) - Number(l.credit), 0);

describe('RX-48 stored value in the books', () => {
  it('a top-up: Dr the money head, Cr Customer wallets; no tax', () => {
    for (const [method, head] of [
      ['cash', 'cash'],
      ['card', 'card_clearing'],
      ['upi', 'upi_clearing'],
    ] as const) {
      const [e] = projectWalletEntry(
        {
          id: 'we-1',
          kind: 'top_up',
          amount: '1000.00',
          method,
          currency: 'INR',
          createdAt: new Date('2026-10-26T20:00:00Z'),
        },
        ctx,
      );
      expect(e.sourceType).toBe('wallet_entry');
      // 20:00 UTC is the next day in India.
      expect(e.documentDate).toBe('2026-10-27');
      expect(net(e.lines as never)).toEqual({
        [head]: 1000,
        wallet_liability: -1000,
      });
      expect(balanced(e.lines as never)).toBe(0);
    }
  });

  it('an exchange slip moved into a wallet: Dr Return credit, Cr Customer wallets', () => {
    const [e] = projectWalletEntry(
      {
        id: 'we-2',
        kind: 'slip_transfer',
        amount: '525.00',
        method: null,
        currency: 'INR',
        createdAt: new Date('2026-10-27T05:00:00Z'),
      },
      ctx,
    );
    expect(net(e.lines as never)).toEqual({
      return_credit_liability: 525,
      wallet_liability: -525,
    });
  });

  it('spends, refunds back, returns and merges post nothing here (the order or nothing carries them)', () => {
    for (const kind of [
      'spend',
      'refund',
      'return_credit',
      'merge_in',
      'merge_out',
    ]) {
      expect(
        projectWalletEntry(
          {
            id: 'we-3',
            kind,
            amount: kind === 'spend' || kind === 'merge_out' ? '-1.00' : '1.00',
            method: null,
            currency: 'INR',
            createdAt: new Date(),
          },
          ctx,
        ),
      ).toEqual([]);
    }
    expect(projectWalletEntry(null, ctx)).toEqual([]);
  });

  it('another currency refuses to post (the unit backs off)', () => {
    expect(() =>
      projectWalletEntry(
        {
          id: 'we-4',
          kind: 'top_up',
          amount: '1.00',
          method: 'cash',
          currency: 'USD',
          createdAt: new Date(),
        },
        ctx,
      ),
    ).toThrow(/LEDGER_CURRENCY_MISMATCH/);
  });

  const voucher = (
    o: Partial<GiftVoucherSnapshot> = {},
  ): GiftVoucherSnapshot => ({
    id: 'v-1',
    number: 7,
    currency: 'INR',
    faceValue: '1000.00',
    status: 'active',
    method: 'upi',
    replacedFromId: null,
    issuedAt: new Date('2026-10-27T05:00:00Z'),
    voidSettlement: null,
    closedAmount: null,
    closedAt: null,
    ...o,
  });

  it('a voucher sale: Dr the money head, Cr Gift vouchers outstanding (face value); no tax', () => {
    const out = projectGiftVoucher(voucher(), ctx);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      sourceType: 'gift_voucher',
      sourceId: 'v-1',
      narration: 'Gift voucher GV-0007 sold',
    });
    expect(net(out[0].lines as never)).toEqual({
      upi_clearing: 1000,
      gift_voucher_liability: -1000,
    });
  });

  it('expired: the balance becomes unclaimed income, dated the expiry', () => {
    const out = projectGiftVoucher(
      voucher({
        status: 'expired',
        closedAmount: '400.00',
        closedAt: new Date('2026-12-31T18:30:00Z'),
      }),
      ctx,
    );
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({
      sourceId: 'v-1:expired',
      documentDate: '2027-01-01',
    });
    expect(net(out[1].lines as never)).toEqual({
      gift_voucher_liability: 400,
      voucher_breakage: -400,
    });
  });

  it('voided: paid back out of the money head, or forfeited to unclaimed income', () => {
    const cash = projectGiftVoucher(
      voucher({
        status: 'voided',
        voidSettlement: 'cash',
        closedAmount: '300.00',
        closedAt: new Date(),
      }),
      ctx,
    );
    expect(net(cash[1].lines as never)).toEqual({
      gift_voucher_liability: 300,
      cash: -300,
    });
    const forfeit = projectGiftVoucher(
      voucher({
        status: 'voided',
        voidSettlement: 'forfeit',
        closedAmount: '300.00',
        closedAt: new Date(),
      }),
      ctx,
    );
    expect(net(forfeit[1].lines as never)).toEqual({
      gift_voucher_liability: 300,
      voucher_breakage: -300,
    });
    // Nothing left when voided: no close entry.
    expect(
      projectGiftVoucher(
        voucher({
          status: 'voided',
          voidSettlement: 'forfeit',
          closedAmount: '0.00',
          closedAt: new Date(),
        }),
        ctx,
      ),
    ).toHaveLength(1);
  });

  it('a replacement posts nothing (the liability moves from one code to another); the replaced one neither', () => {
    expect(
      projectGiftVoucher(
        voucher({ method: null, replacedFromId: 'v-0', faceValue: '200.00' }),
        ctx,
      ),
    ).toEqual([]);
    const old = projectGiftVoucher(
      voucher({
        status: 'replaced',
        closedAmount: '200.00',
        closedAt: new Date(),
      }),
      ctx,
    );
    expect(old).toHaveLength(1);
    expect(old[0].narration).toMatch(/sold/);
  });

  it('spending and refunding stored value at the till move the liabilities (order projection heads)', () => {
    expect(paymentMethodAccount('store_credit').code).toBe('wallet_liability');
    expect(paymentMethodAccount('gift_voucher').code).toBe(
      'gift_voucher_liability',
    );
    expect(refundMethodAccount('store_credit', 'cash').code).toBe(
      'wallet_liability',
    );
    expect(refundMethodAccount('gift_voucher', 'gift_voucher').code).toBe(
      'gift_voucher_liability',
    );
    expect(refundMethodAccount('original', 'store_credit').code).toBe(
      'wallet_liability',
    );
    // The slip stays where it was.
    expect(refundMethodAccount('exchange_credit', 'cash').code).toBe(
      'return_credit_liability',
    );
  });
});
