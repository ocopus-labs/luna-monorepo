import { priceOrder, type TaxContext } from '@ocopus/domain';
import { totals, ZERO, type DesiredEntry } from '../journal-math';
import {
  projectOrder,
  type OrderPaymentSnapshot,
  type OrderRefundSnapshot,
  type OrderSnapshot,
} from './order-projection';
import {
  projectCustomerReceipt,
  receiptMethodAccount,
} from './receipt-projection';

/**
 * RX-31: on-account sales post the invoice to the customer's party ledger
 * (Sundry debtors) and nothing for the `on_account` tender; refunds back onto
 * the account credit it; a customer receipt clears it. Together they balance
 * and the customer's party balance goes to zero.
 */

const TZ = 'Asia/Kolkata';
const INTRA: TaxContext = {
  mode: 'regime',
  regime: 'gst_india',
  regionCode: 'MH',
  placeOfSupply: 'MH',
};
const at = (s: string) => new Date(`${s}+05:30`);

function order(over: Partial<OrderSnapshot> = {}): OrderSnapshot {
  return {
    id: 'o1',
    orderNumber: 'ORD-1',
    invoiceNumber: 'INV2627/000001',
    currency: 'INR',
    customerId: 'c1',
    deletedAt: null,
    invoicedAt: at('2026-10-12T12:00:00'),
    suppliedAt: null,
    createdAt: at('2026-10-12T11:50:00'),
    paymentStatus: 'paid',
    pricing: priceOrder({
      lines: [
        { id: 'l1', name: 'Kurta', amount: 1000, taxRate: 5 },
        { id: 'l2', name: 'Jacket', amount: 2000, taxRate: 12 },
      ],
      tax: INTRA,
    }),
    payments: [],
    returns: [],
    ...over,
  };
}

function payment(
  over: Partial<OrderPaymentSnapshot> = {},
): OrderPaymentSnapshot {
  return {
    id: 'p1',
    paymentNumber: 'PAY-1',
    amount: 3290,
    tipAmount: 0,
    receipt: null,
    method: 'on_account',
    status: 'completed',
    verification: null,
    deletedAt: null,
    createdAt: at('2026-10-12T12:00:00'),
    clientCapturedAt: null,
    currency: 'INR',
    refundRecords: [],
    ...over,
  };
}

function refund(over: Partial<OrderRefundSnapshot> = {}): OrderRefundSnapshot {
  return {
    id: 'r1',
    amount: 1050,
    method: 'on_account',
    status: 'completed',
    refundedAt: at('2026-10-13T10:00:00'),
    creditNoteAmount: 1050,
    creditNoteNumber: 'INV2627/C000001',
    creditNoteTaxable: null,
    creditNoteTax: null,
    ...over,
  };
}

const partyBal = (entries: DesiredEntry[], partyId: string) =>
  entries
    .flatMap((e) => e.lines)
    .filter((l) => l.account.code === 'debtors' && l.partyId === partyId)
    .reduce((s, l) => s.plus(l.debit).minus(l.credit), ZERO())
    .toFixed(2);

const headBal = (entries: DesiredEntry[], code: string) =>
  entries
    .flatMap((e) => e.lines)
    .filter((l) => l.account.code === code)
    .reduce((s, l) => s.plus(l.debit).minus(l.credit), ZERO())
    .toFixed(2);

function expectBalanced(e: DesiredEntry) {
  const t = totals(e.lines);
  expect(e.lines.length).toBeGreaterThanOrEqual(2);
  expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
}

