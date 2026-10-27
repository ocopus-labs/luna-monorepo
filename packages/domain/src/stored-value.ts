/**
 * Store credit wallet and gift vouchers (RX-48, retail-erp-plan §6 lane T).
 *
 * Both are **stored value**: money a customer has paid (or been credited)
 * ahead of a supply that isn't known yet. Neither is a sale. GST (CBIC
 * Circular 243/37/2024-GST, 31 Dec 2024; CGST Act Schedule III entry 6;
 * ss.12(4)/13(4) omitted by the Finance Act 2025 from 1 Oct 2025): a voucher
 * is an actionable claim, so issuing or topping up carries no output tax; the
 * goods or services it pays for are taxed on their own invoice when it is
 * redeemed, and an unredeemed balance carries none. The books hold both as
 * liabilities until spent:
 *
 *   top-up / voucher sale   Dr Cash / UPI / Card      Cr Wallet or Voucher liability
 *   spent as a tender       Dr the liability          Cr Debtors (the invoice's receivable)
 *   voucher expired         Dr Voucher liability      Cr Unclaimed voucher income
 *
 * **Wallet** (`store_credit` tender): one balance per customer of the
 * business (the encrypted per-business `Customer`, referenced by id only).
 * Topped up in cash, card or UPI; credited by a return settled to the wallet;
 * spent at the till under the wallet's row lock (never negative); a refund of
 * a wallet payment goes back to the wallet. No expiry.
 *
 * **Gift voucher** (`gift_voucher` tender): a fixed value sold to anyone,
 * with an optional expiry. Its code is shown and printed **once** and stored
 * only as a salted SHA-256 hash (like a password; no hint is kept). A voucher
 * is redeemed partially; what is left stays on it until it expires (then it
 * is unclaimed income) or a manager voids it (the balance is paid back or
 * forfeited) or replaces it (a lost code: a new code carries the balance).
 *
 * Online only: balances are held by the server, so neither tender, a top-up
 * nor a voucher sale is ever captured offline.
 */

import { USER_ROLES } from './roles';

/** The tender that spends the customer's wallet balance. */
export const STORE_CREDIT_TENDER = 'store_credit' as const;
/** The tender that spends a gift voucher (names it by its code). */
export const GIFT_VOUCHER_TENDER = 'gift_voucher' as const;

/** True for a tender paid from stored value (wallet or voucher). */
export function isStoredValueTender(method: string | null | undefined): boolean {
  return method === STORE_CREDIT_TENDER || method === GIFT_VOUCHER_TENDER;
}

/** How a wallet is topped up or a voucher sold (money in). */
export const STORED_VALUE_FUNDING_METHODS = ['cash', 'card', 'upi'] as const;
export type StoredValueFundingMethod = (typeof STORED_VALUE_FUNDING_METHODS)[number];

/**
 * How a voided voucher's balance goes: paid back (`cash` out of the drawer,
 * `card`/`upi` back the way it came, outside the app) or `forfeit` (nothing
 * paid; the balance becomes unclaimed income, e.g. a voucher reported stolen
 * and replaced, or issued in error and never handed over).
 */
export const VOUCHER_VOID_SETTLEMENTS = ['cash', 'card', 'upi', 'forfeit'] as const;
export type VoucherVoidSettlement = (typeof VOUCHER_VOID_SETTLEMENTS)[number];

/** One line of a wallet statement. */
export const WALLET_ENTRY_KINDS = [
  // Money in at the counter (cash/card/UPI).
  'top_up',
  // Spent as a `store_credit` tender (negative).
  'spend',
  // A refund of a `store_credit` payment, back onto the wallet.
  'refund',
  // A return settled to the wallet (`store_credit` refund method).
  'return_credit',
  // An outstanding exchange slip moved into the wallet (backfill script).
  'slip_transfer',
  // Customer merge: the merged-away customer's balance moves here.
  'merge_in',
  'merge_out',
] as const;
export type WalletEntryKind = (typeof WALLET_ENTRY_KINDS)[number];

/** One line of a voucher's history. */
export const VOUCHER_ENTRY_KINDS = [
  'issue',
  'redeem',
  'refund',
  'void',
  'expire',
  // A lost code: the old voucher hands its balance to a new code.
  'replace_out',
  'replace_in',
] as const;
export type VoucherEntryKind = (typeof VOUCHER_ENTRY_KINDS)[number];

