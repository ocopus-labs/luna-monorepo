import { describe, expect, it } from 'vitest';
import { richParts, slot } from './rich';

describe('richParts', () => {
  it('splits a sentence around its slots, in the translation’s order', () => {
    const text = `${slot('privacy')} पढ़ ली है और ${slot('terms')} से सहमत हूँ`;
    expect(richParts(text)).toEqual([
      { slot: 'privacy' },
      { text: ' पढ़ ली है और ' },
      { slot: 'terms' },
      { text: ' से सहमत हूँ' },
    ]);
  });

  it('plain text is one part', () => {
    expect(richParts('Sign in')).toEqual([{ text: 'Sign in' }]);
  });
});
