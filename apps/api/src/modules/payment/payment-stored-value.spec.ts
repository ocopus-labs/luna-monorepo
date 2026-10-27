import { PaymentService } from './payment.service';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as { response?: { code?: string } }).response?.code;
  }
};

describe('PaymentService stored value rules (RX-48)', () => {
  it('a wallet payment is refunded only back to the wallet; a voucher payment only onto its voucher', () => {
    const check = (paid: string, refund: string) =>
      codeOf(() => PaymentService.assertStoredValueRefund(paid, refund));
    expect(check('store_credit', 'store_credit')).toBe('ok');
    expect(check('store_credit', 'cash')).toBe('WALLET_REFUND_TO_WALLET');
    expect(check('store_credit', 'original')).toBe('WALLET_REFUND_TO_WALLET');
    expect(check('cash', 'store_credit')).toBe('WALLET_REFUND_TO_WALLET');
    expect(check('gift_voucher', 'gift_voucher')).toBe('ok');
    expect(check('gift_voucher', 'cash')).toBe('VOUCHER_REFUND_TO_VOUCHER');
    // A voucher that can't take it back: the customer's store credit can.
    expect(check('gift_voucher', 'store_credit')).toBe('ok');
    expect(check('upi', 'gift_voucher')).toBe('VOUCHER_REFUND_TO_VOUCHER');
    expect(check('cash', 'cash')).toBe('ok');
  });

  it('a return: wallet payments always go back to the wallet; a return to the wallet credits every money payment there', () => {
    const via = (paid: string, asked: string) =>
      PaymentService.returnRefundMethodFor(paid, asked);
    expect(via('store_credit', 'original')).toBe('store_credit');
    expect(via('store_credit', 'cash')).toBe('store_credit');
    expect(via('store_credit', 'exchange_credit')).toBe('store_credit');
    expect(via('cash', 'store_credit')).toBe('store_credit');
    expect(via('upi', 'store_credit')).toBe('store_credit');
    // A return credit slip settled to the wallet moves into it.
    expect(via('return_credit', 'store_credit')).toBe('store_credit');
    // On account still goes back onto the account.
    expect(via('on_account', 'store_credit')).toBe('on_account');
    // Untouched paths.
    expect(via('cash', 'original')).toBe('cash');
    expect(via('cash', 'exchange_credit')).toBe('exchange_credit');
  });

  it('a voucher payment in a return: back onto the voucher, or as credit; never as money', () => {
    const via = (asked: string) =>
      codeOf(() => PaymentService.returnRefundMethodFor('gift_voucher', asked));
    expect(
      PaymentService.returnRefundMethodFor('gift_voucher', 'original'),
    ).toBe('gift_voucher');
    expect(
      PaymentService.returnRefundMethodFor('gift_voucher', 'exchange_credit'),
    ).toBe('exchange_credit');
    expect(
      PaymentService.returnRefundMethodFor('gift_voucher', 'store_credit'),
    ).toBe('store_credit');
    expect(via('cash')).toBe('VOUCHER_REFUND_TO_VOUCHER');
    expect(via('other')).toBe('VOUCHER_REFUND_TO_VOUCHER');
  });

  it('stored value is never cash handed back for a non-cash payment', () => {
    expect(
      PaymentService.isCashRefundOfNonCash('store_credit', 'store_credit'),
    ).toBe(false);
  });
});
