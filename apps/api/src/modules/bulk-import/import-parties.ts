import { Prisma } from '@prisma/client';
import { isValidGstin, supplierCodeKey } from '@ocopus/domain';
import { resolveCustomerPhone } from 'src/lib/crypto';
import {
  flagDuplicates,
  num,
  text,
  type ImportRecord,
  type RowIssue,
} from './import-records';
import type { RowOutcome } from './import-items';

/**
 * RX-16: suppliers (with their opening payable) and customers (with their
 * opening receivable). Pure planning over what the service read; the
 * writes go through `SupplierService` and `CustomerService` (the encrypted
 * customer path), and customer balances into the RX-45 opening balances
 * draft, never anywhere else.
 */

const PIN = /^[1-9][0-9]{5}$/;
const CITY_MAX = 100;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const lower = (s: string | null | undefined) =>
  (s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * The signed opening: `Dr`/`Cr` from the amount cell or the Dr/Cr column.
 * `owedSide` is the side on which the balance is owed in the business's
 * favour (customers `dr`) or by it (suppliers `cr`); the other side flips
 * the sign.
 */
export function signedBalance(
  r: ImportRecord,
  owedSide: 'dr' | 'cr',
): number | null {
  const amount = num(r, 'openingBalance');
  if (amount === null) return null;
  const sideText = lower(text(r, 'balanceSide')).replace(/\.$/, '');
  const side =
    r.sides.openingBalance ??
    (sideText.startsWith('dr') || sideText === 'debit'
      ? 'dr'
      : sideText.startsWith('cr') || sideText === 'credit'
        ? 'cr'
        : null);
  return side && side !== owedSide ? -amount : amount;
}

function contactIssues(r: ImportRecord): RowIssue[] {
  const issues: RowIssue[] = [];
  const email = text(r, 'email');
  if (email && !EMAIL.test(email)) {
    issues.push({ code: 'email_invalid', field: 'email' });
  }
  const gstin = text(r, 'gstin')?.toUpperCase();
  if (gstin && !isValidGstin(gstin)) {
    issues.push({ code: 'gstin_invalid', field: 'gstin' });
  }
  const pin = text(r, 'pincode');
  if (pin && !PIN.test(pin)) {
    issues.push({ code: 'pincode_invalid', field: 'pincode' });
  }
  // The customer and supplier forms keep a city to 100 characters.
  const city = text(r, 'city');
  if (city && city.length > CITY_MAX) {
    issues.push({ code: 'too_long', field: 'city', params: { max: CITY_MAX } });
  }
  return issues;
}

// ── Suppliers ──────────────────────────────────────────────────────────

export interface ExistingSupplier {
  id: string;
  name: string;
  nameKey: string;
  code: string | null;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  taxId: string | null;
  address: string | null;
  city: string | null;
  pincode: string | null;
  creditDays: number | null;
  openingBalance: string;
  openingBalanceOn: string | null;
  /** RX-07: a bill, debit note or payment locks the opening. */
  openingLocked: boolean;
}

/** The supplier body a row asks for (only the fields the file gives). */
export interface SupplierFields {
  name: string;
  code?: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  taxId?: string;
  address?: string;
  city?: string;
  pincode?: string;
  creditDays?: number;
  openingBalance?: number;
  openingBalanceOn?: string;
}

export interface SupplierStep {
  line: number;
  /** Absent: create. */
  supplierId?: string;
  /** Create: every field; update: only those that change. */
  fields: SupplierFields | Partial<SupplierFields>;
}

export interface SupplierPlan {
  outcomes: RowOutcome[];
  steps: SupplierStep[];
  /** Σ signed opening payables the plan writes (new or changed rows), 2 dp. */
  balance: string;
}

const codeKey = supplierCodeKey;

function supplierFields(r: ImportRecord, asOf: string): SupplierFields {
  const out: SupplierFields = { name: text(r, 'name').replace(/\s+/g, ' ') };
  const put = <K extends keyof SupplierFields>(
    k: K,
    v: SupplierFields[K] | null,
  ) => {
    if (v !== null && v !== undefined && v !== '') out[k] = v;
  };
  put('code', codeKey(text(r, 'code')) ?? undefined);
  put('contactPerson', text(r, 'contactPerson'));
  put('phone', text(r, 'phone'));
  put('email', text(r, 'email')?.toLowerCase() ?? null);
  put('taxId', text(r, 'gstin')?.toUpperCase() ?? null);
  put('address', text(r, 'address'));
  put('city', text(r, 'city'));
  put('pincode', text(r, 'pincode'));
  put('creditDays', num(r, 'creditDays'));
  const balance = signedBalance(r, 'cr');
  if (balance !== null) {
    out.openingBalance = balance;
    out.openingBalanceOn = asOf;
  }
  return out;
}

const SUPPLIER_COMPARE: Array<[keyof SupplierFields, keyof ExistingSupplier]> =
  [
    ['code', 'code'],
    ['contactPerson', 'contactPerson'],
    ['email', 'email'],
    ['taxId', 'taxId'],
    ['address', 'address'],
    ['city', 'city'],
    ['pincode', 'pincode'],
    ['creditDays', 'creditDays'],
  ];

const digits = (s: string | null | undefined) =>
  (s ?? '').replace(/\D/g, '').slice(-10);

/** What a row changes on an existing supplier (field keys of the file). */
function supplierChanges(
  want: SupplierFields,
  have: ExistingSupplier,
): { patch: Partial<SupplierFields>; changes: string[] } {
  const patch: Partial<SupplierFields> = {};
  const changes: string[] = [];
  for (const [k, h] of SUPPLIER_COMPARE) {
    const v = want[k];
    if (v === undefined) continue;
    if (String(v) === String(have[h] ?? '')) continue;
    (patch as Record<string, unknown>)[k] = v;
    changes.push(k === 'taxId' ? 'gstin' : k);
  }
  if (want.phone !== undefined && digits(want.phone) !== digits(have.phone)) {
    patch.phone = want.phone;
    changes.push('phone');
  }
  if (
    want.openingBalance !== undefined &&
    (Number(have.openingBalance) !== want.openingBalance ||
      (want.openingBalance !== 0 &&
        have.openingBalanceOn !== want.openingBalanceOn))
  ) {
    patch.openingBalance = want.openingBalance;
    patch.openingBalanceOn = want.openingBalanceOn;
    changes.push('openingBalance');
  }
  return { patch, changes };
}

/** Whole-file checks: a supplier named twice. */
export function prepareSupplierRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => lower(text(r, 'name')), 'name');
  flagDuplicates(records, (r) => codeKey(text(r, 'code')), 'code');
}

