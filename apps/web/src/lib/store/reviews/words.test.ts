import { describe, expect, it } from 'vitest';
import { reviewerLabel } from './words';

describe('review words (CX9)', () => {
  it('shows only the typed name, else Verified guest', () => {
    expect(reviewerLabel(' Asha K. ')).toBe('Asha K.');
    expect(reviewerLabel('')).toBe('Verified guest');
    expect(reviewerLabel(null)).toBe('Verified guest');
  });
});
