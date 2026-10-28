import { Prisma } from '@prisma/client';
import { PAYABLE_AGEING_BUCKETS } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { payableSummary } from 'src/modules/purchase-order';
import type {
  HqPayableAgeingDto,
  HqPoStateValuesDto,
  HqReceiptAgeValuesDto,
  HqPurchasingCurrencyDto,
  HqPurchasingOutletDto,
  HqOversightOutletDto,
} from './dto/hq-oversight.dto';

/**
 * RX-43 — the pure half of the HQ purchasing view: each outlet's payables
 * on exactly its own Payables screen's rules (RX-07 `payableSummary` per
 * supplier: opening + posted bills − debit notes − payments, voided payments
 * excluded, ageing by days past due on the outlet's calendar), its open POs
 * and its goods receipts still to bill, then per-currency totals. No I/O.
 *
 * Purchasing is a snapshot of what is open now (like RX-37 stock), not a
 * history: an outlet's open documents and what it owes are shown as they
 * stand, whenever they were raised.
 */

const DEC = (v: Prisma.Decimal.Value | null | undefined) =>
  new Prisma.Decimal(v ?? 0);
const m2 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
const dateKey = (d: Date) => d.toISOString().slice(0, 10);

type Bucket = (typeof PAYABLE_AGEING_BUCKETS)[number];
type Buckets = Record<Bucket, Prisma.Decimal>;
const emptyBuckets = (): Buckets =>
  Object.fromEntries(PAYABLE_AGEING_BUCKETS.map((b) => [b, DEC(0)])) as Buckets;
const ageingDto = (b: Buckets): HqPayableAgeingDto =>
  Object.fromEntries(
    PAYABLE_AGEING_BUCKETS.map((k) => [k, m2(b[k])]),
  ) as unknown as HqPayableAgeingDto;

type Money = Prisma.Decimal | string | null | undefined;

export interface HqPoRow {
  business_id: string;
  drafts: number;
  awaiting: number;
  open: number;
  overdue: number;
  open_value: Money;
  /** UI-4a: open POs by state (late wins over sent / partly received). */
  sent?: number;
  partly?: number;
  awaiting_value?: Money;
  sent_value?: Money;
  partly_value?: Money;
  late_value?: Money;
}

export interface HqReceiptRow {
  business_id: string;
  receipts: number;
  value: Money;
  oldest: Date | null;
  /** UI-4a: by days since received on the outlet's calendar (0-6, 7-27, 28+). */
  week?: number;
  month?: number;
  older?: number;
  week_value?: Money;
  month_value?: Money;
  older_value?: Money;
}

export interface HqSupplierRow {
  business_id: string;
  id: string;
  opening_balance: Prisma.Decimal | string;
  opening_paid: Prisma.Decimal | string;
  opening_balance_on: Date | null;
  created_at: Date;
}

export interface HqSupplierSumRow {
  business_id: string;
  supplier_id: string;
  total: Prisma.Decimal | string;
  /** Notes: Σ without a bill. Payments: Σ unallocated. */
  extra: Prisma.Decimal | string;
  /** Payments only (UI-4a): Σ unallocated of those paid over 30 days ago. */
  old_extra?: Prisma.Decimal | string | null;
}

export interface HqOpenBillRow {
  business_id: string;
  supplier_id: string;
  due_date: Date;
  supplier_invoice_date: Date;
  total_amount: Prisma.Decimal | string;
  paid_amount: Prisma.Decimal | string;
  returned: Prisma.Decimal | string;
}

export interface HqPurchasingOutletCtx extends HqOversightOutletDto {
  timeZone: string;
}

export interface HqPayablesTotals {
  suppliersOwed: number;
  suppliersOverdue: number;
  balance: Prisma.Decimal;
  open: Prisma.Decimal;
  credit: Prisma.Decimal;
  advances: Prisma.Decimal;
  /** UI-4a: of `advances`, paid more than 30 days ago. */
  advancesOld: Prisma.Decimal;
  overdue: Prisma.Decimal;
  buckets: Buckets;
}

