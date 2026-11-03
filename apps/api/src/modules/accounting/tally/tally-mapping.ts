import { Prisma } from '@prisma/client';
import { findIndianState } from '@ocopus/domain';

/**
 * RX-32 (retail-erp-plan §3 decision 4, §6 Lane E row 32): the journal as
 * Tally sees it. Pure: the loader reads one business's journal for a period
 * and the few document fields Tally needs (numbers, GSTINs, place of
 * supply); this turns them into ledger masters and vouchers; `tally-xml.ts`
 * writes the file.
 *
 * Mapping rules (documented in the PR):
 *
 *  - **One voucher per journal entry**, `REMOTEID` = the entry id, so a
 *    re-import of the same period alters the vouchers Tally already has
 *    instead of adding copies (Tally matches a known REMOTEID/GUID).
 *  - **Corrections.** The projector never edits a posting: a changed
 *    document gets a reversal and a fresh posting. A reversal on the same
 *    day as its posting (the period was open) is shown the Tally way: the
 *    original voucher is exported **cancelled** (same REMOTEID, so an earlier
 *    import of it is cancelled in place) and the reversal itself is not
 *    exported. A reversal on another day (the posting's month was closed in
 *    Luna, so the correction moved to the first open day) is exported as a
 *    Journal voucher on its own date and the original stays as imported.
 *  - **Voucher type from the lines**: a credit to a sales head = Sales; a
 *    debit to a sales-returns head = Credit Note; a purchase bill =
 *    Purchase (its stock revaluation booked on a later day, Stock in hand
 *    against Stock revaluation pending, is a Journal numbered
 *    `REVAL-<bill>`); a debit note = Debit Note; otherwise money in = Receipt,
 *    money out = Payment, both = Contra, neither = Journal. Stock moves
 *    (COGS, GRN, transfers, counts) are Journal vouchers: the export is
 *    accounts-only (no Tally stock items), so a Stock Journal would carry
 *    nothing.
 *  - **Parties (PII).** Debtors lines become the customer's own ledger only
 *    for a B2B buyer (valid GSTIN): legal name + GSTIN + state, nothing
 *    else; and (RX-31) for an unregistered customer who buys on account:
 *    name only, always "Name (C1A2B3C4)" (the id's first 8), so the ledger
 *    name never depends on who else is in the period and stays the same in
 *    every export. Every other sale goes to one "Walk-in customers" ledger.
 *    Never a phone, email or address. Suppliers: name + GSTIN + state.
 */

export type Dec = Prisma.Decimal;
const ZERO = () => new Prisma.Decimal(0);

export const WALK_IN_LEDGER = 'Walk-in customers';
export const UNASSIGNED_CREDITORS_LEDGER = 'Sundry creditors (unassigned)';

export type TallyVoucherType =
  | 'Sales'
  | 'Purchase'
  | 'Receipt'
  | 'Payment'
  | 'Contra'
  | 'Journal'
  | 'Credit Note'
  | 'Debit Note';

export interface JournalLineIn {
  accountCode: string;
  accountName: string;
  /** Luna's group code (`chart-of-accounts.ts`). */
  accountGroup: string;
  accountType: string;
  debit: Dec;
  credit: Dec;
  partyType: string | null;
  partyId: string | null;
}

export interface JournalEntryIn {
  id: string;
  /** Books date, `YYYY-MM-DD`. */
  entryDate: string;
  /** `posting` | `reversal`. */
  kind: string;
  sourceType: string;
  sourceId: string;
  narration: string;
  reversesEntryId: string | null;
  lines: JournalLineIn[];
}

export interface PartyIn {
  kind: 'customer' | 'supplier';
  id: string;
  name: string;
  /** Valid, upper-cased GSTIN or null. */
  gstin: string | null;
  /** Two-digit GST state code, or null. */
  stateCode: string | null;
  /**
   * RX-31: an unregistered customer who has bought on account (or paid a
   * receipt): their own party ledger instead of "Walk-in customers".
   */
  onAccount?: boolean;
}

/** What a document adds to its voucher (all optional). */
export interface DocRef {
  /** The voucher number (invoice, receipt, note, bill number). */
  number?: string | null;
  /** The bill a party line settles or reverses (`Agst Ref`). */
  againstRef?: string | null;
  /** The counterparty's GSTIN when the document names one (purchase, transfer). */
  partyGstin?: string | null;
  /** Place of supply as a GST state code (`27`). */
  placeOfSupply?: string | null;
}

