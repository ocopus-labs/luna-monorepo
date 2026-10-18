import {
  SHORT_CODE_ALPHABET,
  newShortCode,
  normalizeShortCode,
  shortTableUrl,
} from './table-short-code';

describe('table short codes (PR D1)', () => {
  const env = {
    FRONTEND_URL: process.env.FRONTEND_URL,
    GUEST_ORIGIN: process.env.GUEST_ORIGIN,
  };
  afterEach(() => {
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it('uses the 32-letter Crockford alphabet (no I, L, O, U)', () => {
    expect(SHORT_CODE_ALPHABET).toHaveLength(32);
    expect(SHORT_CODE_ALPHABET).not.toMatch(/[ILOU]/);
    expect(new Set(SHORT_CODE_ALPHABET).size).toBe(32);
  });

  it.each([
    ['K7Q2M9XD', 'K7Q2M9XD'],
    ['k7q2m9xd', 'K7Q2M9XD'],
    ['K7Q2-M9XD', 'K7Q2M9XD'],
    [' k7q2 m9xd ', 'K7Q2M9XD'],
    ['OOOOIIII', '00001111'],
    ['llllLLLL', '11111111'],
  ])('normalises %p to %p', (raw, code) => {
    expect(normalizeShortCode(raw)).toBe(code);
  });

  it.each([
    [''],
    ['K7Q2M9X'],
    ['K7Q2M9XDA'],
    ['K7Q2M9XU'],
    ['K7Q2M9X_'],
    ['K7Q2M9X/'],
    ['../../..'],
    ['x'.repeat(100)],
    [null],
    [42],
  ])('refuses %p', (raw) => {
    expect(normalizeShortCode(raw)).toBeNull();
  });

  it('builds the link on GUEST_ORIGIN, else the primary frontend origin', () => {
    process.env.FRONTEND_URL = 'https://app.example.com, http://localhost:5173';
    delete process.env.GUEST_ORIGIN;
    expect(shortTableUrl('K7Q2M9XD')).toBe(
      'https://app.example.com/t/K7Q2M9XD',
    );
    process.env.GUEST_ORIGIN = 'https://luna.menu/';
    expect(shortTableUrl('K7Q2M9XD')).toBe('https://luna.menu/t/K7Q2M9XD');
  });

  it('newShortCode makes valid, varied codes', () => {
    const codes = new Set(Array.from({ length: 500 }, () => newShortCode()));
    expect(codes.size).toBe(500);
    for (const c of codes) expect(normalizeShortCode(c)).toBe(c);
  });
});
