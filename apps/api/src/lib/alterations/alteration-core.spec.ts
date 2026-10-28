import { randomBytes } from 'node:crypto';
import { ALTERATION_LIMITS } from '@ocopus/domain';
import { isCiphertextEnvelope } from 'src/lib/crypto/field-encryption';
import {
  alterationChargeState,
  checkDueDate,
  isChargeItem,
  liveLine,
  normalizeDescription,
  normalizeMeasurements,
  normalizeTailor,
  normalizeWork,
  parseSealedMeasurements,
  sealMeasurements,
  sealNotes,
} from './alteration-core';

/**
 * RX-49: the pure rules of an alteration ticket. What matters here is that
 * bad input is refused with the right code and field (the web maps them to
 * the form), and that measurements and notes, which describe a person's body,
 * are sealed at rest and open back to exactly what was typed.
 */

const savedKey = process.env.FIELD_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.FIELD_ENCRYPTION_KEY ??= randomBytes(32).toString('hex');
});
afterAll(() => {
  if (savedKey === undefined) delete process.env.FIELD_ENCRYPTION_KEY;
  else process.env.FIELD_ENCRYPTION_KEY = savedKey;
});

/** The 422 body's code + field, or 'ok'. */
const refusal = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    const r = (
      e as { response?: { code?: string; details?: { field?: string } } }
    ).response;
    return `${r?.code}:${r?.details?.field}`;
  }
};

describe('normalizeWork', () => {
  it('returns the kinds trimmed, de-duplicated, in the canonical order', () => {
    expect(normalizeWork([' sleeves', 'hem', 'hem', 'other '])).toEqual([
      'hem',
      'sleeves',
      'other',
    ]);
  });

  it('refuses an unknown kind', () => {
    expect(refusal(() => normalizeWork(['hem', 'dye']))).toBe(
      'ALTERATION_INVALID:work',
    );
  });

  it('refuses an empty or missing list', () => {
    expect(refusal(() => normalizeWork([]))).toBe('ALTERATION_INVALID:work');
    expect(refusal(() => normalizeWork(undefined))).toBe(
      'ALTERATION_INVALID:work',
    );
  });
});

describe('normalizeDescription', () => {
  it('needs text when `other` is picked', () => {
    expect(refusal(() => normalizeDescription(['other'], '  '))).toBe(
      'ALTERATION_INVALID:description',
    );
    expect(normalizeDescription(['other'], ' add a loop ')).toBe('add a loop');
  });

  it('an empty description without `other` is null', () => {
    expect(normalizeDescription(['hem'], '   ')).toBeNull();
    expect(normalizeDescription(['hem'], undefined)).toBeNull();
  });

  it('refuses a description over the limit', () => {
    const long = 'x'.repeat(ALTERATION_LIMITS.descriptionMax + 1);
    expect(refusal(() => normalizeDescription(['hem'], long))).toBe(
      'ALTERATION_INVALID:description',
    );
  });
});

describe('normalizeMeasurements', () => {
  it('drops empty rows and trims the rest', () => {
    expect(
      normalizeMeasurements([
        { label: ' Inseam ', value: ' 31 in ' },
        { label: '', value: '' },
        { label: '  ', value: undefined },
      ]),
    ).toEqual([{ label: 'Inseam', value: '31 in' }]);
  });

  it('refuses a half row (name without value, or value without name)', () => {
    expect(refusal(() => normalizeMeasurements([{ label: 'Waist' }]))).toBe(
      'ALTERATION_INVALID:measurements',
    );
    expect(refusal(() => normalizeMeasurements([{ value: '32' }]))).toBe(
      'ALTERATION_INVALID:measurements',
    );
  });

  it('refuses a label or value over its limit', () => {
    const label = 'x'.repeat(ALTERATION_LIMITS.measurementLabelMax + 1);
    const value = 'x'.repeat(ALTERATION_LIMITS.measurementValueMax + 1);
    expect(refusal(() => normalizeMeasurements([{ label, value: '1' }]))).toBe(
      'ALTERATION_INVALID:measurements',
    );
    expect(refusal(() => normalizeMeasurements([{ label: 'a', value }]))).toBe(
      'ALTERATION_INVALID:measurements',
    );
  });

  it('allows exactly the maximum count and refuses one more', () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ label: `m${i}`, value: '1' }));
    expect(
      normalizeMeasurements(rows(ALTERATION_LIMITS.maxMeasurements)),
    ).toHaveLength(ALTERATION_LIMITS.maxMeasurements);
    expect(
      refusal(() =>
        normalizeMeasurements(rows(ALTERATION_LIMITS.maxMeasurements + 1)),
      ),
    ).toBe('ALTERATION_INVALID:measurements');
  });
});

