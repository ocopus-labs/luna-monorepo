import {
  hashStatementToken,
  newStatementToken,
  pastDueOf,
  STATEMENT_TOKEN_PATTERN,
  statementLinkExpiry,
} from './statement-link';

describe('statement link (RX-69)', () => {
  it('a token is 32 random bytes as 43-character base64url, never repeated', () => {
    const a = newStatementToken();
    const b = newStatementToken();
    expect(a).toMatch(STATEMENT_TOKEN_PATTERN);
    expect(a).not.toBe(b);
    expect(hashStatementToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashStatementToken(a)).not.toContain(a);
  });

  it('expires whole days later', () => {
    const now = new Date('2026-11-05T10:00:00.000Z');
    expect(statementLinkExpiry(now, 14).toISOString()).toBe(
      '2026-11-19T10:00:00.000Z',
    );
  });

  it('past due is the overdue, capped at the balance, never negative', () => {
    expect(pastDueOf('900.00', '1250.50')).toBe('900.00');
    expect(pastDueOf('1000.00', '400.00')).toBe('400.00');
    expect(pastDueOf('1000.00', '-50.00')).toBe('0.00');
    expect(pastDueOf('0.00', '1250.50')).toBe('0.00');
  });
});