export interface CompanyIn {
  gstin: string | null;
  stateCode: string | null;
  /** HSN/SAC every sale is filed under (food service: 996331), else null. */
  defaultHsn: string | null;
}

export interface TallyGstLedger {
  /** `Central Tax` | `State Tax` | `Integrated Tax` | `Cess` (duty ledgers). */
  dutyHead?: string;
  /** Duty ledger rate. */
  rate?: string;
  /** A sales/purchase head's slab rate and taxability. */
  slabRate?: string;
  taxability?: 'Taxable' | 'Nil Rated';
  typeOfSupply?: 'Goods' | 'Services';
  hsn?: string | null;
}

export interface TallyLedger {
  name: string;
  parent: string;
  billWise: boolean;
  /** Party ledgers: registration type, GSTIN, state name. */
  party?: {
    registrationType: 'Regular' | 'Unregistered' | 'Consumer';
    gstin: string | null;
    stateName: string | null;
  };
  /** Duties & Taxes GST heads and the sales/purchase slab heads. */
  gst?: TallyGstLedger;
  /** `GST` for duty ledgers, `Others` for an aggregate tax head. */
  taxType?: 'GST' | 'Others';
}

export interface TallyBillAllocation {
  type: 'New Ref' | 'Agst Ref' | 'On Account';
  name: string | null;
}

export interface TallyEntry {
  ledger: string;
  /** Positive = debit, negative = credit (journal sign). */
  amount: Dec;
  isParty: boolean;
  bill?: TallyBillAllocation;
  /** Slab rate on a sales/purchase head in a GST voucher (RATEDETAILS). */
  gstRate?: string;
  /** IGST (inter-state) or CGST + SGST (intra) on that line. */
  interState?: boolean;
  hsn?: string | null;
  /** The Luna account the line came from (for the round-trip check). */
  accountCode: string;
}

export interface TallyVoucher {
  remoteId: string;
  type: TallyVoucherType;
  date: string;
  number: string;
  narration: string;
  cancelled: boolean;
  partyLedger: string | null;
  gst: {
    registrationType: 'Regular' | 'Unregistered' | 'Consumer';
    partyGstin: string | null;
    partyStateName: string | null;
    placeOfSupply: string | null;
  } | null;
  entries: TallyEntry[];
}

export interface TallyBook {
  company: { gstin: string | null; stateName: string | null };
  ledgers: TallyLedger[];
  vouchers: TallyVoucher[];
}

// ── Groups ──────────────────────────────────────────────────────────────

/** Clearing heads Tally should treat as bank (so receipts are Receipt vouchers). */
const BANK_LIKE = new Set([
  'card_clearing',
  'upi_clearing',
  'wallet_clearing',
  'gateway_clearing',
]);

const GROUPS: Record<string, string> = {
  cash: 'Cash-in-Hand',
  bank: 'Bank Accounts',
  current_assets: 'Current Assets',
  sundry_debtors: 'Sundry Debtors',
  sundry_creditors: 'Sundry Creditors',
  stock_in_hand: 'Stock-in-Hand',
  duties_taxes: 'Duties & Taxes',
  current_liabilities: 'Current Liabilities',
  sales: 'Sales Accounts',
  direct_incomes: 'Direct Incomes',
  indirect_incomes: 'Indirect Incomes',
  direct_expenses: 'Direct Expenses',
  indirect_expenses: 'Indirect Expenses',
  purchase: 'Purchase Accounts',
  capital: 'Capital Account',
  // RX-45: retained earnings (profit brought forward).
  reserves_surplus: 'Reserves & Surplus',
  suspense: 'Suspense A/c',
  branch_divisions: 'Branch / Divisions',
};

const BY_TYPE: Record<string, string> = {
  asset: 'Current Assets',
  liability: 'Current Liabilities',
  equity: 'Capital Account',
  income: 'Indirect Incomes',
  expense: 'Indirect Expenses',
};

/** The Tally primary group a Luna head belongs under. */
export function tallyGroup(a: {
  accountCode: string;
  accountGroup: string;
  accountType: string;
}): string {
  if (BANK_LIKE.has(a.accountCode)) return 'Bank Accounts';
  if (a.accountCode === 'aggregator_receivable') return 'Sundry Debtors';
  return GROUPS[a.accountGroup] ?? BY_TYPE[a.accountType] ?? 'Suspense A/c';
}

const MONEY_GROUPS = new Set(['Cash-in-Hand', 'Bank Accounts']);

// ── GST on ledger masters ───────────────────────────────────────────────