describe('RX-31 on-account sales in the books', () => {
  it('a bill put on account posts the invoice only: the customer owes it in Sundry debtors', () => {
    const entries = projectOrder(order({ payments: [payment()] }), TZ);
    expect(entries.map((e) => e.sourceType)).toEqual(['sales_invoice']);
    expect(partyBal(entries, 'c1')).toBe('3290.00');
    expect(headBal(entries, 'cash')).toBe('0.00');
    expect(headBal(entries, 'other_clearing')).toBe('0.00');
    for (const e of entries) expectBalanced(e);
  });

  it('a refund back onto the account is a credit note against the customer, no money head', () => {
    const entries = projectOrder(
      order({
        payments: [
          payment({ status: 'partially_refunded', refundRecords: [refund()] }),
        ],
      }),
      TZ,
    );
    expect(entries.map((e) => e.sourceType)).toEqual([
      'sales_invoice',
      'refund',
    ]);
    const ref = entries[1];
    expectBalanced(ref);
    const credit = ref.lines.find((l) => l.account.code === 'debtors')!;
    expect(credit.partyId).toBe('c1');
    expect(credit.credit.toFixed(2)).toBe('1050.00');
    expect(ref.lines.map((l) => l.account.code)).not.toContain('cash');
    expect(partyBal(entries, 'c1')).toBe('2240.00');
  });

  it('part cash, part on account: only the cash clears Debtors', () => {
    const entries = projectOrder(
      order({
        payments: [
          payment({ id: 'p1', amount: 290, method: 'cash' }),
          payment({ id: 'p2', amount: 3000 }),
        ],
      }),
      TZ,
    );
    expect(entries.map((e) => e.sourceType)).toEqual([
      'sales_invoice',
      'sales_payment',
    ]);
    expect(partyBal(entries, 'c1')).toBe('3000.00');
    expect(headBal(entries, 'cash')).toBe('290.00');
  });

  it('sale on account → receipt: the customer owes nothing and the books balance', () => {
    const sale = projectOrder(order({ payments: [payment()] }), TZ);
    const receipt = projectCustomerReceipt(
      {
        id: 'cr1',
        number: 1,
        customerId: 'c1',
        receivedOn: new Date('2026-10-20T00:00:00.000Z'),
        method: 'upi',
        amount: '3290.00',
        currency: 'INR',
      },
      { currency: 'INR' },
    );
    const all = [...sale, ...receipt];
    expect(partyBal(all, 'c1')).toBe('0.00');
    expect(headBal(all, 'upi_clearing')).toBe('3290.00');
    const t = totals(all.flatMap((e) => e.lines));
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
  });
});

describe('RX-31 customer receipt projection', () => {
  const receipt = {
    id: 'cr1',
    number: 3,
    customerId: 'c1',
    receivedOn: new Date('2026-10-20T00:00:00.000Z'),
    method: 'upi',
    amount: '2240.00',
    currency: 'INR',
  };

  it('Dr the money head, Cr Sundry debtors for the customer (id only), balanced', () => {
    const [e] = projectCustomerReceipt(receipt, { currency: 'INR' });
    expect(e.sourceType).toBe('customer_receipt');
    expect(e.documentDate).toBe('2026-10-20');
    expect(e.narration).toBe('Customer receipt CR-0003');
    expectBalanced(e);
    expect(e.lines.find((l) => l.debit.gt(0))!.account.code).toBe(
      'upi_clearing',
    );
    const party = e.lines.find((l) => l.credit.gt(0))!;
    expect(party).toMatchObject({ partyType: 'customer', partyId: 'c1' });
    expect(party.account.code).toBe('debtors');
  });

  it('heads by method; nothing for a missing receipt; another currency refuses to post', () => {
    expect(receiptMethodAccount('cash').code).toBe('cash');
    expect(receiptMethodAccount('card').code).toBe('card_clearing');
    expect(receiptMethodAccount('bank_transfer').code).toBe('bank');
    expect(receiptMethodAccount('cheque').code).toBe('bank');
    expect(projectCustomerReceipt(null, { currency: 'INR' })).toEqual([]);
    expect(() =>
      projectCustomerReceipt(
        { ...receipt, currency: 'USD' },
        { currency: 'INR' },
      ),
    ).toThrow(/LEDGER_CURRENCY_MISMATCH/);
  });

  it('RX-31b: a voided receipt wants no entry (the projector reverses its posting)', () => {
    expect(
      projectCustomerReceipt(
        { ...receipt, voidedAt: new Date('2026-10-21T05:00:00Z') },
        { currency: 'INR' },
      ),
    ).toEqual([]);
    expect(
      projectCustomerReceipt(
        { ...receipt, voidedAt: null },
        { currency: 'INR' },
      ),
    ).toHaveLength(1);
  });
});
