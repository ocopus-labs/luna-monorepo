import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeReceipt, receiptDocument, type ReceiptData } from '../src';

/** RX-25: a tax invoice whose goods moved under an e-way bill prints its number. */
const golden = JSON.parse(
  readFileSync(new URL('./receipt-golden.json', import.meta.url), 'utf8'),
) as Record<string, { data: ReceiptData & { timestamp: string } }>;

describe('receipt e-way bill block (RX-25)', () => {
  const base = golden.full!.data;

  it('prints the number, date and validity before the thank-you line', () => {
    const doc = receiptDocument({
      ...base,
      ewayBill: { number: '271008683051', date: '25-10-2026 10:30', validUntil: '26-10-2026 23:59' },
    });
    expect(doc.ops).toContainEqual({ op: 'line', text: 'E-way bill: 271008683051' });
    expect(doc.ops).toContainEqual({ op: 'line', text: 'EWB Date: 25-10-2026 10:30' });
    expect(doc.ops).toContainEqual({ op: 'line', text: 'Valid until: 26-10-2026 23:59' });
    const at = doc.ops.findIndex((o) => o.op === 'line' && o.text.startsWith('E-way bill'));
    const thanks = doc.ops.findIndex((o) => o.op === 'line' && o.text.startsWith('Thank you'));
    expect(at).toBeLessThan(thanks);
    expect(
      Buffer.from(encodeReceipt({ ...base, ewayBill: { number: '271008683051' } })).includes(
        Buffer.from('E-way bill: 271008683051', 'latin1'),
      ),
    ).toBe(true);
  });

  it('prints nothing on a provisional bill or without a number', () => {
    const provisional = receiptDocument({
      ...base,
      ewayBill: { number: '271008683051' },
      provisional: { reference: 'A1-0001' },
    });
    const has = (d: ReturnType<typeof receiptDocument>) =>
      d.ops.some((o) => o.op === 'line' && o.text.startsWith('E-way bill'));
    expect(has(provisional)).toBe(false);
    expect(has(receiptDocument(base))).toBe(false);
  });
});
