import { describe, expect, it } from 'vitest';
import {
  ORDER_PAYMENT_METHODS,
  PRINTED_PAYMENT_METHOD_LABELS,
  printedPaymentMethod,
} from '../src';

// QA-F1 (RCP-2): a bill never prints a stored method code.
describe('printedPaymentMethod', () => {
  it('has English words for every order payment method', () => {
    for (const method of ORDER_PAYMENT_METHODS) {
      const word = PRINTED_PAYMENT_METHOD_LABELS[method];
      expect(word).toBeTruthy();
      expect(word).not.toContain('_');
      expect(printedPaymentMethod(method)).toBe(word);
    }
  });

  it('names the non-money tenders and refund methods', () => {
    expect(printedPaymentMethod('on_account')).toBe('On account');
    expect(printedPaymentMethod('return_credit')).toBe('Return credit');
    expect(printedPaymentMethod('exchange_credit')).toBe('Return credit');
    expect(printedPaymentMethod('original')).toBe('Original payment');
    expect(printedPaymentMethod('aggregator')).toBe('Paid to the app');
  });

  it('an unknown code still reads as words', () => {
    expect(printedPaymentMethod('gift_card')).toBe('Gift card');
    expect(printedPaymentMethod(null)).toBe('Other');
  });
});
