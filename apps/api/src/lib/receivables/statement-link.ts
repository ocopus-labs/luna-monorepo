import { createHash, randomBytes } from 'crypto';
import { dec } from 'src/lib/inventory';

/**
 * RX-69: a customer's public statement link is a bearer token: 32 random
 * bytes (base64url, 43 characters), so it can't be guessed or walked. Only
 * its SHA-256 is stored (`customer_statement_links.token_hash`), so a
 * database read alone never opens a statement.
 */
export const STATEMENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newStatementToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashStatementToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** A link's expiry: `days` whole days from `now`. */
export function statementLinkExpiry(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 86_400_000);
}

/**
 * What a reminder or the statement page calls "past due": the overdue bills
 * (Receivables' `overdue`), but never more than the balance. An unapplied
 * advance lowers the balance and not the bills' overdue, so ₹1,000 late
 * with a ₹600 advance reads "₹400 due, ₹400 past due", never ₹1,000.
 */
export function pastDueOf(overdue: string, balance: string): string {
  const o = dec(overdue);
  const b = dec(balance);
  const v = o.lt(b) ? o : b;
  return (v.lt(0) ? dec(0) : v).toFixed(2);
}
