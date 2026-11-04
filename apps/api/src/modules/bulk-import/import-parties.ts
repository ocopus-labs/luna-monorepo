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

const outcome = (
  r: ImportRecord,
  label: string,
  action: RowOutcome['action'],
  more: Partial<RowOutcome> = {},
): RowOutcome => ({ line: r.line, label, action, issues: [], ...more });

/** The side a Dr/Cr column names (`Dr`, `Dr.`, `debit`, `Cr`, `credit`). */
function sideWord(cell: string | null): 'dr' | 'cr' | null {
  const word = lower(cell).replace(/\.$/, '');
  if (word.startsWith('dr') || word === 'debit') return 'dr';
  if (word.startsWith('cr') || word === 'credit') return 'cr';
  return null;
}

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
  const side = r.sides.openingBalance ?? sideWord(text(r, 'balanceSide'));
  return side && side !== owedSide ? -amount : amount;
}

/** Contact cells that are given but wrong (the forms' own rules). */
const CONTACT_CHECKS: ReadonlyArray<{
  field: string;
  wrong: (v: string) => boolean;
  issue: RowIssue;
}> = [
  {
    field: 'email',
    wrong: (v) => !EMAIL.test(v),
    issue: { code: 'email_invalid', field: 'email' },
  },
  {
    field: 'gstin',
    wrong: (v) => !isValidGstin(v.toUpperCase()),
    issue: { code: 'gstin_invalid', field: 'gstin' },
  },
  {
    field: 'pincode',
    wrong: (v) => !PIN.test(v),
    issue: { code: 'pincode_invalid', field: 'pincode' },
  },
  {
    // The customer and supplier forms keep a city to 100 characters.
    field: 'city',
    wrong: (v) => v.length > CITY_MAX,
    issue: { code: 'too_long', field: 'city', params: { max: CITY_MAX } },
  },
];

