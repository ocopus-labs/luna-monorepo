import { describe, expect, it } from 'vitest';
import { parseSettingsBusiness } from '@ocopus/client-core';
import { droppedSummary, sheetDocument, sheetsNeeded, tagBusiness, thisMonth } from './tags';

describe('price tag helpers (RX-14)', () => {
  it('falls back on the business identity in one address line', () => {
    const b = parseSettingsBusiness({
      id: 'b1',
      name: 'Trendz',
      address: { street: '12 MG Road', city: 'Pune', postalCode: '411001' },
      contact: { email: 'hello@trendz.in', phone: '' },
      currency: 'INR',
    });
    expect(tagBusiness(b)).toEqual({
      name: 'Trendz',
      address: '12 MG Road, Pune 411001',
      email: 'hello@trendz.in',
      phone: null,
      currency: 'INR',
    });
  });

  it('counts sheets after the stickers already used', () => {
    expect(sheetsNeeded('a4-40', 0, 0)).toBe(0);
    expect(sheetsNeeded('a4-40', 40, 0)).toBe(1);
    expect(sheetsNeeded('a4-40', 40, 1)).toBe(2);
    expect(sheetsNeeded('a4-65', 130, 0)).toBe(2);
  });

  it('names dropped fields once each', () => {
    expect(droppedSummary(['note0', 'note1', 'price'])).toHaveLength(2);
  });

  it('builds an A4 document with escaped title', () => {
    const doc = sheetDocument(['<svg></svg>'], 'Tags <b>');
    expect(doc).toContain('@page{size:A4;margin:0}');
    expect(doc).toContain('Tags &#60;b&#62;');
    expect(doc).toContain('<body data-tag-sheet><svg></svg></body>');
  });

  it('this month as YYYY-MM', () => {
    expect(thisMonth(new Date(2026, 0, 5))).toBe('2026-01');
  });
});
