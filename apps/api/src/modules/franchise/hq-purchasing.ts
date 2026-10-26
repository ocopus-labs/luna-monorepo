import { Prisma } from '@prisma/client';
import { PAYABLE_AGEING_BUCKETS } from '@ocopus/domain';
import { formatDateOnlyInTz } from 'src/lib/common/utils/date.util';
import { payableSummary } from 'src/modules/purchase-order';
import type {
  HqPayableAgeingDto,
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

export interface HqPoRow {
  business_id: string;
  drafts: number;
  awaiting: number;
  open: number;
  overdue: number;
  open_value: Prisma.Decimal | string | null;
}

export interface HqReceiptRow {
  business_id: string;
  receipts: number;
  value: Prisma.Decimal | string | null;
  oldest: Date | null;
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
  overdue: Prisma.Decimal;
  buckets: Buckets;
}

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
      { total: Prisma.Decimal; advance: Prisma.Decimal }
    >;
    openBills: ReadonlyMap<string, HqOpenBillRow[]>;
  },
  now: Date,
): HqPayablesTotals {
  const today = formatDateOnlyInTz(now, outlet.timeZone);
  const t: HqPayablesTotals = {
    suppliersOwed: 0,
    suppliersOverdue: 0,
    balance: DEC(0),
    open: DEC(0),
    credit: DEC(0),
    advances: DEC(0),
    overdue: DEC(0),
    buckets: emptyBuckets(),
  };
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
      { total: DEC(r.total), advance: DEC(r.extra) },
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
  const v = (d: Prisma.Decimal) => (money ? m2(d) : null);

  const totals = new Map<
    string,
    {
      outlets: number;
      po: Prisma.Decimal;
      grn: Prisma.Decimal;
      p: HqPayablesTotals;
    }
  >();

  const outlets = input.outlets.map((o): HqPurchasingOutletDto => {
    const po = pos.get(o.businessId);
    const rc = receipts.get(o.businessId);
    const p = outletPayables(o, { suppliers: input.suppliers, ...maps }, now);
    const poValue = DEC(po?.open_value);
    const grnValue = DEC(rc?.value);
    const t = totals.get(o.currency) ?? {
      outlets: 0,
      po: DEC(0),
      grn: DEC(0),
      p: {
        suppliersOwed: 0,
        suppliersOverdue: 0,
        balance: DEC(0),
        open: DEC(0),
        credit: DEC(0),
        advances: DEC(0),
        overdue: DEC(0),
        buckets: emptyBuckets(),
      },
    };
    t.outlets += 1;
    t.po = t.po.plus(poValue);
    t.grn = t.grn.plus(grnValue);
    t.p.balance = t.p.balance.plus(p.balance);
    t.p.open = t.p.open.plus(p.open);
    t.p.credit = t.p.credit.plus(p.credit);
    t.p.advances = t.p.advances.plus(p.advances);
    t.p.overdue = t.p.overdue.plus(p.overdue);
    for (const b of PAYABLE_AGEING_BUCKETS) {
      t.p.buckets[b] = t.p.buckets[b].plus(p.buckets[b]);
    }
    totals.set(o.currency, t);
    return {
      businessId: o.businessId,
      name: o.name,
      kind: o.kind,
      currency: o.currency,
      coverage: o.coverage,
      graceUntil: o.graceUntil,
      link: o.link,
      draftPos: Number(po?.drafts ?? 0),
      awaitingApproval: Number(po?.awaiting ?? 0),
      openPos: Number(po?.open ?? 0),
      overduePos: Number(po?.overdue ?? 0),
      openPoValue: v(poValue),
      receiptsToBill: Number(rc?.receipts ?? 0),
      receiptsToBillValue: v(grnValue),
      oldestReceiptToBill: rc?.oldest
        ? formatDateOnlyInTz(rc.oldest, o.timeZone)
        : null,
      suppliersOwed: p.suppliersOwed,
      suppliersOverdue: p.suppliersOverdue,
      balance: v(p.balance),
      open: v(p.open),
      credit: v(p.credit),
      advances: v(p.advances),
      overdue: v(p.overdue),
      ageing: money ? ageingDto(p.buckets) : null,
    };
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
          overdue: m2(t.p.overdue),
          ageing: ageingDto(t.p.buckets),
        }))
    : [];
  return { outlets, currencies };
}
