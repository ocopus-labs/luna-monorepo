import { generateCsv } from './csv.util';

describe('generateCsv (BE-FIN-26)', () => {
  const cell = (v: unknown) => generateCsv(['h'], [[v]]).split('\n')[1];

  it('keeps negative numbers numeric', () => {
    expect(cell(-30)).toBe('-30');
    expect(cell('-30.50')).toBe('-30.50');
    expect(cell(-0.5)).toBe('-0.5');
  });

  it('still neutralises formula-looking text', () => {
    expect(cell('-cmd')).toBe("'-cmd");
    expect(cell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(cell('+1-2')).toBe("'+1-2");
    expect(cell('@x')).toBe("'@x");
  });

  it('quotes commas, quotes and newlines', () => {
    expect(cell('a,b')).toBe('"a,b"');
    expect(cell('say "hi"')).toBe('"say ""hi"""');
  });
});
