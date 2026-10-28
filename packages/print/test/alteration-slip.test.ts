import { describe, expect, it } from 'vitest';
import { alterationSlipDocument, encodeAlterationSlip, type AlterationSlipData } from '../src';

const pinned = () => '27 Oct, 4:00 pm';
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const SLIP: AlterationSlipData = {
  businessName: 'Kapda House',
  ticketNumber: 'ALT-0042',
  itemName: 'Denim jacket',
  orderNumber: 'INV2627/000123',
  work: ['Hem', 'Sleeves'],
  description: 'Shorten sleeves 2 cm',
  dueDate: 'Fri 31 Oct',
  tailorName: 'Ramesh',
  measurements: [
    { label: 'Sleeve', value: '61 cm' },
    { label: 'Length', value: '70 cm' },
  ],
  notes: 'Keep the original buttons',
  customerLabel: 'Asha (xx3210)',
  charge: 'Rs 157.50, paid',
  timestamp: '2026-10-27T10:30:00Z',
};

const lines = (doc: ReturnType<typeof alterationSlipDocument>) =>
  doc.ops.flatMap((o) =>
    o.op === 'line' ? [o.text] : o.op === 'pair' ? [o.left + ' ' + o.right] : [],
  );

describe('RX-49 alteration slip', () => {
  it('prints the customer copy with the ticket number and due date, then the shop copy', () => {
    const doc = alterationSlipDocument(SLIP, { formatTimestamp: pinned });
    const all = lines(doc);
    const cut = doc.ops.findIndex((o) => o.op === 'cut');
    const customer = lines({ ...doc, ops: doc.ops.slice(0, cut) });
    expect(customer).toContain('ALT-0042');
    expect(customer).toContain('Customer copy');
    expect(customer.some((l) => l.includes('Ready by') && l.includes('Fri 31 Oct'))).toBe(true);
    expect(customer).toContain('Bring this slip to collect.');
    // The customer copy leaves the shop: no measurements, notes, tailor or phone.
    expect(customer.join('\n')).not.toMatch(/61 cm|original buttons|Ramesh|3210/);
    expect(all.join('\n')).toMatch(/61 cm/);
    expect(all.join('\n')).toMatch(/Ramesh/);
    expect(all.join('\n')).toMatch(/Asha \(xx3210\)/);
    expect(doc.ops.filter((o) => o.op === 'cut')).toHaveLength(2);
    expect(doc.ops.some((o) => o.op === 'barcode')).toBe(true);
  });

  it('the shop copy can be left out', () => {
    const doc = alterationSlipDocument(SLIP, { formatTimestamp: pinned, shopCopy: false });
    expect(doc.ops.filter((o) => o.op === 'cut')).toHaveLength(1);
    expect(lines(doc).join('\n')).not.toMatch(/61 cm/);
  });

  it('lays out a full slip exactly as recorded (characterization, CS-1b)', () => {
    expect(alterationSlipDocument(SLIP, { formatTimestamp: pinned }).ops).toMatchSnapshot();
  });

  it('lays out a bare slip exactly as recorded (characterization, CS-1b)', () => {
    const bare: AlterationSlipData = {
      ticketNumber: '###',
      itemName: 'Shirt',
      work: [],
      dueDate: 'Mon 3 Nov',
      measurements: [],
      timestamp: new Date('2026-10-27T10:30:00Z'),
    };
    expect(alterationSlipDocument(bare, { formatTimestamp: pinned }).ops).toMatchSnapshot();
  });

  it('fits 58 mm and 80 mm paper', () => {
    for (const paperWidth of [58, 80] as const) {
      const doc = alterationSlipDocument(SLIP, { formatTimestamp: pinned, paperWidth });
      const cols = paperWidth === 58 ? 32 : 42;
      for (const o of doc.ops) if (o.op === 'line') expect(o.text.length).toBeLessThanOrEqual(cols);
      const bytes = encodeAlterationSlip(SLIP, { formatTimestamp: pinned, paperWidth });
      expect(text(bytes)).toContain('ALT-0042');
    }
  });
});