/** Plan supplier rows against the outlet's suppliers (matched by code, then name). */
export function planSupplierRows(
  records: readonly ImportRecord[],
  existing: readonly ExistingSupplier[],
  asOf: string,
): SupplierPlan {
  const byCode = new Map(
    existing.filter((s) => s.code).map((s) => [s.code, s]),
  );
  const byName = new Map(existing.map((s) => [s.nameKey, s]));
  const outcomes: RowOutcome[] = [];
  const steps: SupplierStep[] = [];
  let balance = new Prisma.Decimal(0);
  for (const r of records) {
    const label = text(r, 'name') ?? '';
    const issues = [...r.issues, ...contactIssues(r)];
    if (issues.length) {
      outcomes.push({ line: r.line, label, action: 'error', issues });
      continue;
    }
    const want = supplierFields(r, asOf);
    const have =
      (want.code ? byCode.get(want.code) : undefined) ??
      byName.get(lower(want.name));
    if (!have) {
      steps.push({ line: r.line, fields: want });
      balance = balance.add(want.openingBalance ?? 0);
      outcomes.push({ line: r.line, label, action: 'create', issues: [] });
      continue;
    }
    const { patch, changes } = supplierChanges(want, have);
    if (!changes.length) {
      outcomes.push({ line: r.line, label, action: 'skip', issues: [] });
      continue;
    }
    if (changes.includes('openingBalance') && have.openingLocked) {
      outcomes.push({
        line: r.line,
        label,
        action: 'error',
        issues: [{ code: 'opening_locked', field: 'openingBalance' }],
      });
      continue;
    }
    steps.push({ line: r.line, supplierId: have.id, fields: patch });
    if (patch.openingBalance !== undefined) {
      balance = balance.add(patch.openingBalance);
    }
    outcomes.push({
      line: r.line,
      label,
      action: 'update',
      changes,
      issues: [],
    });
  }
  return { outcomes, steps, balance: balance.toFixed(2) };
}