const DUTY_HEADS: Record<string, string> = {
  cgst: 'Central Tax',
  sgst: 'State Tax',
  utgst: 'State Tax',
  igst: 'Integrated Tax',
  cess: 'Cess',
};

const TAX_CODE = /^tax\.(output|input)\.([a-z0-9_]+?)(?:\.(\d+(?:\.\d+)?))?$/;
const SLAB_CODE = /^(?:sales|sales_returns)\.gst\.(\d+(?:\.\d+)?)$/;

function gstOfAccount(
  code: string,
  company: CompanyIn,
): Pick<TallyLedger, 'gst' | 'taxType'> {
  if (!company.gstin) return {};
  if (code === 'tax.input') return { taxType: 'Others' };
  const t = TAX_CODE.exec(code);
  if (t) {
    const head = DUTY_HEADS[t[2]];
    if (!head) return { taxType: 'Others' };
    return { taxType: 'GST', gst: { dutyHead: head, rate: t[3] } };
  }
  const s = SLAB_CODE.exec(code);
  if (s) {
    return {
      gst: {
        slabRate: s[1],
        taxability: Number(s[1]) > 0 ? 'Taxable' : 'Nil Rated',
        typeOfSupply: isServiceCode(company.defaultHsn) ? 'Services' : 'Goods',
        hsn: company.defaultHsn,
      },
    };
  }
  return {};
}

/** SAC codes start with 99 (services); HSN codes are goods. */
const isServiceCode = (hsn: string | null) => !!hsn && hsn.startsWith('99');

export const stateName = (code: string | null | undefined): string | null =>
  code ? (findIndianState(code)?.name ?? null) : null;

// ── Vouchers ────────────────────────────────────────────────────────────

const isSalesHead = (code: string) =>
  code === 'sales' || code.startsWith('sales.');
const isSalesReturnsHead = (code: string) =>
  code === 'sales_returns' || code.startsWith('sales_returns.');

/** The heads of a bill's later-day stock revaluation (purchase-projection). */
const BILL_REVALUATION_HEADS: ReadonlySet<string> = new Set([
  'inventory',
  'stock_revaluation_pending',
]);

/** A purchase bill's later-day stock revaluation: only those two heads. */
const isBillRevaluation = (
  sourceType: string,
  lines: readonly JournalLineIn[],
) =>
  sourceType === 'purchase_bill' &&
  lines.every((l) => BILL_REVALUATION_HEADS.has(l.accountCode));

/** Documents whose voucher type is fixed by what they are. */
const FIXED_VOUCHER_TYPES: Readonly<Record<string, TallyVoucherType>> = {
  purchase_bill: 'Purchase',
  debit_note: 'Debit Note',
  // RX-45: the opening balances are one journal, never a receipt.
  opening_balance: 'Journal',
};

/** The voucher type a posting reads as in Tally (see the header). */
export function voucherTypeOf(
  sourceType: string,
  lines: readonly JournalLineIn[],
): TallyVoucherType {
  // A bill's revaluation booked on a later day (no supplier) is a journal.
  if (isBillRevaluation(sourceType, lines)) return 'Journal';
  const fixed = FIXED_VOUCHER_TYPES[sourceType];
  if (fixed) return fixed;
  if (lines.some((l) => isSalesReturnsHead(l.accountCode) && l.debit.gt(0)))
    return 'Credit Note';
  if (lines.some((l) => isSalesHead(l.accountCode) && l.credit.gt(0)))
    return 'Sales';
  const money = lines.filter((l) => MONEY_GROUPS.has(tallyGroup(l)));
  const moneyIn = money.some((l) => l.debit.gt(0));
  const moneyOut = money.some((l) => l.credit.gt(0));
  if (moneyIn && moneyOut) {
    // Money on both sides with nothing else is a contra; with other heads
    // (a payment with a tip, a refund through a clearing head) it is a journal.
    return money.length === lines.length ? 'Contra' : 'Journal';
  }
  if (moneyIn) return 'Receipt';
  if (moneyOut) return 'Payment';
  return 'Journal';
}

const GST_VOUCHERS: ReadonlySet<TallyVoucherType> = new Set([
  'Sales',
  'Purchase',
  'Credit Note',
  'Debit Note',
]);

