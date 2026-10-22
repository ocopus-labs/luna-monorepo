import { beforeEach, describe, expect, it } from 'vitest';
import { markReviewAsked, reviewAsked, reviewerLabel } from './words';

describe('review words (CX9)', () => {
  beforeEach(() => localStorage.clear());

  it('shows only the typed name, else Verified guest', () => {
    expect(reviewerLabel(' Asha K. ')).toBe('Asha K.');
    expect(reviewerLabel('')).toBe('Verified guest');
    expect(reviewerLabel(null)).toBe('Verified guest');
  });

  it('remembers that the sheet asked once per order', () => {
    expect(reviewAsked('t1')).toBe(false);
    markReviewAsked('t1');
    markReviewAsked('t1');
    expect(reviewAsked('t1')).toBe(true);
    expect(reviewAsked('t2')).toBe(false);
    expect(JSON.parse(localStorage.getItem('ocopus:review-asked') ?? '[]')).toEqual(['t1']);
  });

  it('keeps the last 50 orders', () => {
    for (let i = 0; i < 60; i++) markReviewAsked(`t${i}`);
    expect(reviewAsked('t0')).toBe(false);
    expect(reviewAsked('t59')).toBe(true);
  });
});
