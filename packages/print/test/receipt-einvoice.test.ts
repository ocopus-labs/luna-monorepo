import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeReceipt, receiptDocument, type ReceiptData } from '../src';

/** RX-24: a B2B tax invoice with an IRN prints the signed QR and the IRN. */
const golden = JSON.parse(
  readFileSync(new URL('./receipt-golden.json', import.meta.url), 'utf8'),
) as Record<string, { data: ReceiptData & { timestamp: string } }>;

const IRN = 'a1'.repeat(32);
const QR = 'eyJhbGciOiJSUzI1NiJ9.eyJkYXRhIjoie30ifQ.c2ln';

describe('receipt e-invoice block (RX-24)', () => {
  const base = golden.full!.data;

  it('prints IRN, ack and a QR op of the signed QR, sized for the paper', () => {
    const data: ReceiptData = {
      ...base,
      einvoice: { irn: IRN, ackNo: '112610000012345', ackDate: '25-10-2026 15:18', signedQrCode: QR },
    };
    const wide = receiptDocument(data);
    expect(wide.ops).toContainEqual({ op: 'line', text: 'IRN:' });
    expect(wide.ops).toContainEqual({ op: 'line', text: IRN.slice(0, 32) });
    expect(wide.ops).toContainEqual({ op: 'line', text: IRN.slice(32) });
    expect(wide.ops).toContainEqual({ op: 'line', text: 'Ack No: 112610000012345' });
    expect(wide.ops).toContainEqual({ op: 'line', text: 'Ack Date: 25-10-2026 15:18' });
    expect(wide.ops).toContainEqual({ op: 'qr', data: QR, size: 3 });
    expect(receiptDocument(data, { paperWidth: 58 }).ops).toContainEqual({ op: 'qr', data: QR, size: 2 });
    // The QR comes before the thank-you line.
    const qrAt = wide.ops.findIndex((o) => o.op === 'qr');
    const thanksAt = wide.ops.findIndex((o) => o.op === 'line' && o.text.startsWith('Thank you'));
    expect(qrAt).toBeGreaterThan(-1);
    expect(qrAt).toBeLessThan(thanksAt);
  });

  it('encodes the QR with the printer QR command (GS ( k) and the data', () => {
    const bytes = Buffer.from(
      encodeReceipt({ ...base, einvoice: { irn: IRN, signedQrCode: QR } }),
    );
    expect(bytes.includes(Buffer.from([0x1d, 0x28, 0x6b]))).toBe(true);
    expect(bytes.includes(Buffer.from(QR, 'latin1'))).toBe(true);
  });

  it('prints the IRN alone without a QR, and nothing on a provisional bill or without an IRN', () => {
    const irnOnly = receiptDocument({ ...base, einvoice: { irn: IRN } });
    expect(irnOnly.ops).toContainEqual({ op: 'line', text: IRN.slice(32) });
    expect(irnOnly.ops.some((o) => o.op === 'qr')).toBe(false);
    const provisional = receiptDocument({
      ...base,
      einvoice: { irn: IRN, signedQrCode: QR },
      provisional: { reference: 'A1-0001' },
    });
    expect(provisional.ops.some((o) => o.op === 'qr')).toBe(false);
    expect(receiptDocument(base).ops.some((o) => o.op === 'qr')).toBe(false);
  });
});
