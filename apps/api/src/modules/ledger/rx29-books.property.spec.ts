import { Prisma } from '@prisma/client';
import { entryFingerprint, totals, type DesiredEntry } from './journal-math';
import {
  grniShares,
  projectDebitNote,
  projectGoodsReceipt,
  projectPurchaseBill,
  projectSupplierOpening,
  projectVendorPayment,
  type PurchaseBillSnapshot,
} from './projections/purchase-projection';
import {
  projectOrderStock,
  projectStockCount,
  projectStockMovement,
  type StockRowSnapshot,
} from './projections/stock-projection';
import {
  projectTransfer,
  type TransferSnapshot,
} from './projections/transfer-projection';

/**
 * RX-29 property test: random purchase and stock streams over two outlets
 * of one brand. Each stream is simulated the way the services write it (WAC
 * stock ledger rows rounded per row, GRN landed charges, partial bills with
 * price variance and revaluation, debit notes at stock value, payments,
 * sales, counts, manual moves, production, challan and invoice transfers),
 * then projected with the pure RX-29 projections. Invariants per stream:
 *
 *  - every entry balances, and each outlet's trial balance is zero;
 *  - Stock in hand = Σ stock ledger value, per outlet;
 *  - each supplier's Creditors balance = opening + bills − debit notes −
 *    payments (RX-07's payable);
 *  - GRNI per receipt = landed value − what bills cleared, and exactly 0
 *    once every line and the charges are billed;
 *  - the branch accounts net to zero across the pair once every transfer
 *    is closed and its credit note issued;
 *  - projecting again gives the same entries (deterministic).
 */

const D = (v: number | string | Prisma.Decimal) => new Prisma.Decimal(v);
const r2 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
const r6 = (d: Prisma.Decimal) =>
  d.toDecimalPlaces(6, Prisma.Decimal.ROUND_HALF_UP);
const TZ = 'Asia/Kolkata';
const A = '0a0a0a0a-0000-4000-8000-00000000000a';
const B = '0b0b0b0b-0000-4000-8000-00000000000b';

function rng(seed: number) {
  let s = seed;
  const next = () => (s = (s * 48271) % 2147483647) / 2147483647;
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    pick: <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)],
    chance: (p: number) => next() < p,
  };
}

interface Item {
  id: string;
  qty: Prisma.Decimal;
  avg: Prisma.Decimal;
  tracked: boolean;
}

class Outlet {
  items: Item[] = [];
  rows: Array<StockRowSnapshot & { sourceId: string; group: string }> = [];
  private n = 0;
  constructor(readonly id: string) {
    for (let i = 0; i < 4; i++) {
      this.items.push({
        id: `${id}-i${i}`,
        qty: D(0),
        avg: D(0),
        tracked: i !== 3,
      });
    }
  }
  /** One row the way postMovements writes it. */
  move(
    item: Item,
    kind: string,
    qty: Prisma.Decimal,
    group: string,
    sourceId: string,
    cost?: Prisma.Decimal,
    reasonCode: string | null = null,
  ): Prisma.Decimal {
    if (!item.tracked || qty.isZero()) return D(0);
    let value: Prisma.Decimal;
    if (qty.gt(0) && cost) {
      const c = r6(cost);
      const base = Prisma.Decimal.max(item.qty, 0);
      item.avg = r6(base.mul(item.avg).plus(qty.mul(c)).div(base.plus(qty)));
      value = r2(qty.mul(c));
    } else {
      value = r2(qty.mul(item.avg));
    }
    item.qty = item.qty.plus(qty);
    this.rows.push({
      id: `${this.id}-row${this.n++}`,
      kind,
      value: value.toFixed(2),
      reasonCode,
      performedAt: new Date('2026-10-20T06:00:00Z'),
      sourceId,
      group,
    });
    return value;
  }
  /** A value-only revaluation row (RX-05 `revalue`). */
  revalue(item: Item, amount: Prisma.Decimal, group: string, sourceId: string) {
    if (!item.tracked || amount.isZero() || item.qty.lte(0)) return D(0);
    const now = item.qty.mul(item.avg);
    const capped =
      amount.isNegative() && now.plus(amount).lt(0)
        ? r2(now).negated()
        : amount;
    item.avg = r6(now.plus(capped).div(item.qty));
    this.rows.push({
      id: `${this.id}-row${this.n++}`,
      kind: 'revalue',
      value: capped.toFixed(2),
      reasonCode: null,
      performedAt: new Date('2026-10-20T06:00:00Z'),
      sourceId,
      group,
    });
    return capped;
  }
  rowsOf(group: string) {
    return this.rows.filter((r) => r.group === group);
  }
}

