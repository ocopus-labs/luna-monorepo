import { describe, expect, it } from 'vitest';
import {
  giftVoucherTender,
  storeCreditTender,
  storedValueOfReceipt,
  storedValueTenders,
} from '../src/finance/stored-value';
import { readClassOf } from '../src/query/classes';

const toAmount = (minor: bigint) => Number(minor) / 100;

describe('RX-48 stored value tenders', () => {
  it('wallet first, then the voucher, nothing for zero', () => {
    expect(storedValueTenders(null, toAmount)).toEqual([]);
    expect(storedValueTenders({ walletMinor: 0n, voucher: null }, toAmount)).toEqual([]);
    expect(
      storedValueTenders(
        { walletMinor: 25050n, voucher: { code: ' abcde-fghjk-mnpq7 ', amountMinor: 10000n } },
        toAmount,
      ),
    ).toEqual([
      { method: 'store_credit', amount: 250.5 },
      { method: 'gift_voucher', amount: 100, voucherCode: 'abcde-fghjk-mnpq7' },
    ]);
    expect(storeCreditTender(10)).toEqual({ method: 'store_credit', amount: 10 });
    expect(giftVoucherTender(5, 'X')).toEqual({
      method: 'gift_voucher',
      amount: 5,
      voucherCode: 'X',
    });
  });

  it('reads the receipt stored-value part, never anything else', () => {
    expect(storedValueOfReceipt(null)).toBeNull();
    expect(
      storedValueOfReceipt({ storedValue: { kind: 'wallet', walletId: 'w', balanceAfter: 40 } }),
    ).toEqual({ kind: 'wallet', walletId: 'w', balanceAfter: 40 });
    expect(
      storedValueOfReceipt({
        storedValue: {
          kind: 'voucher',
          voucherId: 'v',
          voucherNumber: 'GV-0003',
          balanceAfter: 200,
        },
      }),
    ).toEqual({ kind: 'voucher', voucherId: 'v', voucherNumber: 'GV-0003', balanceAfter: 200 });
    expect(storedValueOfReceipt({ storedValue: { kind: 'voucher', balanceAfter: 1 } })).toBeNull();
  });

  it('stored-value reads are class C (never persisted on a device)', () => {
    expect(readClassOf(['biz', 'b1', 'stored-value', 'wallet', 'c1'])).toBe('C');
  });
});
