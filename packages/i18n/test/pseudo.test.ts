import { describe, expect, it } from 'vitest';
import { pseudoMessage, pseudoText } from '../scripts/pseudo.mjs';

describe('en-XA pseudo-locale', () => {
  it('accents, pads by about a third and adds a Devanagari conjunct', () => {
    const out = pseudoText('Save order');
    expect(out).toMatch(/^\[Ŝàṽé öŕðéŕ क्ष·+\]$/);
    expect(out.length).toBeGreaterThan('Save order'.length * 1.3);
  });

  it('keeps {placeholders} as they are', () => {
    expect(pseudoText('Table {table} · {count} guests')).toContain('{table}');
    expect(pseudoText('Table {table} · {count} guests')).toContain('{count}');
  });

  it('keeps variant structure and only rewrites the texts', () => {
    const variant = [
      {
        declarations: ['input count', 'local countPlural = count: plural'],
        selectors: ['countPlural'],
        match: {
          'countPlural=one': '{count} item',
          'countPlural=other': '{count} items',
        },
      },
    ];
    const out = pseudoMessage(variant) as typeof variant;
    expect(out[0].declarations).toEqual(variant[0].declarations);
    expect(out[0].match['countPlural=one']).toContain('{count}');
    expect(out[0].match['countPlural=other']).toMatch(/îţéɱš/);
  });
});
