import { PrintService } from './print.service';

/**
 * Guards the ESC/POS encoder integration (@point-of-sale/receipt-printer-encoder):
 * the builder calls PrintService makes must keep producing a printable byte
 * stream across encoder upgrades.
 */
describe('PrintService', () => {
  const service = new PrintService();
  const text = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');

  it('encodes a KOT with its items and an ESC/POS initialise + cut', () => {
    const bytes = service.generateKot({
      kotNumber: 'KOT-7',
      tableName: 'T4',
      orderType: 'dine_in',
      captainName: 'Asha',
      items: [
        {
          name: 'Paneer Tikka',
          quantity: 2,
          modifiers: ['extra spicy'],
          specialInstructions: 'no onion',
        },
      ],
      notes: 'rush',
      businessName: 'Cafe Uno',
      timestamp: new Date('2026-01-02T10:30:00Z'),
    });

    expect(bytes).toBeInstanceOf(Uint8Array);
    const out = text(bytes);
    expect(out.startsWith('\x1b@')).toBe(true);
    expect(out).toContain('KOT-7');
    expect(out).toContain('Paneer Tikka');
    expect(out).toContain('no onion');
    expect(out).toContain('\x1dV');
  });

  it('encodes a receipt with totals and payment details', () => {
    const bytes = service.generateReceipt({
      businessName: 'Cafe Uno',
      businessAddress: '1 Main St',
      receiptNumber: 'R-100',
      items: [{ name: 'Masala Chai', quantity: 3, price: 40 }],
      subtotal: 120,
      taxBreakdown: [{ name: 'GST 5%', amount: 6 }],
      discount: { label: 'Loyalty', amount: 10 },
      total: 116,
      paymentMethod: 'cash',
      amountPaid: 200,
      change: 84,
      timestamp: new Date('2026-01-02T10:30:00Z'),
    });

    const out = text(bytes);
    expect(out).toContain('Cafe Uno');
    expect(out).toContain('R-100');
    expect(out).toContain('Masala Chai');
    expect(out).toContain('116.00');
  });
});