describe('sealMeasurements / parseSealedMeasurements', () => {
  const rows = [
    { label: 'Inseam', value: '31 in' },
    { label: 'Waist', value: '34' },
  ];

  it('seals to an envelope, never the plaintext JSON, and opens back', () => {
    const sealed = sealMeasurements(rows);
    expect(sealed).not.toBeNull();
    expect(sealed).not.toBe(JSON.stringify(rows));
    expect(sealed).not.toContain('Inseam');
    expect(isCiphertextEnvelope(sealed)).toBe(true);
    expect(parseSealedMeasurements(sealed)).toEqual(rows);
  });

  it('no measurements → null column; null/garbage → []', () => {
    expect(sealMeasurements([])).toBeNull();
    expect(parseSealedMeasurements(null)).toEqual([]);
    expect(parseSealedMeasurements(undefined)).toEqual([]);
    expect(parseSealedMeasurements('not json')).toEqual([]);
    expect(parseSealedMeasurements('{"label":"a"}')).toEqual([]);
  });

  it('drops malformed rows inside the array', () => {
    expect(
      parseSealedMeasurements(
        JSON.stringify([
          { label: 'a', value: 'b', extra: 1 },
          { label: 1 },
          null,
        ]),
      ),
    ).toEqual([{ label: 'a', value: 'b' }]);
  });
});

describe('sealNotes', () => {
  it('trims and seals; empty is null; over the limit refused', () => {
    const sealed = sealNotes('  call before 6  ');
    expect(sealed).not.toContain('call before');
    expect(isCiphertextEnvelope(sealed)).toBe(true);
    expect(sealNotes('   ')).toBeNull();
    expect(
      refusal(() => sealNotes('x'.repeat(ALTERATION_LIMITS.notesMax + 1))),
    ).toBe('ALTERATION_INVALID:notes');
  });
});

describe('normalizeTailor', () => {
  it('refuses both a member and an outside name', () => {
    expect(refusal(() => normalizeTailor('u-1', 'Ramesh'))).toBe(
      'ALTERATION_INVALID:tailor',
    );
  });

  it('accepts one, the other, or neither (unassigned)', () => {
    expect(normalizeTailor(' u-1 ', '')).toEqual({
      tailorUserId: 'u-1',
      tailorName: null,
    });
    expect(normalizeTailor(null, ' Ramesh ')).toEqual({
      tailorUserId: null,
      tailorName: 'Ramesh',
    });
    expect(normalizeTailor(undefined, '  ')).toEqual({
      tailorUserId: null,
      tailorName: null,
    });
  });

  it('refuses an outside name over the limit', () => {
    expect(
      refusal(() =>
        normalizeTailor(null, 'x'.repeat(ALTERATION_LIMITS.tailorNameMax + 1)),
      ),
    ).toBe('ALTERATION_INVALID:tailorName');
  });
});

describe('checkDueDate', () => {
  const today = '2026-10-27';

  it('accepts today and the last allowed day', () => {
    expect(checkDueDate(today, today)).toBe(today);
    // 2026-10-27 + 180 days = 2027-04-25
    expect(checkDueDate('2027-04-25', today)).toBe('2027-04-25');
  });

  it('refuses a past date unless allowPast', () => {
    expect(refusal(() => checkDueDate('2026-10-26', today))).toBe(
      'ALTERATION_INVALID:dueDate',
    );
    expect(checkDueDate('2026-10-26', today, { allowPast: true })).toBe(
      '2026-10-26',
    );
  });

  it('refuses more than 180 days ahead', () => {
    expect(refusal(() => checkDueDate('2027-04-26', today))).toBe(
      'ALTERATION_INVALID:dueDate',
    );
  });

  it('refuses a malformed date', () => {
    expect(refusal(() => checkDueDate('27/10/2026', today))).toBe(
      'ALTERATION_INVALID:dueDate',
    );
    expect(refusal(() => checkDueDate('', today))).toBe(
      'ALTERATION_INVALID:dueDate',
    );
  });
});