// ── Customers ──────────────────────────────────────────────────────────

/** A customer row as the encrypted path takes it (never logged). */
export interface CustomerImportRow {
  line: number;
  name: string;
  phoneE164: string;
  email?: string;
  taxId?: string;
  city?: string;
  pincode?: string;
}

export interface CustomerPlan {
  outcomes: RowOutcome[];
  /** New customers to create. */
  creates: CustomerImportRow[];
  /** Opening receivables by line (the customer is new or found by phone). */
  /** Amount 0 = take the customer off the draft (a cleared balance). */
  balances: Array<{ line: number; phoneE164: string; amount: number }>;
  /** Σ opening receivables the plan writes, 2 dp. */
  balance: string;
}

export interface CustomerLookups {
  /** E.164 → customer id, for the phones of the batch that exist. */
  existing: ReadonlyMap<string, string>;
  /** Customer ids with an opening already in the draft (amount). */
  draftOpenings: ReadonlyMap<string, number>;
  /** Why balances can't be taken, if so (books off, opening posted). */
  balancesBlocked: 'books_off' | 'opening_posted' | null;
}

/** The row's phone as E.164, or null (not a valid number, or none). */
export function customerPhoneOf(r: ImportRecord): string | null {
  return resolveCustomerPhone(text(r, 'phone'))?.e164 ?? null;
}

/** Whole-file checks: one phone on two rows. */
export function prepareCustomerRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, customerPhoneOf, 'phone');
}

/**
 * Plan customer rows. Phones are resolved to E.164 here and only travel on
 * as values for the encrypted writer; a row's label is the name alone.
 */
export function planCustomerRows(
  records: readonly ImportRecord[],
  lookups: CustomerLookups,
): CustomerPlan {
  const e164Of = new Map<ImportRecord, string | null>();
  for (const r of records) e164Of.set(r, customerPhoneOf(r));
  const outcomes: RowOutcome[] = [];
  const creates: CustomerImportRow[] = [];
  const balances: CustomerPlan['balances'] = [];
  let balance = new Prisma.Decimal(0);
  for (const r of records) {
    const label = text(r, 'name') ?? '';
    const issues = [...r.issues, ...contactIssues(r)];
    const e164 = e164Of.get(r);
    if (text(r, 'phone') && !e164) {
      issues.push({ code: 'phone_invalid', field: 'phone' });
    }
    const amount = signedBalance(r, 'dr');
    if (amount !== null && amount < 0) {
      issues.push({ code: 'balance_side', field: 'openingBalance' });
    } else if (amount && lookups.balancesBlocked) {
      issues.push({ code: lookups.balancesBlocked, field: 'openingBalance' });
    }
    if (issues.length || !e164) {
      outcomes.push({ line: r.line, label, action: 'error', issues });
      continue;
    }
    const id = lookups.existing.get(e164);
    const onDraft = id ? lookups.draftOpenings.get(id) : undefined;
    const owes = amount !== null && amount > 0;
    // A balance of 0 for a customer on the draft clears it (a corrected file).
    const clears = amount === 0 && onDraft !== undefined;
    const balanceChanges = (owes && onDraft !== amount) || clears;
    if (balanceChanges) {
      balances.push({ line: r.line, phoneE164: e164, amount });
      balance = balance.add(amount);
    }
    if (!id) {
      const row: CustomerImportRow = {
        line: r.line,
        name: label.replace(/\s+/g, ' '),
        phoneE164: e164,
      };
      const email = text(r, 'email')?.toLowerCase();
      const taxId = text(r, 'gstin')?.toUpperCase();
      if (email) row.email = email;
      if (taxId) row.taxId = taxId;
      if (text(r, 'city')) row.city = text(r, 'city')!;
      if (text(r, 'pincode')) row.pincode = text(r, 'pincode')!;
      creates.push(row);
      outcomes.push({ line: r.line, label, action: 'create', issues: [] });
    } else if (balanceChanges) {
      outcomes.push({
        line: r.line,
        label,
        action: 'update',
        changes: ['openingBalance'],
        issues: [],
      });
    } else {
      outcomes.push({ line: r.line, label, action: 'skip', issues: [] });
    }
  }
  return { outcomes, creates, balances, balance: balance.toFixed(2) };
}