/** Short, stable voucher number for documents without their own. */
const PREFIX: Record<string, string> = {
  sales_invoice: 'COGS',
  expense: 'EXP',
  goods_receipt: 'GRN',
  stock_adjustment: 'STK',
  stock_movement: 'STK',
  supplier_opening: 'OPN',
  opening_balance: 'OPN',
  transfer_challan: 'TRF',
  transfer_invoice: 'TRF',
  // RX-48: a store credit top-up (or slip moved in) and a gift voucher.
  wallet_entry: 'SC',
  gift_voucher: 'GV',
};
const shortId = (id: string) => id.replace(/-/g, '').slice(0, 8).toUpperCase();

export interface MappingInput {
  company: CompanyIn;
  /** Every entry dated in the period (postings and reversals), any order. */
  entries: readonly JournalEntryIn[];
  /** For each posting id in the period: the date of its reversal, if any. */
  reversalDates: ReadonlyMap<string, string>;
  parties: ReadonlyMap<string, PartyIn>;
  /** `sourceType:sourceId` → document fields. */
  docs: ReadonlyMap<string, DocRef>;
  /**
   * The business's whole chart of accounts (code, name). Every head keeps
   * its name whether or not it moved in the period, so a party can never
   * take a head's name in one file and lose it in the next.
   */
  chart?: readonly { code: string; name: string }[];
}

export const docKey = (sourceType: string, sourceId: string) =>
  `${sourceType}:${sourceId}`;

const partyKey = (kind: string, id: string) => `${kind}:${id}`;

/**
 * Build the masters and vouchers. Throws on an unbalanced voucher (the
 * journal is balanced by a database constraint, so that is a bug).
 */