describe('liveLine', () => {
  const items = [
    { id: 'l-1', name: 'Jeans', status: 'pending' },
    { id: 'l-2', name: 'Shirt', status: 'cancelled' },
    { id: 'l-3', status: 'served' },
  ];

  it('returns the live line', () => {
    expect(liveLine(items, 'l-1')).toMatchObject({ id: 'l-1', name: 'Jeans' });
  });

  it('a cancelled or missing line is null', () => {
    expect(liveLine(items, 'l-2')).toBeNull();
    expect(liveLine(items, 'nope')).toBeNull();
    expect(liveLine('not an array', 'l-1')).toBeNull();
  });

  it('a line without a name gets an empty name', () => {
    expect(liveLine(items, 'l-3')?.name).toBe('');
  });
});

describe('isChargeItem', () => {
  it('accepts tailoring/repair SAC codes', () => {
    expect(isChargeItem({ taxCode: '998822' })).toBe(true);
    expect(isChargeItem({ taxCode: '9988' })).toBe(true);
    expect(isChargeItem({ taxCode: '998712' })).toBe(true);
  });

  it('refuses goods HSN codes and missing codes', () => {
    expect(isChargeItem({ taxCode: '6201' })).toBe(false);
    expect(isChargeItem({ taxCode: '62034200' })).toBe(false);
    expect(isChargeItem({ taxCode: null })).toBe(false);
    expect(isChargeItem({})).toBe(false);
  });
});

describe('contact details typed into plaintext fields are scrubbed', () => {
  it('a phone or email in the description goes', () => {
    const d = normalizeDescription(
      ['other'],
      'add loop, call 98765 43210 or a@b.in',
    );
    expect(d).not.toMatch(/98765|43210/);
    expect(d).not.toContain('a@b.in');
    expect(d).toContain('[number]');
    expect(d).toContain('[email]');
    expect(d).toContain('add loop');
  });

  it('a phone in the outside tailor’s name goes', () => {
    const t = normalizeTailor(null, 'Ramesh +91 98765 43210');
    expect(t.tailorName).not.toMatch(/98765|43210/);
    expect(t.tailorName).toContain('Ramesh');
    expect(t.tailorName).toContain('[number]');
  });

  it('a measurement size is not mistaken for a phone number', () => {
    expect(normalizeDescription(['hem'], 'take up 2.5 cm')).toBe(
      'take up 2.5 cm',
    );
  });
});

describe('alterationChargeState', () => {
  const bill = (o: Record<string, unknown> = {}) => ({
    status: 'completed',
    paymentStatus: 'paid',
    balanceDue: '0.00',
    items: [
      { id: 'l-1', status: 'pending', quantity: 1 },
      { id: 'l-2', status: 'cancelled', quantity: 1 },
      { id: 'l-3', status: 'pending', quantity: 3 },
      { id: 'l-4', status: 'pending' },
    ],
    ...o,
  });

  it.each([
    ['a settled bill', bill(), 'l-1', 0, 'paid'],
    [
      'money left due',
      bill({ balanceDue: '105.00', paymentStatus: 'pending' }),
      'l-1',
      0,
      'due',
    ],
    [
      'half a paisa due counts as settled',
      bill({ balanceDue: '0.004' }),
      'l-1',
      0,
      'paid',
    ],
    ['a paisa due is due', bill({ balanceDue: '0.01' }), 'l-1', 0, 'due'],
    ['no bill', null, 'l-1', 0, 'void'],
    ['a cancelled bill', bill({ status: 'cancelled' }), 'l-1', 0, 'void'],
    ['a refunded bill', bill({ status: 'refunded' }), 'l-1', 0, 'void'],
    [
      'a refunded payment',
      bill({ paymentStatus: 'refunded' }),
      'l-1',
      0,
      'void',
    ],
    [
      'a cancelled bill even with money due',
      bill({ status: 'cancelled', balanceDue: '105' }),
      'l-1',
      0,
      'void',
    ],
    ['a cancelled charge line', bill(), 'l-2', 0, 'void'],
    ['a charge line not on the bill', bill(), 'l-9', 0, 'void'],
    ['the line returned in full', bill(), 'l-1', 1, 'void'],
    ['more returned than sold', bill(), 'l-1', 2, 'void'],
    ['2 of 3 units returned', bill(), 'l-3', 2, 'paid'],
    ['3 of 3 units returned', bill(), 'l-3', 3, 'void'],
    ['no quantity reads as 1 (1 returned)', bill(), 'l-4', 1, 'void'],
    ['no quantity reads as 1 (none returned)', bill(), 'l-4', 0, 'paid'],
  ])('%s → %s', (...row) => {
    const [, b, lineId, returned, want] = row;
    expect(alterationChargeState(b, lineId, returned)).toBe(want);
  });
});
