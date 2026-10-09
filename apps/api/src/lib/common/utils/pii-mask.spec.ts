import { maskEmail, maskPhone } from './pii-mask';

describe('maskPhone', () => {
  it('keeps only the last 4 digits', () => {
    expect(maskPhone('+919876543210')).toBe('•••• 3210');
    expect(maskPhone('+91 98765 43210')).toBe('•••• 3210');
    expect(maskPhone('whatsapp:+919876543210')).toBe('•••• 3210');
  });

  it('never leaks more than 4 digits', () => {
    const masked = maskPhone('+44 7700 900123');
    expect(masked.replace(/\D/g, '')).toHaveLength(4);
  });

  it('returns empty for empty input', () => {
    expect(maskPhone('')).toBe('');
    expect(maskPhone(null)).toBe('');
    expect(maskPhone(undefined)).toBe('');
  });

  it('masks a value with no digits entirely', () => {
    expect(maskPhone('unknown')).toBe('••••');
  });
});

describe('maskEmail', () => {
  it('keeps the first character and the domain', () => {
    expect(maskEmail('anita@gmail.com')).toBe('a•••@gmail.com');
  });

  it('masks a malformed address entirely', () => {
    expect(maskEmail('not-an-email')).toBe('•••');
    expect(maskEmail('@gmail.com')).toBe('•••');
  });

  it('returns empty for empty input', () => {
    expect(maskEmail('')).toBe('');
    expect(maskEmail(null)).toBe('');
    expect(maskEmail(undefined)).toBe('');
  });

  it('masks each recipient of a list', () => {
    expect(maskEmail(['anita@gmail.com', 'bob@x.io'])).toBe(
      'a•••@gmail.com, b•••@x.io',
    );
  });
});
