import { nextTableNumbers } from './table.service';

describe('nextTableNumbers (QA P3-7: bulk table creation never clashes)', () => {
  it('starts at T1 for a business with no tables', () => {
    expect(nextTableNumbers([], 3)).toEqual(['T1', 'T2', 'T3']);
  });

  it('continues after the highest T<n>, not after the row count', () => {
    // Two rows, but T5 is taken: counting rows gave T3, T4, T5 (clash).
    expect(nextTableNumbers(['T1', 'T5'], 3)).toEqual(['T6', 'T7', 'T8']);
  });

  it('ignores names that are not T<n> and matches case-insensitively', () => {
    expect(nextTableNumbers(['Patio 1', 't2', 'Bar'], 2)).toEqual(['T3', 'T4']);
  });
});
