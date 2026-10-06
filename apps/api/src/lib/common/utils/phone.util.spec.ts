import {
  normalizePhone,
  isValidPhone,
  phoneKey,
  defaultPhoneRegion,
} from './phone.util';

describe('phone.util', () => {
  const savedRegion = process.env.DEFAULT_PHONE_REGION;
  afterEach(() => {
    if (savedRegion === undefined) delete process.env.DEFAULT_PHONE_REGION;
    else process.env.DEFAULT_PHONE_REGION = savedRegion;
  });

  describe('normalizePhone', () => {
    // The core defect this fixes: one handset, many spellings, previously many
    // identities. All of these must collapse to a single value.
    it.each([
      '9876543210',
      '+919876543210',
      '+91 98765 43210',
      '+91-9876543210',
      '09876543210',
      '  +91 98765 43210  ',
    ])('normalizes %j to E.164', (input) => {
      expect(normalizePhone(input, 'IN')).toBe('+919876543210');
    });

    it('produces one value for every spelling of the same number', () => {
      const spellings = [
        '9876543210',
        '+919876543210',
        '+91 98765 43210',
        '09876543210',
      ];
      const normalized = new Set(spellings.map((s) => normalizePhone(s, 'IN')));
      expect(normalized.size).toBe(1);
    });

    it.each([
      ['abc', 'letters'],
      ['123', 'too short'],
      ['-------', 'punctuation only'],
      ['', 'empty'],
      ['   ', 'whitespace only'],
      [null, 'null'],
      [undefined, 'undefined'],
    ])('rejects %j (%s)', (input) => {
      expect(normalizePhone(input as string | null, 'IN')).toBeNull();
    });

    it('honours an explicit country code over the region hint', () => {
      // A US number typed by a customer on an IN-default deployment.
      expect(normalizePhone('+1 415 555 0132', 'IN')).toBe('+14155550132');
    });

    it('respects DEFAULT_PHONE_REGION for numbers without a country code', () => {
      process.env.DEFAULT_PHONE_REGION = 'US';
      expect(normalizePhone('4155550132')).toBe('+14155550132');
    });

    it('returns null rather than the raw input when unparseable', () => {
      // Falling back to the raw string would reintroduce duplicate identities,
      // which is the whole point of this helper.
      expect(normalizePhone('not-a-number', 'IN')).toBeNull();
    });

    it('does not throw on a malformed region code', () => {
      expect(() => normalizePhone('9876543210', 'ZZZ')).not.toThrow();
    });
  });

  describe('isValidPhone', () => {
    it('accepts a real number and rejects junk', () => {
      expect(isValidPhone('9876543210', 'IN')).toBe(true);
      expect(isValidPhone('-------', 'IN')).toBe(false);
      expect(isValidPhone('abc', 'IN')).toBe(false);
    });
  });

  describe('phoneKey', () => {
    it('collapses formatting variants to one rate-limit bucket', () => {
      const keys = new Set(
        ['9876543210', '+919876543210', '+91 98765 43210'].map(phoneKey),
      );
      expect(keys.size).toBe(1);
    });

    it('still buckets unparseable input stably instead of returning null', () => {
      // A limiter has to put junk somewhere; keyed on the raw string, "abc "
      // and "abc" would count separately.
      expect(phoneKey('abc ')).toBe(phoneKey('ABC'));
    });
  });

  describe('defaultPhoneRegion', () => {
    it('defaults to IN and uppercases an override', () => {
      delete process.env.DEFAULT_PHONE_REGION;
      expect(defaultPhoneRegion()).toBe('IN');
      process.env.DEFAULT_PHONE_REGION = 'us';
      expect(defaultPhoneRegion()).toBe('US');
    });
  });
});