/** `gift_vouchers.status`. "Used up" is an active voucher with no balance. */
export const VOUCHER_STATUSES = ['active', 'voided', 'expired', 'replaced'] as const;
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number];

/** Most one top-up or one voucher may hold (₹2 lakh): a typo guard. */
export const STORED_VALUE_MAX_AMOUNT = 200_000;
/** Longest voucher validity (5 years from issue). */
export const VOUCHER_MAX_VALIDITY_DAYS = 5 * 366;

/** `GV-0001`. */
export function formatVoucherNumber(n: number): string {
  return `GV-${String(n).padStart(4, '0')}`;
}

// ── Voucher codes ─────────────────────────────────────────────────────

/**
 * Crockford base32 (no I, L, O, U: nothing to misread). A code is 14 random
 * symbols (70 bits) plus one check symbol, printed `XXXXX-XXXXX-XXXXX`.
 */
export const VOUCHER_CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const VOUCHER_CODE_DATA_LENGTH = 14;
export const VOUCHER_CODE_LENGTH = VOUCHER_CODE_DATA_LENGTH + 1;

/**
 * The check symbol: Σ value·(2·position+1) mod 32, as an alphabet symbol.
 * Every weight is odd, so invertible mod 32: any single wrong symbol
 * changes it. Neighbours' weights differ by 2, so a swap of two neighbours
 * changes it too unless the two symbols are exactly 16 apart.
 */
export function voucherCheckSymbol(data: string): string {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const v = VOUCHER_CODE_ALPHABET.indexOf(data[i]);
    if (v < 0) return '';
    sum += v * (2 * i + 1);
  }
  return VOUCHER_CODE_ALPHABET[sum % 32];
}

/**
 * What was typed or scanned, as the canonical 15 symbols: upper case, spaces
 * and dashes dropped, O read as 0 and I/L as 1. Null when it isn't a code
 * shape or its check symbol is wrong (a typo, caught before any lookup).
 */
export function normalizeVoucherCode(input: string | null | undefined): string | null {
  if (typeof input !== 'string') return null;
  const s = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (s.length !== VOUCHER_CODE_LENGTH) return null;
  for (const c of s) if (!VOUCHER_CODE_ALPHABET.includes(c)) return null;
  const data = s.slice(0, VOUCHER_CODE_DATA_LENGTH);
  return voucherCheckSymbol(data) === s[VOUCHER_CODE_DATA_LENGTH] ? s : null;
}

/** `ABCDE-FGHJK-MNPQ7` from the canonical 15 symbols. */
export function formatVoucherCode(code: string): string {
  return `${code.slice(0, 5)}-${code.slice(5, 10)}-${code.slice(10, 15)}`;
}

/**
 * A new code from 14 random bytes (the caller's CSPRNG: Node `randomBytes`
 * on the server). Each byte is reduced mod 32 (256 is a multiple of 32, so
 * there is no bias).
 */
export function voucherCodeFromBytes(bytes: ArrayLike<number>): string {
  if (bytes.length < VOUCHER_CODE_DATA_LENGTH) {
    throw new Error('A voucher code needs 14 random bytes');
  }
  let data = '';
  for (let i = 0; i < VOUCHER_CODE_DATA_LENGTH; i++) {
    data += VOUCHER_CODE_ALPHABET[bytes[i] & 31];
  }
  return data + voucherCheckSymbol(data);
}

// ── Roles ─────────────────────────────────────────────────────────────

const STORED_VALUE_MANAGERS: readonly string[] = [
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
];

/** Void or replace a voucher: MANAGER and above. */
export function canManageVouchers(role: string | null | undefined): boolean {
  return !!role && STORED_VALUE_MANAGERS.includes(role);
}

/**
 * Lists, statements and the liability total (money totals): MANAGER and
 * above and ACCOUNTANT. STAFF see one customer's wallet balance or one
 * voucher's balance at the till (what they are about to spend), never totals.
 */
export function canSeeStoredValueTotals(role: string | null | undefined): boolean {
  return canManageVouchers(role) || role === USER_ROLES.ACCOUNTANT;
}