const emptyTotals = (): HqPayablesTotals => ({
  suppliersOwed: 0,
  suppliersOverdue: 0,
  balance: DEC(0),
  open: DEC(0),
  credit: DEC(0),
  advances: DEC(0),
  advancesOld: DEC(0),
  overdue: DEC(0),
  buckets: emptyBuckets(),
});

/** Add `b` into `a` (same currency). */
function addTotals(a: HqPayablesTotals, b: HqPayablesTotals): void {
  a.balance = a.balance.plus(b.balance);
  a.open = a.open.plus(b.open);
  a.credit = a.credit.plus(b.credit);
  a.advances = a.advances.plus(b.advances);
  a.advancesOld = a.advancesOld.plus(b.advancesOld);
  a.overdue = a.overdue.plus(b.overdue);
  for (const k of PAYABLE_AGEING_BUCKETS) {
    a.buckets[k] = a.buckets[k].plus(b.buckets[k]);
  }
}

type PoParts = Record<keyof HqPoStateValuesDto, Prisma.Decimal>;
type ReceiptParts = Record<keyof HqReceiptAgeValuesDto, Prisma.Decimal>;

/** UI-4a: an outlet's open-PO value by state, from its row. */
function poParts(po: HqPoRow | undefined): PoParts {
  return {
    awaiting: DEC(po?.awaiting_value),
    sent: DEC(po?.sent_value),
    partlyReceived: DEC(po?.partly_value),
    late: DEC(po?.late_value),
  };
}

/** UI-4a: an outlet's unbilled receipts' value by age, from its row. */
function receiptParts(rc: HqReceiptRow | undefined): ReceiptParts {
  return {
    thisWeek: DEC(rc?.week_value),
    weeks1to4: DEC(rc?.month_value),
    older: DEC(rc?.older_value),
  };
}

function addParts<K extends string>(
  a: Record<K, Prisma.Decimal>,
  b: Record<K, Prisma.Decimal>,
): void {
  for (const k of Object.keys(b) as K[]) a[k] = a[k].plus(b[k]);
}

const partsDto = <K extends string>(p: Record<K, Prisma.Decimal>) =>
  Object.fromEntries(
    (Object.keys(p) as K[]).map((k) => [k, m2(p[k])]),
  ) as Record<K, string>;

const key = (b: string, s: string) => `${b}\u0000${s}`;

/**
 * One outlet's payables, supplier by supplier, added up the way its own
 * Payables list adds its totals (`PayablesService.list`, filter all).
 */
export function outletPayables(
  outlet: { businessId: string; timeZone: string },
  data: {
    suppliers: readonly HqSupplierRow[];
    billed: ReadonlyMap<string, Prisma.Decimal>;
    notes: ReadonlyMap<
      string,
      { total: Prisma.Decimal; unbilled: Prisma.Decimal }
    >;
    paid: ReadonlyMap<
      string,
      { total: Prisma.Decimal; advance: Prisma.Decimal; old: Prisma.Decimal }
    >;
    openBills: ReadonlyMap<string, HqOpenBillRow[]>;
  },
  now: Date,
): HqPayablesTotals {
  const today = formatDateOnlyInTz(now, outlet.timeZone);
  const t = emptyTotals();
  for (const s of data.suppliers) {
    if (s.business_id !== outlet.businessId) continue;
    const k = key(s.business_id, s.id);
    const notes = data.notes.get(k);
    const paid = data.paid.get(k);
    const sum = payableSummary({
      opening: DEC(s.opening_balance),
      openingPaid: DEC(s.opening_paid),
      openingOn: s.opening_balance_on
        ? dateKey(s.opening_balance_on)
        : formatDateOnlyInTz(s.created_at, outlet.timeZone),
      billed: data.billed.get(k) ?? DEC(0),
      bills: (data.openBills.get(k) ?? []).map((b) => ({
        billId: '',
        number: 0,
        docDate: dateKey(b.supplier_invoice_date),
        dueDate: dateKey(b.due_date),
        total: DEC(b.total_amount),
        returned: DEC(b.returned),
        paid: DEC(b.paid_amount),
      })),
      unbilledNotes: notes?.unbilled ?? DEC(0),
      advances: paid?.advance ?? DEC(0),
      payments: paid?.total ?? DEC(0),
      notes: notes?.total ?? DEC(0),
      today,
    });
    t.balance = t.balance.plus(sum.balance);
    t.open = t.open.plus(sum.open);
    t.credit = t.credit.plus(sum.credit);
    t.overdue = t.overdue.plus(sum.overdue);
    t.advances = t.advances.plus(paid?.advance ?? DEC(0));
    t.advancesOld = t.advancesOld.plus(paid?.old ?? DEC(0));
    for (const b of PAYABLE_AGEING_BUCKETS) {
      t.buckets[b] = t.buckets[b].plus(sum.buckets[b]);
    }
    if (sum.balance.gt(0)) t.suppliersOwed += 1;
    if (sum.overdue.gt(0)) t.suppliersOverdue += 1;
  }
  return t;
}

