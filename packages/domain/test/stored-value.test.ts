import { describe, expect, it } from 'vitest';
import {
  NON_MONEY_PAYMENT_METHODS,
  NON_MONEY_REFUND_METHODS,
  OFFLINE_REFUSED_COMMAND_KINDS,
  ORDER_PAYMENT_METHODS,
  VOUCHER_CODE_ALPHABET,
  canManageVouchers,
  canSeeStoredValueTotals,
  formatVoucherCode,
  formatVoucherNumber,
  isNonMoneyMethod,
  isStoredValueTender,
  normalizeVoucherCode,
  offlineRefusalCode,
  printedPaymentMethod,
  storedValueOfflineRefusal,
  voucherCheckSymbol,
  voucherCodeFromBytes,
} from '../src';

describe('RX-48 stored value vocabulary', () => {
  it('store credit and gift vouchers are order tenders that move no money', () => {
    for (const m of ['store_credit', 'gift_voucher']) {
      expect(ORDER_PAYMENT_METHODS).toContain(m);
      expect(NON_MONEY_PAYMENT_METHODS).toContain(m);
      expect(NON_MONEY_REFUND_METHODS).toContain(m);
      expect(isNonMoneyMethod(m)).toBe(true);
      expect(isStoredValueTender(m)).toBe(true);
    }
    expect(isStoredValueTender('wallet')).toBe(false);
    expect(isStoredValueTender('cash')).toBe(false);
    expect(printedPaymentMethod('store_credit')).toBe('Store credit');
    expect(printedPaymentMethod('gift_voucher')).toBe('Gift voucher');
  });

  it('are refused offline, as are top-ups and voucher sales', () => {
    expect(storedValueOfflineRefusal('store_credit')).toBe('WALLET_OFFLINE_NOT_ALLOWED');
    expect(storedValueOfflineRefusal('gift_voucher')).toBe('VOUCHER_OFFLINE_NOT_ALLOWED');
    expect(storedValueOfflineRefusal('cash')).toBeNull();
    expect(OFFLINE_REFUSED_COMMAND_KINDS).toEqual(
      expect.arrayContaining(['wallet.topUp', 'voucher.issue']),
    );
    expect(offlineRefusalCode('wallet.topUp')).toBe('WALLET_OFFLINE_NOT_ALLOWED');
    expect(offlineRefusalCode('voucher.issue')).toBe('VOUCHER_OFFLINE_NOT_ALLOWED');
    expect(offlineRefusalCode('alteration.create')).toBe('ALTERATION_OFFLINE_NOT_ALLOWED');
    expect(offlineRefusalCode('customer.receipt')).toBe('ON_ACCOUNT_OFFLINE_NOT_ALLOWED');
    expect(offlineRefusalCode('order.return')).toBe('OFFLINE_RETURN_NOT_ALLOWED');
  });

  it('roles: managers void; managers and the accountant see totals; staff neither', () => {
    expect(canManageVouchers('manager')).toBe(true);
    expect(canManageVouchers('accountant')).toBe(false);
    expect(canManageVouchers('staff')).toBe(false);
    expect(canSeeStoredValueTotals('accountant')).toBe(true);
    expect(canSeeStoredValueTotals('staff')).toBe(false);
    expect(canSeeStoredValueTotals(null)).toBe(false);
  });

  it('numbers voucher GV-0001', () => {
    expect(formatVoucherNumber(1)).toBe('GV-0001');
    expect(formatVoucherNumber(12345)).toBe('GV-12345');
  });
});

describe('RX-48 voucher codes', () => {
  const bytes = (seed: number) =>
    Array.from({ length: 16 }, (_, i) => (seed * 31 + i * 17) & 255);

  it('a code is 14 symbols + a check symbol, printed in three groups', () => {
    const code = voucherCodeFromBytes(bytes(7));
    expect(code).toHaveLength(15);
    for (const c of code) expect(VOUCHER_CODE_ALPHABET).toContain(c);
    expect(code[14]).toBe(voucherCheckSymbol(code.slice(0, 14)));
    expect(formatVoucherCode(code)).toMatch(/^[0-9A-Z]{5}-[0-9A-Z]{5}-[0-9A-Z]{5}$/);
    expect(normalizeVoucherCode(formatVoucherCode(code))).toBe(code);
  });

  it('normalises what was typed: case, spaces, dashes, O → 0, I/L → 1', () => {
    const data = '0123456789ABCD';
    const code = data + voucherCheckSymbol(data);
    const typed = ` ${code.slice(0, 5).replace('0', 'o')}-${code.slice(5, 10)} ${code
      .slice(10)
      .toLowerCase()}`.replace('1', 'l');
    expect(normalizeVoucherCode(typed)).toBe(code);
  });

  it('catches any single wrong symbol and any swap of neighbours not 16 apart', () => {
    const code = voucherCodeFromBytes(bytes(3));
    for (let i = 0; i < 15; i++) {
      for (const c of VOUCHER_CODE_ALPHABET) {
        if (c === code[i]) continue;
        const bad = code.slice(0, i) + c + code.slice(i + 1);
        expect(normalizeVoucherCode(bad)).toBeNull();
      }
    }
    for (let i = 0; i < 13; i++) {
      const gap = Math.abs(
        VOUCHER_CODE_ALPHABET.indexOf(code[i]) - VOUCHER_CODE_ALPHABET.indexOf(code[i + 1]),
      );
      if (gap === 0 || gap === 16) continue;
      const swapped = code.slice(0, i) + code[i + 1] + code[i] + code.slice(i + 2);
      expect(normalizeVoucherCode(swapped)).toBeNull();
    }
  });

  it('refuses the wrong length, foreign symbols and non-strings', () => {
    expect(normalizeVoucherCode('ABC')).toBeNull();
    expect(normalizeVoucherCode('ABCDE-FGHJK-MNPQ!')).toBeNull();
    expect(normalizeVoucherCode('UUUUU-UUUUU-UUUUU')).toBeNull();
    expect(normalizeVoucherCode(null)).toBeNull();
    expect(normalizeVoucherCode(undefined)).toBeNull();
  });

  it('needs 14 random bytes and spreads them evenly (mod 32)', () => {
    expect(() => voucherCodeFromBytes([1, 2, 3])).toThrow();
    expect(voucherCodeFromBytes(new Array(16).fill(0)).slice(0, 14)).toBe('0'.repeat(14));
    expect(voucherCodeFromBytes(new Array(16).fill(255)).slice(0, 14)).toBe('Z'.repeat(14));
  });
});
