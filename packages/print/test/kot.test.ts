import { describe, expect, it } from 'vitest';
import { KOT_LABELS_EN, drawerKick, encodeKot, kotDocument, type KotData } from '../src';

const pinned = () => '02 Jan, 4:00 pm';
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

const KOT: KotData = {
  stationNames: ['Grill'],
  callNumber: '27',
  orderNumber: 'ORD-20260102-0027',
  orderType: 'Dine in',
  tableName: 'T4',
  staffName: 'Asha',
  timestamp: '2026-01-02T10:30:00Z',
  items: [
    { quantity: 2, name: 'Paneer Tikka', details: ['Large', 'No onion'], note: 'extra spicy' },
    { quantity: 1, name: 'Butter Naan' },
  ],
};

describe('KOT layout', () => {
  it('lays out the ticket: station, big call number, table, lines, notes', () => {
    const lines = kotDocument(KOT, { formatTimestamp: pinned }).ops.flatMap((o) =>
      o.op === 'line' ? [o.text] : [],
    );
    expect(lines).toEqual([
      'KOT',
      'GRILL',
      'Order 27',
      'ORD-20260102-0027',
      '─'.repeat(42),
      'Dine in - Table T4',
      '02 Jan, 4:00 pm - Asha',
      '─'.repeat(42),
      '2 x Paneer Tikka',
      '   - Large',
      '   - No onion',
      '   >> extra spicy',
      '1 x Butter Naan',
      '─'.repeat(42),
    ]);
  });

  it('marks a reprint and the app header, prints the table PIN', () => {
    const lines = kotDocument(
      { ...KOT, isReprint: true, header: 'SWIGGY #4521', tableQrPin: '4821', stationNames: [] },
      { formatTimestamp: pinned, paperWidth: 58 },
    ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    expect(lines.slice(0, 5)).toEqual([
      '='.repeat(32),
      'SWIGGY #4521',
      '='.repeat(32),
      'KOT - REPRINT',
      'Order 27',
    ]);
    expect(lines).toContain('Table PIN: 4821');
  });

  // CQ-2: a later round's ticket says which round; a reprint stays REPRINT.
  it('titles a later round "KOT - Round 2", round 1 plain KOT, a reprint REPRINT', () => {
    const title = (data: KotData) =>
      kotDocument(data, { formatTimestamp: pinned }).ops.flatMap((o) =>
        o.op === 'line' ? [o.text] : [],
      )[0];
    expect(title({ ...KOT, round: 1 })).toBe('KOT');
    expect(title({ ...KOT, round: 2 })).toBe('KOT - Round 2');
    expect(title({ ...KOT, round: 3, isReprint: true })).toBe('KOT - REPRINT');
  });

  it('encodes a round-2 header to stable ESC/POS bytes', () => {
    expect(hex(encodeKot({ ...KOT, round: 2 }, { formatTimestamp: pinned }))).toMatchSnapshot();
  });

  it('prints a VOID slip for lines voided after the kitchen had them (OFF-04)', () => {
    const lines = kotDocument(
      {
        ...KOT,
        kind: 'void',
        callNumber: 'A12',
        orderNumber: 'A1-0042',
        items: [{ quantity: 1, name: 'Butter Naan', note: 'Guest changed mind' }],
      },
      { formatTimestamp: pinned },
    ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    expect(lines.slice(0, 5)).toEqual([
      '*** VOID ***',
      'Stop: do not make',
      'GRILL',
      'Order A12',
      'A1-0042',
    ]);
    expect(lines).not.toContain('KOT');
    expect(lines).toContain('1 x Butter Naan');
  });

  it('prints a marked dish with its veg / non-veg tag, an unmarked one as before (CQ-20)', () => {
    const lines = kotDocument(
      {
        ...KOT,
        items: [
          { quantity: 2, name: 'Paneer Tikka', veg: true },
          { quantity: 1, name: 'Chicken Tikka', veg: false },
          { quantity: 1, name: 'Water' },
        ],
      },
      { formatTimestamp: pinned },
    ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    expect(lines).toContain('2 x Paneer Tikka (VEG)');
    expect(lines).toContain('1 x Chicken Tikka (NON-VEG)');
    expect(lines).toContain('1 x Water');
    // A printer in another language words the tag itself.
    const hi = kotDocument(
      { ...KOT, items: [{ quantity: 1, name: 'चिकन', veg: false }] },
      { formatTimestamp: pinned, labels: { ...KOT_LABELS_EN, food: (v) => (v ? 'V' : 'NV') } },
    ).ops.flatMap((o) => (o.op === 'line' ? [o.text] : []));
    expect(hi).toContain('1 x चिकन NV');
  });

  // Golden bytes for the KOT (new in TAURI-05; the API never printed one).
  // A diff here changes what every kitchen printer prints: check it on paper.
  it('encodes to stable ESC/POS bytes (80 mm)', () => {
    const bytes = encodeKot(KOT, { formatTimestamp: pinned });
    const out = text(bytes);
    expect(out.startsWith('\x1b@')).toBe(true);
    expect(out).toContain('\x1d!\x11'); // GS ! double width + height for the call number
    expect(out).toContain('\x1dV'); // cut
    expect(hex(bytes)).toMatchSnapshot();
  });

  it('encodes 58 mm', () => {
    expect(hex(encodeKot(KOT, { formatTimestamp: pinned, paperWidth: 58 }))).toMatchSnapshot();
  });
});

describe('drawer kick', () => {
  it('is ESC p 0 25 250', () => {
    expect(hex(drawerKick())).toBe('1b700019fa');
    expect(hex(drawerKick(1))).toBe('1b700119fa');
  });
});