interface Receipt {
  id: string;
  supplierId: string;
  landed: Prisma.Decimal;
  freight: Prisma.Decimal;
  chargesBilled: boolean;
  lines: Array<{
    id: string;
    item: Item;
    qty: number;
    price: Prisma.Decimal;
    value: Prisma.Decimal;
    landedCost: Prisma.Decimal;
    billed: number;
  }>;
}

function simulate(seed: number) {
  const g = rng(seed);
  const a = new Outlet(A);
  const b = new Outlet(B);
  const suppliers = ['sup-1', 'sup-2'];
  const entriesA: Array<() => DesiredEntry[]> = [];
  const entriesB: Array<() => DesiredEntry[]> = [];
  const ctxA = { currency: 'INR', timeZone: TZ, businessId: A };
  const ctxB = { currency: 'INR', timeZone: TZ, businessId: B };
  const payable = new Map<string, Prisma.Decimal>();
  const addPayable = (s: string, v: Prisma.Decimal) =>
    payable.set(s, (payable.get(s) ?? D(0)).plus(v));
  const receipts: Receipt[] = [];
  const bills: PurchaseBillSnapshot[] = [];
  /** Posted goods bill lines per receipt line, in posting order. */
  const billedLines = new Map<
    string,
    Array<{ id: string; matchedQty: number; grnValue: string }>
  >();
  const transfers: TransferSnapshot[] = [];
  let n = 0;
  const id = (p: string) => `${p}-${n++}`;

  // Openings.
  for (const s of suppliers) {
    if (!g.chance(0.5)) continue;
    const amt = D(g.int(-500, 5000));
    addPayable(s, amt);
    const snap = {
      id: s,
      openingBalance: amt.toFixed(2),
      openingBalanceOn: new Date('2026-04-01T00:00:00Z'),
      openingBalanceCurrency: 'INR',
      createdAt: new Date('2026-04-01T00:00:00Z'),
    };
    entriesA.push(() => projectSupplierOpening(snap, ctxA));
  }

  const steps = g.int(10, 40);
  for (let step = 0; step < steps; step++) {
    const op = g.pick([
      'grn',
      'grn',
      'bill',
      'bill',
      'bill',
      'debit',
      'pay',
      'sale',
      'sale',
      'count',
      'manual',
      'production',
      'transfer',
    ] as const);
    if (op === 'grn') {
      const rid = id('grn');
      const sup = g.pick(suppliers);
      const freight = g.chance(0.5) ? D(g.int(0, 90000)).div(100) : D(0);
      const lines = Array.from({ length: g.int(1, 3) }, () => {
        const qty = g.int(1, 25);
        const price = D(g.int(100, 999999)).div(1000);
        return {
          id: id('rl'),
          item: g.pick(a.items),
          qty,
          price,
          value: r2(price.mul(qty)),
          landedCost: D(0),
          billed: 0,
        };
      });
      // Freight spread by value over the stocked lines, to the paisa.
      const stocked = lines.filter((l) => l.item.tracked);
      const base = stocked.reduce((s, l) => s.plus(l.value), D(0));
      let left = freight;
      stocked.forEach((l, i) => {
        const share =
          i === stocked.length - 1
            ? left
            : r2(freight.mul(l.value).div(base.isZero() ? 1 : base));
        l.landedCost = share;
        left = left.minus(share);
      });
      const goods = lines.reduce((s, l) => s.plus(l.value), D(0));
      const landed = stocked.length ? goods.plus(freight) : goods;
      const rcpt: Receipt = {
        id: rid,
        supplierId: sup,
        landed,
        freight: stocked.length ? freight : D(0),
        chargesBilled: !stocked.length || freight.isZero(),
        lines,
      };
      for (const l of lines) {
        a.move(
          l.item,
          'receive',
          D(l.qty),
          rid,
          l.id,
          l.value.plus(l.landedCost).div(l.qty),
        );
      }
      receipts.push(rcpt);
      const snap = {
        id: rid,
        number: receipts.length,
        supplierId: sup,
        receivedAt: new Date('2026-10-20T06:00:00Z'),
        landedValue: landed.toFixed(2),
        lines: lines.map((l) => ({
          id: l.id,
          value: l.value,
          landedCost: l.landedCost,
        })),
        stockRows: a
          .rowsOf(rid)
          .map((r) => ({ sourceId: r.sourceId, value: r.value })),
      };
      entriesA.push(() => projectGoodsReceipt(snap, ctxA));
    } else if (op === 'bill') {
      const open = receipts.filter(
        (r) => r.lines.some((l) => l.billed < l.qty) || !r.chargesBilled,
      );
      if (!open.length) continue;
      const rcpt = g.pick(open);
      const bid = id('bill');
      const rate = g.pick([0, 5, 12, 18]);
      const inter = g.chance(0.3);
      const lines: PurchaseBillSnapshot['lines'] = [];
      let taxable = D(0);
      let tax = D(0);
      for (const l of rcpt.lines.filter((x) => x.billed < x.qty)) {
        if (!g.chance(0.7)) continue;
        const q = g.int(1, l.qty - l.billed);
        const billPrice = r2(l.price.mul(D(1).plus(D(g.int(-5, 5)).div(100))));
        const t = r2(billPrice.mul(q));
        const grnValue = r2(l.price.mul(q));
        const heads = inter
          ? { cgst: D(0), sgst: D(0), igst: r2(t.mul(rate).div(100)) }
          : {
              cgst: r2(t.mul(rate).div(200)),
              sgst: r2(t.mul(rate).div(200)),
              igst: D(0),
            };
        const lid = id('bl');
        lines.push({
          id: lid,
          kind: 'goods',
          taxableValue: t.toFixed(2),
          gstRate: rate,
          cgstAmount: heads.cgst,
          sgstAmount: heads.sgst,
          igstAmount: heads.igst,
          itcEligible: g.chance(0.8),
          grnValue: grnValue.toFixed(2),
        });
        taxable = taxable.plus(t);
        tax = tax.plus(heads.cgst).plus(heads.sgst).plus(heads.igst);
        l.billed += q;
        const list = billedLines.get(l.id) ?? [];
        list.push({ id: lid, matchedQty: q, grnValue: grnValue.toFixed(2) });
        billedLines.set(l.id, list);
        // RX-05: the price part revalues what is still on hand.
        const pricePart = t.minus(grnValue);
        if (l.item.tracked && l.item.qty.gt(0)) {
          const share = r2(
            pricePart.mul(Prisma.Decimal.min(1, l.item.qty.div(q))),
          );
          a.revalue(l.item, share, bid, lid);
        }
      }
      if (!rcpt.chargesBilled && g.chance(0.6)) {
        const t = r2(rcpt.freight.mul(D(1).plus(D(g.int(-3, 3)).div(100))));
        const heads = {
          cgst: r2(t.mul(9).div(100)),
          sgst: r2(t.mul(9).div(100)),
          igst: D(0),
        };
        lines.push({
          id: id('bc'),
          kind: 'charges',
          taxableValue: t.toFixed(2),
          gstRate: 18,
          cgstAmount: heads.cgst,
          sgstAmount: heads.sgst,
          igstAmount: 0,
          itcEligible: true,
          grnValue: rcpt.freight.toFixed(2),
        });
        taxable = taxable.plus(t);
        tax = tax.plus(heads.cgst).plus(heads.sgst);
        rcpt.chargesBilled = true;
      }
      if (!lines.length) continue;
      const roundOff = D(g.int(-50, 50)).div(100);
      const total = taxable.plus(tax).plus(roundOff);
      addPayable(rcpt.supplierId, total);
      const snap: PurchaseBillSnapshot = {
        id: bid,
        number: bills.length + 1,
        supplierId: rcpt.supplierId,
        status: 'posted',
        supplierInvoiceNo: bid,
        supplierInvoiceDate: new Date('2026-10-21T00:00:00Z'),
        taxableAmount: taxable.toFixed(2),
        roundOff: roundOff.toFixed(2),
        totalAmount: total.toFixed(2),
        lines,
        grni: new Map(),
        revalueRows: a.rowsOf(bid).map((r) => ({ value: r.value })),
      };
      bills.push(snap);
      entriesA.push(() => {
        // The projector's GRNI split: every posted bill line on each receipt line.
        const grni = new Map<string, Prisma.Decimal>();
        for (const r of receipts) {
          for (const l of r.lines) {
            const list = billedLines.get(l.id) ?? [];
            for (const [k, v] of grniShares(
              { qty: l.qty, value: l.value },
              list,
            ))
              grni.set(k, v);
          }
        }
        return projectPurchaseBill(
          { ...snap, grni },
          { currency: 'INR', timeZone: 'Asia/Kolkata' },
        );
      });
    } else if (op === 'debit') {
      const item = g.pick(a.items.filter((i) => i.tracked && i.qty.gte(1)));
      if (!item) continue;
      const q = g.int(1, Math.max(1, Math.floor(Number(item.qty))));
      const nid = id('dn');
      const sup = g.pick(suppliers);
      const out = a.move(
        item,
        'purchase_return',
        D(q).negated(),
        nid,
        id('dl'),
      );
      const taxable = r2(out.abs().mul(D(1).plus(D(g.int(-10, 10)).div(100))));
      const rate = g.pick([0, 5, 18]);
      const cg = r2(taxable.mul(rate).div(200));
      const total = taxable.plus(cg).plus(cg);
      addPayable(sup, total.negated());
      const snap = {
        id: nid,
        supplierId: sup,
        debitNoteNumber: nid,
        debitNoteDate: new Date('2026-10-22T00:00:00Z'),
        totalAmount: total.toFixed(2),
        lines: [
          {
            gstRate: rate,
            cgstAmount: cg,
            sgstAmount: cg,
            igstAmount: 0,
            itcReversed: g.chance(0.7),
          },
        ],
        stockRows: a.rowsOf(nid).map((r) => ({ value: r.value })),
      };
      entriesA.push(() => projectDebitNote(snap, { currency: 'INR' }));
    } else if (op === 'pay') {
      const sup = g.pick(suppliers);
      const amt = D(g.int(1, 2000000)).div(100);
      addPayable(sup, amt.negated());
      const snap = {
        id: id('vp'),
        number: n,
        supplierId: sup,
        paidOn: new Date('2026-10-23T00:00:00Z'),
        paidFrom: g.pick(['cash_drawer', 'cash_in_hand', 'bank']),
        amount: amt.toFixed(2),
        currency: 'INR',
      };
      entriesA.push(() => projectVendorPayment(snap, { currency: 'INR' }));
    } else if (op === 'sale') {
      const o = g.pick([a, b]);
      const oid = id('ord');
      for (const item of o.items) {
        if (g.chance(0.5))
          o.move(item, 'sale', D(g.int(1, 5)).negated(), oid, oid);
      }
      if (g.chance(0.2) && o.rowsOf(oid).length) {
        const first = o.items.find((i) => i.tracked);
        o.move(first, 'return_restock', D(1), oid, oid, first.avg);
      }
      const rows = o.rowsOf(oid);
      const ctx = o === a ? ctxA : ctxB;
      const taxPoint = g.chance(0.8) ? '2026-10-20' : null;
      (o === a ? entriesA : entriesB).push(() =>
        projectOrderStock({ id: oid, label: oid, rows }, { ...ctx, taxPoint }),
      );
    } else if (op === 'count') {
      const o = g.pick([a, b]);
      const cid = id('count');
      for (const item of o.items) {
        if (!g.chance(0.5)) continue;
        o.move(
          item,
          'count_variance',
          D(g.int(-3, 3)),
          cid,
          id('cl'),
          item.avg.isZero() ? D(10) : item.avg,
          g.pick(['damaged', 'found', 'theft_suspected', 'data_error', null]),
        );
      }
      const rows = o.rowsOf(cid);
      (o === a ? entriesA : entriesB).push(() =>
        projectStockCount({ id: cid, label: cid, rows }, o === a ? ctxA : ctxB),
      );
    } else if (op === 'manual') {
      const o = g.pick([a, b]);
      const item = g.pick(o.items);
      const mid = id('mv');
      const kind = g.pick(['add', 'waste', 'remove', 'adjust'] as const);
      const qty =
        kind === 'add'
          ? D(g.int(1, 10))
          : kind === 'adjust'
            ? D(g.int(-3, 3))
            : D(g.int(1, 3)).negated();
      o.move(
        item,
        kind,
        qty,
        mid,
        mid,
        D(g.int(100, 50000)).div(100),
        kind === 'waste' ? 'expired' : null,
      );
      const rows = o.rowsOf(mid);
      (o === a ? entriesA : entriesB).push(() =>
        projectStockMovement({ docId: mid, rows }, o === a ? ctxA : ctxB),
      );
    } else if (op === 'production') {
      const o = g.pick([a, b]);
      const pid = id('batch');
      const [i1, i2] = [o.items[0], o.items[1]];
      const used = o.move(
        i1,
        'production_out',
        D(g.int(1, 3)).negated(),
        pid,
        pid,
      );
      const q = g.int(1, 4);
      o.move(i2, 'production_in', D(q), pid, pid, used.abs().div(q));
      const rows = o.rowsOf(pid);
      (o === a ? entriesA : entriesB).push(() =>
        projectStockMovement({ docId: pid, rows }, o === a ? ctxA : ctxB),
      );
    } else if (op === 'transfer') {
      const tid = id('tr');
      const invoice = g.chance(0.5);
      // Out of A at WAC, line by line.
      let sent = D(0);
      const lines: TransferSnapshot['lines'] = [];
      const sentLines: Array<{
        src: Item;
        dst: Item;
        qty: number;
        cost: Prisma.Decimal;
        value: Prisma.Decimal;
      }> = [];
      a.items.forEach((item, i) => {
        if (!item.tracked || !g.chance(0.6)) return;
        const qty = g.int(1, 6);
        const cost = item.avg.isZero() ? D(25) : item.avg;
        const v = a.move(
          item,
          'transfer_out',
          D(qty).negated(),
          tid,
          `${tid}-l${i}`,
        );
        sent = sent.plus(v.abs());
        sentLines.push({
          src: item,
          dst: b.items[i],
          qty,
          cost,
          value: v.abs(),
        });
      });
      if (!sentLines.length) continue;
      const markup = invoice && g.chance(0.5) ? D('1.1') : D(1);
      let taxable = D(0);
      let igst = D(0);
      let cnTaxable = D(0);
      let cnIgst = D(0);
      // Receive at B in up to two receipts; some damaged, some short.
      const receiptValues = [D(0), D(0)];
      let damaged = D(0);
      let short = D(0);
      let received = D(0);
      for (const l of sentLines) {
        const t = r2(l.value.mul(markup));
        const h = r2(t.mul(5).div(100));
        taxable = taxable.plus(t);
        igst = igst.plus(h);
        const dmg = g.chance(0.2) ? 1 : 0;
        const sh = g.chance(0.2) && l.qty - dmg > 1 ? 1 : 0;
        const got = l.qty - dmg - sh;
        const first = g.int(0, got);
        receiptValues[0] = receiptValues[0].plus(
          b.move(l.dst, 'transfer_in', D(first), tid, `${tid}-in`, l.cost),
        );
        receiptValues[1] = receiptValues[1].plus(
          b.move(
            l.dst,
            'transfer_in',
            D(got - first),
            tid,
            `${tid}-in`,
            l.cost,
          ),
        );
        received = received.plus(r2(l.cost.mul(got)));
        const dv = r2(l.cost.mul(dmg));
        const sv = r2(l.cost.mul(sh));
        damaged = damaged.plus(dv);
        short = short.plus(sv);
        const ct = sh ? r2(t.mul(sh).div(l.qty)) : D(0);
        const ch = sh ? r2(ct.mul(5).div(100)) : D(0);
        cnTaxable = cnTaxable.plus(ct);
        cnIgst = cnIgst.plus(ch);
        lines.push({
          gstRate: 5,
          cgstAmount: 0,
          sgstAmount: 0,
          igstAmount: h,
          cnCgst: 0,
          cnSgst: 0,
          cnIgst: ch,
        });
      }
      const recv = b
        .rowsOf(tid)
        .reduce((s, r) => s.plus(D(r.value as string)), D(0));
      const rounding = sent.minus(recv).minus(damaged).minus(short);
      const snap: TransferSnapshot = {
        id: tid,
        businessId: A,
        toBusinessId: B,
        fromName: 'A',
        toName: 'B',
        documentKind: invoice ? 'invoice' : 'challan',
        challanNumber: invoice ? null : tid,
        challanDate: invoice ? null : new Date('2026-10-20T00:00:00Z'),
        invoiceNumber: invoice ? tid : null,
        invoiceDate: invoice ? new Date('2026-10-20T00:00:00Z') : null,
        dispatchedAt: new Date('2026-10-20T06:00:00Z'),
        closedAt: new Date('2026-10-21T06:00:00Z'),
        itcBookedAt: invoice ? new Date('2026-10-21T06:00:00Z') : null,
        valueSent: sent.toFixed(2),
        taxableValue: taxable.toFixed(2),
        invoiceTotal: taxable.plus(igst).toFixed(2),
        creditNoteTaxable: cnTaxable.toFixed(2),
        creditNoteTotal: cnTaxable.plus(cnIgst).toFixed(2),
        creditNoteNumber: invoice ? `${tid}-cn` : null,
        creditNoteDate: invoice ? new Date('2026-10-22T00:00:00Z') : null,
        valueDamaged: damaged.toFixed(2),
        valueExcess: 0,
        valueRounding: rounding.toFixed(2),
        lines,
        receipts: receiptValues.map((v, i) => ({
          id: `${tid}-r${i}`,
          receivedAt: new Date(`2026-10-2${i}T08:00:00Z`),
          value: v.toFixed(2),
        })),
        stockRows: [],
      };
      void received;
      transfers.push(snap);
      entriesA.push(() =>
        projectTransfer({ ...snap, stockRows: a.rowsOf(tid) }, ctxA),
      );
      entriesB.push(() =>
        projectTransfer({ ...snap, stockRows: b.rowsOf(tid) }, ctxB),
      );
    }
  }
  return { a, b, entriesA, entriesB, payable, receipts, billedLines };
}

