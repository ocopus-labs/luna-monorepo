import { Prisma } from '@prisma/client';
import {
  buildTallyBook,
  WALK_IN_LEDGER,
  type JournalEntryIn,
  type JournalLineIn,
  type MappingInput,
  type PartyIn,
} from './tally-mapping';
import { renderTallyXml } from './tally-xml';

/**
 * RX-31: an unregistered customer who buys on account gets a party ledger of
 * their own (name only, "Name (ID8)"), so their receivable can be followed
 * in Tally; their ledger name is the same in every export, whoever else is in
 * the period; every other unregistered sale stays on "Walk-in customers";
 * never a phone, email or address.
 */

const D = (v: number) => new Prisma.Decimal(v);

const HEADS: Record<string, [string, string, string]> = {
  debtors: ['Sundry debtors', 'sundry_debtors', 'asset'],
  cash: ['Cash in hand', 'cash', 'asset'],
  upi_clearing: ['UPI settlements (clearing)', 'current_assets', 'asset'],
  'sales.gst.5': ['Sales @ 5%', 'sales', 'income'],
  'tax.output.cgst.2.5': ['Output CGST @ 2.5%', 'duties_taxes', 'liability'],
  'tax.output.sgst.2.5': ['Output SGST @ 2.5%', 'duties_taxes', 'liability'],
};

const line = (
  code: string,
  amount: number,
  partyId?: string | null,
): JournalLineIn => {
  const [name, group, type] = HEADS[code];
  const a = D(amount);
  return {
    accountCode: code,
    accountName: name,
    accountGroup: group,
    accountType: type,
    debit: a.gt(0) ? a : D(0),
    credit: a.lt(0) ? a.negated() : D(0),
    partyType: partyId === undefined ? null : 'customer',
    partyId: partyId ?? null,
  };
};

let n = 0;
const entry = (
  sourceType: string,
  sourceId: string,
  date: string,
  lines: JournalLineIn[],
): JournalEntryIn => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  entryDate: date,
  kind: 'posting',
  sourceType,
  sourceId,
  narration: `${sourceType} ${sourceId}`,
  reversesEntryId: null,
  lines,
});

const sale = (id: string, partyId: string | null, date = '2026-10-12') =>
  entry('sales_invoice', id, date, [
    line('debtors', 1050, partyId),
    line('sales.gst.5', -1000),
    line('tax.output.cgst.2.5', -25),
    line('tax.output.sgst.2.5', -25),
  ]);

const KAVYA = 'c7a1f3e2-0000-4000-8000-000000000001';
const RAVI = 'c7a1f3e2-0000-4000-8000-000000000002';
const KAVYA_LEDGER = 'Kavya Stores (C7A1F3E2)';

const party = (id: string, name: string, onAccount: boolean): PartyIn => ({
  kind: 'customer',
  id,
  name,
  gstin: null,
  stateCode: null,
  ...(onAccount && { onAccount: true }),
});

function input(entries: JournalEntryIn[], parties: PartyIn[]): MappingInput {
  return {
    company: { stateCode: '27', gstin: '27AAPFU0939F1ZV', defaultHsn: null },
    entries,
    reversalDates: new Map(),
    parties: new Map(parties.map((p) => [`customer:${p.id}`, p])),
    docs: new Map(),
    chart: Object.entries(HEADS).map(([code, [name]]) => ({ code, name })),
  };
}

describe('RX-31 Tally: on-account customers', () => {
  it('an on-account sale and its receipt post to the customer’s own ledger (name only); others stay walk-in', () => {
    n = 0;
    const book = buildTallyBook(
      input(
        [
          sale('o-1', KAVYA),
          entry('customer_receipt', 'cr-1', '2026-10-20', [
            line('upi_clearing', 1050),
            line('debtors', -1050, KAVYA),
          ]),
          sale('o-2', RAVI),
          entry('sales_payment', 'p-2', '2026-10-12', [
            line('cash', 1050),
            line('debtors', -1050, RAVI),
          ]),
        ],
        [party(KAVYA, 'Kavya Stores', true), party(RAVI, 'Ravi', false)],
      ),
    );
    const names = book.ledgers.map((l) => l.name);
    expect(names).toContain(KAVYA_LEDGER);
    expect(names).toContain(WALK_IN_LEDGER);
    expect(names.some((x) => x.startsWith('Ravi'))).toBe(false);
    const kavya = book.ledgers.find((l) => l.name === KAVYA_LEDGER)!;
    expect(kavya.parent).toBe('Sundry Debtors');
    expect(kavya.billWise).toBe(true);
    expect(kavya.party).toMatchObject({
      registrationType: 'Unregistered',
      gstin: null,
    });
    const vouchers = book.vouchers.filter(
      (v) => v.partyLedger === KAVYA_LEDGER,
    );
    expect(vouchers.map((v) => v.type).sort()).toEqual(['Receipt', 'Sales']);
    const xml = renderTallyXml(book);
    expect(xml).not.toMatch(/PHONE|EMAIL|ADDRESS/);
  });

  it('the ledger name is stable across periods, whoever else is in them (two customers with one name)', () => {
    const twin = '9b2d4c10-0000-4000-8000-000000000009';
    n = 0;
    const alone = buildTallyBook(
      input([sale('o-1', KAVYA)], [party(KAVYA, 'Kavya Stores', true)]),
    );
    n = 0;
    const withTwin = buildTallyBook(
      input(
        [sale('o-0', twin, '2026-11-01'), sale('o-1', KAVYA, '2026-11-02')],
        [party(twin, 'Kavya Stores', true), party(KAVYA, 'Kavya Stores', true)],
      ),
    );
    const ledgerOf = (b: ReturnType<typeof buildTallyBook>, id: string) =>
      b.vouchers.find(
        (v) =>
          v.remoteId &&
          v.entries.length &&
          v.number !== undefined &&
          v.narration.includes(id),
      )?.partyLedger;
    expect(ledgerOf(alone, 'o-1')).toBe(KAVYA_LEDGER);
    expect(ledgerOf(withTwin, 'o-1')).toBe(KAVYA_LEDGER);
    expect(ledgerOf(withTwin, 'o-0')).toBe('Kavya Stores (9B2D4C10)');
  });
});