export function buildTallyBook(input: MappingInput): TallyBook {
  const { company } = input;
  const ledgers = new Map<string, TallyLedger>();
  const ledgerOwner = new Map<string, string>();

  /** Register a ledger name for an owner; a clash with another owner gets a suffix. */
  // Tally compares ledger names without case.
  const claim = (name: string, owner: string, suffix: string): string => {
    const prev = ledgerOwner.get(name.toLowerCase());
    if (prev === undefined || prev === owner) {
      ledgerOwner.set(name.toLowerCase(), owner);
      return name;
    }
    const alt = `${name} (${suffix})`;
    ledgerOwner.set(alt.toLowerCase(), owner);
    return alt;
  };

  // Account heads claim their names first (stable across exports); parties
  // that clash with a head or each other carry their GSTIN.
  const accountNames = new Map<string, string>();
  const allLines = input.entries.flatMap((e) => e.lines);
  const lineOfCode = new Map(allLines.map((l) => [l.accountCode, l]));
  const headNames = new Map<string, string>(
    (input.chart ?? []).map((a) => [a.code, a.name]),
  );
  for (const l of allLines)
    if (!headNames.has(l.accountCode))
      headNames.set(l.accountCode, l.accountName);
  for (const code of [...headNames.keys()].sort()) {
    if (code === 'debtors' || code === 'creditors') continue;
    const name = claim(
      cleanName(headNames.get(code)) || code,
      `acct:${code}`,
      code,
    );
    accountNames.set(code, name);
    const l = lineOfCode.get(code);
    if (!l) continue; // reserved: no movement in this period
    ledgers.set(name, {
      name,
      parent: tallyGroup(l),
      billWise: false,
      ...gstOfAccount(code, company),
    });
  }

  const partyNames = new Map<string, string>();
  const partyLedger = (kind: string, id: string | null): string => {
    if (kind === 'customer') {
      const p = id ? input.parties.get(partyKey('customer', id)) : undefined;
      if (!p?.gstin && !p?.onAccount) return walkIn();
      return partyName(p);
    }
    const p = id ? input.parties.get(partyKey('supplier', id)) : undefined;
    if (!p) return unassignedCreditors();
    return partyName(p);
  };
  const walkIn = () => {
    const name = claim(WALK_IN_LEDGER, 'walk_in', 'party');
    if (!ledgers.has(name)) {
      ledgers.set(name, {
        name,
        parent: 'Sundry Debtors',
        billWise: false,
        party: {
          registrationType: 'Consumer',
          gstin: null,
          stateName: stateName(company.stateCode),
        },
      });
    }
    return name;
  };
  const unassignedCreditors = () => {
    const name = claim(UNASSIGNED_CREDITORS_LEDGER, 'creditors', 'party');
    if (!ledgers.has(name))
      ledgers.set(name, { name, parent: 'Sundry Creditors', billWise: false });
    return name;
  };
  const partyName = (p: PartyIn): string => {
    const k = partyKey(p.kind, p.id);
    const known = partyNames.get(k);
    if (known) return known;
    const base =
      cleanName(p.name) || (p.kind === 'customer' ? 'Customer' : 'Supplier');
    // A registered buyer is always "Name (GSTIN)": buyer names repeat across
    // branches and businesses, the GSTIN doesn't, so the name never depends
    // on who else is in the period. Suppliers' names are unique per business.
    // RX-31: an unregistered on-account customer is always "Name (id8)":
    // stable across periods whoever else bought in them.
    const name =
      p.kind === 'customer' && p.gstin
        ? claim(`${base} (${p.gstin})`, k, shortId(p.id))
        : p.kind === 'customer'
          ? claim(`${base} (${shortId(p.id)})`, k, p.id)
          : claim(base, k, p.gstin ?? shortId(p.id));
    partyNames.set(k, name);
    ledgers.set(name, {
      name,
      parent: p.kind === 'customer' ? 'Sundry Debtors' : 'Sundry Creditors',
      billWise: true,
      party: {
        registrationType: p.gstin ? 'Regular' : 'Unregistered',
        gstin: p.gstin,
        stateName: stateName(p.stateCode ?? p.gstin?.slice(0, 2)),
      },
    });
    return name;
  };
  // Parties in a stable order (by id) so a clash suffix doesn't move between runs.
  const partyLines = allLines
    .filter((l) => l.accountCode === 'debtors' || l.accountCode === 'creditors')
    .map((l) => ({
      kind: l.accountCode === 'debtors' ? 'customer' : 'supplier',
      id: l.partyId,
    }))
    .sort((a, b) =>
      `${a.kind}${a.id ?? ''}`.localeCompare(`${b.kind}${b.id ?? ''}`),
    );
  for (const p of partyLines) partyLedger(p.kind, p.id);

  const ledgerOf = (l: JournalLineIn): string => {
    if (l.accountCode === 'debtors') return partyLedger('customer', l.partyId);
    if (l.accountCode === 'creditors')
      return partyLedger('supplier', l.partyId);
    return accountNames.get(l.accountCode);
  };

  const vouchers: TallyVoucher[] = [];
  const byId = new Map(input.entries.map((x) => [x.id, x]));
  const ordered = [...input.entries].sort(
    (a, b) =>
      a.entryDate.localeCompare(b.entryDate) ||
      (a.kind === b.kind ? 0 : a.kind === 'posting' ? -1 : 1) ||
      a.id.localeCompare(b.id),
  );
  for (const e of ordered) {
    const reversedOn =
      e.kind === 'posting' ? input.reversalDates.get(e.id) : undefined;
    if (e.kind !== 'posting') {
      // A same-day reversal is shown by cancelling its posting.
      const original = e.reversesEntryId
        ? byId.get(e.reversesEntryId)
        : undefined;
      if (original && original.entryDate === e.entryDate) continue;
    }
    const doc = input.docs.get(docKey(e.sourceType, e.sourceId)) ?? {};
    const isReversal = e.kind !== 'posting';
    const type: TallyVoucherType = isReversal
      ? 'Journal'
      : voucherTypeOf(e.sourceType, e.lines);
    // An invoice's COGS entry shares the invoice's source: number it apart.
    const isCogs =
      e.sourceType === 'sales_invoice' &&
      !e.lines.some((l) => isSalesHead(l.accountCode));
    // … and so does a bill's later-day stock revaluation.
    const sharedPrefix = isCogs
      ? PREFIX.sales_invoice
      : isBillRevaluation(e.sourceType, e.lines)
        ? 'REVAL'
        : null;
    const baseNumber = sharedPrefix
      ? `${sharedPrefix}-${doc.number ?? shortId(e.sourceId)}`
      : (doc.number ?? `${PREFIX[e.sourceType] ?? 'J'}-${shortId(e.sourceId)}`);
    const number = isReversal ? `REV-${baseNumber}` : baseNumber;
    const cancelled = reversedOn !== undefined && reversedOn === e.entryDate;

    const partyLine = e.lines.find(
      (l) => l.accountCode === 'debtors' || l.accountCode === 'creditors',
    );
    const party = partyLine ? ledgerOf(partyLine) : null;
    const partyIn = partyLine?.partyId
      ? input.parties.get(
          partyKey(
            partyLine.accountCode === 'debtors' ? 'customer' : 'supplier',
            partyLine.partyId,
          ),
        )
      : undefined;
    const interState = e.lines.some((l) =>
      /^tax\.(output|input)\.igst\b/.test(l.accountCode),
    );
    const gstVoucher = GST_VOUCHERS.has(type) && !!company.gstin;
    const b2b = !!(partyIn?.gstin ?? doc.partyGstin);
    const partyGstin = partyIn?.gstin ?? doc.partyGstin ?? null;
    const partyState = stateName(
      partyGstin?.slice(0, 2) ?? partyIn?.stateCode ?? null,
    );
    const pos =
      stateName(doc.placeOfSupply) ??
      (interState ? (b2b ? partyState : null) : stateName(company.stateCode));

    const billable = (ledger: string) => ledgers.get(ledger)?.billWise === true;
    const postingBill = (t: TallyVoucherType): TallyBillAllocation => {
      if ((t === 'Sales' || t === 'Purchase') && doc.number)
        return { type: 'New Ref', name: doc.number };
      if (doc.againstRef && t !== 'Journal')
        return { type: 'Agst Ref', name: doc.againstRef };
      return { type: 'On Account', name: null };
    };
    // A reversal settles against what its posting opened (the invoice or
    // bill it cancels), so bill-wise outstanding stays right in Tally.
    const reversedBill = (): TallyBillAllocation => {
      const original = postingBill(
        voucherTypeOf(
          e.sourceType,
          e.lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit })),
        ),
      );
      return original.type === 'New Ref'
        ? { type: 'Agst Ref', name: original.name }
        : original;
    };
    const bill = (ledger: string): TallyBillAllocation | undefined => {
      if (!billable(ledger)) return undefined;
      return isReversal ? reversedBill() : postingBill(type);
    };

    const entries: TallyEntry[] = cancelled
      ? []
      : e.lines.map((l) => {
          const ledger = ledgerOf(l);
          const slab = SLAB_CODE.exec(l.accountCode);
          return {
            ledger,
            amount: l.debit.minus(l.credit),
            isParty: ledger === party,
            bill: bill(ledger),
            accountCode: l.accountCode,
            ...(gstVoucher && slab
              ? { gstRate: slab[1], interState, hsn: company.defaultHsn }
              : {}),
          };
        });
    if (!cancelled) {
      const sum = entries.reduce((s, x) => s.plus(x.amount), ZERO());
      if (!sum.isZero() || entries.length < 2) {
        throw new Error(`TALLY_VOUCHER_UNBALANCED: entry ${e.id}`);
      }
    }
    vouchers.push({
      remoteId: e.id,
      type,
      date: e.entryDate,
      number: number.slice(0, 60),
      // Expense titles are free text: phones and emails never leave Luna.
      narration: (e.sourceType === 'expense'
        ? scrubContacts(cleanText(e.narration))
        : cleanText(e.narration)
      ).slice(0, 300),
      cancelled,
      partyLedger: party,
      gst:
        gstVoucher && party
          ? {
              registrationType: b2b ? 'Regular' : 'Consumer',
              partyGstin,
              partyStateName: b2b ? partyState : stateName(company.stateCode),
              placeOfSupply: pos,
            }
          : null,
      entries,
    });
  }

  // Masters: only what the vouchers use, in a stable order.
  const used = new Set(vouchers.flatMap((v) => v.entries.map((x) => x.ledger)));
  for (const v of vouchers) if (v.partyLedger) used.add(v.partyLedger);
  return {
    company: { gstin: company.gstin, stateName: stateName(company.stateCode) },
    ledgers: [...ledgers.values()]
      .filter((l) => used.has(l.name))
      .sort(
        (a, b) =>
          a.parent.localeCompare(b.parent) || a.name.localeCompare(b.name),
      ),
    vouchers,
  };
}

/** A ledger name Tally accepts: one line, no control characters, ≤ 100 chars. */
export function cleanName(v: string | null | undefined): string {
  return cleanText(v).slice(0, 100).trim();
}

/** Anything that looks like an email or a phone number, taken out. */
export function scrubContacts(text: string): string {
  return text
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]');
}

function cleanText(v: string | null | undefined): string {
  return (v ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Round trip: Σ of the voucher amounts per Luna account (cancelled vouchers
 * carry none). Equals the journal's net movement per account for the period
 * when every same-day reversal pair is in it (the test property).
 */
export function voucherTotalsByAccount(book: TallyBook): Map<string, Dec> {
  const out = new Map<string, Dec>();
  for (const v of book.vouchers) {
    for (const e of v.entries) {
      out.set(e.accountCode, (out.get(e.accountCode) ?? ZERO()).plus(e.amount));
    }
  }
  return out;
}