/** Group the per-supplier sums by `(business, supplier)`. */
export function payableMaps(input: {
  billed: readonly HqSupplierSumRow[];
  notes: readonly HqSupplierSumRow[];
  paid: readonly HqSupplierSumRow[];
  openBills: readonly HqOpenBillRow[];
}) {
  const billed = new Map(
    input.billed.map((r) => [key(r.business_id, r.supplier_id), DEC(r.total)]),
  );
  const notes = new Map(
    input.notes.map((r) => [
      key(r.business_id, r.supplier_id),
      { total: DEC(r.total), unbilled: DEC(r.extra) },
    ]),
  );
  const paid = new Map(
    input.paid.map((r) => [
      key(r.business_id, r.supplier_id),
      {
        total: DEC(r.total),
        advance: DEC(r.extra),
        old: DEC(r.old_extra),
      },
    ]),
  );
  const openBills = new Map<string, HqOpenBillRow[]>();
  for (const b of input.openBills) {
    const k = key(b.business_id, b.supplier_id);
    const list = openBills.get(k) ?? [];
    list.push(b);
    openBills.set(k, list);
  }
  return { billed, notes, paid, openBills };
}

/** One currency's running totals over its outlets. */
interface CurrencyRun {
  outlets: number;
  po: Prisma.Decimal;
  grn: Prisma.Decimal;
  p: HqPayablesTotals;
  poParts: PoParts;
  grnParts: ReceiptParts;
}

function addToRun(
  run: CurrencyRun | undefined,
  po: HqPoRow | undefined,
  rc: HqReceiptRow | undefined,
  p: HqPayablesTotals,
): CurrencyRun {
  const t = run ?? {
    outlets: 0,
    po: DEC(0),
    grn: DEC(0),
    p: emptyTotals(),
    poParts: poParts(undefined),
    grnParts: receiptParts(undefined),
  };
  t.outlets += 1;
  t.po = t.po.plus(DEC(po?.open_value));
  t.grn = t.grn.plus(DEC(rc?.value));
  addTotals(t.p, p);
  addParts(t.poParts, poParts(po));
  addParts(t.grnParts, receiptParts(rc));
  return t;
}

/** UI-4a: an outlet's purchase orders as counts (every role sees counts). */
function poCounts(po: HqPoRow | undefined) {
  const awaiting = Number(po?.awaiting ?? 0);
  const late = Number(po?.overdue ?? 0);
  return {
    draftPos: Number(po?.drafts ?? 0),
    awaitingApproval: awaiting,
    openPos: Number(po?.open ?? 0),
    overduePos: late,
    posByState: {
      awaiting,
      sent: Number(po?.sent ?? 0),
      partlyReceived: Number(po?.partly ?? 0),
      late,
    },
  };
}