function balances(entries: DesiredEntry[]) {
  const m = new Map<string, Prisma.Decimal>();
  for (const e of entries) {
    const t = totals(e.lines);
    expect(t.debit.toFixed(2)).toBe(t.credit.toFixed(2));
    for (const l of e.lines) {
      const k = `${l.account.code}|${l.partyId ?? ''}`;
      m.set(k, (m.get(k) ?? D(0)).plus(l.debit).minus(l.credit));
    }
  }
  const sum = (pred: (k: string) => boolean) =>
    [...m].filter(([k]) => pred(k)).reduce((s, [, v]) => s.plus(v), D(0));
  return { m, sum };
}

describe('RX-29 books over random purchase and stock streams (property)', () => {
  const seen = new Map<string, number>();
  afterAll(() => {
    // The streams really exercise every document type (and both transfer kinds).
    for (const t of [
      'goods_receipt',
      'purchase_bill',
      'debit_note',
      'vendor_payment',
      'supplier_opening',
      'sales_invoice',
      'stock_adjustment',
      'stock_movement',
      'transfer_challan',
      'transfer_invoice',
    ]) {
      expect(seen.get(t) ?? 0).toBeGreaterThan(20);
    }
  });
  it.each(Array.from({ length: 300 }, (_, i) => i + 1))('stream %i', (seed) => {
    const s = simulate(seed * 7919);
    const ea = s.entriesA.flatMap((f) => f());
    const eb = s.entriesB.flatMap((f) => f());
    for (const e of [...ea, ...eb])
      seen.set(e.sourceType, (seen.get(e.sourceType) ?? 0) + 1);
    const A_ = balances(ea);
    const B_ = balances(eb);

    // Trial balance zero per outlet.
    expect(A_.sum(() => true).toFixed(2)).toBe('0.00');
    expect(B_.sum(() => true).toFixed(2)).toBe('0.00');

    // Stock in hand = Σ stock ledger value.
    const ledger = (o: Outlet) =>
      o.rows.reduce((t, r) => t.plus(D(r.value as string)), D(0));
    expect(A_.sum((k) => k.startsWith('inventory|')).toFixed(2)).toBe(
      ledger(s.a).toFixed(2),
    );
    expect(B_.sum((k) => k.startsWith('inventory|')).toFixed(2)).toBe(
      ledger(s.b).toFixed(2),
    );

    // Supplier sub-ledger = the payable.
    for (const [sup, owed] of s.payable) {
      expect(
        A_.sum((k) => k === `creditors|${sup}`)
          .negated()
          .toFixed(2),
      ).toBe(owed.toFixed(2));
    }

    // GRNI per supplier = landed − cleared; a receipt fully billed leaves 0.
    for (const sup of ['sup-1', 'sup-2']) {
      let expected = D(0);
      for (const r of s.receipts.filter((x) => x.supplierId === sup)) {
        const full =
          r.chargesBilled && r.lines.every((l) => l.billed === l.qty);
        let cleared = r.chargesBilled ? r.freight : D(0);
        for (const l of r.lines) {
          const shares = grniShares(
            { qty: l.qty, value: l.value },
            s.billedLines.get(l.id) ?? [],
          );
          cleared = cleared.plus(
            [...shares.values()].reduce((t, v) => t.plus(v), D(0)),
          );
        }
        if (full) expect(cleared.toFixed(2)).toBe(r.landed.toFixed(2));
        expect(
          r.landed.minus(cleared).gte(-0.01 * r.lines.length) || !full,
        ).toBe(true);
        expected = expected.plus(r.landed.minus(cleared));
      }
      expect(
        A_.sum((k) => k === `grni|${sup}`)
          .negated()
          .toFixed(2),
      ).toBe(expected.toFixed(2));
    }

    // Branch accounts net to zero across the pair (all closed, CNs issued).
    const ibA = A_.sum((k) => k.startsWith(`inter_branch.${B}|`));
    const ibB = B_.sum((k) => k.startsWith(`inter_branch.${A}|`));
    expect(ibA.plus(ibB).toFixed(2)).toBe('0.00');
    // Transit is empty once every transfer is closed.
    expect(A_.sum((k) => k.startsWith('stock_in_transit|')).toFixed(2)).toBe(
      '0.00',
    );

    // Deterministic: a second projection yields the same entries.
    const again = s.entriesA.flatMap((f) => f()).map(entryFingerprint);
    expect(again).toEqual(ea.map(entryFingerprint));
  });
});
