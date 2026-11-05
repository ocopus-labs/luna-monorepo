import { abilitiesOf, detailOf, summaryOf } from './estimate-present';

/**
 * RX-70 what the staff API shows. Managers convert, delete and change
 * settings; STAFF create only when the business allows it and never see
 * money totals; a stored open status past its date reads as expired; the
 * customer shows by name and the phone's last four only.
 */

const day = (key: string) => new Date(`${key}T00:00:00Z`);

function row(over: Record<string, unknown> = {}) {
  return {
    id: 'est-1',
    businessId: 'b',
    number: 'EST2627/000001',
    financialYear: '2026-27',
    status: 'sent',
    customerId: 'cust-1',
    walkInName: null,
    issuedOn: day('2026-11-01'),
    validUntil: day('2026-11-04'),
    notes: null,
    lines: [],
    discount: null,
    pricing: {
      lines: [{ lineIndex: 0 }, { lineIndex: 1 }],
      totals: { total: '10.00' },
    },
    currency: 'INR',
    total: '10',
    createdBy: 'u-1',
    createdAt: day('2026-11-01'),
    sentAt: null,
    acceptedAt: null,
    declinedAt: null,
    convertedAt: null,
    convertedOrderId: null,
    shareExpiresAt: null,
    ...over,
  } as never;
}

const CUSTOMERS = new Map([
  ['cust-1', { id: 'cust-1', name: 'Asha', phoneLast4: '3210' }],
]);

describe('abilitiesOf', () => {
  it('a manager may do everything and see totals', () => {
    expect(abilitiesOf({ role: 'manager' }, false)).toEqual({
      create: true,
      convert: true,
      delete: true,
      settings: true,
      seeTotals: true,
    });
  });

  it('STAFF: create only when allowed; never convert, delete, settings or totals', () => {
    expect(abilitiesOf({ role: 'staff' }, false)).toMatchObject({
      create: false,
      seeTotals: false,
    });
    expect(abilitiesOf({ role: 'staff' }, true)).toEqual({
      create: true,
      convert: false,
      delete: false,
      settings: false,
      seeTotals: false,
    });
  });

  it('an accountant never creates', () => {
    expect(abilitiesOf({ role: 'accountant' }, true).create).toBe(false);
  });
});

describe('summaryOf', () => {
  it('a sent estimate past its date reads as expired; name and last four only', () => {
    const s = summaryOf(row(), '2026-11-05', CUSTOMERS);
    expect(s).toMatchObject({
      status: 'expired',
      daysLeft: -1,
      total: '10.00',
      lineCount: 2,
      party: {
        customerId: 'cust-1',
        name: 'Asha',
        phoneLast4: '3210',
        walkIn: false,
      },
    });
  });

  it('valid through its last day', () => {
    expect(summaryOf(row(), '2026-11-04', CUSTOMERS).status).toBe('sent');
  });

  it('a walk-in shows by name', () => {
    const s = summaryOf(
      row({ customerId: null, walkInName: 'Ravi' }),
      '2026-11-04',
      CUSTOMERS,
    );
    expect(s.party).toEqual({
      customerId: null,
      name: 'Ravi',
      phoneLast4: null,
      walkIn: true,
    });
  });
});

describe('detailOf', () => {
  const can = abilitiesOf({ role: 'manager' }, false);

  it('a converted estimate cannot be converted or deleted again', () => {
    const d = detailOf(row({ status: 'converted', convertedOrderId: 'o-1' }), {
      today: '2026-11-03',
      customers: CUSTOMERS,
      order: null,
      can,
    });
    expect(d.can).toMatchObject({ convert: false, delete: false });
    expect(d.editable).toBe(false);
  });

  it('an expired accepted estimate is editable; in date it is not', () => {
    const opts = { customers: CUSTOMERS, order: null, can };
    const accepted = row({ status: 'accepted' });
    expect(detailOf(accepted, { ...opts, today: '2026-11-05' }).editable).toBe(
      true,
    );
    expect(detailOf(accepted, { ...opts, today: '2026-11-03' }).editable).toBe(
      false,
    );
  });
});