function contactIssues(r: ImportRecord): RowIssue[] {
  return CONTACT_CHECKS.filter((c) => {
    const v = text(r, c.field);
    return v !== null && c.wrong(v);
  }).map((c) => c.issue);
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

type Optional = Exclude<
  keyof SupplierFields,
  'name' | 'openingBalance' | 'openingBalanceOn'
>;

/** How each optional supplier field is read off a row. */
const SUPPLIER_READS: ReadonlyArray<[Optional, (r: ImportRecord) => unknown]> =
  [
    ['code', (r) => codeKey(text(r, 'code'))],
    ['contactPerson', (r) => text(r, 'contactPerson')],
    ['phone', (r) => text(r, 'phone')],
    ['email', (r) => text(r, 'email')?.toLowerCase()],
    ['taxId', (r) => text(r, 'gstin')?.toUpperCase()],
    ['address', (r) => text(r, 'address')],
    ['city', (r) => text(r, 'city')],
    ['pincode', (r) => text(r, 'pincode')],
    ['creditDays', (r) => num(r, 'creditDays')],
  ];

const given = (v: unknown) => v !== null && v !== undefined && v !== '';

function supplierFields(r: ImportRecord, asOf: string): SupplierFields {
  const out: SupplierFields = { name: text(r, 'name').replace(/\s+/g, ' ') };
  for (const [key, read] of SUPPLIER_READS) {
    const v = read(r);
    if (given(v)) (out as unknown as Record<string, unknown>)[key] = v;
  }
  const balance = signedBalance(r, 'cr');
  if (balance !== null) {
    out.openingBalance = balance;
    out.openingBalanceOn = asOf;
  }
  return out;
}

const SUPPLIER_COMPARE: ReadonlyArray<
  keyof SupplierFields & keyof ExistingSupplier
> = [
  'code',
  'contactPerson',
  'email',
  'taxId',
  'address',
  'city',
  'pincode',
  'creditDays',
];

const digits = (s: string | null | undefined) =>
  (s ?? '').replace(/\D/g, '').slice(-10);

interface Diff {
  patch: Partial<SupplierFields>;
  changes: string[];
}

function plainChanges(want: SupplierFields, have: ExistingSupplier, d: Diff) {
  for (const k of SUPPLIER_COMPARE) {
    const v = want[k];
    if (v === undefined || String(v) === String(have[k] ?? '')) continue;
    (d.patch as Record<string, unknown>)[k] = v;
    d.changes.push(k === 'taxId' ? 'gstin' : k);
  }
}

function phoneChange(want: SupplierFields, have: ExistingSupplier, d: Diff) {
  if (want.phone === undefined || digits(want.phone) === digits(have.phone))
    return;
  d.patch.phone = want.phone;
  d.changes.push('phone');
}

/** The opening moves when its amount does, or a non-zero one's date does. */
function openingMoves(want: SupplierFields, have: ExistingSupplier): boolean {
  if (want.openingBalance === undefined) return false;
  if (Number(have.openingBalance) !== want.openingBalance) return true;
  return (
    want.openingBalance !== 0 && have.openingBalanceOn !== want.openingBalanceOn
  );
}

function openingChange(want: SupplierFields, have: ExistingSupplier, d: Diff) {
  if (!openingMoves(want, have)) return;
  d.patch.openingBalance = want.openingBalance;
  d.patch.openingBalanceOn = want.openingBalanceOn;
  d.changes.push('openingBalance');
}

/** What a row changes on an existing supplier (field keys of the file). */
function supplierChanges(want: SupplierFields, have: ExistingSupplier): Diff {
  const d: Diff = { patch: {}, changes: [] };
  plainChanges(want, have, d);
  phoneChange(want, have, d);
  openingChange(want, have, d);
  return d;
}

/** Whole-file checks: a supplier named twice. */
export function prepareSupplierRows(records: readonly ImportRecord[]): void {
  flagDuplicates(records, (r) => lower(text(r, 'name')), 'name');
  flagDuplicates(records, (r) => codeKey(text(r, 'code')), 'code');
}

class SupplierPlanner {
  readonly outcomes: RowOutcome[] = [];
  readonly steps: SupplierStep[] = [];
  private total = new Prisma.Decimal(0);
  private readonly byCode: Map<string, ExistingSupplier>;
  private readonly byName: Map<string, ExistingSupplier>;

  constructor(
    existing: readonly ExistingSupplier[],
    private readonly asOf: string,
  ) {
    this.byCode = new Map(
      existing.filter((s) => s.code).map((s) => [s.code, s]),
    );
    this.byName = new Map(existing.map((s) => [s.nameKey, s]));
  }

  get balance() {
    return this.total.toFixed(2);
  }

  private find(want: SupplierFields) {
    const byCode = want.code ? this.byCode.get(want.code) : undefined;
    return byCode ?? this.byName.get(lower(want.name));
  }

  plan(r: ImportRecord): void {
    const label = text(r, 'name') ?? '';
    const issues = [...r.issues, ...contactIssues(r)];
    if (issues.length) {
      this.outcomes.push(outcome(r, label, 'error', { issues }));
      return;
    }
    const want = supplierFields(r, this.asOf);
    const have = this.find(want);
    if (!have) {
      this.write({ line: r.line, fields: want }, want.openingBalance);
      this.outcomes.push(outcome(r, label, 'create'));
      return;
    }
    this.planUpdate(r, label, want, have);
  }

  private planUpdate(
    r: ImportRecord,
    label: string,
    want: SupplierFields,
    have: ExistingSupplier,
  ) {
    const { patch, changes } = supplierChanges(want, have);
    if (!changes.length) {
      this.outcomes.push(outcome(r, label, 'skip'));
      return;
    }
    if (changes.includes('openingBalance') && have.openingLocked) {
      const issues: RowIssue[] = [
        { code: 'opening_locked', field: 'openingBalance' },
      ];
      this.outcomes.push(outcome(r, label, 'error', { issues }));
      return;
    }
    this.write(
      { line: r.line, supplierId: have.id, fields: patch },
      patch.openingBalance,
    );
    this.outcomes.push(outcome(r, label, 'update', { changes }));
  }

  private write(step: SupplierStep, opening: number | undefined) {
    this.steps.push(step);
    this.total = this.total.add(opening ?? 0);
  }
}

/** Plan supplier rows against the outlet's suppliers (matched by code, then name). */
export function planSupplierRows(
  records: readonly ImportRecord[],
  existing: readonly ExistingSupplier[],
  asOf: string,
): SupplierPlan {
  const planner = new SupplierPlanner(existing, asOf);
  for (const r of records) planner.plan(r);
  return {
    outcomes: planner.outcomes,
    steps: planner.steps,
    balance: planner.balance,
  };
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

/** The optional contact fields a new customer takes from its row. */
const CUSTOMER_READS: ReadonlyArray<
  [
    keyof Omit<CustomerImportRow, 'line' | 'name' | 'phoneE164'>,
    (r: ImportRecord) => string | undefined,
  ]
> = [
  ['email', (r) => text(r, 'email')?.toLowerCase()],
  ['taxId', (r) => text(r, 'gstin')?.toUpperCase()],
  ['city', (r) => text(r, 'city') ?? undefined],
  ['pincode', (r) => text(r, 'pincode') ?? undefined],
];

function newCustomer(
  r: ImportRecord,
  label: string,
  e164: string,
): CustomerImportRow {
  const row: CustomerImportRow = {
    line: r.line,
    name: label.replace(/\s+/g, ' '),
    phoneE164: e164,
  };
  for (const [key, read] of CUSTOMER_READS) {
    const v = read(r);
    if (v) row[key] = v;
  }
  return row;
}

class CustomerPlanner {
  readonly outcomes: RowOutcome[] = [];
  readonly creates: CustomerImportRow[] = [];
  readonly balances: CustomerPlan['balances'] = [];
  private total = new Prisma.Decimal(0);

  constructor(private readonly lookups: CustomerLookups) {}

  get balance() {
    return this.total.toFixed(2);
  }

  /** The balance's own problem: an advance (Cr), or balances can't be taken. */
  private balanceIssue(amount: number | null): RowIssue | null {
    if (amount !== null && amount < 0) {
      return { code: 'balance_side', field: 'openingBalance' };
    }
    const blocked = amount ? this.lookups.balancesBlocked : null;
    return blocked ? { code: blocked, field: 'openingBalance' } : null;
  }

  private issuesOf(
    r: ImportRecord,
    e164: string | null,
    amount: number | null,
  ) {
    const issues = [...r.issues, ...contactIssues(r)];
    if (text(r, 'phone') && !e164) {
      issues.push({ code: 'phone_invalid', field: 'phone' });
    }
    const balance = this.balanceIssue(amount);
    if (balance) issues.push(balance);
    return issues;
  }

  /**
   * Whether the row moves the customer's draft opening: a new amount owed,
   * or 0 for a customer on the draft (a corrected file clears it).
   */
  private balanceMoves(id: string | undefined, amount: number | null): boolean {
    const onDraft = id ? this.lookups.draftOpenings.get(id) : undefined;
    if (amount === 0) return onDraft !== undefined;
    return amount !== null && amount > 0 && onDraft !== amount;
  }

  plan(r: ImportRecord): void {
    const label = text(r, 'name') ?? '';
    const e164 = customerPhoneOf(r);
    const amount = signedBalance(r, 'dr');
    const issues = this.issuesOf(r, e164, amount);
    if (issues.length || !e164) {
      this.outcomes.push(outcome(r, label, 'error', { issues }));
      return;
    }
    const id = this.lookups.existing.get(e164);
    const moves = this.balanceMoves(id, amount);
    if (moves) {
      this.balances.push({ line: r.line, phoneE164: e164, amount });
      this.total = this.total.add(amount);
    }
    if (!id) {
      this.creates.push(newCustomer(r, label, e164));
      this.outcomes.push(outcome(r, label, 'create'));
      return;
    }
    this.outcomes.push(
      moves
        ? outcome(r, label, 'update', { changes: ['openingBalance'] })
        : outcome(r, label, 'skip'),
    );
  }
}

/**
 * Plan customer rows. Phones are resolved to E.164 here and only travel on
 * as values for the encrypted writer; a row's label is the name alone.
 */
export function planCustomerRows(
  records: readonly ImportRecord[],
  lookups: CustomerLookups,
): CustomerPlan {
  const planner = new CustomerPlanner(lookups);
  for (const r of records) planner.plan(r);
  return {
    outcomes: planner.outcomes,
    creates: planner.creates,
    balances: planner.balances,
    balance: planner.balance,
  };
}