/** UI-4a: an outlet's receipts still to bill, as counts by age. */
function receiptCounts(rc: HqReceiptRow | undefined) {
  return {
    receiptsToBill: Number(rc?.receipts ?? 0),
    receiptsByAge: {
      thisWeek: Number(rc?.week ?? 0),
      weeks1to4: Number(rc?.month ?? 0),
      older: Number(rc?.older ?? 0),
    },
  };
}

/** What is read for one outlet. */
interface OutletReads {
  po: HqPoRow | undefined;
  rc: HqReceiptRow | undefined;
  p: HqPayablesTotals;
}

/** One outlet's row: money only for roles that see it (null otherwise). */
function outletDto(
  o: HqPurchasingOutletCtx,
  { po, rc, p }: OutletReads,
  money: boolean,
): HqPurchasingOutletDto {
  const v = (d: Prisma.Decimal) => (money ? m2(d) : null);
  return {
    businessId: o.businessId,
    name: o.name,
    kind: o.kind,
    currency: o.currency,
    coverage: o.coverage,
    graceUntil: o.graceUntil,
    link: o.link,
    ...poCounts(po),
    ...receiptCounts(rc),
    openPoValue: v(DEC(po?.open_value)),
    receiptsToBillValue: v(DEC(rc?.value)),
    oldestReceiptToBill: rc?.oldest
      ? formatDateOnlyInTz(rc.oldest, o.timeZone)
      : null,
    suppliersOwed: p.suppliersOwed,
    suppliersOverdue: p.suppliersOverdue,
    balance: v(p.balance),
    open: v(p.open),
    credit: v(p.credit),
    advances: v(p.advances),
    advancesOver30Days: v(p.advancesOld),
    overdue: v(p.overdue),
    ageing: money ? ageingDto(p.buckets) : null,
  };
}

export function aggregateHqPurchasing(input: {
  outlets: readonly HqPurchasingOutletCtx[];
  pos: readonly HqPoRow[];
  receipts: readonly HqReceiptRow[];
  suppliers: readonly HqSupplierRow[];
  billed: readonly HqSupplierSumRow[];
  notes: readonly HqSupplierSumRow[];
  paid: readonly HqSupplierSumRow[];
  openBills: readonly HqOpenBillRow[];
  money: boolean;
  now: Date;
}): {
  outlets: HqPurchasingOutletDto[];
  currencies: HqPurchasingCurrencyDto[];
} {
  const { money, now } = input;
  const maps = payableMaps(input);
  const pos = new Map(input.pos.map((r) => [r.business_id, r]));
  const receipts = new Map(input.receipts.map((r) => [r.business_id, r]));
  const totals = new Map<string, CurrencyRun>();

  const outlets = input.outlets.map((o): HqPurchasingOutletDto => {
    const po = pos.get(o.businessId);
    const rc = receipts.get(o.businessId);
    const p = outletPayables(o, { suppliers: input.suppliers, ...maps }, now);
    totals.set(o.currency, addToRun(totals.get(o.currency), po, rc, p));
    return outletDto(o, { po, rc, p }, money);
  });

  const currencies: HqPurchasingCurrencyDto[] = money
    ? [...totals.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([currency, t]) => ({
          currency,
          outlets: t.outlets,
          openPoValue: m2(t.po),
          receiptsToBillValue: m2(t.grn),
          balance: m2(t.p.balance),
          open: m2(t.p.open),
          credit: m2(t.p.credit),
          advances: m2(t.p.advances),
          advancesOver30Days: m2(t.p.advancesOld),
          overdue: m2(t.p.overdue),
          ageing: ageingDto(t.p.buckets),
          posByState: partsDto(t.poParts),
          receiptsByAge: partsDto(t.grnParts),
        }))
    : [];
  return { outlets, currencies };
}
